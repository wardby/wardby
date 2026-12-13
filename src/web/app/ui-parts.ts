/**
 * Pieces every page uses, so no two pages draw them differently:
 *
 * - the state chip and its sentence, drawn from the state model's words (core/states/words.ts, sent by the server as
 *   display text): the chip is the headline, the sentence the line, and each marker a line of its own. The state's
 *   code picks the chip's colour only; a code is never shown. No page writes its own state wording.
 * - a `<time>` whose text is live ("6 days ago", "waiting 2 h") and whose title is the exact date, redrawn by
 *   tickTimes.
 * - a modal dialog for confirmations: it says what it does, opens on its first field, has one filled button (tonal
 *   red for a destructive one), Escape or Cancel closes it, and focus goes back to what opened it. A refusal shows
 *   inside it.
 *
 * The ⋯ menu is overflow-menu.ts. Every string is set as text (dom.ts h()).
 */
import { h, type Child } from "./dom.js";
import { icon, type IconName } from "./icons.js";

/** The state model's stage codes (core/states/model.ts StageState), as the server sends them. */
export type StateCode =
  | "not_run"
  | "being_written"
  | "being_revised"
  | "changes_asked"
  | "in_review"
  | "choosing"
  | "waiting_on_children"
  | "approved"
  | "moved_on"
  | "last_stage_done"
  | "ended";

export type Tone = "review" | "changes" | "choose" | "ok" | "end" | "work" | "bad";

/**
 * The chip's colour for a state code (a colour only: the words are the server's): a stage or document state from the
 * state model, or a document's review state (work-api DocState: changes_requested, rejected, archived, draft).
 */
export function toneOf(code: string, opts: { failed?: boolean } = {}): Tone {
  if (opts.failed) return "bad";
  switch (code) {
    case "in_review":
      return "review";
    case "changes_asked":
    case "being_revised":
    case "changes_requested":
      return "changes";
    case "choosing":
    case "option":
      return "choose";
    case "approved":
    case "moved_on":
    case "last_stage_done":
    case "chosen":
      return "ok";
    case "ended":
    case "not_run":
    case "content":
    case "rejected":
    case "archived":
      return "end";
    // draft, like being_written: work.
    default:
      return "work";
  }
}

/**
 * The state model's words for one stage, as the page gets them (RowState.words, the review view's stage): the one label
 * (its markers are part of it) and the detail line.
 */
export interface StateWords {
  headline: string;
  sentence: string | null;
}

/** The chip alone: the headline in the state's colour. */
export function stateChip(
  headline: string,
  code: string,
  opts: { failed?: boolean; pill?: boolean } = {},
): HTMLElement {
  return h("span", { class: `st-chip tone-${toneOf(code, opts)}${opts.pill ? " pill" : ""}` }, headline);
}

/** The chip (the label, markers included) and its detail line, stacked; a failed run's detail is red. */
export function stateBlock(words: StateWords, code: string, opts: { failed?: boolean } = {}): HTMLElement {
  return h(
    "div",
    { class: "st-block" },
    stateChip(words.headline, code, opts),
    words.sentence ? h("span", { class: `st-sentence${opts.failed ? " tone-bad" : ""}` }, words.sentence) : null,
  );
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "Dec 4, 2026, 09:12": the exact date and time, for a `<time>`'s title. */
export function exactDate(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  return t.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/**
 * The live text: "just now", "12 min", "2 h", "6 days", then "Dec 4" past 30 days (with the year when it is not this
 * year). With `lead` ("waiting", "started"): "waiting 6 days", "started 12 min ago"; plain: "6 days ago".
 */
export function relativeText(iso: string, now: number, lead?: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const ms = Math.max(0, now - t);
  let span: string | null;
  if (ms < MINUTE) span = null;
  else if (ms < HOUR) span = `${Math.floor(ms / MINUTE)} min`;
  else if (ms < DAY) span = `${Math.floor(ms / HOUR)} h`;
  else if (ms < 30 * DAY) {
    const d = Math.floor(ms / DAY);
    span = `${d} ${d === 1 ? "day" : "days"}`;
  } else {
    const date = new Date(t);
    const sameYear = date.getFullYear() === new Date(now).getFullYear();
    const text = date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      ...(sameYear ? {} : { year: "numeric" }),
    });
    return lead ? `${lead} since ${text}` : text;
  }
  if (span === null) return lead ? `${lead} just now` : "just now";
  if (lead === "waiting") return `waiting ${span}`;
  return lead ? `${lead} ${span} ago` : `${span} ago`;
}

/** A `<time>` with live relative text and the exact date on hover; tickTimes keeps its text current. */
export function timeEl(iso: string, opts: { lead?: string; class?: string; now?: number } = {}): HTMLTimeElement {
  const el = h(
    "time",
    {
      class: `rel-time${opts.class ? ` ${opts.class}` : ""}`,
      title: exactDate(iso),
      attrs: { datetime: iso },
      data: { live: "1", ...(opts.lead ? { lead: opts.lead } : {}) },
    },
    relativeText(iso, opts.now ?? Date.now(), opts.lead),
  );
  return el;
}

