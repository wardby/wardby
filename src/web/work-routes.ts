/**
 * The work index (spec §2): the page at /d/ and its JSON API under /web/api/work.
 *
 * - Members only. Without a session the page redirects to sign-in (returnTo the same /d/ address) and the API
 *   answers 401 `web_session_required`; a share-link guest gets 404 (a guest's reach is one document).
 * - Every list comes from src/core/work (rows.ts, projects.ts, visits.ts), which reads only what documentAccess
 *   lets this member read: their own principal and their Teams' (the session viewer's actsFor). A member's session is
 *   principal-only: share links never widen the index.
 * - Writes (attach, detach, show-on-issue) need Origin = the canonical origin and the session's CSRF value, as on
 *   the document API (routes.ts handleApi).
 * - Responses carry stored titles only (redacted of secret values when written), ids, states and times; errors are
 *   fixed codes (context.ts STATUS). The one log line is the page's: when its first frame's data cannot be built it
 *   logs the error's name only (never a message, title or id) and the page fetches the data itself.
 * - Issue titles and urls are tracker text, emitted as stored: see projects.ts ProjectRow for why they are not
 *   redacted by exact value.
 */
import { isWaitingSort } from "../core/work/waiting-sort.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { MAX_LABEL_CHARS } from "../core/documents/labels.js";
import { principalNames } from "../core/documents/comments.js";
import { showOnIssueAccess } from "../core/work/block-access.js";
import { requestBlockWrite } from "../core/work/block-writer.js";
import { attachIssue, detachIssue, type WorkTarget } from "../core/work/issue-links.js";
import { parseIssueRef } from "../core/work/issue-refs.js";
import { completeSpotCheck } from "../core/documents/spot-checks.js";
import { pinDocument } from "../core/work/pins.js";
import { setWorkState } from "../core/work/work-state.js";
import { countOpenProjects, getProject, listProjects } from "../core/work/projects.js";
import { indexLanding, listWork } from "../core/work/rows.js";
import { inputChangesFor } from "../core/work/input-changes.js";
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
    if (sub === "/input-changes") return read((m) => inputChanges(deps, m, q));
    if (sub === "/events") return { page: false, run: () => openWorkStream(req, res, deps) };
  }
  if (method === "POST") {
    if (sub === "/attach") return write((m, b) => attach(deps, m, b));
    if (sub === "/detach") return write((m, b) => detach(deps, m, b));
    if (sub === "/show-on-issue") return write((m, b) => showOnIssue(deps, m, b));
    if (sub === "/work-state") return write((m, b) => workState(deps, m, b));
    if (sub === "/resume") return write((m, b) => resume(deps, m, b));
    if (sub === "/spot-check") return write((m, b) => spotCheck(deps, m, b));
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

const TABS = new Set(["waiting", "active", "approved"]);

// ---- handlers -----------------------------------------------------------------

function workList(deps: WebDeps, m: Member, q: URLSearchParams) {
  const tab = q.get("tab") ?? "waiting";
  if (!TABS.has(tab)) throw new Error("invalid_request");
  const issue = optional(q, "issue", MAX_QUERY);
  const agentId = optional(q, "agent", 64);
  const repository = optional(q, "repo", MAX_QUERY);
  const search = optional(q, "q", MAX_QUERY);
  const label = optional(q, "label", MAX_LABEL_CHARS);
  const cursor = optional(q, "cursor", MAX_CURSOR);
  // Waiting for me's order (waiting-sort.ts), as list_work takes it; the page also sorts the rows it has.
  const sort = q.get("sort");
  if (sort !== null && !isWaitingSort(sort)) throw new Error("invalid_request");
  return listWork(deps.db, viewerOf(m), {
    tab: tab as "waiting" | "active" | "approved",
    ...(sort ? { sort } : {}),
    ...(issue ? { issue: parseIssueRef(issue) } : {}),
    ...(agentId ? { agentId } : {}),
    ...(repository ? { repository } : {}),
    ...(label ? { label } : {}),
    ...(search ? { q: search } : {}),
    ...(cursor ? { cursor } : {}),
    cipher: deps.cipher,
  });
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

/**
 * The Input changed popover (`?documentId=` or `?setId=`, exactly one): asked for when a person opens it, never with
 * a list. Titles, version numbers, names and times of the inputs this member can read; the rest only counted.
 */
function inputChanges(deps: WebDeps, m: Member, q: URLSearchParams) {
  const documentId = optional(q, "documentId", 64);
  const setId = optional(q, "setId", 64);
  const id = documentId ?? setId;
  if (!id || (documentId && setId) || !ID.test(id)) throw new Error("invalid_request");
  return inputChangesFor(deps.db, viewerOf(m), documentId ? { documentId } : { setId: setId! });
}

async function project(deps: WebDeps, m: Member, q: URLSearchParams) {
  const ref = projectRef(q);
  if (!ref) throw new Error("invalid_request");
  const found = await getProject(deps.db, viewerOf(m), ref, deps.cipher, m.viewer);
  if (!found) throw new Error("work_not_found");
  return found;
}

async function attach(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const target = targetOf(body);
  if (typeof body.issue !== "string" || body.issue.length > MAX_QUERY) throw new Error("invalid_request");
  const { provider, key } = parseIssueRef(body.issue);
  return attachIssue(deps.db, deps.trackers, { target, provider, key, viewer: viewerOf(m) });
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
 * Park, Stop or Reopen (state `open`) a set (`setId`) or an issue and every set linked to it (`workItemId`). A person's
 * reason is required to park or stop and is at most 500 characters (setWorkState checks both); it is stored redacted.
 */
async function workState(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const setId = optionalId(body.setId);
  const workItemId = optionalId(body.workItemId);
  // `work`: issue-less work by its first set's id, every stage of it (Mark project done, #721).
  const work = optionalId(body.work);
  if ([setId, workItemId, work].filter(Boolean).length !== 1) throw new Error("invalid_request");
  const target = setId ? { setId } : workItemId ? { workItemId } : { work: work as string };
  const state = body.state;
  if (state !== "parked" && state !== "stopped" && state !== "completed" && state !== "open")
    throw new Error("invalid_request");
  if (body.reason !== undefined && typeof body.reason !== "string") throw new Error("invalid_request");
  const runs = await setWorkState(
    deps.db,
    deps.cipher,
    {
      target,
      state: state === "open" ? null : state,
      ...(state !== "open" && typeof body.reason === "string" ? { reason: body.reason } : {}),
      viewer: m.viewer,
    },
    { runStopper: deps.runStopper },
  );
  // A stop, or a project's wrap-up (#721 R6-1), says how many of the work's runs it stopped, and how many still run
  // (the dialog shows both).
  return { ok: true, ...(state === "stopped" || (state === "completed" && !setId) ? runs : {}) };
}

/** Resume stage: starts the failed stage of a set again (resume-stage.ts), started by this person. */
async function resume(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const setId = optionalId(body.setId);
  if (!setId) throw new Error("invalid_request");
  if (!deps.resumeStage) throw new Error("resume_not_available");
  const result = await deps.resumeStage({ setId, viewer: m.viewer });
  // The refusal code as it is (run_refused, run_failed, review_route_limit, work_parked, review_router_invalid).
  if ("refused" in result) throw new Error(result.refused);
  return { runId: result.runId };
}

/** Marks a spot check OK (`agreed: true`); disagreeing is Reopen on the document (reopenDocument marks it). */
async function spotCheck(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const spotCheckId = optionalId(body.spotCheckId);
  if (!spotCheckId || body.agreed !== true) throw new Error("invalid_request");
  await completeSpotCheck(deps.db, { spotCheckId, viewer: m.viewer, agreed: true });
  return { ok: true };
}

/** Pin or unpin a document on an issue (display only). */
async function pin(deps: WebDeps, m: Member, body: Record<string, unknown>) {
  const documentId = optionalId(body.documentId);
  const workItemId = optionalId(body.workItemId);
  if (!documentId || !workItemId || typeof body.pinned !== "boolean") throw new Error("invalid_request");
  if (body.note !== undefined && typeof body.note !== "string") throw new Error("invalid_request");
  return pinDocument(deps.db, deps.cipher, {
    documentId,
    workItemId,
    pinned: body.pinned,
    ...(typeof body.note === "string" && body.note.trim() ? { note: body.note } : {}),
    viewer: m.viewer,
  });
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
      ? { project: await getProject(deps.db, viewerOf(ctx), ref, deps.cipher, ctx.viewer) }
      : await indexInitial(deps, ctx);
  } catch (err) {
    workLog.warn(
      { errorName: err instanceof Error ? err.name : typeof err },
      "work page bootstrap without its data; the page fetches it",
    );
  }
  sendWorkPage(res, { bootstrap, ...assets });
}

/** The index's first tab (rows.ts indexLanding: Waiting for me when it has anything to show, else Active) and Recently opened. */
async function indexInitial(deps: WebDeps, m: Member) {
  const { tab, list } = await indexLanding(deps.db, viewerOf(m), deps.cipher);
  return { tab, work: list, recent: { rows: await recentFor(deps.db, viewerOf(m)) } };
}
