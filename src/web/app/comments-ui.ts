/**
 * The comment dialog, one for documents and designs: the composer and thread
 * popover (with the ⋯ menu and @mention list) and the threads panel. What is
 * commented on (highlights or pins, the gesture that starts a comment, margin
 * badges) is the anchoring surface's (surface.ts): text-surface.ts for documents.
 */
import {
  ApiError,
  codeMessage,
  errorMessage,
  type Anchor,
  type Api,
  liveComments,
  type DocumentPayload,
  type InputNoteView,
  type InputThreadView,
  type LateNoteNotice,
  type ThreadView,
  type Viewer,
} from "./api.js";
import { kindIcon, kindTitle } from "./kind-icon.js";
import { isLockedState } from "./review-model.js";
import {
  candidateFrom,
  decodeMentions,
  encodeMentions,
  initials,
  mentionQuery,
  previewText,
  relativeTime,
  type MentionCandidate,
} from "./comments.js";
import {
  CARRIED_COMMENTS_LEAD,
  CARRIED_COMMENTS_TAIL,
  REPLACED_COMMENTS_LEAD,
  REPLACED_COMMENTS_TAIL,
} from "../../core/documents/review-state.js";
import {
  agentAuthorText,
  alreadyInText,
  broughtIntoText,
  CLOSED_OPEN_COMMENTS_TEXT,
  quoteMatcher,
  RESOLVE_HELP_TEXT,
  SEND_AGAIN_TEXT,
  sendAgainConfirmText,
  SEND_FROM_NEXT_LEAD,
  SEND_FROM_NEXT_TAIL,
  SEND_INSTRUCTION_LABEL,
  sendSelectedTitleText,
  sentToAgentText,
  INPUT_THREADS_HEADING,
  INPUT_THREADS_LEAD,
  inputSendText,
  inputSendWhoText,
  inputThreadsCapText,
  NO_OWN_COMMENTS,
  originalLine,
  nothingOpenText,
  resolvedThreadText,
} from "../../core/documents/input-thread-words.js";
import {
  LATE_NOTE_READ,
  lateNoteEntryText,
  lateNoteNoticeText,
  lateVerdictEntryText,
  lateVerdictNoticeText,
  SEND_TO_AGENT_TEXT,
} from "../../core/work/state.js";
import { append, clear, h, placeAt, renderBody, trapFocus } from "./dom.js";
import { liveTimeEl } from "./time.js";
import type { AnchorSurface, DraftStart } from "./surface.js";

/**
 * A comment's body; a brought-in thread's last line ("Original: …") becomes a link titled by the document it came
 * from (#721 E10), never a raw /d/ path.
 */
function commentBody(body: string, names: ReadonlyMap<string, string>): DocumentFragment {
  const o = originalLine(body);
  const frag = renderBody(o ? o.rest : body, names);
  if (o)
    frag.append(
      h("br"),
      "Original: ",
      h("a", { attrs: { href: `/d/${encodeURIComponent(o.documentId)}` } }, o.title ?? "the document it came from"),
    );
  return frag;
}

const RANK: Record<string, number> = { none: 0, read: 1, comment: 2, write: 3, owner: 4 };
export const atLeast = (access: string, need: string) => (RANK[access] ?? 0) >= RANK[need];

/** "Mine": a thread I started (even if I deleted that comment since) or have a live comment on. */
/** The Comments panel's heading while it shows one person's threads. */
/** `shown` of `total` past the cap (only the newest comments' ids reach the page): says so rather than seem complete. */
export const commentsByText = (name: string, shown?: number, total?: number): string =>
  shown !== undefined && total !== undefined && total > shown
    ? `Comments by ${name} on this version (the newest ${shown} of ${total})`
    : `Comments by ${name} on this version`;

const isMine = (t: ThreadView) => t.startedByMe || liveComments(t).some((c) => c.mine);

type Filter = "open" | "all" | "resolved" | "sent" | "mine";

/** Sent to an agent: here, or brought into another document's send (#721 R16 4.4: an input thread is sent from there). */
export function isSent(t: Pick<ThreadView, "sentAt" | "broughtInto">): boolean {
  return !!t.sentAt || !!t.broughtInto?.length;
}
const FILTERS: [Filter, string][] = [
  ["open", "Open"],
  ["all", "All"],
  ["resolved", "Resolved"],
  ["sent", "Sent to agent"],
  ["mine", "Mine"],
];
const POLL_MS = 15_000;
/** The @-list's entry for the document's agent: picking it (or typing @agent) ticks Send to agent. Never encoded. */
const AGENT_REF = "@agent";
const AGENT_WORD = /(^|\s)@agent\b/i;
const NOT_SENT =
  "Posted, but not sent to the agent: only an editor can send an open thread, on a document that isn't locked.";
/** Shown in the composer while a guest changes their name. */
export const GUEST_RENAME_NOTE = "Earlier comments stay under your old name.";
/** Codes postThread returns after the thread was created, when only the send to the agent failed. */
const SEND_AFTER_CREATE = new Set([
  "comment_thread_already_sent",
  "document_too_large_for_agent",
  "document_agent_unavailable",
  "document_not_agent_linked",
  "comment_send_rate_limited",
  "document_send_failed",
]);

export interface CommentsHost {
  api: Api;
  /** What is commented on: marks, the gesture that starts a comment, where a popover opens. */
  surface: AnchorSurface;
  shareToken?: string;
  /** Elements the dialog draws into. */
  stage: HTMLElement;
  page: HTMLElement;
  panel: HTMLElement;
  count: HTMLElement;
  /** Called when the viewer changes (guest registration). */
  onViewer(viewer: Viewer): void;
  /** Leaves an earlier version shown in the Edits tray and returns to the latest, so a thread can be positioned. */
  returnToLatest?(): void;
  /**
   * The page's notice of late verdict notes on its inputs (#721 change 2): one line per reviewer, drawn here on every
   * payload. Absent: no notice.
   */
  lateNotice?: HTMLElement;
  /** Opens the Comments tray (the notice's "Read it" shows the note there). */
  showPanel?(): void;
  /**
   * The closed page's note under the lock banner (#721 E6): its open comments go to no agent from here, and where to
   * send them from. Drawn here on every payload. Absent: no note.
   */
  closedNote?: HTMLElement;
}

interface Pop {
  el: HTMLElement;
  kind: "draft" | "thread";
  threadId?: string;
  /** The draft's anchor and quote (drafts only). */
  start?: DraftStart;
  editing?: string;
  confirmDelete?: string;
  changingName?: boolean;
  menuOpen?: boolean;
  error?: string;
  picked: MentionCandidate[];
  suggest?: { list: MentionCandidate[]; idx: number; start: number };
  /** @agent ticked Send to agent once; unticking it afterwards is the person's choice. */
  agentTicked?: boolean;
  returnFocus: Element | null;
}

