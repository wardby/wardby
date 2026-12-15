/**
 * Parent and child projects (spec section 6).
 *
 * - A project's parent is found when it gets its issue (on creation with an issue, when a joining set's issue moves
 *   up, on a switch and on attach: `assignParentFromIssue`, inside the transaction that gave it the issue): first the
 *   issue's `created_ticket` link, whose set or document belongs to a project (the stage's, else the project of the
 *   run that made it); else the tracker's parent issue (`WorkItem.parentKey`, any tracker), when a project holds it.
 *   Never the project itself, never a project below it (a cycle), and never over a parent already set.
 * - The owner sets or clears it by hand (`setProjectParent`, update_project's `parent`): a project they own, refused
 *   project_parent_cycle (itself or one below it) or project_parent_not_found (no such project, or not theirs).
 * - A router stage list's `children` entry becomes a stage with no set (`addChildrenStageIfNext`) when it is the entry
 *   right after the project's last stored stage, that stage is approved (or moved on with nothing after it), and the
 *   project has a child project; a non-optional entry is added when reached even with none. The stage before it
 *   records it as its next stage and moves on, as a set the router makes does (create.ts addStageForRunSet). It counts
 *   the project's child projects, done or ended (states/model.ts).
 *
 * Output: ids and fixed codes only; nothing here reads document text or logs.
 */
import { randomUUID } from "node:crypto";
import type { Prisma, PrismaClient } from "#prisma";
import { actsForOwner } from "../grants.js";
import { liveAgentWhere } from "../live-agent.js";
import { loadSetStages } from "../states/load.js";
import { stageView, type StageState } from "../states/model.js";
import { workViewer, type WorkWho } from "../work/loader.js";
import { owningProjectOfWork } from "./create.js";
import { requireProjectOwnerById } from "./issue.js";
import { entryIndex, storedStageList } from "./stage-list.js";
import { projectStageLines } from "./stage-brief.js";
import { ROUTER_TASK_INSTRUCTION, stageListText } from "../review-routing/task.js";
import { logger } from "../logger.js";
import { notifyProjectChange } from "./events.js";

const parentLog = logger.child({ module: "projects" });

type Tx = Prisma.TransactionClient;
type Db = PrismaClient | Tx;

const MAX_DEPTH = 32;

/** Whether `parentId` may be `projectId`'s parent: not itself, and not a project below it (walking up from it). */
async function canBeParent(db: Db, projectId: string, parentId: string): Promise<boolean> {
  let id: string | null = parentId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    if (id === projectId) return false;
    const row: { parentProjectId: string | null } | null = await db.project.findUnique({
      where: { id },
      select: { parentProjectId: true },
    });
    id = row?.parentProjectId ?? null;
  }
  // A chain deeper than MAX_DEPTH is refused rather than walked further.
  return id === null;
}

/**
 * Parent assignments run one at a time (a transaction-scoped advisory lock), so two assignments in opposite
 * directions cannot both pass the cycle check.
 */
