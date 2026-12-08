/**
 * The work index (spec §2): Recently opened by you, search and the agent and repository filters (all in the
 * address), the tabs (Waiting for me, Active, Done, Projects), Gone quiet and the Done projects fold, the Done tab paged as you scroll.
 * Rows and dialogs are work-rows.ts.
 *
 * The tab buttons, the filters and the fold toggles are built once and updated in place, and every redraw keeps
 * focus (work-rows.ts keepFocus), so a live refresh never takes focus away. Each load carries a generation: a
 * response that arrives after a newer load started (another tab, another query, a later refresh) is dropped.
 */
import { append, clear, h } from "./dom.js";
import { kindIcon, kindTitle } from "./kind-icon.js";
import { docLinkText } from "../../core/work/stage-title.js";
import {
  workErrorMessage,
  type ProjectRowView,
  type RecentView,
  type Tab,
  type WorkApi,
  type WorkFilters,
  type WorkCounts,
  type WorkListView,
  type WorkQuery,
  type WorkRowView,
} from "./work-api.js";
import { landsOnWaiting } from "../../core/work/waiting-summary-text.js";
import { errorMessage } from "./api.js";
import {
  renderBriefRows,
  renderHeldRows,
  renderLateVerdictRows,
  renderSummaryLine,
  renderSummarySections,
  type ShownAll,
} from "./work-summary.js";
import { sortNoteText, sortWaiting, type WaitingSort } from "../../core/work/waiting-sort.js";
import { addressWaitingSort, keepWaitingSort, renderWaitingSort, storedWaitingSort } from "./waiting-sort-control.js";
import { indexHref, keepExisting, NO_QUERY, pageKey, type PageState, type SavedView } from "./work-view-state.js";
import {
  keepFocus,
  markDoneButton,
  markDoneDialog,
  renderProjectRow,
  renderRows,
  settleStatuses,
  startRefresh,
  type RowContext,
  type RowStatus,
  type WorkNav,
} from "./work-rows.js";

/** The tabs in order, each in its group: Documents (Waiting for me, Active, Done), then Projects. */
export const TABS: readonly { id: Tab; label: string; group: "documents" | "projects" }[] = [
  { id: "waiting", label: "Waiting for me", group: "documents" },
  { id: "active", label: "Active", group: "documents" },
  { id: "approved", label: "Done", group: "documents" },
  { id: "projects", label: "Projects", group: "projects" },
];

const TAB_GROUPS = [
  { id: "documents", caption: "Documents" },
  { id: "projects", caption: "Projects" },
] as const;

export const isTab = (v: string | null): v is Tab => TABS.some((t) => t.id === v);

export { indexHref, NO_QUERY };

interface Paged<T> {
  rows: T[];
  next: string | null;
}

const EMPTY: Record<Tab, string> = {
  waiting: "Nothing is waiting for you.",
  active: "No active work in the last 14 days.",
  projects: "No open projects.",
  approved: "Nothing approved yet.",
};

/** The Projects tab's first line (#721 D5): what it lists, and why to use it. */
export const PROJECTS_INTRO_TEXT =
  "Each feature or issue as one row, with its stages so far and who it waits on. Use it to see where a whole piece of work stands; Waiting for me lists what needs you.";

const monthOf = (iso: string) => new Date(iso).toLocaleString("en", { month: "long", year: "numeric" });
const sameQuery = (a: WorkQuery, b: WorkQuery) =>
  a.q === b.q && a.agent === b.agent && a.repo === b.repo && a.label === b.label;
const narrowed = (q: WorkQuery) => !!(q.q || q.agent || q.repo || q.label);

type MoreKind = "approved" | "projects" | "done";

/** How often a live refresh may refetch the Projects count on another tab. */
const PROJECT_COUNT_MS = 30_000;

/**
 * `fn` at most once per `ms`: a call in a quiet window runs at once; calls during a window fold into one run at its
 * end (trailing).
 */
export function throttle(fn: () => void, ms: number): () => void {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = () => {
    timer = undefined;
    last = Date.now();
    fn();
  };
  return () => {
    if (timer !== undefined) return;
    const wait = last + ms - Date.now();
    if (wait <= 0) run();
    else timer = setTimeout(run, wait);
  };
}

/** A list request's outcome, applied only while its load is current. */
type ListResult = { list: WorkListView } | { redirect: string } | { error: string };

/** A fold (Gone quiet, Done projects): its toggle stays in place; only its body is redrawn. */
interface Fold {
  el: HTMLElement;
  toggle: HTMLButtonElement;
  count: HTMLElement;
  note: HTMLElement;
  body: HTMLElement;
  open: boolean;
}

