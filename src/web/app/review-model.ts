/** Review wording for the page (spec "Page"): pure, so it is unit-tested without a DOM. */
import {
  namesText,
  REVIEW_AS_IS_EVENT_TEXT,
  REWRITE_EVENT_TEXT,
  changeWindowText,
  type StateTone,
  nextStageExpected,
} from "../../core/work/state.js";
import { NO_VERDICT_ENDED_TEXT } from "../../core/documents/reviewer-chip.js";
import { optionFamily, optionGroup } from "../../core/documents/option-family.js";
import type { SetKind } from "../../core/documents/choose-candidates.js";

export {
  chooseCandidates,
  OPEN_FOR_CHOICE,
  type ChooseCandidate,
  type SetKind,
} from "../../core/documents/choose-candidates.js";
import {
  CARRIED_BANNER_LEAD,
  docStateWords,
  labelledText,
  isLocked,
  isReviewState,
  NOT_CHOSEN_TEXT,
  offersFinish,
  reviewersApprovedText,
  stateBadge,
  replacedByText,
  stateText,
  superState,
} from "../../core/documents/review-state.js";
import type { GateEvidencePayload, ReviewEventPayload, ReviewPayload, ReviewerPayload, ReviewState } from "./api.js";

// One definition of the states, their wording and which are locked: the server's (core/documents/review-state.ts).
export const isLockedState = (s: ReviewState) => isLocked(s);

/**
 * Whether a page is locked for editing: its review state locks it, or its work was stopped or marked done (#721
 * critic check G5), which nothing is edited in until a person reopens it.
 */
export const isLockedReview = (r: { state: ReviewState; workEnded?: "stopped" | "completed" }): boolean =>
  isLockedState(r.state) || r.workEnded !== undefined;

/** The lock banner of a stage a redo stopped (critic round 11): it is being built again, nothing to reopen. */
/** A brief's Routing log entry for a redo's ask (critic round 13), before what the router decided. */
export const redoAskedText = (router: string, stage: string, version: number): string =>
  `Redo from ${stage} with v${version} of this brief: ${router} was asked to build it again.`;

/** How many reviewers the Review tab lists before Show all N reviewers (Review tab feedback). */
export const REVIEWERS_SHOWN = 5;
export const showAllReviewersText = (n: number): string => `Show all ${n} reviewers`;
export const SHOW_FEWER_TEXT = "Show fewer";
/** A reviewer's note longer than this shows its first lines and more. */
export const NOTE_FOLD_CHARS = 160;

/**
 * Reviewers as the Review tab lists them: who is still to answer first (no verdict, or one on an older version that
 * no longer counts), then changes requested, then approved; the server's order within each.
 */
export function reviewerOrder<T extends { verdict: string; current: boolean }>(reviewers: readonly T[]): T[] {
  const rank = (x: T) => (x.verdict === "none" || !x.current ? 0 : x.verdict === "changes_requested" ? 1 : 2);
  return reviewers
    .map((x, i) => ({ x, i }))
    .sort((a, b) => rank(a.x) - rank(b.x) || a.i - b.i)
    .map((e) => e.x);
}

/** Under Routing on a stage a redo stopped (critic round 14): why nothing more starts from it, and where its copy is. */
export const REBUILT_ROUTE_TEXT = "Stopped so it can be built again from a new version of its brief.";
export const REBUILT_ROUTE_PENDING_TEXT = "The new one is being written.";

/** The link to a redone stage's new copy, on its banner and its work row (critic rounds 12, 13). */
export const openRebuiltText = (title: string): string => `Open the new ${title}`;

import { REBUILT_BANNER_TEXT } from "../../core/documents/brief-addition-words.js";
export { REBUILT_BANNER_TEXT };
export { rebuiltFromText, openEarlierText } from "../../core/documents/brief-addition-words.js";

/**
 * The lock banner of a page whose work ended (#721 critic check G5). The page links Reopen project after it, to the
 * project page, when it has one (#721 R15 1.4, D7): never "Reopen it from Projects" without a link.
 */
export const workEndedBannerText = (ended: "stopped" | "completed"): string =>
  `This work was ${ended === "stopped" ? "stopped" : "marked done"}, so it can't be edited.`;

export const EVENT_LABEL: Record<string, string> = {
  submitted: "submitted for review",
  reviewers_changed: "changed the reviewers",
  revised: "published a revision",
  updated: "published a new version in review",
  approved: "approved",
  changes_requested: "requested changes",
  force_approved: "force approved",
  rejected: "rejected",
  reopened: "reopened for review",
  archived: "archived",
  unarchived: "unarchived",
  finished: "finished",
  replaced: "replaced",
  reworked: "published a new version of a finished document",
  taken_back: "took back the finish of",
  parked: "parked the work",
  stopped: "stopped the work",
  completed: "marked the project done",
  work_reopened: "reopened the work",
  agent_accepted: "accepted it as an agent",
  input_change_cleared: "cleared the Input changed flag on",
  review_as_is: REVIEW_AS_IS_EVENT_TEXT,
  rewrite_requested: REWRITE_EVENT_TEXT,
  brief_changed: "asked for the next stage again, from a new version of the brief",
};

