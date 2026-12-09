-- The last verdict on a routed document starts its router after a settle window (#721), so a note the last reviewer
-- adds right after their verdict reaches the router. A "settling" job starts once settleUntil has passed (the
-- scheduler leader's tick); saving a note or changing a verdict meanwhile moves it later. Additive only: one nullable
-- column (the existing outcome index finds the settling jobs).
ALTER TABLE "ReviewJob" ADD COLUMN "settleUntil" TIMESTAMP(3);
