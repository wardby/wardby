/**
 * Which issue counts for a piece of work (spec section 9): a project's stage (its set, or a document in no set) is on
 * its project's issue; a loose set or document on its own live link. A `pending` link (a set that joined a project
 * with a different issue) does not count until the project's owner confirms it. Ids only; nothing here logs.
 */
import type { PrismaClient } from "#prisma";

/**
 * A link that counts as the work's issue: live and not waiting on the project owner (`pending`: a set that joined a
 * project with a different issue, which the project's issue overrides until the owner confirms).
 */
export const COUNTED_LINK = { detachedAt: null, pending: false } as const;

/**
 * Spec section 9: work that is a project's stage (its set, or a document in no set) is on its project's issue. The
 * project's issue of each given set and document, for those whose project has one.
 */
export async function projectIssuesOf(
  db: Pick<PrismaClient, "stage">,
  work: { setIds?: readonly string[]; documentIds?: readonly string[] },
): Promise<{ bySet: Map<string, string>; byDocument: Map<string, string> }> {
  const bySet = new Map<string, string>();
  const byDocument = new Map<string, string>();
  const setIds = [...new Set(work.setIds ?? [])];
  const documentIds = [...new Set(work.documentIds ?? [])];
  if (setIds.length === 0 && documentIds.length === 0) return { bySet, byDocument };
  const stages = await db.stage.findMany({
    where: {
      project: { workItemId: { not: null } },
      OR: [
        ...(setIds.length ? [{ setId: { in: setIds } }] : []),
        ...(documentIds.length ? [{ currentDocumentId: { in: documentIds } }] : []),
      ],
    },
    select: { setId: true, currentDocumentId: true, project: { select: { workItemId: true } } },
  });
  for (const st of stages) {
    const id = st.project.workItemId;
    if (!id) continue;
    if (st.setId) bySet.set(st.setId, id);
    else if (st.currentDocumentId) byDocument.set(st.currentDocumentId, id);
  }
  return { bySet, byDocument };
}
