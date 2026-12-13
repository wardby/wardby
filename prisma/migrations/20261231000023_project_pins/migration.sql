-- Pinned documents on a project (display only): at most ten per project, in pin order. Ids and a redacted note.
CREATE TABLE "ProjectPin" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "pinnedByPrincipalId" TEXT,
    "pinnedByRunId" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProjectPin_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProjectPin_projectId_documentId_key" ON "ProjectPin"("projectId", "documentId");
CREATE INDEX "ProjectPin_documentId_idx" ON "ProjectPin"("documentId");

ALTER TABLE "ProjectPin" ADD CONSTRAINT "ProjectPin_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProjectPin" ADD CONSTRAINT "ProjectPin_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
