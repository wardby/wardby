-- Tool health: when the last static check finished and its fixed failure code (null when it passed).
ALTER TABLE "Tool" ADD COLUMN "healthCheckedAt" TIMESTAMP(3);
ALTER TABLE "Tool" ADD COLUMN "healthError" TEXT;
