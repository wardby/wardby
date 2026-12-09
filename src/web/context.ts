import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PrismaClient } from "#prisma";
import type { loadAgentSecretValues } from "../core/secret-guard.js";
import type { Viewer } from "../core/documents/access.js";
import type { RunStopper } from "../core/work/stop-runs.js";
import { BoardFormatError } from "../core/documents/boards/errors.js";
import type { ExportDeps } from "../core/documents/exports.js";
import { resolveShareToken, validateSessionLink } from "../core/documents/share-links.js";
import { resolveStanding } from "../core/teams/standing.js";
import { logger } from "../core/logger.js";
import { RateLimitError, type RateLimiter } from "../mcp/auth/self-hosted/rate-limit.js";
import type { IssueTrackerRegistry } from "../providers/issue-tracker/types.js";
import type { DocumentStreams } from "./events.js";
import type { OidcLogin } from "./oidc-login.js";
import type { GuestRateLimits } from "./rate-limits.js";
import type { WorkStreams } from "./work-events.js";
import {
  readWebSession,
  webCookieOptions,
  webSessionCsrf,
  type SelfHostedSessionSource,
  type WebCookieOptions,
  type WebSessionView,
} from "./session.js";

const webLog = logger.child({ module: "web" });

export type WebCipher = Parameters<typeof loadAgentSecretValues>[1];

/**
 * Sends threads to the document's agent (src/core/documents/input-threads.ts
 * sendWithInputThreads, wired in src/mcp/index.ts); absent = 501. Contract: every caller has already required `write` access
 * on the document for this viewer (requireDocumentAccess), and an
 * implementation re-checks it before starting a run.
 */
export type SendThreads = (input: {
  documentId: string;
  threadIds: string[];
  /** Open threads on the document's inputs to bring in and send in the same run (input-threads.ts). */
  inputThreadIds?: string[];
  /** Rewrite a document on hold (#721 hold and rerun): refused with document_not_on_hold when it is not. */
  rewrite?: boolean;
  /** The sender's note ("Anything else it should know?", #721 E1): in the run's task after the threads, redacted. */
  instruction?: string;
  viewer: Viewer;
}) => Promise<unknown>;

export interface WebDeps {
  db: PrismaClient;
  cipher: WebCipher;
  /** The canonical URI (MCP_CANONICAL_URI); its origin serves the pages. */
  canonicalUri: string;
  /** AUTH_PROVIDER: delegating mounts the OIDC routes; self-hosted bridges its own login. */
  authMode: "delegating" | "self-hosted";
  /** Self-hosted mode: the provider whose login session the pages bridge. */
  selfHosted?: SelfHostedSessionSource;
  /** Delegating mode: browser sign-in against AUTH_ISSUER. */
  oidc?: OidcLogin;
  /** Where the browser bundle and manifest.json live; default dist/web-assets. */
  assetsRoot?: string;
  sendThreads?: SendThreads;
  /**
   * Starts a failed stage again (src/core/work/resume-stage.ts, wired in src/mcp/index.ts); absent = 501. Only a
   * person's session reaches it: resumeStage refuses anyone else and re-checks every access itself.
   */
  resumeStage?: (input: {
    setId: string;
    viewer: Extract<Viewer, { kind: "principal" }>;
  }) => Promise<{ runId: string } | { refused: string }>;
  /**
   * Stops runs (the executor stop_run uses), for a stop of work (core/work/stop-runs.ts); absent = a stop ends no run
   * and counts each still going.
   */
  runStopper?: RunStopper;
  /** PNG/PDF export jobs (the renderer may be null: those jobs then fail export_renderer_unavailable). */
  exports?: ExportDeps;
  /** Live document events (GET /d/api/<id>/events); absent = that path answers 404. */
  events?: DocumentStreams;
  /** The work index's live stream (GET /web/api/work/events); absent = that path answers 404. */
  workEvents?: WorkStreams;
  /** Issue trackers, for attaching work to an issue (POST /web/api/work/attach). */
  trackers?: IssueTrackerRegistry;
  /** Counts guest registrations and comments; default: the Postgres limiter (rate-limits.ts). */
  rateLimiter?: RateLimiter;
  /** Tests only: lower or raise individual guest limits; operators always get GUEST_RATE_LIMITS. */
  guestLimits?: Partial<GuestRateLimits>;
}

