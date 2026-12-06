/** The review-state fields on the MCP read surfaces (#721): enums and ids in the structure, text lifted out. */
import { describe, expect, it } from "vitest";
import type { ReviewView } from "../../core/documents/review.js";
import type { WorkList, WorkRow } from "../../core/work/rows.js";
import { workListCard } from "../apps/card-data.js";
import { reviewPayload } from "./documents.js";
import { liftText } from "./work.js";
import { VERDICT_FINAL_TEXT, verdictChangeUntilText } from "../../core/work/state.js";

const SECRET = "fake-secret-label-7c1e";

describe("liftText", () => {
  it("keeps the review enums and lifts label, reason and note", () => {
    const lines = new Map<string, string>();
    const out = liftText(
      {
        id: "row1",
        superState: "closed",
        outcome: "declined",
        workState: "parked",
        declinedBy: "choice",
        label: `QA ${SECRET}`,
        workStateReason: `why ${SECRET}`,
        note: `n ${SECRET}`,
      },
      lines,
      "row1",
    );
    expect(out).toEqual({
      id: "row1",
      superState: "closed",
      outcome: "declined",
      workState: "parked",
      declinedBy: "choice",
    });
    expect(lines.get("row1.label")).toBe(`QA ${SECRET}`);
    expect(lines.get("row1.workStateReason")).toContain(SECRET);
    expect(JSON.stringify(out)).not.toContain(SECRET);
  });
});

const view = {
  documentId: "d1",
  state: "replaced",
  currentVersion: 2,
  progress: { approved: 0, total: 0 },
  reviewers: [],
  finalApprover: null,
  forced: null,
  events: [],
  routing: null,
  can: { submit: false, archive: false, unarchive: false },
  declinedBy: "choice",
  replacedBy: { id: "d2", title: `newer ${SECRET}`, carried: false },
  label: `QA ${SECRET}`,
  labelOptions: [],
  superState: "closed",
  outcome: "replaced",
  flags: {
    inputChanged: [{ inputId: "i1", recorded: 1, current: 2 }],
    runFailed: { runId: "r1", agentId: "a1", status: "failed" },
  },
  acceptedByAgent: { agentName: `Bot ${SECRET}`, level: 3, tier: 2 },
  set: null,
} as unknown as ReviewView;

describe("reviewPayload", () => {
  it("a stage close in the history reads as carried, in reviewText and as carried: true (#721 FR1)", () => {
    const carried = {
      ...view,
      replacedBy: { id: "d2", title: "Critique", carried: true },
      events: [
        {
          id: "e1",
          kind: "replaced",
          actorRef: null,
          actorName: "feature-router",
          fromState: "draft",
          toState: "replaced",
          versionNumber: 1,
          note: null,
          overridden: [],
          declinedBy: null,
          evidence: null,
          carried: true,
          createdAt: new Date("2026-12-01T00:00:00Z"),
        },
      ],
    } as unknown as ReviewView;
    const out = reviewPayload(carried);
    expect(out.reviewText).toContain('"feature-router" carried v1 into "Critique"');
    expect(out.events[0]).toMatchObject({ kind: "replaced", carried: true });
  });

  it("carries the enums, ids, flags and numbers; the text stays in reviewText", () => {
    const { reviewText, ...structure } = reviewPayload(view);
    expect(structure).toMatchObject({
      superState: "closed",
      outcome: "replaced",
      declinedBy: "choice",
      replacedBy: "d2",
      inputChanged: [{ inputId: "i1", recorded: 1, current: 2 }],
      runFailed: { runId: "r1", agentId: "a1", status: "failed" },
      acceptedByAgent: { level: 3, tier: 2 },
    });
    expect(JSON.stringify(structure)).not.toContain(SECRET);
    expect(reviewText).toContain("QA");
  });

  it("says Replaced by, or Carried into where the loop carried a stage on, in the wrapped text only (#721 CI)", () => {
    const replaced = reviewPayload(view);
    expect(replaced.replacedByCarried).toBe(false);
    expect(replaced.reviewText).toContain(`Closed · Replaced by "newer ${SECRET}".`);
    const carried = reviewPayload({ ...view, replacedBy: { id: "d2", title: "Critique", carried: true } });
    expect(carried.replacedByCarried).toBe(true);
    expect(carried.reviewText).toContain('Carried into "Critique".');
    expect(carried.reviewText).not.toContain("Replaced by");
  });
});

describe("workListCard", () => {
  it("names superState, outcome and workState, never a label or reason", () => {
    const row = {
      title: "T",
      state: { summary: "s", tone: "t" },
      waitingOn: null,
      issue: null,
      agentName: null,
      workState: "parked",
      workStateReason: `why ${SECRET}`,
      documents: [
        {
          id: "d1",
          title: "D",
          kind: "document",
          state: "rejected",
          option: null,
          label: `QA ${SECRET}`,
          superState: "closed",
          outcome: "declined",
          canApprove: false,
          canChoose: false,
        },
      ],
    } as unknown as WorkRow;
    const card = workListCard({
      tab: "all",
      q: "",
      result: { counts: {}, rows: [row], quiet: [] } as unknown as WorkList,
    });
    expect(card.rows[0]).toMatchObject({
      workState: "parked",
      documents: [{ superState: "closed", outcome: "declined" }],
    });
    expect(JSON.stringify(card)).not.toContain(SECRET);
  });
});

