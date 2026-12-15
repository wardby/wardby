/**
 * The state model's one state function and one action function (spec sections 3–5 and 13), as plain data in and out.
 */
import { describe, expect, it } from "vitest";
import {
  type DocumentFacts,
  type StageFacts,
  actionsFor,
  documentState,
  projectActions,
  stageView,
  waitsOn,
} from "./model.js";

const doc = (over: Partial<DocumentFacts> = {}): DocumentFacts => ({
  id: "d1",
  reviewState: "draft",
  version: 1,
  run: { agent: "writer", status: "running" },
  reviewers: [],
  ...over,
});

const reviewers = (...v: [string, "approved" | "changes_requested" | null][]) =>
  v.map(([name, verdict]) => ({ id: name.toLowerCase(), name, verdict }));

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
  router: "router",
  markers: { update: null, parked: null, issueToConfirm: null },
  ...over,
});

describe("documentState", () => {
  it("reads the document's own lifecycle", () => {
    expect(documentState(doc())).toBe("being_written");
    expect(documentState(doc({ version: 2 }))).toBe("being_revised");
    expect(documentState(doc({ reviewState: "in_review", run: null }))).toBe("in_review");
    expect(documentState(doc({ reviewState: "approved", run: null }))).toBe("approved");
    expect(documentState(doc({ reviewState: "archived", run: null }))).toBe("archived");
  });

  it("changes asked until a run starts the next version", () => {
    const asked = doc({ reviewState: "changes_requested", run: { agent: "writer", status: "succeeded" } });
    expect(documentState(asked)).toBe("changes_asked");
    expect(documentState({ ...asked, run: { agent: "writer", status: "running" } })).toBe("being_revised");
  });

  it("an option is Option until its stage chooses, then Chosen or Not chosen; archived wins", () => {
    const option = doc({ id: "b", reviewState: "in_review", run: null });
    expect(documentState(option, { chosenDocumentId: null })).toBe("option");
    expect(documentState(doc({ id: "b" }), { chosenDocumentId: null })).toBe("option");
    expect(documentState(option, { chosenDocumentId: "a" })).toBe("not_chosen");
    expect(documentState(option, { chosenDocumentId: "b" })).toBe("chosen");
    expect(documentState({ ...option, reviewState: "archived" }, { chosenDocumentId: "a" })).toBe("archived");
  });
});

describe("stageView: the combine rule", () => {
  it("combines counted items worst first", () => {
    const written = doc();
    const asked = doc({ id: "d2", reviewState: "changes_requested", run: null });
    const review = doc({ id: "d3", reviewState: "in_review", run: null });
    const approved = doc({ id: "d4", reviewState: "approved", run: null });
    const shape = "bundle" as const;
    expect(stageView(stage({ shape, counted: [approved, review, asked, written] })).state).toBe("being_written");
    expect(stageView(stage({ shape, counted: [approved, review, asked] })).state).toBe("changes_asked");
    expect(stageView(stage({ shape, counted: [approved, review] })).state).toBe("in_review");
    expect(stageView(stage({ shape, counted: [approved, approved] })).state).toBe("approved");
  });

  it("a started stage with nothing written yet is being written", () => {
    expect(stageView(stage({ counted: [] })).state).toBe("being_written");
  });

  it("stage facts override in order: not run, then outcome, then choosing", () => {
    const approved = doc({ reviewState: "approved", run: null });
    expect(stageView(stage({ started: false, outcome: "moved_on" })).state).toBe("not_run");
    expect(stageView(stage({ counted: [approved], outcome: "moved_on", nextStageLabel: "C" })).state).toBe("moved_on");
    expect(stageView(stage({ counted: [approved], outcome: "last_done" })).state).toBe("last_stage_done");
    expect(stageView(stage({ outcome: "ended", counted: [doc()] })).state).toBe("ended");
    expect(stageView(stage({ shape: "options", counted: [approved] })).state).toBe("choosing");
    expect(stageView(stage({ shape: "options", counted: [approved], chosenDocumentId: "b" })).state).toBe("approved");
  });

  it("a children stage waits until the router moves it on or starts nothing more, even once its children finish", () => {
    const children = stage({ shape: "children", counted: [], children: ["done", "open", "ended"] });
    expect(stageView(children).state).toBe("waiting_on_children");
    expect(stageView({ ...children, children: ["done", "ended"] }).state).toBe("waiting_on_children");
    expect(stageView({ ...children, children: ["done", "ended"], outcome: "moved_on" }).state).toBe("moved_on");
    expect(stageView({ ...children, children: ["done", "ended"], outcome: "last_done" }).state).toBe("last_stage_done");
  });
});

