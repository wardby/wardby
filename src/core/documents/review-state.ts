/**
 * The document review state rule, as a pure function (spec "States"). `draft` and `archived` change only
 * by explicit action (review.ts); every other state is computed from the reviewers' verdicts on the
 * current version only, after every review action and every publish:
 *   1. a forced approval on the current version → approved;
 *   2. any reviewer's current changes_requested → changes_requested;
 *   3. every reviewer's current verdict is approved → approved;
 *   4. else in_review.
 * Reopening an approved or rejected document starts a new version (a copy of the current one), so nothing given
 * before a reopen is on the current version and none of it counts. `rejected` is set only by an explicit action
 * on a document of a set (review.ts rejectDocument, a choice, or a stage close declining it, close-stage.ts, the only
 * way a draft becomes rejected): it is locked like `approved` and leaves the set.
 */
export const REVIEW_STATES = [
  "draft",
  "in_review",
  "changes_requested",
  "approved",
  "rejected",
  "archived",
  "finished",
  "replaced",
] as const;
export type ReviewState = (typeof REVIEW_STATES)[number];
export type ComputedState = "in_review" | "changes_requested" | "approved";
export type LockedState = "approved" | "rejected" | "replaced" | "archived";
export type Verdict = "none" | "approved" | "changes_requested";

export const REVIEW_EVENT_KINDS = [
  "submitted",
  "reviewers_changed",
  "revised",
  "updated",
  "approved",
  "changes_requested",
  "force_approved",
  /** An agent closed a gate through the level it earned (#721 §11): approved, with evidence. */
  "agent_accepted",
  "rejected",
  "reopened",
  "archived",
  "unarchived",
  "finished",
  "replaced",
  "reworked",
  /** The owner took a finished brief back before its hand-off produced work (#721 recovery 3, finish.ts). */
  "taken_back",
  "parked",
  "stopped",
  /** A person marked the work done (#721 recovery 4): ended like a stop, as Completed. */
  "completed",
  "work_reopened",
  "input_change_cleared",
  /** On hold (#721 hold and rerun): a person sent it to review as is (the clear of a hold); never routed. */
  "review_as_is",
  /** On hold: a person asked its agent to rewrite it (a send while on hold); never routed. */
  "rewrite_requested",
  /**
   * Its brief changed and its owner chose to redo the stage after this one from the new version (start-over.ts):
   * recorded on the stage before it, routed so its router starts that stage again. evidence: { briefId, version }.
   */
  "brief_changed",
] as const;
export type ReviewEventKind = (typeof REVIEW_EVENT_KINDS)[number];

/**
 * A person parked, stopped or reopened the whole work (work/work-state.ts): one event on each of the set's documents,
 * routed once for the set, as the set, and never combined with other queued actions.
 */
export const isWorkLevel = (kind: string): boolean =>
  kind === "parked" || kind === "stopped" || kind === "completed" || kind === "work_reopened";

/** A person's hold on work (work-state.ts): paused, ended by a stop, or ended as done (#721 recovery 4). */
export type WorkHold = "parked" | "stopped" | "completed";
/** Work a person ended: stopped, or marked done. It leaves the active lists for Done. */
export const isEndedWork = (s: string | null | undefined): s is "stopped" | "completed" =>
  s === "stopped" || s === "completed";
/** Any of the holds, from a stored value. */
export const asWorkHold = (s: string | null | undefined): WorkHold | null =>
  s === "parked" || s === "stopped" || s === "completed" ? s : null;

/** The fixed state model: every stored state maps to one super state and, once closed, one outcome. */
export type SuperState = "working" | "waiting" | "closed" | "archived";
export type Outcome = "accepted" | "declined" | "finished" | "replaced";

export function superState(state: ReviewState): SuperState {
  switch (state) {
    case "draft":
    case "changes_requested":
      return "working";
    case "in_review":
      return "waiting";
    case "approved":
    case "rejected":
    case "finished":
    case "replaced":
      return "closed";
    case "archived":
      return "archived";
  }
}

export function outcome(state: ReviewState): Outcome | null {
  switch (state) {
    case "approved":
      return "accepted";
    case "rejected":
      return "declined";
    case "finished":
      return "finished";
    case "replaced":
      return "replaced";
    default:
      return null;
  }
}

export const SUPER_STATE_LABELS: Record<SuperState, string> = {
  working: "Working",
  waiting: "Waiting",
  closed: "Done",
  archived: "Archived",
};

export const OUTCOME_LABELS: Record<Outcome, string> = {
  accepted: "Accepted",
  declined: "Declined",
  finished: "Finished",
  replaced: "Replaced",
};