describe("reviewPayload: the last verdict's settle window (#721)", () => {
  const reviewer = (me: boolean) => ({
    id: me ? "r1" : "r2",
    ref: me ? "p1" : "p2",
    kind: "member",
    name: me ? "Ann" : "Lee",
    verdict: "approved",
    versionNumber: 2,
    note: null,
    current: true,
    me,
    commentCount: 0,
  });
  const routed = (lastVerdict: { settling: boolean; mine: boolean; started?: true; queued?: true } | null) =>
    ({
      ...view,
      state: "approved",
      reviewers: [reviewer(true), reviewer(false)],
      acceptedByAgent: null,
      routing: { router: { id: "fr", name: "feature-router" }, jobs: [], lastVerdict },
    }) as unknown as ReviewView;

  it("tells the last reviewer the router starts in about a minute, in the page's words", () => {
    const out = reviewPayload(routed({ settling: true, mine: true }));
    expect(out.routerStartsSoon).toBe(true);
    expect(out.reviewText).toContain(
      "You're the last reviewer. feature-router starts in about a minute: add or change your note before then.",
    );
    expect(reviewPayload(routed({ settling: true, mine: false })).reviewText).toContain(
      "Every reviewer has given a verdict. feature-router starts in about a minute.",
    );
  });

  it("a note saved after the router started says it did not reach it and where it goes; otherwise nothing is added", () => {
    const started = routed({ settling: false, mine: true, started: true });
    expect(reviewPayload(started, [], { noted: true }).reviewText).toContain(
      "Saved, but too late: feature-router had already started. The next stage's owner can send it on.",
    );
    expect(
      reviewPayload(routed({ settling: false, mine: true, queued: true }), [], { noted: true }).reviewText,
    ).toContain(
      "Saved, but too late: feature-router's next run already has this verdict as it was. The next stage's owner can send it on.",
    );
    // With a document written from it (#721 change 2): the page's words, naming it, its owner and agent; and the
    // reviewer's line marks the note.
    const written = {
      ...started,
      reviewers: [{ ...reviewer(true), note: "late", noteLate: { title: "Critique: gifts", router: null } }],
      writtenFrom: { title: "Critique: gifts", owner: "Dana Owner", agent: "loop-critic" },
    } as unknown as ReviewView;
    const text = reviewPayload(written, [], { noted: true }).reviewText;
    expect(text).toContain(
      "Saved, but too late for Critique: gifts: feature-router had already started. Dana Owner can still send it to loop-critic from Critique: gifts.",
    );
    expect(text).toContain('Reviewer "Ann": approved v2 — note: late (added after Critique: gifts was started)');
    // A router that never started (refused, failed): nothing about the router.
    expect(reviewPayload(routed({ settling: false, mine: true }), [], { noted: true }).reviewText).not.toContain(
      "feature-router",
    );
    // Once it has started: the router decides what comes next, as the Review tab says (#721 MC4).
    const plain = reviewPayload(started);
    expect(plain.routerStartsSoon).toBe(false);
    expect(plain.reviewText).toContain("feature-router decides what comes next.");
  });

  it("says how long the caller's verdict can still change, as the Review tab (#721 D2)", () => {
    const until = verdictChangeUntilText("feature-router");
    // In review, others still owe one: until the router starts.
    const open = { ...routed(null), state: "in_review", forced: null } as unknown as ReviewView;
    expect(reviewPayload(open).reviewText).toContain(until);
    // Every verdict in, settling: still until it starts.
    expect(reviewPayload(routed({ settling: true, mine: true })).reviewText).toContain(until);
    // Started or queued: nothing (the late line says it instead).
    for (const last of [
      { settling: false, mine: true, started: true as const },
      { settling: false, mine: true, queued: true as const },
    ])
      expect(reviewPayload(routed(last)).reviewText).not.toContain("You can change this");
    // Closed, its router never started: no "until" that won't come.
    expect(reviewPayload(routed({ settling: false, mine: true })).reviewText).not.toContain("You can change this");
    // Force-approved: final.
    const forced = {
      ...routed(null),
      forced: { byName: "Dana", versionNumber: 2, notes: [] },
    } as unknown as ReviewView;
    expect(reviewPayload(forced).reviewText).toContain(VERDICT_FINAL_TEXT);
  });

  it("while others still owe a verdict, who it waits for and that the router decides then, as the Review tab (#721 MC4)", () => {
    const waiting = {
      ...routed(null),
      state: "in_review",
      reviewers: [reviewer(true), { ...reviewer(false), verdict: "none", versionNumber: null }],
    } as unknown as ReviewView;
    expect(reviewPayload(waiting).reviewText).toContain(
      "Waiting for Lee. When every reviewer has given a verdict, feature-router decides what comes next.",
    );
    // No "Waiting for…" once the document has an outcome, or on a forced approval (#721 MC4).
    for (const over of [{ state: "rejected" }, { forced: { byName: "Ann", versionNumber: 2, notes: [] } }]) {
      expect(reviewPayload({ ...waiting, ...over } as unknown as ReviewView).reviewText).not.toContain("Waiting for");
    }
  });
});
