/**
 * Pure state types for the work index: a row's state (RowState, filled from the state model by loader.ts rowState), one
 * coarse state for a child ticket, and the older set summary (setState) Projects still reads until it moves to the
 * state model. No I/O. The option-grouping function is passed in (the caller supplies `optionGroup` from
 * `src/core/documents/option-family.ts`) so this module stays import-light.
 */
import type { StageState } from "../states/model.js";
import type { McpMarker } from "../states/words.js";

/**
 * The row's state, all from the state model (states/model.ts stageView, states/words.ts stageWords): its MCP code and
 * marker codes, the Work card line, and the three facts. `line` is display words; `code` and `markers` are codes and
 * are never shown beside them.
 */
export interface RowState {
  code: StageState;
  markers: McpMarker[];
  /** The Work card line (stageWords().work): names are display names. */
  line: string;
  done: boolean;
  /** Who has the work, by display name; empty for nobody. */
  holder: string[];
  working: boolean;
  /** Every readable document is archived: the row is on no tab. */
  archived: boolean;
  /**
   * Its tab: approved once done; waiting when the viewer is one of the holders (or acts for the owner while the owner
   * holds it); active otherwise; null when archived.
   */
  tab: "waiting" | "active" | "approved" | null;
}

export type DocState = "draft" | "in_review" | "changes_requested" | "approved" | "rejected" | "archived";

export interface WorkDoc {
  id: string;
  title: string;
  kind: "document" | "design";
  state: DocState;
  option: string | null;
  version: number;
  updatedAt: Date;
  readable: boolean;
}

export interface SetState {
  /** "In review 1 of 2", "Choosing A · B", "Approved · chose B", "Draft", "Changes requested". */
  summary: string;
  tone: "draft" | "review" | "changes" | "approved" | "choose";
  /** Every counted document approved (rejected alternatives do not count). */
  done: boolean;
  /** Every document archived. */
  archived: boolean;
  progress: { approved: number; total: number };
}

/** The option suffix after its group (wireframes-b with group "wireframes-" is "B"); a label without the group is shown whole. */
function optionSuffix(option: string, group: string): string {
  const lower = option.toLowerCase();
  return (lower.startsWith(group) ? option.slice(group.length) : option).toUpperCase();
}

/**
 * One option group's decision. A group is decided when one member is approved and no other member is open again
 * (in review or changes requested): `winner` is that member. Otherwise `winner` is null and `candidates` are the
 * members still in the running: every non-rejected member, or, when an approved member has a reopened alternative,
 * the approved member and the reopened ones. The work index (setState) and the loader's open choices share this rule.
 */
export function optionDecision<T extends { state: DocState }>(members: T[]): { winner: T | null; candidates: T[] } {
  const live = members.filter((d) => d.state !== "archived");
  const winner = live.find((d) => d.state === "approved") ?? null;
  const reopened = live.filter((d) => d.state === "in_review" || d.state === "changes_requested");
  if (winner && reopened.length === 0) return { winner, candidates: [winner] };
  if (winner) return { winner: null, candidates: live.filter((d) => d === winner || reopened.includes(d)) };
  return { winner: null, candidates: live.filter((d) => d.state !== "rejected") };
}

export function setState(docs: WorkDoc[], optionGroup: (option: string) => string): SetState {
  const readable = docs.filter((d) => d.readable);
  const live = readable.filter((d) => d.state !== "archived");
  const archived = readable.length > 0 && live.length === 0;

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
  let approved = 0;
  let total = 0;
  let inReview = false;
  let changes = false;
  const choosing: string[] = [];
  const chose: string[] = [];

  let deadEnd = false;
  for (const d of plain) {
    // A rejected plain (non-option) document still counts, so it keeps the set from being done.
    total += 1;
    if (d.state === "approved") approved += 1;
    if (d.state === "in_review") inReview = true;
    if (d.state === "changes_requested") changes = true;
  }
  for (const [group, members] of groups) {
    const { winner, candidates } = optionDecision(members);
    if (candidates.length === 0) {
      // Every alternative rejected: a dead end that does not count toward progress.
      deadEnd = true;
      continue;
    }
    total += 1;
    if (winner) {
      approved += 1;
      chose.push(optionSuffix(winner.option as string, group));
      continue;
    }
    // Undecided (no winner yet, or a winner with an alternative reopened): a choice among the candidates.
    if (candidates.some((d) => d.state === "changes_requested")) changes = true;
    if (candidates.length >= 2 && candidates.some((d) => d.state === "in_review")) {
      choosing.push(...candidates.map((d) => optionSuffix(d.option as string, group)));
    } else if (candidates.some((d) => d.state === "in_review")) {
      inReview = true;
    }
  }

  const progress = { approved, total };
  const done = total > 0 && approved === total;
  const base = { done, archived, progress };

  if (total === 0 && deadEnd) return { ...base, summary: "Rejected", tone: "changes" };
  if (changes) return { ...base, summary: "Changes requested", tone: "changes" };
  if (choosing.length > 0) return { ...base, summary: `Choosing ${choosing.join(" · ")}`, tone: "choose" };
  if (done) {
    const summary = chose.length > 0 ? `Approved · chose ${chose.join(" · ")}` : "Approved";
    return { ...base, summary, tone: "approved" };
  }
  if (inReview) return { ...base, summary: `In review ${approved} of ${total}`, tone: "review" };
  if (approved > 0) return { ...base, summary: `Approved ${approved} of ${total}`, tone: "approved" };
  return { ...base, summary: "Draft", tone: "draft" };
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
