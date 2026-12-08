import { describe, expect, it } from "vitest";
import {
  ageText,
  landsOnWaiting,
  myVerdictText,
  nextStageOf,
  nextStageText,
  othersNextText,
  othersStateText,
  waitingSummaryText,
} from "./waiting-summary-text.js";
import { usuallyNextText } from "./state.js";

const now = new Date("2026-12-05T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const summary = (needs: number, moving: number, reviewed: number, newest: string | null = "Proposal") => ({
  needs,
  newest: needs && newest ? { title: newest, askedAt: ago(3 * 3600_000) } : null,
  moving: Array.from({ length: moving }),
  reviewed: Array.from({ length: reviewed }),
});

describe("Waiting for me's top line", () => {
  it("says how many things need you and names the newest", () => {
    expect(waitingSummaryText(summary(1, 0, 0), now)).toBe("1 thing needs you. Newest: Proposal, 3h.");
    expect(waitingSummaryText(summary(3, 0, 0), now)).toBe("3 things need you. Newest: Proposal, 3h.");
  });

  it("nothing waiting: says so, and still counts your projects in progress", () => {
    expect(waitingSummaryText(summary(0, 0, 0), now)).toBe("Nothing needs you right now.");
    expect(waitingSummaryText(summary(0, 2, 0), now)).toBe(
      "Nothing needs you right now. 2 of your projects are in progress.",
    );
  });

  it("counts both sections in plain words, leaving out a part that is 0", () => {
    expect(waitingSummaryText(summary(2, 1, 0), now)).toBe(
      "2 things need you. Newest: Proposal, 3h. 1 of your projects is in progress.",
    );
    expect(waitingSummaryText(summary(2, 0, 1), now)).toBe(
      "2 things need you. Newest: Proposal, 3h. 1 document you reviewed is waiting for others.",
    );
    expect(waitingSummaryText(summary(2, 2, 1), now)).toBe(
      "2 things need you. Newest: Proposal, 3h. 2 of your projects are in progress; 1 document you reviewed is waiting for others.",
    );
    expect(waitingSummaryText(summary(1, 1, 3), now)).toBe(
      "1 thing needs you. Newest: Proposal, 3h. 1 of your projects is in progress; 3 documents you reviewed are waiting for others.",
    );
  });

  it("counts your own briefs first: one to finish, or one its router started nothing for (#721 proposal 1)", () => {
    const brief = (briefAsk: "finish" | "nothing") => ({ briefAsk });
    expect(waitingSummaryText({ ...summary(0, 0, 0), briefs: [brief("finish")] }, now)).toBe(
      "1 thing needs you: your brief to finish.",
    );
    expect(waitingSummaryText({ ...summary(1, 1, 0), briefs: [brief("finish")] }, now)).toBe(
      "2 things need you: your brief to finish and 1 more. Newest: Proposal, 3h. 1 of your projects is in progress.",
    );
    expect(waitingSummaryText({ ...summary(0, 0, 0), briefs: [brief("nothing")] }, now)).toBe(
      "1 thing needs you: your brief to hand again.",
    );
    expect(waitingSummaryText({ ...summary(0, 0, 0), briefs: [brief("finish"), brief("nothing")] }, now)).toBe(
      "2 things need you: 2 of your briefs.",
    );
  });

  it("ages as the page's comments do", () => {
    expect(ageText(ago(10_000), now)).toBe("just now");
    expect(ageText(ago(5 * 60_000), now)).toBe("5m");
    expect(ageText(ago(3 * 3600_000), now)).toBe("3h");
    expect(ageText(ago(2 * 86400_000), now)).toBe("2d");
    expect(ageText(new Date("2026-11-01T00:00:00Z"), now)).toBe("2026-11-01");
  });
});

