/**
 * The project view: `/d/?issue=jira:PROJ-123`, `/d/?work=<setId>` or `/d/?project=<id>`. A project is stored: it
 * starts when work is handed to a router. The view shows the issue key and title (or the project's name), a line
 * with the project's state, owner and router, the owner's actions on the project (work-projects.ts), a "Needs you"
 * box when one of its sets waits on the viewer, a card per stored stage (Active on every open one; a click opens that
 * stage's details under the cards and puts `#stage-<setId>` in the address), every stage's set in stage order, its
 * child projects, and, for an issue, the loose sets on that issue that are in no project. The issue's tracker page is
 * linked ("Open in Jira ↗") only when its URL is http(s).
 *
 * Loads carry a generation (a response for an older load is dropped), and redraws keep focus (work-rows.ts).
 */
import { append, clear, h } from "./dom.js";
import { icon } from "./icons.js";
import { stateChip, timeEl } from "./ui-parts.js";
import {
  ApiError,
  workErrorMessage,
  type BlockView,
  type StageBoxView,
  type PinnedView,
  type ProjectDetailView,
  type ProjectPageView,
  type ProjectRef,
  type StageView,
  type WorkApi,
  type WorkingView,
  type WorkRowView,
} from "./work-api.js";
import {
  keepFocus,
  navClick,
  renderRows,
  settleStatuses,
  startRefresh,
  trackerLink,
  trackerName,
  type RowStatus,
  type WorkNav,
} from "./work-rows.js";
import { leadAction, titleLink } from "./work-cards.js";
import { projectHeadActions } from "./work-projects.js";
import { historyState, renderHistory, type HistoryState } from "./work-history.js";
import { holderText, markSymbol, workingMarker } from "./work-strip.js";
import { keepExisting, pageKey, type PageState } from "./work-view-state.js";

export type { ProjectRef };

/**
 * A stage's live run, for its card: the Work row's marker for the stage's set, when the state model says someone is
 * working (facts.working) and a run is live (the row's mark, which is set only then). A failed run is not live.
 */
export function stageWorking(s: StageView, sets: readonly WorkRowView[]): WorkingView | null {
  if (!s.facts.working || s.chip === null || !s.setId) return null;
  const mark = sets.find((r) => r.id === s.setId)?.working ?? null;
  return mark && mark.status !== "failed" ? mark : null;
}

/** Every row the view shows: the project's sets, then the issue's loose ones. */
const rowsOf = (p: ProjectPageView): WorkRowView[] => [...(p.project?.sets ?? []), ...p.loose];

/** The stage details section's id: a stage click scrolls it into view. */
const DETAILS_ID = "p-stage-details";

/** The stage the address names (`#stage-<setId>`), when it is one of this project's stages with a set. */
function hashStage(p: ProjectDetailView): StageView | null {
  const m = /^#stage-([A-Za-z0-9_-]+)$/.exec(location.hash);
  return m ? (p.strip.stages.find((s) => s.setId === m[1] && s.chip !== null) ?? null) : null;
}

/** The stage whose details show: the one the address names, else the strip's `here` stage (navigation only). */
export function selectedStage(p: ProjectDetailView): StageView | null {
  return hashStage(p) ?? p.strip.stages.find((s) => s.here) ?? null;
}

export class WorkProject {
  readonly el = h("section", { class: "project-view" });
  private ref: ProjectRef | null = null;
  private view: ProjectPageView | null | undefined = undefined;
  private error: string | null = null;
  private showError: string | null = null;
  private showing = false;
  /** A refusal of Unpark (the other actions show theirs in their dialog). */
  private actionError: string | null = null;
  private gen = 0;
  private readonly expanded = new Set<string>();
  /** Each project's History: Show all, older pages and open notes, for this page's session (never saved). */
  private readonly historyStates = new Map<string, HistoryState>();
  /** Rows' status lines (an Approve's error or lost race) and Archive confirms, kept across refetches. */
  private readonly confirming = new Set<string>();
  private readonly rowStatus = new Map<string, RowStatus>();

  constructor(
    private readonly api: WorkApi,
    private readonly nav: WorkNav,
    /** The project's crumb ("PROJ-1 Lead-to-cash") and name, for the top bar and the tab title (null while unknown). */
    private readonly onName: (crumb: string | null, name: string | null) => void,
    /** A page's remembered open rows, folds and scroll (work-view-state.ts readPage), or null. */
    private readonly readPage: (key: string) => PageState | null = () => null,
  ) {}

