/**
 * The work page's shared pieces (spec §2): set rows that expand to their documents, project rows, the tracker
 * name and link, Attach to issue… / Detach as dialogs built into the page (never confirm()/prompt()), in-page links,
 * and keeping focus across redraws.
 *
 * Every server string is set as text (dom.ts h()). A tracker URL is linked only when it parses as http: or https:.
 */
import {
  docFeatureName,
  docLinkText,
  indexStageTitle,
  indexStageTooltip,
  issueViewTitle,
  readableSetName,
  setNameTooltip,
  shortLinkText,
} from "../../core/work/stage-title.js";
import { CURRENT_STAGE_TEXT } from "../../core/work/strip.js";
import { workingDaysBetween } from "../../core/work/waiting-age.js";
import { relativeTime } from "./comments.js";
import { liveTimeEl } from "./time.js";
import { append, clear, h, trapFocus } from "./dom.js";
import { detailBadge } from "./detail-badge.js";
import { icon } from "./icons.js";
import { inputChangedFlag } from "./input-changed-popover.js";
import { kindIcon, kindTitle } from "./kind-icon.js";
import { overflowMenu, type OverflowItem } from "./overflow-menu.js";
import {
  MARK_DONE_DIALOG_TEXT,
  MARK_PROJECT_DONE_DIALOG_TEXT,
  stopDialogText,
  MARK_DONE_REASON_LABEL,
  MARK_DONE_TEXT,
  WORK_STATE_CONTROL_LINES,
  WORK_STATE_OPEN_TEXT,
  workStateControlText,
  type WorkStateScope,
  type MarkDoneScope,
  REOPEN_PROJECT_TEXT,
} from "../../core/work/work-state-wording.js";
import {
  byAgentText,
  doneCountText,
  lastApproveLineText,
  moreInSetText,
  doThisAfterText,
  NEEDS_YOU_TEXT,
  reopenedNoticeText,
  waitingOnText,
  yourTaskText,
  stopWorkResultText,
  finishedWorkResultText,
  nextStageStillWritingText,
  stateToneClass,
  stoppedByText,
  markedDoneByText,
} from "../../core/work/state.js";
import {
  hasReviewWork,
  labelledText,
  stateBadge,
  stateBadgeDetail,
  SUPER_STATE_LABELS,
  WORK_STATE_LABELS,
} from "../../core/documents/review-state.js";
import { approveWithoutNoteText, openRebuiltText, raceNote, runFailedText, verdictLabels } from "./review-model.js";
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

/**
 * Focuses the element with this key, else (for a row control that is gone) the row's toggle; an item of a row's "⋯"
 * menu that is gone (the menu closed on a redraw) falls back to the menu's button first.
 */
export function focusByKey(key: string): boolean {
  const row = /^(row:[^:]+):/.exec(key);
  const menu = /^(row:[^:]+:more)-/.exec(key);
  const el = byKey(key) ?? (menu ? byKey(menu[1]) : null) ?? (row ? byKey(`${row[1]}:toggle`) : null);
  if (!el) return false;
  el.focus();
  return true;
}

/**
 * Runs a redraw of `root` and puts focus back where it was: on the same element when it survived, else on the
 * redrawn element with the same focus key. When the focused row itself left the list (on an index tab a set that is
 * stopped or approved moves to another tab), focus goes to the same control of the row now in its place (or the
 * last row), else that row's toggle, else the selected tab, else `root` when it can take focus, so a keyboard user is
 * never dropped to the top of the page.
 */
export function keepFocus(root: HTMLElement, redraw: () => void): void {
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const inside = !!active && root.contains(active);
  const key = inside ? active.dataset.focusKey : undefined;
  const rowsBefore = inside ? [...root.querySelectorAll<HTMLElement>(".w-row")] : [];
  const rowIndex = active ? rowsBefore.findIndex((r) => r.contains(active)) : -1;
  redraw();
  if (!inside || !active) return;
  if (root.contains(active)) {
    // Survived the redraw (a kept control); moving a node can still drop its focus.
    if (document.activeElement !== active) active.focus();
    return;
  }
  if (key && focusByKey(key)) return;
  const control = key ? /^row:[^:]+:(.+)$/.exec(key)?.[1] : undefined;
  const rows = [...root.querySelectorAll<HTMLElement>(".w-row")];
  const near = rowIndex >= 0 && rows.length > 0 ? rows[Math.min(rowIndex, rows.length - 1)] : undefined;
  // Only a control that can take focus: an item in the near row's closed ⋯ menu is hidden, and focusing it would
  // drop focus to the page body.
  const inRow = (suffix: string) => {
    const el = near?.querySelector<HTMLElement>(`[data-focus-key$="${CSS.escape(`:${suffix}`)}"]`) ?? null;
    return el && !el.closest("[hidden]") ? el : null;
  };
  const target =
    (control ? inRow(control) : null) ??
    inRow("toggle") ??
    document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (target) {
    target.focus();
    return;
  }
  if (root.tabIndex >= 0) root.focus();
}

// ---- dialogs ------------------------------------------------------------------

class WorkInputError extends Error {
  override name = "WorkInputError";
}

/**
 * A modal dialog built into the page: a heading, a body, and a form whose submit runs `onSubmit`. A rejected
 * `onSubmit` shows its fixed message in the dialog's alert line and keeps it open. An `onSubmit` that resolves with a
 * text shows it in place of the form, with Close; otherwise the dialog closes. On close, focus goes back to the
 * opener, or to the control with the opener's focus key when a refresh redrew it.
 */
function openDialog(opts: {
  title: string;
  body: (HTMLElement | string)[];
  submitLabel: string;
  danger?: boolean;
  onSubmit: () => Promise<string | void>;
}): HTMLDialogElement {
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const openerKey = opener?.dataset.focusKey;
  const titleId = `dlg-${Math.random().toString(36).slice(2, 10)}`;
  const alert = h("p", { class: "dlg-error", role: "alert" });
  // Pills, as the Review panel's steps (#721 4f): Cancel neutral, a danger action in the tonal red.
  const submit = h("button", { type: "submit", class: opts.danger ? "pill danger" : "pill primary" }, opts.submitLabel);
  const cancel = h("button", { type: "button", class: "pill neutral" }, "Cancel");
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
    opts.onSubmit().then(
      (result) => {
        if (typeof result !== "string") return close();
        // The outcome, then Close: the form's work is done.
        const done = h("button", { type: "button", class: "pill primary", onClick: close }, "Close");
        form.replaceWith(
          h(
            "div",
            { class: "dlg-form" },
            h("p", { class: "dlg-result", role: "status" }, result),
            h("div", { class: "dlg-actions" }, done),
          ),
        );
        done.focus();
      },
      (err: unknown) => {
        submit.disabled = false;
        alert.textContent = err instanceof WorkInputError ? err.message : workErrorMessage(err);
      },
    );
  });
  document.body.append(dialog);
  dialog.showModal();
  // Its first field, else Cancel: never the confirm button, so Enter never confirms it by accident (#721 4f).
  (dialog.querySelector<HTMLElement>("input, textarea, select") ?? cancel).focus();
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
      h("p", { class: "dlg-what" }, rowDisplayName(row)),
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
        h("b", {}, rowDisplayName(row)),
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

