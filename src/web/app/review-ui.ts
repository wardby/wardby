/**
 * The review banner (under the title) and the Review tab, shared by the Markdown page and the design
 * page. Names and notes are set as text (dom.ts). Actions are shown only to those allowed (`can`, from
 * the server). The newer-version flow (spec "Page"): the panel remembers the version the viewer read,
 * which follows the version the page shows (live updates show a newer one in place); when a newer one
 * is current but not shown (unsaved edits, a conflict) the verdict buttons become "Review vN"; when a
 * verdict loses the race the page says so inline, keeps the typed note, shows the changes and relabels
 * the buttons.
 */
import {
  ApiError,
  errorMessage,
  type Api,
  type ProjectActionCode,
  type ReviewAction,
  type ReviewPayload,
  type ReviewState,
} from "./api.js";
import { relativeTime } from "./comments.js";
import { append, clear, h } from "./dom.js";
import type { PlanSetPayload } from "../../core/plans/page-payload.js";
import { chooseStep, type ChooseStepState } from "./choose-ui.js";
import { openChoose, type ChooseOption, type ChooseView } from "./compare-ui.js";
import { documentWords } from "../../core/states/words.js";
import { icon, type IconName } from "./icons.js";
import {
  bannerText,
  bannerTitle,
  changeOnly,
  forceLabel,
  stageLines,
  issueChoiceButtons,
  projectButtons,
  EVENT_LABEL,
  ASK_TO_REOPEN,
  REJECT_EXPLAIN,
  REJECTED_NOTE,
  OPTION_REJECT_EXPLAIN,
  OPTION_REJECTED_NOTE,
  alternativeSets,
  approveAloneNote,
  chooseCandidates,
  choiceResult,
  type ChooseCandidate,
  type SetKind,
  isLockedState,
  isReopenCopy,
  lockBannerText,
  READ_ONLY_SWITCH,
  matchesQuery,
  myCurrentVerdict,
  myVerdictVersion,
  waitingOnMe,
  newerNote,
  PICKER,
  pendingLines,
  raceNote,
  reviewerChip,
  verdictControls,
  MAX_STOP_REASON,
  dateInputValue,
  PROJECT_ACTION_TEXT,
  inSet,
} from "./review-model.js";

/** A job's refusal code in plain words. */
const ROUTING_REFUSAL: Record<string, string> = {
  review_route_limit: "Stopped: this decision started the most agents its router allows.",
  review_router_invalid: "Not routed: the router is no longer a router.",
  run_refused: "Not routed: the router's run was refused (budget).",
  run_failed: "Not routed: the router's run failed to start.",
  route_failed: "Not routed: something went wrong starting the router.",
};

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
  /**
   * Locked (approved or archived) changed, or is first known (called once from the constructor), or
   * a locked state changed word (approved to archived and back).
   */
  onLock(locked: boolean, state: ReviewState, readOnly: boolean): void;
  onState(state: ReviewState): void;
  /** The plan's documents (the plan bar's), for "Choose this option"; none outside a plan. */
  planDocuments?(): PlanSetPayload["documents"];
  /** The kind of set the plan bar shows (a native option set's "options"); "plan" when absent. */
  planKind?(): SetKind;
  /** The banner at the top of the page, shown while the document is locked (lockBannerText); hidden otherwise. */
  lockBanner?: HTMLElement;
  /**
   * Where the page's Read only switch goes: the right end of the editing row (the formatting toolbar, or the lock
   * banner that takes its place). Hidden for a viewer who cannot switch it.
   */
  readOnlySlot?: HTMLElement;
  /** The linked agent's name the page may show (DocumentPayload.document.agentName), or null. */
  agentName?(): string | null;
}

type Form =
  | "none"
  | "submit"
  | "changes"
  | "force"
  | "reject"
  | "choose"
  | "reopen"
  | "archive"
  | "project_stop"
  | "project_date"
  | "project_done";

/** The id of the Read only switch's description (one switch per page, in the editing row). */
const READ_ONLY_DESCRIPTION_ID = "ro-switch-desc";

/** How many reviewers show before "Show all". */
const REVIEWERS_SHOWN = 5;

/** Each project action's line icon (icons.ts), beside its words. */
const PROJECT_ICON: Record<ProjectActionCode, IconName> = {
  park: "park",
  unpark: "unpark",
  change_date: "park",
  reopen: "reopen",
  mark_done: "done",
  stop: "stop",
};

/** What the owner actions do, folded under them. */
const OWNER_EXPLAIN =
  "Park takes the project out of everyone's Waiting for me until you unpark it or its date comes. Mark project done ends it as done; Stop ends it unfinished. Nothing starts on an ended project, and you can reopen it later.";

