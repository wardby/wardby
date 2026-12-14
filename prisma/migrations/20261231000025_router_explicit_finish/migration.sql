-- A router's finish, and an explicit router waiting after an approval (docs/states.md "How a router finishes", #797).
ALTER TABLE "Agent" ADD COLUMN "routerFinish" TEXT NOT NULL DEFAULT 'implicit';
ALTER TABLE "Stage" ADD COLUMN "waitAt" TIMESTAMP(3);
ALTER TABLE "Stage" ADD COLUMN "waitRunId" TEXT;
ALTER TABLE "Stage" ADD COLUMN "waitReason" TEXT;
