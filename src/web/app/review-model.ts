/** Review wording for the page (spec "Page"): pure, so it is unit-tested without a DOM. */
import { optionFamily, optionGroup } from "../../core/documents/option-family.js";
import type { SetKind } from "../../core/documents/choose-candidates.js";

export {
  chooseCandidates,
  OPEN_FOR_CHOICE,
  type ChooseCandidate,
  type SetKind,
} from "../../core/documents/choose-candidates.js";
import type { ProjectActionCode, ReviewPayload, ReviewerPayload, ReviewState } from "./api.js";

export const STATE_LABEL: Record<ReviewState, string> = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  rejected: "Rejected",
  archived: "Archived",
};
export const isLockedState = (s: ReviewState) => s === "approved" || s === "rejected" || s === "archived";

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
  read_only_on: "made it read only",
  read_only_off: "made it editable",
  chosen: "chose an option",
};

/** Who forced an approval and over whom (the notes are the server's). */
export const forcedText = (r: ReviewPayload): string =>
  r.forced ? `Approved (forced by ${r.forced.byName}) · ${r.forced.notes.join(" · ")}` : "";

/**
 * The review headline. A document in a set shows its stage's headline exactly as the server wrote it
 * (core/states/words.ts); the page never builds state words of its own for it.
 */
export function bannerText(r: ReviewPayload): string {
  if (r.stage) return r.stage.headline;
  if (r.state === "approved" && r.forced) return forcedText(r);
  const head = `${STATE_LABEL[r.state]} · v${r.currentVersion}`;
  if (r.state === "draft" || r.state === "archived" || r.state === "rejected" || r.progress.total === 0) return head;
  return `${head} · ${r.progress.approved} of ${r.progress.total} approved`;
}

/**
 * The lines under the headline for a document in a set: the stage's line, then one per marker, as the server wrote
 * them. Empty in no set.
 */
export function stageLines(r: ReviewPayload): string[] {
  if (!r.stage) return [];
  return [...(r.stage.line ? [r.stage.line] : []), ...r.stage.markers];
}

/** The banner's hover text: the headline and its lines on one line. */
export const bannerTitle = (r: ReviewPayload): string => [bannerText(r), ...stageLines(r)].join(" · ");

/** Whether the stage offers the viewer this action (by its code); false in no set. */
export const stageOffers = (r: ReviewPayload, action: string): boolean => r.stage?.actions.includes(action) === true;

/** The key part of a `provider:key` issue ref, as the page shows it (`PROJ-12`, `owner/repo#3`). */
const refKey = (ref: string): string => ref.slice(ref.indexOf(":") + 1);

/**
 * The "issue to confirm" buttons (spec section 13: Use JIRA-123 · Switch project to JIRA-9), for the project's owner;
 * empty when the stage offers neither.
 */
export function issueChoiceButtons(r: ReviewPayload): { use: "project" | "set"; label: string }[] {
  const choice = r.stage?.issueChoice;
  if (!choice || !stageOffers(r, "use_project_issue") || !stageOffers(r, "switch_project_issue")) return [];
  return [
    { use: "project", label: choice.project ? `Use ${refKey(choice.project)}` : "Keep the project without an issue" },
    { use: "set", label: `Switch project to ${refKey(choice.set)}` },
  ];
}

/** The project's own buttons (spec section 13), in the server's order, by label; empty for anyone but its owner. */
export function projectButtons(r: ReviewPayload): { action: ProjectActionCode; label: string }[] {
  return (r.stage?.project?.actions ?? []).map((action) => ({ action, label: PROJECT_ACTION_LABEL[action] }));
}

/** The project actions' buttons: "…" on those that open a step first (Park, Change date, Mark project done, Stop). */
export const PROJECT_ACTION_LABEL: Record<ProjectActionCode, string> = {
  park: "Park…",
  stop: "Stop…",
  mark_done: "Mark project done…",
  unpark: "Unpark",
  change_date: "Change date…",
  reopen: "Reopen project",
};

/** The longest reason Stop takes (core/projects/actions.ts MAX_END_REASON_CHARS). */
export const MAX_STOP_REASON = 500;

