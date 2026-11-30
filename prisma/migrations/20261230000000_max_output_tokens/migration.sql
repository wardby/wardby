-- The most output tokens one native model reply may have: per agent, and per catalog model as the default.
ALTER TABLE "Agent" ADD COLUMN "maxOutputTokens" INTEGER;
ALTER TABLE "ModelCatalogEntry" ADD COLUMN "maxOutputTokens" INTEGER;
