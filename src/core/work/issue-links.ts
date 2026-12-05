/**
 * Which issue a piece of work belongs to (work index spec §1). A set, or a document outside a set, has at most one
 * live issue; a document in a set may also have its own (a story doc and its child ticket). Rules here: 1 (from the
 * creating run's attribution), 3 (the Inputs chain) and 5 (attach and detach by hand). A `person` link wins over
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
import { setInputIds } from "../documents/set-inputs.js";
import { causeCodeOf } from "../error-code.js";
import { LIVE_AGENT } from "../live-agent.js";
import { logger } from "../logger.js";
import { requestBlockWrite } from "./block-writer.js";
import { accessViewer, workViewer, type WorkViewer, type WorkWho } from "./loader.js";
import { grantedIds, ownedByWhere } from "../grants.js";

const log = logger.child({ module: "work-issue-links" });

export type LinkSource = "run" | "created_ticket" | "inputs_chain" | "routed" | "person";
export type WorkTarget = { setId: string } | { documentId: string };
export type LinkResult = "linked" | "exists" | "tombstoned";

/** The Inputs chain walk's bounds (spec §1 rule 3). */
export const CHAIN_DEPTH = 10;
export const CHAIN_SETS = 50;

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

/**
 * A set linked to a parked or stopped issue starts in that state (#721 design §6), marked as the issue's
 * (`parkedByIssueId`) so reopening the issue reopens it; a set a person already parked on its own is left alone.
 * The set gets no reason of its own (see below). Writes no review event: the work was never active here, so there is nothing to tell a router.
 */
async function parkLikeIssue(tx: Tx, setId: string, workItemId: string): Promise<void> {
  const item = await tx.workItem.findUnique({
    where: { id: workItemId },
    select: { workState: true, workStateById: true, workStateAt: true },
  });
  if (!item?.workState) return;
  await tx.documentSet.updateMany({
    where: { id: setId, OR: [{ workState: null }, { parkedByIssueId: { not: null } }] },
    data: {
      workState: item.workState,
      workStateById: item.workStateById,
      workStateAt: item.workStateAt,
      // The issue's reason was redacted against the agents of the sets linked when it was written, not this set's:
      // no cipher is reachable here, so the set keeps none rather than a reason a secret of its agent could be in.
      workStateReason: null,
      parkedByIssueId: workItemId,
    },
  });
}

/**
 * New work on a parked or stopped issue: the copies of the issue's reason on the sets it parked were redacted only
 * against the agents linked at park time, not the new work's, so they are cleared (no cipher is reachable here). The
 * issue's own reason stays: every read of it redacts again against everything linked now (projects.ts).
 */
async function clearIssueReasonCopies(tx: Tx, workItemId: string): Promise<void> {
  await tx.documentSet.updateMany({
    where: { parkedByIssueId: workItemId, workStateReason: { not: null } },
    data: { workStateReason: null },
  });
}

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
      if ("setId" in target) await parkLikeIssue(tx, target.setId, workItemId);
      await clearIssueReasonCopies(tx, workItemId);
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

/**
 * Rule 1: links what a run created to the run's issue, then (a set) carries it along the set's Inputs (rule 3).
 * Null when the run has no attribution (or there is no run).
 */
export async function linkFromRun(
  db: PrismaClient,
  target: WorkTarget,
  runId: string | null,
): Promise<LinkResult | null> {
  if (!runId) return null;
  const workItemId = await issueOfRun(db, runId);
  if (!workItemId) return null;
  const result = await linkWork(db, target, workItemId, "run", { runId });
  if (result === "linked" && "setId" in target) await joinInputsChain(db, target.setId, workItemId);
  return result;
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
    if ((await linkWork(db, { setId }, workItemId, "run", { runId })) === "linked") {
      await joinInputsChain(db, setId, workItemId);
    }
  } catch (err) {
    log.warn({ setId, runId, code: workLinkErrorCode(err) }, "work issue link not recorded");
  }
}

/** How far up Run.parentRunId a set's creating run is traced to its root (as review-routing/lineage.ts). */
const MAX_RUN_DEPTH = 32;

/**
 * The root review jobs each set's work came from: the set's creating run (DocumentSet.createdByRunId, else the run
 * that wrote version 1 of its earliest document) traced up Run.parentRunId to its root run, then the ReviewJobs that
 * started that root run as their router run, each by its root job (rootJobId, else itself). Batched per call.
 */
