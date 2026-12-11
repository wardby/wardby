/**
 * Workflow notifications a run's finalizer emits: run_failed for a top-level
 * run that did not succeed, run_blocked for package refusals without changes
 * (children are summarized by their parent), packages_audited when its coding
 * children installed anything under package audit mode, fix_ready when a
 * run answering a pull request pushed its fix there, and review_posted when the run published a verdict on its own check. Also writes
 * the run's `run.finished` log line. Called only by the finalizer that made the
 * run terminal. Never throws.
 */
import { errorName } from "./run-follow-ups.js";
import type { PrismaClient } from "#prisma";
import { pullRequestWebUrl } from "../coding/code-host.js";
import { packageAuditDigest } from "../coding/registry/audit-mode.js";
import { logRunFinished } from "../observability/run-finished.js";
import { planChainHook } from "./plans/chain-hook.js";
import {
  blockingRefusals,
  collectPackageAudit,
  collectRunOutcome,
  isBlockedByRefusals,
  type PullRequestOutcome,
} from "./host-status.js";
import { logger } from "./logger.js";
import { dedupeKeys, emitWorkflowEvent, RUN_END_STATUSES, shortReason, type RunEndStatus } from "./workflow-events.js";
import { liveAgentWhere } from "./live-agent.js";
import { anySubscriptionFor } from "./event-subscriptions/match.js";
import { reviewFixRoundOf } from "./review-fix-task.js";
import { sameRepository } from "./run-pull-request.js";

const log = logger.child({ module: "workflow-run-events" });
const FAILED = new Set(["failed", "budget_exhausted", "cancelled", "lost", "refused"]);
const VERDICTS = new Set(["APPROVE", "CHANGES_REQUESTED", "COMMENT"]);

export type RunEventsDb = Pick<
  PrismaClient,
  | "agent"
  | "runHostCheck"
  | "runHostStatus"
  | "run"
  | "runBudgetEvent"
  | "registryFetch"
  | "registryAuditRecord"
  | "runHook"
  | "eventSubscription"
  | "planSet"
  | "codingRun"
  | "principal"
  | "resourceGrant"
>;

export type RunCompletedDb = Pick<
  PrismaClient,
  | "run"
  | "eventSubscription"
  | "runHook"
  | "runBudgetEvent"
  | "registryFetch"
  | "registryAuditRecord"
  | "planSet"
  | "codingRun"
  | "principal"
  | "agent"
  | "resourceGrant"
>;

const RUN_END_STATUSES_SET = new Set<string>(RUN_END_STATUSES);

/**
 * The shared run-end event: every write that makes a run terminal calls it
 * once (the container store's complete/terminate, the runner's finalizers
 * through emitRunFinishedEvents, the reconciler's lost marking, the coding
 * queue's timeout, stop_run's own cancel). First the plan build chain hears
 * of it (a ticket run that ended without success stops its chain; its work
 * runs in the background). Then run_completed, for run hooks and event
 * subscriptions (Slack links never match it): every terminal status of a
 * top-level run; a child run only when a hook on its agent asks for child
 * runs, or any subscription takes run_completed (the recorder decides which
 * match). The payload is metadata: the final text is read at delivery time,
 * never stored on the event. Never throws.
 */
export async function emitRunCompletedEvent(db: RunCompletedDb, runId: string): Promise<void> {
  try {
    await planChainHook()?.onTicketFinished(db, runId);
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err, runId }, "plan chain run end failed");
  }
  try {
    const run = await db.run.findUnique({
      where: { id: runId },
      select: {
        id: true,
        agentId: true,
        status: true,
        trigger: true,
        startedAt: true,
        finishedAt: true,
        costUsd: true,
        error: true,
        parentRunId: true,
        agent: { select: { name: true } },
      },
    });
    if (!run || !RUN_END_STATUSES_SET.has(run.status)) return;
    // Only run hooks take run_completed: with none on the agent that wants
    // this run, record nothing and skip the outcome reads (one count query).
    const wanting = await db.runHook.count({
      where: {
        agentId: run.agentId,
        enabled: true,
        ...(run.parentRunId ? { runs: "all" } : {}),
        OR: [{ events: { isEmpty: true } }, { events: { has: "run_completed" } }],
      },
    });
    // An event subscription to run_completed may want any run (a router watch covers its children).
    if (wanting === 0 && !(await anySubscriptionFor(db, "run_completed"))) return;
    let pullRequests: { repository: string; number: number; url: string | null; outcome: string }[] = [];
    try {
      const outcome = await collectRunOutcome(db, { id: run.id, status: run.status, finalText: null });
      pullRequests = outcome.pullRequests.map((pr) => ({
        repository: pr.repository,
        number: pr.pullRequestNumber,
        url: pr.pullRequestUrl ?? pullRequestWebUrl(pr.codeProvider, pr.repository, pr.pullRequestNumber),
        outcome: pr.outcome,
      }));
    } catch {
      // The outcome read is best effort: the event still says how the run ended.
    }
    await emitWorkflowEvent({
      dedupeKey: dedupeKeys.runCompleted(run.id),
      runId: run.id,
      agentId: run.agentId,
      payload: {
        kind: "run_completed",
        agentName: run.agent?.name ?? run.agentId,
        status: run.status as RunEndStatus,
        trigger: String(run.trigger),
        parentRunId: run.parentRunId ?? null,
        startedAt: run.startedAt.toISOString(),
        finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
        costUsd: run.costUsd.toString(),
        reason: shortReason(run.error),
        pullRequests,
      },
    });
  } catch (err) {
    log.warn({ err, runId }, "could not emit run_completed");
  }
}

