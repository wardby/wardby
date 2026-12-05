/**
 * Webhooks: an inbound trigger for an agent, authenticated by a per-webhook
 * secret (not OAuth — see ingress.ts). The secret is high-entropy
 * (32 random bytes), so a plain SHA-256 hash is sufficient — unlike a
 * user-chosen password, there's no low-entropy guessing surface a pepper/
 * HMAC key would meaningfully defend against; this mirrors how GitHub/
 * Stripe-style API tokens are stored (hash of a random token, no extra key).
 * Comparison is constant-time (`timingSafeEqual` over the raw digest, which
 * is always 32 bytes, so there's no length-mismatch case to special-case).
 */
import type { SecretCipher } from "./plans/publish.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { AgentKind, CodingAgentProfile, Prisma, PrismaClient, Webhook } from "#prisma";
import { deleteGrantsFor } from "./grants.js";
import type { Executor } from "../providers/executor/types.js";
import type { IssueTrackerRegistry } from "../providers/issue-tracker/types.js";
import {
  AttributionError,
  explicitAttribution,
  RESPONSE_PATH_SNAPSHOT_BUDGET,
  type AttributionIntent,
} from "./attribution.js";
import { RepositoryChoiceRefusedError } from "./coding-repository.js";
import {
  RepositoryRefUnreadableError,
  RepositorySetRefusedError,
  type RepositorySetRefusalCode,
} from "./coding-repository-set.js";
import { dispatchRun } from "./dispatch.js";
import { PlanRefusedError, type PlanRefusalCode } from "./plans/refusal.js";
import { atLeast, accessFor } from "./grants.js";
import { resolveStanding } from "./teams/standing.js";
import { liveAgentWhere } from "./live-agent.js";
import { isWorkParked } from "./work/issue-state.js";

export type WebhookMetadata = Pick<Webhook, "id" | "agentId" | "status" | "ownerId" | "createdAt" | "lastFiredAt">;

function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

/**
 * Whether a webhook is allowed to hand this agent per-run task text.
 * Coding agents keep the existing explicit opt-in (allowWebhookTaskOverride)
 * since the text can drive real repository changes. A native agent has no
 * per-run input at all otherwise (its systemPrompt is fixed) and the
 * resulting run is sandboxed, so accepting task text needs no separate
 * opt-in — always allowed once the caller already holds the webhook secret.
 */
function taskAllowed(kind: AgentKind, codingProfile: CodingAgentProfile | null): boolean {
  if (kind === "native") return true;
  return kind === "coding" && (codingProfile?.allowWebhookTaskOverride ?? false);
}

function secretMatches(presented: string, storedHash: string): boolean {
  const presentedHash = Buffer.from(hashSecret(presented), "hex");
  const stored = Buffer.from(storedHash, "hex");
  if (presentedHash.length !== stored.length) return false;
  return timingSafeEqual(presentedHash, stored);
}

/** Creates a webhook and returns the raw secret ONCE — only its hash is ever stored. */
export async function createWebhook(
  agentId: string,
  ownerId: string,
  db: PrismaClient,
): Promise<{ id: string; secret: string }> {
  const secret = randomBytes(32).toString("base64url");
  const webhook = await db.webhook.create({ data: { agentId, ownerId, secretHash: hashSecret(secret) } });
  return { id: webhook.id, secret };
}

/**
 * Webhooks the principal created, plus every webhook on an agent it owns
 * (the agent owner must be able to see standing triggers others hold on
 * its agent). `all` (the stdio operator) lists every webhook.
 */
export async function listWebhooks(
  principalId: string,
  db: PrismaClient,
  opts: { all?: boolean; where?: Prisma.WebhookWhereInput } = {},
): Promise<WebhookMetadata[]> {
  const webhooks = await db.webhook.findMany({
    where: opts.where ?? (opts.all ? {} : { OR: [{ ownerId: principalId }, { agent: { ownerId: principalId } }] }),
  });
  return webhooks.map(({ id, agentId, status, ownerId: owner, createdAt, lastFiredAt }) => ({
    id,
    agentId,
    status,
    ownerId: owner,
    createdAt,
    lastFiredAt,
  }));
}

export async function deleteWebhook(id: string, db: PrismaClient): Promise<void> {
  await db.$transaction(async (tx) => {
    await deleteGrantsFor(tx, "webhook", id);
    await tx.webhook.delete({ where: { id } });
  });
}

export type ResolveWebhookRunResult =
  | { ok: true; runId: string }
  | { ok: false; reason: "not_found" | "invalid_secret" | "disabled" }
  | { ok: false; reason: "invalid_repository" }
  | { ok: false; reason: "invalid_repositories"; code: RepositorySetRefusalCode }
  | { ok: false; reason: "repository_ref_unreadable" }
  | { ok: false; reason: "plan_refused"; code: PlanRefusalCode }
  | { ok: false; reason: "invalid_issue"; message: string }
  /** The named wardbyIssue is parked or stopped (dispatch.ts checks every attributed run). */
  | { ok: false; reason: "work_parked" };

/**
 * Validates the presented secret and, if valid + enabled, enqueues a run via
 * the exact same `createRun` path `trigger_agent`/the scheduler use — the
 * budget guardrail applies identically regardless of what triggered the run.
 */
