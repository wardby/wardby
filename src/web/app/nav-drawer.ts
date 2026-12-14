/**
 * The navigation drawer of the document and design pages: a button at the left end of the top bar, before the
 * trail, slides in the work page's own sidebar (work-sidebar.ts: search, the views with their counts, Recently
 * opened), so a member can jump to Projects or another view without going back to Work first.
 *
 * The drawer is a modal <dialog>: focus stays inside it, Escape closes it, and focus goes back to the button. A click
 * on the backdrop and the ✕ (in the sidebar's top row, where the work page has the account menu: the page's own top
 * bar already shows it) close it too. Ctrl K (⌘ K) opens it with the search focused, as it focuses the search on the
 * work page. Its links leave for the work page.
 *
 * The counts and Recently opened are fetched when it opens, at most once per 30 s (as often as the work page's
 * sidebar fills them off the index); a failed fetch leaves them as they were. Shown to members only: the work views are theirs.
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { WorkApi } from "./work-api.js";
import { WorkSidebar } from "./work-sidebar.js";

/** What the drawer reads: the work page's client (work-api.ts), or a stand-in in tests. */
export type NavDrawerSource = Pick<WorkApi, "list" | "projectCount" | "recent">;

export interface NavDrawerOptions {
  source: NavDrawerSource;
  /** Leaves for a work page address (a full page load: the work page is another page). */
  go?: (href: string) => void;
}

export interface NavDrawer {
  /** The button for the top bar's left end. */
  button: HTMLButtonElement;
  /** The drawer itself: added to the page's body when it first opens. */
  dialog: HTMLDialogElement;
  open(): void;
  close(): void;
}

const REFRESH_MS = 30_000;

let drawers = 0;

export function navDrawer(opts: NavDrawerOptions): NavDrawer {
  const go = opts.go ?? ((href: string) => location.assign(href));
  const id = `nav-drawer-${++drawers}`;
  const button = h(
    "button",
    {
      type: "button",
      class: "nav-drawer-button icon-only",
      title: "Navigation",
      aria: { label: "Open navigation", expanded: "false", controls: id, haspopup: "dialog" },
    },
    icon("sidebar"),
  );
  const closeButton = h(
    "button",
    { type: "button", class: "nav-drawer-close icon-only", title: "Close", aria: { label: "Close navigation" } },
    icon("reject"),
  );
  const dialog = h("dialog", { class: "nav-drawer", attrs: { id }, aria: { label: "Navigation" } });

  const sidebar = new WorkSidebar({ go, refresh: () => undefined, now: () => Date.now() }, closeButton, {
    // Only while the page shows the button (members): a guest's Ctrl K stays the page's own.
    beforeSearchShortcut: () => {
      if (!button.isConnected || button.hidden) return false;
      open();
      return true;
    },
  });
  sidebar.setRoute(null, null);
  dialog.append(sidebar.el);

  let fetchedAt = -Infinity;
  const refresh = () => {
    if (Date.now() - fetchedAt < REFRESH_MS) return;
    fetchedAt = Date.now();
    void Promise.all([
      opts.source.list("waiting", {}).catch(() => null),
      opts.source.projectCount().catch(() => null),
      opts.source.recent().catch(() => null),
    ]).then(([list, projects, recent]) => {
      if (list && "counts" in list)
        sidebar.setCounts({ ...list.counts, projects: projects?.projects ?? sidebar.shownCounts?.projects ?? null });
      if (recent) sidebar.setRecent(recent.rows);
    });
  };

  const setExpanded = (open: boolean) => button.setAttribute("aria-expanded", String(open));
  function open(): void {
    // Joins the page on first use, so a page that never opens it has no extra dialog in it.
    if (!dialog.isConnected) document.body.append(dialog);
    if (!dialog.open) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    setExpanded(true);
    refresh();
  }
  function close(): void {
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
    setExpanded(false);
  }

  button.addEventListener("click", () => (dialog.open ? close() : open()));
  closeButton.addEventListener("click", close);
  // Escape closes the dialog itself: the button follows.
  dialog.addEventListener("close", () => setExpanded(false));
  // The backdrop is the dialog's own box outside the sidebar.
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });
  return { button, dialog, open, close };
}

/**
 * The drawer of a document or design page, reading the work API with the page's session; a session that has ended
 * sends the page to sign in, as the page's own requests do. The page places the button.
 */
export function pageNavDrawer(boot: { csrf: string; loginUrl: string; logoutUrl: string }): NavDrawer {
  return navDrawer({ source: new WorkApi(boot, () => location.assign(boot.loginUrl)) });
}
