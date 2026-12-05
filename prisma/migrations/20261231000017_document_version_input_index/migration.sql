-- Input changed notifies the documents built on an input when it gets a new version (#721): find the current
-- versions that record it with the jsonb "?" operator. Additive only: one new GIN index.
CREATE INDEX "DocumentVersion_inputVersions_idx" ON "DocumentVersion" USING GIN ("inputVersions");
