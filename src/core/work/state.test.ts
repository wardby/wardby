import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { memberOption, optionGroup } from "../documents/option-family.js";
import {
  coarseChild,
  coarseLabel,
  setState,
  waitingOnText,
  yourTaskText,
  byAgentText,
  doneCountText,
  moreInSetText,
  withWorkState,
  stateToneClass,
  handoffDetailText,
  heldWaitingText,
  reopenedNoticeText,
  type DocState,
  type WorkDoc,
  type WaitingOn,
  YOU,
} from "./state.js";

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
    statusPage: false,
    ...extra,
  };
}

describe("setState", () => {
  it("all draft", () => {
    const s = setState([doc("draft"), doc("draft")], optionGroup);
    expect(s).toMatchObject({ summary: "Working", tone: "draft", done: false, archived: false });
    expect(s.progress).toEqual({ approved: 0, total: 2 });
  });
  it("in review: one document reads In review (its own line when known), several say how many (#721 R7-7)", () => {
    expect(setState([doc("in_review")], optionGroup)).toMatchObject({ summary: "In review", detail: "1 in review" });
    const own = doc("in_review", null, { label: "In review · 0 of 2 verdicts in", countsVerdicts: true });
    expect(setState([own], optionGroup).summary).toBe("In review · 0 of 2 verdicts in");
    expect(setState([doc("in_review"), doc("in_review"), doc("draft")], optionGroup).summary).toBe(
      "In review · 2 documents",
    );
    expect(doneCountText(2, 2)).toBe("2 of 2 done");
  });
  it("one of two approved, other in review", () => {
    const s = setState([doc("approved"), doc("in_review")], optionGroup);
    expect(s).toMatchObject({
      summary: "In review",
      detail: "1 of 2 done · 1 in review",
      tone: "review",
      done: false,
    });
    expect(s.progress).toEqual({ approved: 1, total: 2 });
    expect(s.closed).toBe(1);
    expect(s.superCounts).toEqual({ working: 0, waiting: 1, closed: 1, archived: 0 });
  });
  it("changes requested wins", () => {
    const s = setState([doc("in_review"), doc("changes_requested")], optionGroup);
    expect(s).toMatchObject({ summary: "Working · changes requested", tone: "changes" });
  });
  it("a send-back nobody works on yet reads Waiting · changes requested; one worked on makes the set Working (#721 WS)", () => {
    const waiting = { ...doc("changes_requested"), changesWaiting: true };
    expect(setState([doc("in_review"), waiting], optionGroup)).toMatchObject({
      summary: "Waiting · changes requested",
      tone: "changes",
    });
    expect(setState([waiting, doc("changes_requested")], optionGroup).summary).toBe("Working · changes requested");
  });
  it("a routed send-back whose label reads In review counts as in review: the row agrees with its badge (S-15)", () => {
    const open = doc("changes_requested", null, {
      changesWaiting: true,
      label: "In review · 1 of 3 verdicts in",
      countsVerdicts: true,
    });
    // The flag, never the words (#721 R15 review I7): the same label without it is a plain send-back.
    const words = doc("changes_requested", null, { changesWaiting: true, label: "In review · 1 of 3 verdicts in" });
    expect(setState([words], optionGroup).summary).not.toBe("In review · 1 of 3 verdicts in");
    expect(setState([open], optionGroup)).toMatchObject({
      summary: "In review · 1 of 3 verdicts in",
      detail: "1 in review",
      tone: "review",
    });
    expect(setState([doc("approved"), open], optionGroup).summary).toBe("In review · 1 of 3 verdicts in");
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
    expect(s).toMatchObject({ summary: "Done · chose B", tone: "approved", done: true });
    expect(s.progress).toEqual({ approved: 1, total: 1 });
  });
  it("chosen group beside an approved plain document", () => {
    const s = setState(
      [doc("approved"), doc("approved", "wireframes-a"), doc("rejected", "wireframes-b")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Done · chose A", done: true });
    expect(s.progress).toEqual({ approved: 2, total: 2 });
  });
  it("a stage its loop carried on reads where it went, not nothing accepted (#721 R7-1)", () => {
    const carried = [
      doc("replaced", null, { label: "Carried into Critique" }),
      doc("replaced", null, { label: "Carried into Critique" }),
    ];
    expect(setState(carried, optionGroup)).toMatchObject({ summary: "Done · carried into Critique", done: true });
  });
  it("a group with every alternative rejected is closed with no winner", () => {
    const dead = [doc("rejected", "wireframes-a"), doc("rejected", "wireframes-b")];
    expect(setState(dead, optionGroup)).toMatchObject({
      summary: "Done · nothing accepted",
      done: true,
      progress: { approved: 1, total: 1 },
    });
    const s = setState([doc("approved"), ...dead], optionGroup);
    expect(s).toMatchObject({ done: true, summary: "Done", progress: { approved: 2, total: 2 } });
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
    expect(s).toMatchObject({ summary: "Working · changes requested", tone: "changes", done: false });
    expect(s.progress).toEqual({ approved: 0, total: 1 });
  });
  it("a chosen group whose alternatives are rejected or archived stays decided", () => {
    const s = setState(
      [doc("rejected", "wireframes-a"), doc("archived", "wireframes-b"), doc("approved", "wireframes-c")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Done · chose C", tone: "approved", done: true });
  });
  it("all approved", () => {
    expect(setState([doc("approved")], optionGroup)).toMatchObject({ summary: "Done", done: true });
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
  it("finished without review (a report, or the author's close) reads Done; nothing accepted only after review (#721 R7-7)", () => {
    const s = setState([doc("finished"), doc("finished")], optionGroup);
    expect(s).toMatchObject({ summary: "Done", done: true, tone: "approved" });
    const group = setState([doc("finished", "wireframes-a"), doc("finished", "wireframes-b")], optionGroup);
    expect(group).toMatchObject({ summary: "Done", done: true, progress: { approved: 1, total: 1 } });
    expect(setState([doc("replaced"), doc("finished")], optionGroup)).toMatchObject({ summary: "Done", done: true });
    expect(setState([doc("rejected"), doc("replaced")], optionGroup)).toMatchObject({
      summary: "Done · nothing accepted",
      done: true,
    });
  });
  it("a stage with some documents done and the rest working reads Working, its count on hover only (#721 R7-7)", () => {
    expect(setState([doc("approved"), doc("draft")], optionGroup)).toMatchObject({
      summary: "Working",
      detail: "1 of 2 done",
    });
  });
  it("declined_plain_doc_no_longer_blocks_done", () => {
    const s = setState([doc("approved"), doc("rejected")], optionGroup);
    expect(s).toMatchObject({ summary: "Done", done: true, progress: { approved: 2, total: 2 } });
  });
  it("status_page_not_counted", () => {
    const page = doc("draft", null, { statusPage: true });
    expect(setState([doc("approved"), page], optionGroup)).toMatchObject({
      done: true,
      progress: { approved: 1, total: 1 },
    });
    expect(setState([page], optionGroup)).toMatchObject({
      done: false,
      summary: "Working",
      progress: { approved: 0, total: 0 },
    });
    const waitingPage = doc("in_review", null, { statusPage: true });
    expect(setState([doc("approved"), waitingPage], optionGroup).done).toBe(true);
  });
  it("approved_plus_finished_done_chose_line", () => {
    const s = setState(
      [doc("finished", "wireframes-a"), doc("approved", "wireframes-b"), doc("replaced", "wireframes-c")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Done · chose B", done: true, progress: { approved: 1, total: 1 } });
  });
  it("a finished member of an open group is never a candidate", () => {
    const s = setState(
      [doc("finished", "wireframes-a"), doc("in_review", "wireframes-b"), doc("in_review", "wireframes-c")],
      optionGroup,
    );
    expect(s).toMatchObject({ summary: "Choosing B · C", done: false });
    expect(setState([doc("finished", "wireframes-a"), doc("draft", "wireframes-b")], optionGroup)).toMatchObject({
      summary: "Working",
      done: false,
    });
  });
  it("changes_requested_is_working", () => {
    const s = setState([doc("changes_requested")], optionGroup);
    expect(s).toMatchObject({ summary: "Working · changes requested", tone: "changes", done: false });
    expect(s.superCounts).toEqual({ working: 1, waiting: 0, closed: 0, archived: 0 });
  });
  it("empty set is a draft", () => {
    expect(setState([], optionGroup)).toMatchObject({ summary: "Working", done: false, archived: false });
  });
});

describe("memberOption: a plan's parts are not alternatives", () => {
  const planDoc = (path: string, state: DocState) => doc(state, memberOption({ option: path, planPath: path }));
  it("plan.md and map.md count as two documents, never one choice", () => {
    const s = setState([planDoc("plan.md", "finished"), planDoc("map.md", "finished")], optionGroup);
    expect(s.progress).toEqual({ approved: 2, total: 2 });
    const waiting = setState([planDoc("plan.md", "in_review"), planDoc("map.md", "in_review")], optionGroup);
    expect(waiting.tone).toBe("review");
    expect(waiting.progress.total).toBe(2);
  });
  it("a plan's option family stays one choice; a native label keeps its group", () => {
    expect(memberOption({ option: "layout-a/", planPath: "layout-a/" })).toBe("layout-a/");
    expect(memberOption({ option: "plan.md", planPath: "plan.md" })).toBeNull();
    expect(memberOption({ option: "go", planPath: null })).toBe("go");
    const s = setState(
      [planDoc("plan.md", "in_review"), planDoc("layout-a/", "in_review"), planDoc("layout-b/", "in_review")],
      optionGroup,
    );
    expect(s.progress.total).toBe(2);
    expect(s.tone).toBe("choose");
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

describe("work state and waiting-on wording", () => {
  it("a parked or stopped set reads Parked or Stopped; active work keeps its summary", () => {
    const working = setState([doc("draft")], optionGroup);
    expect(withWorkState(working, "parked")).toMatchObject({ summary: "Parked", tone: working.tone });
    expect(withWorkState(working, "stopped").summary).toBe("Stopped");
    expect(withWorkState(working, null)).toBe(working);
  });

  it("stateToneClass: ended work reads muted, never the in-review blue; done reads approved (Impeccable b1)", () => {
    const working = setState([doc("draft")], optionGroup);
    expect(stateToneClass(working, "stopped")).toBe("ended");
    expect(stateToneClass(working, "parked")).toBe("ended");
    expect(stateToneClass(working, "completed")).toBe("approved");
    expect(stateToneClass(working, null)).toBe(working.tone);
  });
  it("a Waiting set waits on its reviewers; a Working one is with its author", () => {
    // One list joiner everywhere (#721 RW): "a and b", "you, a and b".
    expect(waitingOnText({ on: "review", who: ["ann", "bob"] })).toBe("Waiting for ann and bob");
    expect(waitingOnText({ on: "review", who: ["you", "Lee Reviewer", "Priya Reviewer"] })).toBe(
      "Waiting for you, Lee Reviewer and Priya Reviewer",
    );
    expect(waitingOnText({ on: "review", who: ["you", "Lee"] })).toBe("Waiting for you and Lee");
    expect(waitingOnText({ on: "review", who: ["you"] })).toBe("Waiting for you");
    expect(waitingOnText({ on: "review", who: [] })).toBe("Waiting for reviewers");
    expect(waitingOnText({ on: "choice", who: ["ann"] })).toBe("Waiting for ann to choose");
    expect(waitingOnText({ on: "choice", who: [] })).toBe("Waiting for a choice");
    expect(waitingOnText({ on: "author", who: "pm-writer", changesRequested: false })).toBe("With pm-writer");
    expect(waitingOnText({ on: "author", who: "pm-writer", changesRequested: true })).toBe(
      "With pm-writer · changes requested",
    );
    expect(waitingOnText({ on: "author", who: "pm-writer", changesRequested: true, requestedBy: ["Sam"] })).toBe(
      "With pm-writer · changes requested by Sam",
    );
    // The row names its own agent once, at the end: the line leaves the same agent out.
    const same = { author: "pm-writer" };
    expect(waitingOnText({ on: "author", who: "pm-writer", changesRequested: true, requestedBy: ["Sam"] }, same)).toBe(
      "Changes requested by Sam",
    );
    expect(waitingOnText({ on: "author", who: "pm-writer", changesRequested: false }, same)).toBe("");
    expect(waitingOnText({ on: "author", who: "Dana", changesRequested: false }, same)).toBe("With Dana");
    expect(byAgentText("pm-writer")).toBe("by pm-writer");
    expect(waitingOnText({ on: "children", detail: "1 of 3 merged" })).toBe("Waiting for children · 1 of 3 merged");
    // The viewer reads one phrase: "Waiting for you".
    expect(waitingOnText({ on: "review", who: ["you"] })).toBe("Waiting for you");
    expect(waitingOnText({ on: "review", who: ["ann", "you"] })).toBe("Waiting for you and ann");
    expect(waitingOnText({ on: "choice", who: ["you"] })).toBe("Waiting for you to choose");
  });
});

describe("the viewer's task", () => {
  it("leads with the task and the first document, and counts the rest", () => {
    expect(yourTaskText("review", ["Checkout UI build notes"])).toBe("Your review · Checkout UI build notes");
    expect(yourTaskText("choose", ["A", "B"])).toBe("Your choice · A and 1 more");
    expect(yourTaskText("spot_check", [])).toBe("Your spot check");
    expect(moreInSetText(3)).toBe("3 more in this set");
  });
});

describe("waitingOnText: sent back while reviewers still owe a verdict", () => {
  const w = (over: Partial<Extract<WaitingOn, { on: "verdicts" }>>): WaitingOn => ({
    on: "verdicts",
    who: [],
    requestedBy: [],
    approvedBy: [],
    router: null,
    ...over,
  });
  it("to a reviewer who owes it: what the others said, then who else is left", () => {
    expect(waitingOnText(w({ who: [YOU], approvedBy: ["Sam"], requestedBy: ["Lee"] }))).toBe(
      "Sam approved · Lee requested changes · you're the last reviewer",
    );
    expect(waitingOnText(w({ who: [YOU, "Priya"], requestedBy: ["Lee"] }))).toBe(
      "Lee requested changes · waiting for you and Priya",
    );
  });
  it("to the reviewer who requested changes: who it waits for, and the router's turn without naming its plan", () => {
    expect(waitingOnText(w({ who: ["Sam", "Priya"], requestedBy: [YOU], router: "feature-router" }))).toBe(
      "Changes requested by you. Waiting for Sam and Priya. When every reviewer has given a verdict, the next step is chosen.",
    );
  });
  it("to anyone else: who it waits for and who sent it back", () => {
    expect(waitingOnText(w({ who: ["Sam", "Priya", "Ada"], requestedBy: ["Lee"] }))).toBe(
      "Waiting for Sam, Priya and Ada · changes requested by Lee",
    );
  });
});

describe("list wording added in #721's fix round (E-3, E-5, E6)", () => {
  it("a brief's hand-off as its badge detail, never Finished's 'didn't go through review'", () => {
    const h = { router: "feature-router", started: null };
    expect(handoffDetailText(h)).toBe("Choosing what starts next…");
    expect(handoffDetailText({ ...h, agent: { name: "loop-explorer", startedAt: new Date() } })).toBe(
      "Sent to the team.",
    );
    expect(handoffDetailText({ ...h, started: "Directions" })).toBe("Sent to the team · Directions started.");
    expect(handoffDetailText({ ...h, nothing: true })).toMatch(/^Nothing started: no next stage was chosen\./);
    expect(handoffDetailText({ ...h, nothing: true, nothingReason: { kind: "start_refused" } })).toBe(
      "Nothing started: starting the next stage was refused. See the run in Routing details, then send it on again.",
    );
  });

  it("a reopened document: who reopened it, and the version the viewer's approval is on", () => {
    expect(reopenedNoticeText("Charli", 1)).toBe("Reopened by Charli. Your approval is on v1.");
    expect(reopenedNoticeText("Charli", null)).toBe("Reopened by Charli.");
  });

  it("a held document waits on its owner, with the hold's label (never 'Waiting for reviewers')", () => {
    expect(waitingOnText({ on: "hold", owner: "Frank" })).toBe("On hold · input changed · waiting for Frank");
    expect(waitingOnText({ on: "hold", owner: YOU })).toBe("On hold · input changed · waiting for you");
    expect(heldWaitingText("Frank")).toBe(waitingOnText({ on: "hold", owner: "Frank" }));
  });
});

describe("#721 fix-round wording", () => {
  it("stopWorkResultText says what Stop stopped", async () => {
    const { stopWorkResultText } = await import("./state.js");
    // Never "Nothing was running.", which read as if the stop did nothing (#721 R6-1).
    const lead = "Stopped: no one is asked any more and nothing new starts.";
    expect(stopWorkResultText(0, 0)).toBe(`${lead} No agent was working on it.`);
    expect(stopWorkResultText(1, 0)).toBe(`${lead} 1 run stopped.`);
    expect(stopWorkResultText(2, 1)).toBe(
      `${lead} 2 runs stopped; 1 you can't stop is still running, and it can no longer write into this work.`,
    );
    expect(stopWorkResultText(0, 2)).toBe(
      `${lead} No run stopped; 2 you can't stop are still running, and they can no longer write into this work.`,
    );
  });

  it("Mark project done's result reads Done, in Stop's shape (#721 R7-7)", async () => {
    const { finishedWorkResultText, COMPLETED_LABEL } = await import("./state.js");
    expect(COMPLETED_LABEL).toBe("Done");
    expect(finishedWorkResultText(0, 0)).toBe(
      "Done: no one is asked any more and nothing new starts. No agent was working on it.",
    );
    expect(finishedWorkResultText(2, 0)).toBe("Done: no one is asked any more and nothing new starts. 2 runs stopped.");
  });

  it("take-back, verdict-change, routing and Mark done lines", async () => {
    const s = await import("./state.js");
    expect(s.tooLateRouterStartedText()).toBe("Too late: the next stage is already being written.");
    expect(s.verdictChangeHeldText("Critique", "Frank")).toBe(
      "Too late for the run already started. Critique is on hold for Frank, who will see your change.",
    );
    expect(s.ROUTING_SUPERSEDED).toBe("Not started: a later action on this document took its place.");
    expect(s.nextStageStillWritingText()).toBe(
      "The next stage is still being written. Marking this done does not stop it: it keeps being written there.",
    );
  });
});

describe("a request for changes is never carried forward (#721 R8-5)", () => {
  it("no text in state.ts offers to carry a reviewer's points into the next stage", () => {
    const source = readFileSync(new URL("./state.ts", import.meta.url), "utf8");
    expect(source).not.toContain("carry your points");
    expect(source).not.toContain("carry the points");
  });
});

describe("a draft option's request for changes keeps the plain words (#721 R8-5)", () => {
  it("the loop may still carry an option, so its words never say it is sent back", async () => {
    const w = await import("./state.js");
    expect(w.lastChangesLineText("r", { option: true })).not.toContain("sends this back");
    expect(w.routerNextText({ option: true })).toBe(w.routerDecidesText());
    expect(
      w.verdictChangeAnswerText({
        change: { to: "changes_requested", late: false, heldFor: null },
        version: 1,
        router: "r",
        next: null,
        option: true,
      }),
    ).toBe("In time: nothing had started from v1 yet, so the next stage won't start on your earlier verdict.");
    // The reviewed document (not an option) is always sent back.
    expect(w.lastChangesLineText("r")).toContain("comes back for a new version");
  });
});

describe("a late change never promises a hold the next stage cannot get (#721 R8 final review I7)", () => {
  it("a next stage not written from this document: no 'goes on hold', no 'send it on'", async () => {
    const w = await import("./state.js");
    const next = { title: "Proposal", owner: "Sam", agent: "proposer", notFromThis: true };
    const late = (to: "changes_requested" | "approved") =>
      w.verdictChangeAnswerText({ change: { to, late: true, heldFor: null }, version: 1, router: "r", next });
    expect(late("changes_requested")).toBe(
      "Too late for the run already started: Proposal was started from v1 without your change. It was not written from this document, so it does not go on hold: tell Sam if it should change.",
    );
    expect(late("approved")).not.toContain("send it on");
    expect(w.noteAfterStartText(next)).not.toContain("send it to");
    // Written from it: the hold is promised as before.
    expect(
      w.verdictChangeAnswerText({
        change: { to: "changes_requested", late: true, heldFor: null },
        version: 1,
        router: "r",
        next: { title: "Proposal", owner: "Sam", agent: "proposer" },
      }),
    ).toContain("goes on hold for Sam");
  });
});

describe("a change of mind names who is asked (#721 R15 3.2)", () => {
  const next = { title: "Critique: gifts", owner: "Dana Owner", agent: "loop-critic" };
  it("the late verdict change and the late note box name the next stage's owner, never 'its owner'", async () => {
    const s = await import("./state.js");
    expect(s.verdictChangeLateText(next)).toBe(
      "Changing your verdict now is too late for Critique: gifts as it's written: the change is recorded, and Dana Owner is asked to send it on.",
    );
    expect(s.lateNotePlaceholderText(next)).toBe(
      "Too late to reach Critique: gifts as it's written. A note added now goes to Dana Owner to send on.",
    );
    for (const line of [s.verdictChangeLateText(next, true), s.lateNotePlaceholderText(next)])
      expect(line).not.toContain("its owner");
  });
});
