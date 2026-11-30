/**
 * Cost attribution (docs/private/2026-10-01-issue-cost-attribution-design.md):
 * every run in an issue-related run tree points at one WorkItem, with the
 * item's parent frozen as of dispatch. Attribution comes from control-plane
 * data only (the event, a stored PR link, a validated explicit key, or the
 * parent run), never from model output. A snapshot is a network call, so it
 * is taken before dispatch's persist transaction and never fails a dispatch.
 */
import type { Prisma, PrismaClient } from "#prisma";
import {
  IssueTrackerError,
  ISSUE_KEY,
  ISSUE_TRACKER_PROVIDERS,
  projectOf,
  type IssueSnapshot,
  type IssueTrackerProvider,
  type IssueTrackerRegistry,
} from "../providers/issue-tracker/types.js";
import { causeCodeOf } from "./error-code.js";
import { logger } from "./logger.js";

const log = logger.child({ module: "attribution" });

export type AttributionSource = "issue_event" | "linked_pr" | "explicit" | "created_ticket" | "routed";

/**
 * A `created_ticket` attribution (work index rule 2) is an inheritance anchor only: runs below the run inherit the
 * ticket, but the run's own spend (mostly recorded before it created the ticket) stays unattributed. Every reader
 * that sums spend per work item leaves these rows out (cost-report.ts, run-spend.ts); readers that only ask which
 * issue a run is for keep them.
 */
export const SPEND_ANCHOR_SOURCE = "created_ticket";

/** The code a failed lookup or snapshot is logged with: never the error's text, which may hold a tracker's reply. */
function lookupErrorCode(err: unknown): string {
  if (err instanceof IssueTrackerError) return err.code;
  return causeCodeOf(err) ?? "unexpected";
}

/** Resolved before the persist transaction; never contains a network call. */
export interface ResolvedWorkItem {
  provider: string;
  key: string;
  scopeKey: string;
  /** null = key-only (snapshot failed or no tracker); then existing WorkItem fields are kept. */
  snapshot: IssueSnapshot | null;
}

export interface AttributionIntent {
  source: AttributionSource;
  item: ResolvedWorkItem;
}

/** A WorkItem snapshotted this recently is reused as-is, without calling the tracker. */
export const SNAPSHOT_CACHE_MS = 10 * 60 * 1000;
export const SNAPSHOT_TIMEOUT_MS = 3000;

/**
 * Snapshot budget for a caller that is answering a request (a webhook, an
 * MCP tool call, a host event): a short timeout and no 429 retry, so a slow
 * or rate-limited tracker degrades to key-only attribution instead of
 * stalling the response.
 */
export const RESPONSE_PATH_SNAPSHOT_BUDGET = { timeoutMs: 2000, retryOn429: false } as const;

/**
 * The work item a new attribution points at, snapshotted from the tracker
 * unless a fresh snapshot is already stored. Never throws: a failed lookup or
 * snapshot attributes by key only.
 */
export async function resolveWorkItem(
  db: Pick<PrismaClient, "workItem">,
  trackers: IssueTrackerRegistry | undefined,
  provider: string,
  key: string,
  opts: { timeoutMs?: number; retryOn429?: boolean; now?: Date } = {},
): Promise<ResolvedWorkItem> {
  const now = opts.now ?? new Date();
  const keyOnly = (scopeKey = projectOf(key)): ResolvedWorkItem => ({ provider, key, scopeKey, snapshot: null });
  let existing: { refreshedAt: Date | null; scopeKey: string } | null;
  try {
    existing = await db.workItem.findUnique({
      where: { provider_key: { provider, key } },
      select: { refreshedAt: true, scopeKey: true },
    });
  } catch (err) {
    log.warn({ provider, key, code: lookupErrorCode(err) }, "work item lookup failed; attributing by key only");
    return keyOnly();
  }
  if (existing?.refreshedAt && now.getTime() - existing.refreshedAt.getTime() < SNAPSHOT_CACHE_MS) {
    return keyOnly(existing.scopeKey);
  }
  const tracker = trackers?.[provider as IssueTrackerProvider];
  if (!tracker) return keyOnly(existing?.scopeKey);
  try {
    const snapshot = await tracker.snapshotIssue(key, {
      timeoutMs: opts.timeoutMs ?? SNAPSHOT_TIMEOUT_MS,
      retryOn429: opts.retryOn429,
    });
    return { provider, key, scopeKey: snapshot.scopeKey, snapshot };
  } catch (err) {
    log.warn({ provider, key, code: lookupErrorCode(err) }, "issue snapshot failed; attributing by key only");
    return keyOnly(existing?.scopeKey);
  }
}

export type AttributionTx = Pick<
  Prisma.TransactionClient,
  "workItem" | "runAttribution" | "codingRun" | "runIssueStatus"
>;

