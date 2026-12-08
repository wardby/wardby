/**
 * The one state line (#721 proposal 2, state.ts documentStateLine): each situation of the naming table gives one
 * label and one sentence. Every surface reads this function (state-line.database.test.ts asserts they agree).
 */
import { describe, expect, it } from "vitest";
import { documentStateLine, type StateFacts } from "./state.js";

const now = new Date("2026-12-06T10:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);
const router = "feature-router";

/** The naming table: situation, facts, label, sentence. help/document-states.md publishes the same rows. */
const TABLE: [string, StateFacts, string, string | null][] = [
  [
    "routed, some verdicts in",
    {
      state: "changes_requested",
      changesWaiting: true,
      review: { router, given: 2, total: 3, owed: ["Priya"], changesBy: ["Lee"] },
    },
    "In review · 2 of 3 verdicts in",
    "Lee asked for changes. Waiting for Priya. Nothing starts until all three have given a verdict.",
  ],
  [
    "routed, none in yet",
    { state: "in_review", review: { router, given: 0, total: 3, owed: ["Sam", "Lee", "Priya"] } },
    "In review · 0 of 3 verdicts in",
    "Waiting for Sam, Lee and Priya. Nothing starts until all three have given a verdict.",
  ],
  [
    "routed, all in, settle window",
    { state: "changes_requested", changesWaiting: true, review: { router, given: 3, total: 3, settling: true } },
    "In review · all verdicts in",
    "The next step starts in about a minute.",
  ],
  [
    "routed, all in, one asked for changes (#721 R7-2: named, never hidden behind all verdicts in)",
    {
      state: "changes_requested",
      changesWaiting: true,
      review: { router, given: 3, total: 3, settling: true, changesBy: ["Frankie"] },
    },
    "In review · changes requested by Frankie",
    "The next step starts in about a minute.",
  ],
  [
    "routed, all in, router deciding",
    { state: "changes_requested", changesWaiting: true, review: { router, given: 3, total: 3 } },
    "In review · all verdicts in",
    "Choosing what starts next…",
  ],
  [
    "routed, all in, next stage's agent writing (the reviewed document keeps its label)",
    {
      state: "changes_requested",
      changesWaiting: true,
      review: { router, given: 3, total: 3 },
      nextAgent: { name: "loop-critic", stage: "Critique", startedAt: ago(2) },
      now,
    },
    "In review · all verdicts in",
    "The Critique is being written · started 2 min ago.",
  ],
  [
    "routed send-back, the agent revising it",
    {
      state: "changes_requested",
      review: { router, given: 3, total: 3 },
      withAgent: { name: "loop-explorer", startedAt: ago(1) },
      now,
    },
    "Being revised",
    "Being written · started 1 min ago.",
  ],
  [
    "draft an agent is writing",
    { state: "draft", withAgent: { name: "loop-critic", startedAt: ago(0) }, now },
    "Being written",
    "Being written · started just now.",
  ],
  [
    "stage carried",
    { state: "replaced", carried: true, carriedInto: "Critique" },
    "Carried into Critique",
    "Its points continue in the Critique. This document will not be revised.",
  ],
  [
    "carried, stage unknown to the list",
    { state: "replaced", carried: true },
    "Carried forward",
    "Its points continue in a later stage. This document will not be revised.",
  ],
  [
    "draft beside the document in review",
    { state: "draft", partOf: "Directions overview" },
    "Part of Directions overview",
    "Reviewed through Directions overview.",
  ],
  [
    "brief handed to its router",
    { state: "finished", handoff: { router, started: null } },
    "Sent on",
    "Choosing what starts next…",
  ],
  [
    "brief, first stage started",
    { state: "finished", handoff: { router, started: "Directions" } },
    "Sent on",
    "Sent to the team · Directions started.",
  ],
  [
    "brief, router started nothing",
    { state: "finished", handoff: { router, started: null, nothing: true } },
    // #721 R16 4.1: the step, a reason and a way forward; no agent name.
    "Nothing started",
    "Nothing started: no next stage was chosen. See the run in Routing details, add what it needs to the brief, then send it on again.",
  ],
  // Unrouted documents keep their states and wording.
  ["unrouted in review", { state: "in_review" }, "Waiting", null],
  ["unrouted send-back", { state: "changes_requested" }, "Working · changes requested", null],
  [
    "routed send-back nobody works on, round decided",
    { state: "changes_requested" },
    "Working · changes requested",
    null,
  ],
  [
    "sent back, but its router moved on (#721 R7-8): never Working",
    { state: "changes_requested", decision: "Moved on: critic is writing the Critique (feature-router decided)." },
    "Changes requested · moved on",
    "Moved on: critic is writing the Critique (feature-router decided).",
  ],
  ["finished without a router", { state: "finished" }, "Finished by author", null],
  ["real replacement", { state: "replaced", replacedByTitle: "v2 doc" }, "Done · Replaced by v2 doc", null],
  ["accepted", { state: "approved" }, "Done · Accepted", null],
  ["parked", { state: "in_review", workState: "parked" }, "Parked", null],
  ["completed", { state: "approved", workState: "completed" }, "Done", "No one is asked any more."],
  ["stopped", { state: "approved", workState: "stopped" }, "Stopped", "No one is asked any more."],
  [
    "stopped by a person, with their reason (#721 R15 1.8, D7)",
    { state: "approved", workState: "stopped", workStateBy: "Frank Owner", workStateReason: "not needed now" },
    "Stopped",
    "Stopped by Frank Owner: not needed now. No one is asked any more.",
  ],
  [
    "stopped while its review was open, the reason ending in its own full stop",
    { state: "in_review", workState: "stopped", workStateBy: "Frank Owner", workStateReason: "Scope changed." },
    "Stopped",
    "Stopped by Frank Owner: Scope changed. No one is asked any more: open reviews are no longer needed.",
  ],
  [
    "wrapped up by a person",
    { state: "approved", workState: "completed", workStateBy: "Frank Owner" },
    "Done",
    "Wrapped up by Frank Owner. No one is asked any more.",
  ],
  [
    "stopped so the stage is built again from a new version of its brief (critic round 14)",
    { state: "in_review", workState: "stopped", rebuilt: { stage: "Critique" } },
    "Stopped",
    "No one is asked any more: open reviews are no longer needed. It is being built again from a new version of its brief: work on the new Critique instead.",
  ],
  [
    "with a next stage declared, nothing happening",
    { state: "draft", usuallyNext: "Critique" },
    "Working",
    "Usually next: Critique.",
  ],
];

describe("documentStateLine: the naming table (#721 proposal 2)", () => {
  it.each(TABLE)("%s", (_situation, facts, label, sentence) => {
    const line = documentStateLine(facts);
    expect(line.label).toBe(label);
    expect(line.sentence).toBe(sentence);
  });

  it("never says Working or started nothing while verdicts are owed", () => {
    for (const [, facts] of TABLE.filter(([, f]) => f.review && f.review.given < f.review.total)) {
      const line = documentStateLine(facts);
      expect(line.label).not.toMatch(/Working|started nothing/);
      expect(line.sentence ?? "").not.toMatch(/started nothing|started no agent/);
    }
  });

  it("never puts With <agent> on a reviewed document whose agent writes the next stage", () => {
    const line = documentStateLine(TABLE[4][1]);
    expect(line.label).not.toMatch(/^With /);
  });

  it("a carried stage's outcome is carried, never replaced; the loop label goes last", () => {
    expect(documentStateLine({ state: "replaced", carried: true, carriedInto: "Critique" }).outcome).toBe("carried");
    expect(documentStateLine({ state: "replaced" }).outcome).toBe("replaced");
    expect(documentStateLine({ state: "finished", label: "QA: Fail" }).label).toBe("Finished by author · QA: Fail");
    expect(
      documentStateLine({ state: "replaced", carried: true, carriedInto: "Critique", label: "carried into critique" })
        .label,
    ).toBe("Carried into Critique");
  });
});

describe("what the router decided, the next stage, and the state in structure (#721 change 7)", () => {
  it("says each decision outcome first, about the work and the people, never the agents (#721 D8)", async () => {
    const { decisionText } = await import("./state.js");
    expect(decisionText(router, { kind: "moved_on", agent: "loop-critic", stage: "Critique" })).toBe(
      "Moved on: the Critique is being written.",
    );
    expect(decisionText(router, { kind: "sent_back", agent: "loop-explorer" })).toBe(
      "Sent back: a new version is being written.",
    );
    expect(decisionText(router, { kind: "waiting", who: ["Sam", "Priya"] })).toBe("Waiting for Sam and Priya.");
    expect(decisionText(router, { kind: "nothing" })).toBe("Nothing started after this.");
    expect(decisionText(router, { kind: "deciding" })).toBe("Choosing what starts next…");
    expect(decisionText(router, { kind: "started", agent: "loop-critic" })).toBe("Sent to the team.");
  });

  it("speaks in the past once the work is written, the project is over, or a person stopped it (#721 R15 1.1, 1.2)", async () => {
    const { decisionText } = await import("./state.js");
    // The next stage's agent has finished: past tense, never "is writing" on a Done page.
    expect(decisionText(router, { kind: "moved_on", agent: "loop-critic", stage: "Critique", written: true })).toBe(
      "Moved on: the Critique is written.",
    );
    // The last stage of the loop: the project is done, and nothing else will ask anyone.
    expect(decisionText(router, { kind: "nothing", end: { kind: "last" } })).toBe(
      "Last stage: the project is done. Nothing else will ask you.",
    );
    // A person stopped it: never "(router decided)".
    expect(decisionText(router, { kind: "nothing", end: { kind: "stopped", by: "Frank Owner" } })).toBe(
      "Stopped by Frank Owner.",
    );
    for (const d of [
      { kind: "moved_on", agent: "loop-critic", stage: "Critique", written: true },
      { kind: "nothing", end: { kind: "stopped", by: "Frank Owner" } },
      { kind: "sent_back", agent: "loop-explorer" },
    ] as const)
      expect(decisionText(router, d)).not.toMatch(/feature-router|loop-critic|loop-explorer|decided/);
  });

  it("keeps the agents' names for the Routing details (#721 D8)", async () => {
    const { decisionDetailText } = await import("./state.js");
    expect(decisionDetailText(router, { kind: "moved_on", agent: "loop-critic", stage: "Critique" })).toBe(
      "feature-router started loop-critic.",
    );
    expect(decisionDetailText(router, { kind: "deciding" })).toBe("feature-router is deciding.");
    expect(decisionDetailText(router, { kind: "nothing" })).toBe("feature-router started no agent.");
  });

  it("names the stage after this one, the first for a brief, and none after the last", async () => {
    const { nextLoopStage } = await import("./state.js");
    expect(nextLoopStage(["Directions", "Critique"], "directions")).toBe("Critique");
    expect(nextLoopStage(["Directions", "Critique"], null)).toBe("Directions");
    expect(nextLoopStage(["Directions", "Critique"], "Critique")).toBeNull();
    // A brief never reads "Usually next: Brief" (#721 R7-6): the stage after Brief when the loop declares it.
    expect(nextLoopStage(["Brief", "Directions", "Critique"], null)).toBe("Directions");
  });

  it("keeps titles and loop labels out of the structured label", async () => {
    const { stateBlock } = await import("./state.js");
    expect(stateBlock({ state: "draft", partOf: "Secret title" }).label).toBe("Part of the document in review");
    expect(stateBlock({ state: "finished", label: "QA: Fail" }).label).toBe("Finished by author");
    expect(
      stateBlock(
        { state: "replaced", carried: true, carriedInto: "Critique: some title" },
        { documentId: "d2", setId: "s2", stageLabel: "Critique" },
      ),
    ).toEqual({
      label: "Carried into Critique",
      super: "closed",
      outcome: "carried",
      carriedInto: { documentId: "d2", setId: "s2", stageLabel: "Critique" },
    });
  });
});

describe("a brief whose project ended reads the project's own end (#721 R15 1.3)", () => {
  const brief = (projectEnd: string) =>
    documentStateLine({
      state: "finished",
      handoff: {
        router: "feature-router",
        started: "Directions",
        stageStarted: true,
        projectDone: true,
        projectEnd,
        // The kind as stripEndText gives it with these words.
        projectEndKind: projectEnd === "Done" ? "done" : projectEnd === "Stopped" ? "stopped" : "ended",
      },
    });

  it("says the same end as the project page: Done, Stopped, or Ended with its count", () => {
    expect(brief("Done")).toMatchObject({
      label: "Done",
      sentence: "It started the Directions. The project is done: nothing more starts from it.",
    });
    expect(brief("Ended · 1 done, 1 stopped")).toMatchObject({
      label: "Ended · 1 done, 1 stopped",
      sentence: "It started the Directions. The project has ended: nothing more starts from it.",
    });
    expect(brief("Stopped")).toMatchObject({
      label: "Stopped",
      sentence: "It started the Directions. The project was stopped: nothing more starts from it.",
    });
  });

  it("then says who stopped it and why, as the project page does (#721 R15 1.8)", () => {
    const line = documentStateLine({
      state: "finished",
      handoff: {
        router: "feature-router",
        started: "Directions",
        stageStarted: true,
        projectDone: true,
        projectEnd: "Stopped",
        projectEndKind: "stopped",
        projectStop: "Stopped by Frank Owner: not needed now.",
      },
    });
    expect(line.sentence).toBe(
      "It started the Directions. The project was stopped: nothing more starts from it. Stopped by Frank Owner: not needed now.",
    );
  });
});

describe("who stopped the work, and why (#721 R15 1.8)", () => {
  it("names the person and the reason; the wrap-up's own reason reads as one sentence", async () => {
    const { stoppedByText, WRAP_UP_STOP_REASON } = await import("./state.js");
    expect(stoppedByText("Frank Owner", "not needed")).toBe("Stopped by Frank Owner: not needed.");
    expect(stoppedByText("Frank Owner", "Why now?")).toBe("Stopped by Frank Owner: Why now?");
    expect(stoppedByText("Frank Owner", null)).toBe("Stopped by Frank Owner.");
    expect(stoppedByText(null, "not needed")).toBe("Stopped: not needed.");
    expect(stoppedByText(null, null)).toBeNull();
    expect(stoppedByText("Frank Owner", WRAP_UP_STOP_REASON)).toBe(
      "Stopped when the project was marked done by Frank Owner.",
    );
  });
});

describe("ended work never carries the loop's label (#721 R15 1.9)", () => {
  it("a draft of a stopped stage reads Stopped, never Stopped · Carried into critique", () => {
    for (const workState of ["stopped", "completed"] as const) {
      const line = documentStateLine({ state: "draft", workState, label: "carried into critique" });
      expect(line.label).toBe(workState === "stopped" ? "Stopped" : "Done");
    }
    // Parked work only pauses: its label stays.
    expect(documentStateLine({ state: "draft", workState: "parked", label: "QA: Fail" }).label).toBe(
      "Parked · QA: Fail",
    );
  });
});

describe("the loop's last stage promises no window to the next stage (#721 R15 1.2)", () => {
  it("says no 'until the next stage starts' under a verdict on the last stage", async () => {
    const { verdictChangeText } = await import("./state.js");
    expect(verdictChangeText({ router, started: false, forced: false, inLoop: true })).toContain("next stage");
    expect(verdictChangeText({ router, started: false, forced: false, inLoop: true, lastStage: true })).toBe(
      "You can change this for about a minute.",
    );
  });
});

describe("the state line carries its tone, from the facts, never from its words (#721 R15 SC3)", () => {
  const tone = (f: Parameters<typeof documentStateLine>[0]) => documentStateLine(f).tone;
  it("each state has its colour", () => {
    expect(tone({ state: "draft" })).toBe("draft");
    expect(tone({ state: "in_review" })).toBe("review");
    expect(tone({ state: "changes_requested" })).toBe("changes");
    expect(tone({ state: "approved" })).toBe("approved");
    expect(tone({ state: "rejected" })).toBe("ended");
    expect(tone({ state: "archived" })).toBe("ended");
    expect(tone({ state: "replaced", carried: true, carriedInto: "Critique" })).toBe("approved");
    expect(tone({ state: "in_review", workState: "stopped" })).toBe("ended");
    expect(tone({ state: "in_review", workState: "parked" })).toBe("ended");
    expect(tone({ state: "in_review", workState: "completed" })).toBe("approved");
    expect(tone({ state: "in_review", review: { router: "r", given: 1, total: 1, changesBy: ["Frankie"] } })).toBe(
      "changes",
    );
  });
  it("a hand-off that started nothing is amber; an ended project by how it ended, as a kind", () => {
    const handoff = { router: "feature-router", started: null, stageStarted: false, nothing: true };
    expect(tone({ state: "finished", handoff })).toBe("attention");
    const ended = (projectEndKind: "done" | "stopped" | "ended", projectEnd: string) =>
      documentStateLine({
        state: "finished",
        handoff: {
          router: "r",
          started: "Directions",
          stageStarted: true,
          projectDone: true,
          projectEnd,
          projectEndKind,
        },
      });
    expect(ended("done", "Done").tone).toBe("approved");
    expect(ended("ended", "Ended · 1 done, 1 stopped").tone).toBe("ended");
    // The sentence follows the kind, not the words: a renamed end keeps its meaning.
    expect(ended("stopped", "Halted").sentence).toContain("The project was stopped");
  });
});

describe("is a next stage possible: one fact (#721 R15 SC7), and the change window on the pill (2.2)", () => {
  it("no next stage on the last stage, a send-back, ended work or an ended project", async () => {
    const { nextStageExpected } = await import("./state.js");
    expect(nextStageExpected({})).toBe(true);
    expect(nextStageExpected({ lastStage: true })).toBe(false);
    expect(nextStageExpected({ changesRequested: true })).toBe(false);
    expect(nextStageExpected({ workState: "stopped" })).toBe(false);
    expect(nextStageExpected({ projectEnded: true })).toBe(false);
  });
  it("a sent-back document never says what usually comes next (P2)", () => {
    const line = documentStateLine({ state: "changes_requested", usuallyNext: "Critique" });
    expect(line.sentence ?? "").not.toMatch(/Usually next/u);
    expect(documentStateLine({ state: "draft", usuallyNext: "Critique" }).sentence).toMatch(/Usually next/u);
  });
  it("while the change window is open the pill reads Approved and says until when, never locked", async () => {
    const { changeWindowText } = await import("./state.js");
    const open = documentStateLine({ state: "approved", changeWindow: "next_stage" });
    expect(open).toMatchObject({ label: "Approved", tone: "approved" });
    expect(open.sentence).toBe(changeWindowText(false));
    expect(changeWindowText(false)).toBe("Approved · you can change this until the next stage starts.");
    // The last stage has no next stage: the verdict can still change for the minute before its router starts.
    expect(documentStateLine({ state: "approved", changeWindow: "last_stage" }).sentence).toBe(
      "Approved · you can change this for about a minute.",
    );
    // Ended work outranks it.
    expect(documentStateLine({ state: "approved", changeWindow: "next_stage", workState: "stopped" }).label).toBe(
      "Stopped",
    );
  });
});

describe("the started-nothing words before 4.1 are gone (#721 R16 M1)", () => {
  it("state.ts no longer exports the router-led texts", async () => {
    const state: Record<string, unknown> = await import("./state.js");
    for (const name of ["ranStartedNothingText", "seeWhatDidText", "startedNothingNextText"])
      expect(name in state).toBe(false);
  });
});
