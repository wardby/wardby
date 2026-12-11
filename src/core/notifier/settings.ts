/**
 * A notifier agent's batching (docs/event-subscriptions.md, "Notifier agents"): every N minutes, or at fixed times of
 * day in the agent's timezone. Exactly one of the two is set. Pure: validation and the due check.
 */
import { dueWindow } from "../cron.js";

export const MIN_EVERY_MINUTES = 5;
export const MAX_EVERY_MINUTES = 24 * 60;
export const DEFAULT_EVERY_MINUTES = 15;
export const MAX_AT_TIMES = 24;
/** The most events one batch run lists; past it the task ends with "and N more", counted by kind. */
export const MAX_EVENTS_PER_BATCH = 50;
/** Pending events older than this are dropped (expired), so a long-stopped notifier does not hold old news. */
export const MAX_PENDING_AGE_MS = 7 * 24 * 3_600_000;

const AT = /^([01]\d|2[0-3]):([0-5]\d)$/;

export interface Batching {
  everyMinutes: number | null;
  at: string[];
}

/** The batching to store, or a plain reason it can't be used. */
export function checkBatching(input: { everyMinutes?: number; at?: string[] }): Batching | string {
  const hasEvery = input.everyMinutes !== undefined;
  const hasAt = input.at !== undefined && input.at.length > 0;
  if (hasEvery && hasAt) return "set everyMinutes or at, not both.";
  if (hasAt) {
    const at = [...new Set(input.at)].sort();
    if (at.length > MAX_AT_TIMES) return `at takes at most ${MAX_AT_TIMES} times.`;
    for (const t of at) if (!AT.test(t)) return `at times look like "09:00" or "17:30" (24-hour), not "${t}".`;
    return { everyMinutes: null, at };
  }
  const every = input.everyMinutes ?? DEFAULT_EVERY_MINUTES;
  if (!Number.isInteger(every) || every < MIN_EVERY_MINUTES || every > MAX_EVERY_MINUTES) {
    return `everyMinutes must be a whole number from ${MIN_EVERY_MINUTES} to ${MAX_EVERY_MINUTES}.`;
  }
  return { everyMinutes: every, at: [] };
}

/** Whether a batch is due: the interval passed since the last one, or one of the times passed since it. */
export function batchDue(
  n: { everyMinutes: number | null; at: string[]; lastBatchAt: Date },
  timezone: string,
  now: Date,
): boolean {
  if (n.at.length > 0) {
    return n.at.some((t) => {
      const [h, m] = t.split(":");
      return dueWindow({ schedule: `${Number(m)} ${Number(h)} * * *`, timezone, lastScheduledAt: n.lastBatchAt, now });
    });
  }
  const every = n.everyMinutes ?? DEFAULT_EVERY_MINUTES;
  return now.getTime() - n.lastBatchAt.getTime() >= every * 60_000;
}

/** How the batching reads to people. */
export function batchingView(n: Batching): { everyMinutes: number } | { at: string[] } {
  return n.at.length > 0 ? { at: n.at } : { everyMinutes: n.everyMinutes ?? DEFAULT_EVERY_MINUTES };
}
