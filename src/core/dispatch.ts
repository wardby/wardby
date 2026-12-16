import { Prisma, type PrismaClient, type Run, type RunTrigger, type Task } from "#prisma";
import { runProtectedPaths } from "../coding/protected-paths.js";
import { ExecutorClosingError, type Executor } from "../providers/executor/types.js";
import { codeProviderOf } from "../coding/code-host.js";
import {
  CODING_PROTOCOL_VERSION,
  CodingTaskInputSchema,
  normalizeGitRef,
  composeCodingTask,
  PLAN_FOLDER_PATH,
  publicCodingRunResult,
} from "../coding/protocol.js";
import { assertCodingProvider, assertCodingProviderModel, type CodingProvider } from "../coding/provider.js";
import { isPackageAuditActive } from "../coding/registry/audit-mode.js";
import { ModelUnavailableError, entryOf, type ResolvedCatalogEntry } from "../providers/llm/catalog-types.js";
import {
  parseAllowedServiceNames,
  runningServices,
  runToolchain,
  unsupportedKindService,
  workerServices,
  type ResolvedCodingService,
} from "../coding/services/catalog.js";
import {
  MAX_SERVICE_DECLARATION_BYTES,
  ServiceDeclarationError,
  declaredEntries,
  parseServiceDeclaration,
  type ServiceDeclaration,
} from "../coding/services/declaration.js";
import { servicesInstructionNote } from "../coding/services/note.js";
import { resolveRunServices, type ServiceResolution } from "../coding/services/resolve.js";
import {
  DECLARATION_UNAVAILABLE_SENTENCE,
  LAUNCHER_UNSUPPORTED_SENTENCE,
  codexToolchainSentence,
  invalidDeclarationSentence,
  serviceRefusal,
  kindUnsupportedSentence,
  unstartableServiceSentence,
} from "../coding/services/wording.js";
import { attributeRun, type AttributionIntent } from "./attribution.js";
import { chooseHeadRef, isRepeatOf, namedHeadRefBase } from "./coding-branch.js";
import {
  effectiveBudgetForRun,
  MIN_RESERVATION_USD,
  type BudgetConstraint,
  type EffectiveBudgetResult,
} from "./budget-groups.js";
import { KNOWLEDGE_CONFIG_MAX_BYTES, KNOWLEDGE_CONFIG_PATH, resolveKnowledgeLocation } from "../knowledge/location.js";
import { KNOWLEDGE_INDEX_READ_MAX_BYTES, knowledgeSection, type KnowledgeNoteInput } from "../knowledge/note.js";
import { logger } from "./logger.js";
import { assertPlanFilesWithinLimits, savePlanInputFiles, type PlanFile } from "../coding/plan-files/store.js";
import { planChainHook, type PlanChainMergeDb } from "./plans/chain-hook.js";
import { PlanRefusedError } from "./plans/refusal.js";
import { readPlanVersions, resolveBuildPlan, resolveRecordedBuildPlan, type BuildPlan } from "./plans/build.js";
import type { SecretCipher } from "./plans/publish.js";
import { resolvePlanNumber } from "./plans/number.js";
import { planFolderFor } from "./plans/settings.js";
import { plannerTaskNote, withPlanSections } from "./plans/wording.js";
import { readPlanDocument } from "../coding/profile.js";
import { CodingModelProviderMismatchError, resolveCodingEntry } from "./run-pricing.js";
import {
  resolveRunPullRequest,
  rootPullRequests,
  sameRepository,
  type RunPullRequestTarget,
} from "./run-pull-request.js";
import {
  resolveCodingRepository,
  type CodingRepositoryReader,
  type CodingRepositoryTarget,
} from "./coding-repository.js";
import {
  CODING_SET_LINK_FILTER,
  planRepositorySet,
  RepositoryRefUnreadableError,
  RepositorySetRefusedError,
  resolveRepositorySetRefs,
  type PlannedRunRepository,
  type ResolvedRunRepository,
} from "./coding-repository-set.js";
import { loadCodingRunRepositoryLimit } from "../config/providers.js";
import { describeDenial, requiredLevel } from "./repo-access.js";
import { CONTENDED_TX_MAX_WAIT_MS } from "./timing.js";
import { dispatchRunStepsLevel } from "./run-steps/config.js";
import { fileSelfDefectForRun, type SelfDefectSink } from "./self-defects.js";
import { registeredSkillFiles } from "./skills.js";
import { LIVE_AGENT, liveAgentWhere } from "./live-agent.js";
import { createEmptyProjectIn, projectForRun } from "./projects/create.js";

const dispatchLog = logger.child({ module: "dispatch" });

export type DispatchDb = Pick<
  PrismaClient,
  | "agent"
  | "agentRepository"
  | "run"
  | "runHostCheck"
  | "codingRun"
  | "agentSkill"
  | "runAttribution"
  | "codingRunRepository"
  | "task"
  | "webhook"
  | "budgetGroup"
  | "planSet"
  | "documentVersion"
  | "documentFile"
  | "resourceGrant"
  | "principal"
  | "agentSecret"
  | "agentMcpServer"
  | "secret"
  | "$transaction"
  | "$queryRaw"
>;

export type DispatchTx = Pick<
  Prisma.TransactionClient,
  | "agent"
  | "agentRepository"
  | "run"
  | "runHostCheck"
  | "runHostStatus"
  | "runIssueStatus"
  | "codingRun"
  | "codingRunRepository"
  | "codingRunPlanFile"
  | "codingService"
  | "task"
  | "webhook"
  | "budgetGroup"
  | "resourceGrant"
  | "teamMember"
  | "workItem"
  | "localPullRequest"
  | "issuePullRequest"
  | "runAttribution"
  | "commentThread"
  // A review router's start records its run on the job and the run's document grants (#646).
  | "reviewJob"
  | "runDocumentGrant"
  | "$queryRaw"
  | "$executeRawUnsafe"
>;

type DispatchAgent = Prisma.AgentGetPayload<{ include: { codingProfile: true } }>;

export interface DispatchRunOptions {
  db: DispatchDb;
  executor: Executor;
  agentId: string;
  trigger?: RunTrigger;
  codingTask?: string;
  codingBaseRef?: string;
  /**
   * A name for a fresh run's branch (`wardby/<name>`, cleaned to a safe slug); without it the
   * linked issue's key names it, else the run id (core/coding-branch.ts). Not valid with
   * `continuesCodingRunId`, which keeps the original branch. Coding agents only.
   */
  codingBranch?: string;
  /**
   * Revision-in-place: the id of a prior CodingRun whose branch/PR this
   * dispatch should push a new
   * commit onto instead of opening a fresh branch. Resolved and verified
   * here against the database (same repository, and it actually reached a
   * PR-opening outcome) -- never trusted as a raw branch name, and
   * deliberately not restricted to the same agent (cross-role continuation,
   * e.g. plan -> implement on one PR, is allowed by design). Mutually
   * exclusive with `codingBaseRef`. Coding agents only.
   */
  continuesCodingRunId?: string;
  /**
   * The step in the delegating agent's declared merge order for this coding
   * run (1 = merge first; equal numbers mean no order between them). Integer
   * 1-99, validated by the caller (the delegate_to_* tool's mergeOrder
   * argument); throws `Error("invalid_merge_order")` otherwise. Coding agents
   * only; ignored for a native agent (no CodingRun to store it on). A
   * continuation (`continuesCodingRunId`) that omits this inherits the pull
   * request's effective value: the newest non-null `mergeOrder` among the
   * root coding run and its continuations.
   */
  mergeOrder?: number;
  now?: Date;
  lockAgent?: boolean;
  task?: { principalId: string; ttlMs: number };
  beforePersist?: (tx: DispatchTx, agent: DispatchAgent) => Promise<boolean>;
  /**
   * Runs inside the persist transaction right after the run row is created,
   * before the executor is started — for rows that must exist before the run
   * can observe them (e.g. RunHostCheck, see core/host-events.ts).
   */
  afterPersist?: (tx: DispatchTx, run: Run) => Promise<void>;
  /** Files a self-defect when the executor fails to start the run and this marks it failed. Optional. */
  selfDefects?: SelfDefectSink;
  /**
   * Who the run is visible to besides the agent owner (Run.triggeredById,
   * resource-sharing grants spec §3.5): the trigger_agent caller, a
   * webhook's creator, a sub-agent's parent triggerer. Omit/null for
   * scheduled and host-event runs, which only the owner sees.
   */
  triggeredById?: string | null;
  /** Sub-agent dispatch (see AgentSubAgent): links this run into a run tree. */
  parentRunId?: string;
  /** The project a router run works for (projects/create.ts), made by the hand-off that starts it. */
  projectId?: string | null;
  /**
   * A hand-off to a router of its own (a schedule, a webhook, an issue event, a fresh trigger_agent call): when the
   * agent is a router and the run is top-level, dispatch makes its project in the persist transaction, before the
   * run starts. Never set for a reply, a continuation, a fix or a notice: those work inside existing work.
   */
  newProject?: boolean;
  /**
   * The parent's delegation call (the model's tool-call id) that dispatches this sub-agent run.
   * Unique per parent, so a re-executed delegate step finds the child its call created
   * (findDelegationChild) instead of starting a second one.
   */
  parentCallId?: string;
  /**
   * Cost attribution for a run that starts a new attribution (issue event,
   * linked PR, explicit key), resolved before the call (attribution.ts
   * resolveWorkItem). Ignored when the parent run or the continued coding run
   * is attributed: inheritance wins.
   */
  attribution?: AttributionIntent;
  grantedParentMemoryKeys?: string[];
  /**
   * Per-run task text for a NATIVE agent (appended to its systemPrompt at
   * load time — see runner.ts). The native equivalent of `codingTask`;
   * mutually exclusive with it, since a native run has no CodingRun.
   */
  taskOverride?: string;
  /** The repository for a coding run; must be on the agent's list. Default: codingProfile.repository. */
  codingRepository?: string;
  /** The run's extra repositories by link name, replacing the agent's default set (#537). [] = the default repository only. */
  codingRepositories?: string[];
  /** Refuse with repository_required when the agent has links and nothing names a repository. */
  requireExplicitRepository?: boolean;
  /**
   * Replaces `agent.budgetUsd` as the requested ceiling for this run's coding
   * budget reservation. The reservation is still tightened by the agent's
   * budget group and, with `parentRunId`, the run tree (see
   * src/core/budget-groups.ts), computed inside the persist transaction.
   * Ignored for native agents, which compute their own effective budget
   * inside executeRun's load step.
   */
  budgetUsdOverride?: number;
  /**
   * Default (false/undefined): fire-and-forget, matching every existing
   * caller (webhook ingress, trigger_agent, the scheduler) — none of them
   * want to block on a potentially long-running coding container. Set true
   * only when the caller genuinely wants to await the run's terminal state,
   * e.g. a sub-agent dispatch tool blocking the parent's own turn.
   */
  awaitExecution?: boolean;
  /**
   * Called once, right after the persist transaction commits and before the
   * executor starts the run (refused and failed rows included): the moment
   * the run row is visible to other transactions. The runner releases its
   * delegation admission gate here, so a sibling delegation is admitted
   * while this one's coding run is still starting or queued.
   */
  onPersisted?: (run: Run) => void;
  /**
   * Plan files given to a coding run as input (a revision, a builder's approved design), stored with
   * the CodingRun in the persist transaction. Bounded before anything is written: over the plan limits
   * is a PlanRefusedError("plan_too_large"). Coding agents only.
   */
  planInputFiles?: PlanFile[];
  /**
   * A routed coding child's documents as plan files (#646, spec §4: review-routing/files.ts). Used only when
   * nothing else gives the run plan files: never on a planner run, and never in place of planInputFiles or an
   * approved plan's files. Bounded like planInputFiles. Coding agents only.
   */
  routedInputFiles?: PlanFile[];
  /** The coding run returns its plan folder, stored when it ends. Coding agents only. */
  collectPlanFiles?: boolean;
  /** trigger_agent's workflowArgs: the workflow script's `args` (#582). Only for an agent with a workflow. */
  codingWorkflowArgs?: Record<string, unknown>;
  /** The plan this coding run writes or builds from, when it is not the attributed issue's number. */
  planNumber?: number;
  /** The ticket of the plan a `buildFromPlan` run builds, stored on the run (spec §7). */
  planTicket?: number;
  /**
   * Reads the builder's secret values, to redact an approved plan before it reaches the run (spec §7).
   * Without it a `buildFromPlan` run with a plan set is refused (plan_not_approved): never unredacted.
   */
  secretCipher?: SecretCipher;
  /**
   * The plan set a plan ticket start (the build chain, a `build ticket <t>` comment) was made for: the
   * run is refused with plan_not_approved unless the build gate picks exactly this set. Another set for
   * the same repository and number (a second planner's, say), or none, never builds in its place.
   */
  expectedPlanSetId?: string;
  /**
   * The agent's planDocument setting is treated as absent for this run: a document send that is not a
   * plan revision (a repository-store plan document, or any document linked to a planner) runs as a
   * plain linked-document run, with no plan number, plan note or plan folder.
   */
  withoutPlanDocument?: boolean;
}

