/**
 * The work index (spec §2): Recently opened by you, search, the tabs (Waiting for me, Active, Projects, Approved),
 * set rows that expand to their documents, Gone quiet and Done, Approved paged as you scroll, and Attach to issue… /
 * Detach as dialogs built into the page. Also the set row and the dialogs the project view reuses.
 *
 * Rows come from the work API (access-checked on the server); every server string is set as text.
 */
import { relativeTime } from "./comments.js";
import { append, clear, h, trapFocus } from "./dom.js";
import {
  ApiError,
  issueRefOf,
  workErrorMessage,
  type ProjectRowView,
  type RecentView,
  type Tab,
  type WorkApi,
  type WorkListView,
  type WorkRowView,
} from "./work-api.js";
import { renderStrip, workingMarker } from "./work-strip.js";

export const TABS: readonly { id: Tab; label: string }[] = [
  { id: "waiting", label: "Waiting for me" },
  { id: "active", label: "Active" },
  { id: "projects", label: "Projects" },
  { id: "approved", label: "Approved" },
];

export const isTab = (v: string | null): v is Tab => TABS.some((t) => t.id === v);

/** What the page around a view does: in-page navigation, a refetch, the clock. */
export interface WorkNav {
  go(href: string): void;
  now(): number;
}

/** A click on an in-page link: plain left clicks navigate in place; modified clicks open as the browser would. */
export function navClick(nav: WorkNav, href: string): (e: MouseEvent) => void {
  return (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    nav.go(href);
  };
}

const issueHref = (i: { provider: string; key: string }) => `/d/?issue=${i.provider}:${encodeURIComponent(i.key)}`;

const DOC_STATE: Record<WorkRowView["documents"][number]["state"], string> = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  rejected: "Rejected",
  archived: "Archived",
};

// ---- dialogs ------------------------------------------------------------------

/**
 * A modal dialog built into the page (never confirm()/prompt()): a heading, a body, and a form whose submit runs
 * `onSubmit`. A rejected `onSubmit` shows its fixed message in the dialog's alert line and keeps it open. Focus
 * returns to the opener when it closes.
 */
function openDialog(opts: {
  title: string;
  body: (HTMLElement | string)[];
  submitLabel: string;
  danger?: boolean;
  onSubmit: () => Promise<void>;
}): HTMLDialogElement {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const titleId = `dlg-${Math.random().toString(36).slice(2, 10)}`;
  const alert = h("p", { class: "dlg-error", role: "alert" });
  const submit = h("button", { type: "submit", class: opts.danger ? "danger" : "primary" }, opts.submitLabel);
  const cancel = h("button", { type: "button" }, "Cancel");
  const form = h(
    "form",
    { class: "dlg-form" },
    ...opts.body,
    alert,
    h("div", { class: "dlg-actions" }, cancel, submit),
  );
  const dialog = h(
    "dialog",
    { class: "work-dialog", aria: { labelledby: titleId } },
    h("h2", { attrs: { id: titleId } }, opts.title),
    form,
  );
  const close = () => {
    dialog.close();
    dialog.remove();
    opener?.focus();
  };
  cancel.addEventListener("click", close);
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener("keydown", (e) => trapFocus(dialog, e));
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    submit.disabled = true;
    alert.textContent = "";
    opts.onSubmit().then(close, (err: unknown) => {
      submit.disabled = false;
      alert.textContent = err instanceof Error && err.name === "WorkInputError" ? err.message : workErrorMessage(err);
    });
  });
  document.body.append(dialog);
  dialog.showModal();
  (dialog.querySelector<HTMLElement>("input") ?? submit).focus();
  return dialog;
}

class WorkInputError extends Error {
  override name = "WorkInputError";
}

const targetOf = (row: WorkRowView) => (row.kind === "set" ? { setId: row.id } : { documentId: row.id });

