/**
 * Entry point of the document page (/d/<id> and /s/<token>): reads the
 * bootstrap the server wrote, loads the document, mounts the Tiptap editor
 * (editable for members with write) and the comment dialog, and saves edits
 * with a debounced PUT carrying the version they were based on. Live
 * updates (live.ts) refetch threads and newer versions as they happen. The
 * side panel switches between the Comments tray, the Review tab (review-ui.ts)
 * and the History tab (version history, edits-ui.ts); the review
 * banner sits under the header, and an approved or archived document is
 * read only.
 */
import "./styles.css";
import { accountMenu } from "./account-menu.js";
import { icon, type IconName } from "./icons.js";
import {
  Api,
  ApiError,
  errorMessage,
  readBootstrap,
  type Bootstrap,
  type DocumentPayload,
  type ReviewState,
  type Viewer,
} from "./api.js";
import { atLeast, CommentsUI } from "./comments-ui.js";
import { append, clear, h } from "./dom.js";
import { projectHrefOf, renderCrumbs, statusRow, workingBarHost } from "./crumbs.js";
import { pdfExportButton } from "./exports-menu.js";
import { shareButton } from "./share-ui.js";
import { pageWidthToggle } from "./page-width.js";
import { EditsTray } from "./edits-ui.js";
import { caretColor, joinLive, type Coedit } from "./coedit.js";
import { createEditor, renderPreview } from "./editor.js";
import type { Editor } from "@tiptap/core";
import {
  coalesce,
  HiddenStopper,
  liveAction,
  LiveConnection,
  otherDocument,
  statusConnected,
  versionAction,
} from "./live.js";
import { isReopenCopy, lockWord, opensOnReview, reviewMovedOnSave, viewerRoleText } from "./review-model.js";
import { inputLinkTargets, mergeLinkTargets, planLinkTargets } from "./extensions.js";
import {
  planBarHost,
  planDocumentsOf,
  planKindOf,
  renderPlanBar,
  openChoiceStep,
  requestedStep,
  requestedTab,
  setPlanBarChooser,
  setPlanBarTab,
} from "./plan-bar.js";
import { ReviewPanel, ROUTING_HEADING_ID } from "./review-ui.js";
import { unresolvedLinksText } from "../../core/plans/page-payload.js";
import { hasUnkeepableSyntax, isLosslessRoundTrip, LOSSY_NOTICE } from "./roundtrip.js";
import { TextSurface } from "./text-surface.js";
import { helpLink } from "./help-link.js";
import {
  basedOnHost,
  inputsNotOpenedHost,
  newVersionNote,
  nextStageHost,
  requestedCompare,
  workEndOf,
} from "./page-extras.js";

const SAVE_DELAY_MS = 1500;

declare global {
  interface Window {
    __WARDBY__?: unknown;
  }
}

function fatal(root: HTMLElement, message: string): void {
  clear(root);
  root.append(h("main", { class: "fatal" }, h("h1", {}, "This document can't be shown"), h("p", {}, message)));
}

async function main(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) return;
  let boot: Bootstrap;
  try {
    boot = readBootstrap(window.__WARDBY__);
  } catch {
    return fatal(root, "The page is missing its settings. Reload to try again.");
  }
  const api = new Api(boot);
  let payload: DocumentPayload;
  try {
    // The page's own copy first (synchronous, so the first paint is the drawn page); a fetch otherwise.
    payload = boot.initial ?? (await api.load());
    delete boot.initial;
  } catch (err) {
    if (err instanceof ApiError && err.code === "web_session_required") {
      location.assign(boot.loginUrl);
      return;
    }
    return fatal(root, errorMessage(err));
  }
  if (payload.version.format !== "markdown") return fatal(root, "This page shows documents only. Reload to try again.");
  // Live co-editing: the editor is created once the join settles (mount draws the rest of the page first). Null
  // (no session, no WebSocket, formatting the editor cannot keep): the page saves versions the usual way.
  const join =
    payload.me.kind !== "anonymous" && !hasUnkeepableSyntax(payload.version.markdown)
      ? joinLive(boot, api, payload.me.name ?? "Someone")
      : null;
  await mount(root, boot, api, payload, payload.version.markdown, join);
}

