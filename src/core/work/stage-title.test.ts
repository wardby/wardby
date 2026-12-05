import { describe, expect, it } from "vitest";
import { issueViewTitle, setNameTooltip, stageChipText, stageIndex } from "./stage-title.js";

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
  it("the index keeps the set name and shows the stage as a chip", () => {
    expect(stageChipText({ stage: "QA" })).toBe("QA");
    expect(stageChipText({ stage: null })).toBeNull();
  });
  it("a stage's place in loopStages ignores case; one no longer declared has none", () => {
    expect(stageIndex("design", ["Epic", "Design"])).toBe(1);
    expect(stageIndex("QA", ["Epic", "Design"])).toBeNull();
    expect(stageIndex(null, ["Epic"])).toBeNull();
  });
});
