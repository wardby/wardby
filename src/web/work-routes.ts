/**
 * The work index (spec §2): the page at /d/ and its JSON API under /web/api/work.
 *
 * - Members only. Without a session the page redirects to sign-in (returnTo the same /d/ address) and the API
 *   answers 401 `web_session_required`; a share-link guest gets 404 (a guest's reach is one document).
 * - Every list comes from src/core/work (rows.ts, projects.ts, visits.ts), which reads only what documentAccess
 *   lets this principal read. A member's session is principal-only: share links never widen the index.
 * - Writes (attach, detach, show-on-issue) need Origin = the canonical origin and the session's CSRF value, as on
 *   the document API (routes.ts handleApi).
 * - Responses carry stored titles only (redacted of secret values when written), ids, states and times; errors are
 *   fixed codes (context.ts STATUS). Nothing here logs.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { atLeast } from "../core/grants.js";
import { documentAccess } from "../core/documents/access.js";
import { principalNames } from "../core/documents/comments.js";
import { requestBlockWrite } from "../core/work/block-writer.js";
import { attachIssue, detachIssue, type WorkTarget } from "../core/work/issue-links.js";
import { getProject, listProjects } from "../core/work/projects.js";
import { listWork } from "../core/work/rows.js";
import { recentFor } from "../core/work/visits.js";
import { logger } from "../core/logger.js";
import { isJsonObject, resolveContext, sendRedirect, sendWebJson, type WebContext, type WebDeps } from "./context.js";
import { sendWorkPage, type WorkBootstrap } from "./page.js";
import { loginUrl } from "./return-to.js";
import { assertCsrf, assertSameOrigin } from "./security.js";
import { readPageAssets } from "./static.js";
import { openWorkStream } from "./work-events.js";

const workLog = logger.child({ module: "web-work" });

export const WORK_PAGE = "/d/";
const LOGOUT_URL = "/web/logout";
const API = "/web/api/work";
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_QUERY = 200;
const MAX_CURSOR = 200;
const JIRA_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const GITHUB_KEY = /^[\w.-]+\/[\w.-]+#\d+$/;

type Member = Extract<WebContext, { kind: "member" }>;

/** A route the dispatcher (routes.ts) runs under its page or JSON error guard. */
export interface WorkRoute {
  page: boolean;
  run: () => Promise<void>;
}

/** The work route for this request, or null when the path is not one of the work index's. */
export function matchWorkRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  body: unknown,
  deps: WebDeps,
): WorkRoute | null {
  const path = url.pathname;
  if (method === "GET" && path === "/d") return { page: true, run: async () => sendRedirect(res, WORK_PAGE) };
  if (method === "GET" && path === WORK_PAGE) return { page: true, run: () => workPage(req, res, url, deps) };
  if (path !== API && !path.startsWith(`${API}/`)) return null;
  const sub = path.slice(API.length);
  const read = (fn: (m: Member) => Promise<unknown>): WorkRoute => ({
    page: false,
    run: async () => sendWebJson(res, 200, await fn(await member(req, deps))),
  });
  const write = (fn: (m: Member, b: Record<string, unknown>) => Promise<unknown>): WorkRoute => ({
    page: false,
    run: async () => {
      assertSameOrigin(req, deps.canonicalUri);
      const m = await member(req, deps);
      assertCsrf(req, m.session);
      if (!isJsonObject(body)) throw new Error("expected_json_object");
      sendWebJson(res, 200, await fn(m, body));
    },
  });
  const q = url.searchParams;
  if (method === "GET") {
    if (sub === "") return read((m) => workList(deps, m, q));
    if (sub === "/recent") return read(async (m) => ({ rows: await recentFor(deps.db, m.principalId) }));
    if (sub === "/projects") return read((m) => projectList(deps, m, q));
    if (sub === "/project") return read((m) => project(deps, m, q));
    if (sub === "/events") return { page: false, run: () => openWorkStream(req, res, deps) };
  }
  if (method === "POST") {
    if (sub === "/attach") return write((m, b) => attach(deps, m, b));
    if (sub === "/detach") return write((m, b) => detach(deps, m, b));
    if (sub === "/show-on-issue") return write((m, b) => showOnIssue(deps, m, b));
  }
  return { page: false, run: () => Promise.reject(new Error("not_found")) };
}

