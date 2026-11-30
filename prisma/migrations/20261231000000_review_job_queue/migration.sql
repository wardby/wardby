-- One router decision at a time per set (#646): a review action that arrives while the set's router run is running
-- waits (queued), and the set's next router run takes every queued action at once (combined).
ALTER TABLE "ReviewJob" ADD COLUMN "queuedTask" TEXT;
ALTER TABLE "ReviewJob" ADD COLUMN "queuedDocumentIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ReviewJob" ADD COLUMN "combinedIntoId" TEXT;
CREATE INDEX "ReviewJob_outcome_idx" ON "ReviewJob"("outcome");
