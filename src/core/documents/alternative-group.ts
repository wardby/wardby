/**
 * A native set's group of alternatives (option-family.ts optionGroup), shared by the review router hook and the
 * Review tab's routing view (#721), so what the page promises and what the hook routes cannot drift.
 */
import type { PrismaClient } from "#prisma";
import { optionGroup } from "./option-family.js";
import { isReviewState, superState } from "./review-state.js";

/** The documents of the set's group of alternatives that `option` belongs to. */
export async function groupMembers(db: PrismaClient, setId: string, option: string): Promise<string[]> {
  const group = optionGroup(option);
  const rows = await db.document.findMany({
    where: { setId, option: { not: null } },
    select: { id: true, option: true },
  });
  return rows.filter((r) => optionGroup(r.option!) === group).map((r) => r.id);
}

/**
 * Whether a member of the group (other than `exceptId`) is still Working or Waiting. A group is finished as one: a
 * finish routes only when this is false, so the router hears once, with the whole group.
 */
export async function groupStillOpen(
  db: PrismaClient,
  input: {
    setId: string;
    option: string;
    exceptId?: string;
    /** The group's members when the caller has them already (groupMembers): not looked up again. */
    members?: readonly string[];
  },
): Promise<boolean> {
  const all = input.members ?? (await groupMembers(db, input.setId, input.option));
  const members = all.filter((id) => id !== input.exceptId);
  if (members.length === 0) return false;
  const states = await db.document.findMany({ where: { id: { in: members } }, select: { reviewState: true } });
  return states.some((r) => {
    if (!isReviewState(r.reviewState)) return false;
    const sup = superState(r.reviewState);
    return sup === "working" || sup === "waiting";
  });
}

/**
 * The review event whose routing job carried this alternative's newest finish: its own finish when that completed
 * the group, or the later finish of another member that did (the hook routes a group's finishes once, on the finish
 * that completes it). Null while no such job exists, or for a document that is not finished.
 */
export async function groupFinishJobEventId(
  db: PrismaClient,
  input: {
    documentId: string;
    setId: string;
    option: string;
    /** The group's members when the caller has them already (groupMembers): not looked up again. */
    members?: readonly string[];
    /** Review events the caller already knows have a routing job: its own finish among them answers at once. */
    jobEventIds?: ReadonlySet<string>;
  },
): Promise<string | null> {
  const finish = await db.documentReviewEvent.findFirst({
    where: { documentId: input.documentId, kind: "finished" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, createdAt: true },
  });
  if (!finish) return null;
  if (input.jobEventIds?.has(finish.id)) return finish.id;
  const members = input.members ?? (await groupMembers(db, input.setId, input.option));
  // Every member's finish at or after this one, with no cap: a cap could leave out the finish that carries the job.
  // A member finishes again only after a new version reopens it, so these stay few.
  const later = await db.documentReviewEvent.findMany({
    where: { documentId: { in: [...members] }, kind: "finished", createdAt: { gte: finish.createdAt } },
    select: { id: true },
  });
  if (later.length === 0) return null;
  const job = await db.reviewJob.findFirst({
    where: { reviewEventId: { in: later.map((e) => e.id) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { reviewEventId: true },
  });
  return job?.reviewEventId ?? null;
}
