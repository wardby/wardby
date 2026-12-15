/**
 * Projects are made in one place (spec section 6): only a hand-off to a router makes one, in the same step that
 * queues the router's first job, before any run starts. Every entry point goes through `createProject`:
 * request_work, a router's own run (dispatch.ts), and the review hook (which covers writers and planners with a
 * review router and a person setting a document's router). A set a run inside the project makes becomes the
 * project's next stage (`addStageForSet`).
 *
 * Not a project: a person making a document or a loose set, an agent run with no router, a plan set on its own.
 *
 * Output: ids only. Labels are set names and document titles the owner already sees; no document text reaches here.
 */
import { liveAgentWhere } from "../live-agent.js";
import { Prisma, type PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import type { StageShape } from "../states/model.js";
import { requestBlockWrite } from "../work/block-writer.js";
import type { WorkTarget } from "../work/issue-links.js";
import { assignParentFromIssue } from "./parent.js";
import { entryForSet, storedStageList } from "./stage-list.js";
import { notifyProjectChange } from "./events.js";

const log = logger.child({ module: "projects" });

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const MAX_DEPTH = 32;

export type TriggerKind = "brief" | "document" | "request";

export interface CreateProjectInput {
  ownerId: string;
  routerAgentId: string;
  triggerKind: TriggerKind;
  /** What started it: a document id, a request job id, a router run id. */
  triggerRef?: string | null;
  /** The set handed over: it becomes the first stage's set. */
  setId?: string | null;
  /**
   * A document in no set handed over: it is put in a new set of its own first (every stage with documents has a set),
   * and that set becomes the first stage, with the document as its current one.
   */
  documentId?: string | null;
  /**
   * The router stage list entry it starts at (request_work's `startAt`, checked against the list by the caller):
   * stored as `Project.startStage`; the first set's stage is that entry and earlier entries show as Not run.
   */
  startStage?: string | null;
}

/**
 * The project for this hand-off: the one the set (or the document's set) is already a stage of, else a new one with
 * that set as its first stage (a document in no set is put in a new set of its own first), or with no stage yet
 * (request_work, a router's own run). Concurrent hand-offs of one set agree on one project (the set is unique to a
 * stage); concurrent hand-offs of one document agree on one set (its row is locked while the set is made).
 */
export async function createProject(
  db: PrismaClient,
  input: CreateProjectInput,
): Promise<{ projectId: string; created: boolean }> {
  for (let attempt = 1; ; attempt++) {
    const existing = await existingProject(db, input);
    if (existing) return { projectId: existing, created: false };
    try {
      const made = await db.$transaction(async (tx) => {
        const projectId = await insertProject(tx, input);
        const issue = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { workItemId: true } });
        return { projectId, workItemId: issue.workItemId };
      });
      // The issue's documents block now lists the project.
      if (made.workItemId) await requestBlockWrite(db, made.workItemId);
      await notifyProjectChange(db, made.projectId);
      return { projectId: made.projectId, created: true };
    } catch (err) {
      if (attempt < 3 && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") continue;
      throw err;
    }
  }
}

/**
 * A project with no stage yet, inside the caller's transaction (a router's own run: the run and its project commit
 * together). Its stages come from the sets its runs make.
 */
export async function createEmptyProjectIn(
  tx: Tx,
  input: Omit<CreateProjectInput, "setId" | "documentId">,
): Promise<string> {
  return insertProject(tx, input);
}

async function existingProject(db: Db, input: CreateProjectInput): Promise<string | null> {
  const setId =
    input.setId ??
    (input.documentId
      ? (await db.document.findUnique({ where: { id: input.documentId }, select: { setId: true } }))?.setId
      : null);
  if (!setId) return null;
  const s = await db.stage.findUnique({ where: { setId }, select: { projectId: true } });
  return s?.projectId ?? null;
}

/**
 * Puts a document in no set into a new set of its own (spec: a document in a project is always in a set), inside the
 * caller's transaction: the set has the document's owner and agent and the project's router, is named after the
 * document, and takes over the document's issue links. The document's row is locked first, so a concurrent hand-off
 * of the same document finds the set this one made. Returns the document's set (the new one, or the one it already
 * had); null for a document that does not exist.
 */
export async function setForDocument(tx: Tx, documentId: string, routerAgentId: string | null): Promise<string | null> {
  const locked = await tx.$queryRaw<{ setId: string | null }[]>`
    SELECT "setId" FROM "Document" WHERE "id" = ${documentId} FOR UPDATE`;
  if (locked.length === 0) return null;
  if (locked[0].setId) return locked[0].setId;
  const doc = await tx.document.findUniqueOrThrow({
    where: { id: documentId },
    select: { title: true, ownerId: true, agentId: true, routerAgentId: true },
  });
  const set = await tx.documentSet.create({
    data: {
      agentId: doc.agentId,
      ownerId: doc.ownerId,
      name: doc.title || "Untitled",
      routerAgentId: routerAgentId ?? doc.routerAgentId,
    },
    select: { id: true },
  });
  await tx.document.update({ where: { id: documentId }, data: { setId: set.id } });
  // The document's issue links become the set's (as a document joining a set, set-membership.ts addToSet): a fresh
  // set has none, so no link collides.
  await tx.workIssueLink.updateMany({ where: { documentId }, data: { setId: set.id, documentId: null } });
  return set.id;
}

