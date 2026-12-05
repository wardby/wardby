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
  input: { setId: string; option: string; exceptId?: string },
): Promise<boolean> {
  const members = (await groupMembers(db, input.setId, input.option)).filter((id) => id !== input.exceptId);
  if (members.length === 0) return false;
  const states = await db.document.findMany({ where: { id: { in: members } }, select: { reviewState: true } });
  return states.some((r) => {
    if (!isReviewState(r.reviewState)) return false;
    const sup = superState(r.reviewState);
    return sup === "working" || sup === "waiting";
  });
}