/** The index: owns its state (tab, narrowing, lists, what is open) and redraws from it. */
export class WorkIndex {
  readonly el = h("section", { class: "work-index" });
  private tab: Tab = "active";
  private query: WorkQuery = NO_QUERY;
  private counts: WorkCounts | null = null;
  private filters: WorkFilters = { agents: [], repositories: [], labels: [] };
  private recent: RecentView[] = [];
  private list: WorkListView | null = null;
  private listTab: Tab | null = null;
  private approved: Paged<WorkRowView> | null = null;
  private projects: Paged<ProjectRowView> | null = null;
  private done: Paged<ProjectRowView> | null = null;
  /** Bumped by every load: a response from an older generation is dropped. */
  private gen = 0;
  private moreLoading = false;
  private error: string | null = null;
  private readonly expanded = new Set<string>();
  /** Waiting for me's quiet sections the viewer expanded with "Show all". */
  private readonly shownAll: ShownAll = new Set();
  /** A choice made on this page; until then the address's `sort` (this view only), else the stored one (#721 E). */
  private pickedSort: WaitingSort | null = null;
  private waitingSort(): WaitingSort {
    return this.pickedSort ?? addressWaitingSort(window.location.search) ?? storedWaitingSort();
  }
  /** Rows' open Archive confirms and status lines, kept across refetches (work-rows.ts RowContext). */
  private readonly confirming = new Set<string>();
  private readonly rowStatus = new Map<string, RowStatus>();
  private observer: IntersectionObserver | null = null;
  /** A restored view's open rows wait for the tab's rows, then keep only those still there. */
  private pruneExpanded = false;

  private readonly recentHost = h("div");
  private readonly searchInput: HTMLInputElement;
  private readonly agentSelect: HTMLSelectElement;
  private readonly repoSelect: HTMLSelectElement;
  private readonly labelSelect: HTMLSelectElement;
  /** The label filter's field: shown only while some document carries a label (or one is chosen). */
  private readonly labelField: HTMLElement;
  private readonly filterBar: HTMLElement;
  /** The phone's "Filters" button, and whether it has the filters open. */
  private readonly filterToggle: HTMLButtonElement;
  private filtersOpen = false;
  private readonly tablist: HTMLElement;
  private readonly tabButtons = new Map<Tab, { button: HTMLButtonElement; count: HTMLElement }>();
  private readonly panel: HTMLElement;
  private readonly errorHost = h("div");
  private readonly content = h("div", { class: "panel-content" });
  private readonly quiet: Fold;
  private readonly doneFold: Fold;
  /** The Done projects fold's count, from the Projects list (#721 4d); null until it has loaded. */
  private doneCount: number | null = null;
  /** The Done tab's Stopped fold: work a person stopped, out of Waiting for me and Active (#721). */
  private readonly stoppedFold: Fold;
  private stopped: WorkRowView[] = [];

