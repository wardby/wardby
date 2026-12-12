import { describe, expect, it } from "vitest";
import type { ReviewPayload, ReviewerPayload } from "./api.js";
import {
  bannerText,
  bannerTitle,
  changeOnly,
  forceLabel,
  issueChoiceButtons,
  projectButtons,
  stageLines,
  isReopenCopy,
  myCurrentVerdict,
  myVerdictVersion,
  newerNote,
  pendingLines,
  raceNote,
  reviewerChip,
  verdictControls,
  verdictLabels,
  EVENT_LABEL,
  isLockedState,
  STATE_LABEL,
  alternativeSets,
  approveAloneNote,
  choiceResult,
  chooseCandidates,
  optionFamily,
  optionSets,
  optionSetWords,
  planAlternatives,
  ASK_TO_REOPEN,
  lockBannerText,
  lockedSaveWord,
  readOnlyBannerText,
  defaultSideTab,
} from "./review-model.js";

const rv = (over: Partial<ReviewerPayload>): ReviewerPayload => ({
  id: "r",
  kind: "member",
  name: "Sam",
  verdict: "none",
  versionNumber: null,
  note: null,
  current: false,
  me: false,
  ...over,
});
const review = (over: Partial<ReviewPayload>): ReviewPayload => ({
  state: "in_review",
  currentVersion: 4,
  progress: { approved: 1, total: 2 },
  reviewers: [],
  finalApprover: null,
  forced: null,
  routing: { router: null, jobs: [] },
  events: [],
  can: { submit: false, review: false, force: false, reopen: false, archive: false, unarchive: false },
  ...over,
});

