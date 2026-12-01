-- Work index and issue documents block (work index spec).
CREATE TABLE "WorkIssueLink" (
  "id" TEXT NOT NULL,
  "workItemId" TEXT NOT NULL,
  "setId" TEXT,
  "documentId" TEXT,
  "source" TEXT NOT NULL,
  "createdByRunId" TEXT,
  "createdById" TEXT,
  "detachedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WorkIssueLink_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkIssueLink_one_target" CHECK (("setId" IS NULL) <> ("documentId" IS NULL))
);
CREATE UNIQUE INDEX "WorkIssueLink_workItemId_setId_key" ON "WorkIssueLink"("workItemId", "setId");
CREATE UNIQUE INDEX "WorkIssueLink_workItemId_documentId_key" ON "WorkIssueLink"("workItemId", "documentId");
CREATE INDEX "WorkIssueLink_setId_idx" ON "WorkIssueLink"("setId");
CREATE INDEX "WorkIssueLink_documentId_idx" ON "WorkIssueLink"("documentId");
ALTER TABLE "WorkIssueLink" ADD CONSTRAINT "WorkIssueLink_workItemId_fkey" FOREIGN KEY ("workItemId") REFERENCES "WorkItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkIssueLink" ADD CONSTRAINT "WorkIssueLink_setId_fkey" FOREIGN KEY ("setId") REFERENCES "DocumentSet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "WorkIssueLink" ADD CONSTRAINT "WorkIssueLink_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "DocumentVisit" (
  "principalId" TEXT NOT NULL,
  "documentId" TEXT NOT NULL,
  "visitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DocumentVisit_pkey" PRIMARY KEY ("principalId", "documentId")
);
CREATE INDEX "DocumentVisit_principalId_visitedAt_idx" ON "DocumentVisit"("principalId", "visitedAt");
ALTER TABLE "DocumentVisit" ADD CONSTRAINT "DocumentVisit_principalId_fkey" FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DocumentVisit" ADD CONSTRAINT "DocumentVisit_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "IssueDocumentsBlock" (
  "workItemId" TEXT NOT NULL,
  "agentId" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'body',
  "commentId" TEXT,
  "lastHash" TEXT,
  "lastWrittenAt" TIMESTAMP(3),
  "pendingSince" TIMESTAMP(3),
  "nextAttemptAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "claimedUntil" TIMESTAMP(3),
  "blockRemovedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "IssueDocumentsBlock_pkey" PRIMARY KEY ("workItemId")
);
CREATE INDEX "IssueDocumentsBlock_nextAttemptAt_idx" ON "IssueDocumentsBlock"("nextAttemptAt");
CREATE INDEX "IssueDocumentsBlock_agentId_idx" ON "IssueDocumentsBlock"("agentId");
ALTER TABLE "IssueDocumentsBlock" ADD CONSTRAINT "IssueDocumentsBlock_workItemId_fkey" FOREIGN KEY ("workItemId") REFERENCES "WorkItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IssueDocumentsBlock" ADD CONSTRAINT "IssueDocumentsBlock_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AgentIssueProject" ADD COLUMN "issueDocumentsBlock" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AgentRepository" ADD COLUMN "issueDocumentsBlock" BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX "DocumentReviewer_principalId_idx" ON "DocumentReviewer"("principalId");
