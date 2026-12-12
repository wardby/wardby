/**
 * A project's one issue (spec section 9), as its owner changes it:
 * - the "issue to confirm" marker (a set that joined with a different issue): use the project's issue, or switch the
 *   project to the set's (resolveProjectIssue);
 * - attach_issue / detach_issue on a set (or document) that is a project's stage apply to the project
 *   (attachProjectIssue, detachProjectIssue).
 *
 * Only the project's owner (or someone acting for the owning Team) may change it: project_owner_only, or
 * work_not_found to anyone who cannot read the stage's documents. One project per issue: project_issue_taken.
 *
 * Output: ids and codes only. Errors are fixed codes; no document text, issue title or caller input reaches them, so
 * no secret value can. Nothing here logs.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { documentAccess } from "../documents/access.js";
import { actsForOwner } from "../grants.js";
import { requestBlockWrite } from "../work/block-writer.js";
import { assignParentFromIssue } from "./parent.js";
import { accessViewer, workViewer, type WorkViewer, type WorkWho } from "../work/loader.js";

type Tx = Prisma.TransactionClient;

/** The stage a resolve names: by its id, its set, or (a document in no set) its current document. */
export type StageRef = { stageId: string } | { setId: string } | { documentId: string };

export type IssueChoice = "project" | "set";

export interface StageRow {
  id: string;
  projectId: string;
  setId: string | null;
  currentDocumentId: string | null;
  project: { ownerId: string; workItemId: string | null };
}

const STAGE_SELECT = {
  id: true,
  projectId: true,
  setId: true,
  currentDocumentId: true,
  project: { select: { ownerId: true, workItemId: true } },
} as const;

async function findStage(db: PrismaClient | Tx, ref: StageRef): Promise<StageRow | null> {
  if ("stageId" in ref) return db.stage.findUnique({ where: { id: ref.stageId }, select: STAGE_SELECT });
  if ("setId" in ref) return db.stage.findUnique({ where: { setId: ref.setId }, select: STAGE_SELECT });
  // A document in a set resolves through its set's stage.
  const doc = await db.document.findUnique({ where: { id: ref.documentId }, select: { setId: true } });
  if (!doc) return null;
  return doc.setId
    ? db.stage.findUnique({ where: { setId: doc.setId }, select: STAGE_SELECT })
    : db.stage.findUnique({ where: { currentDocumentId: ref.documentId }, select: STAGE_SELECT });
}

/** Whether the viewer can open one of the stage's documents. */
async function readsStage(db: PrismaClient, stage: StageRow, viewer: WorkViewer): Promise<boolean> {
  const ids = stage.setId
    ? (await db.document.findMany({ where: { setId: stage.setId }, select: { id: true } })).map((d) => d.id)
    : stage.currentDocumentId
      ? [stage.currentDocumentId]
      : [];
  for (const id of ids) if ((await documentAccess(db, id, accessViewer(viewer))) !== "none") return true;
  return false;
}

/**
 * The stage, when the viewer owns its project. A stage they cannot see is work_not_found; one they can read but whose
 * project is someone else's is project_owner_only.
 */
export async function requireProjectOwner(db: PrismaClient, ref: StageRef, who: WorkWho): Promise<StageRow> {
  const viewer = workViewer(who);
  const stage = await findStage(db, ref);
  if (!stage) throw new Error("work_not_found");
  if (actsForOwner(viewer.actsFor, stage.project.ownerId)) return stage;
  if (await readsStage(db, stage, viewer)) throw new Error("project_owner_only");
  throw new Error("work_not_found");
}

/**
 * The project, when the viewer owns it (project actions, actions.ts). As requireProjectOwner: someone who can read a
 * document of one of its stages but does not own it gets project_owner_only; anyone else, or a project that does not
 * exist, work_not_found.
 */
export async function requireProjectOwnerById(
  db: PrismaClient,
  projectId: string,
  who: WorkWho,
): Promise<{ id: string; ownerId: string }> {
  const viewer = workViewer(who);
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { id: true, ownerId: true, stages: { select: STAGE_SELECT } },
  });
  if (!project) throw new Error("work_not_found");
  if (actsForOwner(viewer.actsFor, project.ownerId)) return { id: project.id, ownerId: project.ownerId };
  for (const stage of project.stages) if (await readsStage(db, stage, viewer)) throw new Error("project_owner_only");
  throw new Error("work_not_found");
}

/**
 * The stage's work as a link target. A stage with neither a set nor a document (a children stage, or one whose set or
 * document is gone) has no link of its own: refused, so no query ever matches links by a null id.
 */
const linkWhere = (stage: { setId: string | null; currentDocumentId: string | null }) => {
  if (stage.setId) return { setId: stage.setId };
  if (stage.currentDocumentId) return { documentId: stage.currentDocumentId };
  throw new Error("project_issue_not_pending");
};

/** A unique-constraint race on Project.workItemId: another project took the issue first. */
const takenRace = (err: unknown) => err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";

/** Makes `workItemId` the project's issue, refused when another project holds it. */
async function takeIssue(tx: Tx, projectId: string, workItemId: string): Promise<void> {
  const held = await tx.project.findUnique({ where: { workItemId }, select: { id: true } });
  if (held && held.id !== projectId) throw new Error("project_issue_taken");
  await tx.project.update({ where: { id: projectId }, data: { workItemId } });
  // The project got its issue: its parent comes from it when it has none (parent.ts).
  await assignParentFromIssue(tx, projectId);
}

