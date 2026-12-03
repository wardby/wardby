-- Tools exposed to people's own MCP clients (#701). One row per exposed tool; deleting the
-- tool removes it. Holds secret names and hosts only, never a secret value.
CREATE TABLE "ToolExposure" (
    "toolId" TEXT NOT NULL,
    "allowedSecrets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowedHosts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "grantedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ToolExposure_pkey" PRIMARY KEY ("toolId")
);

ALTER TABLE "ToolExposure" ADD CONSTRAINT "ToolExposure_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "Tool"("id") ON DELETE CASCADE ON UPDATE CASCADE;
