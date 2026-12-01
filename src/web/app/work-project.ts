/**
 * The project view (spec §2 Issue view, §2a): `/d/?issue=jira:PROJ-123` or `/d/?work=<setId>`. The issue key and
 * title, the project's progress strip with You are here, every set in work order (each the target of its stage's
 * `#stage-<id>` link), then one row per child ticket with its coarse state and its own strip, opening that child's
 * view. A child the viewer cannot read keeps its key and state but no title and no link. The issue's tracker page is
 * linked ("Open in Jira ↗") only when its URL is http(s).
 *
 * Loads carry a generation (a response for an older load is dropped), and redraws keep focus (work-rows.ts).
 */
import { append, clear, h } from "./dom.js";
import { ApiError, workErrorMessage, type BlockView, type ProjectDetailView, type WorkApi } from "./work-api.js";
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
import { childState, renderStrip, workingMarker } from "./work-strip.js";
import { keepExisting, pageKey, type PageState } from "./work-view-state.js";

export type ProjectRef = { issue: string } | { work: string };

export class WorkProject {
  readonly el = h("section", { class: "project-view" });
  private ref: ProjectRef | null = null;
  private project: ProjectDetailView | null | undefined = undefined;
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

  /** The page key of the view shown (`issue:<ref>` or `work:<setId>`), or null before one is. */
  get pageKey(): string | null {
    return this.ref ? pageKey({ kind: "project", ref: this.ref }) : null;
  }

  /** The view's open rows; the page adds the scroll. */
  pageState(): Omit<PageState, "scrollY"> {
    return { expanded: [...this.expanded], folds: { quiet: false, done: false } };
  }

  seed(ref: ProjectRef, project: ProjectDetailView | null): void {
    this.ref = ref;
    this.project = project;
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
      this.project = undefined;
      this.draw();
      await this.load();
    }
    if (this.pruneExpanded && this.project) {
      this.pruneExpanded = false;
      const keep = keepExisting(
        [...this.expanded],
        this.project.sets.map((r) => r.id),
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
      const p = await this.api.project(ref);
      if (gen !== this.gen) return false;
      this.project = p;
      this.error = null;
      settleStatuses(this.rowStatus, p.sets, started);
    } catch (err) {
      if (gen !== this.gen) return false;
      if (err instanceof ApiError && err.code === "work_not_found") {
        this.project = null;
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
    const p = this.project;
    if (this.error) append(this.el, h("p", { class: "w-error", role: "alert" }, this.error));
    if (this.showError) append(this.el, h("p", { class: "w-error", role: "alert" }, this.showError));
    if (p === undefined) {
      this.onName(null, null);
      append(this.el, h("p", { class: "muted loading" }, "Loading…"));
      return;
    }
    if (p === null) {
      this.onName(null, null);
      append(
        this.el,
        h("h1", {}, "Project not found"),
        h("p", {}, "That project isn't there any more, or you can't see it."),
        h("p", {}, h("a", { attrs: { href: "/d/" }, onClick: navClick(this.nav, "/d/") }, "Back to Work")),
      );
      return;
    }
    this.onName(p.issue ? `${p.issue.key} ${p.name}` : p.name, p.name);
    const now = this.nav.now();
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
      h(
        "h1",
        { class: "p-title" },
        p.issue ? h("span", { class: "w-issue-key" }, p.issue.key) : null,
        h("span", {}, p.name),
      ),
      p.issue
        ? h(
            "p",
            { class: "p-tracker muted" },
            trackerName(p.issue.provider),
            trackerLink(p.issue) ? " · " : null,
            trackerLink(p.issue),
          )
        : null,
      p.issue && p.block ? this.blockLine(p.block) : null,
      h(
        "div",
        { class: "p-strip" },
        renderStrip(p.strip.stages, now, (href, e) => this.stageClick(href, e)),
        p.waitingOn ? h("p", { class: "muted p-waiting" }, `Waiting on ${p.waitingOn}`) : null,
        p.strip.done ? h("p", { class: "p-done" }, "Done") : null,
      ),
      h("h2", {}, "Work"),
      p.sets.length ? renderRows(p.sets, ctx) : h("p", { class: "muted empty" }, "No work you can open here yet."),
    );
    if (p.children.length > 0)
      append(
        this.el,
        h("h2", {}, "Child tickets"),
        h(
          "ul",
          { class: "rows children" },
          ...p.children.map((c) => {
            const label = [
              h("span", { class: "c-key" }, c.key),
              c.title ? h("span", { class: "c-title" }, c.title) : null,
            ];
            return h(
              "li",
              { class: "c-row" },
              h(
                "div",
                { class: "w-head" },
                c.href
                  ? h(
                      "a",
                      {
                        class: "c-link",
                        attrs: { href: c.href },
                        data: { focusKey: `child:${c.key}` },
                        onClick: navClick(this.nav, c.href),
                      },
                      ...label,
                    )
                  : h("span", { class: "c-link" }, ...label),
                h("span", { class: `c-state coarse-${c.coarse}` }, childState(c)),
                c.working ? workingMarker(c.working, now) : null,
              ),
              c.strip.length ? renderStrip(c.strip, now, (href, e) => navClick(this.nav, href)(e)) : null,
            );
          }),
        ),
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
