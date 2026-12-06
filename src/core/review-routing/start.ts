/**
 * Starts a router run for a review job (#646, spec §3.6, §5): one path for a review action and for request_work.
 * The persist transaction re-checks that the agent is still a router (review_router_invalid otherwise, and no run
 * is made) and any caller check, then records the run on the job and grants it read on the given documents, so the
 * run never exists without them. The job keeps its outcome: started, a refusal code, or route_failed when a
 * check or the dispatch throws (the error then propagates). Refusals are codes only.
 */
import type { PrismaClient } from "#prisma";
import { dispatchRun, type DispatchTx } from "../dispatch.js";
import { logger } from "../logger.js";
import { DOCUMENT_ON_HOLD_OUTCOME, routerHeldBy } from "../documents/hold.js";
import { routedStartRefused } from "../work/work-state.js";
import { earlierStartsFor } from "./earlier-starts.js";
import { withEarlierStartsLine } from "./task.js";

const log = logger.child({ module: "review-routing" });

type BeforePersistAgent = Parameters<NonNullable<Parameters<typeof dispatchRun>[0]["beforePersist"]>>[1];

export interface StartRouterRunDeps {
  db: PrismaClient;
  executor: Parameters<typeof dispatchRun>[0]["executor"];
  cipher?: Parameters<typeof dispatchRun>[0]["secretCipher"];
  selfDefects?: Parameters<typeof dispatchRun>[0]["selfDefects"];
  dispatch?: typeof dispatchRun;
}

export async function startRouterRun(
  deps: StartRouterRunDeps,
  input: {
    routerAgentId: string;
    task: string;
    triggeredById: string | null;
    jobId: string;
    documentIds: string[];
    trigger: "review_action" | "manual";
    /** The issue the work is linked to (work index rule 4): the run is attributed to it as `routed`. None for request_work. */
    workItemId?: string | null;
    /** An extra check in the persist transaction; it throws to refuse. */
    recheck?: (tx: DispatchTx, agent: BeforePersistAgent) => Promise<void>;
  },
): Promise<{ runId: string } | { refused: string }> {
  const dispatch = deps.dispatch ?? dispatchRun;
  const guard = { notRouter: false, parked: false };
  // The outcome is a record, never a reason to fail the start.
  const record = async (outcome: string, routerRunId?: string, heldDocumentId?: string): Promise<void> => {
    try {
      await deps.db.reviewJob.update({
        where: { id: input.jobId },
        data: {
          outcome,
          ...(routerRunId ? { routerRunId } : {}),
          // The held document stays named on the job (heldDocumentOf) after its hold clears.
          ...(heldDocumentId ? { queuedDocumentIds: [heldDocumentId] } : {}),
        },
      });
    } catch (err) {
      // The caller still gets the result; the job id and the error's name only (never its message).
      log.warn(
        { jobId: input.jobId, errorName: err instanceof Error ? err.name : typeof err },
        "review job outcome not recorded",
      );
    }
  };
  // A document written from this input is on hold (#721 hold and rerun, hold.ts): its owner decides, so an approval
  // of the input does not start another copy of it. Codes and ids only; a failed read never blocks the start. Read
  // outside any transaction: see routerHeldBy for why a hold appearing at this instant slipping past is acceptable.
  if (input.trigger === "review_action") {
    let held: { id: string; title: string } | null = null;
    try {
      const job = await deps.db.reviewJob.findUnique({
        where: { id: input.jobId },
        select: { documentId: true, setId: true, reviewEventId: true },
      });
      const event = job
        ? await deps.db.documentReviewEvent.findUnique({ where: { id: job.reviewEventId }, select: { kind: true } })
        : null;
      held = job
        ? await routerHeldBy(deps.db, { documentId: job.documentId, setId: job.setId, eventKind: event?.kind ?? null })
        : null;
    } catch (err) {
      log.warn({ jobId: input.jobId, errorName: err instanceof Error ? err.name : typeof err }, "hold not read");
    }
    if (held) {
      await record(DOCUMENT_ON_HOLD_OUTCOME, undefined, held.id);
      return { refused: "document_on_hold" };
    }
  }
  // What this router's earlier runs on the work already started, read now (not when the action was queued), for a
  // direct start and a drained combined one alike. Never a reason to fail the start: without it, the task as given.
  let task: string;
  try {
    const line = await earlierStartsFor(deps.db, {
      jobId: input.jobId,
      routerAgentId: input.routerAgentId,
      ...(deps.cipher ? { cipher: deps.cipher } : {}),
    });
    task = withEarlierStartsLine(input.task, line);
  } catch (err) {
    log.warn(
      { jobId: input.jobId, errorName: err instanceof Error ? err.name : typeof err },
      "earlier router starts not read",
    );
    task = withEarlierStartsLine(input.task, null);
  }
  let dispatched: Awaited<ReturnType<typeof dispatchRun>>;
  try {
    // A key-only intent (no snapshot): the stored WorkItem keeps its fields.
    const item = input.workItemId
      ? await deps.db.workItem.findUnique({
          where: { id: input.workItemId },
          select: { provider: true, key: true, scopeKey: true },
        })
      : null;
    dispatched = await dispatch({
      db: deps.db,
      executor: deps.executor,
      ...(deps.cipher ? { secretCipher: deps.cipher } : {}),
      ...(deps.selfDefects ? { selfDefects: deps.selfDefects } : {}),
      agentId: input.routerAgentId,
      trigger: input.trigger,
      taskOverride: task,
      triggeredById: input.triggeredById,
      ...(item ? { attribution: { source: "routed" as const, item: { ...item, snapshot: null } } } : {}),
      // Read in the run's own transaction: turning `router` off stops a start that has not committed yet.
      beforePersist: async (tx, agent) => {
        if (input.recheck) await input.recheck(tx, agent);
        // Parked or stopped work starts nothing (#721), read in the run's own transaction: a park that commits first wins.
        guard.parked = await routedStartRefused(tx, { jobId: input.jobId, workItemId: input.workItemId ?? null });
        if (guard.parked) return false;
        guard.notRouter = !agent.router;
        return !guard.notRouter;
      },
      afterPersist: async (tx, run) => {
        await tx.reviewJob.update({ where: { id: input.jobId }, data: { routerRunId: run.id } });
        if (input.documentIds.length > 0) {
          await tx.runDocumentGrant.createMany({
            data: input.documentIds.map((documentId) => ({ runId: run.id, documentId })),
            skipDuplicates: true,
          });
        }
      },
    });
  } catch (err) {
    await record("route_failed");
    throw err;
  }
  if (!dispatched) {
    const refused = guard.parked ? "work_parked" : guard.notRouter ? "review_router_invalid" : "run_refused";
    await record(refused);
    return { refused };
  }
  if (dispatched.run.status === "refused" || dispatched.run.status === "failed") {
    const refused = `run_${dispatched.run.status}`;
    await record(refused, dispatched.run.id);
    return { refused };
  }
  await record("started", dispatched.run.id);
  return { runId: dispatched.run.id };
}
