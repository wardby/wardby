/**
 * Entry point of the design page (/d/<id> and /s/<token> for a design): reads the bootstrap, loads the
 * design, mounts GrapesJS (boards-editor.ts) with its managers in Wardby's sidebars, and saves a
 * writer's edits with a debounced PUT of the changed files only, based on the version shown. Live
 * updates (live.ts) refetch threads and newer versions as documents.ts does. A writer's first view of a
 * version runs the import fidelity check (fidelity.ts) and reports it once.
 * The review banner and Review tab are the shared panel (review-ui.ts); an approved or archived
 * design opens read-only.
 *
 * Every server string (title, board names, warnings, problems) goes into the page as text (dom.ts h()),
 * never as markup. Boards render only inside GrapesJS's canvas, under the page CSP.
 */
import "grapesjs/dist/css/grapes.min.css";
import "./styles.css";
import { accountMenu } from "./account-menu.js";
import "./designs.css";
import { icon } from "./icons.js";
import { warningText, type VersionWarning } from "../../core/documents/warnings.js";
import { BOARD_ID } from "../../core/documents/boards/ids.js";
import {
  Api,
  ApiError,
  errorMessage,
  readBootstrap,
  type Bootstrap,
  type DocumentPayload,
  type FrameBoard,
  type Viewer,
} from "./api.js";
import {
  createBoardsEditor,
  ManifestUnreadableError,
  readManifest,
  type BoardsEditor,
  type DeviceId,
} from "./boards-editor.js";
import type { Manifest } from "./board-file.js";
import { joinLiveDocument, type LiveJoin } from "./live-join.js";
import { drawOutlines } from "./live-board/outlines.js";
import { startDesignSession, type DesignSession } from "./live-board/session.js";
import { atLeast, CommentsUI } from "./comments-ui.js";
import { append, clear, h } from "./dom.js";
import { projectHrefOf, renderCrumbs, statusRow, workingBarHost } from "./crumbs.js";
import { helpLink } from "./help-link.js";
import {
  basedOnHost,
  inputsNotOpenedHost,
  newVersionNote,
  nextStageHost,
  requestedCompare,
  workEndOf,
} from "./page-extras.js";
import { measureFidelity } from "./fidelity.js";
import { DesignSurface } from "./design-surface.js";
import { DesignHistory } from "./design-history.js";
import { exportsMenu } from "./exports-menu.js";
import { shareButton } from "./share-ui.js";
import { openOverview } from "./overview.js";
import { openPlay } from "./play.js";
import {
  coalesce,
  HiddenStopper,
  liveAction,
  LiveConnection,
  otherDocument,
  statusConnected,
  versionAction,
} from "./live.js";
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
import { ReviewPanel } from "./review-ui.js";
import { isLockedReview, isReopenCopy, lockWord, opensOnReview, viewerRoleText } from "./review-model.js";

const SAVE_DELAY_MS = 1500;
/** After a writer's own save, the new version's fidelity check waits for this long with no edits. */
const FIDELITY_IDLE_MS = 3000;
const DEVICE_IDS: DeviceId[] = ["Desktop", "Tablet", "Phone"];
/** How long a double-click made before the board takes edits is kept for it (designs.ts holdDouble). */
const HELD_DOUBLE_MS = 2000;

declare global {
  interface Window {
    __WARDBY__?: unknown;
  }
}

/** Fixed text: the manifest's own content never reaches the page. */
const MANIFEST_UNREADABLE = "This design's list of boards can't be read. Reload to try again.";

function fatal(root: HTMLElement, message: string): void {
  clear(root);
  root.append(h("main", { class: "fatal" }, h("h1", {}, "This design can't be shown"), h("p", {}, message)));
}

/**
 * The cross-document view transition this page arrived with (moving between a plan's pages), while it runs. Until
 * it finishes, the browser hit-tests every click on the page's root (the transition's pseudo-elements cover it), so
 * nothing reaches the canvas: a double-click made then is held like one made before the board takes edits.
 */
let arriving: ViewTransition | null = null;
/** Called when the arrival transition starts and when it ends (the page's syncReady, once it exists). */
let onArrived: () => void = () => undefined;
/** The longest an arrival transition counts: a transition whose `finished` never settled cannot block edits. */
const ARRIVAL_MAX_MS = 5000;
addEventListener("pagereveal", (e) => {
  const vt = e.viewTransition;
  if (!vt) return;
  arriving = vt;
  // Only this transition ends itself (a stale one, from before a back/forward restore, never clears a newer one).
  const ended = () => {
    if (arriving !== vt) return;
    arriving = null;
    onArrived();
  };
  void vt.finished.catch(() => undefined).then(ended);
  setTimeout(ended, ARRIVAL_MAX_MS);
  onArrived();
});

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
  if (payload.version.format !== "boards-v1") return fatal(root, "This page shows designs only. Reload to try again.");
  // Live editing: the boards editor is created once the join settles (mount draws the rest of the page first). Null
  // (no session, no WebSocket): the page saves versions the usual way. The server's board messages may arrive
  // before the session starts: they wait in `early`.
  const early: Record<string, unknown>[] = [];
  let toSession: ((msg: Record<string, unknown>) => void) | null = null;
  const joining =
    payload.me.kind !== "anonymous"
      ? joinLiveDocument(boot, api, payload.me.name ?? "Someone", {
          onMessage: (msg) => (toSession ? toSession(msg) : early.push(msg)),
        })
      : null;
  await mount(root, boot, api, payload, payload.version.files, joining, (deliver) => {
    toSession = deliver;
    for (const msg of early.splice(0)) deliver(msg);
  });
}

/** The board strip and its "+N more" menu (mount builds them). */
interface MoreBoards {
  list: HTMLElement;
  item: HTMLElement;
  button: HTMLButtonElement;
  filter: HTMLInputElement;
  menuList: HTMLElement;
  menu: HTMLElement;
}

/**
 * Two lines of tabs at most: boards that would start a third line are hidden from the strip (the current one
 * never is) and listed under "+N more", in their order, with a filter. `pick` opens a board from that list (null:
 * its entries are disabled).
 */
function fitBoardTabs(
  more: MoreBoards,
  boards: readonly { id: string; name: string }[],
  pick: ((id: string) => void) | null,
): void {
  const tabs = Array.from(more.list.querySelectorAll<HTMLLIElement>(":scope > li[data-board]"));
  for (const t of tabs) t.hidden = false;
  more.item.hidden = true;
  const rows = () =>
    new Set(
      Array.from(more.list.children)
        .filter((c): c is HTMLElement => c instanceof HTMLElement && !c.hidden)
        .map((c) => c.offsetTop),
    ).size;
  const hiddenTabs: HTMLLIElement[] = [];
  if (rows() > 2) {
    more.item.hidden = false;
    for (let k = tabs.length - 1; k >= 0 && rows() > 2; k--) {
      if (tabs[k].classList.contains("on")) continue;
      tabs[k].hidden = true;
      hiddenTabs.unshift(tabs[k]);
    }
  }
  more.button.textContent = `+${hiddenTabs.length} more ▾`;
  const list = boards.filter((b) => hiddenTabs.some((t) => t.dataset.board === b.id));
  const renderMore = () => {
    clear(more.menuList);
    const q = more.filter.value.trim().toLowerCase();
    for (const b of list.filter((x) => !q || x.name.toLowerCase().includes(q))) {
      more.menuList.append(
        h(
          "li",
          {},
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              disabled: !pick,
              onClick: () => {
                more.menu.hidden = true;
                pick?.(b.id);
              },
            },
            b.name,
          ),
        ),
      );
    }
  };
  more.filter.oninput = renderMore;
  renderMore();
}

/**
 * While the live join is in flight: the first board as stored, read-only, over the canvas (appended to `host`),
 * and the board tabs fitted as the editor fits them (the first one current). Nothing in it can be used: it is inert.
 * The board's frame is same-origin (so this page can write into it), so its isolation rests on running no script:
 * its sandbox has no allow-scripts (nor forms, popups or top navigation), stored boards are sanitised, and it
 * inherits the page CSP, which is what stops the frame navigating itself (default-src 'none') or loading anything
 * from elsewhere. The board is written into the frame's own empty document at once (not through srcdoc, which loads
 * later), so the first paint already shows it: in standards mode, as the canvas is, parsed inert by DOMParser, with
 * scripts, frames, plugins and on* attributes removed first. This relies on the engine keeping the frame's initial
 * about:blank document (Chromium does; an engine that replaced it would show an empty preview, then the canvas).
 * Names are set as text. Null when there is nothing to show (no board, or a manifest that can't be read: the editor
 * then says so).
 */
