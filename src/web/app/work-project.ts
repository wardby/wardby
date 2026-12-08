/**
 * The project view (spec §2 Issue view, §2a): `/d/?issue=jira:PROJ-123` or `/d/?work=<setId>`. The issue key and
 * title, a "Needs you" bar of what asks the viewer here, the project's progress strip with Current, every set in work
 * order (each the target of its stage's `#stage-<id>` link, which scrolls to it and opens it; Done sets start closed,
 * the viewer's own and the current stage's open), then one row per child ticket with its coarse state and its own strip, opening that child's
 * view. A child the viewer cannot read keeps its key and state but no title and no link. The issue's tracker page is
 * linked ("Open in Jira ↗") only when its URL is http(s).
 *
 * Loads carry a generation (a response for an older load is dropped), and redraws keep focus (work-rows.ts).
 */
import { markdownToPlainText } from "../../core/documents/plain-text.js";
import { issueViewTitle, readableSetName } from "../../core/work/stage-title.js";
import { stripEndText } from "../../core/work/strip.js";
import { stoppedByText } from "../../core/work/state.js";
import { REOPEN_PROJECT_TEXT } from "../../core/work/work-state-wording.js";
import { relativeTime } from "./comments.js";
import { append, clear, h } from "./dom.js";
import { timeEl } from "./time.js";
import { SHARED_NAME_LABEL, samePrefixWords, sharedPrefix, stripPrefix } from "./shared-prefix.js";
import { icon } from "./icons.js";
import { kindIcon, kindTitle } from "./kind-icon.js";
import {
  ApiError,
  workErrorMessage,
  type BlockView,
  type PinnedView,
  type ProjectDetailView,
  type StatusView,
  type WorkApi,
} from "./work-api.js";
import {
  docBadge,
  iconButton,
  keepFocus,
  navClick,
  renderRows,
  settleStatuses,
  startRefresh,
  trackerLink,
  trackerName,
  markDoneButton,
  markDoneDialog,
  openWorkButton,
  parkStopButtons,
  workStateDialog,
  workStateText,
  waitingDays,
  type RowStatus,
  type WorkNav,
} from "./work-rows.js";
import {
  NEEDS_YOU_MAX,
  NEEDS_YOU_TEXT,
  needsYouItemText,
  needsYouMoreText,
  type NeedsYouItem,
} from "../../core/work/state.js";
import { childState, renderStrip, workingMarker } from "./work-strip.js";
import { keepExisting, pageKey, type PageState } from "./work-view-state.js";

export type ProjectRef = { issue: string } | { work: string };

export class WorkProject {
  readonly el = h("section", { class: "project-view" });
  private ref: ProjectRef | null = null;
  private project: ProjectDetailView | null | undefined = undefined;
  private error: string | null = null;
  private showError: string | null = null;
  /** An unpin in flight: the entry it removes, and the focus key to move to once it is gone. */
  private afterUnpin: { gone: string; next: string } | null = null;
  /** The viewer unpinned the last pin here: Pinned keeps its heading (focus went there). */
  private emptiedPins = false;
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
  /** A title as shown on this page: without the shared name prefix (set on every draw). */
  private shown: (title: string) => string = (t) => t;

