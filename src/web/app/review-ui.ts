/**
 * The review banner (under the title) and the Review tab, shared by the Markdown page and the design
 * page. Names and notes are set as text (dom.ts). Actions are shown only to those allowed (`can`, from
 * the server). The newer-version flow (spec "Page"): the panel remembers the version the viewer read,
 * which follows the version the page shows (live updates show a newer one in place); when a newer one
 * is current but not shown (unsaved edits, a conflict) the verdict buttons become "Review vN"; when a
 * verdict loses the race the page says so inline, keeps the typed note, shows the changes and relabels
 * the buttons.
 */
import { NOTHING_STARTED_HELP, SEE_WHAT_HAPPENED_TEXT } from "../../core/work/started-nothing-words.js";
import { ApiError, errorMessage, type Api, type ReviewAction, type ReviewPayload, type ReviewState } from "./api.js";
import { relativeTime } from "./comments.js";
import { append, clear, h } from "./dom.js";
import { detailBadge } from "./detail-badge.js";
import { liveSentence, liveTimeEl } from "./time.js";
import type { PlanSetPayload } from "../../core/plans/page-payload.js";
import { chooseStep, type ChooseStepState } from "./choose-ui.js";
import { reviewInFlux } from "./settle-watch.js";
import { icon, type IconName } from "./icons.js";
import {
  CARRIED_BANNER_LEAD,
  carriedEventText,
  REPLACED_BANNER_LEAD,
  reviewersApprovedText,
  offersSubmit,
  stateBadgeDetail,
} from "../../core/documents/review-state.js";
import { DRAFT_PART_OF_NOTE, draftPartOfText } from "../../core/documents/draft-part-of.js";
import { DISMISS_FLAG_HELP, DISMISS_FLAG_LABEL, REOPEN_PROJECT_TEXT } from "../../core/work/work-state-wording.js";
import type { InputChangesView } from "../../core/work/input-changes-view.js";
import {
  approveAndHandText,
  reopenMeaningText,
  finishHandsToText,
  usuallyNextText,
  nextStageExpected,
  LAST_REVIEWER_TITLE,
  lastApproveLineText,
  lastChangesLineText,
  lastReviewerText,
  namesText,
  lateNotePlaceholderText,
  noteAddedAfterText,
  noteAfterStartText,
  noteQueuedText,
  APPROVE_MEANING_TEXT,
  changesMeaningText,
  REJECT_MEANING_TEXT,
  routerNextText,
  routerStartsSoonText,
  ROUTING_REFUSAL_TEXT,
  afterVerdictText,
  allVerdictsInText,
  earlierNoteText,
  handAgainText,
  reopenLinesOf,
  handedToLabel,
  verdictChangeLateText,
  noRewriteText,
  REVIEW_AS_IS_TEXT,
  reviewAsIsConfirmText,
  reviewerHoldText,
  REWRITE_CONFIRM_TEXT,
  rewriteConfirmText,
  forceOnHoldText,
  rewriteWithText,
  verdictChangedAfterText,
  STOP_THE_WORK_TEXT,
  stopTheWorkConfirmText,
  stopTheWorkExplainText,
  TAKE_BACK_REFUSED_TEXT,
  TAKE_BACK_TEXT,
  takeBackHintText,
  EDIT_REVIEWERS_EXPLAIN_TEXT,
  earlierVerdictText,
  LAST_STAGE_TEXT,
  forceExplainText,
  MARK_REPLACED_EXPLAIN_TEXT,
  reopenedByText,
  verdictChangeText,
  verdictChangeAnswerText,
  stageFromText,
  doThisAfterText,
  dependentHoldText,
  routerDecidingNowText,
  NEXT_IS_CHOSEN_TEXT,
  decisionDetailText,
  routedToDetailText,
  stateTone,
  CHANGE_WINDOW_LABEL,
  finishAndHandText,
  CHANGES_HINT,
  handedToText,
  handedWithGroupText,
} from "../../core/work/state.js";
import {
  ADD_TO_BRIEF_TEXT,
  finishProjectRunningText,
  KEEP_GOING_TEXT,
  keepGoingText,
  KEPT_RUNNING_TEXT,
  redoneHistoryText,
  finishThenHistoryText,
  finishAsksFirstLabel,
  finishAsksFirstText,
  redoneText,
  REDO_BUTTON_TEXT,
  REDO_FROM_TEXT,
  redoText,
  startOverButtonText,
  startOverText,
} from "../../core/documents/brief-addition-words.js";
import { helpLink } from "./help-link.js";
import { inputChangedFlag } from "./input-changed-popover.js";
import { explainToggle } from "./explain-fold.js";

/**
 * The state chip: core's badge wording, with an agent's level and tier read after it and shown on hover. It stays on
 * one line (#721 CI): a long one ("Carried into <title>") is cut with an ellipsis and its whole text is the
 * title attribute, the same as the visible text, so the accessible name is unchanged. A chip with a detail keeps its
 * CSS tip instead (detail-badge.ts).
 */
function badgeChip(r: ReviewPayload): HTMLSpanElement {
  // A brief handed to its router: what the hand-off did, never Finished's "didn't go through review" (#721 E-3).
  const handed = r.state === "finished" && r.routing?.handoff ? (r.stateLine?.sentence ?? null) : undefined;
  const detail = handed !== undefined ? handed : stateBadgeDetail(r.state, r.acceptedByAgent);
  const text = badgeText(r);
  // Its colour is the state line's (#721 R15 SC3): a hand-off that started nothing is amber, never Finished's green.
  const tone = r.stateLine?.tone ?? stateTone(r.state);
  const chip = detailBadge(`chip review-chip state-${r.state} tone-${tone}`, text, detail);
  if (!detail) chip.title = text;
  return chip;
}
import {
  badgeText,
  bannerTail,
  cardToneOf,
  bannerText,
  pillParts,
  verdictCountsText,
  documentIdOf,
  evidenceText,
  eventText,
  inputChangedDetail,
  inputChangedText,
  runFailedText,
  stateControls,
  ASK_TO_REOPEN,
  openRebuiltText,
  openEarlierText,
  rebuiltFromText,
  REBUILT_ROUTE_TEXT,
  REBUILT_ROUTE_PENDING_TEXT,
  NOTE_FOLD_CHARS,
  REVIEWERS_SHOWN,
  reviewerOrder,
  SHOW_FEWER_TEXT,
  showAllReviewersText,
  redoAskedText,
  ASK_TO_UNLOCK_BELOW,
  approvedChangeWindowText,
  changeWindowOpen,
  reviewerMayUnlock,
  askToReopen,
  REJECT_EXPLAIN,
  REJECTED_NOTE,
  OPTION_REJECT_EXPLAIN,
  OPTION_REJECTED_NOTE,
  alternativeSets,
  approveAloneNote,
  chooseCandidates,
  finishedRepublishText,
  startsReview,
  choiceResult,
  type ChooseCandidate,
  type SetKind,
  isLockedState,
  isLockedReview,
  isReopenCopy,
  lockBannerText,
  matchesQuery,
  lastApproveRouter,
  approveStartsNextStage,
  myCurrentVerdict,
  myVerdictVersion,
  newerNote,
  PICKER,
  pendingLines,
  raceNote,
  reviewerChip,
  verdictControls,
} from "./review-model.js";

/** A job's refusal code in plain words: core's one wording, also MCP's (#721 R15 SC6). */
const ROUTING_REFUSAL = ROUTING_REFUSAL_TEXT;

/** The Routing log's heading, which "See what <router> did" brings into view. */
export const ROUTING_HEADING_ID = "rv-routing";

/** A routed action's outcome, in the Routing log and the finished card alike. */
export const routingStartedText = (agent: string): string => `Started ${agent}`;
export const routingNothingText = (): string => "Nothing started.";
/** A job that started nothing while reviewers were still to give a verdict on that version. */
/** A Routing log entry, said as what happened then (#721 R7-8): never "is waiting for" someone who has since answered. */
export const routingWaitingText = (names: readonly string[]): string => `Waited for ${namesText(names)}.`;
/** The Routing details' line for a job that started nothing: who it waited for, or that it started no agent. */
const waitedDetail = (router: string, who: readonly string[] | undefined): string =>
  decisionDetailText(router, who?.length ? { kind: "waiting", who } : { kind: "nothing" });
export { allVerdictsInText };
/** The review panel's owner section (#721 S): everyday actions first, then the weightier ones, each explained. */
export const OWNER_ACTIONS = "Owner actions";
/** Force approve's line on a document without a router; with one, forceExplainText names it (#721 D3). */
export const FORCE_EXPLAIN = forceExplainText(false);
export const ARCHIVE_EXPLAIN = "Makes it read-only and takes it out of the document lists; you can unarchive it later.";
export const GATE_MAKE_EXPLAIN = "Makes the whole set a gate: a person closes it, or an agent at or above its tier.";
export const GATE_REMOVE_EXPLAIN =
  "The set is a gate: a person closes it, or an agent at or above its tier; no agent can finish it.";
/** What Mark finished does on a document with a router (Review tab card and the finish step). */
export const finishHandoffText = (): string => `Marking it finished sends it on. ${NEXT_IS_CHOSEN_TEXT}`;
/** The verdict note box once the viewer's verdict on the current version is in: what it adds the note to. */
export const addNoteLabel = (mine: "approved" | "changes_requested"): string =>
  mine === "approved" ? "Add a note to your approval" : "Add a note to your change request";
/** Under a reviewer in the Reviewers list: their comments since the current version was published. */
export const leftCommentsText = (n: number): string => `Left ${n} ${n === 1 ? "comment" : "comments"} on this version`;
export const SAVE_NOTE = "Save note";
export const NOTE_NOT_SAVED = "Not saved";
export const NOTE_SAVED = "Note saved";
/**
 * The note box's visible label before a verdict (#721 RQ), also the last reviewer's note box: Approve sends it, and
 * Request changes sends it as the reason (an empty box opens "What needs to change?" instead).
 */
export const VERDICT_NOTE_LABEL = "Your note (optional): sent with your verdict";
/** Request changes asks what needs to change before anything is recorded. */
export const CHANGES_TITLE = "What needs to change?";
export const SEND_CHANGES = "Send request for changes";
/** Grows a text box to show all of its text (no hidden first lines); never shrinks below its rows. */
function fitToText(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  if (el.scrollHeight > el.clientHeight) el.style.height = `${el.scrollHeight + 2}px`;
}
/** The finished card once its hand-off has been asked for ROUTING_POLLS times without an outcome. */
export const ROUTING_NO_OUTCOME = "No outcome yet; reload to check.";
/** One alternative finished while another of its group is still open: the group goes to the router as one. */
export const groupWaitText = (): string =>
  "It is sent on with the rest of its group, once the other alternatives are finished";
/** How long after a finish a missing routing job still reads as "deciding" (the hook has not claimed it yet). */
const ROUTING_FRESH_MS = 60_000;

/** How often, and how many times, a finished card asks again while its routing outcome has not arrived. */
const ROUTING_POLL_MS = 3000;
/** The settle window's asks (watchSettle): every 15 s, for up to 3 minutes. */
const SETTLE_POLL_MS = 15_000;
/** About ten minutes: the settle window, then the router deciding and starting the next stage (#721 R7-8). */
const SETTLE_POLLS = 40;
const ROUTING_POLLS = 20;

/** A job waiting for, or taken by, the work's one router run at a time (review-routing/queue.ts). */
const ROUTING_WAIT: Record<string, string> = {
  queued: "Waiting: the router is still working on this; it will take this next.",
  combined: "Routed together with the other actions that waited.",
};

/** The review panel's button styles (styles.css, under .rv-panel / .review-banner). */
type ButtonVariant = "primary" | "tonal" | "neutral" | "danger";

export interface ReviewHost {
  api: Api;
  banner: HTMLElement;
  panel: HTMLElement;
  showReviewTab(): void;
  showChanges(from: number, to: number): void;
  loadLatest(): Promise<void>;
  /** Opens the Comments panel showing only the threads holding `commentIds` (a reviewer's, on this version). */
  showCommentsBy?(by: { name: string; commentIds: readonly string[]; total: number }): void;
  /**
   * Locked (approved or archived) changed, or is first known (called once from the constructor), or
   * a locked state changed word (approved to archived and back).
   */
  onLock(locked: boolean, state: ReviewState): void;
  onState(state: ReviewState): void;
  /** The plan's documents (the plan bar's), for "Choose this option"; none outside a plan. */
  planDocuments?(): PlanSetPayload["documents"];
  /** The kind of set the plan bar shows (a native option set's "options"); "plan" when absent. */
  planKind?(): SetKind;
  /** The banner at the top of the page, shown while the document is locked (lockBannerText); hidden otherwise. */
  lockBanner?: HTMLElement;
  /** The linked agent's name the page may show (DocumentPayload.document.agentName), or null. */
  agentName?(): string | null;
  /** The project page the document is a stage of (its crumbs' project), or null: ended work links Reopen project there. */
  projectHref?(): string | null;
  /**
   * The Input changed popover's lines (a signed-in member, not on a share link): the flag is then the work index's
   * chip and popover, with Dismiss flag in its footer. Absent: the flag is a line of text.
   */
  inputChanges?: { documentId: string; load(): Promise<InputChangesView> };
  /**
   * Puts the cursor at the end of the document's text, ready to edit (#721 R6-8, Add to the brief). Absent where the
   * page has no text editor: the button is then left out and the line alone says how.
   */
  editDocument?(): void;
}

type Form =
  "none" | "submit" | "force" | "reject" | "choose" | "reopen" | "archive" | "finish" | "replace" | "stop_handoff";

const TOO_LATE_KEY = (finishId: string) => `wardby.tooLate.dismissed:${finishId}`;

/** Whether the too-late line of the hand-off with this finish event was dismissed in this browser (#721 R16 P8). */
function tooLateDismissed(finishId: string): boolean {
  try {
    return localStorage.getItem(TOO_LATE_KEY(finishId)) === "1";
  } catch {
    return false;
  }
}

function keepTooLateDismissed(finishId: string): void {
  try {
    localStorage.setItem(TOO_LATE_KEY(finishId), "1");
  } catch {
    /* not kept: dismissed on this page only */
  }
}

