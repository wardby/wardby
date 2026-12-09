/**
 * Waiting for me's summary (#721 X): the top line, the viewer's own briefs (proposal 1: one to finish, or one whose
 * router started nothing), "Your projects in progress" (features the viewer owns that need nothing from them) and
 * "Waiting for others" (documents the viewer gave a verdict on, with no outcome yet). Shapes and wording only, shared by the web
 * page and list_work, so both say the same. No database access, nothing logged.
 */
import { nothingStartedText, type NothingReason } from "./started-nothing-words.js";
import type { StripStage } from "./strip.js";
import type { WorkingMark } from "./working.js";
import {
  agentWorkingText,
  finishToStartText,
  heldAskText,
  type HoldFacts,
  lateVerdictAskText,
  namesText,
  nextAgentText,
  routerDecidingNowText,
  routerStartsSoonText,
  NEXT_IS_CHOSEN_TEXT,
  usuallyNextText,
  nextStageExpected,
  NOTHING_NEEDED_FROM_YOU_TEXT,
  YOUR_BRIEF_LEAD,
  YOUR_FEATURES_HEADING,
} from "./state.js";

/** One of the viewer's own briefs that asks them something. */
export interface OwnBrief {
  documentId: string;
  /** The feature's name: the brief's title without "Brief:". */
  name: string;
  pagePath: string;
  router: string;
  /** `finish`: not finished yet; `nothing`: finished, and its router's run started no agent. */
  briefAsk: "finish" | "nothing";
  /** For `finish`: the stage the loop starts with after the brief (the router's declared loop); null when none. */
  nextStageLabel: string | null;
  /** For `nothing`: why (#721 R16 4.1, started-nothing-words.ts). */
  nothingReason?: NothingReason;
  /** For `nothing`: the router run that took the finish (MCP get_run shows what it did). */
  routerRunId: string | null;
  updatedAt: Date;
}

/** One feature the viewer owns that is in progress and waits on nothing from them (a project, as the Projects tab). */
export interface MovingFeature {
  /** The project's id (an issue's workItemId, or the first set's id for work with no issue). */
  id: string;
  name: string;
  /** The first stage's set name, in grey under the name; null when it is the name already. */
  setName: string | null;
  /** The project view. */
  href: string;
  /** The project's stages up to the current one: done and current, never the stages still to come. */
  stages: StripStage[];
  /** Who it is with or waits on, in the project view's words. */
  waitingOn: string;
  /** The current stage's document: "Open <stage>". Null when the viewer cannot read one. */
  open: { stage: string; pagePath: string } | null;
  /** An agent working on the feature now (#721 CG): who, since when, and whether it is its router deciding. */
  nextStage?: NextStageWork | null;
  /**
   * A finished brief of the viewer's still with its router, before it started an agent (#721 recovery 3): "Take it
   * back" on the row (the feature's id is the brief's document id). Left out otherwise.
   */
  canTakeBack?: boolean;
  /**
   * Mark project done is the viewer's to use on the card (#721 R6-1), as on the project page: the whole project's
   * wrap-up, whatever is still open in it. `complete` is the target complete_work takes for it: `work` (the project
   * id of work with no issue) or `issue` (its ref, such as jira:PROJ-1; the project id is the issue's workItemId).
   * Both left out otherwise.
   */
  canComplete?: true;
  complete?: { work: string } | { issue: string };
  updatedAt: Date;
}

/**
 * An agent working on a stage's set now (a live WorkingMark, #721 CG), as Waiting for me says it: its router deciding
 * what starts next, its own writer revising it, or another agent (one the router started) on the next stage. Names and
 * a start time only: never what the agent will produce.
 */
export interface NextStageWork {
  agentName: string;
  startedAt: Date | string;
  kind: "deciding" | "next" | "revising";
}

/**
 * The live mark as NextStageWork (working.ts `stage`: what the run tree says, never a name match): null when no agent
 * is working now (none, or the newest run failed), and null once the agent the router started has written the next
 * document (the line is for the wait until it exists). The agent named is the top-level run's, with its start time.
 */
export function nextStageOf(mark: WorkingMark | null | undefined): NextStageWork | null {
  if (!mark || mark.status === "failed" || !mark.stage) return null;
  const { kind, agentName, startedAt, published } = mark.stage;
  if (kind === "next" && published) return null;
  return { agentName, startedAt, kind };
}

/**
 * The live line, in the state line's own sentences (#721 critique: one author, state.ts), without the full stop:
 * "Choosing what starts next…", "loop-critic is writing the next stage · started 3 min ago", or, for
 * the set's own writer, "pm-writer is working · started 3 min ago". Shared by the page and list_work.
 */