export interface DispatchRunResult {
  run: Run;
  task?: Task;
}

/** SQLSTATEs worth retrying the persist transaction for: serialization failure, deadlock. */
const RETRYABLE_SQLSTATES = new Set(["40001", "40P01"]);

/**
 * A transient transaction conflict in the Serializable persist transaction:
 * a serialization failure (40001) or a deadlock (40P01). It arrives in one of
 * three shapes:
 * - on a model statement: P2034;
 * - on a raw statement ($queryRaw, e.g. the FOR UPDATE SKIP LOCKED below, or
 *   anything a beforePersist callback runs): P2010, with the SQLSTATE at
 *   meta.driverAdapterError.cause.originalCode under the pg driver adapter
 *   (Prisma 7) -- Prisma 6's engine put 40001 at meta.code, still accepted;
 * - at COMMIT (e.g. SSI write skew): an unwrapped DriverAdapterError, no
 *   code or meta, with the SQLSTATE at cause.originalCode.
 * Also a unique violation (P2002) on WorkItem: concurrent first dispatches
 * attributed to one new issue each insert its WorkItem, and Postgres reports
 * the loser as 23505 rather than 40001. The retry finds the committed row.
 * Unique violations on other models are real errors and are not retried.
 *
 * @internal Exported only for the real-PostgreSQL tests.
 */
export function isSerializationConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const candidate = err as {
    name?: unknown;
    code?: unknown;
    cause?: { originalCode?: unknown };
    meta?: { code?: unknown; modelName?: unknown; driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  if (candidate.code === "P2034") return true;
  if (candidate.code === "P2002") return candidate.meta?.modelName === "WorkItem";
  if (candidate.code === "P2010") {
    const sqlState = candidate.meta?.driverAdapterError?.cause?.originalCode;
    return (typeof sqlState === "string" && RETRYABLE_SQLSTATES.has(sqlState)) || candidate.meta?.code === "40001";
  }
  if (candidate.name === "DriverAdapterError") {
    const sqlState = candidate.cause?.originalCode;
    return typeof sqlState === "string" && RETRYABLE_SQLSTATES.has(sqlState);
  }
  return false;
}

/**
 * Prisma's interactive-transaction error (P2028): no pooled connection within
 * `maxWait` ("Unable to start a transaction in the given time"), or the
 * transaction outlived its timeout. Either way nothing was committed, so the
 * caller can retry or queue.
 */
export function isTransactionUnavailable(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && (err as { code?: unknown }).code === "P2028");
}

/**
 * Record an executor-level failure on a run that never reached a terminal
 * state itself. Deliberately idempotent: the same failure can arrive twice —
 * DbosExecutor.start() calls this when the workflow handle rejects, and
 * dispatchRun's `.catch` around that same `start()` call calls it again — and
 * the conditional `updateMany` makes the second call match zero rows rather
 * than overwrite whatever landed in between.
 */
export async function markRunFailedFromExecutorError(
  db: Pick<DispatchDb, "run"> & PlanChainMergeDb,
  runId: string,
  err: unknown,
  selfDefects?: SelfDefectSink,
): Promise<void> {
  // The executor was closing, not the run failing: leave the run for the next process to start.
  if (err instanceof ExecutorClosingError) return;
  const updated = await db.run.updateMany({
    where: { id: runId, status: { in: ["pending", "running"] } },
    data: {
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
      finishedAt: new Date(),
    },
  });
  if (updated.count === 0) return;
  // A plan ticket run that never started stops its build chain with a notice (the chain's work runs in
  // the background; a failure here is logged by name only, never thrown into the executor's path).
  await planChainHook()
    ?.onTicketFinished(db, runId)
    .catch((err: unknown) => {
      dispatchLog.warn({ errorName: err instanceof Error ? err.name : typeof err, runId }, "plan chain run end failed");
    });
  // Only the call that made the row failed files (the duplicate call matches zero rows); bounded, never throws.
  await fileSelfDefectForRun(selfDefects, runId);
}

/**
 * The `Run.error` of a coding run refused at dispatch because a budget
 * constraint has nothing left: `budget_group_exhausted:<period>` or
 * `run_tree_exhausted`, then a sentence for people.
 */
export function budgetExhaustedError(constraint: BudgetConstraint): string {
  if (constraint === "run-tree") {
    return "run_tree_exhausted: the run tree's shared budget is spent; the run was not started.";
  }
  return (
    `budget_group_exhausted:${constraint}: the agent's budget group has no ${constraint} budget left ` +
    "(recorded spend plus live in-flight runs' holds have reached its cap); the run was not started."
  );
}

/**
 * Serializes grouped coding dispatches (security review I1). Under
 * Serializable, a row lock taken after the transaction's first read cannot
 * queue anything: the snapshot is already fixed, so each waiter wakes up
 * with a stale view and aborts. LOCK TABLE is the one statement that takes
 * no snapshot, so as the transaction's first statement it makes a waiter's
 * snapshot start only after the previous holder committed. SHARE ROW
 * EXCLUSIVE conflicts with itself and with writes to BudgetGroup rows, but not
 * with the ROW SHARE that foreign-key checks from Agent take, so attaching
 * agents to groups is not blocked. It serializes grouped coding dispatches
 * across all groups; each holds it only for one short transaction.
 */
export const GROUP_DISPATCH_LOCK_SQL = 'LOCK TABLE "BudgetGroup" IN SHARE ROW EXCLUSIVE MODE';

interface CodingBudgetReservation {
  /** What is reserved at dispatch: the run's base budget (CodingRun.budgetReservedUsd). */
  budgetUsd: number;
  /** The run's base budget: the requested ceiling tightened by its group and run tree. */
  baseBudgetUsd: number;
  /**
   * The most the run may spend through top-ups: the requested ceiling raised by
   * the agent's allowedOverrunPercent, never reserved. Null without an overrun.
   */
  limitUsd: number | null;
  /** The group period or run tree that held the reservation below the agent's own budget. */
  limitedBy?: BudgetConstraint;
  refusal?: string;
  /** What a refusal is recorded from. */
  refusalDetail?: { limit: BudgetConstraint; detail: NonNullable<EffectiveBudgetResult["exhaustedDetail"]> };
}

/** Rounded down to CodingRun's 6 decimal places. */
function floorToMicroUsd(usd: number): number {
  return Math.floor(usd / MIN_RESERVATION_USD) * MIN_RESERVATION_USD;
}

/**
 * A coding run's budget reservation: the requested base (override or the
 * agent's budgetUsd) tightened by its budget group and run tree, where every
 * live in-flight run's unspent hold already counts as spent. Only the base is
 * reserved (CodingRun.budgetReservedUsd, and budgetBaseUsd beside it). The
 * agent's allowedOverrunPercent raises the requested base to the run's limit
 * (CodingRun.budgetLimitUsd), which is never reserved: the run may spend past
 * its base only through top-ups its group and run tree have room for when it
 * needs them (budget-topup.ts). Rounded down to 6 decimal places; a base less
 * than that is refused.
 */