export async function rootJobsOfSets(db: PrismaClient, setIds: readonly string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (setIds.length === 0) return out;
  const sets = await db.documentSet.findMany({
    where: { id: { in: [...setIds] } },
    select: { id: true, createdByRunId: true },
  });
  const runOf = new Map<string, string>();
  for (const row of sets) if (row.createdByRunId) runOf.set(row.id, row.createdByRunId);
  const missing = sets.filter((row) => !row.createdByRunId).map((row) => row.id);
  if (missing.length > 0) {
    const docs = await db.document.findMany({
      where: { setId: { in: missing } },
      orderBy: { createdAt: "asc" },
      select: { setId: true, versions: { where: { number: 1 }, select: { runId: true } } },
    });
    for (const d of docs) {
      const runId = d.versions[0]?.runId;
      if (d.setId && runId && !runOf.has(d.setId)) runOf.set(d.setId, runId);
    }
  }
  // Walk every set's run to its root together, one query per level.
  const rootOf = new Map<string, string>(runOf);
  let open = [...new Set(rootOf.values())];
  for (let i = 0; open.length > 0 && i < MAX_RUN_DEPTH; i++) {
    const rows = await db.run.findMany({ where: { id: { in: open } }, select: { id: true, parentRunId: true } });
    const parentOf = new Map(rows.map((r) => [r.id, r.parentRunId]));
    for (const [setId, runId] of rootOf) {
      const parent = parentOf.get(runId);
      if (parent) rootOf.set(setId, parent);
    }
    open = [...new Set(rows.map((r) => r.parentRunId).filter((p): p is string => p !== null))];
  }
  const roots = [...new Set(rootOf.values())];
  if (roots.length === 0) return out;
  const jobs = await db.reviewJob.findMany({
    where: { routerRunId: { in: roots } },
    select: { id: true, rootJobId: true, routerRunId: true },
  });
  const jobsOfRun = new Map<string, Set<string>>();
  for (const job of jobs) {
    if (!job.routerRunId) continue;
    const set = jobsOfRun.get(job.routerRunId) ?? new Set<string>();
    set.add(job.rootJobId ?? job.id);
    jobsOfRun.set(job.routerRunId, set);
  }
  for (const [setId, rootRun] of rootOf) {
    const found = jobsOfRun.get(rootRun);
    if (found) out.set(setId, found);
  }
  return out;
}

/** What decides whether two sets came from the same work: their router and their root review jobs. */
export interface ChainKey {
  routerAgentId: string | null;
  rootJobs?: ReadonlySet<string>;
}

/**
 * The Inputs chain's join rule (spec §1 rule 3), shared by rule 3 here and the project walk (chains.ts walkChains):
 * the same router (both set and equal), or work under the same root review-job chain.
 */
export function sameWorkChain(a: ChainKey, b: ChainKey): boolean {
  if (a.routerAgentId && a.routerAgentId === b.routerAgentId) return true;
  return !!a.rootJobs && !!b.rootJobs && [...a.rootJobs].some((x) => b.rootJobs!.has(x));
}

/** Whether a set can be in a chain at all: it has a router, or root review jobs. */
export const inSomeChain = (k: ChainKey): boolean => !!k.routerAgentId || !!k.rootJobs;

/**
 * Rule 3: walks the set's Inputs back, breadth first. An input document's set joins the issue when it has no live
 * issue and came from the same router's work: DocumentSet.routerAgentId equal (both set), or both sets made under the
 * same root review-job chain (rootJobsOfSets). A shared reference set made by unrelated work meets neither. A plan's
 * shared set never joins, nor does a set an earlier set already reached. The walk goes on only from sets that joined,
 * at most CHAIN_DEPTH levels and CHAIN_SETS joined sets. Returns the joined set ids, nearest first.
 */
export async function joinInputsChain(db: PrismaClient, setId: string, workItemId: string): Promise<string[]> {
  const start = await db.documentSet.findUnique({ where: { id: setId }, select: { routerAgentId: true } });
  if (!start) return [];
  const startKey: ChainKey = {
    routerAgentId: start.routerAgentId,
    rootJobs: (await rootJobsOfSets(db, [setId])).get(setId),
  };
  if (!inSomeChain(startKey)) return [];
  const joined: string[] = [];
  const seen = new Set([setId]);
  let level = [setId];
  for (let depth = 0; depth < CHAIN_DEPTH && level.length > 0 && joined.length < CHAIN_SETS; depth++) {
    // Every set this level's sets take as Inputs, in first-linked order.
    const candidates: string[] = [];
    for (const current of level) {
      const members = await db.document.findMany({ where: { setId: current }, select: { id: true } });
      const inputs = await setInputIds(
        db,
        members.map((m) => m.id),
      );
      if (inputs.length === 0) continue;
      const inputDocs = await db.document.findMany({
        where: { id: { in: inputs } },
        select: { id: true, setId: true },
      });
      const setOf = new Map(inputDocs.map((d) => [d.id, d.setId]));
      for (const id of inputs) {
        const candidate = setOf.get(id);
        if (candidate && !seen.has(candidate)) {
          seen.add(candidate);
          candidates.push(candidate);
        }
      }
    }
    if (candidates.length === 0) break;
    const open = await db.documentSet.findMany({
      where: { id: { in: candidates }, planSet: { is: null }, workIssueLinks: { none: { detachedAt: null } } },
      select: { id: true, routerAgentId: true },
    });
    // Root jobs are looked up only for the sets the router alone does not join (and only when the start has some).
    const byRouter = (r: { routerAgentId: string | null }) =>
      sameWorkChain(startKey, { routerAgentId: r.routerAgentId });
    const others = open.filter((r) => !byRouter(r)).map((r) => r.id);
    const jobs =
      startKey.rootJobs && others.length > 0 ? await rootJobsOfSets(db, others) : new Map<string, Set<string>>();
    const eligible = new Set(
      open
        .filter((r) => sameWorkChain(startKey, { routerAgentId: r.routerAgentId, rootJobs: jobs.get(r.id) }))
        .map((r) => r.id),
    );
    const next: string[] = [];
    for (const candidate of candidates) {
      if (joined.length >= CHAIN_SETS) break;
      if (!eligible.has(candidate)) continue;
      if ((await linkWork(db, { setId: candidate }, workItemId, "inputs_chain")) === "linked") {
        joined.push(candidate);
        next.push(candidate);
      }
    }
    level = next;
  }
  return joined;
}

