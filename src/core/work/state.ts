/**
 * Pure state summaries for the work index: one line for a set of documents, one coarse state for a child ticket.
 * No I/O. The option-grouping function is passed in (the caller supplies `optionGroup` from
 * `src/core/documents/option-family.ts`) so this module stays import-light.
 */

import { NOTHING_STARTED_LABEL, nothingStartedText, type NothingReason } from "./started-nothing-words.js";
import {
  CARRIED_FORWARD_TEXT,
  CARRIED_INTO_TEXT,
  CHANGES_REQUESTED_TEXT,
  CHANGES_WAITING_TEXT,
  labelledText,
  outcome,
  stateBadge,
  superState,
  WORK_STATE_LABELS,
  type Outcome,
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
  /** Sent back, but nobody works on it yet (review-round.ts changesWaitingDocs, #721 WS). */
  changesWaiting?: boolean;
  /**
   * Its own state line's label (documentStateLine), when the caller has it (#721 S-15): a routed send-back whose round
   * is open reads "In review · n of m verdicts in" there, so the set counts it as in review too, never as sent back.
   */
  label?: string;
  /** That label counts verdicts ("In review · …", StateLine.countsVerdicts): the set counts it as in review. */
  countsVerdicts?: boolean;
}

export interface SetState {
  /**
   * "In review · 1 of 2 verdicts in", "In review · 2 documents", "Choosing A · B", "Done · chose B", "Done", "Done ·
   * nothing accepted", "Working", "Working · changes requested", or "Waiting · changes requested" while no sent-back
   * document is being worked on (#721 WS, R7-7).
   */
  summary: string;
  /**
   * What an open stage counts, for its chip's tooltip (#721 RW, R7-7): "1 in review", "1 of 2 done · 1 in review", or
   * "1 of 2 done" for a Working stage with some documents ended. Absent otherwise.
   */
  detail?: string;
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

/**
 * A send-back whose own state line counts verdicts (a routed round still open): the set counts it as in review too.
 * From the line's flag, never its words (#721 R15 review I7).
 */
const inReviewByLabel = (d: WorkDoc): boolean => d.state === "changes_requested" && d.countsVerdicts === true;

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
  /** A sent-back document someone works on (the author's turn): the set reads Working · changes requested. */
  let changesWorked = false;
  const sentBack = (d: WorkDoc) => {
    changes = true;
    if (!d.changesWaiting) changesWorked = true;
  };
  const choosing: string[] = [];
  const chose: string[] = [];

  for (const d of plain) {
    total += 1;
    if (inReviewByLabel(d)) {
      superCounts.waiting += 1;
      continue;
    }
    superCounts[superState(d.state)] += 1;
    if (d.state === "approved") accepted += 1;
    if (d.state === "changes_requested") sentBack(d);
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
    const waiting = candidates.some((d) => d.state === "in_review" || inReviewByLabel(d));
    superCounts[waiting ? "waiting" : "working"] += 1;
    for (const d of candidates) if (d.state === "changes_requested" && !inReviewByLabel(d)) sentBack(d);
    if (candidates.length >= 2 && waiting) {
      choosing.push(...candidates.map((d) => optionSuffix(d.option as string, group)));
    }
  }

  const closed = superCounts.closed;
  const progress = { approved: closed, total };
  const done = total > 0 && superCounts.working === 0 && superCounts.waiting === 0;
  const base = { done, archived, progress, closed, superCounts };

  if (changes)
    return { ...base, summary: changesWorked ? CHANGES_REQUESTED_TEXT : CHANGES_WAITING_TEXT, tone: "changes" };
  if (choosing.length > 0) return { ...base, summary: `Choosing ${choosing.join(" · ")}`, tone: "choose" };
  // One word for an ended stage, Done (#721 R7-7). "Done · nothing accepted" only when the stage went through review and
  // ended with nothing accepted (declined or replaced): a report, or documents their author finished, read Done.
  if (done) {
    let summary = "Done";
    if (chose.length > 0) summary = `Done · chose ${chose.join(" · ")}`;
    else if (accepted === 0 && !live.some((d) => d.state === "finished")) {
      // Carried on by its loop (#721 R7-1): where it went, not "nothing accepted", which reads as a failure.
      const carried = live.find((d) => d.label?.startsWith(CARRIED_INTO_TEXT))?.label;
      summary = carried ? `Done · ${carried.charAt(0).toLowerCase()}${carried.slice(1)}` : DONE_NOTHING_ACCEPTED_TEXT;
    }
    return { ...base, summary, tone: "approved" };
  }
  // Counts only while a stage is in review (#721 R7-7): one document in review reads its own line ("In review · 1 of 2
  // verdicts in"); several read how many are in review. A stage with nothing in review reads Working, never a count.
  if (superCounts.waiting > 0) {
    const inReview = plain.filter((d) => d.state === "in_review" || inReviewByLabel(d));
    const one = inReview.length === 1 && superCounts.waiting === 1 ? inReview[0] : undefined;
    const own = one?.countsVerdicts === true ? one.label : undefined;
    return {
      ...base,
      summary: own ? own : superCounts.waiting === 1 ? "In review" : `In review · ${superCounts.waiting} documents`,
      detail: [closed > 0 ? doneOfText(closed, total) : null, `${superCounts.waiting} in review`]
        .filter((x): x is string => x !== null)
        .join(" · "),
      tone: "review",
    };
  }
  return { ...base, summary: "Working", detail: closed > 0 ? doneOfText(closed, total) : undefined, tone: "draft" };
}

/** A stage that went through review and ended with nothing accepted (#721 R7-7). */
export const DONE_NOTHING_ACCEPTED_TEXT = "Done · nothing accepted";

/** "1 of 2 done": how much of a stage still open has ended, for its chip's tooltip. */
const doneOfText = (closed: number, total: number): string => `${closed} of ${total} done`;

/**
 * A parked or stopped set's state as people see it: "Parked" or "Stopped" in place of its documents' summary (its
 * counts and tone stay). Active work (null) comes back as it is.
 */
export function withWorkState(state: SetState, workState: "parked" | "stopped" | "completed" | null): SetState {
  return workState ? { ...state, summary: WORK_STATE_LABELS[workState], detail: undefined } : state;
}

/**
 * The colour class a state chip shows (Impeccable b1): ended work (parked or stopped) reads muted ("ended"), never the
 * in-review blue its documents' tone would give; work marked done reads approved. `SetState.tone` itself stays as it
 * is, because logic reads it.
 */
export function stateToneClass(
  state: Pick<SetState, "tone">,
  workState: "parked" | "stopped" | "completed" | null | undefined,
): SetState["tone"] | "ended" {
  if (workState === "parked" || workState === "stopped") return "ended";
  if (workState === "completed") return "approved";
  return state.tone;
}

/** What a row waits on, before its people's names are joined. */
export type WaitingOn =
  | { on: "review" | "choice"; who: string[] }
  /**
   * Changes requested while reviewers still owe a verdict on the current version, and the work waits on them: the
   * viewer owes one, or a router acts once every verdict is in. `who` owes, `requestedBy` sent it back, `approvedBy`
   * approved; `router` is the router's name, when one decides what comes next.
   */
  | { on: "verdicts"; who: string[]; requestedBy: string[]; approvedBy: string[]; router: string | null }
  | { on: "author"; who: string; changesRequested: boolean; requestedBy?: string[] }
  | { on: "children"; detail: string }
  /** On hold (#721 E6): its reviewers are not asked; its owner (YOU for the viewer) decides. */
  | { on: "hold"; owner: string }
  /** On hold while its agent rewrites it (#721 E6): it waits on that agent's run, said as the state line says it. */
  | { on: "rewriting"; agent: string }
  /**
   * Drafts an agent wrote and left unsent, with no agent at work on the set (#721 R7-14): it waits on its owner (YOU
   * for the viewer) to send them for review or finish them, never "With <agent>".
   */
  | { on: "unsent"; owner: string };

/**
 * A stage whose agent stopped with drafts unsent (#721 R7-14): "Written but not sent for review: send it or finish it."
 * for its owner; "… · waiting for Marla" for anyone else.
 */
export const unsentDraftsText = (owner: string): string =>
  owner === YOU
    ? "Written but not sent for review: send it or finish it."
    : `Written but not sent for review · waiting for ${owner}`;

/** The viewer, as the loader names them among the people a row waits on. */
export const YOU = "you";

/** The one phrase for work that waits on the viewer, on every surface ("Waiting for me" stays the tab's name). */
export const WAITING_FOR_YOU_TEXT = "Waiting for you";
/** A row's state to a reviewer who still owes a verdict on work sent back by another reviewer. */
export const WAITING_FOR_YOUR_REVIEW_TEXT = "Waiting for your review";

/**
 * The "waiting on" line, one wording for every surface (the row's meta line, the project page, list_work). It names
 * people first: "Waiting for Dana and Sam" (reviewers), "Waiting for you" (with anyone else after it), and while the author
 * works on it, "With checkout-writer · changes requested by Sam". `author` is the row's own agent, which the row names
 * once at the end (byAgentText): when the work is with that same agent the line leaves the "With …" out, so a
 * send-back reads "Changes requested by Sam" and plain work by the author reads nothing at all.
 */
export function waitingOnText(w: WaitingOn, opts: { author?: string | null } = {}): string {
  switch (w.on) {
    case "review":
    case "choice": {
      const tail = w.on === "choice" ? " to choose" : "";
      if (w.who.includes(YOU)) {
        const others = w.who.filter((n) => n !== YOU);
        return `${others.length ? `Waiting for ${namesText([YOU, ...others])}` : WAITING_FOR_YOU_TEXT}${tail}`;
      }
      if (w.who.length === 0) return w.on === "choice" ? "Waiting for a choice" : "Waiting for reviewers";
      return `Waiting for ${namesText(w.who)}${tail}`;
    }
    case "verdicts":
      return verdictsText(w);
    case "author": {
      const changes = w.changesRequested ? changesRequestedByText(w.requestedBy ?? []) : "";
      if (opts.author && opts.author === w.who) return changes ? sentence(changes) : "";
      return `With ${w.who}${changes ? ` · ${changes}` : ""}`;
    }
    case "children":
      return `Waiting for children · ${w.detail}`;
    case "hold":
      return heldWaitingText(w.owner);
    case "rewriting":
      return rewritingLabel();
    case "unsent":
      return unsentDraftsText(w.owner);
  }
}

/**
 * "Sam and Priya", "Ada, Sam and Priya": the one list joiner for names on every surface (#721 RW), "you" included
 * ("you, Lee and Priya").
 */
export const namesText = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * Who acts in a step, as a line says it (#721 R15 3.1, D8: describe the step, keep the person's name, agent names only
 * in Routing details and history): a person by name. The agents a project's router starts are never a subject: the
 * step is said instead ("Sent on"), never "the team", which wardby's Teams feature means (#721 R16 review-2 ruling).
 */
export const actorPhrase = (a: { person: string }): string => a.person;
/** A finished document sent to its router (the hand-off), on the page's finished card and the brief's line. */
export const SENT_ON_LABEL = "Sent on";
/** Sends a comment thread on an input to the agent that writes this document (#721 D8: never its name). */
export const SEND_TO_AGENT_TEXT = "✦ Send to agent";
/** A hand-off's sentence: "Sent on." or "Sent on · Critique started." (no noun for who: #721 R16 review-2 ruling). */
export const sentToTeamText = (stage: string | null = null): string =>
  `${SENT_ON_LABEL}${stage ? ` · ${stage} started` : ""}.`;