export class ReviewPanel {
  private review: ReviewPayload;
  private read: number;
  private note = "";
  /** The note box holds text the viewer typed (this.note) rather than their verdict's saved note. */
  private noteTyped = false;
  /** Save note just succeeded: "Note saved" until the box is typed in again. */
  private noteSaved = false;
  /** Request changes is open: the "What needs to change?" step, nothing recorded until Send. */
  private changesOpen = false;
  /** Opening Request changes cleared the box of the viewer's saved note (nothing typed to carry in). */
  private changesCleared = false;
  /** Approve as the last verdict owed on a routed document is open (#721 LN): nothing recorded until Approve and hand. */
  /** The force note as typed: kept across re-renders (a failed force keeps it). */
  private forceNote = "";
  /** The reject note as typed: kept across re-renders (a failed reject keeps it). */
  private rejectNote = "";
  /** The Mark finished note and the Mark replaced by… target as typed: kept across re-renders. */
  private finishNote = "";
  /** The stage the finish step's redo builds again from (a set id of routing.finishStages); null: the current one. */
  private redoFrom: string | null = null;
  private replaceBy = "";
  /** The documents ticked in the "Choose this option" checklist (ids), and its optional note. */
  private chooseState: ChooseStepState = { ticks: new Set(), note: "" };
  /** What the last choice made here did, shown in the next-step card until the next action. */
  private lastChoice: string | null = null;
  private raced: { verdict: "approve" | "request_changes" } | null = null;
  private form: Form = "none";
  /** The step drawn last (#721 4f): a step newly shown takes focus; one just closed gives it back to its opener. */
  private shownForm: Form = "none";
  /** The words of the button that opened the open step, to focus it again when the step closes. */
  private stepOpener: string | null = null;
  /** Show all N reviewers was chosen: the list stays open across live redraws until Show fewer. */
  private reviewersOpen = false;
  /** Reviewers (by id) whose long note was opened with more. */
  private readonly notesOpen = new Set<string>();
  private picked = new Set<string>();
  private approver = "";
  private candidates: { ref: string; name: string; member: boolean }[] | null = null;
  /** The picker's search, kept across re-renders. */
  private query = "";
  /** A comment link made from the picker: its URL is answered once, so it is kept until the picker closes. */
  private newLink: string | null = null;
  private copied = false;
  private busy = false;
  private error = "";
  private wasLocked: boolean;
  /** The Input changed chip, kept across renders (an open popover stays open) while its flagged inputs and Dismiss do. */
  private inputFlag: { key: string; el: HTMLElement } | null = null;
  /** The finished card waiting for its routing outcome: the event it waits for, and how often it asked again. */
  private routingWatch: { eventId: string; count: number } | null = null;
  private routingTimer: ReturnType<typeof setTimeout> | undefined;
  /** Asks again while the last verdict's router waits out its settle window, so the card says when it started. */
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private settleAsks = 0;
  /** Take it back was pressed on this page: its "too late" reason is then an answer (#721 R7-6). */
  private takeBackTried = false;
  /** The too-late line was shown on this page (it then stays), or was dismissed (#721 R16 P8). */
  private tooLateDismissed: string | null = null;

  constructor(
    private readonly host: ReviewHost,
    review: ReviewPayload,
    readVersion: number,
  ) {
    this.review = review;
    this.read = readVersion;
    this.wasLocked = isLockedReview(review);
    host.onState(review.state);
    host.onLock(this.wasLocked, review.state);
    this.render();
    if (reviewInFlux(review)) this.watchSettle();
  }

  get locked(): boolean {
    return isLockedReview(this.review);
  }

  /** The review as the panel shows it now (the page header's role words read it). */
  get current(): ReviewPayload {
    return this.review;
  }

  apply(review: ReviewPayload): void {
    const before = this.review.state;
    this.review = review;
    // A reopen's copy of the version read holds the same content: it counts as read.
    if (isReopenCopy(review, this.read, review.currentVersion)) this.read = review.currentVersion;
    this.host.onState(review.state);
    if (this.locked !== this.wasLocked || (this.locked && review.state !== before)) {
      this.wasLocked = this.locked;
      this.host.onLock(this.locked, review.state);
    }
    this.render();
    // A state that changes elsewhere (a router about to run, deciding, starting the next stage): ask again until it
    // settles, so the line moves on without a reload (#721 R7-8).
    if (reviewInFlux(review)) this.watchSettle();
    else this.settleAsks = 0;
  }

  /** The viewer published this version themselves: they have read it. */
  markRead(n: number): void {
    this.read = n;
    this.render();
  }

  /** The page now shows this version (a live update loaded it in place): it counts as read. */
  showing(n: number): void {
    if (n === this.read) return;
    this.read = n;
    this.render();
  }

  private render(): void {
    this.renderBanner();
    this.renderLockBanner();
    this.renderPanel();
  }

  /** The lock banner's Reopen project (ended work with a project page): then the page's one reopen (#721 R15 1.4). */
  private bannerProjectHref(): string | null {
    const r = this.review;
    return r.workEnded && !r.workRebuilt ? (this.host.projectHref?.() ?? null) : null;
  }

  /**
   * Done work (#721 R16 1.2): approved and marked done, or the last stage approved once its change window has shut.
   * Nothing more changes it from this panel: the card is its one sentence and Your review one line.
   */
  private doneWork(): boolean {
    const r = this.review;
    if (r.state !== "approved" || r.acceptedByAgent || changeWindowOpen(r)) return false;
    return r.workEnded === "completed" || (r.routing?.lastStage === true && !r.workEnded);
  }

  /**
   * Why a locked page can't be edited, at the top of the page, and the way out when the viewer has one: Reopen
   * for review opens the Review tab's confirm step (never a reopen in one click); Unarchive is the same action as
   * the Archived card's.
   */
  private renderLockBanner(): void {
    const el = this.host.lockBanner;
    if (!el) return;
    const r = this.review;
    const b = lockBannerText({
      state: r.state,
      version: r.currentVersion,
      canAct: r.state === "archived" ? r.can.unarchive : r.can.reopen,
      agentName: this.host.agentName?.() ?? null,
      declinedBy: r.declinedBy ?? null,
      acceptedByAgent: r.acceptedByAgent ?? null,
      reviewerMayUnlock: reviewerMayUnlock(r),
      changeWindowOpen: changeWindowOpen(r),
      lastStage: r.routing?.lastStage === true,
      replacedBy: r.state === "replaced" ? (r.replacedBy ?? null) : null,
      ...(r.workEnded ? { workEnded: r.workEnded } : {}),
      ...(r.workRebuilt ? { rebuilt: true } : {}),
    });
    clear(el);
    el.hidden = b === null;
    // Stopped or done work, or a line whose tone has ended (cardToneOf, never its label), reads as over: the muted
    // tone, not the accent tint (#721 D-R16-8).
    el.classList.toggle(
      "tone-out",
      Boolean(r.workEnded) || (r.stateLine?.tone ? cardToneOf(r.stateLine.tone) === "out" : false),
    );
    if (!b) return;
    el.append(b.text);
    // Ended work: Reopen project, on the project page (#721 R15 1.4, D7), the one reopen of an ended project.
    const project = this.bannerProjectHref();
    if (project) el.append(" ", h("a", { class: "rv-reopen-project", attrs: { href: project } }, REOPEN_PROJECT_TEXT));
    // A stage a redo stopped: its new copy, once written (critic round 12).
    if (r.workRebuilt && r.rebuiltInto)
      el.append(" ", h("a", { attrs: { href: r.rebuiltInto.pagePath } }, openRebuiltText(r.rebuiltInto.title)));
    if (!b.action) return;
    const action = b.action;
    el.append(
      " ",
      h(
        "button",
        {
          type: "button",
          disabled: this.busy,
          onClick: () =>
            action.kind === "reopen"
              ? this.startReopen()
              : action.kind === "changes"
                ? this.startChanges()
                : void this.act({ action: "archive", archived: false }),
        },
        action.label,
      ),
      action.after,
    );
    // What reopening really does (#721 RO), beside the button.
    if (action.kind === "reopen") el.append(h("p", { class: "rv-explain muted" }, this.reopenMeaning()));
  }

  /** Reopen for review's one line (core work/state.ts reopenMeaningText): the banner and Owner actions say it. */
  private reopenMeaning(): string {
    const r = this.review;
    return reopenMeaningText(r);
  }

  /**
   * Opens the Review tab on the "Choose this option" step (the work index's Choose…), when the panel offers it: the
   * server allows the choice and there is something to reject. False otherwise (nothing opens).
   */
  startChoose(): boolean {
    if (this.review.can.choose !== true || this.chooseOptions().length === 0) return false;
    this.host.showReviewTab();
    this.open("choose");
    return true;
  }

  /**
   * Opens the Review tab on the last reviewer's note box, ready for "Approve and hand to <router>" (the work index's
   * Approve vN… for the last reviewer on a routed document, `?step=approve`; #721 R7-3: no separate step). False, and
   * nothing opens, when the viewer's Approve would not be the last one owed.
   */
  startApprove(): boolean {
    if (!this.review.can.review || lastApproveRouter(this.review) === null) return false;
    this.host.showReviewTab();
    this.render();
    this.host.panel.querySelector<HTMLTextAreaElement>("#rv-verdict-note")?.focus();
    return true;
  }

  /**
   * Opens the Review tab on the Request changes step (the lock banner's button for a reviewer whose Request changes
   * unlocks it, #721 R6-6), as the verdict box's own Request changes does with an empty box: never the saved note.
   */
  startChanges(): void {
    this.host.showReviewTab();
    if (myCurrentVerdict(this.review) !== "none" && (!this.noteTyped || this.note.trim() === "")) {
      this.note = "";
      this.noteTyped = true;
      this.changesCleared = true;
    }
    this.changesOpen = true;
    this.render();
    this.host.panel.querySelector<HTMLTextAreaElement>(".rv-changes textarea")?.focus();
  }

  /** Opens the Review tab on the Reopen for review confirm step (the lock banner's button). */
  startReopen(): void {
    this.host.showReviewTab();
    this.open("reopen");
  }

  /** The top bar's "Finish and hand to <router>" button, exactly when that action leads the draft card. */
  private topBarFinish(): HTMLElement | null {
    const router = this.finishLeadsCard();
    // During its confirm the step's own button is the one Finish (#721 R16 P7): never two identical buttons at once.
    if (!router || this.form === "finish") return null;
    return h(
      "button",
      {
        type: "button",
        class: "primary rb-finish",
        disabled: this.busy,
        onClick: () => {
          this.host.showReviewTab();
          this.open("finish");
        },
      },
      icon("finish"),
      this.finishLabel(),
    );
  }

  /**
   * The draft's finish action (#721 R16 I4): "Finish and send on" where finishing routes now; "Finish v<n>…"
   * where its step asks about a running project first, since Keep going hands nothing on.
   */
  private finishLabel(): string {
    return this.review.routing?.finishProject ? finishAsksFirstLabel(this.review.currentVersion) : finishAndHandText();
  }

  private renderBanner(): void {
    const r = this.review;
    const { banner } = this.host;
    clear(banner);
    // Ended work's class (critic round 13): its dot reads as stopped or done, never as the review state it ended in.
    banner.className = `review-banner state-${r.state} tone-${r.stateLine?.tone ?? stateTone(r.state)}${r.workEnded ? ` work-${r.workEnded}` : ""}`;
    // The state's length (the pill's first part), for its floor in a narrow top bar (styles.css): never cut.
    const parts = pillParts(r);
    banner.style.setProperty("--status-ch", String(parts[0]?.length ?? 0));
    // The review status sits in the top bar beside the title: the state and its progress, opening the Review tab.
    append(
      banner,
      h(
        "button",
        { type: "button", class: "rb-status", title: "Open the Review tab", onClick: () => this.host.showReviewTab() },
        // A dot in the state's colour (CSS), then the state and progress as one line, cut short with the full text on hover.
        // Its parts wrap out of sight from the end when the bar is narrow (styles.css): cut between parts, never mid-word.
        h(
          "span",
          { class: "rb-text", title: bannerText(r) },
          ...parts.map((part, i) => h("span", { class: "rb-part" }, i ? ` · ${part}` : part)),
        ),
        h("span", { class: "rb-more", aria: { hidden: "true" } }, "›"),
      ),
      r.can.review && r.currentVersion !== this.read && !this.raced
        ? h("span", { class: "rb-newer", role: "status" }, newerNote(this.read, r.currentVersion))
        : null,
      // A draft whose finish goes to a router: the finish is the page's next step, so it is a button in the top bar
      // beside the status (it opens the finish step in the Review tab, where the note and confirm are).
      this.topBarFinish(),
    );
    // A lost race is answered here, beside the changes the History tab now shows: the message, the note as typed
    // and the relabelled buttons (the Review tab shows the same), dropping down under the status.
    if (this.raced && r.can.review) {
      banner.append(
        h(
          "div",
          { class: "rb-drop" },
          h("div", { class: "rb-race", role: "alert" }, raceNote(this.raced.verdict, this.read)),
          this.verdictBox(),
        ),
      );
    }
  }