export class CommentsUI {
  viewer: Viewer;
  canSend = false;
  threads: ThreadView[] = [];
  /** Shown names by mention ref: members from /mentions, this document's guests from the payload. */
  private names = new Map<string, string>();
  private candidates: MentionCandidate[] = [];
  /** The document's linked agent, for the @agent entry (members only, from the page payload). */
  private agentName: string | null = null;
  private filter: Filter = "open";
  /** Showing only the threads one person commented on (the Review tab's "Left N comments"): their name. */
  /** "Comments by": whose, and the exact comments counted for them (Review tab, Reviewers list). */
  private byAuthor: { name: string; ids: Set<string>; total: number } | null = null;
  private selected: string | null = null;
  private checked = new Set<string>();
  private pop: Pop | null = null;
  private layoutQueued = false;
  private panelError = "";
  /** True while the Edits tray shows an earlier version: no comment button, badges or new comments. */
  private suspended = false;
  /** Open comments on the document's inputs (the "Comments on inputs" section), from the page payload. */
  private inputThreads: NonNullable<DocumentPayload["inputThreads"]> | null = null;
  /** The input thread being sent now (its button waits). */
  private sendingInput: string | null = null;
  /** The newer document that replaced this one, when the viewer can read it (the server says so): the panel's note. */
  private replacedBy: { id: string; title: string; carried?: boolean } | null = null;
  /** A closed document's next stage (#721 E6): where its open comments are sent from. */
  private nextStage: { id: string; title: string } | null = null;
  /** The document's review state is closed (locked: comments go to no agent from here, the server's canSend rule). */
  private closed = false;
  /** This document's title and text (#721 E13): an input comment it already quotes is marked "Already in <title>". */
  private docTitle = "";
  /** Whether this version's text quotes a comment (#721 E13): normalised once per version, each thread's answer kept. */
  private quotes: ((comment: string) => boolean) | null = null;
  private quotedThreads = new Map<string, boolean>();
  private quotedText: string | null = null;
  /** The input thread whose send waits for "Send again" (it is already quoted here, #721 E13). */
  private confirmAgain: string | null = null;
  /** Send selected's confirm is open (#721 E1), with the note typed for the agent. */
  private sendConfirm = false;
  private sendNote = "";
  private sendingSelected = false;
  /** What the last send did ("Sent 2 comments to <agent>. It will reply here."), until the next action. */
  private sentNote = "";

  constructor(
    private readonly host: CommentsHost,
    viewer: Viewer,
  ) {
    this.viewer = viewer;
    this.wire();
  }

  private get surface(): AnchorSurface {
    return this.host.surface;
  }

  /** A comment body as one line of plain text, with mentions named (badge and pin tooltips). */
  preview(body: string): string {
    return previewText(originalLine(body)?.rest ?? body, this.names);
  }

  // ---- permissions ----------------------------------------------------------

  /** Comment access: a member or guest with comment, or a visitor on a comment link (who registers first). */
  get canComment(): boolean {
    return atLeast(this.viewer.access, "comment");
  }
  private get canWrite(): boolean {
    return atLeast(this.viewer.access, "write");
  }
  private get needsName(): boolean {
    return this.viewer.kind === "anonymous" || !!this.pop?.changingName;
  }
  private canResolve(t: ThreadView): boolean {
    return this.canWrite || (this.viewer.kind !== "anonymous" && t.startedByMe);
  }
  /** Whether the open composer may send its thread now: a new comment, or a reply as the ⋯ menu offers; never an edit. */
  private sendableHere(): boolean {
    const pop = this.pop;
    if (!pop || pop.editing || !this.canSend) return false;
    if (pop.kind === "draft") return true;
    const t = this.popThread();
    return !!t && t.status !== "resolved" && !this.working(t);
  }
  private working(t: ThreadView): boolean {
    if (!t.sentAt || t.status === "resolved") return false;
    return !this.replied(t);
  }
  /** The agent answered the thread's latest send (a reply posted since it was sent). */
  private replied(t: ThreadView): boolean {
    if (!t.sentAt) return false;
    const sent = Date.parse(t.sentAt);
    return liveComments(t).some((c) => c.author.kind === "agent" && Date.parse(c.createdAt) >= sent);
  }

  // ---- data -----------------------------------------------------------------

  /** Applies a fresh document payload (threads and permissions). */
  apply(payload: DocumentPayload): void {
    this.viewer = payload.me;
    this.canSend = payload.document.canSend;
    this.agentName = payload.document.agentName ?? null;
    // Done · Replaced (#721 RC): the server sends replacedBy only when the viewer can read the newer document.
    this.replacedBy = payload.review?.state === "replaced" ? (payload.review.replacedBy ?? null) : null;
    this.nextStage = payload.nextStage ?? null;
    this.closed = payload.review ? isLockedState(payload.review.state) : false;
    this.docTitle = payload.document?.title ?? "";
    const text = payload.version?.format === "markdown" ? payload.version.markdown : null;
    if (text !== this.quotedText) {
      this.quotedText = text;
      this.quotes = text === null ? null : quoteMatcher(text);
      this.quotedThreads.clear();
    }
    this.threads = payload.threads;
    this.inputThreads = payload.inputThreads ?? null;
    this.renderLateNotice(payload.lateNotes ?? []);
    for (const g of payload.mentionedGuests ?? []) this.names.set(`guest:${g.guestId}`, `${g.name} (guest)`);
    for (const id of [...this.checked]) if (!this.threads.some((t) => t.id === id)) this.checked.delete(id);
    this.renderClosedNote();
    this.render();
  }

  /** A closed document with open comments, whose next stage the viewer reads (#721 E6): where to send them from. */
  private renderClosedNote(): void {
    const el = this.host.closedNote;
    if (!el) return;
    clear(el);
    const next = this.nextStage;
    // A replaced or carried document's own note (tp-replaced, in the panel) already says where to go: not twice.
    const open = this.threads.some((t) => t.status !== "resolved");
    // Only a closed document (#721 R8-1): an open v2 in review with a Next is not closed.
    const show = next !== null && open && this.closed && !this.replacedBy;
    el.hidden = !show;
    if (!next || !show) return;
    el.append(`${CLOSED_OPEN_COMMENTS_TEXT} `, ...this.sendFromNext(next));
  }

  /** "Send it from <next>'s Comments on inputs." with the title a link to that document's Comments (#721 E6). */
  private sendFromNext(next: { id: string; title: string }): Array<Node | string> {
    return [
      SEND_FROM_NEXT_LEAD,
      h("a", { attrs: { href: `/d/${encodeURIComponent(next.id)}?tab=comments#comments-on-inputs` } }, next.title),
      SEND_FROM_NEXT_TAIL,
    ];
  }

  async loadMentions(): Promise<void> {
    // Only members get an @-list (members and guests who commented here); guests get none (the server sends none).
    if (this.viewer.kind !== "member" || !this.canComment) return;
    try {
      const r = await this.host.api.mentions();
      // Members, then the guests who commented on this document (shown as "<name> (guest)").
      this.candidates = r.candidates.flatMap((c) => {
        const cand = candidateFrom(c);
        return cand ? [cand] : [];
      });
      for (const c of this.candidates) this.names.set(c.ref, c.name);
      this.render();
    } catch {
      // Mentions are optional: names fall back to "@member".
    }
  }

  async reload(): Promise<void> {
    const payload = await this.host.api.load();
    this.apply(payload);
  }

  /** Polls while an agent is working on a thread, unless `isLive()` says live updates already cover it. */
  startPolling(isLive: () => boolean = () => false): void {
    setInterval(() => {
      if (document.hidden || isLive() || !this.threads.some((t) => this.working(t))) return;
      this.reload().catch(() => undefined);
    }, POLL_MS);
  }

  // ---- marks -------------------------------------------------------------------

  /** Tells the surface what to mark: the threads, the draft, the active one, and whether a comment can start. */
  private mark(): void {
    const draft = this.pop?.kind === "draft" ? (this.pop.start?.anchor ?? null) : null;
    this.surface.mark({
      threads: this.threads,
      draft,
      active: this.pop?.kind === "draft" ? "draft" : this.selected,
      canStart: !this.pop && this.canComment && !this.suspended,
    });
    this.scheduleLayout();
  }

  // ---- wiring -----------------------------------------------------------------

  private wire(): void {
    this.surface.connect({
      activate: (id) => {
        const t = this.threads.find((x) => x.id === id);
        if (t) this.openThread(t);
      },
      start: () => this.startComment(),
      layout: () => this.scheduleLayout(),
      relist: () => this.renderPanel(),
    });

    document.addEventListener("mousedown", (e) => {
      const target = e.target as Element;
      if (!this.pop) return;
      if (this.pop.el.contains(target)) {
        if (this.pop.menuOpen && !target.closest(".menu, [data-act=menu]")) this.setMenu(false);
        return;
      }
      // The panel's rows and the surface's marks open a thread themselves: no close, then reopen.
      if (target.closest?.(".tp-row") || this.surface.isMark(target)) return;
      this.closePop();
    });

    document.addEventListener("keydown", (e) => this.onKey(e));
  }

