/**
 * Pure state summaries for the work index: one line for a set of documents, one coarse state for a child ticket.
 * No I/O. The option-grouping function is passed in (the caller supplies `optionGroup` from
 * `src/core/documents/option-family.ts`) so this module stays import-light.
 */

import {
  CHANGES_REQUESTED_TEXT,
  superState,
  WORK_STATE_LABELS,
  type ReviewState,
  type SuperState,
} from "../documents/review-state.js";

export type DocState = ReviewState;

export interface WorkDoc {
  id: string;
  title: string;
  kind: "document" | "design";
  state: DocState;
  option: string | null;
  version: number;
  updatedAt: Date;
  readable: boolean;
  /** A status page is left out of the set's counts and never waits (set-flags.ts). */
  statusPage: boolean;
}

export interface SetState {
  /** "Waiting 1 of 2", "Choosing A · B", "Done · chose B", "Done", "Working", "Working · changes requested". */
  summary: string;
  tone: "draft" | "review" | "changes" | "approved" | "choose";
  /** At least one counted document, and none Working or Waiting. */
  done: boolean;
  /** Every counted document archived. */
  archived: boolean;
  /** `approved` is the Closed count (the name stays for API compatibility). */
  progress: { approved: number; total: number };
  /** Counted units that are Closed. */
  closed: number;
  /** Counted units (a plain document, or an option group as one) by super state; archived counts archived documents. */
  superCounts: Record<SuperState, number>;
}

/** The option suffix after its group (wireframes-b with group "wireframes-" is "B"); a label without the group is shown whole. */
function optionSuffix(option: string, group: string): string {
  const lower = option.toLowerCase();
  return (lower.startsWith(group) ? option.slice(group.length) : option).toUpperCase();
}

const isOpen = (state: DocState): boolean => {
  const sup = superState(state);
  return sup === "working" || sup === "waiting";
};

/**
 * One option group's decision. A winner is an `approved` member, and the group is decided when no other member is
 * Working or Waiting. Otherwise `winner` is null and `candidates` are the members still in the running: the Working and
 * Waiting members, plus the approved one when it has a reopened alternative. Finished, replaced and rejected members are
 * never candidates. No winner and no candidates: the group has closed without a choice. The work index (setState) and the
 * loader's open choices share this rule.
 */
export function optionDecision<T extends { state: DocState }>(members: T[]): { winner: T | null; candidates: T[] } {
  const live = members.filter((d) => d.state !== "archived");
  const winner = live.find((d) => d.state === "approved") ?? null;
  const open = live.filter((d) => isOpen(d.state));
  if (winner && open.length === 0) return { winner, candidates: [winner] };
  if (winner) return { winner: null, candidates: live.filter((d) => d === winner || open.includes(d)) };
  return { winner: null, candidates: open };
}

