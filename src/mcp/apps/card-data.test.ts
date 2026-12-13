/**
 * The card's head and buttons from a review view: the same words as the web document page (review-words.ts) and the
 * web page's button labels (action-labels.ts), only for what the card can carry out.
 */
import { describe, expect, it } from "vitest";
import type { ReviewCan, ReviewView } from "../../core/documents/review.js";
import type { ReviewStageView } from "../../core/documents/review-stage.js";
import { reviewWords } from "../../core/documents/review-words.js";
import { cardActions, cardHead, workListCard } from "./card-data.js";

const can = (over: Partial<ReviewCan> = {}): ReviewCan => ({
  submit: false,
  review: false,
  force: false,
  reopen: false,
  reject: false,
  choose: false,
  archive: false,
  archiveBlocked: null,
  unarchive: false,
  setReadOnly: false,
  ...over,
});

const view = (over: Partial<ReviewView> = {}): ReviewView =>
  ({
    documentId: "d1",
    state: "in_review",
    readOnly: false,
    currentVersion: 3,
    progress: { approved: 1, total: 2 },
    reviewers: [
      { name: "Priya", verdict: "approved", current: true, me: false },
      { name: "Lee", verdict: "none", current: false, me: true },
    ],
    finalApprover: null,
    forced: null,
    events: [],
    routing: null,
    stage: null,
    inSet: false,
    option: false,
    can: can(),
    ...over,
  }) as unknown as ReviewView;

const stage = (over: Partial<ReviewStageView> = {}): ReviewStageView =>
  ({
    of: "stage",
    label: "Plan",
    state: "in_review",
    headline: "In review · 1 of 2 approved · waiting for Lee",
    line: null,
    facts: {},
    actions: [],
    ...over,
  }) as unknown as ReviewStageView;

describe("cardHead", () => {
  it("in no set: the headline and who it waits for, as the web page; no place, no detail", () => {
    const v = view();
    expect(cardHead(v)).toEqual({ label: reviewWords(v).waitingLine, detail: null, code: "in_review", place: null });
  });

  it("in no set with its own stage: the stage's headline and line, and no place", () => {
    const v = view({ stage: stage({ label: "Limits per plan", headline: "In review · 1 of 2 approved", line: "x" }) });
    expect(cardHead(v)).toEqual({ label: "In review · 1 of 2 approved", detail: "x", code: "in_review", place: null });
  });

  it("in a set: the stage's headline, its detail line, its code and its name", () => {
    const v = view({
      inSet: true,
      stage: stage({ state: "changes_asked", headline: "Changes asked", line: "Priya asked for changes." }),
    });
    expect(cardHead(v)).toEqual({
      label: "Changes asked",
      detail: "Priya asked for changes.",
      code: "changes_asked",
      place: "Plan",
    });
  });

  it("an option shows its own words (the stage's view of the document)", () => {
    const v = view({
      inSet: true,
      option: true,
      stage: stage({ of: "document", state: "option", headline: "Option · not chosen yet", label: "Directions" }),
    });
    expect(cardHead(v)).toMatchObject({ label: "Option · not chosen yet", code: "option", place: "Directions" });
  });
});

describe("cardActions", () => {
  const on = { onCurrent: true, myVerdict: null, candidates: 0 } as const;

  it("a reviewer who owes a verdict: Approve vN and Request changes on vN…", () => {
    expect(cardActions(view({ can: can({ review: true }) }), on)).toEqual([
      { kind: "approve", label: "Approve v3" },
      { kind: "request_changes", label: "Request changes on v3…" },
    ]);
  });

  it("no verdict buttons once given, or on an older version", () => {
    const v = view({ can: can({ review: true }) });
    expect(cardActions(v, { ...on, myVerdict: "approved" })).toEqual([]);
    expect(cardActions(v, { ...on, onCurrent: false })).toEqual([]);
  });

  it("the owner: Start review on a draft, Edit reviewers once in review", () => {
    expect(cardActions(view({ state: "draft", can: can({ submit: true }) }), on)).toEqual([
      { kind: "start_review", label: "Start review" },
    ]);
    expect(cardActions(view({ can: can({ submit: true }) }), on)).toEqual([
      { kind: "edit_reviewers", label: "Edit reviewers" },
    ]);
  });

  it("force approve: Approve without waiting in a set, Force approve in none", () => {
    expect(cardActions(view({ can: can({ force: true }) }), on)).toEqual([{ kind: "force_approve", label: "Force approve" }]);
    expect(cardActions(view({ inSet: true, stage: stage(), can: can({ force: true }) }), on)).toEqual([
      { kind: "force_approve", label: "Approve without waiting" },
    ]);
  });

  it("an option while its stage is Choosing: Choose this option", () => {
    const v = view({
      inSet: true,
      stage: stage({ of: "document", state: "option", actions: ["choose_this_option"] }),
      can: can({ choose: true }),
    });
    expect(cardActions(v, on)).toEqual([{ kind: "choose_this_option", label: "Choose this option" }]);
    // Not when the server does not allow it.
    expect(cardActions(view({ ...v, can: can() }), on)).toEqual([]);
  });

  it("a set with no stage choice: Choose this option only when there are others to choose over", () => {
    const v = view({ inSet: true, stage: stage(), can: can({ choose: true }) });
    expect(cardActions(v, on)).toEqual([]);
    expect(cardActions(v, { ...on, candidates: 2 })).toEqual([{ kind: "choose_this_option", label: "Choose this option" }]);
  });
});

