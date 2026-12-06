/**
 * The issue documents block's outbox (work index spec §3). A change to an issue's work asks for its block to be
 * rewritten (`requestBlockWrite`); changes within BLOCK_COMBINE_MS are combined into one write, because every write
 * mails the issue's watchers. The scheduler leader drains due rows (`drainIssueDocumentBlocks`) and writes the block
 * through the issue tracker (Jira: the description's ADF tail) or the code host (GitHub: between hidden markers).
 *
 * One behaviour for both systems: written (or unchanged) / removed by a person (D3: stop) / refused (D4: keep the
 * list in one comment, edited in place) / any other failure retried with backoff. Nothing here logs or stores a
 * title, a body or a tracker response: logs carry ids and codes, `lastError` a code and HTTP status only. What is
 * written is redacted by exact value against the deciding agent's secret values (titles were redacted when stored).
 */
import { Prisma, type PrismaClient } from "#prisma";
import type { AdfNode } from "../../providers/issue-tracker/adf.js";
import {
  IssueTrackerError,
  isDescriptionEditRefused,
  projectOf,
  type IssueTrackerRegistry,
} from "../../providers/issue-tracker/types.js";
import { ReviewHostError, type CodeReviewHost } from "../../providers/review-host/types.js";
import { stateBadge } from "../documents/review-state.js";
import { documentSecretValues } from "../documents/redact.js";
import type { Cipher } from "../documents/review.js";
import { startInterval, type IntervalHandle } from "../interval.js";
import { LIVE_AGENT, liveAgentWhere } from "../live-agent.js";
import { logger } from "../logger.js";
import { redactExactSecretValues } from "../secret-spans.js";
import { blockAdf, blockHash, blockMarkdown, replaceAdfTail, stripLine, type BlockModel } from "./block-render.js";
import { issueHref } from "./loader.js";
import { getProject } from "./projects.js";

const log = logger.child({ module: "work-block-writer" });

/** Changes within this window are combined into one write. */
export const BLOCK_COMBINE_MS = 2 * 60 * 1000;
/** How long a drain holds a claimed row before another pass may take it. */
export const BLOCK_CLAIM_MS = 2 * 60 * 1000;
/**
 * The claim held over posting a new comment: posting is not idempotent, so no other drain may take the row while the
 * call is in flight (tracker and host calls time out well before this).
 */
export const BLOCK_POST_CLAIM_MS = 10 * 60 * 1000;
/** How often the scheduler leader drains (`startBlockDrainLoop`). */
export const BLOCK_DRAIN_INTERVAL_MS = 30 * 1000;
const BACKOFF_BASE_MS = 5 * 1000;
const BACKOFF_MAX_MS = 10 * 60 * 1000;

/** The first line of the comment kept when the description cannot be edited (D4). Shared by every tracker. */
export const BLOCK_FALLBACK_LINE = "I couldn't edit this issue's description, so the list is kept here.";

/** The run attributions that make an agent the deciding one (spec §3: the issue started it, or its tool made it). */
const DECIDING_SOURCES = ["issue_event", "explicit", "created_ticket"];

/** min(5 s · 2^(attempts-1), 10 min): the wait after the attempts-th failure in a row. */
export function blockBackoffMs(attempts: number): number {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);
}

type WorkItemRef = { id: string; provider: string; key: string; parentKey: string | null };
const ITEM_SELECT = { id: true, provider: true, key: true, parentKey: true } as const;

/**
 * The deciding agent: the agent of a run attributed to the item (issue_event, explicit or created_ticket), earliest
 * first, whose write link to the item's Jira project or GitHub repository has issueDocumentsBlock on, who is live (not
 * soft-deleted, live-agent.ts) and who has an owner (the block shows what that owner can read). Null for none.
 */
