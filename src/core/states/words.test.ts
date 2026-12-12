/**
 * The words per state (spec section 12), from the state model's view.
 */
import { describe, expect, it } from "vitest";
import { type DocumentFacts, type StageFacts, stageView } from "./model.js";
import {
  lockedLine,
  waitingForLine,
  approvedCount,
  childProjectsDone,
  documentListWords,
  ownReviewHeadline,
  projectWords,
  shortDate,
  stagePosition,
  stageWords,
} from "./words.js";

const doc = (over: Partial<DocumentFacts> = {}): DocumentFacts => ({
  id: "d1",
  reviewState: "draft",
  version: 1,
  run: { agent: "feature-writer", status: "running" },
  reviewers: [],
  ...over,
});
const lp = (lee: "approved" | "changes_requested" | null, priya: "approved" | "changes_requested" | null) => [
  { id: "lee", name: "Lee", verdict: lee },
  { id: "priya", name: "Priya", verdict: priya },
];
const stage = (over: Partial<StageFacts> = {}): StageFacts => ({
  shape: "single",
  started: true,
  outcome: null,
  nextStageLabel: null,
  chosenDocumentId: null,
  counted: [doc()],
  options: [],
  children: [],
  owner: { id: "dana", name: "Dana" },
  router: "feature-router",
  markers: { update: null, parked: null, issueToConfirm: false },
  ...over,
});
const words = (over: Partial<StageFacts> = {}) => stageWords("Directions", stageView(stage(over)));

describe("stageWords", () => {
  it("being written", () => {
    expect(words()).toMatchObject({
      page: { headline: "Being written", line: "feature-writer is writing v1", markers: [] },
      work: "Directions · being written · feature-writer",
      projects: "Directions · writing",
      mcp: { code: "being_written", markers: [] },
    });
  });

  it("in review", () => {
    const w = words({ counted: [doc({ reviewState: "in_review", run: null, reviewers: lp("approved", null) })] });
    expect(w.page).toMatchObject({ headline: "In review · 1 of 2 approved", line: "Waiting for Priya" });
    expect(w.work).toBe("Directions · in review · waiting for Priya");
    expect(w.projects).toBe("Directions · in review");
  });

  it("changes asked, with a reviewer left and once all have answered", () => {
    const asked = doc({ reviewState: "changes_requested", run: null, reviewers: lp(null, "changes_requested") });
    expect(words({ counted: [asked] }).page.line).toBe("Priya asked for changes. Goes back for v2 once Lee answers.");
    expect(words({ counted: [asked] }).work).toBe("Directions · changes asked · waiting for Lee");
    const all = { ...asked, reviewers: lp("approved", "changes_requested") };
    expect(words({ counted: [all] }).page.line).toBe("Priya asked for changes. Goes back for v2.");
    expect(words({ counted: [all] }).work).toBe("Directions · changes asked · going back for v2");
  });

  it("being revised names the version being written", () => {
    const revising = doc({ reviewState: "changes_requested", run: { agent: "feature-writer", status: "running" } });
    expect(words({ counted: [revising] }).page).toMatchObject({
      headline: "Being revised · v2",
      line: "feature-writer is writing v2",
    });
    expect(words({ counted: [doc({ version: 2 })] }).page.headline).toBe("Being revised · v2");
  });

  it("choosing, approved, moved on, last stage done", () => {
    const approved = doc({ reviewState: "approved", run: null });
    const choosing = words({ shape: "options", counted: [approved], options: [doc(), doc(), doc()] });
    expect(choosing.page).toMatchObject({ headline: "Choosing", line: "Pick one of 3 directions" });
    expect(choosing.work).toBe("Directions · choosing · waiting for Dana");
    const picking = words({ counted: [approved] });
    expect(picking.page).toMatchObject({
      headline: "Approved · picking next step",
      line: "feature-router is choosing what comes next",
    });
    expect(picking.projects).toBe("Directions ✓ · next…");
    const moved = words({ counted: [approved], outcome: "moved_on", nextStageLabel: "Critique" });
    expect(moved).toMatchObject({
      page: { headline: "Approved · moved on to Critique →", line: null },
      work: "Done: Directions · moved on to Critique",
      projects: "Directions ✓ → Critique",
      mcp: { code: "moved_on" },
    });
    expect(words({ counted: [approved], outcome: "last_done" }).projects).toBe("Done");
  });

  it("a loose approved set is simply done", () => {
    const w = words({ counted: [doc({ reviewState: "approved", run: null })], loose: true });
    expect(w).toMatchObject({
      work: "Done: Directions · approved",
      projects: "Directions ✓",
      mcp: { code: "approved" },
    });
  });

  it("ended by a person", () => {
    const w = words({ outcome: "ended", ended: { by: "Frank", kind: "stopped", reason: "Out of scope" } });
    expect(w.page).toMatchObject({ headline: "Ended · stopped by Frank", line: "Out of scope" });
    expect(w.work).toBe("Done: Directions · stopped by Frank");
    expect(w.projects).toBe("Ended");
    const done = words({ outcome: "ended", ended: { by: "Dana", kind: "marked_done", reason: null } });
    expect(done.page.headline).toBe("Ended · project marked done by Dana");
  });

  it("not run and waiting on children", () => {
    expect(words({ started: false })).toMatchObject({ work: "Directions · not run", projects: "○ Directions" });
    const kids = words({ shape: "children", counted: [], children: ["done", "open", "open"] });
    expect(kids.work).toBe("Directions · 1 of 3 done");
    expect(kids.projects).toBe("Waiting on 2 tickets");
  });

  it("markers add a page line, suffixes and MCP codes", () => {
    const failed = words({ counted: [doc({ run: { agent: "feature-writer", status: "failed" } })] });
    expect(failed.page.markers).toEqual(["The last run failed. Retry, or end the stage."]);
    expect(failed.work).toBe("Directions · being written · feature-writer · run failed");
    expect(failed.mcp.markers).toEqual(["run_failed"]);
    const now = new Date("2026-12-11T12:00:00Z");
    const until = new Date("2026-12-14T12:00:00Z");
    const parked = stageWords(
      "Directions",
      stageView(stage({ markers: { update: null, parked: { until, by: "Dana" }, issueToConfirm: false } })),
      now,
    );
    expect(parked.page.markers).toEqual(["Parked by Dana · until Mon"]);
    expect(parked.projects).toBe("Parked");
    expect(parked.mcp.markers).toEqual(["parked"]);
    // On or after its date it is back with the owner: pick it up or extend.
    const later = new Date("2026-12-15T12:00:00Z");
    const due = stageWords(
      "Directions",
      stageView(stage({ markers: { update: null, parked: { until, by: "Dana" }, issueToConfirm: false } }), later),
      later,
    );
    expect(due.page.markers).toEqual(["Parked by Dana · until Dec 14 · pick it up or extend"]);
    expect(due.work).toBe("Directions · being written · feature-writer · parked until Dec 14 · pick it up or extend");
    expect(due.projects).toBe("Parked");
  });

  it("short dates", () => {
    const now = new Date("2026-12-11T12:00:00Z");
    expect(shortDate(new Date("2026-12-14T12:00:00Z"), now)).toBe("Mon");
    expect(shortDate(new Date("2027-01-05T12:00:00Z"), now)).toBe("Jan 5");
  });
});