/** Who a request is from, after the session and its share link are re-validated. */
export type WebContext =
  | { kind: "none" }
  | {
      kind: "member";
      session: WebSessionView;
      csrf: string;
      principalId: string;
      viewer: Extract<Viewer, { kind: "principal" }>;
    }
  | {
      kind: "guest";
      session: WebSessionView;
      csrf: string;
      guestId: string;
      shareLinkId: string;
      documentId: string;
      viewer: Extract<Viewer, { kind: "guest" }>;
    };

export const cookieOptions = (deps: WebDeps): WebCookieOptions => webCookieOptions(deps.canonicalUri);

/**
 * The request's live web session as a viewer. Every request re-validates the
 * session's share link (R9a): a revoked or expired link, or a guest that no
 * longer belongs to it, makes the session count as absent.
 */
export async function resolveContext(
  req: IncomingMessage,
  deps: WebDeps,
  read: { touch?: boolean } = {},
): Promise<WebContext> {
  const options = cookieOptions(deps);
  const session = await readWebSession(deps.db, req.headers.cookie, options, read);
  if (!session) return { kind: "none" };
  const csrf = webSessionCsrf(req.headers.cookie, options);
  if (!csrf) return { kind: "none" };
  const state = await validateSessionLink(deps.db, session);
  if (state.kind === "dead") return { kind: "none" };
  if (session.guestId) {
    if (state.kind !== "link" || (state.permission !== "view" && state.permission !== "comment")) {
      return { kind: "none" };
    }
    return {
      kind: "guest",
      session,
      csrf,
      guestId: session.guestId,
      shareLinkId: state.link.id,
      documentId: state.documentId,
      viewer: { kind: "guest", guestId: session.guestId, shareLinkId: state.link.id, permission: state.permission },
    };
  }
  if (!session.principalId) return { kind: "none" };
  // Self-hosted: a disabled user's session counts as absent (disableUser also deletes it).
  if (deps.authMode === "self-hosted") {
    const user = await deps.db.authUser.findUnique({
      where: { principalId: session.principalId },
      select: { status: true },
    });
    if (user?.status === "disabled") return { kind: "none" };
  }
  // Who the member acts for is read live on every request, so leaving a team bites on the next one.
  const standing = await resolveStanding(deps.db, session.principalId);
  return {
    kind: "member",
    session,
    csrf,
    principalId: session.principalId,
    // A member's session is principal-only: link elevation is per request (x-wardby-share).
    viewer: { kind: "principal", principalId: session.principalId, actsFor: standing.actsFor },
  };
}

/** The header the /s/<token> page sends the share token in. */
export const SHARE_HEADER = "x-wardby-share";

/**
 * The viewer for a request with a live session. A member's access is raised
 * per request by a live share link sent in `x-wardby-share` (accessTo applies
 * it only on that link's own document); a dead or unknown token leaves the
 * member's own access. Guests are bound to their session's link.
 */
export async function requestViewer(
  req: IncomingMessage,
  deps: WebDeps,
  ctx: Exclude<WebContext, { kind: "none" }>,
): Promise<Viewer> {
  const shareToken = req.headers[SHARE_HEADER];
  if (ctx.kind !== "member" || typeof shareToken !== "string") return ctx.viewer;
  const resolved = await resolveShareToken(deps.db, shareToken);
  return resolved ? { ...ctx.viewer, shareLinkId: resolved.link.id } : ctx.viewer;
}

/** Appends a Set-Cookie value to those already set on the response. */
export function addCookie(res: ServerResponse, value: string): void {
  const existing = res.getHeader("set-cookie");
  const list = existing === undefined ? [] : Array.isArray(existing) ? existing : [String(existing)];
  res.setHeader("set-cookie", [...list, value]);
}

export function sendWebJson(res: ServerResponse, status: number, body: unknown): void {
  res
    .writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    })
    .end(JSON.stringify(body));
}

/** A 302 to a same-origin path, never cached and never sending a referrer. */
export function sendRedirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location, "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
}

/** Request-shape problems a handler reports with a fixed code. */
export class WebError extends Error {}

