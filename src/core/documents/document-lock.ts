/**
 * The transaction a document's versions and review state are written in: publishVersion and every review action
 * (review.ts). Its first statement locks the documents' rows, so writers of one document run one after
 * another and each reads what the one before it committed (Read Committed: every later statement sees it).
 * Writers of different documents never wait for or abort one another.
 *
 * Not Serializable, on purpose: its predicate locks are taken on whole index pages, and recent documents share
 * them (on small tables, all of them do), so unrelated documents aborted one another until the retries ran out.
 * Every writer of a document's versions, reviewers or review events must therefore go through here: the row
 * lock orders nothing for a transaction that does not take it.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { withSerializableRetry } from "../serializable-retry.js";
import { DOCUMENT_TX_MAX_WAIT_MS, DOCUMENT_TX_TIMEOUT_MS, DOCUMENT_WRITE_ATTEMPTS } from "./limits.js";

export async function inDocumentTx<T>(
  db: Pick<PrismaClient, "$transaction">,
  documentIds: string[],
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const ids = [...new Set(documentIds)];
  // Prisma.join throws on an empty list, and a transaction that locks nothing orders nothing.
  if (ids.length === 0) throw new Error("inDocumentTx needs at least one document id");
  // Retried for a deadlock (with a transaction that also holds other rows).
  return withSerializableRetry(
    () =>
      db.$transaction(
        async (tx) => {
          // In id order, so two choices over the same documents cannot deadlock. NO KEY: a comment or another
          // row that only references the document is not held up.
          await tx.$queryRaw`
            SELECT "id" FROM "Document" WHERE "id" IN (${Prisma.join(ids)})
            ORDER BY "id" FOR NO KEY UPDATE`;
          return fn(tx);
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          // Explicit: the wait for the row lock counts toward the timeout (see limits.ts).
          timeout: DOCUMENT_TX_TIMEOUT_MS,
          maxWait: DOCUMENT_TX_MAX_WAIT_MS,
        },
      ),
    { attempts: DOCUMENT_WRITE_ATTEMPTS },
  );
}