export function nextStageText(w: NextStageWork, now: Date): string {
  const at = { name: w.agentName, startedAt: new Date(w.startedAt) };
  const sentence =
    w.kind === "deciding"
      ? // E5's one wording while a router's run is going (#721 K1), on the document, Work and Projects alike.
        routerDecidingNowText()
      : w.kind === "next"
        ? nextAgentText({ ...at, stage: null }, now)
        : agentWorkingText(at, now);
  // A meta line's part (" · " between parts) drops the sentence's full stop.
  return sentence.replace(/\.$/u, "");
}

/**
 * A brief's row on Waiting for me, after the lead: "Finish it to start the loop (next: Directions)", or for a hand-off
 * that started nothing, "<router> ran and started no agent" (a meta line's part: no full stop).
 */
export const briefAskText = (
  b: Pick<OwnBrief, "briefAsk" | "router" | "nextStageLabel"> & { nothingReason?: NothingReason },
): string => (b.briefAsk === "finish" ? finishToStartText(b.nextStageLabel) : nothingStartedText(b.nothingReason)); // #721 R16 4.1
/** The brief row's name: "Your brief: gift messages on orders". */
export const briefRowName = (name: string): string => `${YOUR_BRIEF_LEAD}${name}`;

/** One document the viewer gave a verdict on (current version) that has no outcome yet and asks nothing of them. */
export interface ReviewedByMe {
  documentId: string;
  title: string;
  /** The set or feature name, in grey; null outside a set. */
  setName: string | null;
  /** The link's text (stage-title.ts docLinkText): "<feature> · <title>", or the title when it holds the feature. */
  linkText?: string;
  pagePath: string;
  verdict: "approved" | "changes_requested";
  version: number;
  /** The other reviewers: who approved, who asked for changes, who still owes a verdict (names). */
  approvedBy: string[];
  requestedBy: string[];
  waitingFor: string[];
  /** The router review actions reach (named only when routing would run it); null for none. */
  router: string | null;
  /** The last verdict is in and its router waits out the settle window (review-routing/settle.ts): not started yet. */
  routerStartsSoon?: boolean;
  /** An agent working on the document's set now (#721 CG): said instead of the other reviewers' verdicts. */
  nextStage?: NextStageWork | null;
  /**
   * What usually follows in its router's declared loop (#721 change 7 item 7; state.ts usuallyNextText), redacted
   * against the router's secret values; absent without one. Never a promise.
   */
  usuallyNext?: string | null;
  updatedAt: Date;
}

/**
 * A late verdict change that asks the viewer (#721 recovery 2, late-verdicts.ts): a reviewer of an input changed their
 * verdict after the document written from it was started. The viewer owns that document or the input.
 */
export interface LateVerdictAsk {
  /** The input's reviewer id: what a send takes (inputThreadIds), and the row's key. */
  id: string;
  /** The document written from the input, which does not see the change. */
  documentId: string;
  title: string;
  pagePath: string;
  reviewer: string;
  changedTo: "approved" | "changes_requested";
  inputDocumentId: string;
  /** Send on: the viewer owns the document and a send to its agent is possible now. */
  canSend: boolean;
  updatedAt: Date;
}

/** Its row: "<Reviewer> changed their verdict to request changes after <document> was started". */
export const lateVerdictRowText = (a: Pick<LateVerdictAsk, "reviewer" | "changedTo" | "title">): string =>
  lateVerdictAskText(a.reviewer, a.changedTo, a.title);

/**
 * A document of the viewer's on hold (#721 hold and rerun, work/held.ts): an input changed after it was written, and
 * its owner decides. Only the owner is asked; other writers see the actions on its page.
 */
export interface HeldAsk {
  documentId: string;
  /** Its name in the ask: its set's stage label, else its title. */
  name: string;
  /** `name` is a stage label ("the Critique" in the rewrite's confirm). */
  stage?: true;
  /** Its agent's budget group, beside a rewrite the viewer may start; null otherwise. */
  budgetGroup?: string | null;
  pagePath: string;
  /** The hold as the owner may see it (titles of inputs they read). */
  hold: HoldFacts;
  /** The agent a rewrite starts; null when it has none. */
  agent: string | null;
  /** Rewrite with <agent>: a send to its agent is possible now. */
  canRewrite: boolean;
  /** Its current version (Review as is asks about it). */
  version: number;
  /**
   * Its project's Mark project done (#721 R16 4.6), as the feature card offers it: while a stage is on hold the card
   * gives way to this item, so the wrap-up comes with it. `projectId` and `projectName` name the project; `complete` is
   * the target complete_work takes (MovingFeature.complete). Left out when it does not apply.
   */
  canComplete?: true;
  complete?: { work: string } | { issue: string };
  projectId?: string;
  projectName?: string;
  updatedAt: Date;
}

