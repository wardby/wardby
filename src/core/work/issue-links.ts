/**
 * Which issue a piece of work belongs to (work index spec §1). A set, or a document outside a set, has at most one
 * live issue; a document in a set may also have its own (a story doc and its child ticket). Rules here: 1 (from the
 * creating run's attribution) and 5 (attach and detach by hand); a set does not pass its issue along its Inputs. A `person` link wins over
 * automatic ones and is never undone by them; a detach leaves a tombstone (detachedAt) that automatic rules respect.
 * Ids and codes only: nothing here logs or returns titles or bodies.
 */
import { Prisma, type PrismaClient } from "#prisma";
import {
  GITHUB_ISSUE_KEY,
  ISSUE_KEY,
  projectOf,
  type IssueTrackerRegistry,
} from "../../providers/issue-tracker/types.js";
import { RESPONSE_PATH_SNAPSHOT_BUDGET, resolveWorkItem, upsertWorkItemFor } from "../attribution.js";
import { requireDocumentAccess } from "../documents/access.js";
import { causeCodeOf } from "../error-code.js";
import { LIVE_AGENT } from "../live-agent.js";
import { logger } from "../logger.js";
import { requestBlockWrite } from "./block-writer.js";
import { COUNTED_LINK, projectIssuesOf } from "./project-issue.js";
import { attachProjectIssue, detachProjectIssue, requireProjectOwner, stageOfWork } from "../projects/issue.js";
import { accessViewer, workViewer, type WorkViewer, type WorkWho } from "./loader.js";
import { grantedIds, ownedByWhere } from "../grants.js";

const log = logger.child({ module: "work-issue-links" });

/** Older rows may still hold `inputs_chain` or `routed`; nothing writes them any more. */
export type LinkSource = "run" | "created_ticket" | "person";
export type WorkTarget = { setId: string } | { documentId: string };
export type LinkResult = "linked" | "exists" | "tombstoned";

type Tx = Prisma.TransactionClient;

/** The issue a run counts toward (its RunAttribution), or null. */
export async function issueOfRun(db: Pick<PrismaClient, "runAttribution">, runId: string): Promise<string | null> {
  const row = await db.runAttribution.findUnique({ where: { runId }, select: { workItemId: true } });
  return row?.workItemId ?? null;
}

/**
 * Locks the target's row and says whether it holds at most one live issue: a set always, a document only when it is
 * outside a set. Throws document_not_found when the target is gone.
 */
