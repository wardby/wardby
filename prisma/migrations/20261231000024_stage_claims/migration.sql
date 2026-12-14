-- A stage of a project starts once: the run starting a stage list entry holds a claim on it until the stage exists.
CREATE TABLE "StageClaim" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "labelKey" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StageClaim_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StageClaim_projectId_labelKey_key" ON "StageClaim"("projectId", "labelKey");
CREATE INDEX "StageClaim_runId_idx" ON "StageClaim"("runId");

ALTER TABLE "StageClaim" ADD CONSTRAINT "StageClaim_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