  private renderPanel(): void {
    const r = this.review;
    const { panel } = this.host;
    // Focus inside the Input changed popover survives the redraw (the chip is kept; see flagNotes).
    const active = panel.ownerDocument.activeElement;
    const keep = active instanceof HTMLElement && this.inputFlag?.el.contains(active) ? active : null;
    clear(panel);
    panel.classList.add("rv-panel");
    panel.append(
      h(
        "div",
        { class: "rv-state" },
        badgeChip(r),
        // The version and count as one piece beside the chip: it moves under the chip whole rather than leaving a
        // word alone on a line (layout check).
        h("span", { class: "rv-state-text" }, r.state === "approved" && r.forced ? bannerText(r) : bannerTail(r)),
        // What each state and action means (#721 D1): the help article, in a new tab.
        helpLink("document-review", "reviewing documents", "rv-help"),
      ),
    );
    // A document written from this one is on hold because of it (#721 E6): its own line, in its Work row's words,
    // linked to it, never inside this document's state (#721 R8-1).
    const dep = r.dependentHold;
    if (dep)
      panel.append(
        h(
          "div",
          { class: "rv-dependent-hold", role: "note" },
          h("a", { attrs: { href: dep.pagePath } }, dependentHoldText(dep.title, dep.owner, dep.rewriting)),
        ),
      );
    // A stage built again (critic round 13): said on its new copy, with the stopped one it replaced one click away.
    const from = r.rebuiltFrom;
    if (from)
      panel.append(
        h(
          "div",
          { class: "rv-rebuilt-from", role: "note" },
          rebuiltFromText(from.version),
          " ",
          h("a", { attrs: { href: from.pagePath } }, openEarlierText(from.title)),
        ),
      );
    if (this.error) panel.append(h("div", { class: "err tp-err", role: "alert" }, this.error));
    if (this.raced)
      panel.append(h("div", { class: "rv-race", role: "alert" }, raceNote(this.raced.verdict, this.read)));
    // A step (editing reviewers, force approve, reject, choose) has the panel to itself until it is confirmed or
    // cancelled: no verdict buttons, other actions, reviewers or history beside it.
    if (this.form !== "none") {
      panel.classList.add("rv-focused");
      const before = panel.childElementCount;
      if (this.form === "submit") panel.append(this.submitForm());
      if (this.form === "force") panel.append(this.forceForm());
      if (this.form === "reject") panel.append(this.rejectForm());
      if (this.form === "choose") panel.append(this.chooseForm());
      if (this.form === "reopen") panel.append(this.reopenForm());
      if (this.form === "archive") panel.append(this.archiveForm());
      if (this.form === "finish") panel.append(this.finishForm());
      if (this.form === "replace") panel.append(this.replaceForm());
      if (this.form === "stop_handoff") panel.append(this.stopHandoffForm());
      const step = panel.children[before] as HTMLElement | undefined;
      if (step) {
        // Escape cancels a step, as its Cancel does (#721 4f).
        step.addEventListener("keydown", (e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          this.form = "none";
          this.render();
        });
        // A step just opened takes focus: its first field, else its heading (#721 4f). A redraw (a poll) keeps the
        // reader's place.
        if (this.shownForm !== this.form) {
          const target =
            step.querySelector<HTMLElement>("textarea, input, select") ?? step.querySelector<HTMLElement>("h3, h4");
          if (target && !target.matches("textarea, input, select")) target.tabIndex = -1;
          target?.focus();
        }
      }
      this.shownForm = this.form;
      return;
    }
    panel.classList.remove("rv-focused");
    // A step just closed: focus goes back to the button that opened it, found by its words (#721 4f).
    const closedFrom = this.shownForm !== "none" ? this.stepOpener : null;
    this.shownForm = "none";
    if (closedFrom)
      queueMicrotask(() => {
        const again = [...panel.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => b.textContent?.trim() === closedFrom,
        );
        again?.focus();
        this.stepOpener = null;
      });
    // Reviewers right under the next step (Review tab feedback): who is still to answer is seen without scrolling.
    panel.append(this.nextStep());
    // A hand-off that started nothing (#721 R16 4.1, designer step A): Routing right under the card, so "See what
    // happened" lands in view; otherwise it comes last.
    const routingFirst = r.state === "finished" && r.routing?.handoff?.nothing === true;
    if (routingFirst) this.routingSection(panel);
    panel.append(...this.flagNotes(), ...this.reviewersSection(), ...this.sections());
    if (keep?.isConnected) keep.focus({ preventScroll: true });
    // The chip was redrawn (its inputs changed): focus that was in the old one goes to the new chip.
    else if (keep && this.inputFlag && !keep.isConnected && this.inputFlag.el.isConnected)
      this.inputFlag.el.querySelector<HTMLElement>("button.ic-chip")?.focus({ preventScroll: true });
    if (r.events.length) {
      panel.append(
        h("h3", { class: "rv-heading" }, "History"),
        h(
          "ul",
          { class: "rv-events" },
          ...r.events.map((e) =>
            h(
              "li",
              {},
              liveTimeEl(e.createdAt, relativeTime, { class: "rv-when" }),
              e.carried
                ? ` ${e.actorName} ${carriedEventText(e.versionNumber, r.replacedBy?.carried ? r.replacedBy.title : null)}`
                : e.text
                  ? ` ${e.actorName} ${e.text}`
                  : ` ${e.actorName} ${eventText(e)} v${e.versionNumber}${redoneSuffix(r.routing?.redoneFinishes, e.id, e.then)}`,
              e.evidence ? h("div", { class: "rv-note rv-evidence" }, evidenceText(e.evidence)) : null,
              // A long note folds as under Reviewers (layout check): History does not repeat it in full.
              e.note ? this.reviewerNote(`event:${e.id}`, e.note) : null,
            ),
          ),
        ),
      );
    }
    if (!routingFirst) this.routingSection(panel);
  }

  /** "See what <router> did": the Routing log, where each run's outcome and started agents are listed. */
  private showRouting(): void {
    const heading = this.host.panel.querySelector(`#${ROUTING_HEADING_ID}`);
    if (heading instanceof HTMLElement) {
      heading.scrollIntoView({ block: "start" });
      heading.setAttribute("tabindex", "-1");
      heading.focus();
    }
  }

  /**
   * The Reviewers list (Review tab feedback): the people still to answer first (reviewerOrder), the first
   * REVIEWERS_SHOWN of a longer list with Show all N reviewers (kept open across live redraws), then the final approver.
   */
  private reviewersSection(): HTMLElement[] {
    const r = this.review;
    if (!r.reviewers.length)
      return r.finalApprover ? [h("div", { class: "rv-final" }, `Final approver: ${r.finalApprover.name}`)] : [];
    const list = h("ul", { class: "rv-reviewers", aria: { label: "Reviewers" } });
    const ordered = reviewerOrder(r.reviewers);
    const folded = ordered.length > REVIEWERS_SHOWN && !this.reviewersOpen;
    for (const x of folded ? ordered.slice(0, REVIEWERS_SHOWN) : ordered) {
      list.append(
        h(
          "li",
          {},
          h("span", { class: "rv-name" }, x.name),
          h("span", { class: `chip verdict-${x.verdict}${x.current ? "" : " older"}` }, reviewerChip(x)),
          // No verdict here yet, but one on an input (#721 E5): where it is, never a bare "No verdict yet".
          x.note ? this.reviewerNote(x.id, x.note) : null,
          // A note saved after the document written from this one was started (#721 change 2): it did not reach it.
          x.note && x.noteLate ? h("div", { class: "rv-note-late muted" }, noteAddedAfterText(x.noteLate)) : null,
          // A verdict changed after it was started (#721 recovery 2): that document does not see the change.
          x.verdictLate ? h("div", { class: "rv-note-late muted" }, verdictChangedAfterText(x.verdictLate)) : null,
          // Their comments beside their verdict: a link to the Comments panel showing only their threads.
          x.commentIds?.length
            ? this.host.showCommentsBy
              ? h(
                  "button",
                  {
                    type: "button",
                    class: "link rv-comments",
                    onClick: () =>
                      this.host.showCommentsBy?.({
                        name: x.name,
                        commentIds: x.commentIds ?? [],
                        total: x.commentCount ?? x.commentIds?.length ?? 0,
                      }),
                  },
                  leftCommentsText(x.commentCount ?? x.commentIds.length),
                )
              : h("div", { class: "rv-comments muted" }, leftCommentsText(x.commentCount ?? x.commentIds.length))
            : null,
        ),
      );
    }
    const toggle =
      ordered.length > REVIEWERS_SHOWN
        ? h(
            "button",
            {
              type: "button",
              class: "link rv-reviewers-toggle",
              aria: { expanded: String(!folded) },
              onClick: () => {
                this.reviewersOpen = folded;
                this.render();
              },
            },
            folded ? showAllReviewersText(ordered.length) : SHOW_FEWER_TEXT,
          )
        : null;
    return [
      h("h3", { class: "rv-heading" }, "Reviewers"),
      h("p", { class: "rv-counts muted" }, verdictCountsText(r.reviewers, !!r.workEnded)),
      list,
      ...(toggle ? [toggle] : []),
      ...(r.finalApprover ? [h("div", { class: "rv-final" }, `Final approver: ${r.finalApprover.name}`)] : []),
    ];
  }

  /** A reviewer's note: a long one shows its first lines and more, which opens it in place (kept across redraws). */
  private reviewerNote(id: string, note: string): HTMLElement {
    if (note.length <= NOTE_FOLD_CHARS) return h("div", { class: "rv-note" }, note);
    const open = this.notesOpen.has(id);
    return h(
      "div",
      { class: `rv-note${open ? "" : " clamped"}` },
      h("span", { class: "rv-note-text" }, note),
      h(
        "button",
        {
          type: "button",
          class: "link rv-note-more",
          aria: { expanded: String(open) },
          onClick: () => {
            if (open) this.notesOpen.delete(id);
            else this.notesOpen.add(id);
            this.render();
          },
        },
        open ? "less" : "more",
      ),
    );
  }

  /** Where review actions go: the router now, and for each recent action what it started or why it did not. */
  private routingSection(panel: HTMLElement): void {
    // None for a share-link guest: router and agent names stay inside the instance.
    if (!this.review.routing) return;
    const { router, jobs } = this.review.routing;
    panel.append(
      h("h3", { class: "rv-heading", attrs: { id: ROUTING_HEADING_ID } }, "Routing"),
      h(
        "div",
        { class: "rv-final" },
        router ? routedToDetailText(router.name) : "No router: review actions start nothing.",
      ),
    );
    // A stage a redo stopped (critic round 14): nothing more starts from it; its new copy is the one to work on.
    const r = this.review;
    if (r.workRebuilt)
      panel.append(
        h(
          "div",
          { class: "rv-rebuilt-route" },
          REBUILT_ROUTE_TEXT,
          " ",
          r.rebuiltInto
            ? h("a", { attrs: { href: r.rebuiltInto.pagePath } }, openRebuiltText(r.rebuiltInto.title))
            : REBUILT_ROUTE_PENDING_TEXT,
        ),
      );
    if (!jobs.length) return;
    panel.append(
      h(
        "ul",
        { class: "rv-events" },
        ...jobs.map((j) =>
          h(
            "li",
            {},
            liveTimeEl(j.at, relativeTime, { class: "rv-when" }),
            // A redo's ask, on the brief it was redone from (critic round 13): why this router ran.
            j.briefChanged
              ? h("div", { class: "rv-redo" }, ` ${redoAskedText(j.briefChanged.stage, j.briefChanged.version)}`)
              : null,
            // What the run decided, in one line from what it did (#721 change 7, core decisionText).
            j.decision ? h("div", { class: "rv-decision" }, ` ${j.decision}`) : null,
            ...(j.outcome === "started" && j.started.length
              ? j.started.map((c) =>
                  h(
                    "div",
                    { class: "rv-started" },
                    ` ${decisionDetailText(j.routerName, { kind: "started", agent: c.agentName })}`,
                    // The task as the server sent it (redacted there), folded so the log stays readable.
                    c.task
                      ? h(
                          "details",
                          { class: "rv-task" },
                          h("summary", {}, `Task for ${c.agentName}`),
                          h("div", {}, c.task),
                        )
                      : null,
                  ),
                )
              : [
                  // settle_leased: its minute is up and the router is being started now (#721 E8).
                  j.outcome === null || j.outcome === "starting" || j.outcome === "settle_leased"
                    ? " Routing…"
                    : j.outcome === "settling"
                      ? ` ${routerStartsSoonText()}`
                      : j.outcome === "awaiting_verdicts"
                        ? ` ${waitedDetail(j.routerName, j.waitingFor)}`
                        : j.outcome in ROUTING_WAIT
                          ? ` ${ROUTING_WAIT[j.outcome]}`
                          : j.outcome === "started"
                            ? // Started nothing while reviewers were still to give a verdict: it was waiting for them.
                              // The decision line above says it when the server sent one.
                              j.decision
                              ? ""
                              : ` ${waitedDetail(j.routerName, j.waitingFor)}`
                            : j.decision
                              ? ""
                              : ` ${ROUTING_REFUSAL[j.outcome] ?? "Not routed."}`,
                ]),
          ),
        ),
      ),
    );
  }

