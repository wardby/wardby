/**
 * One router decision at a time per piece of work (#646): a set (or a document outside one) has at most one router
 * run starting or running. A review action that arrives meanwhile is queued with its task and grants; when the run
 * ends, the scheduler leader starts ONE router run for every queued action of that work (combinedRouterTask), and
 * the other queued jobs are recorded as combined into it. The check and the reservation happen under a transaction
 * advisory lock on the work, so two actions at the same moment cannot both start. Ids only are logged.
 */
import type { PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { combinedRouterTask } from "./task.js";
import { routedIssue } from "./jobs.js";
import type { StartRouter } from "./hook.js";
import { workStateOf } from "../work/work-state.js";
import { isWorkLevel } from "../documents/review-state.js";
import { SETTLE_LEASED, type RoutingScope } from "./settle.js";

const log = logger.child({ module: "review-routing" });

/** A "starting" reservation older than this is treated as abandoned (a crash between reserving and starting). */
export const STARTING_TTL_MS = 5 * 60 * 1000;
/** The most queued actions one combined router run takes; the rest wait for the next. */
export const MAX_COMBINED_ACTIONS = 20;

type QueueDb = Pick<
  PrismaClient,
  | "$transaction"
  | "reviewJob"
  | "$queryRaw"
  | "$executeRaw"
  | "document"
  | "workIssueLink"
  | "documentSet"
  | "workItem"
  | "documentReviewEvent"
>;

/** Whether the work (by its set or document id) has a router run starting or running, or actions already waiting. */
async function busy(tx: Pick<PrismaClient, "$queryRaw">, key: string, jobId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ one: number }[]>`
    SELECT 1 AS one FROM "ReviewJob" j LEFT JOIN "Run" r ON r."id" = j."routerRunId"
    WHERE (j."setId" = ${key} OR j."documentId" = ${key}) AND j."id" <> ${jobId}
      AND ((j."outcome" = 'starting' AND j."updatedAt" > now() - make_interval(secs => ${STARTING_TTL_MS / 1000}))
        OR j."outcome" = 'queued'
        OR (j."outcome" = 'started' AND r."status" IN ('pending', 'running')))
    LIMIT 1`;
  return rows.length > 0;
}