async function insertProject(tx: Tx, input: CreateProjectInput): Promise<string> {
  const project = await tx.project.create({
    data: {
      ownerId: input.ownerId,
      routerAgentId: input.routerAgentId,
      triggerKind: input.triggerKind,
      triggerRef: input.triggerRef ?? null,
      startStage: input.startStage ?? null,
    },
    select: { id: true },
  });
  const plan = { projectId: null, routerAgentId: input.routerAgentId, startStage: input.startStage ?? null };
  if (input.setId) {
    const first = await stageFor(tx, input.setId, plan);
    if (first) {
      await tx.stage.create({
        data: { projectId: project.id, position: 0, label: first.label, shape: first.shape, setId: input.setId },
      });
    } else {
      log.info({ projectId: project.id, setId: input.setId }, "set matches no entry of the router's stage list");
    }
  }
  let documentSetId: string | null = null;
  if (!input.setId && input.documentId) {
    const doc = await tx.document.findUnique({
      where: { id: input.documentId },
      select: { title: true, reviewState: true },
    });
    // An archived document is never made current (spec section 8: unarchive first): the project starts with no stage.
    const first = doc && doc.reviewState !== "archived" ? await listedStage(tx, doc.title || "Untitled", plan) : null;
    documentSetId = first ? await setForDocument(tx, input.documentId, input.routerAgentId) : null;
    if (first && documentSetId) {
      await tx.stage.create({
        data: {
          projectId: project.id,
          position: 0,
          label: first.label,
          shape: first.shape ?? "single",
          setId: documentSetId,
          currentDocumentId: input.documentId,
        },
      });
    }
  }
  const settledSet = input.setId ?? documentSetId;
  const work: WorkTarget | null = settledSet ? { setId: settledSet } : null;
  // Only work that became the first stage settles its issue (an archived document, or a set the list has no
  // entry for, did not).
  if (work && (await tx.stage.count({ where: { projectId: project.id } })) > 0) {
    await settleJoinedIssue(tx, project.id, work);
  }
  return project.id;
}

export type JoinedIssue = "none" | "same" | "moved_up" | "held_elsewhere" | "pending";

export interface SettledIssue {
  outcome: JoinedIssue;
  /** The work's issue (null for "none"). */
  workItemId: string | null;
}

/**
 * Spec section 9: the issue of work that just joined a project (its set, or a document in no set). The project's
 * issue applies and the work's own link goes (detached, so no automatic rule adds it back while it is a stage):
 * - no link, or the same issue as the project: the link is detached ("none", "same");
 * - the project has no issue: the work's issue moves up when no other project holds it ("moved_up"); when another
 *   project holds it, the link stays as it is and the project keeps no issue ("held_elsewhere");
 * - the issues differ: the router joined it, so the join stands and the link is marked `pending`, which is the
 *   stage's "issue to confirm" marker; the owner settles it (resolveProjectIssue).
 * A person joining asks before the join, so it never reaches here with a difference.
 */
export async function settleJoinedIssue(tx: Tx, projectId: string, work: WorkTarget): Promise<SettledIssue> {
  // Every live link not yet waiting on the owner settles, oldest first (a set may bring several, e.g. documents
  // joining it with links of their own); the first one's outcome is returned. created_ticket links stay where they are.
  const links = await tx.workIssueLink.findMany({
    where: {
      ...("setId" in work ? { setId: work.setId } : { documentId: work.documentId }),
      detachedAt: null,
      pending: false,
      source: { not: "created_ticket" },
    },
    orderBy: { createdAt: "asc" },
    select: { id: true, workItemId: true },
  });
  let first: SettledIssue | null = null;
  for (const link of links) {
    const settled = await settleLink(tx, projectId, link);
    first ??= settled;
  }
  return first ?? { outcome: "none", workItemId: null };
}