/** Upserts the item (and its parent) and returns the item's id and the parent to freeze. A key-only result never clobbers stored fields. */
async function upsertWorkItem(
  tx: Pick<AttributionTx, "workItem">,
  item: ResolvedWorkItem,
  now: Date,
): Promise<{ id: string; parentKey: string | null }> {
  const s = item.snapshot;
  if (s?.parent) {
    // The parent's own type/scope/title are refreshed when it is snapshotted itself; here only make sure it exists
    // and take a title we were handed for free.
    await tx.workItem.upsert({
      where: { provider_key: { provider: item.provider, key: s.parent.key } },
      create: {
        provider: item.provider,
        key: s.parent.key,
        scopeKey: projectOf(s.parent.key),
        ...(s.parent.title ? { title: s.parent.title } : {}),
      },
      update: s.parent.title ? { title: s.parent.title } : {},
    });
  }
  const snapshotFields = s
    ? {
        title: s.title ?? null,
        type: s.type ?? null,
        url: s.url,
        scopeKey: s.scopeKey,
        parentKey: s.parent?.key ?? null,
        parentKind: s.parent?.kind ?? null,
        refreshedAt: now,
      }
    : {};
  const row = await tx.workItem.upsert({
    where: { provider_key: { provider: item.provider, key: item.key } },
    create: { provider: item.provider, key: item.key, scopeKey: item.scopeKey, ...snapshotFields },
    update: snapshotFields,
    select: { id: true, parentKey: true },
  });
  return row;
}

/**
 * The WorkItem a resolved item names, upserted exactly as attributeRun does (its parent too); returns its id. For
 * callers that link work to an issue outside dispatch (work/issue-links.ts).
 */
export async function upsertWorkItemFor(
  tx: Pick<Prisma.TransactionClient, "workItem">,
  item: ResolvedWorkItem,
  now: Date,
): Promise<string> {
  return (await upsertWorkItem(tx, item, now)).id;
}

/**
 * Covers runs created before attribution existed (no backfill): a continued
 * coding run that already carries CodingRun.issueKey, else a direct parent
 * with a RunIssueStatus. Grandchildren then inherit the child's new
 * RunAttribution, so only the direct parent is checked.
 */
async function legacyIssue(
  tx: AttributionTx,
  from: { parentRunId?: string; continuesCodingRunId?: string },
): Promise<{ provider: string; key: string } | null> {
  if (from.continuesCodingRunId) {
    const prior = await tx.codingRun.findUnique({
      where: { runId: from.continuesCodingRunId },
      select: { issueProvider: true, issueKey: true },
    });
    if (prior?.issueProvider && prior.issueKey) return { provider: prior.issueProvider, key: prior.issueKey };
  }
  if (from.parentRunId) {
    const status = await tx.runIssueStatus.findUnique({
      where: { runId: from.parentRunId },
      select: { provider: true, issueKey: true },
    });
    if (status) return { provider: status.provider, key: status.issueKey };
  }
  return null;
}

/**
 * Writes the run's attribution inside dispatch's persist transaction.
 * Precedence: the parent run's attribution, then the continued coding run's,
 * then a pre-attribution issue (legacyIssue), then the caller's intent. Returns the item's provider/key (for
 * CodingRun.issueProvider/issueKey), or null when the run is unattributed.
 */
export async function attributeRun(
  tx: AttributionTx,
  runId: string,
  from: { parentRunId?: string; continuesCodingRunId?: string; intent?: AttributionIntent },
  now: Date = new Date(),
): Promise<{ provider: string; key: string } | null> {
  for (const ancestorId of [from.parentRunId, from.continuesCodingRunId]) {
    if (!ancestorId) continue;
    const inherited = await tx.runAttribution.findUnique({
      where: { runId: ancestorId },
      select: { workItemId: true, parentKeyAtRun: true, workItem: { select: { provider: true, key: true } } },
    });
    if (!inherited) continue;
    await tx.runAttribution.create({
      data: { runId, workItemId: inherited.workItemId, parentKeyAtRun: inherited.parentKeyAtRun, source: "inherited" },
    });
    return { provider: inherited.workItem.provider, key: inherited.workItem.key };
  }
  const legacy = await legacyIssue(tx, from);
  if (legacy) {
    const item = { ...legacy, scopeKey: projectOf(legacy.key), snapshot: null };
    const { id, parentKey } = await upsertWorkItem(tx, item, now);
    await tx.runAttribution.create({ data: { runId, workItemId: id, parentKeyAtRun: parentKey, source: "inherited" } });
    return legacy;
  }
  if (!from.intent) return null;
  const { id, parentKey } = await upsertWorkItem(tx, from.intent.item, now);
  await tx.runAttribution.create({
    data: { runId, workItemId: id, parentKeyAtRun: parentKey, source: from.intent.source },
  });
  return { provider: from.intent.item.provider, key: from.intent.item.key };
}

