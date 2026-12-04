-- Tool version history (#707): one row per distinct stored form of a tool, numbered per tool.
CREATE TABLE "ToolVersion" (
    "id" TEXT NOT NULL,
    "toolId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "description" TEXT NOT NULL,
    "paramsZod" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "timeoutMs" INTEGER,
    "requires" JSONB,
    "probe" JSONB,
    "contentHash" TEXT NOT NULL,
    "via" TEXT NOT NULL,
    "createdById" TEXT,
    "summary" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ToolVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ToolVersion_toolId_number_key" ON "ToolVersion"("toolId", "number");

ALTER TABLE "ToolVersion" ADD CONSTRAINT "ToolVersion_toolId_fkey" FOREIGN KEY ("toolId") REFERENCES "Tool"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: every existing tool starts at version 1 with its live form. The hash is the same
-- expression the server uses (TOOL_VERSION_HASH_SQL in src/core/tool-versions.ts).
INSERT INTO "ToolVersion" ("id", "toolId", "number", "description", "paramsZod", "code", "timeoutMs", "requires", "probe", "contentHash", "via")
SELECT gen_random_uuid()::text, t."id", 1, t."description", t."paramsZod", t."code", t."timeoutMs", t."requires", t."probe",
       encode(sha256(convert_to(jsonb_build_array(t."description", t."paramsZod", t."code", t."timeoutMs", t."requires", t."probe")::text, 'UTF8')), 'hex'),
       'backfill'
FROM "Tool" t;
