/**
 * Resume stage (#721, design §5): a person starts again the stage whose latest run failed (run-failed.ts). The same
 * agent runs with the failed run's task (`taskOverride`) and exactly the document access the failed run had (its
 * grants, and those of the runs above it, copied as they are; nothing is added), with `triggeredById` set to the
 * person. A routed run is counted against its job's start limit (`countJobStart`) and, when it was the job's router
 * run, goes through the routed start (review-routing/start.ts), so the job then points at the new run.
 *
 * A coding run is started again from what its CodingRun recorded (codingResume below), through dispatch's own paths:
 * a continuation of its branch when dispatch would continue it (it, or its chain's root, opened a pull request or
 * pushed a branch), else a fresh start with its request (plan sections cut: dispatch adds its own), repositories,
 * base ref, branch name, plan number and ticket, and workflow args. Nothing here is launcher- or provider-specific.
 *
 * Who: a person who reads the set's work and can execute the failed run's agent. An agent or a share-link visitor
 * never resumes. Refused with `work_parked` while the work (or the failed run's issue) is parked or stopped, and with
 * `resume_nothing_failed` when the flag is off. Errors are codes; a start that is refused returns `{ refused }` (a
 * code, never run text, run id or repository).
 */
import type { Prisma, PrismaClient } from "#prisma";
import type { AttributionIntent, AttributionSource } from "../attribution.js";
import { RepositoryChoiceRefusedError } from "../coding-repository.js";
import { RepositoryRefUnreadableError, RepositorySetRefusedError } from "../coding-repository-set.js";
import { branchComponent, namedHeadRefBase, isRepeatOf } from "../coding-branch.js";
import {
  checkContinuable,
  ContinuationRefusedError,
  dispatchRun,
  type DispatchRunOptions,
  type DispatchTx,
} from "../dispatch.js";
import { PlanRefusedError } from "../plans/refusal.js";
import { withoutPlanSections } from "../plans/wording.js";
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

/** Attribution sources a new run may start with; an inherited or routed one is carried as explicit. */
const CARRIED_SOURCES: ReadonlySet<string> = new Set<AttributionSource>([
  "issue_event",
  "linked_pr",
  "explicit",
  "created_ticket",
]);

/**
 * The failed run's issue, as a new attribution for the run that starts it again. Passed to dispatch like any
 * dispatch's attribution, so dispatch's shared parked-issue check refuses it (work_parked) while that issue is parked
 * or stopped. A routed source would skip that check (it is review-routing's), so it, like an inherited one, is carried
 * as explicit: the same issue, from control-plane data.
 */
async function failedRunAttribution(db: PrismaClient, runId: string): Promise<AttributionIntent | undefined> {
  const row = await db.runAttribution.findUnique({
    where: { runId },
    select: { source: true, workItem: { select: { provider: true, key: true, scopeKey: true } } },
  });
  if (!row) return undefined;
  const source = (CARRIED_SOURCES.has(row.source) ? row.source : "explicit") as AttributionSource;
  // No snapshot: the stored WorkItem keeps its fields.
  return { source, item: { ...row.workItem, snapshot: null } };
}

/**
 * A fresh run's branch name from the failed run's head branch: the name it was given, so the new run pushes where
 * the failed one would have. Left out when dispatch derives it anyway (the run-id fallback, or the issue key, whose
 * case dispatch keeps for the tracker's links while a given name is lowercased).
 */
function branchNameOf(headRef: string, runId: string, issueKey: string | null): string | undefined {
  if (headRef === `wardby/run-${runId}` || !headRef.startsWith("wardby/")) return undefined;
  const fromIssue = namedHeadRefBase({ issueKey: issueKey ?? undefined });
  if (fromIssue !== undefined && isRepeatOf(fromIssue, headRef)) return undefined;
  return branchComponent(headRef.slice("wardby/".length), { lowercase: true });
}

type CodingResume =
  | { refused: string }
  | {
      options: Pick<
        DispatchRunOptions,
        | "codingTask"
        | "continuesCodingRunId"
        | "codingRepository"
        | "codingRepositories"
        | "codingBaseRef"
        | "codingBranch"
        | "planNumber"
        | "planTicket"
        | "expectedPlanSetId"
        | "codingWorkflowArgs"
      >;
      /** The request the new run's stored request starts with: how a second resume of the same run is found. */
      baseRequest: string;
    };

/**
 * What a failed coding run was started with, as dispatch options. A run with no CodingRun (it failed before one was
 * made) or no stored request (an older run) has nothing to rebuild from: resume_coding_unsupported. A run whose
 * branch dispatch would continue (checkContinuable: dispatch's own checks) is continued, exactly as trigger_agent's
 * continuePriorRun does; one that never opened a pull request or pushed a branch starts fresh from its recorded
 * inputs. Any other continuation refusal is resume_continuation_refused, with no run id or repository.
 */