/** The finish action's label on a document whose finish goes to a router (top bar, draft card, finish step). */
export const finishAndHandText = (): string => "Finish and send on";
/** Under "What needs to change?": who reads the request. */
export const CHANGES_HINT = "(the author and whoever writes the next version read it)";
/** On the finished card: the hand-off went to the router. */
export const handedToText = (): string => sentToTeamText();
/** A finished alternative whose group went to the router as one, on another member's finish. */
export const handedWithGroupText = (): string => `${SENT_ON_LABEL} with the rest of its group.`;
/** After the verdicts: what starts next is chosen (the router's step, never its name). */
export const NEXT_IS_CHOSEN_TEXT = "Then the next step is chosen.";
/** The last verdict's settle window (review-routing/settle.ts): its router has not started yet. */
export const routerStartsSoonText = (): string => "The next step starts in about a minute.";
/** To the reviewer whose verdict completed the reviewers, while its router has not started. */
export const lastReviewerText = (): string =>
  "You're the last reviewer. The next step starts in about a minute: add or change your note before then.";
/**
 * What finishing a draft whose finish reaches a router does (#721 FH): it starts something, it does not just close.
 * The page's confirm step and finish_document's description say it.
 */
export const finishHandsToText = (): string =>
  `This sends this document on: the next step is chosen for it (for example an agent starts work on it). You'll see it under ${YOUR_FEATURES_HEADING}.`;
/** The finish's second sentence: no review, nothing waits on it. */
export const FINISHED_WITHOUT_REVIEW_TEXT = "It is finished without a review: nothing waits on it.";

/**
 * Reopen for review's preview (#721 recovery 1, RO), line by line, from what reopenDocument does (review.ts): a new
 * version, a copy of this one, back in review; who is asked again (earlier verdicts stop counting); whether the router
 * is told; what happens to a document that replaced or carried this one ("replaced" only for a real replacement); a
 * rejected plan document back into its plan; the record in History. One function for the line beside the button, the
 * banner (reopenMeaningText: the first lines) and the confirm step and reopen_document `preview: true` (all of them)
 * (#721 S-11). Nothing is done until Reopen.
 */
export function reopenPreviewLines(i: {
  version: number;
  router: string | null;
  /** The document that replaced or carried this one, when the viewer reads it (a replaced document only). */
  replacedBy: { title: string; carried: boolean } | null;
  /** The reviewers' names: each is asked again. */
  reviewers: readonly string[];
  /** A rejected plan document goes back into its plan. */
  rejected?: boolean;
}): string[] {
  return [
    ...reopenEffectLines(i),
    ...(i.rejected ? ["It goes back into its plan."] : []),
    `v${i.version} stays in History as the record.`,
  ];
}

/** What a reopen does, the lines the button's line and the banner say too. */
function reopenEffectLines(i: Parameters<typeof reopenPreviewLines>[0]): string[] {
  return [
    `Starts v${i.version + 1}, a copy of v${i.version}, back in review.`,
    i.reviewers.length
      ? `Earlier verdicts no longer count: ${namesText(i.reviewers)} ${i.reviewers.length === 1 ? "is" : "are"} asked again.`
      : "No reviewer is asked: add reviewers to have it reviewed.",
    i.router ? "It is sent on at once, and the next step is chosen." : "No agent starts.",
    ...(i.replacedBy
      ? [
          i.replacedBy.carried
            ? `${i.replacedBy.title} is not changed: its work goes on, and this document is no longer marked as carried into it.`
            : `${i.replacedBy.title} is not changed; this document is just no longer marked as replaced by it.`,
        ]
      : []),
  ];
}

/** The input of the reopen lines, from a review (the core view or the page's payload). */
const reopenInput = (view: ReopenView): Parameters<typeof reopenPreviewLines>[0] => ({
  version: view.currentVersion,
  router: view.routing?.router?.name ?? null,
  replacedBy:
    view.state === "replaced" && view.replacedBy
      ? { title: view.replacedBy.title, carried: view.replacedBy.carried === true }
      : null,
  reviewers: view.reviewers.map((r) => r.name),
  rejected: view.state === "rejected",
});

interface ReopenView {
  currentVersion: number;
  state: string;
  reviewers: readonly { name: string }[];
  replacedBy?: { title: string; carried?: boolean } | null;
  routing?: { router: { name: string } | null } | null;
}

/** Reopen for review's one line beside the button and on the banner: the confirm's own words, without the record. */
export const reopenMeaningText = (view: ReopenView): string => reopenEffectLines(reopenInput(view)).join(" ");

/** The preview lines from a review (the core view or the page's payload): the same for the confirm step and MCP. */
export function reopenLinesOf(view: ReopenView): string[] {
  return reopenPreviewLines(reopenInput(view));
}

/**
 * Approve as the last verdict owed on a routed document (#721 LN, R7-3): the button itself reads "Approve and hand to
 * <router>", one click, the note box going with the verdict, so the note reaches the router before it starts.
 */
export const LAST_REVIEWER_TITLE = "You're the last reviewer";
export const lastApproveLineText = (): string =>
  "Your approval sends this on. Add anything the next step should know first.";
/**
 * Its label, from the one next-stage fact (nextStageExpected, #721 R16 review-2 I4'): "the next stage starts" only when
 * one can; on the last stage, after another reviewer asked for changes, or on ended work, the next step is chosen.
 */
export const approveAndHandText = (nextStage: boolean): string =>
  nextStage ? "Approve: the next stage starts" : "Approve: the next step is chosen";
/**
 * Beside it, before the last reviewer sends anything (#721 R7-2): a request for changes is handed on too, and always
 * sends the document back for a new version (#721 R8-5): it is never carried into the next stage.
 */
export const lastChangesLineText = (o: { option?: boolean } = {}): string =>
  o.option
    ? // A draft option may still be carried with its group (close-stage.ts): no send-back is promised.
      "Requesting changes sends it on too: the next step for this option is chosen then."
    : "Requesting changes sends it on too: it comes back for a new version.";
/**
 * The document a routed verdict's router started from this one (review.ts writtenFrom): its title, its owner's name
 * and its agent's name (null when it has none), as the viewer may read them.
 */
export interface WrittenFrom {
  title: string;
  owner: string;
  agent: string | null;
  /**
   * The stage its router started was not written from this document (final review I7): its inputs do not include it,
   * so it is never held for a change here and lists no late note from it. The words promise neither.
   */
  notFromThis?: boolean;
}

/** A late change or note on a document the next stage was not written from (final review I7): who to tell. */
const notFromThisText = (next: WrittenFrom, held: boolean): string =>
  `It was not written from this document${held ? ", so it does not go on hold" : ""}: tell ${next.owner} if it should change.`;

/**
 * A note saved on a verdict whose router had already started (#721 change 2): it did not reach the run. Where it goes
 * instead: the document written from this one lists it under Comments on inputs, where its owner can send it on.
 */
export const noteAfterStartText = (next: WrittenFrom | null = null): string =>
  next?.notFromThis
    ? `Saved, but too late for ${next.title}: the next step had already started. ${notFromThisText(next, false)}`
    : next
      ? `Saved, but too late for ${next.title}: the next step had already started. ${next.owner} can still send it on from ${next.title}.`
      : `Saved, but too late: the next step had already started. The next stage's owner can send it on.`;

/**
 * A note saved on a verdict whose router run waits behind the work's running one: that run's task was written with
 * the verdict as it was, so it does not carry the note.
 */
export const noteQueuedText = (next: WrittenFrom | null = null): string =>
  next
    ? `Saved, but too late for ${next.title}: the next step already has this verdict as it was. ${next.owner} can still send it on from ${next.title}.`
    : `Saved, but too late: the next step already has this verdict as it was. The next stage's owner can send it on.`;

/** The note box's placeholder once the verdict's router has started (or queued it): said before the note is typed. */
export const lateNotePlaceholderText = (next: WrittenFrom | null = null): string =>
  next
    ? `Too late to reach ${next.title} as it's written. A note added now goes to ${next.owner} to send on.`
    : `Too late to reach the next step. A note added now goes to the next stage's owner to send on.`;

/**
 * Beside a verdict's note saved after the document written from this one was started (or, before it exists, after
 * the router started): "added after <title> was started" / "added after <router> started".
 */
export const noteAddedAfterText = (late: { title: string | null }): string =>
  late.title !== null ? `added after ${late.title} was started` : "added after the next step started";

/**
 * What each verdict does, said once under the verdict buttons and in review_document's description (#721 AV), one
 * short line each (#721 VX: the page shows them as lines, MCP joins them). Request changes names the router when the
 * document has one: the router's task carries every verdict's note.
 */
export const APPROVE_MEANING_TEXT = "Approve: you're fine with this version.";
export const changesMeaningText = (routed: boolean): string =>
  `Request changes: your note goes to the author${routed ? " and on to the next step" : ""}.`;
export const verdictMeaningText = (routed: boolean): string => `${APPROVE_MEANING_TEXT} ${changesMeaningText(routed)}`;
/** What Reject does (review.ts rejectDocument): a set's document leaves its set, kept read-only until reopened. */
export const REJECT_MEANING_TEXT =
  "Reject: takes this document out of its set; it stays as a read-only record until someone reopens it.";
/**
 * On a routed document, what happens once every verdict is in, without promising a specific agent; a request for
 * changes always sends it back (#721 R8-5).
 */
export const routerNextText = (o: { option?: boolean } = {}): string =>
  o.option
    ? routerDecidesText()
    : "When every reviewer has given a verdict, the next step is chosen. A request for changes sends this back for a new version.";

/** What the router does once the verdicts are in, without promising what it will start. */
export const routerDecidesText = (): string => "When every reviewer has given a verdict, the next step is chosen.";

/**
 * The verdicts line (WaitingOn "verdicts"). To a reviewer who owes a verdict: "Sam approved · Lee requested changes ·
 * you're the last reviewer" (or "· waiting for you and Priya"). To a reviewer who requested changes: "Changes
 * requested by you. Waiting for Sam and Priya." and what the router does then. To anyone else: "Waiting for Sam and
 * Priya · changes requested by Lee".
 */
function verdictsText(w: Extract<WaitingOn, { on: "verdicts" }>): string {
  const others = w.who.filter((n) => n !== YOU);
  if (w.who.includes(YOU)) {
    return [
      ...w.approvedBy.filter((n) => n !== YOU).map((n) => `${n} approved`),
      ...w.requestedBy.filter((n) => n !== YOU).map((n) => `${n} requested changes`),
      others.length ? `waiting for ${namesText([YOU, ...others])}` : "you're the last reviewer",
    ].join(" · ");
  }
  if (w.requestedBy.includes(YOU)) {
    const rest = w.requestedBy.filter((n) => n !== YOU);
    const by = namesText([YOU, ...rest]);
    return `Changes requested by ${by}. Waiting for ${namesText(others)}.${w.router ? ` ${routerDecidesText()}` : ""}`;
  }
  return `Waiting for ${namesText(others)} · ${changesRequestedByText(w.requestedBy)}`;
}

/** "changes requested by Lee", or "changes requested" with no names: one wording for both waiting lines. */
const changesRequestedByText = (by: readonly string[]): string =>
  `changes requested${by.length ? ` by ${namesText(by)}` : ""}`;

const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** The row's own agent, named once and quietly at the end of its meta line: "by checkout-writer". */
export const byAgentText = (name: string): string => `by ${name}`;

/** What a row asks of the viewer, as the Waiting for me tab leads with it. */
export const YOUR_TASK_LABELS: Record<"review" | "choose" | "spot_check", string> = {
  review: "Your review",
  choose: "Your choice",
  spot_check: "Your spot check",
};

/** The tag on a document that asks the viewer. */
export const NEEDS_YOU_TEXT = "Needs you";

