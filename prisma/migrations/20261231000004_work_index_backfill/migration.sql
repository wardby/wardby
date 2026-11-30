-- Work index backfill (data only; the schema is unchanged). Links work made before the work index to its issue
-- (spec §1), the way rule 1 links new work: source 'run', at most one live link per set (or per document outside
-- a set), never over a link a person detached (a tombstone on the same pair) or a live link already there.
-- Idempotent: ON CONFLICT DO NOTHING on the (workItemId, setId) / (workItemId, documentId) unique indexes, and
-- each step skips targets that already have a live link. No Inputs-chain walk here and no block writes: sets made
-- before deploy join chains the next time one of their documents is written.
-- Needs PostgreSQL 13+ for gen_random_uuid().

-- (a) Plan sets: the issue the plan answers (PlanSet.issueProvider/issueKey), when Wardby has that WorkItem.
INSERT INTO "WorkIssueLink" ("id", "workItemId", "setId", "source", "createdByRunId")
SELECT gen_random_uuid()::text, w."id", p."setId", 'run', p."createdByRunId"
FROM "PlanSet" p
JOIN "WorkItem" w ON w."provider" = p."issueProvider" AND w."key" = p."issueKey"
WHERE p."setId" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "WorkIssueLink" l WHERE l."setId" = p."setId" AND l."detachedAt" IS NULL
  )
ON CONFLICT DO NOTHING;

-- (b) Sets whose creating run has an attribution (any source): that run's issue.
INSERT INTO "WorkIssueLink" ("id", "workItemId", "setId", "source", "createdByRunId")
SELECT gen_random_uuid()::text, a."workItemId", s."id", 'run', s."createdByRunId"
FROM "DocumentSet" s
JOIN "RunAttribution" a ON a."runId" = s."createdByRunId"
WHERE NOT EXISTS (
    SELECT 1 FROM "WorkIssueLink" l WHERE l."setId" = s."id" AND l."detachedAt" IS NULL
  )
ON CONFLICT DO NOTHING;

-- (c) Documents outside a set whose first version was written by an attributed run: that run's issue.
INSERT INTO "WorkIssueLink" ("id", "workItemId", "documentId", "source", "createdByRunId")
SELECT gen_random_uuid()::text, a."workItemId", d."id", 'run', v."runId"
FROM "Document" d
JOIN LATERAL (
  SELECT dv."runId" FROM "DocumentVersion" dv WHERE dv."documentId" = d."id" ORDER BY dv."number" ASC LIMIT 1
) v ON true
JOIN "RunAttribution" a ON a."runId" = v."runId"
WHERE d."setId" IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM "WorkIssueLink" l WHERE l."documentId" = d."id" AND l."detachedAt" IS NULL
  )
ON CONFLICT DO NOTHING;
