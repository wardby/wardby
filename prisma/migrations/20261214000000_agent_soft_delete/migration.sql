-- Soft delete for agents that have run history (runs are the cost record, so the row stays).
ALTER TABLE "Agent" ADD COLUMN "deletedAt" TIMESTAMP(3);