async function settleLink(tx: Tx, projectId: string, link: { id: string; workItemId: string }): Promise<SettledIssue> {
  const done = (outcome: JoinedIssue): SettledIssue => ({ outcome, workItemId: link.workItemId });
  const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { workItemId: true } });
  const detach = () =>
    tx.workIssueLink.update({ where: { id: link.id }, data: { detachedAt: new Date(), pending: false } });
  if (project.workItemId === link.workItemId) {
    await detach();
    return done("same");
  }
  if (project.workItemId === null) {
    const held = await tx.project.findUnique({ where: { workItemId: link.workItemId }, select: { id: true } });
    if (held) return done("held_elsewhere");
    await tx.project.update({ where: { id: projectId }, data: { workItemId: link.workItemId } });
    await detach();
    // The project got its issue: its parent comes from it (parent.ts).
    await assignParentFromIssue(tx, projectId);
    return done("moved_up");
  }
  await tx.workIssueLink.update({ where: { id: link.id }, data: { pending: true } });
  return done("pending");
}

/** The project a new stage is for: its router (whose stage list applies) and its start stage. */
interface StagePlan {
  /** Null for a project being made (it has no stored stage yet). */
  projectId: string | null;
  routerAgentId: string | null;
  startStage: string | null;
}

/**
 * A set's stage label and shape, or null when the router's stage list has no entry for it (the set stays loose).
 * Without a list: its name (a plan set's is "Plan"), else its first document's title, and the bundle shape, as a
 * loose set reads (every live document counted, each reviewed on its own), so handing a set to a router changes
 * nothing in how it is reviewed. With a list, the entry the set becomes (stage-list.ts entryForSet) gives the label
 * and the shape. A plan set is always a bundle (its documents are plan documents, never an overview and options).
 */
async function stageFor(db: Db, setId: string, plan: StagePlan): Promise<{ label: string; shape: StageShape } | null> {
  const set = await db.documentSet.findUnique({
    where: { id: setId },
    select: {
      name: true,
      ownedName: true,
      planSet: { select: { id: true } },
      documents: { orderBy: { createdAt: "asc" }, take: 1, select: { title: true } },
    },
  });
  const isPlan = set?.planSet != null;
  const label = set?.name ?? set?.ownedName ?? (isPlan ? "Plan" : set?.documents[0]?.title) ?? "Untitled";
  const listed = await listedStage(db, label, plan);
  if (!listed) return null;
  return { label: listed.label, shape: isPlan ? "bundle" : (listed.shape ?? "bundle") };
}

/**
 * The stage work named `name` becomes under the router's stage list: the entry's label and shape; without a list,
 * the name itself and no shape (the caller's default). Null when the list has no entry for it.
 */
async function listedStage(
  db: Db,
  name: string,
  plan: StagePlan,
): Promise<{ label: string; shape: StageShape | null } | null> {
  const router = plan.routerAgentId
    ? await db.agent.findFirst({ where: liveAgentWhere({ id: plan.routerAgentId }), select: { stages: true } })
    : null;
  const list = storedStageList(router?.stages);
  if (!list) return { label: name, shape: null };
  const stored = plan.projectId
    ? await db.stage.findMany({
        where: { projectId: plan.projectId },
        orderBy: { position: "asc" },
        select: { label: true },
      })
    : [];
  const at = entryForSet(list, { name, storedLabels: stored.map((s) => s.label), startStage: plan.startStage });
  if (at === null) return null;
  return { label: list[at].label, shape: list[at].shape };
}

/** The project a run works for: its own, or the nearest run above it that has one. */
export async function projectForRun(db: Pick<Db, "run">, runId: string | null): Promise<string | null> {
  let id = runId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    const row: { projectId: string | null; parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { projectId: true, parentRunId: true },
    });
    if (!row) return null;
    if (row.projectId) return row.projectId;
    id = row.parentRunId;
  }
  return null;
}

/**
 * A set a run inside a project made becomes the project's next stage: the router picked the next step, and the set's
 * issue is settled against the project's (settleJoinedIssue), in the same transaction. The stage the
 * router was acting on (its job's set or document) records `nextStageId` and `moved_on` (the model shows Moved on only
 * while that stage is still approved); with no such stage, the project's last one. Nothing happens when the run works
 * for no project or the set is already a stage.
 */
export async function addStageForRunSet(
  client: PrismaClient,
  input: { runId: string; setId: string },
): Promise<string | null> {
  const projectId = await projectForRun(client, input.runId);
  if (!projectId) return null;
  if (await client.stage.findUnique({ where: { setId: input.setId }, select: { id: true } })) return null;
  const added = await client.$transaction((tx) => addStageIn(tx, projectId, input));
  if (!added) {
    // The router's stage list has no entry for this set (none matches, already started, or past the end): it stays
    // loose. Ids only.
    log.info({ projectId, setId: input.setId, runId: input.runId }, "set matches no entry of the router's stage list");
    return null;
  }
  // Pages showing the project hear the new stage (events.ts).
  await notifyProjectChange(client, projectId);
  // The set left the issue's loose sets, or the project took the issue: its documents block changes.
  if (added.issue.workItemId && added.issue.outcome !== "pending" && added.issue.outcome !== "held_elsewhere") {
    await requestBlockWrite(client, added.issue.workItemId);
  }
  return added.stageId;
}

