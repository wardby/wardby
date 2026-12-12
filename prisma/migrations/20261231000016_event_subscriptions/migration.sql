-- Event subscriptions (#758): people (and teams) subscribe to wardby events and choose where each message goes.
-- A subscription DM is a PersonalNotification row pointing at its WorkflowEvent; a subscription channel post is a
-- NotificationDelivery marked viaSubscription. The comment @-mention on/off setting becomes a default subscription.

CREATE TABLE "EventSubscription" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "events" TEXT[],
    "agentId" TEXT,
    "repository" TEXT,
    "issueProvider" TEXT,
    "projectKey" TEXT,
    "documentId" TEXT,
    "mine" BOOLEAN NOT NULL DEFAULT false,
    "watching" BOOLEAN NOT NULL DEFAULT false,
    "verdicts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "statuses" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "targetType" TEXT NOT NULL,
    "target" JSONB NOT NULL DEFAULT '{}',
    "alwaysDirect" BOOLEAN,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "defaultKey" TEXT,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EventSubscription_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EventSubscription_defaultKey_key" ON "EventSubscription"("defaultKey");
CREATE INDEX "EventSubscription_ownerId_idx" ON "EventSubscription"("ownerId");
CREATE INDEX "EventSubscription_agentId_idx" ON "EventSubscription"("agentId");
CREATE INDEX "EventSubscription_documentId_idx" ON "EventSubscription"("documentId");
CREATE INDEX "EventSubscription_repository_idx" ON "EventSubscription"("repository");
CREATE INDEX "EventSubscription_issueProvider_projectKey_idx" ON "EventSubscription"("issueProvider", "projectKey");

ALTER TABLE "EventSubscription" ADD CONSTRAINT "EventSubscription_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "Principal"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSubscription" ADD CONSTRAINT "EventSubscription_agentId_fkey"
    FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSubscription" ADD CONSTRAINT "EventSubscription_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "Document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "EventSubscriptionMute" (
    "subscriptionId" TEXT NOT NULL,
    "principalId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventSubscriptionMute_pkey" PRIMARY KEY ("subscriptionId", "principalId")
);

CREATE INDEX "EventSubscriptionMute_principalId_idx" ON "EventSubscriptionMute"("principalId");

ALTER TABLE "EventSubscriptionMute" ADD CONSTRAINT "EventSubscriptionMute_subscriptionId_fkey"
    FOREIGN KEY ("subscriptionId") REFERENCES "EventSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "EventSubscriptionMute" ADD CONSTRAINT "EventSubscriptionMute_principalId_fkey"
    FOREIGN KEY ("principalId") REFERENCES "Principal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A subscription DM names its event; pruning an event removes its messages.
ALTER TABLE "PersonalNotification" ADD COLUMN "eventId" TEXT;
CREATE INDEX "PersonalNotification_eventId_idx" ON "PersonalNotification"("eventId");
ALTER TABLE "PersonalNotification" ADD CONSTRAINT "PersonalNotification_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "WorkflowEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A channel post that only a subscription (no admin link) asked for.
ALTER TABLE "NotificationDelivery" ADD COLUMN "viaSubscription" BOOLEAN NOT NULL DEFAULT false;

-- Keep everyone's mention choice: a person who turned mention messages off (for any provider) gets their default
-- comment_mention subscription stored as off. No row means on, the default, as before.
INSERT INTO "EventSubscription" ("id", "ownerId", "events", "targetType", "target", "enabled", "defaultKey",
                                 "createdById", "createdAt", "updatedAt")
SELECT 'evsub_default_' || md5(s."principalId"), s."principalId", ARRAY['comment_mention']::TEXT[], 'dm', '{}'::jsonb,
       false, 'comment_mention:' || s."principalId", s."principalId", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "principalId" FROM "PersonalNotificationSetting" WHERE "mentions" = false) s;
