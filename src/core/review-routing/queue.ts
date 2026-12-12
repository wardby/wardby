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
import { owningProjectOfWork } from "../projects/create.js";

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
  | "stage"
  | "documentSet"
  | "documentVersion"
  | "run"
  | "project"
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
 * task and grants ("queued") when the work is busy.
 */
export async function reserveRouterSlot(
  db: QueueDb,
  input: { jobId: string; key: string; task: string; documentIds: string[] },
): Promise<"start" | "queued"> {
  return db.$transaction(async (tx) => {
    await lockWork(tx, input.key);
    if (await busy(tx, input.key, input.jobId)) {
      await tx.reviewJob.update({
        where: { id: input.jobId },
        data: { outcome: "queued", queuedTask: input.task, queuedDocumentIds: input.documentIds },
      });
      return "queued";
    }
    await tx.reviewJob.update({ where: { id: input.jobId }, data: { outcome: "starting" } });
    return "start";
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
export async function drainQueuedReviewJobs(db: QueueDb, startRouter: StartRouter): Promise<number> {
  let started = 0;
  try {
    await settleStaleStartingJobs(db);
    const queued = await db.reviewJob.findMany({
      where: { outcome: "queued" },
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
      },
    });
    if (jobs.length === 0) return null;
    const [lead] = jobs;
    // A parked, done or ended project starts nothing (spec section 5): its queued jobs keep waiting, and are drained
    // when it is open again (projects/actions.ts).
    const projectId = await owningProjectOfWork(tx, lead);
    if (projectId) {
      const project = await tx.project.findUnique({ where: { id: projectId }, select: { state: true } });
      if (project && project.state !== "open") return null;
    }
    // Checked as a new action would be, the lead aside: another router run, or a reservation, waits for its end.
    const others = await tx.$queryRaw<{ one: number }[]>`
      SELECT 1 AS one FROM "ReviewJob" j LEFT JOIN "Run" r ON r."id" = j."routerRunId"
      WHERE (j."setId" = ${key} OR j."documentId" = ${key})
        AND ((j."outcome" = 'starting' AND j."updatedAt" > now() - make_interval(secs => ${STARTING_TTL_MS / 1000}))
          OR (j."outcome" = 'started' AND r."status" IN ('pending', 'running')))
      LIMIT 1`;
    if (others.length > 0) return null;
    // One router: queued jobs for another router (the set's router changed) wait for their own run.
    const same = jobs.filter((j) => j.routerAgentId === lead.routerAgentId);
    await tx.reviewJob.update({ where: { id: lead.id }, data: { outcome: "starting" } });
    if (same.length > 1) {
      await tx.reviewJob.updateMany({
        where: { id: { in: same.slice(1).map((j) => j.id) } },
        data: { outcome: "combined", combinedIntoId: lead.id },
      });
    }
    return { lead, same, projectId };
  });
  if (!taken) return false;
  const { lead, same, projectId } = taken;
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
      // The hand-off that queued it made the work's project.
      projectId,
    });
    // The project closed between the check and the start: the jobs go back to waiting, not lost.
    if ("refused" in result && result.refused === "project_not_open") {
      await db.reviewJob.updateMany({
        where: { OR: [{ id: lead.id }, { combinedIntoId: lead.id }] },
        data: { outcome: "queued", combinedIntoId: null, routerRunId: null },
      });
      log.info({ jobId: lead.id, code: result.refused }, "queued router waits: the project is not open");
      return false;
    }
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
