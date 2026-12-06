import { describe, expect, it } from "vitest";
import {
  DEFAULT_WAITING_SORT,
  isWaitingSort,
  NO_OTHERS_WAITING_TEXT,
  sortNoteText,
  sortWaiting,
  WAITING_SORT_LABELS,
  waitingTimeOf,
  type WaitingSortable,
} from "./waiting-sort.js";

const row = (id: string, at: string | null, extra: Partial<WaitingSortable> = {}): WaitingSortable => ({
  id,
  waitingSince: null,
  askedAt: at,
  ...extra,
});

describe("Waiting for me's order (#721 E)", () => {
  const rows = [
    row("b", "2026-12-02T00:00:00Z"),
    row("a", "2026-12-04T00:00:00Z", { othersWaitOnYou: true }),
    row("c", "2026-12-01T00:00:00Z", { othersWaitOnYou: true }),
    // A tie with b: the id decides.
    row("a2", "2026-12-02T00:00:00Z"),
    // In review for weeks, but it asked the viewer only on the 3rd: it sorts by the ask.
    row("d", "2026-12-03T00:00:00Z", { waitingSince: new Date("2026-11-10T00:00:00Z") }),
  ];
  const ids = (list: WaitingSortable[]) => list.map((r) => r.id);

  it("newest first by default, by when each row started asking the viewer (not its review age), ties by id", () => {
    expect(DEFAULT_WAITING_SORT).toBe("newest");
    expect(ids(sortWaiting(rows, "newest"))).toEqual(["a", "d", "a2", "b", "c"]);
  });

  it("oldest first", () => {
    expect(ids(sortWaiting(rows, "oldest"))).toEqual(["c", "a2", "b", "d", "a"]);
  });

  it("others waiting on you first, newest first within each group", () => {
    expect(ids(sortWaiting(rows, "others_waiting"))).toEqual(["a", "c", "d", "a2", "b"]);
  });

  it("leaves its input as it was", () => {
    const before = ids(rows);
    sortWaiting(rows, "oldest");
    expect(ids(rows)).toEqual(before);
  });

  it("reads Dates and ISO strings alike; a row with no time sorts as the oldest", () => {
    expect(waitingTimeOf(row("x", "2026-12-01T00:00:00Z"))).toBe(Date.parse("2026-12-01T00:00:00Z"));
    expect(waitingTimeOf(row("x", null))).toBe(0);
    // Only a row with no ask falls back to its review start.
    expect(waitingTimeOf(row("x", null, { waitingSince: "2026-12-02T00:00:00Z" }))).toBe(
      Date.parse("2026-12-02T00:00:00Z"),
    );
    expect(ids(sortWaiting([row("n", null), row("m", "2026-12-01T00:00:00Z")], "newest"))).toEqual(["m", "n"]);
  });

  it("knows its options and their words", () => {
    expect(isWaitingSort("others_waiting")).toBe(true);
    expect(isWaitingSort("random")).toBe(false);
    expect(isWaitingSort(null)).toBe(false);
    expect(Object.values(WAITING_SORT_LABELS)).toEqual(["Newest first", "Oldest first", "Others waiting on you first"]);
  });
});

describe("sortNoteText (#721)", () => {
  it("says nothing waits on you from others only for that order, when no row has others waiting", () => {
    expect(sortNoteText("others_waiting", [{ othersWaitOnYou: false }, {}])).toBe(NO_OTHERS_WAITING_TEXT);
    expect(NO_OTHERS_WAITING_TEXT).toBe("Nothing is waiting on you from others");
    expect(sortNoteText("others_waiting", [{ othersWaitOnYou: true }])).toBeNull();
    expect(sortNoteText("newest", [])).toBeNull();
  });
});