/** The request's member: none is 401, a guest 404 (the index is not theirs to reach). */
async function member(req: IncomingMessage, deps: WebDeps): Promise<Member> {
  const ctx = await resolveContext(req, deps);
  if (ctx.kind === "none") throw new Error("web_session_required");
  if (ctx.kind !== "member") throw new Error("not_found");
  return ctx;
}

// ---- parameters -------------------------------------------------------------

/** `jira:PROJ-1` or `github:owner/repo#1`, normalized as keys are stored; invalid_request otherwise. */
export function parseIssueRef(value: string): { provider: "jira" | "github"; key: string } {
  const at = value.indexOf(":");
  const provider = value.slice(0, at);
  const raw = value.slice(at + 1).trim();
  if (provider === "jira" && JIRA_KEY.test(raw.toUpperCase())) return { provider, key: raw.toUpperCase() };
  if (provider === "github" && GITHUB_KEY.test(raw.toLowerCase())) return { provider, key: raw.toLowerCase() };
  throw new Error("invalid_request");
}

function optional(q: URLSearchParams, name: string, max: number): string | undefined {
  const v = q.get(name);
  if (v === null || v === "") return undefined;
  if (v.length > max) throw new Error("invalid_request");
  return v;
}

function optionalId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || !ID.test(value)) throw new Error("invalid_request");
  return value;
}

/** Exactly one of `setId` and `documentId`. */
function targetOf(body: Record<string, unknown>): WorkTarget {
  const setId = optionalId(body.setId);
  const documentId = optionalId(body.documentId);
  if (setId && !documentId) return { setId };
  if (documentId && !setId) return { documentId };
  throw new Error("invalid_request");
}

const TABS = new Set(["waiting", "active", "approved"]);

// ---- handlers -----------------------------------------------------------------

function workList(deps: WebDeps, m: Member, q: URLSearchParams) {
  const tab = q.get("tab") ?? "waiting";
  if (!TABS.has(tab)) throw new Error("invalid_request");
  const issue = optional(q, "issue", MAX_QUERY);
  const agentId = optional(q, "agent", 64);
  const repository = optional(q, "repo", MAX_QUERY);
  const search = optional(q, "q", MAX_QUERY);
  const cursor = optional(q, "cursor", MAX_CURSOR);
  return listWork(deps.db, m.principalId, {
    tab: tab as "waiting" | "active" | "approved",
    ...(issue ? { issue: parseIssueRef(issue) } : {}),
    ...(agentId ? { agentId } : {}),
    ...(repository ? { repository } : {}),
    ...(search ? { q: search } : {}),
    ...(cursor ? { cursor } : {}),
  });
}

function projectList(deps: WebDeps, m: Member, q: URLSearchParams) {
  const done = q.get("done");
  if (done !== null && done !== "true" && done !== "false") throw new Error("invalid_request");
  const cursor = optional(q, "cursor", MAX_CURSOR);
  return listProjects(deps.db, m.principalId, { done: done === "true", ...(cursor ? { cursor } : {}) });
}

/** The project ref of `?issue=` or `?work=` (exactly one), or null when neither is given. */
function projectRef(q: URLSearchParams): { issue: { provider: string; key: string } } | { work: string } | null {
  const issue = optional(q, "issue", MAX_QUERY);
  const work = optional(q, "work", 64);
  if (issue && work) throw new Error("invalid_request");
  if (issue) return { issue: parseIssueRef(issue) };
  if (work) {
    if (!ID.test(work)) throw new Error("invalid_request");
    return { work };
  }
  return null;
}

async function project(deps: WebDeps, m: Member, q: URLSearchParams) {
  const ref = projectRef(q);
  if (!ref) throw new Error("invalid_request");
  const found = await getProject(deps.db, m.principalId, ref);
  if (!found) throw new Error("work_not_found");
  return found;
}

async function attach(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const target = targetOf(body);
  if (typeof body.issue !== "string" || body.issue.length > MAX_QUERY) throw new Error("invalid_request");
  const { provider, key } = parseIssueRef(body.issue);
  return attachIssue(deps.db, deps.trackers, { target, provider, key, principalId: m.principalId });
}