  constructor(
    private readonly api: WorkApi,
    private readonly nav: WorkNav,
    /** Told the Waiting for me count each time counts load (the page's icon carries a dot while it is above 0). */
    private readonly onWaiting: (waiting: number) => void = () => undefined,
    /** A page's remembered open rows, folds and scroll (work-view-state.ts readPage), or null. */
    private readonly readPage: (key: string) => PageState | null = () => null,
  ) {
    this.searchInput = h("input", {
      type: "search",
      aria: { label: "Search work" },
      attrs: { placeholder: "Search titles, sets and issue keys", maxlength: "200" },
    });
    const search = h(
      "form",
      { class: "work-search", role: "search" },
      this.searchInput,
      h("button", { type: "submit" }, "Search"),
    );
    search.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = this.searchInput.value.trim();
      const tab = this.tab === "projects" && q ? "active" : this.tab;
      this.nav.go(indexHref(tab, { ...this.query, q }));
    });
    // Emptying the box while a search is applied (its ✕, Escape, or deleting the text) drops the search at once, as
    // submitting it empty does. Typing text still waits for Search or Enter.
    const cleared = () => {
      if (this.searchInput.value.trim() === "" && this.query.q !== "")
        this.nav.go(indexHref(this.tab, { ...this.query, q: "" }));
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
    const select = (label: string, id: string, onPick: (v: string) => void) => {
      const el: HTMLSelectElement = h("select", { attrs: { id }, onChange: () => onPick(el.value) });
      return { el, field: h("label", { class: "work-filter" }, h("span", { class: "muted" }, label), el) };
    };
    const agent = select("Agent", "filter-agent", (v) => this.nav.go(indexHref(this.tab, { ...this.query, agent: v })));
    const repo = select("Repository", "filter-repo", (v) =>
      this.nav.go(indexHref(this.tab, { ...this.query, repo: v })),
    );
    const label = select("Label", "filter-label", (v) => this.nav.go(indexHref(this.tab, { ...this.query, label: v })));
    this.agentSelect = agent.el;
    this.repoSelect = repo.el;
    this.labelSelect = label.el;
    this.labelField = label.field;
    this.filterBar = h(
      "div",
      { class: "work-filters", attrs: { id: "work-filters" } },
      agent.field,
      repo.field,
      label.field,
    );
    // A phone folds the filters behind this button (work.css hides it, and shows the filters, on wider screens).
    this.filterToggle = h(
      "button",
      {
        type: "button",
        class: "work-filters-toggle",
        aria: { expanded: "false", controls: "work-filters" },
        data: { focusKey: "filters-toggle" },
        onClick: () => {
          this.filtersOpen = !this.filtersOpen;
          this.drawFilterToggle();
        },
      },
      "Filters",
    );

    // One tablist, shown as two groups. The group wrappers are presentational (the tabs stay the tablist's own),
    // and the captions are hidden from assistive tech, which hears each one as its tabs' description instead.
    this.tablist = h("div", { class: "work-tabs", role: "tablist", aria: { label: "Work" } });
    this.tablist.addEventListener("keydown", (e) => this.onTabKey(e));
    const groupEls = new Map<string, HTMLElement>();
    for (const g of TAB_GROUPS) {
      const captionId = `tab-group-${g.id}`;
      // The caption sits over its tabs and reads as their label: a click on it opens the group's first tab (#721 E12:
      // "Projects" over the Projects tab did nothing when clicked). Keyboard users reach the tabs themselves.
      const first = TABS.find((t) => t.group === g.id)!;
      const el = h(
        "div",
        { class: `work-tab-group group-${g.id}`, role: "presentation" },
        h(
          "span",
          {
            class: "work-tab-caption",
            attrs: { id: captionId },
            aria: { hidden: "true" },
            onClick: () => {
              if (first.id !== this.tab) this.nav.go(indexHref(first.id, this.query));
            },
          },
          g.caption,
        ),
        h("div", { class: "work-tab-row", role: "presentation" }),
      );
      groupEls.set(g.id, el);
      this.tablist.append(el);
    }
    for (const t of TABS) {
      const count = h("span", { class: "count", hidden: true });
      const button = h(
        "button",
        {
          type: "button",
          role: "tab",
          class: "work-tab",
          aria: { controls: "work-panel", describedby: `tab-group-${t.group}` },
          attrs: { id: `tab-${t.id}` },
          data: { focusKey: `tab:${t.id}` },
          onClick: () => {
            if (t.id !== this.tab) this.nav.go(indexHref(t.id, this.query));
          },
        },
        t.label,
        count,
      );
      this.tabButtons.set(t.id, { button, count });
      groupEls.get(t.group)!.querySelector(".work-tab-row")!.append(button);
    }

    this.quiet = this.fold("quiet", "Gone quiet", "Open work with no change for 14 days or more.", () => this.redraw());
    this.doneFold = this.fold("done-group", "Done projects", "", () => {
      if (this.doneFold.open && !this.done) void this.loadDone();
      this.redraw();
    });
    this.stoppedFold = this.fold(
      "stopped-group",
      "Stopped",
      "Work a person stopped before it finished. Reopen brings it back to your active lists.",
      () => this.redraw(),
    );
    this.panel = h(
      "div",
      { class: "work-panel", role: "tabpanel", attrs: { id: "work-panel", tabindex: "0" } },
      this.errorHost,
      this.content,
      this.quiet.el,
      this.doneFold.el,
      this.stoppedFold.el,
    );
    append(this.el, this.recentHost, search, this.filterToggle, this.filterBar, this.tablist, this.panel);
  }

  private fold(cls: string, label: string, note: string, onToggle: () => void): Fold {
    const id = `${cls}-rows`;
    const count = h("span", { class: "count", hidden: true });
    const body = h("div", { class: "fold-body", hidden: true, attrs: { id } });
    const noteEl = h("p", { class: "muted fold-note", hidden: true }, note);
    const toggle = h(
      "button",
      {
        type: "button",
        class: "fold-toggle",
        aria: { expanded: "false", controls: id },
        data: { focusKey: `fold:${cls}` },
      },
      label,
      count,
    );
    const f: Fold = {
      el: h("section", { class: `${cls} fold`, hidden: true }),
      toggle,
      count,
      note: noteEl,
      body,
      open: false,
    };
    toggle.addEventListener("click", () => {
      f.open = !f.open;
      onToggle();
    });
    append(f.el, toggle, noteEl, body);
    return f;
  }

  /**
   * The tab the server's first frame landed on (rows.ts indexLanding, by landsOnWaiting): the first arrival at the
   * default takes it as decided, with its list, so it neither refetches nor shows Loading…. Used once.
   */
  private seededTab: "waiting" | "active" | null = null;

  /** The server's first frame (Waiting for me or Active, and Recently opened). */
  seed(initial: {
    tab: "waiting" | "active";
    work: WorkListView | { redirect: string };
    recent: { rows: RecentView[] };
  }): void {
    this.recent = initial.recent.rows;
    if ("rows" in initial.work) {
      this.tab = initial.tab;
      this.listTab = initial.tab;
      this.seededTab = initial.tab;
      this.list = initial.work;
      this.setCounts(initial.work.counts);
      this.filters = initial.work.filters;
    }
  }

  /** Shows the tab and narrowing the address asks for; `tab` null means the default (Waiting for me when it has anything to show). */
  async show(tab: Tab | null, query: WorkQuery): Promise<void> {
    const seeded = this.seededTab;
    this.seededTab = null;
    if (!sameQuery(query, this.query)) {
      this.query = query;
      this.gen++; // a load for the old query must not land
      this.list = null;
      this.listTab = null;
      this.approved = null;
    }
    this.searchInput.value = query.q;
    if (tab === null && seeded !== null && this.listTab === seeded) tab = seeded;
    if (tab === null) {
      // The quiet sections are known only from Waiting for me's own list: without it (or a row asking the viewer,
      // which settles it), fetch it.
      const settled = this.counts && (this.counts.waiting > 0 || (this.list && this.listTab === "waiting"));
      if (!settled) {
        const gen = ++this.gen;
        const res = await this.fetchList("waiting");
        if (gen !== this.gen) return;
        const waiting = this.applyList(res);
        if (!waiting) return;
        this.list = waiting;
        this.listTab = "waiting";
      }
      // Same rule as the server's first frame: a row asking the viewer, or a quiet section with rows.
      const summary = this.listTab === "waiting" ? this.list?.summary : undefined;
      tab = this.counts && landsOnWaiting({ counts: this.counts, summary }) ? "waiting" : "active";
    }
    const switched = tab !== this.tab;
    this.tab = tab;
    // Every arrival at a tab puts back that tab's own open rows and folds.
    this.applyPage();
    // A tab never seen shows Loading…; a tab seen before shows what it had while it refetches (another tab's data
    // is not kept live: only the visible tab follows live changes).
    if (!this.hasData(tab) || switched) {
      this.redraw();
      await this.settledLoad();
    }
    const ids = this.pruneExpanded ? this.shownRowIds() : null;
    if (ids) {
      this.pruneExpanded = false;
      const keep = keepExisting([...this.expanded], ids);
      this.expanded.clear();
      for (const id of keep) this.expanded.add(id);
    }
    this.redraw();
    if (this.tab !== "projects") this.refreshProjectCount();
  }

  /** Refetch what is shown (a live change, a reconnect, or after an action): the page calls it, coalesced. */
  async refresh(): Promise<void> {
    if (!(await this.load())) return;
    this.redraw();
    if (this.tab !== "projects") this.refreshProjectCount();
  }

  private hasData(tab: Tab): boolean {
    if (tab === "projects") return this.projects !== null;
    if (tab === "approved") return this.approved !== null;
    return this.list !== null && this.listTab === tab;
  }

  /**
   * One list request, with no side effects: the caller checks its generation first and only then applies the
   * result (applyList). web_session_required has already sent the page to sign in (WorkApi).
   */
  private async fetchList(tab: "waiting" | "active" | "approved", cursor?: string): Promise<ListResult> {
    try {
      const r = await this.api.list(tab, { ...this.query, ...(cursor ? { cursor } : {}) });
      return "redirect" in r ? { redirect: r.redirect } : { list: r };
    } catch (err) {
      return { error: workErrorMessage(err) };
    }
  }

  /** A current result's effects: counts, filter choices and the error line; a bare-key search opens its issue. */
  private applyList(res: ListResult): WorkListView | null {
    if ("redirect" in res) {
      this.nav.go(res.redirect);
      return null;
    }
    if ("error" in res) {
      this.error = res.error;
      return null;
    }
    this.setCounts(res.list.counts);
    this.filters = res.list.filters;
    this.error = null;
    return res.list;
  }

  /**
   * New counts. A list leaves `projects` null (only the Projects list computes it): the last count the Projects list
   * brought is kept, so the tab shows a count only once it has one.
   */
  private setCounts(counts: WorkCounts, projects?: number): void {
    this.counts = { ...counts, projects: projects ?? counts.projects ?? this.counts?.projects ?? null };
    this.onWaiting(this.counts.waiting);
  }

  /**
   * The Projects count on a tab other than Projects: its own light request (the list never computes it), at most
   * once per 30 s however many live changes arrive. A failure leaves the badge as it was.
   */
  private readonly refreshProjectCount = throttle(() => {
    Promise.resolve()
      .then(() => this.api.projectCount())
      .then(
        (r) => {
          if (this.tab === "projects" || !this.counts) return;
          this.counts = { ...this.counts, projects: r.projects };
          this.drawTabs();
        },
        () => undefined,
      );
  }, PROJECT_COUNT_MS);

  /** The saved view (work-view-state.ts): the tab and its narrowing. */
  snapshot(): SavedView {
    return { tab: this.tab, query: this.query };
  }

  /** The page key of the visible tab (`index:<tab>`), for its open rows, folds and scroll. */
  get pageKey(): string {
    return pageKey({ kind: "index", tab: this.tab });
  }

  /** The visible tab's open rows and folds; the page adds the scroll. */
  pageState(): Omit<PageState, "scrollY"> {
    return {
      expanded: [...this.expanded],
      folds: { quiet: this.quiet.open, done: this.doneFold.open, stopped: this.stoppedFold.open },
    };
  }

  /**
   * Arriving at a tab: its own remembered open rows and folds (nothing open when it has none). Rows no longer on the
   * tab are dropped once it has loaded.
   */
  private applyPage(): void {
    const page = this.readPage(this.pageKey);
    this.expanded.clear();
    for (const id of page?.expanded ?? []) this.expanded.add(id);
    this.quiet.open = page?.folds.quiet ?? false;
    this.doneFold.open = page?.folds.done ?? false;
    this.stoppedFold.open = page?.folds.stopped ?? false;
    this.pruneExpanded = page !== null;
  }

  /** The ids of the rows the visible tab shows now (null while it has none loaded, or on Projects). */
  private shownRowIds(): string[] | null {
    if (!this.hasData(this.tab)) return null;
    if (this.tab === "approved") return [...(this.approved?.rows ?? []), ...this.stopped].map((r) => r.id);
    if (this.tab === "projects") return null;
    return [...(this.list?.rows ?? []), ...(this.list?.quiet ?? [])].map((r) => r.id);
  }

  /** The Waiting for me count last loaded, or null before any. */
  get waiting(): number | null {
    return this.counts?.waiting ?? null;
  }

  /** The newest load started (load), for an arrival a live refresh overtook (settledLoad). */
  private latestLoad: Promise<boolean> | null = null;

  /**
   * Loads the visible tab, and when a newer load overtakes it (a live refresh or reconnect while arriving), waits for
   * that one instead: an arrival returns once its tab's rows are drawn, so the page puts its scroll back over rows,
   * not over Loading….
   */
  private async settledLoad(): Promise<void> {
    let pending = this.load();
    while (!(await pending) && this.latestLoad && this.latestLoad !== pending) pending = this.latestLoad;
  }

  /** Loads the visible tab; false when a newer load started meanwhile (its result is dropped). */
  private load(): Promise<boolean> {
    const p = this.loadNow();
    this.latestLoad = p;
    return p;
  }

  private async loadNow(): Promise<boolean> {
    const gen = ++this.gen;
    const started = startRefresh();
    const current = () => gen === this.gen;
    const tab = this.tab;
    const recent = this.api.recent().catch(() => null);
    if (tab === "waiting" || tab === "active") {
      const res = await this.fetchList(tab);
      if (!current()) return false;
      const r = this.applyList(res);
      if (r) {
        this.list = r;
        this.listTab = tab;
        settleStatuses(this.rowStatus, [...r.rows, ...(r.quiet ?? [])], started);
      }
    } else if (tab === "approved") {
      // Keep as many rows as were loaded (a live refresh must not drop the pages scrolled to).
      const want = this.approved?.rows.length ?? 0;
      const rows: WorkRowView[] = [];
      let next: string | null = null;
      let failed = false;
      let stopped: WorkRowView[] = [];
      do {
        const res = await this.fetchList("approved", next ?? undefined);
        if (!current()) return false;
        const r = this.applyList(res);
        if (!r) {
          failed = true;
          break;
        }
        // The first page brings the Stopped fold's rows.
        if (next === null) stopped = r.stopped ?? [];
        rows.push(...r.rows);
        next = r.next;
      } while (next && rows.length < want);
      if (!failed) {
        this.approved = { rows, next };
        this.stopped = stopped;
        settleStatuses(this.rowStatus, [...rows, ...stopped], started);
      }
    } else {
      const counts = this.api.list("active", {}).catch(() => null);
      let openCount: number | undefined;
      try {
        const open = await this.api.projects(false);
        const done = this.doneFold.open ? await this.api.projects(true) : this.done;
        if (!current()) return false;
        this.projects = { rows: open.rows, next: open.next };
        this.done = done;
        this.doneCount = open.doneCount ?? null;
        openCount = open.openCount;
        this.error = null;
      } catch (err) {
        if (!current()) return false;
        this.error = workErrorMessage(err);
      }
      const c = await counts;
      if (!current()) return false;
      if (c && "counts" in c) this.setCounts(c.counts, openCount);
      else if (openCount !== undefined && this.counts) this.counts = { ...this.counts, projects: openCount };
    }
    const r = await recent;
    if (!current()) return false;
    if (r) this.recent = r.rows;
    return true;
  }

  private async loadDone(): Promise<void> {
    const gen = this.gen;
    try {
      const r = await this.api.projects(true);
      if (gen !== this.gen) return;
      this.done = r;
    } catch (err) {
      if (gen !== this.gen) return;
      this.error = workErrorMessage(err);
    }
    this.redraw();
  }

  private async loadMore(kind: MoreKind): Promise<void> {
    if (this.moreLoading) return;
    const cursor = (kind === "approved" ? this.approved : kind === "projects" ? this.projects : this.done)?.next;
    if (!cursor) return;
    const gen = this.gen;
    this.moreLoading = true;
    try {
      if (kind === "approved") {
        const res = await this.fetchList("approved", cursor);
        const r = gen === this.gen ? this.applyList(res) : null;
        if (r) this.approved = { rows: [...(this.approved?.rows ?? []), ...r.rows], next: r.next };
      } else {
        const r = await this.api.projects(kind === "done", cursor);
        if (gen === this.gen) {
          const was = (kind === "projects" ? this.projects : this.done)?.rows ?? [];
          const merged = { rows: [...was, ...r.rows], next: r.next };
          if (kind === "projects") this.projects = merged;
          else this.done = merged;
        }
      }
    } catch (err) {
      if (gen === this.gen) this.error = workErrorMessage(err);
    } finally {
      this.moreLoading = false;
    }
    if (gen === this.gen) this.redraw();
  }

  /**
   * Rows' context: Gone quiet rows (`quiet`) have Open and Archive; Active rows (`archive`) have Archive; Waiting for
   * me rows (`mine`) lead with the viewer's task.
   */
  private rowContext(opts: { quiet?: boolean; archive?: boolean; mine?: boolean } = {}): RowContext {
    return {
      api: this.api,
      nav: this.nav,
      expanded: this.expanded,
      confirming: this.confirming,
      status: this.rowStatus,
      ...opts,
    };
  }

  // ---- drawing ----

  /** Redraws everything from state, keeping focus where it was. */
  private redraw(): void {
    keepFocus(this.el, () => {
      this.drawRecent();
      this.drawFilters();
      this.drawTabs();
      this.drawPanel();
    });
  }

  private drawRecent(): void {
    clear(this.recentHost);
    if (this.recent.length === 0) return;
    append(
      this.recentHost,
      h(
        "section",
        { class: "recent", aria: { labelledby: "recent-h" } },
        h("h2", { attrs: { id: "recent-h" } }, "Recently opened by you"),
        h(
          "ul",
          {},
          ...this.recent.map((r) => {
            const text = docLinkText(r.feature ?? null, r.title);
            // The feature and the title are separate parts: a narrow chip cuts the feature, never the title, so chips
            // of one project tell apart; the tooltip names both (#721 D-R16-3).
            const feature = text === r.title ? null : (r.feature ?? null);
            return h(
              "li",
              {},
              h(
                "a",
                {
                  class: "recent-item",
                  attrs: { href: `/d/${encodeURIComponent(r.documentId)}`, title: kindTitle(r.kind, text) },
                  data: { focusKey: `recent:${r.documentId}` },
                },
                kindIcon(r.kind),
                h(
                  "span",
                  { class: "recent-title" },
                  feature ? h("span", { class: "recent-feature" }, feature) : null,
                  feature ? h("span", { class: "recent-sep" }, " · ") : null,
                  h("span", { class: "recent-name" }, r.title),
                ),
                r.issueKey ? h("span", { class: "badge" }, r.issueKey) : null,
              ),
            );
          }),
        ),
      ),
    );
  }

  /** The options (from the viewer's readable rows) and the address's choice; a choice no longer offered is kept. */
  private drawFilters(): void {
    this.filterBar.hidden = this.tab === "projects";
    this.filterToggle.hidden = this.tab === "projects";
    this.drawFilterToggle();
    const fill = (el: HTMLSelectElement, all: string, options: { value: string; label: string }[], chosen: string) => {
      const want = [{ value: "", label: all }, ...options];
      if (chosen && !options.some((o) => o.value === chosen)) want.push({ value: chosen, label: chosen });
      const same =
        el.options.length === want.length &&
        want.every((o, i) => el.options[i].value === o.value && el.options[i].text === o.label);
      if (!same) {
        clear(el);
        for (const o of want) el.append(h("option", { attrs: { value: o.value } }, o.label));
      }
      el.value = chosen;
    };
    fill(
      this.agentSelect,
      "All agents",
      this.filters.agents.map((a) => ({ value: a.id, label: a.name })),
      this.query.agent,
    );
    fill(
      this.repoSelect,
      "All repositories",
      this.filters.repositories.map((r) => ({ value: r, label: r })),
      this.query.repo,
    );
    this.labelField.hidden = this.filters.labels.length === 0 && !this.query.label;
    fill(
      this.labelSelect,
      "All labels",
      this.filters.labels.map((l) => ({ value: l, label: l })),
      this.query.label,
    );
  }

  /** "Filters" or "Filters (2)" (how many are set), and the filters shown or folded (a phone only). */
  private drawFilterToggle(): void {
    const set = [this.query.agent, this.query.repo, this.query.label].filter(Boolean).length;
    this.filterToggle.textContent = set > 0 ? `Filters (${set})` : "Filters";
    this.filterToggle.setAttribute("aria-expanded", String(this.filtersOpen));
    this.filterBar.classList.toggle("folded", !this.filtersOpen);
  }

  private drawTabs(): void {
    for (const t of TABS) {
      const { button, count } = this.tabButtons.get(t.id)!;
      const selected = t.id === this.tab;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
      const n = this.counts?.[t.id] ?? null;
      count.hidden = n === null;
      count.textContent = n === null ? "" : String(n);
    }
    this.panel.setAttribute("aria-labelledby", `tab-${this.tab}`);
  }

  private onTabKey(e: KeyboardEvent): void {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    if (!(e.key in keys) && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t.id === this.tab);
    const n = TABS.length;
    const to = TABS[e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + keys[e.key] + n) % n];
    this.tabButtons.get(to.id)?.button.focus();
    this.nav.go(indexHref(to.id, this.query));
  }

  private sentinel(kind: MoreKind): HTMLElement {
    const el = h(
      "div",
      { class: "more-sentinel" },
      h(
        "button",
        { type: "button", data: { focusKey: `more:${kind}` }, onClick: () => void this.loadMore(kind) },
        "Load more",
      ),
    );
    if (typeof IntersectionObserver !== "undefined") {
      this.observer ??= new IntersectionObserver((entries) => {
        for (const en of entries) {
          const k = (en.target as HTMLElement).dataset.kind as MoreKind | undefined;
          if (en.isIntersecting && k) void this.loadMore(k);
        }
      });
      el.dataset.kind = kind;
      this.observer.observe(el);
    }
    return el;
  }

  private drawFold(f: Fold, visible: boolean, count: number | null, fill: (body: HTMLElement) => void): void {
    f.el.hidden = !visible;
    f.toggle.setAttribute("aria-expanded", String(f.open));
    f.count.hidden = count === null;
    f.count.textContent = count === null ? "" : String(count);
    f.note.hidden = !f.open || !f.note.textContent;
    f.body.hidden = !f.open;
    clear(f.body);
    if (visible && f.open) fill(f.body);
  }

  private drawPanel(): void {
    this.observer?.disconnect();
    clear(this.errorHost);
    clear(this.content);
    if (this.error) append(this.errorHost, h("p", { class: "w-error", role: "alert" }, this.error));
    const tab = this.tab;
    const loaded = this.hasData(tab);
    const list = (tab === "waiting" || tab === "active") && loaded ? this.list : null;
    const quietRows = tab === "active" ? (list?.quiet ?? []) : [];
    this.drawFold(this.quiet, quietRows.length > 0, quietRows.length, (body) =>
      append(body, renderRows(quietRows, this.rowContext({ quiet: true }))),
    );
    const stoppedRows = tab === "approved" && loaded ? this.stopped : [];
    this.drawFold(this.stoppedFold, stoppedRows.length > 0, stoppedRows.length, (body) =>
      append(body, renderRows(stoppedRows, this.rowContext())),
    );
    this.drawFold(this.doneFold, tab === "projects" && loaded, this.doneCount, (body) => {
      if (!this.done) append(body, h("p", { class: "muted loading" }, "Loading…"));
      else if (this.done.rows.length === 0) append(body, h("p", { class: "muted empty" }, "No finished projects yet."));
      else {
        append(
          body,
          h("ul", { class: "rows projects" }, ...this.done.rows.map((p) => renderProjectRow(p, this.nav, this.api))),
        );
        if (this.done.next) append(body, this.sentinel("done"));
      }
    });
    if (!loaded) {
      append(this.content, h("p", { class: "muted loading" }, "Loading…"));
      return;
    }
    if (narrowed(this.query) && tab !== "projects")
      append(this.content, h("p", { class: "muted w-query" }, this.queryText()));
    if (list) {
      // Waiting for me: the top line, the waiting rows, then the quiet sections (#721 X). With nothing waiting and
      // nothing moving, today's empty state stays under the line.
      const summary = tab === "waiting" ? (list.summary ?? null) : null;
      const sections = summary
        ? renderSummarySections(
            summary,
            this.nav,
            this.shownAll,
            () => this.drawPanel(),
            (documentId) => {
              void this.api.takeBack(documentId).then(
                () => this.nav.refresh(),
                () => this.nav.refresh(),
              );
            },
            // Mark project done on a feature card (#721 R6-1): the project page's dialog, for its issue or its work.
            (f) => {
              const target = f.complete && "work" in f.complete ? { work: f.complete.work } : { workItemId: f.id };
              const scope = "work" in target ? "chain" : "issue";
              return markDoneButton(scope, `moving:${f.id}:mark-done`, () =>
                markDoneDialog(this.api, target, f.name, scope, () => this.nav.refresh()),
              );
            },
          )
        : [];
      // The waiting rows in the viewer's order (core waiting-sort.ts, as list_work sorts them); the line, the count
      // and the quiet sections do not change with it.
      const sort = tab === "waiting" ? this.waitingSort() : null;
      const rows = sort ? sortWaiting(list.rows, sort) : list.rows;
      if (summary)
        append(
          this.content,
          h(
            "div",
            { class: "w-summary-bar" },
            renderSummaryLine(summary, this.nav.now()),
            sort && rows.length > 1
              ? renderWaitingSort(
                  sort,
                  (next) => {
                    this.pickedSort = next;
                    keepWaitingSort(next);
                    this.drawPanel();
                  },
                  sortNoteText(sort, rows),
                )
              : null,
          ),
        );
      // The viewer's own briefs (#721 proposal 1): needs, ranked below the review asks.
      const briefs = summary
        ? renderBriefRows(summary, this.nav, (documentId) => {
            void this.api.handAgain(documentId).then(
              () => this.nav.refresh(),
              () => this.nav.refresh(),
            );
          })
        : null;
      // Late verdict changes (#721 recovery 2): needs too, after the briefs.
      const lateVerdicts = summary
        ? renderLateVerdictRows(summary, this.nav, (documentId, reviewerId) => {
            void this.api.sendOn(documentId, reviewerId).then(
              () => this.nav.refresh(),
              () => this.nav.refresh(),
            );
          })
        : null;
      // Documents on hold (#721 hold and rerun): their owner decides, confirmed in place.
      const held = summary
        ? renderHeldRows(
            summary,
            this.nav,
            {
              rewrite: (documentId) => this.api.rewrite(documentId),
              reviewAsIs: (documentId) => this.api.clearInputChange(documentId),
              message: errorMessage,
            },
            // Mark project done stays on Work while a stage is on hold (#721 R16 4.6): the feature card's dialog.
            (a) => {
              const target =
                a.complete && "work" in a.complete ? { work: a.complete.work } : { workItemId: a.projectId ?? "" };
              const scope = "work" in target ? "chain" : "issue";
              return markDoneButton(scope, `held:${a.documentId}:mark-done`, () =>
                markDoneDialog(this.api, target, a.projectName ?? a.name, scope, () => this.nav.refresh()),
              );
            },
          )
        : null;
      if (rows.length)
        append(this.content, renderRows(rows, this.rowContext({ archive: tab === "active", mine: tab === "waiting" })));
      else if (sections.length === 0 && !briefs && !lateVerdicts && !held)
        append(this.content, h("p", { class: "empty muted" }, EMPTY[tab]));
      if (held) append(this.content, held);
      if (briefs) append(this.content, briefs);
      if (lateVerdicts) append(this.content, lateVerdicts);
      append(this.content, ...sections);
      return;
    }
    if (tab === "approved") {
      const paged = this.approved as Paged<WorkRowView>;
      if (paged.rows.length === 0) append(this.content, h("p", { class: "empty muted" }, EMPTY.approved));
      const groups = new Map<string, WorkRowView[]>();
      for (const r of paged.rows) {
        const m = monthOf(r.approvedAt ?? r.updatedAt);
        groups.set(m, [...(groups.get(m) ?? []), r]);
      }
      for (const [month, rows] of groups)
        append(
          this.content,
          h("div", { class: "month-group" }, h("h3", { class: "month" }, month), renderRows(rows, this.rowContext())),
        );
      if (paged.next) append(this.content, this.sentinel("approved"));
      return;
    }
    const projects = this.projects as Paged<ProjectRowView>;
    append(
      this.content,
      h("p", { class: "muted w-projects-intro" }, PROJECTS_INTRO_TEXT),
      projects.rows.length
        ? h("ul", { class: "rows projects" }, ...projects.rows.map((p) => renderProjectRow(p, this.nav, this.api)))
        : h("p", { class: "empty muted" }, EMPTY.projects),
    );
    if (projects.next) append(this.content, this.sentinel("projects"));
  }

  /** "Matching “x” · agent pm-stories · acme/web": the narrowing in words. */
  private queryText(): string {
    const parts: string[] = [];
    if (this.query.q) parts.push(`Matching “${this.query.q}”`);
    if (this.query.agent)
      parts.push(`agent ${this.filters.agents.find((a) => a.id === this.query.agent)?.name ?? this.query.agent}`);
    if (this.query.repo) parts.push(`repository ${this.query.repo}`);
    if (this.query.label) parts.push(`label ${this.query.label}`);
    return parts.join(" · ");
  }
}
