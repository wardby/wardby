/**
 * trigger_agent + the Tasks extension's tasks/get, tasks/cancel, and
 * tasks/update methods. A separate module from agents.ts (Task 9's pure
 * CRUD) — this is the one place in Phase 4 that actually produces Tasks
 * (kind:"run"; tool_authoring is reserved/unused this phase), so
 * registering all three here — rather than splitting them into yet
 * another file with nothing else to register — keeps the one
 * task-producing concern together.
 *
 * tasks/update is registered but always rejects: a run-backed task never
 * enters "input_required" (runs need no mid-flight input, and guided tool
 * authoring — the one flow that would — is deferred per Amendment A), so
 * there is never legitimately pending input to submit. Registering it
 * anyway (rather than leaving it unregistered, -32601) gives a client that
 * calls it a clear, on-protocol "this task isn't awaiting input" instead
 * of a generic method-not-found.
 *
 * Cancellation calls the Executor's best-effort stop seam after the Task is
 * marked cancelled. Native execution remains cooperative until the Engine
 * accepts an AbortSignal; coding executors must stop the isolated job.
 *
 * Ownership: a Task is stamped with the triggering principal's id at
 * creation (Task.principalId) — a direct column, not resolved transitively
 * through Run -> Agent -> ownerId, so it works uniformly even for a future
 * tool_authoring task with no Run/Agent chain. requireOwnedTask (in
 * ../auth/ownership.js, the one seam every ownership check in this codebase
 * routes through) checks it before tasks/get and tasks/cancel touch the
 * task manager — a caller who guesses or is handed someone else's taskId
 * gets 404, not another principal's final text/cost.
 */
import { ContinuationRefusedError, dispatchRun, type ContinuationRefusal } from "../../core/dispatch.js";
import { isRunUnfinished, sameRepository } from "../../core/run-pull-request.js";
import { atLeast } from "../../core/grants.js";
import { refusalOf } from "../../core/plans/refusal.js";
import { RepositoryRefUnreadableError, RepositorySetRefusedError } from "../../core/coding-repository-set.js";
import { RepositoryChoiceRefusedError, resolveCodingRepository } from "../../core/coding-repository.js";
import {
  AttributionError,
  explicitAttribution,
  RESPONSE_PATH_SNAPSHOT_BUDGET,
  type AttributionIntent,
} from "../../core/attribution.js";
import {
  CONTINUATION_REQUIRES_CODING_ERROR,
  CONTINUATION_REQUIRES_CODING_MESSAGE,
  CONTINUATION_SAME_OWNER_MESSAGE,
} from "../../coding/continuation-wording.js";
import { CodingBaseRefSchema, CodingTaskOverrideSchema, isLocalRepository } from "../../coding/protocol.js";
import { loadLocalRepoRoots, resolveLocalRepository, LocalRepoError } from "../../coding/local-repo.js";
import { localRepoWarnings } from "../../coding/local-repo-status.js";
import { SHA, isSafeRefName, localGit } from "../../coding/local-git.js";
import { z } from "zod";
import type { WardbyMcpServer } from "../server.js";
import { McpError } from "../errors.js";
import { requestDocumentsText } from "../../core/review-routing/task.js";
import { parseRequestDocuments, readableRequestDocuments, REQUEST_DOCUMENTS_SCHEMA } from "./request-inputs.js";
import { createTaskResult, getTask, cancelTask } from "../tasks/manager.js";
import { requireOwnedTask } from "../auth/ownership.js";
import { agentAccess, assertAgentAccess, ownsAgent } from "../auth/access.js";
import { isOwnerAll } from "../auth/resource-server.js";
import type { McpRequestContext } from "../context.js";
import type { PrismaClient } from "#prisma";
import { textResult } from "./text-result.js";
import {
  WORKFLOW_ARGS_WITHOUT_WORKFLOW_ERROR,
  WORKFLOW_ARGS_WITHOUT_WORKFLOW_MESSAGE,
  WorkflowArgsSchema,
} from "../../coding/workflow-args.js";
import { codingOverrideAllowed, type CodingOverrideAgent } from "../../core/coding-override.js";
import { liveAgentWhere } from "../../core/live-agent.js";

const DEFAULT_TASK_TTL_MS = 24 * 60 * 60 * 1000;
export { MAX_WORKFLOW_ARGS_BYTES } from "../../coding/workflow-args.js";

