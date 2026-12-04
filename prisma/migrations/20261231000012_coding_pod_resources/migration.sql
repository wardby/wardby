-- Additive: per-agent coding pod memory and CPUs (#326). Null keeps the
-- deployment defaults (CODING_MEMORY_MB / CODING_CPUS), so existing agents and
-- runs are unchanged.

-- AlterTable
ALTER TABLE "CodingAgentProfile" ADD COLUMN "memoryMb" INTEGER;
ALTER TABLE "CodingAgentProfile" ADD COLUMN "cpus" DOUBLE PRECISION;

-- AlterTable
ALTER TABLE "CodingRun" ADD COLUMN "memoryMb" INTEGER;
ALTER TABLE "CodingRun" ADD COLUMN "cpus" DOUBLE PRECISION;
