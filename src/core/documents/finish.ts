/**
 * Finish (#721): the author closes working material the next stage reads, without review. The document's own agent
 * (doc_finish) or the person who owns it (finish_document) moves a draft to `finished` with one `finished` event,
 * which the review router is told about as it is told about a submit. Refused with document_finish_refused and a
 * reason (`cause`, review.ts finishRefusal). A new version of a finished document takes it back to draft
 * (review.ts recomputeAfterPublish, `reworked`).
 *
 * The action follows review.ts: one Serializable transaction that reads the document, its placement and whether it
 * was ever submitted, checks, and records the event; live pages and the review hooks are told after the commit. A
 * finish and a submit racing on one document cannot both land: one sees the other's write and is refused.
 *
 * Secrets: the note is redacted by exact value against the document agent's secret values before the transaction
 * (storedNote); errors are codes and reasons, never text.
 */
import type { FinishThen } from "./start-over.js";
import type { Prisma, PrismaClient } from "#prisma";
import { atLeast } from "../grants.js";
import { documentAccess, requireDocumentAccess, type Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { briefHandoffs, isBriefShape } from "./brief-handoff.js";
import { briefLiveProject } from "./next-stage.js";
import { liveAgentWhere } from "../live-agent.js";
import { mayStopRunOf, stopRun } from "../stop-run.js";
import type { Executor } from "../../providers/executor/types.js";
import { runReviewHooks } from "./review-hooks.js";
import {
  actionTime,
  finishRefusal,
  getReviewView,
  inReviewTx,
  readReview,
  record,
  storedNote,
  type Cipher,
  type FinishRefusal,
  type ReviewView,
} from "./review.js";

export type { FinishRefusal } from "./review.js";

/** What each refusal means, for the agent tool and MCP alike (the same words on both paths). */
export const FINISH_REFUSAL_TEXT: Record<FinishRefusal, string> = {
  gate: "The document is in a gate set: a person decides it, so an agent cannot finish it.",
  submitted: "The document was submitted for review: once people were asked, only people move it.",
  state: "Only a draft can be finished.",
  author: "Only the document's own agent, or the person who owns it, can finish it.",
  plan: "A plan's documents are never finished: their approval is a person's decision. Only a report's documents (review \"none\") can be.",
  status_page: "A status page reports progress and is never finished.",
  too_late:
    "Too late to take it back: the next stage is already being written (or the run choosing it is going, and you may not stop it). Stop the work instead.",
  not_needed:
    "Only a finished brief that nothing started from (its router's run started no agent, or the hand-off was refused) is sent on again; this one's hand-off did not end that way.",
  project_running:
    'The project this brief started is still running. Say what happens to it: then "keep" keeps going (the stage running now continues as is; stages after it use this version); then "redo" with redoFrom, a setId of get_document finishStages, keeps the stages before that one and builds it and the ones after it again from this version; then "start_over" stops everything and starts over from this version.',
  stage:
    "Redo names a stage of the project this brief started (get_document finishStages, the stages so far): this one is not.",
};

/** The refusal reason of a document_finish_refused error, or null for any other error. */
export function finishRefusalOf(err: unknown): FinishRefusal | null {
  if (!(err instanceof Error) || err.message !== "document_finish_refused") return null;
  return typeof err.cause === "string" && err.cause in FINISH_REFUSAL_TEXT ? (err.cause as FinishRefusal) : null;
}

type Tx = Prisma.TransactionClient;

/**
 * The finish write itself, inside the caller's review transaction (review.ts inReviewTx): one `finished` event at the
 * current version, from a draft (or a finished document, which stays finished and records the version it was finished
 * at). Returns the event id, or null when the document is in any other state (nothing is written). Callers check who
 * may finish before (finishDocument's finishRefusal; a report publish, plans/publish.ts, for its own documents).
 */
export async function recordFinished(
  tx: Tx,
  input: { documentId: string; viewer: Viewer; note?: string | null; then?: FinishThen },
): Promise<string | null> {
  const { doc, rule, lastEventAt } = await readReview(tx, input.documentId);
  if (doc.reviewState !== "draft" && doc.reviewState !== "finished") return null;
  return record(tx, {
    documentId: doc.id,
    viewer: input.viewer,
    kind: "finished",
    from: doc.reviewState,
    to: "finished",
    versionNumber: rule.currentVersion,
    at: await actionTime(tx, lastEventAt),
    note: input.note ?? null,
    // The owner's choice about the brief's running project, with the finish it is for (#721 R16 4.3).
    ...(input.then ? { then: input.then } : {}),
  });
}

export async function finishDocument(
  db: PrismaClient,
  cipher: Cipher,
  input: {
    documentId: string;
    viewer: Viewer;
    note?: string;
    then?: FinishThen;
    /**
     * Whether the brief's project was running when its owner chose (start-over.ts, which may have stopped it since).
     * Absent: read now. `then` is recorded only when it was (#721 R16 I2).
     */
    projectRan?: boolean;
  },
): Promise<ReviewView> {
  const { viewer } = input;
  // No access at all is document_not_found, as everywhere: a refusal never confirms a document exists.
  const doc = await requireDocumentAccess(db, input.documentId, viewer, "read");
  // A person finishing a brief whose project still runs chooses first (#721 critic check G4, start-over.ts): keep it
  // running, or stop it and start over. An agent cannot stop work: its finish keeps the project (the hook holds it).
  if (
    viewer.kind === "principal" &&
    input.then === undefined &&
    doc.reviewState === "draft" &&
    isBriefShape(doc) &&
    (await briefLiveProject(db, doc.id)) !== null
  )
    throw new Error("document_finish_refused", { cause: "project_running" });
  // The choice is recorded only where it was one (#721 R16 I2): a person's finish of a brief draft whose project ran.
  // A then sent with nothing running (it ended, or never started) finishes as a plain finish and says nothing of it.
  const recordThen =
    input.then !== undefined &&
    viewer.kind === "principal" &&
    doc.reviewState === "draft" &&
    isBriefShape(doc) &&
    (input.projectRan ?? (await briefLiveProject(db, doc.id)) !== null)
      ? input.then
      : undefined;
  const note = await storedNote(db, cipher, doc.agentId, input.note);
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      const access = await documentAccess(tx, input.documentId, viewer);
      if (access === "none") throw new Error("document_not_found");
      const { doc: row } = await readReview(tx, input.documentId);
      // Read in this transaction, so a submit that commits first refuses this finish (and the other way round).
      const submitted =
        viewer.kind === "agent" &&
        (await tx.documentReviewEvent.findFirst({
          where: { documentId: row.id, kind: "submitted" },
          select: { id: true },
        })) !== null;
      const refusal = finishRefusal({ viewer, access, doc: row, submitted });
      if (refusal) throw new Error("document_finish_refused", { cause: refusal });
      // The document's own agent still needs write on it now.
      if (viewer.kind === "agent" && !atLeast("document", access, "write")) throw new Error("document_access_denied");
      // finishRefusal leaves only a draft here, so the write always records.
      const eventId = await recordFinished(tx, {
        documentId: row.id,
        viewer,
        note,
        ...(recordThen ? { then: recordThen } : {}),
      });
      if (eventId) eventIds.push(eventId);
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  await runReviewHooks(db, {
    documentId: input.documentId,
    eventIds,
    actorId: viewer.kind === "principal" ? viewer.principalId : null,
  });
  return getReviewView(db, input.documentId, viewer, cipher);
}

/**
 * Send on again (#721 proposal 1): a finished brief whose router's run on its newest finish ended having
 * started no agent is finished again, which the router is told about as it was told about the first finish. Finish's
 * own permission (the person who owns it); refused with document_finish_refused `not_needed` for any other hand-off
 * (still deciding, or it started an agent), and `state` for a document that is not finished. No text is written: the
 * new `finished` event carries no note.
 */
export async function handToRouterAgain(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer },
): Promise<ReviewView> {
  const { viewer } = input;
  await requireDocumentAccess(db, input.documentId, viewer, "read");
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      const access = await documentAccess(tx, input.documentId, viewer);
      if (access === "none") throw new Error("document_not_found");
      const { doc: row } = await readReview(tx, input.documentId);
      // Finish's own rule, as if it were still a draft: only who could finish it may hand it again.
      const refusal = finishRefusal({ viewer, access, doc: { ...row, reviewState: "draft" }, submitted: false });
      if (refusal || viewer.kind !== "principal")
        throw new Error("document_finish_refused", { cause: refusal ?? "author" });
      if (row.reviewState !== "finished") throw new Error("document_finish_refused", { cause: "state" });
      const handoff = (
        await briefHandoffs(tx as unknown as PrismaClient, [
          { id: row.id, reviewState: row.reviewState, setId: row.setId, planSetId: row.planSetId },
        ])
      ).get(row.id);
      if (!handoff?.nothing) throw new Error("document_finish_refused", { cause: "not_needed" });
      const eventId = await recordFinished(tx, { documentId: row.id, viewer, note: null });
      if (eventId) eventIds.push(eventId);
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  await runReviewHooks(db, {
    documentId: input.documentId,
    eventIds,
    actorId: viewer.kind === "principal" ? viewer.principalId : null,
  });
  return getReviewView(db, input.documentId, viewer, cipher);
}

