-- A lockfile plan also keeps the reason of a refusal that depends on the lockfile (an entry unreachable, or
-- unreachable only through a refused parent), to explain it. Only a row with "answers" set (a verdict about the
-- registry's name@version itself) answers later downloads of that version. Existing rows are all such verdicts.
ALTER TABLE "RegistryPlanRefusal" ADD COLUMN "answers" BOOLEAN NOT NULL DEFAULT true;