function boardPreview(
  files: Record<string, string>,
  more: MoreBoards,
  addBoardItem: HTMLElement,
  host: HTMLElement,
): { el: HTMLElement; board: string } | null {
  let manifest: Manifest;
  try {
    manifest = readManifest(files["manifest.json"]);
  } catch {
    return null;
  }
  const first = manifest.boards[0];
  const text = first ? files[first.file] : undefined;
  if (!first || typeof text !== "string") return null;
  clear(more.list);
  for (const b of manifest.boards) {
    const tab = h(
      "li",
      { class: b.id === first.id ? "on" : "", data: { board: b.id } },
      h("button", { type: "button", class: "pick", tabIndex: -1 }, h("span", { class: "name" }, b.name)),
    );
    tab.inert = true;
    more.list.append(tab);
  }
  more.list.append(more.item, addBoardItem);
  fitBoardTabs(more, manifest.boards, null);
  const el = previewOver(host, first.name, new DOMParser().parseFromString(text, "text/html").documentElement);
  return { el, board: first.id };
}

/**
 * A still copy of a board over the canvas (appended to `host`): an inert frame, same-origin only so this page can
 * write into it, with no allow-scripts. `board` is a document element not in any page: one parsed inert by DOMParser
 * (a stored board), or a fresh clone of the canvas's own (a later fidelity pass's cover; its images may start loading
 * as it is cloned, the same requests the canvas made). Its scripts, frames, plugins and on* attributes are removed in
 * the same task as it was made, before anything could run or fire, and it is copied in after a doctype, so it lays
 * out in standards mode as in the canvas.
 */
function previewOver(host: HTMLElement, name: string, board: Element): HTMLElement {
  const frame = h("iframe", { class: "preview-frame", title: `${name} (preview)` });
  // Same origin only so this page can write the board in; no allow-scripts, so nothing in it can run.
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("tabindex", "-1");
  const el = h("div", { class: "canvas-preview", aria: { busy: "true" } }, frame);
  el.inert = true;
  host.append(el);
  const doc = frame.contentDocument;
  if (doc) {
    for (const x of Array.from(board.querySelectorAll("script, iframe, frame, object, embed, base, meta, link")))
      x.remove();
    for (const x of [board, ...Array.from(board.querySelectorAll("*"))])
      for (const a of Array.from(x.attributes)) if (/^on/i.test(a.name)) x.removeAttribute(a.name);
    // A doctype first, so the board lays out in standards mode as in the canvas (the initial document is in quirks).
    doc.open();
    doc.write("<!doctype html>");
    doc.close();
    doc.replaceChild(doc.importNode(board, true), doc.documentElement);
  }
  return el;
}

/** Resolves once `win` has painted the frame after this one (at once without a window). */
function painted(win: Window | null): Promise<void> {
  if (!win) return Promise.resolve();
  return new Promise((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));
}

/** A small modal in the page's own style (never confirm() or prompt()). Resolves null on cancel. */
function askDialog(opts: {
  title: string;
  text?: string;
  value?: string;
  ok: string;
  danger?: boolean;
}): Promise<string | null> {
  return new Promise((resolve) => {
    const input =
      opts.value !== undefined ? h("input", { attrs: { maxlength: "80", "aria-label": opts.title } }) : null;
    if (input) input.value = opts.value ?? "";
    const okBtn = h("button", { type: "submit", class: opts.danger ? "danger" : "primary" }, opts.ok);
    const cancel = h("button", { type: "button" }, "Cancel");
    const form = h(
      "form",
      { attrs: { method: "dialog" } },
      h("h2", {}, opts.title),
      opts.text ? h("p", {}, opts.text) : null,
      input,
      h("div", { class: "actions" }, cancel, okBtn),
    );
    const dlg = h("dialog", { class: "wdialog" }, form);
    let result: string | null = null;
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const value = input ? input.value.trim() : "ok";
      if (!value) return;
      result = value;
      dlg.close();
    });
    cancel.addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => {
      dlg.remove();
      resolve(result);
    });
    document.body.append(dlg);
    dlg.showModal();
    (input ?? okBtn).focus();
  });
}

/**
 * Draws the page at once: the top bar, plan rail, board tabs and side panel and, while the live join is in flight
 * (`joining`), the first board read-only where the canvas goes. The boards editor (live, or saving versions when
 * the join resolves null) is created when the join settles, as before; with no join it is created at once.
 */