  /** The note and verdict buttons; with `choose`, "Choose this option" is the primary action and the verdicts plain. */
  private verdictBox(choose = false): HTMLElement {
    const r = this.review;
    const box = h("div", { class: "rv-verdict" });
    const c = verdictControls({
      state: r.state,
      mine: myCurrentVerdict(r),
      read: this.read,
      current: r.currentVersion,
      raced: this.raced !== null,
      forced: r.forced !== null,
      earlier: myVerdictVersion(r),
    });
    if (c.status) box.append(h("div", { class: "rv-mine", role: "status" }, c.status));
    // How long the verdict can still change (#721 D2), true to the rule; once its router started, the late line below.
    const mineNow = myCurrentVerdict(r);
    if (c.status && (mineNow === "approved" || mineNow === "changes_requested")) {
      // A verdict change answers in one sentence (#721 R6-5): in time, or too late and what goes on hold for whom.
      // One current message (#721 R7-2): an "in time" answer is stale once the router has started since, so the late
      // line alone says where things stand.
      const answer = this.lateNow() && r.myChange?.late !== true ? null : this.changeAnswer();
      if (answer) box.append(h("p", { class: "rv-change-answer", role: "status" }, answer));
      const until = verdictChangeText({
        router: r.routing?.router?.name ?? null,
        // Started, queued, a late change, or a closed document whose router is not waiting to start: no "until".
        started: this.lateNow() || (isLockedState(r.state) && r.routing?.lastVerdict?.settling !== true),
        forced: r.forced !== null,
        inLoop: !!r.set,
        lastStage: r.routing?.lastStage === true,
      });
      if (until) box.append(h("p", { class: "rv-change-until muted" }, until));
    }
    // The next stage written from another version of this one (#721 R6-3): which version it uses, that it does not
    // wait for this review, and what a verdict here changes.
    if (r.stageFrom)
      box.append(h("p", { class: "rv-stage-from", role: "note" }, stageFromText(r.stageFrom, r.currentVersion)));
    // A stage carried forward is read-only: no verdict buttons on it (#721 R7-2).
    if (r.state === "replaced") return box;
    if (!c.review && !c.approve && !c.changes) return box;
    // Review order (#721 E3): the input still in review to do first, above the verdict buttons, linked. The server
    // gives it only to a reviewer who still owes a verdict on this version.
    if (r.doAfter && myCurrentVerdict(r) === "none") {
      const [before, after] = doThisAfterText("\u0000").split("\u0000");
      box.append(
        h(
          "p",
          { class: "rv-do-after" },
          before,
          h("a", { attrs: { href: r.doAfter.pagePath } }, r.doAfter.title),
          after,
        ),
      );
    }
    // Once the viewer's verdict on this version is in, the box edits that verdict's note (Save note); a note typed
    // and not saved stays in the box, marked "Not saved", until it is saved or used with the other verdict.
    const mine = c.review ? "none" : myCurrentVerdict(r);
    const given = mine === "approved" || mine === "changes_requested" ? mine : null;
    const saved = given ? (r.reviewers.find((x) => x.me && x.current)?.note ?? "") : "";
    // The box matches the saved note when only surrounding spaces differ: nothing to save (#721 NS).
    const sameAsSaved = () => this.note.trim() === saved.trim();
    if (given && !this.noteTyped) this.note = saved;
    // A new version: the box starts empty, never with the note of the viewer's verdict on an earlier version (#721
    // recovery 2). That note is shown read-only above it, labelled with its version.
    else if (!given && !this.noteTyped) this.note = "";
    const earlierNote = given
      ? null
      : r.reviewers.find((x) => x.me && x.note && x.versionNumber !== null && x.versionNumber < r.currentVersion);
    if (earlierNote?.note && earlierNote.versionNumber !== null)
      box.append(
        h(
          "p",
          { class: "rv-earlier-note muted" },
          earlierNoteText(earlierNote.versionNumber),
          " ",
          h("q", {}, earlierNote.note),
        ),
      );
    // Changing a verdict whose router already started (#721 recovery 2): said before the change, by the same rule as
    // the note box's late warning below.
    const changeRouter = given && r.routing?.router?.name && this.lateNow() ? r.routing.router.name : null;
    if (changeRouter && (c.approve || c.changes))
      box.append(
        h(
          "p",
          { class: "rv-verdict-late muted" },
          // An approval changed now puts the document written from it on hold for its owner (#721 hold and rerun).
          verdictChangeLateText(r.writtenFrom ?? null, myCurrentVerdict(r) === "approved"),
        ),
      );
    const btn = (label: string, run: () => void, variant: ButtonVariant) =>
      h("button", { type: "button", class: variant, disabled: this.busy, onClick: run }, label);
    // Request changes: its own step, with the box's text carried in; nothing is recorded until Send.
    if (this.changesOpen && c.changes && !c.review) {
      const reason = h("textarea", {
        attrs: { rows: "4" },
        aria: { label: CHANGES_TITLE },
        onInput: (e) => {
          this.note = (e.target as HTMLTextAreaElement).value;
          this.noteTyped = true;
          this.changesCleared = false;
          fitToText(reason);
        },
      });
      reason.value = this.note;
      reason.rows = Math.max(4, this.note.split("\n").length + 1);
      // Grown to its text however the step was drawn (a click, a poll, a refresh): wrapped lines too, once it is shown.
      queueMicrotask(() => fitToText(reason));
      box.append(
        h(
          "div",
          {
            class: "rv-changes",
            role: "group",
            aria: { label: CHANGES_TITLE },
            // Escape closes the step as Cancel does.
            onKeyDown: (e: KeyboardEvent) => {
              if (e.key !== "Escape") return;
              e.preventDefault();
              this.closeChanges();
            },
          },
          h("h4", {}, CHANGES_TITLE, " ", h("span", { class: "muted" }, CHANGES_HINT)),
          reason,
          h(
            "div",
            { class: "rv-actions" },
            btn(SEND_CHANGES, () => void this.verdict("request_changes"), "primary"),
            h(
              "button",
              {
                type: "button",
                class: "link",
                disabled: this.busy,
                onClick: () => this.closeChanges(),
              },
              "Cancel",
            ),
          ),
        ),
      );
      return box;
    }
    // Approve as the last verdict owed on a routed document says what it does on the button itself (#721 R7-3): "Approve
    // and hand to <router>", one click, the note box above going with it. No second step.
    const lastRouter = c.approve && !given ? lastApproveRouter(r) : null;
    // Once the verdict's router has started (or queued the verdict as it was), the box says so before a note is typed
    // (#721 change 2): a note added now goes to the next document's owner to send on.
    const lateRouter = r.routing?.router?.name && this.lateNow() ? r.routing.router.name : null;
    const label = given ? (lateRouter ? lateNotePlaceholderText(r.writtenFrom ?? null) : addNoteLabel(given)) : null;
    const unsaved = h("span", { class: "rv-unsaved muted", role: "status" });
    let saveButton: HTMLButtonElement | null = null;
    const showUnsaved = () => {
      const dirty = !!given && this.noteTyped && !sameAsSaved();
      // A note saved after the verdict's router started (or was queued with the verdict as it was) is kept, and the
      // panel says the run may not have read it. A router that never started says only "Saved".
      const router = r.routing?.router?.name;
      const last = r.routing?.lastVerdict;
      unsaved.textContent = dirty
        ? NOTE_NOT_SAVED
        : this.noteSaved && given
          ? router && (last?.started || r.myChange?.late)
            ? noteAfterStartText(r.writtenFrom ?? null)
            : router && last?.queued
              ? noteQueuedText(r.writtenFrom ?? null)
              : NOTE_SAVED
          : "";
      unsaved.hidden = unsaved.textContent === "";
    };
    // Before a verdict the box has a visible label (#721 RQ), its accessible name; after, its placeholder names it.
    const noteId = "rv-verdict-note";
    const note = h("textarea", {
      attrs: label ? { placeholder: label, rows: "3" } : { id: noteId, rows: "3" },
      aria: label ? { label } : {},
      onInput: (e) => {
        this.note = (e.target as HTMLTextAreaElement).value;
        this.noteTyped = true;
        this.noteSaved = false;
        showUnsaved();
        if (saveButton) saveButton.disabled = this.busy || sameAsSaved();
      },
    });
    note.value = this.note;
    showUnsaved();
    if (!label) box.append(h("label", { class: "rv-note-label muted", attrs: { for: noteId } }, VERDICT_NOTE_LABEL));
    box.append(note);
    if (c.review) {
      box.append(btn(c.review, () => void this.reviewNewer(), "primary"));
      return box;
    }
    const row = h("div", { class: "rv-actions" });
    if (given) {
      // Nothing to save while the box holds the saved note (both empty included): no "Note saved" for a no-op (#721 NS).
      const save = btn(SAVE_NOTE, () => void this.saveNote(given), "neutral");
      save.disabled = this.busy || sameAsSaved();
      saveButton = save;
      row.append(save, unsaved);
    }
    if (choose) row.append(this.button("Choose this option", () => this.open("choose"), "primary", "choose"));
    if (c.approve) {
      const approve = this.button(
        lastRouter ? approveAndHandText(approveStartsNextStage(r)) : c.approve,
        () => void this.verdict("approve"),
        choose ? "neutral" : "primary",
        "approve",
      );
      approve.setAttribute("data-verdict", "approve");
      row.append(approve);
    }
    if (c.changes) {
      const changes = this.button(
        c.changes,
        () => {
          // Carry in only text the viewer typed and has not saved: never their saved note on the other verdict.
          if (given && (!this.noteTyped || sameAsSaved())) {
            this.note = "";
            this.noteTyped = true;
            this.changesCleared = true;
          } else if (this.note.trim()) {
            // A reason already typed is the reason: sent at once (#721 RQ). Only an empty box asks for one.
            return void this.verdict("request_changes");
          }
          this.changesOpen = true;
          this.render();
          this.host.panel.querySelector<HTMLTextAreaElement>(".rv-changes textarea")?.focus();
        },
        "neutral",
        "changes",
      );
      changes.setAttribute("data-verdict", "changes");
      row.append(changes);
    }
    // In a native set, say what else in it is still open: approving this approves only this document.
    const alone = c.approve
      ? approveAloneNote(this.host.planDocuments?.() ?? [], this.host.planKind?.() ?? "plan")
      : null;
    // Secondary: what changed since the viewer's last verdict, in History.
    const earlier = myVerdictVersion(r);
    if (c.since && earlier !== null)
      row.append(
        h(
          "button",
          { type: "button", class: "link", onClick: () => this.host.showChanges(earlier, r.currentVersion) },
          c.since,
        ),
      );
    box.append(row);
    if (lastRouter)
      box.append(
        h(
          "p",
          { class: "rv-last muted" },
          `${LAST_REVIEWER_TITLE}. ${lastApproveLineText()} ${lastChangesLineText({ option: r.set?.option === true })}`,
        ),
      );
    if (alone) box.append(h("p", { class: "rv-set-note muted" }, alone));
    // Before the viewer's verdict, what each verdict does, one short line each (shared with review_document's
    // description), and the router's part. Reject's line is said once, by the Reject button (sections).
    if (!given && (c.approve || c.changes)) {
      // Every line folds behind the verdict row's one ⓘ, the router's too (#721 R16 3.7, explain-fold.ts).
      const lines = this.verdictHelp().map((line, i) =>
        h("span", { class: "rv-help-line", attrs: { id: `rv-help-verdict-${i}` } }, line),
      );
      row.append(explainToggle("verdict", "What the verdict buttons do", lines));
      box.append(h("p", { class: "rv-verdict-help muted" }, ...lines));
    }
    return box;
  }

  /**
   * A button with its own ⓘ right after it (#721 R16 3.7, explain-fold.ts), and its line, folded until opened. The
   * button is described by the line (aria-describedby), folded or not.
   */
  private explained(name: string, button: HTMLElement, what: string): { row: HTMLElement[]; line: HTMLElement } {
    const line = h("p", { class: "rv-explain muted" }, what);
    const toggle = explainToggle(name.toLowerCase(), `What ${name} does`, [line]);
    button.setAttribute("aria-describedby", line.id);
    return { row: [button, toggle], line };
  }

  /** The verdict box's quiet lines (core work/state.ts APPROVE_MEANING_TEXT, changesMeaningText, routerNextText). */
  private verdictHelp(): string[] {
    const router = this.review.routing?.router?.name ?? null;
    const option = this.review.set?.option === true;
    return [APPROVE_MEANING_TEXT, changesMeaningText(router !== null), ...(router ? [routerNextText({ option })] : [])];
  }

  /** Closes "What needs to change?" (Cancel, Escape): nothing recorded, focus back on Request changes. */
  private closeChanges(): void {
    this.changesOpen = false;
    if (this.changesCleared && this.note === "") this.noteTyped = false;
    this.changesCleared = false;
    this.render();
    this.host.panel.querySelector<HTMLButtonElement>('button[data-verdict="changes"]')?.focus();
  }

  private open(form: Form): void {
    if (form === "choose") {
      const ticked = this.chooseOptions().filter((c) => c.ticked);
      this.chooseState = { ticks: new Set(ticked.map((c) => c.id)), note: "" };
    }
    const opener = this.host.panel.ownerDocument.activeElement;
    this.stepOpener = opener instanceof HTMLElement ? (opener.textContent?.trim() ?? null) : null;
    this.form = form;
    this.render();
  }

  /** A panel button; `glyph` puts that action's icon before the label (the actions that open a step have one). */
  private button(
    label: string,
    run: () => void,
    variant: ButtonVariant = "neutral",
    glyph?: IconName,
  ): HTMLButtonElement {
    const b = h("button", { type: "button", class: variant, disabled: this.busy, onClick: run }, label);
    if (glyph) b.prepend(icon(glyph));
    return b;
  }

  /** Dismiss flag: ends Input changed without a new version; what it does is its tooltip and description. */
  private dismissFlagButton(): HTMLButtonElement {
    const b = this.button(DISMISS_FLAG_LABEL, () => void this.act({ action: "clear_input" }), "neutral");
    b.title = DISMISS_FLAG_HELP;
    b.setAttribute("aria-description", DISMISS_FLAG_HELP);
    return b;
  }