const TriggerAgentSchema = z
  .object({
    agentId: z.string().trim().min(1).max(128),
    task: CodingTaskOverrideSchema.optional(),
    baseRef: CodingBaseRefSchema.optional(),
    branch: z.string().trim().min(1).max(100).optional(),
    repository: z.string().min(1).max(300).optional(),
    repositories: z.array(z.string().min(1).max(63)).max(32).optional(),
    continuePriorRun: z.string().trim().min(1).max(128).optional(),
    /** The workflow script's args (#582): a JSON object, at most MAX_WORKFLOW_ARGS_BYTES serialized. */
    workflowArgs: WorkflowArgsSchema.optional(),
    issue: z.unknown().optional(),
    /** A router's request documents (#796): checked by parseRequestDocuments. */
    documents: z.unknown().optional(),
    review: z
      .object({
        repository: z.string().optional(),
        branch: z.string().min(1).max(250),
        base: z.string().min(1).max(250).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * Resolves a manual local review request to a canonical repository and the two
 * commit SHAs. Roots are re-checked now (they can narrow after linking); every
 * failure is a 400 whose message carries the code, before any row exists.
 */
async function resolveLocalReview(
  ctx: McpRequestContext,
  agentId: string,
  review: { repository?: string; branch: string; base?: string },
): Promise<{ repository: string; branch: string; base: string; headSha: string }> {
  let repository = review.repository;
  const links = await ctx.db.agentRepository.findMany({ where: { agentId, provider: "local" } });
  if (repository === undefined) {
    if (links.length !== 1) throw new McpError(400, "pass review.repository");
    repository = links[0].repository;
  }
  let resolved;
  try {
    resolved = await resolveLocalRepository(repository, loadLocalRepoRoots(process.env).roots);
  } catch (err) {
    if (err instanceof LocalRepoError) throw new McpError(400, err.message);
    throw new McpError(400, `local_repo_not_found: ${(err as Error).message}`);
  }
  if (!links.some((l) => l.repository === resolved.repository)) {
    throw new McpError(
      400,
      `Agent "${agentId}" is not linked to ${resolved.repository}; link it with link_repository first.`,
    );
  }
  const dir = resolved.path;
  let base = review.base;
  if (base === undefined) {
    try {
      base = (await localGit(dir, ["symbolic-ref", "--short", "HEAD"])).trim();
    } catch {
      throw new McpError(400, "local_ref_invalid: the repository's HEAD is not on a branch; pass review.base");
    }
  }
  const sha = async (ref: string): Promise<string> => {
    if (!(await isSafeRefName(dir, ref)))
      throw new McpError(400, `local_ref_invalid: "${ref}" is not a valid branch name`);
    try {
      const out = (await localGit(dir, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`])).trim();
      if (SHA.test(out)) return out;
    } catch {
      // fall through
    }
    throw new McpError(400, `local_ref_not_found: "${ref}" does not name a commit in ${resolved.repository}`);
  };
  const headSha = await sha(review.branch);
  await sha(base);
  return { repository: resolved.repository, branch: review.branch, base, headSha };
}

function parseTriggerArgs(args: unknown): z.infer<typeof TriggerAgentSchema> {
  const parsed = TriggerAgentSchema.safeParse(args);
  if (parsed.success) return parsed.data;
  const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
  throw new McpError(400, `Invalid trigger_agent arguments: ${details}`);
}

/**
 * A non-owner's coding task, baseRef or repository is allowed only with the
 * owner's opt-in: the shared rule in core/coding-override.ts. Otherwise a
 * non-owner run uses the owner's defaultTask.
 */
function assertOverrideAllowed(
  principalId: string,
  agent: { id: string; kind?: string; allowTaskOverride?: boolean } & CodingOverrideAgent,
  args: {
    task?: string;
    baseRef?: string;
    branch?: string;
    repository?: string;
    repositories?: string[];
    workflowArgs?: unknown;
  },
): void {
  if (
    args.task === undefined &&
    args.baseRef === undefined &&
    args.branch === undefined &&
    args.repository === undefined &&
    args.repositories === undefined &&
    // A workflow script's args steer the run like task text (#582).
    args.workflowArgs === undefined
  ) {
    return;
  }
  // A native agent's task text (appended to its instructions for the run) is its owner's, or anyone's who can run
  // it once the owner allows it (allowTaskOverride). Its other overrides are refused later: coding agents only.
  if (agent.kind === "native") {
    const isOwner = agent.ownerId !== null && agent.ownerId === principalId;
    if (args.task !== undefined && !isOwner && agent.allowTaskOverride !== true) {
      throw new McpError(
        403,
        `Agent "${agent.id}": only its owner can pass a task, unless the owner allows it (allowTaskOverride). Trigger it without one, or ask the owner. See help article "mcp".`,
      );
    }
    return;
  }
  if (!codingOverrideAllowed(principalId, agent)) {
    throw new McpError(
      403,
      `Agent "${agent.id}": only its owner can pass a task, baseRef, branch, repository, repositories or workflowArgs, unless the owner allows it (codingProfile.allowWebhookTaskOverride). Trigger it without them, or ask the owner. See help article "mcp".`,
    );
  }
}

type TriggerableAgent = {
  id: string;
  ownerId: string | null;
  kind?: string;
  allowTaskOverride?: boolean;
  codingProfile: { allowWebhookTaskOverride: boolean } | null;
};

/** execute on the agent, plus the override rule; `db` is the transaction when re-checking. */
export async function requireTriggerable<A extends TriggerableAgent>(
  ctx: McpRequestContext,
  row: A | null,
  id: string,
  args: {
    task?: string;
    baseRef?: string;
    branch?: string;
    repository?: string;
    repositories?: string[];
    workflowArgs?: unknown;
  },
  db: Pick<PrismaClient, "resourceGrant"> = ctx.db,
): Promise<A> {
  const { agent } = await assertAgentAccess(ctx, row, id, "execute", db);
  assertOverrideAllowed(ctx.principal.id, agent, args);
  return agent;
}

/**
 * trigger_agent's continuePriorRun, checked before any run exists. Every refusal is a 400 (403 for a
 * non-owner) whose message starts with its fixed code and carries only fixed text: the run id and
 * any repository the caller sent are never echoed. Dispatch then applies the checks every
 * continuation gets, whichever way it was asked for and whichever launcher runs it (the root's
 * owner, its pull request or, for a local repository, its pushed branch: checkContinuation).
 */
async function checkContinuePriorRun(
  ctx: McpRequestContext,
  agent: { id: string; ownerId: string | null; kind: string },
  priorRunId: string,
  args: { baseRef?: string; repository?: string },
): Promise<void> {
  if (!isOwnerAll(ctx) && !ownsAgent(ctx, agent)) {
    throw new McpError(403, `Agent "${agent.id}": ${CONTINUATION_SAME_OWNER_MESSAGE}`);
  }
  if (agent.kind !== "coding") {
    throw new McpError(400, `${CONTINUATION_REQUIRES_CODING_ERROR}: ${CONTINUATION_REQUIRES_CODING_MESSAGE}`);
  }
  if (args.baseRef !== undefined) {
    throw new McpError(
      400,
      "Invalid trigger_agent arguments: baseRef: a continuation works on its root run's branch; leave baseRef out.",
    );
  }
  const refuse = (reason: ContinuationRefusal): never => {
    const err = new ContinuationRefusedError(reason);
    throw new McpError(400, `${err.reason}: ${err.message}`);
  };
  const prior = await ctx.db.run.findUnique({
    where: { id: priorRunId },
    select: { agentId: true, status: true, codingRun: { select: { repository: true, rootCodingRunId: true } } },
  });
  if (!prior) return refuse("unknown_run");
  if (prior.agentId !== agent.id) {
    // Only a caller who can read the other agent learns that the run exists.
    const other = await ctx.db.agent.findUnique({
      where: liveAgentWhere({ id: prior.agentId }),
      select: { id: true, ownerId: true },
    });
    const readable = other !== null && atLeast("agent", await agentAccess(ctx, other), "read");
    return refuse(readable ? "other_agent_run" : "unknown_run");
  }
  if (!prior.codingRun) return refuse("not_a_coding_run");
  if (isRunUnfinished(prior.status)) return refuse("run_not_finished");
  if (args.repository !== undefined) {
    const root = prior.codingRun.rootCodingRunId
      ? await ctx.db.codingRun.findUnique({
          where: { runId: prior.codingRun.rootCodingRunId },
          select: { repository: true },
        })
      : prior.codingRun;
    if (!root || !sameRepository(root.repository, args.repository)) return refuse("other_repository");
  }
}

export function registerTriggerTool(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "trigger_agent",
    permission: "runs:trigger",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        agentId: { type: "string" },
        task: {
          type: "string",
          description:
            "The run's task text. Coding agents: replaces the default task. Native agents: appended to the agent's instructions for this run. Only the agent's owner may pass it, unless the owner allows it (coding: codingProfile.allowWebhookTaskOverride; native: allowTaskOverride).",
        },
        workflowArgs: {
          type: "object",
          description:
            "Coding agents with a workflow only (codingProfile.workflow): passed to the workflow script as its args, a JSON object of at most 16 KiB. Without it, args is the task text. Like task, only the agent's owner may pass it unless the owner allows it (codingProfile.allowWebhookTaskOverride). See help article coding-workflows.",
        },
        baseRef: { type: "string" },
        branch: {
          type: "string",
          description:
            "Coding agents only: a name for the pull request branch (wardby/<name>; cleaned to lowercase letters, digits and hyphens, at most 40 characters). " +
            "Default: the linked issue's key (wardby/PROJ-123), else wardby/run-<run id>. A name already used in the repository gets -2, -3, ...",
        },
        repository: {
          type: "string",
          description:
            "Coding agents only: a repository on the agent's list (see get_agent). Omit to use codingProfile.repository.",
        },
        repositories: {
          type: "array",
          items: { type: "string" },
          description:
            "Coding agents only: link names (list_repositories) of the extra repositories for this run, replacing the agent's default set. [] = the default repository only.",
        },
        continuePriorRun: {
          type: "string",
          description:
            "Coding agents only, owner only: the id of a finished prior run of this agent to continue. The new run works on that run's branch " +
            "(its pull request, or for a local: repository its pushed wardby/run-<id> branch) in its repositories, instead of starting fresh. " +
            "Leave baseRef and repositories out. Refusals start with a fixed code: unknown_run, other_agent_run, not_a_coding_run, run_not_finished, " +
            "other_repository, no_pull_request, no_pushed_branch, other_owner (see search_help).",
        },
        review: {
          type: "object",
          additionalProperties: false,
          description:
            "Native review agents only, owner only: review a branch of a linked local repository (local:/abs/path). " +
            "The result appears in get_run as `review`.",
          properties: {
            repository: {
              type: "string",
              description: "The local repository (local:/abs/path). Default: the agent's only local link.",
            },
            branch: { type: "string", description: "The branch to review (resolved to its current commit)." },
            base: {
              type: "string",
              description: "The branch to review against. Default: the branch currently checked out in the repository.",
            },
          },
          required: ["branch"],
        },
        issue: {
          type: "object",
          description: "Count this run's cost toward an issue in a project the agent is linked to.",
          properties: { provider: { type: "string", enum: ["jira"] }, key: { type: "string" } },
          required: ["provider", "key"],
        },
        documents: {
          ...REQUEST_DOCUMENTS_SCHEMA,
          description:
            "Router agents only: up to 20 document ids you can read that the work needs. The router and the agents it starts may read them for this run only, and its task lists them. Refused with document_not_found when you cannot read one.",
        },
      },
      required: ["agentId"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const args = parseTriggerArgs(rawArgs);
      const agent = await requireTriggerable(
        ctx,
        await ctx.db.agent.findUnique({
          where: liveAgentWhere({ id: args.agentId }),
          include: { codingProfile: true },
        }),
        args.agentId,
        args,
      );
      let review: Awaited<ReturnType<typeof resolveLocalReview>> | undefined;
      if (args.review !== undefined) {
        if (agent.kind !== "native") throw new McpError(400, "review is only valid for native review agents.");
        if (!ownsAgent(ctx, agent)) {
          throw new McpError(403, `Agent "${agent.id}": only its owner can start a manual review.`);
        }
        review = await resolveLocalReview(ctx, agent.id, args.review);
      }
      if (args.continuePriorRun !== undefined) await checkContinuePriorRun(ctx, agent, args.continuePriorRun, args);
      if (args.workflowArgs !== undefined && !agent.codingProfile?.workflowName) {
        throw new McpError(400, `${WORKFLOW_ARGS_WITHOUT_WORKFLOW_ERROR}: ${WORKFLOW_ARGS_WITHOUT_WORKFLOW_MESSAGE}`);
      }
      if (
        agent.kind !== "coding" &&
        (args.baseRef !== undefined ||
          args.branch !== undefined ||
          args.repository !== undefined ||
          args.repositories !== undefined)
      ) {
        throw new McpError(
          400,
          "baseRef, branch, repository and repositories overrides are only valid for coding agents.",
        );
      }
      if (agent.kind === "native" && args.task !== undefined && args.review !== undefined) {
        throw new McpError(
          400,
          "Invalid trigger_agent arguments: task: a manual review writes its own task; leave task out.",
        );
      }

      // A local repository is re-checked against the roots as they are now
      // (they can narrow after the agent was saved), before any run exists.
      let warnings: string[] = [];
      // The resolver's refusal lists the agent's repositories, so it runs only
      // after requireTriggerable (execute on the agent) and never echoes the
      // requested value.
      const refused = (err: unknown): never => {
        if (err instanceof RepositoryChoiceRefusedError) throw new McpError(400, `${err.code}: ${err.message}`);
        // Fixed text with its fixed reason code (see ContinuationRefusedError).
        if (err instanceof ContinuationRefusedError) throw new McpError(400, `${err.reason}: ${err.message}`);
        // Both messages carry their code and never a caller-written value or a ref file's content.
        if (err instanceof RepositorySetRefusedError || err instanceof RepositoryRefUnreadableError) {
          throw new McpError(400, err.message);
        }
        const plan = refusalOf(err);
        if (plan) throw new McpError(400, plan.message);
        throw err;
      };
      const repository =
        agent.kind === "coding" && agent.codingProfile
          ? (
              await resolveCodingRepository(ctx.db, {
                agentId: agent.id,
                profile: agent.codingProfile,
                requested: args.repository,
                continuesCodingRunId: args.continuePriorRun,
              }).catch(refused)
            ).repository
          : undefined;
      if (repository !== undefined && isLocalRepository(repository)) {
        try {
          const resolved = await resolveLocalRepository(repository, loadLocalRepoRoots(process.env).roots);
          warnings = await localRepoWarnings(resolved.path);
        } catch (err) {
          if (err instanceof LocalRepoError) throw new McpError(400, err.message);
          throw err;
        }
      }
      // A writer or planner with a review router: say where its documents' reviews go (#646).
      const reviewRouterId = (agent as { reviewRouterId?: string | null }).reviewRouterId ?? null;
      const routerRow = reviewRouterId
        ? await ctx.db.agent.findUnique({
            where: liveAgentWhere({ id: reviewRouterId }),
            select: { id: true, name: true, ownerId: true, router: true },
          })
        : null;
      // Named only while it is still a router (routing ignores it otherwise), and only to a caller who can run it.
      const reviewsGoTo =
        routerRow?.router && atLeast("agent", await agentAccess(ctx, routerRow), "execute")
          ? { id: routerRow.id, name: routerRow.name }
          : null;
      const withWarnings = <T extends object>(result: T) => {
        const out = warnings.length > 0 ? { ...result, warnings } : result;
        return reviewsGoTo ? { ...out, reviewsGoTo } : out;
      };

      // Refused before any run exists: an invalid or unlinked issue is never
      // silently dropped into an unattributed run.
      let attribution: AttributionIntent | undefined;
      if (args.issue !== undefined) {
        try {
          attribution = await explicitAttribution(
            ctx.db,
            ctx.providers.issueTrackers,
            agent.id,
            args.issue,
            RESPONSE_PATH_SNAPSHOT_BUDGET,
          );
        } catch (err) {
          if (err instanceof AttributionError) throw new McpError(400, err.message);
          throw err;
        }
      }

      // A router's documents (#796), checked before any run exists: the run tree may read them, no standing grant.
      let requestDocuments: { id: string; title: string }[] = [];
      if (args.documents !== undefined) {
        if (!agent.router || agent.kind !== "native" || args.review !== undefined) {
          throw new McpError(
            400,
            "Invalid trigger_agent arguments: documents: only for a router agent, without review.",
          );
        }
        requestDocuments = await readableRequestDocuments(ctx, parseRequestDocuments("trigger_agent", args.documents));
      }
      const documentLines = requestDocumentsText(requestDocuments);

      // The pull request row is made first (its serial number is in the task
      // text) and removed again if the run is not dispatched.
      const pullRequest = review
        ? await ctx.db.localPullRequest.create({
            data: { repository: review.repository, branch: review.branch, base: review.base },
          })
        : undefined;
      let dispatched;
      try {
        dispatched = await dispatchRun({
          db: ctx.db,
          executor: ctx.providers.executor,
          secretCipher: ctx.providers.secrets,
          selfDefects: { db: ctx.db, issueTrackers: ctx.providers.issueTrackers },
          agentId: agent.id,
          trigger: "manual",
          codingTask: agent.kind === "coding" ? args.task : undefined,
          // A native agent's task text, appended to its instructions for this run (allowTaskOverride for others).
          ...(agent.kind === "native" && args.task !== undefined ? { taskOverride: args.task } : {}),
          // The documents line is Wardby's own text after the caller's task (none: after the router's instructions).
          ...(documentLines.length > 0
            ? {
                taskOverride: [...(args.task !== undefined ? [args.task, ""] : []), ...documentLines].join("\n"),
                afterPersist: async (tx, run) => {
                  await tx.runDocumentGrant.createMany({
                    data: requestDocuments.map((d) => ({ runId: run.id, documentId: d.id })),
                    skipDuplicates: true,
                  });
                },
              }
            : {}),
          ...(args.workflowArgs !== undefined ? { codingWorkflowArgs: args.workflowArgs } : {}),
          codingBaseRef: args.baseRef,
          codingBranch: args.branch,
          codingRepository: args.repository,
          codingRepositories: args.repositories,
          continuesCodingRunId: args.continuePriorRun,
          // A fresh call hands work to a router; a continuation works inside the run it continues.
          newProject: args.continuePriorRun === undefined,
          attribution,
          task: ctx.clientSupportsTasks ? { principalId: ctx.principal.id, ttlMs: DEFAULT_TASK_TTL_MS } : undefined,
          triggeredById: ctx.principal.id,
          ...(review && pullRequest
            ? {
                taskOverride: `Review pull request #${pullRequest.number} in ${review.repository} (head ${review.headSha}).`,
                afterPersist: async (tx, run) => {
                  await tx.localPullRequest.update({ where: { id: pullRequest.id }, data: { runId: run.id } });
                },
              }
            : {}),
          // Re-checked through the transaction: a concurrent revoke or
          // make_owner conflicts instead of racing the run in.
          beforePersist: async (tx, current) => {
            await requireTriggerable(ctx, current, agent.id, args, tx);
            return true;
          },
        });
        if (!dispatched) throw new Error("Run dispatch was not claimed.");
      } catch (err) {
        if (pullRequest) await ctx.db.localPullRequest.deleteMany({ where: { id: pullRequest.id } }).catch(() => {});
        return refused(err);
      }

      if (ctx.clientSupportsTasks) {
        if (!dispatched.task) throw new Error("Run task was not persisted.");
        return textResult(withWarnings(createTaskResult(dispatched.task, DEFAULT_TASK_TTL_MS)));
      }
      // A run refused at dispatch (its budget group or run tree is spent), or
      // failed there (a coding agent's model is unavailable), is already
      // terminal: say so now rather than only through get_run.
      if (dispatched.run.status === "refused" || dispatched.run.status === "failed") {
        return textResult(
          withWarnings({ runId: dispatched.run.id, status: dispatched.run.status, error: dispatched.run.error }),
        );
      }
      return textResult(withWarnings({ runId: dispatched.run.id }));
    },
  });

  // Neither handler sets `resultType` itself: it's wire-only protocol
  // machinery (`WireOnlyResultKey` in the SDK's own types) that the SDK
  // stamps on encode and strips on decode before application code — ours
  // AND the calling client's — ever sees it. Confirmed empirically: a
  // handler-returned `resultType` field never survives the round trip
  // through this SDK's own Client, while any other field does. A real
  // wire capture would show it; `client.request()`'s return value won't.
  mcp.registerRequestHandler("tasks/get", "agents:read", async (params, ctx) => {
    const { taskId } = params as { taskId: string };
    await requireOwnedTask(ctx.db, taskId, ctx.principal.id, isOwnerAll(ctx));
    return getTask(taskId, ctx.db);
  });

  mcp.registerRequestHandler("tasks/cancel", "runs:trigger", async (params, ctx) => {
    const { taskId } = params as { taskId: string };
    await requireOwnedTask(ctx.db, taskId, ctx.principal.id, isOwnerAll(ctx));
    await cancelTask(taskId, ctx.db, async (runId) => {
      await ctx.providers.executor.stop(runId, "cancelled by caller");
    });
    return {};
  });

  mcp.registerRequestHandler("tasks/update", "runs:trigger", async (params, ctx) => {
    const { taskId } = params as { taskId: string };
    await requireOwnedTask(ctx.db, taskId, ctx.principal.id, isOwnerAll(ctx));
    const result = await getTask(taskId, ctx.db);
    throw new McpError(400, `Task "${taskId}" is not awaiting input (status: ${result.status}).`);
  });
}
