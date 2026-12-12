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
import type { WorkWho } from "../work/loader.js";
import { requireProjectOwner } from "./issue.js";

type Db = Pick<PrismaClient, "documentReviewEvent" | "document" | "stage">;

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
  for (const s of stages) {
    const later = await db.stage.updateMany({
      where: { projectId: s.projectId, position: { gt: s.position } },
      data: { updateFromStageId: s.id, updateAt: now },
    });
    marked += later.count;
  }
  return marked;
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
  return { stageId: stage.id, projectId: stage.projectId };
}
