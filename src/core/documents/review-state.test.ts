import { describe, expect, it } from "vitest";
import {
  stateTextTone,
  docStateWords,
  offersFinish,
  offersSubmit,
  replacedByText,
  stateBadge,
  stateBadgeDetail,
  approvedCount,
  computeReviewState,
  forceCounts,
  hasReviewWork,
  isLocked,
  outcome,
  stateText,
  superState,
  REVIEW_STATES,
  overriddenReviewerIds,
  overrideSentence,
  type RuleInput,
  type RuleReviewer,
} from "./review-state.js";

const t = (s: number) => new Date(Date.UTC(2026, 10, 14, 12, 0, s));
const r = (id: string, verdict: RuleReviewer["verdict"], versionNumber: number | null, at = 1): RuleReviewer => ({
  id,
  verdict,
  versionNumber,
  verdictAt: verdict === "none" ? null : t(at),
});
const input = (over: Partial<RuleInput>): RuleInput => ({
  currentVersion: 4,
  reviewers: [],
  force: null,
  ...over,
});

describe("review state rule", () => {
  it("locks approved, rejected, replaced and archived only", () => {
    expect(["draft", "in_review", "changes_requested", "approved", "rejected", "archived"].map(isLocked)).toEqual([
      false,
      false,
      false,
      true,
      true,
      true,
    ]);
    expect(isLocked("finished")).toBe(false);
    expect(isLocked("replaced")).toBe(true);
  });

  it("maps every stored state to a super state and outcome", () => {
    expect(REVIEW_STATES.map((s) => [s, superState(s), outcome(s)])).toEqual([
      ["draft", "working", null],
      ["in_review", "waiting", null],
      ["changes_requested", "working", null],
      ["approved", "closed", "accepted"],
      ["rejected", "closed", "declined"],
      ["archived", "archived", null],
      ["finished", "closed", "finished"],
      ["replaced", "closed", "replaced"],
    ]);
  });

  it("words the state for people", () => {
    expect(stateText("rejected", "choice")).toBe("Done · Not chosen");
    expect(stateText("rejected", "person")).toBe("Done · Declined");
    expect(stateText("finished", null)).toBe("Finished by author");
    expect(stateBadgeDetail("finished", null)).toBe("Its author finished it without asking for review.");
    expect(stateBadgeDetail("approved", null)).toBeNull();
    expect(stateText("in_review", null)).toBe("Waiting");
    expect(stateText("draft", null)).toBe("Working");
  });

  it("is in_review until every reviewer approved the current version", () => {
    expect(computeReviewState(input({ reviewers: [r("a", "none", null), r("b", "approved", 4)] }))).toBe("in_review");
    expect(computeReviewState(input({ reviewers: [r("a", "approved", 4), r("b", "approved", 4)] }))).toBe("approved");
  });

  it("counts verdicts on the current version only: an approval on v3 is waiting on v4", () => {
    const i = input({ reviewers: [r("a", "approved", 3), r("b", "approved", 4)] });
    expect(computeReviewState(i)).toBe("in_review");
    expect(approvedCount(i)).toBe(1);
  });

  it("changes requested on the current version wins over approvals; on an older version it does not count", () => {
    expect(computeReviewState(input({ reviewers: [r("a", "changes_requested", 4), r("b", "approved", 4)] }))).toBe(
      "changes_requested",
    );
    expect(computeReviewState(input({ reviewers: [r("a", "changes_requested", 3), r("b", "approved", 4)] }))).toBe(
      "in_review",
    );
  });

  it("a force on the current version approves over anything; a force on an older version does not", () => {
    const reviewers = [r("a", "changes_requested", 4), r("b", "none", null)];
    expect(computeReviewState(input({ reviewers, force: { versionNumber: 4, at: t(5) } }))).toBe("approved");
    expect(computeReviewState(input({ reviewers, force: { versionNumber: 3, at: t(5) } }))).toBe("changes_requested");
  });

  it("a removed reviewer no longer counts: the rest decide", () => {
    expect(computeReviewState(input({ reviewers: [r("b", "approved", 4)] }))).toBe("approved");
  });

  it("no reviewers is in_review (submit refuses an empty list before this)", () => {
    expect(computeReviewState(input({ reviewers: [] }))).toBe("in_review");
  });

  it("after a reopen (a new version), the approvals and force on the approved version stop counting", () => {
    const approved = input({
      reviewers: [r("a", "approved", 4), r("b", "approved", 4)],
      force: { versionNumber: 4, at: t(5) },
    });
    expect(computeReviewState(approved)).toBe("approved");
    const reopened = { ...approved, currentVersion: 5 };
    expect(computeReviewState(reopened)).toBe("in_review");
    expect(forceCounts(reopened)).toBe(false);
  });

  it("lists who a force overrides: missing, older and changes-requested verdicts", () => {
    const i = input({
      reviewers: [r("a", "approved", 4), r("b", "none", null), r("c", "approved", 3), r("d", "changes_requested", 4)],
    });
    expect(overriddenReviewerIds(i)).toEqual(["b", "c", "d"]);
  });

  it("words each override for the banner", () => {
    expect(overrideSentence("Sam", { verdict: "none", versionNumber: null }, 4)).toBe("Sam had not reviewed v4");
    expect(overrideSentence("Sam", { verdict: "approved", versionNumber: 3 }, 4)).toBe("Sam had not reviewed v4");
    expect(overrideSentence("Sam", { verdict: "changes_requested", versionNumber: 4 }, 4)).toBe(
      "Sam had requested changes on v4",
    );
    expect(overrideSentence(null, null, 4)).toBe("A removed reviewer had not reviewed v4");
  });
});

