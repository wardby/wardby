-- An input's thread is brought into a document at most once (#721): two sends of the same input thread at the same
-- moment must not both start a thread for it. Additive only: one unique index. NULLs are distinct in Postgres, so
-- threads that were not brought in (fromThreadId NULL) are unaffected. The plain fromThreadId index stays: it serves
-- the foreign key's ON DELETE SET NULL lookup by fromThreadId alone.
CREATE UNIQUE INDEX "CommentThread_documentId_fromThreadId_key" ON "CommentThread"("documentId", "fromThreadId");