/** Attach to issue…: an issue key the deployment tracks (a Jira key or owner/repo#n). */
export function attachDialog(api: WorkApi, row: WorkRowView, done: () => void): void {
  const inputId = `attach-${row.id}`;
  const hintId = `${inputId}-hint`;
  const input = h("input", {
    type: "text",
    attrs: { id: inputId, autocomplete: "off", spellcheck: "false", "aria-describedby": hintId, required: "" },
  });
  openDialog({
    title: "Attach to issue",
    body: [
      h("p", { class: "dlg-what" }, row.title),
      h("label", { attrs: { for: inputId } }, "Issue key"),
      input,
      h("p", { class: "muted dlg-hint", attrs: { id: hintId } }, "A Jira key such as PROJ-123, or owner/repo#12."),
    ],
    submitLabel: "Attach",
    onSubmit: async () => {
      const ref = issueRefOf(input.value);
      if (!ref) throw new WorkInputError(workErrorMessage(new ApiError("invalid_request", 400)));
      await api.attach(targetOf(row), ref);
      done();
    },
  });
}

/** Detach: the issue no longer holds this work, and Wardby will not attach it again by itself. */
export function detachDialog(api: WorkApi, row: WorkRowView, done: () => void): void {
  const issue = row.issue;
  if (!issue?.workItemId) return;
  const workItemId = issue.workItemId;
  openDialog({
    title: "Detach from issue",
    body: [
      h(
        "p",
        {},
        "Detach ",
        h("b", {}, row.title),
        " from ",
        h("b", {}, issue.key),
        "? Wardby won't attach it to that issue again by itself.",
      ),
    ],
    submitLabel: "Detach",
    danger: true,
    onSubmit: async () => {
      await api.detach(targetOf(row), workItemId);
      done();
    },
  });
}

// ---- rows ---------------------------------------------------------------------

export interface RowContext {
  api: WorkApi;
  nav: WorkNav;
  /** Rows whose document list is open; kept across refetches. */
  expanded: Set<string>;
  /** After an attach, detach or archive. */
  changed: () => void;
  /** Gone quiet rows: Open and Archive. */
  quiet?: boolean;
  /** The project view: each row is the target of its stage's `#stage-<id>` link. */
  anchors?: boolean;
}

/** One set (or a document outside a set): title, issue, state, working, agent, waiting on, last change. */
export function renderRow(row: WorkRowView, ctx: RowContext): HTMLLIElement {
  const docsId = `docs-${row.id}`;
  const open = ctx.expanded.has(row.id);
  const docs = h(
    "ul",
    { class: "w-docs", hidden: !open, attrs: { id: docsId } },
    ...row.documents.map((d) =>
      h(
        "li",
        {},
        h("a", { attrs: { href: d.pagePath } }, d.title),
        h("span", { class: `w-doc-state st-${d.state}` }, DOC_STATE[d.state]),
        h("span", { class: "badge" }, `v${d.version}`),
      ),
    ),
    row.rejectedCount > 0
      ? h(
          "li",
          { class: "muted w-rejected" },
          row.rejectedCount === 1 ? "1 rejected alternative" : `${row.rejectedCount} rejected alternatives`,
        )
      : null,
  );
  const toggle = h(
    "button",
    {
      type: "button",
      class: "w-toggle",
      aria: { expanded: String(open), controls: docsId },
      onClick: () => {
        const now = !ctx.expanded.has(row.id);
        if (now) ctx.expanded.add(row.id);
        else ctx.expanded.delete(row.id);
        toggle.setAttribute("aria-expanded", String(now));
        docs.hidden = !now;
      },
    },
    h("span", { class: "w-title" }, row.title),
  );
  const issue = row.issue
    ? h(
        "a",
        {
          class: "w-issue",
          attrs: { href: issueHref(row.issue), ...(row.issue.title ? { title: row.issue.title } : {}) },
          onClick: navClick(ctx.nav, issueHref(row.issue)),
        },
        row.issue.key,
      )
    : null;
  const meta = [
    row.agentName,
    row.waitingOn ? `waiting on ${row.waitingOn}` : null,
    relativeTime(row.updatedAt, ctx.nav.now()),
  ].filter((x): x is string => !!x);
  const actions = h("div", { class: "w-actions" });
  const status = h("span", { class: "w-error", role: "status" });
  if (ctx.quiet) {
    const first = row.documents[0];
    if (first) append(actions, h("a", { class: "button", attrs: { href: first.pagePath } }, "Open"));
    append(
      actions,
      h(
        "button",
        {
          type: "button",
          onClick: (e) => {
            const btn = e.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            void (async () => {
              try {
                for (const d of row.documents) await ctx.api.archive(d.id);
                ctx.changed();
              } catch (err) {
                btn.disabled = false;
                status.textContent = workErrorMessage(err);
              }
            })();
          },
        },
        "Archive",
      ),
    );
  }
  if (!row.issue)
    append(
      actions,
      h(
        "button",
        { type: "button", class: "link", onClick: () => attachDialog(ctx.api, row, ctx.changed) },
        "Attach to issue…",
      ),
    );
  else if (row.issue.workItemId)
    append(
      actions,
      h("button", { type: "button", class: "link", onClick: () => detachDialog(ctx.api, row, ctx.changed) }, "Detach"),
    );
  return h(
    "li",
    { class: "w-row", ...(ctx.anchors ? { attrs: { id: `stage-${row.id}` } } : {}) },
    h(
      "div",
      { class: "w-head" },
      toggle,
      issue,
      h("span", { class: `w-state tone-${row.state.tone}` }, row.state.summary),
      row.working ? workingMarker(row.working, ctx.nav.now()) : null,
    ),
    h("div", { class: "w-line" }, h("span", { class: "w-meta muted" }, meta.join(" · ")), actions, status),
    docs,
  );
}

