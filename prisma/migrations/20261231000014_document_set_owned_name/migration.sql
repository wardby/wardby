-- A set a person starts over MCP (create_document or add_to_set with a set name) has no agent and no run: agentId
-- becomes optional, and ownedName holds its name, unique per owner, so the same name from the same owner joins the one
-- set. A run's set keeps ownedName null, so its names stay unique per run only.
ALTER TABLE "DocumentSet" ALTER COLUMN "agentId" DROP NOT NULL;
ALTER TABLE "DocumentSet" ADD COLUMN "ownedName" TEXT;
CREATE UNIQUE INDEX "DocumentSet_ownerId_ownedName_key" ON "DocumentSet"("ownerId", "ownedName");
