import { describe, expect, it } from "vitest";
import type { ReviewPayload, ReviewerPayload } from "./api.js";
import {
  reviewMovedOnSave,
  REBUILT_BANNER_TEXT,
  bannerTail,
  bannerText,
  pillParts,
  pillText,
  verdictCountsText,
  isReopenCopy,
  owesVerdict,
  opensOnReview,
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
  alternativeSets,
  approveAloneNote,
  choiceResult,
  chooseCandidates,
  optionFamily,
  optionSets,
  optionSetWords,
  planAlternatives,
  ASK_TO_REOPEN,
  ASK_TO_UNLOCK_BELOW,
  REVIEWED_CHANGES,
  reviewedApproved,
  reviewerMayUnlock,
  changeWindowOpen,
  lockBannerText,
  lockWord,
  badgeText,
  documentIdOf,
  evidenceText,
  eventText,
  inputChangedText,
  runFailedText,
  stateControls,
  finishedRepublishText,
  startsReview,
  viewerRoleText,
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

  it("words the top-bar pill short, in parts it is cut between: no version, no 'reviewers' or stage (rounds 14)", () => {
    const set = { id: "s", gate: false, gateKind: null, gateTier: null, report: false, stage: "Critique" };
    expect(pillParts(review({ state: "changes_requested", progress: { approved: 3, total: 7 } }))).toEqual([
      "Working",
      "changes requested",
      "3 of 7 approved",
    ]);
    expect(pillText(review({ set: { ...set, countStage: "Critique" } }))).toBe("Waiting · 1 of 2 approved");
    expect(pillText(review({ state: "draft", progress: { approved: 0, total: 0 } }))).toBe("Working");
    expect(
      pillText(
        review({
          state: "approved",
          forced: { byName: "Chris", versionNumber: 4, notes: ["Sam had not reviewed v4"] },
        }),
      ),
    ).toBe("Done · Accepted (forced by Chris)");
  });

  it("counts every verdict on the current version, not only approvals (critic round 14)", () => {
    const counts = verdictCountsText([
      rv({ verdict: "approved", current: true }),
      rv({ verdict: "approved", current: true }),
      rv({ verdict: "changes_requested", current: true }),
      rv({ verdict: "approved", current: false }),
      rv({ verdict: "none" }),
    ]);
    expect(counts).toBe("2 approved · 1 changes requested · 2 waiting");
    expect(verdictCountsText([rv({ verdict: "approved", current: true })])).toBe("1 approved");
    expect(verdictCountsText([rv({}), rv({})])).toBe("2 waiting");
    // Stopped or done work asks no one (#721 R15 1.5): its unanswered reviewers are not "waiting".
    expect(verdictCountsText([rv({ verdict: "approved", current: true }), rv({})], true)).toBe(
      "1 approved · 1 no verdict",
    );
  });

  it("words the banner: state, version, progress; forced; draft and archived", () => {
    expect(bannerText(review({}))).toBe("Waiting · v4 · 1 of 2 reviewers approved");
    // In a loop's set whose work holds earlier stages, the count names the document by its stage.
    const set = { id: "s", gate: false, gateKind: null, gateTier: null, report: false, stage: "Critique" };
    expect(bannerText(review({ set: { ...set, countStage: "Critique" } }))).toBe(
      "Waiting · v4 · 1 of 2 reviewers approved this Critique",
    );
    // A stage with nothing before it: the plain count.
    expect(bannerText(review({ set: { ...set, countStage: null } }))).toBe("Waiting · v4 · 1 of 2 reviewers approved");
    // Wrapped up or stopped (#721 R7-1): no count of approvals it no longer waits for.
    // From the facts and the tone, never the label's words (#721 R15 review I7).
    expect(bannerTail(review({ workEnded: "completed" }))).toBe("v4");
    expect(bannerTail(review({ workEnded: "stopped" }))).toBe("v4");
    const line = (label: string, tone?: "ended") =>
      bannerTail(review({ stateLine: { label, sentence: null, super: "waiting", outcome: null, tone } }));
    expect(line("Ended · 1 done, 1 stopped", "ended")).toBe("v4");
    expect(line("Stopped")).toBe("v4 · 1 of 2 reviewers approved");
    expect(bannerText(review({ state: "changes_requested" }))).toBe(
      "Working · changes requested · v4 · 1 of 2 reviewers approved",
    );
    expect(bannerText(review({ state: "draft", progress: { approved: 0, total: 0 } }))).toBe("Working · v4");
    expect(bannerText(review({ state: "archived" }))).toBe("Archived · v4");
    // Declined: the state and version only; the reviewers' progress no longer means anything.
    expect(bannerText(review({ state: "rejected" }))).toBe("Done · Declined · v4");
    expect(
      bannerText(
        review({
          state: "approved",
          forced: { byName: "Chris", versionNumber: 4, notes: ["Sam had not reviewed v4"] },
        }),
      ),
    ).toBe("Done · Accepted (forced by Chris) · Sam had not reviewed v4");
    expect(bannerText(review({ state: "approved", progress: { approved: 2, total: 2 } }))).toBe(
      "Done · Accepted · v4 · 2 of 2 reviewers approved",
    );
  });

  it("names the rejected state and event, and counts it as locked", () => {
    expect(badgeText(review({ state: "rejected" }))).toBe("Done · Declined");
    expect(EVENT_LABEL.rejected).toBe("rejected");
    expect(isLockedState("rejected")).toBe(true);
    expect(isLockedState("in_review")).toBe(false);
    expect(isLockedState("replaced")).toBe(true);
    expect(isLockedState("finished")).toBe(false);
    expect(badgeText(review({ state: "replaced" }))).toBe("Done · Replaced");
  });

  it("words each reviewer's chip", () => {
    expect(reviewerChip(rv({ verdict: "approved", versionNumber: 4, current: true }))).toBe("Approved v4");
    expect(reviewerChip(rv({ verdict: "changes_requested", versionNumber: 3 }))).toBe(
      "Changes requested v3 · older version",
    );
    expect(reviewerChip(rv({}))).toBe("No verdict yet");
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

    it("a carried stage (reached only with can.review): the late verdict change is offered (E4)", () => {
      expect(at("replaced", "approved")).toEqual({
        ...none,
        status: "You approved v4",
        changes: "Request changes on v4",
      });
      expect(at("replaced", "changes_requested")).toEqual({
        ...none,
        status: "You requested changes on v4",
        approve: "Approve v4",
      });
      const carried = review({
        state: "replaced",
        reviewers: [rv({ me: true })],
        can: { ...review({}).can, review: true },
      });
      expect(viewerRoleText({ comment: true }, carried)).toBe("Reviewer");
      expect(viewerRoleText({ comment: true }, { ...carried, can: { ...carried.can, review: false } })).toBe(
        "Comment only",
      );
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
      "Not closed yet in this set: Title Wireframes (Working). Approving approves only this document.",
    );
    expect(approveAloneNote(docs, "plan")).toBeNull();
    const choosing = [d("a", "concept-a", true), d("b", "concept-b")];
    expect(approveAloneNote(choosing, "options")).toBeNull();
  });

  it("say what the choice did without a plan to build", () => {
    const base = { chosenPath: "concept-b", chosenApproved: true, rejectedPaths: ["concept-a"], waitingPaths: [] };
    expect(choiceResult({ ...base, kind: "options" })).toBe("You chose concept-b. Not chosen: concept-a.");
    expect(choiceResult({ ...base, kind: "options", waitingPaths: ["concept-c"] })).toBe(
      "You chose concept-b. Not chosen: concept-a. Still waiting: concept-c.",
    );
    expect(choiceResult(base)).toBe("You chose concept-b. Not chosen: concept-a. The plan is ready to build.");
  });
});

