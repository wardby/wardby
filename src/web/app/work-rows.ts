/**
 * The work page's shared pieces (spec §2): set rows that expand to their documents, project rows, the tracker
 * name and link, Attach to issue… / Detach as dialogs built into the page (never confirm()/prompt()), in-page links,
 * and keeping focus across redraws.
 *
 * Every server string is set as text (dom.ts h()). A tracker URL is linked only when it parses as http: or https:.
 */
import { relativeTime } from "./comments.js";
import { append, clear, h, trapFocus } from "./dom.js";
import { icon } from "./icons.js";
import { raceNote, verdictLabels } from "./review-model.js";
import {
  ApiError,
  issueRefOf,
  workErrorMessage,
  type IssueView,
  type ProjectRowView,
  type TrackerLinkOptionsView,
  type WorkApi,
  type WorkRowView,
} from "./work-api.js";
import { holderText, renderStrip, workingMarker } from "./work-strip.js";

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

/** Focuses the element with this key, else (for a row control that is gone) the row's toggle or title link. */
export function focusByKey(key: string): boolean {
  const row = /^(row:[^:]+):/.exec(key);
  const el = byKey(key) ?? (row ? (byKey(`${row[1]}:toggle`) ?? byKey(`${row[1]}:open`)) : null);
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

/** "project PROJ" or "repository owner/repo": what a tracker calls the place an issue lives. */
function trackerPlace(o: Pick<TrackerLinkOptionsView, "provider" | "project">): string {
  return `${trackerName(o.provider)} ${o.provider === "github" ? "repository" : "project"} ${o.project}`;
}

/**
 * The Attach dialog's answer to issue_not_tracked, the same for Jira and GitHub: with an agent this person may link
 * (a Jira project: they own it or have write or execute on it; a GitHub repository: they own it; or a Wardby admin), a picker, and the dialog's button becomes Link and attach; without
 * one, who can link it. Returns the picker, or null when there is nothing to link here.
 */
export function renderLinkOffer(
  panel: HTMLElement,
  o: TrackerLinkOptionsView,
  selectId: string,
): HTMLSelectElement | null {
  clear(panel);
  const place = o.provider === "github" ? "repository" : "project";
  append(panel, h("p", {}, `No agent of yours tracks the ${trackerPlace(o)} yet.`));
  if (o.agents.length === 0) {
    append(
      panel,
      h(
        "p",
        { class: "muted dlg-hint" },
        (o.provider === "github"
          ? "To link a repository here you need to own a native agent. Ask an agent's owner to link this repository, "
          : "To link it here you need write or execute access to a native agent. Ask an agent's owner to link this " +
            "project or give you that access, ") +
          "or ask the owner of an agent that tracks it to share that agent with you.",
      ),
    );
    return null;
  }
  const select = h(
    "select",
    { attrs: { id: selectId } },
    ...o.agents.map((a) => h("option", { attrs: { value: a.id } }, a.name)),
  );
  append(
    panel,
    h("label", { attrs: { for: selectId } }, "Link it to agent"),
    select,
    h(
      "p",
      { class: "muted dlg-hint" },
      `The agent gets read-only access to this ${place}'s issues` +
        (o.provider === "github" ? " (its owner's GitHub account must be able to read it)" : "") +
        ". Then the work is attached.",
    ),
  );
  return select;
}

/** Attach to issue…: an issue key the deployment tracks (a Jira key or owner/repo#n). */
export function attachDialog(api: WorkApi, row: WorkRowView, done: () => void): void {
  const inputId = `attach-${row.id}`;
  const hintId = `${inputId}-hint`;
  const input = h("input", {
    type: "text",
    attrs: { id: inputId, autocomplete: "off", spellcheck: "false", "aria-describedby": hintId, required: "" },
  });
  // What issue_not_tracked offered, while the key is unchanged: the issue and the agent picker.
  let offer: { ref: string; select: HTMLSelectElement } | null = null;
  const panel = h("div", { class: "dlg-link", attrs: { "aria-live": "polite" } });
  const dialog = openDialog({
    title: "Attach to issue",
    body: [
      h("p", { class: "dlg-what" }, row.title),
      h("label", { attrs: { for: inputId } }, "Issue key"),
      input,
      h("p", { class: "muted dlg-hint", attrs: { id: hintId } }, "A Jira key such as PROJ-123, or owner/repo#12."),
      panel,
    ],
    submitLabel: "Attach",
    onSubmit: async () => {
      const ref = issueRefOf(input.value);
      if (!ref) throw new WorkInputError(workErrorMessage(new ApiError("invalid_request", 400)));
      if (offer && offer.ref === ref) await api.linkProject(ref, offer.select.value);
      try {
        await api.attach(targetOf(row), ref);
      } catch (err) {
        if (err instanceof ApiError && err.code === "issue_not_tracked") await offerLink(ref);
        throw err;
      }
      done();
    },
  });
  const submit = dialog.querySelector<HTMLButtonElement>("button[type=submit]");
  const reset = () => {
    offer = null;
    clear(panel);
    if (submit) submit.textContent = "Attach";
  };
  input.addEventListener("input", reset);
  async function offerLink(ref: string): Promise<void> {
    reset();
    let options: TrackerLinkOptionsView;
    try {
      options = await api.linkOptions(ref);
    } catch {
      return; // The not-tracked message stands on its own.
    }
    if (issueRefOf(input.value) !== ref) return; // The key changed meanwhile.
    const select = renderLinkOffer(panel, options, `${inputId}-agent`);
    if (select) {
      offer = { ref, select };
      if (submit) submit.textContent = "Link and attach";
    }
  }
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

/** The views' refreshes, numbered in the order they start (WorkIndex and WorkProject loads). */
let refreshClock = 0;

/** A refresh is starting: its number, for settleStatuses when it lands. */
export function startRefresh(): number {
  return ++refreshClock;
}

/** The number of the refresh that started last. */
export function currentRefresh(): number {
  return refreshClock;
}

/**
 * What a row's status line says after an action, kept across refetches: an error, or a lost approval race. `setAt`
 * is the last refresh that keeps it: those already in flight when it was set, and the one its own action asks for
 * next (an action shows its line, then asks for a refresh).
 */
export type RowStatus = ({ text: string } | { race: { documentId: string; read: number } }) & { setAt: number };

/**
 * After the refresh numbered `started` landed with `rows`: a line stays through the refreshes that started before it
 * was set and the one its action asked for; after that an error clears, and a race note stays only while its
 * document still shows a newer version than the one approved. A row that is gone takes its line with it.
 */
export function settleStatuses(status: Map<string, RowStatus>, rows: readonly WorkRowView[], started: number): void {
  for (const [id, st] of [...status]) {
    const row = rows.find((r) => r.id === id);
    if (!row) {
      status.delete(id);
      continue;
    }
    if (started <= st.setAt) continue;
    if ("text" in st) {
      status.delete(id);
      continue;
    }
    const d = row.documents.find((x) => x.id === st.race.documentId);
    if (!d || d.version <= st.race.read) status.delete(id);
  }
}

export interface RowContext {
  api: WorkApi;
  nav: WorkNav;
  /** Rows whose document list is open; kept across refetches. */
  expanded: Set<string>;
  /** Rows whose Archive confirm is open; kept across refetches. */
  confirming?: Set<string>;
  /** Rows' status lines; kept across refetches. */
  status?: Map<string, RowStatus>;
  /** Active rows: Archive (with its confirm) where the viewer may archive. */
  archive?: boolean;
  /** Gone quiet rows: Open, and Archive where the viewer may archive. */
  quiet?: boolean;
  /** The project view: each row is the target of its stage's `#stage-<id>` link. */
  anchors?: boolean;
}

/** The Archive confirm's question for `n` documents. */
export function archiveConfirmText(n: number): string {
  return n === 1
    ? "Archive 1 document? It leaves the index. You can unarchive it from its page."
    : `Archive ${n} documents? They leave the index. You can unarchive them from each document's page.`;
}

/** A same-origin page path with one query parameter set (`?tab=review`, `?step=choose`). */
export function withParam(path: string, name: string, value: string): string {
  const url = new URL(path, "http://x");
  url.searchParams.set(name, value);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The issue key (to the issue view) and the tracker's name beside it. */
export function issueTag(issue: IssueView, nav: WorkNav): HTMLElement {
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

type StatusNext = ({ text: string } | { race: { documentId: string; read: number } }) | null;

/**
 * A row's status line (an action's error, or a lost approval race), kept across refetches in `statuses`. `show` sets
 * it (null clears it) and redraws the line.
 */
export function statusLine(
  row: WorkRowView,
  statuses: Map<string, RowStatus>,
  key: (control: string) => Record<string, string>,
): { el: HTMLElement; show: (next: StatusNext) => void } {
  const el = h("span", { class: "w-error", role: "status" });
  const draw = () => {
    clear(el);
    const st = statuses.get(row.id);
    if (!st) return;
    if ("text" in st) {
      el.textContent = st.text;
      return;
    }
    // A lost race: said once the refetch brought the newer version (as the document page says it), with a way in.
    const d = row.documents.find((x) => x.id === st.race.documentId);
    if (!d || d.version <= st.race.read) return;
    append(
      el,
      raceNote("approve", d.version),
      " ",
      h("a", { attrs: { href: d.pagePath }, data: key(`race-open-${d.id}`) }, "Open"),
    );
  };
  const show = (next: StatusNext) => {
    // Kept by the refreshes in flight now and the one this action asks for next (startRefresh's next number).
    if (next) statuses.set(row.id, { ...next, setAt: currentRefresh() + 1 });
    else statuses.delete(row.id);
    draw();
  };
  draw();
  return { el, show };
}

/**
 * Approve v<n> on one document: the version the row carries; the server refuses it if a newer one came first (a lost
 * race, said on the row's status line). Refreshes either way.
 */
export function approveVersion(
  api: WorkApi,
  nav: WorkNav,
  d: WorkRowView["documents"][number],
  show: (next: StatusNext) => void,
  btn?: HTMLButtonElement,
): void {
  if (btn) btn.disabled = true;
  show(null);
  api.approve(d.id, d.version).then(
    () => nav.refresh(),
    (err: unknown) => {
      if (btn) btn.disabled = false;
      if (err instanceof ApiError && err.code === "document_version_conflict")
        show({ race: { documentId: d.id, read: d.version } });
      else show({ text: workErrorMessage(err) });
      nav.refresh();
    },
  );
}

/** One set (or a document outside a set): title, issue, state, working, agent, waiting on, last change. */
export function renderRow(row: WorkRowView, ctx: RowContext): HTMLLIElement {
  const docsId = `docs-${row.id}`;
  const key = (control: string) => ({ focusKey: `row:${row.id}:${control}` });
  const open = ctx.expanded.has(row.id);
  const confirming = ctx.confirming ?? new Set<string>();
  const { el: status, show: showStatus } = statusLine(row, ctx.status ?? new Map<string, RowStatus>(), key);

  /** Approve v<n> on one document: the version the row carries; the server refuses it if a newer one came first. */
  const approve = (d: WorkRowView["documents"][number], btn: HTMLButtonElement) =>
    approveVersion(ctx.api, ctx.nav, d, showStatus, btn);
  const docActions = (d: WorkRowView["documents"][number]) => {
    const out: HTMLElement[] = [];
    if (d.canApprove) {
      const btn: HTMLButtonElement = h(
        "button",
        {
          type: "button",
          class: "w-approve pill primary",
          data: key(`approve-${d.id}`),
          onClick: () => approve(d, btn),
        },
        icon("approve"),
        verdictLabels(d.version).approve,
      );
      out.push(btn);
    }
    if (d.canOpenReview)
      out.push(
        h(
          "a",
          {
            class: "w-open-review pill neutral",
            attrs: { href: withParam(d.pagePath, "tab", "review") },
            data: key(`review-${d.id}`),
          },
          icon("reviewers"),
          "Open to review",
        ),
      );
    return out.length ? h("span", { class: "w-doc-actions" }, ...out) : null;
  };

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
        docActions(d),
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
  const meta = [row.agentName, relativeTime(row.updatedAt, ctx.nav.now())].filter((x): x is string => !!x);
  const actions = h("div", { class: "w-actions" });
  // The documents Archive takes: every member not archived yet, a rejected option included (the server lists them).
  const toArchive = row.archiveIds;
  const archivable = (ctx.archive || ctx.quiet) && row.canArchive && toArchive.length > 0;

  /** The row's own buttons (or, while its Archive confirm is open, the confirm in their place). */
  const drawActions = () => {
    clear(actions);
    if (archivable && confirming.has(row.id)) {
      drawConfirm();
      return;
    }
    if (ctx.quiet) {
      const first = row.documents[0];
      if (first)
        append(
          actions,
          h("a", { class: "pill neutral", attrs: { href: first.pagePath }, data: key("open") }, icon("page"), "Open"),
        );
    }
    // Choose…: the first option the viewer may choose, its page opened on the choice step.
    // A choosing stage, or a loose option set with an open choice (the server only sets canChoose where one is open).
    const choice = row.documents.find((d) => d.canChoose);
    if (choice)
      append(
        actions,
        h(
          "a",
          {
            class: "pill primary",
            attrs: { href: withParam(choice.pagePath, "step", "choose") },
            data: key("choose"),
          },
          icon("choose"),
          "Choose…",
        ),
      );
    if (archivable)
      append(
        actions,
        h(
          "button",
          {
            type: "button",
            class: "pill neutral",
            data: key("archive"),
            onClick: () => {
              confirming.add(row.id);
              drawActions();
              actions.querySelector<HTMLElement>('[data-focus-key$=":archive-cancel"]')?.focus();
            },
          },
          icon("archive"),
          "Archive",
        ),
      );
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
  };

  /** "Archive 2 documents? …" with Archive and Cancel, in the row; Escape is Cancel. Never a browser dialog. */
  const drawConfirm = () => {
    const cancel = () => {
      confirming.delete(row.id);
      drawActions();
      actions.querySelector<HTMLElement>('[data-focus-key$=":archive"]')?.focus();
    };
    const yes: HTMLButtonElement = h(
      "button",
      {
        type: "button",
        class: "pill primary",
        data: key("archive-confirm"),
        onClick: () => {
          yes.disabled = true;
          no.disabled = true;
          showStatus(null);
          void (async () => {
            try {
              for (const id of toArchive) await ctx.api.archive(id);
            } catch (err) {
              // Some may have archived: say why the rest did not, and show what is left.
              showStatus({ text: workErrorMessage(err) });
            }
            confirming.delete(row.id);
            ctx.nav.refresh();
          })();
        },
      },
      icon("archive"),
      "Archive",
    );
    const no: HTMLButtonElement = h(
      "button",
      { type: "button", class: "pill neutral", data: key("archive-cancel"), onClick: cancel },
      "Cancel",
    );
    const box = h(
      "div",
      { class: "w-confirm", role: "group", aria: { label: "Archive" } },
      h("span", { class: "w-confirm-text" }, archiveConfirmText(toArchive.length)),
      yes,
      no,
    );
    box.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      cancel();
    });
    append(actions, box);
  };

  drawActions();
  return h(
    "li",
    { class: "w-row", ...(ctx.anchors ? { attrs: { id: `stage-${row.id}` } } : {}) },
    h(
      "div",
      { class: "w-head" },
      toggle,
      row.issue ? issueTag(row.issue, ctx.nav) : null,
      // The state model's Work card line, as the server wrote it; the code only picks the colour.
      h("span", { class: `w-state st-${row.state.code}` }, row.state.line),
      row.working ? workingMarker(row.working, ctx.nav.now()) : null,
    ),
    h("div", { class: "w-line" }, h("span", { class: "w-meta muted" }, meta.join(" · ")), actions, status),
    docs,
  );
}

export function renderRows(rows: readonly WorkRowView[], ctx: RowContext): HTMLUListElement {
  return h("ul", { class: "rows" }, ...rows.map((r) => renderRow(r, ctx)));
}

/**
 * A Projects row: name (opens the project view), issue key and tracker, the strip, the project's state line, who has
 * the current stage, last change.
 */
export function renderProjectRow(p: ProjectRowView, nav: WorkNav): HTMLLIElement {
  const meta = [
    p.line,
    p.childProjects?.line ?? null,
    holderText(p.holder, p.working),
    relativeTime(p.updatedAt, nav.now()),
  ].filter((x): x is string => !!x);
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
    renderStrip(p.strip.stages, (href, e) => navClick(nav, href)(e)),
    h("div", { class: "w-meta muted" }, meta.join(" · ")),
  );
}
