/**
 * Resume stage (#721, design §5): a person starts again the stage whose latest run failed (run-failed.ts). The same
 * agent runs with the failed run's task (`taskOverride`) and exactly the document access the failed run had (its
 * grants, and those of the runs above it, copied as they are; nothing is added), with `triggeredById` set to the
 * person. A routed run is counted against its job's start limit (`countJobStart`) and, when it was the job's router
 * run, goes through the routed start (review-routing/start.ts), so the job then points at the new run.
 *
 * Who: a person who reads the set's work and can execute the failed run's agent. An agent or a share-link visitor
 * never resumes. Refused with `work_parked` while the work is parked or stopped, and with `resume_nothing_failed`
 * when the flag is off. Errors are codes; a start that is refused returns `{ refused }` (a code, never run text).
 */
import type { PrismaClient } from "#prisma";
import { dispatchRun, type DispatchTx } from "../dispatch.js";
import { documentAccess, type Viewer } from "../documents/access.js";
import { accessFor, atLeast } from "../grants.js";
import { liveAgentWhere } from "../live-agent.js";
import { countJobStart, jobForRun } from "../review-routing/jobs.js";
import { startRouterRun, type StartRouterRunDeps } from "../review-routing/start.js";
import { routedIssue } from "../review-routing/jobs.js";
import { runFailed } from "./run-failed.js";
import { assertWorkActive } from "./work-state.js";

const MAX_RUN_DEPTH = 32;
const forbidden = (): never => {
  throw new Error("document_review_forbidden");
};

/** The document ids the run could read through its own grants and those of the runs above it (runTreeGrant). */
async function grantedDocumentIds(db: PrismaClient, runId: string): Promise<string[]> {
  const ids = new Set<string>();
  let id: string | null = runId;
  for (let i = 0; id && i < MAX_RUN_DEPTH; i++) {
    const grants: { documentId: string }[] = await db.runDocumentGrant.findMany({
      where: { runId: id },
      orderBy: { createdAt: "asc" },
      select: { documentId: true },
    });
    for (const g of grants) ids.add(g.documentId);
    const row: { parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { parentRunId: true },
    });
    id = row?.parentRunId ?? null;
  }
  return [...ids];
}

export async function resumeStage(
  db: PrismaClient,
  deps: StartRouterRunDeps,
  input: { setId: string; viewer: Viewer },
): Promise<{ runId: string } | { refused: string }> {
  const { viewer, setId } = input;
  if (viewer.kind !== "principal" || viewer.shareLinkId) return forbidden();
  // The person must read the set's work: no document of it readable is the same as no such set.
  const members = await db.document.findMany({
    where: { OR: [{ setId }, { planSet: { is: { setId } } }] },
    select: { id: true },
  });
  let reads = false;
  for (const m of members) {
    if ((await documentAccess(db, m.id, viewer)) !== "none") {
      reads = true;
      break;
    }
  }
  if (!reads) throw new Error("document_not_found");
  await assertWorkActive(db, { setId });
  const failed = (await runFailed(db, [setId])).get(setId);
  if (!failed) throw new Error("resume_nothing_failed");

  const acting = viewer.actsFor ?? viewer.principalId;
  const mayExecute = async (
    tx: Pick<PrismaClient, "resourceGrant" | "teamMember">,
    agent: { id: string; ownerId: string | null },
  ) => atLeast("agent", await accessFor(tx, "agent", agent, acting), "execute");
  const agent = await db.agent.findFirst({
    where: liveAgentWhere({ id: failed.agentId }),
    select: { id: true, ownerId: true, kind: true },
  });
  if (!agent) return { refused: "run_refused" };
  // Carrying over a coding run's plan sections, repository and base ref is not supported yet.
  if (agent.kind === "coding") throw new Error("resume_coding_unsupported");
  if (!(await mayExecute(db, agent))) return forbidden();

  const run = await db.run.findUniqueOrThrow({
    where: { id: failed.runId },
    select: { taskOverride: true, trigger: true, startedAt: true },
  });
  const failedAt = run.startedAt;
  const documentIds = await grantedDocumentIds(db, failed.runId);
  // The new run's transcript is readable by the person who started it: they must already read everything it is given.
  for (const documentId of documentIds) {
    if ((await documentAccess(db, documentId, viewer)) === "none") throw new Error("document_access_denied");
  }
  // A refusal at the person's request is made inside the start's own transaction too: access revoked or work parked
  // meanwhile stops a start that has not committed.
  const recheck = async (tx: DispatchTx) => {
    await assertWorkActive(tx, { setId });
    if (!(await mayExecute(tx, agent))) forbidden();
  };
  // A resume already under way (a second click, another person): a person started this agent again with the same
  // task since. A stage's run counts for the set only once it writes or is a job's router run, so the flag alone
  // cannot say. Checked before anything is counted or started; a throw inside a routed start would mark its job
  // route_failed, so the routed path relies on this check alone.
  const underWay = async (tx: DispatchTx | PrismaClient) =>
    (await tx.run.count({
      where: {
        agentId: agent.id,
        status: { in: ["pending", "running"] },
        startedAt: { gt: failedAt },
        triggeredById: { not: null },
        taskOverride: run.taskOverride,
      },
    })) > 0;
  if (await underWay(db)) throw new Error("resume_in_progress");

  const job = await jobForRun(db, failed.runId);
  if (job) {
    const counted = await countJobStart(db, job);
    if (counted) return { refused: "review_route_limit" };
    if (job.routerRunId === failed.runId && run.taskOverride !== null) {
      return startRouterRun(deps, {
        routerAgentId: agent.id,
        task: run.taskOverride,
        triggeredById: viewer.principalId,
        jobId: job.id,
        documentIds,
        trigger: run.trigger === "review_action" ? "review_action" : "manual",
        workItemId: await routedIssue(db, { setId, documentId: null }),
        recheck,
      });
    }
  }

  const dispatched = await (deps.dispatch ?? dispatchRun)({
    db: deps.db,
    executor: deps.executor,
    ...(deps.cipher ? { secretCipher: deps.cipher } : {}),
    ...(deps.selfDefects ? { selfDefects: deps.selfDefects } : {}),
    agentId: agent.id,
    trigger: "manual",
    ...(run.taskOverride !== null ? { taskOverride: run.taskOverride } : {}),
    triggeredById: viewer.principalId,
    beforePersist: async (tx) => {
      await recheck(tx);
      if (await underWay(tx)) throw new Error("resume_in_progress");
      return true;
    },
    afterPersist: async (tx, started) => {
      if (documentIds.length > 0) {
        await tx.runDocumentGrant.createMany({
          data: documentIds.map((documentId) => ({ runId: started.id, documentId })),
          skipDuplicates: true,
        });
      }
    },
  });
  if (!dispatched) return { refused: "run_refused" };
  if (dispatched.run.status === "refused" || dispatched.run.status === "failed") {
    return { refused: `run_${dispatched.run.status}` };
  }
  return { runId: dispatched.run.id };
}
