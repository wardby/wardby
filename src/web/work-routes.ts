/**
 * The work index (spec §2): the page at /d/ and its JSON API under /web/api/work.
 *
 * - Members only. Without a session the page redirects to sign-in (returnTo the same /d/ address) and the API
 *   answers 401 `web_session_required`; a share-link guest gets 404 (a guest's reach is one document).
 * - Every list comes from src/core/work (rows.ts, projects.ts, visits.ts), which reads only what documentAccess
 *   lets this member read: their own principal and their Teams' (the session viewer's actsFor). A member's session is
 *   principal-only: share links never widen the index.
 * - Writes (attach, detach, show-on-issue, link-project, project-action) need Origin = the canonical origin and the
 *   session's CSRF value, as on the document API (routes.ts handleApi).
 * - Responses carry stored titles only (redacted of secret values when written), ids, states and times; errors are
 *   fixed codes (context.ts STATUS). The one log line is the page's: when its first frame's data cannot be built it
 *   logs the error's name only (never a message, title or id) and the page fetches the data itself.
 * - Issue titles and urls are tracker text, emitted as stored: see projects.ts ProjectRow for why they are not
 *   redacted by exact value.
 */
import { MAX_PIN_NOTE_CHARS, pinDocument } from "../core/projects/pins.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { principalNames } from "../core/documents/comments.js";
import { showOnIssueAccess } from "../core/work/block-access.js";
import { requestBlockWrite } from "../core/work/block-writer.js";
import { attachIssue, detachIssue, type WorkTarget } from "../core/work/issue-links.js";
import { isProjectActionKind, projectActionArgsProblem, updateProject } from "../core/projects/actions.js";
import { parseIssueRef } from "../core/work/issue-refs.js";
import { linkTrackerProject, trackerLinkOptions } from "../core/work/tracker-links.js";
import { resolveStanding } from "../core/teams/standing.js";
import { projectHistoryPage, withProjectPage } from "../core/projects/page.js";
import { countOpenProjects, getProject, listProjects, type ProjectRef } from "../core/work/projects.js";
import { PEEK_MAX_DOCUMENTS, peekDocuments } from "../core/work/peek.js";
import { listArchived, listWork } from "../core/work/rows.js";
import { recentFor } from "../core/work/visits.js";
import { workViewerOf, type WorkViewer } from "../core/work/loader.js";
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

type Member = Extract<WebContext, { kind: "member" }>;

/**
 * The index's viewer for a member: the person and every principal they act for, from the session's viewer (read live
 * per request, as the document page's), so a Team's documents are listed and owned as on their pages.
 */
