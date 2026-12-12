-- Projects and stages for the clean state model. A project is one run of a loop, from its router hand-off to its end;
-- a stage is one step of it. A project's state is stored; a stage stores only its shape and pointers, and its state is
-- computed on read. Also: an option's overview (Document.partOfId), a router's optional ordered stage list
-- (Agent.stages) and an issue link waiting for its owner to confirm (WorkIssueLink.pending). Additive only.

ALTER TABLE "Agent" ADD COLUMN "stages" JSONB;

ALTER TABLE "WorkIssueLink" ADD COLUMN "pending" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Document" ADD COLUMN "partOfId" TEXT;
CREATE INDEX "Document_partOfId_idx" ON "Document"("partOfId");
ALTER TABLE "Document" ADD CONSTRAINT "Document_partOfId_fkey"
    FOREIGN KEY ("partOfId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Project" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "routerAgentId" TEXT,
    "triggerKind" TEXT NOT NULL,
    "triggerRef" TEXT,
    "workItemId" TEXT,
    "state" TEXT NOT NULL DEFAULT 'open',
    "parkedUntil" TIMESTAMP(3),
    "parkedById" TEXT,
    "endedById" TEXT,
    "endedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "endKind" TEXT,
    "startStage" TEXT,
    "parentProjectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Project_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Project_state_check" CHECK ("state" IN ('open', 'parked', 'done', 'ended')),
    CONSTRAINT "Project_triggerKind_check" CHECK ("triggerKind" IN ('brief', 'document', 'request')),
    CONSTRAINT "Project_endKind_check" CHECK ("endKind" IS NULL OR "endKind" IN ('stopped', 'marked_done'))
);

CREATE UNIQUE INDEX "Project_workItemId_key" ON "Project"("workItemId");
CREATE INDEX "Project_ownerId_idx" ON "Project"("ownerId");
CREATE INDEX "Project_routerAgentId_idx" ON "Project"("routerAgentId");
CREATE INDEX "Project_parentProjectId_idx" ON "Project"("parentProjectId");

ALTER TABLE "Project" ADD CONSTRAINT "Project_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "Principal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_routerAgentId_fkey"
    FOREIGN KEY ("routerAgentId") REFERENCES "Agent"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_workItemId_fkey"
    FOREIGN KEY ("workItemId") REFERENCES "WorkItem"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Project" ADD CONSTRAINT "Project_parentProjectId_fkey"
    FOREIGN KEY ("parentProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "Stage" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "label" TEXT NOT NULL,
    "shape" TEXT NOT NULL DEFAULT 'single',
    "setId" TEXT,
    "currentDocumentId" TEXT,
    "chosenDocumentId" TEXT,
    "outcome" TEXT,
    "nextStageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Stage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Stage_shape_check" CHECK ("shape" IN ('single', 'options', 'bundle', 'children')),
    CONSTRAINT "Stage_outcome_check" CHECK ("outcome" IS NULL OR "outcome" IN ('moved_on', 'last_done', 'ended'))
);

CREATE UNIQUE INDEX "Stage_setId_key" ON "Stage"("setId");
CREATE UNIQUE INDEX "Stage_currentDocumentId_key" ON "Stage"("currentDocumentId");
CREATE UNIQUE INDEX "Stage_chosenDocumentId_key" ON "Stage"("chosenDocumentId");
CREATE UNIQUE INDEX "Stage_nextStageId_key" ON "Stage"("nextStageId");
CREATE UNIQUE INDEX "Stage_projectId_position_key" ON "Stage"("projectId", "position");

ALTER TABLE "Stage" ADD CONSTRAINT "Stage_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Stage" ADD CONSTRAINT "Stage_setId_fkey"
    FOREIGN KEY ("setId") REFERENCES "DocumentSet"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Stage" ADD CONSTRAINT "Stage_currentDocumentId_fkey"
    FOREIGN KEY ("currentDocumentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Stage" ADD CONSTRAINT "Stage_chosenDocumentId_fkey"
    FOREIGN KEY ("chosenDocumentId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Stage" ADD CONSTRAINT "Stage_nextStageId_fkey"
    FOREIGN KEY ("nextStageId") REFERENCES "Stage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The CHECK constraints above have no schema.prisma equivalent; migrate diff ignores them.
