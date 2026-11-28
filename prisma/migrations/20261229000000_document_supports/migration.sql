-- Supporting documents: a document can name the one document it supports (one level).
ALTER TABLE "Document" ADD COLUMN "supportsId" TEXT;
ALTER TABLE "Document" ADD CONSTRAINT "Document_supportsId_fkey"
  FOREIGN KEY ("supportsId") REFERENCES "Document"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Document_supportsId_idx" ON "Document"("supportsId");