describe("lockBannerText", () => {
  it("a stage stopped by a redo says it is being built again, never to reopen it (critic round 11)", () => {
    const b = lockBannerText({
      state: "in_review",
      version: 1,
      canAct: false,
      agentName: null,
      workEnded: "stopped",
      rebuilt: true,
    });
    expect(b?.text).toBe(REBUILT_BANNER_TEXT);
    expect(b?.text).not.toContain("Reopen");
  });
  const say = (b: ReturnType<typeof lockBannerText>) =>
    b ? `${b.text}${b.action ? ` [${b.action.label}]${b.action.after}` : ""}` : null;

  it("says nothing while the document is open", () => {
    for (const state of ["draft", "in_review", "changes_requested"] as const)
      expect(lockBannerText({ state, version: 2, canAct: true, agentName: "Writer" })).toBeNull();
  });

  it("an approved document: why it is locked, and Reopen for review to whoever may reopen it", () => {
    expect(say(lockBannerText({ state: "approved", version: 5, canAct: true, agentName: "Doc writer" }))).toBe(
      "Done · Accepted (v5). It's locked, so it can't be edited or sent to Doc writer. [Reopen for review] to make changes.",
    );
    expect(lockBannerText({ state: "approved", version: 5, canAct: true, agentName: null })?.text).toBe(
      "Done · Accepted (v5). It's locked, so it can't be edited.",
    );
    expect(lockBannerText({ state: "approved", version: 5, canAct: true, agentName: null })?.action?.kind).toBe(
      "reopen",
    );
  });

  it("a stage carried on says so, never Replaced; a real replacement keeps Replaced (#721 FR1)", () => {
    const carried = { title: "Critique", carried: true };
    expect(
      lockBannerText({ state: "replaced", version: 1, canAct: false, agentName: null, replacedBy: carried }),
    ).toEqual({
      text: "This stage is closed; its points were carried into Critique. To change it, ask someone who can edit it to reopen it.",
      action: null,
    });
    expect(
      lockBannerText({ state: "replaced", version: 1, canAct: true, agentName: null, replacedBy: carried })?.text,
    ).toBe("This stage is closed; its points were carried into Critique. It's locked, so it can't be edited.");
    expect(
      lockBannerText({
        state: "replaced",
        version: 1,
        canAct: false,
        agentName: null,
        replacedBy: { title: "Plan v2", carried: false },
      })?.text,
    ).toBe("Done · Replaced (v1) and locked. To change it, ask someone who can edit it to reopen it.");
    expect(lockWord("replaced", { replacedBy: carried })).toBe("carried forward");
    expect(lockWord("replaced", { replacedBy: { carried: false } })).toBe("replaced");
    // Locked because its work ended (critic round 10): said as such, never the raw review state.
    expect(lockWord("in_review", { workEnded: "stopped" })).toBe("stopped");
    expect(lockWord("in_review", { workEnded: "completed" })).toBe("marked done");
    expect(lockWord("changes_requested")).toBe("changes requested");
    // The stage close's label repeats the badge: said once.
    expect(
      badgeText({
        state: "replaced",
        replacedBy: { id: "c", title: "Critique: gift", carried: true },
        label: "Carried into critique",
      }),
    ).toBe("Carried into Critique: gift");
    expect(badgeText({ state: "finished", label: "QA: Fail" })).toBe("Finished by author · QA: Fail");
  });

  it("anyone else is told to ask, with no button and no agent", () => {
    const b = lockBannerText({ state: "approved", version: 5, canAct: false, agentName: "Doc writer" });
    expect(b).toEqual({
      text: "Done · Accepted (v5) and locked. To change it, ask someone who can edit it to reopen it.",
      action: null,
    });
    expect(ASK_TO_REOPEN).toBe("Done · Accepted and locked. To change it, ask someone who can edit it to reopen it.");
  });

  it("a named reviewer who could unlock it is told their Request changes does", () => {
    const b = lockBannerText({
      state: "approved",
      version: 5,
      canAct: false,
      agentName: null,
      reviewerMayUnlock: true,
    });
    // The banner carries the action itself (#721 R6-6): its button opens the Review tab's Request changes step.
    expect(b?.text).toBe("Done · Accepted (v5) and locked.");
    expect(b?.action).toEqual({
      kind: "changes",
      label: "Request changes",
      after: " to unlock it, or ask someone who can edit it to reopen it.",
    });
    expect(ASK_TO_UNLOCK_BELOW).toBe(
      "Done · Accepted and locked. Request changes below to unlock it, or ask someone who can edit it to reopen it.",
    );
    // Archived is the owner's to undo, whoever reviewed it.
    expect(
      lockBannerText({ state: "archived", version: 5, canAct: false, agentName: null, reviewerMayUnlock: true })?.text,
    ).toBe("Archived (v5) and locked. To change it, ask its owner to unarchive it.");
  });

  it("reviewerMayUnlock: a named reviewer on a person-approved document only", () => {
    const base = {
      state: "approved",
      forced: null,
      acceptedByAgent: null,
      can: { review: true, reopen: false },
    } as unknown as Parameters<typeof reviewerMayUnlock>[0];
    expect(reviewerMayUnlock(base)).toBe(true);
    expect(reviewerMayUnlock({ ...base, can: { ...base.can, reopen: true } })).toBe(false);
    expect(reviewerMayUnlock({ ...base, can: { ...base.can, review: false } })).toBe(false);
    expect(reviewerMayUnlock({ ...base, forced: {} } as typeof base)).toBe(false);
    expect(reviewerMayUnlock({ ...base, state: "in_review" })).toBe(false);
    // The loop's last stage: nothing comes after it to unlock for (#721 R15 1.2).
    expect(reviewerMayUnlock({ ...base, routing: { lastStage: true } } as unknown as typeof base)).toBe(false);
  });

  it("while the change window is open an approved document reads changeable, never locked (#721 R15 2.2)", () => {
    const base = {
      state: "approved",
      forced: null,
      acceptedByAgent: null,
      can: { review: true, reopen: false },
      routing: { lastVerdict: { settling: true, mine: true } },
    } as unknown as Parameters<typeof changeWindowOpen>[0];
    expect(changeWindowOpen(base)).toBe(true);
    // Read from the server: the router has started (no longer settling), the last stage, a force approval.
    expect(
      changeWindowOpen({ ...base, routing: { lastVerdict: { settling: false, mine: true } } } as typeof base),
    ).toBe(false);
    // The last stage too: its verdicts can change for that minute (SC7).
    expect(
      changeWindowOpen({ ...base, routing: { lastStage: true, lastVerdict: { settling: true } } } as typeof base),
    ).toBe(true);
    expect(changeWindowOpen({ ...base, forced: {} } as typeof base)).toBe(false);
    expect(changeWindowOpen({ ...base, can: { review: false, reopen: false } } as typeof base)).toBe(false);
    const b = lockBannerText({
      state: "approved",
      version: 5,
      canAct: false,
      agentName: null,
      reviewerMayUnlock: true,
      changeWindowOpen: true,
    });
    expect(b).toEqual({ text: "Approved (v5) · you can change this until the next stage starts.", action: null });
    expect(b?.text).not.toMatch(/locked/u);
    // A person who can reopen keeps the way out, with the same words.
    expect(
      lockBannerText({ state: "approved", version: 5, canAct: true, agentName: null, changeWindowOpen: true }),
    ).toEqual({
      text: "Approved (v5) · you can change this until the next stage starts.",
      action: { kind: "reopen", label: "Reopen for review", after: " to make changes." },
    });
  });

  it("the Your review card says where a given verdict stands", () => {
    expect(REVIEWED_CHANGES).toBe("A new version comes back to you for review. You can still approve this one.");
    expect(reviewedApproved(["Sam", "Lee"])).toBe("Waiting for Sam and Lee.");
    expect(reviewedApproved([])).toBe("Nothing else waits on you.");
    expect(reviewedApproved([], ["Lee"])).toBe("Every reviewer has given a verdict. Lee requested changes.");
    expect(reviewedApproved(["Sam"], ["Lee"])).toBe("Waiting for Sam.");
  });

  it("a rejected document has the same shape", () => {
    expect(say(lockBannerText({ state: "rejected", version: 3, canAct: true, agentName: null }))).toBe(
      "Done · Declined (v3). It's locked, so it can't be edited. [Reopen for review] to make changes.",
    );
    expect(say(lockBannerText({ state: "rejected", version: 3, canAct: false, agentName: null }))).toBe(
      "Done · Declined (v3) and locked. To change it, ask someone who can edit it to reopen it.",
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

describe("review states wording", () => {
  it("badge_text_for_each_state", () => {
    const badge = (over: Partial<ReviewPayload>) => badgeText(review(over));
    expect(badge({ state: "draft" })).toBe("Working");
    expect(badge({ state: "changes_requested" })).toBe("Working · changes requested");
    expect(badge({ state: "changes_requested", changesWaiting: true })).toBe("Waiting · changes requested");
    expect(badge({ state: "in_review" })).toBe("Waiting");
    expect(badge({ state: "approved" })).toBe("Done · Accepted");
    expect(badge({ state: "rejected", declinedBy: "person" })).toBe("Done · Declined");
    expect(badge({ state: "rejected", declinedBy: "choice" })).toBe("Done · Not chosen");
    expect(badge({ state: "finished" })).toBe("Finished by author");
    expect(badge({ state: "replaced" })).toBe("Done · Replaced");
    expect(badge({ state: "replaced", replacedBy: { id: "d2", title: "Round 3" } })).toBe("Done · Replaced by Round 3");
    // The loop carried a stage on (#721 CI): its own words, never "Replaced by".
    expect(badge({ state: "replaced", replacedBy: { id: "d2", title: "Critique", carried: true } })).toBe(
      "Carried into Critique",
    );
    expect(badge({ state: "archived" })).toBe("Archived");
    // The label comes last, after the state.
    expect(badge({ state: "finished", label: "QA: Fail" })).toBe("Finished by author · QA: Fail");
    expect(badge({ state: "in_review", label: "Design review" })).toBe("Waiting · Design review");
  });

  it("shows an agent's close as the agent's, never as a person's approval", () => {
    const accepted = { agentName: "gate-keeper", level: 2, tier: 1 };
    expect(badgeText(review({ state: "approved", acceptedByAgent: accepted }))).toBe(
      "Done · Accepted by agent gate-keeper",
    );
    expect(EVENT_LABEL.agent_accepted).toBe("accepted it as an agent");
    // A stage its project's wrap-up marked done (critic round 10): never the raw "completed".
    expect(EVENT_LABEL.completed).toBe("marked the project done");
    expect(
      evidenceText({
        gateKind: "gate-3-design",
        level: 2,
        tier: 1,
        calls: 24,
        agreement: 0.96,
        seriousMisses: 0,
        windowDays: 30,
        rulesVersion: 3,
      }),
    ).toBe("gate-3-design: level 2 for tier 1; 24 calls, 96% agreement, 0 serious misses in 30 days; rules v3");
  });

  it("labels the Input changed clear and a choice's decline", () => {
    expect(EVENT_LABEL.input_change_cleared).toBe("cleared the Input changed flag on");
    const ev = (kind: string, declinedBy: "person" | "choice" | null) => ({
      id: "e",
      kind,
      actorName: "Sam",
      fromState: "in_review" as const,
      toState: "rejected" as const,
      versionNumber: 1,
      note: null,
      declinedBy,
      createdAt: "2026-11-14T00:00:00Z",
    });
    expect(eventText(ev("rejected", "choice"))).toBe("declined it by choosing another option");
    expect(eventText(ev("rejected", "person"))).toBe("rejected");
    expect(eventText(ev("unknown_kind", null))).toBe("unknown_kind");
  });

  it("mark_finished_shown_only_for_owner_on_draft", () => {
    const can = (over: object) => ({ ...review({}).can, ...over });
    // The server's can.finish is true for the owner (or the document's own agent) on an open, ungated draft.
    expect(stateControls(review({ state: "draft", can: can({ finish: true }) })).finish).toBe(true);
    // Not the owner: the server says no.
    expect(stateControls(review({ state: "draft", can: can({ finish: false }) })).finish).toBe(false);
    // An older server leaves it out.
    expect(stateControls(review({ state: "draft" })).finish).toBe(false);
    // Never once it is in review, finished, or closed some other way, whatever the flag says.
    for (const state of [
      "in_review",
      "changes_requested",
      "approved",
      "rejected",
      "finished",
      "replaced",
      "archived",
    ] as const)
      expect(stateControls(review({ state, can: can({ finish: true }) })).finish).toBe(false);
  });

  it("offers replace, clear and the gate controls from the server's can", () => {
    const can = (over: object) => ({ ...review({}).can, ...over });
    const flags = { inputChanged: [{ inputId: "d1", recorded: 1, current: 2 }], runFailed: null };
    const set = { id: "s1", gate: true, gateKind: "gate-3", gateTier: 2 };
    const c = stateControls(review({ can: can({ replace: true, clearInputChange: true, gate: true }), flags, set }));
    expect(c).toMatchObject({ replace: true, clearInput: true, gate: true, gateTier: true });
    // The tier control is for gate sets only; the toggle needs a set.
    expect(stateControls(review({ can: can({ gate: true }), set: { ...set, gate: false } }))).toMatchObject({
      gate: true,
      gateTier: false,
    });
    expect(stateControls(review({ can: can({ gate: true }), set: null }))).toMatchObject({ gate: false });
    // A report set is never made a gate: no toggle, unless a gate it somehow has is to be removed.
    expect(stateControls(review({ can: can({ gate: true }), set: { ...set, gate: false, report: true } })).gate).toBe(
      false,
    );
    expect(stateControls(review({ can: can({ gate: true }), set: { ...set, report: true } })).gate).toBe(true);
    // Nothing flagged: nothing to clear.
    expect(stateControls(review({ can: can({ clearInputChange: true }) })).clearInput).toBe(false);
  });

  it("a submit starts review from a draft or a finished document, else it changes the reviewers", () => {
    expect(startsReview("draft")).toBe(true);
    expect(startsReview("finished")).toBe(true);
    expect(startsReview("in_review")).toBe(false);
    expect(startsReview("changes_requested")).toBe(false);
  });

  it("says what a new version does to a finished document: a report's run keeps it finished", () => {
    expect(finishedRepublishText(true)).toBe(
      "A new run of the report keeps it finished; its owner's own edit puts it back to Working.",
    );
    expect(finishedRepublishText(false)).toBe("A new version from its author or owner puts it back to Working.");
  });

  it("words the flags", () => {
    const one = { inputId: "d1", recorded: 1, current: 2 };
    expect(inputChangedText(review({}))).toBeNull();
    expect(inputChangedText(review({ flags: { inputChanged: [one], runFailed: null } }))).toMatch(
      /^Input changed: a document/,
    );
    expect(inputChangedText(review({ flags: { inputChanged: [one, one], runFailed: null } }))).toMatch(
      /^Input changed: 2 documents/,
    );
    expect(runFailedText(null)).toBeNull();
    expect(runFailedText({ status: "budget_exhausted" })).toBe(
      "Run failed: the latest run for this set ran out of budget.",
    );
    expect(runFailedText({ status: "cancelled" })).toBe("Run failed: the latest run for this set was stopped.");
  });

  it("reads a document id from an id, a path or an address", () => {
    expect(documentIdOf("abc123")).toBe("abc123");
    expect(documentIdOf(" /d/abc123 ")).toBe("abc123");
    expect(documentIdOf("https://wardby.example.com/d/abc123?tab=review#x")).toBe("abc123");
    expect(documentIdOf("")).toBeNull();
    expect(documentIdOf("two words")).toBeNull();
    expect(documentIdOf("https://example.com/other/abc")).toBeNull();
  });
});

describe("agent-closed gates never read as approvals", () => {
  const accepted = { agentName: "gate-keeper", level: 2, tier: 1 };
  it("the lock banner and the closed text name the agent's close", () => {
    const b = lockBannerText({
      state: "approved",
      version: 3,
      canAct: true,
      agentName: null,
      acceptedByAgent: accepted,
    });
    expect(b?.text).toBe("Done · Accepted by agent gate-keeper (v3). It's locked, so it can't be edited.");
    expect(
      lockBannerText({ state: "approved", version: 3, canAct: false, agentName: null, acceptedByAgent: accepted })
        ?.text,
    ).not.toMatch(/Approved/);
  });
  it("the history line uses the event's own evidence", () => {
    const ev = {
      id: "e",
      kind: "agent_accepted",
      actorName: "Agent",
      fromState: "in_review" as const,
      toState: "approved" as const,
      versionNumber: 1,
      note: null,
      createdAt: "2026-11-14T00:00:00Z",
      evidence: {
        gateKind: "g",
        level: 3,
        tier: 2,
        calls: 1,
        agreement: 1,
        seriousMisses: 0,
        windowDays: 30,
        rulesVersion: 1,
      },
    };
    expect(eventText(ev)).toBe("accepted it as an agent (level 3, tier 2)");
  });
});

describe("owesVerdict (the page opens on Review)", () => {
  const rv = (me: boolean, verdict: "none" | "approved", current: boolean) => ({ me, verdict, current });
  it("a reviewer still owing a verdict on this version, while the document waits on reviewers", () => {
    const r = (state: string, reviewers: ReturnType<typeof rv>[]) =>
      owesVerdict({ state, reviewers } as unknown as Parameters<typeof owesVerdict>[0]);
    expect(r("in_review", [rv(true, "none", false)])).toBe(true);
    expect(r("changes_requested", [rv(true, "approved", false)])).toBe(true);
    expect(r("in_review", [rv(true, "approved", true)])).toBe(false);
    expect(r("in_review", [rv(false, "none", false)])).toBe(false);
    expect(r("approved", [rv(true, "none", false)])).toBe(false);
  });
});

describe("opensOnReview (#721 R6-6): a reviewer with a live verdict lands on Review", () => {
  const me = (verdict: "none" | "approved" | "changes_requested", current = true) => ({
    id: "r1",
    kind: "member" as const,
    name: "Frankie",
    verdict,
    versionNumber: verdict === "none" ? null : 1,
    note: null,
    current,
    me: true,
  });
  const r = (over: Partial<ReviewPayload>): ReviewPayload => ({
    state: "in_review",
    currentVersion: 1,
    progress: { approved: 0, total: 1 },
    reviewers: [me("none", false)],
    finalApprover: null,
    forced: null,
    routing: null,
    events: [],
    can: { submit: false, review: true, force: false, reopen: false, archive: false, unarchive: false },
    ...over,
  });
  it("owes a verdict, or gave one that can still change while the document is open", () => {
    expect(opensOnReview(r({}))).toBe(true);
    expect(opensOnReview(r({ reviewers: [me("approved")] }))).toBe(true);
    expect(opensOnReview(r({ state: "changes_requested", reviewers: [me("changes_requested")] }))).toBe(true);
    // Not their review to give.
    expect(opensOnReview(r({ reviewers: [me("approved")], can: { ...r({}).can, review: false } }))).toBe(false);
  });
  it("an accepted document they may unlock, while its router's minute runs", () => {
    const settling = {
      router: { id: "a", name: "frank-router" },
      jobs: [],
      lastVerdict: { settling: true, mine: true },
    };
    expect(opensOnReview(r({ state: "approved", reviewers: [me("approved")], routing: settling }))).toBe(true);
    // Once its router started, or with no router, the page opens as usual (the banner carries Request changes).
    const started = { ...settling, lastVerdict: { settling: false, mine: true, started: true as const } };
    expect(opensOnReview(r({ state: "approved", reviewers: [me("approved")], routing: started }))).toBe(false);
    expect(opensOnReview(r({ state: "approved", reviewers: [me("approved")] }))).toBe(false);
    // Someone who may reopen it is not unlocking it with a verdict.
    expect(
      opensOnReview(
        r({ state: "approved", reviewers: [me("approved")], routing: settling, can: { ...r({}).can, reopen: true } }),
      ),
    ).toBe(false);
  });
  it("after a send-back or a failure, whoever may act on it opens on Review (#721 R16 4.5)", () => {
    const owner = { submit: true, review: false, force: false, reopen: false, archive: true, unarchive: false };
    const noOne = { ...owner, submit: false, archive: false };
    // Sent back to its author.
    expect(opensOnReview(r({ state: "changes_requested", reviewers: [], can: owner }))).toBe(true);
    // A run that failed on it.
    const failed = { inputChanged: [], runFailed: { runId: "x", agentId: "a", status: "failed" } };
    expect(opensOnReview(r({ state: "draft", reviewers: [], can: owner, flags: failed }))).toBe(true);
    // A brief whose hand-off started nothing.
    const nothing = {
      router: { id: "a", name: "frank-router" },
      jobs: [],
      lastVerdict: null,
      handoff: { router: "frank-router", nothing: true },
    } as unknown as ReviewPayload["routing"];
    expect(opensOnReview(r({ state: "finished", reviewers: [], can: owner, routing: nothing }))).toBe(true);
    // Someone who can do nothing about a send-back or a failed run keeps Comments.
    expect(opensOnReview(r({ state: "changes_requested", reviewers: [], can: noOne }))).toBe(false);
    expect(opensOnReview(r({ state: "draft", reviewers: [], can: noOne, flags: failed }))).toBe(false);
    // Nothing went wrong: Comments, as before.
    expect(opensOnReview(r({ state: "draft", reviewers: [], can: owner }))).toBe(false);
  });
});

describe("reviewMovedOnSave (#721 R16 4.2)", () => {
  it("re-reads the review when the save moved its state, never for an older server", () => {
    expect(reviewMovedOnSave({ reviewState: "draft" }, { state: "finished" })).toBe(true);
    expect(reviewMovedOnSave({ reviewState: "draft" }, { state: "draft" })).toBe(false);
    expect(reviewMovedOnSave({}, { state: "finished" })).toBe(false);
  });
});