const lockWork = (tx: Pick<PrismaClient, "$executeRaw">, key: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`review-route:${key}`}))`;

/**
 * Reserves the work's router slot for `jobId` ("start": its outcome becomes "starting"), or queues the job with its
 * task and grants ("queued") when the work is busy. Only a job not yet decided (no outcome) or a settled verdict the
 * leader leased (settle.ts) is reserved: one another path already decided (superseded meanwhile, say) is "gone", and
 * starts nothing.
 */
export async function reserveRouterSlot(
  db: QueueDb,
  input: { jobId: string; key: string; task: string; documentIds: string[] },
): Promise<"start" | "queued" | "gone"> {
  return db.$transaction(async (tx) => {
    await lockWork(tx, input.key);
    const open = { id: input.jobId, OR: [{ outcome: null }, { outcome: SETTLE_LEASED }] };
    if (await busy(tx, input.key, input.jobId)) {
      const queued = await tx.reviewJob.updateMany({
        where: open,
        data: { outcome: "queued", queuedTask: input.task, queuedDocumentIds: input.documentIds, settleUntil: null },
      });
      return queued.count === 1 ? "queued" : "gone";
    }
    const reserved = await tx.reviewJob.updateMany({
      where: open,
      data: { outcome: "starting", settleUntil: null },
    });
    return reserved.count === 1 ? "start" : "gone";
  });
}

/**
 * Settles reservations left "starting" past STARTING_TTL_MS (a crash between reserving and recording the outcome),
 * so no action is silently never routed. A router start records its run on the job in the run's own transaction
 * (start.ts), so one with a run did start: "started". One without never started: "route_failed", with the jobs
 * combined into it. Its task was never stored, so it is not retried; the Routing section shows the failure.
 */
export async function settleStaleStartingJobs(db: QueueDb): Promise<number> {
  const cutoff = new Date(Date.now() - STARTING_TTL_MS);
  const stale = await db.reviewJob.findMany({
    where: { outcome: "starting", updatedAt: { lt: cutoff } },
    select: { id: true, routerRunId: true },
    take: 500,
  });
  for (const job of stale) {
    // One job's failure is logged and skipped, so it never stalls the rest of the tick.
    try {
      if (job.routerRunId) {
        await db.reviewJob.updateMany({ where: { id: job.id, outcome: "starting" }, data: { outcome: "started" } });
        continue;
      }
      await db.$transaction([
        db.reviewJob.updateMany({ where: { id: job.id, outcome: "starting" }, data: { outcome: "route_failed" } }),
        db.reviewJob.updateMany({
          where: { combinedIntoId: job.id, outcome: "combined" },
          data: { outcome: "route_failed" },
        }),
      ]);
      log.warn({ jobId: job.id }, "a review router start never finished; its action is recorded route_failed");
    } catch (err) {
      log.warn(
        { jobId: job.id, errorName: err instanceof Error ? err.name : typeof err },
        "settling a stale review router start failed",
      );
    }
  }
  return stale.length;
}

/**
 * Starts one router run for each piece of work with queued actions and no router run starting or running (the
 * scheduler leader's tick), after settling stale reservations. Returns the number of router runs started. Never
 * throws.
 */
export async function drainQueuedReviewJobs(
  db: QueueDb,
  startRouter: StartRouter,
  scope?: RoutingScope,
): Promise<number> {
  let started = 0;
  try {
    await settleStaleStartingJobs(db);
    const queued = await db.reviewJob.findMany({
      where: { outcome: "queued", ...(scope ? { routerAgentId: { in: [...scope.routerAgentIds] } } : {}) },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { setId: true, documentId: true },
      take: 500,
    });
    const keys = [...new Set(queued.map((q) => q.setId ?? q.documentId).filter((k): k is string => !!k))];
    for (const key of keys) {
      if (await drainWork(db, key, startRouter)) started++;
    }
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "queued review routing failed");
  }
  return started;
}

async function drainWork(db: QueueDb, key: string, startRouter: StartRouter): Promise<boolean> {
  const taken = await db.$transaction(async (tx) => {
    await lockWork(tx, key);
    const jobs = await tx.reviewJob.findMany({
      where: { outcome: "queued", OR: [{ setId: key }, { documentId: key }] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: MAX_COMBINED_ACTIONS,
      select: {
        id: true,
        routerAgentId: true,
        startedById: true,
        queuedTask: true,
        queuedDocumentIds: true,
        setId: true,
        documentId: true,
        reviewEventId: true,
      },
    });
    if (jobs.length === 0) return null;
    // A park, stop or reopen is never combined with other actions: the router hears it on its own, and what the
    // parked work's other actions would start is refused (#721), so a queued action never rides in on the park.
    const events = await tx.documentReviewEvent.findMany({
      where: { id: { in: jobs.map((j) => j.reviewEventId) } },
      select: { id: true, kind: true },
    });
    const kindOf = new Map(events.map((e) => [e.id, e.kind]));
    const workLevelJob = (j: { reviewEventId: string }) => isWorkLevel(kindOf.get(j.reviewEventId) ?? "");
    let eligible = jobs;
    if (await workStateOf(tx, { setId: key })) {
      const told = jobs.filter((j) => ["parked", "stopped"].includes(kindOf.get(j.reviewEventId) ?? ""));
      const refused = jobs.filter((j) => !told.includes(j));
      if (refused.length > 0) {
        await tx.reviewJob.updateMany({
          where: { id: { in: refused.map((j) => j.id) } },
          data: { outcome: "work_parked" },
        });
      }
      if (told.length === 0) return null;
      eligible = told;
    }
    const [lead] = eligible;
    // Checked as a new action would be, the lead aside: another router run, or a reservation, waits for its end.
    const others = await tx.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM "ReviewJob" j LEFT JOIN "Run" r ON r."id" = j."routerRunId"
      WHERE (j."setId" = ${key} OR j."documentId" = ${key})
        AND ((j."outcome" = 'starting' AND j."updatedAt" > now() - make_interval(secs => ${STARTING_TTL_MS / 1000}))
          OR (j."outcome" = 'started' AND r."status" IN ('pending', 'running')))
      LIMIT 1`;
    if (others.length > 0) return null;
    // One router: queued jobs for another router (the set's router changed) wait for their own run.
    const same = eligible.filter(
      (j) => j.routerAgentId === lead.routerAgentId && workLevelJob(j) === workLevelJob(lead),
    );
    await tx.reviewJob.update({ where: { id: lead.id }, data: { outcome: "starting" } });
    if (same.length > 1) {
      await tx.reviewJob.updateMany({
        where: { id: { in: same.slice(1).map((j) => j.id) } },
        data: { outcome: "combined", combinedIntoId: lead.id },
      });
    }
    return { lead, same };
  });
  if (!taken) return false;
  const { lead, same } = taken;
  const task = combinedRouterTask(same.map((j) => j.queuedTask ?? "").filter((t) => t !== ""));
  const documentIds = [...new Set(same.flatMap((j) => j.queuedDocumentIds))];
  try {
    const result = await startRouter({
      routerAgentId: lead.routerAgentId,
      task,
      triggeredById: lead.startedById,
      jobId: lead.id,
      documentIds,
      workItemId: await routedIssue(db, lead),
    });
    await db.reviewJob.update({
      where: { id: lead.id },
      data: "runId" in result ? { routerRunId: result.runId, outcome: "started" } : { outcome: result.refused },
    });
    if ("refused" in result) log.info({ jobId: lead.id, code: result.refused }, "queued router not started");
    return "runId" in result;
  } catch (err) {
    await db.reviewJob.update({ where: { id: lead.id }, data: { outcome: "route_failed" } }).catch(() => undefined);
    log.warn(
      { jobId: lead.id, errorName: err instanceof Error ? err.name : typeof err },
      "queued review routing failed",
    );
    return false;
  }
}