describe("stageView: a late change of mind", () => {
  it("a moved-on stage whose document went back to changes asked reads changes asked, not done", () => {
    const asked = doc({ reviewState: "changes_requested", run: null });
    const v = stageView(stage({ counted: [asked], outcome: "moved_on", nextStageLabel: "Critique" }));
    expect(v.state).toBe("changes_asked");
    expect(v.facts.done).toBe(false);
  });

  it("a reopened last stage reads in review", () => {
    const reopened = doc({ reviewState: "in_review", run: null });
    expect(stageView(stage({ counted: [reopened], outcome: "last_done" })).state).toBe("in_review");
  });

  it("an ended stage stays ended whatever its documents do", () => {
    expect(stageView(stage({ counted: [doc()], outcome: "ended" })).state).toBe("ended");
  });
});

describe("review fixes", () => {
  it("a stage with nothing counted keeps its stored outcome", () => {
    expect(stageView(stage({ counted: [], outcome: "moved_on", nextStageLabel: "C" })).state).toBe("moved_on");
  });

  it("the final approver may approve without waiting after their own verdict; with changes asked, not at all", () => {
    const fa = { isOwner: false, reviewer: { verdict: "approved" as const, finalApprover: true } };
    const inReview = stageView(stage({ counted: [doc({ reviewState: "in_review", run: null })] }));
    expect(actionsFor(inReview, fa)).toEqual(["change_my_verdict", "approve_without_waiting"]);
    // Changes asked goes back at once: only the asker may change their verdict.
    const asked = stageView(stage({ counted: [doc({ reviewState: "changes_requested", run: null })] }));
    expect(actionsFor(asked, fa)).toEqual([]);
  });

  it("two reviewers with one name both hold the work", () => {
    const d = doc({
      reviewState: "in_review",
      run: null,
      reviewers: [
        { id: "a1", name: "Alex", verdict: null },
        { id: "a2", name: "Alex", verdict: null },
      ],
    });
    expect(stageView(stage({ counted: [d] })).facts).toMatchObject({ holder: ["Alex"], holderIds: ["a1", "a2"] });
  });
});

