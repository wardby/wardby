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
import { documentSecretValues } from "../documents/redact.js";
import type { Cipher } from "../documents/review.js";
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
/** How often the scheduler leader drains (serve.ts). */
export const BLOCK_DRAIN_INTERVAL_MS = 30 * 1000;
const BACKOFF_BASE_MS = 5 * 1000;
const BACKOFF_MAX_MS = 10 * 60 * 1000;
const DRAIN_BATCH = 20;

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
 * first, whose write link to the item's Jira project or GitHub repository has issueDocumentsBlock on, and who has an
 * owner (the block shows what that owner can read). Null for none.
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
          },
          select: { agentId: true },
        });
  const linked = new Set(links.map((l) => l.agentId));
  const agents = await db.agent.findMany({
    where: { id: { in: agentIds.filter((id) => linked.has(id)) } },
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
  // A row a drain is writing gets a newer pendingSince, so the drain's finish keeps it pending (this change may not be
  // in what it is writing).
  const claimed = current.claimedUntil !== null && current.claimedUntil > now;
  const schedule =
    current.pendingSince === null || claimed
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

/** The block as the deciding agent's owner sees the issue's project (spec §3). */
async function buildModel(db: PrismaClient, ownerId: string, item: WorkItemRef, origin: string): Promise<BlockModel> {
  const parent = item.parentKey
    ? await db.workItem.findUnique({
        where: { provider_key: { provider: item.provider, key: item.parentKey } },
        select: { key: true, title: true },
      })
    : null;
  const project = await getProject(db, ownerId, { issue: { provider: item.provider, key: item.key } });
  const model: BlockModel = {
    strip: project ? stripLine(project.strip.stages) : "",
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
};

type Outcome =
  | { kind: "written"; hash: string; wrote: boolean }
  | { kind: "comment"; hash: string; commentId: string }
  | { kind: "removed" }
  | { kind: "refused" }
  | { kind: "off" };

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
  item: WorkItemRef,
  row: Claimed,
  model: BlockModel,
  redact: (t: string) => string,
  hash: string,
): Promise<Outcome> {
  const wroteBefore = row.lastHash !== null;
  if (item.provider === "jira") {
    const tracker = deps.trackers?.jira;
    if (!tracker) throw new BlockStop("issue_tracker_unavailable");
    const description = await tracker.getDescription(item.key);
    const block = redactAdf(blockAdf(model, { redact }), redact);
    const result = replaceAdfTail(description, block, model.indexUrl, wroteBefore);
    if ("removed" in result) return { kind: "removed" };
    if ("unchanged" in result) return { kind: "written", hash, wrote: false };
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
  const result = await host.replaceIssueSection(repository, number, {
    block: redact(blockMarkdown(model, "github", { redact })),
    wroteBefore,
  });
  if (result === "removed") return { kind: "removed" };
  if (result === "refused") return { kind: "refused" };
  return { kind: "written", hash, wrote: result === "updated" };
}

/** Posts (once) or edits in place the comment that keeps the list (comment mode). */
async function writeComment(
  deps: BlockDrainDeps,
  item: WorkItemRef,
  agentId: string,
  commentId: string | null,
  model: BlockModel,
  redact: (t: string) => string,
  hash: string,
): Promise<Outcome> {
  if (item.provider === "jira") {
    const tracker = deps.trackers?.jira;
    if (!tracker) throw new BlockStop("issue_tracker_unavailable");
    const markdown = commentText(model, "jira", redact);
    if (commentId) {
      await tracker.editComment(item.key, commentId, { markdown });
      return { kind: "comment", hash, commentId };
    }
    // The comment keeps the link's visibility role, as the agent's other comments do.
    const link = await deps.db.agentIssueProject.findFirst({
      where: { agentId, provider: "jira", projectKey: projectOf(item.key) },
      select: { commentVisibilityRole: true },
    });
    const posted = await tracker.comment(item.key, {
      markdown,
      ...(link?.commentVisibilityRole ? { visibilityRole: link.commentVisibilityRole } : {}),
    });
    return { kind: "comment", hash, commentId: posted.id };
  }
  const host = deps.host;
  if (!host) throw new BlockStop("review_host_unavailable");
  const { repository, number } = githubIssue(item.key);
  const body = commentText(model, "github", redact);
  if (commentId) {
    await host.editComment(repository, { kind: "conversation", id: commentId, body });
    return { kind: "comment", hash, commentId };
  }
  const posted = await host.comment(repository, { number, body });
  return { kind: "comment", hash, commentId: posted.id };
}

/** One claimed row: render, compare, write, and say what happened. */
async function writeOne(deps: BlockDrainDeps, row: Claimed, origin: string): Promise<Outcome> {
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
  if (row.mode === "comment") return writeComment(deps, item, agent.id, row.commentId, model, redact, hash);
  const body = await writeBody(deps, item, row, model, redact, hash);
  if (body.kind !== "refused") return body;
  // D4: the description cannot be edited; from now on the list is kept in one comment.
  await db.issueDocumentsBlock.update({ where: { workItemId: item.id }, data: { mode: "comment" } });
  log.info({ workItemId: item.id }, "issue documents block kept in a comment");
  return writeComment(deps, item, agent.id, null, model, redact, hash);
}

/** Clears the schedule, unless a request arrived while the row was being written (then it stays pending). */
async function finish(db: PrismaClient, row: Claimed, data: Record<string, unknown>): Promise<void> {
  const { count } = await db.issueDocumentsBlock.updateMany({
    where: { workItemId: row.workItemId, pendingSince: row.pendingSince },
    data: { ...data, pendingSince: null, nextAttemptAt: null, claimedUntil: null },
  });
  if (count > 0) return;
  const current = await db.issueDocumentsBlock.findUnique({
    where: { workItemId: row.workItemId },
    select: { pendingSince: true },
  });
  const pending = current?.pendingSince ?? null;
  await db.issueDocumentsBlock.updateMany({
    where: { workItemId: row.workItemId },
    data: {
      ...data,
      claimedUntil: null,
      nextAttemptAt: pending ? new Date(pending.getTime() + BLOCK_COMBINE_MS) : null,
    },
  });
}

async function record(db: PrismaClient, row: Claimed, outcome: Outcome, now: Date): Promise<void> {
  const ok = { attempts: 0, lastError: null };
  switch (outcome.kind) {
    case "written":
      return finish(db, row, { ...ok, lastHash: outcome.hash, ...(outcome.wrote ? { lastWrittenAt: now } : {}) });
    case "comment":
      return finish(db, row, { ...ok, lastHash: outcome.hash, commentId: outcome.commentId, lastWrittenAt: now });
    case "removed":
      // D3: a person deleted it. The hash goes too, so Show on issue writes it again as new.
      log.info({ workItemId: row.workItemId }, "issue documents block removed from the issue");
      await db.issueDocumentsBlock.updateMany({
        where: { workItemId: row.workItemId },
        data: {
          ...ok,
          blockRemovedAt: now,
          lastHash: null,
          pendingSince: null,
          nextAttemptAt: null,
          claimedUntil: null,
        },
      });
      return;
    case "refused":
    case "off":
      await db.issueDocumentsBlock.updateMany({
        where: { workItemId: row.workItemId },
        data: { pendingSince: null, nextAttemptAt: null, claimedUntil: null },
      });
  }
}

async function recordFailure(db: PrismaClient, row: Claimed, err: unknown, now: Date): Promise<void> {
  const code = errorCode(err);
  log.warn({ workItemId: row.workItemId, code }, "issue documents block not written");
  if (err instanceof BlockStop) {
    // Nothing a retry fixes: the next change asks again.
    await db.issueDocumentsBlock.updateMany({
      where: { workItemId: row.workItemId },
      data: { lastError: code, pendingSince: null, nextAttemptAt: null, claimedUntil: null },
    });
    return;
  }
  const current = await db.issueDocumentsBlock.findUnique({
    where: { workItemId: row.workItemId },
    select: { attempts: true },
  });
  const attempts = (current?.attempts ?? 0) + 1;
  await db.issueDocumentsBlock.updateMany({
    where: { workItemId: row.workItemId },
    data: {
      attempts,
      lastError: code,
      nextAttemptAt: new Date(now.getTime() + blockBackoffMs(attempts)),
      claimedUntil: null,
    },
  });
}

/**
 * Writes every due block (scheduler leader, every BLOCK_DRAIN_INTERVAL_MS). Claims rows with one UPDATE … RETURNING
 * under SKIP LOCKED, holding them for BLOCK_CLAIM_MS. Returns how many rows it handled. Never throws.
 */
export async function drainIssueDocumentBlocks(deps: BlockDrainDeps): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const origin = originOf(deps.canonicalUri);
  let claimed: Claimed[];
  try {
    const until = new Date(now.getTime() + BLOCK_CLAIM_MS);
    claimed = await deps.db.$queryRaw<Claimed[]>`
      UPDATE "IssueDocumentsBlock"
      SET "claimedUntil" = ${until}, "updatedAt" = ${now}
      WHERE "workItemId" IN (
        SELECT "workItemId" FROM "IssueDocumentsBlock"
        WHERE "nextAttemptAt" <= ${now}
          AND ("claimedUntil" IS NULL OR "claimedUntil" <= ${now})
          AND "blockRemovedAt" IS NULL
        ORDER BY "nextAttemptAt"
        LIMIT ${DRAIN_BATCH}
        FOR UPDATE SKIP LOCKED
      )
      RETURNING "workItemId", "mode", "commentId", "lastHash", "pendingSince"
    `;
  } catch (err) {
    log.warn({ code: errorCode(err) }, "issue documents blocks not claimed");
    return 0;
  }
  for (const row of claimed) {
    try {
      if (!origin) throw new BlockStop("canonical_uri_invalid");
      await record(deps.db, row, await writeOne(deps, row, origin), now);
    } catch (err) {
      await recordFailure(deps.db, row, err, now).catch((writeErr: unknown) =>
        // The claim lapses after BLOCK_CLAIM_MS, so the row still comes due.
        log.warn({ workItemId: row.workItemId, code: errorCode(writeErr) }, "issue documents block failure not saved"),
      );
    }
  }
  return claimed.length;
}
