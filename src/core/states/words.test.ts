/**
 * The state words themselves are checked by the scenario test against docs/states.md (no second copy here, CLAUDE.md
 * "State model"); this file keeps the helpers'.
 */
import { describe, expect, it } from "vitest";
import { stageView, type StageFacts } from "./model.js";
import { shortDate, stageWords } from "./words.js";

describe("shortDate", () => {
  it("short dates", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(shortDate(new Date("2026-12-14T12:00:00Z"), now)).toBe("Mon");
    expect(shortDate(new Date("2027-01-05T12:00:00Z"), now)).toBe("Jan 5");
    // A date in the past week also reads as its weekday ("was due Sat").
    expect(shortDate(new Date("2026-12-05T12:00:00Z"), now)).toBe("Sat");
    expect(shortDate(new Date("2026-12-01T12:00:00Z"), now)).toBe("Dec 1");
  });
});

describe("stageWords", () => {
  it("a forced approval that skipped nobody names no skipped list", () => {
    const facts: StageFacts = {
      shape: "single",
      started: true,
      outcome: null,
      nextStageLabel: null,
      chosenDocumentId: null,
      counted: [{ id: "d1", reviewState: "approved", version: 1, run: null, reviewers: [] }],
      options: [],
      children: [],
      owner: { id: "dana", name: "Dana" },
      router: "router",
      markers: { update: null, parked: null, issueToConfirm: null },
    };
    const view = { ...stageView(facts), forced: { by: "Dana", skipped: [] } };
    expect(stageWords("Directions", view).label).not.toContain("( skipped)");
    expect(stageWords("Directions", view).label).toMatch(/^Approved without waiting by Dana · /);
  });
});