  /** Drop remembered open rows no longer among the sets, once the view has loaded after an arrival. */
  private pruneExpanded = false;

  /** The page key of the view shown (`issue:<ref>`, `work:<setId>` or `project:<id>`), or null before one is. */
  get pageKey(): string | null {
    return this.ref ? pageKey({ kind: "project", ref: this.ref }) : null;
  }

  /** The view's open rows; the page adds the scroll. */
  pageState(): Omit<PageState, "scrollY"> {
    return { expanded: [...this.expanded], folds: { quiet: false, done: false } };
  }

  seed(ref: ProjectRef, view: ProjectPageView | null): void {
    this.ref = ref;
    this.view = view;
  }

  async show(ref: ProjectRef): Promise<void> {
    const same = this.ref && JSON.stringify(this.ref) === JSON.stringify(ref);
    this.ref = ref;
    // Every arrival puts back this view's own open rows (nothing open when it has none).
    const page = this.readPage(pageKey({ kind: "project", ref }));
    this.expanded.clear();
    for (const id of page?.expanded ?? []) this.expanded.add(id);
    this.pruneExpanded = page !== null;
    if (!same) {
      this.view = undefined;
      this.draw();
      await this.load();
    }
    if (this.pruneExpanded && this.view) {
      this.pruneExpanded = false;
      const keep = keepExisting(
        [...this.expanded],
        rowsOf(this.view).map((r) => r.id),
      );
      this.expanded.clear();
      for (const id of keep) this.expanded.add(id);
    }
    this.draw();
  }

  /** Refetch (a live change, a reconnect, or after an action): the page calls it, coalesced. */
  async refresh(): Promise<void> {
    if (await this.load()) this.draw();
  }

  /** False when a newer load started meanwhile (this one's result is dropped). */
  private async load(): Promise<boolean> {
    if (!this.ref) return false;
    const ref = this.ref;
    const gen = ++this.gen;
    const started = startRefresh();
    try {
      const v = await this.api.project(ref);
      if (gen !== this.gen) return false;
      this.view = v;
      this.error = null;
      settleStatuses(this.rowStatus, rowsOf(v), started);
    } catch (err) {
      if (gen !== this.gen) return false;
      if (err instanceof ApiError && err.code === "work_not_found") {
        this.view = null;
        this.error = null;
      } else this.error = workErrorMessage(err);
    }
    return true;
  }

  private draw(): void {
    keepFocus(this.el, () => this.drawNow());
  }

  private drawNow(): void {
    clear(this.el);
    const v = this.view;
    if (this.error) append(this.el, h("p", { class: "w-error", role: "alert" }, this.error));
    if (this.showError) append(this.el, h("p", { class: "w-error", role: "alert" }, this.showError));
    if (v === undefined) {
      this.onName(null, null);
      append(this.el, h("p", { class: "muted loading" }, "Loading…"));
      return;
    }
    if (v === null) {
      this.onName(null, null);
      append(
        this.el,
        h("h1", {}, "Project not found"),
        h("p", {}, "That project isn't there any more, or you can't see it."),
        h("p", {}, h("a", { attrs: { href: "/d/" }, onClick: navClick(this.nav, "/d/") }, "Back to Work")),
      );
      return;
    }
    const p = v.project;
    const issue = v.issue;
    const name = p?.name ?? issue?.title ?? issue?.key ?? v.loose[0]?.title ?? "Work";
    this.onName(issue ? `${issue.key} ${name}` : name, name);
    const pinnedIds = new Set((p?.pinned ?? []).map((x) => x.documentId));
    const canPin = new Set(p?.canPin ?? []);
    const togglePin = (documentId: string, pin: boolean) => {
      if (!p) return;
      this.api.pin(p.id, documentId, pin).then(
        () => {
          this.actionError = null;
          this.nav.refresh();
        },
        (err: unknown) => {
          this.actionError = workErrorMessage(err);
          this.draw();
        },
      );
    };
    const ctx = {
      api: this.api,
      nav: this.nav,
      expanded: this.expanded,
      confirming: this.confirming,
      status: this.rowStatus,
      anchors: true,
      ...(p ? { pin: { pinned: pinnedIds, canPin, toggle: togglePin } } : {}),
    };
    append(
      this.el,
      h("h1", { class: "p-title" }, issue ? h("span", { class: "w-issue-key" }, issue.key) : null, h("span", {}, name)),
      issue
        ? h(
            "p",
            { class: "p-tracker muted" },
            trackerName(issue.provider),
            trackerLink(issue) ? " · " : null,
            trackerLink(issue),
          )
        : null,
      issue && v.block ? this.blockLine(v.block) : null,
    );
    if (p) {
      // The "With … · working" line moves into the working stage's card; it stays here when no card can show it.
      const live = p.strip.stages.some((s) => stageWorking(s, p.sets) !== null);
      const holder = live ? "" : holderText(p.holder, p.working);
      append(
        this.el,
        h(
          "p",
          { class: "p-line muted" },
          h("span", { class: `p-state p-state-${p.state}` }, p.line),
          ` · owned by ${p.owner.name}`,
          p.router ? ` · ${p.router}` : null,
        ),
        projectHeadActions(
          this.api,
          p,
          () => {
            this.actionError = null;
            this.nav.refresh();
          },
          (words) => {
            this.actionError = words;
            this.draw();
          },
        ),
        this.actionError ? h("p", { class: "w-error", role: "alert" }, this.actionError) : null,
        this.needsYou(p),
        h(
          "div",
          { class: "p-strip" },
          h("h2", { class: "visually-hidden" }, "Stages"),
          this.stageCards(p),
          holder ? h("p", { class: "muted p-waiting" }, `With ${holder}`) : null,
        ),
        this.columns(p, canPin, togglePin),
        h("h2", {}, "Work"),
        p.sets.length ? renderRows(p.sets, ctx) : h("p", { class: "muted empty" }, "No work you can open here yet."),
      );
    } else {
      append(this.el, h("p", { class: "muted p-none" }, "Not in a project: no router has taken this work yet."));
    }
    if (v.loose.length > 0) append(this.el, h("h2", {}, p ? "Also on this issue" : "Work"), renderRows(v.loose, ctx));
  }