/**
 * What a stop did to the work's runs (#721): "2 runs stopped; 1 you can't stop is still running." The runs the person
 * could not stop (stop_run's rule) or whose stop failed are still running.
 */
export function stopRunsText(runsStopped: number, runsNotStopped: number): string {
  // The one wording, shared with stop_work (#721 E9, R6-1): what stopping means, then what it did to the runs.
  return stopWorkResultText(runsStopped, runsNotStopped);
}

/**
 * Park or Stop the work: a reason is required (at most 500 characters). Unpark and Reopen (openWorkButton) need none.
 * `target` is a set, or an issue and every set linked to it. Never a browser prompt().
 */
export function workStateDialog(
  api: WorkApi,
  target: { setId: string } | { workItemId: string },
  state: "parked" | "stopped",
  name: string,
  done: () => void,
  /** The work is its project's last stage still open (row.stopEndsProject): the Stop dialog says it ends the project. */
  endsProject = false,
): void {
  const word = state === "parked" ? "Park" : "Stop";
  const inputId = `reason-${Math.random().toString(36).slice(2, 8)}`;
  const reason: HTMLTextAreaElement = h("textarea", {
    attrs: { id: inputId, rows: "3", maxlength: String(MAX_REASON) },
    aria: { describedby: `${inputId}-hint` },
  });
  openDialog({
    title: `${word} the work`,
    body: [
      h("p", { class: "dlg-what" }, name),
      h(
        "p",
        {},
        state === "parked"
          ? "Parked work asks no one and starts no new runs; runs already going finish. It stays in your active lists until a person unparks it."
          : // An issue's Stop is the whole project's (#721 R15 1.4, D7).
            stopDialogText(endsProject || "workItemId" in target),
      ),
      h("label", { attrs: { for: inputId } }, "Why (required)"),
      reason,
      h("p", { class: "muted dlg-hint", attrs: { id: `${inputId}-hint` } }, `At most ${MAX_REASON} characters.`),
    ],
    submitLabel: word,
    // Stop is the one to think twice about; Park is undone by Unpark, so it is not red (#721 step C).
    danger: state === "stopped",
    onSubmit: async () => {
      if (!reasonOk(reason.value))
        throw new WorkInputError(workErrorMessage(new ApiError("work_reason_required", 400)));
      const result = await api.workState(target, state, reason.value.trim());
      done();
      // A stop says what it did to the work's runs.
      if (state === "stopped") return stopRunsText(result.runsStopped ?? 0, result.runsNotStopped ?? 0);
    },
  });
}

// ---- rows ---------------------------------------------------------------------

/**
 * The document's badge in a row's list: core's state wording (an agent's close names the agent), then its loop label
 * ("Finished by author — QA: Fail").
 */
export function docBadgeText(
  d: Pick<
    WorkRowView["documents"][number],
    "state" | "label" | "statusPage" | "acceptedByAgent" | "partOf" | "changesWaiting" | "carried"
  > & { stateLabel?: string | null },
): string {
  if (d.statusPage) return "Status";
  // The one state line's label (#721 proposal 2), its loop label included; older payloads are worded here.
  if (d.stateLabel) return d.stateLabel;
  const text = stateBadge(d.state, {
    acceptedByAgent: d.acceptedByAgent ?? null,
    partOf: d.partOf ?? null,
    changesWaiting: d.changesWaiting === true,
    carried: d.carried === true,
  });
  return labelledText(text, d.label);
}

/**
 * The row's meta line leads with who the work waits on, people first (core's waitingOnText). The row's own agent is
 * named once, at the end (byAgentText), so the line leaves out "With <that agent>".
 */
export function waitingLine(row: Pick<WorkRowView, "waitingOn" | "waitingFor" | "agentName">): string | null {
  const text = row.waitingFor ? waitingOnText(row.waitingFor, { author: row.agentName }) : row.waitingOn;
  return text || null;
}

/** A wait in working days as words: "today", "1 day", "9 days" (null: nothing waits). */
/**
 * Working days that passed since the row was read (`readAt`) until `at`, in the viewer's own time zone (#721 R16 P9): a
 * waiting age keeps counting while the page stays open overnight. The server counts the age itself in the router's
 * zone; this only adds what passed since.
 */
function daysSince(readAt: number, at: number): number {
  return workingDaysBetween(new Date(readAt), new Date(at), Intl.DateTimeFormat().resolvedOptions().timeZone);
}