/** What the viewer sees of a state: the fixed wording of core (Working / Waiting / Finished by author …), the label last. */
type Badged = Pick<ReviewPayload, "state"> &
  Partial<
    Pick<
      ReviewPayload,
      "declinedBy" | "replacedBy" | "acceptedByAgent" | "label" | "partOf" | "changesWaiting" | "stateLine"
    >
  >;

/**
 * The state badge ("Finished by author — QA: Fail"): core's stateText, then the loop's label. A send-back reads
 * "Working · changes requested" (the author's turn), or "Waiting · changes requested" while nobody works on it; a replaced document names its replacement ("Done ·
 * Carried into <title>" where the loop carried a stage on); an agent's close names
 * the agent, its level and tier, and never reads as a person's approval.
 */
export function badgeText(r: Badged): string {
  // The one state line (#721 proposal 2): the server's label, the loop label already in it.
  if (r.stateLine) return r.stateLine.label;
  const text =
    r.state === "replaced" && r.replacedBy
      ? replacedByText(r.replacedBy)
      : stateBadge(r.state, {
          declinedBy: r.declinedBy ?? null,
          acceptedByAgent: r.acceptedByAgent ?? null,
          partOf: r.partOf ?? null,
          changesWaiting: r.changesWaiting === true,
        });
  return labelledText(text, r.label);
}

/** A stored state in the words people see, for lists that only know the state (plan bar, choose step). */
export const docStateText = (
  state: string,
  o: { changesWaiting?: boolean; carried?: boolean; stateLabel?: string } = {},
): string =>
  o.stateLabel ?? docStateWords(state, { changesWaiting: o.changesWaiting === true, carried: o.carried === true });

/** States that no longer wait on reviewers: the banner shows no "n of m approved" for them. */
const NO_PROGRESS = new Set<ReviewState>(["draft", "archived", "rejected", "finished", "replaced"]);

/** What follows the badge in the banner: the version and, while reviewers matter, how many approved. */
export function bannerTail(r: ReviewPayload, short = false): string {
  // A held dependent is not this document's state (#721 R8-1): the panel shows it on its own line, not here.
  const head = `v${r.currentVersion}`;
  if (NO_PROGRESS.has(r.state) || r.progress.total === 0) return `${head}`;
  // The state line already counts the verdicts (#721 proposal 2): one count, not two.
  if (r.stateLine?.countsVerdicts) return `${head}`;
  // Work a person marked done or stopped (#721 R7-1), or a project that ended, no longer waits on reviewers: no "0 of 3
  // approved" beside it. From the facts and the line's tone, never its words (#721 R15 review I7).
  if (r.workEnded !== undefined || r.stateLine?.tone === "ended") return `${head}`;
  // In a loop's set (it has a stage), the count names this document by its stage: other documents' reviews are near.
  if (short) return `${head} · ${r.progress.approved} of ${r.progress.total} approved`;
  return `${head} · ${reviewersApprovedText(r.progress.approved, r.progress.total, r.set?.countStage)}`;
}

/**
 * The top bar's pill, in the parts it is cut between (critic round 14): the state, then its progress. No version (the
 * badge beside the title shows it) and a short count without "reviewers" or the stage; a forced acceptance keeps its
 * notes for the Review tab. A narrow top bar drops whole parts from the end, never half a word; the full line stays on
 * hover and in the Review tab.
 */
export function pillParts(r: ReviewPayload): string[] {
  if (r.state === "approved" && r.forced)
    return `${stateText("approved", null)} (forced by ${r.forced.byName})`.split(" · ");
  const tail = bannerTail(r, true).split(" · ").slice(1);
  return [...badgeText(r).split(" · "), ...tail];
}

export const pillText = (r: ReviewPayload): string => pillParts(r).join(" · ");

/** Every verdict on the current version, under the Reviewers heading (critic round 14): not only the approvals. */
/**
 * The Reviewers count line. On stopped or done work (`ended`) no one is asked any more (#721 R15 1.5): a reviewer who
 * never answered counts as "no verdict", never "waiting".
 */
