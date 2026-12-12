/**
 * The state words themselves are checked by the scenario test against docs/states.md (no second copy here, CLAUDE.md
 * "State model"); this file keeps the helpers'.
 */
import { describe, expect, it } from "vitest";
import { shortDate } from "./words.js";

describe("shortDate", () => {
  it("short dates", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(shortDate(new Date("2026-12-14T12:00:00Z"), now)).toBe("Mon");
    expect(shortDate(new Date("2027-01-05T12:00:00Z"), now)).toBe("Jan 5");
  });
});