export function renderRows(rows: readonly WorkRowView[], ctx: RowContext): HTMLUListElement {
  return h("ul", { class: "rows" }, ...rows.map((r) => renderRow(r, ctx)));
}

/** A Projects row: name (opens the project view), issue key, the strip, what it waits on, last change. */
export function renderProjectRow(p: ProjectRowView, nav: WorkNav): HTMLLIElement {
  const meta = [p.waitingOn ? `waiting on ${p.waitingOn}` : null, relativeTime(p.updatedAt, nav.now())].filter(
    (x): x is string => !!x,
  );
  return h(
    "li",
    { class: "p-row" },
    h(
      "div",
      { class: "p-head" },
      h("a", { class: "p-name", attrs: { href: p.href }, onClick: navClick(nav, p.href) }, p.name),
      p.issue ? h("span", { class: "w-issue-key" }, p.issue.key) : null,
    ),
    renderStrip(p.strip.stages, nav.now(), (href, e) => navClick(nav, href)(e)),
    h("div", { class: "w-meta muted" }, meta.join(" · ")),
  );
}

// ---- the index ------------------------------------------------------------------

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

const monthOf = (iso: string) => new Date(iso).toLocaleString("en", { month: "long", year: "numeric" });

/** The index: owns its state (tab, search, lists, what is open) and redraws from it. */
export class WorkIndex {
  readonly el = h("section", { class: "work-index" });
  private tab: Tab = "active";
  private q = "";
  private counts: Record<Tab, number> | null = null;
  private recent: RecentView[] = [];
  private list: WorkListView | null = null;
  private approved: Paged<WorkRowView> | null = null;
  private projects: Paged<ProjectRowView> | null = null;
  private done: Paged<ProjectRowView> | null = null;
  private quietOpen = false;
  private doneOpen = false;
  private loading = false;
  private error: string | null = null;
  private readonly expanded = new Set<string>();
  private observer: IntersectionObserver | null = null;
  private readonly searchInput: HTMLInputElement;
  private readonly tablist: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly recentHost = h("div");

