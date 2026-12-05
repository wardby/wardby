/**
 * How long a Waiting document has waited (#721 design §7): whole Mon-Fri days in a time zone, counted from the latest
 * event that moved it into review. Computed when read.
 */
import type { PrismaClient } from "#prisma";

/** The `{ y, m, d }` local calendar date of `at` in `timeZone`; an invalid zone reads as UTC. */
function localDate(at: Date, timeZone: string): { y: number; m: number; d: number } {
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" });
  } catch {
    fmt = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", year: "numeric", month: "numeric", day: "numeric" });
  }
  const part = (type: string) => Number(fmt.formatToParts(at).find((p) => p.type === type)?.value);
  return { y: part("year"), m: part("month"), d: part("day") };
}

/**
 * Whole Mon-Fri local days after `start`'s local date, up to and including `now`'s local date. An invalid time zone
 * means UTC. Zero when `now` is not after `start`'s date.
 */
export function workingDaysBetween(start: Date, now: Date, timeZone: string): number {
  const s = localDate(start, timeZone);
  const n = localDate(now, timeZone);
  const from = Date.UTC(s.y, s.m - 1, s.d);
  const to = Date.UTC(n.y, n.m - 1, n.d);
  let count = 0;
  for (let t = from + 86_400_000; t <= to; t += 86_400_000) {
    const weekday = new Date(t).getUTCDay();
    if (weekday !== 0 && weekday !== 6) count++;
  }
  return count;
}

/** When the document last moved into review (submitted, reopened, or revised back into review); null when it never did. */
export function waitingSince(events: { kind: string; toState: string; createdAt: Date }[]): Date | null {
  let latest: Date | null = null;
  for (const e of events) if (e.toState === "in_review" && (!latest || e.createdAt > latest)) latest = e.createdAt;
  return latest;
}

/** The time zone ages are counted in: the router agent's, then the writer agent's, then UTC. */
export function ageTimeZone(
  router: { timezone: string } | null | undefined,
  writer: { timezone: string } | null | undefined,
) {
  return router?.timezone || writer?.timezone || "UTC";
}

/** Past the threshold (exactly at it is not yet overdue); never when either is unknown. */
export function isOverdue(waitingDays: number | null, thresholdDays: number | null): boolean {
  return thresholdDays !== null && waitingDays !== null && waitingDays > thresholdDays;
}

/** When each of `documentIds` last moved into review (waitingSince); a document that never did is absent. */
export async function waitingStarts(
  db: Pick<PrismaClient, "documentReviewEvent">,
  documentIds: readonly string[],
): Promise<Map<string, Date>> {
  if (documentIds.length === 0) return new Map();
  const events = await db.documentReviewEvent.findMany({
    where: { documentId: { in: [...documentIds] }, toState: "in_review" },
    select: { documentId: true, kind: true, toState: true, createdAt: true },
  });
  const byDoc = new Map<string, typeof events>();
  for (const e of events) byDoc.set(e.documentId, [...(byDoc.get(e.documentId) ?? []), e]);
  const out = new Map<string, Date>();
  for (const [id, list] of byDoc) {
    const at = waitingSince(list);
    if (at) out.set(id, at);
  }
  return out;
}
