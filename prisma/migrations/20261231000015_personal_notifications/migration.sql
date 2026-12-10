-- Personal notifications (#751): a person's per-provider settings, and the outbox of messages to one person
-- (a Slack direct message when they are @-mentioned in a document comment). Linked accounts reuse "HostIdentity".

CREATE TABLE "PersonalNotificationSetting" (
    "principalId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "mentions" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonalNotificationSetting_pkey" PRIMARY KEY ("principalId","provider")
);

ALTER TABLE "PersonalNotificationSetting" ADD CONSTRAINT "PersonalNotificationSetting_principalId_fkey"
    FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PersonalNotification" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "principalId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastError" TEXT,
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonalNotification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PersonalNotification_dedupeKey_key" ON "PersonalNotification"("dedupeKey");
CREATE INDEX "PersonalNotification_state_nextAttemptAt_idx" ON "PersonalNotification"("state", "nextAttemptAt");
CREATE INDEX "PersonalNotification_principalId_idx" ON "PersonalNotification"("principalId");

ALTER TABLE "PersonalNotification" ADD CONSTRAINT "PersonalNotification_principalId_fkey"
    FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
