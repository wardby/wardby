/**
 * The project view (spec §2 Issue view, §2a): `/d/?issue=jira:PROJ-123` or `/d/?work=<setId>`. The issue key and
 * title, the project's progress strip with You are here, every set in work order (each the target of its stage's
 * `#stage-<id>` link), then one row per child ticket with its coarse state and its own strip, opening that child's
 * view. A child the viewer cannot read keeps its key and state but no title and no link.
 */
import { append, clear, h } from "./dom.js";
import { workErrorMessage, type ProjectDetailView, type WorkApi } from "./work-api.js";
import { navClick, renderRows, type WorkNav } from "./work-index.js";
import { childState, renderStrip, workingMarker } from "./work-strip.js";

export type ProjectRef = { issue: string } | { work: string };

export class WorkProject {
  readonly el = h("section", { class: "project-view" });
  private ref: ProjectRef | null = null;
  private project: ProjectDetailView | null | undefined = undefined;
  private error: string | null = null;
  private readonly expanded = new Set<string>();

  constructor(
    private readonly api: WorkApi,
    private readonly nav: WorkNav,
    /** The project's name for the top bar's crumbs (null while unknown). */
    private readonly onName: (name: string | null) => void,
  ) {}

  seed(ref: ProjectRef, project: ProjectDetailView | null): void {
    this.ref = ref;
    this.project = project;
  }

  async show(ref: ProjectRef): Promise<void> {
    const same = this.ref && JSON.stringify(this.ref) === JSON.stringify(ref);
    if (!same) {
      this.ref = ref;
      this.project = undefined;
      this.expanded.clear();
      this.draw();
      await this.load();
    }
    this.draw();
  }

  async refresh(): Promise<void> {
    await this.load();
    this.draw();
  }

  private async load(): Promise<void> {
    if (!this.ref) return;
    const ref = this.ref;
    try {
      const p = await this.api.project(ref);
      if (this.ref !== ref) return;
      this.project = p;
      this.error = null;
    } catch (err) {
      if (this.ref !== ref) return;
      if (err instanceof Error && "code" in err && (err as { code: string }).code === "work_not_found") {
        this.project = null;
        this.error = null;
      } else this.error = workErrorMessage(err);
    }
  }

  private draw(): void {
    clear(this.el);
    const p = this.project;
    if (this.error) append(this.el, h("p", { class: "w-error", role: "alert" }, this.error));
    if (p === undefined) {
      this.onName(null);
      append(this.el, h("p", { class: "muted loading" }, "Loading…"));
      return;
    }
    if (p === null) {
      this.onName(null);
      append(
        this.el,
        h("h1", {}, "Project not found"),
        h("p", {}, "That project isn't there any more, or you can't see it."),
        h("p", {}, h("a", { attrs: { href: "/d/" }, onClick: navClick(this.nav, "/d/") }, "Back to Work")),
      );
      return;
    }
    this.onName(p.issue ? `${p.issue.key} ${p.name}` : p.name);
    const now = this.nav.now();
    const ctx = {
      api: this.api,
      nav: this.nav,
      expanded: this.expanded,
      changed: () => void this.refresh(),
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
                  ? h("a", { class: "c-link", attrs: { href: c.href }, onClick: navClick(this.nav, c.href) }, ...label)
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
  scrollToHash(): void {
    if (!location.hash) return;
    const id = decodeURIComponent(location.hash.slice(1));
    if (/^stage-[A-Za-z0-9_-]+$/.test(id)) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }
}