describe("stageView: the three facts", () => {
  it("the writer has it while writing", () => {
    expect(stageView(stage()).facts).toEqual({ done: false, holder: ["writer"], holderIds: ["writer"], working: true });
  });

  it("reviewers who still owe a verdict have it in review", () => {
    const d = doc({ reviewState: "in_review", run: null, reviewers: reviewers(["Lee", "approved"], ["Priya", null]) });
    expect(stageView(stage({ counted: [d] })).facts).toEqual({
      done: false,
      holder: ["Priya"],
      holderIds: ["priya"],
      working: false,
    });
  });

  it("changes asked: the router has it at once, with reviewers left or not", () => {
    const left = reviewers(["Lee", null], ["Priya", "changes_requested"]);
    const d = doc({ reviewState: "changes_requested", run: null, reviewers: left });
    expect(stageView(stage({ counted: [d] })).facts.holder).toEqual(["router"]);
    const answered = { ...d, reviewers: reviewers(["Lee", "approved"], ["Priya", "changes_requested"]) };
    expect(stageView(stage({ counted: [answered] })).facts.holder).toEqual(["router"]);
  });

  it("approved: the router is choosing what comes next; not done until it stores the next stage", () => {
    const d = doc({ reviewState: "approved", run: null });
    expect(stageView(stage({ counted: [d] })).facts).toEqual({
      done: false,
      holder: ["router"],
      holderIds: ["router"],
      working: true,
    });
    expect(stageView(stage({ counted: [d], outcome: "moved_on", nextStageLabel: "Critique" })).facts).toEqual({
      done: true,
      holder: [],
      holderIds: [],
      working: false,
    });
  });

  it("the owner has it while choosing", () => {
    const d = doc({ reviewState: "approved", run: null });
    expect(stageView(stage({ shape: "options", counted: [d] })).facts.holder).toEqual(["Dana"]);
  });

  it("holderIds follow holder in order: reviewer and owner ids, an agent or router by name", () => {
    const both = reviewers(["Lee", null], ["Priya", null]);
    const review = doc({ reviewState: "in_review", run: null, reviewers: both });
    const inReview = stageView(stage({ counted: [review] })).facts;
    expect(inReview.holder).toEqual(["Lee", "Priya"]);
    expect(inReview.holderIds).toEqual(["lee", "priya"]);
    const approved = doc({ reviewState: "approved", run: null });
    expect(stageView(stage({ shape: "options", counted: [approved] })).facts.holderIds).toEqual(["dana"]);
    expect(stageView(stage({ counted: [approved] })).facts.holderIds).toEqual(["router"]);
    const asked = doc({
      reviewState: "changes_requested",
      run: null,
      reviewers: reviewers(["Lee", "changes_requested"]),
    });
    expect(stageView(stage({ counted: [asked], router: null })).facts).toMatchObject({ holder: [], holderIds: [] });
  });

  it("a finished stage shows nobody working, whatever runs are live", () => {
    expect(stageView(stage({ outcome: "ended" })).facts).toEqual({
      done: true,
      holder: [],
      holderIds: [],
      working: false,
    });
  });
});

describe("waitsOn: who the work waits on", () => {
  const inReview = doc({
    reviewState: "in_review",
    run: null,
    reviewers: reviewers(["Lee", "approved"], ["Priya", null]),
  });
  const facts = stageView(stage({ counted: [inReview] })).facts;

  it("waits on a reviewer who still owes a verdict, not on one who gave theirs", () => {
    expect(waitsOn(facts, "dana", { id: "priya", actsForOwner: false })).toBe(true);
    expect(waitsOn(facts, "dana", { id: "lee", actsForOwner: false })).toBe(false);
    expect(waitsOn(facts, "dana", { id: null, actsForOwner: false })).toBe(false);
  });

  it("waits on whoever acts for the owner while the owner has it, and never on a person for the router", () => {
    const choosing = stageView(stage({ shape: "options", counted: [doc({ reviewState: "approved", run: null })] }));
    expect(waitsOn(choosing.facts, "dana", { id: "team-member", actsForOwner: true })).toBe(true);
    expect(waitsOn(facts, "dana", { id: "team-member", actsForOwner: true })).toBe(false);
    const asked = doc({
      reviewState: "changes_requested",
      run: null,
      reviewers: reviewers(["Lee", "changes_requested"]),
    });
    expect(waitsOn(stageView(stage({ counted: [asked] })).facts, "dana", { id: "lee", actsForOwner: false })).toBe(
      false,
    );
  });
});

describe("stageView: loose sets and legacy documents", () => {
  it("a loose set is done once approved: there is no router step to wait for", () => {
    const d = doc({ reviewState: "approved", run: null });
    expect(stageView(stage({ counted: [d], loose: true })).facts).toEqual({
      done: true,
      holder: [],
      holderIds: [],
      working: false,
    });
  });

  it("a legacy rejected option reads as not chosen and is not counted", () => {
    expect(documentState(doc({ reviewState: "rejected", run: null, option: true }))).toBe("not_chosen");
    const kept = doc({ id: "a", reviewState: "approved", run: null, option: true });
    const lost = doc({ id: "b", reviewState: "rejected", run: null, option: true });
    expect(stageView(stage({ shape: "bundle", counted: [kept, lost] })).state).toBe("approved");
  });
});