/** Its row: "<name> is on hold: <input> changed. Rewrite it, or send it to review as is?" */
export const heldRowText = (a: Pick<HeldAsk, "name" | "hold">): string => heldAskText(a.name, a.hold);

export interface WaitingSummary {
  /** What needs the viewer: the Waiting for me rows (the tab's count). */
  needs: number;
  /**
   * The viewer's own briefs that ask them something (#721 proposal 1, briefs.ts): one to finish, or one whose router
   * started nothing. Counted in the top line beside `needs`; shown below the waiting rows (review asks first).
   */
  briefs: OwnBrief[];
  /** Late verdict changes asking the viewer (#721 recovery 2). Counted in the top line beside `needs`. */
  lateVerdicts?: LateVerdictAsk[];
  /** The viewer's documents on hold (#721 hold and rerun). Counted in the top line beside `needs`. */
  held?: HeldAsk[];
  /** The newest of them: its title and when it was asked. */
  newest: { title: string; askedAt: Date } | null;
  /** Newest activity first; the page shows MOVING_SHOWN, then "Show all". */
  moving: MovingFeature[];
  /** Newest first; the page shows MOVING_SHOWN, then "Show all". */
  reviewed: ReviewedByMe[];
  /**
   * Reviews the viewer was still asked for when a person stopped or finished their work (#721 R6-4), closed in the
   * last CLOSED_REVIEW_DAYS days by someone else: told, never counted (nothing is asked of them). Newest first.
   */
  closed?: ClosedReview[];
}

/** How long a review closed with its work stays on Waiting for me's "No longer needed" (#721 R6-4). */
export const CLOSED_REVIEW_DAYS = 7;

/** The heading of the reviews closed with their work, on Waiting for me (#721 R6-4). */
export const CLOSED_REVIEWS_HEADING = "No longer needed";
/** The line under it, shown while it is folded shut (#721 4d). */
export const CLOSED_REVIEWS_NOTE = "Reviews whose work was stopped or marked done. Nothing to do.";

/** A review the viewer still owed when its work was stopped or marked done by someone else (#721 R6-4). */
export interface ClosedReview {
  documentId: string;
  title: string;
  /** The link's text (stage-title.ts docLinkText): "<feature> · <title>", or the title when it holds the feature. */
  linkText: string;
  pagePath: string;
  /** How its work ended: stopped, or marked done (Finished). */
  workState: "stopped" | "completed";
  /** Who ended it (a name). */
  closedBy: string;
  closedAt: Date;
}

/** "Closed by Dana Owner; your review is no longer needed." (the row's line under its link). */
export const closedReviewDetailText = (closedBy: string): string =>
  `Closed by ${closedBy}; your review is no longer needed.`;
/** "gift receipts · Critique: closed by Dana Owner; your review is no longer needed." (list_work's closedText). */
export const closedReviewText = (c: Pick<ClosedReview, "linkText" | "closedBy">): string =>
  `${c.linkText}: closed by ${c.closedBy}; your review is no longer needed.`;

/**
 * Whether the index opens on Waiting for me: something asks the viewer, or one of the quiet sections has rows (they
 * are seen only there). Otherwise it opens on Active. The page and the server's first frame share this rule.
 */
export function landsOnWaiting(list: {
  counts: { waiting: number };
  summary?:
    | {
        moving: readonly unknown[];
        reviewed: readonly unknown[];
        briefs?: readonly unknown[];
        lateVerdicts?: readonly unknown[];
        held?: readonly unknown[];
        closed?: readonly unknown[];
      }
    | undefined;
}): boolean {
  return (
    list.counts.waiting > 0 ||
    (list.summary?.briefs?.length ?? 0) > 0 ||
    (list.summary?.lateVerdicts?.length ?? 0) > 0 ||
    (list.summary?.held?.length ?? 0) > 0 ||
    (list.summary?.moving.length ?? 0) > 0 ||
    (list.summary?.reviewed.length ?? 0) > 0 ||
    // A review closed with its work is told there (#721 R6-4).
    (list.summary?.closed?.length ?? 0) > 0
  );
}

/** Rows each section shows before "Show all (n)". */
export const MOVING_SHOWN = 5;
/** The sections' headings. */
export const MOVING_HEADING = YOUR_FEATURES_HEADING;
/** Beside MOVING_HEADING on its line, quieter (#721 E8): never a second line, never an icon. */
export const MOVING_NOTE = NOTHING_NEEDED_FROM_YOU_TEXT;
export const REVIEWED_HEADING = "Waiting for others";
/** The muted end of a feature row: nothing is asked of the viewer (no tick: it is not done). */
export const NOTHING_FOR_YOU_TEXT = "Nothing for you to do";