/**
 * Draws the page at once: the top bar, plan rail, side panel and, while the live join is in flight (`join`), the
 * saved text read-only where the editor goes. The editor (live, or saving versions when the join resolves null) is
 * created when the join settles, as before; with no join it is created at once.
 */
async function mount(
  root: HTMLElement,
  boot: Bootstrap,
  api: Api,
  payload: DocumentPayload,
  markdown: string,
  join: Promise<Coedit | null> | null,
): Promise<void> {
  let viewer: Viewer = payload.me;
  let baseNumber = payload.version.number;
  const canWrite = viewer.kind === "member" && atLeast(viewer.access, "write");

  // ---- layout ----
  // The whole title on hover: a narrow top bar cuts it (styles.css .crumbs .title).
  const title = h("b", { class: "title", attrs: { title: payload.document.title } }, payload.document.title);
  const workingBar = workingBarHost(payload.working ?? null);
  const version = h("span", { class: "badge" }, `v${baseNumber}`);
  const saveState = h("span", { class: "save", aria: { live: "polite" } });
  const liveNote = h("span", { class: "live-note", hidden: true, role: "status" });
  // Export PDF: only when this server can render (a renderer is set up); same client as the design Export menu.
  const exportPdfBtn = h(
    "button",
    { type: "button", hidden: payload.document.canRender !== true, data: { action: "export-pdf" } },
    "Export PDF",
  );
  // Share: a member with write access copies a comment link in one click (share-ui.ts).
  const share = shareButton(api);
  const canShare = () => viewer.kind === "member" && atLeast(viewer.access, "write");
  share.setAllowed(canShare());
  const exportNote = h("span", { class: "export-note", role: "status" });
  pdfExportButton(exportPdfBtn, exportNote, api);
  const account = h("span", { class: "account" });
  const reviewBanner = h("div", { class: "review-banner", role: "status" });
  const banner = h("div", { class: "banner", hidden: true, role: "note" });
  // Why a locked document can't be edited, and Reopen for review or Unarchive when the viewer may (review-ui.ts).
  const lockBanner = h("div", { class: "banner lock-banner", hidden: true, role: "note" });
  // A closed page's open comments: where to send them from (#721 E6), drawn by the comments panel.
  const closedNote = h("div", { class: "banner closed-note", hidden: true, role: "note" });
  // "Based on: <brief>" beside the title (#721 E2), and "v<n> is new: show what changed" (#721 D4, once History is there).
  const basedOn = basedOnHost();
  basedOn.set(payload.basedOn);
  const nextStageEl = nextStageHost();
  nextStageEl.set(payload.nextStage, workEndOf(payload.review));
  // Inputs its agent could not open (#721 R6-7): a banner naming them.
  const notOpened = inputsNotOpenedHost();
  notOpened.set(payload.inputsNotOpened);
  const newVersionSlot = h("span", { class: "new-version-slot" });
  /** The viewer's verdicts on the inputs (#721 E5), from the latest payload. */
  // Late verdict notes on its inputs (#721 change 2): one line per reviewer, drawn by the comments panel.
  const lateNotice = h("div", { class: "banner late-notes", hidden: true, role: "note" });
  let agentName = payload.document.agentName ?? null;
  const lossyNotice = h("div", { class: "banner", hidden: true, role: "note" }, LOSSY_NOTICE);
  const planBar = planBarHost();
  // "Pick an option…" posts the choice to the chosen option (a guest's partial bar never offers it).
  setPlanBarChooser(planBar, (documentId, body) => api.reviewOf(documentId, body));
  const planWarnings = h("div", { class: "plan-warnings", hidden: true, role: "note" });
  const changedBanner = h(
    "div",
    { class: "banner", hidden: true, role: "note" },
    "This document changed. Reload to see the latest version. ",
    h("button", { type: "button", onClick: () => location.reload() }, "Reload"),
  );
  const editorEl = h("div", { class: "editor" });
  const margin = h("div", { class: "margin" });
  const page = h("div", { class: "page" }, editorEl, margin);
  const stage = h("div", { class: "stage" }, page);
  const widthBtn = pageWidthToggle(stage);
  const panel = h("div", { class: "panel", role: "tabpanel", attrs: { id: "tray-comments" } });
  const editsPanel = h("div", { class: "panel", role: "tabpanel", hidden: true, attrs: { id: "tray-edits" } });
  const reviewPanel = h("div", { class: "panel", role: "tabpanel", hidden: true, attrs: { id: "tray-review" } });
  const count = h("span", { class: "ccount" });
  const tab = (label: string, controls: string, on: boolean, ...extra: Node[]) =>
    h(
      "button",
      {
        type: "button",
        role: "tab",
        class: on ? "on" : "",
        aria: { selected: String(on), controls },
      },
      label,
      ...extra,
    );
  const commentsTab = tab("Comments ", "tray-comments", true, count);
  const reviewTab = tab("Review", "tray-review", false);
  const historyTab = tab("History", "tray-edits", false);
  const side = h(
    "aside",
    { class: "side", aria: { label: "Comments, edits and review" } },
    h(
      "div",
      { class: "tray-tabs", role: "tablist", aria: { label: "Side panel" } },
      commentsTab,
      reviewTab,
      historyTab,
    ),
    panel,
    reviewPanel,
    editsPanel,
  );
  const bubble = h("button", { type: "button", class: "bubble", hidden: true }, icon("comment"), "Comment");
  // 💬 Comment in the top bar, as on a design page: it comments on the selected text, like the bubble and ⌘⌥M
  // (with nothing selected, the panel says to select some first). Pressing it keeps the selection.
  const commentBtn = h(
    "button",
    {
      type: "button",
      // A chrome button, never filled: the Review panel's next step is the page's one primary (#721 D3).
      hidden: !atLeast(viewer.access, "comment"),
      title: "Comment on the selected text (⌘⌥M)",
    },
    icon("comment"),
    "Comment",
  );
  commentBtn.addEventListener("mousedown", (e) => e.preventDefault());
  // Comment and the formatting buttons act on the editor: disabled until it is there.
  commentBtn.disabled = true;
  const toolbar = h("div", { class: "toolbar", role: "toolbar", aria: { label: "Formatting" }, hidden: !canWrite });
  /** The editor, once created: the toolbar is drawn with the page, before it. */
  let editorNow: Editor | null = null;
  /** An icon-only toolbar button: the icon, the action as its accessible name, the shortcut in the tooltip. */
  const iconTb = (glyph: IconName, tip: string, aria: string, run: (e: Editor) => boolean) => {
    const b = tb("", aria, run);
    b.title = tip;
    b.classList.add("icon-only");
    b.append(icon(glyph));
    return b;
  };
  const tb = (label: string, aria: string, run: (e: Editor) => boolean) =>
    h(
      "button",
      {
        type: "button",
        aria: { label: aria },
        title: aria,
        disabled: true,
        onMouseDown: (e) => e.preventDefault(),
        onClick: () => {
          if (editorNow) run(editorNow);
        },
      },
      label,
    );
  append(
    toolbar,
    tb("B", "Bold", (e) => e.chain().focus().toggleBold().run()),
    tb("I", "Italic", (e) => e.chain().focus().toggleItalic().run()),
    h("span", { class: "sep" }),
    tb("H2", "Heading 2", (e) => e.chain().focus().toggleHeading({ level: 2 }).run()),
    tb("H3", "Heading 3", (e) => e.chain().focus().toggleHeading({ level: 3 }).run()),
    tb("• List", "Bulleted list", (e) => e.chain().focus().toggleBulletList().run()),
    tb("1. List", "Numbered list", (e) => e.chain().focus().toggleOrderedList().run()),
    tb("❝", "Quote", (e) => e.chain().focus().toggleBlockquote().run()),
    h("span", { class: "sep" }),
    iconTb("undo", "Undo (⌘Z)", "Undo", (e) => e.chain().focus().undo().run()),
    iconTb("redo", "Redo (⇧⌘Z)", "Redo", (e) => e.chain().focus().redo().run()),
  );
  clear(root);
  append(
    root,
    h(
      "div",
      { class: "app" },
      h(
        "header",
        { class: "topbar" },
        renderCrumbs(payload.crumbs ?? [], title, version),
        // The review status, beside what the page is; then the page's actions.
        reviewBanner,
        newVersionSlot,
        h(
          "div",
          { class: "group page-actions" },
          widthBtn,
          exportPdfBtn,
          share.el,
          commentBtn,
          // What the page and its states mean (#721 D1): the help article, in a new tab.
          helpLink("documents", "documents"),
        ),
        exportNote,
        saveState,
        liveNote,
        account,
      ),
      // One status row under the top bar (#721 R16 3.5): the working bar, then Next and Based on, which wrap there.
      statusRow(workingBar.el, nextStageEl.el, basedOn.el),
      lockBanner,
      closedNote,
      lateNotice,
      notOpened.el,
      banner,
      changedBanner,
      lossyNotice,
      planWarnings,
      toolbar,
      // The plan rail (shown only on a plan's documents) is the first column, beside the page.
      h("div", { class: "main" }, planBar, stage, side),
    ),
  );
  document.body.append(bubble);

  // ---- the plan bar, and the plan's links (a plan document only) ----
  // A plan's relative links, and links to the set's inputs (opened with the set, link-open.ts).
  let planTargets = mergeLinkTargets(planLinkTargets(payload.planLinks), inputLinkTargets(payload.planSet));
  const renderPlan = (p: DocumentPayload) => {
    renderPlanBar(planBar, p.planSet);
    planTargets = mergeLinkTargets(planLinkTargets(p.planLinks), inputLinkTargets(p.planSet));
    clear(planWarnings);
    // An option set has no links (api.ts), so never a plan's warning.
    const unresolved = p.planSet && p.planSet.kind !== "options" ? (p.planLinks?.unresolved ?? []) : [];
    planWarnings.hidden = unresolved.length === 0;
    if (p.planSet && unresolved.length > 0)
      append(
        planWarnings,
        h("h2", {}, "Checks"),
        h("ul", {}, h("li", {}, unresolvedLinksText(p.planSet.number, unresolved, p.planSet.report))),
      );
  };
  renderPlan(payload);

  // ---- who is viewing ----
  const renderViewer = () => {
    share.setAllowed(canShare());
    clear(account);
    // Who is signed in, and Sign out, in the account menu (account-menu.ts): the top bar's room goes to the status.
    if (viewer.kind === "anonymous") {
      account.append(h("a", { class: "button", attrs: { href: boot.loginUrl } }, "Sign in"));
    } else {
      account.append(
        accountMenu({
          name: viewer.name ?? (viewer.kind === "guest" ? "Guest" : "member"),
          guest: viewer.kind === "guest",
          onSignOut: () => {
            api
              .logout()
              .catch(() => undefined)
              .finally(() => location.reload());
          },
        }),
      );
    }
    // Share-link visitors who are not signed in as members.
    clear(banner);
    banner.hidden = !boot.shareToken || viewer.kind === "member";
    if (!banner.hidden) {
      const canGuest = viewer.kind === "anonymous" && atLeast(viewer.access, "comment");
      append(
        banner,
        h("a", { attrs: { href: boot.loginUrl } }, "Sign in to comment as yourself"),
        canGuest ? " · or continue as guest" : viewer.kind === "anonymous" ? " · this link is view-only" : "",
      );
    }
  };

  renderViewer();

  // ---- the side panel's tabs (History loads its list once the editor is there) ----
  let openHistory: () => void = () => undefined;
  const trays = [
    { which: "comments", tab: commentsTab, panel },
    { which: "review", tab: reviewTab, panel: reviewPanel },
    { which: "history", tab: historyTab, panel: editsPanel },
  ] as const;
  const showTray = (which: (typeof trays)[number]["which"]) => {
    for (const t of trays) {
      const on = t.which === which;
      t.panel.hidden = !on;
      t.tab.className = on ? "on" : "";
      t.tab.setAttribute("aria-selected", String(on));
    }
    setPlanBarTab(planBar, which);
    if (which === "history") openHistory();
  };
  commentsTab.addEventListener("click", () => showTray("comments"));
  reviewTab.addEventListener("click", () => showTray("review"));
  historyTab.addEventListener("click", () => showTray("history"));
  // Arriving from another document of the plan: open the tab that was open there (a design's Style
  // and Settings have no counterpart here).
  const askedTray = requestedTab(["comments", "review", "history"] as const, {
    style: "comments",
    settings: "comments",
  });
  // An address that names a tab wins; otherwise a reviewer who owes a verdict on this version starts on Review, and so
  // does a link to its Routing log (#rv-routing, from Work's "See what … did": #721 R16 4.5).
  const askedRouting = location.hash === `#${ROUTING_HEADING_ID}`;
  const firstTray = askedTray ?? (askedRouting || opensOnReview(payload.review) ? "review" : "comments");
  if (firstTray !== "comments") showTray(firstTray);
  // The step the work index's Choose… asked for (opened once the Review panel exists).
  const askedStep = requestedStep();

  // ---- editor: once the live join settles; until then, the saved text read-only in its place ----
  let coedit: Coedit | null = null;
  if (join) {
    const preview = renderPreview(markdown, payload.planSet ? () => planTargets : undefined);
    editorEl.before(preview);
    editorEl.hidden = true;
    coedit = await join;
    preview.remove();
    editorEl.hidden = false;
  }
  const editor = createEditor(
    editorEl,
    markdown,
    canWrite,
    payload.planSet ? () => planTargets : undefined,
    coedit
      ? {
          ydoc: coedit.ydoc,
          provider: coedit.provider,
          user: { name: viewer.name ?? "Someone", color: caretColor(viewer.name ?? "Someone") },
        }
      : undefined,
  );
  // A document the editor can't keep as written opens comment-only for everyone (ruling R17).
  // Live: the server only lets documents the editor can keep go live, and the content comes from it.
  const lossless = coedit !== null || isLosslessRoundTrip(markdown, editor.getMarkdown());
  const editable = canWrite && lossless;
  let lossyLocked = false;
  const lockLossy = () => {
    lossyLocked = true;
    lossyNotice.hidden = false;
    toolbar.hidden = true;
    editor.setEditable(false, false);
  };
  if (!lossless) lockLossy();
  editorNow = editor;
  for (const b of Array.from(toolbar.querySelectorAll("button"))) b.disabled = false;
  commentBtn.disabled = false;

  let startLive: () => void = () => undefined;
  // Badge tooltips name mentioned people as the dialog does.
  const surface: TextSurface = new TextSurface(
    editor,
    { page, margin, bubble, stage },
    (body): string => comments.preview(body),
    coedit?.anchors(editor),
  );
  const comments = new CommentsUI(
    {
      api,
      surface,
      shareToken: boot.shareToken,
      stage,
      page,
      panel,
      count,
      onViewer: (v) => {
        viewer = v;
        renderViewer();
        startLive();
      },
      returnToLatest: () => edits.back(),
      lateNotice,
      closedNote,
      showPanel: () => showTray("comments"),
    },
    viewer,
  );
  // With nothing selected in the document, say so under the button rather than starting nothing.
  const commentHint = h(
    "div",
    { class: "btn-hint", role: "status", hidden: true },
    "Select the text you want to comment on, then click Comment.",
  );
  commentBtn.after(commentHint);
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  commentBtn.addEventListener("click", () => {
    // A selection of no words (a double-click in the empty part of a line selects only its line break) is no
    // selection either: say so, rather than starting nothing.
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !editorEl.contains(sel.anchorNode) || sel.toString().trim() === "") {
      commentHint.hidden = false;
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => (commentHint.hidden = true), 3500);
      return;
    }
    commentHint.hidden = true;
    comments.startComment();
  });
  // ---- the History tab (versions) ----
  const edits = new EditsTray({
    api,
    panel: editsPanel,
    stage,
    page,
    live: [editorEl, margin],
    canRestore: () => viewer.kind === "member" && atLeast(viewer.access, "write") && !locked,
    latest: () => ({ number: baseNumber, busy: saving || dirty || conflict }),
    onViewing: (viewing) => {
      comments.suspend(viewing);
      toolbar.hidden = viewing || !canEditNow();
    },
    onRestored: () => void refresh(),
    openThread: (n) => {
      showTray("comments");
      comments.revealNumber(n);
    },
  });
  openHistory = () => void edits.open();
  // A newer version than the one the viewer last saw (#721 D4): its compare in History.
  newVersionSlot.append(
    newVersionNote(boot.seenVersion, payload.version.number, (from, to) => {
      showTray("history");
      void edits.viewChanges(from, to);
    }),
  );
  // Arriving from "show what changed" (#721 R16 P5): that compare, in History.
  const askedCompare = requestedCompare();
  if (askedCompare) {
    showTray("history");
    void edits.viewChanges(askedCompare.from, askedCompare.to);
  }
  // History asked for on arrival (or picked while the editor was on its way): load it now.
  else if (!editsPanel.hidden) openHistory();
  comments.apply(payload);
  void comments.loadMentions();
  // The agent-run poll is a fallback for when live updates are not connected.
  let liveUp = false;
  comments.startPolling(() => liveUp);
  comments.openFromHash();
  addEventListener("hashchange", () => comments.openFromHash());

  // ---- saving ----
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;
  let dirty = false;
  let conflict = false;
  let pendingRefresh = false;

  const showSave = (text: string, reload = false) => {
    clear(saveState);
    saveState.className = `save${reload ? " bad" : ""}`;
    // A fixed-width slot (styles.css): the full text as a tooltip when a long one is cut short.
    saveState.title = text;
    append(
      saveState,
      h("span", { class: "save-text" }, text),
      reload ? h("button", { type: "button", onClick: () => location.reload() }, "Reload") : null,
    );
  };

  /** A save was refused as locked: the edits stay unsaved, with no retry, until the refetch shows the lock. */
  let refusedLocked = false;
  const save = async (): Promise<void> => {
    // Locked: the edits wait (still unsaved) for a reopen and the next edit, never a timer.
    if (saving || conflict || !dirty || locked) return;
    saving = true;
    dirty = false;
    showSave("Saving…");
    try {
      const r = await api.saveContent(editor.getMarkdown(), baseNumber);
      refusedLocked = false;
      baseNumber = r.version.number;
      version.textContent = `v${baseNumber}`;
      showSave(dirty ? "Unsaved changes" : "Saved");
      review.markRead(baseNumber);
      // The save moved the review state (#721 R16 4.2: a finished brief edited is a draft again): the review is read
      // again now, also while more edits are unsaved (a refetch would wait for them).
      if (reviewMovedOnSave(r, reviewNow())) void reloadReview();
      // The server re-anchored the threads against the new version.
      await comments.reload().catch(() => undefined);
      void edits.refresh();
    } catch (err) {
      dirty = true;
      if (
        err instanceof ApiError &&
        (err.code === "document_version_conflict" || err.code === "document_base_unavailable")
      ) {
        conflict = true;
        editor.setEditable(false);
        showSave(errorMessage(err), true);
      } else if (err instanceof ApiError && err.code === "document_locked") {
        // Approved or archived since the edit began: not the user's fault, and retrying cannot help.
        // The edits stay unsaved; refetch so the review lock shows (a live event may not have arrived yet).
        refusedLocked = true;
        showSave(errorMessage(err));
        pendingRefresh = true;
      } else {
        showSave(`Not saved: ${errorMessage(err)}`);
      }
    } finally {
      saving = false;
    }
    if (pendingRefresh) {
      pendingRefresh = false;
      void refresh();
    }
    if (dirty && !conflict && !refusedLocked) schedule();
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY_MS);
  };

  // ---- the review lock: an approved or archived document is read only ----
  let locked = false;
  let lockState: ReviewState = "draft";
  /** The live editor takes edits; the toolbar also hides while a version is being viewed. */
  const canEditText = () => editable && !lossyLocked && !locked && !conflict;
  const canEditNow = () => canEditText() && !edits.isViewing;
  /** The save state when nothing is being saved: what this viewer can do with the document now. */
  /** The review panel, once built; before that the page's first payload (the header's role words read it). */
  const reviewRef: { ui?: ReviewPanel } = {};
  const reviewNow = () => reviewRef.ui?.current ?? payload.review;
  const restingSaveText = () => {
    if (locked) {
      // Edits from before the lock wait, unsaved, for a reopen.
      // The lock's own state (approved, rejected or archived), as the design page says it.
      const word = `Read only: ${lockWord(lockState, reviewNow())}`;
      return dirty ? `${word} · unsaved changes` : word;
    }
    if (editable && !lossyLocked && coedit) return "Live";
    if (editable && !lossyLocked) return dirty ? "Unsaved changes" : "Saved";
    // A requested reviewer can give a verdict: "Reviewer", not "Comment only" (#721 CO).
    return viewerRoleText({ comment: atLeast(viewer.access, "comment") }, reviewNow());
  };
  const applyLock = (on: boolean, state: ReviewState) => {
    locked = on;
    lockState = state;
    editor.setEditable(canEditText(), false);
    toolbar.hidden = !canEditNow();
    // A conflict keeps its own message (with Reload).
    if (!conflict) showSave(restingSaveText());
  };

  // ---- live updates ----
  /** Shows a newer version in place, keeping the scroll position and (where it still fits) the selection. */
  const loadVersion = (next: DocumentPayload) => {
    if (next.version.format !== "markdown") return;
    const scroll = stage.scrollTop;
    const { from, to } = editor.state.selection;
    editor
      .chain()
      .setMeta("addToHistory", false)
      .setContent(next.version.markdown, { emitUpdate: false, contentType: "markdown" })
      .run();
    const size = editor.state.doc.content.size;
    try {
      editor.commands.setTextSelection({ from: Math.min(from, size), to: Math.min(to, size) });
    } catch {
      /* the old selection does not map onto the new document */
    }
    stage.scrollTop = scroll;
    baseNumber = next.version.number;
    version.textContent = `v${baseNumber}`;
    if (!isLosslessRoundTrip(next.version.markdown, editor.getMarkdown())) lockLossy();
    // Re-anchor every thread against the new text.
    surface.reset();
    comments.apply(next);
    review.apply(next.review);
    // The viewer sees this version now: verdicts are on it.
    review.showing(baseNumber);
  };

  /** Refetches the document and threads; a newer version loads in place unless there are unsaved edits. */
  const refresh = coalesce(async () => {
    let next: DocumentPayload;
    try {
      next = await api.load();
    } catch {
      return; // the next event, reconnect or save tries again
    }
    // The plan bar follows every refetch, also while a newer version waits for unsaved edits.
    renderPlan(next);
    workingBar.set(next.working ?? null);
    basedOn.set(next.basedOn);
    nextStageEl.set(next.nextStage, workEndOf(next.review));
    notOpened.set(next.inputsNotOpened);
    agentName = next.document.agentName ?? null;
    const act = versionAction({
      shown: baseNumber,
      latest: next.version.number,
      dirty: dirty || conflict,
      saving,
      copyOfShown: !conflict && isReopenCopy(next.review, baseNumber, next.version.number),
    });
    if (act === "defer") {
      pendingRefresh = true;
      return;
    }
    // A guest who commented since the page loaded becomes mentionable, so the @-list is refreshed with the threads.
    void comments.loadMentions();
    // Live: the editor already holds the newest text (a version is a checkpoint of it); only the number moves.
    if (act === "load" && coedit) {
      baseNumber = next.version.number;
      version.textContent = `v${baseNumber}`;
    } else if (act === "load") return loadVersion(next);
    if (act === "banner") changedBanner.hidden = false;
    // A reopen's copy of the shown version: same text, so only the number moves; unsaved edits save over it.
    if (act === "adopt") {
      baseNumber = next.version.number;
      version.textContent = `v${baseNumber}`;
    }
    comments.apply(next);
    review.apply(next.review);
    // Live, the editor shows the new version: it counts as read (a banner or deferred load keeps the Review vN gate).
    if (act === "load") review.showing(baseNumber);
    // A refused save whose refetch finds it open again (reopened since): the edits wait for the next edit.
    if (refusedLocked) {
      refusedLocked = false;
      if (!conflict && !saving) showSave(restingSaveText());
    }
  });

  /** The review alone, read again after a save that moved its state: never the text, so unsaved edits are kept. */
  const reloadReview = coalesce(async () => {
    try {
      const next = await api.load();
      review.apply(next.review);
      renderPlan(next);
      nextStageEl.set(next.nextStage, workEndOf(next.review));
    } catch {
      /* the next event or reconnect reads it again */
    }
  });

  /** Another document of the plan set changed: only the plan bar is refetched. */
  const refreshPlan = coalesce(async () => {
    try {
      renderPlan(await api.load());
    } catch {
      /* the next event or reconnect tries again */
    }
  });

  // ---- the review banner and Review tab ----
  const review = (reviewRef.ui = new ReviewPanel(
    {
      api,
      banner: reviewBanner,
      planDocuments: () => planDocumentsOf(planBar),
      planKind: () => planKindOf(planBar),
      // The Input changed popover reads the work index's route, which a signed-in member's session answers.
      ...(viewer.kind === "member" && !boot.shareToken
        ? { inputChanges: { documentId: boot.documentId, load: () => api.inputChanges() } }
        : {}),
      panel: reviewPanel,
      showReviewTab: () => showTray("review"),
      showCommentsBy: (by) => {
        showTray("comments");
        comments.showBy(by);
      },
      showChanges: (from, to) => {
        showTray("history");
        void edits.viewChanges(from, to);
      },
      loadLatest: () => refresh(),
      onLock: applyLock,
      lockBanner,
      agentName: () => agentName,
      projectHref: () => projectHrefOf(payload.crumbs),
      // Add to the brief (#721 R6-8): the cursor at the end of the text, where an edit makes the next version.
      editDocument: () => {
        if (!canEditNow()) return;
        editor.chain().focus("end").scrollIntoView().run();
      },
      onState: (s) => root.querySelector(".app")?.classList.toggle("archived", s === "archived"),
    },
    payload.review,
    payload.version.number,
  ));
  // Arriving from the work index's Choose…: the choice step open (the plan bar's pick, or the Review tab's).
  if (askedStep === "choose") openChoiceStep(planBar, boot.documentId, () => review.startChoose());
  // Arriving from the work index's Approve vN… as the last reviewer on a routed document: "You're the last reviewer".
  if (askedStep === "approve") review.startApprove();
  // Arriving at the Routing log (#721 R16 4.5): the Review tab is open; bring the log into view.
  if (askedRouting && firstTray === "review")
    document.getElementById(ROUTING_HEADING_ID)?.scrollIntoView({ block: "start" });

  let serverHears = true;
  const showLive = (state: "connecting" | "live" | "offline" | "stopped") => {
    liveUp = state === "live" && serverHears;
    liveNote.hidden = state === "connecting" || (state === "live" && serverHears);
    liveNote.textContent =
      state === "stopped" ? "Live updates stopped. Reload to see the latest." : "Offline — reconnecting";
  };
  let liveState: "connecting" | "live" | "offline" | "stopped" = "connecting";
  // Only a signed-in member or guest has a session to stream with: a visitor on a share link starts
  // listening once they continue as a guest.
  let liveStarted = false;
  startLive = () => {
    if (liveStarted || viewer.kind === "anonymous") return;
    liveStarted = true;
    const live = new LiveConnection(
      `/d/api/${encodeURIComponent(boot.documentId)}/events`,
      boot.shareToken ? { "x-wardby-share": boot.shareToken } : {},
      {
        onMessage: (message) => {
          const act = liveAction(message);
          if (act === "status") {
            // `hello` carries the same `connected` field as `status`.
            const up = statusConnected(message.data);
            if (up !== null) serverHears = up;
            showLive(liveState);
          } else if (act && otherDocument(message.data, boot.documentId)) {
            void refreshPlan();
          } else if (act) {
            void refresh();
            // A new version only updates the Edits list; a version being viewed stays on screen.
            if (act === "version" || act === "resync") void edits.refresh();
          }
        },
        onReconnect: () => {
          void refresh();
          void edits.refresh();
        },
        onState: (state) => {
          liveState = state;
          showLive(state);
        },
      },
    );
    live.start();
    const stopper = new HiddenStopper({
      stop: () => live.stop(),
      resume: () => {
        live.start();
        void refresh();
        void edits.refresh();
      },
    });
    document.addEventListener("visibilitychange", () => stopper.visible(!document.hidden));
    if (document.hidden) stopper.visible(false);
  };
  startLive();

  showSave(coedit?.refusedNotice ?? restingSaveText());
  // After a reconnect the shared document may have moved on: place the comments again from it.
  coedit?.onResync(() => {
    surface.reset();
    void refresh();
  });
  if (editable && !coedit) {
    editor.on("update", ({ transaction }) => {
      if (!transaction.docChanged || conflict || locked) return;
      dirty = true;
      showSave("Unsaved changes");
      schedule();
    });
    addEventListener("beforeunload", (e) => {
      if (dirty || saving) e.preventDefault();
    });
  }
}

void main();