export function waitingDays(days: number | null): string | null {
  if (days === null) return null;
  return days <= 0 ? "today" : `${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * The document's badge as an element: docBadgeText, with an agent's level and tier (core's stateBadgeDetail) read
 * after it and shown on hover (detailBadge).
 */
export function docBadge(
  d: Pick<
    WorkRowView["documents"][number],
    "state" | "label" | "statusPage" | "acceptedByAgent" | "partOf" | "changesWaiting" | "carried"
  > & { stateLabel?: string | null; stateDetail?: string },
  className: string,
): HTMLSpanElement {
  // A brief handed to its router says what the hand-off did, never Finished's "didn't go through review" (#721 E-3).
  const detail = d.statusPage ? null : (d.stateDetail ?? stateBadgeDetail(d.state, d.acceptedByAgent));
  return detailBadge(className, docBadgeText(d), detail);
}

/**
 * The row's age slot: how long its oldest Waiting document has waited, in working days (null: none waits). A row
 * whose own state is Waiting (or Choosing) reads "Waiting · 3 days"; any other row (Working, say, with one document
 * in review) names the documents it is counting, "1 waiting · 3 days", so the slot never contradicts the row's state.
 */
export function waitingAgeText(
  days: number | null,
  row: { waiting: boolean; waitingDocs: number } = { waiting: true, waitingDocs: 1 },
): string | null {
  const age = waitingDays(days);
  if (age === null) return null;
  return row.waiting ? `${SUPER_STATE_LABELS.waiting} · ${age}` : `${row.waitingDocs} waiting · ${age}`;
}

/**
 * The age slot of a row (waitingAgeText): none for parked or stopped work, which waits on no one, nor under a day.
 */
export function rowAgeText(row: Pick<WorkRowView, "workState" | "waitingDays" | "state" | "documents">): string | null {
  // Under a day the meta line's last-change time ("1m") already says it: no "today" beside it (#721 RW).
  if (row.workState || (row.waitingDays !== null && row.waitingDays <= 0)) return null;
  return waitingAgeText(row.waitingDays, {
    waiting: row.state.tone === "review" || row.state.tone === "choose",
    waitingDocs: Math.max(1, row.documents.filter((d) => d.waitingDays !== null).length),
  });
}

/** The class of a row's `li`: an overdue row (past its router's threshold) and a parked or stopped one are marked. */
export function rowClass(row: Pick<WorkRowView, "overdue" | "workState">): string {
  return ["w-row", row.overdue ? "overdue" : "", row.workState ? `work-${row.workState}` : ""]
    .filter(Boolean)
    .join(" ");
}

/**
 * "2 of 3 done": the strip's progress (ended documents, core doneCountText), never "approved". Null when nothing is
 * counted, nothing is done yet (no zero count beside the state), or the stage has ended (#721 R7-7: counts only while
 * a stage is open; an ended stage reads Done alone).
 */
export function doneText(state: Pick<WorkRowView["state"], "progress"> & { done?: boolean }): string | null {
  return state.done !== true && state.progress.total > 0 && state.progress.approved > 0
    ? doneCountText(state.progress.approved, state.progress.total)
    : null;
}

/**
 * Parked or stopped: "Parked", or "Parked with PROJ-1" when the issue parked the set (it keeps no reason of its own),
 * and the reason: the set's own, else the issue's. Null for active work.
 */
export function workStateText(
  row: Pick<WorkRowView, "workState" | "workStateReason" | "parkedWith">,
): { head: string; reason: string | null } | null {
  if (!row.workState) return null;
  const word = WORK_STATE_LABELS[row.workState];
  if (row.parkedWith) return { head: `${word} with ${row.parkedWith.key}`, reason: row.parkedWith.reason };
  return { head: word, reason: row.workStateReason };
}

/**
 * A small icon button (Pin): the icon alone, the action as its accessible name and its tooltip.
 * `pressed` makes it a toggle (aria-pressed).
 */
export function iconButton(opts: {
  icon: SVGSVGElement;
  label: string;
  focusKey: string;
  pressed?: boolean;
  className?: string;
  onClick: () => void;
}): HTMLButtonElement {
  return h(
    "button",
    {
      type: "button",
      class: `icon-only w-icon-btn${opts.className ? ` ${opts.className}` : ""}`,
      title: opts.label,
      aria: { label: opts.label, ...(opts.pressed !== undefined ? { pressed: String(opts.pressed) } : {}) },
      data: { focusKey: opts.focusKey },
      onClick: opts.onClick,
    },
    opts.icon,
  );
}

/**
 * Park… and Stop… (the set row's, and the issue's on its page): the icon followed by its label, each opening its
 * reason dialog, with one short line under it saying what it does and how it is undone (#721 D3), so the two read as
 * different. The label is the accessible name; what the control does (core work-state-wording.ts, one source for
 * rows and the issue) is its tooltip and its accessible description.
 */
export function parkStopButtons(
  focusKey: (control: "park" | "stop") => string,
  open: (state: "parked" | "stopped") => void,
  scope: WorkStateScope = "set",
): HTMLElement[] {
  const button = (state: "parked" | "stopped", control: "park" | "stop") => {
    const { label, help } = workStateControlText(scope, state);
    const btn = h(
      "button",
      {
        type: "button",
        class: `w-icon-btn w-labeled-btn w-${control}`,
        title: help,
        aria: { label, description: help },
        data: { focusKey: focusKey(control) },
        onClick: () => open(state),
      },
      icon(control),
      h("span", { class: "w-btn-label" }, label),
    );
    return h(
      "span",
      { class: `w-work-control w-work-control-${control}` },
      btn,
      h("span", { class: "w-control-note muted", aria: { hidden: "true" } }, WORK_STATE_CONTROL_LINES[state]),
    );
  };
  return [button("parked", "park"), button("stopped", "stop")];
}

/**
 * The control that clears a park or a stop (the "open" work-state action), on a set row and on an issue's page:
 * Unpark (secondary, a play icon, with what it does as its tooltip and accessible description) for parked work,
 * Reopen (primary) for stopped work. Its words come from core work-state-wording.ts.
 */
export function openWorkButton(
  state: "parked" | "stopped" | "completed",
  focusKey: string,
  onClick: () => void,
  /** In a list (a row): a quiet pill, so a list of ended work never fills with primaries (critic round 14). */
  inList = false,
  /** Its own words, where the scope needs saying ("Reopen project", #721 4f). */
  labelText?: string,
): HTMLButtonElement {
  const { label: stateLabel, help } = WORK_STATE_OPEN_TEXT[state];
  const label = state === "parked" ? stateLabel : (labelText ?? stateLabel);
  return h(
    "button",
    {
      type: "button",
      class: state === "parked" ? "pill neutral" : inList ? "pill" : "pill primary",
      ...(help ? { title: help, aria: { description: help } } : {}),
      data: { focusKey },
      onClick,
    },
    icon(state === "parked" ? "play" : "reopen"),
    label,
  );
}

/**
 * Mark done (#721 recovery 4), on a set row ("Mark done") and an issue's page ("Mark project done"): opens its dialog,
 * whose reason is optional. Offered only where the server lets it apply (canComplete).
 */
export function markDoneButton(
  scope: MarkDoneScope,
  focusKey: string,
  onClick: () => void,
  /** At the project page's head: a whole pill there; quiet on rows and cards, beside live work (#721 step C). */
  pageHead = false,
): HTMLButtonElement {
  const { label, help } = MARK_DONE_TEXT[scope];
  return h(
    "button",
    {
      type: "button",
      // A project's wrap-up is a whole pill at its page's head (#721 4f); rows and cards keep the quiet labelled icon.
      class: pageHead ? "pill neutral w-mark-done" : "w-icon-btn w-labeled-btn w-mark-done",
      title: help,
      aria: { label, description: help },
      data: { focusKey },
      onClick,
    },
    icon("finish"),
    h("span", { class: "w-btn-label" }, label),
  );
}

/**
 * The Mark done dialog: an optional reason, then Finished. Mark project done (an issue or work with no issue) is the
 * whole project's wrap-up (#721 R6-1): its dialog says so, and its result what it did to the runs still going.
 */
export function markDoneDialog(
  api: WorkApi,
  target: { setId: string } | { workItemId: string } | { work: string },
  name: string,
  scope: MarkDoneScope,
  done: () => void,
  /** The agent still writing a next stage this set's router started (row.nextStageWriter, #721 I5). */
  nextStageWriter?: string,
): void {
  const inputId = `reason-${Math.random().toString(36).slice(2, 8)}`;
  const reason: HTMLTextAreaElement = h("textarea", {
    attrs: { id: inputId, rows: "3", maxlength: String(MAX_REASON) },
    aria: { describedby: `${inputId}-hint` },
  });
  openDialog({
    title: MARK_DONE_TEXT[scope].label,
    body: [
      h("p", { class: "dlg-what" }, name),
      h("p", {}, scope === "set" ? MARK_DONE_DIALOG_TEXT : MARK_PROJECT_DONE_DIALOG_TEXT),
      ...(nextStageWriter ? [h("p", { class: "dlg-next-stage" }, nextStageStillWritingText())] : []),
      h("label", { attrs: { for: inputId } }, MARK_DONE_REASON_LABEL),
      reason,
      h("p", { class: "muted dlg-hint", attrs: { id: `${inputId}-hint` } }, `At most ${MAX_REASON} characters.`),
    ],
    submitLabel: MARK_DONE_TEXT[scope].label,
    onSubmit: async () => {
      const why = reason.value.trim();
      const result = await api.workState(target, "completed", why ? why : undefined);
      done();
      // The project's wrap-up says it is Finished, and what it did to the runs still going.
      if (scope !== "set") return finishedWorkResultText(result.runsStopped ?? 0, result.runsNotStopped ?? 0);
    },
  });
}

/** A meta line: its texts, then the last change as a `<time>` (relativeTime, the exact time on hover), " · " between. */
function metaLine(parts: (string | null)[], updatedAt: string, now: number): (string | HTMLElement)[] {
  const out: (string | HTMLElement)[] = [];
  for (const part of parts) if (part) out.push(part, " · ");
  out.push(liveTimeEl(updatedAt, relativeTime, { now }));
  return out;
}

/** The longest reason Park and Stop take (the server's MAX_WORK_STATE_REASON_CHARS). */
export const MAX_REASON = 500;

/** Whether a reason can be sent: not empty, at most MAX_REASON characters. */
export const reasonOk = (reason: string): boolean => reason.trim() !== "" && reason.trim().length <= MAX_REASON;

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

/** The strip's Current stage, on its card (#721 R16 P12): an open project's, never a done, stopped or ended stage. */
function isCurrentStage(row: WorkRowView, ctx: RowContext): boolean {
  return (
    row.kind === "set" &&
    !!ctx.currentStage &&
    ctx.currentStage === row.id &&
    ctx.projectReopen !== true &&
    row.workState !== "stopped" &&
    row.workState !== "completed" &&
    !row.state.done
  );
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
  /**
   * The issue view (#721): a set with a stage label is titled by it, the set name beside it as muted secondary text
   * and in the title's tooltip. Elsewhere the set name stays the title and the stage is a chip after it.
   */
  stageTitles?: boolean;
  /** Waiting for me: the row leads with the viewer's task and their own documents (asksYou). */
  mine?: boolean;
  /** The issue view: each document gets Pin or Unpin on this issue. */
  pin?: { workItemId: string; pinned: ReadonlySet<string> };
  /** The issue view: a title without the name prefix the page shows once (shared-prefix.ts). Absent: titles as stored. */
  displayTitle?: (title: string) => string;
  /**
   * The project page of an ended project: its title row's Reopen project is the one reopen (#721 R15 1.4, D7), so its
   * stage rows offer none.
   */
  projectReopen?: boolean;
  /**
   * The project page: the set the strip marks Current (#721 R16 P12). Its card shows the same "Current" pill after its
   * state chip, unless the project has ended or the stage is done or stopped.
   */
  currentStage?: string | null;
}

/**
 * Archive is held back while the work still needs someone: a document is Waiting (a status page never waits), or the
 * latest run failed.
 */
export function archiveHeld(row: Pick<WorkRowView, "documents" | "runFailed">): boolean {
  return row.runFailed !== null || row.documents.some((d) => !d.statusPage && d.superState === "waiting");
}

/** The Archive confirm's question for `n` documents. */
export function archiveConfirmText(n: number): string {
  return n === 1
    ? "Archive 1 document? It leaves the index. You can unarchive it from its page."
    : `Archive ${n} documents? They leave the index. You can unarchive them from each document's page.`;
}

