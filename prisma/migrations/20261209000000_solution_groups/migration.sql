-- Solution groups: named collections of agents, tools, skills, MCP servers, coding services, models and
-- images, shown together. Additive only: two new tables. Membership has no FK to its members (mixed kinds).
CREATE TABLE "SolutionGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ownerId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SolutionGroup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SolutionGroupMember" (
    "groupId" TEXT NOT NULL,
    "memberType" TEXT NOT NULL,
    "memberKey" TEXT NOT NULL,
    "addedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SolutionGroupMember_pkey" PRIMARY KEY ("groupId", "memberType", "memberKey")
);

CREATE UNIQUE INDEX "SolutionGroup_ownerId_name_key" ON "SolutionGroup"("ownerId", "name");

CREATE INDEX "SolutionGroupMember_memberType_memberKey_idx" ON "SolutionGroupMember"("memberType", "memberKey");

ALTER TABLE "SolutionGroup" ADD CONSTRAINT "SolutionGroup_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "Principal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "SolutionGroupMember" ADD CONSTRAINT "SolutionGroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "SolutionGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;
