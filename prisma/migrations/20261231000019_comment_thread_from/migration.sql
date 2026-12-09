-- A document's Comments panel lists the open comments on its inputs (#721): a person may send one to this document's
-- agent, which starts a new thread here. fromThreadId links that new thread to the input thread it came from, so the
-- input thread counts as brought in and leaves the list. Additive only: one nullable column, its foreign key (a
-- deleted source thread leaves the link empty) and an index for the "already brought in" lookup.
ALTER TABLE "CommentThread" ADD COLUMN "fromThreadId" TEXT;

ALTER TABLE "CommentThread" ADD CONSTRAINT "CommentThread_fromThreadId_fkey" FOREIGN KEY ("fromThreadId") REFERENCES "CommentThread"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "CommentThread_fromThreadId_idx" ON "CommentThread"("fromThreadId");
