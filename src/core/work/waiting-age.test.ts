import { describe, expect, it } from "vitest";
import { waitingSince, workingDaysBetween } from "./waiting-age.js";

describe("workingDaysBetween", () => {
  it("friday_to_monday_is_one", () => {
    // Fri 2026-12-04 to Mon 2026-12-07: only Monday is a working day after Friday.
    expect(workingDaysBetween(new Date("2026-12-04T15:00:00Z"), new Date("2026-12-07T15:00:00Z"), "UTC")).toBe(1);
  });

  it("same_day_is_zero", () => {
    expect(workingDaysBetween(new Date("2026-12-02T01:00:00Z"), new Date("2026-12-02T23:00:00Z"), "UTC")).toBe(0);
  });

  it("invalid_timezone_falls_back_to_utc", () => {
    const start = new Date("2026-12-01T10:00:00Z");
    const now = new Date("2026-12-04T10:00:00Z");
    expect(workingDaysBetween(start, now, "Not/AZone")).toBe(workingDaysBetween(start, now, "UTC"));
    expect(workingDaysBetween(start, now, "Not/AZone")).toBe(3);
  });

  it("dst_week_counts_five_days", () => {
    // America/New_York springs forward on Sunday 2026-03-08: Mon 03-02 to Mon 03-09 is five working days.
    expect(
      workingDaysBetween(new Date("2026-03-02T15:00:00Z"), new Date("2026-03-09T15:00:00Z"), "America/New_York"),
    ).toBe(5);
  });

  it("uses the local date, not the UTC one", () => {
    // 2026-12-05T03:00Z is still Friday 2026-12-04 evening in New York; 2026-12-07T15:00Z is Monday there.
    expect(
      workingDaysBetween(new Date("2026-12-05T03:00:00Z"), new Date("2026-12-07T15:00:00Z"), "America/New_York"),
    ).toBe(1);
  });
});

describe("waitingSince", () => {
  it("returns the latest event into in_review, or null", () => {
    const e = (kind: string, toState: string, iso: string) => ({ kind, toState, createdAt: new Date(iso) });
    expect(
      waitingSince([
        e("submitted", "in_review", "2026-12-01T00:00:00Z"),
        e("changes_requested", "changes_requested", "2026-12-02T00:00:00Z"),
        e("revised", "in_review", "2026-12-03T00:00:00Z"),
      ]),
    ).toEqual(new Date("2026-12-03T00:00:00Z"));
    expect(waitingSince([e("approved", "approved", "2026-12-02T00:00:00Z")])).toBeNull();
    expect(waitingSince([])).toBeNull();
  });
});