describe("stageView: markers", () => {
  it("run failed: the owner has it and nobody is working", () => {
    const v = stageView(stage({ counted: [doc({ run: { agent: "writer", status: "failed" } })] }));
    expect(v.state).toBe("being_written");
    expect(v.markers.runFailed).toBe(true);
    expect(v.facts).toEqual({ done: false, holder: ["Dana"], holderIds: ["dana"], working: false });
  });

  it("parked: nobody has it", () => {
    const v = stageView(
      stage({ markers: { update: null, parked: { until: null, by: "Dana" }, issueToConfirm: null } }),
    );
    expect(v.markers.parked).toEqual({ until: null, by: "Dana" });
    expect(v.facts).toEqual({ done: false, holder: [], holderIds: [], working: false });
  });

  it("parked: on or after its date the owner has it again (pick it up or extend); before it, nobody", () => {
    const until = new Date("2026-12-14T12:00:00Z");
    const parked = stage({
      counted: [doc({ reviewState: "in_review", run: null })],
      markers: { update: null, parked: { until, by: "Dana" }, issueToConfirm: null },
    });
    const before = stageView(parked, new Date("2026-12-14T11:59:59Z"));
    expect(before.facts).toEqual({ done: false, holder: [], holderIds: [], working: false });
    for (const now of [until, new Date("2026-12-20T00:00:00Z")]) {
      const due = stageView(parked, now);
      expect(due.state).toBe("in_review");
      expect(due.facts).toEqual({ done: false, holder: ["Dana"], holderIds: ["dana"], working: false });
    }
    // No date: nobody, whenever it is read.
    const open = stage({ markers: { update: null, parked: { until: null, by: "Dana" }, issueToConfirm: null } });
    expect(stageView(open, new Date("2030-01-01T00:00:00Z")).facts.holder).toEqual([]);
  });

  it("markers sit on open states only", () => {
    const v = stageView(
      stage({
        outcome: "moved_on",
        nextStageLabel: "Critique",
        counted: [doc({ reviewState: "approved", run: null })],
        markers: {
          update: { from: "Directions", version: 1 },
          parked: { until: null, by: "Dana" },
          issueToConfirm: { set: "JIRA-9", project: "JIRA-123" },
        },
      }),
    );
    expect(v.markers).toEqual({ runFailed: false, update: null, parked: null, issueToConfirm: null });
  });
});