/** "YYYY-MM-DD" for a date input, `days` from today (local). */
export function dateInputValue(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** What the project's own actions do, in the same words wherever they are offered (Review tab, work page). */
export const PROJECT_ACTION_TEXT = {
  park: "It leaves everyone's Waiting for me and nothing starts on it. On the date you pick it comes back to your Waiting for me, to pick up or extend. With no date it waits until you unpark it.",
  changeDate: "On this date it comes back to your Waiting for me, to pick up or extend.",
  stop: "The project ends, with its current stage. No router or agent starts on it. You can reopen it later; its history stays.",
  markDone:
    "The project ends as done, with its current stage. No router or agent starts on it. You can reopen it later; its history stays.",
} as const;

/** Force approve's name: in a set it is the final approver's "Approve without waiting" (spec section 7). */
export const forceLabel = (r: ReviewPayload): string => (r.stage ? "Approve without waiting" : "Force approve");

/** Shown on a rejected plan document to anyone who can't reopen it. */
export const REJECTED_NOTE =
  "Rejected: it is not part of the plan and is not given to a builder. Someone who can edit it can reopen it.";

/** The Reject form's explanation (review-ui.ts). */
export const REJECT_EXPLAIN =
  "This takes the document out of the plan: it stops counting toward the plan's approval and is not given to a builder. It stays here, read-only, as the record. Reopen brings it back.";

/** REJECTED_NOTE and REJECT_EXPLAIN for an option set: no plan, no builder. */
export const OPTION_REJECTED_NOTE =
  "Rejected: it is no longer one of the set's options. Someone who can edit it can reopen it.";
export const OPTION_REJECT_EXPLAIN =
  "This takes the option out of its set: it stops counting toward the set's approval. It stays here, read-only, as the record. Reopen brings it back.";

const listOf = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;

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
    ? `This keeps ${input.chosenPath} approved and rejects ${listOf(input.rejectPaths)}.`
    : `This approves ${input.chosenPath} and rejects ${listOf(input.rejectPaths)}.`;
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
  const head = `You chose ${input.chosenPath}. Rejected: ${listOf(input.rejectedPaths)}.`;
  const waiting = [...(input.chosenApproved ? [] : [`${input.chosenPath} (more approvals)`]), ...input.waitingPaths];
  if (waiting.length) return `${head} Still waiting: ${listOf(waiting)}.`;
  return input.kind === "options" ? head : `${head} The plan is ready to build.`;
}

/**
 * Under Approve in a native set: the set's other documents that are not approved yet (an epic's wireframes still in
 * draft, say), since approving one document approves only it. The current document's own alternatives are left
 * out (choosing settles those). Null when every other document is approved, or outside a native set.
 */
export function approveAloneNote(
  documents: Array<{ title: string; reviewState: string; removed: boolean; current: boolean; option?: string }>,
  kind: SetKind,
): string | null {
  if (kind !== "options") return null;
  const current = documents.find((d) => d.current);
  const group = current?.option !== undefined ? optionGroup(current.option) : null;
  const open = documents.filter(
    (d) =>
      !d.current &&
      !d.removed &&
      d.reviewState !== "approved" &&
      d.reviewState !== "rejected" &&
      !(group !== null && d.option !== undefined && optionGroup(d.option) === group),
  );
  if (open.length === 0) return null;
  const named = open.map((d) => `${d.title} (${STATE_LABEL[d.reviewState as ReviewState] ?? d.reviewState})`);
  return `Not approved yet in this set: ${listOf(named)}. Approving approves only this document.`;
}

/** Shown on an approved document to anyone who can't reopen it (a guest, or a member without write access). */
const ASK_TO_REOPEN_TAIL = "To change it, ask someone who can edit it to reopen it.";
export const ASK_TO_REOPEN = `Approved and locked. ${ASK_TO_REOPEN_TAIL}`;

/**
 * The banner at the top of a locked page (approved, rejected or archived): why it can't be edited and what to do.
 * `canAct` is whether the viewer may undo the lock (Reopen for review; Unarchive for an archived one): then the
 * banner's button reads `action.label`, followed by `action.after`. `agentName` (the linked agent the page may name,
 * or null) is said only to that viewer, who could send it otherwise. Comments stay open, so nothing here says
 * otherwise. Null while the document is open.
 */
export function lockBannerText(i: {
  state: ReviewState;
  version: number;
  canAct: boolean;
  agentName: string | null;
  /** Read only (people may not edit it here); the review lock's wording wins when both apply. */
  readOnly?: boolean;
  /** Whether the viewer may turn read only off. */
  canSetReadOnly?: boolean;
  /**
   * The document is in a set: its stage decides who may reopen it and when (spec section 13), so nobody is told to ask
   * someone to reopen it.
   */
  inStage?: boolean;
}): {
  text: string;
  action: { kind: "reopen" | "unarchive" | "editable"; label: string; after: string } | null;
} | null {
  if (!isLockedState(i.state)) return i.readOnly ? readOnlyBannerText(i.agentName, i.canSetReadOnly === true) : null;
  const head = `${STATE_LABEL[i.state]} (v${i.version})`;
  const archived = i.state === "archived";
  if (!i.canAct) {
    const tail = archived ? " To change it, ask its owner to unarchive it." : i.inStage ? "" : ` ${ASK_TO_REOPEN_TAIL}`;
    return { text: `${head} and locked.${tail}`, action: null };
  }
  return {
    text: `${head}. It's locked, so it can't be edited${i.agentName ? ` or sent to ${i.agentName}` : ""}.`,
    action: archived
      ? { kind: "unarchive", label: "Unarchive", after: " to make changes." }
      : { kind: "reopen", label: "Reopen for review", after: " to make changes." },
  };
}