async function decidingAgent(db: PrismaClient, item: WorkItemRef): Promise<{ id: string; ownerId: string } | null> {
  if (item.provider !== "jira" && item.provider !== "github") return null;
  const attributions = await db.runAttribution.findMany({
    where: { workItemId: item.id, source: { in: DECIDING_SOURCES } },
    orderBy: { createdAt: "asc" },
    select: { run: { select: { agentId: true } } },
  });
  const agentIds = [...new Set(attributions.map((a) => a.run.agentId))];
  if (agentIds.length === 0) return null;
  const project = projectOf(item.key);
  const links =
    item.provider === "jira"
      ? await db.agentIssueProject.findMany({
          where: {
            agentId: { in: agentIds },
            provider: "jira",
            projectKey: project,
            access: "write",
            issueDocumentsBlock: true,
            agent: LIVE_AGENT,
          },
          select: { agentId: true },
        })
      : await db.agentRepository.findMany({
          where: {
            agentId: { in: agentIds },
            provider: "github",
            repository: project,
            access: "write",
            issueDocumentsBlock: true,
            authorizedVia: { not: null },
            agent: LIVE_AGENT,
          },
          select: { agentId: true },
        });
  const linked = new Set(links.map((l) => l.agentId));
  const agents = await db.agent.findMany({
    where: liveAgentWhere({ id: { in: agentIds.filter((id) => linked.has(id)) } }),
    select: { id: true, ownerId: true },
  });
  const owners = new Map(agents.map((a) => [a.id, a.ownerId]));
  for (const id of agentIds) {
    const ownerId = owners.get(id);
    if (ownerId) return { id, ownerId };
  }
  return null;
}

/** Queues one item's block (no deciding link: nothing). Throws on database errors. */
async function queueBlock(db: PrismaClient, item: WorkItemRef, now: Date): Promise<void> {
  const agent = await decidingAgent(db, item);
  if (!agent) return;
  const due = new Date(now.getTime() + BLOCK_COMBINE_MS);
  let current = await db.issueDocumentsBlock.findUnique({ where: { workItemId: item.id } });
  if (!current) {
    try {
      await db.issueDocumentsBlock.create({
        data: { workItemId: item.id, agentId: agent.id, pendingSince: now, nextAttemptAt: due },
      });
      return;
    } catch (err) {
      // A concurrent request created it: update that row instead.
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")) throw err;
      current = await db.issueDocumentsBlock.findUnique({ where: { workItemId: item.id } });
    }
  }
  if (!current || current.blockRemovedAt) return;
  // A row a drain holds (claimedUntil set, even past its time: the drain may still be writing) gets a newer
  // pendingSince, so the drain's record keeps it pending (this change may not be in what it is writing). A row with
  // nothing pending (written, or parked after BLOCK_MAX_ATTEMPTS) starts again from attempt 0.
  const schedule =
    current.pendingSince === null
      ? { pendingSince: now, nextAttemptAt: due, attempts: 0 }
      : current.claimedUntil !== null
        ? { pendingSince: now, nextAttemptAt: due }
        : current.nextAttemptAt === null
          ? { nextAttemptAt: new Date(current.pendingSince.getTime() + BLOCK_COMBINE_MS) }
          : {};
  await db.issueDocumentsBlock.updateMany({
    where: { workItemId: item.id, blockRemovedAt: null },
    data: { agentId: agent.id, ...schedule },
  });
}

/**
 * Asks for the issue's block to be rewritten (combined with other changes within BLOCK_COMBINE_MS), and for its
 * parent's block (which lists this item as a child). Nothing when no agent's link turns the block on, or a person
 * removed the block (until Show on issue). Never throws: a failure is logged by id and code only.
 */
export async function requestBlockWrite(db: PrismaClient, workItemId: string, now: Date = new Date()): Promise<void> {
  try {
    const item = await db.workItem.findUnique({ where: { id: workItemId }, select: ITEM_SELECT });
    if (!item) return;
    await queueBlock(db, item, now);
    if (item.parentKey) {
      const parent = await db.workItem.findUnique({
        where: { provider_key: { provider: item.provider, key: item.parentKey } },
        select: ITEM_SELECT,
      });
      if (parent) await queueBlock(db, parent, now);
    }
  } catch (err) {
    log.warn({ workItemId, code: errorCode(err) }, "issue documents block not queued");
  }
}

/**
 * A change to an issue known by its tracker identity (a pull request recorded, merged or closed against it) asks for
 * its block (and its parent's), when Wardby has a WorkItem for it. Never throws: logged by key and code only.
 */
