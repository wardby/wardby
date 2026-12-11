-- Notifier agents (#760): an event subscription can deliver to an agent the subscriber owns, which gets the events in
-- batches and messages its owner. "Always tell me" (alwaysDirect, reserved by #758) is now read.

ALTER TABLE "EventSubscription" ADD COLUMN "targetAgentId" TEXT;
CREATE INDEX "EventSubscription_targetAgentId_idx" ON "EventSubscription"("targetAgentId");
ALTER TABLE "EventSubscription" ADD CONSTRAINT "EventSubscription_targetAgentId_fkey"
    FOREIGN KEY ("targetAgentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "AgentNotifier" (
    "agentId" TEXT NOT NULL,
    "everyMinutes" INTEGER,
    "at" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "lastBatchAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastRunId" TEXT,
    "stoppedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentNotifier_pkey" PRIMARY KEY ("agentId")
);

ALTER TABLE "AgentNotifier" ADD CONSTRAINT "AgentNotifier_agentId_fkey"
    FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "NotifierEvent" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "alwaysDirect" BOOLEAN NOT NULL DEFAULT false,
    "state" TEXT NOT NULL DEFAULT 'pending',
    "runId" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NotifierEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NotifierEvent_agentId_eventId_key" ON "NotifierEvent"("agentId", "eventId");
CREATE INDEX "NotifierEvent_agentId_state_idx" ON "NotifierEvent"("agentId", "state");
CREATE INDEX "NotifierEvent_eventId_idx" ON "NotifierEvent"("eventId");

ALTER TABLE "NotifierEvent" ADD CONSTRAINT "NotifierEvent_agentId_fkey"
    FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "NotifierEvent" ADD CONSTRAINT "NotifierEvent_eventId_fkey"
    FOREIGN KEY ("eventId") REFERENCES "WorkflowEvent"("id") ON DELETE CASCADE ON UPDATE CASCADE;
