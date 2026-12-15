/**
 * GET /d/api/<documentId>/events: live changes to one document as
 * Server-Sent Events, for the document page.
 *
 * - Auth: the page API's web session (member or guest cookie; a member's
 *   share token in `x-wardby-share` raises access as on every API call). A
 *   visitor without a session gets 401 `web_session_required`; read access
 *   is required at open (404/403 otherwise). GET only, so no CSRF; the
 *   transport's host and Origin rules apply as to every request.
 * - Frames: `retry: 3000`, `hello`, then `thread` | `comment` | `version` |
 *   `share` | `review` events whose data is `{documentId, kind}` only — never titles,
 *   Markdown, comment bodies or names (the client refetches through the
 *   access-checked API). `status` and `resync` follow the documents bus's
 *   LISTEN connection, as on the Viewer stream.
 * - A plan document's stream also carries the `review` and `version` events of
 *   the other documents in its plan set (for the plan bar; a native option set's
 *   member, those of the other options of its set), each only after
 *   checking that the document is still in the set and that this viewer can
 *   read it — a share-link guest hears only about documents they can open.
 * - A member's stream on a document in a project's stage also carries `parts` (data `{}`, nothing else) when that
 *   project changes (core/projects/events.ts: its state, a stage's state, a new stage or set, a document joining a
 *   stage's set, a version or review of any of its documents, a pin or a marker) or a run starts, moves or ends that
 *   works for it (project-follow.ts projectsOfRun), so the page refetches its side bar, "Parts of this feature".
 *   Checked against the database per event and coalesced as the work stream's are (work-events.ts coalescedChecks),
 *   at most one per `partsThrottleMs` (the work stream's 2 s). The project followed is read again each heartbeat. A
 *   guest hears none (the parts list is members only, api.ts).
 * - Every heartbeat re-validates the session without refreshing it (expired,
 *   idle, revoked share link, disabled user) and the viewer's read access;
 *   any failure ends the stream. The heartbeat is not activity, but the
 *   page's refetches after an event (`GET /d/api/<id>`) are ordinary
 *   requests that touch the session, so an active document keeps it alive.
 * - At most MAX_STREAMS_PER_SESSION open streams per web session (the next
 *   one answers 429 `web_rate_limited`); all end on server shutdown.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { documentAccess, requireDocumentAccess, type Viewer } from "../core/documents/access.js";
import type { DocumentEvent, DocumentEventBus } from "../core/documents/events.js";
import type { ProjectEventBus } from "../core/projects/events.js";
import { openSseStream } from "../mcp/transport/sse-stream.js";
import { SSE_MAX_BUFFERED_BYTES } from "../viewer/http.js";
import { SSE_HEARTBEAT_MS } from "../viewer/limits.js";
import type { ViewerEventBus } from "../viewer/event-bus.js";
import { requestViewer, resolveContext, type WebDeps } from "./context.js";
import { projectOfDocument, projectsOfRun } from "./project-follow.js";
import { coalescedChecks, WORK_CHANGED_MIN_MS } from "./work-events.js";

/** Open document streams one web session may hold (tabs on documents); documented in docs/documents.md. */
export const MAX_STREAMS_PER_SESSION = 5;

export interface DocumentStreams {
  readonly bus: DocumentEventBus;
  /** Project events (the side bar's `parts`, and the work stream); absent = none are followed. */
  readonly projects?: ProjectEventBus;
  /** Run events (the Viewer bus): the side bar's `parts`, and the work stream; absent = none are followed. */
  readonly runs?: ViewerEventBus;
  /** The fewest milliseconds between two `parts` frames on one stream. */
  readonly partsThrottleMs: number;
  readonly heartbeatMs: number;
  readonly maxBufferedBytes: number;
  readonly maxPerSession: number;
  /** Open streams per web session id. */
  readonly perSession: Map<string, number>;
  readonly closers: Set<() => void>;
  /** Ends every open stream (server shutdown). */
  closeStreams(): void;
}

