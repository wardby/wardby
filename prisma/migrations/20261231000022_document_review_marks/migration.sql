-- A review action reads the document's newest review event time and its latest force approval from the document
-- row (documents/review.ts readReview), kept there as each event is written, instead of from the event index that
-- every review action inserts into. Additive: three nullable columns, filled from the events already written.

ALTER TABLE "Document" ADD COLUMN "lastReviewEventAt" TIMESTAMP(3);
ALTER TABLE "Document" ADD COLUMN "forceApprovedVersion" INTEGER;
ALTER TABLE "Document" ADD COLUMN "forceApprovedAt" TIMESTAMP(3);

UPDATE "Document" d
SET "lastReviewEventAt" = e."last"
FROM (
  SELECT "documentId", max("createdAt") AS "last"
  FROM "DocumentReviewEvent"
  GROUP BY "documentId"
) e
WHERE e."documentId" = d."id";

-- The newest force approval per document, in the order review actions read it (createdAt, then id).
UPDATE "Document" d
SET "forceApprovedVersion" = f."versionNumber", "forceApprovedAt" = f."createdAt"
FROM (
  SELECT DISTINCT ON ("documentId") "documentId", "versionNumber", "createdAt"
  FROM "DocumentReviewEvent"
  WHERE "kind" = 'force_approved'
  ORDER BY "documentId", "createdAt" DESC, "id" DESC
) f
WHERE f."documentId" = d."id";