const viewerOf = (m: Member): WorkViewer => workViewerOf(m.principalId, m.viewer.actsFor);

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
    if (sub === "/recent") return read(async (m) => ({ rows: await recentFor(deps.db, viewerOf(m)) }));
    if (sub === "/projects") return read((m) => projectList(deps, m, q));
    if (sub === "/counts") return read((m) => counts(deps, m, q));
    if (sub === "/project") return read((m) => project(deps, m, q));
    if (sub === "/project-history") return read((m) => projectHistory(deps, m, q));
    if (sub === "/link-options") return read((m) => linkOptions(deps, m, q));
    if (sub === "/peek") return read((m) => peek(deps, m, q));
    if (sub === "/events") return { page: false, run: () => openWorkStream(req, res, deps) };
  }
  if (method === "POST") {
    if (sub === "/attach") return write((m, b) => attach(deps, m, b));
    if (sub === "/detach") return write((m, b) => detach(deps, m, b));
    if (sub === "/link-project") return write((m, b) => linkProject(deps, m, b));
    if (sub === "/show-on-issue") return write((m, b) => showOnIssue(deps, m, b));
    if (sub === "/project-action") return write((m, b) => projectAction(deps, m, b));
    if (sub === "/pin") return write((m, b) => pin(deps, m, b));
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

const TABS = new Set(["waiting", "active", "approved", "archived"]);

// ---- handlers -----------------------------------------------------------------

function workList(deps: WebDeps, m: Member, q: URLSearchParams) {
  const tab = q.get("tab") ?? "waiting";
  if (!TABS.has(tab)) throw new Error("invalid_request");
  const issue = optional(q, "issue", MAX_QUERY);
  const agentId = optional(q, "agent", 64);
  const repository = optional(q, "repo", MAX_QUERY);
  const search = optional(q, "q", MAX_QUERY);
  const cursor = optional(q, "cursor", MAX_CURSOR);
  const narrowing = {
    ...(issue ? { issue: parseIssueRef(issue) } : {}),
    ...(agentId ? { agentId } : {}),
    ...(repository ? { repository } : {}),
    ...(search ? { q: search } : {}),
    ...(cursor ? { cursor } : {}),
  };
  // The Archived tab lists archived documents (docs/states.md Off the board), not rows.
  if (tab === "archived") return listArchived(deps.db, viewerOf(m), narrowing);
  return listWork(deps.db, viewerOf(m), { tab: tab as "waiting" | "active" | "approved", ...narrowing });
}

function projectList(deps: WebDeps, m: Member, q: URLSearchParams) {
  const done = q.get("done");
  if (done !== null && done !== "true" && done !== "false") throw new Error("invalid_request");
  const cursor = optional(q, "cursor", MAX_CURSOR);
  return listProjects(deps.db, viewerOf(m), { done: done === "true", ...(cursor ? { cursor } : {}) });
}

/**
 * The Projects count alone (`?projects=1`), for the badge on the other tabs: the list requests never compute it.
 * Same visibility and the same unfiltered rule as the Projects list's `openCount`.
 */
async function counts(deps: WebDeps, m: Member, q: URLSearchParams) {
  if (q.get("projects") !== "1") throw new Error("invalid_request");
  return { projects: await countOpenProjects(deps.db, viewerOf(m)) };
}

/** The project ref of `?issue=`, `?work=` or `?project=` (at most one), or null when none is given. */
function projectRef(q: URLSearchParams): ProjectRef | null {
  const issue = optional(q, "issue", MAX_QUERY);
  const work = optional(q, "work", 64);
  const project = optional(q, "project", 64);
  if ([issue, work, project].filter(Boolean).length > 1) throw new Error("invalid_request");
  if (issue) return { issue: parseIssueRef(issue) };
  for (const [name, id] of [
    ["work", work],
    ["project", project],
  ] as const) {
    if (!id) continue;
    if (!ID.test(id)) throw new Error("invalid_request");
    return name === "work" ? { work: id } : { project: id };
  }
  return null;
}

async function project(deps: WebDeps, m: Member, q: URLSearchParams) {
  const ref = projectRef(q);
  if (!ref) throw new Error("invalid_request");
  const found = await getProject(deps.db, viewerOf(m), ref);
  if (!found) throw new Error("work_not_found");
  // The page's Current stage box and History (projects/page.ts): the web page only.
  return withProjectPage(deps.db, found, m.principalId);
}

/**
 * The project page's older History (`?project=<id>&before=<event id>`): the page after that event, back to the
 * project's start. Same read check as `project`: only events on documents the member reads.
 */
async function projectHistory(deps: WebDeps, m: Member, q: URLSearchParams) {
  const projectId = optional(q, "project", 64);
  const before = optional(q, "before", 64);
  if (!projectId || !before || !ID.test(projectId) || !ID.test(before)) throw new Error("invalid_request");
  const found = await getProject(deps.db, viewerOf(m), { project: projectId });
  if (!found?.project) throw new Error("work_not_found");
  return projectHistoryPage(deps.db, found, before);
}

/** The first frame's project view, with the page's boxes, as `project` answers it; null when there is none. */
async function projectForPage(deps: WebDeps, ctx: Member, viewer: WorkViewer, ref: ProjectRef) {
  const found = await getProject(deps.db, viewer, ref);
  return found ? withProjectPage(deps.db, found, ctx.principalId) : null;
}

async function attach(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const target = targetOf(body);
  if (typeof body.issue !== "string" || body.issue.length > MAX_QUERY) throw new Error("invalid_request");
  const { provider, key } = parseIssueRef(body.issue);
  return attachIssue(deps.db, deps.trackers, { target, provider, key, viewer: viewerOf(m) });
}

/**
 * The member's wardby roles, read live: a self-hosted user's own (AuthUser.roles) and their Teams'. A role that only
 * a delegating identity provider's signed claim grants is on bearer tokens, not on the web session, so it does not
 * count here (the MCP tools still honour it).
 */
async function memberRoles(deps: WebDeps, m: Member): Promise<string[]> {
  const user = await deps.db.authUser.findUnique({ where: { principalId: m.principalId }, select: { roles: true } });
  return [...(await resolveStanding(deps.db, m.principalId, user?.roles ?? [])).roles];
}

/** After issue_not_tracked: the issue's project and the agents this member may link it to. */
async function linkOptions(deps: WebDeps, m: Member, q: URLSearchParams) {
  const issue = optional(q, "issue", MAX_QUERY);
  if (!issue) throw new Error("invalid_request");
  const { provider, key } = parseIssueRef(issue);
  return trackerLinkOptions(deps.db, { provider, key, viewer: viewerOf(m), roles: await memberRoles(deps, m) });
}

/**
 * The Work card peek's details (core/work/peek.ts): `ids` is a row's document ids, comma-separated; only those this
 * member can read come back.
 */
async function peek(deps: WebDeps, m: Member, q: URLSearchParams) {
  const raw = optional(q, "ids", PEEK_MAX_DOCUMENTS * 65);
  if (!raw) throw new Error("invalid_request");
  const ids = raw.split(",");
  if (ids.length > PEEK_MAX_DOCUMENTS || !ids.every((id) => ID.test(id))) throw new Error("invalid_request");
  return { documents: await peekDocuments(deps.db, viewerOf(m), ids) };
}

/** Links the issue's Jira project or GitHub repository to one of the member's agents (core/work/tracker-links.ts). */
async function linkProject(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  if (typeof body.issue !== "string" || body.issue.length > MAX_QUERY) throw new Error("invalid_request");
  const agentId = optionalId(body.agentId);
  if (!agentId) throw new Error("invalid_request");
  const { provider, key } = parseIssueRef(body.issue);
  return linkTrackerProject(
    deps.db,
    { trackers: deps.trackers, repoAccess: deps.repoAccess },
    { provider, key, agentId, viewer: viewerOf(m), roles: await memberRoles(deps, m) },
  );
}

async function detach(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const target = targetOf(body);
  const workItemId = optionalId(body.workItemId);
  if (!workItemId) throw new Error("invalid_request");
  await detachIssue(deps.db, { target, workItemId, viewer: viewerOf(m) });
  return { ok: true };
}

/**
 * Show on issue (spec §3, D3): turns the issue documents block back on after a person deleted it, and asks for a
 * write. Allowed to the owner of the agent whose link decides the block, or to someone with write on one of the
 * issue's documents. Someone who reads none of them gets work_not_found (the issue is not theirs to see).
 */
async function showOnIssue(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const workItemId = optionalId(body.workItemId);
  if (!workItemId) throw new Error("invalid_request");
  const access = await showOnIssueAccess(deps.db, workItemId, viewerOf(m));
  if (access === "no_block" || access === "hidden") throw new Error("work_not_found");
  if (access === "denied") throw new Error("document_access_denied");
  await deps.db.issueDocumentsBlock.update({ where: { workItemId }, data: { blockRemovedAt: null } });
  await requestBlockWrite(deps.db, workItemId);
  return { ok: true };
}

/**
 * A project's own action (Park, Change date, Unpark, Stop, Mark done, Reopen), by its owner only: projects/actions.ts
 * updateProject checks the owner (project_owner_only, or work_not_found to someone who cannot see it), the state it
 * starts from (project_action_invalid) and the arguments, and redacts the Stop reason by exact value before storing
 * it. Arguments that do not fit are invalid_request, and no argument value is echoed: the answer is the project's id,
 * state and park date only, never the reason.
 */
async function projectAction(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const projectId = optionalId(body.projectId);
  if (!projectId || !isProjectActionKind(body.action)) throw new Error("invalid_request");
  const action = body.action;
  if (body.reason !== undefined && typeof body.reason !== "string") throw new Error("invalid_request");
  if (body.until !== undefined && typeof body.until !== "string") throw new Error("invalid_request");
  const reason = typeof body.reason === "string" ? body.reason : undefined;
  const until = typeof body.until === "string" ? new Date(body.until) : undefined;
  if (projectActionArgsProblem({ action, reason, until }) !== null) throw new Error("invalid_request");
  const r = await updateProject(deps.db, deps.cipher, {
    projectId,
    action,
    ...(reason !== undefined ? { reason } : {}),
    ...(until ? { until } : {}),
    who: viewerOf(m),
  });
  return { projectId: r.projectId, state: r.state, parkedUntil: r.parkedUntil ? r.parkedUntil.toISOString() : null };
}

/** Pin or unpin a document on a project (projects/pins.ts): ids and a flag in and out; the note is not echoed. */
async function pin(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const projectId = optionalId(body.projectId);
  const documentId = optionalId(body.documentId);
  if (!projectId || !documentId || typeof body.pinned !== "boolean") throw new Error("invalid_request");
  if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > MAX_PIN_NOTE_CHARS)) {
    throw new Error("invalid_request");
  }
  const who = viewerOf(m);
  const r = await pinDocument(deps.db, deps.cipher, {
    projectId,
    documentId,
    pinned: body.pinned,
    ...(typeof body.note === "string" ? { note: body.note } : {}),
    viewer: { kind: "principal", principalId: who.principalId, actsFor: who.actsFor },
  });
  return { projectId: r.projectId, documentId: r.documentId, pinned: r.pinned };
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
        : "work" in ref
          ? { kind: "project", work: ref.work }
          : { kind: "project", project: ref.project },
  };
  // The first frame's data; if building it fails, the page fetches it.
  try {
    bootstrap.initial = ref
      ? { project: await projectForPage(deps, ctx, viewerOf(ctx), ref) }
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
  const waiting = await listWork(deps.db, viewerOf(m), { tab: "waiting" });
  const list =
    "rows" in waiting && waiting.rows.length === 0 ? await listWork(deps.db, viewerOf(m), { tab: "active" }) : waiting;
  const tab = list === waiting ? "waiting" : "active";
  return { tab, work: list, recent: { rows: await recentFor(deps.db, viewerOf(m)) } };
}