/**
 * The viewer's task on a row: "Your review · Checkout UI build notes", "… and 1 more" when several of its documents
 * ask them. The caller adds the age ("· 9 days") as a time element.
 */
export function yourTaskText(ask: keyof typeof YOUR_TASK_LABELS, titles: readonly string[]): string {
  const label = YOUR_TASK_LABELS[ask];
  if (titles.length === 0) return label;
  const more = titles.length > 1 ? ` and ${titles.length - 1} more` : "";
  return `${label} · ${titles[0]}${more}`;
}

/** The fold under a row's own documents on Waiting for me: "3 more in this set". */
export const moreInSetText = (n: number): string => `${n} more in this set`;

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

/** One thing on a project that needs the viewer, for the project page's "Needs you" bar. */
export type NeedsYouItem =
  | { kind: "review" | "choose" | "spot_check"; title: string; stage: string; age: string | null }
  | { kind: "resume"; stage: string };

const NEEDS_YOU_VERBS: Record<"review" | "choose" | "spot_check", string> = {
  review: "Review",
  choose: "Choose",
  spot_check: "Spot-check",
};

/**
 * The bar's wording for one item: "Review Checkout UI build notes (Build · 9 days)", "Run failed in Build → Resume
 * stage".
 */
export function needsYouItemText(item: NeedsYouItem): string {
  if (item.kind === "resume") return `Run failed in ${item.stage} → Resume stage`;
  const where = item.age ? `${item.stage} · ${item.age}` : item.stage;
  return `${NEEDS_YOU_VERBS[item.kind]} ${item.title} (${where})`;
}

/** The most items the bar lists; the rest are counted ("and 2 more"). */
export const NEEDS_YOU_MAX = 5;
export const needsYouMoreText = (n: number): string => `and ${n} more`;

/** A set's progress, the documents Closed out of those counted: "2 of 3 done". */
export const doneCountText = (done: number, total: number): string => `${done} of ${total} done`;

/**
 * After the viewer approved: who has still to give a verdict on this version (`pending`), else who asked for
 * changes, else nothing. A reviewer who requested changes has spoken: they are never "waited for".
 */
export const reviewedApproved = (pending: readonly string[], changes: readonly string[] = []): string =>
  pending.length
    ? `Waiting for ${namesText(pending)}.`
    : changes.length
      ? `Every reviewer has given a verdict. ${namesText(changes)} requested changes.`
      : "Nothing else waits on you.";
export const REVIEWED_CHANGES = "A new version comes back to you for review. You can still approve this one.";

/**
 * After the verdict that completes the reviewers, on a routed document: "Every reviewer has given a verdict. Lee
 * requested changes. feature-router decides what comes next." (`changes`: who requested changes, "You" first).
 */
export const allVerdictsInText = (changes: readonly string[], settling = false): string =>
  `Every reviewer has given a verdict.${changes.length ? ` ${namesText(changes)} requested changes.` : ""} ${
    settling ? routerStartsSoonText() : NEXT_IS_CHOSEN_TEXT
  }`;

/**
 * What happens next after the viewer's verdict (#721 MC4): the Review tab's lead and review_document's line, one
 * source. `pending`: the other reviewers still to give a verdict on this version; `changes`: the others who requested
 * changes; `settling`: the completing verdict's router waits out its settle window; `lastMine`: that verdict is the
 * viewer's. Callers ask only while the document is open to verdicts (in review or changes requested, not forced).
 */
export function afterVerdictText(i: {
  mine: "approved" | "changes_requested";
  pending: readonly string[];
  changes: readonly string[];
  router: string | null;
  settling: boolean;
  lastMine: boolean;
}): string {
  const { router } = i;
  if (router && i.settling && i.lastMine) return lastReviewerText();
  if (router && i.mine === "changes_requested" && i.pending.length) {
    return waitingOnText({
      on: "verdicts",
      who: [...i.pending],
      requestedBy: [YOU, ...i.changes],
      approvedBy: [],
      router,
    });
  }
  if (router && i.pending.length === 0) {
    return allVerdictsInText(i.mine === "changes_requested" ? ["You", ...i.changes] : i.changes, i.settling);
  }
  if (i.mine === "changes_requested") return REVIEWED_CHANGES;
  // Approved while others still owe a verdict: who, and on a routed document what happens once they have given it.
  const lead = reviewedApproved(i.pending, i.changes);
  return router && i.pending.length ? `${lead} ${routerDecidesText()}` : lead;
}

// ---------------------------------------------------------------------------------------------------------------------
// One state line (#721 proposal 2): the single author of every document state label, state sentence and next-step
// line. The header pill, the banner, the set rail, the Inputs rail, Work rows, Projects chips, the History line, the
// review panel sentence and MCP (get_document, list_documents, list_work, review_document) all read documentStateLine.
// Pure: the browser bundle imports it too.
// ---------------------------------------------------------------------------------------------------------------------

/** What the state line is worded from; every field but `state` is optional (a surface passes what it knows). */
export interface StateFacts {
  state: DocState;
  declinedBy?: "person" | "choice" | null;
  acceptedByAgent?: { agentName: string; level: number; tier: number } | null;
  /** The loop label set on it (stored redacted text), shown last unless the label already says it. */
  label?: string | null;
  /** A draft whose set has moved on (draft-part-of.ts): the document in review it is part of, or its set's name. */
  partOf?: string | null;
  /** Sent back with its round undecided and nobody working on it (review-round.ts changesWaitingDocs). */
  changesWaiting?: boolean;
  /** A replaced document the loop carried into a later stage (carried.ts). */
  carried?: boolean;
  /** The later stage's label (or, without one, the carrying document's title), when the surface knows it. */
  carriedInto?: string | null;
  /** A real replacement's title, where the surface names it (the document page). */
  replacedByTitle?: string | null;
  /**
   * A routed review on the current version: the router acting once every verdict is in, the verdicts given and
   * owed (names as the surface shows them), who asked for changes, and whether the completing verdict's router waits
   * out its settle window. Absent for an unrouted document: its states keep their own wording.
   */
  review?: {
    router: string;
    given: number;
    total: number;
    owed?: readonly string[];
    changesBy?: readonly string[];
    settling?: boolean;
  } | null;
  /** An agent's live run writing or revising this very document (never the run writing a later stage). */
  withAgent?: { name: string; startedAt: Date } | null;
  /** The live run the router started from this document for the next stage: the reviewed document keeps its label. */
  nextAgent?: { name: string; stage: string | null; startedAt: Date } | null;
  /** What the router decided after its run on this document (decisionText), for the sentence when nothing is live. */
  decision?: string | null;
  /** The router's declared stage after this document's own (loopStages): "Usually next in this loop: <stage>." */
  usuallyNext?: string | null;
  /**
   * An approved document whose last verdict's router has not started yet (the settle minute): its reviewers can still
   * change their verdicts (#721 R15 2.2). "last_stage": the loop's last stage, with no next stage to wait for.
   */
  changeWindow?: "next_stage" | "last_stage" | null;
  /**
   * A finished brief handed to its router (#721 proposal 1): `started` is the first stage's label once a stage was
   * started from it; `nothing` when the router ran and started no agent.
   */
  handoff?: {
    router: string;
    started: string | null;
    nothing?: boolean;
    /** With `nothing`, why (#721 R16 4.1, started-nothing-words.ts). */
    nothingReason?: NothingReason | null;
    /** An agent the router started that has not written a stage with a label yet. */
    agent?: { name: string; startedAt: Date } | null;
    /** A first stage exists (a set its agents wrote into), labelled or not (#721 R6-2): its project carries it. */
    stageStarted?: boolean;
    /** The project it started has ended (#721 R7-3): the brief reads Done, as every page of that project does. */
    projectDone?: boolean;
    /**
     * How that project ended, in the project page's own words (strip.ts stripEndText: "Done", "Stopped", "Ended · 1
     * done, 1 stopped"), so the brief and the project page say one end (#721 R15 1.3).
     */
    projectEnd?: string;
    /** How it ended, as a kind (strip.ts stripEndText `kind`): what the sentence and colour read, never the words. */
    projectEndKind?: ProjectEndKind;
    /** Who stopped the project and why (stoppedByText), said after the end (#721 R15 1.8). Text only. */
    projectStop?: string;
    /** Its newest finish redid a stage: that stage, the version it is built from, and whether it is still being built. */
    redone?: { stage: string; version: number; building: boolean };
  } | null;
  /** A person's hold on the work (work-state.ts). */
  workState?: "parked" | "stopped" | "completed" | null;
  /** Who marked the work done or stopped it (its newest such event's actor), for "Wrapped up by <name>." (#721 R7-1). */
  workStateBy?: string | null;
  /** The stop's reason, redacted on read (park-reason.ts): "Stopped by <name>: <reason>." (#721 R15 1.8). Text only. */
  workStateReason?: string | null;
  /** Stopped so its stage is built again from a new version of its brief (a redo): that stage, whose new copy to use. */
  rebuilt?: { stage: string } | null;
  /** On hold (#721 hold and rerun, documents/hold.ts): an input changed after it was written. In review only. */
  hold?: HoldFacts | null;
  /** The clock "started N min ago" is measured against. */
  now?: Date;
}

/** How a project ended (strip.ts stripEndText): every stage done, every stage stopped, or a mix. */
export type ProjectEndKind = "done" | "stopped" | "ended";
/**
 * The colour a state line shows (#721 R15 SC3), set from the facts with its label, so a word and its colour never
 * disagree and a renamed label never changes a colour: ended work is muted, done work green, a send-back the changes
 * colour, a review waiting on people the review colour, something that needs its owner (a hand-off that started
 * nothing, a hold) amber, anything else none.
 */