/** The issue a pull request was opened for (phase-3 IssuePullRequest); the earliest link when several exist. */
export async function linkedPullRequestIssue(
  db: Pick<PrismaClient, "issuePullRequest">,
  pr: { codeProvider: string; repository: string; number: number },
): Promise<{ provider: string; key: string } | null> {
  try {
    const row = await db.issuePullRequest.findFirst({
      where: { codeProvider: pr.codeProvider, repository: pr.repository, number: pr.number },
      orderBy: { createdAt: "asc" },
      select: { issueProvider: true, issueKey: true },
    });
    return row ? { provider: row.issueProvider, key: row.issueKey } : null;
  } catch (err) {
    log.warn({ err, ...pr }, "linked issue lookup failed; the run is unattributed");
    return null;
  }
}

/** Attribution for a run on a pull request that was opened for an issue; undefined when it has none. */
export async function linkedPullRequestAttribution(
  db: Pick<PrismaClient, "issuePullRequest" | "workItem">,
  trackers: IssueTrackerRegistry | undefined,
  pr: { codeProvider: string; repository: string; number: number },
  opts?: { timeoutMs?: number; retryOn429?: boolean },
): Promise<AttributionIntent | undefined> {
  const issue = await linkedPullRequestIssue(db, pr);
  if (!issue) return undefined;
  return { source: "linked_pr", item: await resolveWorkItem(db, trackers, issue.provider, issue.key, opts) };
}

/**
 * Attribution for a run on a pull request a wardby coding run opened, taken
 * from that run's own issue. Covers a review that starts before the pull
 * request is linked to its issue: the link is recorded when the lead run that
 * delegated the work finishes, and a review can start earlier. The run id must
 * come from the marker on an App-authored pull request
 * (CodeReviewHost.pullRequestOrigin), never from pull request text. Undefined
 * when that run is not this deployment's or has no issue.
 */
export async function openingRunAttribution(
  db: Pick<PrismaClient, "codingRun" | "workItem">,
  trackers: IssueTrackerRegistry | undefined,
  openingRunId: string,
  opts?: { timeoutMs?: number; retryOn429?: boolean },
): Promise<AttributionIntent | undefined> {
  try {
    const row = await db.codingRun.findUnique({
      where: { runId: openingRunId },
      select: {
        issueProvider: true,
        issueKey: true,
        rootCodingRun: { select: { issueProvider: true, issueKey: true } },
      },
    });
    const provider = row?.issueProvider ?? row?.rootCodingRun?.issueProvider;
    const key = row?.issueKey ?? row?.rootCodingRun?.issueKey;
    if (!provider || !key) return undefined;
    return { source: "linked_pr", item: await resolveWorkItem(db, trackers, provider, key, opts) };
  } catch (err) {
    log.warn({ err, openingRunId }, "opening run lookup failed; the run is unattributed");
    return undefined;
  }
}

/** A refusal whose message is safe to return to the caller. */
export class AttributionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AttributionError";
  }
}

/**
 * An issue a caller names on trigger_agent or a webhook. It decides whose
 * cost this run counts toward, so it must be well formed and in a project the
 * agent is linked to (AgentIssueProject) — otherwise the dispatch is refused.
 * Issue keys are uppercase, so a key that differs only by case or surrounding
 * spaces ("pay-241") is corrected rather than refused. `field` is the caller's
 * name for the value (trigger_agent: issue; webhooks: wardbyIssue), so
 * refusals name the field the caller actually sent.
 */
export async function validateExplicitIssue(
  db: Pick<PrismaClient, "agentIssueProject">,
  agentId: string,
  issue: unknown,
  field = "issue",
): Promise<{ provider: IssueTrackerProvider; key: string }> {
  const candidate = issue && typeof issue === "object" ? (issue as { provider?: unknown; key?: unknown }) : {};
  const provider = candidate.provider;
  const key = typeof candidate.key === "string" ? candidate.key.trim().toUpperCase() : candidate.key;
  if (typeof provider !== "string" || !ISSUE_TRACKER_PROVIDERS.includes(provider as IssueTrackerProvider)) {
    throw new AttributionError(`${field}.provider must be one of: ${ISSUE_TRACKER_PROVIDERS.join(", ")}.`);
  }
  if (typeof key !== "string" || !ISSUE_KEY.test(key)) {
    throw new AttributionError(`${field}.key must be an issue key such as PROJ-123.`);
  }
  const link = await db.agentIssueProject.findUnique({
    where: { agentId_provider_projectKey: { agentId, provider, projectKey: projectOf(key) } },
    select: { agentId: true },
  });
  if (!link) throw new AttributionError(`This agent is not linked to ${provider} project ${projectOf(key)}.`);
  return { provider: provider as IssueTrackerProvider, key };
}

export async function explicitAttribution(
  db: Pick<PrismaClient, "agentIssueProject" | "workItem">,
  trackers: IssueTrackerRegistry | undefined,
  agentId: string,
  issue: unknown,
  opts?: { timeoutMs?: number; retryOn429?: boolean; field?: string },
): Promise<AttributionIntent> {
  const { field, ...budget } = opts ?? {};
  const { provider, key } = await validateExplicitIssue(db, agentId, issue, field);
  return { source: "explicit", item: await resolveWorkItem(db, trackers, provider, key, budget) };
}
