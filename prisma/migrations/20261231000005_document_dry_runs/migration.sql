-- Checked dry runs of a publish, kept for 30 minutes so a caller can publish one by
-- id without resending it. Holds the prepared (sanitised, redacted) content only.
CREATE TABLE "DocumentDryRun" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "baseNumber" INTEGER NOT NULL,
    "principalId" TEXT NOT NULL,
    "agentId" TEXT,
    "format" TEXT NOT NULL,
    "markdown" TEXT,
    "files" JSONB,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DocumentDryRun_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "DocumentDryRun_documentId_idx" ON "DocumentDryRun"("documentId");
CREATE INDEX "DocumentDryRun_expiresAt_idx" ON "DocumentDryRun"("expiresAt");

ALTER TABLE "DocumentDryRun" ADD CONSTRAINT "DocumentDryRun_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