describe("Waiting for others' rows", () => {
  const row = (over: Partial<Parameters<typeof othersStateText>[0]> = {}) => ({
    approvedBy: [],
    requestedBy: [],
    waitingFor: [],
    router: null,
    ...over,
  });

  it("says the viewer's verdict with its version", () => {
    expect(myVerdictText("approved", 3)).toBe("You approved v3");
    expect(myVerdictText("changes_requested", 2)).toBe("You requested changes on v2");
  });

  it("says the other reviewers' state in the review panel's words", () => {
    expect(othersStateText(row({ requestedBy: ["Lee Reviewer"], waitingFor: ["Priya Reviewer"] }))).toBe(
      "Lee Reviewer requested changes · waiting for Priya Reviewer",
    );
    expect(othersStateText(row({ approvedBy: ["Sam"], waitingFor: ["Lee", "Priya"] }))).toBe(
      "Sam approved · waiting for Lee and Priya",
    );
    expect(othersStateText(row())).toBe("");
  });

  it("names the router only once every verdict is in, without promising what it starts", () => {
    expect(othersNextText(row({ router: "feature-router" }))).toBe("feature-router decides what comes next.");
    expect(othersNextText(row({ router: "feature-router", waitingFor: ["Priya"] }))).toBe("");
    expect(othersNextText(row())).toBe("");
  });

  it("never says what usually comes next on a row that was sent back (P2, SC7)", () => {
    expect(othersNextText(row({ usuallyNext: "Critique" }))).toContain(usuallyNextText("Critique"));
    expect(othersNextText(row({ usuallyNext: "Critique", requestedBy: ["Lee Reviewer"] }))).not.toContain(
      "Usually next",
    );
    expect(othersNextText(row({ usuallyNext: "Critique", verdict: "changes_requested" }))).not.toContain(
      "Usually next",
    );
  });
});

describe("the index's landing tab", () => {
  const list = (waiting: number, moving: number, reviewed: number) => ({
    counts: { waiting },
    summary: { moving: Array.from({ length: moving }), reviewed: Array.from({ length: reviewed }) },
  });
  it("Waiting for me when something asks you, or a quiet section has rows; else Active", () => {
    expect(landsOnWaiting(list(1, 0, 0))).toBe(true);
    expect(landsOnWaiting(list(0, 1, 0))).toBe(true);
    expect(landsOnWaiting(list(0, 0, 1))).toBe(true);
    expect(landsOnWaiting(list(0, 0, 0))).toBe(false);
    expect(landsOnWaiting({ counts: { waiting: 0 } })).toBe(false);
  });
  it("Waiting for me when a review you owed was closed with its work (#721 R6-4)", () => {
    expect(landsOnWaiting({ counts: { waiting: 0 }, summary: { moving: [], reviewed: [], closed: [{}] } })).toBe(true);
  });
});

describe("Waiting for others: the router line", () => {
  const r = { approvedBy: [], requestedBy: [], waitingFor: [], router: "feature-router" };
  it("starts soon during the last verdict's settle window, then decides what comes next", () => {
    expect(othersNextText({ ...r, routerStartsSoon: true })).toBe("feature-router starts in about a minute.");
    expect(othersNextText(r)).toBe("feature-router decides what comes next.");
    expect(othersNextText({ ...r, waitingFor: ["Lee"], routerStartsSoon: true })).toBe("");
  });
});

describe("an agent at work on the next stage (#721 CG)", () => {
  const mark = (
    kind: "deciding" | "next" | "revising",
    agentName: string,
    over: { status?: "starting" | "working" | "failed"; published?: boolean; startedAt?: Date } = {},
  ) => ({
    // The live run (a subagent, say) has its own name and time: the line names the top-level run's (stage).
    agentName: "some-subagent",
    startedAt: ago(10_000),
    status: over.status ?? ("working" as const),
    stage: { kind, agentName, startedAt: over.startedAt ?? ago(3 * 60_000), published: over.published ?? false },
  });
  it("names the router deciding, the agent it started (with when), or the writer revising, from the run tree", () => {
    expect(nextStageText(nextStageOf(mark("deciding", "feature-router"))!, now)).toBe("Choosing what starts next…");
    expect(nextStageText(nextStageOf(mark("next", "loop-critic", { status: "starting" }))!, now)).toBe(
      "loop-critic is writing the next stage · started 3 min ago",
    );
    expect(nextStageText(nextStageOf(mark("revising", "pm-writer"))!, now)).toBe(
      "pm-writer is working · started 3 min ago",
    );
  });
  it("is gone once the next document exists, for a failed run, and with no mark", () => {
    expect(nextStageOf(mark("next", "loop-critic", { published: true }))).toBeNull();
    expect(nextStageOf(mark("next", "loop-critic", { status: "failed" }))).toBeNull();
    expect(nextStageOf(null)).toBeNull();
    expect(nextStageOf({ agentName: "x", startedAt: now, status: "working" })).toBeNull();
    expect(nextStageText({ agentName: "loop-critic", startedAt: now.toISOString(), kind: "next" }, now)).toBe(
      "loop-critic is writing the next stage · started just now",
    );
  });
});