describe("review model", () => {
  it("knows a reopen's copy: the version right after the shown one, named by a reopened event", () => {
    const ev = (kind: string, versionNumber: number) => ({
      id: kind,
      kind,
      actorName: "Chris",
      fromState: "approved" as const,
      toState: "in_review" as const,
      versionNumber,
      note: null,
      createdAt: "2026-11-14T00:00:00Z",
    });
    const reopened = review({ currentVersion: 5, events: [ev("reopened", 5), ev("approved", 4)] });
    expect(isReopenCopy(reopened, 4, 5)).toBe(true);
    // Not right after the shown version, or no reopen names it: a real newer version.
    expect(isReopenCopy(reopened, 3, 5)).toBe(false);
    expect(isReopenCopy(review({ events: [ev("approved", 5)] }), 4, 5)).toBe(false);
    expect(isReopenCopy(review({ events: [ev("reopened", 4)] }), 4, 5)).toBe(false);
  });

  it("words the banner: state, version, progress; forced; draft and archived", () => {
    expect(bannerText(review({}))).toBe("In review · v4 · 1 of 2 approved");
    expect(bannerText(review({ state: "changes_requested" }))).toBe("Changes requested · v4 · 1 of 2 approved");
    expect(bannerText(review({ state: "draft", progress: { approved: 0, total: 0 } }))).toBe("Draft · v4");
    expect(bannerText(review({ state: "archived" }))).toBe("Archived · v4");
    // Rejected: the state and version only; the reviewers' progress no longer means anything.
    expect(bannerText(review({ state: "rejected" }))).toBe("Rejected · v4");
    expect(
      bannerText(
        review({
          state: "approved",
          forced: { byName: "Chris", versionNumber: 4, notes: ["Sam had not reviewed v4"] },
        }),
      ),
    ).toBe("Approved (forced by Chris) · Sam had not reviewed v4");
    expect(bannerText(review({ state: "approved", progress: { approved: 2, total: 2 } }))).toBe(
      "Approved · v4 · 2 of 2 approved",
    );
  });

  it("names the rejected state and event, and counts it as locked", () => {
    expect(STATE_LABEL.rejected).toBe("Rejected");
    expect(EVENT_LABEL.rejected).toBe("rejected");
    expect(isLockedState("rejected")).toBe(true);
    expect(isLockedState("in_review")).toBe(false);
  });

  it("words each reviewer's chip", () => {
    expect(reviewerChip(rv({ verdict: "approved", versionNumber: 4, current: true }))).toBe("Approved v4");
    expect(reviewerChip(rv({ verdict: "changes_requested", versionNumber: 3 }))).toBe(
      "Changes requested v3 · older version",
    );
    expect(reviewerChip(rv({}))).toBe("Waiting");
  });

  it("words the newer-version flow", () => {
    expect(newerNote(4, 5)).toBe("v5 was published while you were reviewing v4");
    expect(raceNote("approve", 5)).toBe(
      "v5 was published just before your approval, so it wasn't recorded. Here's what changed.",
    );
    expect(raceNote("request_changes", 5)).toBe(
      "v5 was published just before your request for changes, so it wasn't recorded. Here's what changed.",
    );
    expect(verdictLabels(5)).toEqual({ approve: "Approve v5", changes: "Request changes on v5" });
  });

  it("lists who a force would override", () => {
    const r = review({
      reviewers: [
        rv({ name: "Ann", verdict: "approved", versionNumber: 4, current: true }),
        rv({ name: "Ben" }),
        rv({ name: "Cy", verdict: "changes_requested", versionNumber: 4, current: true }),
      ],
    });
    expect(pendingLines(r)).toEqual(["Ben has not reviewed v4", "Cy has requested changes on v4"]);
  });

  it("finds the viewer's own verdict only while it counts", () => {
    expect(
      myCurrentVerdict(review({ reviewers: [rv({ me: true, verdict: "approved", versionNumber: 4, current: true })] })),
    ).toBe("approved");
    // Before a reopen, or on an older version: does not count.
    expect(myCurrentVerdict(review({ reviewers: [rv({ me: true, verdict: "approved", versionNumber: 4 })] }))).toBe(
      "none",
    );
    expect(
      myCurrentVerdict(review({ reviewers: [rv({ verdict: "approved", versionNumber: 4, current: true })] })),
    ).toBe("none");
  });

  it("finds the version of the viewer's last verdict, counting or not", () => {
    expect(
      myVerdictVersion(review({ reviewers: [rv({ me: true, verdict: "changes_requested", versionNumber: 2 })] })),
    ).toBe(2);
    expect(myVerdictVersion(review({ reviewers: [rv({ me: true })] }))).toBeNull();
    expect(myVerdictVersion(review({ reviewers: [rv({ verdict: "approved", versionNumber: 3 })] }))).toBeNull();
  });

  describe("verdict controls for every state and verdict", () => {
    const none = { review: null, status: null, approve: null, changes: null, since: null };
    const at = (state: ReviewPayload["state"], mine: "none" | "approved" | "changes_requested", raced = false) =>
      verdictControls({ state, mine, read: 4, current: 4, raced });

    it("in review and changes requested", () => {
      for (const state of ["in_review", "changes_requested"] as const) {
        // The buttons name the version they judge.
        expect(at(state, "none")).toEqual({ ...none, approve: "Approve v4", changes: "Request changes on v4" });
        expect(at(state, "approved")).toEqual({
          ...none,
          status: "You approved v4",
          changes: "Request changes on v4",
        });
        expect(at(state, "changes_requested")).toEqual({
          ...none,
          status: "You requested changes on v4",
          approve: "Approve v4",
        });
        // A lost race (the read version moved to the current one) names it too.
        expect(at(state, "none", true)).toEqual({ ...none, approve: "Approve v4", changes: "Request changes on v4" });
        expect(at(state, "approved", true)).toEqual({
          ...none,
          status: "You approved v4",
          changes: "Request changes on v4",
        });
        expect(at(state, "changes_requested", true)).toEqual({
          ...none,
          status: "You requested changes on v4",
          approve: "Approve v4",
        });
      }
    });

    it("approved: only Request changes on vN, never Approve", () => {
      expect(at("approved", "none")).toEqual({ ...none, changes: "Request changes on v4" });
      expect(at("approved", "approved")).toEqual({
        ...none,
        status: "You approved v4",
        changes: "Request changes on v4",
      });
      expect(at("approved", "none", true)).toEqual({ ...none, changes: "Request changes on v4" });
      // Forced over this reviewer's request for changes: repeating it changes nothing, Approve is not offered.
      expect(at("approved", "changes_requested")).toEqual({ ...none, status: "You requested changes on v4" });
    });

    it("a forced approval is final: no buttons, the status line stays", () => {
      const forced = (mine: "none" | "approved" | "changes_requested") =>
        verdictControls({ state: "approved", mine, read: 4, current: 4, raced: false, forced: true });
      expect(forced("none")).toEqual(none);
      expect(forced("approved")).toEqual({ ...none, status: "You approved v4" });
      expect(forced("changes_requested")).toEqual({ ...none, status: "You requested changes on v4" });
    });

    it("draft and archived take no verdict", () => {
      for (const state of ["draft", "archived"] as const) {
        for (const mine of ["none", "approved", "changes_requested"] as const) expect(at(state, mine)).toEqual(none);
      }
    });

    it("a verdict on an older version: Show changes since vM beside the verdicts, none for this version", () => {
      const with_ = (earlier: number | null, mine: "none" | "changes_requested" = "none") =>
        verdictControls({ state: "changes_requested", mine, read: 4, current: 4, raced: false, earlier });
      expect(with_(1)).toEqual({
        ...none,
        approve: "Approve v4",
        changes: "Request changes on v4",
        since: "Show changes since v1",
      });
      expect(with_(null)).toEqual({ ...none, approve: "Approve v4", changes: "Request changes on v4" });
      expect(with_(4, "changes_requested")).toEqual({
        ...none,
        status: "You requested changes on v4",
        approve: "Approve v4",
      });
      // Behind the Review vN gate: nothing but it.
      expect(
        verdictControls({ state: "in_review", mine: "none", read: 3, current: 4, raced: false, earlier: 1 }),
      ).toEqual({ ...none, review: "Review v4" });
      // A final approval offers nothing.
      expect(
        verdictControls({
          state: "approved",
          mine: "none",
          read: 4,
          current: 4,
          raced: false,
          forced: true,
          earlier: 1,
        }),
      ).toEqual(none);
    });

    it("a newer version than the one read: only Review vN, whatever the state and verdict", () => {
      for (const state of ["in_review", "changes_requested", "approved"] as const) {
        for (const mine of ["none", "approved", "changes_requested"] as const) {
          expect(verdictControls({ state, mine, read: 4, current: 5, raced: false })).toEqual({
            ...none,
            review: "Review v5",
          });
        }
      }
    });
  });
});

