/**
 * GET /web/api/work/events: one live stream per viewer for the work index and project view (spec §2c).
 *
 * - Auth: a member's web session (none = 401 `web_session_required`, a share-link guest = 404 `not_found`). GET
 *   only, so no CSRF; the transport's host and Origin rules apply as to every request.
 * - Frames: `retry: 3000`, `hello`, then `event: changed` with data `{}`, never anything else: no ids, titles,
 *   names or run details. The page refetches through the access-checked work API.
 * - A `changed` is sent for a document event (version, review, share) about a document this viewer can read; a
 *   project event (core/projects/events.ts: its state, a stage's state, a new stage or set, a document joining a
 *   stage's set, a pin or a marker) about a project this viewer sees (project-follow.ts readsProject); or a Viewer
 *   `run` event for a run that is a working candidate (working.ts setsWorkedOnByRun) for a set this viewer reads at
 *   least one document of, or that works for a project this viewer sees (its own or a run's above it, so a router run
 *   that has written nothing yet counts). Checked against the database, never cached; one check at a time per
 *   stream, and events during a check are re-checked together once it ends (coalescedChecks). A bus that
 *   reconnects sends one too (events may have been missed).
 * - At most one `changed` per `throttleMs` (WORK_CHANGED_MIN_MS): an event inside the window schedules one at its
 *   end, so the last change is never lost.
 * - Every heartbeat re-validates the session without refreshing it; a failure ends the stream. The stream counts
 *   toward the session's MAX_STREAMS_PER_SESSION with the document streams (events.ts), and ends with them on
 *   server shutdown.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "../core/documents/access.js";
import type { DocumentEvent } from "../core/documents/events.js";
import type { ProjectEventBus } from "../core/projects/events.js";
import { setsWorkedOnByRun } from "../core/work/working.js";
import { openSseStream } from "../mcp/transport/sse-stream.js";
import type { ViewerEvent } from "../viewer/api-schema.js";
import type { ViewerEventBus } from "../viewer/event-bus.js";
import { resolveContext, type WebDeps } from "./context.js";
import type { DocumentStreams } from "./events.js";
import { projectsOfRun, readsProject } from "./project-follow.js";

/** The fewest milliseconds between two `changed` frames on one stream (spec: at most one per 2 s). */
export const WORK_CHANGED_MIN_MS = 2000;

/** Document event kinds that can change what the index shows. */
const DOCUMENT_KINDS = new Set<DocumentEvent["kind"]>(["version", "review", "share"]);

export interface WorkStreams {
  /** The document streams: their bus, per-session count, limits and shutdown are shared. */
  readonly documents: DocumentStreams;
  /** Run events (the Viewer bus); absent = no run events are followed. */
  readonly runs?: ViewerEventBus;
  /** Project events; absent = no project events are followed. */
  readonly projects?: ProjectEventBus;
  readonly throttleMs: number;
}

/** The work streams, hearing runs and projects on the document streams' buses unless given others (tests). */
export function createWorkStreams(options: {
  documents: DocumentStreams;
  runs?: ViewerEventBus;
  projects?: ProjectEventBus;
  throttleMs?: number; // tests
}): WorkStreams {
  const runs = options.runs ?? options.documents.runs;
  const projects = options.projects ?? options.documents.projects;
  return {
    documents: options.documents,
    ...(runs ? { runs } : {}),
    ...(projects ? { projects } : {}),
    throttleMs: options.throttleMs ?? WORK_CHANGED_MIN_MS,
  };
}

/** What an event asks about: a document (document events), a project (project events) or a run (Viewer run events). */
type Target =
  { kind: "document"; documentId: string } | { kind: "project"; projectId: string } | { kind: "run"; runId: string };
const targetKey = (t: Target) =>
  t.kind === "document" ? `d:${t.documentId}` : t.kind === "project" ? `p:${t.projectId}` : `r:${t.runId}`;

/**
 * Whether any of these targets concerns something the viewer reads: a document they can read, a project they see, or
 * a run working on a set they read at least one document of or for a project they see. Stops at the first yes; a
 * failure counts as no.
 */