export function verdictCountsText(reviewers: readonly { verdict: string; current: boolean }[], ended = false): string {
  const approved = reviewers.filter((x) => x.current && x.verdict === "approved").length;
  const changes = reviewers.filter((x) => x.current && x.verdict === "changes_requested").length;
  const waiting = reviewers.length - approved - changes;
  return [
    approved ? `${approved} approved` : null,
    changes ? `${changes} changes requested` : null,
    waiting ? `${waiting} ${ended ? NO_VERDICT_ENDED_TEXT.toLowerCase() : "waiting"}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function bannerText(r: ReviewPayload): string {
  if (r.state === "approved" && r.forced) {
    const label = r.label ? ` · ${r.label}` : "";
    return `${stateText("approved", null)} (forced by ${r.forced.byName})${label} · ${r.forced.notes.join(" · ")}`;
  }
  return `${badgeText(r)} · ${bannerTail(r)}`;
}

/** What a gate close was decided on, in one line. */
export function evidenceText(e: GateEvidencePayload): string {
  return `${e.gateKind}: level ${e.level} for tier ${e.tier}; ${e.calls} calls, ${Math.round(e.agreement * 100)}% agreement, ${e.seriousMisses} serious misses in ${e.windowDays} days; rules v${e.rulesVersion}`;
}

/** One History line's wording after the actor's name: a choice's decline reads "did not choose"; an agent's close is its own. */
export function eventText(e: ReviewEventPayload): string {
  if (e.kind === "rejected" && e.declinedBy === "choice") return "declined it by choosing another option";
  // The event's own evidence, never the document's current closer.
  if (e.kind === "agent_accepted" && e.evidence)
    return `accepted it as an agent (level ${e.evidence.level}, tier ${e.evidence.tier})`;
  return EVENT_LABEL[e.kind] ?? e.kind;
}

/** The viewer's actions that are new with review states, from the server's `can` and the state (null: not shown). */
export interface StateControls {
  /** Mark finished: a draft its person owns, outside a gate, a plan and a status page (the server decides: `can.finish`). */
  finish: boolean;
  /** Mark replaced by…: a person with write access on a document that can be replaced. */
  replace: boolean;
  /** Clear the Input changed flag. */
  clearInput: boolean;
  /** The set's gate toggle (the person who owns the set) and, on a gate set, its tier. */
  gate: boolean;
  gateTier: boolean;
}

export function stateControls(r: ReviewPayload): StateControls {
  const gateSet = r.set?.gate === true;
  return {
    // Not for a draft that is part of a document in review (#721 E2: core offersFinish).
    finish: offersFinish(r),
    replace: r.can.replace === true,
    clearInput: r.can.clearInputChange === true && (r.flags?.inputChanged.length ?? 0) > 0,
    // A report set is never made a gate: only a gate it somehow has may be removed (the server's can.gate agrees).
    gate: r.can.gate === true && !!r.set && (r.set.report !== true || r.set.gate),
    gateTier: r.can.gate === true && gateSet,
  };
}

/**
 * What a new version does to a finished document (review.ts recomputeAfterPublish), said on its Review tab and in
 * Mark finished. A report's own run keeps it finished (plans/publish.ts re-finishes it); its author's or owner's
 * edit puts any finished document back to Working; anyone else's leaves it finished.
 */
export function finishedRepublishText(report: boolean): string {
  return report
    ? "A new run of the report keeps it finished; its owner's own edit puts it back to Working."
    : "A new version from its author or owner puts it back to Working.";
}

/**
 * The document id a person typed for "Mark replaced by…": a bare id, a /d/<id> path or a full page address (query and
 * fragment ignored). Null when it is none of those.
 */
export function documentIdOf(input: string): string | null {
  const t = input.trim();
  if (t === "") return null;
  const path = /^https?:\/\//i.test(t) ? safePath(t) : t;
  if (path === null) return null;
  const m = /^(?:\/d\/)?([A-Za-z0-9_-]{1,64})\/?(?:[?#].*)?$/.exec(path);
  return m ? m[1] : null;
}

function safePath(url: string): string | null {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
}

/** The Input changed flag in words. */
export function inputChangedText(r: Pick<ReviewPayload, "flags">): string | null {
  const n = r.flags?.inputChanged.length ?? 0;
  if (n === 0) return null;
  return n === 1
    ? "Input changed: a document this one links to was edited since this version was published."
    : `Input changed: ${n} documents this one links to were edited since this version was published.`;
}

/** What Input changed means for this document, beside its chip ("Input changed · N" says the rest). */
export function inputChangedDetail(r: Pick<ReviewPayload, "flags">): string | null {
  const n = r.flags?.inputChanged.length ?? 0;
  if (n === 0) return null;
  return n === 1
    ? "A document this one links to was edited since this version was published."
    : `${n} documents this one links to were edited since this version was published.`;
}

/** How a failed run ended, in words. */
export const RUN_FAILED_WORDS: Record<string, string> = {
  failed: "failed",
  lost: "was lost",
  budget_exhausted: "ran out of budget",
  cancelled: "was stopped",
  refused: "was refused",
};

/** The Run failed flag in words, from the failed run's status. */
export function runFailedText(flag: { status: string } | null | undefined): string | null {
  if (!flag) return null;
  return `Run failed: the latest run for this set ${RUN_FAILED_WORDS[flag.status] ?? "ended badly"}.`;
}

/** Shown on a rejected plan document to anyone who can't reopen it. */
export const REJECTED_NOTE = `${stateText("rejected", "person")}: it is not part of the plan and is not given to a builder. Someone who can edit it can reopen it.`;

/** The Reject form's explanation (review-ui.ts). */
export const REJECT_EXPLAIN =
  "This takes the document out of the plan: it stops counting toward the plan's approval and is not given to a builder. It stays here, read-only, as the record. Reopen brings it back.";

/** REJECTED_NOTE and REJECT_EXPLAIN for an option set: no plan, no builder. */
export const OPTION_REJECTED_NOTE = `${stateText("rejected", "person")}: it is no longer one of the set's options. Someone who can edit it can reopen it.`;
export const OPTION_REJECT_EXPLAIN =
  "This takes the option out of its set: it stops counting toward the set's approval. It stays here, read-only, as the record. Reopen brings it back.";

/**
 * The sentence under a choice: what confirming does. `ready` is whether the plan is then fully approved (null when
 * the page cannot tell, as for an option picked from the plan bar whose other reviewers it does not know).
 */
export function chooseSummary(input: {
  chosenPath: string;
  chosenApproved: boolean;
  rejectPaths: string[];
  ready: boolean | null;
}): string {
  if (input.rejectPaths.length === 0) return "Tick at least one document to reject.";
  const first = input.chosenApproved
    ? `This keeps ${input.chosenPath} approved and rejects ${namesText(input.rejectPaths)}.`
    : `This approves ${input.chosenPath} and rejects ${namesText(input.rejectPaths)}.`;
  if (input.ready === null) return first;
  return input.ready
    ? `${first} The plan is then ready to build.`
    : `${first} Other documents still need approval before the plan can be built.`;
}

/** The option family a path names (core/documents/option-family.ts). */
export { optionFamily };

/**
 * The alternatives among a plan's open documents: those named in one option family (optionFamily) with at least one
 * other; shared parts such as screens/, and documents not named as options at all, are not alternatives (the planner
 * names alternatives <set>-<letter>-<slug>, PLAN_LAYOUT_RULES). (A lone option-a/ beside screens/ is a choice already made.)
 */
export function planAlternatives<T extends { path: string }>(docs: T[]): T[] {
  const sizes = new Map<string, number>();
  for (const d of docs) {
    const f = optionFamily(d.path);
    if (f) sizes.set(f, (sizes.get(f) ?? 0) + 1);
  }
  return docs.filter((d) => (sizes.get(optionFamily(d.path) ?? "") ?? 0) >= 2);
}

/**
 * The alternatives a bar groups and picks between: a plan's option sets (optionSets), or, for a native set, its
 * documents' option labels grouped by family (optionGroup: "option-" for labels without one, so Options / Pick an
 * option), each group with two or more.
 */
export function alternativeSets<T extends { path: string; option?: string }>(
  docs: T[],
  kind: SetKind = "plan",
): Array<{ family: string; docs: T[] }> {
  if (kind === "plan") return optionSets(docs);
  // A native set: its documents with an option label, grouped by family (wireframes-a, wireframes-b); a group needs
  // two or more. Documents without one (an epic, its stories) are no one's alternative.
  const groups = new Map<string, T[]>();
  for (const d of docs) {
    if (d.option === undefined) continue;
    const g = optionGroup(d.option);
    groups.set(g, [...(groups.get(g) ?? []), d]);
  }
  return [...groups].filter(([, list]) => list.length >= 2).map(([family, list]) => ({ family, docs: list }));
}

/** The plan's option sets (planAlternatives grouped by family), in the order their first document comes. */
export function optionSets<T extends { path: string }>(docs: T[]): Array<{ family: string; docs: T[] }> {
  const sets = new Map<string, T[]>();
  for (const d of planAlternatives(docs)) {
    const f = optionFamily(d.path)!;
    sets.set(f, [...(sets.get(f) ?? []), d]);
  }
  return [...sets].map(([family, list]) => ({ family, docs: list }));
}

/** How a set is named on the page: "option-" is just Options; "layout-" is Layout options, picked as "a layout". */
export function optionSetWords(family: string): { title: string; noun: string; pick: string } {
  const noun = family.replace(/-$/, "").toLowerCase();
  if (noun === "option") return { title: "Options", noun, pick: "Pick an option" };
  // A plural name (wireframes-a, wireframes-b) takes no article: "Pick wireframes".
  const article = /s$/.test(noun) ? "" : /^[aeiou]/.test(noun) ? "an " : "a ";
  return { title: `${noun[0].toUpperCase()}${noun.slice(1)} options`, noun, pick: `Pick ${article}${noun}` };
}

/**
 * What a choice did, said after it lands: rejected, and what the plan still waits for (or that it is ready). An
 * option set is never built, so it says only what is still waiting.
 */
export function choiceResult(input: {
  chosenPath: string;
  chosenApproved: boolean;
  rejectedPaths: string[];
  waitingPaths: string[];
  kind?: SetKind;
}): string {
  const head = `You chose ${input.chosenPath}. ${NOT_CHOSEN_TEXT}: ${namesText(input.rejectedPaths)}.`;
  const waiting = [...(input.chosenApproved ? [] : [`${input.chosenPath} (more approvals)`]), ...input.waitingPaths];
  if (waiting.length) return `${head} Still waiting: ${namesText(waiting)}.`;
  return input.kind === "options" ? head : `${head} The plan is ready to build.`;
}

/**
 * Under Approve in a native set: the set's other documents that are not approved yet (an epic's wireframes still in
 * draft, say), since approving one document approves only it. The current document's own alternatives are left
 * out (choosing settles those). Null when every other document is approved, or outside a native set.
 */
export function approveAloneNote(
  documents: Array<{
    title: string;
    reviewState: string;
    removed: boolean;
    current: boolean;
    option?: string;
    changesWaiting?: boolean;
    carried?: boolean;
  }>,
  kind: SetKind,
): string | null {
  if (kind !== "options") return null;
  const current = documents.find((d) => d.current);
  const group = current?.option !== undefined ? optionGroup(current.option) : null;
  const open = documents.filter(
    (d) =>
      !d.current &&
      !d.removed &&
      !(isReviewState(d.reviewState) && superState(d.reviewState) === "closed") &&
      !(group !== null && d.option !== undefined && optionGroup(d.option) === group),
  );
  if (open.length === 0) return null;
  const named = open.map((d) => `${d.title} (${docStateText(d.reviewState, d)})`);
  return `Not closed yet in this set: ${namesText(named)}. Approving approves only this document.`;
}

/** Shown on a closed (accepted) document to anyone who can't reopen it (a guest, or a member without write access). */
const ASK_TO_REOPEN_TAIL = "To change it, ask someone who can edit it to reopen it.";
export const askToReopen = (head: string): string => `${head} and locked. ${ASK_TO_REOPEN_TAIL}`;
export const ASK_TO_REOPEN = askToReopen(stateText("approved", null));
/** A named reviewer's own Request changes unlocks an accepted document (not a force approval or an agent's close). */
const UNLOCK_TAIL = "or ask someone who can edit it to reopen it.";
export const ASK_TO_UNLOCK_BELOW = `${stateText("approved", null)} and locked. Request changes below to unlock it, ${UNLOCK_TAIL}`;
/**
 * The change window (#721 R15 2.2), read from the server: an approved document whose router has not started yet
 * (routing.lastVerdict.settling), not force- or agent-approved, seen by one of its reviewers. On the loop's last stage
 * too (SC7): its verdicts can still change for that minute. While it is open the page says the verdict can change,
 * never "locked".
 */
export const changeWindowOpen = (r: ReviewPayload): boolean =>
  r.state === "approved" &&
  r.can.review &&
  r.forced === null &&
  !r.acceptedByAgent &&
  r.routing?.lastVerdict?.settling === true;
/** The window's line (core changeWindowText): until the next stage starts, or for the minute on the last stage. */
export const approvedChangeWindowText = (r: ReviewPayload): string => changeWindowText(r.routing?.lastStage === true);
export const reviewerMayUnlock = (r: ReviewPayload): boolean =>
  r.state === "approved" &&
  r.can.review &&
  !r.can.reopen &&
  r.forced === null &&
  !r.acceptedByAgent &&
  // The loop's last stage: nothing comes after it, so there is nothing to unlock it for (#721 R15 1.2).
  r.routing?.lastStage !== true;

// The Review tab's card once the viewer has given a verdict on the current version: the after-verdict wording lives in core (work/state.ts afterVerdictText), shared with review_document.
export { REVIEWED_CHANGES, reviewedApproved } from "../../core/work/state.js";

/**
 * The banner at the top of a locked page (closed or archived): why it can't be edited and what to do. The state is
 * said in the words of stateBadge; an agent's close reads "Done · Accepted by agent …", never as an approval.
 * `canAct` is whether the viewer may undo the lock (Reopen for review; Unarchive for an archived one): then the
 * banner's button reads `action.label`, followed by `action.after`. `agentName` (the linked agent the page may name,
 * or null) is said only to that viewer, who could send it otherwise. Null while the document is open.
 */
export function lockBannerText(i: {
  state: ReviewState;
  version: number;
  canAct: boolean;
  agentName: string | null;
  declinedBy?: "person" | "choice" | null;
  acceptedByAgent?: { agentName: string; level: number; tier: number } | null;
  /** The viewer is a named reviewer whose Request changes would unlock it (reviewerMayUnlock). */
  reviewerMayUnlock?: boolean;
  /** A replaced document's replacement: a stage the loop carried on says so, never "Replaced" (#721 FR1). */
  replacedBy?: { title: string; carried?: boolean } | null;
  /** Its work was stopped or marked done: locked whatever its review state (#721 critic check G5). */
  workEnded?: "stopped" | "completed";
  /** Stopped by a redo: being built again. */
  rebuilt?: boolean;
  /** The change window is open (changeWindowOpen): it reads changeable, never locked (#721 R15 2.2). */
  changeWindowOpen?: boolean;
  /** The window is the last stage's minute (SC7): no next stage to wait for. */
  lastStage?: boolean;
}): { text: string; action: { kind: "reopen" | "unarchive" | "changes"; label: string; after: string } | null } | null {
  if (i.changeWindowOpen && i.state === "approved" && !i.workEnded)
    return {
      text: changeWindowText(i.lastStage === true).replace(/^Approved/u, `Approved (v${i.version})`),
      action: i.canAct ? { kind: "reopen", label: "Reopen for review", after: " to make changes." } : null,
    };
  if (i.workEnded && i.state !== "archived")
    return { text: i.rebuilt ? REBUILT_BANNER_TEXT : workEndedBannerText(i.workEnded), action: null };
  if (!isLockedState(i.state)) return null;
  const archived = i.state === "archived";
  if (i.state === "replaced" && i.replacedBy?.carried) {
    // The state card's own line (CARRIED_BANNER_LEAD), then how to change it.
    const lead = `${CARRIED_BANNER_LEAD}${i.replacedBy.title}.`;
    if (!i.canAct) return { text: `${lead} ${ASK_TO_REOPEN_TAIL}`, action: null };
    return {
      text: `${lead} It's locked, so it can't be edited${i.agentName ? ` or sent to ${i.agentName}` : ""}.`,
      action: { kind: "reopen", label: "Reopen for review", after: " to make changes." },
    };
  }
  const word = stateBadge(i.state, { declinedBy: i.declinedBy ?? null, acceptedByAgent: i.acceptedByAgent ?? null });
  const head = `${word} (v${i.version})`;
  // A named reviewer's own Request changes unlocks it: the banner carries that action (#721 R6-6).
  if (!i.canAct && !archived && i.reviewerMayUnlock)
    return {
      text: `${head} and locked.`,
      action: { kind: "changes", label: "Request changes", after: ` to unlock it, ${UNLOCK_TAIL}` },
    };
  if (!i.canAct)
    return {
      text: `${head} and locked. ${archived ? "To change it, ask its owner to unarchive it." : ASK_TO_REOPEN_TAIL}`,
      action: null,
    };
  return {
    text: `${head}. It's locked, so it can't be edited${i.agentName ? ` or sent to ${i.agentName}` : ""}.`,
    action: archived
      ? { kind: "unarchive", label: "Unarchive", after: " to make changes." }
      : { kind: "reopen", label: "Reopen for review", after: " to make changes." },
  };
}

/**
 * The lock's word after "Read only: " in the page's save state: the stored state in words, except a stage the loop
 * carried on, which is "carried forward" (#721 FR1), never "replaced", and work that ended, said as it ended
 * ("stopped" or "marked done", critic round 10), never the review state it was left in.
 */
export const lockWord = (
  state: string,
  r?: { replacedBy?: { carried?: boolean } | null; workEnded?: "stopped" | "completed" } | null,
): string =>
  r?.workEnded
    ? r.workEnded === "stopped"
      ? "stopped"
      : "marked done"
    : state === "replaced" && r?.replacedBy?.carried
      ? "carried forward"
      : state.replace(/_/gu, " ");

/** The reviewer picker's wording (review-ui.ts). */
export const PICKER = {
  start: "Start review",
  submit: "Submit for review",
  edit: "Edit reviewers",
  save: "Save reviewers",
  find: "Find people",
  onlyYou:
    "Only people with access to this document can be named. For anyone else, create a comment link: once they open it and give a name, they appear here.",
  noMatch: "No one matches.",
  createLink: "Create comment link",
  linkShown:
    "Comment link (shown once; expires in 14 days). Send it to the reviewer; after they open it and give a name, choose Refresh list.",
  copy: "Copy",
  copied: "Copied",
  refresh: "Refresh list",
} as const;

/**
 * Whether a submit from this state starts review (the picker submits) rather than changing the reviewers: a draft,
 * or a finished document sent for review as it is (review.ts SUBMITTABLE).
 */
export const startsReview = (state: ReviewState): boolean => state === "draft" || state === "finished";

/** Whether a candidate's name matches the picker's search (case-insensitive, anywhere in the name). */
export function matchesQuery(name: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  return q === "" || name.toLowerCase().includes(q);
}

/** A reviewer's chip (core/documents/reviewer-chip.ts, shared with the MCP Apps card). */
export { reviewerChip } from "../../core/documents/reviewer-chip.js";

/**
 * Whether version `latest` is a reopen's copy of version `shown`: a reopen for review writes the next version as a
 * copy of the approved one, and its event names that new version.
 */
export const isReopenCopy = (r: Pick<ReviewPayload, "events">, shown: number, latest: number): boolean =>
  latest === shown + 1 && r.events.some((e) => e.kind === "reopened" && e.versionNumber === latest);

export const newerNote = (read: number, current: number) =>
  `v${current} was published while you were reviewing v${read}`;

export const raceNote = (verdict: "approve" | "request_changes", current: number) =>
  `v${current} was published just before your ${verdict === "approve" ? "approval" : "request for changes"}, so it wasn't recorded. Here's what changed.`;

/** The verdict buttons name the version they judge: the page follows new versions live, so it is the one shown. */
/** The Work row's one-click Approve says it sends no note (#721 RW): its tooltip. */
export const approveWithoutNoteText = (version: number): string => `Approve v${version} without a note`;

export const verdictLabels = (read: number) => ({
  approve: `Approve v${read}`,
  changes: `Request changes on v${read}`,
});

type MyVerdict = ReviewerPayload["verdict"];

/** The viewer's own verdict while it counts (on the current version), else "none". */
export const myCurrentVerdict = (r: ReviewPayload): MyVerdict =>
  r.reviewers.find((x) => x.me && x.current)?.verdict ?? "none";

/**
 * The router the viewer's Approve hands this document to, when that Approve would be the last verdict owed on the
 * current version of a routed document (#721 LN): the viewer has no verdict on it yet and every other reviewer has.
 * Null otherwise (no router, a force, others still owing, or the viewer's verdict already counts).
 */
export function lastApproveRouter(r: ReviewPayload): string | null {
  const router = r.routing?.router?.name;
  if (!router || r.forced) return null;
  const counts = (x: ReviewerPayload) => x.current && x.verdict !== "none";
  const mine = r.reviewers.filter((x) => x.me);
  if (mine.length === 0 || mine.some(counts)) return null;
  return r.reviewers.every((x) => x.me || counts(x)) ? router : null;
}

/**
 * Whether the viewer's approval as the last verdict starts the next stage (#721 R16 review-2 I4'): the one next-stage
 * fact (core nextStageExpected), never on the last stage, after another reviewer asked for changes, or on ended work.
 */
export const approveStartsNextStage = (r: ReviewPayload): boolean =>
  nextStageExpected({
    lastStage: r.routing?.lastStage === true,
    changesRequested: r.reviewers.some((x) => !x.me && x.current && x.verdict === "changes_requested"),
    workState: r.workEnded ?? null,
  });

/** The version the viewer last gave a verdict on, or null when they have given none. */
export const myVerdictVersion = (r: ReviewPayload): number | null =>
  r.reviewers.find((x) => x.me && x.verdict !== "none")?.versionNumber ?? null;

/**
 * What a reviewer is offered, as labels (null: not shown). `review` ("Review vN") replaces everything
 * while a newer version than the one read is current (the page has not shown it: unsaved edits, a
 * conflict). Approved: only Request changes, unless a force approval made it (final: no buttons). In
 * review or changes requested: the verdict the viewer has not already given on the current version, with
 * a status line for the one they have. A repeat verdict would change nothing, so it is never offered.
 * `since` ("Show changes since vM") sits beside the verdicts when the viewer's last verdict was on an
 * older version M.
 */
export interface VerdictControls {
  review: string | null;
  status: string | null;
  approve: string | null;
  changes: string | null;
  since: string | null;
}

export function verdictControls(i: {
  state: ReviewState;
  mine: MyVerdict;
  read: number;
  current: number;
  raced: boolean;
  /** The approval is a force approval, which is final: no verdict is offered. */
  forced?: boolean;
  /** The version of the viewer's last verdict (myVerdictVersion), if any. */
  earlier?: number | null;
}): VerdictControls {
  const out: VerdictControls = { review: null, status: null, approve: null, changes: null, since: null };
  // A carried stage (replaced) is only reached with the server's can.review: a listed reviewer's late verdict change.
  if (!["in_review", "changes_requested", "approved", "replaced"].includes(i.state)) return out;
  if (i.current !== i.read && !i.raced) return { ...out, review: `Review v${i.current}` };
  if (i.mine === "approved") out.status = `You approved v${i.current}`;
  if (i.mine === "changes_requested") out.status = `You requested changes on v${i.current}`;
  if (i.forced && i.state === "approved") return out;
  const labels = verdictLabels(i.read);
  if (i.state !== "approved" && i.mine !== "approved") out.approve = labels.approve;
  if (i.mine !== "changes_requested") out.changes = labels.changes;
  const earlier = i.earlier ?? null;
  if (earlier !== null && earlier < i.current) out.since = `Show changes since v${earlier}`;
  return out;
}

/** Who a force would override, for the confirm step. */
export function pendingLines(r: ReviewPayload): string[] {
  return r.reviewers
    .filter((x) => !(x.verdict === "approved" && x.current))
    .map((x) =>
      x.verdict === "changes_requested" && x.current
        ? `${x.name} has requested changes on v${r.currentVersion}`
        : `${x.name} has not reviewed v${r.currentVersion}`,
    );
}

/**
 * Whether the viewer owes a verdict on the current version: a named reviewer whose verdict does not count now, on a
 * document in review or with changes requested. Such a reviewer's page opens on Review, not Comments (#721 RT).
 */
export function owesVerdict(r: Pick<ReviewPayload, "state" | "reviewers">): boolean {
  if (r.state !== "in_review" && r.state !== "changes_requested") return false;
  return r.reviewers.some((x) => x.me && !(x.current && x.verdict !== "none"));
}

/** A hand-off that started nothing, a failed run, or a send-back, seen by someone who may act on the document. */
export function failedOrSentBack(r: ReviewPayload): boolean {
  if (r.routing?.handoff?.nothing === true) return true;
  const mayAct = r.can.submit || r.can.archive || r.can.force;
  if (!mayAct) return false;
  return r.flags?.runFailed != null || r.state === "changes_requested";
}

/**
 * Whether the page opens on the Review tab (#721 R6-6): the viewer owes a verdict on this version, or gave one they
 * can still change: on a document still open to verdicts, or on an accepted one their Request changes unlocks while
 * its router's minute runs (the window a change of mind is in time for). An address naming a tab wins over this.
 */
export function opensOnReview(r: ReviewPayload): boolean {
  if (owesVerdict(r)) return true;
  // After a send-back or a failure (#721 R16 4.5), whoever may act on it opens on Review, where the reason and the way
  // forward are: a hand-off that started nothing, a run that failed, or a document sent back to its author.
  if (failedOrSentBack(r)) return true;
  if (!r.can.review || myCurrentVerdict(r) === "none") return false;
  if (r.state === "in_review" || r.state === "changes_requested") return true;
  return reviewerMayUnlock(r) && r.routing?.lastVerdict?.settling === true;
}

/**
 * The page header's role word for a viewer with comment access who is a requested reviewer of the document while it is
 * reviewable (#721 CO): they can give a verdict, so "Reviewer", never "Comment only".
 */
export const REVIEWER_ROLE_TEXT = "Reviewer";

/**
 * Whether the viewer is a requested reviewer of the document now (in review, sent back or approved, or a carried
 * stage that still takes their verdict: `can.review`).
 */
export const isRequestedReviewer = (
  r: Pick<ReviewPayload, "state" | "reviewers"> & { can?: { review: boolean } },
): boolean =>
  (r.state === "in_review" ||
    r.state === "changes_requested" ||
    r.state === "approved" ||
    (r.state === "replaced" && r.can?.review === true)) &&
  r.reviewers.some((x) => x.me);

/** The resting role words of a viewer who cannot edit: Reviewer, Comment only or Read only. */
export function viewerRoleText(
  access: { comment: boolean },
  review: (Pick<ReviewPayload, "state" | "reviewers"> & { can?: { review: boolean } }) | null,
): string {
  if (access.comment && review && isRequestedReviewer(review)) return REVIEWER_ROLE_TEXT;
  return access.comment ? "Comment only" : "Read only";
}

/**
 * The review panel's card edge for a state line's tone (#721 R15 review I7): one map, so the card never disagrees with
 * the pill. Approved → done (green), ended → out (muted), review → todo, changes / draft / attention → wait (amber).
 */
export function cardToneOf(tone: StateTone): "done" | "out" | "todo" | "wait" {
  switch (tone) {
    case "approved":
      return "done";
    case "ended":
      return "out";
    case "review":
      return "todo";
    default:
      return "wait";
  }
}

/**
 * Whether a save moved the document's review state away from the one the page shows (#721 R16 4.2): a finished brief
 * edited is a draft again on the server, so the page re-reads its review (its pill, card and Finish) at once instead of
 * reading "Finished" until a reload. An older server that leaves the state out: no.
 */
export function reviewMovedOnSave(saved: { reviewState?: string }, shown: Pick<ReviewPayload, "state">): boolean {
  return saved.reviewState !== undefined && saved.reviewState !== shown.state;
}