async function reserveCodingBudget(
  tx: DispatchTx,
  agent: DispatchAgent,
  now: Date,
  options: DispatchRunOptions,
): Promise<CodingBudgetReservation> {
  const overrunPercent = agent.allowedOverrunPercent;
  const effective = await effectiveBudgetForRun(tx, agent, now, options.parentRunId);
  const requested = options.budgetUsdOverride ?? Number(agent.budgetUsd);
  const baseBudgetUsd = floorToMicroUsd(Math.min(requested, effective.effectiveBudgetUsd));
  if (baseBudgetUsd < MIN_RESERVATION_USD && effective.exhaustedBy) {
    return {
      budgetUsd: 0,
      baseBudgetUsd: 0,
      limitUsd: null,
      refusal: budgetExhaustedError(effective.exhaustedBy),
      ...(effective.exhaustedDetail
        ? { refusalDetail: { limit: effective.exhaustedBy, detail: effective.exhaustedDetail } }
        : {}),
    };
  }
  const limitUsd = overrunPercent > 0 ? floorToMicroUsd((requested * (100 + overrunPercent)) / 100) : null;
  return {
    budgetUsd: baseBudgetUsd,
    baseBudgetUsd,
    limitUsd: limitUsd !== null && limitUsd > baseBudgetUsd ? limitUsd : null,
    ...(effective.limitedBy ? { limitedBy: effective.limitedBy } : {}),
  };
}

/**
 * Attempts for the persist transaction, and the jittered backoff between
 * them, for serialization failures, deadlocks and transactions that could
 * not start in time (P2028).
 *
 * @internal Exported only for the real-PostgreSQL tests.
 */
export const PERSIST_ATTEMPTS = 8;
const RETRY_BASE_MS = 20;
const RETRY_MAX_MS = 250;

function retryDelayMs(attempt: number): number {
  const ceiling = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
  return Math.floor(ceiling / 2 + Math.random() * (ceiling / 2));
}

/** The branch a coding run works on: its base, and for a continuation, the root's head and id. */
interface CodingBranch {
  baseRef: string;
  headRef?: string;
  continuationOf?: { runId: string };
  rootCodingRunId?: string;
  /** A continuation's git history setting, copied from its root run like its repository rows (#536). */
  gitHistory?: { depth: number | null; full: boolean };
  /** The pull request's effective mergeOrder (effectiveMergeOrder), inherited unless this dispatch sets its own. Undefined for a fresh branch. */
  mergeOrder?: number | null;
}

/**
 * Why a continuation is refused. Dispatch itself gives all but other_agent_run and not_a_coding_run;
 * a caller that names the run directly (trigger_agent's continuePriorRun, see checkContinuePriorRun
 * in mcp/tools/trigger.ts) gives every code, before any run exists, and checks run_not_finished
 * with the same isRunUnfinished rule. run_not_finished comes only from a dispatch that continues
 * a run (trigger_agent, delegation), never from review-fix or mentions (see checkContinuation).
 * Every code has a help article under help/errors/.
 */
export type ContinuationRefusal =
  | "unknown_run"
  | "other_repository"
  | "no_pull_request"
  | "no_pushed_branch"
  | "other_owner"
  | "other_agent_run"
  | "not_a_coding_run"
  | "run_not_finished";

const CONTINUATION_REFUSALS: Readonly<Record<ContinuationRefusal, string>> = {
  unknown_run: "Cannot continue an unknown coding run.",
  other_repository: "Cannot continue a coding run from a different repository.",
  no_pull_request: "Cannot continue a coding run that never opened a pull request.",
  no_pushed_branch: "Cannot continue a local-repository coding run that never pushed a branch.",
  other_owner: "Cannot continue a coding run opened by a different owner's agent.",
  other_agent_run: "Cannot continue a run of a different agent; name a prior run of the agent you trigger.",
  not_a_coding_run: "Cannot continue a run that has no coding run; it ended before its coding run was created.",
  run_not_finished: "Cannot continue a coding run that has not finished; wait until it ends.",
};

/** A continuation refused because of the run it names. Its message is fixed text, safe to show the model. */
export class ContinuationRefusedError extends Error {
  constructor(readonly reason: ContinuationRefusal) {
    super(CONTINUATION_REFUSALS[reason]);
    this.name = "ContinuationRefusedError";
  }
}

export type ContinuationCheck =
  | {
      ok: true;
      root: {
        runId: string;
        baseRef: string;
        headRef: string;
        /** The matched pull request's number: `repo`'s. */
        pullRequestNumber: number;
        repo: RunPullRequestTarget;
      };
    }
  | { ok: false; reason: ContinuationRefusal };

/**
 * Whether this deployment can continue coding run `runId` in `repository`: the
 * run (or its root) is in this database, `repository` is the root's default
 * repository or one of its writable extras (#537 §4), and that repository's
 * pull request was opened. A run id read from a pull request can name a run
 * that another deployment sharing the same App made, so check before relying
 * on one. See resolveRunPullRequest.
 *
 * `dispatchingOwnerId`, when given (even `null`), additionally fails closed
 * unless the root's opening agent has that exact owner: a sibling-hint or a
 * PR's own marker names a run id, but nothing stops it naming a run opened by
 * another owner's agent in the same repository, and continuing that run would
 * let this dispatch push to a PR another owner's agent controls. `undefined`
 * skips the check for callers that only ask "does this deployment know this
 * run at all" (a user-facing refusal message, not a dispatch).
 *
 * `options.requireFinished` refuses (run_not_finished) a run that is still pending or running.
 * Only a dispatch that actually continues the run sets it (continuationRoot: trigger_agent's and a
 * delegation's continuePriorRun). Review-fix and mentions call this only to validate the pull
 * request's marker run, which may legitimately still be going: they wait (in_flight,
 * root_in_flight) or decline (follow_up_running) on their own, so they leave it off.
 */
export async function checkContinuation(
  reader: Pick<DispatchTx, "codingRun" | "codingRunRepository">,
  runId: string,
  repository: string,
  dispatchingOwnerId?: string | null,
  /**
   * The pull request the caller holds (a mention's or a fix round's): its provider, and its number,
   * which the matched repository's pull request must be, so an extra whose pull request was
   * replaced matches its own row rather than the oldest row for that repository. The provider
   * defaults to the repository id's.
   */
  pullRequest?: { provider?: string; number?: number },
  options?: { requireFinished?: boolean },
): Promise<ContinuationCheck> {
  const resolved = await resolveRunPullRequest(reader, {
    markerRunId: runId,
    provider: pullRequest?.provider ?? codeProviderOf(repository),
    repository,
    ...(pullRequest?.number !== undefined ? { pullRequestNumber: pullRequest.number } : {}),
    ...(dispatchingOwnerId !== undefined ? { dispatchingOwnerId } : {}),
    ...(options?.requireFinished ? { requireFinished: true } : {}),
  });
  if (!resolved.ok) return resolved;
  const { root, repo } = resolved;
  return { ok: true, root: { ...root, pullRequestNumber: repo.pullRequestNumber, repo } };
}

function codingTarget(
  reader: CodingRepositoryReader,
  options: DispatchRunOptions,
  profile: { repository: string; baseRef: string },
) {
  return resolveCodingRepository(reader, {
    agentId: options.agentId,
    profile,
    requested: options.codingRepository,
    continuesCodingRunId: options.continuesCodingRunId,
    requireExplicit: options.requireExplicitRepository,
  });
}

/**
 * The earlier run a fresh dispatch should add to instead of opening another PR: the newest run
 * in this repository whose branch is the named one (the caller's `branch`, else the issue key)
 * or a numbered repeat of it, that opened a pull request, passes the continuation checks
 * (same repository, same owner), and is not known to be merged or closed. Wardby records a PR's
 * state only for issue-linked PRs (IssuePullRequest), so a PR with no such record counts as open.
 * Undefined when the dispatch names no branch, or sets its own base or continuation.
 */
async function findContinuableRun(
  reader: Pick<DispatchTx, "codingRun" | "codingRunRepository" | "issuePullRequest">,
  options: DispatchRunOptions,
  profile: { repository: string },
  ownerId: string | null,
  issueKey: string | undefined,
): Promise<string | undefined> {
  if (options.continuesCodingRunId !== undefined || options.codingBaseRef !== undefined) return undefined;
  const base = namedHeadRefBase({ requestedName: options.codingBranch, issueKey });
  if (base === undefined) return undefined;
  const candidates = await reader.codingRun.findMany({
    where: { repository: profile.repository, headRef: { startsWith: base }, rootCodingRunId: null },
    orderBy: [{ run: { startedAt: "desc" } }, { runId: "desc" }],
    select: { runId: true, headRef: true },
    take: 20,
  });
  for (const candidate of candidates) {
    if (!isRepeatOf(base, candidate.headRef)) continue;
    const closed = await reader.issuePullRequest.findFirst({
      where: { openedByRunId: candidate.runId, state: { in: ["merged", "closed"] } },
      select: { id: true },
    });
    if (closed) continue;
    if ((await checkContinuation(reader, candidate.runId, profile.repository, ownerId)).ok) return candidate.runId;
  }
  return undefined;
}

/**
 * Resolves a coding run's branch: an override, else a continuation root's
 * (see checkContinuation), else the profile's base.
 */
