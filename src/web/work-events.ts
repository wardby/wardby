/**
 * GET /web/api/work/events: one live stream per viewer for the work index and project view (spec §2c).
 *
 * - Auth: a member's web session (none = 401 `web_session_required`, a share-link guest = 404 `not_found`). GET
 *   only, so no CSRF; the transport's host and Origin rules apply as to every request.
 * - Frames: `retry: 3000`, `hello`, then `event: changed` with data `{}`, never anything else: no ids, titles,
 *   names or run details. The page refetches through the access-checked work API.
 * - A `changed` is sent for a document event (version, review, share) about a document this viewer can read,
 *   or a Viewer `run` event for a run that is a working candidate (working.ts setsWorkedOnByRun) for a set this
 *   viewer reads at least one document of. Checked per event against the database, never cached. A bus that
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
import { setsWorkedOnByRun } from "../core/work/working.js";
import { openSseStream } from "../mcp/transport/sse-stream.js";
import type { ViewerEvent } from "../viewer/api-schema.js";
import type { ViewerEventBus } from "../viewer/event-bus.js";
import { resolveContext, type WebDeps } from "./context.js";
import type { DocumentStreams } from "./events.js";

/** The fewest milliseconds between two `changed` frames on one stream (spec: at most one per 2 s). */
export const WORK_CHANGED_MIN_MS = 2000;

/** Document event kinds that can change what the index shows. */
const DOCUMENT_KINDS = new Set<DocumentEvent["kind"]>(["version", "review", "share"]);

export interface WorkStreams {
  /** The document streams: their bus, per-session count, limits and shutdown are shared. */
  readonly documents: DocumentStreams;
  /** Run events (the Viewer bus); absent = only document events are followed. */
  readonly runs?: ViewerEventBus;
  readonly throttleMs: number;
}

export function createWorkStreams(options: {
  documents: DocumentStreams;
  runs?: ViewerEventBus;
  throttleMs?: number; // tests
}): WorkStreams {
  return {
    documents: options.documents,
    ...(options.runs ? { runs: options.runs } : {}),
    throttleMs: options.throttleMs ?? WORK_CHANGED_MIN_MS,
  };
}

async function readsDocument(db: PrismaClient, documentId: string, viewer: Viewer): Promise<boolean> {
  try {
    return (await documentAccess(db, documentId, viewer)) !== "none";
  } catch {
    return false;
  }
}

/** Whether the run is working on a set this viewer reads at least one document of. */
async function readsRunSet(db: PrismaClient, runId: string, viewer: Viewer): Promise<boolean> {
  try {
    const setIds = await setsWorkedOnByRun(db, runId);
    if (setIds.length === 0) return false;
    const docs = await db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true } });
    for (const d of docs) if ((await documentAccess(db, d.id, viewer)) !== "none") return true;
    return false;
  } catch {
    return false;
  }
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
  // While a `changed` is already due, an event adds nothing, so its check is skipped.
  const consider = (check: () => Promise<boolean>) => {
    if (timer) return;
    void check().then((yes) => {
      if (yes) changed();
    });
  };

  const live = () => streams.bus.connected() && (work.runs ? work.runs.connected() : true);
  stream.send(`event: hello\ndata: ${JSON.stringify({ connected: live() })}\n\n`);
  stream.onEnd(
    streams.bus.subscribe((event) => {
      if (DOCUMENT_KINDS.has(event.kind)) consider(() => readsDocument(deps.db, event.documentId, viewer));
    }),
  );
  stream.onEnd(streams.bus.onState((up) => up && changed()));
  if (work.runs) {
    const runs = work.runs;
    stream.onEnd(
      runs.subscribe((event: ViewerEvent) => {
        if (event.kind === "run") consider(() => readsRunSet(deps.db, event.runId, viewer));
      }),
    );
    stream.onEnd(runs.onState((up) => up && changed()));
  }
  const close = () => stream.close();
  streams.closers.add(close);
  stream.onEnd(() => streams.closers.delete(close));
}