async function mount(
  root: HTMLElement,
  boot: Bootstrap,
  api: Api,
  payload: DocumentPayload,
  files: Record<string, string>,
  joining: Promise<LiveJoin | null> | null,
  onSessionMessages: (deliver: (msg: Record<string, unknown>) => void) => void = () => undefined,
): Promise<void> {
  let viewer: Viewer = payload.me;
  let baseNumber = payload.version.number;
  let warnings: VersionWarning[] = payload.version.warnings ?? [];
  const canWrite = viewer.kind === "member" && atLeast(viewer.access, "write");
  // An approved or archived design opens read-only. A page opened editable that is locked while open
  // turns read-only in place (the review panel's onLock below); a page opened locked and then
  // reopened asks for a reload.
  const startLocked = isLockedReview(payload.review);
  const canEdit = canWrite && !startLocked;
  /** The server says approved or archived: nothing is saved from this page. */
  let lockedNow = startLocked;
  /** The lock the page shows (its tabs and the lock banner), which can trail lockedNow by one refetch. */
  let shownLock = startLocked;
  let lockState: string = payload.review.state;

  // ---- layout ----
  // The whole title on hover: a narrow top bar cuts it (styles.css .crumbs .title).
  const title = h("b", { class: "title", attrs: { title: payload.document.title } }, payload.document.title);
  const workingBar = workingBarHost(payload.working ?? null);
  const version = h("span", { class: "badge version" }, `design · v${baseNumber}`);
  const saveState = h("span", { class: "save", aria: { live: "polite" } });
  const liveNote = h("span", { class: "live-note", hidden: true, role: "status" });
  const account = h("span", { class: "account" });
  const banner = h("div", { class: "banner", hidden: true, role: "note" });
  const changedBanner = h(
    "div",
    { class: "banner", hidden: true, role: "note" },
    "This design changed. Reload to see the latest version. ",
    h("button", { type: "button", onClick: () => location.reload() }, "Reload"),
  );
  // Why a locked design can't be edited, and Reopen for review or Unarchive when the viewer may (review-ui.ts).
  const lockBanner = h("div", { class: "banner lock-banner", hidden: true, role: "note" });
  // Late verdict notes on its inputs (#721 change 2): one line per reviewer, drawn by the comments panel.
  const lateNotice = h("div", { class: "banner late-notes", hidden: true, role: "note" });
  // A design opened read-only and reopened while open: Reload to edit it.
  const reopenBanner = h("div", { class: "banner reopen-banner", hidden: true, role: "note" });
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
  let agentName = payload.document.agentName ?? null;
  const reviewBanner = h("div", { class: "review-banner", role: "status" });
  const planBar = planBarHost();
  // "Pick an option…" posts the choice to the chosen option (a guest's partial bar never offers it).
  setPlanBarChooser(planBar, (documentId, body) => api.reviewOf(documentId, body));
  renderPlanBar(planBar, payload.planSet);
  const saveBanner = h("div", { class: "banner bad", hidden: true, role: "alert" });

  const deviceButtons = DEVICE_IDS.map((id) =>
    h(
      "button",
      { type: "button", class: id === "Desktop" ? "on" : "", aria: { pressed: String(id === "Desktop") } },
      id,
    ),
  );
  // Icon-only, as on the document page: the action is the accessible name, the shortcut is in the tooltip.
  const undoBtn = h(
    "button",
    { type: "button", class: "icon-only", title: "Undo (⌘Z)", aria: { label: "Undo" } },
    icon("undo"),
  );
  const redoBtn = h(
    "button",
    { type: "button", class: "icon-only", title: "Redo (⇧⌘Z)", aria: { label: "Redo" } },
    icon("redo"),
  );
  // The top bar's actions carry the same line icons as the review buttons.
  const overviewBtn = h("button", { type: "button", data: { action: "overview" } }, icon("overview"), "Overview");
  const playBtn = h("button", { type: "button", data: { action: "play" } }, icon("play"), "Play");
  const exportBtn = h("button", { type: "button", data: { action: "export" } }, icon("export"), "Export ▾");
  // Share: a member with write access copies a comment link in one click (share-ui.ts).
  const share = shareButton(api);
  const canShare = () => viewer.kind === "member" && atLeast(viewer.access, "write");
  share.setAllowed(canShare());
  const commentBtn = h(
    "button",
    // A chrome button, never filled: the Review panel's next step is the page's one primary (#721 D3).
    { type: "button", data: { action: "comment" } },
    icon("comment"),
    "Comment",
  );

  // The boards are tabs above the canvas (wrapping to two lines, then "+N more"); the left panel holds the plan
  // and, for editors, Layers.
  const boardsList = h("ul", { class: "boards board-tabs", aria: { label: "Boards" } });
  const addBoardBtn = h(
    "button",
    { type: "button", class: "add-board", hidden: !canEdit, title: "Add a board", aria: { label: "Add a board" } },
    "+",
  );
  const moreBoardsBtn = h("button", { type: "button", class: "more-boards-open", aria: { haspopup: "menu" } });
  const moreBoardsFilter = h("input", {
    type: "search",
    attrs: { placeholder: "Filter boards" },
    aria: { label: "Filter boards" },
  });
  const moreBoardsList = h("ul", { class: "more-boards-list" });
  const moreBoardsMenu = h(
    "div",
    { class: "more-boards-menu", role: "menu", hidden: true },
    moreBoardsFilter,
    moreBoardsList,
  );
  const moreBoardsItem = h("li", { class: "more-boards", hidden: true }, moreBoardsBtn, moreBoardsMenu);
  const moreBoards: MoreBoards = {
    list: boardsList,
    item: moreBoardsItem,
    button: moreBoardsBtn,
    filter: moreBoardsFilter,
    menuList: moreBoardsList,
    menu: moreBoardsMenu,
  };
  const addBoardItem = h("li", { class: "add-board-item", hidden: !canEdit }, addBoardBtn);
  const layersPanel = h("div", { class: "gjs-host layers" });
  const stylesPanel = h("div", { class: "gjs-host styles" });
  const selectorsPanel = h("div", { class: "gjs-host selectors" });
  const traitsPanel = h("div", { class: "gjs-host traits" });
  const canvasEl = h("div", { class: "canvas" });
  // Comment pins over the canvas (design-surface.ts).
  const pinsLayer = h("div", { class: "pins" });
  // Other people's selections while editing live (live-board/outlines.ts).
  const peopleLayer = h("div", { class: "people", aria: { hidden: "true" } });
  const canvasWrap = h("div", { class: "canvas-wrap" }, canvasEl, pinsLayer, peopleLayer);

  const checks = h("div", { class: "checks", hidden: true, role: "note" });
  const commentsPanel = h("div", { class: "panel" });
  const count = h("span", { class: "ccount" });
  const historyPanel = h("div", { class: "panel" });
  const reviewPanelEl = h("div", { class: "panel" });
  type Tab = "style" | "settings" | "comments" | "review" | "history";
  const tabs: Record<Tab, HTMLButtonElement> = {
    style: h("button", { type: "button", role: "tab", data: { tab: "style" }, hidden: !canEdit }, "Style"),
    settings: h("button", { type: "button", role: "tab", data: { tab: "settings" }, hidden: !canEdit }, "Settings"),
    comments: h("button", { type: "button", role: "tab", data: { tab: "comments" } }, "Comments ", count),
    review: h("button", { type: "button", role: "tab", data: { tab: "review" } }, "Review"),
    history: h("button", { type: "button", role: "tab", data: { tab: "history" } }, "History"),
  };
  const panes: Record<Tab, HTMLElement> = {
    style: h("div", { class: "tabpane", role: "tabpanel" }, selectorsPanel, stylesPanel),
    settings: h("div", { class: "tabpane", role: "tabpanel" }, traitsPanel),
    comments: h("div", { class: "tabpane", role: "tabpanel" }, checks, commentsPanel),
    review: h("div", { class: "tabpane", role: "tabpanel" }, reviewPanelEl),
    history: h("div", { class: "tabpane", role: "tabpanel" }, historyPanel),
  };
  const TABS: Tab[] = ["comments", "review", "history", "style", "settings"];
  /** Between the tabs every page has (Comments, Review, History) and the editor's Style and Settings. */
  const editToolsSep = h("span", { class: "tab-sep", hidden: !canEdit, aria: { hidden: "true" } });
  const showTab = (which: Tab) => {
    for (const k of TABS) {
      const on = k === which;
      tabs[k].className = on ? "on" : "";
      tabs[k].setAttribute("aria-selected", String(on));
      panes[k].hidden = !on;
    }
    setPlanBarTab(planBar, which);
  };
  /** Loads the History tab's list: once the editor is there (a tab picked before then loads it then). */
  let openHistory: () => void = () => undefined;
  for (const k of TABS) {
    tabs[k].addEventListener("click", () => {
      showTab(k);
      if (k === "history") openHistory();
    });
  }
  // Arriving from another document of the plan: open the tab that was open there; Style and Settings
  // only for someone who can edit.
  const askedTab = requestedTab(canEdit ? TABS : (["comments", "review", "history"] as const));
  // An address that names a tab wins; otherwise a reviewer who owes a verdict on this version starts on Review.
  showTab(askedTab ?? (opensOnReview(payload.review) ? "review" : canEdit ? "style" : "comments"));
  // The step the work index's Choose… asked for (opened once the Review panel exists).
  const askedStep = requestedStep();

  // Layers: closed until opened (remembered in this browser), anchored at the bottom of the left panel.
  let layersOpen = false;
  try {
    layersOpen = localStorage.getItem("wardby.layersOpen") === "1";
  } catch {
    /* no storage: closed */
  }
  const layersHeading = h("button", {
    type: "button",
    class: "layers-toggle",
    hidden: !canEdit,
    aria: { expanded: String(layersOpen), controls: "layers-host" },
  });
  const layersHost = h(
    "div",
    { class: "layers-host", hidden: !canEdit || !layersOpen, attrs: { id: "layers-host" } },
    layersPanel,
  );
  const showLayersState = () => {
    layersHeading.textContent = `${layersOpen ? "▾" : "▸"} Layers`;
    layersHeading.setAttribute("aria-expanded", String(layersOpen));
  };
  showLayersState();
  layersHeading.addEventListener("click", () => {
    layersOpen = !layersOpen;
    try {
      localStorage.setItem("wardby.layersOpen", layersOpen ? "1" : "0");
    } catch {
      /* not kept */
    }
    layersHost.hidden = !layersOpen;
    showLayersState();
  });
  const leftSide = h(
    "aside",
    { class: "dside left", aria: { label: "Plan and layers" } },
    planBar,
    h("div", { class: "left-fill" }),
    h("div", { class: "layers-section" }, layersHeading, layersHost),
  );
  // Nothing to show on the left (no plan, and not an editor): the canvas takes the room.
  const syncLeft = () => {
    leftSide.hidden = planBar.hidden && !canEdit;
  };
  syncLeft();
  const undoGroup = h("div", { class: "group", hidden: !canEdit }, undoBtn, redoBtn);
  clear(root);
  append(
    root,
    h(
      "div",
      { class: "app design-app" },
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
          exportBtn,
          share.el,
          commentBtn,
          // What the page and its states mean (#721 D1): the help article, in a new tab.
          helpLink("designs", "designs"),
        ),
        saveState,
        liveNote,
        account,
      ),
      // One status row under the top bar (#721 R16 3.5): the working bar, then Next and Based on, which wrap there.
      statusRow(workingBar.el, nextStageEl.el, basedOn.el),
      // The editing row: what the canvas shows (device width, for everyone) and, for editors, undo and redo.
      h(
        "div",
        { class: "toolbar design-toolbar", role: "toolbar", aria: { label: "Canvas" } },
        h("div", { class: "group", role: "group", aria: { label: "Device" } }, ...deviceButtons),
        undoGroup,
        // Ways to view the whole design, at the toolbar's right end: the top bar keeps room for the title (#721 a4).
        h("div", { class: "group canvas-view" }, overviewBtn, playBtn),
      ),
      banner,
      changedBanner,
      lockBanner,
      closedNote,
      lateNotice,
      notOpened.el,
      reopenBanner,
      saveBanner,
      h(
        "div",
        { class: "design-main" },
        leftSide,
        h(
          "div",
          { class: "canvas-col" },
          h("nav", { class: "board-strip", aria: { label: "Boards" } }, boardsList),
          canvasWrap,
        ),
        h(
          "aside",
          { class: "dside right", aria: { label: "Style, settings, comments and review" } },
          h(
            "div",
            { class: "tray-tabs", role: "tablist", aria: { label: "Side panel" } },
            tabs.comments,
            tabs.review,
            tabs.history,
            editToolsSep,
            tabs.style,
            tabs.settings,
          ),
          panes.comments,
          panes.review,
          panes.history,
          panes.style,
          panes.settings,
        ),
      ),
    ),
  );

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

  // ---- editor: once the live join settles; until then, the first board read-only where the canvas goes ----
  /** What acts on the boards editor: disabled until it is there. */
  const needEditor = [...deviceButtons, undoBtn, redoBtn, overviewBtn, playBtn, exportBtn, commentBtn, addBoardBtn];
  let preview: HTMLElement | null = null;
  /** The board the preview shows, while it shows. */
  let previewBoard: string | null = null;
  if (joining) {
    for (const b of needEditor) b.disabled = true;
    const shown = boardPreview(files, moreBoards, addBoardItem, canvasWrap);
    preview = shown?.el ?? null;
    previewBoard = shown?.board ?? null;
    // Nothing reaches the canvas, its pins or outlines under the preview (an inert overlay lets pointer events
    // through) (#692).
    for (const layer of [canvasEl, pinsLayer, peopleLayer]) layer.inert = preview !== null;
    // A writer's board shows but takes no edits yet: the pointer says so (syncReady keeps it from here on).
    canvasWrap.classList.toggle("busy", canEdit && preview !== null);
  }
  const join = joining ? await joining : null;
  for (const b of needEditor) b.disabled = false;
  let boards: BoardsEditor;
  try {
    boards = createBoardsEditor({
      container: canvasEl,
      panels: { layers: layersPanel, styles: stylesPanel, selectors: selectorsPanel, traits: traitsPanel },
      files,
      editable: canEdit,
    });
  } catch (err) {
    if (err instanceof ManifestUnreadableError) return fatal(root, MANIFEST_UNREADABLE);
    throw err;
  }
  const boardNames = () => new Map(boards.manifest().boards.map((b) => [b.id, b.name]));

  // ---- live editing: the server saves versions; this page keeps its board in step with everyone's ----
  /** Live: boards with no live copy take their file from version `v` (a newer version than the page shows). */
  const refreshUnbuilt = (v: DocumentPayload["version"]) => {
    if (!session || v.format !== "boards-v1") return;
    for (const b of boards.manifest().boards) {
      const text = v.files[b.file];
      if (!session.isBuilt(b.id) && typeof text === "string") boards.setBoardFile(b.id, text);
    }
  };
  const session: DesignSession | null = join
    ? startDesignSession({
        join,
        boards,
        editable: () => canEdit && !lockedNow,
        beforeBuild: async () => {
          const latest = await api.load();
          if (latest.version.number > baseNumber) refreshUnbuilt(latest.version);
        },
      })
    : null;
  /** Who else is on each board: a dot in their colour per person, their names as the tooltip. */
  const presenceMarks = (board: string): HTMLElement[] => {
    if (!session) return [];
    const here = session.peers().filter((p) => p.board === board);
    if (!here.length) return [];
    const mark = h("span", { class: "presence", title: here.map((p) => p.name).join(", ") });
    for (const p of here) {
      const dot = h("span", { class: "dot" });
      dot.style.background = p.color;
      mark.append(dot);
    }
    return [mark];
  };
  if (session) {
    // The keyboard's Undo and Redo (GrapesJS's core:undo and core:redo commands) undo your own changes too, as the
    // buttons do: GrapesJS's own undo would put back what an element held before your change, over anyone's since.
    boards.editor.Commands.add("core:undo", { run: () => session.undo() });
    boards.editor.Commands.add("core:redo", { run: () => session.redo() });
    onSessionMessages((msg) => session.message(msg));
    boards.onBoard((id) => session.boardShown(id));
    drawOutlines(session, boards.editor, peopleLayer, () => boards.currentBoard());
    // The board tabs follow who is where (redrawn only when that changes, not on every selection).
    let where = "";
    session.onChange(() => {
      const now = JSON.stringify(session.peers().map((p) => [p.name, p.board]));
      if (now === where) return;
      where = now;
      renderBoards();
    });
  }

  deviceButtons.forEach((btn, i) =>
    btn.addEventListener("click", () => {
      boards.setDevice(DEVICE_IDS[i]);
      deviceButtons.forEach((b, j) => {
        b.className = i === j ? "on" : "";
        b.setAttribute("aria-pressed", String(i === j));
      });
    }),
  );
  // Live: your own changes only (someone else's are never undone by your Undo).
  undoBtn.addEventListener("click", () => (session ? session.undo() : boards.editor.UndoManager.undo()));
  redoBtn.addEventListener("click", () => (session ? session.redo() : boards.editor.UndoManager.redo()));

  // ---- checks: the version's warnings, in the server's own wording (warningText) ----
  const renderChecks = () => {
    clear(checks);
    // A board whose fidelity check found nothing is not shown (PF-M8).
    const shown = warnings.filter((w) => w.kind !== "fidelity" || w.mismatches > 0);
    checks.hidden = shown.length === 0;
    if (checks.hidden) return;
    append(checks, h("h2", {}, "Checks"), h("ul", {}, ...shown.map((w) => h("li", {}, warningText(w)))));
  };
  renderChecks();

  // ---- the boards list ----
  /** Comment pins; it also puts the 💬 counts in the boards list (set below, before any board loads). */
  let surface: DesignSurface | null = null;
  /** The fidelity pass switches boards: saves, live reloads and the boards list wait until it is done. */
  let measuring = false;
  /** Runs a board change from a dialog once no fidelity pass is running (one can start while it is open). */
  const afterMeasuring = (run: () => void) => {
    if (measuring) setTimeout(() => afterMeasuring(run), 200);
    else run();
  };
  /**
   * The board whose ⋯ menu is open. The list is rebuilt on every change, save and fidelity pass, so
   * the open menu is kept here and shown again by renderBoards (hidden while a pass runs, as the
   * list is disabled then); otherwise a save landing just after the click would close it.
   */
  let openMenu: string | null = null;
  const closeMenus = () => {
    openMenu = null;
    for (const m of Array.from(boardsList.querySelectorAll<HTMLElement>(".bmenu"))) m.hidden = true;
  };
  const renderBoards = () => {
    clear(boardsList);
    boardsList.setAttribute("aria-busy", String(measuring));
    addBoardBtn.disabled = measuring;
    const list = boards.manifest().boards;
    if (openMenu !== null && !list.some((b) => b.id === openMenu)) openMenu = null;
    list.forEach((b, i) => {
      // While the preview shows, the list marks its board (the canvas under it may be on another).
      const on = b.id === (previewBoard ?? boards.currentBoard());
      const pick = h(
        "button",
        { type: "button", class: "pick", disabled: measuring, aria: { current: String(on) } },
        h("span", { class: "name" }, b.name),
        ...presenceMarks(b.id),
      );
      pick.addEventListener("click", () => {
        if (!measuring) boards.selectBoard(b.id);
      });
      const li = h("li", { class: on ? "on" : "", data: { board: b.id } }, pick);
      if (canEdit && !shownLock) {
        const menu = h("div", { class: "bmenu", role: "menu", hidden: measuring || openMenu !== b.id });
        const item = (label: string, run: () => void, disabled = false) =>
          h(
            "button",
            {
              type: "button",
              role: "menuitem",
              disabled,
              onClick: () => {
                menu.hidden = true;
                openMenu = null;
                run();
              },
            },
            label,
          );
        append(
          menu,
          item("Rename…", () => {
            void askDialog({ title: "Rename board", value: b.name, ok: "Rename" }).then((name) => {
              if (name) afterMeasuring(() => boards.renameBoard(b.id, name));
            });
          }),
          item("Move up", () => boards.moveBoard(b.id, -1), i === 0),
          item("Move down", () => boards.moveBoard(b.id, 1), i === list.length - 1),
          item(
            "Delete…",
            () => {
              void askDialog({
                title: "Delete board",
                text: `Delete the board “${b.name}”? Its comments stay in the threads panel.`,
                ok: "Delete",
                danger: true,
              }).then((ok) => {
                if (ok) afterMeasuring(() => boards.deleteBoard(b.id));
              });
            },
            list.length <= 1,
          ),
        );
        const more = h(
          "button",
          {
            type: "button",
            class: "more",
            disabled: measuring,
            aria: { label: `Board ${b.name}: actions`, haspopup: "menu" },
          },
          "⋯",
        );
        more.addEventListener("click", () => {
          if (measuring) return;
          const show = menu.hidden;
          closeMenus();
          menu.hidden = !show;
          if (show) openMenu = b.id;
        });
        li.append(more, menu);
      }
      boardsList.append(li);
    });
    boardsList.append(moreBoardsItem, addBoardItem);
    fitTabs();
    surface?.refreshCounts();
  };
  /** The strip's two-line fitting (fitBoardTabs); the "+N more" menu opens boards once no fidelity pass runs. */
  const fitTabs = () =>
    fitBoardTabs(
      moreBoards,
      boards.manifest().boards,
      measuring
        ? null
        : (id) => {
            if (!measuring) boards.selectBoard(id);
          },
    );
  moreBoardsBtn.addEventListener("click", () => {
    moreBoardsMenu.hidden = !moreBoardsMenu.hidden;
    if (!moreBoardsMenu.hidden) {
      moreBoardsFilter.value = "";
      moreBoardsFilter.dispatchEvent(new Event("input"));
      moreBoardsFilter.focus();
    }
  });
  window.addEventListener("resize", () => fitTabs());
  document.addEventListener("mousedown", (e) => {
    if (!(e.target as Element).closest?.(".boards li")) closeMenus();
    if (!(e.target as Element).closest?.(".more-boards")) moreBoardsMenu.hidden = true;
  });
  boards.onBoard(() => renderBoards());
  addBoardBtn.addEventListener("click", () => {
    if (measuring) return;
    void askDialog({ title: "New board", value: "", ok: "Add board" }).then((name) => {
      if (name) afterMeasuring(() => boards.addBoard(name));
    });
  });

  // ---- comments ----
  let startLive: () => void = () => undefined;
  // One surface for the page: board switches and new versions reuse it (no listeners pile up).
  const pins: DesignSurface = new DesignSurface(
    boards,
    { pins: pinsLayer, commentButton: commentBtn, boardsList },
    boardNames,
    (body: string): string => comments.preview(body),
    afterMeasuring,
    session
      ? {
          idOf: (el) => session.idOfElement(el),
          elementOf: (liveId) => session.elementOf(liveId)?.getEl() ?? null,
        }
      : null,
  );
  surface = pins;
  const comments: CommentsUI = new CommentsUI(
    {
      api,
      surface: pins,
      shareToken: boot.shareToken,
      stage: canvasWrap,
      page: canvasWrap,
      panel: commentsPanel,
      count,
      returnToLatest: () => designHistory.back(),
      lateNotice,
      closedNote,
      showPanel: () => showTab("comments"),
      onViewer: (v) => {
        viewer = v;
        renderViewer();
        startLive();
      },
    },
    viewer,
  );
  // The button also toggles pin mode (design-surface.ts); the threads show while commenting.
  commentBtn.addEventListener("click", () => showTab("comments"));
  // ---- version history: the History tab, an older version read-only, Restore ----
  const designHistory = new DesignHistory({
    api,
    panel: historyPanel,
    stage: canvasWrap,
    canRestore: () => canWrite && !lockedNow,
    latest: () => ({ number: baseNumber, busy: dirty() || saving || measuring || conflict }),
    onViewing: (viewing) => {
      // The editor stays as it is under the older version; it cannot be reached, and comments wait.
      comments.suspend(viewing);
      // Nothing stays selected, and the Style and Settings panes cannot edit it (Comments and History stay live).
      if (viewing) boards.editor.select();
      // An older version over the board: a held double-click is dropped.
      if (viewing) holdDouble(null);
      syncCanvasInput();
      leftSide.inert = viewing;
      panes.style.inert = viewing;
      panes.settings.inert = viewing;
      undoBtn.disabled = viewing;
      redoBtn.disabled = viewing;
      if (viewing) (document.activeElement as HTMLElement | null)?.blur();
    },
    onRestored: () => void refresh(),
  });
  // A newer version than the one the viewer last saw (#721 D4): its compare in History.
  newVersionSlot.append(
    newVersionNote(boot.seenVersion, payload.version.number, (from, to) => {
      showTab("history");
      void designHistory.open();
      void designHistory.view(to, from);
    }),
  );
  // Arriving from "show what changed" (#721 R16 P5): that compare, in History.
  const askedCompare = requestedCompare();
  if (askedCompare) {
    showTab("history");
    void designHistory.open();
    void designHistory.view(askedCompare.to, askedCompare.from);
  }
  /**
   * The canvas, its comment pins and others' outlines take input only when the canvas shows the board the list marks:
   * not under the preview, during a fidelity pass, or under an older version (#692).
   */
  const syncCanvasInput = () => {
    const off = preview !== null || measuring || designHistory.isViewing;
    for (const layer of [canvasEl, pinsLayer, peopleLayer]) layer.inert = off;
    syncReady();
  };

  // ---- a double-click before the board takes edits: held, then replayed on the same element ----
  /**
   * Whether a double-click in the canvas starts editing now: the board is unlocked (boards.editable: a live board
   * is locked until this page is told to build or read it), the canvas takes input (no preview, fidelity pass or
   * older version), and live, the board's connector is attached (session.ready).
   */
  const takesEdits = () =>
    canEdit && !lockedNow && !arriving && boards.editable && !canvasEl.inert && (!session || session.ready());
  /** A writer's canvas that will take edits but does not yet: the pointer shows it is busy. */
  const waitingForEdits = () => canEdit && !lockedNow && !designHistory.isViewing && !takesEdits();
  /** The latest double-click made while waiting: its board, and the element as a path of child indexes. */
  type HeldDouble = { board: string; path: number[]; tag: string; text: string };
  let pendingDouble: HeldDouble | null = null;
  let heldExpiry: ReturnType<typeof setTimeout> | undefined;
  /**
   * Holds a double-click (or drops the one held, with null). It stands for "make this double-click work", so it
   * expires after HELD_DOUBLE_MS. `data-held-double` on the page root says one is held (for page tests).
   */
  const holdDouble = (next: HeldDouble | null) => {
    pendingDouble = next;
    clearTimeout(heldExpiry);
    if (next) heldExpiry = setTimeout(() => holdDouble(null), HELD_DOUBLE_MS);
    root.toggleAttribute("data-held-double", next !== null);
  };
  /**
   * The element a held double-click was made on, in the canvas now: the same place, kind and text. Null when it is
   * gone, or something else is there now (another person's element inserted above it shifts what is at that place).
   */
  const heldElement = (held: HeldDouble): Element | null => {
    let el: Element | null = boards.root();
    for (const i of held.path) el = el?.children[i] ?? null;
    return el && el.tagName === held.tag && (el.textContent ?? "") === held.text ? el : null;
  };
  const watched = new WeakSet<Document>();
  /** Holds early double-clicks in the canvas document, and gives it the busy cursor rule (once per document). */
  const watchCanvas = () => {
    const doc = boards.canvasDocument();
    if (!doc?.head || watched.has(doc)) return;
    watched.add(doc);
    const busyRule = doc.createElement("style");
    busyRule.setAttribute("data-wardby-busy", "");
    busyRule.textContent = "html[data-wardby-busy], html[data-wardby-busy] * { cursor: progress !important; }";
    doc.head.append(busyRule);
    doc.addEventListener(
      "dblclick",
      (e) => {
        if (!waitingForEdits()) return;
        // GrapesJS would ignore it: it is kept for when the board takes edits (the latest one wins).
        e.stopPropagation();
        e.preventDefault();
        // GrapesJS makes the canvas's elements with this page's document: an element of either realm.
        holdAt(e.target && typeof (e.target as Partial<Element>).tagName === "string" ? (e.target as Element) : null);
      },
      true,
    );
  };
  /** Holds a double-click made on canvas element `target` (or drops the one held, when it is not on the board). */
  const holdAt = (target: Element | null) => {
    const root = boards.root();
    let el = target;
    const path: number[] = [];
    const tag = el?.tagName ?? "";
    const text = el?.textContent ?? "";
    while (el && el !== root) {
      const parent: Element | null = el.parentElement;
      if (!parent) break;
      path.unshift(Array.prototype.indexOf.call(parent.children, el));
      el = parent;
    }
    holdDouble(el === root && path.length ? { board: boards.currentBoard(), path, tag, text } : null);
  };
  // While the page's arrival transition runs, a double-click lands on this page's root, not in the canvas: the
  // canvas element under it is found by its place and held the same way.
  // Only a point where the canvas would have taken the click: not one under a comment pin, an open menu or popover,
  // or anything else of the page's over the canvas; and not over the read-only preview or an inert canvas (outside
  // the transition those take no double-click either).
  document.addEventListener(
    "dblclick",
    (e) => {
      if (!arriving || canvasEl.inert || !waitingForEdits()) return;
      const frame = canvasEl.querySelector<HTMLIFrameElement>("iframe");
      const doc = boards.canvasDocument();
      if (!frame || !doc) return;
      const r = frame.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) return;
      if (pageAbove(e.clientX, e.clientY)) return;
      e.preventDefault();
      holdAt(doc.elementFromPoint(e.clientX - r.left, e.clientY - r.top));
    },
    true,
  );
  /**
   * Whether something of the page (not the canvas, nor what holds it) is drawn at a point and would take a click there:
   * the browser cannot be asked during the transition (it hit-tests everything on the page's root), so this checks
   * every element whose box holds the point and that takes pointer events.
   */
  const pageAbove = (x: number, y: number): boolean => {
    // A modal dialog covers the whole page (its backdrop is not an element, so it has no box to find).
    if (document.querySelector("dialog:modal")) return true;
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>("*"))) {
      if (canvasEl.contains(el) || el.contains(canvasEl) || el.closest("[inert]")) continue;
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || x < b.left || x >= b.right || y < b.top || y >= b.bottom) continue;
      const st = getComputedStyle(el);
      if (st.pointerEvents !== "none" && st.visibility === "visible") return true;
    }
    return false;
  };
  /** Follows whether the board takes edits: the busy cursor, and a held double-click replayed once it does. */
  const syncReady = () => {
    watchCanvas();
    const busy = waitingForEdits();
    canvasWrap.classList.toggle("busy", busy);
    // The arrival transition covers the page: the busy pointer goes on its root then.
    document.documentElement.classList.toggle("wardby-busy", busy && arriving !== null);
    boards.canvasDocument()?.documentElement.toggleAttribute("data-wardby-busy", busy);
    if (!pendingDouble || !takesEdits()) return;
    const held = pendingDouble;
    holdDouble(null);
    // Only into the board the list marks as current (#692), and only the element it was made on.
    if (held.board !== (previewBoard ?? boards.currentBoard())) return;
    const el = heldElement(held);
    const win = boards.canvasWindow();
    if (!el || !win) return;
    // The canvas's own MouseEvent (its realm), so GrapesJS takes it as a double-click made there.
    const CanvasMouseEvent = (win as Window & { MouseEvent: typeof MouseEvent }).MouseEvent;
    el.dispatchEvent(new CanvasMouseEvent("dblclick", { bubbles: true, cancelable: true, view: win, detail: 2 }));
  };
  boards.onBoard((id) => {
    // Another board drops a held double-click (it was made on the board left). The same board loaded again (a live
    // build first takes the newest version's file) keeps it while its element is still there.
    if (pendingDouble && (id !== pendingDouble.board || !heldElement(pendingDouble))) holdDouble(null);
    syncReady();
  });
  session?.onReady(() => syncReady());
  onArrived = () => syncReady();
  // Opening History drops a held double-click.
  openHistory = () => {
    holdDouble(null);
    void designHistory.open();
  };
  // Arriving on History from another document of the plan (?tab=history), or History picked while the editor was on
  // its way: load it, as a click on the tab does.
  if (!panes.history.hidden) openHistory();
  let historyNumber = baseNumber;
  /** Threads, the boards list and History; the mount shows the first payload's review through the panel itself. */
  const applyThreads = (p: DocumentPayload) => {
    comments.apply(p);
    commentBtn.hidden = !comments.canComment;
    renderBoards();
    if (p.version.number !== historyNumber) {
      historyNumber = p.version.number;
      void designHistory.refresh();
    }
  };
  /** A refetched payload (after the mount): its review too. `review` is created below, once refresh exists. */
  const applyPayload = (p: DocumentPayload) => {
    applyThreads(p);
    agentName = p.document.agentName ?? null;
    const refused = lockedNow && !shownLock;
    review.apply(p.review);
    lockedNow = review.locked;
    // A save refused as locked, and the design is open again (approved and reopened inside one save
    // cycle): the edits wait, unsaved, for the next edit or Overview, Play or Export.
    if (refused && !lockedNow && !conflict && !saving) showSave(restingSaveText());
  };

  applyThreads(payload);
  void comments.loadMentions();
  // The agent-run poll is a fallback for when live updates are not connected.
  let liveUp = false;
  comments.startPolling(() => liveUp);
  comments.openFromHash();
  addEventListener("hashchange", () => comments.openFromHash());

  // ---- saving ----
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving = false;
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
  /**
   * The board holds edits not saved yet, also while locked: they wait for a reopen, and a newer version
   * then shows the changed banner instead of replacing them.
   */
  // Live: nothing waits to be saved on this page (the server saves versions from the live copy).
  const dirty = () => canEdit && !session && boards.dirty();
  /** Unsaved edits that may be saved now: none while the design is locked. */
  const canSaveNow = () => dirty() && !lockedNow;
  /** The save state when nothing is being saved: what this viewer can do with the design now. */
  /** The review panel, once built; before that the page's first payload (the header's role words read it). */
  const reviewRef: { ui?: ReviewPanel } = {};
  const reviewNow = () => reviewRef.ui?.current ?? payload.review;
  const restingSaveText = () => {
    if (lockedNow) return `Read only: ${lockWord(lockState, reviewNow())}${dirty() ? " · unsaved changes" : ""}`;
    if (canEdit && session) return "Live";
    if (canEdit) return dirty() ? "Unsaved changes" : "Saved";
    // A requested reviewer can give a verdict: "Reviewer", not "Comment only" (#721 CO).
    return viewerRoleText({ comment: atLeast(viewer.access, "comment") }, reviewNow());
  };

  /** Refetches threads and this version's warnings without touching the boards. */
  const refreshPayload = async () => {
    try {
      const next = await api.load();
      if (next.version.number === baseNumber) {
        warnings = next.version.warnings ?? [];
        renderChecks();
      }
      applyPayload(next);
    } catch {
      /* the next event or save tries again */
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void save(), SAVE_DELAY_MS);
  };

  const save = async (): Promise<void> => {
    if (saving || conflict || measuring || lockedNow) return;
    // Text still being typed in the canvas is synced when its editing ends: save after that.
    if (boards.editor.getEditing()) return schedule();
    const changed = boards.changedFiles();
    if (Object.keys(changed).length === 0) {
      showSave("Saved");
      // An editor event with nothing to save (a board switch) still ends a quiet spell: start another.
      if (afterSave) scheduleFidelity();
      return;
    }
    saving = true;
    showSave("Saving…");
    try {
      const r = await api.saveFiles(changed, baseNumber);
      boards.markSaved(changed);
      noteSaved(changed);
      baseNumber = r.version.number;
      version.textContent = `design · v${baseNumber}`;
      review.markRead(baseNumber);
      saveBanner.hidden = true;
      showSave(dirty() ? "Unsaved changes" : "Saved");
      // The server re-anchored the threads against the new version; the warnings are the new version's.
      await refreshPayload();
      if (!dirty()) scheduleFidelity();
    } catch (err) {
      if (err instanceof ApiError && err.code === "document_version_conflict") {
        conflict = true;
        showSave(errorMessage(err), true);
      } else if (err instanceof ApiError && err.code === "document_locked") {
        // Approved or archived since the edit began: retrying cannot help. Saves stop, and the
        // refetch below shows the lock (a live event may not have arrived yet).
        lockedNow = true;
        showSave(errorMessage(err));
        pendingRefresh = true;
      } else if (err instanceof ApiError && err.code === "board_format_invalid") {
        // The changes stay in the editor; the problem is the server's own fixed text.
        clear(saveBanner);
        saveBanner.append(`This edit can't be saved: ${err.problems[0] ?? "it breaks the board format"}`);
        saveBanner.hidden = false;
        showSave("Not saved");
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
  };

  boards.onChange(() => {
    renderBoards();
    // Live: board-list changes go to everyone; edits reach the live copy through the connector.
    if (session) {
      if (canEdit && !lockedNow) session.pushManifest();
      return;
    }
    if (!canEdit || lockedNow || conflict || measuring) return;
    clearTimeout(fidelityTimer);
    showSave("Unsaved changes");
    schedule();
  });

  // ---- fidelity: writers, once per version (the server keeps the first report) ----
  type FidelityEntry = { board: string; mismatches: number; samples: string[] };
  const fidelityOf = (ws: VersionWarning[]): FidelityEntry[] =>
    ws.flatMap((w) =>
      w.kind === "fidelity" ? [{ board: w.board, mismatches: w.mismatches, samples: [...w.samples] }] : [],
    );
  const nextFrame = (win: Window) => new Promise<void>((r) => win.requestAnimationFrame(() => r()));
  /**
   * Covers the canvas with a still copy of what it shows now (the board in it), drawn where the canvas frame is
   * (its device width) and scrolled as it is; false when there is nothing to copy.
   */
  const coverCanvas = (): boolean => {
    const win = boards.canvasWindow();
    const shown = boards.canvasDocument()?.documentElement;
    if (!shown) return false;
    const board = boards.currentBoard();
    preview = previewOver(canvasWrap, boardNames().get(board) ?? board, shown.cloneNode(true) as Element);
    previewBoard = board;
    const copy = preview.querySelector<HTMLIFrameElement>("iframe");
    const frame = win?.frameElement;
    if (copy && frame) {
      const f = frame.getBoundingClientRect();
      const w = canvasWrap.getBoundingClientRect();
      Object.assign(copy.style, {
        position: "absolute",
        left: `${f.left - w.left}px`,
        top: `${f.top - w.top}px`,
        width: `${f.width}px`,
        height: `${f.height}px`,
      });
      copy.contentWindow?.scrollTo(win.scrollX, win.scrollY);
    }
    return true;
  };
  /**
   * Measures every board of version `forVersion` and reports them once. Boards in `carried` keep the
   * result they had (their text is unchanged since it was measured); the board in the canvas is
   * measured first and in place, so a check after a save on that board switches nothing.
   */
  const runFidelity = async (
    forVersion: number,
    carried = new Map<string, FidelityEntry>(),
    /** Called once the canvas is back on its board (or no pass ran), before the results are reported. */
    settled: () => void = () => undefined,
  ): Promise<void> => {
    if (!canEdit || measuring || warnings.some((w) => w.kind === "fidelity")) return settled();
    const start = boards.currentBoard();
    const list = boards.manifest().boards;
    const order = [...list.filter((b) => b.id === start), ...list.filter((b) => b.id !== start)];
    // The pass takes over any preview up now (the page's own, or a pass's cover still on its way out): it is this
    // pass's to release. With none, a pass that will load another board than this one covers the canvas with a still
    // copy of it, and the list keeps marking it, so its trips through the other boards are never shown or marked
    // (#692). A pass that measures only this board, in place, changes nothing on screen.
    const own = preview ?? (order.some((b) => b.id !== start && !carried.has(b.id)) && coverCanvas() ? preview : null);
    measuring = true;
    renderBoards();
    // The pass loads every board in turn: nothing can be typed or picked in the canvas (inert also takes the focus
    // out of it) until it is back on the board the list marks (#692).
    syncCanvasInput();
    const results: FidelityEntry[] = [];
    try {
      for (const b of order) {
        const kept = carried.get(b.id);
        if (kept) {
          results.push(kept);
          continue;
        }
        boards.selectBoard(b.id);
        const win = boards.canvasWindow();
        const base = boards.baseStyle();
        const board = boards.root();
        if (!board || !win || !base) continue;
        await nextFrame(win);
        results.push({ board: b.id, ...measureFidelity(board, win, base) });
      }
    } finally {
      boards.selectBoard(start);
      measuring = false;
      // Back on the board the list marks: the canvas takes input again (unless an older version or the preview
      // is shown).
      syncCanvasInput();
      renderBoards();
      if (own) void releasePreview(own);
      settled();
    }
    if (results.length && forVersion === baseNumber) {
      await api.fidelity(forVersion, results).catch(() => undefined);
      await refreshPayload();
    }
    if (canSaveNow()) schedule();
  };

  /**
   * A writer's own save makes a version with no fidelity entries. Once the editor is idle the new
   * version is checked: boards the saves since the last measured version did not touch keep their
   * entries, the others are measured. Saves in a row add up until one is followed by a quiet spell.
   */
  let afterSave: { prior: FidelityEntry[]; changed: Set<string> } | null = null;
  let fidelityTimer: ReturnType<typeof setTimeout> | undefined;
  const noteSaved = (files: Record<string, string | null>) => {
    const prior = afterSave?.prior ?? fidelityOf(warnings);
    const changed = new Set(afterSave?.changed ?? []);
    for (const path of Object.keys(files)) {
      const id = /^boards\/(.+)\.html$/.exec(path)?.[1];
      if (id && BOARD_ID.test(id)) changed.add(id);
    }
    afterSave = { prior, changed };
  };
  const scheduleFidelity = () => {
    clearTimeout(fidelityTimer);
    fidelityTimer = setTimeout(() => void fidelityAfterSave(), FIDELITY_IDLE_MS);
  };
  const fidelityAfterSave = async (): Promise<void> => {
    if (!afterSave || conflict) return;
    // Busy or still editing: try again after the next quiet spell (a pending save re-arms it too).
    if (saving || measuring || boards.editor.getEditing()) return scheduleFidelity();
    if (dirty()) return;
    const { prior, changed } = afterSave;
    afterSave = null;
    const carried = new Map(prior.filter((e) => !changed.has(e.board)).map((e) => [e.board, e]));
    // With no earlier entries every board is measured (carried is empty).
    await runFidelity(baseNumber, carried);
  };

  // ---- Overview, Play and Export ----
  /** Saves pending edits first, so the frames and exports show what the page shows. */
  const flushSave = async () => {
    if (!canSaveNow() || conflict || measuring) return;
    clearTimeout(timer);
    await save();
  };
  let opening = false;
  /** One overlay at a time; the board frames come from the server for the version shown. */
  const openFrames = async (mode: "play" | "overview", open: (frames: FrameBoard[]) => void) => {
    // Not over an older version either: one layer at a time, so Esc closes just one.
    if (opening || designHistory.isViewing || root.querySelector(":scope > .overlay")) return;
    opening = true;
    try {
      await flushSave();
      open(await api.frames(mode, baseNumber));
    } catch (err) {
      clear(saveBanner);
      saveBanner.append(errorMessage(err));
      saveBanner.hidden = false;
    } finally {
      opening = false;
    }
  };
  overviewBtn.addEventListener("click", () => {
    void openFrames("overview", (frames) => {
      openOverview(root, frames, (id) => afterMeasuring(() => boards.selectBoard(id)));
    });
  });
  playBtn.addEventListener("click", () => {
    void openFrames("play", (frames) => {
      openPlay(root, frames, boards.currentBoard());
    });
  });
  exportsMenu(
    exportBtn,
    api,
    () => designHistory.viewed() ?? { board: boards.currentBoard(), version: baseNumber },
    payload.document.canRender === true,
  );

  // ---- live updates ----
  /** Shows a newer version in place, keeping the selected board and device. */
  const loadVersion = (next: DocumentPayload) => {
    if (next.version.format !== "boards-v1") return;
    // Live: the boards already show it (the live copy is what versions are saved from); only the version's number,
    // checks and threads change.
    if (session) {
      refreshUnbuilt(next.version);
      baseNumber = next.version.number;
      version.textContent = `design · v${baseNumber}`;
      warnings = next.version.warnings ?? [];
      renderChecks();
      applyPayload(next);
      review.showing(baseNumber);
      return;
    }
    // Someone else's version: the earlier saves' entries say nothing about it.
    afterSave = null;
    clearTimeout(fidelityTimer);
    try {
      boards.load(next.version.files);
    } catch (err) {
      if (err instanceof ManifestUnreadableError) {
        conflict = true; // nothing more is saved from this page
        return fatal(root, MANIFEST_UNREADABLE);
      }
      throw err;
    }
    baseNumber = next.version.number;
    version.textContent = `design · v${baseNumber}`;
    warnings = next.version.warnings ?? [];
    renderChecks();
    applyPayload(next);
    // The viewer sees this version now: verdicts are on it.
    review.showing(baseNumber);
    void runFidelity(baseNumber);
  };

  /** Refetches the design and threads; a newer version loads in place unless there are unsaved edits. */
  const refresh = coalesce(async () => {
    let next: DocumentPayload;
    try {
      next = await api.load();
    } catch {
      return; // the next event, reconnect or save tries again
    }
    // The plan bar follows every refetch, also while a newer version waits for unsaved edits.
    renderPlanBar(planBar, next.planSet);
    syncLeft();
    workingBar.set(next.working ?? null);
    basedOn.set(next.basedOn);
    nextStageEl.set(next.nextStage, workEndOf(next.review));
    notOpened.set(next.inputsNotOpened);
    const act = versionAction({
      shown: baseNumber,
      latest: next.version.number,
      dirty: dirty() || conflict,
      saving: saving || measuring,
      copyOfShown: !conflict && isReopenCopy(next.review, baseNumber, next.version.number),
    });
    if (act === "defer") {
      pendingRefresh = true;
      if (measuring) setTimeout(() => void refresh(), 500);
      return;
    }
    void comments.loadMentions();
    if (act === "load") return loadVersion(next);
    if (act === "banner") changedBanner.hidden = false;
    // A reopen's copy of the shown version: same boards, so only the number moves; unsaved edits save over it.
    if (act === "adopt") {
      baseNumber = next.version.number;
      version.textContent = `design · v${baseNumber}`;
      warnings = next.version.warnings ?? [];
      renderChecks();
      applyPayload(next);
      // As loadVersion does: the copy has no fidelity result yet.
      void runFidelity(baseNumber);
      return;
    }
    applyPayload(next);
  });

  /** Another document of the plan set changed: only the plan bar is refetched. */
  const refreshPlan = coalesce(async () => {
    try {
      renderPlanBar(planBar, (await api.load()).planSet);
      syncLeft();
    } catch {
      /* the next event or reconnect tries again */
    }
  });

  // ---- the review banner and Review tab ----
  /**
   * A page opened read-only must reload to edit after a reopen. (A lock, at load or in place, is the review
   * panel's lock banner; locked in place needs no reload.)
   */
  const renderReopenBanner = () => {
    clear(reopenBanner);
    reopenBanner.hidden = shownLock || !startLocked;
    if (reopenBanner.hidden) return;
    reopenBanner.append(
      "This design was reopened for review. Reload to edit it. ",
      h("button", { type: "button", onClick: () => location.reload() }, "Reload"),
    );
  };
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
      panel: reviewPanelEl,
      showReviewTab: () => showTab("review"),
      showCommentsBy: (by) => {
        showTab("comments");
        comments.showBy(by);
      },
      showChanges: (from, to) => {
        showTab("history");
        void designHistory.open();
        void designHistory.view(to, from);
      },
      loadLatest: () => refresh(),
      onLock: (on, state) => {
        lockedNow = on;
        // A lock drops a held double-click: it never opens later, when the design is reopened.
        if (on) holdDouble(null);
        const reworded = state !== lockState;
        lockState = state;
        if (on === shownLock) {
          // Still locked, in another word (approved to archived): the save state follows (the lock banner is the
          // review panel's).
          if (on && reworded && !conflict && !saving) showSave(restingSaveText());
          return;
        }
        shownLock = on;
        // A page mounted editable turns read-only in place, the way a page mounted locked is: the
        // board takes no edits, and Style, Settings, + Board, Layers and undo are gone.
        if (canEdit) {
          // Text being typed when it locked joins the board's unsaved edits: the save state then says so.
          void boards.setEditable(!on).then(() => {
            if (lockedNow === on && !conflict && !saving) showSave(restingSaveText());
          });
          if (on) (document.activeElement as HTMLElement | null)?.blur();
          tabs.style.hidden = on;
          tabs.settings.hidden = on;
          editToolsSep.hidden = on;
          addBoardBtn.hidden = on;
          addBoardItem.hidden = on;
          layersHeading.hidden = on;
          layersHost.hidden = on || !layersOpen;
          undoGroup.hidden = on;
          if (on && (!panes.style.hidden || !panes.settings.hidden)) showTab("comments");
          renderBoards();
          // Reopened: edits from before the lock are not saved on a timer; they show as unsaved and
          // go with the next edit (or Overview, Play or Export).
        }
        if (!conflict) showSave(restingSaveText());
        renderReopenBanner();
        syncReady();
      },
      onState: (s) => root.querySelector(".app")?.classList.toggle("archived", s === "archived"),
      lockBanner,
      agentName: () => agentName,
      projectHref: () => projectHrefOf(payload.crumbs),
    },
    payload.review,
    payload.version.number,
  ));
  // Arriving from the work index's Choose…: the choice step open (the plan bar's pick, or the Review tab's).
  if (askedStep === "choose") openChoiceStep(planBar, boot.documentId, () => review.startChoose());
  // Arriving from the work index's Approve vN… as the last reviewer on a routed document: "You're the last reviewer".
  if (askedStep === "approve") review.startApprove();

  let serverHears = true;
  type LiveState = "connecting" | "live" | "offline" | "stopped";
  let liveState: LiveState = "connecting";
  const showLive = (state: LiveState) => {
    liveUp = state === "live" && serverHears;
    liveNote.hidden = state === "connecting" || (state === "live" && serverHears);
    liveNote.textContent =
      state === "stopped" ? "Live updates stopped. Reload to see the latest." : "Offline — reconnecting";
  };
  // Only a signed-in member or guest has a session to stream with.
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
            const up = statusConnected(message.data);
            if (up !== null) serverHears = up;
            showLive(liveState);
          } else if (act && otherDocument(message.data, boot.documentId)) {
            void refreshPlan();
          } else if (act) {
            void refresh();
          }
        },
        onReconnect: () => void refresh(),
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
      },
    });
    document.addEventListener("visibilitychange", () => stopper.visible(!document.hidden));
    if (document.hidden) stopper.visible(false);
  };
  startLive();

  // After the server refused an edit and the page reloaded, the reason shows once (as on the document page).
  showSave(join?.refusedNotice ?? restingSaveText());
  if (canEdit) {
    addEventListener("beforeunload", (e) => {
      if (dirty() || saving) e.preventDefault();
    });
  }

  /** A plan link to a board (`#board-<id>`) opens that board. */
  const openBoardFromHash = () => {
    // Board ids are [a-z0-9-] only, so the hash needs no decoding.
    const id = /^#board-(.+)$/.exec(location.hash)?.[1] ?? "";
    if (BOARD_ID.test(id)) afterMeasuring(() => boards.selectBoard(id));
  };
  addEventListener("hashchange", openBoardFromHash);

  /**
   * The canvas shows the board it stays on (the first pass, which flips through every board, is over): the preview
   * goes once that has been painted, so the swap shows no empty frame and no click reaches a board not shown.
   * Called more than once (the pass settling, and whatever ends the first steps); the first call takes it down.
   */
  /** Previews on their way out (each waits two canvas frames). */
  const releasing = new WeakSet<HTMLElement>();
  /**
   * Takes preview `target` down once the canvas has painted the board it covers: only that preview (never another
   * that replaced it), and not while a fidelity pass runs (the pass took it over and releases it when it ends).
   */
  const releasePreview = async (target: HTMLElement | null) => {
    if (!target || target !== preview || releasing.has(target)) return;
    releasing.add(target);
    await painted(boards.canvasWindow());
    releasing.delete(target);
    if (preview !== target || measuring) return;
    target.remove();
    preview = null;
    previewBoard = null;
    syncCanvasInput();
    renderBoards();
  };
  /** The page's own preview, drawn before the editor: released by the first steps below. */
  const startPreview = preview;
  void boards.ready.then(async () => {
    renderBoards();
    try {
      // Live: the fidelity pass switches through every board, which would rebuild each one's live connection; it
      // runs for designs saved the usual way. The preview goes when the canvas is back on its board, not after the
      // pass's results are sent.
      const settled = () => {
        try {
          openBoardFromHash();
        } finally {
          void releasePreview(startPreview);
        }
      };
      if (session) {
        session.boardShown(boards.currentBoard());
        settled();
      } else {
        // Out of the pass's own promise, so an error here is not taken for a failed pass.
        const afterPass = () => queueMicrotask(settled);
        await runFidelity(baseNumber, undefined, afterPass).catch(() => {
          // A pass that failed part-way reports nothing (its boards are measured again on the next version). A fixed
          // text only: nothing from the board or the error goes into the console.
          // eslint-disable-next-line no-console -- the reader's own browser console (no server log), fixed text only
          console.warn("wardby: the design's fidelity check stopped part-way; it runs again on the next version");
        });
      }
    } finally {
      // Also when the pass threw: the editor is never left under the preview.
      void releasePreview(startPreview);
      // Marks the first fidelity pass done (it switches boards), for page tests and later steps.
      root.dataset.fidelityDone = "";
    }
  });
}

void main();
