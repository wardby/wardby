-- A verdict's note may be added after the verdict's router started (#721): the document written from it never saw
-- the note. noteAt records when a reviewer's note was last set (NULL when there is none; rows from before this stay
-- NULL and count as given with the verdict). A person may then send such a late note to a document written from
-- the input: the new thread there records which reviewer's note it carries (fromReviewerId) and that note's time
-- (fromNoteAt), so the note leaves the list until it is edited again. Additive only: three nullable columns, a foreign
-- key (a removed reviewer leaves the link empty), an index for that lookup, and a unique index so the same note is
-- brought into a document once (NULLs are distinct: other threads are unaffected).
ALTER TABLE "DocumentReviewer" ADD COLUMN "noteAt" TIMESTAMP(3);

ALTER TABLE "CommentThread" ADD COLUMN "fromReviewerId" TEXT;
ALTER TABLE "CommentThread" ADD COLUMN "fromNoteAt" TIMESTAMP(3);

ALTER TABLE "CommentThread" ADD CONSTRAINT "CommentThread_fromReviewerId_fkey" FOREIGN KEY ("fromReviewerId") REFERENCES "DocumentReviewer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "CommentThread_fromReviewerId_idx" ON "CommentThread"("fromReviewerId");

CREATE UNIQUE INDEX "CommentThread_documentId_fromReviewerId_fromNoteAt_key" ON "CommentThread"("documentId", "fromReviewerId", "fromNoteAt");
