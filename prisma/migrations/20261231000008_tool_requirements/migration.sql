-- A tool declares what it needs (requires) and how to test it (probe); an agent owner's accepted
-- copy of the declaration lives on the attachment.
ALTER TABLE "Tool" ADD COLUMN "requires" JSONB;
ALTER TABLE "Tool" ADD COLUMN "probe" JSONB;
ALTER TABLE "AgentTool" ADD COLUMN "acceptedRequirements" JSONB;
ALTER TABLE "AgentTool" ADD COLUMN "requirementsAcceptedById" TEXT;