/**
 * A document was created into a set, or a new version of a set's document was published: when the set has a live
 * issue, its (possibly new) Inputs join it (rule 3). Never throws; call it after the write has committed. A failure
 * is logged by ids and a code only.
 */
export async function joinInputsOfDocument(db: PrismaClient, documentId: string): Promise<void> {
  let setId: string | null = null;
  try {
    const doc = await db.document.findUnique({ where: { id: documentId }, select: { setId: true } });
    setId = doc?.setId ?? null;
    if (!setId) return;
    const workItemId = await issueOfSet(db, setId);
    if (workItemId) await joinInputsChain(db, setId, workItemId);
  } catch (err) {
    log.warn({ documentId, setId, code: workLinkErrorCode(err) }, "work inputs chain not walked");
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
async function readableAgentWhere(db: PrismaClient, viewer: WorkViewer): Promise<Prisma.AgentWhereInput> {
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
 * Rule 5: a person attaches the target to an issue tracked for them. Needs write on the target's documents
 * (document_access_denied); the key must be in a project or repository an agent they can read links (trackedKey,
 * else issue_not_tracked). The link is `person`: it moves a set's
 * live issue and no automatic rule undoes it. A set that is linked walks its Inputs chain (rule 3).
 */
export async function attachIssue(
  db: PrismaClient,
  trackers: IssueTrackerRegistry | undefined,
  input: { target: WorkTarget; provider: string; key: string; viewer: WorkWho },
): Promise<{ workItemId: string }> {
  const viewer = workViewer(input.viewer);
  await requireWorkWrite(db, input.target, viewer);
  const key = await trackedKey(db, input.provider, input.key, viewer);
  const item = await resolveWorkItem(db, trackers, input.provider, key, RESPONSE_PATH_SNAPSHOT_BUDGET);
  const workItemId = await db.$transaction((tx) => upsertWorkItemFor(tx, item, new Date()));
  // The link records the person who attached it.
  const result = await linkWork(db, input.target, workItemId, "person", { principalId: viewer.principalId });
  // A set that gets an issue carries it along its Inputs (rule 3), whichever rule gave it.
  if (result === "linked" && "setId" in input.target) await joinInputsChain(db, input.target.setId, workItemId);
  return { workItemId };
}

/** Rule 5: a person detaches the issue; the tombstone keeps rules 1–4 from adding it back. Same write check. */
export async function detachIssue(
  db: PrismaClient,
  input: { target: WorkTarget; workItemId: string; viewer: WorkWho },
): Promise<void> {
  const viewer = workViewer(input.viewer);
  await requireWorkWrite(db, input.target, viewer);
  const { count } = await db.workIssueLink.updateMany({
    where: { ...whereTarget(input.target), workItemId: input.workItemId, detachedAt: null },
    data: { detachedAt: new Date(), createdById: viewer.principalId },
  });
  // The block drops the work.
  if (count > 0) await requestBlockWrite(db, input.workItemId);
}

/** The set's live issue, or null. */
export async function issueOfSet(db: Pick<PrismaClient, "workIssueLink">, setId: string): Promise<string | null> {
  const row = await db.workIssueLink.findFirst({
    where: { setId, detachedAt: null },
    orderBy: { createdAt: "asc" },
    select: { workItemId: true },
  });
  return row?.workItemId ?? null;
}

/** A document's live issues: its set's first, then its own, without repeats. */
export async function issuesOfDocument(
  db: Pick<PrismaClient, "document" | "workIssueLink">,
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
    where: { documentId, detachedAt: null },
    orderBy: { createdAt: "asc" },
    select: { workItemId: true },
  });
  for (const { workItemId } of own) if (!ids.includes(workItemId)) ids.push(workItemId);
  return ids;
}