  /**
   * The next-step card: the one boxed thing in the panel, its edge coloured by state, saying what (if anything) the
   * viewer should do now, with that action as the panel's only primary button.
   */
  private nextStep(): HTMLElement {
    const r = this.review;
    const can = r.can;
    // Ended work's card takes the ended state's edge (layout check, DESIGN.md: Stopped is muted), never the amber of the
    // review it ended in.
    // Its line's tone says it too (#721 R15 review I7): a brief whose project stopped or ended has no workEnded.
    const ended =
      r.workEnded === "stopped" || r.stateLine?.tone === "ended" ? "out" : r.workEnded === "completed" ? "done" : null;
    const card = (tone: string, title: string, ...body: Array<Node | string | null>) =>
      h("section", { class: `rv-card tone-${ended ?? tone}`, aria: { label: title } }, h("h3", {}, title), ...body);
    const text = (t: string) => h("p", {}, t);
    if (this.lastChoice) return card("done", "Choice made", text(this.lastChoice));
    // On hold (#721 hold and rerun): the owner (or a writer) decides; a reviewer is told there is nothing to do yet.
    if (r.hold && !r.hold.rewriting) return this.holdCard(card, text);
    const choosable = can.choose === true && this.chooseOptions().length > 0;
    switch (r.state) {
      case "draft": {
        // A draft whose set has moved on: what it is part of (core draft-part-of.ts). Finishing it still hands it on
        // when that would route (finishLeadsCard).
        const partOf = r.partOf
          ? text(`${r.stateLine?.label ?? draftPartOfText(r.partOf)}. ${DRAFT_PART_OF_NOTE}`)
          : null;
        // A document with a router: Mark finished hands it to the router, which starts what comes next.
        const router = this.finishLeadsCard();
        if (partOf && !router)
          return card(
            "draft",
            "Not in review yet",
            partOf,
            // Part of a document in review: it is reviewed through that one, no Start review (#721 E2).
            offersSubmit(r) ? this.button(PICKER.start, () => void this.openSubmit(), "tonal", "send") : null,
          );
        if (router) {
          return card(
            "draft",
            "Not in review yet",
            partOf,
            // One account of what finishing does (#721 R16 I4): with a project still running, the step asks first and
            // Keep going hands nothing on, so no hand-off is promised.
            r.routing?.finishProject
              ? text(r.handAgainAfterEdit ?? finishAsksFirstText(r.currentVersion))
              : text(finishHandoffText()),
            // Edited after a hand-off that started an agent (#721 R6-8): what finishing it again does.
            !r.routing?.finishProject && r.handAgainAfterEdit ? text(r.handAgainAfterEdit) : null,
            this.button(this.finishLabel(), () => this.open("finish"), "primary", "finish"),
            can.submit ? this.button(PICKER.start, () => void this.openSubmit(), "tonal", "send") : null,
          );
        }
        return can.submit
          ? card(
              "draft",
              "Not in review yet",
              text("Choose who reviews it to start the review."),
              this.button(PICKER.start, () => void this.openSubmit(), "primary", "send"),
            )
          : card("draft", "Not in review yet", text("The owner hasn't asked for reviews yet."));
      }
      case "approved": {
        if (r.acceptedByAgent) {
          const ev = r.events.find((e) => e.kind === "agent_accepted")?.evidence;
          return card(
            "done",
            "Accepted by an agent",
            text(badgeText(r)),
            ev ? h("p", { class: "muted rv-evidence" }, evidenceText(ev)) : null,
            text(can.reopen ? "A person can reopen it." : askToReopen(badgeText(r))),
          );
        }
        const by = r.events.find((e) => e.kind === "approved" || e.kind === "force_approved");
        const when = by ? relativeTime(by.createdAt) : "";
        // "12m" reads as "12m ago"; "just now" as is; an older date as "on 2026-11-20". Kept current (#721 R16 P9).
        const agoOf = (iso: string, now: number) => {
          const w = relativeTime(iso, now);
          return /^\d+[mhd]$/.test(w) ? `${w} ago` : w;
        };
        const relative = /^\d+[mhd]$/.test(when);
        const on = relative || when === "just now" ? "" : "on ";
        const lines = [
          r.forced
            ? text(bannerText(r))
            : by
              ? h(
                  "p",
                  {},
                  `Accepted v${r.currentVersion} by ${by.actorName}, ${on}`,
                  liveTimeEl(by.createdAt, agoOf),
                  ".",
                )
              : text(`Accepted v${r.currentVersion}.`),
        ];
        // Done work says it once (#721 R16 1.2): the pill's label and its one sentence, then who approved it and when
        // (step C): nothing about what comes next, no reopen line.
        if (this.doneWork()) {
          const sentence = r.workEnded ? (r.stateLine?.sentence ?? null) : LAST_STAGE_TEXT;
          return card("done", r.stateLine?.label ?? "Done", sentence ? text(sentence) : null, ...lines);
        }
        // The last approval on a routed document: its router starts after the settle window (core settle.ts).
        // Once it has started, the router decides what comes next (never a promised agent); once its run has decided,
        // what it decided, in the past tense (#721 R7-3: never "decides" after it acted).
        const settle = this.settleLine();
        const lastVerdict = r.routing?.lastVerdict;
        const decided = r.routing?.newestDecision ?? null; // the one newest decision (#721 R16 review-2 I1')
        if (settle) lines.push(text(settle));
        else if (r.routing?.router && (lastVerdict?.started || lastVerdict?.queued) && !r.forced)
          lines.push(text(decided ?? routerDecidingNowText()));
        lines.push(
          text(
            // While the change window is open (#721 R15 2.2): changeable, never "locked" beside "You can change this".
            changeWindowOpen(r)
              ? approvedChangeWindowText(r)
              : can.reopen
                ? "Nothing to do here."
                : reviewerMayUnlock(r)
                  ? ASK_TO_UNLOCK_BELOW
                  : ASK_TO_REOPEN,
          ),
        );
        // While its verdicts can still change, the card's title says Approved, as the pill does (#721 R15 2.2).
        return card("done", changeWindowOpen(r) ? CHANGE_WINDOW_LABEL : "Accepted", ...lines);
      }
      case "finished": {
        const by = r.events.find((e) => e.kind === "finished");
        // A finished brief handed to its router (#721 proposal 1): the state line's label and sentence (core
        // documentStateLine) instead of "Nothing waits on it", and no Submit while the hand-off is in progress.
        const hand = r.routing?.handoff ?? null;
        if (hand) {
          if (by && this.handoffLines(by).pending) this.watchRouting(by.id);
          return card(
            r.stateLine?.tone ? cardToneOf(r.stateLine.tone) : hand.nothing ? "wait" : "done",
            r.stateLine?.label ?? handedToLabel(),
            text(`Finished v${r.currentVersion}${by ? ` by ${by.actorName}` : ""}, without review.`),
            by?.note ? text(`Note: “${by.note}”`) : null,
            r.stateLine?.sentence
              ? h(
                  "p",
                  { class: "rv-handoff", attrs: { role: "status", "aria-live": "polite" } },
                  // Its "started …" stays current while the page is open (#721 R16 P9).
                  ...liveSentence(r.stateLine.sentence),
                )
              : null,
            // Nothing started (#721 R16 4.1): the way forward is the one primary, then what happened, then help.
            hand.nothing && can.handAgain
              ? this.button(handAgainText(), () => void this.act({ action: "hand_again" }), "primary", "send")
              : null,
            hand.nothing ? this.button(SEE_WHAT_HAPPENED_TEXT, () => this.showRouting(), "neutral") : null,
            hand.nothing ? helpLink(NOTHING_STARTED_HELP, "a hand-off that started nothing", "rv-help") : null,
            // Take it back (#721 recovery 3): while the hand-off has started no agent (core can.takeBack).
            can.takeBack ? text(takeBackHintText()) : null,
            can.takeBack ? this.button(TAKE_BACK_TEXT, () => void this.takeBack(), "neutral", "undo") : null,
            // Once an agent started: why it can't be taken back (core takeBackTooLate, #721 X3), then Stop the work…
            // (core can.stopHandoff) while that agent still writes.
            // Shown whenever the server says it (#721 R16 P8: a durable fact, never a flash), until the owner dismisses
            // it for this hand-off; the dismissal is kept in this browser, so a reload does not bring it back.
            this.tooLateLine(r.takeBackTooLate ?? null, r.events.find((e) => e.kind === "finished")?.id ?? null),
            // Add to the brief (#721 R6-8): the brief's own new version is the way; the button puts the cursor in it.
            can.addToBrief && r.addToBrief ? text(r.addToBrief) : null,
            can.addToBrief && r.addToBrief && this.host.editDocument
              ? this.button(ADD_TO_BRIEF_TEXT, () => this.host.editDocument?.(), "tonal")
              : null,
            // What it stops (#721 D3), under the button, behind its own ⓘ (#721 R16 3.7).
            ...(can.stopHandoff ? this.stopWorkExplained() : []),
            // Handed to its router: no "Want it reviewed?" offer (#721 E2: core offersSubmit).
            text(finishedRepublishText(r.set?.report === true)),
          );
        }
        return card(
          "done",
          "Finished",
          text(`Finished v${r.currentVersion}${by ? ` by ${by.actorName}` : ""}, without review. Nothing waits on it.`),
          by?.note ? text(`Note: “${by.note}”`) : null,
          ...this.handoff(by ?? null),
          text(finishedRepublishText(r.set?.report === true)),
          // Whoever may submit a draft may send it for review as it is: its current version, no new one.
          can.submit ? text("Want it reviewed? Submit it: reviewers get this version as it is.") : null,
          can.submit ? this.button(PICKER.submit, () => void this.openSubmit(), "primary", "send") : null,
        );
      }
      case "replaced": {
        const next = r.replacedBy;
        const carried = next?.carried === true;
        return card(
          "out",
          carried ? "Carried into a later stage" : "Replaced",
          h(
            "p",
            {},
            carried ? CARRIED_BANNER_LEAD : REPLACED_BANNER_LEAD,
            next ? h("a", { attrs: { href: `/d/${encodeURIComponent(next.id)}` } }, next.title) : "a newer document",
            ".",
          ),
          text(can.reopen ? "Reopen it for review to bring it back." : "It is read-only."),
        );
      }
      case "rejected": {
        const ev = r.events.find((e) => e.kind === "rejected");
        const chosen = r.declinedBy === "choice";
        return card(
          "out",
          chosen ? "Not chosen" : this.options() ? "Out of the set" : "Out of the plan",
          text(chosen ? (ev?.note ?? "Another option was chosen.") : ev?.note ? `Declined: “${ev.note}”` : "Declined."),
          can.reopen ? null : text(this.options() ? OPTION_REJECTED_NOTE : REJECTED_NOTE),
        );
      }
      case "archived":
        return card(
          "out",
          "Archived",
          text("Read-only, and out of the document lists."),
          can.unarchive
            ? this.button(
                "Unarchive",
                () => void this.act({ action: "archive", archived: false }),
                "primary",
                "unarchive",
              )
            : null,
        );
      default: {
        // Ended work (#721 R16 D-R16-1): everyone, reviewer or owner, reads the pill's own ended state and sentence; no
        // verdict is asked or offered, even by an older server that still sent can.review.
        if (r.workEnded && r.stateLine?.sentence)
          return card("wait", r.stateLine.label, h("p", {}, ...liveSentence(r.stateLine.sentence)));
        if (can.review && !r.workEnded) {
          // Already gave a verdict on this version: say where it stands, not "give your review" again.
          const mine = myCurrentVerdict(r);
          if (mine !== "none" && !choosable) {
            const others = r.reviewers.filter((x) => !x.me);
            const pending = others.filter((x) => !(x.current && x.verdict !== "none")).map((x) => x.name);
            const changes = others.filter((x) => x.current && x.verdict === "changes_requested").map((x) => x.name);
            const router = r.routing?.router?.name ?? null;
            // Changes requested by the viewer while others still owe a verdict on a routed document: the router acts
            // once every verdict is in (the Work row's wording, core/work/state.ts).
            // The verdict that completed the reviewers: its router waits out a settle window (core settle.ts). The
            // server says so (lastVerdict.settling), also for the viewer's own verdict still being recorded
            // (pending, core review.ts completingVerdict).
            const last = r.routing?.lastVerdict;
            const settling = pending.length === 0 && !!router && last?.settling === true;
            if (settling) this.watchSettle();
            else if (!reviewInFlux(r)) this.settleAsks = 0;
            // One wording with review_document (core afterVerdictText).
            const lead = afterVerdictText({
              mine,
              pending,
              changes,
              router,
              settling,
              lastMine: last?.mine === true,
            });
            // A late change: its answer under the verdict is the lead; never "… starts in about a minute" (#721 R6-5).
            if (r.myChange?.late && !r.forced) return card("wait", "Your review", this.verdictBox(false));
            return card("wait", "Your review", text(lead), this.verdictBox(false));
          }
          const prompt = !choosable
            ? "Give your review."
            : this.options()
              ? "Pick this option, or give your review."
              : "Pick this option for the plan, or give your review.";
          return card(
            "todo",
            "Your next step",
            // Back on the viewer's list because it was reopened, or with a verdict elsewhere (#721 E5): say so.
            this.reopenNotice(),
            text(prompt),
            this.verdictBox(choosable),
          );
        }
        const waiting = r.reviewers.filter((x) => !(x.verdict === "approved" && x.current)).map((x) => x.name);
        const lead =
          r.state === "changes_requested"
            ? "Changes requested. A new version goes back to the reviewers."
            : `${reviewersApprovedText(r.progress.approved, r.progress.total, r.set?.countStage)}.`;
        // A routed review says it in the one state line's sentence (#721 proposal 2): who owes, what starts.
        // The card's heading is the pill's label (one state function, #721 S-15): "In review · 1 of 3 verdicts in".
        const heading = r.stateLine?.label ?? "Waiting";
        if (r.stateLine?.sentence && r.routing?.router)
          return card("wait", heading, h("p", {}, ...liveSentence(r.stateLine.sentence)));
        return card("wait", heading, text(waiting.length ? `${lead} Waiting for ${namesText(waiting)}.` : lead));
      }
    }
  }

  /**
   * Why a reviewer with no verdict on the current version sees it again (#721 E5): "Reopened by <name>. Your approval
   * is on v<n>." when a reopen since their verdict brought it back; else their earlier verdict here ("You approved
   * v1"), or on one of its inputs; null when there is none.
   */
  private reopenNotice(): HTMLElement | null {
    const r = this.review;
    const me = r.reviewers.find((x) => x.me);
    if (!me || (me.current && me.verdict !== "none")) return null;
    const mine =
      me.verdict !== "none" && me.versionNumber !== null ? { verdict: me.verdict, version: me.versionNumber } : null;
    const reopen = r.events.find((e) => e.kind === "reopened");
    // Only to someone who had a verdict before the reopen: a reviewer added since never had it back (#721 E5).
    if (reopen && mine && reopen.versionNumber > mine.version)
      return h("p", { class: "rv-reopened", role: "note" }, reopenedByText(reopen.actorName, mine));
    if (mine) return h("p", { class: "rv-earlier muted" }, `${earlierVerdictText(mine.verdict, mine.version)}.`);
    // Never the viewer's verdict on another document (#721 R7-4): it read as a verdict here.
    return null;
  }

  /**
   * While the verdict that completed the reviewers waits out its settle window (core settle.ts), what that means: to
   * the reviewer who gave it, "You're the last reviewer. <router> starts in about a minute: add or change your note
   * before then."; to anyone else, that it starts soon. The server says when it settles (lastVerdict.settling, also
   * while the viewer's own verdict is still being recorded). Null otherwise, and from an older server.
   */
  private settleLine(): string | null {
    const r = this.review;
    const router = r.routing?.router?.name;
    const last = r.routing?.lastVerdict;
    if (!router || !last?.settling || r.forced) return null;
    // After the viewer's late change the run that reads this version had already started (#721 R6-5).
    if (r.myChange?.late) return null;
    if (r.reviewers.length === 0 || r.reviewers.some((x) => !(x.current && x.verdict !== "none"))) return null;
    this.watchSettle();
    return last.mine ? lastReviewerText() : allVerdictsInText([], true);
  }

  /**
   * Whether a change of the viewer's verdict (or a note on it) now is late: the verdict's router started or queued it,
   * or the viewer's verdict is itself a late change (#721 R6-5), whose own job may still be in its minute.
   */
  private lateNow(): boolean {
    const r = this.review;
    return !!(r.routing?.lastVerdict?.started || r.routing?.lastVerdict?.queued || r.myChange?.late);
  }

  /** The one-sentence answer to the viewer's verdict change (#721 R6-5, core verdictChangeAnswerText); null when none. */
  private changeAnswer(): string | null {
    const r = this.review;
    if (!r.myChange || r.forced) return null;
    return verdictChangeAnswerText({
      change: r.myChange,
      version: r.currentVersion,
      router: r.routing?.router?.name ?? null,
      next: r.writtenFrom ?? null,
      inLoop: !!r.set,
      author: this.host.agentName?.() ?? null,
      option: r.set?.option === true,
    });
  }

  /**
   * The router Mark finished hands a draft to, when Mark finished leads the draft card; null when it does not (no
   * router, a choice just made, not a draft, or an alternative whose group is still open, which the router does not
   * hear of yet). Owner actions shows Mark finished exactly when this is null, so it is never in neither place.
   */
  private finishLeadsCard(): { id: string; name: string } | null {
    const r = this.review;
    const router = r.routing?.router ?? null;
    // While a sibling's review round is open (partOfRound) finishing would start the router mid-review: no hand-off
    // here, nor Mark finished (#721 E2: core offersFinish). A draft of a routed group keeps it when finishing routes (finishRoutes).
    // Which Finish leads is finishOffered (#721 R16 4.2): a brief whose project still runs keeps the same Finish, whose
    // step asks about the project; finishRoutes (does it route now) answers it only on an older server.
    const offered = r.routing?.finishOffered ?? r.routing?.finishRoutes !== false;
    if (this.lastChoice || r.state !== "draft" || !router || !offered || r.partOfRound) return null;
    return stateControls(r).finish ? router : null;
  }

