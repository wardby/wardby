/**
 * The project view: `/d/?issue=jira:PROJ-123`, `/d/?work=<setId>` or `/d/?project=<id>`. A project is stored: it
 * starts when work is handed to a router. The view shows the issue key and title (or the project's name), the
 * project's state line, its strip (one chip per stored stage, You are here on the current one), every stage's set in
 * stage order (each the target of its stage's `#stage-<id>` link), its child projects, and, for an issue, the loose
 * sets on that issue that are in no project. The issue's tracker page is linked ("Open in Jira ↗") only when its URL
 * is http(s).
 *
 * Loads carry a generation (a response for an older load is dropped), and redraws keep focus (work-rows.ts).
 */
import { append, clear, h } from "./dom.js";
import {
  ApiError,
  workErrorMessage,
  type BlockView,
  type ProjectPageView,
  type ProjectRef,
  type WorkApi,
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
import { holderText, renderStrip } from "./work-strip.js";
import { keepExisting, pageKey, type PageState } from "./work-view-state.js";

export type { ProjectRef };

/** Every row the view shows: the project's sets, then the issue's loose ones. */
const rowsOf = (p: ProjectPageView): WorkRowView[] => [...(p.project?.sets ?? []), ...p.loose];

export class WorkProject {
  readonly el = h("section", { class: "project-view" });
  private ref: ProjectRef | null = null;
  private view: ProjectPageView | null | undefined = undefined;
  private error: string | null = null;
  private showError: string | null = null;
  private showing = false;
  private gen = 0;
  private readonly expanded = new Set<string>();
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
    const ctx = {
      api: this.api,
      nav: this.nav,
      expanded: this.expanded,
      confirming: this.confirming,
      status: this.rowStatus,
      anchors: true,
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
      const holder = holderText(p.holder, p.working);
      append(
        this.el,
        h(
          "div",
          { class: "p-strip" },
          h("p", { class: `p-state p-state-${p.state}` }, p.line),
          renderStrip(p.strip.stages, (href, e) => this.stageClick(href, e)),
          holder ? h("p", { class: "muted p-waiting" }, `With ${holder}`) : null,
        ),
        h("h2", {}, "Work"),
        p.sets.length ? renderRows(p.sets, ctx) : h("p", { class: "muted empty" }, "No work you can open here yet."),
      );
      if (p.children.length > 0)
        append(
          this.el,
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
    } else {
      append(this.el, h("p", { class: "muted p-none" }, "Not in a project: no router has taken this work yet."));
    }
    if (v.loose.length > 0) append(this.el, h("h2", {}, p ? "Also on this issue" : "Work"), renderRows(v.loose, ctx));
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

  /** A stage link on this project's own strip scrolls to its set row; others navigate. */
  private stageClick(href: string, e: MouseEvent): void {
    const hash = href.indexOf("#");
    const base = hash >= 0 ? href.slice(0, hash) : href;
    if (hash >= 0 && base === `${location.pathname}${location.search}`) {
      const target = document.getElementById(href.slice(hash + 1));
      if (target) {
        e.preventDefault();
        history.replaceState(null, "", href);
        target.scrollIntoView({ block: "start" });
        return;
      }
    }
    navClick(this.nav, href)(e);
  }

  /** After a navigation: scroll to `#stage-<id>` when the address names one. */
  /** Scrolls a `#stage-<id>` link's stage to the top; true when there was one to scroll to. */
  scrollToHash(): boolean {
    if (!location.hash) return false;
    const id = decodeURIComponent(location.hash.slice(1));
    if (!/^stage-[A-Za-z0-9_-]+$/.test(id)) return false;
    const el = document.getElementById(id);
    if (!el) return false;
    el.scrollIntoView({ block: "start" });
    return true;
  }
}
