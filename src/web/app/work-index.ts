/**
 * The work index's main area (spec §2). The sidebar (work-sidebar.ts) picks the view; the address carries it
 * (`?tab=`), with the search and the agent and repository filters:
 *
 * - Waiting for me (`waiting`): a list in three groups (Others wait on you, Only you, the uncounted Coming to you),
 *   in an order the viewer picks and this browser remembers (work-cards.ts).
 * - Active (`active`): a board of five lanes (Your turn, Waiting for others, Working, Parked, Done in the last 14
 *   days), decided by the state model's facts (work-cards.ts laneOf). Gone quiet folds open work with no change for
 *   14 days.
 * - Done (`approved`): the approved work, paged as you scroll.
 * - Archived (`archived`): the archived documents (docs/states.md Off the board), paged, as a table with Unarchive.
 * - Projects (`projects`): a table of projects with an Open / Parked / Done and ended switch (work-projects.ts), a
 *   child nested under its parent, and the owner's actions (Park…, Unpark, Stop…, Mark project done…, Reopen…).
 *
 * The heading, the filters and the fold toggles are built once and updated in place, and every redraw keeps focus
 * (work-rows.ts keepFocus), so a live refresh never takes focus away. Each load carries a generation: a response that
 * arrives after a newer load started (another view, another query, a later refresh) is dropped.
 */