describe("actionsFor (spec section 13)", () => {
  const owner = { isOwner: true } as const;
  const lee = (verdict: "approved" | "changes_requested" | null, extra = {}) => ({
    isOwner: false,
    reviewer: { verdict, finalApprover: false, ...extra },
  });
  const view = (over: Partial<StageFacts> = {}) => stageView(stage(over));
  const inReview = view({ counted: [doc({ reviewState: "in_review", run: null })] });

  it("not run: the owner may run it now", () => {
    expect(actionsFor(view({ started: false }), owner)).toEqual(["run_now"]);
  });

  it("being written or revised: the owner may end the stage; nobody reviews", () => {
    expect(actionsFor(view(), owner)).toEqual(["stop"]);
    expect(actionsFor(view(), lee(null))).toEqual([]);
  });

  it("in review: a reviewer gives a verdict; the final approver may approve without waiting", () => {
    expect(actionsFor(inReview, lee(null))).toEqual(["approve", "request_changes"]);
    expect(actionsFor(inReview, lee(null, { finalApprover: true }))).toEqual([
      "approve",
      "request_changes",
      "approve_without_waiting",
    ]);
    expect(actionsFor(inReview, lee("approved"))).toEqual(["change_my_verdict"]);
    expect(actionsFor(inReview, owner)).toEqual(["change_reviewers", "stop"]);
  });

  it("changes asked: a reviewer left is offered nothing on this version; the asker may change their verdict", () => {
    const asked = view({ counted: [doc({ reviewState: "changes_requested", run: null })] });
    expect(actionsFor(asked, lee(null))).toEqual([]);
    expect(actionsFor(asked, lee("changes_requested"))).toEqual(["change_my_verdict"]);
    expect(actionsFor(asked, owner)).toEqual(["stop"]);
  });

  it("choosing: only the owner acts", () => {
    const choosing = view({ shape: "options", counted: [doc({ reviewState: "approved", run: null })] });
    expect(actionsFor(choosing, owner)).toEqual(["choose_option", "ask_for_new_options", "stop"]);
    expect(actionsFor(choosing, lee("approved"))).toEqual([]);
  });

  it("approved: a reviewer may change their verdict; never Request changes; the owner may stop", () => {
    const approved = view({ counted: [doc({ reviewState: "approved", run: null })] });
    expect(actionsFor(approved, lee("approved"))).toEqual(["change_my_verdict"]);
    expect(actionsFor(approved, owner)).toEqual(["stop"]);
  });

  it("moved on: the owner may reopen; a reviewer may change their verdict", () => {
    const moved = view({
      counted: [doc({ reviewState: "approved", run: null })],
      outcome: "moved_on",
      nextStageLabel: "Critique",
    });
    expect(actionsFor(moved, owner)).toEqual(["reopen"]);
    expect(actionsFor(moved, lee("approved"))).toEqual(["change_my_verdict"]);
  });

  it("last stage done and ended: only Reopen, for the owner", () => {
    for (const outcome of ["last_done", "ended"] as const) {
      const closed = view({ counted: [doc({ reviewState: "approved", run: null })], outcome });
      expect(actionsFor(closed, owner)).toEqual(["reopen"]);
      expect(actionsFor(closed, lee("approved"))).toEqual([]);
    }
  });

  it("markers add and take away owner actions", () => {
    const failed = view({ counted: [doc({ run: { agent: "writer", status: "failed" } })] });
    expect(actionsFor(failed, owner)).toEqual(["stop", "retry"]);
    const updating = view({
      markers: { update: { from: "Directions", version: 1 }, parked: null, issueToConfirm: null },
    });
    expect(actionsFor(updating, owner)).toEqual(["stop", "not_needed"]);
    const parkedNotRun = view({
      started: false,
      markers: { update: null, parked: { until: null, by: "Dana" }, issueToConfirm: null },
    });
    expect(actionsFor(parkedNotRun, owner)).toEqual(["unpark", "change_park_date"]);
    const conflict = view({
      markers: { update: null, parked: null, issueToConfirm: { set: "JIRA-9", project: "JIRA-123" } },
    });
    expect(actionsFor(conflict, owner)).toEqual(["stop", "use_project_issue", "switch_project_issue"]);
  });
});

describe("documentActions via actionsFor on a document's own state", () => {
  it("not chosen and archived options", () => {
    const owner = { isOwner: true } as const;
    expect(actionsFor({ document: "not_chosen" }, owner)).toEqual(["choose_this_instead"]);
    expect(actionsFor({ document: "archived" }, owner)).toEqual(["unarchive"]);
    expect(actionsFor({ document: "not_chosen" }, { isOwner: false, reviewer: null })).toEqual([]);
  });

  it("an option: its owner may choose it only while its stage is Choosing", () => {
    const owner = { isOwner: true } as const;
    expect(actionsFor({ document: "option", stage: "choosing" }, owner)).toEqual(["choose_this_option"]);
    expect(actionsFor({ document: "option", stage: "in_review" }, owner)).toEqual([]);
    expect(actionsFor({ document: "option" }, owner)).toEqual([]);
    expect(actionsFor({ document: "option", stage: "choosing" }, { isOwner: false, reviewer: null })).toEqual([]);
  });
});

describe("projectActions", () => {
  it("follows the project's stored state", () => {
    expect(projectActions("open")).toEqual(["park", "stop", "mark_done", "attach_issue"]);
    expect(projectActions("parked")).toEqual(["unpark", "stop", "mark_done"]);
    expect(projectActions("done")).toEqual(["reopen"]);
    expect(projectActions("ended")).toEqual(["reopen"]);
  });
});
