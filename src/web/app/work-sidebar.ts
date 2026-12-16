/**
 * The work page's sidebar: "wardby" (and, in the navigation drawer, its ✕); the search box ("Search or jump to…"; Ctrl K, or ⌘ K on a Mac,
 * focuses it), which narrows the work as the address's `q` does; the views with their counts (Waiting for me, Active, Done,
 * Projects, Archived), the current one marked aria-current="page"; and Recently opened at the bottom.
 *
 * A Recently opened entry shows the document's title and its feature (the set's name) after it, cut with an ellipsis
 * when they do not fit: the feature is cut first, then the title, so nothing is wider than the sidebar. The full text
 * is the entry's tooltip. On a phone the
 * sidebar is a bar above the page (work.css): the views in one row, Recently opened in one row that scrolls inside
 * its own box.
 *
 * The same sidebar is the navigation drawer of the document and design pages (nav-drawer.ts).
 *
 * Counts and Recently opened are updated in place, keeping focus (work-rows.ts keepFocus). Every server string is set
 * as text (dom.ts h()).
 */
import "./work-sidebar.css";
import { append, clear, h } from "./dom.js";
import { icon, type IconName } from "./icons.js";
import { ARCHIVED_WORD } from "./work-archived.js";
import type { RecentView, Tab, WorkCounts, WorkQuery } from "./work-api.js";
import { keepFocus, navClick, type WorkNav } from "./work-rows.js";
import { indexHref, NO_QUERY } from "./work-view-state.js";

/** The views, in order. The Done view is the Approved list (`?tab=approved`); Archived is last (the way back). */
export const NAV: readonly { id: Tab; label: string; icon: IconName }[] = [
  { id: "waiting", label: "Waiting for me", icon: "inbox" },
  { id: "active", label: "Active", icon: "board" },
  { id: "approved", label: "Done", icon: "done" },
  { id: "projects", label: "Projects", icon: "folder" },
  { id: "archived", label: ARCHIVED_WORD, icon: "archive" },
];

/** A Recently opened entry's two parts: the document (stage) in full, then its feature, when it adds something. */
export function recentParts(r: RecentView): { stage: string; feature: string | null } {
  const feature = (r.feature ?? r.issueKey ?? "").trim();
  return { stage: r.title, feature: feature && feature !== r.title ? feature : null };
}

export interface WorkSidebarOptions {
  /**
   * Called by Ctrl K (⌘ K) before the search box is focused: the navigation drawer opens itself here, so the box
   * can take focus. False leaves the key alone (the drawer's button is not on the page, as for a guest).
   */
  beforeSearchShortcut?: () => boolean;
}

export class WorkSidebar {
  readonly el = h("aside", { class: "work-side", aria: { label: "Work" } });
  readonly searchInput: HTMLInputElement;
  private counts: WorkCounts | null = null;
  private recent: RecentView[] = [];
  /** The view marked current (null: none, as on the account page). */
  private current: Tab | null = null;
  /** The index view a search runs on (null: not on the index; a search opens Active). */
  private searchTab: Tab | null = null;
  private query: WorkQuery = NO_QUERY;
  private readonly links = new Map<Tab, { a: HTMLAnchorElement; count: HTMLElement }>();
  private readonly recentHost = h("section", { class: "side-recent", hidden: true, aria: { labelledby: "recent-h" } });