  /**
   * Under the stage cards, as the design lays it out: Current stage and History on the left, Pinned and Child projects
   * on the right. A column with nothing in it is left out; with neither, nothing is drawn.
   */
  private columns(
    p: ProjectDetailView,
    canPin: ReadonlySet<string>,
    toggle: (documentId: string, pin: boolean) => void,
  ): HTMLElement | null {
    const left = [this.stageDetails(p), p.history?.length ? this.history(p) : null];
    const right = [
      p.pinned && p.pinned.length ? this.pinnedSection(p.pinned, canPin, toggle) : null,
      p.children.length > 0 ? this.childProjects(p) : null,
    ];
    if (![...left, ...right].some(Boolean)) return null;
    return h(
      "div",
      { class: "p-cols" },
      h("div", { class: "p-col" }, ...left),
      right.some(Boolean) ? h("div", { class: "p-col" }, ...right) : null,
    );
  }

  /**
   * The stage details: the selected stage's documents you can read, who wrote that version and when, and each
   * reviewer's chip. Null when no stage is selected and the `here` stage has none you can read.
   */
  private stageDetails(p: ProjectDetailView): HTMLElement | null {
    const selected = selectedStage(p);
    const box = selected?.setId ? (p.stageBoxes ?? []).find((b) => b.setId === selected.setId) : undefined;
    if (!selected?.setId || (!box && !hashStage(p))) return null;
    const label = box?.label ?? selected.label ?? "Stage";
    return h(
      "section",
      { class: "p-current", aria: { labelledby: "p-current-h" }, attrs: { id: DETAILS_ID } },
      h("h2", { attrs: { id: "p-current-h" } }, `Stage · ${label}`),
      ...(box ? this.stageDocuments(box) : [h("p", { class: "muted" }, "Nothing in this stage you can open yet.")]),
    );
  }

  private stageDocuments(c: StageBoxView): HTMLElement[] {
    return c.documents.map((d) =>
      h(
        "div",
        { class: "p-box p-current-doc" },
        h(
          "div",
          { class: "p-current-head" },
          h(
            "a",
            { class: "p-current-title", attrs: { href: d.pagePath }, data: { focusKey: `current:${d.id}` } },
            `${d.title} v${d.version}`,
          ),
          h("span", { class: "muted" }, `by ${d.by} · `, timeEl(d.at)),
        ),
        d.reviewers.length
          ? h(
              "ul",
              { class: "p-current-reviewers" },
              ...d.reviewers.map((r) =>
                h("li", {}, h("span", {}, r.you ? `${r.name} (you)` : r.name), h("span", { class: "muted" }, r.chip)),
              ),
            )
          : null,
      ),
    );
  }