export type StateTone = "approved" | "review" | "changes" | "draft" | "ended" | "attention";
export interface StateLine {
  /** The one short label every surface shows. */
  label: string;
  /** Its colour (StateTone): every surface reads this, never a match on the label. */
  tone: StateTone;
  /** One sentence, by priority: what is happening now, else what comes next. Null when there is nothing to add. */
  sentence: string | null;
  super: SuperState;
  /** The closed outcome; `carried` for a stage the loop carried on (never `replaced`). Null while open. */
  outcome: Outcome | "carried" | null;
  /**
   * The label counts verdicts ("In review · 1 of 3 verdicts in", "… changes requested by …"): a routed round still
   * open. Surfaces read this, never the label's words (#721 R15 review I7).
   */
  countsVerdicts?: true;
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const countWord = (n: number): string => NUMBER_WORDS[n] ?? String(n);

/** "In review · 1 of 3 verdicts in" / "In review · all verdicts in" (#721 critique: "verdict", never "answered"). */
export const IN_REVIEW_LEAD = "In review · ";
/** Every verdict in, one or more asking for changes (#721 R7-2): "In review · changes requested by Frankie". */
export const changesInLabel = (by: readonly string[]): string =>
  `${IN_REVIEW_LEAD}changes requested by ${namesText(by)}`;
export const verdictsInLabel = (given: number, total: number): string =>
  given >= total ? `${IN_REVIEW_LEAD}all verdicts in` : `${IN_REVIEW_LEAD}${given} of ${total} verdicts in`;
/** The agent writing (or, after a send-back, revising) this document. */
export const withAgentLabel = (revising = false): string => (revising ? "Being revised" : "Being written");
/** A stage the loop closed and carried on: the stage it continues in, never "Done ·" first. */
export const carriedLabel = (into: string | null | undefined): string =>
  into ? `${CARRIED_INTO_TEXT} ${into}` : CARRIED_FORWARD_TEXT;
/** A finished brief handed to its router, before and after the first stage starts. */
export const handedToLabel = (): string => SENT_ON_LABEL;
export const startedStageLabel = (): string => SENT_ON_LABEL;
/** A brief whose newest finish redid a stage (critic round 12): being built again, then built again. */
export const redoneStageLabel = (stage: string, building: boolean): string =>
  building ? `${SENT_ON_LABEL} · building ${stage} again` : `${SENT_ON_LABEL} · ${stage} built again`;
export const redoneStageText = (stage: string, version: number, building: boolean): string =>
  `${building ? "Building" : "Built"} ${stage} again from v${version}; the stages before it were kept.`;
/** A brief whose project has ended (#721 R7-3): "Done", then this, in the past tense. */
export const projectDoneText = (started: string | null, end: ProjectEndKind = "done"): string =>
  `${started ? `It started the ${started}. ` : ""}${
    end === "done" ? "The project is done" : end === "stopped" ? "The project was stopped" : "The project has ended"
  }: nothing more starts from it.`;
/** Work a person marked done (#721 recovery 4): distinct from Stopped; Done, the one word for ended work (#721 R7-7). */
export const COMPLETED_LABEL = WORK_STATE_LABELS.completed;
/** The sentence of a document whose work was stopped or marked done (#721 recovery 4). */
export const WORK_ENDED_SENTENCE = "No one is asked any more.";
/** A stage a redo stopped is not reopened: its new copy is the one to work on (critic round 14). */
export const rebuiltStoppedText = (stage: string): string =>
  `It is being built again from a new version of its brief: work on the new ${stage} instead.`;
/**
 * Reject on an approved document of a loop (#721 R8-3): offered only until the stage after it starts, and said so.
 * `nextStage` is the router's declared next stage, else "the next stage".
 */
export const rejectWindowText = (nextStage: string): string => `Reject is available until ${nextStage} starts.`;
/** Work a person marked done (#721 R7-1): who, before WORK_ENDED_SENTENCE. Names only; the reason stays on the event. */
export const wrappedUpByText = (name: string): string => `Wrapped up by ${name}.`;
/** The reason a stage stopped by its project's wrap-up records when the person gave none (critic round 10). */
export const WRAP_UP_STOP_REASON = "Stopped when the project was marked done";
/**
 * Who stopped the work, and why (#721 R15 1.8, D7): "Stopped by Frank Owner: not needed now." on every page of the
 * project. The reason is the person's text, stored redacted and redacted again on read (park-reason.ts): text only,
 * never structure. Null with neither.
 */
export function stoppedByText(name: string | null | undefined, reason: string | null | undefined): string | null {
  const why = reason?.trim() || null;
  // The wrap-up's own words when the person gave none: who, after them, never "Stopped by …: Stopped when …".
  if (why === WRAP_UP_STOP_REASON) return `${WRAP_UP_STOP_REASON}${name ? ` by ${name}` : ""}.`;
  if (!name && !why) return null;
  const head = name ? `Stopped by ${name}` : "Stopped";
  if (!why) return `${head}.`;
  return `${head}: ${/[.!?]$/.test(why) ? why : `${why}.`}`;
}
/**
 * A stopped Work row's line, the naming table's (#721 D-R16-4): "Stopped by Frank Owner: <reason>. No one is asked any
 * more.". Null with neither a name nor a reason (the chip alone says Stopped).
 */
export function stoppedRowText(name: string | null | undefined, reason: string | null | undefined): string | null {
  const by = stoppedByText(name, reason);
  return by ? `${by} ${WORK_ENDED_SENTENCE}` : null;
}

/**
 * Who marked the work done, and why, in the same shape (#721 D-R16-4): "Marked done by Dana Owner: shipped.". Null
 * with neither. The reason is the person's text, as for stoppedByText.
 */
export function markedDoneByText(name: string | null | undefined, reason: string | null | undefined): string | null {
  const why = reason?.trim() || null;
  if (!name && !why) return null;
  const head = name ? `Marked done by ${name}` : "Marked done";
  if (!why) return `${head}.`;
  return `${head}: ${/[.!?]$/.test(why) ? why : `${why}.`}`;
}
/**
 * The same, for a document whose review was still open when its work ended (#721 R6-4): its reviewers read on the
 * document that their review is no longer needed.
 */
export const WORK_ENDED_REVIEW_SENTENCE = "No one is asked any more: open reviews are no longer needed.";

/** "started 2 min ago" / "started just now" / "started 3 h ago". */
export function startedAgoText(startedAt: Date, now: Date = new Date()): string {
  const min = Math.max(0, Math.floor((now.getTime() - startedAt.getTime()) / 60_000));
  if (min < 1) return "started just now";
  if (min < 60) return `started ${min} min ago`;
  return `started ${Math.floor(min / 60)} h ago`;
}

/** "Nothing starts until all three have given a verdict." */
export const nothingStartsText = (total: number): string =>
  total === 1
    ? "Nothing starts until the reviewer has given a verdict."
    : `Nothing starts until all ${countWord(total)} have given a verdict.`;
/** "loop-critic is writing the Critique · started 2 min ago." (the next stage's agent, on the reviewed document) */
export const nextAgentText = (a: { stage: string | null; startedAt: Date }, now?: Date): string =>
  `${a.stage ? `The ${a.stage}` : "The next stage"} is being written · ${startedAgoText(a.startedAt, now)}.`;
/** "loop-explorer is working · started 1 min ago." */
export const agentWorkingText = (a: { startedAt: Date }, now?: Date): string =>
  `Being written · ${startedAgoText(a.startedAt, now)}.`;
/** A carried stage's sentence. */
export const carriedSentence = (into: string | null | undefined): string =>
  `Its points continue in ${into ? `the ${into}` : "a later stage"}. This document will not be revised.`;
/** A draft reviewed through another document. */
export const partOfSentence = (title: string): string => `Reviewed through ${title}.`;
/**
 * What a finished brief's hand-off did (#721 E-3, E5): the one wording on every surface, the page's state sentence and
 * badge tooltip, the Work row's badge (stateDetail), Your projects in progress and MCP. Never "Its author closed it.
 * It didn't go through review.", which reads as a failure. While its router decides: routerDecidingNowText.
 */
export function handoffDetailText(h: NonNullable<StateFacts["handoff"]>): string {
  if (h.nothing) return nothingStartedText(h.nothingReason); // #721 R16 4.1: the reason and a way forward
  if (h.agent) return sentToTeamText();
  if (h.started) return sentToTeamText(h.started);
  return routerDecidingNowText();
}
/**
 * A document back in a reviewer's list because a person reopened it (#721 E-5), on Work rows and in list_work:
 * "Reopened by Charli. Your approval is on v1." (the second sentence only when the viewer approved an earlier version).
 */
export const reopenedNoticeText = (by: string, approvedVersion: number | null): string =>
  `Reopened by ${by}.${approvedVersion !== null ? ` Your approval is on v${approvedVersion}.` : ""}`;
/**
 * Review order (#721 E3, option A): a Waiting for me item whose document was written from another item's document
 * (its input) is listed after it, with this line. Display only. (The "changed since" variant is not used: a changed
 * input puts the document on hold instead.)
 */
export const doThisAfterText = (inputTitle: string): string => `Do this after ${inputTitle}.`;
/**
 * On an input's own page (#721 E6): a document written from it is on hold because of it. The hold's own words, as
 * its Work row says them: "Critique: On hold · input changed · waiting for Frank", or while its agent rewrites it
 * "Critique: With loop-critic · rewriting".
 */
export const dependentHoldText = (title: string, owner: string, rewriting: string | null): string =>
  `${title}: ${rewriting ? rewritingLabel() : heldWaitingText(owner)}`;
/** A reviewer's own note on an earlier version, shown read-only above an empty note box (#721 recovery 2). */
export const earlierNoteText = (version: number): string => `Your note on v${version}:`;

/** The brief's place on a feature's strip (#721 proposal 1): always the first stage. */
export const BRIEF_STAGE_LABEL = "Brief";
/** A feature named after its brief: the brief's title without a leading "Brief:" (or "Brief -"). */
export const briefFeatureName = (title: string): string =>
  title.replace(/^\s*brief\s*[:\-–—]\s*/iu, "").trim() || title;
/**
 * Waiting for me's row for the viewer's own unfinished brief (#721 critique, proposal 1 item 1), after the feature's
 * name: "Finish it to start the loop (next: Directions)".
 */
export const finishToStartText = (next: string | null): string =>
  `Finish it to start the loop${next ? ` (next: ${next})` : ""}`;
/** The lead of a brief's row in Waiting for me. */
export const YOUR_BRIEF_LEAD = "Your brief: ";
/**
 * The section of Waiting for me with the viewer's own features (#721 critique: never "Moving on without you"; E8: "in
 * progress", with NOTHING_NEEDED_FROM_YOU_TEXT beside it on the same line).
 */
export const YOUR_FEATURES_HEADING = "Your projects in progress";
/** Beside YOUR_FEATURES_HEADING, in quieter text: why the section asks nothing (#721 E8). */
export const NOTHING_NEEDED_FROM_YOU_TEXT = "Nothing needed from you";
/** A finish whose router started nothing: how to send it on again (#721 proposal 1). Names no one (D8). */
export const handAgainText = (): string => "Send on again";
/** Send on again, done: the brief's new finish is with its router. */
export const handedAgainText = (): string => "Sent on again.";

/**
 * Take it back (#721 recovery 3): a finished brief whose hand-off has not started an agent goes back to a draft.
 * Once an agent has started, the button gives way to the too-late line and "Stop the work…".
 */
export const TAKE_BACK_TEXT = "Take it back";
export const takeBackHintText = (): string => "Taking it back makes it a draft again: nothing starts from this finish.";
export const tooLateToTakeBackText = (): string => "Too late to take back: the next stage is already being written.";
/**
 * Take it back, no longer offered once the router's agent has written the first stage (#721 X3): the reason, so the
 * button never just disappears.
 */
export const tooLateRouterStartedText = (): string => "Too late: the next stage is already being written.";
export const STOP_THE_WORK_TEXT = "Stop the work…";
/** Take it back, refused by the server: the hand-off moved on (or its router's run is one they may not stop). */
export const TAKE_BACK_REFUSED_TEXT =
  "Too late to take back: the next step has started, or its run is one you may not stop. See Routing details below.";
export const stopTheWorkConfirmText = (): string => "Stop the work started from this brief? The brief stays finished.";
/** What "Stop the work…" did: counts only. */
/**
 * What a stop of work did (#721 E9, R6-1), one wording for the web's Stop dialog and stop_work's `stoppedText`: what
 * stopping means first, then the runs: "Stopped: no one is asked any more and nothing new starts. No agent was
 * working on it.", "… 2 runs stopped.", or with runs the person may not stop, "… 1 run stopped; 1 you can't stop is
 * still running, and it can no longer write into this work." Counts only.
 */
export function stopWorkResultText(runsStopped: number, runsNotStopped: number): string {
  return endedWorkResultText("Stopped", runsStopped, runsNotStopped);
}

/**
 * What Mark project done did (#721 R6-1), one wording for the web's dialog and complete_work's `finishedText`, in
 * Stop's shape: "Done: no one is asked any more and nothing new starts. No agent was working on it." or "… 2 runs
 * stopped." Counts only.
 */
export function finishedWorkResultText(runsStopped: number, runsNotStopped: number): string {
  return endedWorkResultText(COMPLETED_LABEL, runsStopped, runsNotStopped);
}

function endedWorkResultText(word: string, runsStopped: number, runsNotStopped: number): string {
  const runs = (n: number) => `${n} ${n === 1 ? "run" : "runs"}`;
  const lead = `${word}: no one is asked any more and nothing new starts.`;
  if (runsStopped === 0 && runsNotStopped === 0) return `${lead} No agent was working on it.`;
  const stopped = runsStopped === 0 ? "No run stopped" : `${runs(runsStopped)} stopped`;
  if (runsNotStopped === 0) return `${lead} ${stopped}.`;
  return `${lead} ${stopped}; ${runsNotStopped} you can't stop ${runsNotStopped === 1 ? "is" : "are"} still running, and ${runsNotStopped === 1 ? "it" : "they"} can no longer write into this work.`;
}

export const handoffStoppedText = (stopped: number, notStopped: number): string =>
  `Stopped ${stopped} ${stopped === 1 ? "run" : "runs"}` +
  (notStopped > 0
    ? `; ${notStopped} still ${notStopped === 1 ? "runs" : "run"} (you may not stop ${notStopped === 1 ? "it" : "them"}).`
    : ".");

/**
 * What usually follows in the router's declared loop (#721 change 7 item 7). Never a promise: the router may send it
 * back, which its decision line then says.
 */
export const usuallyNextText = (stage: string): string => `Usually next in this loop: ${stage}.`;

/**
 * Whether a next stage can still follow this document (#721 R15 SC7): the one fact every "next stage" phrase and
 * "Usually next" is gated on. Not on the loop's last stage, not after a request for changes (it is always sent back for
 * a new version, R8-5), not once its work or its project ended.
 */
export function nextStageExpected(i: {
  lastStage?: boolean;
  changesRequested?: boolean;
  workState?: string | null;
  projectEnded?: boolean;
}): boolean {
  return !i.lastStage && !i.changesRequested && !i.workState && !i.projectEnded;
}

/** The change window's line (#721 R15 2.2): approved, and until when its verdicts can still change. */
export const changeWindowText = (lastStage: boolean): string =>
  `Approved · you can change this ${lastStage ? "for about a minute" : "until the next stage starts"}.`;
export const CHANGE_WINDOW_LABEL = "Approved";

/** A state line's colour from its stored state and outcome (the branches below override it where the facts say more). */
function baseTone(f: StateFacts, out: StateLine["outcome"]): StateTone {
  if (out === "carried") return "approved";
  if (f.state === "in_review" && f.review?.changesBy?.length) return "changes";
  return stateTone(f.state);
}

/**
 * The colour of a stored state alone, for a list entry the server gave no state line (a removed document, an older
 * server): the same colours as documentStateLine's.
 */
export function stateTone(state: string): StateTone {
  switch (state) {
    case "approved":
    case "finished":
      return "approved";
    case "changes_requested":
      return "changes";
    case "in_review":
      return "review";
    case "rejected":
    case "archived":
    case "replaced":
    case "removed":
      return "ended";
    default:
      return "draft";
  }
}

/** The state line: one label, one sentence, from one set of facts. */
export function documentStateLine(f: StateFacts): StateLine {
  const sup = superState(f.state);
  const out = outcomeOf(f);
  const labelled = (label: string) => labelledText(label, f.label);
  const line = (label: string, sentence: string | null, tone: StateTone = baseTone(f, out)): StateLine => ({
    label: labelled(label),
    tone,
    sentence,
    super: sup,
    outcome: out,
  });
  // "Usually next" only while a next stage can follow (SC7): never on a send-back (P2) or ended work.
  const next =
    f.usuallyNext && nextStageExpected({ changesRequested: f.state === "changes_requested", workState: f.workState })
      ? usuallyNextText(f.usuallyNext)
      : null;

  // Ended work (#721 recovery 4): its documents say so, and that no one is asked any more. The loop's label is left off
  // (#721 R15 1.9): a draft of a stopped stage never reads "Stopped · carried into critique".
  const endedLine = (label: string, sentence: string): StateLine => ({ ...line(label, sentence, "ended"), label });
  // Ended work (#721 recovery 4): its documents say so, and that no one is asked any more.
  const ended =
    f.state === "in_review" || f.state === "changes_requested" ? WORK_ENDED_REVIEW_SENTENCE : WORK_ENDED_SENTENCE;
  // Said how it ended (#721 R7-1): who wrapped it up, never a count of approvals it no longer waits for.
  if (f.workState === "completed")
    return {
      ...endedLine(COMPLETED_LABEL, `${f.workStateBy ? `${wrappedUpByText(f.workStateBy)} ` : ""}${ended}`),
      tone: "approved",
    };
  // Who stopped it and why, then that no one is asked (#721 R15 1.8): the page's notice links Reopen project.
  if (f.workState === "stopped") {
    if (f.rebuilt) return endedLine(WORK_STATE_LABELS.stopped, `${ended} ${rebuiltStoppedText(f.rebuilt.stage)}`);
    const by = stoppedByText(f.workStateBy, f.workStateReason);
    return endedLine(WORK_STATE_LABELS.stopped, `${by ? `${by} ` : ""}${ended}`);
  }
  if (f.workState) return line(WORK_STATE_LABELS[f.workState], null, "ended");

  // The change window (#721 R15 2.2): approved, its verdicts can still change; the pill never reads locked meanwhile.
  if (f.state === "approved" && f.changeWindow)
    return {
      ...line(CHANGE_WINDOW_LABEL, changeWindowText(f.changeWindow === "last_stage"), "approved"),
      label: CHANGE_WINDOW_LABEL,
    };

  // On hold: its owner decides (rewrite, or review as is); while its agent rewrites it, that is what happens now. The
  // hold is only computed for a document in review, or a routed send-back whose round is open (hold.ts).
  if (f.hold && (f.state === "in_review" || f.state === "changes_requested")) {
    const rw = f.hold.rewriting;
    if (rw) return line(rewritingLabel(), rewritingText({ ...f.hold, rewriting: rw }, f.now), "draft");
    return line(ON_HOLD_LABEL, holdSentence(f.hold), "attention");
  }

  if (f.state === "replaced" && f.carried) return line(carriedLabel(f.carriedInto), carriedSentence(f.carriedInto));

  // A finished brief handed to its router: what the handoff did, never "Nothing waits on it". One wording with the
  // Work row, Your features and MCP (handoffDetailText).
  if (f.state === "finished" && f.handoff) {
    if (f.handoff.projectDone) {
      const end = f.handoff.projectEnd ?? "Done";
      const kind = f.handoff.projectEndKind ?? "done";
      const stop = f.handoff.projectStop ? ` ${f.handoff.projectStop}` : "";
      return line(end, `${projectDoneText(f.handoff.started, kind)}${stop}`, kind === "done" ? "approved" : "ended");
    }
    const r = f.handoff.redone;
    if (r) return line(redoneStageLabel(r.stage, r.building), redoneStageText(r.stage, r.version, r.building));
    if (f.handoff.started) return line(startedStageLabel(), handoffDetailText(f.handoff));
    // A hand-off that started nothing waits on its owner: amber, never Finished's green (#721 R15 SC3, 4.1); its label
    // says so, with the reason in its sentence (started-nothing-words.ts).
    if (f.handoff.nothing) return line(NOTHING_STARTED_LABEL, handoffDetailText(f.handoff), "attention");
    return line(handedToLabel(), handoffDetailText(f.handoff), "approved");
  }

  // Someone works on this very document now.
  if (f.withAgent && (f.state === "draft" || f.state === "changes_requested")) {
    return line(withAgentLabel(f.state === "changes_requested"), agentWorkingText(f.withAgent, f.now), "draft");
  }

  if (f.state === "draft" && f.partOf) return line(stateBadge("draft", { partOf: f.partOf }), partOfSentence(f.partOf));

  // A routed review: verdicts are counted until the router acts. A send-back is a state only once someone is
  // expected to revise (the round is decided: changesWaiting false).
  const r = f.review;
  const routedOpen = r && (f.state === "in_review" || (f.state === "changes_requested" && f.changesWaiting));
  if (r && routedOpen && r.total > 0) {
    const label = verdictsInLabel(r.given, r.total);
    const counting = (l: string, sentence: string): StateLine => ({ ...line(l, sentence), countsVerdicts: true });
    if (r.given < r.total) {
      const changes = r.changesBy?.length ? `${namesText(r.changesBy)} asked for changes. ` : "";
      const owed = r.owed?.length ? `Waiting for ${namesText(r.owed)}. ` : "";
      return counting(label, `${changes}${owed}${nothingStartsText(r.total)}`);
    }
    // Every verdict in with a change request among them (#721 R7-2): the header names it, never "all verdicts in",
    // which hid the request. Still in review (the lead), so counts and badges treat it as before.
    const full = r.changesBy?.length ? changesInLabel(r.changesBy) : label;
    if (f.nextAgent) return counting(full, nextAgentText(f.nextAgent, f.now));
    if (full !== label) return counting(full, r.settling ? routerStartsSoonText() : routerDecidingNowText());
    // The router deciding: the same words as Work, Your features and list_work (#721 E5, routerDecidingNowText).
    return counting(label, r.settling ? routerStartsSoonText() : routerDecidingNowText());
  }

  const label = stateBadge(f.state, {
    declinedBy: f.declinedBy ?? null,
    acceptedByAgent: f.acceptedByAgent ?? null,
    changesWaiting: f.changesWaiting === true,
  });
  const replaced = f.state === "replaced" && f.replacedByTitle ? `${label} by ${f.replacedByTitle}` : label;
  // Sent back, but its router moved on to the next stage (#721 R7-8): nobody revises it, so never "Working".
  if (f.state === "changes_requested" && (f.nextAgent || f.decision?.startsWith(MOVED_ON_LEAD)))
    return line(CHANGES_MOVED_ON_TEXT, f.nextAgent ? nextAgentText(f.nextAgent, f.now) : (f.decision ?? null));
  // Closed by its reviewers while the router's next-stage agent works: say that, else what was decided, else next.
  const now = f.nextAgent ? nextAgentText(f.nextAgent, f.now) : null;
  return line(replaced, now ?? f.decision ?? (sup === "closed" || sup === "archived" ? null : next));
}

/**
 * The state as MCP gives it in structure (#721 change 7 item 1): the label, super state and outcome, and where a
 * carried stage went. The structured label never holds text a person or agent wrote beyond names the tools already
 * give as names: no loop label (that stays in reviewText/titlesText, as before), no title (a draft's "Part of …"
 * names the document generically; a carried stage names its stage, else "Carried forward").
 */
export interface StateBlock {
  label: string;
  super: SuperState;
  outcome: StateLine["outcome"];
  /** A carried stage: the document it continues in, its set and that set's stage label (ids and a stage only). */
  carriedInto?: { documentId: string; setId: string | null; stageLabel: string | null };
}

/** What a draft is part of, in structure: never its title. */
export const PART_OF_REVIEW_TEXT = "the document in review";

export function stateBlock(
  f: StateFacts,
  carried?: { documentId: string; setId: string | null; stageLabel: string | null } | null,
): StateBlock {
  const line = documentStateLine({
    ...f,
    label: null,
    // The agent that closed a gate is named in reviewText, not here (its level and tier are acceptedByAgent's).
    acceptedByAgent: null,
    partOf: f.partOf ? PART_OF_REVIEW_TEXT : null,
    replacedByTitle: null,
    carriedInto: f.carried ? (carried?.stageLabel ?? null) : null,
  });
  return {
    label: line.label,
    super: line.super,
    outcome: line.outcome,
    ...(f.carried && carried ? { carriedInto: carried } : {}),
  };
}

/** A router decision that went on to another stage begins so (decisionText's moved_on). */
export const MOVED_ON_LEAD = "Moved on: ";
/** A sent-back document whose router moved on instead of asking for a revision (#721 R7-8). */
export const CHANGES_MOVED_ON_TEXT = "Changes requested · moved on";

/**
 * What a router run decided (#721 change 7 item 6), from what the run did, never from its text: the agents it
 * started and what they wrote (this document or its set: sent back; another set: moved on), or who it waited for.
 */
export type RouterDecision =
  /** `written`: the agent it started has finished writing the next stage (past tense from then on, #721 R15 1.1). */
  | { kind: "moved_on"; agent: string; stage: string | null; written?: boolean }
  | { kind: "sent_back"; agent: string }
  /** It started an agent that has written nothing yet, and not the one that writes this stage: only what it did. */
  | { kind: "started"; agent: string }
  | { kind: "waiting"; who: readonly string[] }
  /** Its run is still going and has started nothing yet (#721 E5): never "started nothing" before the run ends. */
  | { kind: "deciding" }
  /**
   * Nothing started. `end`: why nothing will (#721 R15 1.1, 1.2): this was the loop's last stage, or a person stopped
   * the work (never "the router decided" then).
   */
  | { kind: "nothing"; end?: DecisionEnd };
/** How a router run that started nothing ended its work (decisionEnd): a person's stop or Mark done, or the last stage. */
export type DecisionEnd =
  { kind: "last" } | { kind: "stopped"; by: string | null } | { kind: "completed"; by: string | null };

/**
 * The one rule for the end a run that started nothing reads (#721 R15 SC1), for the Routing log (review.ts) and Work
 * rows (router-decisions.ts) alike: a person's stop, then a person's Mark done, then the loop's declared last stage.
 * `by` is the person's display name (null when unknown).
 */
export function decisionEnd(i: {
  workState: string | null | undefined;
  by: string | null;
  loopStages: readonly string[];
  stage: string | null;
}): DecisionEnd | undefined {
  if (i.workState === "stopped") return { kind: "stopped", by: i.by };
  if (i.workState === "completed") return { kind: "completed", by: i.by };
  if (i.loopStages.length > 0 && nextLoopStage(i.loopStages, i.stage) === null) return { kind: "last" };
  return undefined;
}

/**
 * The decision in one line, outcome first and about the work and its people, never the agents (#721 D8: agent names
 * only in the Routing details, decisionDetailText): "Moved on: the Critique is being written.", "Sent back: a new
 * version is being written.", "Waiting for Sam and Priya.", "Last stage: the project is done. Nothing else will ask
 * you.", "Stopped by Frank Owner.". The tense follows what has happened (#721 R15 1.1): "is written" once it is.
 */
export function decisionText(_router: string, d: RouterDecision): string {
  switch (d.kind) {
    case "moved_on": {
      const what = d.stage ? `the ${d.stage}` : "the next stage";
      return `${MOVED_ON_LEAD}${what} ${d.written ? "is written" : "is being written"}.`;
    }
    case "sent_back":
      return "Sent back: a new version is being written.";
    case "waiting":
      return `Waiting for ${namesText(d.who)}.`;
    case "nothing":
      if (d.end?.kind === "last") return LAST_STAGE_TEXT;
      if (d.end?.kind === "stopped") return d.end.by ? `Stopped by ${d.end.by}.` : "Stopped.";
      if (d.end?.kind === "completed") return d.end.by ? `Marked done by ${d.end.by}.` : "Marked done.";
      // Said as an outcome (#721 R7-1): nothing comes after this stage. The project's own surfaces then read Done.
      return "Nothing started after this.";
    case "started":
      return SENT_TO_TEAM_TEXT;
    case "deciding":
      return routerDecidingNowText();
  }
}

/** The last stage of a project's loop, once it is done: no next stage, and nothing will ask anyone (#721 R15 1.2). */
export const LAST_STAGE_TEXT = "Last stage: the project is done. Nothing else will ask you.";
/** A hand-off that started work (#721 D8; no noun for who, #721 R16 review-2 ruling). */
export const SENT_TO_TEAM_TEXT = "Sent on.";

/** The Routing details' heading: which router the document's review actions go to (#721 D8, details only). */
export const routedToDetailText = (router: string): string => `Routed to ${router}`;

/** The agents behind a decision, for the Routing details only (#721 D8): "feature-router started loop-critic.". */
export function decisionDetailText(router: string, d: RouterDecision): string {
  switch (d.kind) {
    case "moved_on":
    case "sent_back":
    case "started":
      return `${router} started ${d.agent}.`;
    case "waiting":
      return d.who.length ? `${router} waited for ${namesText(d.who)}.` : `${router} is waiting.`;
    case "deciding":
      return `${router} is deciding.`;
    case "nothing":
      return `${router} started no agent.`;
  }
}

/**
 * While a router's run is going and has started nothing yet (#721 E5): one wording on the document, Work and Projects,
 * the strip and the panel alike. "Nothing started after this." only once that run has ended.
 */
export const routerDecidingNowText = (): string => "Choosing what starts next…";

/**
 * The document page's working strip (web crumbs.ts workingBarText): the router about to start (its settle minute) or
 * deciding, the agent it started writing the next stage, or the set's own agent at work. One wording with Work, the
 * Review panel and the state line (#721 R7-4, R15 1.7); times as ISO strings or dates.
 */
export function workingStripText(
  mark: {
    agentName: string;
    startedAt: string | Date;
    status: "starting" | "working" | "failed";
    stage?: { kind: "deciding" | "next" | "revising"; agentName: string; startedAt: string | Date } | null;
    settling?: true;
  },
  now: number = Date.now(),
): string {
  if (mark.status === "failed") return "the last run failed";
  if (mark.stage?.kind === "deciding")
    return mark.settling ? routerStartsSoonText().replace(/\.$/u, "") : routerDecidingNowText();
  if (mark.stage?.kind === "next")
    return nextAgentText({ stage: null, startedAt: new Date(mark.stage.startedAt) }, new Date(now)).replace(/\.$/u, "");
  if (mark.status === "starting") return "Starting";
  const elapsed = Math.floor((now - new Date(mark.startedAt).getTime()) / 60_000);
  const minutes = Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
  return `Being written · started ${minutes} min ago`;
}

/**
 * What one router run decided (#721 change 7 item 6), from what it did, for the document's Routing log and the Work
 * row alike (router-decision.ts): the agents it started (newest first) and what the newest wrote.
 */
export function routerDecisionOf(input: {
  /** The run is still going (pending or running). */
  running: boolean;
  /**
   * Its work was stopped or marked done (#721 R6-2): nothing more starts from it, so a run still ending is never
   * "deciding" (it reads as the run's outcome would).
   */
  ended?: boolean;
  /** The newest agent it started, if any: its name, whether it writes this stage, and what it wrote. */
  started: {
    agent: string;
    writesThis: boolean;
    wroteHere: boolean;
    wroteStage: string | null | undefined;
    /** Its run has ended: what it moved on to is written, said in the past tense (#721 R15 1.1, 1.7). */
    finished?: boolean;
  } | null;
  /** Reviewers the action that ran it was still waiting for. */
  waitingFor: readonly string[];
}): RouterDecision {
  const k = input.started;
  if (!k) {
    if (input.running && !input.ended) return { kind: "deciding" };
    return input.waitingFor.length ? { kind: "waiting", who: input.waitingFor } : { kind: "nothing" };
  }
  if (k.wroteHere) return { kind: "sent_back", agent: k.agent };
  if (k.wroteStage !== undefined)
    return { kind: "moved_on", agent: k.agent, stage: k.wroteStage, ...(k.finished ? { written: true } : {}) };
  // Nothing written yet: the agent that writes this stage revises it; any other agent is only named as started.
  return k.writesThis ? { kind: "sent_back", agent: k.agent } : { kind: "started", agent: k.agent };
}

/**
 * The stage after `stage` in the router's declared loop. A document outside any stage (a brief) goes on to the stage
 * after "Brief" when the loop declares it, else the first: never "Usually next: Brief" on the brief itself (#721 R7-6).
 */
export function nextLoopStage(loopStages: readonly string[], stage: string | null): string | null {
  if (stage === null) {
    const brief = loopStages.findIndex((s) => s.toLowerCase() === BRIEF_STAGE_LABEL.toLowerCase());
    return brief >= 0 ? (loopStages[brief + 1] ?? null) : (loopStages[0] ?? null);
  }
  const at = loopStages.findIndex((s) => s.toLowerCase() === stage.toLowerCase());
  return at >= 0 ? (loopStages[at + 1] ?? null) : null;
}

function outcomeOf(f: StateFacts): StateLine["outcome"] {
  if (f.state === "replaced" && f.carried) return "carried";
  return outcome(f.state);
}

/**
 * Late verdict notes (#721 change 2): a note a reviewer of an input added to their verdict after this document was
 * started from it (late-notes.ts). The words are shared by the page, MCP and the core.
 */
export const verdictWord = (verdict: "approved" | "changes_requested"): string =>
  verdict === "approved" ? "Approved" : "Requested changes";

/** A late note's entry under Comments on inputs, before the note itself. */
export const lateNoteEntryText = (reviewer: string, verdict: "approved" | "changes_requested"): string =>
  `${reviewer} added a note to their verdict (${verdictWord(verdict)}) after this was written:`;

/** The first line of the thread a late note becomes on this document when it is sent (then the note, then Original). */
export const lateNoteBodyHead = (reviewer: string, inputTitle: string): string =>
  `${reviewer}'s note on their verdict on ${JSON.stringify(inputTitle)}, added after this was written:`;

/**
 * The notice every reader of a document with a late note sees at the top (names only), until a version written after
 * the note was sent in exists: so the document's own "no note" is never left standing unexplained.
 */
export const lateNoteNoticeText = (reviewer: string): string =>
  `${reviewer} added a note to their verdict after this was written. It isn't reflected below.`;

/**
 * A late verdict change (#721 recovery 2): a reviewer of an input changed their verdict (approve ⇄ request changes)
 * after the document written from it was started. A late item like a late note (late-notes.ts), in the same places.
 */
export const verdictChangeWords = (to: "approved" | "changes_requested"): string =>
  to === "approved" ? "approve" : "request changes";
/**
 * The one verdict-change clause (#721 hold and rerun): "<Reviewer> changed their verdict[ on <input>] to <words>".
 * Recovery #2's late item and the hold sentence both say it through this function.
 */
export const verdictChangedClause = (
  reviewer: string,
  to: "approved" | "changes_requested",
  input: string | null = null,
): string => `${reviewer} changed their verdict${input !== null ? ` on ${input}` : ""} to ${verdictChangeWords(to)}`;
/** Its entry under Comments on inputs (then its note, if they gave one). */
export const lateVerdictEntryText = (reviewer: string, to: "approved" | "changes_requested", note: boolean): string =>
  `${verdictChangedClause(reviewer, to)} after this was written${note ? ":" : "."}`;
/** The top notice every reader sees, as for a late note. */
export const lateVerdictNoticeText = (reviewer: string, to: "approved" | "changes_requested"): string =>
  `${verdictChangedClause(reviewer, to)} after this was written. It isn't reflected below.`;
/** The first line of the thread it becomes when sent on (then the note, if any, then Original). */
export const lateVerdictBodyHead = (
  reviewer: string,
  inputTitle: string,
  to: "approved" | "changes_requested",
): string => `${verdictChangedClause(reviewer, to, JSON.stringify(inputTitle))} after this was written.`;
/** Waiting for me's ask, to the owners of the input and of the document written from it. */
export const lateVerdictAskText = (reviewer: string, to: "approved" | "changes_requested", next: string): string =>
  `${verdictChangedClause(reviewer, to)} after ${next} was started`;
/**
 * Beside a reviewer whose verdict changed after the document written from this one was started. Once that change put
 * the next document on hold (#721 E7), the one stable after-change line names the hold instead.
 */
export const verdictChangedAfterText = (late: {
  title: string | null;
  router: string | null;
  heldFor?: string | null;
}): string =>
  late.title !== null && late.heldFor
    ? verdictChangeHeldText(late.title, late.heldFor)
    : late.title !== null
      ? `changed after ${late.title} was started: it does not see the change`
      : `changed after ${late.router ?? "the router"} started: its run does not see the change`;
/** A request for changes in time (#721 R8-5): what happens, in one true line. */
export const sentBackText = (author: string): string => `Sent back: ${author} is asked for a new version.`;
/** After a verdict change put the next document on hold (#721 E7): stable, the same on every reload. */
export const verdictChangeHeldText = (next: string, owner: string): string =>
  `Too late for the run already started. ${next} is on hold for ${owner}, who will see your change.`;
/** Before a reviewer changes a verdict whose router already started (the same rule as the late-note warning). */
export const verdictChangeLateText = (next: WrittenFrom | null = null, toChanges = false): string =>
  next
    ? `Changing your verdict now is too late for ${next.title} as it's written: the change is recorded, and ${next.owner} is asked to send it on.${toChanges ? ` ${holdWarningText(next.title, next.owner)}` : ""}`
    : `Changing your verdict now is too late for the next step: the change is recorded, and the next stage's owner is asked to send it on.`;
/** Send on and Open, on Waiting for me's late-verdict ask. */
export const SEND_ON_TEXT = "Send on";

/** The notice's link to the note (under Comments on inputs, or the thread it was sent in as). */
export const LATE_NOTE_READ = "Read it →";

/**
 * Hold and rerun (#721): a document in review whose input changed after it was written (a new version of the input,
 * or a reviewer of it changing their verdict to request changes) is on hold. Its reviewers are not asked; its owner
 * decides: rewrite it with its agent, or send it to review as is (hold.ts). Every word of it is here.
 */
export const ON_HOLD_LABEL = "On hold · input changed";
/** The label while its agent rewrites it (a send while on hold is the rewrite). */
export const rewritingLabel = (): string => "Being rewritten";

/** What the state line knows of a hold: titles and names as the surface may show them (null: not shown). */
export interface HoldFacts {
  /** Inputs with a new version since this was written: from → to. */
  inputs: readonly { title: string | null; from: number; to: number; inReview: boolean }[];
  /** Reviewers of an input who changed their verdict to request changes after this was written. */
  verdicts: readonly { reviewer: string | null; input: string | null }[];
  /** Its agent rewriting it now. */
  rewriting?: { name: string; startedAt: Date } | null;
  /** The last rewrite's agent, when that run ended without a new version. */
  stoppedWithout?: string | null;
}

const AN_INPUT = "an input";
const joinClauses = (parts: readonly string[]): string =>
  parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
const capital = (t: string): string => (t ? t[0].toUpperCase() + t.slice(1) : t);

/** The inputs a hold names, in order: each changed input once (a verdict-only input after the versioned ones). */
function holdInputNames(h: HoldFacts): (string | null)[] {
  const out: (string | null)[] = [];
  for (const i of h.inputs) out.push(i.title);
  for (const v of h.verdicts)
    if (!h.inputs.some((i) => i.title === v.input) && !out.includes(v.input)) out.push(v.input);
  return out;
}

/** Why it is on hold, with "after this was written": one sentence that joins every cause. */
export function holdCauseText(h: HoldFacts): string {
  const names = holdInputNames(h);
  if (names.length >= 3) return `${names.length} inputs changed after this was written`;
  const clauses: string[] = [];
  const versionOnly = h.inputs.length === 1 && h.verdicts.length === 0;
  for (const i of h.inputs) {
    const t = i.title ?? AN_INPUT;
    if (versionOnly) return `${t} changed after this was written (v${i.from} → v${i.to})`;
    clauses.push(`${t} changed (v${i.from} → v${i.to})`);
  }
  for (const v of h.verdicts) {
    const said = h.inputs.some((i) => i.title !== null && i.title === v.input);
    const who = v.reviewer ?? "a reviewer";
    clauses.push(verdictChangedClause(who, "changes_requested", said ? "it" : (v.input ?? AN_INPUT)));
  }
  return `${joinClauses(clauses)} after this was written`;
}

/** "Directions overview v3 is still in review." for each changed input whose new version is not decided yet. */
const stillInReviewText = (h: HoldFacts): string =>
  h.inputs
    .filter((i) => i.inReview && i.title !== null)
    .map((i) => ` ${i.title} v${i.to} is still in review.`)
    .join("");
/** After a rewrite that ended with no new version. */
export const stoppedWithoutText = (): string => "The rewrite stopped without a new version.";

/** The hold's sentence at the top of the document, for every reader (and get_document's State line). */
export function holdSentence(h: HoldFacts): string {
  return `On hold: ${holdCauseText(h)}.${stillInReviewText(h)}${h.stoppedWithout ? ` ${stoppedWithoutText()}` : ""}`;
}
/** While its agent rewrites it. */
export const rewritingText = (h: HoldFacts & { rewriting: { name: string; startedAt: Date } }, now?: Date): string => {
  const names = holdInputNames(h);
  const one = h.inputs.length === 1 && names.length === 1 ? h.inputs[0] : null;
  const from = one?.title
    ? `${one.title} v${one.to}`
    : names.length === 1 && names[0]
      ? names[0]
      : "its changed inputs";
  return `Being rewritten from ${from} · ${startedAgoText(h.rewriting.startedAt, now)}.`;
};

/** Waiting for me's ask to the owner: "<name> is on hold: <input> changed. Rewrite it, or send it to review as is?" */
export function heldAskText(name: string, h: HoldFacts): string {
  const names = holdInputNames(h);
  const what = names.length === 1 ? `${names[0] ?? capital(AN_INPUT)} changed` : `${names.length} inputs changed`;
  return `${name} is on hold: ${what}. Rewrite it, or send it to review as is?${stillInReviewText(h)}${h.stoppedWithout ? ` ${stoppedWithoutText()}` : ""}`;
}
/**
 * The owner's Force approve on a held document (#721 hold ruling: a deliberate override), in its confirm:
 * "This is on hold because Directions overview changed. Approving now hands the old version on."
 */
export function forceOnHoldText(h: HoldFacts): string {
  const names = holdInputNames(h);
  const what = names.length === 1 ? `${names[0] ?? AN_INPUT} changed` : `${names.length} inputs changed`;
  return `This is on hold because ${what}. Approving now hands the old version on.`;
}
/**
 * A held document's "waiting on" line on Work rows, the feature card and Projects (#721 E6): the hold's label and its
 * owner, never "Waiting for reviewers" (they are not asked) nor "Nothing for you to do" beside the owner's own item.
 */
export const heldWaitingText = (owner: string): string =>
  `${ON_HOLD_LABEL} · ${owner === YOU ? "waiting for you" : `waiting for ${owner}`}`;
/** The owner's two actions. */
export const rewriteWithText = (): string => "Rewrite it";
export const REVIEW_AS_IS_TEXT = "Review as is";
export const REWRITE_CONFIRM_TEXT = "Rewrite";
/**
 * In place of Rewrite when no agent can rewrite it (none, or not one the viewer may send to). A design's agent cannot
 * rewrite it (#721 S-17): said as such, never "No agent".
 */
export const noRewriteText = (owner: string, isOwner: boolean, design = false): string =>
  design
    ? `Its agent can't rewrite a design. ${isOwner ? "Edit it yourself, or send it to review as is." : `Ask ${owner} to edit it, or edit it yourself.`}`
    : isOwner
      ? "No agent can rewrite it. Edit it yourself, or send it to review as is."
      : `Ask ${owner} to rewrite it, or edit it yourself.`;
/**
 * The rewrite's confirm: "A new version of the Critique is written from Directions overview v3. It counts against
 * the Loop budget group." `stage`: `name` is a stage label ("the Critique"), else a title. The budget is the agent's
 * budget group when it has one, else "its budget". Names no agent (#721 R16 review-2 I6').
 */
export function rewriteConfirmText(a: {
  name: string;
  stage?: boolean;
  budgetGroup?: string | null;
  h: HoldFacts;
  version: number;
}): string {
  const names = holdInputNames(a.h);
  const one = a.h.inputs.length === 1 && names.length === 1 ? a.h.inputs[0] : null;
  const from = one?.title
    ? `${one.title} v${one.to}`
    : names.length === 1 && names[0]
      ? names[0]
      : "its changed inputs";
  const budget = a.budgetGroup ? `the ${a.budgetGroup} budget group` : "its budget";
  return `A new version of ${a.stage ? `the ${a.name}` : a.name} is written from ${from}. It counts against ${budget}. Verdicts on v${a.version} stay, marked "older version".`;
}
/** Review as is's confirm. */
export const reviewAsIsConfirmText = (version: number): string =>
  `Reviewers are asked again about v${version} as it is. Verdicts already given still count.`;
/** A reviewer's line in place of the verdict buttons. */
export const reviewerHoldText = (owner: string): string =>
  `On hold until ${owner} rewrites it or sends it to review as is. Nothing for you to do yet.`;
/** Before a reviewer of an input changes an approval: the document written from it will be held. */
export const holdWarningText = (title: string, owner: string): string => `${title} will be put on hold for ${owner}.`;
/** The input's routing line when its router's start was skipped because a document written from it is on hold. */
export const routerHeldText = (title: string): string => `${title} is on hold; its owner decides.`;
/** History. The bare words, for an event read without its details (an older payload). */
export const REVIEW_AS_IS_EVENT_TEXT = "sent it to review as is";
export const REWRITE_EVENT_TEXT = "asked its agent to rewrite it";
/**
 * History, after the person's name (critique §3, verbatim): "sent it to review as is (Directions overview v3)." with
 * the inputs it was sent on as against, each at its version then (only inputs the reader can read).
 */
export const reviewAsIsEventText = (inputs: readonly { title: string; version: number }[]): string =>
  `${REVIEW_AS_IS_EVENT_TEXT}${inputs.length ? ` (${inputs.map((i) => `${i.title} v${i.version}`).join(", ")})` : ""}.`;
/** History, after the person's name: "asked loop-critic to rewrite it." */
export const rewriteEventText = (agent: string | null): string => `asked ${agent ?? "its agent"} to rewrite it.`;
/** The refusal of a verdict (review_document) while it is on hold. */
export const DOCUMENT_ON_HOLD_TEXT =
  "This document is on hold because an input changed after it was written. Its owner decides: rewrite or review as is.";
/** The thread a rewrite sends to the agent: fixed words, titles and links (the brought-in verdict notes follow as their own threads). */
export function rewriteThreadBody(h: {
  inputs: readonly { id: string; title: string; from: number; to: number }[];
  verdicts: readonly { reviewer: string; inputId: string; input: string }[];
}): string {
  const lines = ["Rewrite this document from its inputs as they are now, and publish a new version of it."];
  for (const i of h.inputs)
    lines.push(`${JSON.stringify(i.title)} changed after this was written (v${i.from} → v${i.to}): /d/${i.id}`);
  for (const v of h.verdicts)
    lines.push(
      `${verdictChangedClause(v.reviewer, "changes_requested", JSON.stringify(v.input))} after this was written: /d/${v.inputId}`,
    );
  return lines.join("\n");
}

/**
 * A routing log entry whose verdict waited out its minute but a later action on the document (a newer verdict, a
 * reject, a new version) took its place before the router started (#721 E8): the entry stays, with this final line.
 */
export const ROUTING_SUPERSEDED = "Not started: a later action on this document took its place.";

/** The later action, in words, by its review event kind (#721 R15 3.8, P6): what took a waiting verdict's place. */
const LATER_ACTION: Partial<Record<string, string>> = {
  approved: "approval",
  changes_requested: "request for changes",
  reviewers_changed: "change of reviewers",
  rejected: "reject",
  force_approved: "force approval",
  archived: "archive",
  reopened: "reopen",
  stopped: "stop",
  completed: "Mark done",
  parked: "park",
};
/**
 * Which later action took a waiting verdict's place, said by who did it when known: "Not started: Lee's request for
 * changes took its place.", "Not started: a new version took its place.". Without one, ROUTING_SUPERSEDED.
 */
export function supersededText(by: { kind: string; actor: string | null } | null): string {
  if (!by) return ROUTING_SUPERSEDED;
  if (by.kind === "revised" || by.kind === "updated") return "Not started: a new version took its place.";
  const what = LATER_ACTION[by.kind];
  if (!what) return ROUTING_SUPERSEDED;
  return by.actor
    ? `Not started: ${by.actor}'s ${what} took its place.`
    : `Not started: a later ${what} took its place.`;
}

/**
 * A job's refusal outcome in plain words, one wording for the page's Routing log and MCP (#721 R15 SC6: moved from the
 * web). `router_gone`: its settle minute ended but the router was no longer there to start.
 */
export const ROUTING_REFUSAL_TEXT: Readonly<Record<string, string>> = {
  review_route_limit: "Stopped: this decision started the most agents its router allows.",
  review_router_invalid: "Not routed: the router is no longer a router.",
  run_refused: "Not routed: the router's run was refused (budget).",
  run_failed: "Not routed: the router's run failed to start.",
  route_failed: "Not routed: something went wrong starting the router.",
  taken_back: "Not routed: its owner took it back before the router started anything.",
  router_gone: "Not routed: there was no router to start when its minute was up.",
  superseded: ROUTING_SUPERSEDED,
};

/**
 * The one "newest decision" of a document's routing (#721 R16 review-2 I1'), read by the Approved card, the state line
 * and MCP's Routing line. Jobs newest first. A superseded entry belongs to the Routing log only, never here; the newest
 * other job says what it decided, or its refusal in the page's words; while it has not decided (being claimed, or its
 * router is starting) there is no decision, never an older job's.
 */
export function newestDecisionOf(jobs: readonly { outcome: string | null; decision: string | null }[]): string | null {
  const newest = jobs.find((j) => j.outcome !== "superseded");
  if (!newest) return null;
  return newest.decision ?? (newest.outcome ? (ROUTING_REFUSAL_TEXT[newest.outcome] ?? null) : null);
}

// ---------------------------------------------------------------------------------------------------------------------
// The document page and its review panel (#721 fix round, builder 1): findable or explained in place. One wording for
// the page and, where it applies, MCP (review_document, get_document).
// ---------------------------------------------------------------------------------------------------------------------

/** The page header's and the review panel's link to the matching help article (#721 D1). */
export const HELP_LINK_TEXT = "Help";
/** Its accessible name, which says where it goes. */
export const helpLinkLabel = (topic: string): string => `Help: ${topic}`;

/**
 * After the viewer's verdict (#721 D2): how long it can still change, true to the rule. Before the router's run (or,
 * without a router, the owner) starts the next stage it changes in place; after that a change is still recorded but
 * comes late (verdictChangeLateText says so beside the buttons); a force approval is final.
 */
export const verdictChangeUntilText = (routed: boolean): string =>
  routed
    ? "You can change this until the next stage starts."
    : "You can change this until its owner starts the next stage.";
export const VERDICT_FINAL_TEXT = "It can no longer change: the document was force-approved.";
/** Outside a loop (no router, no set) there is no next stage to wait for (#721 D2). */
export const VERDICT_CHANGE_ANY_TIME_TEXT = "You can change this: give the other verdict on this version.";
export function verdictChangeText(i: {
  router: string | null;
  /** The verdict's router already started (or queued it): a change now is a late one. */
  started: boolean;
  forced: boolean;
  /** In a set (a loop's stage): false for a document on its own, which has no next stage. */
  inLoop?: boolean;
  /** The loop's last stage (#721 R15 1.2): no next stage to change it until. */
  lastStage?: boolean;
}): string | null {
  if (i.forced) return VERDICT_FINAL_TEXT;
  if (i.started) return null;
  // The last stage has no next stage: its verdicts change only in the minute before its router starts (#721 R15 SC7).
  if (i.lastStage) return "You can change this for about a minute.";
  if (!i.router && i.inLoop === false) return VERDICT_CHANGE_ANY_TIME_TEXT;
  return verdictChangeUntilText(i.router !== null);
}

/** The viewer's own verdict change on the current version (#721 R6-5), as the server read it (review.ts myChange). */
export interface VerdictChangeFacts {
  /** The verdict it was changed to. */
  to: "approved" | "changes_requested";
  /** Given after the run that reads this version had started (the reviewer row's "changed after …"). */
  late: boolean;
  /** A late change to request changes already put the document written from this one on hold: for whom. */
  heldFor: string | null;
}
/**
 * The one-sentence answer to a verdict change (#721 R6-5): in time (nothing had started from this version, so the
 * next stage won't start on the earlier verdict), or too late, with what goes on hold and for whom. The review panel
 * and review_document / get_document say it under the verdict, in place of "starts in about a minute" and "You can
 * change this until…" once late. Null for a document on its own, where a change is never late.
 */
export function verdictChangeAnswerText(i: {
  change: VerdictChangeFacts;
  version: number;
  router: string | null;
  next: WrittenFrom | null;
  inLoop?: boolean;
  /** The document's agent, as the viewer may read its name (null: "the author"). */
  author?: string | null;
  /** A draft option of its set: the loop may still carry it, so it is never said to be sent back. */
  option?: boolean;
}): string | null {
  const { change, version: v, next } = i;
  if (!change.late) {
    if (!i.router && i.inLoop === false) return null;
    // In time, a request for changes always sends it back (#721 R8-5): never carried into the next stage.
    if (change.to === "changes_requested" && i.router && !i.option) return sentBackText(i.author ?? "the author");
    return `In time: nothing had started from v${v} yet, so the next stage won't start on your earlier verdict.`;
  }
  if (next && change.to === "changes_requested" && change.heldFor)
    return verdictChangeHeldText(next.title, change.heldFor);
  const lead = "Too late for the run already started";
  if (!next)
    return `${lead}: ${i.router ?? "the router"} had already started from v${v}. The change is recorded, and the next stage's owner is asked to send it on.`;
  const started = `${lead}: ${next.title} was started from v${v} without your change.`;
  if (next.notFromThis) return `${started} ${notFromThisText(next, change.to === "changes_requested")}`;
  return change.to === "changes_requested"
    ? `${started} Once it's in review it goes on hold for ${next.owner}, who will see your change.`
    : `${started} ${next.owner} can send it on from ${next.title}.`;
}

/**
 * The next stage written from a version of this document other than the one a reviewer is asked about (#721 R6-3):
 * its title (null before it exists, or when the viewer cannot read it), its agent, its owner, the version it uses and
 * where it stands: being written, on hold, being rewritten, or written.
 */
export interface StageFromFacts {
  title: string | null;
  agent: string | null;
  owner: string | null;
  from: number;
  status: "writing" | "held" | "rewriting" | "written";
}
/**
 * To a reviewer asked about v`current` while the next stage is written from another version (#721 R6-3): which
 * version it uses, that it does not wait for this review, and what a verdict on v`current` changes. The review panel
 * and review_document / get_document say it.
 */
export function stageFromText(f: StageFromFacts, current: number): string {
  const stage = f.title ?? "the next stage";
  const owner = f.owner ?? "its owner";
  if (f.status === "writing")
    return `${capital(stage)} is being written from v${f.from}, not this v${current}: it does not wait for your review. Once it's in review it goes on hold for ${owner}, who decides whether it is rewritten from v${current}.`;
  if (f.status === "held")
    return `${stage} was written from v${f.from}, not this v${current}: it does not wait for your review. It is on hold for ${owner}, who decides whether it is rewritten from v${current}; until then an approval here starts nothing new.`;
  if (f.status === "rewriting")
    return `${stage} is being rewritten from this v${current} now: it does not wait for your review. If you request changes and a newer version follows, ${stage} goes on hold again for ${owner}.`;
  return `${stage} was written from this v${current} without waiting for your review. If you request changes and a newer version follows, ${stage} goes on hold for ${owner}.`;
}

/** The owner actions' one-line explanations (#721 D3): who is asked, what starts or stops. */
export const forceExplainText = (routed: boolean): string =>
  `Approves the current version now, over the reviewers who have not approved; needs a note. No one else is asked.${
    routed ? ` ${NEXT_IS_CHOSEN_TEXT}` : ""
  }`;
export const EDIT_REVIEWERS_EXPLAIN_TEXT =
  "Changes who is asked. People you add are asked for a verdict on the current version; people you remove are not asked any more.";
export const MARK_REPLACED_EXPLAIN_TEXT =
  "Closes it as replaced by a newer document: its reviewers are not asked any more and it becomes a read-only record.";

/** "Based on: <brief>" beside the title of every document whose chain starts at a brief (#721 E2). */
export const BASED_ON_LEAD = "Based on: ";
/**
 * A document's next stage in the status row (#721 R7-9), in its tense (#721 R16 D-R16-7): the link is only there once
 * that stage has started, so "Moved on to <title> →", linked. After the end, workEndStatusText instead.
 */
export const NEXT_STAGE_LEAD = "Moved on to ";
export const NEXT_STAGE_TAIL = " →";
/** The status row once the work has ended (#721 R16 D-R16-7): its end, in the past tense, never a next stage. */
export const workEndStatusText = (end: "done" | "stopped" | "ended"): string =>
  `${end === "done" ? "Done" : end === "stopped" ? "Stopped" : "Ended"}: nothing more starts from it.`;
export const basedOnText = (title: string): string => `${BASED_ON_LEAD}${title}`;

/** A newer version than the one the viewer last saw (#721 D4): "v3 is new: show what changed". */
export const newVersionLead = (version: number): string => `v${version} is new: `;
export const SHOW_WHAT_CHANGED_TEXT = "show what changed";

/**
 * A document back on the viewer's list because it was reopened (#721 E5): who reopened it, and where their verdict is.
 * "Reopened by Dana Owner. Your approval is on v1."
 */
export const reopenedByText = (
  name: string,
  mine: { verdict: "approved" | "changes_requested"; version: number } | null,
): string =>
  `Reopened by ${name}.${
    mine ? ` Your ${mine.verdict === "approved" ? "approval" : "request for changes"} is on v${mine.version}.` : ""
  }`;
/** The viewer's earlier verdict as a pointer, instead of a bare "No verdict yet" (#721 E5): "You approved v1". */
export const earlierVerdictText = (
  verdict: "approved" | "changes_requested",
  version: number,
  title: string | null = null,
): string =>
  `You ${verdict === "approved" ? "approved" : "requested changes on"} v${version}${title ? ` of ${title}` : ""}`;

/**
 * Under "Stop the work…" on a finished brief (#721 D3): what it stops, and that nothing starts again by itself.
 * (Parking work on a Work row only sets it aside; this stops runs.)
 */
export const stopTheWorkExplainText = (): string =>
  "Stops the runs started from this brief that are still going and that you may stop. Nothing starts again by itself; the brief stays finished.";

/**
 * The Mark done dialog when a next stage this set's router started is still being written (#721 I5): marking the set
 * done does not stop that writer.
 */
export const nextStageStillWritingText = (): string =>
  "The next stage is still being written. Marking this done does not stop it: it keeps being written there.";