export async function resolveWebhookRun(
  id: string,
  presentedSecret: string,
  db: PrismaClient,
  executor: Executor,
  codingTask?: string,
  opts: {
    issue?: unknown;
    issueTrackers?: IssueTrackerRegistry;
    repository?: string;
    repositories?: string[];
    /** Reads a builder's secret values to redact its approved plan (spec §7). */
    secretCipher?: SecretCipher;
  } = {},
): Promise<ResolveWebhookRunResult> {
  const webhook = await db.webhook.findUnique({ where: { id } });
  if (!webhook) return { ok: false, reason: "not_found" };
  if (!secretMatches(presentedSecret, webhook.secretHash)) return { ok: false, reason: "invalid_secret" };
  if (webhook.status !== "enabled") return { ok: false, reason: "disabled" };

  const agent = await db.agent.findUnique({
    where: liveAgentWhere({ id: webhook.agentId }),
    include: { codingProfile: true },
  });
  if (!agent) return { ok: false, reason: "not_found" };
  if (codingTask !== undefined && !taskAllowed(agent.kind, agent.codingProfile)) {
    return { ok: false, reason: "disabled" };
  }
  // Choosing a repository takes the same opt-in as a task, and only a coding agent has one.
  if (opts.repository !== undefined) {
    if (agent.kind !== "coding") return { ok: false, reason: "invalid_repository" };
    if (!taskAllowed(agent.kind, agent.codingProfile)) return { ok: false, reason: "disabled" };
  }
  // So does choosing the run's extra repositories (#537).
  if (opts.repositories !== undefined) {
    if (agent.kind !== "coding") return { ok: false, reason: "invalid_repositories", code: "invalid_repositories" };
    if (!taskAllowed(agent.kind, agent.codingProfile)) return { ok: false, reason: "disabled" };
  }

  // An invalid or unlinked issue refuses the call before any run exists.
  let attribution: AttributionIntent | undefined;
  if (opts.issue !== undefined) {
    try {
      attribution = await explicitAttribution(db, opts.issueTrackers, agent.id, opts.issue, {
        ...RESPONSE_PATH_SNAPSHOT_BUDGET,
        field: "wardbyIssue",
      });
    } catch (err) {
      if (err instanceof AttributionError) return { ok: false, reason: "invalid_issue", message: err.message };
      throw err;
    }
  }

  let rejected: "not_found" | "invalid_secret" | "disabled" = "disabled";
  let dispatched: Awaited<ReturnType<typeof dispatchRun>>;
  try {
    dispatched = await dispatchRun({
      db,
      executor,
      secretCipher: opts.secretCipher,
      selfDefects: { db, issueTrackers: opts.issueTrackers },
      agentId: agent.id,
      trigger: "webhook",
      attribution,
      // Coding agents keep the existing per-agent opt-in (allowWebhookTaskOverride);
      // a native agent's system prompt has no per-run input at all otherwise, so
      // accepting task text over an authenticated webhook call needs no separate
      // opt-in — it's a much lower-risk capability than a coding agent being told
      // to modify a real repository.
      codingTask: agent.kind === "coding" ? codingTask : undefined,
      taskOverride: agent.kind === "native" ? codingTask : undefined,
      codingRepository: agent.kind === "coding" ? opts.repository : undefined,
      codingRepositories: agent.kind === "coding" ? opts.repositories : undefined,
      // The webhook is its creator's standing trigger: its runs are visible to
      // the creator (and the agent owner), like a trigger_agent call.
      triggeredById: webhook.ownerId,
      beforePersist: async (tx, currentAgent) => {
        const current = await tx.webhook.findUnique({ where: { id } });
        if (!current) {
          rejected = "not_found";
          return false;
        }
        if (!secretMatches(presentedSecret, current.secretHash)) {
          rejected = "invalid_secret";
          return false;
        }
        if (current.status !== "enabled") {
          rejected = "disabled";
          return false;
        }
        if (
          (codingTask !== undefined || opts.repository !== undefined || opts.repositories !== undefined) &&
          !taskAllowed(currentAgent.kind, currentAgent.codingProfile)
        ) {
          rejected = "disabled";
          return false;
        }
        // The creator must still be allowed to trigger the agent (resource-
        // sharing grants spec §3.10): its owner, or a holder of execute. Read
        // through tx, so a revoke or make_owner takes effect on the next fire.
        // A webhook on a formerly public agent keeps firing through the
        // migration's everyone-execute grant. The creator acts for its Teams
        // too, read live: a member's webhook on a Team agent keeps firing
        // while the member stays in the Team, and stops once it leaves.
        const creator = current.ownerId === null ? null : (await resolveStanding(tx, current.ownerId)).actsFor;
        const creatorAccess = await accessFor(tx, "agent", currentAgent, creator);
        if (!atLeast("agent", creatorAccess, "execute")) {
          rejected = "disabled";
          return false;
        }
        await tx.webhook.update({ where: { id }, data: { lastFiredAt: new Date() } });
        return true;
      },
    });
  } catch (err) {
    // The refusal's message lists the agent's repositories; the caller gets only the code.
    if (err instanceof RepositoryChoiceRefusedError) return { ok: false, reason: "invalid_repository" };
    // Likewise for the extra repositories: the set refusal's code, and no detail for a ref failure.
    if (err instanceof RepositorySetRefusedError) return { ok: false, reason: "invalid_repositories", code: err.code };
    if (err instanceof RepositoryRefUnreadableError) return { ok: false, reason: "repository_ref_unreadable" };
    if (err instanceof PlanRefusedError) return { ok: false, reason: "plan_refused", code: err.code };
    if (isWorkParked(err)) return { ok: false, reason: "work_parked" };
    throw err;
  }
  if (!dispatched) return { ok: false, reason: rejected };
  return { ok: true, runId: dispatched.run.id };
}
