import { describe, expect, it } from "vitest";
import { coarseChild, coarseLabel } from "./state.js";

describe("coarseChild", () => {
  const base = { storyDone: true, plan: "none", building: false, pr: "none" } as const;
  it("walks story, plan, building, PR open, merged", () => {
    expect(coarseChild({ ...base, storyDone: false })).toBe("story");
    expect(coarseChild({ ...base, plan: "none" })).toBe("plan");
    expect(coarseChild({ ...base, plan: "review" })).toBe("plan");
    expect(coarseChild({ ...base, plan: "approved" })).toBe("plan");
    expect(coarseChild({ ...base, building: true })).toBe("building");
    expect(coarseChild({ ...base, plan: "approved", building: true })).toBe("building");
    expect(coarseChild({ ...base, plan: "approved", building: true, pr: "open" })).toBe("pr_open");
    expect(coarseChild({ ...base, plan: "approved", pr: "merged" })).toBe("merged");
  });
  it("a PR outranks earlier signals", () => {
    expect(coarseChild({ storyDone: false, plan: "none", building: false, pr: "open" })).toBe("pr_open");
    expect(coarseChild({ storyDone: false, plan: "none", building: false, pr: "merged" })).toBe("merged");
  });
  it("labels", () => {
    expect((["story", "plan", "building", "pr_open", "merged"] as const).map(coarseLabel)).toEqual([
      "story",
      "plan",
      "building",
      "PR open",
      "merged",
    ]);
  });
});