async function addStageIn(
  db: Tx,
  projectId: string,
  input: { runId: string; setId: string },
): Promise<{ stageId: string; issue: SettledIssue } | null> {
  const project = await db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { routerAgentId: true, startStage: true },
  });
  const listed = await stageFor(db, input.setId, { projectId, ...project });
  if (!listed) return null;
  const { label, shape } = listed;
  const last = await db.stage.findFirst({
    where: { projectId },
    orderBy: { position: "desc" },
    select: { position: true },
  });
  const stage = await db.stage.create({
    data: { projectId, position: last ? last.position + 1 : 0, label, shape, setId: input.setId },
    select: { id: true },
  });
  // The stage the router acted on. When it already moved on to a children stage, the router was asked on that same
  // work after a child project finished (projects/parent.ts notifyParentRouter): the children stage moves on.
  const acted = await actedOnStage(db, projectId, input.runId);
  const next = acted?.nextStageId
    ? await db.stage.findUnique({ where: { id: acted.nextStageId }, select: { ...LINK, shape: true } })
    : null;
  const from = next?.shape === "children" ? next : (acted ?? (await previousStage(db, projectId, stage.id)));
  if (from && from.nextStageId === null) {
    await db.stage.update({
      where: { id: from.id },
      data: { nextStageId: stage.id, outcome: from.outcome ?? "moved_on" },
    });
  }
  return { stageId: stage.id, issue: await settleJoinedIssue(db, projectId, { setId: input.setId }) };
}

type StageLink = { id: string; nextStageId: string | null; outcome: string | null };
const LINK = { id: true, nextStageId: true, outcome: true } as const;

/** The stage of the work the nearest router job above this run acted on, when it is in this project. */
async function actedOnStage(db: Db, projectId: string, runId: string): Promise<StageLink | null> {
  let id: string | null = runId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    const job = await db.reviewJob.findFirst({
      where: { routerRunId: id },
      orderBy: { createdAt: "desc" },
      select: { setId: true, documentId: true },
    });
    if (job) {
      // A job on a document in no set: the document's set now (create.ts put it in one when it became a stage).
      const setId =
        job.setId ??
        (job.documentId
          ? (await db.document.findUnique({ where: { id: job.documentId }, select: { setId: true } }))?.setId
          : null);
      if (!setId) return null;
      return db.stage.findFirst({ where: { setId, projectId }, select: LINK });
    }
    const row: { parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { parentRunId: true },
    });
    id = row?.parentRunId ?? null;
  }
  return null;
}

/** The project's stage just before `stageId`. */
async function previousStage(db: Db, projectId: string, stageId: string): Promise<StageLink | null> {
  return db.stage.findFirst({
    where: { projectId, id: { not: stageId } },
    orderBy: { position: "desc" },
    select: LINK,
  });
}

/**
 * `addStageForRunSet` after the set is committed, never failing the caller's write: two sets made at once in one
 * project race for a position (or two projects for one issue) and the loser tries again; anything else is logged (ids only) and the next write
 * to the set tries again.
 */
export async function ensureStageForRunSet(
  db: PrismaClient,
  input: { runId: string; setId: string },
  warn: (fields: Record<string, unknown>, msg: string) => void,
): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await addStageForRunSet(db, input);
      return;
    } catch (err) {
      const race = err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
      if (race && attempt < 3) continue;
      warn({ ...input, errorName: err instanceof Error ? err.name : typeof err }, "project stage not added");
      return;
    }
  }
}

/**
 * The project a piece of work belongs to: the one it is a stage of, else the project of the run that made it (a set
 * or document a project's run made that is no stage). Null for loose work.
 */
export async function owningProjectOfWork(
  db: Pick<Db, "stage" | "documentSet" | "documentVersion" | "run">,
  work: { setId: string | null; documentId: string | null },
): Promise<string | null> {
  const staged = await projectOfWork(db, work);
  if (staged) return staged;
  const madeBy = work.setId
    ? (await db.documentSet.findUnique({ where: { id: work.setId }, select: { createdByRunId: true } }))?.createdByRunId
    : work.documentId
      ? (
          await db.documentVersion.findFirst({
            where: { documentId: work.documentId },
            orderBy: { number: "asc" },
            select: { runId: true },
          })
        )?.runId
      : null;
  return projectForRun(db, madeBy ?? null);
}

/**
 * The project a piece of work (a set) is a stage of, if any. A document in no set is never a stage (a stage's
 * documents are always in its set), so only a set is looked up.
 */
export async function projectOfWork(
  db: Pick<Db, "stage">,
  work: { setId: string | null; documentId: string | null },
): Promise<string | null> {
  if (!work.setId) return null;
  return (await db.stage.findUnique({ where: { setId: work.setId }, select: { projectId: true } }))?.projectId ?? null;
}