  /**
   * What the finished card says about its hand-off, in the Routing log's words: the router's job for this finish
   * when there is one; "deciding" while the job may still be on its way (a finish under ROUTING_FRESH_MS old, or one
   * being watched), until ROUTING_POLLS asks have gone unanswered; nothing when this finish was never routed.
   */
  private handoffLines(event: { id: string; createdAt: string }): { lines: string[]; pending: boolean } {
    const routing = this.review.routing;
    if (!routing?.router) return { lines: [], pending: false };
    // An alternative's finish rides on the job of the finish that completed its group (finishJobEventId).
    const viaGroup =
      routing.finishJobEventId && routing.finishJobEventId !== event.id ? routing.finishJobEventId : null;
    const job =
      routing.jobs.find((j) => j.eventId === event.id) ??
      (viaGroup ? routing.jobs.find((j) => j.eventId === viaGroup) : undefined);
    const handed = () => (viaGroup ? handedWithGroupText() : handedToText());
    const watch = this.routingWatch?.eventId === event.id ? this.routingWatch : null;
    const exhausted = watch !== null && watch.count >= ROUTING_POLLS;
    if (job) {
      if (
        job.outcome === null ||
        job.outcome === "starting" ||
        job.outcome === "settle_leased" ||
        job.outcome in ROUTING_WAIT
      ) {
        const now = job.outcome === "queued" || job.outcome === "combined" ? ROUTING_WAIT[job.outcome] : null;
        const lines = [handed(), now ?? routerDecidingNowText()];
        if (exhausted) lines.push(ROUTING_NO_OUTCOME);
        return { lines, pending: job.outcome !== "combined" && !exhausted };
      }
      if (job.outcome === "started")
        return {
          lines: [
            handed(),
            ...(job.started.length
              ? job.started.map((c) => `${routingStartedText(c.agentName)}.`)
              : [routingNothingText()]),
          ],
          pending: false,
        };
      // A refusal: the router never took it, so nothing was handed to it.
      return { lines: [job.decision ?? ROUTING_REFUSAL[job.outcome] ?? "Not routed."], pending: false };
    }
    // Kept the brief's running project (#721 critic check G4): no router ran for this finish.
    const redone = routing.redoneFinishes?.find((r) => r.eventId === event.id);
    if (redone) return { lines: [redoneText(redone.stage)], pending: false };
    if (routing.keptFinishes?.includes(event.id)) return { lines: [KEPT_RUNNING_TEXT], pending: false };
    // Routed with its group, but that job is past the view's newest jobs: no outcome to show.
    if (viaGroup) return { lines: [handedWithGroupText()], pending: false };
    if (routing.finishProject) return { lines: [], pending: false };
    if (routing.finishRoutes === false) return { lines: [`${groupWaitText()}.`], pending: false };
    // Measured on the server's clock (the view's `now`), never this browser's.
    const now = routing.now ? Date.parse(routing.now) : Date.now();
    const fresh = now - Date.parse(event.createdAt) < ROUTING_FRESH_MS;
    if (!fresh && watch === null) return { lines: [], pending: false };
    if (exhausted) return { lines: [handedToText(), ROUTING_NO_OUTCOME], pending: false };
    return { lines: [handedToText(), routerDecidingNowText()], pending: true };
  }

  /** The finished card's hand-off lines, announced as they change; asks again while the outcome is pending. */
  private handoff(event: { id: string; createdAt: string } | null): HTMLElement[] {
    if (!event) return [];
    const { lines, pending } = this.handoffLines(event);
    if (pending) this.watchRouting(event.id);
    if (!lines.length) return [];
    return [
      h(
        "div",
        { class: "rv-handoff", attrs: { role: "status", "aria-live": "polite" } },
        ...lines.map((l) => h("p", {}, l)),
      ),
    ];
  }

  /**
   * Asks for the review again in a few seconds, while a finished card waits for its routing outcome. The timer
   * re-arms itself after each ask, whether or not that ask rendered (a failed or deferred load renders nothing), and
   * renders the "no outcome yet" line once ROUTING_POLLS asks have gone unanswered.
   */
  private watchRouting(eventId: string): void {
    if (this.routingWatch?.eventId !== eventId) {
      // A new finish (reopened and finished again): the old finish's timer stops, and this one is watched now.
      clearTimeout(this.routingTimer);
      this.routingTimer = undefined;
      this.routingWatch = { eventId, count: 0 };
    }
    if (this.routingTimer !== undefined || this.routingWatch.count >= ROUTING_POLLS) return;
    const watch = this.routingWatch;
    const timer = setTimeout(() => {
      // The panel is gone from the page (discarded): stop asking. The page has no other end-of-life hook.
      if (!this.host.panel.isConnected) {
        if (this.routingTimer === timer) this.routingTimer = undefined;
        return;
      }
      watch.count += 1;
      void this.host
        .loadLatest()
        .catch(() => undefined)
        .finally(() => {
          // A newer watch armed its own timer meanwhile: leave it be.
          if (this.routingTimer !== timer) return;
          this.routingTimer = undefined;
          const current =
            this.review.state === "finished" ? this.review.events.find((e) => e.kind === "finished") : null;
          if (!current) return;
          if (current.id !== eventId) {
            // The finish changed under this ask and nothing rendered it: watch the current one.
            if (this.handoffLines(current).pending) this.watchRouting(current.id);
            return;
          }
          if (watch.count >= ROUTING_POLLS) this.render();
          else if (this.handoffLines(current).pending) this.watchRouting(eventId);
        });
    }, ROUTING_POLL_MS);
    this.routingTimer = timer;
  }

  /**
   * While the last verdict's router waits out its settle window (lastVerdict.settling), or the review shows another
   * state that changes elsewhere (settle-watch.ts reviewInFlux: deciding, starting, queued), asks for the review again
   * every SETTLE_POLL_MS, at most SETTLE_POLLS times, so the line moves on once the router has acted.
   */
  private watchSettle(): void {
    if (this.settleTimer !== undefined || this.settleAsks >= SETTLE_POLLS) return;
    const timer = setTimeout(() => {
      this.settleTimer = undefined;
      if (!this.host.panel.isConnected) return;
      this.settleAsks += 1;
      void this.host.loadLatest().catch(() => undefined);
    }, SETTLE_POLL_MS);
    this.settleTimer = timer;
  }

  /** "Plan" and "Owner actions": every other action the viewer may take, as plain buttons; a heading only when it has some. */
  private sections(): HTMLElement[] {
    const r = this.review;
    const can = r.can;
    const out: HTMLElement[] = [];
    const section = (title: string, buttons: HTMLElement[]) => {
      if (buttons.length)
        out.push(h("div", { class: "rv-section" }, h("h4", {}, title), h("div", { class: "rv-actions" }, ...buttons)));
    };
    // On an approved document a reviewer may still request changes: their review, below the card. A stage the loop
    // carried on takes a listed reviewer's late verdict change the same way (core review.ts isCarriedNow).
    // Done work: Your review is one muted line, with no note box and no Request changes (#721 R16 1.2). Marked-done
    // work asks no verdict (can.review off, D-R16-1), yet a reviewer still sees the one they gave.
    if (this.doneWork()) {
      const me = r.reviewers.find((x) => x.me);
      if (me && me.verdict !== "none" && me.versionNumber !== null)
        section("Your review", [h("p", { class: "rv-mine muted" }, earlierVerdictText(me.verdict, me.versionNumber))]);
    } else if ((r.state === "approved" || r.state === "replaced") && can.review)
      section("Your review", [this.verdictBox(false)]);
    const plan: HTMLElement[] = [];
    // In review, Choose is the card's primary action; once approved it is one of the plan actions.
    if (can.choose && r.state === "approved" && this.chooseOptions().length > 0)
      plan.push(this.button("Choose this option", () => this.open("choose"), "neutral", "choose"));
    // What Reject does, behind its own ⓘ (#721 R16 3.7); its step opens with the warning.
    const reject = can.reject
      ? this.explained(
          "Reject",
          this.button("Reject", () => this.open("reject"), "neutral", "reject"),
          REJECT_MEANING_TEXT,
        )
      : null;
    if (reject) {
      reject.line.classList.add("rv-reject-note");
      plan.push(...reject.row);
    }
    section(this.options() ? "Options" : "Plan", plan);
    if (reject) out.at(-1)?.append(reject.line);
    // On an approved loop document, until when Reject stays (#721 R8-3): it goes once the next stage starts.
    if (can.reject && r.rejectWindow)
      out.at(-1)?.append(h("p", { class: "rv-verdict-help rv-reject-window muted" }, r.rejectWindow));
    // Two tiers (layout check): the everyday actions as one row of buttons, each with its own ⓘ, their lines (each
    // named, and tied to its button by aria-describedby) under the row, folded (#721 R16 3.7); then the weightier ones,
    // each a button and its ⓘ over its folded line.
    const manage: HTMLElement[] = [];
    const manageLines: HTMLElement[] = [];
    const withLine = (button: HTMLElement, name: string, what: string) => {
      const { row, line } = this.explained(name, button, `${name}: ${what}`);
      manage.push(...row);
      manageLines.push(line);
    };
    if (can.submit && !startsReview(r.state))
      withLine(
        this.button(PICKER.edit, () => void this.openSubmit(), "neutral", "reviewers"),
        PICKER.edit,
        EDIT_REVIEWERS_EXPLAIN_TEXT,
      );
    const more = stateControls(r);
    // When Mark finished leads the draft card (finishLeadsCard), it is there instead.
    if (more.finish && !this.finishLeadsCard())
      manage.push(this.button("Mark finished", () => this.open("finish"), "neutral", "finish"));
    if (more.replace)
      withLine(
        this.button("Mark replaced by…", () => this.open("replace"), "neutral", "replace"),
        "Mark replaced by",
        MARK_REPLACED_EXPLAIN_TEXT,
      );
    // The rarer, weightier ones last, each with what it does: Force approve, Archive, the set's gate.
    const weighty: HTMLElement[] = [];
    const explained = (button: HTMLElement, what: string) => {
      const { row, line } = this.explained(button.textContent?.trim() ?? "", button, what);
      weighty.push(h("div", { class: "rv-explained" }, h("div", { class: "rv-explained-row" }, ...row), line));
    };
    // Reopen for review starts a new version and asks reviewers again: a weightier action, with its line.
    // Not beside the lock banner's Reopen project: one reopen per page (#721 R16 1.2).
    if (can.reopen && !this.bannerProjectHref())
      explained(
        this.button("Reopen for review", () => this.open("reopen"), "neutral", "reopen"),
        this.reopenMeaning(),
      );
    if (can.force)
      explained(
        this.button("Force approve", () => this.open("force"), "neutral", "force"),
        forceExplainText(Boolean(r.routing?.router)),
      );
    if (can.archive)
      explained(
        this.button("Archive", () => this.open("archive"), "neutral", "archive"),
        ARCHIVE_EXPLAIN,
      );
    if (more.gate && r.set) {
      const on = r.set.gate;
      explained(
        this.button(
          on ? "Remove the gate" : "Make this set a gate",
          () => void this.act({ action: "gate", gate: !on }),
          "neutral",
          "gate",
        ),
        on ? GATE_REMOVE_EXPLAIN : GATE_MAKE_EXPLAIN,
      );
    }
    if (manage.length || weighty.length)
      out.push(
        h(
          "div",
          { class: "rv-section rv-owner" },
          h("h4", {}, OWNER_ACTIONS),
          manage.length ? h("div", { class: "rv-actions rv-manage" }, ...manage) : null,
          manageLines.length ? h("div", { class: "rv-manage-lines" }, ...manageLines) : null,
          ...weighty,
        ),
      );
    const loop = this.loopControls();
    if (loop.length) out.push(h("div", { class: "rv-section" }, h("h4", {}, "Loop"), ...loop));
    return out;
  }

  /**
   * Input changed as the work index shows it (a signed-in member): the chip "Input changed · N" and its popover, with
   * Dismiss flag in the footer when the viewer may clear it. Kept while the flagged inputs (each with its recorded and
   * current version) and Dismiss stay the same; otherwise drawn again, so its popover loads the current lines (an
   * input published again keeps the count but changes its line), and opened again if it was open.
   */
  private inputChangedChip(): HTMLElement | null {
    const source = this.host.inputChanges;
    if (!source) return null;
    const r = this.review;
    const count = r.flags?.inputChanged.length ?? 0;
    const clearable = stateControls(r).clearInput;
    const key = JSON.stringify([r.flags?.inputChanged ?? [], clearable]);
    if (this.inputFlag?.key === key) return this.inputFlag.el;
    const wasOpen = this.inputFlag?.el.querySelector("button.ic-chip")?.getAttribute("aria-expanded") === "true";
    const el = inputChangedFlag({
      target: { documentId: source.documentId },
      load: () => source.load(),
      now: () => Date.now(),
      count,
      ...(clearable ? { dismiss: () => this.dismissInputFlag() } : {}),
    });
    this.inputFlag = { key, el };
    if (wasOpen) el.querySelector<HTMLButtonElement>("button.ic-chip")?.click();
    return el;
  }

  /** Dismiss flag from the popover: on success focus goes to the panel's first heading; a refusal rejects. */
  private async dismissInputFlag(): Promise<void> {
    const code = await this.act({ action: "clear_input" });
    if (code !== null) throw new Error(code);
    const heading = this.host.panel.querySelector<HTMLElement>("h3");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
  }

  /** The flags the document carries (Input changed with Dismiss flag, Run failed), above the actions. */
  private flagNotes(): HTMLElement[] {
    const r = this.review;
    const out: HTMLElement[] = [];
    // On hold, the hold is the one flag (#721 hold and rerun): no Input changed chip or Dismiss flag beside it.
    const input = r.hold ? null : inputChangedText(r);
    const chip = input ? this.inputChangedChip() : null;
    if (chip) out.push(h("div", { class: "rv-flag rv-flag-input" }, chip, h("span", {}, inputChangedDetail(r))));
    else if (input) {
      out.push(
        h(
          "div",
          { class: "rv-flag rv-flag-input", role: "status" },
          icon("flag"),
          h("span", {}, input),
          stateControls(r).clearInput ? this.dismissFlagButton() : null,
        ),
      );
    }
    const failed = runFailedText(r.flags?.runFailed);
    if (failed)
      out.push(h("div", { class: "rv-flag rv-flag-failed", role: "status" }, icon("flag"), h("span", {}, failed)));
    return out;
  }

