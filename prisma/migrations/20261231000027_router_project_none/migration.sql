-- A router that makes no project (#846): its setting, and the asker of a request whose run tree made a set.
ALTER TABLE "Agent" ADD COLUMN "routerProject" TEXT NOT NULL DEFAULT 'per_request';
ALTER TABLE "DocumentSet" ADD COLUMN "requestedById" TEXT;
CREATE INDEX "DocumentSet_requestedById_idx" ON "DocumentSet"("requestedById");
ALTER TABLE "Document" ADD COLUMN "requestedById" TEXT;
CREATE INDEX "Document_requestedById_idx" ON "Document"("requestedById");