/** What the verdict buttons do, folded under them: only the buttons shown. */
function verdictExplain(i: {
  approve: string | null;
  changes: string | null;
  choose: boolean;
  /** Whether a router hears the verdict; null when the viewer is not told (a share-link guest). */
  routed: boolean | null;
}): string[] {
  const out: string[] = [];
  if (i.choose) out.push("Choose this option keeps it and rejects the other options you tick, in one step.");
  if (i.approve)
    out.push(`${i.approve} records your approval of this version; once every reviewer approves, it is approved.`);
  if (i.changes)
    out.push(
      `${i.changes} asks you what needs to change, then asks the writer for a new version; your reason goes with it.`,
    );
  if (i.routed !== null)
    out.push(
      i.routed ? "The router then decides what starts next." : "With no router, a verdict starts nothing on its own.",
    );
  return out;
}

/**
 * An "ⓘ What each does" fold: closed or open as this browser last left it (localStorage, per fold), so someone who
 * has read it once is not shown it again.
 */
function explainFold(which: "verdict" | "owner", lines: string[]): HTMLDetailsElement {
  const key = `wardby.explain.${which}`;
  const fold = h(
    "details",
    { class: "rv-explain" },
    h("summary", {}, "ⓘ What each does"),
    ...lines.map((l) => h("p", { class: "muted" }, l)),
  );
  try {
    fold.open = localStorage.getItem(key) === "1";
  } catch {
    /* no storage: closed */
  }
  fold.addEventListener("toggle", () => {
    try {
      localStorage.setItem(key, fold.open ? "1" : "0");
    } catch {
      /* not kept */
    }
  });
  return fold;
}

/** An options stage's option reads one of these; it is never reviewed. */
const OPTION_STATES = new Set<string>(["option", "chosen", "not_chosen"]);

export class ReviewPanel {
  private review: ReviewPayload;
  private read: number;
  private note = "";
  /** The force note as typed: kept across re-renders (a failed force keeps it). */
  private forceNote = "";
  /** The reason typed in the Request changes step (required: the writer gets it with the comments). */
  private changesNote = "";
  /** The reject note as typed: kept across re-renders (a failed reject keeps it). */
  private rejectNote = "";
  /** Stop's reason, and the park date as typed ("YYYY-MM-DD"), kept across re-renders. */
  private stopReason = "";
  private parkDate = "";
  /** Which date step is open: Park (the date is optional) or Change date (it is needed). */
  private dateAction: "park" | "change_date" = "park";
  /** The documents ticked in the "Choose this option" checklist (ids), and its optional note. */
  private chooseState: ChooseStepState = { ticks: new Set(), note: "" };
  /** What the last choice made here did, shown in the next-step card until the next action. */
  private lastChoice: string | null = null;
  /** The option picked in the options stage's choose step, kept across re-renders (a live refresh redraws the panel). */
  /** The options stage's compare page while open (compare-ui.ts). */
  private stageView: ChooseView | null = null;
  private raced: { verdict: "approve" | "request_changes" } | null = null;
  private form: Form = "none";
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
  /** Reviewers past the first five are shown (Show all was pressed). */
  private allReviewers = false;

  constructor(
    private readonly host: ReviewHost,
    review: ReviewPayload,
    readVersion: number,
  ) {
    this.review = review;
    this.read = readVersion;
    this.wasLocked = this.locked;
    host.onState(review.state);
    host.onLock(this.wasLocked, review.state, review.readOnly === true);
    this.render();
  }

  /** The page takes no edits: approved, rejected or archived, or read only. */
  get locked(): boolean {
    return isLockedState(this.review.state) || this.review.readOnly === true;
  }

  apply(review: ReviewPayload): void {
    const before = this.review.state;
    const readOnlyBefore = this.review.readOnly === true;
    this.review = review;
    // A reopen's copy of the version read holds the same content: it counts as read.
    if (isReopenCopy(review, this.read, review.currentVersion)) this.read = review.currentVersion;
    this.host.onState(review.state);
    const reworded = review.state !== before || (review.readOnly === true) !== readOnlyBefore;
    if (this.locked !== this.wasLocked || (this.locked && reworded)) {
      this.wasLocked = this.locked;
      this.host.onLock(this.locked, review.state, review.readOnly === true);
    }
    this.render();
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
    // Rebuilt controls must not drop keyboard focus to the page: the lock banner's Make editable (gone once it is
    // editable) hands it to the editing row's switch.
    const active = document.activeElement;
    const fromLockBanner = active instanceof HTMLElement && this.host.lockBanner?.contains(active) === true;
    this.renderBanner();
    this.renderLockBanner();
    this.renderReadOnlySlot();
    this.renderPanel();
    if (fromLockBanner && !this.host.lockBanner?.contains(document.activeElement))
      this.host.readOnlySlot?.querySelector<HTMLElement>(".rb-readonly")?.focus();
  }