export function setState(docs: WorkDoc[], optionGroup: (option: string) => string): SetState {
  const counted = docs.filter((d) => d.readable && !d.statusPage);
  const live = counted.filter((d) => d.state !== "archived");
  const archived = counted.length > 0 && live.length === 0;

  const groups = new Map<string, WorkDoc[]>();
  const plain: WorkDoc[] = [];
  for (const d of live) {
    if (d.option === null) {
      plain.push(d);
      continue;
    }
    const g = optionGroup(d.option);
    groups.set(g, [...(groups.get(g) ?? []), d]);
  }

  // A plain document counts once; an option group counts once (one choice), whatever its alternatives do.
  const superCounts: Record<SuperState, number> = {
    working: 0,
    waiting: 0,
    closed: 0,
    archived: counted.length - live.length,
  };
  let total = 0;
  let accepted = 0;
  let changes = false;
  const choosing: string[] = [];
  const chose: string[] = [];

  for (const d of plain) {
    total += 1;
    superCounts[superState(d.state)] += 1;
    if (d.state === "approved") accepted += 1;
    if (d.state === "changes_requested") changes = true;
  }
  for (const [group, members] of groups) {
    const { winner, candidates } = optionDecision(members);
    total += 1;
    if (winner) {
      superCounts.closed += 1;
      accepted += 1;
      chose.push(optionSuffix(winner.option as string, group));
      continue;
    }
    if (candidates.length === 0) {
      // Closed with no choice: every member finished, replaced or declined.
      superCounts.closed += 1;
      continue;
    }
    // Undecided (no winner yet, or a winner with an alternative reopened): a choice among the candidates.
    const waiting = candidates.some((d) => d.state === "in_review");
    superCounts[waiting ? "waiting" : "working"] += 1;
    if (candidates.some((d) => d.state === "changes_requested")) changes = true;
    if (candidates.length >= 2 && waiting) {
      choosing.push(...candidates.map((d) => optionSuffix(d.option as string, group)));
    }
  }

  const closed = superCounts.closed;
  const progress = { approved: closed, total };
  const done = total > 0 && superCounts.working === 0 && superCounts.waiting === 0;
  const base = { done, archived, progress, closed, superCounts };

  if (changes) return { ...base, summary: CHANGES_REQUESTED_TEXT, tone: "changes" };
  if (choosing.length > 0) return { ...base, summary: `Choosing ${choosing.join(" · ")}`, tone: "choose" };
  if (done) {
    let summary = "Done";
    if (chose.length > 0) summary = `Done · chose ${chose.join(" · ")}`;
    else if (accepted === 0) summary = live.every((d) => d.state === "finished") ? "Finished" : "Closed";
    return { ...base, summary, tone: "approved" };
  }
  if (superCounts.waiting > 0) return { ...base, summary: `Waiting ${closed} of ${total}`, tone: "review" };
  if (closed > 0) return { ...base, summary: `Closed ${closed} of ${total}`, tone: "approved" };
  return { ...base, summary: "Working", tone: "draft" };
}

/**
 * A parked or stopped set's state as people see it: "Parked" or "Stopped" in place of its documents' summary (its
 * counts and tone stay). Active work (null) comes back as it is.
 */
export function withWorkState(state: SetState, workState: "parked" | "stopped" | null): SetState {
  return workState ? { ...state, summary: WORK_STATE_LABELS[workState] } : state;
}

/** What a row waits on, before its people's names are joined. */
export type WaitingOn =
  | { on: "review" | "choice"; who: string[] }
  | { on: "author"; who: string; changesRequested: boolean }
  | { on: "children"; detail: string };

/**
 * The "waiting on" line, one wording for every surface (the row's meta line, the project page, list_work): a Waiting
 * set reads "waiting on review · ann"; a Working one is with its author, "with pm-writer (changes requested)".
 */
export function waitingOnText(w: WaitingOn): string {
  switch (w.on) {
    case "review":
      return `waiting on review · ${w.who.join(", ") || "reviewers"}`;
    case "choice":
      return `waiting on a choice · ${w.who.join(", ") || "reviewers"}`;
    case "author":
      return `with ${w.who}${w.changesRequested ? " (changes requested)" : ""}`;
    case "children":
      return `waiting on children · ${w.detail}`;
  }
}

export type CoarseChild = "story" | "plan" | "building" | "pr_open" | "merged";

/** Story, plan, building, PR open, merged: the furthest signal wins; "building" only when the input says a build is running. */
export function coarseChild(input: {
  storyDone: boolean;
  plan: "none" | "review" | "approved";
  building: boolean;
  pr: "none" | "open" | "merged";
}): CoarseChild {
  if (input.pr === "merged") return "merged";
  if (input.pr === "open") return "pr_open";
  if (input.building) return "building";
  if (input.storyDone) return "plan";
  return "story";
}

export function coarseLabel(c: CoarseChild): string {
  switch (c) {
    case "story":
      return "story";
    case "plan":
      return "plan";
    case "building":
      return "building";
    case "pr_open":
      return "PR open";
    case "merged":
      return "merged";
  }
}