export function createDocumentStreams(options: {
  bus: DocumentEventBus;
  projects?: ProjectEventBus;
  runs?: ViewerEventBus;
  partsThrottleMs?: number; // tests
  heartbeatMs?: number; // tests
  maxBufferedBytes?: number; // tests
  maxPerSession?: number; // tests
}): DocumentStreams {
  const closers = new Set<() => void>();
  return {
    bus: options.bus,
    ...(options.projects ? { projects: options.projects } : {}),
    ...(options.runs ? { runs: options.runs } : {}),
    partsThrottleMs: options.partsThrottleMs ?? WORK_CHANGED_MIN_MS,
    heartbeatMs: options.heartbeatMs ?? SSE_HEARTBEAT_MS,
    maxBufferedBytes: options.maxBufferedBytes ?? SSE_MAX_BUFFERED_BYTES,
    maxPerSession: options.maxPerSession ?? MAX_STREAMS_PER_SESSION,
    perSession: new Map(),
    closers,
    closeStreams() {
      for (const close of [...closers]) close();
    },
  };
}

/** Events of the other documents of a plan set that the page's plan bar follows. */
const SET_EVENT_KINDS = new Set<DocumentEvent["kind"]>(["review", "version"]);

/** The set the page's bar shows (api.ts documentPayload): a plan by its plan set, else a native option set. */
type BarSet = { planSetId: string } | { planSetId: null; setId: string };

function barSetOf(doc: { planSetId: string | null; setId: string | null } | null): BarSet | null {
  if (doc?.planSetId) return { planSetId: doc.planSetId };
  return doc?.setId ? { planSetId: null, setId: doc.setId } : null;
}

const sameSet = (a: BarSet | null, b: BarSet) =>
  a !== null && (b.planSetId !== null ? a.planSetId === b.planSetId : "setId" in a && a.setId === b.setId);

/** Whether another document is in the stream's set and the viewer can read it (checked per event, never cached). */
async function inSetAndReadable(deps: WebDeps, set: BarSet, documentId: string, viewer: Viewer) {
  try {
    const doc = await deps.db.document.findUnique({
      where: { id: documentId },
      select: { planSetId: true, setId: true },
    });
    if (!sameSet(barSetOf(doc), set)) return false;
    return (await documentAccess(deps.db, documentId, viewer)) !== "none";
  } catch {
    return false;
  }
}