/**
 * Every code a web route may answer with, and its HTTP status. Anything else
 * becomes `internal_error`: no other error text ever reaches a response.
 */
const STATUS = {
  invalid_request: 400,
  issue_not_tracked: 400,
  board_format_invalid: 400,
  document_format_mismatch: 400,
  comment_anchor_invalid: 400,
  input_thread_target_unsupported: 400,
  comment_too_long: 400,
  document_not_agent_linked: 400,
  document_repo_link_invalid: 400,
  document_choice_not_alternative: 409,
  document_finish_refused: 409,
  document_replace_refused: 409,
  stage_close_refused: 409,
  input_changes_requested: 409,
  guest_name_invalid: 400,
  guest_email_invalid: 400,
  web_login_failed: 400,
  web_login_state_invalid: 400,
  web_session_required: 401,
  document_access_denied: 403,
  document_review_forbidden: 403,
  document_reject_not_plan_document: 409,
  document_agent_unavailable: 403,
  comment_edit_forbidden: 403,
  web_csrf_failed: 403,
  web_origin_rejected: 403,
  not_found: 404,
  document_not_found: 404,
  document_version_not_found: 404,
  comment_not_found: 404,
  share_link_invalid: 404,
  work_not_found: 404,
  work_parked: 409,
  pin_limit: 409,
  pin_not_linked: 409,
  work_reason_required: 400,
  work_not_done: 409,
  work_rebuilt: 409,
  document_on_hold: 409,
  document_not_on_hold: 409,
  resume_nothing_failed: 409,
  resume_in_progress: 409,
  resume_coding_unsupported: 409,
  resume_continuation_refused: 409,
  work_reason_too_long: 400,
  document_version_conflict: 409,
  document_base_unavailable: 409,
  document_version_is_latest: 409,
  comment_thread_closed: 409,
  comment_thread_already_sent: 409,
  document_link_busy: 409,
  document_locked: 409,
  document_review_state_invalid: 409,
  document_too_large: 413,
  board_too_large: 413,
  document_too_large_for_agent: 413,
  expected_json_object: 415,
  document_send_not_available: 501,
  resume_not_available: 501,
  label_unknown: 409,
  label_mismatch: 409,
  spot_check_not_found: 404,
  run_refused: 409,
  run_failed: 502,
  review_route_limit: 409,
  review_router_invalid: 409,
  web_login_not_configured: 503,
  web_rate_limited: 429,
  comment_send_rate_limited: 429,
  web_assets_missing: 503,
  document_send_failed: 503,
  export_format_unsupported: 400,
  export_sign_in_required: 403,
  export_not_found: 404,
  export_rate_limited: 429,
  export_too_large: 413,
  export_failed: 502,
  export_renderer_unavailable: 503,
} satisfies Record<string, number>;

/** At most this many board-format problems go in a response. */
const MAX_PROBLEMS = 50;

/**
 * The code and status for an error. Unknown errors are logged by name only (their text may carry user content).
 * A BoardFormatError also carries its `problems`: our own fixed text plus board ids and counts (format.ts),
 * never a path, URL or file text.
 */
export function errorCode(
  err: unknown,
  fallback?: keyof typeof STATUS,
): { code: string; status: number; requestId?: string; problems?: string[] } {
  if (err instanceof BoardFormatError) {
    return {
      code: "board_format_invalid",
      status: STATUS.board_format_invalid,
      problems: err.problems.slice(0, MAX_PROBLEMS),
    };
  }
  if (err instanceof RateLimitError) return { code: "web_rate_limited", status: STATUS.web_rate_limited };
  const message = err instanceof Error ? err.message : "";
  if (Object.hasOwn(STATUS, message)) return { code: message, status: (STATUS as Record<string, number>)[message] };
  const requestId = randomUUID();
  webLog.error({ requestId, errorName: err instanceof Error ? err.name : typeof err }, "web request failed");
  if (fallback) return { code: fallback, status: STATUS[fallback] };
  return { code: "internal_error", status: 500, requestId };
}

export function isJsonObject(body: unknown): body is Record<string, unknown> {
  return !!body && typeof body === "object" && !Array.isArray(body) && !(body instanceof URLSearchParams);
}