async function readsAny(db: PrismaClient, targets: readonly Target[], viewer: Viewer): Promise<boolean> {
  try {
    const reads = async (documentId: string) => (await documentAccess(db, documentId, viewer)) !== "none";
    for (const t of targets) if (t.kind === "document" && (await reads(t.documentId))) return true;
    const projectIds = new Set<string>();
    for (const t of targets) if (t.kind === "project") projectIds.add(t.projectId);
    const setIds = new Set<string>();
    for (const t of targets) {
      if (t.kind !== "run") continue;
      const sets = await setsWorkedOnByRun(db, t.runId);
      for (const id of sets) setIds.add(id);
      for (const id of await projectsOfRun(db, t.runId, sets)) projectIds.add(id);
    }
    for (const id of projectIds) if (await readsProject(db, id, viewer)) return true;
    if (setIds.size === 0) return false;
    const docs = await db.document.findMany({ where: { setId: { in: [...setIds] } }, select: { id: true } });
    for (const d of docs) if (await reads(d.id)) return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * One stream's checks, coalesced: at most one runs at a time. Events that arrive while one runs only mark their
 * target (each once) for a single re-check afterwards, over all of them, so a burst of events starts at most two
 * checks and none is lost. `skip()` (a `changed` already due) starts nothing; a yes calls `onYes` and covers the
 * events marked meanwhile.
 */
export function coalescedChecks<T>(opts: {
  check: (batch: T[]) => Promise<boolean>;
  key: (target: T) => string;
  skip: () => boolean;
  onYes: () => void;
}): (target: T) => void {
  let inFlight = false;
  const pending = new Map<string, T>();
  const run = (batch: T[]) => {
    inFlight = true;
    void opts
      .check(batch)
      .catch(() => false)
      .then((yes) => {
        inFlight = false;
        if (yes) {
          pending.clear();
          opts.onYes();
        }
        if (pending.size === 0 || opts.skip()) {
          pending.clear();
          return;
        }
        const next = [...pending.values()];
        pending.clear();
        run(next);
      });
  };
  return (target) => {
    if (opts.skip()) return;
    if (inFlight) pending.set(opts.key(target), target);
    else run([target]);
  };
}

export async function openWorkStream(req: IncomingMessage, res: ServerResponse, deps: WebDeps): Promise<void> {
  const work = deps.workEvents;
  if (!work) throw new Error("not_found");
  const streams = work.documents;
  const ctx = await resolveContext(req, deps);
  if (ctx.kind === "none") throw new Error("web_session_required");
  if (ctx.kind !== "member") throw new Error("not_found");
  const viewer = ctx.viewer;
  const sessionId = ctx.session.id;
  const open = streams.perSession.get(sessionId) ?? 0;
  if (open >= streams.maxPerSession) throw new Error("web_rate_limited");

  const stream = openSseStream(req, res, {
    heartbeatMs: streams.heartbeatMs,
    maxBufferedBytes: streams.maxBufferedBytes,
    beforeHeartbeat: async () => {
      const now = await resolveContext(req, deps, { touch: false });
      return now.kind === "member" && now.session.id === sessionId;
    },
  });
  if (!stream) return;
  streams.perSession.set(sessionId, open + 1);
  stream.onEnd(() => {
    const left = (streams.perSession.get(sessionId) ?? 1) - 1;
    if (left > 0) streams.perSession.set(sessionId, left);
    else streams.perSession.delete(sessionId);
  });

  // The throttle: send now when the window has passed, else once at its end.
  let lastSent = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const sendChanged = () => {
    timer = null;
    lastSent = Date.now();
    stream.send("event: changed\ndata: {}\n\n");
  };
  const changed = () => {
    if (timer) return;
    const wait = lastSent + work.throttleMs - Date.now();
    if (wait <= 0) sendChanged();
    else timer = setTimeout(sendChanged, wait);
  };
  stream.onEnd(() => {
    if (timer) clearTimeout(timer);
  });
  // While a `changed` is already due, an event adds nothing, so its check is skipped; checks never overlap.
  const consider = coalescedChecks<Target>({
    check: (batch) => readsAny(deps.db, batch, viewer),
    key: targetKey,
    skip: () => timer !== null,
    onYes: changed,
  });

  const live = () =>
    streams.bus.connected() &&
    (work.runs ? work.runs.connected() : true) &&
    (work.projects ? work.projects.connected() : true);
  stream.send(`event: hello\ndata: ${JSON.stringify({ connected: live() })}\n\n`);
  stream.onEnd(
    streams.bus.subscribe((event) => {
      if (DOCUMENT_KINDS.has(event.kind)) consider({ kind: "document", documentId: event.documentId });
    }),
  );
  stream.onEnd(streams.bus.onState((up) => up && changed()));
  if (work.runs) {
    const runs = work.runs;
    stream.onEnd(
      runs.subscribe((event: ViewerEvent) => {
        if (event.kind === "run") consider({ kind: "run", runId: event.runId });
      }),
    );
    stream.onEnd(runs.onState((up) => up && changed()));
  }
  if (work.projects) {
    const projects = work.projects;
    stream.onEnd(projects.subscribe((event) => consider({ kind: "project", projectId: event.projectId })));
    stream.onEnd(projects.onState((up) => up && changed()));
  }
  const close = () => stream.close();
  streams.closers.add(close);
  stream.onEnd(() => streams.closers.delete(close));
}