  /** The loop's own marks a person may set: the label (as its router declares them) and the set's gate and tier. */
  private loopControls(): HTMLElement[] {
    const r = this.review;
    const out: HTMLElement[] = [];
    const options = r.labelOptions ?? [];
    if (options.length > 0) {
      const select = h(
        "select",
        {
          aria: { label: "Label" },
          disabled: this.busy,
          onChange: () => void this.act({ action: "label", label: select.value === "" ? null : select.value }),
        },
        h("option", { attrs: { value: "" } }, "No label"),
        ...[...new Set([...(r.label ? [r.label] : []), ...options])].map((l) =>
          h("option", { attrs: { value: l } }, l),
        ),
      );
      select.value = r.label ?? "";
      out.push(h("label", { class: "rv-pick" }, "Label ", select));
    }
    const c = stateControls(r);
    if (c.gateTier && r.set) {
      const tier = h(
        "select",
        {
          aria: { label: "Gate tier" },
          disabled: this.busy,
          onChange: () => void this.act({ action: "gate_tier", tier: tier.value === "" ? null : Number(tier.value) }),
        },
        h("option", { attrs: { value: "" } }, "People only"),
        ...[1, 2, 3, 4, 5].map((n) => h("option", { attrs: { value: String(n) } }, `Tier ${n}`)),
      );
      tier.value = r.set.gateTier === null ? "" : String(r.set.gateTier);
      out.push(h("label", { class: "rv-pick" }, "Gate tier ", tier));
    }
    return out;
  }

  private finishForm(): HTMLElement {
    const routing = this.review.routing;
    // A brief whose project still runs (#721 critic check G4): two answers, never a second project beside it.
    if (routing?.finishProject) return this.finishProjectForm(routing.finishProject);
    // Where the finish goes to the router now (not an alternative waiting on its group), the step says so: its
    // heading, its name and its confirm.
    const handsTo = routing?.router && routing.finishRoutes !== false ? routing.router.name : null;
    const title = handsTo ? finishAndHandText() : "Mark finished";
    const form = h("div", { class: "rv-form", role: "group", aria: { label: title } });
    const note = h("textarea", {
      attrs: { placeholder: "Note (optional)", rows: "3" },
      aria: { label: "Finish note" },
      onInput: () => (this.finishNote = note.value),
    });
    note.value = this.finishNote;
    append(
      form,
      h("h3", {}, title),
      h(
        "p",
        {},
        // A finish that reaches the router says what starts (#721 FH); never "nothing waits on it", which its router
        // makes untrue (#721 E-3).
        handsTo
          ? `${finishHandsToText()}${
              // One fact for "a next stage is possible" (#721 R15 SC7, P2): never on ended work or the last stage.
              routing?.usuallyNext &&
              nextStageExpected({ lastStage: routing.lastStage === true, workState: this.review.workEnded ?? null })
                ? ` ${usuallyNextText(routing.usuallyNext)}`
                : ""
            } ${finishedRepublishText(this.review.set?.report === true)}`
          : `This closes the document as finished without a review: nothing waits on it${
              this.review.routing?.router ? `. ${groupWaitText()}` : ", and the loop is told"
            }. ${finishedRepublishText(this.review.set?.report === true)}`,
      ),
      // Edited after a hand-off that started an agent (#721 R6-8): what finishing it again does.
      this.review.handAgainAfterEdit ? h("p", {}, this.review.handAgainAfterEdit) : null,
      note,
      h(
        "div",
        { class: "rv-actions" },
        this.button(title, () => void this.finishPlain(), "primary", "finish"),
        this.button("Cancel", () => {
          this.form = "none";
          this.render();
        }),
      ),
    );
    return form;
  }

  /**
   * Mark finished. A brief whose project started running since the page was read is refused (project_running): the
   * page reads the review again and the step offers the two answers in place of the error.
   */
  private async finishPlain(): Promise<void> {
    const code = await this.act({ action: "finish", ...(this.finishNote.trim() ? { note: this.finishNote } : {}) });
    if (code !== "document_finish_refused") return;
    await this.host.loadLatest().catch(() => undefined);
    if (!this.review.routing?.finishProject) return;
    this.error = "";
    this.form = "finish";
    this.render();
  }

  /**
   * Finishing a brief whose project still runs (critic round 10): keep going (the default), redo from a stage (the
   * stages before it are kept), or start over (dangerous, never the default). Each says what happens to reviews.
   */
  private finishProjectForm(running: string): HTMLElement {
    const v = this.review.currentVersion;
    const stages = this.review.routing?.finishStages ?? [];
    const current = stages[stages.length - 1];
    const stage = current?.label ?? running;
    const title = `Finish v${v}`;
    const form = h("div", { class: "rv-form", role: "group", aria: { label: title } });
    const note = this.finishNote.trim() ? { note: this.finishNote } : {};
    const finish = (then: "start_over" | "keep") => void this.act({ action: "finish", then, ...note });
    const choice = (line: string, ...controls: HTMLElement[]) =>
      h("div", { class: "rv-choice" }, h("p", {}, line), h("div", { class: "rv-actions" }, ...controls));
    append(
      form,
      h("h3", {}, title),
      h("p", {}, finishProjectRunningText(stage, current?.briefVersion ?? null, v)),
      choice(
        keepGoingText(stage, current?.briefVersion ?? null, v),
        this.button(KEEP_GOING_TEXT, () => finish("keep"), "primary", "finish"),
      ),
    );
    // Redo keeps the stages before the chosen one: with one stage so far there is nothing to keep.
    if (stages.length > 1) {
      const chosen = stages.some((s) => s.setId === this.redoFrom) ? this.redoFrom! : current.setId;
      const at = stages.findIndex((s) => s.setId === chosen);
      const id = "rv-redo-stage";
      const pick: HTMLSelectElement = h(
        "select",
        {
          class: "rv-redo-stage",
          attrs: { id },
          disabled: this.busy,
          onChange: () => {
            this.redoFrom = pick.value;
            this.render();
          },
        },
        ...stages.map((s) => h("option", { attrs: { value: s.setId } }, s.label)),
      );
      pick.value = chosen;
      append(
        form,
        choice(
          redoText(
            stages.map((s) => s.label),
            at,
            v,
          ),
          h("label", { attrs: { for: id } }, REDO_FROM_TEXT),
          pick,
          this.button(
            REDO_BUTTON_TEXT,
            () => void this.act({ action: "finish", then: "redo", redoFrom: chosen, ...note }),
            "neutral",
          ),
        ),
      );
    }
    append(
      form,
      choice(
        startOverText(v),
        this.button(startOverButtonText(v), () => finish("start_over"), "danger"),
      ),
      h(
        "div",
        { class: "rv-actions" },
        this.button("Cancel", () => {
          this.form = "none";
          this.redoFrom = null;
          this.render();
        }),
      ),
    );
    return form;
  }

  /** "Mark replaced by…": the newer document, picked from the set's or typed as a link or id. */
  private replaceForm(): HTMLElement {
    const form = h("div", { class: "rv-form", role: "group", aria: { label: "Mark replaced by" } });
    const siblings = (this.host.planDocuments?.() ?? []).filter((d) => !d.current && !d.removed);
    const confirm = h(
      "button",
      {
        type: "button",
        class: "primary",
        disabled: this.busy || documentIdOf(this.replaceBy) === null,
        onClick: () => {
          const id = documentIdOf(this.replaceBy);
          if (id) void this.act({ action: "replace", byDocumentId: id });
        },
      },
      icon("replace"),
      "Mark replaced",
    );
    const sync = () => (confirm.disabled = this.busy || documentIdOf(this.replaceBy) === null);
    const field = h("input", {
      type: "text",
      class: "rv-link",
      attrs: { placeholder: "A document link or id", autocomplete: "off", spellcheck: "false" },
      aria: { label: "Newer document" },
      onInput: () => {
        this.replaceBy = field.value;
        sync();
      },
    });
    field.value = this.replaceBy;
    form.append(
      h("h3", {}, "Mark replaced by…"),
      h(
        "p",
        {},
        "This closes the document as replaced by a newer one in the same set, or by the same agent. It stays here, read-only, as the record. Reopen brings it back.",
      ),
    );
    if (siblings.length > 0) {
      const pick = h(
        "select",
        {
          aria: { label: "Newer document in this set" },
          onChange: () => {
            this.replaceBy = pick.value;
            field.value = pick.value;
            sync();
          },
        },
        h("option", { attrs: { value: "" } }, "Pick from this set"),
        ...siblings.map((d) => h("option", { attrs: { value: d.id } }, d.title)),
      );
      form.append(h("label", { class: "rv-pick" }, "In this set ", pick));
    }
    form.append(
      h("label", { class: "rv-pick" }, "Or a link ", field),
      h(
        "div",
        { class: "rv-actions" },
        confirm,
        this.button("Cancel", () => {
          this.form = "none";
          this.render();
        }),
      ),
    );
    return form;
  }

  /** A confirm step: a heading, what confirming does, and Confirm / Cancel. */
  private confirmStep(
    label: string,
    heading: string,
    explain: string,
    confirm: string,
    run: () => void,
    glyph: IconName,
  ): HTMLElement {
    return h(
      "div",
      { class: "rv-form", role: "group", aria: { label } },
      h("h3", {}, heading),
      h("p", {}, explain),
      h(
        "div",
        { class: "rv-actions" },
        this.button(confirm, run, "primary", glyph),
        this.button("Cancel", () => {
          this.form = "none";
          this.render();
        }),
      ),
    );
  }

  /**
   * Reopen for review's confirm step (#721 recovery 1): what reopening does, line by line (core review.ts
   * reopenLinesOf, the lines reopen_document's preview gives), then Reopen and Cancel.
   */
  private reopenForm(): HTMLElement {
    const lines = reopenLinesOf(this.review);
    const form = this.confirmStep(
      "Reopen for review",
      "Reopen for review",
      "Reopening does this:",
      "Reopen",
      () => void this.act({ action: "reopen" }),
      "reopen",
    );
    form.querySelector("p")?.after(h("ul", { class: "rv-reopen-preview" }, ...lines.map((l) => h("li", {}, l))));
    return form;
  }

  /**
   * Why Take it back is gone (core takeBackTooLate: the owner's finished brief, its hand-off started an agent, its
   * project not ended), with Dismiss (#721 R16 P8). A dismissal is for that hand-off (its finish event) and is kept in
   * this browser, so it survives a reload; a new finish shows the line again.
   */
  private tooLateLine(line: string | null, finishId: string | null): HTMLElement | null {
    if (!line || (finishId !== null && (this.tooLateDismissed === finishId || tooLateDismissed(finishId)))) return null;
    return h(
      "p",
      { class: "rv-too-late" },
      line,
      " ",
      h(
        "button",
        {
          type: "button",
          class: "link",
          onClick: () => {
            if (finishId !== null) {
              this.tooLateDismissed = finishId;
              keepTooLateDismissed(finishId);
            }
            this.render();
          },
        },
        "Dismiss",
      ),
    );
  }

  /** Take it back: refused when the hand-off moved on since the page was read (or its run is not theirs to stop). */
  private async takeBack(): Promise<void> {
    this.takeBackTried = true;
    const code = await this.act({ action: "take_back" });
    if (code === "document_finish_refused") {
      // Refused: the block shows what is true now, in place (#721 R7-10): no "deciding…" and no Take it back left
      // beside the refusal. The page's own reason (takeBackTooLate) says which agent started; else the general one.
      await this.host.loadLatest().catch(() => undefined);
      this.error = this.review.takeBackTooLate ? "" : TAKE_BACK_REFUSED_TEXT;
      this.render();
    }
  }

  /** Stop the work… with its ⓘ on one row, and its folded line under it (#721 R16 3.7). */
  private stopWorkExplained(): HTMLElement[] {
    const { row, line } = this.explained(
      "Stop the work",
      this.button(STOP_THE_WORK_TEXT, () => this.open("stop_handoff"), "neutral", "stop"),
      stopTheWorkExplainText(),
    );
    return [h("div", { class: "rv-explained-row" }, ...row), line];
  }

  /** Stop the work… on a brief whose router already started an agent (finish.ts stopHandoff). */
  private stopHandoffForm(): HTMLElement {
    return this.confirmStep(
      STOP_THE_WORK_TEXT,
      STOP_THE_WORK_TEXT,
      stopTheWorkConfirmText(),
      "Stop",
      () => void this.act({ action: "stop_handoff" }),
      "stop",
    );
  }

  private archiveForm(): HTMLElement {
    return this.confirmStep(
      "Archive",
      "Archive this document",
      "It becomes read-only and leaves the document lists. You can unarchive it later.",
      "Archive",
      () => void this.act({ action: "archive", archived: true }),
      "archive",
    );
  }

  private async openSubmit(): Promise<void> {
    this.form = "submit";
    this.picked = new Set(this.review.reviewers.flatMap((x) => (x.ref ? [x.ref] : [])));
    this.approver = this.review.finalApprover?.ref ?? "";
    this.query = "";
    this.newLink = null;
    this.copied = false;
    await this.loadCandidates();
  }

  private closeForm(): void {
    this.form = "none";
    this.newLink = null;
    this.render();
  }

