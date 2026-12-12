/**
 * An option's overview (spec section 2: `Document.partOfId`, "an option points to its overview"). An options stage
 * counts only its overview; its options are read and compared, and one is chosen (review.ts chooseOption).
 *
 * The overview must be a document of the same set, not itself an option, and not archived; anything else is
 * document_part_of_invalid, the same answer for a document that does not exist, so the code says nothing about a
 * document the caller cannot reach. Ids and codes only.
 */
import type { Prisma, PrismaClient } from "#prisma";

type Db = PrismaClient | Prisma.TransactionClient;

export const PART_OF_INVALID = "document_part_of_invalid";

/** Throws document_part_of_invalid unless `overviewId` can be the overview of an option in set `setId`. */
export async function checkPartOf(db: Db, input: { overviewId: string; setId: string | null }): Promise<void> {
  if (!input.setId) throw new Error(PART_OF_INVALID);
  const overview = await db.document.findUnique({
    where: { id: input.overviewId },
    select: { setId: true, partOfId: true, reviewState: true },
  });
  if (
    !overview ||
    overview.setId !== input.setId ||
    overview.partOfId !== null ||
    overview.reviewState === "archived"
  ) {
    throw new Error(PART_OF_INVALID);
  }
}

/**
 * Makes an existing document an option of `overviewId`, checked in one transaction against the document's set as it
 * is now (create_document joins its set first, then points at the overview). Throws document_part_of_invalid.
 */
export async function setPartOf(db: PrismaClient, input: { documentId: string; overviewId: string }): Promise<void> {
  if (input.documentId === input.overviewId) throw new Error(PART_OF_INVALID);
  await db.$transaction(async (tx) => {
    // The overview's row is locked so it cannot be archived or made an option between the check and the write.
    await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" = ${input.overviewId} FOR UPDATE`;
    const doc = await tx.document.findUnique({ where: { id: input.documentId }, select: { setId: true } });
    if (!doc) throw new Error(PART_OF_INVALID);
    await checkPartOf(tx, { overviewId: input.overviewId, setId: doc.setId });
    // A document that is itself some option's overview cannot become an option.
    if ((await tx.document.count({ where: { partOfId: input.documentId } })) > 0) throw new Error(PART_OF_INVALID);
    await tx.document.update({ where: { id: input.documentId }, data: { partOfId: input.overviewId } });
  });
}