  /** History (work-history.ts): collapsed to the newest few, its open state and older pages kept for this session. */
  private history(p: ProjectDetailView): HTMLElement {
    let state = this.historyStates.get(p.id);
    if (!state) this.historyStates.set(p.id, (state = historyState()));
    return renderHistory({
      projectId: p.id,
      entries: p.history ?? [],
      count: p.historyCount ?? p.history?.length ?? 0,
      more: p.historyMore ?? false,
      state,
      load: (id, before) => this.api.projectHistory(id, before),
      redraw: () => this.draw(),
    });
  }

  /** Child projects: the count, a hint while waiting, and one row each. */
  private childProjects(p: ProjectDetailView): HTMLElement {
    return h(
      "section",
      { class: "p-children" },
      h("h2", {}, "Child projects"),
      p.childProjects ? h("p", { class: "muted p-children-count" }, p.childProjects.line) : null,
      p.childProjects?.hint ? h("p", { class: "p-children-hint" }, p.childProjects.hint) : null,
      h(
        "ul",
        { class: "rows children" },
        ...p.children.map((c) =>
          h(
            "li",
            { class: "c-row" },
            h(
              "div",
              { class: "w-head" },
              h(
                "a",
                {
                  class: "c-link",
                  attrs: { href: c.href },
                  data: { focusKey: `child:${c.id}` },
                  onClick: navClick(this.nav, c.href),
                },
                h("span", { class: "c-title" }, c.name),
              ),
              h("span", { class: `c-state p-state-${c.state}` }, c.line),
            ),
          ),
        ),
      ),
    );
  }

  /** Pinned: the project's pinned documents in pin order, each with its state, who pinned it and why, and Unpin. */
  private pinnedSection(
    pins: readonly PinnedView[],
    canPin: ReadonlySet<string>,
    toggle: (documentId: string, pin: boolean) => void,
  ): HTMLElement {
    return h(
      "section",
      { class: "p-pinned", aria: { labelledby: "p-pinned-h" } },
      h("h2", { attrs: { id: "p-pinned-h" } }, "Pinned"),
      h(
        "ul",
        { class: "p-pins" },
        ...pins.map((pin) =>
          h(
            "li",
            { class: "p-pin" },
            h(
              "div",
              { class: "p-pin-head" },
              icon(pin.kind === "design" ? "design" : "page"),
              h(
                "a",
                {
                  class: "p-pin-title",
                  attrs: { href: pin.pagePath },
                  data: { focusKey: `pin:${pin.documentId}` },
                },
                pin.title,
              ),
              h("span", { class: "p-pin-state muted" }, pin.words),
              canPin.has(pin.documentId)
                ? h(
                    "button",
                    {
                      type: "button",
                      class: "w-pin with-icon on",
                      aria: { pressed: "true", label: `Unpin ${pin.title}` },
                      data: { focusKey: `pin:${pin.documentId}:unpin` },
                      onClick: () => toggle(pin.documentId, false),
                    },
                    icon("pin"),
                    "Unpin",
                  )
                : null,
            ),
            h("p", { class: "p-pin-meta muted" }, `Pinned by ${pin.pinnedBy}`, pin.note ? ` · ${pin.note}` : null),
          ),
        ),
      ),
    );
  }

  /** "Needs you": the first of the project's sets that waits on the viewer, its sentence, and one filled lead. */
  private needsYou(p: ProjectDetailView): HTMLElement | null {
    const row = p.sets.find((s) => s.state.tab === "waiting");
    if (!row) return null;
    const link = titleLink(row);
    const href = link.getAttribute("href");
    const lead = leadAction(row) ?? (href ? h("a", { class: "pill primary w-lead", attrs: { href } }, "Open") : null);
    // Its own focus keys: the same set's row below keeps its own.
    for (const el of [link, lead]) if (el?.dataset.focusKey) el.dataset.focusKey = `needs:${el.dataset.focusKey}`;
    return h(
      "section",
      { class: "p-needs", aria: { labelledby: "p-needs-h" } },
      h("h2", { class: "p-needs-title", attrs: { id: "p-needs-h" } }, "Needs you"),
      h(
        "div",
        { class: "p-needs-body" },
        h(
          "div",
          { class: "p-needs-words" },
          link,
          h("span", { class: "p-needs-sentence" }, row.state.words.sentence ?? row.state.words.headline),
        ),
        lead,
      ),
    );
  }

