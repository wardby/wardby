/**
 * Waiting for me's order (#721 E), shared by the page (work-index.ts sorts the rows it has) and list_work (rows.ts),
 * so the two never disagree. Newest first by default. A row's time is when it started asking the viewer: askedAt, the
 * earliest ask among the documents that ask them (loader.ts askedAtOf: when they were made a reviewer, or the
 * document's latest review event, whichever is later; a choice's or a spot check's own time). It is the time the
 * summary's "Newest:" reads, so the newest row is the one it names; a row's age (waitingDays) stays the document's
 * own wait in review, which can be older. "Others waiting on you first" puts first the rows where someone else waits
 * on the viewer (othersWaitOnYou: the viewer is the last reviewer who owes a verdict, or the choice is theirs),
 * newest first within each group. Ties fall back to the row id, so the order is stable.
 */

export const WAITING_SORTS = ["newest", "oldest", "others_waiting"] as const;
export type WaitingSort = (typeof WAITING_SORTS)[number];
export const DEFAULT_WAITING_SORT: WaitingSort = "newest";

/** The control's words, in the page and in list_work's description. */
export const WAITING_SORT_LABELS: Record<WaitingSort, string> = {
  newest: "Newest first",
  oldest: "Oldest first",
  others_waiting: "Others waiting on you first",
};

/**
 * "Others waiting on you first" when no row has someone else waiting on the viewer (#721): the order puts nothing
 * first, so the control says so. The page's line and list_work's sortNote.
 */
export const NO_OTHERS_WAITING_TEXT = "Nothing is waiting on you from others";

/** NO_OTHERS_WAITING_TEXT when `sort` is others_waiting and no row has othersWaitOnYou; else null. */
export const sortNoteText = (sort: WaitingSort, rows: readonly { othersWaitOnYou?: boolean }[]): string | null =>
  sort === "others_waiting" && !rows.some((r) => r.othersWaitOnYou === true) ? NO_OTHERS_WAITING_TEXT : null;

export const isWaitingSort = (v: unknown): v is WaitingSort =>
  typeof v === "string" && (WAITING_SORTS as readonly string[]).includes(v);

/** What the order reads of a row: the page's rows carry ISO strings, the server's Dates. */
export interface WaitingSortable {
  id: string;
  waitingSince: Date | string | null;
  askedAt: Date | string | null;
  othersWaitOnYou?: boolean;
  /** Review order (#721 E3): this row's document was written from another row's (its input), which comes first. */
  after?: { rowId: string } | null;
}

/** When the row started asking the viewer, in ms (askedAt; waitingSince only for a row without one); 0 for neither. */
export function waitingTimeOf(r: WaitingSortable): number {
  const at = r.askedAt ?? r.waitingSince;
  if (at === null) return 0;
  const ms = (at instanceof Date ? at : new Date(at)).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * The rows in `sort`'s order (a new array; the input is left as it is), then review order (#721 E3): a listed row
 * that another row's document was written from moves up to just before that row (inputsFirst), whatever the sort.
 */
export function sortWaiting<T extends WaitingSortable>(rows: readonly T[], sort: WaitingSort): T[] {
  const byId = (a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const newest = (a: T, b: T) => waitingTimeOf(b) - waitingTimeOf(a) || byId(a, b);
  const oldest = (a: T, b: T) => waitingTimeOf(a) - waitingTimeOf(b) || byId(a, b);
  if (sort === "oldest") return inputsFirst([...rows].sort(oldest));
  if (sort === "others_waiting")
    return inputsFirst(
      [...rows].sort((a, b) => Number(b.othersWaitOnYou === true) - Number(a.othersWaitOnYou === true) || newest(a, b)),
    );
  return inputsFirst([...rows].sort(newest));
}

/**
 * Review order (#721 E3): each row's input row (after.rowId, when it is listed) is placed before it; otherwise the
 * order is kept. A cycle (two documents written from each other) is broken where it is first met: no row is lost.
 */
export function inputsFirst<T extends WaitingSortable>(sorted: readonly T[]): T[] {
  const byId = new Map(sorted.map((r) => [r.id, r]));
  if (!sorted.some((r) => r.after && byId.has(r.after.rowId))) return [...sorted];
  const out: T[] = [];
  const placed = new Set<string>();
  const visiting = new Set<string>();
  const place = (r: T) => {
    if (placed.has(r.id) || visiting.has(r.id)) return;
    visiting.add(r.id);
    const input = r.after ? byId.get(r.after.rowId) : undefined;
    if (input && input.id !== r.id) place(input);
    visiting.delete(r.id);
    placed.add(r.id);
    out.push(r);
  };
  for (const r of sorted) place(r);
  return out;
}