/** The banner of a read-only page: why it can't be typed in, how to change it, and the switch back. */
export function readOnlyBannerText(
  agentName: string | null,
  canSetReadOnly: boolean,
): { text: string; action: { kind: "editable"; label: string; after: string } | null } {
  return {
    text: agentName
      ? `Read only for people: comment here, then send the threads to ${agentName} to make the edits.`
      : "Read only for people: comment here, and agents make the edits.",
    action: canSetReadOnly ? { kind: "editable", label: "Make editable", after: "" } : null,
  };
}

/** The save state of a page that takes no edits: the review lock's state, or read only. */
export function lockedSaveWord(state: ReviewState, readOnly: boolean): string {
  return isLockedState(state) || !readOnly ? `Read only: ${state}` : "Read only";
}

/** The Read only switch (review-ui.ts): at the right of the editing row, and on the Review tab. */
export const READ_ONLY_SWITCH = {
  label: "Read only",
  onTitle: "Read only: people can't edit it here; agents can. Click to make it editable.",
  offTitle: "Make it read only: people can't edit it here, agents still can.",
  explainOn: "On: nobody can type on this page. Comments, review and agents still work.",
  explainOff: "When on, people can't type on this page; comments, review and agents still work.",
} as const;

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
export const verdictLabels = (read: number) => ({
  approve: `Approve v${read}`,
  changes: `Request changes on v${read}`,
});

/** Change my verdict, as the verdict button it maps to: the verdict the reviewer has not given. */
export const changeMyVerdict = {
  approve: (read: number) => `Change my verdict: approve v${read}`,
  changes: (read: number) => `Change my verdict: request changes on v${read}`,
};

/**
 * Whether the stage offers this reviewer Change my verdict and no plain Approve or Request changes. False in no set.
 */
export const changeOnly = (r: ReviewPayload): boolean =>
  stageOffers(r, "change_my_verdict") && !stageOffers(r, "approve") && !stageOffers(r, "request_changes");

type MyVerdict = ReviewerPayload["verdict"];

/** The viewer's own verdict while it counts (on the current version), else "none". */
export const myCurrentVerdict = (r: ReviewPayload): MyVerdict =>
  r.reviewers.find((x) => x.me && x.current)?.verdict ?? "none";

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
  /**
   * The stage offers this reviewer only Change my verdict (spec section 13): the one button re-gives the other
   * verdict, named as a change, and never reads as a fresh Request changes.
   */
  changeOnly?: boolean;
}): VerdictControls {
  const out: VerdictControls = { review: null, status: null, approve: null, changes: null, since: null };
  if (i.state !== "in_review" && i.state !== "changes_requested" && i.state !== "approved") return out;
  if (i.current !== i.read && !i.raced) return { ...out, review: `Review v${i.current}` };
  if (i.mine === "approved") out.status = `You approved v${i.current}`;
  if (i.mine === "changes_requested") out.status = `You requested changes on v${i.current}`;
  if (i.forced && i.state === "approved") return out;
  const labels = verdictLabels(i.read);
  if (i.changeOnly) {
    if (i.mine === "changes_requested") out.approve = changeMyVerdict.approve(i.read);
    if (i.mine === "approved") out.changes = changeMyVerdict.changes(i.read);
    return out;
  }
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
 * The side-panel tab a page opens on when its address names none ("Open to review" lands on Review): Review when the
 * viewer owes a verdict on the current version, or is the owner and the work came back to them (changes asked, or the
 * writer's run failed). Null: the page's usual default. Read from the review view alone.
 */
export function defaultSideTab(r: ReviewPayload): "review" | null {
  const inReview = r.state === "in_review" || r.state === "changes_requested";
  const me = r.reviewers.find((x) => x.me);
  // A reviewer asked on this version who has not given it a verdict (an older verdict does not count).
  const owes = inReview && r.can.review && me !== undefined && (!me.current || me.verdict === "none");
  if (owes) return "review";
  const actions = r.stage?.actions ?? [];
  // The stage's owner actions are offered to its owner only: Retry after a failed run, End stage while changes are asked.
  if (actions.includes("retry")) return "review";
  const sentBack = r.stage ? r.stage.state === "changes_asked" : r.state === "changes_requested";
  const owner = r.stage ? actions.includes("end_stage") : r.can.submit;
  return sentBack && owner ? "review" : null;
}