  private onKey(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    const typing = !!target.closest?.("textarea, input, [contenteditable=true]");
    if (e.key === "Escape" && this.pop) {
      if (this.pop.suggest) return; // the textarea handler closes the list first
      e.preventDefault();
      if (this.pop.menuOpen) this.setMenu(false);
      else this.closePop();
      return;
    }
    if (this.suspended) return;
    if (!typing && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === "j" || e.key === "k")) {
      const list = this.visible();
      if (list.length === 0) return;
      e.preventDefault();
      const i = list.findIndex((t) => t.id === this.selected);
      const n = i < 0 ? 0 : e.key === "j" ? (i + 1) % list.length : (i - 1 + list.length) % list.length;
      this.reveal(list[n]);
      return;
    }
    // Keys the surface owns, after the dialog's own.
    if (this.surface.key?.(e, typing)) e.preventDefault();
  }

  // ---- starting a comment ----------------------------------------------------------

  startComment(): void {
    if (!this.canComment || this.suspended) return;
    const made = this.surface.draft();
    if (made === null) return;
    if (typeof made === "string") {
      this.flashPanel(made);
      return;
    }
    this.openPop({ kind: "draft", start: made });
  }

  // ---- popover ------------------------------------------------------------------

  private openThread(t: ThreadView): void {
    // The editor shows an earlier version while suspended: the thread's highlight is not there.
    if (this.suspended) this.host.returnToLatest?.();
    this.openPop({ kind: "thread", threadId: t.id });
  }

  private openPop(init: Pick<Pop, "kind" | "threadId" | "start">): void {
    const returnFocus = this.pop?.returnFocus ?? document.activeElement;
    if (this.pop) {
      this.pop.el.remove();
      this.pop = null;
    }
    const el = h("div", { class: "cpop", role: "dialog", aria: { modal: "false", label: "Comment" } });
    el.addEventListener("keydown", (e) => trapFocus(el, e));
    this.pop = { el, ...init, picked: [], returnFocus };
    this.selected = init.kind === "thread" ? (init.threadId ?? null) : null;
    // The draft (or the thread, made active) is marked before the popover is placed at it.
    this.mark();
    document.body.appendChild(el);
    this.renderPop();
    this.positionPop();
    const focus =
      el.querySelector<HTMLElement>("input[data-name], textarea") ?? el.querySelector<HTMLElement>("button");
    focus?.focus();
    this.renderPanel();
  }

  closePop(): void {
    if (!this.pop) return;
    const { el, returnFocus } = this.pop;
    el.remove();
    this.pop = null;
    this.selected = null;
    this.mark();
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
    this.renderPanel();
    this.scheduleLayout();
  }

  private popThread(): ThreadView | undefined {
    return this.pop?.threadId ? this.threads.find((t) => t.id === this.pop!.threadId) : undefined;
  }

  private positionPop(): void {
    if (!this.pop) return;
    const id = this.pop.kind === "draft" ? "draft" : this.pop.threadId!;
    const at = this.surface.point(id);
    const el = this.pop.el;
    let x: number;
    let y: number;
    if (at) {
      x = at.x;
      y = at.y;
    } else {
      // Outdated or resolved: beside the panel.
      const p = this.host.panel.getBoundingClientRect();
      x = p.left - el.offsetWidth - 12;
      y = p.top + 12;
    }
    const w = el.offsetWidth;
    const hgt = el.offsetHeight;
    x = Math.min(x, innerWidth - w - 12);
    if (y + hgt > innerHeight - 12) y = Math.max(12, y - hgt - 40);
    placeAt(el, Math.max(12, x), y);
  }

  /** Re-renders the popover, keeping what is being typed. */
  private renderPop(): void {
    const pop = this.pop;
    if (!pop) return;
    const prev = pop.el.querySelector("textarea");
    const kept = prev
      ? {
          value: prev.value,
          start: prev.selectionStart,
          end: prev.selectionEnd,
          focused: document.activeElement === prev,
        }
      : null;
    const nameInput = pop.el.querySelector<HTMLInputElement>("input[data-name]");
    const emailInput = pop.el.querySelector<HTMLInputElement>("input[data-email]");
    const keptName = nameInput?.value;
    const keptEmail = emailInput?.value;
    const keptSend = pop.el.querySelector<HTMLInputElement>("input[data-send]")?.checked ?? false;
    clear(pop.el);

    const t = this.popThread();
    if (pop.kind === "thread" && !t) {
      append(
        pop.el,
        h(
          "div",
          { class: "head" },
          h("div", { class: "quote" }, "This thread no longer exists."),
          this.iconButton("close", "Close", "✕"),
        ),
      );
      return;
    }
    const isDraft = pop.kind === "draft";
    const status =
      t?.status === "resolved"
        ? ["res", "Resolved"]
        : t?.status === "outdated"
          ? ["out", "Outdated"]
          : t?.sentAt
            ? ["sent", this.replied(t) ? "Agent replied" : "Sent to agent"]
            : null;
    const menuItems = t ? this.menuItems(t) : [];
    append(
      pop.el,
      h(
        "div",
        { class: "head" },
        h(
          "div",
          { class: "quote" },
          isDraft ? "New comment on " : `#${t!.number} on `,
          h("b", {}, this.surface.label(isDraft ? pop.start! : t!, 60)),
        ),
        status ? h("span", { class: `status ${status[0]}` }, status[1]) : null,
        // Resolve (or Reopen) is one click, beside the menu that holds the rest.
        t && this.canResolve(t)
          ? h(
              "button",
              {
                type: "button",
                class: "resolvebtn",
                data: { act: t.status === "resolved" ? "reopen" : "resolve" },
                // What resolving does and who sees it (#721 D6): its tooltip and accessible description.
                ...(t.status === "resolved"
                  ? {}
                  : { title: RESOLVE_HELP_TEXT, aria: { describedby: `resolve-help-${t.id}` } }),
                onClick: (e) => {
                  e.stopPropagation();
                  void this.menuAction(t.status === "resolved" ? "reopen" : "resolve");
                },
              },
              t.status === "resolved" ? "↺ Reopen" : "✓ Resolve",
            )
          : null,
        menuItems.length
          ? this.iconButton("menu", t ? `More actions for comment #${t.number}` : "More actions", "⋯", {
              haspopup: "menu",
              expanded: String(!!pop.menuOpen),
            })
          : null,
        this.iconButton("close", "Close", "✕"),
      ),
    );
    if (pop.menuOpen && menuItems.length) {
      const menu = h("div", { class: "menu", role: "menu" });
      for (const [act, label, danger] of menuItems) {
        menu.append(
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              class: danger ? "danger" : "",
              onClick: () => void this.menuAction(act),
            },
            label,
          ),
        );
      }
      pop.el.append(menu);
    }

    if (t?.broughtInto?.length) {
      // Where this thread was sent on: only documents this viewer can read reach the page (comments.ts).
      for (const b of t.broughtInto) {
        const link = h("a", { attrs: { href: `/d/${encodeURIComponent(b.documentId)}#thread-${b.number}` } }, b.title);
        const [before, after] = broughtIntoText(b, "\u0000").split("\u0000");
        pop.el.append(h("p", { class: "muted tp-sent-on" }, before, link, after));
        // The send's run still going, or ended without succeeding (#721): fixed words from its status.
        if (b.sendText) pop.el.append(h("p", { class: "muted tp-send-status" }, b.sendText));
      }
    }
    // A closed document's open comment goes to no agent from here: where to send it from (#721 E6).
    if (t && t.status !== "resolved" && this.nextStage)
      pop.el.append(h("p", { class: "muted tp-send-from" }, ...this.sendFromNext(this.nextStage)));
    if (t?.comments.length) {
      const msgs = h("div", { class: "msgs" });
      for (const c of t.comments) {
        if (c.deleted) {
          // A deleted comment with replies after it: only that it was there (no text, author or initials).
          msgs.append(
            h(
              "div",
              { class: "msg deleted" },
              h("div", { class: "av av-deleted", aria: { hidden: "true" } }, "–"),
              h("div", {}, h("div", { class: "body" }, "Comment deleted")),
            ),
          );
          continue;
        }
        const agent = c.author.kind === "agent";
        const who = agent ? agentAuthorText(c.author.viaName) : c.author.name;
        msgs.append(
          h(
            "div",
            { class: `msg${agent ? " agent" : ""}` },
            h(
              "div",
              { class: `av ${agent ? "av-agent" : avatarClass(c.author.name)}`, aria: { hidden: "true" } },
              agent ? "✦" : initials(c.author.name),
            ),
            h(
              "div",
              {},
              h(
                "div",
                { class: "who" },
                who,
                liveTimeEl(c.createdAt, relativeTime, { class: "t" }),
                c.editedAt ? h("span", { class: "t" }, "(edited)") : null,
              ),
              h("div", { class: "body" }, commentBody(c.body, this.names)),
            ),
          ),
        );
      }
      pop.el.append(msgs);
    }
    if (t && this.working(t)) pop.el.append(h("div", { class: "typing" }, "Agent is working on it…"));
    if (pop.confirmDelete) {
      pop.el.append(
        h(
          "div",
          { class: "confirm" },
          h("span", {}, "Delete your comment?"),
          h(
            "button",
            { type: "button", class: "danger", onClick: () => void this.deleteOwn(pop.confirmDelete!) },
            "Delete",
          ),
          h("button", { type: "button", onClick: () => ((pop.confirmDelete = undefined), this.renderPop()) }, "Cancel"),
        ),
      );
    }

    const resolved = t?.status === "resolved";
    if (resolved) {
      pop.el.append(
        h(
          "div",
          { class: "compose" },
          h(
            "div",
            { class: "actions" },
            // Who resolved it and where it was used (#721 R16 4.4); its agent's name stays in the thread above.
            h(
              "span",
              { class: "kbd grow" },
              t.resolution ? `${resolvedThreadText(t.resolution)}.` : "This thread is resolved.",
            ),
            this.canResolve(t)
              ? h("button", { type: "button", onClick: () => void this.menuAction("reopen") }, "Reopen")
              : null,
          ),
        ),
      );
    } else if (this.canComment) {
      pop.el.append(this.composer(isDraft, keptSend));
    }
    // The Resolve control's line (#721 D6): what resolving does and who sees it.
    if (t && t.status !== "resolved" && this.canResolve(t))
      pop.el.append(
        h("p", { class: "muted tp-resolve-help", attrs: { id: `resolve-help-${t.id}` } }, RESOLVE_HELP_TEXT),
      );
    if (pop.error) pop.el.append(h("div", { class: "err", role: "alert" }, pop.error));

    const ta = pop.el.querySelector("textarea");
    if (ta && kept && !pop.editing) {
      ta.value = kept.value;
      if (kept.focused) {
        ta.focus();
        ta.setSelectionRange(kept.start, kept.end);
      }
    }
    const ni = pop.el.querySelector<HTMLInputElement>("input[data-name]");
    if (ni && keptName !== undefined) ni.value = keptName;
    const ei = pop.el.querySelector<HTMLInputElement>("input[data-email]");
    if (ei && keptEmail !== undefined) ei.value = keptEmail;
    const msgs = pop.el.querySelector(".msgs");
    if (msgs) msgs.scrollTop = msgs.scrollHeight;
  }

  private iconButton(act: string, label: string, text: string, aria: Record<string, string> = {}): HTMLButtonElement {
    return h(
      "button",
      {
        type: "button",
        class: "iconbtn",
        data: { act },
        aria: { label, ...aria },
        onClick: (e) => {
          e.stopPropagation();
          if (act === "close") this.closePop();
          else this.setMenu(!this.pop?.menuOpen);
        },
      },
      text,
    );
  }

  private setMenu(open: boolean): void {
    if (!this.pop) return;
    this.pop.menuOpen = open;
    this.renderPop();
    if (open) this.pop.el.querySelector<HTMLElement>(".menu button")?.focus();
    else this.pop.el.querySelector<HTMLElement>("[data-act=menu]")?.focus();
  }

  private menuItems(t: ThreadView): [string, string, boolean?][] {
    const items: [string, string, boolean?][] = [];
    if (this.canSend && t.status !== "resolved" && !this.working(t)) items.push(["send", SEND_TO_AGENT_TEXT]);
    items.push(["link", "🔗 Copy link"]);
    if (this.lastOwn(t)) {
      items.push(["edit", "Edit my comment"]);
      items.push(["delete", "Delete my comment", true]);
    }
    return items;
  }

  private lastOwn(t: ThreadView) {
    return [...liveComments(t)].reverse().find((c) => c.mine);
  }

  private composer(isDraft: boolean, keptSend: boolean): HTMLElement {
    const pop = this.pop!;
    const t = this.popThread();
    const editing = pop.editing && t ? liveComments(t).find((c) => c.id === pop.editing) : undefined;
    const ta = h("textarea", {
      aria: { label: isDraft ? "Comment" : editing ? "Edit comment" : "Reply" },
      attrs: {
        placeholder: (isDraft ? "Add a comment…" : "Reply…") + (this.viewer.kind === "member" ? " (@ to mention)" : ""),
        maxlength: "10000",
      },
      onKeyDown: (e) => this.composerKey(e, ta),
      onInput: () => {
        this.mentionCheck(ta);
        this.agentCheck(ta);
      },
    });
    if (editing) {
      const d = decodeMentions(editing.body, this.names);
      ta.value = d.text;
      pop.picked = d.picked;
    }
    const identity: HTMLElement[] = [];
    if (this.needsName) {
      identity.push(
        h(
          "div",
          { class: "guest" },
          h("input", {
            type: "text",
            data: { name: "1" },
            aria: { label: "Your name" },
            attrs: { placeholder: "Your name", maxlength: "40", autocomplete: "name" },
          }),
          h("input", {
            type: "email",
            data: { email: "1" },
            aria: { label: "Email (optional)" },
            attrs: { placeholder: "Email (optional)", maxlength: "254", autocomplete: "email" },
          }),
        ),
      );
      // "change" registers a new guest; the old name stays on what was already posted.
      if (pop.changingName && this.viewer.kind === "guest") {
        identity.push(h("div", { class: "as" }, GUEST_RENAME_NOTE));
      }
    } else if (this.viewer.kind === "guest") {
      identity.push(
        h(
          "div",
          { class: "as" },
          `Commenting as ${this.viewer.name ?? "Guest"} (guest) · `,
          h(
            "button",
            { type: "button", class: "link", onClick: () => ((pop.changingName = true), this.renderPop()) },
            "change",
          ),
        ),
      );
    }
    const canSendHere = this.sendableHere();
    const send = h(
      "label",
      { hidden: !canSendHere },
      h("input", { type: "checkbox", data: { send: "1" } }),
      "Send to agent (or type @agent)",
    );
    (send.querySelector("input") as HTMLInputElement).checked = keptSend;
    return h(
      "div",
      { class: "compose" },
      ...identity,
      ta,
      h(
        "div",
        { class: "actions" },
        send,
        h("span", { class: `kbd${canSendHere ? "" : " grow-left"}` }, "⌘↵"),
        h(
          "button",
          {
            type: "button",
            onClick: () => (editing ? ((pop.editing = undefined), this.renderPop()) : this.closePop()),
          },
          isDraft || editing ? "Cancel" : "Close",
        ),
        h(
          "button",
          { type: "button", class: "primary", onClick: () => void this.submit() },
          isDraft ? "Comment" : editing ? "Save" : "Reply",
        ),
      ),
    );
  }

  private composerKey(e: KeyboardEvent, ta: HTMLTextAreaElement): void {
    const s = this.pop?.suggest;
    if (s && ["ArrowDown", "ArrowUp", "Enter", "Tab"].includes(e.key)) {
      e.preventDefault();
      if (e.key === "ArrowDown") s.idx = (s.idx + 1) % s.list.length;
      else if (e.key === "ArrowUp") s.idx = (s.idx + s.list.length - 1) % s.list.length;
      else return this.pickSuggest(ta, s.idx);
      this.drawSuggest(ta);
      return;
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void this.submit();
    }
    if (e.key === "Escape" && s) {
      e.preventDefault();
      e.stopPropagation();
      this.hideSuggest();
    }
  }

  // ---- @mentions ------------------------------------------------------------------

  private mentionCheck(ta: HTMLTextAreaElement): void {
    const pop = this.pop;
    if (!pop || this.viewer.kind !== "member") return;
    const q = mentionQuery(ta.value, ta.selectionStart);
    const query = q?.query.toLowerCase() ?? "";
    // The agent comes first while this thread can be sent, matched by "agent" or by its name.
    const agent =
      q && this.sendableHere() && ("agent".includes(query) || (this.agentName ?? "").toLowerCase().includes(query))
        ? [{ ref: AGENT_REF, name: "agent" }]
        : [];
    const list = q
      ? [...agent, ...this.candidates.filter((c) => c.name.toLowerCase().includes(query))].slice(0, 8)
      : [];
    if (!q || list.length === 0) return this.hideSuggest();
    pop.suggest = { list, idx: 0, start: q.start };
    this.drawSuggest(ta);
  }

  private drawSuggest(ta: HTMLTextAreaElement): void {
    const pop = this.pop;
    if (!pop?.suggest) return;
    pop.el.querySelector(".suggest")?.remove();
    const box = h("div", { class: "suggest", role: "listbox", aria: { label: "People" } });
    pop.suggest.list.forEach((p, i) => {
      box.append(
        h(
          "div",
          {
            role: "option",
            class: i === pop.suggest!.idx ? "on" : "",
            aria: { selected: String(i === pop.suggest!.idx) },
            onMouseDown: (e) => {
              e.preventDefault();
              this.pickSuggest(ta, i);
            },
          },
          ...(p.ref === AGENT_REF
            ? [
                h("span", { class: "av sm av-agent", aria: { hidden: "true" } }, "✦"),
                this.agentName ? `agent · ${this.agentName}` : "agent · send to the document's agent",
              ]
            : [
                h("span", { class: `av sm ${avatarClass(p.name)}`, aria: { hidden: "true" } }, initials(p.name)),
                p.name,
              ]),
        ),
      );
    });
    pop.el.querySelector(".compose")?.append(box);
  }

  private pickSuggest(ta: HTMLTextAreaElement, i: number): void {
    const pop = this.pop;
    const s = pop?.suggest;
    if (!pop || !s) return;
    const p = s.list[i];
    const end = ta.selectionStart;
    ta.value = `${ta.value.slice(0, s.start)}@${p.name} ${ta.value.slice(end)}`;
    const caret = s.start + p.name.length + 2;
    ta.setSelectionRange(caret, caret);
    // @agent stays plain text in the comment; it ticks Send to agent instead of naming a person.
    if (p.ref !== AGENT_REF && !pop.picked.some((x) => x.ref === p.ref)) pop.picked.push(p);
    this.hideSuggest();
    this.agentCheck(ta);
    ta.focus();
  }

  /** The first @agent in the text ticks Send to agent, when this thread can be sent. */
  private agentCheck(ta: HTMLTextAreaElement): void {
    const pop = this.pop;
    if (!pop || pop.agentTicked || !AGENT_WORD.test(ta.value) || !this.sendableHere()) return;
    const box = pop.el.querySelector<HTMLInputElement>("input[data-send]");
    if (!box) return;
    box.checked = true;
    pop.agentTicked = true;
  }

  private hideSuggest(): void {
    if (!this.pop) return;
    this.pop.el.querySelector(".suggest")?.remove();
    this.pop.suggest = undefined;
  }

  // ---- actions -----------------------------------------------------------------------

  private setError(message: string): void {
    if (!this.pop) return;
    this.pop.error = message;
    this.renderPop();
  }

  private async submit(): Promise<void> {
    const pop = this.pop;
    if (!pop) return;
    const ta = pop.el.querySelector("textarea");
    const text = ta?.value.trim() ?? "";
    if (!ta || !text) {
      ta?.focus();
      return;
    }
    const body = encodeMentions(text, pop.picked);
    pop.error = undefined;
    try {
      if (this.needsName) {
        const name = pop.el.querySelector<HTMLInputElement>("input[data-name]")?.value.trim() ?? "";
        const email = pop.el.querySelector<HTMLInputElement>("input[data-email]")?.value.trim() ?? "";
        if (!name) {
          this.setError("Enter your name to comment as a guest.");
          pop.el.querySelector<HTMLInputElement>("input[data-name]")?.focus();
          return;
        }
        this.viewer = await this.host.api.registerGuest(name, email || undefined);
        pop.changingName = false;
        this.host.onViewer(this.viewer);
        void this.loadMentions();
      }
      if (pop.kind === "draft") {
        await this.createThread(pop, body);
        return;
      }
      const t = this.popThread();
      if (!t) return;
      if (pop.editing) {
        await this.host.api.editComment(pop.editing, body);
        pop.editing = undefined;
      } else {
        const sendable = this.sendableHere();
        const send = sendable && pop.el.querySelector<HTMLInputElement>("input[data-send]")?.checked === true;
        const notSent = !sendable && AGENT_WORD.test(text);
        await this.host.api.reply(t.id, body);
        if (notSent) {
          ta.value = "";
          pop.picked = [];
          await this.reload();
          this.setError(NOT_SENT);
          return;
        }
        if (send) {
          // The reply is stored; a refused send shows its reason on the thread, with the reply in it.
          ta.value = "";
          pop.picked = [];
          try {
            await this.host.api.send([t.id]);
          } catch (err) {
            await this.reload().catch(() => undefined);
            this.setError(errorMessage(err));
            return;
          }
        }
      }
      ta.value = "";
      pop.picked = [];
      await this.reload();
    } catch (err) {
      this.setError(errorMessage(err));
    }
  }

  private async createThread(pop: Pop, body: string): Promise<void> {
    const send = pop.el.querySelector<HTMLInputElement>("input[data-send]")?.checked === true && this.canSend;
    const notSent = !this.canSend && AGENT_WORD.test(body);
    const before = new Set(this.threads.map((t) => t.id));
    try {
      const r = await this.host.api.createThread(pop.start!.anchor, body, send);
      await this.afterCreate(r.threadId, notSent ? NOT_SENT : undefined);
    } catch (err) {
      if (send && err instanceof ApiError && SEND_AFTER_CREATE.has(err.code)) {
        // The thread was stored; only the send failed. Show it with the reason.
        await this.reload().catch(() => undefined);
        // Matched on the anchor itself: labels can repeat (two pins on elements with the same words).
        // The server redacts secret values out of an anchor, so failing that, the one new thread of mine.
        const anchor = anchorKey(pop.start!.anchor);
        const mine = this.threads.filter((t) => !before.has(t.id) && t.startedByMe);
        const created = mine.find((t) => anchorKey(t.anchor) === anchor) ?? (mine.length === 1 ? mine[0] : undefined);
        if (created) return this.afterCreate(created.id, errorMessage(err));
      }
      throw err;
    }
  }

  private async afterCreate(threadId: string, error: string | undefined): Promise<void> {
    // The draft's mark stays until the reload: the surface hands it to the new thread (no flicker).
    if (this.pop) {
      this.pop.el.remove();
      this.pop = null;
    }
    await this.reload();
    const t = this.threads.find((x) => x.id === threadId);
    if (t) {
      this.openThread(t);
      if (error) this.setError(error);
    }
  }

  private async menuAction(act: string): Promise<void> {
    const pop = this.pop;
    const t = this.popThread();
    if (!pop || !t) return;
    pop.menuOpen = false;
    pop.error = undefined;
    try {
      if (act === "resolve" || act === "reopen") {
        await this.host.api.setStatus(t.id, act === "resolve" ? "resolved" : "open");
        if (act === "resolve") {
          // Unmarked at once, before the reload.
          this.threads = this.threads.map((x) => (x.id === t.id ? { ...x, status: "resolved" } : x));
          this.mark();
        }
        await this.reload();
        if (act === "resolve") return this.closePop();
      } else if (act === "send") {
        await this.host.api.send([t.id]);
        await this.reload();
      } else if (act === "link") {
        const url = `${location.origin}${location.pathname}#thread-${t.number}`;
        await navigator.clipboard?.writeText(url).catch(() => undefined);
        this.renderPop();
      } else if (act === "edit") {
        pop.editing = this.lastOwn(t)?.id;
        this.renderPop();
        pop.el.querySelector("textarea")?.focus();
      } else if (act === "delete") {
        pop.confirmDelete = this.lastOwn(t)?.id;
        this.renderPop();
      }
    } catch (err) {
      this.setError(errorMessage(err));
    }
  }

  private async deleteOwn(commentId: string): Promise<void> {
    if (!this.pop) return;
    this.pop.confirmDelete = undefined;
    try {
      await this.host.api.deleteComment(commentId);
      await this.reload();
      // That was the thread's last comment: the thread is gone, so its popover goes too.
      if (this.pop?.kind === "thread" && !this.popThread()) this.closePop();
    } catch (err) {
      this.setError(errorMessage(err));
    }
  }

  private async sendSelected(): Promise<void> {
    const ids = [...this.checked];
    if (ids.length === 0 || this.sendingSelected) return;
    this.panelError = "";
    this.sendingSelected = true;
    this.renderPanel();
    try {
      await this.host.api.send(ids, this.sendNote);
      this.sendingSelected = false;
      this.checked.clear();
      this.sendConfirm = false;
      this.sendNote = "";
      this.sentNote = sentToAgentText(ids.length, this.agentLabel);
      await this.reload();
    } catch (err) {
      this.sendingSelected = false;
      this.panelError = errorMessage(err);
      this.renderPanel();
    }
  }

  /**
   * Send selected's confirm, in place (#721 E1): how many and which, an optional note for the agent (it goes in the
   * run's task after the threads, redacted like comment text), then Send and Cancel. The note is kept across redraws.
   */
  private sendConfirmBox(): HTMLElement {
    const picked = this.threads.filter((t) => this.checked.has(t.id));
    const title = sendSelectedTitleText(picked.length, this.agentLabel);
    const note = h("textarea", {
      attrs: { rows: "3", maxlength: "2000" },
      aria: { label: SEND_INSTRUCTION_LABEL },
      onInput: () => (this.sendNote = note.value),
    });
    note.value = this.sendNote;
    const close = () => {
      this.sendConfirm = false;
      this.renderPanel();
    };
    return h(
      "div",
      {
        class: "tp-send-confirm",
        role: "group",
        aria: { label: title },
        onKeyDown: (e: KeyboardEvent) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          close();
        },
      },
      h("h4", {}, `${title}:`),
      h("ul", { class: "tp-send-list" }, ...picked.map((t) => h("li", {}, `#${t.number} `, this.surface.label(t, 40)))),
      h("label", { class: "muted" }, SEND_INSTRUCTION_LABEL, note),
      h(
        "div",
        { class: "tp-bulk" },
        h(
          "button",
          { type: "button", class: "primary", disabled: this.sendingSelected, onClick: () => void this.sendSelected() },
          this.sendingSelected ? "Sending…" : "Send",
        ),
        h("button", { type: "button", class: "link", onClick: close }, "Cancel"),
      ),
    );
  }

  /** The document's agent by name where the page may show it (members), else "agent". */
  private get agentLabel(): string {
    return this.agentName ?? "agent";
  }

  /** Brings one input thread in as a thread here and sends it to the document's agent (one run). */
  /**
   * The page's top notice (#721 change 2): "<Reviewer> added a note to their verdict after this was written. It isn't
   * reflected below." with a link to the note (under Comments on inputs) or to the thread it was sent in as. Names
   * only. Hidden when there are none.
   */
  private renderLateNotice(notices: readonly LateNoteNotice[]): void {
    const el = this.host.lateNotice;
    if (!el) return;
    clear(el);
    el.hidden = notices.length === 0;
    for (const n of notices) {
      el.append(
        h(
          "p",
          { class: "late-note-line" },
          `${n.changedTo ? lateVerdictNoticeText(n.reviewer, n.changedTo) : lateNoteNoticeText(n.reviewer)} `,
          n.sentAs !== null
            ? h("a", { attrs: { href: `#thread-${n.sentAs}` } }, LATE_NOTE_READ)
            : h("button", { type: "button", class: "link", onClick: () => this.showLateNote(n.id) }, LATE_NOTE_READ),
        ),
      );
    }
  }

  /** Opens the Comments tray at a late note's entry under Comments on inputs. */
  private showLateNote(id: string): void {
    this.host.showPanel?.();
    this.filter = "open";
    this.renderPanel();
    const row = [...this.host.panel.querySelectorAll<HTMLElement>(".tp-input-late")].find((r) => r.dataset.id === id);
    row?.scrollIntoView({ block: "nearest" });
    row?.focus({ preventScroll: true });
  }

  private async sendInputThread(t: { id: string }): Promise<void> {
    if (this.sendingInput) return;
    this.sendingInput = t.id;
    this.panelError = "";
    this.renderPanel();
    try {
      await this.host.api.sendInputThreads([t.id]);
      this.sendingInput = null;
      await this.reload();
    } catch (err) {
      this.sendingInput = null;
      this.panelError = errorMessage(err);
      // The thread may exist here even when the send was refused after it was made: show the current lists.
      await this.reload().catch(() => this.renderPanel());
    }
  }

  private flashPanel(message: string): void {
    this.panelError = message;
    this.renderPanel();
  }

  // ---- panel, badges -----------------------------------------------------------------

  private counts(): Record<Filter, number> {
    const c = { open: 0, all: this.threads.length, resolved: 0, sent: 0, mine: 0 };
    for (const t of this.threads) {
      if (t.status === "resolved") c.resolved++;
      else c.open++;
      if (isSent(t)) c.sent++;
      if (isMine(t)) c.mine++;
    }
    return c;
  }

  /** Shows only the threads holding one of `commentIds` (any state), until "Show all". */
  showBy(by: { name: string; commentIds: readonly string[]; total?: number }): void {
    this.byAuthor = { name: by.name, ids: new Set(by.commentIds), total: by.total ?? by.commentIds.length };
    this.renderPanel();
  }

  private visible(): ThreadView[] {
    const by = this.byAuthor;
    if (by !== null) return this.threads.filter((t) => liveComments(t).some((c) => by.ids.has(c.id)));
    if (this.filter === "all") return [...this.threads];
    return this.threads.filter((t) =>
      this.filter === "open"
        ? t.status !== "resolved"
        : this.filter === "resolved"
          ? t.status === "resolved"
          : this.filter === "sent"
            ? isSent(t)
            : isMine(t),
    );
  }

  /** Brings a thread's anchor into view and opens it. */
  reveal(t: ThreadView): void {
    this.surface.reveal(t);
    this.openThread(t);
  }

  /** Hides the surface's marks and start affordance and the popover while an earlier version is shown; layout resumes after. */
  suspend(on: boolean): void {
    this.suspended = on;
    if (on) this.closePop();
    this.surface.suspend?.(on);
    this.mark();
  }

  /** Opens a thread by its number (the Edits tray's "for thread #N"). */
  revealNumber(number: number): void {
    const t = this.threads.find((x) => x.number === number);
    if (t) this.reveal(t);
  }

  /** Opens the thread a #thread-<n> link points at. */
  openFromHash(): void {
    // "Send it from <title>'s Comments on inputs" lands on that section (#721 E6).
    if (location.hash === "#comments-on-inputs") {
      this.host.showPanel?.();
      document.getElementById("comments-on-inputs")?.scrollIntoView({ block: "start" });
      return;
    }
    const m = /^#thread-(\d+)$/.exec(location.hash);
    const t = m ? this.threads.find((x) => x.number === Number(m[1])) : undefined;
    if (t) this.reveal(t);
  }

  render(): void {
    this.mark();
    this.renderPanel();
    if (this.pop) {
      this.renderPop();
      this.positionPop();
    }
    this.scheduleLayout();
  }

  /** Whether this version quotes one of an input thread's comments (#721 E13), kept per thread and its comments. */
  private quotedThread(t: InputThreadView): boolean {
    const test = this.quotes;
    if (!test) return false;
    const key = `${t.id}:${t.comments.map((c) => (c.deleted ? `-${c.id}` : `${c.id}@${c.editedAt ?? ""}`)).join(",")}`;
    let quoted = this.quotedThreads.get(key);
    if (quoted === undefined) {
      quoted = t.comments.some((c) => !c.deleted && test(c.body));
      this.quotedThreads.set(key, quoted);
    }
    return quoted;
  }

  private renderPanel(): void {
    const { panel, count } = this.host;
    const c = this.counts();
    // Comments on the inputs count too (#721 C): the tab says so, so a document with none of its own still shows them.
    const fromInputs = this.inputThreads?.total ?? 0;
    count.textContent = fromInputs ? `(${c.open} · ${fromInputs} from inputs)` : c.open ? `(${c.open})` : "";
    clear(panel);
    // A replaced document's comments go nowhere: once, at the top, where to comment instead (#721 RC). Text only.
    const next = this.replacedBy;
    if (next)
      panel.append(
        h(
          "p",
          { class: "tp-replaced muted", role: "note" },
          next.carried ? CARRIED_COMMENTS_LEAD : REPLACED_COMMENTS_LEAD,
          h("a", { attrs: { href: `/d/${encodeURIComponent(next.id)}` } }, next.title),
          next.carried ? CARRIED_COMMENTS_TAIL : REPLACED_COMMENTS_TAIL,
        ),
      );
    const filters = h("div", { class: "tp-filters", role: "tablist", aria: { label: "Filter comments" } });
    for (const [k, label] of FILTERS) {
      // A filter with nothing in it is left out, Open and All aside (#721 R16 4.4): never "Sent to agent 0".
      if (c[k] === 0 && k !== "open" && k !== "all" && this.filter !== k) continue;
      filters.append(
        h(
          "button",
          {
            type: "button",
            role: "tab",
            class: this.filter === k ? "on" : "",
            aria: { selected: String(this.filter === k) },
            onClick: () => {
              this.filter = k;
              this.byAuthor = null;
              this.renderPanel();
            },
          },
          `${label} ${c[k]}`,
        ),
      );
    }
    panel.append(filters);
    if (this.byAuthor !== null)
      panel.append(
        h(
          "div",
          { class: "tp-by", role: "status" },
          commentsByText(this.byAuthor.name, this.byAuthor.ids.size, this.byAuthor.total),
          " ",
          h(
            "button",
            {
              type: "button",
              class: "link",
              onClick: () => {
                this.byAuthor = null;
                this.renderPanel();
              },
            },
            "Show all",
          ),
        ),
      );

    const list = this.visible();
    const sendable = (t: ThreadView) => this.canSend && t.status !== "resolved" && !this.working(t);
    if (this.canSend && list.some(sendable)) {
      panel.append(
        this.sendConfirm && this.checked.size > 0
          ? this.sendConfirmBox()
          : h(
              "div",
              { class: "tp-bulk" },
              h(
                "button",
                {
                  type: "button",
                  class: "primary",
                  disabled: this.checked.size === 0,
                  onClick: () => {
                    // A short confirm in place (#721 E1): what goes, and anything else the agent should know.
                    this.sendConfirm = true;
                    this.sentNote = "";
                    this.renderPanel();
                    this.host.panel.querySelector<HTMLTextAreaElement>(".tp-send-confirm textarea")?.focus();
                  },
                },
                `✦ Send selected to ${this.agentLabel}${this.checked.size ? ` (${this.checked.size})` : ""}`,
              ),
            ),
      );
    }
    if (this.sentNote) panel.append(h("div", { class: "tp-sent-note", role: "status" }, this.sentNote));
    if (this.panelError) panel.append(h("div", { class: "err tp-err", role: "alert" }, this.panelError));

    const rows = h("div", { class: "tp-list" });
    if (list.length === 0 && this.filter === "open" && this.byAuthor === null && c.resolved > 0 && !fromInputs) {
      // Nothing open but some resolved (#721 R16 4.5): one line, with a way to them, in place of the empty list.
      rows.append(
        h(
          "div",
          { class: "tp-empty", role: "status" },
          nothingOpenText(c.resolved),
          " ",
          h(
            "button",
            {
              type: "button",
              class: "link tp-show-resolved",
              onClick: () => {
                this.filter = "resolved";
                this.renderPanel();
              },
            },
            "Show",
          ),
        ),
      );
    } else if (list.length === 0) {
      rows.append(
        h(
          "div",
          { class: "tp-empty" },
          this.filter === "open"
            ? fromInputs
              ? NO_OWN_COMMENTS
              : this.canComment
                ? `No open comments. ${this.surface.emptyHint()}`
                : "No open comments."
            : "Nothing here.",
        ),
      );
    }
    for (const t of list) {
      const live = liveComments(t);
      const first = live[0];
      const last = live[live.length - 1];
      const located = t.status === "open" && this.surface.located(t.id);
      const row = h(
        "div",
        {
          class: `tp-row${this.selected === t.id ? " on" : ""}`,
          role: "button",
          tabIndex: 0,
          data: { id: t.id },
          onClick: (e) => {
            if ((e.target as Element).closest("input")) return;
            this.reveal(t);
          },
          onKeyDown: (e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              this.reveal(t);
            }
          },
        },
        h(
          "div",
          { class: "a" },
          sendable(t)
            ? h("input", {
                type: "checkbox",
                aria: { label: `Select thread ${t.number}` },
                onChange: (e) => {
                  if ((e.target as HTMLInputElement).checked) this.checked.add(t.id);
                  else this.checked.delete(t.id);
                  this.sentNote = "";
                  this.renderPanel();
                },
              })
            : null,
          h("span", { class: "n" }, String(t.number)),
          this.surface.label(t, 40),
        ),
        // A brought-in thread's "Original: …" line is a link in the thread itself, never a raw path here (#721 E10).
        h("div", { class: "t" }, first ? previewText(originalLine(first.body)?.rest ?? first.body, this.names) : ""),
        h(
          "div",
          { class: "m" },
          h("span", {}, `${live.length} message${live.length === 1 ? "" : "s"}`),
          last ? h("span", {}, "· ", liveTimeEl(last.createdAt, relativeTime)) : null,
          t.sentAt
            ? h(
                "span",
                { class: "chip sent" },
                this.working(t) ? "✦ working" : this.replied(t) ? "✦ replied" : "✦ sent",
              )
            : null,
          t.broughtInto?.length ? h("span", { class: "chip sent" }, "✦ sent on") : null,
          t.status === "outdated" || (t.status === "open" && !located)
            ? h("span", { class: "chip out" }, "outdated")
            : null,
        ),
        // Resolved: who and where it was used (#721 R16 4.4), as the thread's footer line.
        t.status === "resolved" && t.resolution
          ? h("div", { class: "tp-resolved muted" }, resolvedThreadText(t.resolution))
          : null,
      );
      const box = row.querySelector<HTMLInputElement>("input[type=checkbox]");
      if (box) box.checked = this.checked.has(t.id);
      rows.append(row);
    }
    panel.append(rows);
    const inputSection = this.renderInputThreads();
    if (inputSection) panel.append(inputSection);
    panel.append(
      h(
        "div",
        { class: "tp-help" },
        this.canComment
          ? `${this.surface.keysHint()} · J / K: next / previous · Esc: close`
          : "J / K: next / previous · Esc: close",
      ),
    );
  }

  /**
   * "Comments on inputs (N)": the open comments on the document's inputs, each with its input, place and comments, a link to
   * it on the input, and Send to the agent when this document can be sent to (else one line saying why). None when
   * there are none.
   */
  private renderInputThreads(): HTMLElement | null {
    const list = this.inputThreads;
    if (!list || list.total === 0) return null;
    const agent = this.agentLabel;
    const refused = list.sendRefused;
    const section = h(
      "section",
      // The id is what a "Send it from <title>'s Comments on inputs" link lands on (#721 E6).
      { class: "tp-inputs", attrs: { id: "comments-on-inputs" }, aria: { label: INPUT_THREADS_HEADING } },
      h("h3", { class: "tp-inputs-h" }, `${INPUT_THREADS_HEADING} (${list.total})`),
      h("p", { class: "muted tp-inputs-note" }, INPUT_THREADS_LEAD),
    );
    const notes = list.notes ?? [];
    const shown = list.threads.length + notes.length;
    if (list.total > shown) {
      section.append(h("p", { class: "muted tp-inputs-note" }, inputThreadsCapText(shown, list.total)));
    }
    section.append(
      h(
        "p",
        { class: "muted tp-inputs-note", ...(refused ? { role: "note" } : {}) },
        refused
          ? refused === "document_access_denied"
            ? inputSendWhoText(agent)
            : codeMessage(refused)
          : inputSendText(agent, notes.length > 0),
      ),
    );
    const rows = h("div", { class: "tp-list" });
    for (const t of list.threads) {
      const sending = this.sendingInput === t.id;
      // Already quoted in this document (#721 E13): marked as carried, and sending it again asks first.
      const quoted = this.quotedThread(t);
      const asking = this.confirmAgain === t.id;
      rows.append(
        h(
          "div",
          { class: "tp-row tp-input", data: { id: t.id } },
          h(
            "div",
            { class: "a" },
            kindIcon(t.input.kind),
            h("span", { attrs: { title: kindTitle(t.input.kind, t.input.title) } }, t.input.title),
          ),
          h(
            "div",
            { class: "m" },
            t.place,
            quoted ? h("span", { class: "chip carried tp-already-in" }, alreadyInText(this.docTitle)) : null,
          ),
          ...t.comments.map((c) =>
            c.deleted
              ? h("div", { class: "t muted" }, "Comment deleted")
              : h(
                  "div",
                  { class: "tp-input-c" },
                  h("strong", {}, `${c.author.name}${c.author.viaName ? ` via ${c.author.viaName}` : ""}: `),
                  commentBody(c.body, this.names),
                ),
          ),
          h(
            "div",
            { class: "tp-input-acts" },
            h(
              "a",
              { attrs: { href: `/d/${encodeURIComponent(t.input.id)}#thread-${t.number}` } },
              `Open in ${t.input.title}`,
            ),
            refused || asking
              ? null
              : h(
                  "button",
                  {
                    type: "button",
                    class: quoted ? "neutral" : "primary",
                    disabled: this.sendingInput !== null,
                    onClick: () => {
                      if (!quoted) return void this.sendInputThread(t);
                      this.confirmAgain = t.id;
                      this.renderPanel();
                    },
                  },
                  sending ? "Sending…" : SEND_TO_AGENT_TEXT,
                ),
          ),
          asking && !refused
            ? h(
                "div",
                { class: "tp-send-again", role: "group", aria: { label: SEND_AGAIN_TEXT } },
                h("p", {}, sendAgainConfirmText(this.docTitle, agent)),
                h(
                  "button",
                  {
                    type: "button",
                    class: "primary",
                    disabled: this.sendingInput !== null,
                    onClick: () => {
                      this.confirmAgain = null;
                      void this.sendInputThread(t);
                    },
                  },
                  SEND_AGAIN_TEXT,
                ),
                h(
                  "button",
                  {
                    type: "button",
                    class: "link",
                    onClick: () => {
                      this.confirmAgain = null;
                      this.renderPanel();
                    },
                  },
                  "Cancel",
                ),
              )
            : null,
        ),
      );
    }
    for (const n of notes) rows.append(this.lateNoteRow(n, agent, refused));
    section.append(rows);
    return section;
  }

  /**
   * A late verdict note under Comments on inputs (#721 change 2): its input, "<Reviewer> added a note to their verdict
   * (<verdict>) after this was written:", the note, "Open in <input>" (its Review tab) and Send, as a comment's.
   */
  private lateNoteRow(n: InputNoteView, agent: string, refused: string | null): HTMLElement {
    const sending = this.sendingInput === n.id;
    return h(
      "div",
      { class: "tp-row tp-input tp-input-late", tabIndex: -1, data: { id: n.id } },
      h(
        "div",
        { class: "a" },
        kindIcon(n.input.kind),
        h("span", { attrs: { title: kindTitle(n.input.kind, n.input.title) } }, n.input.title),
      ),
      h(
        "div",
        { class: "tp-input-c" },
        h(
          "strong",
          {},
          // A late verdict change (#721 recovery 2) is listed as a late note is, in its own words.
          n.changedTo
            ? lateVerdictEntryText(n.reviewer, n.changedTo, n.note !== null)
            : lateNoteEntryText(n.reviewer, n.verdict),
        ),
      ),
      n.note !== null ? h("div", { class: "tp-input-c tp-input-note" }, n.note) : null,
      h(
        "div",
        { class: "tp-input-acts" },
        h("a", { attrs: { href: `/d/${encodeURIComponent(n.input.id)}?tab=review` } }, `Open in ${n.input.title}`),
        refused
          ? null
          : h(
              "button",
              {
                type: "button",
                class: "primary",
                disabled: this.sendingInput !== null,
                onClick: () => void this.sendInputThread(n),
              },
              sending ? "Sending…" : SEND_TO_AGENT_TEXT,
            ),
      ),
    );
  }

  scheduleLayout(): void {
    if (this.layoutQueued) return;
    this.layoutQueued = true;
    requestAnimationFrame(() => {
      this.layoutQueued = false;
      this.layout();
    });
  }

  private layout(): void {
    if (this.pop) this.positionPop();
  }
}

/** An anchor as text with its keys sorted: equal anchors give equal keys, whatever the key order. */
function anchorKey(anchor: Anchor): string {
  const a = anchor as unknown as Record<string, unknown>;
  return JSON.stringify(
    Object.keys(a)
      .sort()
      .map((k) => [k, a[k]]),
  );
}

const AVATARS = 6;
function avatarClass(name: string): string {
  let n = 0;
  for (const ch of name) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return `c${n % AVATARS}`;
}
