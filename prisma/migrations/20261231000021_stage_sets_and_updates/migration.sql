-- A document in a project is always in a set: every stage with documents points at a set. A stage stored with only a
-- current document (a document in no set handed to a router) gets a set. Additive: rows are added and pointers set;
-- nothing is dropped. The Stage.currentDocumentId column stays: it names a single or options stage's current
-- document inside its set.

-- 1. A stage whose current document has since joined a set that is no other stage's points at that set.
UPDATE "Stage" s
SET "setId" = d."setId", "updatedAt" = CURRENT_TIMESTAMP
FROM "Document" d
WHERE s."currentDocumentId" = d."id"
  AND s."setId" IS NULL
  AND d."setId" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "Stage" o WHERE o."setId" = d."setId")
  AND NOT EXISTS (
    SELECT 1 FROM "Stage" s2 JOIN "Document" d2 ON d2."id" = s2."currentDocumentId"
    WHERE s2."setId" IS NULL AND d2."setId" = d."setId" AND s2."id" <> s."id"
  );

-- 2. A stage whose current document is in no set: a new set of its own, named after the document, with the
-- document's owner and agent and the project's router (else the document's). Its id is derived from the stage's, so
-- the steps below find it.
INSERT INTO "DocumentSet" ("id", "agentId", "ownerId", "name", "routerAgentId", "createdAt", "updatedAt")
SELECT 'stageset_' || s."id", d."agentId", d."ownerId", COALESCE(NULLIF(d."title", ''), 'Untitled'),
       COALESCE(p."routerAgentId", d."routerAgentId"), CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Stage" s
JOIN "Document" d ON d."id" = s."currentDocumentId"
JOIN "Project" p ON p."id" = s."projectId"
WHERE s."setId" IS NULL AND d."setId" IS NULL;

-- 3. The document joins it.
UPDATE "Document" d
SET "setId" = ds."id"
FROM "Stage" s
JOIN "DocumentSet" ds ON ds."id" = 'stageset_' || s."id"
WHERE s."currentDocumentId" = d."id" AND s."setId" IS NULL AND d."setId" IS NULL;

-- 4. The document's issue links become the set's (a fresh set has none, so none collides).
UPDATE "WorkIssueLink" w
SET "setId" = ds."id", "documentId" = NULL
FROM "Stage" s
JOIN "DocumentSet" ds ON ds."id" = 'stageset_' || s."id"
WHERE w."documentId" = s."currentDocumentId" AND s."setId" IS NULL;

-- 5. The router jobs on the document are the set's too (the state loader finds a revision through its set's jobs),
-- keyed by the set alone, as the router hook keys a job once its document is in a set.
UPDATE "ReviewJob" j
SET "setId" = ds."id", "documentId" = NULL
FROM "Stage" s
JOIN "DocumentSet" ds ON ds."id" = 'stageset_' || s."id"
WHERE j."documentId" = s."currentDocumentId" AND j."setId" IS NULL AND s."setId" IS NULL;

-- 6. The stage points at its set.
UPDATE "Stage" s
SET "setId" = ds."id", "updatedAt" = CURRENT_TIMESTAMP
FROM "DocumentSet" ds
WHERE ds."id" = 'stageset_' || s."id" AND s."setId" IS NULL;

-- When the owner last reopened a project: it finishes again only after its router has run since.
ALTER TABLE "Project" ADD COLUMN "reopenedAt" TIMESTAMP(3);

-- The Update marker (an earlier stage changed after this one started): the stage that changed, and when.
ALTER TABLE "Stage" ADD COLUMN "updateFromStageId" TEXT;
ALTER TABLE "Stage" ADD COLUMN "updateAt" TIMESTAMP(3);

CREATE INDEX "Stage_updateFromStageId_idx" ON "Stage"("updateFromStageId");

ALTER TABLE "Stage" ADD CONSTRAINT "Stage_updateFromStageId_fkey"
    FOREIGN KEY ("updateFromStageId") REFERENCES "Stage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