async function detach(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const target = targetOf(body);
  const workItemId = optionalId(body.workItemId);
  if (!workItemId) throw new Error("invalid_request");
  await detachIssue(deps.db, { target, workItemId, principalId: m.principalId });
  return { ok: true };
}

/** The documents on an issue: those linked to it, and those of the sets linked to it. */
async function issueDocumentIds(deps: WebDeps, workItemId: string): Promise<string[]> {
  const links = await deps.db.workIssueLink.findMany({
    where: { workItemId, detachedAt: null },
    select: { documentId: true, setId: true },
  });
  const setIds = links.flatMap((l) => (l.setId ? [l.setId] : []));
  const inSets = setIds.length
    ? await deps.db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true } })
    : [];
  return [...new Set([...links.flatMap((l) => (l.documentId ? [l.documentId] : [])), ...inSets.map((d) => d.id)])];
}

/**
 * Show on issue (spec §3, D3): turns the issue documents block back on after a person deleted it, and asks for a
 * write. Allowed to the owner of the agent whose link decides the block, or to someone with write on one of the
 * issue's documents. Someone who reads none of them gets work_not_found (the issue is not theirs to see).
 */
async function showOnIssue(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const workItemId = optionalId(body.workItemId);
  if (!workItemId) throw new Error("invalid_request");
  const block = await deps.db.issueDocumentsBlock.findUnique({
    where: { workItemId },
    select: { agent: { select: { ownerId: true } } },
  });
  if (!block) throw new Error("work_not_found");
  if (block.agent.ownerId !== m.principalId) {
    let canRead = false;
    let canWrite = false;
    for (const id of await issueDocumentIds(deps, workItemId)) {
      const access = await documentAccess(deps.db, id, m.viewer);
      if (access === "none") continue;
      canRead = true;
      if (atLeast("document", access, "write")) {
        canWrite = true;
        break;
      }
    }
    if (!canWrite) throw new Error(canRead ? "document_access_denied" : "work_not_found");
  }
  await deps.db.issueDocumentsBlock.update({ where: { workItemId }, data: { blockRemovedAt: null } });
  await requestBlockWrite(deps.db, workItemId);
  return { ok: true };
}

// ---- the page -------------------------------------------------------------------

async function workPage(req: IncomingMessage, res: ServerResponse, url: URL, deps: WebDeps): Promise<void> {
  const ctx = await resolveContext(req, deps);
  const here = `${WORK_PAGE}${url.search}`;
  if (ctx.kind === "none") return sendRedirect(res, loginUrl(here));
  if (ctx.kind !== "member") throw new Error("not_found");
  const ref = projectRef(url.searchParams);
  const assets = await readPageAssets(deps.assetsRoot);
  const names = await principalNames(deps.db, [ctx.principalId]);
  const bootstrap: WorkBootstrap = {
    csrf: ctx.csrf,
    viewer: { kind: "member", name: names.get(ctx.principalId) ?? null, access: "member" },
    loginUrl: loginUrl(here),
    logoutUrl: LOGOUT_URL,
    view: !ref
      ? { kind: "index" }
      : "issue" in ref
        ? { kind: "project", issue: `${ref.issue.provider}:${ref.issue.key}` }
        : { kind: "project", work: ref.work },
  };
  // The first frame's data; if building it fails, the page fetches it.
  try {
    bootstrap.initial = ref
      ? { project: await getProject(deps.db, ctx.principalId, ref) }
      : await indexInitial(deps, ctx);
  } catch (err) {
    workLog.warn(
      { errorName: err instanceof Error ? err.name : typeof err },
      "work page bootstrap without its data; the page fetches it",
    );
  }
  sendWorkPage(res, { bootstrap, ...assets });
}

/** The index's first tab (Waiting for me when it has rows, else Active) and Recently opened. */
async function indexInitial(deps: WebDeps, m: Member) {
  const waiting = await listWork(deps.db, m.principalId, { tab: "waiting" });
  const list =
    "rows" in waiting && waiting.rows.length === 0
      ? await listWork(deps.db, m.principalId, { tab: "active" })
      : waiting;
  const tab = list === waiting ? "waiting" : "active";
  return { tab, work: list, recent: { rows: await recentFor(deps.db, m.principalId) } };
}