/**
 * fix_ready: a succeeded run that answers a pull request (its status row is on that pull request: an automatic fix
 * round, or a follow-up from a comment mentioning the App) pushed changes to that same pull request. A run that
 * pushed nothing there fires nothing; one that did not succeed is run_failed's. Template inputs only: the task, the
 * review it answers and the run's output never reach the payload.
 */
async function emitFixReady(
  db: Pick<RunEventsDb, "run" | "runHostStatus">,
  run: { id: string; agentId: string },
  agentName: string,
  pullRequests: readonly PullRequestOutcome[],
): Promise<void> {
  const status = await db.runHostStatus.findUnique({
    where: { runId: run.id },
    select: { provider: true, repository: true, number: true },
  });
  if (!status) return;
  const pr = pullRequests.find(
    (p) =>
      p.outcome === "pull_request_updated" &&
      p.pullRequestNumber === status.number &&
      sameRepository(p.repository, status.repository),
  );
  if (!pr) return;
  const task = (await db.run.findUnique({ where: { id: run.id }, select: { taskOverride: true } }))?.taskOverride;
  const fixRound = reviewFixRoundOf(task ?? null, status.repository, status.number);
  await emitWorkflowEvent({
    dedupeKey: dedupeKeys.fixReady(run.id),
    runId: run.id,
    agentId: run.agentId,
    pullRequest: { codeProvider: status.provider, repository: status.repository, number: status.number },
    payload: {
      kind: "fix_ready",
      agentName,
      prLabel: `${status.repository}#${status.number}`,
      prUrl: pullRequestWebUrl(status.provider, status.repository, status.number) ?? pr.pullRequestUrl ?? null,
      answers: fixRound ? "review" : "comment",
      round: fixRound?.round ?? null,
      maxRounds: fixRound?.maxRounds ?? null,
    },
  });
}

/** Emits top-level run outcomes and published review verdicts. Never throws. */
export async function emitRunFinishedEvents(
  db: RunEventsDb,
  run: { id: string; agentId: string; status: string; error: string | null; parentRunId: string | null },
): Promise<void> {
  await logRunFinished(db, run.id);
  try {
    const agentName =
      (await db.agent.findUnique({ where: liveAgentWhere({ id: run.agentId }), select: { name: true } }))?.name ??
      run.agentId;
    if (!run.parentRunId) {
      try {
        // Only a succeeded run can be blocked (isBlockedByRefusals), so only it needs its children read.
        const succeeded = { id: run.id, status: "succeeded" as const, finalText: null };
        const outcome = run.status === "succeeded" ? await collectRunOutcome(db, succeeded) : null;
        if (outcome && isBlockedByRefusals(succeeded, outcome)) {
          await emitWorkflowEvent({
            dedupeKey: dedupeKeys.runBlocked(run.id),
            runId: run.id,
            agentId: run.agentId,
            payload: { kind: "run_blocked", agentName, packageRefusals: blockingRefusals(outcome) },
          });
        }
        // Any terminal status: what audit mode let in is worth knowing whether or not the run succeeded.
        const audit = outcome ? outcome.packageAudit : await collectPackageAudit(db, run.id);
        if (audit && audit.summary.entries.length > 0) {
          await emitWorkflowEvent({
            dedupeKey: dedupeKeys.packagesAudited(run.id),
            runId: run.id,
            agentId: run.agentId,
            payload: {
              kind: "packages_audited",
              agentName,
              mode: audit.mode,
              ...packageAuditDigest(audit.mode, audit.summary),
            },
          });
        }
        if (outcome) await emitFixReady(db, run, agentName, outcome.pullRequests);
      } catch {
        // A reporting read failure must not prevent other workflow events.
      }
      if (FAILED.has(run.status)) {
        await emitWorkflowEvent({
          dedupeKey: dedupeKeys.runFailed(run.id),
          runId: run.id,
          agentId: run.agentId,
          payload: { kind: "run_failed", agentName, status: run.status as "failed", reason: shortReason(run.error) },
        });
      }
    }
    const check = await db.runHostCheck.findUnique({ where: { runId: run.id } });
    if (check?.verdict && VERDICTS.has(check.verdict) && check.prNumber !== null) {
      const prLabel = `${check.repository}#${check.prNumber}`;
      await emitWorkflowEvent({
        dedupeKey: dedupeKeys.reviewPosted(run.id),
        runId: run.id,
        agentId: run.agentId,
        pullRequest: { codeProvider: check.provider, repository: check.repository, number: check.prNumber },
        payload: {
          kind: "review_posted",
          agentName,
          verdict: check.verdict as "APPROVE",
          prLabel,
          prUrl: pullRequestWebUrl(check.provider, check.repository, check.prNumber),
          ciPending: check.ciPendingAtReview === true,
        },
      });
    }
  } catch (err) {
    log.warn({ error: errorName(err), runId: run.id }, "could not emit run workflow events");
  }
  await emitRunCompletedEvent(db, run.id);
}