/** The routing job outcome a take-back writes on a pending job, so the router never starts from it. */
export const TAKEN_BACK = "taken_back";

/** Job outcomes that already started nothing (a refusal or a superseded verdict): a take-back leaves them as they are. */
const CANCELLED_ALREADY = new Set([
  "superseded",
  "awaiting_verdicts",
  "review_route_limit",
  "review_router_invalid",
  "run_refused",
  "run_failed",
  "route_failed",
  "work_parked",
]);

/**
 * "Take it back" after Finish (#721 recovery 3): a finished brief whose hand-off has not produced work yet goes back
 * to a draft its owner can edit, with a `taken_back` event in its history.
 *
 * "Not produced work yet" is exactly (brief-handoff.ts): the newest finish's routing job has started no agent, that
 * is, no run has its router run as parent. Then:
 * - a job not claimed yet (no outcome, or queued for its work's router slot) is marked `taken_back`, so it never
 *   starts; one being started at that moment (starting, combined into a starting job, or leased by a settle) is
 *   refused `too_late`, since the start records its run without looking again;
 * - a router run still going is stopped, with its children, when the person may stop it (stop_run's rule,
 *   mayStopRunOf) and an executor is given; otherwise the take-back is refused `too_late`, as it is once an agent
 *   started;
 * - a router run that ended having started nothing needs nothing more.
 * Finish's own permission (the person who owns it). Refused with document_finish_refused: `state` when it is not a
 * finished brief, `too_late` as above. No text is written: the event carries no note.
 */
