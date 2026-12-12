-- A review action made while its project was parked, done or ended (spec section 5) routes nothing; it is kept as a
-- held ReviewJob and routed, as it was, when the project is open again. Ids only: no document text.
ALTER TABLE "ReviewJob" ADD COLUMN "heldProjectId" TEXT;
ALTER TABLE "ReviewJob" ADD COLUMN "heldAction" JSONB;

CREATE INDEX "ReviewJob_heldProjectId_idx" ON "ReviewJob"("heldProjectId");