export async function requestBlockWriteForIssue(
  db: PrismaClient,
  issue: { provider: string; key: string },
  now: Date = new Date(),
): Promise<void> {
  try {
    const item = await db.workItem.findUnique({
      where: { provider_key: { provider: issue.provider, key: issue.key } },
      select: { id: true },
    });
    if (item) await requestBlockWrite(db, item.id, now);
  } catch (err) {
    log.warn(
      { issueProvider: issue.provider, issueKey: issue.key, code: errorCode(err) },
      "issue documents block not queued",
    );
  }
}

/** A document's change (a review event, a choice) asks for the block of every issue it counts toward. Never throws. */
export async function requestBlockWritesForDocument(db: PrismaClient, documentId: string): Promise<void> {
  try {
    const doc = await db.document.findUnique({ where: { id: documentId }, select: { setId: true } });
    if (!doc) return;
    const links = await db.workIssueLink.findMany({
      where: { detachedAt: null, OR: [{ documentId }, ...(doc.setId ? [{ setId: doc.setId }] : [])] },
      select: { workItemId: true },
    });
    for (const workItemId of new Set(links.map((l) => l.workItemId))) await requestBlockWrite(db, workItemId);
  } catch (err) {
    log.warn({ documentId, code: errorCode(err) }, "issue documents block not queued");
  }
}

/** A set's change (a plan's build start) asks for the block of its issue. Never throws. */
export async function requestBlockWritesForSet(db: PrismaClient, setId: string): Promise<void> {
  try {
    const links = await db.workIssueLink.findMany({ where: { setId, detachedAt: null }, select: { workItemId: true } });
    for (const workItemId of new Set(links.map((l) => l.workItemId))) await requestBlockWrite(db, workItemId);
  } catch (err) {
    log.warn({ setId, code: errorCode(err) }, "issue documents block not queued");
  }
}

// ---- the drain -------------------------------------------------------------------------------------------------

export interface BlockDrainDeps {
  db: PrismaClient;
  trackers?: IssueTrackerRegistry;
  host?: CodeReviewHost;
  cipher: Cipher;
  canonicalUri: string;
  now?: () => Date;
}

/** A condition no retry fixes (no tracker or host configured, no public origin): recorded, then the row stops. */
class BlockStop extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "BlockStop";
  }
}

/** The code (and HTTP status, when there was one) a failure is recorded with: never a message or a body. */
export function errorCode(err: unknown): string {
  if (err instanceof IssueTrackerError) return err.status ? `${err.code} ${err.status}` : err.code;
  if (err instanceof ReviewHostError) {
    if (err.message === "github_rate_limited") return "github_rate_limited";
    const status = /^github_api_error:(\d{3})(?::|$)/.exec(err.message)?.[1];
    return status ? `${err.code} ${status}` : err.code;
  }
  if (err instanceof BlockStop) return err.code;
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code;
  return "block_write_failed";
}

