/**
 * The work page's shared pieces (spec §2): set rows that expand to their documents, project rows, the tracker
 * name and link, Attach to issue… / Detach as dialogs built into the page (never confirm()/prompt()), in-page links,
 * and keeping focus across redraws.
 *
 * Every server string is set as text (dom.ts h()). A tracker URL is linked only when it parses as http: or https:.
 */
import { relativeTime } from "./comments.js";
import { append, h, trapFocus } from "./dom.js";
import {
  ApiError,
  issueRefOf,
  workErrorMessage,
  type IssueView,
  type ProjectRowView,
  type WorkApi,
  type WorkRowView,
} from "./work-api.js";
import { renderStrip, workingMarker } from "./work-strip.js";

/** What the page around a view does: in-page navigation, the page's coalesced refresh, the clock. */
export interface WorkNav {
  go(href: string): void;
  /** Refetch the visible view (coalesced with live changes). */
  refresh(): void;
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

export const issueHref = (i: { provider: string; key: string }) =>
  `/d/?issue=${i.provider}:${encodeURIComponent(i.key)}`;

// ---- trackers -----------------------------------------------------------------

/** The tracker's name for people: Jira, GitHub (any other provider as stored). */
export function trackerName(provider: string): string {
  if (provider === "jira") return "Jira";
  if (provider === "github") return "GitHub";
  return provider;
}

/** The URL when it parses as http: or https:, else null (a javascript:, data: or relative URL is never linked). */
export function safeHttpUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/** "Open in Jira ↗" to the tracker's own page, or null when the issue has no http(s) URL. */
export function trackerLink(issue: Pick<IssueView, "provider" | "url">): HTMLAnchorElement | null {
  const href = safeHttpUrl(issue.url);
  if (!href) return null;
  return h(
    "a",
    { class: "tracker-link", attrs: { href, target: "_blank", rel: "noopener noreferrer" } },
    `Open in ${trackerName(issue.provider)} ↗`,
  );
}

// ---- focus --------------------------------------------------------------------

/** The element carrying a focus key (rows: `row:<id>:<control>`; tabs: `tab:<id>`; …). */
function byKey(key: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`);
}

/** Focuses the element with this key, else (for a row control that is gone) the row's toggle. */
export function focusByKey(key: string): boolean {
  const row = /^(row:[^:]+):/.exec(key);
  const el = byKey(key) ?? (row ? byKey(`${row[1]}:toggle`) : null);
  if (!el) return false;
  el.focus();
  return true;
}

/**
 * Runs a redraw of `root` and puts focus back where it was: on the same element when it survived, else on the
 * redrawn element with the same focus key, else on `root` itself when focus was inside it.
 */
export function keepFocus(root: HTMLElement, redraw: () => void): void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const inside = !!active && root.contains(active);
  const key = inside ? active.dataset.focusKey : undefined;
  redraw();
  if (!inside || !active) return;
  if (root.contains(active)) {
    // Survived the redraw (a kept control); moving a node can still drop its focus.
    if (document.activeElement !== active) active.focus();
    return;
  }
  if (key && focusByKey(key)) return;
  if (root.tabIndex >= 0) root.focus();
}

// ---- dialogs ------------------------------------------------------------------

class WorkInputError extends Error {
  override name = "WorkInputError";
}

/**
 * A modal dialog built into the page: a heading, a body, and a form whose submit runs `onSubmit`. A rejected
 * `onSubmit` shows its fixed message in the dialog's alert line and keeps it open. On close, focus goes back to the
 * opener, or to the control with the opener's focus key when a refresh redrew it.
 */
function openDialog(opts: {
  title: string;
  body: (HTMLElement | string)[];
  submitLabel: string;
  danger?: boolean;
  onSubmit: () => Promise<void>;
}): HTMLDialogElement {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const openerKey = opener?.dataset.focusKey;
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
    if (opener?.isConnected) opener.focus();
    else if (openerKey) focusByKey(openerKey);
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
      alert.textContent = err instanceof WorkInputError ? err.message : workErrorMessage(err);
    });
  });
  document.body.append(dialog);
  dialog.showModal();
  (dialog.querySelector<HTMLElement>("input") ?? submit).focus();
  return dialog;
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

const DOC_STATE: Record<WorkRowView["documents"][number]["state"], string> = {
  draft: "Draft",
  in_review: "In review",
  changes_requested: "Changes requested",
  approved: "Approved",
  rejected: "Rejected",
  archived: "Archived",
};

export interface RowContext {
  api: WorkApi;
  nav: WorkNav;
  /** Rows whose document list is open; kept across refetches. */
  expanded: Set<string>;
  /** Gone quiet rows: Open and Archive. */
  quiet?: boolean;
  /** The project view: each row is the target of its stage's `#stage-<id>` link. */
  anchors?: boolean;
}

/** The issue key (to the issue view) and the tracker's name beside it. */
function issueTag(issue: IssueView, nav: WorkNav): HTMLElement {
  const href = issueHref(issue);
  return h(
    "span",
    { class: "w-issue-tag" },
    h(
      "a",
      {
        class: "w-issue",
        attrs: { href, ...(issue.title ? { title: issue.title } : {}) },
        onClick: navClick(nav, href),
      },
      issue.key,
    ),
    h("span", { class: "w-tracker muted" }, trackerName(issue.provider)),
  );
}

/** One set (or a document outside a set): title, issue, state, working, agent, waiting on, last change. */
export function renderRow(row: WorkRowView, ctx: RowContext): HTMLLIElement {
  const docsId = `docs-${row.id}`;
  const key = (control: string) => ({ focusKey: `row:${row.id}:${control}` });
  const open = ctx.expanded.has(row.id);
  const docs = h(
    "ul",
    { class: "w-docs", hidden: !open, attrs: { id: docsId } },
    ...row.documents.map((d) =>
      h(
        "li",
        {},
        h("a", { attrs: { href: d.pagePath }, data: { focusKey: `row:${row.id}:doc-${d.id}` } }, d.title),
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
      data: key("toggle"),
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
  const meta = [
    row.agentName,
    row.waitingOn ? `waiting on ${row.waitingOn}` : null,
    relativeTime(row.updatedAt, ctx.nav.now()),
  ].filter((x): x is string => !!x);
  const actions = h("div", { class: "w-actions" });
  const status = h("span", { class: "w-error", role: "status" });
  if (ctx.quiet) {
    const first = row.documents[0];
    if (first) append(actions, h("a", { class: "button", attrs: { href: first.pagePath }, data: key("open") }, "Open"));
    append(
      actions,
      h(
        "button",
        {
          type: "button",
          data: key("archive"),
          onClick: (e) => {
            const btn = e.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            void (async () => {
              try {
                for (const d of row.documents) await ctx.api.archive(d.id);
                ctx.nav.refresh();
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
        {
          type: "button",
          class: "link",
          data: key("attach"),
          onClick: () => attachDialog(ctx.api, row, () => ctx.nav.refresh()),
        },
        "Attach to issue…",
      ),
    );
  else if (row.issue.workItemId)
    append(
      actions,
      h(
        "button",
        {
          type: "button",
          class: "link",
          data: key("detach"),
          onClick: () => detachDialog(ctx.api, row, () => ctx.nav.refresh()),
        },
        "Detach",
      ),
    );
  return h(
    "li",
    { class: "w-row", ...(ctx.anchors ? { attrs: { id: `stage-${row.id}` } } : {}) },
    h(
      "div",
      { class: "w-head" },
      toggle,
      row.issue ? issueTag(row.issue, ctx.nav) : null,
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

/** A Projects row: name (opens the project view), issue key and tracker, the strip, what it waits on, last change. */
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
      h(
        "a",
        {
          class: "p-name",
          attrs: { href: p.href },
          data: { focusKey: `project:${p.id}` },
          onClick: navClick(nav, p.href),
        },
        p.name,
      ),
      p.issue
        ? h(
            "span",
            { class: "w-issue-tag" },
            h("span", { class: "w-issue-key" }, p.issue.key),
            h("span", { class: "w-tracker muted" }, trackerName(p.issue.provider)),
          )
        : null,
    ),
    renderStrip(p.strip.stages, nav.now(), (href, e) => navClick(nav, href)(e)),
    h("div", { class: "w-meta muted" }, meta.join(" · ")),
  );
}
