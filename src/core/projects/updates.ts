/**
 * The Update marker (spec section 5): an earlier stage changed after a later one started, so the later stages may be
 * working from something that is no longer so. Set after a review action commits (documents/review-hooks.ts) when a
 * document of a stage that has later stages leaves approved (a change of mind, a reopen) or gets a new version (a
 * revision of the brief); each later stage records which stage changed and when. Its owner clears it with Not needed
 * (`dismissStageUpdate`); a stage that has closed (moved on, done, ended) shows no marker (states/model.ts).
 *
 * Output: ids only. Nothing here logs, and no document text, note or title is read.
 */
import type { PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { loadSetStages, updateApplied } from "../states/load.js";
import type { WorkWho } from "../work/loader.js";
import { requireProjectOwner } from "./issue.js";
import { notifyProjectChange, notifyProjectOfSet } from "./events.js";

type Db = Pick<PrismaClient, "documentReviewEvent" | "document" | "stage" | "project" | "$executeRaw">;

/** Whether a review event changed what its stage hands on: it left approved, or a new version was written. */
const changesWork = (e: { kind: string; fromState: string; toState: string }) =>
  e.kind === "revised" || (e.fromState === "approved" && e.toState !== "approved" && e.kind !== "archived");

/**
 * Marks every later stage of each changed document's stage with the Update marker. Returns how many stages were
 * marked. Documents in no set, or whose set is no stage, mark nothing.
 */
export async function markLaterStages(db: Db, eventIds: readonly string[], now: Date = new Date()): Promise<number> {
  if (eventIds.length === 0) return 0;
  const events = await db.documentReviewEvent.findMany({
    where: { id: { in: [...eventIds] } },
    select: { documentId: true, kind: true, fromState: true, toState: true },
  });
  const changed = [...new Set(events.filter(changesWork).map((e) => e.documentId))];
  if (changed.length === 0) return 0;
  const docs = await db.document.findMany({ where: { id: { in: changed } }, select: { setId: true } });
  const setIds = [...new Set(docs.flatMap((d) => (d.setId ? [d.setId] : [])))];
  if (setIds.length === 0) return 0;
  const stages = await db.stage.findMany({
    where: { setId: { in: setIds } },
    select: { id: true, projectId: true, position: true },
  });
  let marked = 0;
  const projects = new Set<string>();
  for (const s of stages) {
    const later = await db.stage.updateMany({
      where: { projectId: s.projectId, position: { gt: s.position } },
      data: { updateFromStageId: s.id, updateAt: now },
    });
    marked += later.count;
    if (later.count > 0) projects.add(s.projectId);
  }
  // Pages showing the project hear the marker (events.ts).
  for (const id of projects) await notifyProjectChange(db, id);
  return marked;
}

const log = logger.child({ component: "project-updates" });

/**
 * The update is done (docs/states.md "The Update marker, step by step", step 4): a stage whose agent, started on the
 * update after the earlier stage's new version was approved, finished successfully, having written a version since,
 * loses its marker (states/load.ts updateApplied). A marker set
 * again since it was read (a newer change) is kept. Run by the scheduler leader's sweep next to finishIdleProjects.
 * Returns the cleared stage ids. Never throws; logs ids and error names only.
 */
export async function clearAppliedUpdates(
  db: PrismaClient,
  options: { projectIds?: readonly string[] } = {},
): Promise<string[]> {
  if (options.projectIds && options.projectIds.length === 0) return [];
  const cleared: string[] = [];
  try {
    const marked = await db.stage.findMany({
      where: {
        updateFromStageId: { not: null },
        setId: { not: null },
        outcome: null,
        project: { state: "open" },
        ...(options.projectIds ? { projectId: { in: [...options.projectIds] } } : {}),
      },
      select: { id: true, setId: true, updateAt: true },
    });
    const loaded = await loadSetStages(
      db,
      marked.flatMap((s) => (s.setId ? [s.setId] : [])),
    );
    for (const s of marked) {
      const facts = s.setId ? loaded.get(s.setId)?.facts : undefined;
      if (!facts || !(await updateApplied(db, facts))) continue;
      const result = await db.stage.updateMany({
        where: { id: s.id, updateAt: s.updateAt },
        data: { updateFromStageId: null, updateAt: null },
      });
      if (result.count > 0) {
        cleared.push(s.id);
        await notifyProjectOfSet(db, s.setId);
      }
    }
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "applied updates not cleared");
  }
  return cleared;
}

/**
 * Not needed: the stage's owner clears its Update marker. Only the project's owner (project_owner_only, or
 * work_not_found to anyone who cannot read the stage); project_action_invalid when the stage has no marker.
 */
export async function dismissStageUpdate(
  db: PrismaClient,
  input: { stageId: string; who: WorkWho },
): Promise<{ stageId: string; projectId: string }> {
  const stage = await requireProjectOwner(db, { stageId: input.stageId }, input.who);
  const cleared = await db.stage.updateMany({
    where: { id: stage.id, updateFromStageId: { not: null } },
    data: { updateFromStageId: null, updateAt: null },
  });
  if (cleared.count === 0) throw new Error("project_action_invalid");
  await notifyProjectChange(db, stage.projectId);
  return { stageId: stage.id, projectId: stage.projectId };
}
