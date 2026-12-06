/**
 * Run failed (#721, design §5): computed from the runs for one set. Candidates are the runs that wrote a version
 * of one of its documents, the run that created the set, and the router runs of review jobs on the set; a router run
 * for another set never counts. The flag is on when the latest candidate (by `startedAt`) ended `failed`, `lost`,
 * `budget_exhausted`, `cancelled` (a person stopped it) or `refused`, except a refusal for parked work
 * (`Run.error === "work_parked"`); a later run that did not fail (running, or succeeded) ends it.
 *
 * The result carries ids and the status only: a run's error text is never read out of here. Batched: a fixed number
 * of queries whatever the number of sets. Work a person ended (stopped, or marked done) never carries the flag (#721
 * R7-5): its runs were ended on purpose, and nothing resumes there.
 */
import type { PrismaClient } from "#prisma";

/** The statuses that raise the flag. */
export const FAILED_RUN_STATUSES: readonly string[] = ["failed", "lost", "budget_exhausted", "cancelled", "refused"];

export interface FailedRun {
  runId: string;
  agentId: string;
  status: string;
}

type Db = Pick<PrismaClient, "run" | "documentVersion" | "documentSet" | "reviewJob">;

/** For each set of `setIds`: its failed latest run, or null. */
export async function runFailed(db: Db, setIds: string[]): Promise<Map<string, FailedRun | null>> {
  const out = new Map<string, FailedRun | null>(setIds.map((id) => [id, null]));
  if (setIds.length === 0) return out;
  const [versions, sets, jobs] = await Promise.all([
    db.documentVersion.findMany({
      where: {
        runId: { not: null },
        document: { OR: [{ setId: { in: setIds } }, { planSet: { is: { setId: { in: setIds } } } }] },
      },
      distinct: ["runId", "documentId"],
      select: { runId: true, document: { select: { setId: true, planSet: { select: { setId: true } } } } },
    }),
    db.documentSet.findMany({
      where: { id: { in: setIds } },
      select: { id: true, createdByRunId: true, workState: true },
    }),
    db.reviewJob.findMany({
      where: { setId: { in: setIds }, routerRunId: { not: null } },
      select: { setId: true, routerRunId: true },
    }),
  ]);
  const candidates = new Map<string, Set<string>>(setIds.map((id) => [id, new Set()]));
  const add = (setId: string | null | undefined, runId: string | null) => {
    if (setId && runId) candidates.get(setId)?.add(runId);
  };
  for (const v of versions) add(v.document.setId ?? v.document.planSet?.setId, v.runId);
  for (const s of sets) add(s.id, s.createdByRunId);
  for (const s of sets) if (s.workState === "stopped" || s.workState === "completed") candidates.delete(s.id);
  for (const j of jobs) add(j.setId, j.routerRunId);
  const runIds = [...new Set([...candidates.values()].flatMap((c) => [...c]))];
  if (runIds.length === 0) return out;
  const runs = await db.run.findMany({
    where: { id: { in: runIds } },
    select: { id: true, agentId: true, status: true, error: true, startedAt: true },
  });
  const byId = new Map(runs.map((r) => [r.id, r]));
  for (const [setId, ids] of candidates) {
    const latest = [...ids]
      .flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []))
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime() || b.id.localeCompare(a.id))[0];
    // The work_parked exclusion is defensive: a start refused for parked work persists no run today.
    if (latest && FAILED_RUN_STATUSES.includes(latest.status) && latest.error !== "work_parked") {
      out.set(setId, { runId: latest.id, agentId: latest.agentId, status: latest.status });
    }
  }
  return out;
}