import { append, clear, h } from "./dom.js";
import {
  workErrorMessage,
  type ArchivedListView,
  type ArchivedRowView,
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
import {
  boardLanes,
  readOrder,
  recentlyDone,
  renderBoard,
  renderCards,
  laneRowGroups,
  renderRowTable,
  renderWaitingList,
  ROW_COLUMNS,
  waitingGroups,
  renderWaitingBoard,
  writeOrder,
  type CardContext,
  type WaitingOrder,
} from "./work-cards.js";
import {
  inFilter,
  renderProjectCards,
  renderProjectSwitch,
  renderProjectTable,
  type ProjectFilter,
} from "./work-projects.js";
import { readLayout, renderLayoutSwitch, writeLayout, type LayoutView, type WorkLayout } from "./work-layout.js";
import { NAV } from "./work-sidebar.js";
import { ARCHIVED_WORD, renderArchivedTable } from "./work-archived.js";
import { indexHref, NO_QUERY, pageKey, type PageState, type SavedView } from "./work-view-state.js";
import { peekTarget, renderPeek, type PeekDetails } from "./work-peek.js";
import { focusByKey, keepFocus, settleStatuses, startRefresh, type RowStatus, type WorkNav } from "./work-rows.js";

export const isTab = (v: string | null): v is Tab => NAV.some((t) => t.id === v);

export { indexHref, NO_QUERY };

interface Paged<T> {
  rows: T[];
  next: string | null;
}

const EMPTY: Record<Tab, string> = {
  waiting: "Nothing is waiting for you.",
  active: "No active work in the last 14 days.",
  projects: "No open projects.",
  approved: "Nothing done yet.",
  archived: "Nothing is archived.",
};

const PROJECTS_EMPTY: Record<ProjectFilter, string> = {
  open: "No open projects.",
  parked: "No parked projects.",
  done: "No finished projects yet.",
};

const TITLE: Record<Tab, string> = {
  waiting: "Waiting for me",
  active: "Active",
  approved: "Done",
  projects: "Projects",
  archived: ARCHIVED_WORD,
};

const sameQuery = (a: WorkQuery, b: WorkQuery) => a.q === b.q && a.agent === b.agent && a.repo === b.repo;
const narrowed = (q: WorkQuery) => !!(q.q || q.agent || q.repo);

type MoreKind = "approved" | "projects" | "done" | "archived";

/** How often a live refresh may refetch the Projects count on another view. */
const PROJECT_COUNT_MS = 30_000;
/** The board's Done lane reads at most this many Approved pages to cover its 14 days. */
const DONE_LANE_PAGES = 4;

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
type ArchivedResult = { list: ArchivedListView } | { redirect: string } | { error: string };

/** A fold (Gone quiet, Done): its toggle stays in place; only its body is redrawn. */
interface Fold {
  el: HTMLElement;
  toggle: HTMLButtonElement;
  count: HTMLElement;
  note: HTMLElement;
  body: HTMLElement;
  open: boolean;
}

/** What the index tells the page around it each time it loads: the counts and Recently opened (for the sidebar). */
export interface IndexSide {
  counts?: WorkCounts;
  recent?: RecentView[];
}

/** The index: owns its state (view, narrowing, lists, what is open) and redraws from it. */
export class WorkIndex {
  readonly el = h("section", { class: "work-index" });
  private tab: Tab = "active";
  private query: WorkQuery = NO_QUERY;
  private counts: WorkCounts | null = null;
  private filters: WorkFilters = { agents: [], repositories: [] };
  private waitingList: WorkListView | null = null;
  private activeList: WorkListView | null = null;
  /** The board's Done lane: approved rows of the last 14 days. */
  private doneRecent: WorkRowView[] | null = null;
  private approved: Paged<WorkRowView> | null = null;
  private archived: Paged<ArchivedRowView> | null = null;
  private projects: Paged<ProjectRowView> | null = null;
  private done: Paged<ProjectRowView> | null = null;
  private order: WaitingOrder;
  /** Bumped by every load: a response from an older generation is dropped. */
  private gen = 0;
  private moreLoading = false;
  private error: string | null = null;
  /** Rows' status lines, kept across refetches (work-rows.ts RowStatus). */
  private readonly rowStatus = new Map<string, RowStatus>();
  private observer: IntersectionObserver | null = null;

  private readonly title = h("h1", { class: "view-title", attrs: { id: "view-title" } });
  private readonly summary = h("span", { class: "view-summary muted" });
  private readonly orderSelect: HTMLSelectElement;
  private readonly orderField: HTMLElement;
  private readonly agentSelect: HTMLSelectElement;
  private readonly repoSelect: HTMLSelectElement;
  private readonly filterBar: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly errorHost = h("div");
  private readonly content = h("div", { class: "panel-content" });
  private readonly quiet: Fold;
  /** The Projects switch: open, parked, or done and ended (remembered per page as its `done` fold). */
  private projectFilter: ProjectFilter = "open";
  private readonly switchHost = h("div", { class: "p-switch-host", hidden: true });
  /** Cards or List, per view, remembered in this browser (work-layout.ts). */
  private readonly layouts = new Map<LayoutView, WorkLayout>(
    (["waiting", "active", "approved", "projects"] as const).map((v) => [v, readLayout(v)]),
  );
  private readonly layoutHost = h("div", { class: "layout-host" });
  /** The row the peek shows (work-peek.ts), or null while it is closed. */
  private peekId: string | null = null;
  /**
   * The open peek's details (/web/api/work/peek) for its row as it was (`key`: its last change and documents); a
   * changed row fetches again, showing the details it had meanwhile.
   */
  private peekDetails: { rowId: string; key: string; details: PeekDetails; loading: string | null } | null = null;
  private readonly main: HTMLElement;
  private readonly peekHost = h("div", { class: "peek-host", hidden: true });

  constructor(
    private readonly api: WorkApi,
    private readonly nav: WorkNav,
    /** Told the Waiting for me count each time counts load (the page's icon carries a dot while it is above 0). */
    private readonly onWaiting: (waiting: number) => void = () => undefined,
    /** A page's remembered folds and scroll (work-view-state.ts readPage), or null. */
    private readonly readPage: (key: string) => PageState | null = () => null,
    /** The counts and Recently opened, for the sidebar, each time they load. */
    private readonly onSide: (side: IndexSide) => void = () => undefined,
    /** Where the Waiting for me order is remembered (localStorage: per browser). */
    private readonly orderStorage: () => Storage = () => localStorage,
  ) {
    this.order = readOrder(this.orderStorage);
    this.orderSelect = h(
      "select",
      {
        attrs: { id: "waiting-order" },
        onChange: () => {
          this.order = this.orderSelect.value === "newest" ? "newest" : "oldest";
          writeOrder(this.order, this.orderStorage);
          this.redraw();
        },
      },
      h("option", { attrs: { value: "oldest" } }, "Oldest wait first"),
      h("option", { attrs: { value: "newest" } }, "Newest first"),
    );
    this.orderSelect.value = this.order;
    this.orderField = h(
      "label",
      { class: "work-filter wl-order" },
      h("span", { class: "muted" }, "Order"),
      this.orderSelect,
    );
    const select = (label: string, id: string, onPick: (v: string) => void) => {
      const el: HTMLSelectElement = h("select", { attrs: { id }, onChange: () => onPick(el.value) });
      return { el, field: h("label", { class: "work-filter" }, h("span", { class: "muted" }, label), el) };
    };
    const agent = select("Agent", "filter-agent", (v) => this.nav.go(indexHref(this.tab, { ...this.query, agent: v })));
    const repo = select("Repository", "filter-repo", (v) =>
      this.nav.go(indexHref(this.tab, { ...this.query, repo: v })),
    );
    this.agentSelect = agent.el;
    this.repoSelect = repo.el;
    this.filterBar = h("div", { class: "work-filters" }, agent.field, repo.field);

    this.quiet = this.fold("quiet", "Gone quiet", "Open work with no change for 14 days or more.", () => this.redraw());
    this.main = h("div", { class: "work-view" }, this.errorHost, this.content, this.quiet.el);
    this.panel = h(
      "div",
      { class: "work-panel", role: "region", aria: { labelledby: "view-title" } },
      this.main,
      this.peekHost,
    );
    // The peek: a click on a card's body, or Enter or Space on the focused card, opens it; Escape closes it.
    this.main.addEventListener("click", (e) => {
      const card = peekTarget(e.target);
      if (!card?.dataset.rowId || window.getSelection()?.toString()) return;
      this.openPeek(card.dataset.rowId);
    });
    // On the focused card itself: Space peeks, Enter opens its page (its title link).
    this.main.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const card = e.target instanceof HTMLElement && e.target.dataset.rowId ? e.target : null;
      if (!card?.dataset.rowId) return;
      e.preventDefault();
      if (e.key === " ") this.openPeek(card.dataset.rowId);
      else card.querySelector<HTMLAnchorElement>("a.card-link")?.click();
    });
    // Escape a menu or dialog already handled is theirs; Escape in a field (search, filter) is the field's own.
    this.el.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || this.peekId === null || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest("input, select, textarea, [contenteditable='true']")) return;
      e.preventDefault();
      this.closePeek();
    });
    append(
      this.el,
      h(
        "div",
        { class: "view-head" },
        h("div", { class: "view-heading" }, this.title, this.summary),
        h("div", { class: "view-tools" }, this.switchHost, this.layoutHost, this.orderField, this.filterBar),
      ),
      this.panel,
    );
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

  /** The server's first frame (Waiting for me or Active, and Recently opened). */
  seed(initial: {
    tab: "waiting" | "active";
    work: WorkListView | { redirect: string };
    recent: { rows: RecentView[] };
  }): void {
    this.onSide({ recent: initial.recent.rows });
    if ("rows" in initial.work) {
      if (initial.tab === "waiting") this.waitingList = initial.work;
      else this.activeList = initial.work;
      this.setCounts(initial.work.counts);
      this.filters = initial.work.filters;
    }
  }

  /** Shows the view and narrowing the address asks for; `tab` null means the default (Waiting for me when it has rows). */
  async show(tab: Tab | null, query: WorkQuery): Promise<void> {
    if (!sameQuery(query, this.query)) {
      this.query = query;
      this.gen++; // a load for the old query must not land
      this.peekId = null;
      this.waitingList = null;
      this.activeList = null;
      this.doneRecent = null;
      this.approved = null;
      this.archived = null;
    }
    if (tab === null) {
      if (!this.counts) {
        const gen = ++this.gen;
        const res = await this.fetchList("waiting");
        if (gen !== this.gen) return;
        const waiting = this.applyList(res);
        if (!waiting) return;
        this.waitingList = waiting;
      }
      tab = (this.counts?.waiting ?? 0) > 0 ? "waiting" : "active";
    }
    const switched = tab !== this.tab;
    // Another view or narrowing closes the peek.
    if (switched) this.peekId = null;
    this.tab = tab;
    // Every arrival at a view puts back that view's own folds.
    this.applyPage();
    // A view never seen shows Loading…; a view seen before shows what it had while it refetches (another view's data
    // is not kept live: only the visible view follows live changes).
    if (!this.hasData(tab) || switched) {
      this.redraw();
      await this.load();
      // A refresh that started meanwhile (a live change) overtook this load: wait for it, so the view is drawn with
      // its data before the page puts the scroll back.
      await this.settled();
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
    if (tab === "archived") return this.archived !== null;
    if (tab === "waiting") return this.waitingList !== null && this.activeList !== null;
    return this.waitingList !== null && this.activeList !== null && this.doneRecent !== null;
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

  /** One Archived page, with no side effects (as fetchList). */
  private async fetchArchived(cursor?: string): Promise<ArchivedResult> {
    try {
      const r = await this.api.archived({ ...this.query, ...(cursor ? { cursor } : {}) });
      return "redirect" in r ? { redirect: r.redirect } : { list: r };
    } catch (err) {
      return { error: workErrorMessage(err) };
    }
  }

  /** The board's Done lane: Approved pages, newest first, until one reaches past 14 days (at most a few pages). */
  private async fetchRecentDone(): Promise<ListResult | { rows: WorkRowView[] }> {
    const rows: WorkRowView[] = [];
    let cursor: string | undefined;
    const now = this.nav.now();
    for (let i = 0; i < DONE_LANE_PAGES; i++) {
      const res = await this.fetchList("approved", cursor);
      if (!("list" in res)) return res;
      const fresh = res.list.rows.filter((r) => recentlyDone(r, now));
      rows.push(...fresh);
      if (!res.list.next || fresh.length < res.list.rows.length) break;
      cursor = res.list.next;
    }
    return { rows };
  }

  /** A current result's effects: counts, filter choices and the error line; a bare-key search opens its issue. */
  private applyList<L extends WorkListView | ArchivedListView>(
    res: { list: L } | { redirect: string } | { error: string },
  ): L | null {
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
   * brought is kept, so the sidebar shows a count only once it has one.
   */
  private setCounts(counts: WorkCounts, projects?: number): void {
    this.counts = { ...counts, projects: projects ?? counts.projects ?? this.counts?.projects ?? null };
    this.onWaiting(this.counts.waiting);
    this.onSide({ counts: this.counts });
  }

  /**
   * The Projects count on a view other than Projects: its own light request (the list never computes it), at most
   * once per 30 s however many live changes arrive. A failure leaves the badge as it was.
   */
  private readonly refreshProjectCount = throttle(() => {
    Promise.resolve()
      .then(() => this.api.projectCount())
      .then(
        (r) => {
          if (this.tab === "projects" || !this.counts) return;
          this.counts = { ...this.counts, projects: r.projects };
          this.onSide({ counts: this.counts });
        },
        () => undefined,
      );
  }, PROJECT_COUNT_MS);

  /** The saved view (work-view-state.ts): the view and its narrowing. */
  snapshot(): SavedView {
    return { tab: this.tab, query: this.query };
  }

  /** The page key of the visible view (`index:<tab>`), for its folds and scroll. */
  get pageKey(): string {
    return pageKey({ kind: "index", tab: this.tab });
  }

  /** The visible view's folds; the page adds the scroll. Cards do not open in place, so no rows are open. */
  pageState(): Omit<PageState, "scrollY"> {
    return { expanded: [], folds: { quiet: this.quiet.open, done: this.projectFilter === "done" } };
  }

  /** Arriving at a view: its own remembered folds (closed when it has none). */
  private applyPage(): void {
    const page = this.readPage(this.pageKey);
    this.quiet.open = page?.folds.quiet ?? false;
    if (this.tab === "projects") this.projectFilter = page?.folds.done ? "done" : "open";
  }

  /** The Waiting for me count last loaded, or null before any. */
  get waiting(): number | null {
    return this.counts?.waiting ?? null;
  }

  /** The load started last. */
  private latest: Promise<boolean> = Promise.resolve(true);

  /** Waits until the load started last has landed (loads started while waiting included). */
  private async settled(): Promise<void> {
    let p: Promise<boolean>;
    do {
      p = this.latest;
      await p;
    } while (p !== this.latest);
  }

  /** Loads the visible view; false when a newer load started meanwhile (its result is dropped). */
  private load(): Promise<boolean> {
    const p = this.loadNow();
    this.latest = p;
    return p;
  }

  private async loadNow(): Promise<boolean> {
    const gen = ++this.gen;
    const started = startRefresh();
    const current = () => gen === this.gen;
    const tab = this.tab;
    const recent = this.api.recent().catch(() => null);
    if (tab === "waiting" || tab === "active") {
      const [w, a, d] = await Promise.all([
        this.fetchList("waiting"),
        this.fetchList("active"),
        tab === "active" ? this.fetchRecentDone() : Promise.resolve(null),
      ]);
      if (!current()) return false;
      const rw = this.applyList(w);
      const ra = rw ? this.applyList(a) : null;
      let rd: WorkRowView[] | null = null;
      if (ra && d) {
        if ("rows" in d) rd = d.rows;
        else this.applyList(d);
      }
      if (rw && ra && (tab === "waiting" || rd)) {
        this.waitingList = rw;
        this.activeList = ra;
        if (rd) this.doneRecent = rd;
        settleStatuses(this.rowStatus, [...rw.rows, ...ra.rows, ...(ra.quiet ?? []), ...(rd ?? [])], started);
      }
    } else if (tab === "archived") {
      // As Approved: keep as many rows as were loaded.
      const want = this.archived?.rows.length ?? 0;
      const rows: ArchivedRowView[] = [];
      let next: string | null = null;
      let failed = false;
      do {
        const res = await this.fetchArchived(next ?? undefined);
        if (!current()) return false;
        const r = this.applyList(res);
        if (!r) {
          failed = true;
          break;
        }
        rows.push(...r.rows);
        next = r.next;
      } while (next && rows.length < want);
      if (!failed) this.archived = { rows, next };
    } else if (tab === "approved") {
      // Keep as many rows as were loaded (a live refresh must not drop the pages scrolled to).
      const want = this.approved?.rows.length ?? 0;
      const rows: WorkRowView[] = [];
      let next: string | null = null;
      let failed = false;
      do {
        const res = await this.fetchList("approved", next ?? undefined);
        if (!current()) return false;
        const r = this.applyList(res);
        if (!r) {
          failed = true;
          break;
        }
        rows.push(...r.rows);
        next = r.next;
      } while (next && rows.length < want);
      if (!failed) {
        this.approved = { rows, next };
        settleStatuses(this.rowStatus, rows, started);
      }
    } else {
      const counts = this.api.list("active", {}).catch(() => null);
      let openCount: number | undefined;
      try {
        const open = await this.api.projects(false);
        const done = this.projectFilter === "done" ? await this.api.projects(true) : this.done;
        if (!current()) return false;
        this.projects = { rows: open.rows, next: open.next };
        this.done = done;
        openCount = open.openCount;
        this.error = null;
      } catch (err) {
        if (!current()) return false;
        this.error = workErrorMessage(err);
      }
      const c = await counts;
      if (!current()) return false;
      if (c && "counts" in c) this.setCounts(c.counts, openCount);
      else if (openCount !== undefined && this.counts) {
        this.counts = { ...this.counts, projects: openCount };
        this.onSide({ counts: this.counts });
      }
    }
    const r = await recent;
    if (!current()) return false;
    if (r) this.onSide({ recent: r.rows });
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
    const cursor = (
      kind === "approved"
        ? this.approved
        : kind === "archived"
          ? this.archived
          : kind === "projects"
            ? this.projects
            : this.done
    )?.next;
    if (!cursor) return;
    const gen = this.gen;
    this.moreLoading = true;
    try {
      if (kind === "approved") {
        const res = await this.fetchList("approved", cursor);
        const r = gen === this.gen ? this.applyList(res) : null;
        if (r) this.approved = { rows: [...(this.approved?.rows ?? []), ...r.rows], next: r.next };
      } else if (kind === "archived") {
        const res = await this.fetchArchived(cursor);
        const r = gen === this.gen ? this.applyList(res) : null;
        if (r) this.archived = { rows: [...(this.archived?.rows ?? []), ...r.rows], next: r.next };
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

  private cardContext(): CardContext {
    return { api: this.api, nav: this.nav, status: this.rowStatus };
  }

  // ---- drawing ----

  /** Redraws everything from state, keeping focus where it was. */
  private redraw(): void {
    keepFocus(this.el, () => {
      this.drawHead();
      this.drawFilters();
      this.drawPanel();
      this.drawPeek();
    });
  }

  /** Opens the peek on a row shown in the view (or switches it there), with focus on its heading. */
  private openPeek(rowId: string): void {
    this.peekId = rowId;
    this.redraw();
    this.peekHost.querySelector<HTMLElement>(".peek-title")?.focus();
  }

  /** Closes the peek and puts focus back on its card. */
  private closePeek(): void {
    const id = this.peekId;
    if (id === null) return;
    this.peekId = null;
    this.redraw();
    focusByKey(`row:${id}:card`);
  }

  /** The row with this id as the visible view has it (the newest list first for its view). */
  // The Projects tab has no peek: its rows are projects (not WorkRowViews) and carry no data-row-id cards, so a
  // switch to it closes the peek and nothing here looks there.
  private rowById(id: string): WorkRowView | null {
    const lists: (readonly WorkRowView[] | undefined)[] =
      this.tab === "approved"
        ? [this.approved?.rows]
        : [this.waitingList?.rows, this.activeList?.rows, this.activeList?.quiet, this.doneRecent ?? undefined];
    for (const rows of lists) {
      const r = rows?.find((x) => x.id === id);
      if (r) return r;
    }
    return null;
  }

  /**
   * The peek beside the view: its row's card is marked selected. It closes when its row is no longer shown (a live
   * refresh moved it off this view).
   */
  private drawPeek(): void {
    const cards = [...this.main.querySelectorAll<HTMLElement>("[data-row-id]")];
    const shown = this.peekId !== null && cards.some((c) => c.dataset.rowId === this.peekId);
    const row = shown && this.peekId !== null ? this.rowById(this.peekId) : null;
    if (!row) this.peekId = null;
    for (const c of cards) {
      const on = row !== null && c.dataset.rowId === row.id;
      c.classList.toggle("is-selected", on);
      if (on) c.setAttribute("aria-current", "true");
      else c.removeAttribute("aria-current");
    }
    clear(this.peekHost);
    this.peekHost.hidden = row === null;
    this.panel.classList.toggle("peek-open", row !== null);
    if (!row) {
      this.peekDetails = null;
      return;
    }
    append(
      this.peekHost,
      renderPeek(row, this.cardContext(), { onClose: () => this.closePeek(), details: this.detailsFor(row) }),
    );
  }

  /** The peek's details for `row`: fetched once per change of the row; what it had shows while a fetch runs. */
  private detailsFor(row: WorkRowView): PeekDetails {
    const key = `${row.updatedAt}|${row.documents.map((d) => d.id).join(",")}`;
    let d = this.peekDetails;
    if (d?.rowId !== row.id) d = this.peekDetails = { rowId: row.id, key: "", details: "loading", loading: null };
    if (d.key !== key && d.loading !== key) {
      d.loading = key;
      const ids = row.documents.map((x) => x.id);
      const land = (details: PeekDetails) => {
        const now = this.peekDetails;
        if (now?.rowId !== row.id || now.loading !== key) return;
        this.peekDetails = { rowId: row.id, key, details, loading: null };
        this.redraw();
      };
      if (ids.length === 0) queueMicrotask(() => land([]));
      else
        Promise.resolve()
          .then(() => this.api.peek(ids))
          .then(
            (r) => land(r.documents),
            () => land("error"),
          );
    }
    return d.details;
  }

  private drawHead(): void {
    this.title.textContent = TITLE[this.tab];
    this.summary.textContent = this.summaryText();
    this.orderField.hidden = this.tab !== "waiting";
    if (this.orderSelect.value !== this.order) this.orderSelect.value = this.order;
  }

  /** "· 3 need you", "· 12 open": the view's count beside its heading (none while it loads). */
  private summaryText(): string {
    const c = this.counts;
    if (!c || !this.hasData(this.tab)) return "";
    if (this.tab === "waiting") return `· ${c.waiting} need${c.waiting === 1 ? "s" : ""} you`;
    if (this.tab === "active") return `· ${c.waiting + c.active} open`;
    if (this.tab === "approved") return `· ${c.approved}`;
    if (this.tab === "archived") return `· ${c.archived}`;
    return c.projects === null ? "" : `· ${c.projects} open`;
  }

  /** The options (from the viewer's readable rows) and the address's choice; a choice no longer offered is kept. */
  private drawFilters(): void {
    this.filterBar.hidden = this.tab === "projects";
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
    const ctx = this.cardContext();
    const quietRows = tab === "active" && loaded ? (this.activeList?.quiet ?? []) : [];
    this.drawFold(this.quiet, quietRows.length > 0, quietRows.length, (body) =>
      append(body, renderCards(quietRows, ctx)),
    );
    this.drawSwitch(tab === "projects");
    // Archived is one table: no Cards or List.
    if (tab === "archived") clear(this.layoutHost);
    else this.drawLayoutSwitch(tab);
    const layout = tab === "archived" ? "list" : this.layoutOf(tab);
    if (!loaded) {
      append(this.content, h("p", { class: "muted loading" }, "Loading…"));
      return;
    }
    if (narrowed(this.query) && tab !== "projects")
      append(this.content, h("p", { class: "muted w-query" }, this.queryText()));
    if (tab === "waiting") {
      const waiting = this.waitingList as WorkListView;
      const active = this.activeList as WorkListView;
      const groups = waitingGroups(waiting.rows, [...active.rows, ...(active.quiet ?? [])], this.order);
      if (groups.every((g) => g.rows.length === 0))
        append(this.content, h("p", { class: "empty muted" }, EMPTY.waiting));
      else append(this.content, layout === "cards" ? renderWaitingBoard(groups, ctx) : renderWaitingList(groups, ctx));
      return;
    }
    if (tab === "active") {
      const waiting = this.waitingList as WorkListView;
      const active = this.activeList as WorkListView;
      const lanes = boardLanes(waiting.rows, active.rows, this.doneRecent ?? [], this.nav.now());
      append(
        this.content,
        layout === "cards"
          ? renderBoard(lanes, ctx)
          : renderRowTable(laneRowGroups(lanes), ctx, { caption: "Active", columns: ROW_COLUMNS }),
      );
      return;
    }
    if (tab === "archived") {
      const paged = this.archived as Paged<ArchivedRowView>;
      append(
        this.content,
        !paged.rows.length
          ? h("p", { class: "empty muted" }, EMPTY.archived)
          : renderArchivedTable(paged.rows, { api: this.api, nav: this.nav }),
      );
      if (paged.next) append(this.content, this.sentinel("archived"));
      return;
    }
    if (tab === "approved") {
      const paged = this.approved as Paged<WorkRowView>;
      append(
        this.content,
        !paged.rows.length
          ? h("p", { class: "empty muted" }, EMPTY.approved)
          : layout === "cards"
            ? renderCards(paged.rows, ctx, "done")
            : renderRowTable([{ id: "done", name: null, note: null, rows: paged.rows, lane: "done" }], ctx, {
                caption: "Done",
                columns: ROW_COLUMNS,
              }),
      );
      if (paged.next) append(this.content, this.sentinel("approved"));
      return;
    }
    const filter = this.projectFilter;
    const paged = filter === "done" ? this.done : (this.projects as Paged<ProjectRowView>);
    if (!paged) {
      append(this.content, h("p", { class: "muted loading" }, "Loading…"));
      return;
    }
    const rows = paged.rows.filter((p) => inFilter(p, filter));
    const pctx = {
      api: this.api,
      nav: this.nav,
      done: () => this.nav.refresh(),
      onError: (words: string) => {
        this.error = words;
        this.redraw();
      },
    };
    append(
      this.content,
      !rows.length
        ? h("p", { class: "empty muted" }, PROJECTS_EMPTY[filter])
        : layout === "cards"
          ? renderProjectCards(rows, pctx)
          : renderProjectTable(rows, pctx),
    );
    if (paged.next) append(this.content, this.sentinel(filter === "done" ? "done" : "projects"));
  }

  /** The view's layout (a Map, so a view name from the address never names an object property). */
  private layoutOf(tab: LayoutView): WorkLayout {
    return this.layouts.get(tab) ?? readLayout(tab);
  }

  /** Cards or List for the view; picking one redraws and is remembered for that view. */
  private drawLayoutSwitch(tab: LayoutView): void {
    clear(this.layoutHost);
    append(
      this.layoutHost,
      renderLayoutSwitch(this.layoutOf(tab), (layout) => {
        this.layouts.set(tab, layout);
        writeLayout(tab, layout);
        this.redraw();
      }),
    );
  }

  /** The Projects switch, on the Projects view only. */
  private drawSwitch(visible: boolean): void {
    this.switchHost.hidden = !visible;
    clear(this.switchHost);
    if (!visible) return;
    append(
      this.switchHost,
      renderProjectSwitch(this.projectFilter, (f) => {
        this.projectFilter = f;
        if (f === "done" && !this.done) void this.loadDone();
        this.redraw();
      }),
    );
  }

  /** "Matching “x” · agent pm-stories · acme/web": the narrowing in words. */
  private queryText(): string {
    const parts: string[] = [];
    if (this.query.q) parts.push(`Matching “${this.query.q}”`);
    if (this.query.agent)
      parts.push(`agent ${this.filters.agents.find((a) => a.id === this.query.agent)?.name ?? this.query.agent}`);
    if (this.query.repo) parts.push(`repository ${this.query.repo}`);
    return parts.join(" · ");
  }
}