/**
 * Work a person parked or stopped (#721): its state's wording wherever the work's state is shown. Work marked done
 * reads Done, the one word for anything that has ended: a stage, a project, the Work tab (#721 R7-7).
 */
/**
 * The colour a state line shows, from the very words shown (Impeccable round 14 b2), so a word and its colour never
 * disagree: ended work (Stopped, Parked, Removed, Archived, Not chosen, Declined, nothing accepted) is muted; Done,
 * Accepted, Finished and Carried are approved; a send-back is changes; In review, Waiting and Choosing wait on people;
 * anything else (Working, With <agent>, a draft) has no colour.
 */
export function stateTextTone(text: string): "ended" | "approved" | "changes" | "review" | "draft" {
  const t = text.trim();
  if (/^(Stopped|Parked|Removed|Archived|Not chosen)\b/.test(t) || /Declined|nothing accepted/.test(t)) return "ended";
  if (/changes requested/i.test(t)) return "changes";
  if (/^(Done|Accepted|Finished|Carried)\b/.test(t)) return "approved";
  if (/^(In review|Waiting|Choosing)\b/.test(t)) return "review";
  return "draft";
}

export const WORK_STATE_LABELS: Record<WorkHold, string> = {
  parked: "Parked",
  stopped: "Stopped",
  completed: "Done",
};

/**
 * A finished document's badge: Finished is its author's close, never a review's outcome, so it never reads
 * "Done · Finished". FINISHED_DETAIL is the badge's detail (tooltip and screen-reader text).
 */
export const FINISHED_TEXT = "Finished by author";

/**
 * A replaced document's comments (#721 RC): said once on its Comments panel and in list_comment_threads, only when the
 * viewer can read the newer document. Comments are not moved: they stay on the replaced document, which sends nothing
 * on (it is locked), so the line points to the newer document instead. The title goes between LEAD and TAIL (a link
 * on the page, quoted text in MCP).
 */
export const REPLACED_COMMENTS_LEAD = "This document was replaced by ";
export const REPLACED_COMMENTS_TAIL =
  ". Comment there: comments here stay on this document and are not sent to anyone working on it.";
/**
 * The lead and tail for a document whose points the loop carried into a later stage (#721 CI). The later stage is
 * built on this one, so this document's open comments are listed there under Comments on inputs (input-threads.ts),
 * where its editors can send them to its agent.
 */
export const CARRIED_COMMENTS_LEAD = "This stage was carried into ";
export const CARRIED_COMMENTS_TAIL =
  ". While it links here, open comments on this document, new ones too, are listed there under Comments on inputs, where its owner or a writer can send them to its agent.";
export const replacedCommentsText = (title: string, carried = false): string =>
  carried
    ? `${CARRIED_COMMENTS_LEAD}${title}${CARRIED_COMMENTS_TAIL}`
    : `${REPLACED_COMMENTS_LEAD}${title}${REPLACED_COMMENTS_TAIL}`;

/**
 * A document the loop closed and carried into a later stage (#721 CI: a stage close with outcome replaced, so the
 * Critique carries the directions' points on), as against a real replacement ("Done · Replaced by <title>": Mark
 * replaced by, or a newer document in the same set). The title goes after the badge text (a link on the page,
 * quoted text in MCP); CARRIED_BANNER_LEAD and the title, then ".", are the state card's line.
 */
export const CARRIED_INTO_TEXT = "Carried into";
/** The same on a list that does not name the later document (Work rows, the project page, list_work, the cards). */
export const CARRIED_FORWARD_TEXT = "Carried forward";
export const carriedIntoText = (title: string): string => `${CARRIED_INTO_TEXT} ${title}`;
/** A stage close in a document's history: "<actor> carried v1 into Critique" (#721 FR1), never "replaced v1". */
export const carriedEventText = (version: number, into: string | null): string =>
  `carried v${version} into ${into ?? "a later stage"}`;
export const CARRIED_BANNER_LEAD = "This stage is closed; its points were carried into ";
export const REPLACED_BANNER_LEAD = `${SUPER_STATE_LABELS.closed} · Replaced by `;
export const FINISHED_DETAIL = "Its author finished it without asking for review.";

/** The outcome's wording for a decline made by a choice. */
export const NOT_CHOSEN_TEXT = "Not chosen";

