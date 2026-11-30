-- Run badges: short key/value labels a native agent sets on its own run (set_run_badge). Additive only: one new table.
CREATE TABLE "RunBadge" (
    "runId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RunBadge_pkey" PRIMARY KEY ("runId","key")
);

ALTER TABLE "RunBadge" ADD CONSTRAINT "RunBadge_runId_fkey" FOREIGN KEY ("runId") REFERENCES "Run"("id") ON DELETE CASCADE ON UPDATE CASCADE;