async function codingResume(
  db: PrismaClient,
  agent: { ownerId: string | null },
  failedRunId: string,
): Promise<CodingResume> {
  const coding = await db.codingRun.findUnique({
    where: { runId: failedRunId },
    select: {
      request: true,
      repository: true,
      baseRef: true,
      headRef: true,
      issueKey: true,
      planNumber: true,
      planTicket: true,
      planSetId: true,
      planRepositoryPath: true,
      workflowArgs: true,
      repositories: { orderBy: { position: "asc" }, select: { name: true } },
    },
  });
  if (!coding || coding.request === null) throw new Error("resume_coding_unsupported");
  // Dispatch adds the plan sections again (a continuation's from its root's recorded plan): never twice.
  const baseRequest = withoutPlanSections(coding.request, {
    number: coding.planNumber,
    ticket: coding.planTicket,
    repositoryPath: coding.planRepositoryPath,
  });
  const workflowArgs =
    coding.workflowArgs !== null && typeof coding.workflowArgs === "object" && !Array.isArray(coding.workflowArgs)
      ? { codingWorkflowArgs: coding.workflowArgs as Record<string, unknown> }
      : {};
  const check = await checkContinuable(db, failedRunId, coding.repository, agent.ownerId);
  if (check.ok) {
    return { baseRequest, options: { codingTask: baseRequest, continuesCodingRunId: failedRunId, ...workflowArgs } };
  }
  if (check.reason !== "no_pull_request" && check.reason !== "no_pushed_branch") {
    return { refused: "resume_continuation_refused" };
  }
  const branch = branchNameOf(coding.headRef, failedRunId, coding.issueKey);
  return {
    baseRequest,
    options: {
      codingTask: baseRequest,
      codingRepository: coding.repository,
      codingRepositories: coding.repositories.map((r) => r.name),
      codingBaseRef: coding.baseRef,
      ...(branch !== undefined ? { codingBranch: branch } : {}),
      ...(coding.planNumber !== null ? { planNumber: coding.planNumber } : {}),
      ...(coding.planTicket !== null ? { planTicket: coding.planTicket } : {}),
      // A build starts again only from the plan set it built from, never another set for the same number.
      ...(coding.planSetId !== null ? { expectedPlanSetId: coding.planSetId } : {}),
      ...workflowArgs,
    },
  };
}

/** A dispatch refusal of the rebuilt inputs, as a fixed code: their messages may name repositories or plan paths. */
function codingRefusalOf(err: unknown): string | undefined {
  if (err instanceof ContinuationRefusedError) return "resume_continuation_refused";
  if (
    err instanceof PlanRefusedError ||
    err instanceof RepositoryChoiceRefusedError ||
    err instanceof RepositorySetRefusedError ||
    err instanceof RepositoryRefUnreadableError
  ) {
    return "run_refused";
  }
  return undefined;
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
  if (!(await mayExecute(db, agent))) return forbidden();
  const coding = agent.kind === "coding" ? await codingResume(db, agent, failed.runId) : null;
  if (coding && "refused" in coding) return coding;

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
  // A coding run has no taskOverride: its task is its CodingRun's request, which starts with the same base request
  // whatever plan sections dispatch added after it.
  const sameTask: Prisma.RunWhereInput = coding
    ? { taskOverride: null, codingRun: { is: { request: { startsWith: coding.baseRequest } } } }
    : { taskOverride: run.taskOverride };
  const underWay = async (tx: DispatchTx | PrismaClient) =>
    (await tx.run.count({
      where: {
        agentId: agent.id,
        status: { in: ["pending", "running"] },
        startedAt: { gt: failedAt },
        triggeredById: { not: null },
        ...sameTask,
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

  const attribution = await failedRunAttribution(db, failed.runId);
  const dispatch = deps.dispatch ?? dispatchRun;
  const start = (options: Parameters<typeof dispatchRun>[0]) =>
    coding
      ? dispatch(options).catch((err: unknown) => {
          const refused = codingRefusalOf(err);
          if (refused === undefined) throw err;
          return { refused };
        })
      : dispatch(options);
  const dispatched = await start({
    db: deps.db,
    executor: deps.executor,
    ...(deps.cipher ? { secretCipher: deps.cipher } : {}),
    ...(deps.selfDefects ? { selfDefects: deps.selfDefects } : {}),
    agentId: agent.id,
    trigger: "manual",
    ...(run.taskOverride !== null && !coding ? { taskOverride: run.taskOverride } : {}),
    ...(coding ? coding.options : {}),
    ...(attribution ? { attribution } : {}),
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
  if ("refused" in dispatched) return dispatched;
  if (dispatched.run.status === "refused" || dispatched.run.status === "failed") {
    return { refused: `run_${dispatched.run.status}` };
  }
  return { runId: dispatched.run.id };
}