export async function openDocumentStream(
  req: IncomingMessage,
  res: ServerResponse,
  documentId: string,
  deps: WebDeps,
): Promise<void> {
  const streams = deps.events;
  if (!streams) throw new Error("not_found");
  const ctx = await resolveContext(req, deps);
  if (ctx.kind === "none") throw new Error("web_session_required");
  const viewer = await requestViewer(req, deps, ctx);
  await requireDocumentAccess(deps.db, documentId, viewer, "read");
  const barSet = barSetOf(
    await deps.db.document.findUnique({ where: { id: documentId }, select: { planSetId: true, setId: true } }),
  );
  // The set's document ids, a cheap pre-filter ahead of the per-event check (which still decides). Refreshed
  // on the stream's own events and each heartbeat, so a document that joins the set is followed soon after.
  let setIds = new Set<string>();
  const refreshSetIds = async () => {
    if (!barSet) return;
    try {
      const where = barSet.planSetId !== null ? { planSetId: barSet.planSetId } : { setId: barSet.setId };
      const rows = await deps.db.document.findMany({ where, select: { id: true } });
      setIds = new Set(rows.map((r) => r.id));
    } catch {
      // Keep the previous snapshot.
    }
  };
  await refreshSetIds();
  // The project the side bar shows (members only), read again each heartbeat: a set that becomes a stage is followed.
  let projectId: string | null = null;
  const refreshProject = async () => {
    if (viewer.kind !== "principal") return;
    try {
      projectId = await projectOfDocument(deps.db, documentId);
    } catch {
      // Keep the previous one.
    }
  };
  await refreshProject();
  const sessionId = ctx.session.id;
  const open = streams.perSession.get(sessionId) ?? 0;
  if (open >= streams.maxPerSession) throw new Error("web_rate_limited");

  const stream = openSseStream(req, res, {
    heartbeatMs: streams.heartbeatMs,
    maxBufferedBytes: streams.maxBufferedBytes,
    beforeHeartbeat: async () => {
      void refreshSetIds();
      void refreshProject();
      const now = await resolveContext(req, deps, { touch: false });
      if (now.kind === "none" || now.session.id !== sessionId) return false;
      return (await documentAccess(deps.db, documentId, await requestViewer(req, deps, now))) !== "none";
    },
  });
  if (!stream) return;
  streams.perSession.set(sessionId, open + 1);
  stream.onEnd(() => {
    const left = (streams.perSession.get(sessionId) ?? 1) - 1;
    if (left > 0) streams.perSession.set(sessionId, left);
    else streams.perSession.delete(sessionId);
  });

  stream.send(`event: hello\ndata: ${JSON.stringify({ connected: streams.bus.connected() })}\n\n`);
  // Ids and a kind only: the bus schema allows nothing else.
  const forward = (event: DocumentEvent) =>
    stream.send(
      `event: ${event.kind}\ndata: ${JSON.stringify({ documentId: event.documentId, kind: event.kind })}\n\n`,
    );
  // Events pass through one queue, so a plan-set event checked against the database keeps its place.
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (task: () => void | Promise<void>) => {
    queue = queue.then(task).catch(() => undefined);
  };
  stream.onEnd(
    streams.bus.subscribe((event) => {
      if (event.documentId === documentId) {
        return enqueue(async () => {
          forward(event);
          if (event.kind === "version") await refreshSetIds();
        });
      }
      if (!barSet || !SET_EVENT_KINDS.has(event.kind) || !setIds.has(event.documentId)) return;
      enqueue(async () => {
        if (await inSetAndReadable(deps, barSet, event.documentId, viewer)) forward(event);
      });
    }),
  );
  /** `parts` when the side bar's project changes: throttled, the last change never lost (as the work stream). */
  function followProject() {
    if (!streams || (!streams.projects && !streams.runs)) return;
    let lastSent = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const sendParts = () => {
      timer = null;
      lastSent = Date.now();
      stream!.send("event: parts\ndata: {}\n\n");
    };
    const parts = () => {
      if (timer) return;
      const wait = lastSent + streams.partsThrottleMs - Date.now();
      if (wait <= 0) sendParts();
      else timer = setTimeout(sendParts, wait);
    };
    stream!.onEnd(() => {
      if (timer) clearTimeout(timer);
    });
    const consider = coalescedChecks<string>({
      check: async (runIds) => {
        const followed = projectId;
        if (!followed) return false;
        for (const runId of runIds) if ((await projectsOfRun(deps.db, runId)).includes(followed)) return true;
        return false;
      },
      key: (runId) => runId,
      skip: () => timer !== null,
      onYes: parts,
    });
    if (streams.projects) {
      stream!.onEnd(
        streams.projects.subscribe((event) => {
          if (projectId !== null && event.projectId === projectId) parts();
        }),
      );
    }
    if (streams.runs) {
      stream!.onEnd(
        streams.runs.subscribe((event) => {
          if (event.kind === "run" && projectId !== null) consider(event.runId);
        }),
      );
    }
  }
  stream.onEnd(
    streams.bus.onState((live) => {
      stream.send(`event: status\ndata: ${JSON.stringify({ connected: live })}\n\n`);
      if (live) stream.send("event: resync\ndata: {}\n\n");
    }),
  );
  if (viewer.kind === "principal") followProject();
  const close = () => stream.close();
  streams.closers.add(close);
  stream.onEnd(() => streams.closers.delete(close));
}