  constructor(
    private readonly nav: WorkNav,
    /** At the right end of the top row (the drawer's ✕); the work page's account menu is in its top bar instead. */
    topEnd: HTMLElement | null,
    options: WorkSidebarOptions = {},
  ) {
    this.searchInput = h("input", {
      type: "search",
      class: "side-search-input",
      aria: { label: "Search or jump to", keyshortcuts: "Control+K Meta+K" },
      attrs: { placeholder: "Search or jump to…", maxlength: "200", autocomplete: "off" },
    });
    const search = h(
      "form",
      { class: "side-search", role: "search" },
      icon("search"),
      this.searchInput,
      h("kbd", { class: "side-kbd", aria: { hidden: "true" } }, "Ctrl K"),
    );
    search.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = this.searchInput.value.trim();
      const tab = !this.searchTab || (this.searchTab === "projects" && q) ? "active" : this.searchTab;
      this.nav.go(indexHref(tab, { ...this.query, q }));
    });
    // Emptying the box while a search is applied (its ✕, Escape, or deleting the text) drops the search at once, as
    // submitting it empty does. Typing text still waits for Enter.
    const cleared = () => {
      if (this.searchTab && this.searchInput.value.trim() === "" && this.query.q !== "")
        this.nav.go(indexHref(this.searchTab, { ...this.query, q: "" }));
    };
    this.searchInput.addEventListener("input", cleared);
    this.searchInput.addEventListener("search", cleared);
    // Escape empties the box and clears, in every browser (Firefox fires no search event for it).
    this.searchInput.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.searchInput.value === "") return;
      e.preventDefault();
      this.searchInput.value = "";
      cleared();
    });
    // Ctrl K (⌘ K on a Mac) focuses the box from anywhere on the page, unless a dialog other than the one holding
    // the sidebar (the navigation drawer) is open.
    document.addEventListener("keydown", (e) => {
      if (e.key.toLowerCase() !== "k" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
      const dialog = document.querySelector("dialog[open]");
      if (dialog && !dialog.contains(this.el)) return;
      if (options.beforeSearchShortcut && !options.beforeSearchShortcut()) return;
      e.preventDefault();
      this.searchInput.focus();
      this.searchInput.select();
    });

    const list = h("ul", { class: "side-nav-list" });
    for (const n of NAV) {
      const count = h("span", { class: "side-count", hidden: true });
      const a = h(
        "a",
        {
          class: "side-link",
          attrs: { href: indexHref(n.id) },
          data: { focusKey: `nav:${n.id}` },
        },
        icon(n.icon),
        h("span", { class: "side-label" }, n.label),
        count,
      );
      a.addEventListener("click", (e) => navClick(this.nav, a.getAttribute("href") ?? "/d/")(e));
      this.links.set(n.id, { a, count });
      list.append(h("li", {}, a));
    }
    append(
      this.el,
      h("div", { class: "side-top" }, h("strong", { class: "side-brand" }, "wardby"), topEnd),
      search,
      h("nav", { class: "side-nav", aria: { label: "Views" } }, list),
      this.recentHost,
    );
    this.draw();
  }

  /** Where the page is: the current view, the index view a search runs on, and the address's narrowing. */
  setRoute(current: Tab | null, searchTab: Tab | null, query: WorkQuery = NO_QUERY): void {
    this.current = current;
    this.searchTab = searchTab;
    this.query = query;
    if (document.activeElement !== this.searchInput) this.searchInput.value = query.q;
    this.draw();
  }

  setCounts(counts: WorkCounts): void {
    this.counts = counts;
    this.draw();
  }

  /** The counts last shown, or null before any. */
  get shownCounts(): WorkCounts | null {
    return this.counts;
  }

  setRecent(rows: readonly RecentView[]): void {
    this.recent = [...rows];
    keepFocus(this.el, () => this.drawRecent());
  }

  private draw(): void {
    for (const n of NAV) {
      const { a, count } = this.links.get(n.id)!;
      const href = indexHref(n.id, this.query);
      if (a.getAttribute("href") !== href) a.setAttribute("href", href);
      if (n.id === this.current) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
      const value = this.counts?.[n.id] ?? null;
      count.hidden = value === null;
      count.textContent = value === null ? "" : String(value);
      count.classList.toggle("strong", n.id === "waiting" && (value ?? 0) > 0);
    }
  }

  private drawRecent(): void {
    clear(this.recentHost);
    this.recentHost.hidden = this.recent.length === 0;
    if (this.recent.length === 0) return;
    append(
      this.recentHost,
      h("h2", { class: "side-heading", attrs: { id: "recent-h" } }, "Recently opened"),
      h(
        "ul",
        { class: "side-recent-list" },
        ...this.recent.map((r) => {
          const { stage, feature } = recentParts(r);
          return h(
            "li",
            {},
            h(
              "a",
              {
                class: "recent-item",
                title: feature ? `${stage} · ${feature}` : stage,
                attrs: { href: `/d/${encodeURIComponent(r.documentId)}` },
                data: { focusKey: `recent:${r.documentId}` },
              },
              icon(r.kind === "design" ? "design" : "page"),
              h("span", { class: "recent-stage" }, stage),
              feature ? h("span", { class: "recent-feature" }, `· ${feature}`) : null,
            ),
          );
        }),
      ),
    );
  }
}
