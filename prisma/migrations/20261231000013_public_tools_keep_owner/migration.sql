-- Public no longer means "no owner": a public resource keeps its owner and is open
-- to everyone through an everyone grant. Data only; no schema change.

-- Data: a tool published before this change (no owner) gets the everyone grant that
-- now carries "public", at use (the highest level an everyone grant may hold on a tool).
INSERT INTO "ResourceGrant" ("id", "resourceType", "resourceId", "granteeKind", "granteeKey", "level", "source", "updatedAt")
SELECT gen_random_uuid()::text, 'tool', t."id", 'everyone', 'everyone', 'use', 'migration_public', CURRENT_TIMESTAMP
FROM "Tool" t WHERE t."ownerId" IS NULL
ON CONFLICT ("resourceType", "resourceId", "granteeKey") DO NOTHING;

-- Data: same for an owner-less budget group (the same use level).
INSERT INTO "ResourceGrant" ("id", "resourceType", "resourceId", "granteeKind", "granteeKey", "level", "source", "updatedAt")
SELECT gen_random_uuid()::text, 'budget_group', b."id", 'everyone', 'everyone', 'use', 'migration_public', CURRENT_TIMESTAMP
FROM "BudgetGroup" b WHERE b."ownerId" IS NULL
ON CONFLICT ("resourceType", "resourceId", "granteeKey") DO NOTHING;

-- Data: a published tool is owned by whoever published it (make_tool_public recorded them),
-- unless that principal is gone or already owns a tool with the same name. Every other
-- owner-less row stays owner-less until `grants adopt-ownerless` gives it an owner.
UPDATE "Tool" t
SET "ownerId" = t."publishedById"
WHERE t."ownerId" IS NULL
  AND t."publishedById" IS NOT NULL
  AND EXISTS (SELECT 1 FROM "Principal" p WHERE p."id" = t."publishedById")
  AND NOT EXISTS (
    SELECT 1 FROM "Tool" o WHERE o."ownerId" = t."publishedById" AND o."name" = t."name"
  );