export async function takeBackFinish(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; executor?: Pick<Executor, "stop" | "removeRetainedRounds"> },
): Promise<ReviewView> {
  const { viewer } = input;
  await requireDocumentAccess(db, input.documentId, viewer, "read");
  const row = await db.document.findUnique({
    where: { id: input.documentId },
    select: { id: true, reviewState: true, setId: true, planSetId: true, routerAgentId: true },
  });
  if (!row) throw new Error("document_not_found");
  if (viewer.kind !== "principal") throw new Error("document_finish_refused", { cause: "author" });
  const access = await documentAccess(db, row.id, viewer);
  if (access !== "owner") throw new Error("document_finish_refused", { cause: "author" });
  if (row.reviewState !== "finished" || row.setId !== null || row.planSetId !== null || row.routerAgentId === null)
    throw new Error("document_finish_refused", { cause: "state" });
  const handoff = (await briefHandoffs(db, [row])).get(row.id) ?? null;
  if (handoff && (handoff.started || handoff.agent)) throw new Error("document_finish_refused", { cause: "too_late" });
  // The router's run, if it is still going: stopped when the person may, else too late.
  let stoppedRunId: string | null = null;
  if (handoff?.routerRunId && !handoff.nothing) {
    const stopped = await stopIfAllowed(db, viewer, input.executor, handoff.routerRunId, TAKEN_BACK_STOP_REASON);
    if (stopped === "refused") throw new Error("document_finish_refused", { cause: "too_late" });
    if (stopped === "stopped") stoppedRunId = handoff.routerRunId;
  }
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      const { doc, rule, lastEventAt } = await readReview(tx, row.id);
      if (doc.reviewState !== "finished") throw new Error("document_finish_refused", { cause: "state" });
      // The newest finish's job, if any: one not claimed yet (no outcome, or queued for its work's router slot) is
      // cancelled; one being started right now (starting, or leased by a settle) is too late, since the start
      // records its run without looking again.
      const finish = await tx.documentReviewEvent.findFirst({
        where: { documentId: doc.id, kind: "finished" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      });
      const job = finish
        ? await tx.reviewJob.findFirst({
            where: { reviewEventId: finish.id },
            select: { id: true, outcome: true, routerRunId: true },
          })
        : null;
      // A job that started its run: fine only when this take-back stopped that run, or the run has ended having
      // started no agent. The hand-off above was read before this transaction, so a job that moved from starting to
      // started in between (its run going, nothing stopped) is caught here and refused, never taken back under it.
      if (job?.outcome === "started" && (!job.routerRunId || job.routerRunId !== stoppedRunId)) {
        const run = job.routerRunId
          ? await tx.run.findUnique({ where: { id: job.routerRunId }, select: { status: true } })
          : null;
        const child = job.routerRunId
          ? await tx.run.findFirst({ where: { parentRunId: job.routerRunId }, select: { id: true } })
          : null;
        if (!run || run.status === "pending" || run.status === "running" || child)
          throw new Error("document_finish_refused", { cause: "too_late" });
      }
      if (job && job.outcome !== "started") {
        const cancelled = await tx.reviewJob.updateMany({
          where: { id: job.id, OR: [{ outcome: null }, { outcome: "queued" }] },
          data: { outcome: TAKEN_BACK, settleUntil: null },
        });
        if (cancelled.count === 0 && job.outcome !== TAKEN_BACK && !CANCELLED_ALREADY.has(job.outcome ?? ""))
          throw new Error("document_finish_refused", { cause: "too_late" });
      }
      // No job yet (the review hook writes it after the finish commits): one is written now, already taken back, so
      // the hook's claim of this finish finds it taken (ReviewJob.reviewEventId is unique) and starts nothing.
      if (finish && !job)
        await tx.reviewJob.create({
          data: {
            reviewEventId: finish.id,
            documentId: doc.id,
            setId: null,
            routerAgentId: row.routerAgentId as string,
            startedById: viewer.principalId,
            outcome: TAKEN_BACK,
          },
        });
      const eventId = await record(tx, {
        documentId: doc.id,
        viewer,
        kind: "taken_back",
        from: "finished",
        to: "draft",
        versionNumber: rule.currentVersion,
        at: await actionTime(tx, lastEventAt),
      });
      eventIds.push(eventId);
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  return getReviewView(db, input.documentId, viewer, cipher);
}

/** The reason recorded on a router run a take-back stopped (fixed words). */
export const TAKEN_BACK_STOP_REASON = "Its brief was taken back by its owner before the router started any agent.";

/** The reason recorded on the runs "Stop the work…" on a brief stopped (fixed words). */
export const HANDOFF_STOP_REASON = "Its brief's owner stopped the work its router started.";

/**
 * Stops one run when it is still going and the person may stop it (stop_run's rule, mayStopRunOf: visible to them,
 * then execute on its agent). "done" when it was not going; "refused" when it is going and they may not, or no
 * executor is given. stopRun stops the run's in-flight children with it: `children` lists the ones it stopped.
 */
export async function stopIfAllowed(
  db: PrismaClient,
  viewer: Extract<Viewer, { kind: "principal" }>,
  executor: Pick<Executor, "stop" | "removeRetainedRounds"> | undefined,
  runId: string,
  reason: string,
  via: "stop_run" | "stop_work" = "stop_run",
  stoppedChildren?: string[],
): Promise<"stopped" | "done" | "refused"> {
  const run = await db.run.findUnique({
    where: { id: runId },
    select: { status: true, agentId: true, triggeredById: true },
  });
  if (!run || (run.status !== "pending" && run.status !== "running")) return "done";
  const agent = await db.agent.findUnique({
    where: liveAgentWhere({ id: run.agentId }),
    select: { id: true, ownerId: true },
  });
  const decision = agent
    ? await mayStopRunOf(db, agent, viewer.actsFor ?? [viewer.principalId], {
        triggeredById: run.triggeredById,
        principalId: viewer.principalId,
      })
    : null;
  if (!executor || !decision?.allowed) return "refused";
  const result = await stopRun({ db, executor, runId, stoppedBy: viewer.principalId, reason, via });
  stoppedChildren?.push(...result.stoppedChildRunIds);
  return "stopped";
}

/**
 * "Stop the work…" on a finished brief whose router already started an agent (#721 recovery 3, the too-late case):
 * the runs the router started that are still going are stopped first, each only when the person may stop it
 * (stop_run's rule), then the router's run, which (as stop_run on it would) also stops anything it started that is
 * still going. The counts are the runs really stopped, and the ones still going that could not be. The brief stays finished: its history keeps the hand-off. The person who owns the brief only;
 * refused with document_finish_refused `state` when it is not a finished brief, `not_needed` when its hand-off
 * started nothing. Returns the review and how many runs it stopped and could not stop. No text is written.
 */
export async function stopHandoff(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; executor?: Pick<Executor, "stop" | "removeRetainedRounds"> },
): Promise<{ view: ReviewView; runsStopped: number; runsNotStopped: number }> {
  const { viewer } = input;
  await requireDocumentAccess(db, input.documentId, viewer, "read");
  const row = await db.document.findUnique({
    where: { id: input.documentId },
    select: { id: true, reviewState: true, setId: true, planSetId: true },
  });
  if (!row) throw new Error("document_not_found");
  if (viewer.kind !== "principal" || (await documentAccess(db, row.id, viewer)) !== "owner")
    throw new Error("document_finish_refused", { cause: "author" });
  if (row.reviewState !== "finished" || row.setId !== null || row.planSetId !== null)
    throw new Error("document_finish_refused", { cause: "state" });
  const handoff = (await briefHandoffs(db, [row])).get(row.id) ?? null;
  if (!handoff?.routerRunId || !(handoff.agent || handoff.started))
    throw new Error("document_finish_refused", { cause: "not_needed" });
  // The runs the router started first, each only when the person may stop it; then the router's own run. Stopping
  // the router's run also stops what it started that is still going (stop_run's own cascade, as stop_run on the
  // router would): the counts are what was really stopped and what is still going afterwards.
  const children = await db.run.findMany({
    where: { parentRunId: handoff.routerRunId, status: { in: ["pending", "running"] } },
    select: { id: true },
  });
  const stopped = new Set<string>();
  const refused = new Set<string>();
  for (const { id } of children) {
    const r = await stopIfAllowed(db, viewer, input.executor, id, HANDOFF_STOP_REASON, "stop_work");
    if (r === "stopped") stopped.add(id);
    else if (r === "refused") refused.add(id);
  }
  const cascade: string[] = [];
  const router = await stopIfAllowed(
    db,
    viewer,
    input.executor,
    handoff.routerRunId,
    HANDOFF_STOP_REASON,
    "stop_work",
    cascade,
  );
  if (router === "stopped") stopped.add(handoff.routerRunId);
  else if (router === "refused") refused.add(handoff.routerRunId);
  for (const id of cascade) {
    stopped.add(id);
    refused.delete(id);
  }
  const runsStopped = stopped.size;
  const runsNotStopped = refused.size;
  await notifyDocumentChange(db, input.documentId, "review");
  return { view: await getReviewView(db, input.documentId, viewer, cipher), runsStopped, runsNotStopped };
}