describe("hasReviewWork", () => {
  it("is true only for Waiting and for Working with changes requested", () => {
    const open = REVIEW_STATES.filter((s) => hasReviewWork(s));
    expect(open).toEqual(["in_review", "changes_requested"]);
  });
});

describe("list words (#721 WS, FR1)", () => {
  it("say Waiting for a send-back nobody works on and Carried forward for a carried stage", () => {
    expect(docStateWords("changes_requested")).toBe("Working · changes requested");
    expect(docStateWords("changes_requested", { changesWaiting: true })).toBe("Waiting · changes requested");
    expect(docStateWords("replaced")).toBe("Done · Replaced");
    expect(docStateWords("replaced", { carried: true })).toBe("Carried forward");
    expect(stateBadge("approved", { carried: true })).toBe("Done · Accepted");
    expect(docStateWords("mystery")).toBe("mystery");
  });
  it("name the replacement where it is known", () => {
    expect(replacedByText({ title: "Critique", carried: true })).toBe("Carried into Critique");
    expect(replacedByText({ title: "Plan v2", carried: false })).toBe("Done · Replaced by Plan v2");
  });
});

describe("actions that don't apply are not offered (#721 E2)", () => {
  it("no submit for a brief handed to its router, nor for a draft part of a document in review", () => {
    const can = { submit: true, finish: true };
    expect(offersSubmit({ state: "draft", can })).toBe(true);
    expect(offersSubmit({ state: "draft", can, partOfRound: true })).toBe(false);
    expect(offersSubmit({ state: "finished", can, routing: { handoff: { router: "r" } } })).toBe(false);
    expect(offersSubmit({ state: "finished", can, routing: { handoff: null } })).toBe(true);
    expect(offersSubmit({ state: "draft", can: { submit: false } })).toBe(false);
    expect(offersFinish({ state: "draft", can })).toBe(true);
    expect(offersFinish({ state: "draft", can, partOfRound: true })).toBe(false);
    expect(offersFinish({ state: "in_review", can })).toBe(false);
  });
});

describe("stateTextTone: a state's colour follows the words shown (Impeccable b2)", () => {
  it("ended work is muted, done is approved, a send-back is changes, waiting on people is review", () => {
    expect(stateTextTone("Stopped")).toBe("ended");
    expect(stateTextTone("Stopped · Carried into Critique")).toBe("ended");
    expect(stateTextTone("Parked")).toBe("ended");
    expect(stateTextTone("Removed")).toBe("ended");
    expect(stateTextTone("Archived")).toBe("ended");
    expect(stateTextTone("Not chosen")).toBe("ended");
    expect(stateTextTone("Done · Declined")).toBe("ended");
    expect(stateTextTone("Done · nothing accepted")).toBe("ended");
    expect(stateTextTone("Done · Accepted")).toBe("approved");
    expect(stateTextTone("Done")).toBe("approved");
    expect(stateTextTone("Finished by author · QA: Pass")).toBe("approved");
    expect(stateTextTone("Carried forward")).toBe("approved");
    expect(stateTextTone("Working · changes requested")).toBe("changes");
    expect(stateTextTone("Waiting · changes requested")).toBe("changes");
    expect(stateTextTone("In review · 1 of 3 verdicts in")).toBe("review");
    expect(stateTextTone("Waiting")).toBe("review");
    expect(stateTextTone("Working")).toBe("draft");
    expect(stateTextTone("With loop-critic")).toBe("draft");
  });
});