async function lockParents(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('wardby:project-parent'))`;
}

/**
 * The project the issue names as `projectId`'s parent: the project of the work whose `created_ticket` link is on the
 * issue (oldest first), else the project holding the tracker's parent issue. Null when neither gives one that may be
 * its parent.
 */
export async function parentFromIssue(db: Db, projectId: string, workItemId: string): Promise<string | null> {
  // Only a project with the same owner: a parent decides when its children stage completes and gets a stage added,
  // so another owner's project is never made one automatically (the hand-set path checks the same).
  const child = await db.project.findUnique({ where: { id: projectId }, select: { ownerId: true } });
  if (!child) return null;
  const sameOwner = async (id: string) =>
    (await db.project.findUnique({ where: { id }, select: { ownerId: true } }))?.ownerId === child.ownerId;
  const links = await db.workIssueLink.findMany({
    where: { workItemId, source: "created_ticket", detachedAt: null },
    orderBy: { createdAt: "asc" },
    select: { setId: true, documentId: true },
  });
  for (const link of links) {
    const owner = await owningProjectOfWork(db, { setId: link.setId, documentId: link.documentId });
    if (owner && (await sameOwner(owner)) && (await canBeParent(db, projectId, owner))) return owner;
  }
  const item = await db.workItem.findUnique({ where: { id: workItemId }, select: { provider: true, parentKey: true } });
  if (!item?.parentKey) return null;
  const parent = await db.workItem.findUnique({
    where: { provider_key: { provider: item.provider, key: item.parentKey } },
    select: { project: { select: { id: true } } },
  });
  const id = parent?.project?.id ?? null;
  return id && (await sameOwner(id)) && (await canBeParent(db, projectId, id)) ? id : null;
}

/**
 * The project just got its issue: its parent is set from the issue when it has none (never changed once set, except
 * by hand), and the parent's children stage is added when it is now due. Inside the caller's transaction. Returns
 * the parent it set, or null.
 */
export async function assignParentFromIssue(tx: Tx, projectId: string): Promise<string | null> {
  const project = await tx.project.findUnique({
    where: { id: projectId },
    select: { parentProjectId: true, workItemId: true },
  });
  if (!project || project.parentProjectId || !project.workItemId) return null;
  await lockParents(tx);
  const parentId = await parentFromIssue(tx, projectId, project.workItemId);
  if (!parentId) return null;
  const set = await tx.project.updateMany({
    where: { id: projectId, parentProjectId: null },
    data: { parentProjectId: parentId },
  });
  if (set.count === 0) return null;
  await addChildrenStageIfNext(tx, parentId);
  return parentId;
}

/**
 * update_project's `parent`: the owner sets the project's parent to another project with the same owner, or clears it
 * (null).
 * work_not_found / project_owner_only for the project itself (requireProjectOwnerById); project_parent_not_found when
 * the parent does not exist, the caller does not own it, or it has another owner than the project (one code, so
 * whether someone else's project exists is not told); project_parent_cycle for the project itself or one below it.
 */
export async function setProjectParent(
  db: PrismaClient,
  input: { projectId: string; parent: string | null; who: WorkWho },
): Promise<{ projectId: string; parentProjectId: string | null }> {
  const project = await requireProjectOwnerById(db, input.projectId, input.who);
  // The parent it leaves (if any) stops counting it: its pages hear the change too (events.ts).
  const before = await db.project.findUnique({ where: { id: project.id }, select: { parentProjectId: true } });
  if (input.parent === null) {
    await db.project.update({ where: { id: project.id }, data: { parentProjectId: null } });
    await notifyProjectChange(db, project.id);
    await notifyProjectChange(db, before?.parentProjectId);
    return { projectId: project.id, parentProjectId: null };
  }
  const parentId = input.parent;
  const viewer = workViewer(input.who);
  await db.$transaction(async (tx) => {
    await lockParents(tx);
    const parent = await tx.project.findUnique({ where: { id: parentId }, select: { ownerId: true } });
    // Same owner as the child, like a parent found from an issue: a parent's page counts its children's states for
    // everyone who sees it, so a Team's project the caller acts for is not enough when the child is someone else's.
    if (!parent || !actsForOwner(viewer.actsFor, parent.ownerId) || parent.ownerId !== project.ownerId) {
      throw new Error("project_parent_not_found");
    }
    if (!(await canBeParent(tx, project.id, parentId))) throw new Error("project_parent_cycle");
    await tx.project.update({ where: { id: project.id }, data: { parentProjectId: parentId } });
    await addChildrenStageIfNext(tx, parentId);
  });
  await notifyProjectChange(db, project.id);
  if (before?.parentProjectId !== parentId) await notifyProjectChange(db, before?.parentProjectId);
  return { projectId: project.id, parentProjectId: parentId };
}

interface LastStage {
  id: string;
  position: number;
  label: string;
  setId: string | null;
  outcome: string | null;
  nextStageId: string | null;
}

/** The stored stage's state, from its set; null for a stage with none. */
async function storedStageState(db: Db, stage: LastStage): Promise<StageState | null> {
  if (!stage.setId) return null;
  const loaded = (await loadSetStages(db, [stage.setId])).get(stage.setId);
  return loaded ? stageView(loaded.facts).state : null;
}

/**
 * The router stage list's `children` entry becomes the project's next stage (a stage with no set) when it is the
 * entry right after the last stored stage, that stage is approved, and the project has a child project (any number
 * for a non-optional entry). The last stage records it as its next stage and moves on. Only on an open or parked
 * project. Returns the new stage's id, or null when nothing is due. A concurrent caller adding the same stage loses
 * quietly (the insert skips a taken position, so the caller's transaction is never aborted).
 */
export async function addChildrenStageIfNext(db: Db, projectId: string): Promise<string | null> {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { state: true, routerAgentId: true, _count: { select: { children: true } } },
  });
  if (!project || (project.state !== "open" && project.state !== "parked") || !project.routerAgentId) return null;
  const router = await db.agent.findFirst({
    where: liveAgentWhere({ id: project.routerAgentId }),
    select: { stages: true },
  });
  const list = storedStageList(router?.stages);
  if (!list) return null;
  const last: LastStage | null = await db.stage.findFirst({
    where: { projectId },
    orderBy: { position: "desc" },
    select: {
      id: true,
      position: true,
      label: true,
      setId: true,
      outcome: true,
      nextStageId: true,
    },
  });
  if (!last || last.nextStageId !== null || (last.outcome !== null && last.outcome !== "moved_on")) return null;
  const at = entryIndex(list, last.label);
  const entry = at >= 0 ? list[at + 1] : undefined;
  if (!entry || entry.shape !== "children") return null;
  if (entry.optional && project._count.children === 0) return null;
  const state = await storedStageState(db, last);
  if (state !== "approved" && state !== "moved_on") return null;
  const position = last.position + 1;
  const made = await db.stage.createMany({
    data: [{ projectId, position, label: entry.label, shape: "children" }],
    skipDuplicates: true,
  });
  if (made.count === 0) return null;
  const stage = await db.stage.findUniqueOrThrow({
    where: { projectId_position: { projectId, position } },
    select: { id: true },
  });
  await db.stage.updateMany({
    where: { id: last.id, nextStageId: null },
    data: { nextStageId: stage.id, outcome: "moved_on" },
  });
  return stage.id;
}

/**
 * A child project finished (done) or ended (docs/states.md: a children stage is never done by its children; the
 * router decides after each child project finishes). Queues a router job on the parent's work (the set of its newest
 * stage that has one), with the task "Child project <id> is done: 1 of 2 done."; the caller drains the queue
 * (review-routing/hook.ts drainQueuedRouting), which starts one router run at a time and nothing on a project that
 * is not open. Nothing is queued when the child has no parent, the parent is not open, has no router or no open
 * children stage. Ids and counts only. Never throws; logs ids and error names only.
 */
export async function notifyParentRouter(db: PrismaClient, childProjectId: string): Promise<boolean> {
  try {
    const child = await db.project.findUnique({
      where: { id: childProjectId },
      select: { state: true, endKind: true, parentProjectId: true },
    });
    if (!child?.parentProjectId || (child.state !== "done" && child.state !== "ended")) return false;
    const parent = await db.project.findUnique({
      where: { id: child.parentProjectId },
      select: {
        id: true,
        state: true,
        ownerId: true,
        routerAgentId: true,
        stages: { orderBy: { position: "desc" }, select: { shape: true, outcome: true, setId: true } },
        children: { select: { state: true } },
      },
    });
    if (!parent || parent.state !== "open" || !parent.routerAgentId) return false;
    if (!parent.stages.some((st) => st.shape === "children" && st.outcome === null)) return false;
    const work = parent.stages.find((st) => st.setId)?.setId;
    if (!work) return false;
    const done = parent.children.filter((c) => c.state === "done" || c.state === "ended").length;
    // Finished by its router, or marked done by its owner: done; stopped: ended.
    const what = child.state === "done" || child.endKind === "marked_done" ? "is done" : "ended";
    const task = [
      `Child project ${childProjectId} ${what}: ${done} of ${parent.children.length} done.`,
      ...stageListText(await projectStageLines(db, parent.id)),
      ROUTER_TASK_INSTRUCTION,
    ].join("\n");
    await db.reviewJob.create({
      data: {
        reviewEventId: `child:${childProjectId}:${randomUUID()}`,
        setId: work,
        routerAgentId: parent.routerAgentId,
        startedById: parent.ownerId,
        outcome: "queued",
        queuedTask: task,
      },
    });
    return true;
  } catch (err) {
    parentLog.warn(
      { projectId: childProjectId, errorName: err instanceof Error ? err.name : typeof err },
      "parent router not asked",
    );
    return false;
  }
}