describe("the words every list and count shares", () => {
  it("words a document in a list from its stored state through the model", () => {
    expect(documentListWords({ reviewState: "draft", version: 1 })).toBe("Being written");
    expect(documentListWords({ reviewState: "draft", version: 3 })).toBe("Being revised");
    expect(documentListWords({ reviewState: "changes_requested", version: 2 })).toBe("Changes asked");
    expect(documentListWords({ reviewState: "changes_requested", version: 2, writing: true })).toBe("Being revised");
    expect(documentListWords({ reviewState: "in_review", version: 1 })).toBe("In review");
    expect(documentListWords({ reviewState: "approved", version: 1 })).toBe("Approved");
    expect(documentListWords({ reviewState: "rejected", version: 1 })).toBe("Not chosen");
    expect(documentListWords({ reviewState: "archived", version: 1 })).toBe("Archived");
    // Taken out of its plan: Removed; rejected or archived keep their own words.
    expect(documentListWords({ reviewState: "approved", version: 1, removed: true })).toBe("Removed");
    expect(documentListWords({ reviewState: "rejected", version: 1, removed: true })).toBe("Not chosen");
  });

  it("words a document's own review headline, with the count once it is in review", () => {
    const r = { version: 4, approved: 1, total: 2 };
    expect(ownReviewHeadline({ ...r, reviewState: "in_review" })).toBe("In review · v4 · 1 of 2 approved");
    expect(ownReviewHeadline({ ...r, reviewState: "changes_requested" })).toBe("Changes asked · v4 · 1 of 2 approved");
    expect(ownReviewHeadline({ ...r, reviewState: "draft", total: 0 })).toBe("Being revised · v4");
    expect(ownReviewHeadline({ ...r, reviewState: "approved" })).toBe("Approved · v4 · 1 of 2 approved");
    expect(
      ownReviewHeadline({
        ...r,
        reviewState: "approved",
        forced: { byName: "Chris", notes: ["Sam had not reviewed v4"] },
      }),
    ).toBe("Approved (forced by Chris) · Sam had not reviewed v4");
  });

  it("words counts, a project's line and a stage's place", () => {
    expect(approvedCount(2, 3)).toBe("2 of 3 approved");
    expect(childProjectsDone(1, 1)).toBe("1 of 1 child project done");
    expect(childProjectsDone(0, 2)).toBe("0 of 2 child projects done");
    expect(stagePosition(2, 4)).toBe("stage 2 of 4");
    expect(projectWords("open", null)).toBe("Open");
    expect(projectWords("ended", "Dana")).toBe("Ended · by Dana");
  });
});

describe("review sentences", () => {
  it("names who a document in no set still waits for", () => {
    expect(waitingForLine("In review · v1 · 0 of 2 approved", ["Lee", "Priya"])).toBe(
      "In review · v1 · 0 of 2 approved. Waiting for Lee, Priya.",
    );
    expect(waitingForLine("Approved · v2", [])).toBe("Approved · v2");
  });
  it("says a locked page is locked, and what the viewer may do", () => {
    const base = { stateWords: "Approved", version: 2, archived: false, inStage: false, agentName: null };
    expect(lockedLine({ ...base, canAct: false })).toEqual({
      text: "Approved (v2) and locked. To change it, ask someone who can edit it to reopen it.",
      after: null,
    });
    expect(lockedLine({ ...base, canAct: false, inStage: true }).text).toBe("Approved (v2) and locked.");
    expect(lockedLine({ ...base, archived: true, stateWords: "Archived", canAct: false }).text).toBe(
      "Archived (v2) and locked. To change it, ask its owner to unarchive it.",
    );
    expect(lockedLine({ ...base, canAct: true, agentName: "pm-x" })).toEqual({
      text: "Approved (v2). It's locked, so it can't be edited or sent to pm-x.",
      after: " to make changes.",
    });
  });
});