/** Wording for people and tools; a decline made by a choice reads NOT_CHOSEN_TEXT. */
export function stateText(state: ReviewState, declinedBy: "person" | "choice" | null): string {
  const sup = SUPER_STATE_LABELS[superState(state)];
  const out = outcome(state);
  if (out === null) return sup;
  if (out === "finished") return FINISHED_TEXT;
  const word = out === "declined" && declinedBy === "choice" ? NOT_CHOSEN_TEXT : OUTCOME_LABELS[out];
  return `${sup} · ${word}`;
}

/** Why a send-back reads as work: the author's turn ("Working · changes requested"). */
export const CHANGES_REQUESTED_TEXT = `${SUPER_STATE_LABELS.working} · changes requested`;
/**
 * A send-back that nobody works on yet (#721 WS): reviewers still owe a verdict, or its router has not acted, and no
 * agent is working on it (review-round.ts changesWaitingDocs). Never "Working" while nothing is being worked.
 */
export const CHANGES_WAITING_TEXT = `${SUPER_STATE_LABELS.waiting} · changes requested`;

/**
 * An agent's close of a gate: never a person's approval. The name is text the caller keeps as text. Its level and
 * tier are the detail (agentAcceptedDetail): a tooltip and accessible description on the page, a sentence of its own
 * in text.
 */
export const agentAcceptedText = (name: string): string => `Accepted by agent ${name}`;

/** The level the agent closed the gate at, and the gate's tier: "Agent level 2, gate tier 1". */
export const agentAcceptedDetail = (level: number, tier: number): string => `Agent level ${level}, gate tier ${tier}`;

/** The state's wording for people, one source for every surface: a send-back and an agent's close included. */
export function stateBadge(
  state: ReviewState,
  opts: {
    declinedBy?: "person" | "choice" | null;
    acceptedByAgent?: { agentName: string; level: number; tier: number } | null;
    /** A draft whose set has moved on (draft-part-of.ts): what it is part of. */
    partOf?: string | null;
    /** A send-back that waits (review-round.ts changesWaitingDocs): "Waiting · changes requested". */
    changesWaiting?: boolean;
    /** A replaced document the loop carried into a later stage (carried.ts): "Carried forward". */
    carried?: boolean;
  } = {},
): string {
  if (state === "replaced" && opts.carried) return CARRIED_FORWARD_TEXT;
  if (state === "changes_requested") return opts.changesWaiting ? CHANGES_WAITING_TEXT : CHANGES_REQUESTED_TEXT;
  if (state === "draft" && opts.partOf) return `Part of ${opts.partOf}`;
  if (state === "approved" && opts.acceptedByAgent) {
    return `${SUPER_STATE_LABELS.closed} · ${agentAcceptedText(opts.acceptedByAgent.agentName)}`;
  }
  return stateText(state, opts.declinedBy ?? null);
}

/**
 * A badge with its loop label last ("Finished by author · QA: Fail"), the label left out when the badge already says
 * it (a stage close labelled "Carried into critique" under "Carried into Critique: …", #721 FR1). The label is
 * text the caller keeps as text.
 */
export const labelledText = (text: string, label: string | null | undefined): string =>
  label && !text.toLowerCase().includes(label.trim().toLowerCase()) ? `${text} · ${label}` : text;

/**
 * A replaced document's badge where its replacement is named (the document page, the MCP App card): "Done ·
 * Carried into <title>" for a stage the loop carried on, "Done · Replaced by <title>" otherwise. The title is text
 * the caller keeps as text.
 */
export const replacedByText = (by: { title: string; carried?: boolean }): string =>
  by.carried ? carriedIntoText(by.title) : `${stateText("replaced", null)} by ${by.title}`;

/**
 * The badge's detail, for its tooltip and accessible description: an agent's level and tier, or what Finished means;
 * null otherwise.
 */
export function stateBadgeDetail(
  state: ReviewState,
  acceptedByAgent: { level: number; tier: number } | null | undefined,
): string | null {
  if (state === "finished") return FINISHED_DETAIL;
  return state === "approved" && acceptedByAgent
    ? agentAcceptedDetail(acceptedByAgent.level, acceptedByAgent.tier)
    : null;
}

/**
 * Whether a document has review work open on it: Waiting, or Working because changes were requested. Only then do
 * the row offers "Open to review"; a Closed or Archived document's title link is enough.
 */
export const hasReviewWork = (state: ReviewState): boolean => state === "in_review" || state === "changes_requested";

/**
 * Actions that don't apply are not offered (#721 E2), on the page and the MCP App card alike. Submitting for review:
 * never for a brief already handed to its router (a finished document with a hand-off), nor for a draft that is part
 * of a document in review (its round is that document's, partOfRound). Otherwise the server's can.submit.
 */
