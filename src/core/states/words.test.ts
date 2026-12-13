/**
 * The state words themselves are checked by the scenario test against docs/states.md (no second copy here, CLAUDE.md
 * "State model"); this file keeps the helpers'.
 */
import { describe, expect, it } from "vitest";
import { type StageFacts, stageView } from "./model.js";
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

describe("the words every list and count shares", () => {
  it("words a document in a list from its stored state through the model", () => {
    expect(documentListWords({ reviewState: "draft", version: 1 })).toBe("Being written");
    expect(documentListWords({ reviewState: "draft", version: 3 })).toBe("Being revised");
    expect(documentListWords({ reviewState: "changes_requested", version: 2 })).toBe("Changes asked");
    expect(documentListWords({ reviewState: "changes_requested", version: 2, writing: true })).toBe("Being revised");
    expect(documentListWords({ reviewState: "in_review", version: 1 })).toBe("In review");
    expect(documentListWords({ reviewState: "approved", version: 1 })).toBe("Approved");
    // Stored rejected: an option or plan document lost a choice; any other goes back for a redo.
    expect(documentListWords({ reviewState: "rejected", version: 1, option: true })).toBe("Not chosen");
    expect(documentListWords({ reviewState: "rejected", version: 1 })).toBe("Changes asked");
    expect(documentListWords({ reviewState: "archived", version: 1 })).toBe("Archived");
    // docs/states.md: an option of an options stage, the chosen one, and a document its stage does not count.
    expect(documentListWords({ reviewState: "draft", version: 1, option: true, chosenDocumentId: null, id: "b" })).toBe(
      "Option · not chosen yet",
    );
    expect(documentListWords({ reviewState: "draft", version: 1, option: true, chosenDocumentId: "b", id: "b" })).toBe(
      "Chosen",
    );
    expect(documentListWords({ reviewState: "draft", version: 1, option: true, chosenDocumentId: "a", id: "b" })).toBe(
      "Not chosen",
    );
    expect(documentListWords({ reviewState: "in_review", version: 1, content: true })).toBe("Content · not in review");
    expect(documentListWords({ reviewState: "archived", version: 1, content: true })).toBe("Archived");
    // Taken out of its plan: Removed; rejected or archived keep their own words.
    expect(documentListWords({ reviewState: "approved", version: 1, removed: true })).toBe("Removed");
    expect(documentListWords({ reviewState: "rejected", version: 1, removed: true, option: true })).toBe("Not chosen");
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