/** How long ago, as the page's comments say it: "just now", "5m", "3h", "2d", then the date. */
export function ageText(at: Date, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
  return at.toISOString().slice(0, 10);
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * How many things need the viewer (#721 E1): the waiting rows, their own briefs, late verdict changes and their
 * documents on hold. The one count for the tab's badge, the items listed under it and the top line's "N things need
 * you".
 */
export function waitingCount(s: {
  needs: number;
  briefs?: readonly unknown[];
  lateVerdicts?: readonly unknown[];
  held?: readonly unknown[];
}): number {
  return s.needs + (s.briefs?.length ?? 0) + (s.lateVerdicts?.length ?? 0) + (s.held?.length ?? 0);
}

/**
 * The top line: "2 things need you: your brief to finish and 1 more. Newest: Proposal, 3h. 2 of your projects are in
 * progress; 1 document you reviewed is waiting for others." Each part is left out when it is 0; with nothing waiting,
 * "Nothing needs you right now." The second sentence never says the projects are the things that need the viewer.
 */
export function waitingSummaryText(
  s: {
    needs: number;
    newest: { title: string; askedAt: Date } | null;
    moving: readonly unknown[];
    reviewed: readonly unknown[];
    briefs?: readonly Pick<OwnBrief, "briefAsk">[];
    lateVerdicts?: readonly unknown[];
    held?: readonly unknown[];
  },
  now: Date,
): string {
  const briefs = s.briefs ?? [];
  // Late verdict changes (#721 recovery 2) need the viewer as the waiting rows do: counted with them.
  const total = waitingCount(s);
  const others = total - briefs.length;
  const newest = s.newest ? ` Newest: ${s.newest.title}, ${ageText(s.newest.askedAt, now)}.` : "";
  // The viewer's own briefs are named first (#721 critique: counted, so the landing never says nothing needs them).
  const briefPart =
    briefs.length === 0
      ? ""
      : briefs.length === 1
        ? briefs[0].briefAsk === "finish"
          ? "your brief to finish"
          : // Its router's run ended without a start (the row says "<router> started nothing"): the ask is its action.
            "your brief to hand again"
        : `${briefs.length} of your briefs`;
  const head =
    total === 0
      ? "Nothing needs you right now."
      : briefPart
        ? `${count(total, "thing needs", "things need")} you: ${briefPart}${others ? ` and ${others} more` : ""}.${newest}`
        : `${count(total, "thing needs", "things need")} you.${newest}`;
  const parts = [
    ...(s.moving.length
      ? [`${count(s.moving.length, "of your projects is", "of your projects are")} in progress`]
      : []),
    ...(s.reviewed.length
      ? [`${count(s.reviewed.length, "document you reviewed is", "documents you reviewed are")} waiting for others`]
      : []),
  ];
  if (parts.length === 0) return head;
  const tail = parts.join("; ");
  return `${head} ${tail.charAt(0).toUpperCase()}${tail.slice(1)}.`;
}

/** "You approved v3" / "You requested changes on v3". */
export const myVerdictText = (verdict: ReviewedByMe["verdict"], version: number): string =>
  verdict === "approved" ? `You approved v${version}` : `You requested changes on v${version}`;

/** The other reviewers' state, in the review panel's words: "Lee requested changes · waiting for Priya". */
type Others = Pick<
  ReviewedByMe,
  "approvedBy" | "requestedBy" | "waitingFor" | "router" | "routerStartsSoon" | "usuallyNext"
> &
  Partial<Pick<ReviewedByMe, "verdict">>;

export function othersStateText(r: Others): string {
  return [
    ...r.approvedBy.map((n) => `${n} approved`),
    ...r.requestedBy.map((n) => `${n} requested changes`),
    ...(r.waitingFor.length ? [`waiting for ${namesText(r.waitingFor)}`] : []),
  ].join(" · ");
}

/**
 * Once every verdict is in on a routed document: "<router> starts in about a minute." during the last verdict's settle
 * window, then "<router> decides what comes next." (never a promised agent).
 */
export const othersNextText = (r: Others): string =>
  [
    r.router && r.waitingFor.length === 0 ? (r.routerStartsSoon ? routerStartsSoonText() : NEXT_IS_CHOSEN_TEXT) : "",
    // The same line as the review panel and review_document's result (#721 change 7 item 7).
    // Only while a next stage can follow (SC7): never on a row that was sent back (P2).
    r.usuallyNext &&
    nextStageExpected({ changesRequested: r.requestedBy.length > 0 || r.verdict === "changes_requested" })
      ? usuallyNextText(r.usuallyNext)
      : "",
  ]
    .filter(Boolean)
    .join(" ");
