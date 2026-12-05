-- Pinned documents (#721, design §12). Additive only: one new table.
CREATE TABLE "DocumentPin" (
    "id" TEXT NOT NULL,
    "workItemId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "pinnedByPrincipalId" TEXT,
    "pinnedByRunId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DocumentPin_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "DocumentPin_workItemId_documentId_key" ON "DocumentPin"("workItemId", "documentId");
CREATE INDEX "DocumentPin_documentId_idx" ON "DocumentPin"("documentId");
ALTER TABLE "DocumentPin" ADD CONSTRAINT "DocumentPin_workItemId_fkey" FOREIGN KEY ("workItemId") REFERENCES "WorkItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DocumentPin" ADD CONSTRAINT "DocumentPin_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
