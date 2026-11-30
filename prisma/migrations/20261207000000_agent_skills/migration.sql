-- Agent skills an owner registers from a pinned GitHub commit, their attachments to agents,
-- and the registered skills a coding run was dispatched with.
CREATE TABLE "Skill" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "commitSha" TEXT NOT NULL,
    "files" JSONB NOT NULL DEFAULT '[]',
    "snapshotAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Skill_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentSkill" (
    "agentId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "skillNames" TEXT[],
    "attachedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentSkill_pkey" PRIMARY KEY ("agentId", "skillId")
);

CREATE UNIQUE INDEX "Skill_ownerId_name_key" ON "Skill"("ownerId", "name");
CREATE INDEX "Skill_ownerId_idx" ON "Skill"("ownerId");
CREATE INDEX "AgentSkill_skillId_idx" ON "AgentSkill"("skillId");

ALTER TABLE "Skill" ADD CONSTRAINT "Skill_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Principal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentSkill" ADD CONSTRAINT "AgentSkill_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentSkill" ADD CONSTRAINT "AgentSkill_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CodingRun" ADD COLUMN "registeredSkills" JSONB NOT NULL DEFAULT '[]';
