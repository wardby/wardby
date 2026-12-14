/**
 * The document a project-level event is recorded on (docs/states.md "Project rules", "How a router finishes"): the
 * newest stage's current document (an options stage's overview), else its set's newest live top-level document, as
 * states/load.ts counts it. Null when the project's stages have no document. Ids only.
 */
import type { Prisma, PrismaClient } from "#prisma";

type Db = Pick<PrismaClient | Prisma.TransactionClient, "stage">;

export async function stageDocumentId(
  db: Db,
  where: { projectId: string } | { stageId: string },
): Promise<string | null> {
  const stage = await db.stage.findFirst({
    where: "stageId" in where ? { id: where.stageId } : { projectId: where.projectId, setId: { not: null } },
    orderBy: { position: "desc" },
    select: {
      currentDocumentId: true,
      set: {
        select: {
          documents: {
            where: { partOfId: null, reviewState: { not: "archived" } },
            orderBy: { createdAt: "desc" },
            take: 1,
            select: { id: true },
          },
        },
      },
    },
  });
  return stage?.currentDocumentId ?? stage?.set?.documents[0]?.id ?? null;
}