/** A same-origin page path with one query parameter set (`?tab=review`, `?step=choose`). */
function withParam(path: string, name: string, value: string): string {
  const url = new URL(path, "http://x");
  url.searchParams.set(name, value);
  return `${url.pathname}${url.search}${url.hash}`;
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

/**
 * A stage-titled row's title on the work index: the feature first, the set name (less a trailing repeat of the stage)
 * in the title's weight, then " · " and the stage muted ("ux1-order-notes-for-couriers · Critique"); the stage alone
 * when the name only repeats it. The tooltip gives the stage and the full set name; a screen reader hears the full set
 * name after the visible text, and the search still matches it (the row's title is unchanged).
 */
function indexTitle(
  t: { stage: string; setName: string | null },
  fullName: string,
  feature: string | null = null,
): HTMLElement[] {
  return [
    h(
      "span",
      {
        class: "w-title",
        // Work started from a brief is named by its project (#721 R15 3.3): the slug is never read out or shown.
        title: feature ? `Stage: ${t.stage} · Project: ${feature}` : indexStageTooltip(t.stage, fullName),
      },
      t.setName ? readableSetName(t.setName) : t.stage,
    ),
    ...(t.setName ? [h("span", { class: "w-set-name muted" }, `· ${t.stage}`)] : []),
    ...(feature ? [] : [h("span", { class: "sr-only" }, `, Set: ${fullName}`)]),
  ];
}

/**
 * A row's name as people read it, for dialogs (#721 step C): the Work index's name, the feature with its stage for work
 * started from a brief, else the set name with its slug as words.
 */
export function rowDisplayName(row: Pick<WorkRowView, "title" | "stage" | "feature">): string {
  if (row.feature) return row.stage ? `${row.feature} · ${row.stage}` : row.feature;
  return readableSetName(row.title);
}

/** One set (or a document outside a set): title, issue, state, working, agent, waiting on, last change. */
export function renderRow(row: WorkRowView, ctx: RowContext): HTMLLIElement {
  const docsId = `docs-${row.id}`;
  const titled = ctx.stageTitles ? issueViewTitle(row) : { title: row.title, setName: null };
  // The work index tabs: a set with a stage leads with it, then its name without a trailing repeat of the stage.
  // Work started from a brief leads with the brief's name (#721 proposal 1), never the set's slug.
  const staged = ctx.stageTitles ? null : indexStageTitle(row);
  const indexed = ctx.stageTitles
    ? null
    : row.feature
      ? { stage: staged?.stage ?? row.feature, setName: staged ? row.feature : null }
      : staged;
  /**
   * The set name shown beside a stage label, less the page's shared prefix; none when it only repeats the label
   * ("Design" beside "design"), compared ignoring case and separators. The full name is in the title's tooltip.
   */
  // A set name shows its slug as words (#721 D1); the tooltip keeps it as stored.
  const shownName = ctx.displayTitle ?? readableSetName;
  const sameWords = (a: string, b: string) =>
    a
      .toLowerCase()
      .split(/[\s\-_.:/]+/)
      .filter(Boolean)
      .join(" ") ===
    b
      .toLowerCase()
      .split(/[\s\-_.:/]+/)
      .filter(Boolean)
      .join(" ");
  // On the issue view, the set name beside its stage, less the page's shared prefix, drops a trailing repeat of the
  // stage; on a project named after its brief there is none, as the page already names the feature (#721 step C).
  const shownFull = titled.setName && !(ctx.stageTitles && row.feature) ? shownName(titled.setName) : null;
  const staged2 = shownFull && row.stage ? indexStageTitle({ title: shownFull, stage: row.stage }) : null;
  const besideStage = staged2 ? staged2.setName : shownFull;
  const secondaryName = besideStage && !sameWords(besideStage, titled.title) ? besideStage : null;
  const key = (control: string) => ({ focusKey: `row:${row.id}:${control}` });
  const open = ctx.expanded.has(row.id);
  const confirming = ctx.confirming ?? new Set<string>();
  const statuses = ctx.status ?? new Map<string, RowStatus>();
  const shown = ctx.displayTitle ?? readableSetName;
  const status = h("span", { class: "w-error", role: "status" });
  const showStatus = (next: ({ text: string } | { race: { documentId: string; read: number } }) | null) => {
    // Kept by the refreshes in flight now and the one this action asks for next (startRefresh's next number).
    if (next) statuses.set(row.id, { ...next, setAt: currentRefresh() + 1 });
    else statuses.delete(row.id);
    drawStatus();
  };
  const drawStatus = () => {
    clear(status);
    const st = statuses.get(row.id);
    if (!st) return;
    if ("text" in st) {
      status.textContent = st.text;
      return;
    }
    // A lost race: said once the refetch brought the newer version (as the document page says it), with a way in.
    const d = row.documents.find((x) => x.id === st.race.documentId);
    if (!d || d.version <= st.race.read) return;
    append(
      status,
      raceNote("approve", d.version),
      " ",
      h("a", { attrs: { href: d.pagePath }, data: key(`race-open-${d.id}`) }, "Open"),
    );
  };

  /** Approve v<n> on one document: the version the row carries; the server refuses it if a newer one came first. */
  const approve = (d: WorkRowView["documents"][number], btn: HTMLButtonElement) => {
    btn.disabled = true;
    showStatus(null);
    ctx.api.approve(d.id, d.version).then(
      () => ctx.nav.refresh(),
      (err: unknown) => {
        btn.disabled = false;
        if (err instanceof ApiError && err.code === "document_version_conflict")
          showStatus({ race: { documentId: d.id, read: d.version } });
        else showStatus({ text: workErrorMessage(err) });
        ctx.nav.refresh();
      },
    );
  };
  const docActions = (d: WorkRowView["documents"][number]) => {
    const out: HTMLElement[] = [];
    // Reading comes first: Open to review is the primary (filled) action, Approve the secondary one beside it (#721).
    // Only where there is review work: a Closed or Archived document's title link is enough.
    const openReview = d.canOpenReview && hasReviewWork(d.state);
    if (openReview)
      out.push(
        h(
          "a",
          {
            class: "w-open-review pill primary",
            attrs: { href: withParam(d.pagePath, "tab", "review") },
            data: key(`review-${d.id}`),
          },
          icon("reviewers"),
          "Open to review",
        ),
      );
    if (d.canApprove && d.approveHandsTo) {
      // The last verdict owed on a routed document: the note should reach the router with it (#721 LN), so Approve
      // opens the document at its note box, beside "Approve and hand to <router>" (#721 R7-3), instead of approving here.
      out.push(
        h(
          "a",
          {
            class: `w-approve pill ${openReview ? "neutral" : "primary"}`,
            attrs: {
              href: withParam(d.pagePath, "step", "approve"),
              title: lastApproveLineText(d.approveHandsTo),
            },
            data: key(`approve-${d.id}`),
          },
          icon("approve"),
          `${verdictLabels(d.version).approve}…`,
        ),
      );
    } else if (d.canApprove) {
      const btn: HTMLButtonElement = h(
        "button",
        {
          type: "button",
          // Primary only when there is no Open to review beside it.
          class: `w-approve pill ${openReview ? "neutral" : "primary"}`,
          title: approveWithoutNoteText(d.version),
          data: key(`approve-${d.id}`),
          onClick: () => approve(d, btn),
        },
        icon("approve"),
        verdictLabels(d.version).approve,
      );
      out.push(btn);
    }
    return out.length ? h("span", { class: "w-doc-actions" }, ...out) : null;
  };

  /**
   * Pin or Unpin on the issue (the issue view only, from the page's pins list): an icon toggle, an outline pin
   * ("Pin") or a filled one ("Unpin", pressed). The server decides who may.
   */
  const pinControl = (d: WorkRowView["documents"][number]) => {
    const pin = ctx.pin;
    if (!pin || d.statusPage) return null;
    const pinned = pin.pinned.has(d.id);
    const label = pinned ? "Unpin" : "Pin";
    const glyph = icon("pin");
    if (pinned) glyph.setAttribute("fill", "currentColor");
    const btn = iconButton({
      icon: glyph,
      label,
      pressed: pinned,
      className: "w-pin",
      focusKey: key(`pin-${d.id}`).focusKey,
      onClick: () => {
        btn.disabled = true;
        showStatus(null);
        ctx.api.pin(d.id, pin.workItemId, !pinned).then(
          () => ctx.nav.refresh(),
          (err: unknown) => {
            btn.disabled = false;
            showStatus({ text: workErrorMessage(err) });
          },
        );
      },
    });
    return btn;
  };

  /**
   * A document's Dismiss flag, from its Input changed popover (a person with write access: the server decides). On
   * success focus goes to `focusKeyAfter` (the document's title link, or the row's toggle) before the redraw, which
   * keeps it there; a refusal is said in the row's status line.
   */
  const dismissFlag = (documentId: string, focusKeyAfter: string) => () => {
    showStatus(null);
    return ctx.api.clearInputChange(documentId).then(
      () => {
        document.querySelector<HTMLElement>(`[data-focus-key="${focusKeyAfter}"]`)?.focus({ preventScroll: true });
        ctx.nav.refresh();
      },
      (err: unknown) => {
        showStatus({ text: workErrorMessage(err) });
        throw err;
      },
    );
  };

  /** Input changed on one document: the chip, with Dismiss flag in its popover's footer. */
  const docInputChanged = (d: WorkRowView["documents"][number]) =>
    h(
      "span",
      { class: "w-flag w-flag-input" },
      inputChangedFlag({
        target: { documentId: d.id },
        load: (target) => ctx.api.inputChanges(target),
        now: () => ctx.nav.now(),
        focusKey: `row:${row.id}:inputs-${d.id}`,
        count: d.inputChangeCount,
        dismiss: dismissFlag(d.id, `row:${row.id}:doc-${d.id}`),
      }),
    );

  // Waiting for me leads with the viewer's own documents: they come first and always show; the rest of the set
  // folds under "N more in this set" (the row's toggle opens them too).
  const own = row.documents.filter((d) => d.asksYou);
  const lead = !!ctx.mine && own.length > 0;
  const others = lead ? row.documents.filter((d) => !d.asksYou) : [];
  const ordered = lead ? [...own, ...others] : row.documents;
  const folded: HTMLElement[] = [];
  // On the work index a document link leads with its feature (#721 FN): "<feature> · <title>" unless the title holds it.
  const feature = ctx.stageTitles ? null : docFeatureName(row);
  const docItem = (d: WorkRowView["documents"][number]) => {
    // "<feature> · <title>" (#721 FN), cut to LINK_TEXT_CHARS; the whole text is the tooltip and the label.
    const full = ctx.stageTitles ? d.title : docLinkText(feature, d.title);
    const label = ctx.stageTitles ? shown(d.title) : shortLinkText(full);
    const li = h(
      "li",
      { class: d.asksYou ? "needs-you" : lead ? "w-doc-other" : "" },
      h(
        "a",
        {
          attrs: {
            href: d.pagePath,
            title: kindTitle(d.kind, full),
            ...(label !== full ? { "aria-label": full } : {}),
          },
          data: { focusKey: `row:${row.id}:doc-${d.id}` },
        },
        kindIcon(d.kind),
        label,
      ),
      d.asksYou ? h("span", { class: "w-needs-you" }, NEEDS_YOU_TEXT) : null,
      h(
        "span",
        { class: "w-doc-badges" },
        docBadge(d, `w-doc-state st-${d.state}${d.statusPage ? " status-page" : ""}`),
        h("span", { class: "badge" }, `v${d.version}`),
      ),
      d.inputChanged ? docInputChanged(d) : null,
      docActions(d),
      pinControl(d),
    );
    if (lead && !d.asksYou) folded.push(li);
    return li;
  };
  const items = ordered.map(docItem);
  const rejected =
    row.rejectedCount > 0
      ? h(
          "li",
          { class: "muted w-rejected" },
          row.rejectedCount === 1 ? "1 rejected alternative" : `${row.rejectedCount} rejected alternatives`,
        )
      : null;
  if (lead && rejected) folded.push(rejected);
  const moreButton: HTMLButtonElement | null =
    lead && others.length > 0
      ? h(
          "button",
          {
            type: "button",
            class: "link w-more-docs",
            aria: { expanded: String(open), controls: docsId },
            data: key("more-docs"),
            onClick: () => setOpen(!ctx.expanded.has(row.id)),
          },
          moreInSetText(others.length),
        )
      : null;
  const docs = h(
    "ul",
    { class: "w-docs", hidden: !open && !lead, attrs: { id: docsId } },
    ...items,
    rejected,
    moreButton ? h("li", { class: "w-more-docs-item" }, moreButton) : null,
  );
  for (const li of folded) li.hidden = !open;
  /** Opens or closes the row's documents (on Waiting for me, the ones folded under the viewer's own). */
  const setOpen = (now: boolean) => {
    if (now) ctx.expanded.add(row.id);
    else ctx.expanded.delete(row.id);
    toggle.setAttribute("aria-expanded", String(now));
    moreButton?.setAttribute("aria-expanded", String(now));
    if (moreButton) moreButton.hidden = now;
    if (lead) for (const li of folded) li.hidden = !now;
    else docs.hidden = !now;
  };
  if (moreButton) moreButton.hidden = open;
  /**
   * The issue view's title: a stage label is shown as it is (it is already short); the set name beside it, and a plain
   * title, lose the page's shared prefix (displayTitle), with the full set name in the tooltip.
   */
  const issueTitle = (): HTMLElement[] => [
    h(
      "span",
      { class: "w-title", ...(titled.setName ? { title: setNameTooltip(titled.setName) } : {}) },
      titled.setName ? titled.title : shown(titled.title),
    ),
    ...(secondaryName ? [h("span", { class: "w-set-name muted" }, secondaryName)] : []),
  ];
  const toggle = h(
    "button",
    {
      type: "button",
      class: "w-toggle",
      aria: { expanded: String(open), controls: docsId },
      // The title beside it is the document link: the toggle is named by the row's full title.
      attrs: { title: row.title, "aria-label": row.title },
      data: key("toggle"),
      onClick: () => setOpen(!ctx.expanded.has(row.id)),
    },
    row.kind === "document" ? kindIcon(row.documents[0]?.kind) : null,
  );
  // The title is a link to the row's document: a lone document's own page, a set's first document asking the viewer,
  // else its first document. The toggle beside it shows the set's documents.
  const target = own[0] ?? row.documents.find((d) => !d.statusPage) ?? row.documents[0];
  const titleParts = indexed ? indexTitle(indexed, row.title, row.feature ?? null) : issueTitle();
  const titleLink = target?.pagePath
    ? h(
        "a",
        {
          class: "w-title-link",
          attrs: { href: target.pagePath },
          data: key("title"),
          onClick: navClick(ctx.nav, target.pagePath),
        },
        ...titleParts,
      )
    : h("span", { class: "w-title-link" }, ...titleParts);
  /** On Waiting for me, the row's summary is the viewer's task: "Your review · Checkout UI build notes · 9 days". */
  const task =
    ctx.mine && row.ask
      ? (() => {
          const days = own.reduce<number | null>(
            (a, d) => (d.waitingDays === null ? a : Math.max(a ?? 0, d.waitingDays)),
            null,
          );
          // Under a day the meta line's last-change time already says it: no "today" beside it (#721 RW).
          const waited = days ?? row.waitingDays;
          const ageText = waited !== null && waited > 0 ? waitingDays(waited) : null;
          const ageCls = `w-age${row.overdue ? " overdue" : ""}`;
          return h(
            "span",
            { class: "w-task" },
            // The task opens the document it names (#721 R7-5): the whole card's text leads somewhere.
            own[0]?.pagePath
              ? h(
                  "a",
                  {
                    class: "w-task-link",
                    attrs: { href: own[0].pagePath },
                    onClick: navClick(ctx.nav, own[0].pagePath),
                  },
                  yourTaskText(
                    row.ask,
                    own.map((d) => d.title),
                  ),
                )
              : yourTaskText(
                  row.ask,
                  own.map((d) => d.title),
                ),
            ageText ? " · " : null,
            ageText
              ? row.waitingSince
                ? liveTimeEl(
                    row.waitingSince,
                    (_iso, at) => waitingDays(waited! + daysSince(ctx.nav.now(), at)) ?? "",
                    {
                      class: ageCls,
                      titlePrefix: "Waiting since",
                      now: ctx.nav.now(),
                    },
                  )
                : h("span", { class: ageCls }, ageText)
              : null,
          );
        })()
      : null;
  const meta = metaLine(
    [waitingLine(row), doneText(row.state), row.agentName ? byAgentText(row.agentName) : null],
    row.updatedAt,
    ctx.nav.now(),
  );
  // The task carries the age on Waiting for me.
  const age = task ? null : rowAgeText(row);
  const parked = workStateText(row);
  // Ended work (stopped or marked done) says its end once (#721 D-R16-4): the chip names it, and one line says who and
  // why, in the decision line's place ("Marked done by Dana Owner: shipped."); no flag repeats the chip. An ended
  // project's page says the stop reason once, under its strip (#721 R15 1.8): not again on each row. Stopped through
  // its issue keeps the flag, which names the issue.
  const endedHere = (row.workState === "stopped" || row.workState === "completed") && !row.parkedWith;
  const endLine =
    !endedHere || ctx.projectReopen
      ? null
      : row.workState === "stopped"
        ? stoppedByText(row.workStateBy, row.workStateReason)
        : markedDoneByText(row.workStateBy, row.workStateReason);
  /** The marks under the head: Parked with its reason, Input changed, Run failed, spot checks. */
  const marks = h("div", { class: "w-marks" });
  if (parked && !endedHere)
    append(
      marks,
      h(
        "p",
        { class: `w-flag w-flag-${row.workState}`, data: { workState: row.workState ?? "" } },
        icon(row.workState === "stopped" ? "stop" : row.workState === "completed" ? "finish" : "park"),
        h("b", {}, parked.head),
        parked.reason && !(ctx.projectReopen && row.workState !== "parked")
          ? h("span", { class: "w-reason" }, `: ${parked.reason}`)
          : null,
      ),
    );
  // Review order (#721 E3): its document was written from another waiting row's, listed first: "Do this after <it>.".
  if (ctx.mine && row.after)
    append(
      marks,
      h(
        "p",
        { class: "w-flag w-flag-after" },
        h(
          "a",
          {
            attrs: { href: row.after.pagePath },
            data: key("after"),
            onClick: navClick(ctx.nav, row.after.pagePath),
          },
          doThisAfterText(row.after.title),
        ),
      ),
    );
  // Back in the viewer's list because a person reopened it (#721 E-5): who, and the version their approval is on.
  for (const d of own)
    if (d.reopened)
      append(
        marks,
        h(
          "p",
          { class: "w-flag w-flag-reopened" },
          h(
            "span",
            {},
            `${own.length > 1 ? `${d.title}: ` : ""}${reopenedNoticeText(d.reopened.by, d.reopened.approvedVersion)}`,
          ),
        ),
      );
  if (row.inputChanged)
    append(
      marks,
      h(
        "p",
        { class: "w-flag w-flag-input" },
        inputChangedFlag({
          target: row.kind === "set" ? { setId: row.id } : { documentId: row.id },
          load: (target) => ctx.api.inputChanges(target),
          now: () => ctx.nav.now(),
          focusKey: `row:${row.id}:inputs`,
          count: row.inputChangeCount,
          // A lone document's flag is its own: Dismiss flag is in its footer too. A set's says where to dismiss.
          ...(row.kind === "set" ? {} : { dismiss: dismissFlag(row.id, key("toggle").focusKey) }),
        }),
      ),
    );
  if (row.runFailed) {
    const text = runFailedText(row.runFailed) ?? "Run failed";
    const resume: HTMLButtonElement | null = row.canResume
      ? h(
          "button",
          {
            type: "button",
            class: "pill primary",
            data: key("resume"),
            onClick: () => {
              resume!.disabled = true;
              showStatus(null);
              ctx.api.resume(row.id).then(
                () => ctx.nav.refresh(),
                (err: unknown) => {
                  resume!.disabled = false;
                  showStatus({ text: workErrorMessage(err) });
                },
              );
            },
          },
          icon("play"),
          "Resume stage",
        )
      : null;
    append(marks, h("p", { class: "w-flag w-flag-failed" }, icon("flag"), h("span", {}, text), resume));
  }
  for (const c of row.spotChecks) {
    const doc = row.documents.find((d) => d.id === c.documentId);
    const agree: HTMLButtonElement = h(
      "button",
      {
        type: "button",
        class: "pill primary",
        data: key(`spot-ok-${c.id}`),
        onClick: () => spot(c.id, () => ctx.api.spotCheckOk(c.id), [agree, reopen]),
      },
      icon("approve"),
      "Agree",
    );
    const reopen: HTMLButtonElement = h(
      "button",
      {
        type: "button",
        class: "pill neutral",
        data: key(`spot-reopen-${c.id}`),
        onClick: () => spot(c.id, () => ctx.api.reopen(c.documentId), [agree, reopen]),
      },
      icon("reopen"),
      "Reopen",
    );
    append(
      marks,
      h(
        "p",
        { class: "w-flag w-spot" },
        icon("flag"),
        h("span", {}, "Spot check: an agent accepted "),
        doc ? h("a", { attrs: { href: doc.pagePath } }, doc.title) : "a document",
        h("span", {}, ". Agree, or reopen it."),
        agree,
        reopen,
      ),
    );
  }
  marks.hidden = marks.childElementCount === 0;
  /** A spot check's answer: both buttons stop while it is sent; a refusal shows in the row's status line. */
  const spot = (_id: string, run: () => Promise<unknown>, buttons: HTMLButtonElement[]) => {
    for (const b of buttons) b.disabled = true;
    showStatus(null);
    run().then(
      () => ctx.nav.refresh(),
      (err: unknown) => {
        for (const b of buttons) b.disabled = false;
        showStatus({ text: workErrorMessage(err) });
      },
    );
  };
  const actions = h("div", { class: "w-actions" });
  // The documents Archive takes: every member not archived yet, a rejected option included (the server lists them).
  const toArchive = row.archiveIds;
  const archivable = (ctx.archive || ctx.quiet) && row.canArchive && toArchive.length > 0;

  /** The row's own buttons (or, while its Archive confirm is open, the confirm in their place). */
  const drawActions = () => {
    clear(actions);
    let parkStop = false;
    if (archivable && confirming.has(row.id)) {
      drawConfirm();
      return;
    }
    // Gone quiet: no extra Open; the row's title opens its document (#721 E2).
    // Choose…: the first option the viewer may choose, its page opened on the choice step.
    const choice = row.state.tone === "choose" ? row.documents.find((d) => d.canChoose) : undefined;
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
    // Only for someone who may park, stop or reopen it (write on the set): never a reviewer with comment access (#721).
    // A stage a redo stopped stays stopped once its new copy is written (work_rebuilt): its row links the copy, for
    // anyone who can see the row, and offers no Reopen (critic round 13).
    if (row.kind === "set" && !ctx.quiet && row.rebuiltInto)
      append(
        actions,
        h(
          "a",
          {
            class: "pill neutral w-rebuilt",
            attrs: { href: row.rebuiltInto.pagePath, title: openRebuiltText(row.rebuiltInto.title) },
            data: key("rebuilt-into"),
          },
          h("span", { class: "w-pill-text" }, openRebuiltText(row.rebuiltInto.title)),
        ),
      );
    else if (row.kind === "set" && !ctx.quiet && row.canHold) {
      // An ended project's stage: Reopen project in the page's title row is its one reopen (#721 R15 1.4, D7).
      const projectReopens = ctx.projectReopen === true && row.workState !== "parked";
      if (row.workState) {
        if (!projectReopens)
          append(
            actions,
            openWorkButton(
              row.workState,
              key("work-reopen").focusKey,
              () => {
                showStatus(null);
                ctx.api.workState({ setId: row.id }, "open").then(
                  () => ctx.nav.refresh(),
                  (err: unknown) => showStatus({ text: workErrorMessage(err) }),
                );
              },
              true,
            ),
          );
      }
      // Nothing in it waits on anyone: it can be marked done (#721 recovery 4), as Finished. Before Park… and Stop…,
      // which are always last before the "⋯", so they sit in the same place on every row (#721 R16 P1).
      if (!row.workState && row.canComplete && !row.state.archived)
        append(
          actions,
          markDoneButton("set", key("mark-done").focusKey, () =>
            markDoneDialog(
              ctx.api,
              { setId: row.id },
              rowDisplayName(row),
              "set",
              () => ctx.nav.refresh(),
              row.nextStageWriter,
            ),
          ),
        );
      if (!row.workState && !row.state.done && !row.state.archived) {
        parkStop = true;
        append(
          actions,
          ...parkStopButtons(
            (control) => key(control).focusKey,
            (state) =>
              workStateDialog(
                ctx.api,
                { setId: row.id },
                state,
                rowDisplayName(row),
                () => ctx.nav.refresh(),
                row.stopEndsProject === true,
              ),
          ),
        );
      }
    }
    // The rare and destructive actions, in the "⋯" menu at the far right: Attach to issue… or Detach, then Archive.
    const more: OverflowItem[] = [];
    if (!row.issue)
      more.push({
        label: "Attach to issue…",
        key: "attach",
        onChoose: () => attachDialog(ctx.api, row, () => ctx.nav.refresh()),
      });
    else if (row.issue.workItemId)
      more.push({
        label: "Detach",
        key: "detach",
        danger: true,
        onChoose: () => detachDialog(ctx.api, row, () => ctx.nav.refresh()),
      });
    if (archivable && !archiveHeld(row))
      more.push({
        label: "Archive",
        key: "archive",
        onChoose: () => {
          confirming.add(row.id);
          drawActions();
          actions.querySelector<HTMLElement>('[data-focus-key$=":archive-cancel"]')?.focus();
        },
      });
    const menu = overflowMenu({ label: "More actions", focusKey: key("more").focusKey, items: more });
    if (menu) append(actions, menu);
    // Nothing in the "⋯": its place is kept, so Park… and Stop… line up with the other rows' (#721 R16 P1).
    else if (parkStop) append(actions, h("span", { class: "w-overflow w-overflow-none", aria: { hidden: "true" } }));
  };

  /** "Archive 2 documents? …" with Archive and Cancel, in the row; Escape is Cancel. Never a browser dialog. */
  const drawConfirm = () => {
    const cancel = () => {
      confirming.delete(row.id);
      drawActions();
      actions.querySelector<HTMLElement>('[data-focus-key$=":more"]')?.focus();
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
  drawStatus();
  return h(
    "li",
    { class: rowClass(row), ...(ctx.anchors ? { attrs: { id: `stage-${row.id}` } } : {}) },
    h(
      "div",
      { class: "w-head" },
      toggle,
      titleLink,
      row.issue ? issueTag(row.issue, ctx.nav) : null,
      task,
      // An open stage ("In review") says what it counts on hover: "1 in review" (#721 RW).
      h(
        "span",
        {
          class: `w-state tone-${stateToneClass(row.state, row.workState)}`,
          ...(row.state.detail ? { title: row.state.detail } : {}),
        },
        row.state.summary,
      ),
      isCurrentStage(row, ctx) ? h("span", { class: "here-pill" }, CURRENT_STAGE_TEXT) : null,
      row.gate
        ? h(
            "span",
            { class: "w-gate", title: row.gateTier === null ? "A gate: people only" : `A gate, tier ${row.gateTier}` },
            icon("gate"),
            row.gateTier === null ? "Gate" : `Gate · tier ${row.gateTier}`,
          )
        : null,
      row.working ? workingMarker(row.working, ctx.nav.now()) : null,
    ),
    h(
      "div",
      { class: "w-line" },
      h("span", { class: "w-meta muted" }, ...meta),
      age
        ? row.waitingSince
          ? liveTimeEl(
              row.waitingSince,
              (_iso, at) =>
                rowAgeText({ ...row, waitingDays: (row.waitingDays ?? 0) + daysSince(ctx.nav.now(), at) }) ?? age,
              { class: `w-age${row.overdue ? " overdue" : ""}`, titlePrefix: "Waiting since", now: ctx.nav.now() },
            )
          : h("span", { class: `w-age${row.overdue ? " overdue" : ""}` }, age)
        : null,
      actions,
      status,
    ),
    // What its router decided last, in the document Routing log's words (core router-decisions.ts, #721 change 7).
    endedHere
      ? endLine
        ? h(
            "div",
            {
              class: `w-decision w-ended w-ended-${row.workState} muted`,
              data: { ...key("decision"), workState: row.workState ?? "" },
            },
            endLine,
          )
        : null
      : row.decision
        ? h("div", { class: "w-decision muted", data: key("decision") }, row.decision)
        : null,
    marks,
    docs,
  );
}

export function renderRows(rows: readonly WorkRowView[], ctx: RowContext): HTMLUListElement {
  return h("ul", { class: "rows" }, ...rows.map((r) => renderRow(r, ctx)));
}

/** A Projects row: name (opens the project view), issue key and tracker, the strip, what it waits on, last change. */
export function renderProjectRow(p: ProjectRowView, nav: WorkNav, api?: WorkApi): HTMLLIElement {
  const meta = metaLine([p.waitingOn || null], p.updatedAt, nav.now());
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
        // As on its project page: an issue's title as written, a set's name as words (D1, round 15).
        p.issue ? p.name : readableSetName(p.name),
      ),
      p.issue
        ? h(
            "span",
            { class: "w-issue-tag" },
            h("span", { class: "w-issue-key" }, p.issue.key),
            h("span", { class: "w-tracker muted" }, trackerName(p.issue.provider)),
          )
        : null,
      // Ended work with no issue: Reopen at the top right of its Done projects row, on the name's line, as on its
      // project page and the Done tab (critic round 10; moved off a line of its own, round 14).
      p.canReopen && api
        ? h(
            "div",
            { class: "w-actions p-head-actions" },
            openWorkButton(
              "completed",
              `project:${p.id}:reopen`,
              () => {
                api.workState({ work: p.id }, "open").then(
                  () => nav.refresh(),
                  // The page's refresh shows the state it is really in; the refusal itself carries no content.
                  () => nav.refresh(),
                );
              },
              true,
              // An ended project has one reopen, said by its scope (#721 R15 1.4, D7).
              REOPEN_PROJECT_TEXT,
            ),
          )
        : null,
    ),
    renderStrip(p.strip.stages, nav.now(), (href, e) => navClick(nav, href)(e)),
    h("div", { class: "w-meta muted" }, ...meta),
    // Work with no issue, nothing open in any stage (#721): Mark project done, as on its project page.
    p.canComplete && api
      ? h(
          "div",
          { class: "w-actions" },
          markDoneButton("chain", `project:${p.id}:mark-done`, () =>
            markDoneDialog(api, { work: p.id }, p.name, "chain", () => nav.refresh()),
          ),
        )
      : null,
  );
}
