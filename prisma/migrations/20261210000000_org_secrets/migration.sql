-- Org secrets: a secret an owner:all caller made usable by every owner's agents.
ALTER TABLE "Secret" ADD COLUMN "orgWideAt" TIMESTAMP(3),
ADD COLUMN "orgWideById" TEXT;