describe("workListCard", () => {
  const wdoc = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    title: `Doc ${id}`,
    kind: "document",
    state: "in_review",
    words: "In review",
    option: null,
    version: 2,
    pagePath: `/d/${id}`,
    canApprove: false,
    canOpenReview: false,
    canChoose: false,
    ...over,
  });
  const wrow = (id: string, state: Record<string, unknown>, over: Record<string, unknown> = {}) =>
    ({
      id,
      kind: "set",
      title: `Row ${id}`,
      issue: null,
      agentName: null,
      state: { line: `Row ${id} line`, done: false, tab: "active", markers: [], working: false, holder: ["Lee"], blocking: false, ...state },
      documents: [wdoc(`${id}1`)],
      chooseDocumentId: null,
      ...over,
    }) as never;
  const result = (rows: never[]) =>
    ({ rows, quiet: [], next: null, counts: { waiting: 1, active: 2, approved: 3, projects: null }, filters: {} }) as never;

  it("names the tabs as the web sidebar does", () => {
    const l = workListCard({ tab: "active", q: "", result: result([]) });
    expect(l.tabs).toEqual([
      { key: "waiting", name: "Waiting for me", count: 1 },
      { key: "active", name: "Active", count: 2 },
      { key: "approved", name: "Done", count: 3 },
    ]);
  });

  it("Active: rows in the board's lanes (laneOf), the groups in the board's order, empty ones left out", () => {
    const rows = [
      wrow("p", { markers: ["parked"] }),
      wrow("w", { working: true }),
      wrow("o", {}),
    ];
    const l = workListCard({ tab: "active", q: "", result: result(rows) });
    expect(l.groups).toEqual([
      { id: "others", name: "Waiting for others" },
      { id: "working", name: "Working" },
      { id: "parked", name: "Parked" },
    ]);
    expect(l.rows.map((r) => r.group)).toEqual(["parked", "working", "others"]);
  });

  it("Active: a done row keeps the Done lane, so no row is left without a group", () => {
    const l = workListCard({ tab: "active", q: "", result: result([wrow("d", { done: true }), wrow("o", {})]) });
    expect(l.groups).toEqual([
      { id: "others", name: "Waiting for others" },
      { id: "done", name: "Done" },
    ]);
    for (const r of l.rows) expect(l.groups.map((g) => g.id)).toContain(r.group);
  });

  it("Waiting for me: Others wait on you, then Only you; Approve as a second button", () => {
    const rows = [
      wrow("a", { tab: "waiting" }, { documents: [wdoc("a1", { canApprove: true, version: 4 })] }),
      wrow("b", { tab: "waiting", blocking: true }),
    ];
    const l = workListCard({ tab: "waiting", q: "", result: result(rows) });
    expect(l.groups).toEqual([
      { id: "blocking", name: "Others wait on you" },
      { id: "only", name: "Only you" },
    ]);
    expect(l.rows.map((r) => r.group)).toEqual(["only", "blocking"]);
    expect(l.rows[0].lead).toEqual({ kind: "review", documentId: "a1", label: "Open to review" });
    expect(l.rows[0].approve).toEqual({ documentId: "a1", versionNumber: 4, label: "Approve v4" });
    expect(l.rows[1].approve).toBeNull();
  });

  it("Choose… opens the document the server names; Active rows get no second Approve", () => {
    const rows = [wrow("c", {}, { chooseDocumentId: "ov", documents: [wdoc("c1", { canApprove: true })] })];
    const r = workListCard({ tab: "active", q: "", result: result(rows) }).rows[0];
    expect(r.lead).toEqual({ kind: "choose", documentId: "ov", label: "Choose…" });
    expect(r.approve).toBeNull();
  });

  it("each document carries its list words, never a raw state word of the card's own", () => {
    const r = workListCard({ tab: "active", q: "", result: result([wrow("d", {})]) }).rows[0];
    expect(r.documents[0].words).toBe("In review");
  });
});
