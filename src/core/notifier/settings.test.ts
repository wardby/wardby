import { describe, expect, it } from "vitest";
import { batchDue, checkBatching } from "./settings.js";

describe("notifier batching", () => {
  it("takes an interval or times of day, not both, within limits", () => {
    expect(checkBatching({})).toEqual({ everyMinutes: 15, at: [] });
    expect(checkBatching({ everyMinutes: 60 })).toEqual({ everyMinutes: 60, at: [] });
    expect(checkBatching({ at: ["17:00", "09:00", "09:00"] })).toEqual({ everyMinutes: null, at: ["09:00", "17:00"] });
    expect(checkBatching({ everyMinutes: 4 })).toContain("from 5 to 1440");
    expect(checkBatching({ everyMinutes: 30, at: ["09:00"] })).toContain("not both");
    expect(checkBatching({ at: ["9am"] })).toContain('"9am"');
  });

  it("is due once the interval has passed since the last batch", () => {
    const last = new Date("2026-12-11T10:00:00Z");
    const n = { everyMinutes: 15, at: [], lastBatchAt: last };
    expect(batchDue(n, "UTC", new Date("2026-12-11T10:14:00Z"))).toBe(false);
    expect(batchDue(n, "UTC", new Date("2026-12-11T10:15:00Z"))).toBe(true);
  });

  it("is due when a time of day in the agent's timezone passed since the last batch", () => {
    const n = { everyMinutes: null, at: ["09:00", "17:00"], lastBatchAt: new Date("2026-12-11T08:00:00Z") };
    expect(batchDue(n, "UTC", new Date("2026-12-11T08:59:00Z"))).toBe(false);
    expect(batchDue(n, "UTC", new Date("2026-12-11T09:01:00Z"))).toBe(true);
    // 09:00 in New York is 14:00 UTC.
    expect(batchDue(n, "America/New_York", new Date("2026-12-11T13:00:00Z"))).toBe(false);
    expect(batchDue(n, "America/New_York", new Date("2026-12-11T14:01:00Z"))).toBe(true);
  });
});
