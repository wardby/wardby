import { describe, expect, it } from "vitest";
import { indexStageTitle, indexStageTooltip, issueViewTitle, setNameTooltip, stageIndex } from "./stage-title.js";

describe("stage titles (#721)", () => {
  it("the issue view titles a staged set by its stage, the set name beside it; an unstaged set by its name", () => {
    expect(issueViewTitle({ title: "expense-hub-design", stage: "Design" })).toEqual({
      title: "Design",
      setName: "expense-hub-design",
    });
    expect(issueViewTitle({ title: "expense-hub-design", stage: null })).toEqual({
      title: "expense-hub-design",
      setName: null,
    });
    expect(setNameTooltip("expense-hub-design")).toBe("Set: expense-hub-design");
  });
  it("the index leads with the stage, then the set name without a trailing repeat of it", () => {
    expect(indexStageTitle({ title: "card-on-file-checkout-build", stage: "Build" })).toEqual({
      stage: "Build",
      setName: "card-on-file-checkout",
    });
    // A multi-word stage, any case and separator.
    expect(indexStageTitle({ title: "Checkout: user research", stage: "User Research" })).toEqual({
      stage: "User Research",
      setName: "Checkout",
    });
    // Only a trailing repeat is dropped; a name that is only the stage leaves no name.
    expect(indexStageTitle({ title: "build-checkout", stage: "Build" })).toEqual({
      stage: "Build",
      setName: "build-checkout",
    });
    expect(indexStageTitle({ title: "design", stage: "Design" })).toEqual({ stage: "Design", setName: null });
    expect(indexStageTitle({ title: "expense-hub-notes", stage: null })).toBeNull();
    expect(indexStageTooltip("Build", "card-on-file-checkout-build")).toBe(
      "Stage: Build · Set: card-on-file-checkout-build",
    );
  });
  it("a stage's place in loopStages ignores case; one no longer declared has none", () => {
    expect(stageIndex("design", ["Epic", "Design"])).toBe(1);
    expect(stageIndex("QA", ["Epic", "Design"])).toBeNull();
    expect(stageIndex(null, ["Epic"])).toBeNull();
  });
});

describe("set names as words (#721 D1)", () => {
  it("a slug reads as words; a name already in words, or with other punctuation, is kept", async () => {
    const { readableSetName } = await import("./stage-title.js");
    expect(readableSetName("card-on-file-checkout")).toBe("card on file checkout");
    expect(readableSetName("weekend_delivery__slots")).toBe("weekend delivery slots");
    expect(readableSetName("Q4 plan: pricing")).toBe("Q4 plan: pricing");
    expect(readableSetName("-lead-")).toBe("lead");
  });
});