async function lockTarget(tx: Tx, target: WorkTarget): Promise<{ single: boolean }> {
  if ("setId" in target) {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "DocumentSet" WHERE "id" = ${target.setId} FOR UPDATE`;
    if (rows.length === 0) throw new Error("document_not_found");
    return { single: true };
  }
  const rows = await tx.$queryRaw<{ setId: string | null }[]>`
    SELECT "setId" FROM "Document" WHERE "id" = ${target.documentId} FOR UPDATE`;
  if (rows.length === 0) throw new Error("document_not_found");
  return { single: rows[0].setId === null };
}

const whereTarget = (target: WorkTarget) =>
  "setId" in target ? { setId: target.setId } : { documentId: target.documentId };

/** Every new live link asks for the issue's documents block to be rewritten (Task 13 fills the writer in). */
async function onWorkLinked(db: PrismaClient, workItemId: string): Promise<void> {
  await requestBlockWrite(db, workItemId);
}

/**
 * Links the target to the issue. "tombstoned": a person detached this issue from it, and only a person re-attaches
 * it. "exists": already linked, or (a set, or a document outside a set) another issue is live and the source is not
 * `person`. A `person` link to a new issue moves the target's live link (the old one is detached).
 */
export async function linkWork(
  db: PrismaClient,
  target: WorkTarget,
  workItemId: string,
  source: LinkSource,
  by: { runId?: string; principalId?: string } = {},
): Promise<LinkResult> {
  const where = whereTarget(target);
  let result: LinkResult;
  try {
    result = await db.$transaction(async (tx) => {
      const { single } = await lockTarget(tx, target);
      const same = await tx.workIssueLink.findFirst({ where: { ...where, workItemId } });
      if (same?.detachedAt && source !== "person") return "tombstoned";
      if (same && !same.detachedAt) {
        // A person attaching an issue that is already linked makes the link theirs, so no rule can move it.
        if (source === "person" && same.source !== "person") {
          await tx.workIssueLink.update({
            where: { id: same.id },
            data: { source, createdById: by.principalId ?? null },
          });
        }
        return "exists";
      }
      if (single) {
        const live = await tx.workIssueLink.findFirst({ where: { ...where, detachedAt: null } });
        if (live && source !== "person") return "exists";
        if (live) {
          await tx.workIssueLink.update({
            where: { id: live.id },
            data: { detachedAt: new Date(), createdById: by.principalId ?? null },
          });
        }
      }
      if (same) {
        await tx.workIssueLink.update({
          where: { id: same.id },
          data: { detachedAt: null, source, createdById: by.principalId ?? null },
        });
      } else {
        await tx.workIssueLink.create({
          data: {
            ...where,
            workItemId,
            source,
            createdByRunId: by.runId ?? null,
            createdById: by.principalId ?? null,
          },
        });
      }
      return "linked";
    });
  } catch (err) {
    // A concurrent link of the same issue won the insert.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return "exists";
    throw err;
  }
  if (result === "linked") await onWorkLinked(db, workItemId);
  return result;
}

/** Rule 1: links what a run created to the run's issue. Null when the run has no attribution (or there is no run). */
export async function linkFromRun(
  db: PrismaClient,
  target: WorkTarget,
  runId: string | null,
): Promise<LinkResult | null> {
  if (!runId) return null;
  const workItemId = await issueOfRun(db, runId);
  if (!workItemId) return null;
  return linkWork(db, target, workItemId, "run", { runId });
}

/** The code a failed link is logged with: a Prisma code or a wardby code, never an error's text. */
export function workLinkErrorCode(err: unknown): string {
  if (err instanceof Prisma.PrismaClientKnownRequestError) return err.code;
  return causeCodeOf(err) ?? "unexpected";
}

/**
 * linkFromRun for a create path: never throws, so a link never fails the create. Call it after the creating
 * transaction has committed. A failure is logged by the target's id and a code only.
 */
export async function linkCreatedWork(db: PrismaClient, target: WorkTarget, runId: string | null): Promise<void> {
  try {
    await linkFromRun(db, target, runId);
  } catch (err) {
    log.warn({ ...whereTarget(target), runId, code: workLinkErrorCode(err) }, "work issue link not recorded");
  }
}

/**
 * A new plan set's link (rule 1): the issue the plan answers (PlanSet.issueProvider/issueKey), else the planner run's
 * attribution. Never throws; call it after the plan set's transaction has committed.
 */
export async function linkPlanSet(
  db: PrismaClient,
  setId: string,
  runId: string,
  issue: { provider: string | null; key: string | null },
): Promise<void> {
  try {
    if (!issue.provider || !issue.key) {
      await linkFromRun(db, { setId }, runId);
      return;
    }
    // Key only: the publish runs at a run's end and never waits on the tracker.
    const item = await resolveWorkItem(db, undefined, issue.provider, issue.key);
    const workItemId = await db.$transaction((tx) => upsertWorkItemFor(tx, item, new Date()));
    await linkWork(db, { setId }, workItemId, "run", { runId });
  } catch (err) {
    log.warn({ setId, runId, code: workLinkErrorCode(err) }, "work issue link not recorded");
  }
}

/** Codes a document access check refuses with; anything else is a real failure and is rethrown. */
const ACCESS_REFUSALS = new Set(["document_not_found", "document_access_denied"]);

/**
 * The person needs write on the lone document, or on at least one of the set's documents (document_access_denied
 * when on none), as the document page decides it (through any principal they act for).
 */
export async function requireWorkWrite(db: PrismaClient, target: WorkTarget, who: WorkWho): Promise<void> {
  const viewer = accessViewer(workViewer(who));
  if ("documentId" in target) {
    await requireDocumentAccess(db, target.documentId, viewer, "write");
    return;
  }
  const docs = await db.document.findMany({
    where: { setId: target.setId },
    select: { id: true },
    orderBy: { createdAt: "asc" },
  });
  for (const d of docs) {
    try {
      await requireDocumentAccess(db, d.id, viewer, "write");
      return;
    } catch (err) {
      if (!(err instanceof Error && ACCESS_REFUSALS.has(err.message))) throw err;
    }
  }
  throw new Error("document_access_denied");
}

/** Live agents `viewer` can read: owned by anyone they act for, or granted at least read (list_agents' rule). */
export async function readableAgentWhere(db: PrismaClient, viewer: WorkViewer): Promise<Prisma.AgentWhereInput> {
  const granted = await grantedIds(db, "agent", viewer.actsFor, "read");
  return { ...LIVE_AGENT, OR: [ownedByWhere(viewer.actsFor), { id: { in: granted } }] };
}

/**
 * The key as stored, when it is tracked for this viewer: a Jira key in a project that a live agent the viewer can read
 * links (AgentIssueProject), a GitHub issue in a repository that such an agent links with an authorized link
 * (AgentRepository). "Can read" is list_agents' rule: owned by anyone the viewer acts for, or granted read to them.
 * Anything else, including a project only another owner's agent links, is issue_not_tracked: attaching fetches the
 * issue's title with the deployment's tracker credential, so it must not reach projects the viewer has no agent for,
 * and the one refusal never tells which projects others track.
 */
async function trackedKey(db: PrismaClient, provider: string, rawKey: string, viewer: WorkViewer): Promise<string> {
  const agent = await readableAgentWhere(db, viewer);
  if (provider === "jira") {
    const key = rawKey.trim().toUpperCase();
    if (ISSUE_KEY.test(key)) {
      const link = await db.agentIssueProject.findFirst({
        where: { provider: "jira", projectKey: projectOf(key), agent },
        select: { id: true },
      });
      if (link) return key;
    }
  } else if (provider === "github") {
    const key = rawKey.trim().toLowerCase();
    if (GITHUB_ISSUE_KEY.test(key)) {
      const link = await db.agentRepository.findFirst({
        where: { provider: "github", repository: projectOf(key), authorizedVia: { not: null }, agent },
        select: { id: true },
      });
      if (link) return key;
    }
  }
  throw new Error("issue_not_tracked");
}

/**
 * The stored WorkItem for an issue tracked for this viewer (trackedKey's rule, else issue_not_tracked), made when
 * it is new: request_work's `issue` (#796) attributes its router run to it. Snapshotted on the response-path budget.
 */
export async function trackedWorkItem(
  db: PrismaClient,
  trackers: IssueTrackerRegistry | undefined,
  input: { provider: string; key: string; viewer: WorkWho },
): Promise<string> {
  const key = await trackedKey(db, input.provider, input.key, workViewer(input.viewer));
  const item = await resolveWorkItem(db, trackers, input.provider, key, RESPONSE_PATH_SNAPSHOT_BUDGET);
  return db.$transaction((tx) => upsertWorkItemFor(tx, item, new Date()));
}

/**
 * Rule 5: a person attaches the target to an issue tracked for them. Needs write on the target's documents
 * (document_access_denied); the key must be in a project or repository an agent they can read links (trackedKey,
 * else issue_not_tracked). The link is `person`: it moves a set's
 * live issue and no automatic rule undoes it. On a project's stage (a set, or a document in no set) the issue becomes
 * the project's instead, by the project's owner only (project_owner_only), and never one another project holds
 * (project_issue_taken).
 */
export async function attachIssue(
  db: PrismaClient,
  trackers: IssueTrackerRegistry | undefined,
  input: { target: WorkTarget; provider: string; key: string; viewer: WorkWho },
): Promise<{ workItemId: string; projectId?: string }> {
  const viewer = workViewer(input.viewer);
  await requireWorkWrite(db, input.target, viewer);
  const key = await trackedKey(db, input.provider, input.key, viewer);
  // A project's stage takes the project's issue (spec section 9): only the project's owner changes it.
  const stage = await stageOfWork(db, input.target);
  if (stage) await requireProjectOwner(db, { stageId: stage.id }, viewer);
  const item = await resolveWorkItem(db, trackers, input.provider, key, RESPONSE_PATH_SNAPSHOT_BUDGET);
  const workItemId = await db.$transaction((tx) => upsertWorkItemFor(tx, item, new Date()));
  if (stage) {
    const { projectId } = await attachProjectIssue(db, { stage, workItemId, who: viewer });
    return { workItemId, projectId };
  }
  // The link records the person who attached it.
  await linkWork(db, input.target, workItemId, "person", { principalId: viewer.principalId });
  return { workItemId };
}

/**
 * Rule 5: a person detaches the issue; the tombstone keeps rules 1–4 from adding it back. Same write check. On a
 * project's stage the project's issue is cleared instead (detachProjectIssue).
 */
export async function detachIssue(
  db: PrismaClient,
  input: { target: WorkTarget; workItemId: string; viewer: WorkWho },
): Promise<void> {
  const viewer = workViewer(input.viewer);
  await requireWorkWrite(db, input.target, viewer);
  // On a project's stage it is the project's issue that goes (spec section 9), by its owner only.
  const stage = await stageOfWork(db, input.target);
  if (stage) {
    await requireProjectOwner(db, { stageId: stage.id }, viewer);
    await detachProjectIssue(db, { stage, workItemId: input.workItemId, who: viewer });
    return;
  }
  const { count } = await db.workIssueLink.updateMany({
    where: { ...whereTarget(input.target), workItemId: input.workItemId, detachedAt: null },
    data: { detachedAt: new Date(), createdById: viewer.principalId },
  });
  // The block drops the work.
  if (count > 0) await requestBlockWrite(db, input.workItemId);
}

/** The set's issue: its project's when it is a stage of a project with one, else its own live link; or null. */
export async function issueOfSet(
  db: Pick<PrismaClient, "workIssueLink" | "stage">,
  setId: string,
): Promise<string | null> {
  const fromProject = (await projectIssuesOf(db, [setId])).get(setId);
  if (fromProject) return fromProject;
  const row = await db.workIssueLink.findFirst({
    where: { setId, ...COUNTED_LINK },
    orderBy: { createdAt: "asc" },
    select: { workItemId: true },
  });
  return row?.workItemId ?? null;
}

/**
 * A document's issues: its set's first (issueOfSet), else, for a document in no set that is a stage, its project's;
 * then its own live links, without repeats.
 */
export async function issuesOfDocument(
  db: Pick<PrismaClient, "document" | "workIssueLink" | "stage">,
  documentId: string,
): Promise<string[]> {
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { setId: true } });
  if (!doc) return [];
  const ids: string[] = [];
  if (doc.setId) {
    const fromSet = await issueOfSet(db, doc.setId);
    if (fromSet) ids.push(fromSet);
  }
  const own = await db.workIssueLink.findMany({
    where: { documentId, ...COUNTED_LINK },
    orderBy: { createdAt: "asc" },
    select: { workItemId: true },
  });
  for (const { workItemId } of own) if (!ids.includes(workItemId)) ids.push(workItemId);
  return ids;
}
