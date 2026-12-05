-- Stage labels per set (#721). Additive only: three new nullable columns.
-- A router's ordered stage labels, and their history with the rest of its loop rules.
ALTER TABLE "Agent" ADD COLUMN "loopStages" JSONB;
ALTER TABLE "LoopRulesVersion" ADD COLUMN "loopStages" JSONB;
-- A set's stage label: one of its router's loopStages, set once at doc_create.
ALTER TABLE "DocumentSet" ADD COLUMN "stage" TEXT;