function originOf(canonicalUri: string): string | null {
  try {
    const u = new URL(canonicalUri);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * The block as the deciding agent's owner sees the issue's project (spec §3): that owner principal alone, never
 * widened to the Teams a person owner is in (the block is published on the tracker).
 */
export async function buildModel(
  db: PrismaClient,
  ownerId: string,
  item: WorkItemRef,
  origin: string,
): Promise<BlockModel> {
  const parent = item.parentKey
    ? await db.workItem.findUnique({
        where: { provider_key: { provider: item.provider, key: item.parentKey } },
        select: { key: true, title: true },
      })
    : null;
  const project = await getProject(db, ownerId, { issue: { provider: item.provider, key: item.key } });
  const model: BlockModel = {
    strip: project ? stripLine(project.strip.stages) : "",
    // Status pages first, as links only (no text of theirs is written here), then the pins in pin order; both as the
    // deciding agent's owner reads them.
    status: (project?.status ?? []).map((d) => ({
      title: d.title,
      url: `${origin}${d.pagePath}`,
      updatedAt: d.updatedAt,
    })),
    pinned: (project?.pinned ?? []).map((d) => ({
      title: d.title,
      url: `${origin}${d.pagePath}`,
      // Core's wording: an agent's close reads as the agent's, never a plain "Accepted".
      state: stateBadge(d.state, {
        acceptedByAgent: d.acceptedByAgent,
        changesWaiting: d.changesWaiting === true,
        carried: d.carried === true,
      }),
      label: d.label,
      note: d.note,
    })),
    // The item's own work: a child ticket's sets are on its own line (D11), not repeated here.
    sets: project
      ? project.sets
          .filter((r) => !r.state.archived && (r.issue === null || r.issue.workItemId === item.id))
          .map((r) => ({
            title: r.title,
            summary: r.state.summary,
            url: r.kind === "set" ? `${origin}${project.href}#stage-${r.id}` : `${origin}/d/${r.id}`,
          }))
      : [],
    children: (project?.children ?? []).map((c) => ({
      key: c.key,
      title: c.title ?? "",
      coarse: c.coarse,
      url: `${origin}${c.href ?? issueHref({ provider: item.provider, key: c.key })}`,
    })),
    indexUrl: `${origin}${issueHref(item)}`,
  };
  if (parent) model.parent = { key: parent.key, title: parent.title ?? "" };
  return model;
}

/** The final redaction over every text node of the ADF block. */
function redactAdf(nodes: AdfNode[], redact: (t: string) => string): AdfNode[] {
  return nodes.map((n) => ({
    ...n,
    ...(typeof n.text === "string" ? { text: redact(n.text) } : {}),
    ...(n.content ? { content: redactAdf(n.content, redact) } : {}),
  }));
}

type Claimed = {
  workItemId: string;
  mode: string;
  commentId: string | null;
  lastHash: string | null;
  pendingSince: Date | null;
  attempts: number;
};

/** What a write ended with; `refused` never leaves writeOne (it becomes comment mode there). */
type Outcome =
  | { kind: "written"; hash: string; wrote: boolean }
  | { kind: "comment"; hash: string }
  | { kind: "removed" }
  | { kind: "off" };
type BodyOutcome = Outcome | { kind: "refused" };

/** The claim on one row: `hold` checks it is still this drain's and extends it before each external call. */
interface Claim {
  readonly workItemId: string;
  /** The row's claimedUntil as this drain last set it: the claim's identity. */
  token: Date;
  /** Checks the claim is still this drain's and extends it by `ms` (default BLOCK_CLAIM_MS); else ClaimLost. */
  hold(ms?: number): Promise<void>;
}

/** Another drain took the row (this one's claim lapsed and was re-claimed): stop without recording anything. */
class ClaimLost extends Error {
  constructor() {
    super("block_claim_lost");
    this.name = "ClaimLost";
  }
}

function holdClaim(db: PrismaClient, workItemId: string, token: Date, clock: () => Date): Claim {
  const claim: Claim = {
    workItemId,
    token,
    hold: async (ms = BLOCK_CLAIM_MS) => {
      const next = new Date(clock().getTime() + ms);
      const { count } = await db.issueDocumentsBlock.updateMany({
        where: { workItemId, claimedUntil: claim.token },
        data: { claimedUntil: next },
      });
      if (count !== 1) throw new ClaimLost();
      claim.token = next;
    },
  };
  return claim;
}

/** The issue, or the comment that keeps its list, no longer exists (404/410): the same as a person removing it. */
function isGone(err: unknown): boolean {
  if (err instanceof IssueTrackerError) return err.status === 404 || err.status === 410;
  if (err instanceof ReviewHostError) return /^github_api_error:(404|410)(?::|$)/.test(err.message);
  return false;
}

/** The comment kept in place of the block (D4): the fallback line, then the block. Same for every tracker. */
function commentText(m: BlockModel, provider: "github" | "jira", redact: (t: string) => string): string {
  return redact(`${BLOCK_FALLBACK_LINE}\n\n${blockMarkdown(m, provider, { redact })}`);
}

function githubIssue(key: string): { repository: string; number: number } {
  const at = key.lastIndexOf("#");
  return { repository: key.slice(0, at), number: Number(key.slice(at + 1)) };
}

/** Writes the block in the issue's description (body mode): written, unchanged, removed or refused. */
async function writeBody(
  deps: BlockDrainDeps,
  claim: Claim,
  item: WorkItemRef,
  row: Claimed,
  model: BlockModel,
  redact: (t: string) => string,
  hash: string,
): Promise<BodyOutcome> {
  const wroteBefore = row.lastHash !== null;
  if (item.provider === "jira") {
    const tracker = deps.trackers?.jira;
    if (!tracker) throw new BlockStop("issue_tracker_unavailable");
    await claim.hold();
    const description = await tracker.getDescription(item.key);
    const block = redactAdf(blockAdf(model, { redact }), redact);
    const result = replaceAdfTail(description, block, model.indexUrl, wroteBefore);
    if ("removed" in result) return { kind: "removed" };
    if ("unchanged" in result) return { kind: "written", hash, wrote: false };
    await claim.hold();
    try {
      await tracker.setDescription(item.key, result.doc);
    } catch (err) {
      if (isDescriptionEditRefused(err)) return { kind: "refused" };
      throw err;
    }
    return { kind: "written", hash, wrote: true };
  }
  const host = deps.host;
  if (!host) throw new BlockStop("review_host_unavailable");
  // A host that cannot edit issue descriptions keeps the list in a comment.
  if (!host.replaceIssueSection) return { kind: "refused" };
  const { repository, number } = githubIssue(item.key);
  await claim.hold();
  const result = await host.replaceIssueSection(repository, number, {
    block: redact(blockMarkdown(model, "github", { redact })),
    wroteBefore,
  });
  if (result === "removed") return { kind: "removed" };
  if (result === "refused") return { kind: "refused" };
  return { kind: "written", hash, wrote: result === "updated" };
}

/**
 * Posts (once) or edits in place the comment that keeps the list (comment mode). A new comment's id is stored at
 * once, before anything else can fail, so a later pass edits it instead of posting a second one.
 */
async function writeComment(
  deps: BlockDrainDeps,
  claim: Claim,
  item: WorkItemRef,
  agentId: string,
  commentId: string | null,
  model: BlockModel,
  redact: (t: string) => string,
  hash: string,
): Promise<Outcome> {
  const saveId = (id: string) =>
    deps.db.issueDocumentsBlock.updateMany({
      where: { workItemId: item.id, commentId: null },
      data: { commentId: id },
    });
  if (item.provider === "jira") {
    const tracker = deps.trackers?.jira;
    if (!tracker) throw new BlockStop("issue_tracker_unavailable");
    const markdown = commentText(model, "jira", redact);
    if (commentId) {
      await claim.hold();
      await tracker.editComment(item.key, commentId, { markdown });
      return { kind: "comment", hash };
    }
    // The comment keeps the link's visibility role, as the agent's other comments do.
    const link = await deps.db.agentIssueProject.findFirst({
      where: { agentId, provider: "jira", projectKey: projectOf(item.key), agent: LIVE_AGENT },
      select: { commentVisibilityRole: true },
    });
    await claim.hold(BLOCK_POST_CLAIM_MS);
    const posted = await tracker.comment(item.key, {
      markdown,
      ...(link?.commentVisibilityRole ? { visibilityRole: link.commentVisibilityRole } : {}),
    });
    await saveId(posted.id);
    return { kind: "comment", hash };
  }
  const host = deps.host;
  if (!host) throw new BlockStop("review_host_unavailable");
  const { repository, number } = githubIssue(item.key);
  const body = commentText(model, "github", redact);
  if (commentId) {
    await claim.hold();
    await host.editComment(repository, { kind: "conversation", id: commentId, body });
    return { kind: "comment", hash };
  }
  await claim.hold(BLOCK_POST_CLAIM_MS);
  const posted = await host.comment(repository, { number, body });
  await saveId(posted.id);
  return { kind: "comment", hash };
}

/** One claimed row: render, compare, write, and say what happened. */
async function writeOne(deps: BlockDrainDeps, claim: Claim, row: Claimed, origin: string): Promise<Outcome> {
  const { db } = deps;
  const item = await db.workItem.findUnique({ where: { id: row.workItemId }, select: ITEM_SELECT });
  if (!item) return { kind: "off" };
  // Checked again at write time: an unlink, or the flag turned off since the request, stops the write.
  const agent = await decidingAgent(db, item);
  if (!agent) return { kind: "off" };
  const values = await documentSecretValues(db, deps.cipher, agent.id);
  const redact = (text: string) => redactExactSecretValues(text, values);
  const model = await buildModel(db, agent.ownerId, item, origin);
  const hash = blockHash(model, { redact });
  if (hash === row.lastHash) return { kind: "written", hash, wrote: false };
  if (row.mode === "comment") return writeComment(deps, claim, item, agent.id, row.commentId, model, redact, hash);
  const body = await writeBody(deps, claim, item, row, model, redact, hash);
  if (body.kind !== "refused") return body;
  // D4: the description cannot be edited; from now on the list is kept in one comment.
  const { count } = await db.issueDocumentsBlock.updateMany({
    where: { workItemId: item.id, claimedUntil: claim.token },
    data: { mode: "comment" },
  });
  if (count !== 1) throw new ClaimLost();
  log.info({ workItemId: item.id }, "issue documents block kept in a comment");
  return writeComment(deps, claim, item, agent.id, null, model, redact, hash);
}

/**
 * Records the outcome under the claim, and clears the schedule unless a request arrived while the row was being
 * written (it moved pendingSince on): then the row stays pending, due BLOCK_COMBINE_MS after that request.
 */
async function record(db: PrismaClient, claim: Claim, row: Claimed, outcome: Outcome, now: Date): Promise<void> {
  const mine = { workItemId: row.workItemId, claimedUntil: claim.token };
  const ok = { attempts: 0, lastError: null, claimedUntil: null };
  if (outcome.kind === "removed") {
    // D3 (or the issue or its comment is gone): stop. The hash and comment id go too, so Show on issue writes it
    // again as new.
    log.info({ workItemId: row.workItemId }, "issue documents block removed from the issue");
    await db.issueDocumentsBlock.updateMany({
      where: mine,
      data: { ...ok, blockRemovedAt: now, lastHash: null, commentId: null, pendingSince: null, nextAttemptAt: null },
    });
    return;
  }
  const data =
    outcome.kind === "off"
      ? { claimedUntil: null }
      : {
          ...ok,
          lastHash: outcome.hash,
          ...(outcome.kind === "comment" || outcome.wrote ? { lastWrittenAt: now } : {}),
        };
  const { count } = await db.issueDocumentsBlock.updateMany({
    where: { ...mine, pendingSince: row.pendingSince },
    data: { ...data, pendingSince: null, nextAttemptAt: null },
  });
  if (count > 0) return;
  const current = await db.issueDocumentsBlock.findUnique({
    where: { workItemId: row.workItemId },
    select: { pendingSince: true },
  });
  const pending = current?.pendingSince ?? null;
  await db.issueDocumentsBlock.updateMany({
    where: mine,
    data: { ...data, nextAttemptAt: pending ? new Date(pending.getTime() + BLOCK_COMBINE_MS) : null },
  });
}

/** A row that has failed this many times in a row stops being scheduled until the next request. */
export const BLOCK_MAX_ATTEMPTS = 20;

async function recordFailure(db: PrismaClient, claim: Claim, row: Claimed, err: unknown, now: Date): Promise<void> {
  const code = errorCode(err);
  log.warn({ workItemId: row.workItemId, code }, "issue documents block not written");
  const mine = { workItemId: row.workItemId, claimedUntil: claim.token };
  const attempts = row.attempts + 1;
  // Nothing a retry fixes, or failing for too long: parked (the next change asks again, from attempt 0).
  const park = err instanceof BlockStop || attempts >= BLOCK_MAX_ATTEMPTS;
  if (park) {
    // Only when no newer request arrived during the write (it moved pendingSince on): that one is kept, scheduled
    // as queueBlock left it, and starts again from attempt 0.
    const parked = await db.issueDocumentsBlock.updateMany({
      where: { ...mine, pendingSince: row.pendingSince },
      data: { attempts, lastError: code, pendingSince: null, nextAttemptAt: null, claimedUntil: null },
    });
    if (parked.count === 0) {
      await db.issueDocumentsBlock.updateMany({
        where: mine,
        data: { attempts: 0, lastError: code, claimedUntil: null },
      });
    }
    return;
  }
  await db.issueDocumentsBlock.updateMany({
    where: mine,
    data: {
      attempts,
      lastError: code,
      nextAttemptAt: new Date(now.getTime() + blockBackoffMs(attempts)),
      claimedUntil: null,
    },
  });
}

/** How long one drain keeps taking rows; a row already being written finishes. */
export const BLOCK_DRAIN_BUDGET_MS = 60 * 1000;
/** The most rows one drain takes, whatever the clock says. */
const DRAIN_MAX_ROWS = 100;

/** Claims the next due row (SKIP LOCKED), holding it until `token`. */
async function claimNext(db: PrismaClient, now: Date, token: Date): Promise<Claimed | null> {
  const rows = await db.$queryRaw<Claimed[]>`
    UPDATE "IssueDocumentsBlock"
    SET "claimedUntil" = ${token}, "updatedAt" = ${now}
    WHERE "workItemId" IN (
      SELECT "workItemId" FROM "IssueDocumentsBlock"
      WHERE "nextAttemptAt" <= ${now}
        AND ("claimedUntil" IS NULL OR "claimedUntil" <= ${now})
        AND "blockRemovedAt" IS NULL
      ORDER BY "nextAttemptAt"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "workItemId", "mode", "commentId", "lastHash", "pendingSince", "attempts"
  `;
  return rows[0] ?? null;
}

/**
 * Writes due blocks (scheduler leader, every BLOCK_DRAIN_INTERVAL_MS), one row at a time: claim, write, record, then
 * the next, for at most BLOCK_DRAIN_BUDGET_MS. The claim is checked and extended before every tracker or host call.
 * Returns how many rows it handled. Never throws.
 */
export async function drainIssueDocumentBlocks(deps: BlockDrainDeps): Promise<number> {
  const clock = deps.now ?? (() => new Date());
  const origin = originOf(deps.canonicalUri);
  const started = clock().getTime();
  let handled = 0;
  while (handled < DRAIN_MAX_ROWS && clock().getTime() - started < BLOCK_DRAIN_BUDGET_MS) {
    const at = clock();
    let row: Claimed | null;
    let claim: Claim;
    try {
      const token = new Date(at.getTime() + BLOCK_CLAIM_MS);
      row = await claimNext(deps.db, at, token);
      if (!row) break;
      claim = holdClaim(deps.db, row.workItemId, token, clock);
    } catch (err) {
      log.warn({ code: errorCode(err) }, "issue documents blocks not claimed");
      break;
    }
    handled += 1;
    try {
      if (!origin) throw new BlockStop("canonical_uri_invalid");
      let outcome: Outcome;
      try {
        outcome = await writeOne(deps, claim, row, origin);
      } catch (err) {
        if (!isGone(err)) throw err;
        outcome = { kind: "removed" };
      }
      await record(deps.db, claim, row, outcome, clock());
    } catch (err) {
      if (err instanceof ClaimLost) {
        // Another drain owns the row now; it records what happens.
        log.warn({ workItemId: row.workItemId, code: "block_claim_lost" }, "issue documents block claim lost");
        continue;
      }
      await recordFailure(deps.db, claim, row, err, clock()).catch((writeErr: unknown) =>
        // The claim lapses after BLOCK_CLAIM_MS, so the row still comes due.
        log.warn({ workItemId: row.workItemId, code: errorCode(writeErr) }, "issue documents block failure not saved"),
      );
    }
  }
  return handled;
}

/** The interval abandons a drain still running this long after it started (the budget, plus one row's write). */
const BLOCK_DRAIN_TIMEOUT_MS = BLOCK_DRAIN_BUDGET_MS + 30 * 1000;

/**
 * The block drain's own loop (serve.ts): every BLOCK_DRAIN_INTERVAL_MS, from the scheduler leader only, never awaited
 * by the scheduler's tick. Two drains of this process never overlap: a drain the interval abandoned (timed out) still
 * blocks the next one until it settles, since its claimed row may still be mid-write.
 */
export function startBlockDrainLoop(deps: { isLeader: () => boolean; drain: () => Promise<number> }): IntervalHandle {
  let running: Promise<unknown> | undefined;
  return startInterval({
    name: "issue-documents-blocks",
    everyMs: BLOCK_DRAIN_INTERVAL_MS,
    timeoutMs: BLOCK_DRAIN_TIMEOUT_MS,
    tick: async () => {
      if (running || !deps.isLeader()) return;
      const current = deps.drain().finally(() => {
        running = undefined;
      });
      running = current;
      await current;
    },
  });
}