async function resolveCodingBranch(
  reader: Pick<DispatchTx, "codingRun" | "codingRunRepository">,
  options: DispatchRunOptions,
  profile: { repository: string; baseRef: string },
  /** The dispatched (continuing) agent's current owner; checkContinuation fails closed against it. */
  ownerId: string | null,
): Promise<CodingBranch> {
  if (options.continuesCodingRunId === undefined) return { baseRef: options.codingBaseRef ?? profile.baseRef };
  if (options.codingBaseRef !== undefined) {
    throw new Error("continuesCodingRunId cannot be combined with codingBaseRef.");
  }
  if (options.codingBranch !== undefined) {
    throw new Error("continuesCodingRunId cannot be combined with codingBranch.");
  }
  const root = await continuationRoot(reader, options.continuesCodingRunId, profile.repository, ownerId);
  const rootHistory = await reader.codingRun.findUniqueOrThrow({
    where: { runId: root.runId },
    select: { gitHistoryDepth: true, gitHistoryFull: true },
  });
  return {
    baseRef: root.baseRef,
    headRef: root.headRef,
    continuationOf: { runId: root.runId },
    rootCodingRunId: root.runId,
    gitHistory: { depth: rootHistory.gitHistoryDepth, full: rootHistory.gitHistoryFull },
    mergeOrder: await effectiveMergeOrder(reader, root.runId),
  };
}

/**
 * The root a continuation dispatch continues (see checkContinuation): its /workspace is always the
 * root's default repository, so a check that matched one of the root's extras is refused as another
 * repository. A root whose default repository has no pull request yet (it had no changes, or its
 * publish failed) while another repository of its set opened one is still continued: the follow-up
 * retries the default repository's publish (#537 §3/§4).
 */
async function continuationRoot(
  reader: Pick<DispatchTx, "codingRun" | "codingRunRepository">,
  runId: string,
  repository: string,
  ownerId: string | null,
): Promise<{ runId: string; baseRef: string; headRef: string }> {
  // A run that is still going has no final branch or pull request to continue yet.
  const check = await checkContinuation(reader, runId, repository, ownerId, undefined, { requireFinished: true });
  if (check.ok) {
    if (check.root.repo.kind !== "default") throw new ContinuationRefusedError("other_repository");
    return check.root;
  }
  if (check.reason !== "no_pull_request") throw new ContinuationRefusedError(check.reason);
  // The owner check came before no_pull_request, so it passed.
  const marked = await reader.codingRun.findUnique({
    where: { runId },
    select: { runId: true, rootCodingRunId: true },
  });
  const rootId = marked?.rootCodingRunId ?? marked?.runId;
  const root = rootId
    ? await reader.codingRun.findUnique({
        where: { runId: rootId },
        select: { runId: true, repository: true, baseRef: true, headRef: true, result: true },
      })
    : null;
  if (!root || !sameRepository(root.repository, repository)) throw new ContinuationRefusedError("no_pull_request");
  // A local repository has no pull requests: its runs push their branch (wardby/run-<root id>) into
  // the repository instead, and a follow-up continues on that branch exactly as a pull request
  // continuation does on the pull request's head branch.
  if (codeProviderOf(root.repository) === "local") {
    if (!(await pushedRootBranch(reader, root))) throw new ContinuationRefusedError("no_pushed_branch");
  } else if (
    (await rootPullRequests(reader, root.runId)).length === 0 &&
    // A hosted run that pushed its branch with no pull request (#586) is continued on that branch, as a
    // local repository's is; a follow-up that does not ask for branch only then opens the PR.
    !(await pushedRootBranch(reader, root))
  ) {
    throw new ContinuationRefusedError("no_pull_request");
  }
  return { runId: root.runId, baseRef: root.baseRef, headRef: root.headRef };
}

/**
 * Whether the root's branch was pushed: the root's own result, or any continuation's, is
 * branch_pushed on the root's head branch (a continuation pushes to the same branch).
 */
async function pushedRootBranch(
  reader: Pick<DispatchTx, "codingRun">,
  root: { runId: string; headRef: string; result: unknown },
): Promise<boolean> {
  const pushed = (value: unknown) => {
    const result = publicCodingRunResult(value);
    return result?.outcome === "branch_pushed" && result.headRef === root.headRef;
  };
  if (pushed(root.result)) return true;
  const continuations = await reader.codingRun.findMany({
    where: { rootCodingRunId: root.runId },
    select: { result: true },
  });
  return continuations.some((continuation) => pushed(continuation.result));
}

/**
 * The pull request's current merge step: the newest non-null mergeOrder
 * (by run start) among the root coding run and every continuation of it
 * (CodingRun.rootCodingRunId, indexed), or null when none set one. A
 * continuation that omits mergeOrder inherits this, so an earlier
 * continuation's override is kept rather than reverting to the root's.
 */
async function effectiveMergeOrder(reader: Pick<DispatchTx, "codingRun">, rootRunId: string): Promise<number | null> {
  const newest = await reader.codingRun.findFirst({
    where: { OR: [{ runId: rootRunId }, { rootCodingRunId: rootRunId }], mergeOrder: { not: null } },
    orderBy: [{ run: { startedAt: "desc" } }, { runId: "desc" }],
    select: { mergeOrder: true },
  });
  return newest?.mergeOrder ?? null;
}

/**
 * Resolves the CodingRun's mergeOrder: the caller's own value if given (an
 * integer 1-99; anything else throws), else the inherited effective value
 * (undefined for a fresh branch), else null (no order).
 */
function resolveMergeOrder(options: DispatchRunOptions, inherited: number | null | undefined): number | null {
  if (options.mergeOrder === undefined) return inherited ?? null;
  if (!Number.isInteger(options.mergeOrder) || options.mergeOrder < 1 || options.mergeOrder > 99) {
    throw new Error("invalid_merge_order");
  }
  return options.mergeOrder;
}

/** What dispatch learned about a coding run's .wardby/services.yaml before its transaction. */
export type DeclarationOutcome =
  { kind: "none" } | { kind: "declared"; declaration: ServiceDeclaration } | { kind: "refused"; refusal: string };

interface ServiceDeclarationRead {
  /** The profile the branch was resolved from; the transaction refuses a profile that changed since. */
  repository: string;
  profileBaseRef: string;
  branch: CodingBranch;
  outcome: DeclarationOutcome;
}

/** Read failures that are the file's fault rather than the host's: reported as an invalid declaration. */
const UNREADABLE_DECLARATION: Readonly<Record<string, string>> = {
  github_file_too_large: `it is larger than ${MAX_SERVICE_DECLARATION_BYTES} bytes`,
  github_file_not_a_file: "it is not a file",
  github_file_not_utf8: "it is not UTF-8 text",
  local_file_too_large: `it is larger than ${MAX_SERVICE_DECLARATION_BYTES} bytes`,
  local_file_not_a_file: "it is not a file",
  local_file_not_utf8: "it is not UTF-8 text",
};

/**
 * The knowledge note's input (docs/knowledge.md): the repository's bundle
 * index at the run's base (in the folder .wardby/knowledge.yaml names, else
 * docs/knowledge/), read before the transaction like the services
 * declaration. Any failure means no note, never a failed dispatch.
 */
async function readKnowledgeIndex(
  options: DispatchRunOptions,
  profile: { repository: string; baseRef: string },
  resolvedBranch: { baseRef: string } | undefined,
  ownerId: string | null,
): Promise<KnowledgeNoteInput | undefined> {
  if (!options.executor.readCodingRepositoryFile) return undefined;
  let baseRef: string;
  try {
    // Resolved here, inside the try: a branch problem is the transaction's to report, not the note's.
    baseRef = (resolvedBranch ?? (await resolveCodingBranch(options.db, options, profile, ownerId))).baseRef;
  } catch (err) {
    dispatchLog.warn({ err, repository: profile.repository }, "knowledge index read failed; dispatching without it");
    return undefined;
  }
  return readKnowledgeIndexAt(options.executor, profile.repository, baseRef);
}

/** The bundle index at a known base ref; also how a deferred coding run reads it when it starts. */
export async function readKnowledgeIndexAt(
  executor: Executor,
  repository: string,
  baseRef: string,
): Promise<KnowledgeNoteInput | undefined> {
  const readFile = executor.readCodingRepositoryFile?.bind(executor);
  if (!readFile) return undefined;
  const ref = normalizeGitRef(baseRef);
  // The repository may name its bundle folder in .wardby/knowledge.yaml; anything wrong with that file falls back to the default.
  const { bundlePath, warning } = await resolveKnowledgeLocation(() =>
    readFile({ repository, baseRef: ref, path: KNOWLEDGE_CONFIG_PATH, maxBytes: KNOWLEDGE_CONFIG_MAX_BYTES }),
  );
  if (warning) dispatchLog.warn({ repository, baseRef: ref }, warning);
  try {
    const indexText = await readFile({
      repository,
      baseRef: ref,
      path: `${bundlePath}/index.md`,
      maxBytes: KNOWLEDGE_INDEX_READ_MAX_BYTES,
    });
    return indexText ? { bundlePath, indexText } : undefined;
  } catch (err) {
    if (err instanceof Error && err.message in UNREADABLE_DECLARATION) {
      dispatchLog.info({ repository, reason: err.message }, "knowledge index unreadable; dispatching without it");
      return undefined;
    }
    dispatchLog.warn({ err, repository }, "knowledge index read failed; dispatching without it");
    return undefined;
  }
}

/**
 * Coding-run services (docs/coding-services.md): resolves the run's branch and
 * reads the repository's declaration from its base, then parses it. A network
 * call, so it runs before the Serializable transaction, which reuses the
 * branch and resolves the services against the catalog and the agent.
 */
async function readServiceDeclaration(
  options: DispatchRunOptions,
  profile: { repository: string; baseRef: string },
  ownerId: string | null,
): Promise<ServiceDeclarationRead> {
  const branch = await resolveCodingBranch(options.db, options, profile, ownerId);
  return {
    repository: profile.repository,
    profileBaseRef: profile.baseRef,
    branch,
    outcome: await readServiceDeclarationAt(options.executor, profile.repository, branch.baseRef),
  };
}

