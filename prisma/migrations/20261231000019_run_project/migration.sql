-- The project a router run works for (spec section 6). Runs below it find the project by walking up their parents.
ALTER TABLE "Run" ADD COLUMN "projectId" TEXT;

CREATE INDEX "Run_projectId_idx" ON "Run"("projectId");

ALTER TABLE "Run" ADD CONSTRAINT "Run_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
