import { describe, expect, it } from "vitest";
import { optionGroup } from "../documents/option-family.js";
import { coarseChild, coarseLabel, setState, type DocState, type WorkDoc } from "./state.js";

let n = 0;
function doc(state: DocState, option: string | null = null, extra: Partial<WorkDoc> = {}): WorkDoc {
  n += 1;
  return {
    id: `d${n}`,
    title: `Doc ${n}`,
    kind: "document",
    state,
    option,
    version: 1,
    updatedAt: new Date(0),
    readable: true,
    ...extra,
  };
}

describe("setState", () => {
  it("all draft", () => {
    const s = setState([doc("draft"), doc("draft")], optionGroup);
    expect(s).toMatchObject({ summary: "Draft", tone: "draft", done: false, archived: false });
    expect(s.progress).toEqual({ approved: 0, total: 2 });
  });
  it("one of two approved, other in review", () => {
    const s = setState([doc("approved"), doc("in_review")], optionGroup);
    expect(s).toMatchObject({ summary: "In review 1 of 2", tone: "review", done: false });
    expect(s.progress).toEqual({ approved: 1, total: 2 });
  });
  it("changes requested wins", () => {
    const s = setState([doc("in_review"), doc("changes_requested")], optionGroup);
    expect(s).toMatchObject({ summary: "Changes requested", tone: "changes" });
  });
  it("open option group", () => {
    const s = setState([doc("in_review", "wireframes-a"), doc("in_review", "wireframes-b")], optionGroup);
    expect(s).toMatchObject({ summary: "Choosing A · B", tone: "choose", done: false });
    expect(s.progress).toEqual({ approved: 0, total: 1 });
  });
  it("chosen group", () => {
    const s = setState(
      [doc("rejected", "wireframes-a"), doc("approved", "wireframes-b"), doc("rejected", "wireframes-c")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Approved · chose B", tone: "approved", done: true });
    expect(s.progress).toEqual({ approved: 1, total: 1 });
  });
  it("chosen group beside an approved plain document", () => {
    const s = setState(
      [doc("approved"), doc("approved", "wireframes-a"), doc("rejected", "wireframes-b")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Approved · chose A", done: true });
    expect(s.progress).toEqual({ approved: 2, total: 2 });
  });
  it("a group with every alternative rejected is a dead end", () => {
    const dead = [doc("rejected", "wireframes-a"), doc("rejected", "wireframes-b")];
    expect(setState(dead, optionGroup)).toMatchObject({ summary: "Rejected", tone: "changes", done: false });
    const s = setState([doc("approved"), ...dead], optionGroup);
    expect(s).toMatchObject({ done: true, progress: { approved: 1, total: 1 } });
  });
  it("a chosen group with an alternative reopened in review is a choice again", () => {
    const s = setState(
      [doc("in_review", "wireframes-a"), doc("rejected", "wireframes-b"), doc("approved", "wireframes-c")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Choosing A · C", tone: "choose", done: false });
    expect(s.progress).toEqual({ approved: 0, total: 1 });
  });
  it("a chosen group with an alternative reopened for changes asks for changes", () => {
    const s = setState(
      [doc("changes_requested", "wireframes-a"), doc("approved", "wireframes-c"), doc("archived", "wireframes-d")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Changes requested", tone: "changes", done: false });
    expect(s.progress).toEqual({ approved: 0, total: 1 });
  });
  it("a chosen group whose alternatives are rejected or archived stays decided", () => {
    const s = setState(
      [doc("rejected", "wireframes-a"), doc("archived", "wireframes-b"), doc("approved", "wireframes-c")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Approved · chose C", tone: "approved", done: true });
  });
  it("all approved", () => {
    expect(setState([doc("approved")], optionGroup)).toMatchObject({ summary: "Approved", done: true });
  });
  it("all archived", () => {
    const s = setState([doc("archived"), doc("archived")], optionGroup);
    expect(s.archived).toBe(true);
    expect(s.done).toBe(false);
  });
  it("ignores archived and unreadable documents", () => {
    const s = setState([doc("approved"), doc("archived"), doc("draft", null, { readable: false })], optionGroup);
    expect(s).toMatchObject({ done: true, archived: false });
  });
  it("empty set is a draft", () => {
    expect(setState([], optionGroup)).toMatchObject({ summary: "Draft", done: false, archived: false });
  });
});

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