/** The declaration at a known base ref, parsed; also how a deferred coding run reads it when it starts. */
export async function readServiceDeclarationAt(
  executor: Executor,
  repository: string,
  baseRef: string,
): Promise<DeclarationOutcome> {
  if (!executor.readCodingServiceDeclaration) return { kind: "none" };
  let text: string | null;
  try {
    text = await executor.readCodingServiceDeclaration({ repository, baseRef: normalizeGitRef(baseRef) });
  } catch (err) {
    const reason = UNREADABLE_DECLARATION[err instanceof Error ? err.message : ""];
    if (reason) {
      return {
        kind: "refused",
        refusal: serviceRefusal("service_declaration_invalid", invalidDeclarationSentence(reason)),
      };
    }
    dispatchLog.warn({ err, repository }, "could not read the repository's service declaration");
    return {
      kind: "refused",
      refusal: serviceRefusal("service_declaration_unavailable", DECLARATION_UNAVAILABLE_SENTENCE),
    };
  }
  if (text === null) return { kind: "none" };
  try {
    return { kind: "declared", declaration: parseServiceDeclaration(text) };
  } catch (err) {
    if (!(err instanceof ServiceDeclarationError)) throw err;
    return {
      kind: "refused",
      refusal: serviceRefusal("service_declaration_invalid", invalidDeclarationSentence(err.reason)),
    };
  }
}

/**
 * Inside the transaction: the run's services, or the refusal that stops it. Takes only the
 * catalog, so a deferred coding run's start resolves them the same way with a plain client.
 */
export async function resolveDispatchServices(
  tx: Pick<Prisma.TransactionClient, "codingService">,
  outcome: DeclarationOutcome,
  allowed: unknown,
  executor: Executor,
  provider: CodingProvider,
  request: string,
  instructions: string | null,
): Promise<ServiceResolution> {
  if (outcome.kind === "refused") return { refusal: outcome.refusal };
  if (outcome.kind === "none" || declaredEntries(outcome.declaration).length === 0) return { services: [] };
  if (executor.supportsCodingServices?.(provider) !== true) {
    return { refusal: serviceRefusal("service_launcher_unsupported", LAUNCHER_UNSUPPORTED_SENTENCE) };
  }
  const resolution = await resolveRunServices(
    { findMany: (args) => tx.codingService.findMany(args) },
    outcome.declaration,
    parseAllowedServiceNames(allowed),
    request,
    instructions,
  );
  if ("services" in resolution) {
    // Codex forwarding is a follow-up: until it lands a Codex run with a toolchain is refused, never
    // run in the worker's own image as if the repository had declared none.
    const toolchain = runToolchain(resolution.services);
    if (toolchain && provider === "codex") {
      return { refusal: serviceRefusal("service_launcher_unsupported", codexToolchainSentence(toolchain.name)) };
    }
    // Unknown and disallowed services were refused above with their own codes; the launcher is
    // asked only about the validated catalog snapshot, and only a validated name reaches a sentence.
    // A kind the launcher doesn't start first (docker needs Kubernetes with gVisor), then its own checks.
    const wrongKind = unsupportedKindService(resolution.services, (kind) => executor.supportsCodingServiceKind?.(kind));
    if (wrongKind) {
      return {
        refusal: serviceRefusal("service_kind_unsupported", kindUnsupportedSentence(wrongKind.name, wrongKind.kind)),
      };
    }
    const unstartable = executor.unstartableCodingServices?.(resolution.services) ?? [];
    if (unstartable.length > 0) {
      return { refusal: serviceRefusal("service_launcher_unsupported", unstartableServiceSentence(unstartable[0])) };
    }
  }
  return resolution;
}

/** The run's extra repositories (#537 §1) from the agent's set-eligible links, before any ref is resolved. */
async function planExtras(
  reader: Pick<DispatchTx, "agentRepository">,
  options: DispatchRunOptions,
  target: CodingRepositoryTarget,
  profile: { baseRef: string; gitHistoryDepth: number | null; gitHistoryFull: boolean },
): Promise<PlannedRunRepository[]> {
  const links = await reader.agentRepository.findMany({
    where: { agentId: options.agentId, agent: LIVE_AGENT, ...CODING_SET_LINK_FILTER },
    select: {
      id: true,
      name: true,
      provider: true,
      repository: true,
      access: true,
      baseRef: true,
      ref: true,
      refFromFile: true,
      inDefaultSet: true,
      asRemote: true,
      createdAt: true,
    },
  });
  return planRepositorySet({
    links,
    workspace: { provider: codeProviderOf(target.repository), repository: target.repository },
    requested: options.codingRepositories,
    limit: loadCodingRunRepositoryLimit(),
    profileBaseRef: profile.baseRef,
    historyOn: profile.gitHistoryFull || profile.gitHistoryDepth !== null,
  });
}

/** What a plan is compared by: a link changed between the preview and the transaction refuses the dispatch. */
function planKey(plan: readonly PlannedRunRepository[]): string {
  return JSON.stringify(plan.map((r) => [r.name, r.linkId, r.access, r.requestedRef ?? r.refFromFile, r.asRemote]));
}

/**
 * Every extra repository through the repository-access gate (the GitHub allowlist included, for read
 * links too), before any of their refs is read: nothing is fetched from a repository the agent may not
 * use. Returns the refusal (`repo_access_<reason>: …`) for the first denied row, else undefined. A row
 * whose link is gone is not authorized.
 */
export async function authorizeRunRepositories(
  reader: Pick<DispatchTx, "agentRepository">,
  executor: Executor,
  agentId: string,
  ownerId: string | null,
  rows: readonly Pick<PlannedRunRepository, "linkId" | "provider" | "repository" | "access">[],
): Promise<string | undefined> {
  if (rows.length === 0) return undefined;
  if (!executor.authorizeCodingRepository) throw codingRepositoriesUnsupported();
  const linkIds = rows.flatMap((r) => (r.linkId === null ? [] : [r.linkId]));
  const links = await reader.agentRepository.findMany({
    where: { agentId, agent: LIVE_AGENT, id: { in: linkIds } },
    select: { id: true, access: true, authorizedVia: true },
  });
  for (const row of rows) {
    const link = links.find((l) => l.id === row.linkId && l.access === row.access);
    const decision = link
      ? await executor.authorizeCodingRepository({
          ownerId,
          provider: row.provider,
          repository: row.repository,
          required: requiredLevel(row.access === "read" ? "coding_read" : "coding"),
          authorizedVia: link.authorizedVia,
        })
      : ({ ok: false, reason: "not_authorized" } as const);
    if (!decision.ok) return `repo_access_${decision.reason}: ${describeDenial(decision, row.repository)}`;
  }
  return undefined;
}

/** A deployment whose executor cannot authorize or resolve extra repositories: a set refusal, so every entry point maps it. */
function codingRepositoriesUnsupported(): RepositorySetRefusedError {
  return new RepositorySetRefusedError(
    "coding_repositories_unsupported",
    "this deployment cannot resolve extra repositories.",
  );
}

/** Resolves a plan's refs with the executor; throws coding_repositories_unsupported without its methods. */
export function resolveExtrasWith(
  executor: Executor,
  plan: readonly PlannedRunRepository[],
  workspace: { repository: string; baseRef: string },
): Promise<ResolvedRunRepository[]> {
  if (plan.length === 0) return Promise.resolve([]);
  const readFile = executor.readCodingRepositoryFile?.bind(executor);
  const resolveRef = executor.resolveCodingRepositoryRef?.bind(executor);
  if (!readFile || !resolveRef) throw codingRepositoriesUnsupported();
  return resolveRepositorySetRefs(plan, { workspace, readFile, resolveRef });
}

/**
 * A continuation's rows: its root's, as they are (D5); never re-resolved. Each keeps its root row's
 * merge order (#537), so a pull request the continuation records on its own row (a replacement)
 * is still an ordered member of the set (orderedSeeds) when its publish sets no order of its own.
 * Its outcome (result, pullRequestNumber, markedReadyAt and the description columns) is its own to
 * record: a row names only a pull request its own run published.
 */
export async function copyRootRepositoryRows(
  tx: Pick<DispatchTx, "codingRunRepository">,
  rootRunId: string,
  runId: string,
): Promise<void> {
  const rows = await tx.codingRunRepository.findMany({ where: { runId: rootRunId }, orderBy: { position: "asc" } });
  if (rows.length === 0) return;
  await tx.codingRunRepository.createMany({
    data: rows.map((r) => ({
      runId,
      position: r.position,
      name: r.name,
      access: r.access,
      provider: r.provider,
      repository: r.repository,
      requestedRef: r.requestedRef,
      refFromFile: r.refFromFile,
      resolvedSha: r.resolvedSha,
      viaRepositoryLink: r.viaRepositoryLink,
      asRemote: r.asRemote,
      linkId: r.linkId,
      baseRef: r.baseRef,
      headRef: r.headRef,
      mergeOrder: r.mergeOrder,
    })),
  });
}

/**
 * The plan a continuation's root run was built from (spec §7), or null when the root built from none.
 * Read before the transaction; the transaction's continuation check decides whether the root may be
 * continued at all. The root's owner and repository are checked first, cheaply, so another owner's
 * plan (or another repository's) is never loaded: another owner's root is refused here with the
 * transaction's own other_owner; a root in another repository gives no recorded plan.
 */
async function recordedRootPlan(
  db: Pick<DispatchDb, "codingRun">,
  continuesCodingRunId: string,
  dispatching: { ownerId: string | null; repository: string | undefined },
): Promise<{ planSetId: string; number: number; versions: BuildPlan["versions"]; ticket: number | null } | null> {
  const marked = await db.codingRun.findUnique({
    where: { runId: continuesCodingRunId },
    select: { runId: true, rootCodingRunId: true },
  });
  if (!marked) return null;
  const root = await db.codingRun.findUnique({
    where: { runId: marked.rootCodingRunId ?? marked.runId },
    select: {
      repository: true,
      planSetId: true,
      planNumber: true,
      planVersions: true,
      planTicket: true,
      run: { select: { agent: { select: { ownerId: true } } } },
    },
  });
  if (!root) return null;
  const rootOwnerId = root.run?.agent?.ownerId ?? null;
  if (dispatching.ownerId === null || rootOwnerId === null || rootOwnerId !== dispatching.ownerId) {
    throw new ContinuationRefusedError("other_owner");
  }
  if (dispatching.repository === undefined || !sameRepository(root.repository, dispatching.repository)) return null;
  const versions = readPlanVersions(root.planVersions);
  if (!root.planSetId || root.planNumber === null || !versions) return null;
  return { planSetId: root.planSetId, number: root.planNumber, versions, ticket: root.planTicket };
}

