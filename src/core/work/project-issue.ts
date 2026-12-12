/**
 * Which issue counts for a piece of work (spec section 9): a project's stage (its set) is on its project's issue; a loose set or document on its own live link. A `pending` link (a set that joined a project
 * with a different issue) does not count until the project's owner confirms it. Ids only; nothing here logs.
 */
import type { PrismaClient } from "#prisma";

/**
 * A link that counts as the work's issue: live and not waiting on the project owner (`pending`: a set that joined a
 * project with a different issue, which the project's issue overrides until the owner confirms).
 */
export const COUNTED_LINK = { detachedAt: null, pending: false } as const;

/**
 * Spec section 9: work that is a project's stage is on its project's issue. Every stage with documents has a set
 * (projects/create.ts), so a document is on a project's issue only through its set. The project's issue of each
 * given set, by set id, for those whose project has one.
 */
export async function projectIssuesOf(
  db: Pick<PrismaClient, "stage">,
  setIds: readonly string[],
): Promise<Map<string, string>> {
  const bySet = new Map<string, string>();
  const ids = [...new Set(setIds)];
  if (ids.length === 0) return bySet;
  const stages = await db.stage.findMany({
    where: { project: { workItemId: { not: null } }, setId: { in: ids } },
    select: { setId: true, project: { select: { workItemId: true } } },
  });
  for (const st of stages) {
    if (st.setId && st.project.workItemId) bySet.set(st.setId, st.project.workItemId);
  }
  return bySet;
}