export interface ProjectIssueResult {
  projectId: string;
  stageId: string;
  /** The project's issue afterwards. */
  workItemId: string | null;
}

/**
 * The owner settles a stage's "issue to confirm" marker (spec sections 9 and 13):
 * - "project": the project's issue stays; the set's pending link is detached.
 * - "set": the project takes the set's issue when no other project holds it (project_issue_taken otherwise); the old
 *   issue is no longer the project's, and the pending link is detached.
 * project_issue_not_pending when the stage has no pending link (already settled, or never asked).
 */
export async function resolveProjectIssue(
  db: PrismaClient,
  input: { stage: StageRef; use: IssueChoice; who: WorkWho },
): Promise<ProjectIssueResult> {
  const found = await requireProjectOwner(db, input.stage, input.who);
  const principalId = workViewer(input.who).principalId;
  let before: string | null = null;
  let result: ProjectIssueResult;
  try {
    result = await db.$transaction(async (tx) => {
      const project = await tx.project.findUniqueOrThrow({
        where: { id: found.projectId },
        select: { workItemId: true },
      });
      before = project.workItemId;
      const pending = await tx.workIssueLink.findFirst({
        where: { ...linkWhere(found), detachedAt: null, pending: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, workItemId: true },
      });
      if (!pending) throw new Error("project_issue_not_pending");
      if (input.use === "set") await takeIssue(tx, found.projectId, pending.workItemId);
      await tx.workIssueLink.update({
        where: { id: pending.id },
        data: { detachedAt: new Date(), pending: false, createdById: principalId },
      });
      const workItemId = input.use === "set" ? pending.workItemId : project.workItemId;
      return { projectId: found.projectId, stageId: found.id, workItemId };
    });
  } catch (err) {
    if (takenRace(err)) throw new Error("project_issue_taken", { cause: err });
    throw err;
  }
  await blocksChanged(db, before, result.workItemId);
  return result;
}

/**
 * attach_issue on a project's stage: the issue becomes the project's (project_issue_taken when another project holds
 * it). A pending link on the stage for that same issue is settled by it.
 */
export async function attachProjectIssue(
  db: PrismaClient,
  input: { stage: StageRow; workItemId: string; who: WorkWho },
): Promise<ProjectIssueResult> {
  const principalId = workViewer(input.who).principalId;
  const { stage } = input;
  let before: string | null = null;
  try {
    await db.$transaction(async (tx) => {
      const project = await tx.project.findUniqueOrThrow({
        where: { id: stage.projectId },
        select: { workItemId: true },
      });
      before = project.workItemId;
      if (project.workItemId !== input.workItemId) await takeIssue(tx, stage.projectId, input.workItemId);
      await tx.workIssueLink.updateMany({
        where: { ...linkWhere(stage), workItemId: input.workItemId, detachedAt: null },
        data: { detachedAt: new Date(), pending: false, createdById: principalId },
      });
    });
  } catch (err) {
    if (takenRace(err)) throw new Error("project_issue_taken", { cause: err });
    throw err;
  }
  await blocksChanged(db, before, input.workItemId);
  return { projectId: stage.projectId, stageId: stage.id, workItemId: input.workItemId };
}

/**
 * detach_issue on a project's stage: the project's issue is cleared when it is that one; a link the stage's work
 * still has to it (a pending one, or one kept because another project held the issue) is detached too. Returns
 * whether anything changed.
 */
export async function detachProjectIssue(
  db: PrismaClient,
  input: { stage: StageRow; workItemId: string; who: WorkWho },
): Promise<boolean> {
  const principalId = workViewer(input.who).principalId;
  const { stage } = input;
  const changed = await db.$transaction(async (tx) => {
    const cleared = await tx.project.updateMany({
      where: { id: stage.projectId, workItemId: input.workItemId },
      data: { workItemId: null },
    });
    const links = await tx.workIssueLink.updateMany({
      where: { ...linkWhere(stage), workItemId: input.workItemId, detachedAt: null },
      data: { detachedAt: new Date(), pending: false, createdById: principalId },
    });
    return cleared.count + links.count > 0;
  });
  if (changed) await requestBlockWrite(db, input.workItemId);
  return changed;
}

/** The documents blocks of the issue the project left and the one it took. */
async function blocksChanged(db: PrismaClient, before: string | null, after: string | null): Promise<void> {
  if (before === after) return;
  if (before) await requestBlockWrite(db, before);
  if (after) await requestBlockWrite(db, after);
}

/** The stage the work target is, if it is one: a set, or a document in no set. */
export async function stageOfWork(
  db: PrismaClient,
  target: { setId: string } | { documentId: string },
): Promise<StageRow | null> {
  if ("setId" in target) return findStage(db, target);
  // A document in a set keeps its own links (a story and its child ticket): only a document in no set is a stage.
  const doc = await db.document.findUnique({ where: { id: target.documentId }, select: { setId: true } });
  if (!doc || doc.setId) return null;
  return db.stage.findUnique({ where: { currentDocumentId: target.documentId }, select: STAGE_SELECT });
}