  private async loadCandidates(): Promise<void> {
    try {
      const c = await this.host.api.reviewCandidates();
      this.candidates = [
        ...c.members.map((m) => ({ ref: m.principalId, name: m.name, member: true })),
        ...c.guests.map((g) => ({ ref: `guest:${g.guestId}`, name: `${g.name} (guest)`, member: false })),
      ];
      this.error = "";
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.render();
  }

  private async createLink(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.error = "";
    this.render();
    try {
      const link = await this.host.api.createCommentLink();
      this.newLink = `${location.origin}${link.path}`;
      this.copied = false;
    } catch (err) {
      this.error = errorMessage(err);
    }
    this.busy = false;
    this.render();
  }

  private submitForm(): HTMLElement {
    const form = h("div", { class: "rv-form", role: "group", aria: { label: "Reviewers" } }, h("h3", {}, "Reviewers"));
    const all = this.candidates ?? [];
    const rows: { el: HTMLElement; name: string }[] = [];
    const noMatch = h("p", { class: "rv-mine", role: "status" }, PICKER.noMatch);
    // Filters in place (no re-render), so the search box keeps focus while typing.
    const filter = () => {
      let shown = 0;
      for (const r of rows) {
        const on = matchesQuery(r.name, this.query);
        r.el.hidden = !on;
        if (on) shown++;
      }
      noMatch.hidden = shown > 0 || rows.length === 0;
    };
    if (all.length > 1) {
      const search = h("input", {
        type: "search",
        class: "rv-search",
        attrs: { placeholder: PICKER.find },
        aria: { label: PICKER.find },
        onInput: (e) => {
          this.query = (e.target as HTMLInputElement).value;
          filter();
        },
      });
      search.value = this.query;
      form.append(search);
    }
    const list = h("div", { class: "rv-pick-list" });
    for (const c of all) {
      const box = h("input", {
        type: "checkbox",
        aria: { label: c.name },
        onChange: (e) => {
          if ((e.target as HTMLInputElement).checked) this.picked.add(c.ref);
          else this.picked.delete(c.ref);
          this.render();
        },
      });
      box.checked = this.picked.has(c.ref);
      const el = h("label", { class: "rv-pick" }, box, c.name);
      rows.push({ el, name: c.name });
      list.append(el);
    }
    form.append(list, noMatch);
    filter();
    if (all.length <= 1) form.append(h("p", { class: "rv-mine" }, PICKER.onlyYou));
    if (this.newLink) {
      const field = h("input", {
        type: "text",
        class: "rv-link",
        attrs: { readonly: "" },
        aria: { label: "Comment link" },
      });
      field.value = this.newLink;
      const url = this.newLink;
      form.append(
        h("p", { class: "rv-mine", role: "status" }, PICKER.linkShown),
        h(
          "div",
          { class: "rv-actions" },
          field,
          h(
            "button",
            {
              type: "button",
              class: "tonal",
              onClick: () => {
                void navigator.clipboard?.writeText(url).then(() => {
                  this.copied = true;
                  this.render();
                });
                field.select();
              },
            },
            this.copied ? PICKER.copied : PICKER.copy,
          ),
          h("button", { type: "button", class: "neutral", onClick: () => void this.loadCandidates() }, PICKER.refresh),
        ),
      );
    } else {
      form.append(
        h(
          "div",
          { class: "rv-actions" },
          h(
            "button",
            { type: "button", class: "neutral", disabled: this.busy, onClick: () => void this.createLink() },
            icon("link"),
            PICKER.createLink,
          ),
        ),
      );
    }
    const select = h(
      "select",
      { aria: { label: "Final approver" }, onChange: (e) => (this.approver = (e.target as HTMLSelectElement).value) },
      h("option", { attrs: { value: "" } }, "No final approver"),
      ...all.filter((c) => c.member).map((c) => h("option", { attrs: { value: c.ref } }, c.name)),
    );
    select.value = this.approver;
    form.append(h("label", { class: "rv-pick" }, "Final approver (optional) ", select));
    form.append(
      h(
        "div",
        { class: "rv-actions" },
        h(
          "button",
          {
            type: "button",
            class: "primary",
            disabled: this.busy || this.picked.size === 0,
            onClick: () =>
              void this.act({ action: "submit", reviewers: [...this.picked], finalApproverId: this.approver || null }),
          },
          icon(startsReview(this.review.state) ? "send" : "reviewers"),
          startsReview(this.review.state) ? PICKER.submit : PICKER.save,
        ),
        h("button", { type: "button", class: "neutral", onClick: () => this.closeForm() }, "Cancel"),
      ),
    );
    return form;
  }

  /** Whether the bar shows a native option set (every open member an alternative, nothing built). */
  private options(): boolean {
    return this.host.planKind?.() === "options";
  }

  /** The documents a choice may reject now (see chooseCandidates). */
  private chooseOptions(): ChooseCandidate[] {
    const documents = this.host.planDocuments?.() ?? [];
    const kind = this.host.planKind?.() ?? "plan";
    // Only an alternative is chosen (option-b/ among option-a/, option-c/), never a shared part such as screens/;
    // in an option set every open member is one.
    const open = documents.filter(
      (d) =>
        !d.removed &&
        (kind === "options" || d.path !== "plan.md") &&
        ["in_review", "changes_requested", "approved"].includes(d.reviewState),
    );
    if (!alternativeSets(open, kind).some((s) => s.docs.some((d) => d.current))) return [];
    return chooseCandidates(documents, kind);
  }

  private chooseForm(): HTMLElement {
    const documents = this.host.planDocuments?.() ?? [];
    const path = documents.find((d) => d.current)?.path ?? "this option";
    const r = this.review;
    const approved = r.state === "approved";
    // This option ends approved when it is, or when the viewer's approval is the last one it needs.
    const chosenEndsApproved = approved || r.progress.total - r.progress.approved <= 1;
    const form = h("div", { class: "rv-form", role: "group", aria: { label: "Choose this option" } });
    form.append(
      h("h3", {}, `Choose ${path}`),
      chooseStep({
        chosenPath: path,
        chosenApproved: approved,
        candidates: this.chooseOptions(),
        // An option set is never built: no "ready to build" sentence.
        readyAfter: (rejectIds) =>
          this.options()
            ? null
            : chosenEndsApproved &&
              documents.every((d) => d.current || d.removed || rejectIds.has(d.id) || d.reviewState === "approved"),
        ...(this.options() ? { keepText: "stays in the set" } : {}),
        state: this.chooseState,
        busy: this.busy,
        onConfirm: (reject, note) => void this.choose(reject, note),
        onCancel: () => {
          this.form = "none";
          this.render();
        },
      }),
    );
    return form;
  }

  /** Makes the choice; on success the card says what it did and what the plan still waits for. */
  private async choose(reject: string[], note: string | undefined): Promise<void> {
    const documents = this.host.planDocuments?.() ?? [];
    const chosen = documents.find((d) => d.current)?.path ?? "this option";
    const ids = new Set(reject);
    const code = await this.act({ action: "choose", versionNumber: this.read, reject, ...(note ? { note } : {}) });
    if (code !== null) return;
    const waiting = documents
      .filter((d) => !d.current && !d.removed && !ids.has(d.id) && d.reviewState !== "approved")
      .map((d) => d.path);
    this.lastChoice = choiceResult({
      chosenPath: chosen,
      chosenApproved: this.review.state === "approved",
      rejectedPaths: documents.filter((d) => ids.has(d.id)).map((d) => d.path),
      waitingPaths: waiting,
      kind: this.host.planKind?.() ?? "plan",
    });
    this.render();
  }

  private rejectForm(): HTMLElement {
    const form = h("div", { class: "rv-form", role: "group", aria: { label: "Reject" } });
    form.append(
      h("h3", {}, "Reject this document"),
      h("p", {}, this.options() ? OPTION_REJECT_EXPLAIN : REJECT_EXPLAIN),
    );
    const note = h("textarea", {
      attrs: { placeholder: "Why (required), for example: Option B was chosen", rows: "3" },
      aria: { label: "Reject note" },
      onInput: () => {
        this.rejectNote = note.value;
        confirm.disabled = this.busy || note.value.trim() === "";
      },
    });
    note.value = this.rejectNote;
    const confirm = h(
      "button",
      {
        type: "button",
        class: "danger",
        disabled: this.busy || this.rejectNote.trim() === "",
        onClick: () => void this.act({ action: "reject", note: this.rejectNote }),
      },
      icon("reject"),
      "Reject",
    );
    form.append(
      note,
      h(
        "div",
        { class: "rv-actions" },
        confirm,
        h(
          "button",
          {
            type: "button",
            class: "neutral",
            onClick: () => {
              this.form = "none";
              this.render();
            },
          },
          "Cancel",
        ),
      ),
    );
    return form;
  }

  private forceForm(): HTMLElement {
    const form = h("div", { class: "rv-form", role: "group", aria: { label: "Force approve" } });
    // Its warning first (#721 R16 3.7): the panel's line for it is folded, so the step says it before anything happens.
    form.append(h("h3", {}, "Force approve"), h("p", {}, forceExplainText(Boolean(this.review.routing?.router))));
    const lines = pendingLines(this.review);
    // The owner's override of a hold (only the owner is offered it then): say what approving now does.
    if (this.review.hold && !this.review.hold.rewriting)
      form.append(h("p", {}, forceOnHoldText(this.review.hold.facts)));
    form.append(
      h("p", {}, "This approves the current version over:"),
      h("ul", { class: "rv-pending" }, ...lines.map((l) => h("li", {}, l))),
    );
    const note = h("textarea", {
      attrs: { placeholder: "Why (required)", rows: "3" },
      aria: { label: "Force approve note" },
      onInput: () => {
        this.forceNote = note.value;
        confirm.disabled = this.busy || note.value.trim() === "";
      },
    });
    note.value = this.forceNote;
    const confirm = h(
      "button",
      {
        type: "button",
        class: "primary",
        disabled: this.busy || this.forceNote.trim() === "",
        onClick: () => void this.act({ action: "force", note: this.forceNote }),
      },
      icon("force"),
      "Force approve",
    );
    form.append(
      note,
      h(
        "div",
        { class: "rv-actions" },
        confirm,
        h(
          "button",
          {
            type: "button",
            class: "neutral",
            onClick: () => {
              this.form = "none";
              this.render();
            },
          },
          "Cancel",
        ),
      ),
    );
    return form;
  }

  /** Runs one action; never throws. Returns the error code on failure (shown in the panel unless the caller handles it). */
  /** Which hold action waits for its confirm (#721 hold and rerun): confirmed in place before anything happens. */
  private holdConfirm: "rewrite" | "as_is" | null = null;

  /**
   * The hold's card (#721 hold and rerun): for a writer, Rewrite with <agent> and Review as is, each confirmed in place
   * (or, without an agent to rewrite it, who can act); for anyone else, that there is nothing to do yet.
   */
  private holdCard(
    card: (tone: string, title: string, ...body: Array<Node | string | null>) => HTMLElement,
    text: (t: string) => HTMLElement,
  ): HTMLElement {
    const r = this.review;
    const hold = r.hold!;
    const title = "On hold";
    if (!hold.canRewrite && !hold.canReviewAsIs) return card("wait", title, text(reviewerHoldText(hold.owner)));
    const stage = r.set?.stage ?? null;
    const name = stage ?? "this document";
    if (this.holdConfirm) {
      const rewrite = this.holdConfirm === "rewrite";
      return card(
        "todo",
        title,
        text(
          rewrite
            ? rewriteConfirmText({
                name,
                stage: stage !== null,
                budgetGroup: hold.budgetGroup ?? null,
                h: hold.facts,
                version: r.currentVersion,
              })
            : reviewAsIsConfirmText(r.currentVersion),
        ),
        h(
          "div",
          { class: "rv-actions" },
          this.button(
            rewrite ? REWRITE_CONFIRM_TEXT : REVIEW_AS_IS_TEXT,
            () => void (rewrite ? this.rewriteHeld() : this.reviewAsIs()),
            "primary",
          ),
          this.button(
            "Cancel",
            () => {
              this.holdConfirm = null;
              this.render();
            },
            "neutral",
          ),
        ),
      );
    }
    return card(
      "todo",
      title,
      text(hold.isOwner ? "Rewrite it, or send it to review as is?" : `${hold.owner} decides; you may too.`),
      h(
        "div",
        { class: "rv-actions" },
        hold.canRewrite && hold.agent
          ? this.button(
              rewriteWithText(),
              () => {
                this.holdConfirm = "rewrite";
                this.render();
              },
              "primary",
            )
          : null,
        hold.canReviewAsIs
          ? this.button(
              REVIEW_AS_IS_TEXT,
              () => {
                this.holdConfirm = "as_is";
                this.render();
              },
              "tonal",
            )
          : null,
      ),
      hold.canRewrite ? null : text(noRewriteText(hold.owner, hold.isOwner, hold.design === true)),
    );
  }

  /** Review as is: the clear (core clearInputChange), then the review as it is now. */
  private async reviewAsIs(): Promise<void> {
    this.holdConfirm = null;
    await this.act({ action: "clear_input" });
  }

  /** Rewrite: the send as a rewrite (core input-threads.ts), then the latest review. */
  private async rewriteHeld(): Promise<void> {
    if (this.busy) return;
    this.holdConfirm = null;
    this.busy = true;
    this.error = "";
    this.render();
    try {
      await this.host.api.rewrite();
      this.busy = false;
      // The page's review and text, as they are now (the run shows the document as rewriting).
      await this.host.loadLatest();
      this.render();
    } catch (err) {
      this.busy = false;
      this.error = errorMessage(err);
      this.render();
    }
  }

  private async act(body: ReviewAction): Promise<string | null> {
    if (this.busy) return "busy";
    this.lastChoice = null;
    this.busy = true;
    this.error = "";
    this.render();
    try {
      const out = await this.host.api.review(body);
      this.form = "none";
      this.newLink = null;
      this.forceNote = "";
      this.rejectNote = "";
      this.finishNote = "";
      this.replaceBy = "";
      this.chooseState = { ticks: new Set(), note: "" };
      this.busy = false;
      this.apply(out.review);
      return null;
    } catch (err) {
      this.busy = false;
      this.error = errorMessage(err);
      this.render();
      return err instanceof ApiError ? err.code : "internal_error";
    }
  }

  private async verdict(verdict: "approve" | "request_changes"): Promise<void> {
    const note = this.note.trim() ? this.note : undefined;
    const code = await this.act({ action: "verdict", verdict, versionNumber: this.read, ...(note ? { note } : {}) });
    if (code === null) {
      this.note = "";
      this.noteTyped = false;
      this.noteSaved = false;
      this.changesOpen = false;
      this.raced = null;
      this.render();
      return;
    }
    if (code !== "document_version_conflict") return;
    // Lost the race: inline (not a toast), the note stays typed, the page loads the latest version,
    // the changes since the version they read open, and the buttons name the new version.
    const conflictError = this.error;
    this.error = "";
    const before = this.read;
    await this.host.loadLatest();
    if (this.review.currentVersion === before) {
      // The refetch failed or was put off (the page is saving): the newer version is not known yet,
      // so there is nothing to show. The usual message stands; the note stays typed.
      this.error = conflictError;
      this.render();
      return;
    }
    this.read = this.review.currentVersion;
    this.raced = { verdict };
    this.host.showChanges(before, this.read);
    this.render();
  }

  /** Sets the note on the viewer's verdict that counts now: the same verdict again, with the box's text. */
  private async saveNote(mine: "approved" | "changes_requested"): Promise<void> {
    const verdict = mine === "approved" ? "approve" : "request_changes";
    const code = await this.act({ action: "verdict", verdict, versionNumber: this.read, note: this.note });
    if (code !== null) return;
    this.noteTyped = false;
    this.noteSaved = true;
    this.render();
  }

  private async reviewNewer(): Promise<void> {
    const before = this.read;
    await this.host.loadLatest();
    this.read = this.review.currentVersion;
    this.host.showChanges(before, this.read);
    this.render();
  }
}

/** A finish that redid a stage, in History: " and asked for <stage> to be built again" after "finished v<n>". */
function redoneSuffix(
  redone: readonly { eventId: string; stage: string }[] | undefined,
  eventId: string,
  then?: "keep" | "redo" | "start_over",
): string {
  const r = redone?.find((x) => x.eventId === eventId);
  if (r) return ` ${redoneHistoryText(r.stage)}`;
  // The owner's recorded choice (#721 R16 4.3): History says it from the finish, as the card does.
  return then ? ` ${finishThenHistoryText(then)}` : "";
}