/**
 * Persists every detached run input in one transaction, then invokes the
 * executor only after commit. A null result means the caller's transactional
 * claim was no longer valid (for example, a schedule was already claimed).
 */
export async function dispatchRun(options: DispatchRunOptions): Promise<DispatchRunResult | null> {
  const now = options.now ?? new Date();
  if (options.continuesCodingRunId !== undefined && options.codingRepositories !== undefined) {
    // A continuation always works in its root's set (#537 §4): a list here would be ignored, so it is refused.
    throw new RepositorySetRefusedError(
      "invalid_repositories",
      "a continuation works in its root run's repositories; leave repositories out.",
    );
  }
  // Read outside the transaction only to decide whether to take the group
  // dispatch lock before the transaction's first read, and whether to read the
  // repository's service declaration (a network call); everything the run is
  // built from is re-read inside. If the agent changes in between, the
  // Serializable transaction still refuses a conflicting commit.
  const preview = await options.db.agent.findUnique({
    where: liveAgentWhere({ id: options.agentId }),
    select: {
      kind: true,
      ownerId: true,
      budgetGroupId: true,
      systemPrompt: true,
      codingProfile: {
        select: {
          defaultTask: true,
          repository: true,
          baseRef: true,
          services: true,
          gitHistoryDepth: true,
          gitHistoryFull: true,
          planDocument: true,
          buildFromPlan: true,
        },
      },
    },
  });
  const lockGroups = preview?.kind === "coding" && preview.budgetGroupId != null;
  // The native gateway's executor has no coding configuration: the run is recorded
  // unresolved and the process that starts it reads and resolves (resolveDeferredCodingRun).
  const deferCoding = options.executor.defersCodingResolution === true;
  // The repository this run works in, resolved from the agent's list before any network read. A
  // refusal propagates: nothing has been written, and it is not a retryable conflict.
  const previewTarget =
    !deferCoding && preview?.kind === "coding" && preview.codingProfile
      ? await codingTarget(options.db, options, preview.codingProfile)
      : undefined;
  // The run's extra repositories (#537): planned from the agent's links, each authorized, then each
  // ref resolved to a commit, all before the transaction (network calls). A set or ref refusal
  // propagates to a waiting caller: nothing has been written. A scheduled run has no caller waiting,
  // so its set or ref refusal commits as a refused run below instead, like an access denial: the
  // schedule advances rather than the scheduler retrying, and calling the host, on every tick. Its
  // error is the refusal's own message, which never carries a ref file's content.
  // A continuation takes its root's rows instead, and a deferred run resolves them when it starts.
  const setRefusalOf = (err: unknown): string | undefined =>
    options.trigger === "scheduled" &&
    (err instanceof RepositorySetRefusedError ||
      err instanceof RepositoryRefUnreadableError ||
      err instanceof PlanRefusedError)
      ? err.message
      : undefined;
  let previewPlan: PlannedRunRepository[] | undefined;
  let resolvedExtras: ResolvedRunRepository[] = [];
  let extrasRefusal: string | undefined;
  if (!deferCoding && preview?.codingProfile && previewTarget && options.continuesCodingRunId === undefined) {
    try {
      previewPlan = await planExtras(options.db, options, previewTarget, preview.codingProfile);
      extrasRefusal = await authorizeRunRepositories(
        options.db,
        options.executor,
        options.agentId,
        preview.ownerId ?? null,
        previewPlan,
      );
      if (!extrasRefusal) {
        resolvedExtras = await resolveExtrasWith(options.executor, previewPlan, {
          repository: previewTarget.repository,
          baseRef: options.codingBaseRef ?? previewTarget.baseRef,
        });
      }
    } catch (err) {
      extrasRefusal = setRefusalOf(err);
      if (extrasRefusal === undefined) throw err;
    }
  }
  // Only an agent allowed some service reads the repository's declaration; any
  // other coding agent never calls the host for it and gets no services.
  // A run the set already refuses reads neither.
  const declarationRead =
    !deferCoding &&
    !extrasRefusal &&
    preview?.kind === "coding" &&
    preview.codingProfile &&
    previewTarget &&
    parseAllowedServiceNames(preview.codingProfile.services).length > 0
      ? await readServiceDeclaration(options, previewTarget, preview.ownerId ?? null)
      : undefined;
  // The knowledge note's input: the repository's bundle index at the run's base (a network call).
  const knowledgeIndex =
    !deferCoding &&
    !extrasRefusal &&
    preview?.kind === "coding" &&
    preview.codingProfile &&
    previewTarget &&
    options.executor.readCodingRepositoryFile
      ? await readKnowledgeIndex(options, previewTarget, declarationRead?.branch, preview.ownerId ?? null)
      : undefined;
  // Plan files given as input (a revision, B8): bounded before anything is written.
  try {
    assertPlanFilesWithinLimits(options.planInputFiles ?? []);
  } catch (err) {
    if (err instanceof Error && err.message === "plan_too_large") {
      throw new PlanRefusedError("plan_too_large", "the plan's input files exceed the plan limits");
    }
    throw err;
  }
  try {
    assertPlanFilesWithinLimits(options.routedInputFiles ?? []);
  } catch (err) {
    if (err instanceof Error && err.message === "plan_too_large") {
      throw new PlanRefusedError("plan_too_large", "the routed documents exceed the plan file limits");
    }
    throw err;
  }
  // Plan documents (spec §2): the number and the planner check are decided here, before the
  // transaction, so a refusal leaves no Run row behind. attributeRun runs inside the transaction,
  // after the Run row exists, so the issue is read the way resolvePlanNumber does.
  // A malformed stored setting is treated as no plan setting (logged by agent id only, never the
  // value) so a bad row cannot stop every dispatch of the agent.
  let planSetting: ReturnType<typeof readPlanDocument> = null;
  if (preview?.kind === "coding" && options.withoutPlanDocument !== true) {
    try {
      planSetting = readPlanDocument(preview.codingProfile?.planDocument, preview.ownerId ?? null);
    } catch {
      dispatchLog.warn(
        { agentId: options.agentId },
        "stored planDocument is malformed; dispatching without plan documents",
      );
    }
  }
  const planNumber =
    preview?.kind === "coding" && (planSetting || preview.codingProfile?.buildFromPlan)
      ? await resolvePlanNumber(options.db, options)
      : undefined;
  let planRefusal: string | undefined;
  if (planSetting && planNumber === undefined) {
    const err = new PlanRefusedError("plan_number_missing", "a planner run needs an issue or a planNumber");
    planRefusal = setRefusalOf(err);
    if (planRefusal === undefined) throw err;
  }
  // Plan sections ride in the stored request (R9), never the knowledge slot: a deferred composer
  // (deferred-coding.ts) composes coding.task from the request later.
  const planSections: string[] = [];
  const planRepositoryFolder =
    planSetting?.store === "repository" && planNumber !== undefined ? planFolderFor(planSetting, planNumber) : null;
  if (planSetting && planNumber !== undefined && options.planInputFiles === undefined) {
    planSections.push(
      plannerTaskNote({
        store: planSetting.store,
        folder: planSetting.store === "wardby" ? PLAN_FOLDER_PATH : (planRepositoryFolder as string),
        number: planNumber,
      }),
    );
  }
  // Building from an approved plan (spec §7): decided before the transaction so a refusal leaves no
  // Run row. Its section rides in the stored request (R9) and its files are input rows (R4, R14).
  let buildPlan: BuildPlan | null = null;
  let runPlanTicket = options.planTicket ?? null;
  // The run's repository: the resolved target, or (deferred) the requested or profile repository.
  // resolveBuildPlan normalizes it and matches it case-insensitively, as the host does.
  const buildRepository = previewTarget?.repository ?? options.codingRepository ?? preview?.codingProfile?.repository;
  if (preview?.kind === "coding" && preview.codingProfile?.buildFromPlan && planRefusal === undefined) {
    try {
      // A continuation (a fix round, a follow-up) of a root that recorded a plan builds from exactly
      // the versions its root was built from: no approval gate, so reopening a document never refuses
      // work on a build already made. Any other continuation passes the gate like a fresh build.
      const recorded =
        options.continuesCodingRunId !== undefined
          ? await recordedRootPlan(options.db, options.continuesCodingRunId, {
              ownerId: preview.ownerId ?? null,
              repository: buildRepository,
            })
          : null;
      if (recorded) {
        runPlanTicket = options.planTicket ?? recorded.ticket;
        buildPlan = await resolveRecordedBuildPlan(options.db, options.secretCipher, {
          builderAgentId: options.agentId,
          planSetId: recorded.planSetId,
          number: recorded.number,
          versions: recorded.versions,
          ...(runPlanTicket !== null ? { ticket: runPlanTicket } : {}),
        });
      } else if (planNumber !== undefined && buildRepository) {
        buildPlan = await resolveBuildPlan(options.db, options.secretCipher, {
          builderAgentId: options.agentId,
          builderOwnerId: preview.ownerId ?? null,
          repository: buildRepository,
          number: planNumber,
          ...(options.planTicket !== undefined ? { ticket: options.planTicket } : {}),
        });
      }
    } catch (err) {
      if (!(err instanceof PlanRefusedError)) throw err;
      planRefusal = setRefusalOf(err);
      if (planRefusal === undefined) throw err;
    }
    if (buildPlan) planSections.push(buildPlan.taskSection);
  }
  // A plan ticket start builds only from the set it was started for, checked after the gate.
  if (
    options.expectedPlanSetId !== undefined &&
    planRefusal === undefined &&
    buildPlan?.planSetId !== options.expectedPlanSetId
  ) {
    const err = new PlanRefusedError("plan_not_approved", "the build would not use the plan set it was started for");
    planRefusal = setRefusalOf(err);
    if (planRefusal === undefined) throw err;
  }
  const runPlanInputFiles =
    options.planInputFiles ?? buildPlan?.planInputFiles ?? (planSetting ? [] : (options.routedInputFiles ?? []));
  if (planSections.length > 0 && planRefusal === undefined) {
    try {
      composeCodingTask(
        preview?.systemPrompt,
        withPlanSections(options.codingTask ?? preview?.codingProfile?.defaultTask ?? "", planSections),
      );
    } catch {
      // Refused like a missing number: a scheduled planner commits a refused run rather than
      // throwing on every tick.
      const err = new PlanRefusedError("plan_too_large", "the plan instructions do not fit the coding task limit");
      planRefusal = setRefusalOf(err);
      if (planRefusal === undefined) throw err;
    }
  }
  const persistOnce = () =>
    options.db.$transaction(
      async (tx) => {
        if (lockGroups) await tx.$executeRawUnsafe(GROUP_DISPATCH_LOCK_SQL);
        if (options.lockAgent) {
          const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "Agent" WHERE "id" = ${options.agentId} AND "deletedAt" IS NULL FOR UPDATE SKIP LOCKED
      `;
          if (locked.length === 0) return null;
        }

        const agent = await tx.agent.findUnique({
          where: liveAgentWhere({ id: options.agentId }),
          include: { codingProfile: true },
        });
        if (!agent) throw new Error(`Unknown agent "${options.agentId}".`);
        // No router or agent run starts for a parked, done or ended project (spec section 5): neither a run given
        // the project nor a sub-agent of a run that works for it. Read FOR SHARE, so a Stop or Park that commits
        // first is seen and one that comes later waits for this run.
        // A continuation (a review fix round, a resumed coding run) works for its original run's project.
        const workingFor =
          options.projectId ??
          (options.parentRunId ? await projectForRun(tx, options.parentRunId) : null) ??
          (options.continuesCodingRunId ? await projectForRun(tx, options.continuesCodingRunId) : null);
        if (workingFor) {
          const rows = await tx.$queryRaw<{ state: string }[]>`
            SELECT "state" FROM "Project" WHERE "id" = ${workingFor} FOR SHARE`;
          if (rows[0]?.state !== "open") throw new Error("project_not_open");
        }
        if (options.beforePersist && !(await options.beforePersist(tx, agent))) return null;

        if (options.taskOverride !== undefined && agent.kind !== "native") {
          throw new Error("taskOverride can only be supplied for a native agent.");
        }

        // A coding run's services are resolved, and its budget reserved, here,
        // at dispatch (E-01): the container only ever checks the run's own
        // reservation. A native run computes its effective budget in
        // executeRun's load step instead.
        let codingBudget: CodingBudgetReservation | undefined;
        let codingEntry: ResolvedCatalogEntry | undefined;
        let modelFailure: string | undefined;
        let services: ResolvedCodingService[] = [];
        let servicesRefusal: string | undefined;
        let target: CodingRepositoryTarget | undefined;
        let inTxPlan: PlannedRunRepository[] = [];
        let inTxSetRefusal: string | undefined;
        if (agent.kind === "coding") {
          if (!agent.codingProfile) throw new Error(`Coding agent "${agent.id}" has no coding profile.`);
          // An unknown coding provider is a broken profile, not a catalog state: still thrown.
          assertCodingProvider(agent.codingProfile.provider);
          // Resolved again inside the transaction: an unlink since the preview refuses the run here.
          target = await codingTarget(tx, options, agent.codingProfile);
          if (options.continuesCodingRunId === undefined) {
            // Planned again inside the transaction: a link changed since the preview refuses the dispatch.
            // A scheduled run's set refusal commits as a refused run (see the preview above).
            try {
              inTxPlan = await planExtras(tx, options, target, agent.codingProfile);
            } catch (err) {
              inTxSetRefusal = setRefusalOf(err);
              if (inTxSetRefusal === undefined) throw err;
            }
            if (!deferCoding && !inTxSetRefusal && planKey(inTxPlan) !== planKey(previewPlan ?? [])) {
              throw new Error("The coding agent's repository links changed during dispatch; try again.");
            }
          }
          // Recorded on the run row below: the run is billed at this entry for its whole life.
          // A model the catalog cannot run (missing, disabled, or another provider's) fails
          // the run here instead of throwing: the run row commits with the reason, so the
          // caller's own writes stand (a scheduler's lastScheduledAt, a mention's status
          // row) and the owner sees why in list_runs, rather than a rolled-back
          // transaction that a scheduler would retry on every tick.
          try {
            codingEntry = resolveCodingEntry(agent.codingProfile.provider, agent.model);
          } catch (err) {
            if (!(err instanceof ModelUnavailableError || err instanceof CodingModelProviderMismatchError)) throw err;
            modelFailure = err.message;
          }
          if (!modelFailure && declarationRead) {
            if (declarationRead.repository !== target.repository || declarationRead.profileBaseRef !== target.baseRef) {
              // The declaration was read for a profile that changed before this transaction.
              throw new Error("The coding agent's repository or base branch changed during dispatch; try again.");
            }
            // A missing request fails below, with its own error.
            const request = options.codingTask ?? agent.codingProfile.defaultTask ?? "";
            const resolved = await resolveDispatchServices(
              tx,
              declarationRead.outcome,
              agent.codingProfile.services,
              options.executor,
              agent.codingProfile.provider,
              request,
              agent.systemPrompt,
            );
            if ("refusal" in resolved) servicesRefusal = resolved.refusal;
            else services = resolved.services;
          }
          if (!modelFailure && !servicesRefusal && !extrasRefusal && !inTxSetRefusal && !planRefusal) {
            codingBudget = await reserveCodingBudget(tx, agent, now, options);
          }
        }
        const refusal = modelFailure
          ? undefined
          : (servicesRefusal ?? inTxSetRefusal ?? extrasRefusal ?? planRefusal ?? codingBudget?.refusal);

        // A router's own top-level run is a hand-off to a router (spec section 6): its project is made with it, so
        // the sets its runs make become that project's stages. A refused or failed run starts nothing.
        const ownProjectOwner = options.triggeredById ?? agent.ownerId;
        const projectId =
          options.projectId != null
            ? options.projectId
            : options.newProject &&
                agent.router &&
                // A router that makes no project (router-project.ts) runs on its own here too.
                agent.routerProject !== "none" &&
                !options.parentRunId &&
                !modelFailure &&
                !refusal &&
                ownProjectOwner
              ? await createEmptyProjectIn(tx, {
                  ownerId: ownProjectOwner,
                  routerAgentId: agent.id,
                  triggerKind: "brief",
                })
              : null;
        const run = await tx.run.create({
          data: {
            agentId: agent.id,
            projectId,
            trigger: options.trigger ?? "manual",
            executionManaged: true,
            // Fixed for the run's life: the executor routes on this, never on the agent's current setting.
            nativeExecutionMode: agent.kind === "native" ? agent.nativeExecutionMode : null,
            // Fixed for the run's life, like nativeExecutionMode: a later runSteps change reaches only later runs.
            runStepsLevel: dispatchRunStepsLevel(agent),
            // Fixed for the run's life too: the run's time limit (coding runs keep theirs on CodingRun).
            timeoutSec: agent.kind === "native" ? agent.timeoutSec : null,
            parentRunId: options.parentRunId,
            parentCallId: options.parentCallId,
            grantedParentMemoryKeys: options.grantedParentMemoryKeys ?? [],
            taskOverride: options.taskOverride,
            triggeredById: options.triggeredById ?? null,
            // Failed before it starts, like a native run whose model the
            // runner's load step finds unavailable: zero spend, never started.
            ...(modelFailure ? { status: "failed" as const, error: modelFailure, finishedAt: now } : {}),
            // Refused before it starts, the same terminal status (and zero
            // spend) as a native run whose budget is gone at turn 1.
            ...(refusal ? { status: "refused" as const, error: refusal, finishedAt: now } : {}),
            ...(codingEntry
              ? {
                  pricingVersion: codingEntry.priceVersion,
                  // entryOf returns plain JSON data (fresh array, no Dates); the interface's readonly
                  // efforts array is all that keeps it from matching Prisma's Json input type.
                  pricingSnapshot: entryOf(codingEntry) as unknown as Prisma.InputJsonValue,
                }
              : {}),
          },
        });

        if (refusal && codingBudget?.refusalDetail && refusal === codingBudget.refusal) {
          const { limit, detail } = codingBudget.refusalDetail;
          // Group and lead names are filled at read time.
          await tx.runBudgetEvent.create({
            data: { runId: run.id, kind: "refused", limit, details: { source: "dispatch", ...detail } },
          });
        }

        if (options.afterPersist) await options.afterPersist(tx, run);
        const attributed = await attributeRun(
          tx,
          run.id,
          {
            parentRunId: options.parentRunId,
            continuesCodingRunId: options.continuesCodingRunId,
            intent: options.attribution,
          },
          now,
        );

        if (agent.kind === "coding" && agent.codingProfile && target && codingBudget && !refusal) {
          // Checked above too; repeated so the provider type narrows here.
          assertCodingProviderModel(agent.codingProfile.provider, agent.model);
          const baseRequest = options.codingTask ?? agent.codingProfile.defaultTask;
          if (!baseRequest) throw new Error(`Coding agent "${agent.id}" requires a task.`);
          const request = withPlanSections(baseRequest, planSections);
          // The worker sees only the task text, so the agent's own instructions, and the
          // services note, ride in it. Deferred, the task is stored raw and composed when the
          // run starts; composing here only checks its size, so it throws exactly as today.
          if (deferCoding) composeCodingTask(agent.systemPrompt, request);
          const task = deferCoding
            ? request
            : composeCodingTask(
                agent.systemPrompt,
                request,
                servicesInstructionNote(services),
                knowledgeIndex ? knowledgeSection(knowledgeIndex) : undefined,
              );
          const budgetUsd = codingBudget.budgetUsd;

          // Resolved once: before the transaction when the declaration was read from it.
          const continuesRunId = declarationRead?.branch
            ? undefined
            : await findContinuableRun(tx, options, target, agent.ownerId, attributed?.key);
          const branch =
            declarationRead?.branch ??
            (await resolveCodingBranch(
              tx,
              continuesRunId ? { ...options, codingBranch: undefined, continuesCodingRunId: continuesRunId } : options,
              target,
              agent.ownerId,
            ));
          const { baseRef, continuationOf, rootCodingRunId, mergeOrder: inheritedMergeOrder, gitHistory } = branch;
          const headRef =
            branch.headRef ??
            (await chooseHeadRef(tx, {
              repository: agent.codingProfile.repository,
              runId: run.id,
              requestedName: options.codingBranch,
              issueKey: attributed?.key,
            }));
          const mergeOrder = resolveMergeOrder(options, inheritedMergeOrder);

          const input = CodingTaskInputSchema.parse({
            schemaVersion: CODING_PROTOCOL_VERSION,
            runId: run.id,
            repository: target.repository,
            baseRef,
            headRef,
            task,
            model: agent.model,
            budgetUsd,
            deadlineAt: new Date(now.getTime() + agent.codingProfile.timeoutSec * 1000).toISOString(),
            continuationOf,
            ...(runningServices(services).length > 0 ? { services: workerServices(services) } : {}),
          });
          const imageSelector = {
            provider: agent.codingProfile.provider,
            toolchain: agent.codingProfile.toolchain,
            toolchainVersion: agent.codingProfile.toolchainVersion,
            workerImageRef: agent.codingProfile.workerImageRef,
          };
          // Deferred, both stay null until the starting process resolves them.
          const workerImage = deferCoding ? null : options.executor.resolveCodingWorkerImage?.(imageSelector);
          // Claude Code's commands run in its tool runner, so the toolchain picks that image too; fixed
          // here with the worker image so the run keeps both however the deployment changes later.
          const toolImage = deferCoding ? null : (options.executor.resolveCodingToolImage?.(imageSelector) ?? null);
          const traced =
            agent.codingProfile.debugTraceUntil != null &&
            now.getTime() < agent.codingProfile.debugTraceUntil.getTime();
          const { packageAuditMode, packageAuditUntil } = agent.codingProfile;
          // Registered skills are fixed here, like repoSkills: a run keeps the set its dispatch saw.
          // Claude Code in native mode only (claudeBareMode false, or a workflow run, which is always
          // native): Codex reads skills from its own roots, and bare mode lists a skill by its path in
          // the checkout, where a registered skill's file does not exist, so its body would never reach
          // the model.
          const registeredSkills =
            agent.codingProfile.provider === "claude-code" &&
            (agent.codingProfile.claudeBareMode === false || Boolean(agent.codingProfile.workflowName))
              ? registeredSkillFiles(
                  await tx.agentSkill.findMany({
                    where: { agentId: agent.id },
                    select: { skillNames: true, skill: { select: { name: true, files: true } } },
                    orderBy: [{ createdAt: "asc" }, { skillId: "asc" }],
                  }),
                )
              : [];
          await tx.codingRun.create({
            data: {
              runId: run.id,
              planNumber: planNumber ?? null,
              budgetLimitedBy: codingBudget.limitedBy ?? null,
              issueProvider: attributed?.provider ?? null,
              issueKey: attributed?.key ?? null,
              task: input.task,
              request,
              repository: input.repository,
              baseRef: input.baseRef,
              viaRepositoryLink: target.viaRepositoryLink,
              headRef: input.headRef,
              provider: agent.codingProfile.provider,
              model: input.model,
              timeoutSec: agent.codingProfile.timeoutSec,
              protectedPaths: runProtectedPaths(
                agent.codingProfile.protectedPaths as string[],
                agent.codingProfile.workflowName !== null,
              ),
              collectExclude: agent.codingProfile.collectExclude as Prisma.InputJsonValue,
              packageAllowlist: agent.codingProfile.packageAllowlist as Prisma.InputJsonValue,
              packagePolicy: agent.codingProfile.packagePolicy as Prisma.InputJsonValue,
              workerImage,
              toolImage,
              budgetReservedUsd: budgetUsd,
              budgetBaseUsd: codingBudget.baseBudgetUsd,
              budgetLimitUsd: codingBudget.limitUsd,
              rootCodingRunId,
              mergeOrder,
              workspaceDiskMb: agent.codingProfile.workspaceDiskMb,
              memoryMb: agent.codingProfile.memoryMb,
              cpus: agent.codingProfile.cpus,
              maxTurns: agent.codingProfile.maxTurns,
              maxOutputTokens: agent.codingProfile.maxOutputTokens,
              repoSkills: agent.codingProfile.repoSkills,
              registeredSkills,
              claudeBareMode: agent.codingProfile.claudeBareMode,
              dependencyCache: agent.codingProfile.dependencyCache,
              sessionResume: agent.codingProfile.sessionResume,
              // A continuation keeps its root's setting, matching the rows copied from it.
              gitHistoryDepth: gitHistory ? gitHistory.depth : agent.codingProfile.gitHistoryDepth,
              gitHistoryFull: gitHistory ? gitHistory.full : agent.codingProfile.gitHistoryFull,
              // Fixed here (#582): the workflow a run executes never changes mid-run.
              workflowName: agent.codingProfile.workflowName,
              workflowRepository: agent.codingProfile.workflowRepository,
              workflowReplyField: agent.codingProfile.workflowReplyField,
              workflowArgs:
                agent.codingProfile.workflowName !== null && options.codingWorkflowArgs !== undefined
                  ? (options.codingWorkflowArgs as Prisma.InputJsonObject)
                  : Prisma.DbNull,
              // Fixed here so a run's tracing never changes mid-run.
              debugTrace: traced,
              debugTraceMaxMb: traced ? agent.codingProfile.debugTraceMaxMb : null,
              // Fixed here too: a run keeps the mode its dispatch saw for its
              // whole life, however the window moves afterwards.
              packageAuditMode: isPackageAuditActive(packageAuditMode, packageAuditUntil, now)
                ? packageAuditMode
                : null,
              services,
              // The field's only writer (R5). A repository-store planner writes into the repository,
              // never to the plan-files recorder: a run holds one store.
              collectPlanFiles:
                planSetting?.store !== "repository" &&
                (options.collectPlanFiles === true || planSetting?.store === "wardby"),
              planRepositoryPath: planRepositoryFolder,
              // The approved versions this run builds from (spec §7), names and numbers only.
              ...(buildPlan
                ? {
                    planSetId: buildPlan.planSetId,
                    planVersions: buildPlan.versions,
                  }
                : {}),
              planTicket: runPlanTicket,
            },
          });
          await savePlanInputFiles(tx, run.id, runPlanInputFiles);
          // The run's repository set, fixed here with the CodingRun (#537 §2).
          if (rootCodingRunId) {
            await copyRootRepositoryRows(tx, rootCodingRunId, run.id);
          } else {
            const rows: (PlannedRunRepository & { resolvedSha: string | null })[] = deferCoding
              ? inTxPlan.map((r) => ({ ...r, requestedRef: r.refFromFile ? null : r.requestedRef, resolvedSha: null }))
              : resolvedExtras;
            if (rows.length > 0) {
              await tx.codingRunRepository.createMany({
                data: rows.map((r) => ({
                  runId: run.id,
                  position: r.position,
                  name: r.name,
                  access: r.access,
                  provider: r.provider,
                  repository: r.repository,
                  requestedRef: r.requestedRef,
                  refFromFile: r.refFromFile,
                  resolvedSha: r.resolvedSha,
                  asRemote: r.asRemote,
                  linkId: r.linkId,
                  baseRef: r.access === "write" ? r.baseRef : null,
                  headRef: r.access === "write" ? headRef : null,
                })),
              });
            }
          }
        } else if (
          agent.kind !== "coding" &&
          (options.codingTask !== undefined ||
            options.codingBaseRef !== undefined ||
            options.codingBranch !== undefined ||
            options.continuesCodingRunId !== undefined ||
            options.codingRepository !== undefined ||
            options.codingRepositories !== undefined)
        ) {
          throw new Error("Coding overrides cannot be supplied for a native agent.");
        }

        const task = options.task
          ? await tx.task.create({
              data: {
                kind: "run",
                runId: run.id,
                principalId: options.task.principalId,
                status: "working",
                ttlAt: new Date(now.getTime() + options.task.ttlMs),
              },
            })
          : undefined;
        return { run, task };
      },
      { isolationLevel: "Serializable", maxWait: CONTENDED_TX_MAX_WAIT_MS },
    );

  let persisted: DispatchRunResult | null = null;
  for (let attempt = 0; attempt < PERSIST_ATTEMPTS; attempt += 1) {
    try {
      persisted = await persistOnce();
      break;
    } catch (err) {
      const retryable = isSerializationConflict(err) || isTransactionUnavailable(err);
      if (!retryable || attempt === PERSIST_ATTEMPTS - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs(attempt)));
    }
  }

  if (!persisted) return null;
  options.onPersisted?.(persisted.run);
  if (persisted.run.status === "refused" || persisted.run.status === "failed") {
    dispatchLog.warn(
      { runId: persisted.run.id, agentId: options.agentId, reason: persisted.run.error },
      `coding run ${persisted.run.status} at dispatch`,
    );
    return persisted;
  }
  const runStart = async () => {
    try {
      await options.executor.start(persisted.run.id);
    } catch (err) {
      await markRunFailedFromExecutorError(options.db, persisted.run.id, err, options.selfDefects).catch((err2) =>
        dispatchLog.error({ err: err2, runId: persisted.run.id }, "failed to persist executor start failure"),
      );
    }
  };
  if (options.awaitExecution) {
    await runStart();
  } else {
    void runStart();
  }
  return persisted;
}