  /**
   * A card per stage, in order: its mark, its name (a link that opens its details below), its state chip, the Active
   * pill on an open stage, and the Work row's working marker while a run is live on it. Clicking anywhere on a
   * readable card opens its details; the selected card is marked.
   */
  private stageCards(p: ProjectDetailView): HTMLElement {
    const selected = selectedStage(p);
    return h(
      "ol",
      { class: "p-stages" },
      ...p.strip.stages.map((s) => {
        const isSelected = selected !== null && s === selected;
        const name =
          s.chip === null
            ? h("span", { class: "p-stage-name muted" }, "Another stage")
            : s.href
              ? h(
                  "a",
                  {
                    class: "p-stage-name stage-name",
                    attrs: { href: s.href, ...(isSelected ? { "aria-current": "true" } : {}) },
                    data: { focusKey: `stage:${s.setId ?? s.stageId ?? ""}` },
                    onClick: (e: MouseEvent) => this.stageClick(s.href as string, e),
                  },
                  s.label ?? s.chip,
                )
              : h("span", { class: "p-stage-name" }, s.label ?? s.chip);
        const working = stageWorking(s, p.sets);
        return h(
          "li",
          {
            class:
              `p-stage-card stage-${s.mark}${s.active ? " active" : ""}${isSelected ? " selected" : ""}` +
              (working ? " live" : ""),
            data: { code: s.code },
            // The whole card opens the stage, as its name link does (a click on another link inside keeps its own).
            ...(s.href && s.chip !== null
              ? {
                  onClick: (e: MouseEvent) => {
                    if ((e.target as Element | null)?.closest("a, button")) return;
                    this.stageClick(s.href as string, e);
                  },
                }
              : {}),
          },
          h("div", { class: "p-stage-top" }, markSymbol(s.mark), name),
          s.chip !== null ? stateChip(s.chip, s.code) : null,
          s.active ? h("span", { class: "active-pill" }, s.active) : null,
          working ? workingMarker(working, this.nav.now()) : null,
        );
      }),
    );
  }

  /** The block's status line, with Show on issue when a person turned it off and this viewer may turn it on. */
  private blockLine(block: BlockView): HTMLElement {
    const text = {
      body: "Shown in the issue's description",
      comment: "Kept as a comment on the issue",
      off: "Turned off on the issue",
      pending: "Waiting to be written to the issue",
    }[block.state];
    return h(
      "p",
      { class: "p-block muted", data: { blockState: block.state } },
      h("span", { class: "p-block-state" }, text),
      block.lastError ? h("span", { class: "p-block-error" }, ` · Last error: ${block.lastError}`) : null,
      block.state === "off" && block.canShow
        ? h(
            "button",
            {
              type: "button",
              class: "p-block-show",
              data: { focusKey: "show-on-issue" },
              onClick: () => void this.showOnIssue(block.workItemId),
            },
            "Show on issue",
          )
        : null,
    );
  }

  private async showOnIssue(workItemId: string): Promise<void> {
    if (this.showing) return;
    this.showing = true;
    this.showError = null;
    try {
      await this.api.showOnIssue(workItemId);
      this.nav.refresh();
    } catch (err) {
      this.showError = workErrorMessage(err);
      this.draw();
    } finally {
      this.showing = false;
    }
  }

  /**
   * A stage link on this project's own cards opens that stage's details: the address takes its `#stage-<setId>`, the
   * page redraws with it selected, and the details scroll into view. A link to another page navigates.
   */
  private stageClick(href: string, e: MouseEvent): void {
    const hash = href.indexOf("#");
    const base = hash >= 0 ? href.slice(0, hash) : href;
    if (hash >= 0 && base === `${location.pathname}${location.search}`) {
      e.preventDefault();
      history.replaceState(history.state, "", href);
      this.draw();
      this.scrollToHash();
      return;
    }
    navClick(this.nav, href)(e);
  }

  /**
   * After a navigation, or a stage click: when the address names a stage (`#stage-<setId>`), scrolls its details to
   * the top, else its Work row. True when there was one to scroll to.
   */
  scrollToHash(): boolean {
    if (!location.hash) return false;
    const id = decodeURIComponent(location.hash.slice(1));
    if (!/^stage-[A-Za-z0-9_-]+$/.test(id)) return false;
    const p = this.view?.project;
    const el = (p && hashStage(p) ? document.getElementById(DETAILS_ID) : null) ?? document.getElementById(id);
    if (!el) return false;
    el.scrollIntoView({ block: "start" });
    return true;
  }
}