export function offersSubmit(r: {
  state: string;
  can: { submit: boolean };
  partOfRound?: boolean | null;
  routing?: { handoff?: unknown } | null;
}): boolean {
  if (!r.can.submit) return false;
  if (r.state === "finished" && r.routing?.handoff) return false;
  return !(r.state === "draft" && r.partOfRound === true);
}

/** Mark finished (#721 E2): a draft the viewer may finish, unless it is part of a document in review. */
export const offersFinish = (r: { state: string; can: { finish?: boolean }; partOfRound?: boolean | null }): boolean =>
  r.can.finish === true && r.state === "draft" && r.partOfRound !== true;

export const isReviewState = (v: string): v is ReviewState => (REVIEW_STATES as readonly string[]).includes(v);

/**
 * A listed document's state in words, from a stored state key (an unknown key as it is): stateBadge with what the
 * list knows of it. The one source for every list (#721 WS, CI): a send-back that waits, a carried stage, an agent's
 * close, a draft part of its set's round.
 */
export const docStateWords = (
  state: string,
  o: {
    changesWaiting?: boolean;
    carried?: boolean;
    acceptedByAgent?: { agentName: string; level: number; tier: number } | null;
    partOf?: string | null;
  } = {},
): string => (isReviewState(state) ? stateBadge(state, o) : state);

/** Approved, rejected, replaced and archived documents take no new version by any route; finished does. */
export const isLocked = (state: string): state is LockedState =>
  state === "approved" || state === "rejected" || state === "replaced" || state === "archived";

export interface Mark {
  versionNumber: number;
  at: Date;
}
export interface RuleReviewer {
  id: string;
  verdict: Verdict;
  versionNumber: number | null;
  verdictAt: Date | null;
}
export interface RuleInput {
  currentVersion: number;
  reviewers: RuleReviewer[];
  /** The latest force_approved event, or null. */
  force: Mark | null;
}

/** A verdict or force counts when it is on the current version. */
export function countsNow(mark: Mark | null, input: Pick<RuleInput, "currentVersion">): boolean {
  return mark !== null && mark.versionNumber === input.currentVersion;
}

export function reviewerCounts(r: RuleReviewer, input: RuleInput): boolean {
  if (r.verdict === "none" || r.versionNumber === null || r.verdictAt === null) return false;
  return countsNow({ versionNumber: r.versionNumber, at: r.verdictAt }, input);
}

/** A force approval counts now: it decides the state, and no reviewer verdict can change it. */
export const forceCounts = (input: RuleInput): boolean => countsNow(input.force, input);

export function computeReviewState(input: RuleInput): ComputedState {
  if (forceCounts(input)) return "approved";
  const current = input.reviewers.filter((r) => reviewerCounts(r, input));
  if (current.some((r) => r.verdict === "changes_requested")) return "changes_requested";
  if (
    input.reviewers.length > 0 &&
    current.length === input.reviewers.length &&
    current.every((r) => r.verdict === "approved")
  ) {
    return "approved";
  }
  return "in_review";
}

export function approvedCount(input: RuleInput): number {
  return input.reviewers.filter((r) => r.verdict === "approved" && reviewerCounts(r, input)).length;
}

/**
 * The two "n of m approved" counts name their unit, so a page that shows both never reads as a contradiction: the
 * reviewers of one document ("2 of 3 reviewers approved": banner, Review tab, the MCP card) and the documents of a
 * set or plan ("0 of 4 documents approved": the plan bar and set rail).
 */
export const reviewersApprovedText = (approved: number, total: number, what?: string | null): string =>
  `${approved} of ${total} ${total === 1 ? "reviewer" : "reviewers"} approved${what ? ` this ${what}` : ""}`;
export const documentsApprovedText = (approved: number, total: number): string =>
  `${approved} of ${total} ${total === 1 ? "document" : "documents"} approved`;

/** Reviewers a force on the current version overrides: every one without a counting approval. */
export function overriddenReviewerIds(input: RuleInput): string[] {
  return input.reviewers.filter((r) => !(r.verdict === "approved" && reviewerCounts(r, input))).map((r) => r.id);
}

/** One overridden reviewer for the forced banner. `row` null: the reviewer was removed since. */
export function overrideSentence(
  name: string | null,
  row: { verdict: Verdict; versionNumber: number | null } | null,
  forcedVersion: number,
): string {
  if (name === null || row === null) return `A removed reviewer had not reviewed v${forcedVersion}`;
  if (row.verdict === "changes_requested" && row.versionNumber === forcedVersion) {
    return `${name} had requested changes on v${forcedVersion}`;
  }
  return `${name} had not reviewed v${forcedVersion}`;
}
