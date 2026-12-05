-- AlterTable
ALTER TABLE "Agent" ADD COLUMN "loopLabels" JSONB,
ADD COLUMN "waitingThresholdDays" INTEGER;

-- AlterTable
ALTER TABLE "Document" ADD COLUMN "label" TEXT,
ADD COLUMN "replacedById" TEXT,
ADD COLUMN "statusPage" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "inputVersionsCleared" JSONB,
ADD COLUMN "inputChangeClearedAt" TIMESTAMP(3),
ADD COLUMN "inputChangeClearedById" TEXT;

-- AlterTable
ALTER TABLE "DocumentVersion" ADD COLUMN "inputVersions" JSONB;

-- AlterTable
ALTER TABLE "DocumentReviewEvent" ADD COLUMN "declinedBy" TEXT;

-- AlterTable
ALTER TABLE "DocumentSet" ADD COLUMN "gate" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "workState" TEXT,
ADD COLUMN "workStateById" TEXT,
ADD COLUMN "workStateAt" TIMESTAMP(3),
ADD COLUMN "workStateReason" TEXT,
ADD COLUMN "parkedByIssueId" TEXT;

-- AlterTable
ALTER TABLE "WorkItem" ADD COLUMN "workState" TEXT,
ADD COLUMN "workStateById" TEXT,
ADD COLUMN "workStateAt" TIMESTAMP(3),
ADD COLUMN "workStateReason" TEXT;

-- CreateIndex
CREATE INDEX "Document_replacedById_idx" ON "Document"("replacedById");

-- AddForeignKey
ALTER TABLE "Document" ADD CONSTRAINT "Document_replacedById_fkey" FOREIGN KEY ("replacedById") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