/** Redraws every live `<time>` under `root`. */
export function tickTimes(root: ParentNode, now: number = Date.now()): void {
  for (const el of root.querySelectorAll<HTMLTimeElement>("time[data-live]")) {
    const text = relativeText(el.dateTime, now, el.dataset.lead);
    if (el.textContent !== text) el.textContent = text;
  }
}

/**
 * A button with a 14px line icon beside its words. With `iconOnly` (a compact toolbar), the words are not shown:
 * they are the button's label and its tooltip.
 */
export function iconButton(
  label: string,
  name: IconName,
  onClick: () => void,
  opts: { class?: string; danger?: boolean; iconOnly?: boolean } = {},
): HTMLButtonElement {
  if (opts.iconOnly)
    return h(
      "button",
      {
        type: "button",
        class: `icon-only${opts.danger ? " tonal-bad" : ""}${opts.class ? ` ${opts.class}` : ""}`,
        title: label,
        aria: { label },
        onClick,
      },
      icon(name),
    );
  const b = h(
    "button",
    {
      type: "button",
      class: `with-icon${opts.danger ? " tonal-bad" : ""}${opts.class ? ` ${opts.class}` : ""}`,
      onClick,
    },
    icon(name),
    label,
  );
  return b;
}

export interface DialogOptions {
  title: string;
  /** What it does, said plainly. */
  what: Child[];
  /** The fields, first one focused when it opens. */
  fields?: HTMLElement[];
  /** Anything between the words and the fields (a warning). */
  notes?: HTMLElement[];
  primary: {
    label: string;
    /** A destructive action (Stop): a tonal red button instead of a filled one. */
    danger?: boolean;
    /** Runs the action; a thrown error's words (from `errorText`) show inside the dialog, which stays open. */
    run: () => Promise<void>;
  };
  /** The fixed words for a refusal. */
  errorText: (err: unknown) => string;
  /** A field check before running: words to show, or null when it may run. */
  check?: () => string | null;
  /** Where focus goes when it closes (default: what had focus when it opened). */
  returnFocus?: HTMLElement | null;
  onClosed?: (done: boolean) => void;
}

/** Opens a modal confirmation dialog (see the module comment). Resolves true when the action ran, false on cancel. */
export function openDialog(o: DialogOptions): Promise<boolean> {
  const opener = o.returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const titleId = `dlg-${Math.random().toString(36).slice(2, 10)}`;
  const problem = h("p", { class: "dlg-problem", role: "alert", hidden: true });
  const cancel = h("button", { type: "button", class: "dlg-cancel" }, "Cancel");
  const go = h(
    "button",
    { type: "submit", class: o.primary.danger ? "tonal-bad dlg-go" : "primary dlg-go" },
    o.primary.label,
  );
  const form = h(
    "form",
    { class: "dlg-form", attrs: { method: "dialog", novalidate: "" } },
    h("h2", { class: "dlg-title", attrs: { id: titleId } }, o.title),
    h("p", { class: "dlg-what" }, ...o.what),
    ...(o.notes ?? []),
    ...(o.fields ?? []),
    problem,
    h("div", { class: "dlg-buttons" }, cancel, go),
  );
  const dlg = h("dialog", { class: "w-dialog", aria: { labelledby: titleId } }, form);
  document.body.append(dlg);
  return new Promise((resolve) => {
    let done = false;
    let busy = false;
    const close = () => {
      if (dlg.open) dlg.close();
    };
    dlg.addEventListener("close", () => {
      dlg.remove();
      // The page may have redrawn while the dialog was open (a live refresh): then the opener is gone, and focus goes
      // to the button that took its place, found by the same focus key.
      const key = opener?.dataset.focusKey;
      const back =
        opener?.isConnected || !key
          ? opener
          : document.querySelector<HTMLElement>(`[data-focus-key="${CSS.escape(key)}"]`);
      back?.focus();
      o.onClosed?.(done);
      resolve(done);
    });
    // Escape cancels (the browser's cancel event), unless the action is running.
    dlg.addEventListener("cancel", (e) => {
      if (busy) e.preventDefault();
    });
    cancel.addEventListener("click", () => {
      if (!busy) close();
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      if (busy) return;
      const bad = o.check?.() ?? null;
      if (bad) {
        problem.textContent = bad;
        problem.hidden = false;
        return;
      }
      busy = true;
      go.disabled = true;
      cancel.disabled = true;
      problem.hidden = true;
      o.primary.run().then(
        () => {
          done = true;
          busy = false;
          close();
        },
        (err: unknown) => {
          busy = false;
          go.disabled = false;
          cancel.disabled = false;
          problem.textContent = o.errorText(err);
          problem.hidden = false;
        },
      );
    });
    dlg.showModal();
    const first = form.querySelector<HTMLElement>("input, textarea, select");
    (first ?? go).focus();
  });
}

/** A labelled field for a dialog: the words above the control. */
export function dialogField(
  label: string,
  control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
): HTMLElement {
  control.classList.add("dlg-field");
  return h("label", { class: "dlg-label" }, h("span", { class: "dlg-label-text" }, label), control);
}
