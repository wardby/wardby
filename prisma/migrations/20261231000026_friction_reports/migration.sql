-- Friction reports (#840): where an agent working for a wardby user got stuck, and how it was triaged.
CREATE TABLE "FrictionReport" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'agent',
    "reporterId" TEXT NOT NULL,
    "clientId" TEXT,
    "clientModel" TEXT,
    "summary" TEXT NOT NULL,
    "labels" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "struggle" TEXT NOT NULL,
    "attempts" JSONB NOT NULL DEFAULT '[]',
    "outcome" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "suggestion" TEXT,
    "toolName" TEXT,
    "errorCode" TEXT,
    "runId" TEXT,
    "agentId" TEXT,
    "documentId" TEXT,
    "helpArticleIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" TEXT NOT NULL DEFAULT 'new',
    "triageNote" TEXT,
    "issueUrl" TEXT,
    "triagedById" TEXT,
    "triagedAt" TIMESTAMP(3),

    CONSTRAINT "FrictionReport_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FrictionReport_status_createdAt_idx" ON "FrictionReport"("status", "createdAt");
CREATE INDEX "FrictionReport_reporterId_createdAt_idx" ON "FrictionReport"("reporterId", "createdAt");
CREATE INDEX "FrictionReport_labels_idx" ON "FrictionReport" USING GIN ("labels");
