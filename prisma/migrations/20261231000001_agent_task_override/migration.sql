-- A native agent's owner may let people who can run it pass task text in trigger_agent (#646 follow-up).
ALTER TABLE "Agent" ADD COLUMN "allowTaskOverride" BOOLEAN NOT NULL DEFAULT false;
