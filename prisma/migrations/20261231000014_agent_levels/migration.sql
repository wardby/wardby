-- Agent levels and gate tiers (#721, design §11). Additive only: new nullable columns and new tables.

-- A router's loop rules, each set only by its owner (versioned in "LoopRulesVersion").
ALTER TABLE "Agent" ADD COLUMN "levelRules" JSONB,
ADD COLUMN "gateKinds" JSONB,
ADD COLUMN "spotCheckRates" JSONB;

-- A gate set's kind and tier (null tier: people only).
ALTER TABLE "DocumentSet" ADD COLUMN "gateKind" TEXT,
ADD COLUMN "gateTier" INTEGER;

-- What an agent_accepted event was decided on: numbers and ids only.
ALTER TABLE "DocumentReviewEvent" ADD COLUMN "evidence" JSONB;

-- An agent's call on a gate document version; one per agent per version.
CREATE TABLE "GateRecommendation" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "agentId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "routerAgentId" TEXT NOT NULL,
    "gateKind" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "GateRecommendation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "GateRecommendation_documentId_versionNumber_agentId_key" ON "GateRecommendation"("documentId", "versionNumber", "agentId");
CREATE INDEX "GateRecommendation_agentId_routerAgentId_gateKind_createdAt_idx" ON "GateRecommendation"("agentId", "routerAgentId", "gateKind", "createdAt");
CREATE INDEX "GateRecommendation_routerAgentId_idx" ON "GateRecommendation"("routerAgentId");
ALTER TABLE "GateRecommendation" ADD CONSTRAINT "GateRecommendation_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Append-only history of a router's loop rules.
CREATE TABLE "LoopRulesVersion" (
    "id" TEXT NOT NULL,
    "routerAgentId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "levelRules" JSONB,
    "gateKinds" JSONB,
    "spotCheckRates" JSONB,
    "via" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LoopRulesVersion_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LoopRulesVersion_routerAgentId_number_key" ON "LoopRulesVersion"("routerAgentId", "number");
ALTER TABLE "LoopRulesVersion" ADD CONSTRAINT "LoopRulesVersion_routerAgentId_fkey" FOREIGN KEY ("routerAgentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A spot check of one agent acceptance, assigned to the router's owner.
CREATE TABLE "SpotCheck" (
    "id" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "routerAgentId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "tier" INTEGER NOT NULL,
    "assigneeId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),
    "doneById" TEXT,
    "agreed" BOOLEAN,
    CONSTRAINT "SpotCheck_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SpotCheck_eventId_key" ON "SpotCheck"("eventId");
CREATE INDEX "SpotCheck_assigneeId_doneAt_idx" ON "SpotCheck"("assigneeId", "doneAt");
CREATE INDEX "SpotCheck_documentId_idx" ON "SpotCheck"("documentId");
ALTER TABLE "SpotCheck" ADD CONSTRAINT "SpotCheck_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "DocumentReviewEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpotCheck" ADD CONSTRAINT "SpotCheck_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;
