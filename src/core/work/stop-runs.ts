/**
 * Stop of work (#721): after a person stops a set or an issue (work-state.ts setWorkState), the runs still going for
 * that work are stopped too, through the same core stop stop_run uses (core/stop-run.ts), never a second mechanism.
 *
 * The runs of the work: pending or running runs attributed to the stopped issue (RunAttribution), the router runs of
 * the stopped sets' review jobs, and runs holding a document grant on a document of a stopped set. Only runs the
 * person could stop with stop_run (mayStopRunOf: the run visible to them, then execute on its agent) are stopped; the rest are counted.
 *
 * Secrets: the reason recorded on a stopped run is fixed text (STOPPED_WITH_WORK_REASON), never the person's reason,
 * so no new path carries their words into run records. A failure to stop a run never undoes the stop of the work and
 * is counted; only an error's name is logged.
 */
import type { PrismaClient, RunStatus } from "#prisma";
import type { Executor } from "../../providers/executor/types.js";
import { logger } from "../logger.js";
import { mayStopRunOf, stopRun } from "../stop-run.js";
import { liveAgentWhere } from "../live-agent.js";

const log = logger.child({ module: "work-stop-runs" });

/** What a stop of work records on each run it stops: fixed text, never the person's reason. */
export const STOPPED_WITH_WORK_REASON = "Stopped with its work";

const IN_FLIGHT: RunStatus[] = ["pending", "running"];

export interface StopRunsResult {
  /** Runs this stop cancelled. */
  runsStopped: number;
  /** Runs of the work still going: the person could not stop them with stop_run, or the stop failed. */
  runsNotStopped: number;
}

export type RunStopper = Pick<Executor, "stop" | "removeRetainedRounds">;

/** The ids of the in-flight runs of the work: attributed to the issue, the sets' router runs, document grants. */
export async function runsOfWork(
  db: PrismaClient,
  /** `documentIds`: other documents of the work (the brief a project started from, #721 R6-1): their router runs. */
  input: { setIds: readonly string[]; workItemId: string | null; documentIds?: readonly string[] },
): Promise<string[]> {
  const ids = new Set<string>();
  if (input.documentIds?.length) {
    const jobs = await db.reviewJob.findMany({
      where: { documentId: { in: [...input.documentIds] }, routerRunId: { not: null } },
      select: { routerRunId: true },
    });
    const live = jobs.length
      ? await db.run.findMany({
          where: { id: { in: jobs.map((j) => j.routerRunId as string) }, status: { in: IN_FLIGHT } },
          select: { id: true },
        })
      : [];
    for (const r of live) ids.add(r.id);
  }
  if (input.workItemId) {
    const attributed = await db.runAttribution.findMany({
      where: { workItemId: input.workItemId, run: { status: { in: IN_FLIGHT } } },
      select: { runId: true },
    });
    for (const a of attributed) ids.add(a.runId);
  }
  if (input.setIds.length > 0) {
    const docs = await db.document.findMany({
      where: { OR: [{ setId: { in: [...input.setIds] } }, { planSet: { setId: { in: [...input.setIds] } } }] },
      select: { id: true },
    });
    const documentIds = docs.map((d) => d.id);
    const jobs = await db.reviewJob.findMany({
      where: {
        routerRunId: { not: null },
        OR: [
          { setId: { in: [...input.setIds] } },
          ...(documentIds.length ? [{ documentId: { in: documentIds } }] : []),
        ],
      },
      select: { routerRunId: true },
    });
    const granted = documentIds.length
      ? await db.runDocumentGrant.findMany({ where: { documentId: { in: documentIds } }, select: { runId: true } })
      : [];
    const candidates = [...new Set([...jobs.map((j) => j.routerRunId as string), ...granted.map((g) => g.runId)])];
    if (candidates.length > 0) {
      const live = await db.run.findMany({
        where: { id: { in: candidates }, status: { in: IN_FLIGHT } },
        select: { id: true },
      });
      for (const r of live) ids.add(r.id);
    }
  }
  return [...ids].sort();
}

/**
 * Stops the in-flight runs of stopped work that `who` may stop (stop_run's rule), each with its delegated children,
 * and counts the rest. Never throws. Without an executor nothing is stopped and every run found is counted as not.
 */
export async function stopRunsOfWork(
  db: PrismaClient,
  executor: RunStopper | undefined,
  input: {
    setIds: readonly string[];
    workItemId: string | null;
    documentIds?: readonly string[];
    who: { principalId: string; actsFor?: readonly string[]; operator?: boolean };
  },
): Promise<StopRunsResult> {
  let runIds: string[];
  try {
    runIds = await runsOfWork(db, input);
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "could not list the runs of stopped work");
    return { runsStopped: 0, runsNotStopped: 0 };
  }
  let runsStopped = 0;
  let runsNotStopped = 0;
  const actsFor = input.who.actsFor ?? [input.who.principalId];
  for (const runId of runIds) {
    try {
      const run = await db.run.findUnique({
        where: { id: runId },
        select: { status: true, agentId: true, triggeredById: true },
      });
      // Already ended (a child stopped with its parent above, or it finished meanwhile): nothing to count.
      if (!run || !IN_FLIGHT.includes(run.status)) continue;
      const agent = await db.agent.findUnique({
        where: liveAgentWhere({ id: run.agentId }),
        select: { id: true, ownerId: true },
      });
      const decision = agent
        ? await mayStopRunOf(db, agent, actsFor, {
            operator: input.who.operator,
            triggeredById: run.triggeredById,
            principalId: input.who.principalId,
          })
        : null;
      if (!executor || !decision?.allowed) {
        runsNotStopped++;
        continue;
      }
      const result = await stopRun({
        db,
        executor,
        runId,
        stoppedBy: input.who.principalId,
        reason: STOPPED_WITH_WORK_REASON,
        via: "stop_work",
      });
      if (result.stopRequested) runsStopped++;
    } catch (err) {
      log.warn(
        { runId, errorName: err instanceof Error ? err.name : typeof err },
        "could not stop a run of stopped work",
      );
      runsNotStopped++;
    }
  }
  return { runsStopped, runsNotStopped };
}