  /** The full title as the link's accessible name, when the shown text is shorter. */
  private fullName(title: string): { "aria-label": string } | Record<string, never> {
    return this.shown(title) === title ? {} : { "aria-label": title };
  }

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
      this.emptiedPins = false;
      this.afterUnpin = null;
      this.project = undefined;
      this.draw();
      await this.load();
    }
    // A first arrival (nothing remembered) opens the sets with the viewer's work and the current stage; Done sets stay
    // closed.
    if (page === null && this.project) for (const id of defaultOpen(this.project)) this.expanded.add(id);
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
    const unpin = this.afterUnpin;
    const gone = !!unpin && !!this.project && !this.project.pinned.some((x) => x.documentId === unpin.gone);
    if (gone && unpin.next === "pinned-heading") this.emptiedPins = true;
    keepFocus(this.el, () => this.drawNow());
    if (gone && unpin) {
      this.afterUnpin = null;
      this.el.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(unpin.next)}"]`)?.focus();
    }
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
    // A set slug reads as words (#721 D1); an issue's own title is shown as the tracker has it.
    const name = p.issue ? p.name : readableSetName(p.name);
    this.onName(p.issue ? `${p.issue.key} ${name}` : name, name);
    const now = this.nav.now();
    // One shared name prefix over every title the page shows, said once under the Work heading.
    const prefix = sharedPrefix(shownTitles(p));
    this.shown = (t) => readableSetName(stripPrefix(t, prefix));
    const ctx = {
      displayTitle: this.shown,
      api: this.api,
      nav: this.nav,
      expanded: this.expanded,
      confirming: this.confirming,
      status: this.rowStatus,
      anchors: true,
      stageTitles: true,
      // An ended project's Reopen project, in the title row, is its one reopen (#721 R15 1.4, D7).
      projectReopen: p.issue
        ? !!p.park?.canChange && (p.park.state === "stopped" || p.park.state === "completed")
        : p.canReopen === true,
      // The strip's Current, on its stage's card too (#721 R16 P12): while the project is open only.
      currentStage: p.strip.stages.find((s) => s.here)?.setId ?? null,
      ...(p.issue && p.park
        ? { pin: { workItemId: p.park.workItemId, pinned: new Set(p.pinned.map((x) => x.documentId)) } }
        : {}),
    };
    const issueWork = this.issueWork(p);
    append(
      this.el,
      h(
        "div",
        { class: "p-head" },
        h(
          "div",
          { class: "p-head-main" },
          h(
            "h1",
            { class: "p-title" },
            p.issue ? h("span", { class: "w-issue-key" }, p.issue.key) : null,
            h("span", {}, name),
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
        ),
        issueWork?.actions ?? null,
      ),
      p.issue && p.block ? this.blockLine(p.block) : null,
      issueWork?.flag ?? null,
      this.needsYouBar(p),
      this.statusSection(p.status, now),
      this.pinnedSection(p),
      h(
        "div",
        { class: "p-strip" },
        renderStrip(p.strip.stages, now, (href, e) => this.stageClick(href, e)),
        p.waitingOn ? h("p", { class: "muted p-waiting" }, sentenceCase(p.waitingOn)) : null,
        p.strip.done
          ? (() => {
              // Done only when every stage is (#721 4f); a stopped project says so, muted.
              const end = stripEndText(p.strip.stages);
              return h("p", { class: end.ended ? "p-ended muted" : "p-done" }, end.text);
            })()
          : null,
        p.strip.done ? this.stopLine(p) : null,
      ),
      h("h2", {}, "Work"),
      // Not when the shared words are the page's own title: the heading already says them.
      prefix && !samePrefixWords(prefix, p.name)
        ? h("p", { class: "muted p-shared" }, `${SHARED_NAME_LABEL} ${prefix.display}`)
        : null,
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

  /**
   * The issue's own Parked or Stopped mark, with its reason (`flag`, under the title), and Park, Stop, Unpark or
   * Reopen for the issue's sets (`actions`, at the right of the title row so they take no height of their own).
   */
  private issueWork(p: ProjectDetailView): { flag: HTMLElement | null; actions: HTMLElement } | null {
    const park = p.park;
    // Work with no issue (a feature started from a brief): Mark project done for every stage of it (#721).
    if (!p.issue && p.canComplete)
      return {
        flag: null,
        actions: h(
          "div",
          { class: "w-actions p-head-actions" },
          markDoneButton(
            "chain",
            "chain-mark-done",
            () => markDoneDialog(this.api, { work: p.id }, readableSetName(p.name), "chain", () => this.nav.refresh()),
            true,
          ),
        ),
      };
    // Ended work with no issue: Reopen, where the Stop and Mark project done dialogs said it is (#721 critic check G5).
    if (!p.issue && p.canReopen)
      return {
        flag: null,
        actions: h(
          "div",
          { class: "w-actions p-head-actions" },
          openWorkButton(
            "completed",
            "chain-reopen",
            () => void this.workAction(() => this.api.workState({ work: p.id }, "open")),
            false,
            REOPEN_PROJECT_TEXT,
          ),
        ),
      };
    if (!park || !p.issue) return null;
    const state = workStateText({ workState: park.state, workStateReason: park.reason, parkedWith: null });
    const actions: HTMLElement[] = [];
    // Only for someone the server lets change the issue (write on everything linked): never a button that is refused.
    if (park.canChange && park.state)
      actions.push(
        openWorkButton(
          park.state,
          "issue-reopen",
          () => void this.workAction(() => this.api.workState({ workItemId: park.workItemId }, "open")),
          false,
          REOPEN_PROJECT_TEXT,
        ),
      );
    else if (park.canChange) {
      // Nothing in the project waits on anyone: Mark project done (#721 recovery 4) comes first; Stop stays.
      if (park.canComplete)
        actions.push(
          markDoneButton(
            "issue",
            "issue-mark-done",
            () =>
              markDoneDialog(this.api, { workItemId: park.workItemId }, p.issue?.key ?? p.name, "issue", () =>
                this.nav.refresh(),
              ),
            true,
          ),
        );
      actions.push(
        ...parkStopButtons(
          (control) => `issue-${control}`,
          (state) =>
            workStateDialog(this.api, { workItemId: park.workItemId }, state, p.issue?.key ?? p.name, () =>
              this.nav.refresh(),
            ),
          "issue",
        ),
      );
    }
    return {
      flag: state
        ? h(
            "div",
            { class: "p-work" },
            h(
              "p",
              { class: `w-flag w-flag-${park.state}`, data: { workState: park.state ?? "" } },
              icon(park.state === "stopped" ? "stop" : park.state === "completed" ? "finish" : "park"),
              h("b", {}, state.head),
              state.reason ? h("span", { class: "w-reason" }, ` — ${state.reason}`) : null,
            ),
          )
        : null,
      actions: h("div", { class: "w-actions p-head-actions" }, ...actions),
    };
  }

  /**
   * Who stopped the project and why, once, under its strip (#721 R15 1.8, D7): the newest stop of its stages (a redo's
   * stop is not one). An issue's own stop says it in the issue's flag under the title instead.
   */
  private stopLine(p: ProjectDetailView): HTMLElement | null {
    if (p.issue && p.park?.state) return null;
    const stops = p.sets
      .filter((r) => r.kind === "set" && r.workState === "stopped" && !r.rebuiltInto)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const text = stops[0] ? stoppedByText(stops[0].workStateBy, stops[0].workStateReason) : null;
    return text ? h("p", { class: "muted p-stopped" }, text) : null;
  }

  /** An action on the project: a refusal shows in the page's error line, success refetches. */
  private async workAction(run: () => Promise<unknown>): Promise<void> {
    this.showError = null;
    try {
      await run();
      this.nav.refresh();
    } catch (err) {
      this.showError = workErrorMessage(err);
      this.draw();
    }
  }

  /**
   * Status (#721 §4): each status page's excerpt as text (the document page's plain text: nothing in it is markup),
   * then its writer, version, age and Open. Nothing is shown when the project has none.
   */
  private statusSection(status: StatusView[], now: number): HTMLElement | null {
    if (status.length === 0) return null;
    return h(
      "section",
      { class: "p-status", aria: { labelledby: "p-status-h" } },
      h("h2", { attrs: { id: "p-status-h" } }, "Status"),
      ...status.map((s) =>
        h(
          "article",
          { class: "status-doc", data: { documentId: s.documentId } },
          h(
            "h3",
            {},
            h(
              "a",
              { attrs: { href: s.pagePath, title: kindTitle(s.kind, s.title), ...this.fullName(s.title) } },
              kindIcon(s.kind),
              this.shown(s.title),
            ),
          ),
          h(
            "p",
            { class: "status-excerpt" },
            `${withoutTitleLine(markdownToPlainText(s.excerpt), s.title)}${s.truncated ? "…" : ""}`,
          ),
          h(
            "p",
            { class: "status-meta muted" },
            `${s.by} · v${s.version} · updated `,
            timeEl(s.updatedAt, relativeTime(s.updatedAt, now)),
            " · ",
            h("a", { class: "status-open", attrs: { href: s.pagePath } }, "Open"),
          ),
        ),
      ),
    );
  }

  /**
   * Pinned: the loop's and people's pins in pin order, each with the same pin toggle the document rows use (filled and
   * pressed: Unpin), at the entry's right end. Nothing is shown without pins, unless the viewer just unpinned the last
   * one here: then the heading stays, to keep their place.
   */
  private pinnedSection(p: ProjectDetailView): HTMLElement | null {
    if (!p.park || (p.pinned.length === 0 && !this.emptiedPins)) return null;
    const workItemId = p.park.workItemId;
    return h(
      "section",
      { class: "p-pinned", aria: { labelledby: "p-pinned-h" } },
      h("h2", { attrs: { id: "p-pinned-h", tabindex: "-1" }, data: { focusKey: "pinned-heading" } }, "Pinned"),
      p.pinned.length === 0
        ? h("p", { class: "muted empty" }, "Nothing is pinned.")
        : h(
            "ul",
            { class: "pins" },
            ...p.pinned.map((x: PinnedView, i) =>
              h(
                "li",
                { class: "pin-row", data: { documentId: x.documentId } },
                h(
                  "a",
                  { attrs: { href: x.pagePath, title: kindTitle(x.kind, x.title), ...this.fullName(x.title) } },
                  kindIcon(x.kind),
                  this.shown(x.title),
                ),
                docBadge(
                  {
                    state: x.state,
                    label: x.label,
                    statusPage: false,
                    acceptedByAgent: x.acceptedByAgent ?? null,
                    changesWaiting: x.changesWaiting,
                    carried: x.carried,
                  },
                  "w-doc-state",
                ),
                h("span", { class: "muted" }, `pinned by ${x.pinnedBy}`),
                x.note ? h("span", { class: "pin-note" }, x.note) : null,
                this.unpinToggle(x.documentId, workItemId, p.pinned[i + 1]?.documentId ?? null),
              ),
            ),
          ),
    );
  }

  /**
   * The pinned entry's toggle: work-rows.ts iconButton, filled and pressed (Unpin). Unpinning removes the entry, so
   * focus moves to the next entry's toggle, or to the Pinned heading when it was the last.
   */
  private unpinToggle(documentId: string, workItemId: string, nextId: string | null): HTMLButtonElement {
    const glyph = icon("pin");
    glyph.setAttribute("fill", "currentColor");
    const btn = iconButton({
      icon: glyph,
      label: "Unpin",
      pressed: true,
      className: "w-pin",
      focusKey: `unpin:${documentId}`,
      onClick: () => {
        btn.disabled = true;
        this.afterUnpin = { gone: documentId, next: nextId ? `unpin:${nextId}` : "pinned-heading" };
        void this.workAction(() => this.api.pin(documentId, workItemId, false)).then(() => {
          if (this.showError) {
            this.afterUnpin = null;
            btn.disabled = false;
          }
        });
      },
    });
    return btn;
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

  /** A stage link on this project's own strip (or a Needs you item) scrolls to its set row and opens it; others navigate. */
  private stageClick(href: string, e: MouseEvent): void {
    const hash = href.indexOf("#");
    const base = hash >= 0 ? href.slice(0, hash) : href;
    if (hash >= 0 && (base === "" || base === `${location.pathname}${location.search}`)) {
      const id = href.slice(hash + 1);
      if (this.openStage(id)) {
        e.preventDefault();
        history.replaceState(null, "", `${location.pathname}${location.search}#${id}`);
        return;
      }
    }
    navClick(this.nav, href)(e);
  }

  /** Opens the set a `stage-<id>` anchor names and scrolls it to the top; false when it is not on the page. */
  private openStage(anchor: string): boolean {
    if (!/^stage-[A-Za-z0-9_-]+$/.test(anchor)) return false;
    const setId = anchor.slice("stage-".length);
    if (!document.getElementById(anchor)) return false;
    if (this.project?.sets.some((r) => r.id === setId) && !this.expanded.has(setId)) {
      this.expanded.add(setId);
      this.draw();
    }
    document.getElementById(anchor)?.scrollIntoView({ block: "start" });
    return true;
  }

  /** After a navigation: scroll to `#stage-<id>` when the address names one, opening that set. */
  scrollToHash(): boolean {
    if (!location.hash) return false;
    return this.openStage(decodeURIComponent(location.hash.slice(1)));
  }

  /**
   * Needs you (#721): what asks the viewer on this project, each a link to its set's row (Review …, Choose …,
   * Spot-check …, Run failed in … → Resume stage). Hidden when nothing does; at most NEEDS_YOU_MAX, then "and N more".
   */
  private needsYouBar(p: ProjectDetailView): HTMLElement | null {
    const items = needsYouItems(p);
    if (items.length === 0) return null;
    const shown = items.slice(0, NEEDS_YOU_MAX);
    return h(
      "section",
      { class: "p-needs", aria: { labelledby: "p-needs-h" } },
      h("h2", { attrs: { id: "p-needs-h" } }, NEEDS_YOU_TEXT),
      h(
        "ul",
        {},
        ...shown.map(({ setId, item }, i) => {
          const href = `#stage-${setId}`;
          return h(
            "li",
            {},
            h(
              "a",
              {
                attrs: { href },
                data: { focusKey: `needs:${i}` },
                onClick: (e: MouseEvent) => this.stageClick(href, e),
              },
              // The document's title less the page's shared prefix, as on its row.
              needsYouItemText(item.kind === "resume" ? item : { ...item, title: this.shown(item.title) }),
            ),
          );
        }),
        items.length > shown.length
          ? h("li", { class: "muted p-needs-more" }, needsYouMoreText(items.length - shown.length))
          : null,
      ),
    );
  }
}

/** What on the project asks the viewer, in work order: their documents, then a failed run they may resume. */
export function needsYouItems(p: Pick<ProjectDetailView, "sets">): { setId: string; item: NeedsYouItem }[] {
  const out: { setId: string; item: NeedsYouItem }[] = [];
  for (const row of p.sets) {
    const stage = issueViewTitle(row).title;
    for (const d of row.documents) {
      if (!d.asksYou) continue;
      // A reviewer's item reads "Review <title>", never "Approve": they may approve or request changes (#721 RW).
      const kind = d.canApprove
        ? "review"
        : row.ask === "choose" && d.canChoose
          ? "choose"
          : row.spotChecks.some((c) => c.documentId === d.id)
            ? "spot_check"
            : "review";
      out.push({ setId: row.id, item: { kind, title: d.title, stage, age: waitingDays(d.waitingDays) } });
    }
    if (row.runFailed && row.canResume) out.push({ setId: row.id, item: { kind: "resume", stage } });
  }
  return out;
}

/** The sets a first visit opens: those with the viewer's work, and the current stage's. Done sets start closed. */
export function defaultOpen(p: Pick<ProjectDetailView, "sets" | "strip">): string[] {
  const open = new Set(needsYouItems(p).map((x) => x.setId));
  const here = p.strip.stages.find((s) => s.here)?.setId;
  if (here) open.add(here);
  return p.sets.filter((r) => open.has(r.id)).map((r) => r.id);
}

/** A status excerpt without its first line when that line is the page's title (the card's heading says it already). */
export function withoutTitleLine(text: string, title: string): string {
  const lines = text.split("\n");
  const first = lines.findIndex((l) => l.trim() !== "");
  if (first < 0 || lines[first].trim() !== title.trim()) return text;
  return lines
    .slice(first + 1)
    .join("\n")
    .replace(/^\s*\n/, "");
}

/** The waiting-on line (core's waitingOnText) as a line of its own: its first letter capitalized. */
function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Every title the page shows: its status pages, pins, sets and the documents in the sets. */
function shownTitles(p: ProjectDetailView): string[] {
  return [
    ...p.status.map((s) => s.title),
    ...p.pinned.map((x) => x.title),
    ...p.sets.flatMap((r) => [r.title, ...r.documents.map((d) => d.title)]),
  ];
}