  constructor(
    private readonly api: WorkApi,
    private readonly nav: WorkNav,
  ) {
    this.searchInput = h("input", {
      type: "search",
      aria: { label: "Search work" },
      attrs: { placeholder: "Search titles, sets and issue keys", maxlength: "200" },
    });
    const form = h(
      "form",
      { class: "work-search", role: "search" },
      this.searchInput,
      h("button", { type: "submit" }, "Search"),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const q = this.searchInput.value.trim();
      const tab = this.tab === "projects" && q ? "active" : this.tab;
      this.nav.go(indexHref(tab, q));
    });
    this.tablist = h("div", { class: "work-tabs", role: "tablist", aria: { label: "Work" } });
    this.tablist.addEventListener("keydown", (e) => this.onTabKey(e));
    this.panel = h("div", { class: "work-panel", role: "tabpanel", attrs: { id: "work-panel", tabindex: "0" } });
    append(this.el, this.recentHost, form, this.tablist, this.panel);
  }

  /** The server's first frame (Waiting for me or Active, and Recently opened). */
  seed(initial: {
    tab: "waiting" | "active";
    work: WorkListView | { redirect: string };
    recent: { rows: RecentView[] };
  }) {
    this.recent = initial.recent.rows;
    if ("rows" in initial.work) {
      this.tab = initial.tab;
      this.listTab = initial.tab;
      this.list = initial.work;
      this.counts = initial.work.counts;
    }
  }

  /** Shows the tab and search the address asks for; `tab` null means the default (Waiting for me when it has rows). */
  async show(tab: Tab | null, q: string): Promise<void> {
    const sameQuery = q === this.q;
    this.q = q;
    this.searchInput.value = q;
    const seeded = this.list && sameQuery && !q;
    if (tab === null) {
      if (!seeded || !this.counts) {
        const waiting = await this.fetchList("waiting");
        if (!waiting) return;
        tab = waiting.counts.waiting > 0 ? "waiting" : "active";
      } else tab = this.counts.waiting > 0 ? "waiting" : "active";
    }
    const changedTab = tab !== this.tab;
    this.tab = tab;
    if (changedTab || !sameQuery || !this.hasData(tab)) {
      if (!sameQuery) {
        this.approved = null;
        this.list = null;
      }
      this.draw();
      await this.load();
    }
    this.draw();
  }

  /** Refetch what is shown (a live change, a reconnect, or after an action). */
  async refresh(): Promise<void> {
    await this.load();
    this.draw();
  }

  private hasData(tab: Tab): boolean {
    if (tab === "projects") return this.projects !== null;
    if (tab === "approved") return this.approved !== null;
    return this.list !== null && this.listTab === tab;
  }

  private listTab: Tab | null = null;

  private async fetchList(tab: "waiting" | "active" | "approved", cursor?: string): Promise<WorkListView | null> {
    try {
      const r = await this.api.list(tab, { ...(this.q ? { q: this.q } : {}), ...(cursor ? { cursor } : {}) });
      if ("redirect" in r) {
        this.nav.go(r.redirect);
        return null;
      }
      this.counts = r.counts;
      this.error = null;
      return r;
    } catch (err) {
      this.error = workErrorMessage(err);
      return null;
    }
  }

  private async load(): Promise<void> {
    this.loading = true;
    try {
      const tab = this.tab;
      const recent = this.api
        .recent()
        .then((r) => {
          this.recent = r.rows;
        })
        .catch(() => undefined);
      if (tab === "waiting" || tab === "active") {
        const r = await this.fetchList(tab);
        if (r) {
          this.list = r;
          this.listTab = tab;
        }
      } else if (tab === "approved") {
        // Keep as many rows as were loaded (a live refresh must not drop the pages scrolled to).
        const want = this.approved?.rows.length ?? 0;
        const rows: WorkRowView[] = [];
        let next: string | null = null;
        let first = true;
        while (first || (next && rows.length < want)) {
          const r = await this.fetchList("approved", next ?? undefined);
          if (!r) return;
          rows.push(...r.rows);
          next = r.next;
          first = false;
        }
        this.approved = { rows, next };
      } else {
        const counts = this.fetchList("active");
        try {
          const open = await this.api.projects(false);
          this.projects = open;
          if (this.doneOpen) this.done = await this.api.projects(true);
          this.error = null;
        } catch (err) {
          this.error = workErrorMessage(err);
        }
        await counts;
      }
      await recent;
    } finally {
      this.loading = false;
    }
  }

  private async loadMore(kind: "approved" | "projects" | "done"): Promise<void> {
    if (this.loading) return;
    const cursor = (kind === "approved" ? this.approved : kind === "projects" ? this.projects : this.done)?.next;
    if (!cursor) return;
    this.loading = true;
    try {
      if (kind === "approved") {
        const r = await this.fetchList("approved", cursor);
        const was = this.approved?.rows ?? [];
        if (r) this.approved = { rows: [...was, ...r.rows], next: r.next };
      } else {
        const r = await this.api.projects(kind === "done", cursor);
        const was = (kind === "projects" ? this.projects : this.done)?.rows ?? [];
        const merged = { rows: [...was, ...r.rows], next: r.next };
        if (kind === "projects") this.projects = merged;
        else this.done = merged;
      }
    } catch (err) {
      this.error = workErrorMessage(err);
    } finally {
      this.loading = false;
    }
    this.draw();
  }

  private rowContext(quiet = false): RowContext {
    return {
      api: this.api,
      nav: this.nav,
      expanded: this.expanded,
      changed: () => void this.refresh(),
      quiet,
    };
  }

  // ---- drawing ----

  private draw(): void {
    this.drawRecent();
    this.drawTabs();
    this.drawPanel();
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
          ...this.recent.map((r) =>
            h(
              "li",
              {},
              h(
                "a",
                { class: "recent-item", attrs: { href: `/d/${encodeURIComponent(r.documentId)}` } },
                h("span", { class: "recent-title" }, r.title),
                r.issueKey ? h("span", { class: "badge" }, r.issueKey) : null,
              ),
            ),
          ),
        ),
      ),
    );
  }

  private drawTabs(): void {
    clear(this.tablist);
    const buttons = TABS.map((t) => {
      const selected = t.id === this.tab;
      const count = this.counts?.[t.id];
      return h(
        "button",
        {
          type: "button",
          role: "tab",
          class: "work-tab",
          tabIndex: selected ? 0 : -1,
          aria: { selected: String(selected), controls: "work-panel" },
          attrs: { id: `tab-${t.id}` },
          onClick: () => {
            if (t.id !== this.tab) this.nav.go(indexHref(t.id, t.id === "projects" ? "" : this.q));
          },
        },
        t.label,
        count !== undefined ? h("span", { class: "count" }, String(count)) : null,
      );
    });
    append(this.tablist, ...buttons);
    this.panel.setAttribute("aria-labelledby", `tab-${this.tab}`);
  }

  private onTabKey(e: KeyboardEvent): void {
    const keys: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1 };
    if (!(e.key in keys) && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = TABS.findIndex((t) => t.id === this.tab);
    const n = TABS.length;
    const to = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + keys[e.key] + n) % n;
    this.nav.go(indexHref(TABS[to].id, TABS[to].id === "projects" ? "" : this.q));
    queueMicrotask(() => document.getElementById(`tab-${TABS[to].id}`)?.focus());
  }

  private sentinel(kind: "approved" | "projects" | "done"): HTMLElement {
    const el = h(
      "div",
      { class: "more-sentinel" },
      h("button", { type: "button", onClick: () => void this.loadMore(kind) }, "Load more"),
    );
    if (typeof IntersectionObserver !== "undefined") {
      this.observer ??= new IntersectionObserver((entries) => {
        for (const en of entries) {
          const k = (en.target as HTMLElement).dataset.kind as "approved" | "projects" | "done" | undefined;
          if (en.isIntersecting && k) void this.loadMore(k);
        }
      });
      el.dataset.kind = kind;
      this.observer.observe(el);
    }
    return el;
  }

  private drawPanel(): void {
    this.observer?.disconnect();
    clear(this.panel);
    if (this.error) append(this.panel, h("p", { class: "w-error", role: "alert" }, this.error));
    const tab = this.tab;
    if (!this.hasData(tab)) {
      append(this.panel, h("p", { class: "muted loading" }, "Loading…"));
      return;
    }
    if (this.q) append(this.panel, h("p", { class: "muted w-query" }, `Matching “${this.q}”`));
    if (tab === "waiting" || tab === "active") {
      const list = this.list as WorkListView;
      append(
        this.panel,
        list.rows.length ? renderRows(list.rows, this.rowContext()) : h("p", { class: "empty muted" }, EMPTY[tab]),
      );
      if (tab === "active" && list.quiet && list.quiet.length > 0) append(this.panel, this.quietSection(list.quiet));
      return;
    }
    if (tab === "approved") {
      const paged = this.approved as Paged<WorkRowView>;
      if (paged.rows.length === 0) append(this.panel, h("p", { class: "empty muted" }, EMPTY.approved));
      const groups = new Map<string, WorkRowView[]>();
      for (const r of paged.rows) {
        const m = monthOf(r.approvedAt ?? r.updatedAt);
        groups.set(m, [...(groups.get(m) ?? []), r]);
      }
      for (const [month, rows] of groups)
        append(
          this.panel,
          h("div", { class: "month-group" }, h("h3", { class: "month" }, month), renderRows(rows, this.rowContext())),
        );
      if (paged.next) append(this.panel, this.sentinel("approved"));
      return;
    }
    const projects = this.projects as Paged<ProjectRowView>;
    append(
      this.panel,
      projects.rows.length
        ? h("ul", { class: "rows projects" }, ...projects.rows.map((p) => renderProjectRow(p, this.nav)))
        : h("p", { class: "empty muted" }, EMPTY.projects),
    );
    if (projects.next) append(this.panel, this.sentinel("projects"));
    append(this.panel, this.doneSection());
  }

  private quietSection(rows: WorkRowView[]): HTMLElement {
    const body = h("div", { class: "fold-body", hidden: !this.quietOpen, attrs: { id: "quiet-rows" } });
    if (this.quietOpen) append(body, renderRows(rows, this.rowContext(true)));
    return h(
      "section",
      { class: "quiet fold" },
      h(
        "button",
        {
          type: "button",
          class: "fold-toggle",
          aria: { expanded: String(this.quietOpen), controls: "quiet-rows" },
          onClick: () => {
            this.quietOpen = !this.quietOpen;
            this.drawPanel();
          },
        },
        "Gone quiet",
        h("span", { class: "count" }, String(rows.length)),
      ),
      h("p", { class: "muted fold-note", hidden: !this.quietOpen }, "Open work with no change for 14 days or more."),
      body,
    );
  }

  private doneSection(): HTMLElement {
    const body = h("div", { class: "fold-body", hidden: !this.doneOpen, attrs: { id: "done-rows" } });
    if (this.doneOpen) {
      if (!this.done) append(body, h("p", { class: "muted loading" }, "Loading…"));
      else if (this.done.rows.length === 0) append(body, h("p", { class: "muted empty" }, "No finished projects yet."));
      else {
        append(body, h("ul", { class: "rows projects" }, ...this.done.rows.map((p) => renderProjectRow(p, this.nav))));
        if (this.done.next) append(body, this.sentinel("done"));
      }
    }
    return h(
      "section",
      { class: "done-group fold" },
      h(
        "button",
        {
          type: "button",
          class: "fold-toggle",
          aria: { expanded: String(this.doneOpen), controls: "done-rows" },
          onClick: () => {
            this.doneOpen = !this.doneOpen;
            this.drawPanel();
            if (this.doneOpen && !this.done)
              void this.api.projects(true).then(
                (r) => {
                  this.done = r;
                  this.drawPanel();
                },
                (err: unknown) => {
                  this.error = workErrorMessage(err);
                  this.drawPanel();
                },
              );
          },
        },
        "Done",
      ),
      body,
    );
  }
}

/** The index address for a tab and search. */
export function indexHref(tab: Tab, q: string): string {
  const p = new URLSearchParams({ tab });
  if (q) p.set("q", q);
  return `/d/?${p.toString()}`;
}