describe("optionFamily", () => {
  it("names the family of a one-letter or one-digit variant, and nothing for a word after the dash", () => {
    expect(["option-a/", "option-b-cards/", "Option-C.md", "design-2.md", "option-a"].map(optionFamily)).toEqual([
      "option-",
      "option-",
      "option-",
      "design-",
      "option-",
    ]);
    expect(["api-spec.md", "api-client.md", "screens/", "plan.md", "-a/"].map(optionFamily)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it("pre-ticks only the chosen option's family, never look-alike names", () => {
    const d = (id: string, path: string, current = false) => ({
      id,
      title: path,
      path,
      reviewState: "in_review",
      removed: false,
      current,
    });
    const ticks = chooseCandidates([
      d("a", "option-a/", true),
      d("b", "option-b-cards/"),
      d("s", "api-spec.md"),
      d("c", "api-client.md"),
    ]).map((c) => [c.path, c.ticked]);
    expect(ticks).toEqual([
      ["option-b-cards/", true],
      ["api-spec.md", false],
      ["api-client.md", false],
    ]);
    // Choosing api-spec.md pre-ticks nothing: api-client.md only looks like a sibling.
    expect(
      chooseCandidates([d("s", "api-spec.md", true), d("c", "api-client.md"), d("b", "option-b/")]).map(
        (c) => c.ticked,
      ),
    ).toEqual([false, false]);
    // Two look-alike documents are not alternatives either: Choose is not offered between them.
    expect(planAlternatives([{ path: "api-spec.md" }, { path: "api-client.md" }, { path: "option-a/" }])).toEqual([]);
  });
});

describe("option sets", () => {
  it("groups alternatives by set, and names nothing an option without a set of two", () => {
    const docs = ["layout-a/", "color-a/", "layout-b/", "notes.md", "api.md", "color-b/", "solo-a/"].map((path) => ({
      path,
    }));
    expect(optionSets(docs).map((s) => [s.family, s.docs.map((d) => d.path)])).toEqual([
      ["layout-", ["layout-a/", "layout-b/"]],
      ["color-", ["color-a/", "color-b/"]],
    ]);
    // Documents not named as options are never alternatives, however many there are.
    expect(planAlternatives([{ path: "notes.md" }, { path: "api.md" }])).toEqual([]);
  });

  it("words each set", () => {
    expect(optionSetWords("option-")).toEqual({ title: "Options", noun: "option", pick: "Pick an option" });
    expect(optionSetWords("layout-")).toEqual({ title: "Layout options", noun: "layout", pick: "Pick a layout" });
    expect(optionSetWords("icon-").pick).toBe("Pick an icon");
  });
});

describe("native sets", () => {
  const d = (id: string, path: string, current = false, reviewState = "in_review", option: string | null = path) => ({
    id,
    title: `Title ${path}`,
    path,
    reviewState,
    removed: false,
    current,
    ...(option === null ? {} : { option }),
  });

  it("group documents with option labels by family; labels without one are one group; the rest are no one's alternatives", () => {
    const wa = { path: "wireframes-a", option: "wireframes-a" };
    const wb = { path: "wireframes-b", option: "wireframes-b" };
    const go = { path: "go", option: "go" };
    const stop = { path: "stop", option: "stop" };
    const epic = { path: "Epic" };
    expect(alternativeSets([epic, wa, go, wb, stop], "options")).toEqual([
      { family: "wireframes-", docs: [wa, wb] },
      { family: "option-", docs: [go, stop] },
    ]);
    // One alternative left (the others rejected) is a choice already made.
    expect(alternativeSets([epic, wa], "options")).toEqual([]);
    // A plan still groups by path family.
    expect(alternativeSets([{ path: "concept-a" }, { path: "go" }])).toEqual([]);
  });

  it("tick only the chosen document's own alternatives to reject", () => {
    const ticks = chooseCandidates(
      [
        d("a", "concept-a", true),
        d("b", "concept-b"),
        d("x", "concept-c", false, "draft"),
        d("w", "wireframes-a"),
        d("e", "Epic", false, "in_review", null),
      ],
      "options",
    ).map((c) => [c.path, c.ticked]);
    expect(ticks).toEqual([["concept-b", true]]);
    // A document with no label chooses nothing.
    expect(chooseCandidates([d("e", "Epic", true, "in_review", null), d("b", "concept-b")], "options")).toEqual([]);
  });

  it("say under Approve what else in the set is not approved yet, leaving out the current document's alternatives", () => {
    const docs = [
      d("e", "Epic", true, "in_review", null),
      d("w", "Wireframes", false, "draft", null),
      d("s", "Stories", false, "approved", null),
      d("a", "concept-a", false, "rejected"),
    ];
    expect(approveAloneNote(docs, "options")).toBe(
      "Not approved yet in this set: Title Wireframes (Draft). Approving approves only this document.",
    );
    expect(approveAloneNote(docs, "plan")).toBeNull();
    const choosing = [d("a", "concept-a", true), d("b", "concept-b")];
    expect(approveAloneNote(choosing, "options")).toBeNull();
  });

  it("say what the choice did without a plan to build", () => {
    const base = { chosenPath: "concept-b", chosenApproved: true, rejectedPaths: ["concept-a"], waitingPaths: [] };
    expect(choiceResult({ ...base, kind: "options" })).toBe("You chose concept-b. Rejected: concept-a.");
    expect(choiceResult({ ...base, kind: "options", waitingPaths: ["concept-c"] })).toBe(
      "You chose concept-b. Rejected: concept-a. Still waiting: concept-c.",
    );
    expect(choiceResult(base)).toBe("You chose concept-b. Rejected: concept-a. The plan is ready to build.");
  });
});

describe("read only wording", () => {
  it("a read-only document that is not review-locked: why, how to change it, and Make editable for a writer", () => {
    const b = lockBannerText({
      state: "in_review",
      version: 3,
      canAct: true,
      agentName: "Doc writer",
      readOnly: true,
      canSetReadOnly: true,
    });
    expect(b).toEqual({
      text: "Read only for people: comment here, then send the threads to Doc writer to make the edits.",
      action: { kind: "editable", label: "Make editable", after: "" },
    });
    expect(
      lockBannerText({ state: "draft", version: 1, canAct: false, agentName: null, readOnly: true })?.action,
    ).toBeNull();
    expect(readOnlyBannerText(null, false).text).toBe("Read only for people: comment here, and agents make the edits.");
  });

  it("the review lock's wording wins over read only", () => {
    const b = lockBannerText({ state: "approved", version: 5, canAct: true, agentName: null, readOnly: true });
    expect(b?.action?.kind).toBe("reopen");
    expect(lockedSaveWord("approved", true)).toBe("Read only: approved");
    expect(lockedSaveWord("draft", true)).toBe("Read only");
    expect(lockedSaveWord("archived", false)).toBe("Read only: archived");
  });
});

describe("lockBannerText", () => {
  const say = (b: ReturnType<typeof lockBannerText>) =>
    b ? `${b.text}${b.action ? ` [${b.action.label}]${b.action.after}` : ""}` : null;

  it("says nothing while the document is open", () => {
    for (const state of ["draft", "in_review", "changes_requested"] as const)
      expect(lockBannerText({ state, version: 2, canAct: true, agentName: "Writer" })).toBeNull();
  });

  it("an approved document: why it is locked, and Reopen for review to whoever may reopen it", () => {
    expect(say(lockBannerText({ state: "approved", version: 5, canAct: true, agentName: "Doc writer" }))).toBe(
      "Approved (v5). It's locked, so it can't be edited or sent to Doc writer. [Reopen for review] to make changes.",
    );
    expect(lockBannerText({ state: "approved", version: 5, canAct: true, agentName: null })?.text).toBe(
      "Approved (v5). It's locked, so it can't be edited.",
    );
    expect(lockBannerText({ state: "approved", version: 5, canAct: true, agentName: null })?.action?.kind).toBe(
      "reopen",
    );
  });

  it("anyone else is told to ask, with no button and no agent", () => {
    const b = lockBannerText({ state: "approved", version: 5, canAct: false, agentName: "Doc writer" });
    expect(b).toEqual({
      text: "Approved (v5) and locked. To change it, ask someone who can edit it to reopen it.",
      action: null,
    });
    expect(ASK_TO_REOPEN).toBe("Approved and locked. To change it, ask someone who can edit it to reopen it.");
  });

  it("a rejected document has the same shape", () => {
    expect(say(lockBannerText({ state: "rejected", version: 3, canAct: true, agentName: null }))).toBe(
      "Rejected (v3). It's locked, so it can't be edited. [Reopen for review] to make changes.",
    );
    expect(say(lockBannerText({ state: "rejected", version: 3, canAct: false, agentName: null }))).toBe(
      "Rejected (v3) and locked. To change it, ask someone who can edit it to reopen it.",
    );
  });

  it("an archived document offers Unarchive, or says to ask its owner", () => {
    const b = lockBannerText({ state: "archived", version: 4, canAct: true, agentName: "Doc writer" });
    expect(say(b)).toBe(
      "Archived (v4). It's locked, so it can't be edited or sent to Doc writer. [Unarchive] to make changes.",
    );
    expect(b?.action?.kind).toBe("unarchive");
    expect(say(lockBannerText({ state: "archived", version: 4, canAct: false, agentName: null }))).toBe(
      "Archived (v4) and locked. To change it, ask its owner to unarchive it.",
    );
  });
});

describe("a document in a set: the server's stage words", () => {
  const stage = (over: Partial<NonNullable<ReviewPayload["stage"]>>): ReviewPayload["stage"] => ({
    of: "stage",
    label: "Directions",
    state: "approved",
    headline: "Approved · picking next step",
    line: "feature-router is choosing what comes next",
    markers: [],
    facts: { done: false, holder: ["feature-router"], working: true },
    actions: ["change_my_verdict"],
    ...over,
  });

  it("shows the headline, line and marker lines as written, never the document's own words", () => {
    const r = review({ state: "approved", stage: stage({ markers: ["Parked by Dana · until Mon"] }) });
    expect(bannerText(r)).toBe("Approved · picking next step");
    expect(stageLines(r)).toEqual(["feature-router is choosing what comes next", "Parked by Dana · until Mon"]);
    expect(bannerTitle(r)).toBe(
      "Approved · picking next step · feature-router is choosing what comes next · Parked by Dana · until Mon",
    );
    expect(stageLines(review({}))).toEqual([]);
  });

  it("an approved document never tells a reviewer to ask someone to reopen it (M5)", () => {
    const b = lockBannerText({ state: "approved", version: 2, canAct: false, agentName: null, inStage: true });
    expect(b?.text).toBe("Approved (v2) and locked.");
    expect(b?.text).not.toContain("reopen");
  });

  it("Change my verdict maps to the verdict the reviewer has not given, and offers no fresh Request changes", () => {
    expect(changeOnly(review({ state: "approved", stage: stage({}) }))).toBe(true);
    const base = { read: 2, current: 2, raced: false, changeOnly: true };
    expect(verdictControls({ ...base, state: "approved", mine: "approved" })).toMatchObject({
      approve: null,
      changes: "Change my verdict: request changes on v2",
    });
    expect(verdictControls({ ...base, state: "changes_requested", mine: "changes_requested" })).toMatchObject({
      approve: "Change my verdict: approve v2",
      changes: null,
    });
    expect(changeOnly(review({ stage: stage({ actions: ["approve", "request_changes"] }) }))).toBe(false);
  });

  it("names force approve Approve without waiting in a set", () => {
    expect(forceLabel(review({ stage: stage({}) }))).toBe("Approve without waiting");
    expect(forceLabel(review({}))).toBe("Force approve");
  });

  it("offers the issue to confirm as Use KEY and Switch project to KEY, only when both actions are offered", () => {
    const choice = { project: "jira:PROJ-123", set: "jira:PROJ-9" };
    const offered = stage({ actions: ["use_project_issue", "switch_project_issue"], issueChoice: choice });
    expect(issueChoiceButtons(review({ stage: offered }))).toEqual([
      { use: "project", label: "Use PROJ-123" },
      { use: "set", label: "Switch project to PROJ-9" },
    ]);
    const none = stage({
      actions: ["use_project_issue", "switch_project_issue"],
      issueChoice: { ...choice, project: null },
    });
    expect(issueChoiceButtons(review({ stage: none }))[0].label).toBe("Keep the project without an issue");
    expect(issueChoiceButtons(review({ stage: stage({ issueChoice: choice }) }))).toEqual([]);
    expect(issueChoiceButtons(review({}))).toEqual([]);
  });

  it("offers the project's own buttons to its owner, in the server's order", () => {
    const parked = stage({
      project: { id: "p", state: "parked", actions: ["unpark", "change_date", "stop", "mark_done"], parkedUntil: null },
    });
    expect(projectButtons(review({ stage: parked })).map((b) => b.label)).toEqual([
      "Unpark",
      "Change date…",
      "Stop…",
      "Mark project done…",
    ]);
    const ended = stage({ project: { id: "p", state: "ended", actions: ["reopen"], parkedUntil: null } });
    expect(projectButtons(review({ stage: ended }))).toEqual([{ action: "reopen", label: "Reopen project" }]);
    expect(projectButtons(review({ stage: stage({}) }))).toEqual([]);
    expect(projectButtons(review({}))).toEqual([]);
  });
});

describe("defaultSideTab: where a page opens with no ?tab=", () => {
  const can = (over: Partial<ReviewPayload["can"]>) => ({ ...review({}).can, ...over });
  const stage = (state: string, actions: string[]): ReviewPayload["stage"] => ({
    of: "stage",
    label: "Plan",
    state,
    headline: "x",
    line: null,
    markers: [],
    facts: { done: false, holder: [], working: false },
    actions,
  });

  it("opens Review for a reviewer who owes a verdict on the current version", () => {
    const owes = review({ can: can({ review: true }), reviewers: [rv({ me: true, current: true })] });
    expect(defaultSideTab(owes)).toBe("review");
    // A verdict on an older version is owed again.
    const older = review({
      can: can({ review: true }),
      reviewers: [rv({ me: true, current: false, verdict: "approved", versionNumber: 3 })],
    });
    expect(defaultSideTab(older)).toBe("review");
  });

  it("keeps the usual default for a reviewer who gave their verdict, someone not asked, or an approved document", () => {
    const given = review({
      can: can({ review: true }),
      reviewers: [rv({ me: true, current: true, verdict: "approved", versionNumber: 4 })],
    });
    expect(defaultSideTab(given)).toBeNull();
    expect(defaultSideTab(review({ reviewers: [rv({ current: true })] }))).toBeNull();
    expect(
      defaultSideTab(review({ state: "approved", can: can({ review: true }), reviewers: [rv({ me: true })] })),
    ).toBeNull();
  });

  it("opens Review for the owner after a send-back or a failed run", () => {
    expect(defaultSideTab(review({ state: "changes_requested", can: can({ submit: true }) }))).toBe("review");
    expect(defaultSideTab(review({ state: "changes_requested" }))).toBeNull();
    expect(defaultSideTab(review({ stage: stage("changes_asked", ["end_stage"]) }))).toBe("review");
    // Someone else on a stage with changes asked: no owner action, the usual default.
    expect(defaultSideTab(review({ stage: stage("changes_asked", []) }))).toBeNull();
    expect(defaultSideTab(review({ stage: stage("being_revised", ["end_stage", "retry"]) }))).toBe("review");
    expect(defaultSideTab(review({ stage: stage("being_revised", ["end_stage"]) }))).toBeNull();
  });
});