  /** The editing row's switch, updated in place so it keeps focus across a toggle. */
  private renderReadOnlySlot(): void {
    const slot = this.host.readOnlySlot;
    if (!slot) return;
    const r = this.review;
    if (r.can.setReadOnly !== true) {
      clear(slot);
      slot.hidden = true;
      return;
    }
    slot.hidden = false;
    const existing = slot.querySelector<HTMLButtonElement>("button.rb-readonly");
    if (existing) this.syncReadOnlySwitch(existing);
    else {
      // What the switch does is its description, read with it: the hover title alone reaches no touch screen and no
      // screen reader. While it is on, the lock banner above the document says so in words too.
      const desc = h("span", { class: "sr-only", attrs: { id: READ_ONLY_DESCRIPTION_ID } });
      slot.append(this.readOnlySwitch()!, desc);
      this.syncReadOnlySwitch(slot.querySelector<HTMLButtonElement>("button.rb-readonly")!);
    }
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
      stateWords: r.stateWords,
      version: r.currentVersion,
      canAct: r.state === "archived" ? r.can.unarchive : r.can.reopen,
      agentName: this.host.agentName?.() ?? null,
      readOnly: r.readOnly === true,
      canSetReadOnly: r.can.setReadOnly === true,
      inStage: inSet(r),
    });
    clear(el);
    el.hidden = b === null;
    if (!b) return;
    el.append(b.text);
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
              : action.kind === "editable"
                ? void this.act({ action: "read_only", readOnly: false })
                : void this.act({ action: "archive", archived: false }),
        },
        action.label,
      ),
      action.after,
    );
  }

  /**
   * Opens the Review tab on the "Choose this option" step (the work index's Choose…), when the panel offers it: the
   * server allows the choice and there is something to reject. False otherwise (nothing opens).
   */
  startChoose(): boolean {
    if (this.stageChoice() !== null) {
      this.host.showReviewTab();
      this.openStageChoose();
      return true;
    }
    if (this.review.can.choose !== true || this.chooseOptions().length === 0) return false;
    this.host.showReviewTab();
    this.open("choose");
    return true;
  }

  /** Opens the Review tab on the Reopen for review confirm step (the lock banner's button). */
  startReopen(): void {
    this.host.showReviewTab();
    this.open("reopen");
  }

  /**
   * A Read only switch, for a member with write: one click turns it on or off (setReadOnly). It is independent of
   * the review lock, so it stays usable while the document is approved or archived.
   */
  private readOnlySwitch(): HTMLButtonElement | null {
    if (this.review.can.setReadOnly !== true) return null;
    const b = h(
      "button",
      {
        type: "button",
        role: "switch",
        // The label may be hidden on a narrow screen (styles.css): the name stays.
        aria: { label: READ_ONLY_SWITCH.label, describedby: READ_ONLY_DESCRIPTION_ID },
        // The state at the click, not at drawing: the row's switch is updated in place.
        onClick: () => void this.act({ action: "read_only", readOnly: this.review.readOnly !== true }),
      },
      h("span", { class: "rb-track", aria: { hidden: "true" } }),
      h("span", { class: "rb-ro-label", aria: { hidden: "true" } }, READ_ONLY_SWITCH.label),
    );
    this.syncReadOnlySwitch(b);
    return b;
  }

  private syncReadOnlySwitch(b: HTMLButtonElement): void {
    const on = this.review.readOnly === true;
    b.className = `rb-readonly${on ? " on" : ""}`;
    const desc = b.ownerDocument.getElementById(READ_ONLY_DESCRIPTION_ID);
    if (desc) desc.textContent = on ? READ_ONLY_SWITCH.explainOn : READ_ONLY_SWITCH.explainOff;
    b.setAttribute("aria-checked", on ? "true" : "false");
    b.title = on ? READ_ONLY_SWITCH.onTitle : READ_ONLY_SWITCH.offTitle;
    // Not `disabled`: that would drop keyboard focus mid-toggle. A click while busy does nothing (act).
    b.setAttribute("aria-disabled", this.busy ? "true" : "false");
  }

  private renderBanner(): void {
    const r = this.review;
    const { banner } = this.host;
    clear(banner);
    banner.className = `review-banner state-${r.state}`;
    // The review status sits in the top bar beside the title: the state and its progress, opening the Review tab.
    append(
      banner,
      h(
        "button",
        { type: "button", class: "rb-status", title: "Open the Review tab", onClick: () => this.host.showReviewTab() },
        // A dot in the state's colour (CSS), then the state and progress as one line, cut short with the full text on hover.
        h("span", { class: "rb-text", title: bannerTitle(r) }, bannerText(r)),
        h("span", { class: "rb-more", aria: { hidden: "true" } }, "›"),
      ),
      r.can.review && r.currentVersion !== this.read && !this.raced
        ? h("span", { class: "rb-newer", role: "status" }, newerNote(this.read, r.currentVersion))
        : null,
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
    clear(panel);
    panel.classList.add("rv-panel");
    if (this.error) panel.append(h("div", { class: "err tp-err", role: "alert" }, this.error));
    if (this.raced)
      panel.append(h("div", { class: "rv-race", role: "alert" }, raceNote(this.raced.verdict, this.read)));
    // A step (editing reviewers, force approve, reject, choose) has the panel to itself until it is confirmed or
    // cancelled: no verdict buttons, other actions, reviewers or history beside it.
    if (this.form !== "none") {
      panel.classList.add("rv-focused");
      panel.append(this.stateLines());
      if (this.form === "submit") panel.append(this.submitForm());
      if (this.form === "changes") panel.append(this.changesForm());
      if (this.form === "force") panel.append(this.forceForm());
      if (this.form === "reject") panel.append(this.rejectForm());
      if (this.form === "choose") panel.append(this.chooseForm());
      if (this.form === "reopen") panel.append(this.reopenForm());
      if (this.form === "archive") panel.append(this.archiveForm());
      if (this.form === "project_stop") panel.append(this.stopForm());
      if (this.form === "project_date") panel.append(this.dateForm());
      if (this.form === "project_done") panel.append(this.doneForm());
      return;
    }
    panel.classList.remove("rv-focused");
    // The Review tab, in order: the next-step card (the one filled button), the state's words, Reviewers (owed
    // first), History, Routing, then the other actions (the project's split into everyday and weighty).
    // An option's card already says its state (nextStep): its words are not repeated under it.
    const option = this.review.stage?.of === "document" && OPTION_STATES.has(this.review.stage.state);
    panel.append(this.nextStep());
    if (!option) panel.append(this.stateLines());
    const actions = this.sections();
    // On an approved document a reviewer may still request changes: their review, right under the card.
    const own = actions.find((el) => el.dataset.section === "review");
    if (own) panel.append(own);
    this.reviewersSection(panel);
    if (r.events.length) {
      panel.append(
        h("h3", {}, "History"),
        h(
          "ul",
          { class: "rv-events" },
          ...r.events.map((e) =>
            h(
              "li",
              {},
              h("span", { class: "rv-when", title: e.createdAt }, relativeTime(e.createdAt)),
              ` ${e.actorName} ${EVENT_LABEL[e.kind] ?? e.kind} v${e.versionNumber}`,
              e.note ? h("div", { class: "rv-note" }, e.note) : null,
            ),
          ),
        ),
      );
    }
    this.routingSection(panel);
    panel.append(...actions.filter((el) => el !== own));
  }

  /** In a set: the stage's headline, line and marker lines as the server wrote them; else the document's own state. */
  private stateLines(): HTMLElement {
    const r = this.review;
    return h(
      "div",
      { class: "rv-state-block" },
      r.stage
        ? h("div", { class: "rv-state" }, bannerText(r))
        : h(
            "div",
            { class: "rv-state" },
            h("span", { class: `chip review-chip state-${r.state}` }, r.stateWords),
            " ",
            bannerText(r),
          ),
      ...stageLines(r).map((l) => h("div", { class: "rv-stage-line muted" }, l)),
    );
  }

  /** Reviewers: those who still owe a verdict on this version first, then the rest; five, then "Show all". */
  private reviewersSection(panel: HTMLElement): void {
    const r = this.review;
    if (!r.reviewers.length) {
      if (r.finalApprover) panel.append(h("div", { class: "rv-final" }, `Final approver: ${r.finalApprover.name}`));
      return;
    }
    const owes = (x: ReviewPayload["reviewers"][number]) => !x.current || x.verdict === "none";
    const ordered = [...r.reviewers.filter(owes), ...r.reviewers.filter((x) => !owes(x))];
    const shown = this.allReviewers ? ordered : ordered.slice(0, REVIEWERS_SHOWN);
    const list = h("ul", { class: "rv-reviewers", aria: { label: "Reviewers" } });
    for (const x of shown) {
      list.append(
        h(
          "li",
          {},
          h("span", { class: "rv-name" }, x.name),
          h("span", { class: `chip verdict-${x.verdict}${x.current ? "" : " older"}` }, reviewerChip(x)),
          x.note ? h("div", { class: "rv-note" }, x.note) : null,
        ),
      );
    }
    panel.append(h("h3", {}, "Reviewers"), list);
    if (ordered.length > shown.length)
      panel.append(
        h(
          "button",
          {
            type: "button",
            class: "link rv-show-all",
            onClick: () => {
              this.allReviewers = true;
              this.render();
              // The button is gone: focus goes to the list it opened.
              const list = this.host.panel.querySelector<HTMLElement>(".rv-reviewers");
              list?.setAttribute("tabindex", "-1");
              list?.focus();
            },
          },
          `Show all ${ordered.length}`,
        ),
      );
    if (r.finalApprover) panel.append(h("div", { class: "rv-final" }, `Final approver: ${r.finalApprover.name}`));
  }

  /** Where review actions go: the router now, and for each recent action what it started or why it did not. */
  private routingSection(panel: HTMLElement): void {
    // None for a share-link guest: router and agent names stay inside the instance.
    if (!this.review.routing) return;
    const { router, jobs } = this.review.routing;
    panel.append(
      h("h3", {}, "Routing"),
      h("div", { class: "rv-final" }, router ? `Routed to ${router.name}` : "No router: review actions start nothing."),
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
            h("span", { class: "rv-when", title: j.at }, relativeTime(j.at)),
            j.outcome === null || j.outcome === "starting"
              ? " Routing…"
              : j.outcome in ROUTING_WAIT
                ? ` ${ROUTING_WAIT[j.outcome]}`
                : j.outcome === "started"
                  ? j.started.length
                    ? j.started
                        .map((c) => ` ${j.routerName} started: ${c.agentName}${c.task ? ` — ${c.task}` : ""}`)
                        .join(";")
                    : " Routed; no agent started."
                  : ` ${ROUTING_REFUSAL[j.outcome] ?? "Not routed."}`,
          ),
        ),
      ),
    );
  }

  /** The note and verdict buttons; with `choose`, "Choose this option" is the primary action and the verdicts plain. */
  private verdictBox(choose = false, explain = false): HTMLElement {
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
      changeOnly: changeOnly(r),
    });
    if (c.status) box.append(h("div", { class: "rv-mine", role: "status" }, c.status));
    if (!c.review && !c.approve && !c.changes) return box;
    const note = h("textarea", {
      attrs: { placeholder: "Note (optional)", rows: "3" },
      aria: { label: "Review note" },
      onInput: (e) => (this.note = (e.target as HTMLTextAreaElement).value),
    });
    note.value = this.note;
    box.append(note);
    const btn = (label: string, run: () => void, variant: ButtonVariant) =>
      h("button", { type: "button", class: variant, disabled: this.busy, onClick: run }, label);
    if (c.review) {
      box.append(btn(c.review, () => void this.reviewNewer(), "primary"));
      return box;
    }
    const row = h("div", { class: "rv-actions" });
    if (choose) row.append(this.button("Choose this option", () => this.open("choose"), "primary", "choose"));
    const hinted = (b: HTMLButtonElement) => {
      // Change my verdict: its tooltip says which verdict it gives.
      if (c.hint) b.title = c.hint;
      return b;
    };
    if (c.approve)
      row.append(
        hinted(this.button(c.approve, () => void this.verdict("approve"), choose ? "neutral" : "primary", "approve")),
      );
    if (c.changes) row.append(hinted(this.button(c.changes, () => this.openChanges(), "neutral", "changes")));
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
    if (alone) box.append(h("p", { class: "rv-set-note muted" }, alone));
    if (explain)
      box.append(
        explainFold(
          "verdict",
          verdictExplain({
            approve: c.approve,
            changes: c.changes,
            choose,
            routed: r.routing ? r.routing.router !== null : null,
          }),
        ),
      );
    return box;
  }

  /** Request changes asks for the reason first; a note already typed in the verdict box starts it. */
  private openChanges(): void {
    this.changesNote = this.note;
    this.open("changes");
    this.host.panel.querySelector<HTMLTextAreaElement>(".rv-form textarea")?.focus();
  }

  private open(form: Form): void {
    if (form === "choose") {
      const ticked = this.chooseOptions().filter((c) => c.ticked);
      this.chooseState = { ticks: new Set(ticked.map((c) => c.id)), note: "" };
    }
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

  /**
   * The next-step card: the one boxed thing in the panel, its edge coloured by state, saying what (if anything) the
   * viewer should do now, with that action as the panel's only primary button.
   */
  private nextStep(): HTMLElement {
    const r = this.review;
    const can = r.can;
    const card = (tone: string, title: string, ...body: Array<Node | string | null>) =>
      h("section", { class: `rv-card tone-${tone}`, aria: { label: title } }, h("h3", {}, title), ...body);
    const text = (t: string) => h("p", {}, t);
    if (this.lastChoice) return card("done", "Choice made", text(this.lastChoice));
    // A project's options stage: the owner picks one option, from its page or from the overview; nothing is rejected.
    const stageChoice = this.stageChoice();
    if (stageChoice !== null)
      return card(
        "todo",
        r.stage?.headline ?? r.stateWords,
        text(stageChoice === "option" ? "Pick this option to build on." : "Pick one of the options to build on."),
        this.button(
          stageChoice === "option" ? "Choose this option" : "Choose an option",
          () => this.openStageChoose(),
          "primary",
          "choose",
        ),
      );
    // An option of an options stage is never reviewed (docs/states.md): its card is its stage's words, with no action.
    if (r.stage?.of === "document" && OPTION_STATES.has(r.stage.state))
      return card(
        r.stage.state === "option" ? "draft" : "done",
        r.stage.headline,
        r.stage.line ? text(r.stage.line) : null,
      );
    const choosable = can.choose === true && this.chooseOptions().length > 0;
    switch (r.state) {
      case "draft":
        return can.submit
          ? card(
              "draft",
              "Not in review yet",
              text("Choose who reviews it to start the review."),
              this.button(PICKER.start, () => void this.openSubmit(), "primary", "send"),
            )
          : card("draft", "Not in review yet", text("The owner hasn't asked for reviews yet."));
      case "approved": {
        const by = r.events.find((e) => e.kind === "approved" || e.kind === "force_approved");
        const when = by ? relativeTime(by.createdAt) : "";
        // "12m" reads as "12m ago"; "just now" as is; an older date as "on 2026-11-20".
        const ago = /^\d+[mhd]$/.test(when) ? `${when} ago` : when === "just now" ? when : `on ${when}`;
        // The state's words are the server's (the headline); this line says only who and when.
        const lines = [text(r.forced || !by ? r.headline : `v${r.currentVersion} by ${by.actorName}, ${ago}.`)];
        // In a set the stage decides what comes next (its words are in the banner): nobody is told to ask for a reopen.
        if (!inSet(r)) lines.push(text(can.reopen ? "Nothing to do here." : ASK_TO_REOPEN));
        else if (!can.review) lines.push(text("Nothing to do here."));
        return card("done", r.stateWords, ...lines);
      }
      case "rejected": {
        const ev = r.events.find((e) => e.kind === "rejected");
        return card(
          "out",
          this.options() ? "Out of the set" : "Out of the plan",
          text(ev?.note ? `Rejected: “${ev.note}”` : "Rejected."),
          can.reopen ? null : text(this.options() ? OPTION_REJECTED_NOTE : REJECTED_NOTE),
        );
      }
      case "archived":
        return card(
          "out",
          r.stateWords,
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
        // A next step only while it waits on the viewer (review-model.ts waitingOnMe): a reviewer whose verdict on
        // this version is given sees who it waits for, with their verdict and Change my verdict below.
        if (can.review && waitingOnMe(r)) {
          const prompt = !choosable
            ? "Give your review."
            : this.options()
              ? "Pick this option, or give your review."
              : "Pick this option for the plan, or give your review.";
          return card("todo", "Your next step", text(prompt), this.verdictBox(choosable, true));
        }
        const mine = can.review ? this.verdictBox(false) : null;
        // In a set the stage says who has it (its line is the server's): no second wording here.
        if (r.stage) return card("wait", "Waiting", ...[bannerText(r), ...stageLines(r)].map(text), mine);
        // The headline and who it waits for, as the server wrote them (states/words.ts waitingForLine).
        return card("wait", "Waiting", text(r.waitingLine ?? r.headline), mine);
      }
    }
  }

  /** "Plan" and "Manage": every other action the viewer may take, as plain buttons; a heading only when it has some. */
  private sections(): HTMLElement[] {
    const r = this.review;
    const can = r.can;
    const out: HTMLElement[] = [];
    const section = (title: string, buttons: HTMLElement[], key = "") => {
      if (buttons.length)
        out.push(
          h(
            "div",
            { class: "rv-section", data: key ? { section: key } : {} },
            h("h4", {}, title),
            h("div", { class: "rv-actions" }, ...buttons),
          ),
        );
    };
    // On an approved document a reviewer may still request changes: their review, below the card.
    if (r.state === "approved" && can.review) section("Your review", [this.verdictBox(false)], "review");
    const plan: HTMLElement[] = [];
    // In review, Choose is the card's primary action; once approved it is one of the plan actions.
    if (can.choose && r.state === "approved" && this.chooseOptions().length > 0)
      plan.push(this.button("Choose this option", () => this.open("choose"), "neutral", "choose"));
    if (can.reject) plan.push(this.button("Reject", () => this.open("reject"), "neutral", "reject"));
    section(this.options() ? "Options" : "Plan", plan);
    // The issue to confirm (a set that joined a project with another issue): the project owner keeps one.
    section(
      "Issue to confirm",
      issueChoiceButtons(r).map((b) =>
        this.button(b.label, () => void this.act({ action: "project_issue", use: b.use }), "neutral"),
      ),
    );
    // The project's own actions (spec section 13), for its owner: the everyday ones, then the weighty ones (which
    // end the project), each with its icon and words, and what each does folded under them.
    const everyday: HTMLElement[] = [];
    const weighty: HTMLElement[] = [];
    for (const b of projectButtons(r)) {
      const heavy = b.action === "stop" || b.action === "mark_done";
      const btn = this.button(
        b.label,
        () => this.projectAction(b.action),
        b.action === "stop" ? "danger" : "neutral",
        PROJECT_ICON[b.action],
      );
      (heavy ? weighty : everyday).push(btn);
    }
    if (everyday.length || weighty.length)
      out.push(
        h(
          "div",
          { class: "rv-section rv-owner", data: { section: "owner" } },
          h("h4", {}, "Owner actions"),
          everyday.length ? h("div", { class: "rv-actions rv-everyday" }, ...everyday) : null,
          weighty.length ? h("div", { class: "rv-actions rv-weighty" }, ...weighty) : null,
          explainFold("owner", [OWNER_EXPLAIN]),
        ),
      );
    const manage: HTMLElement[] = [];
    if (can.submit && r.state !== "draft")
      manage.push(this.button(PICKER.edit, () => void this.openSubmit(), "neutral", "reviewers"));
    if (can.force) manage.push(this.button(forceLabel(r), () => this.open("force"), "neutral", "force"));
    if (can.reopen) manage.push(this.button("Reopen for review", () => this.open("reopen"), "neutral", "reopen"));
    if (can.archive) manage.push(this.button("Archive", () => this.open("archive"), "neutral", "archive"));
    else if (can.archiveBlocked) {
      // A project's stage keeps this document (archive-guard.ts): Archive shows, disabled, with the rule's words.
      const b = this.button("Archive", () => undefined, "neutral", "archive");
      b.disabled = true;
      b.setAttribute("aria-describedby", "rv-archive-blocked");
      manage.push(b, h("div", { class: "rv-note", attrs: { id: "rv-archive-blocked" } }, can.archiveBlocked.reason));
    }
    section("Manage", manage);
    return out;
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

  private reopenForm(): HTMLElement {
    const n = this.review.currentVersion;
    return this.confirmStep(
      "Reopen for review",
      "Reopen for review",
      `This starts v${n + 1}, a copy of v${n}, and puts it in review: every reviewer approves again.${
        this.review.state === "rejected" ? " It goes back into the plan." : ""
      } v${n} stays in History as the record.`,
      "Reopen",
      () => void this.act({ action: "reopen" }),
      "reopen",
    );
  }

  /** A project button: Unpark and Reopen act at once (each undoes itself); the others open their step. */
  private projectAction(action: ProjectActionCode): void {
    if (action === "unpark" || action === "reopen") {
      void this.act({ action: "project", projectAction: action });
      return;
    }
    if (action === "stop") this.form = "project_stop";
    else if (action === "mark_done") this.form = "project_done";
    else {
      this.dateAction = action;
      this.parkDate = action === "change_date" ? (this.review.stage?.project?.parkedUntil?.slice(0, 10) ?? "") : "";
      this.form = "project_date";
    }
    this.render();
  }

  private cancelButton(): HTMLButtonElement {
    return this.button("Cancel", () => {
      this.form = "none";
      this.render();
    });
  }

  private stopForm(): HTMLElement {
    const form = h("div", { class: "rv-form", role: "group", aria: { label: "Stop the project" } });
    form.append(h("h3", {}, "Stop the project"), h("p", {}, PROJECT_ACTION_TEXT.stop));
    const reason = h("textarea", {
      attrs: {
        placeholder: "Why (optional), for example: Out of scope",
        rows: "3",
        maxlength: String(MAX_STOP_REASON),
      },
      aria: { label: "Reason for stopping" },
      onInput: () => {
        this.stopReason = reason.value;
      },
    });
    reason.value = this.stopReason;
    const run = () =>
      void this.act({
        action: "project",
        projectAction: "stop",
        ...(this.stopReason.trim() ? { reason: this.stopReason } : {}),
      });
    form.append(
      reason,
      h("div", { class: "rv-actions" }, this.button("Stop project", run, "danger"), this.cancelButton()),
    );
    return form;
  }

  private dateForm(): HTMLElement {
    const park = this.dateAction === "park";
    const title = park ? "Park the project" : "Change the park date";
    const form = h("div", { class: "rv-form", role: "group", aria: { label: title } });
    form.append(h("h3", {}, title), h("p", {}, park ? PROJECT_ACTION_TEXT.park : PROJECT_ACTION_TEXT.changeDate));
    const confirm = this.button(
      park ? "Park" : "Change date",
      () => {
        const until = this.parkDate ? new Date(`${this.parkDate}T00:00:00`).toISOString() : undefined;
        void this.act({ action: "project", projectAction: this.dateAction, ...(until ? { until } : {}) });
      },
      "primary",
    );
    confirm.disabled = this.busy || (!park && this.parkDate === "");
    const date = h("input", {
      type: "date",
      attrs: { min: dateInputValue(1), max: dateInputValue(365) },
      aria: { label: park ? "Until (optional)" : "Until" },
      onInput: () => {
        this.parkDate = date.value;
        confirm.disabled = this.busy || (!park && date.value === "");
      },
    });
    date.value = this.parkDate;
    form.append(date, h("div", { class: "rv-actions" }, confirm, this.cancelButton()));
    return form;
  }

  private doneForm(): HTMLElement {
    return this.confirmStep(
      "Mark the project done",
      "Mark the project done",
      PROJECT_ACTION_TEXT.markDone,
      "Mark done",
      () => void this.act({ action: "project", projectAction: "mark_done" }),
      "approve",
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
          icon(this.review.state === "draft" ? "send" : "reviewers"),
          this.review.state === "draft" ? PICKER.submit : PICKER.save,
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
  /**
   * The choice on a project's options stage this page offers its viewer: "option" on an option's own page (Choose this
   * option), "overview" on the overview while the stage is Choosing (Choose an option); null otherwise. The server
   * decides (`can.choose` and the stage's actions); the page only places the step.
   */
  private stageChoice(): "option" | "overview" | null {
    const r = this.review;
    if (r.can.choose !== true || !r.stage) return null;
    if (r.stage.actions.includes("choose_this_option")) return "option";
    if (r.stage.state === "choosing" && r.stage.actions.includes("choose_option") && this.stageOptions().length > 0)
      return "overview";
    return null;
  }

  /** The options stage's live options, as the bar lists them: not removed, not archived, not this page. */
  private stageOptions(): ReturnType<NonNullable<ReviewHost["planDocuments"]>> {
    return (this.host.planDocuments?.() ?? []).filter(
      (d) => d.option !== undefined && !d.removed && d.reviewState !== "archived" && !d.current,
    );
  }

  /**
   * Opens the options stage's compare page (compare-ui.ts): every option on the overview, or straight on the question
   * for this option on its own page. The choice names one option and rejects nothing; the server stores it on the
   * stage. A refusal stays in the page's question, with the note kept.
   */
  private openStageChoose(): void {
    const mode = this.stageChoice();
    const stage = this.review.stage;
    if (mode === null || !stage || this.stageView) return;
    const live = (this.host.planDocuments?.() ?? []).filter(
      (d) => d.option !== undefined && !d.removed && d.reviewState !== "archived",
    );
    const asOption = (d: (typeof live)[number]): ChooseOption => ({
      id: d.id,
      title: d.title,
      kind: d.kind,
      versionNumber: d.versionNumber,
      stateWords: d.stateWords,
      pagePath: d.pagePath,
      ...(d.card ? { card: d.card } : {}),
    });
    const here = live.find((d) => d.current);
    const options =
      mode === "option"
        ? here
          ? live.map(asOption)
          : [{ id: "", title: "this option", kind: "document" as const, stateWords: stage.headline, pagePath: "" }]
        : this.stageOptions().map(asOption);
    this.stageView = openChoose(document.body, {
      headline: stage.headline,
      options,
      notChosen: documentWords("not_chosen", null).label,
      previewSrc: (o) => `/d/api/${encodeURIComponent(o.id)}/board-preview`,
      ...(mode === "option" ? { only: here?.id ?? "" } : {}),
      onChoose: (o, note) => this.chooseOnStage(mode === "option" ? null : o, note),
      onClose: () => {
        this.stageView = null;
      },
    });
  }

  /**
   * Makes the options stage's choice: this page's option (`option` null) or another, posted to that option. Throws the
   * refusal's message for the compare page to show; on success the page reloads and says what was chosen.
   */
  private async chooseOnStage(option: ChooseOption | null, note: string | undefined): Promise<void> {
    const body: ReviewAction = {
      action: "choose",
      versionNumber: option === null ? this.read : (option.versionNumber ?? 1),
      reject: [],
      ...(note ? { note } : {}),
    };
    try {
      if (option === null) {
        const out = await this.host.api.review(body);
        this.stageView = null;
        this.apply(out.review);
        // The choice is stored on the overview: reload so the set bar shows it too (Chosen, Not chosen).
        await this.host.loadLatest();
        return;
      }
      await this.host.api.reviewOf(option.id, body);
    } catch (err) {
      throw new Error(errorMessage(err), { cause: err });
    }
    this.stageView = null;
    await this.host.loadLatest();
    // Said once the reload is done, as the compare page closes: a render during the reload (a live update) must not
    // say it while the compare page is still open.
    this.lastChoice = `You chose ${option.title}.`;
    this.render();
  }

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

  private changesForm(): HTMLElement {
    const name = `Request changes on v${this.read}`;
    const form = h("div", { class: "rv-form", role: "group", aria: { label: name } });
    form.append(h("h3", {}, name), h("p", {}, "Say what needs to change. The writer gets it with your comments."));
    const reason = h("textarea", {
      attrs: { placeholder: "What needs to change (required)", rows: "4" },
      aria: { label: "What needs to change (required)" },
      onInput: () => {
        this.changesNote = reason.value;
        send.disabled = this.busy || reason.value.trim() === "";
      },
    });
    reason.value = this.changesNote;
    const send = h(
      "button",
      {
        type: "button",
        class: "primary",
        disabled: this.busy || this.changesNote.trim() === "",
        onClick: () => void this.verdict("request_changes", this.changesNote),
      },
      icon("changes"),
      "Request changes",
    );
    form.append(
      reason,
      h(
        "div",
        { class: "rv-actions" },
        send,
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
    const name = forceLabel(this.review);
    const form = h("div", { class: "rv-form", role: "group", aria: { label: name } });
    form.append(h("h3", {}, name));
    const lines = pendingLines(this.review);
    form.append(
      h("p", {}, "This approves the current version over:"),
      h("ul", { class: "rv-pending" }, ...lines.map((l) => h("li", {}, l))),
    );
    const note = h("textarea", {
      attrs: { placeholder: "Why (required)", rows: "3" },
      aria: { label: `${name} note` },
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
      name,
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
      this.stopReason = "";
      this.parkDate = "";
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

  private async verdict(verdict: "approve" | "request_changes", typed = this.note): Promise<void> {
    const note = typed.trim() ? typed : undefined;
    const code = await this.act({ action: "verdict", verdict, versionNumber: this.read, ...(note ? { note } : {}) });
    if (code === null) {
      this.note = "";
      this.changesNote = "";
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

  private async reviewNewer(): Promise<void> {
    const before = this.read;
    await this.host.loadLatest();
    this.read = this.review.currentVersion;
    this.host.showChanges(before, this.read);
    this.render();
  }
}
