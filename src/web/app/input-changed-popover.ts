/**
 * The Input changed flag as a button that opens a popover (#721): "Inputs changed since this was written", one line
 * per changed input the viewer can read (its title linked to it, `vN → vM`, who published vM and when, the exact time
 * on hover), and the inputs the viewer cannot read only as a count. A set's flag lists each flagged document's inputs
 * under its title. At most INPUT_CHANGE_LINES lines, then "and N more".
 *
 * The flag is an amber chip, "Input changed · N" (N the number of changed inputs, when the caller knows it). A click,
 * Enter or Space opens it (never hover or focus); a click outside it, focus moving out of it, or Escape closes it
 * (Escape returns focus to the chip). After the list, a document's popover has a footer with Dismiss flag and the line
 * that explains it; a set's footer says to dismiss it on each document instead.
 *
 * The lines are asked for when the popover first opens (GET /web/api/work/input-changes, redacted there), never with
 * the list. It is not modal and traps no focus: Tab moves from the chip through the list's links to the footer.
 * Every string from the server is set as text.
 */
import { relativeTime } from "./comments.js";
import { append, clear, h } from "./dom.js";
import { icon } from "./icons.js";
import {
  DISMISS_FLAG_HELP,
  DISMISS_FLAG_LABEL,
  inputChangedChipText,
  SET_DISMISS_FLAG_NOTE,
} from "../../core/work/work-state-wording.js";
import { liveTimeEl } from "./time.js";
import type { InputChangeLine, InputChangesView } from "./work-api.js";

/** The most lines the popover shows before "and N more". */
export const INPUT_CHANGE_LINES = 8;

export const INPUT_CHANGES_HEADING = "Inputs changed since this was written";

/** One entry of the popover, in order. */
export type InputChangeItem =
  | { kind: "group"; documentId: string; docKind: string; title: string; pagePath: string }
  | { kind: "line"; line: InputChangeLine }
  | { kind: "unreadable"; count: number };

/** "v1 → v2". */
export const versionStepText = (from: number, to: number): string => `v${from} → v${to}`;

/** "1 input you can't read", "2 inputs you can't read". */
export const unreadableText = (n: number): string => `${n} ${n === 1 ? "input" : "inputs"} you can't read`;

/** "and 3 more". */
export const moreText = (n: number): string => `and ${n} more`;

/**
 * The popover's entries: a document's lines; for a set (`grouped`), each flagged document's title then its lines.
 * Lines and unreadable counts are capped at `cap` together; group titles are not counted, and a title whose lines
 * are all past the cap is left out. `more` is how many were left out.
 */
export function inputChangeItems(
  view: InputChangesView,
  grouped: boolean,
  cap = INPUT_CHANGE_LINES,
): { items: InputChangeItem[]; more: number } {
  const items: InputChangeItem[] = [];
  let shown = 0;
  let more = 0;
  for (const g of view.groups) {
    const entries: InputChangeItem[] = [
      ...g.lines.map((line) => ({ kind: "line" as const, line })),
      ...(g.unreadable > 0 ? [{ kind: "unreadable" as const, count: g.unreadable }] : []),
    ];
    const room = Math.max(0, cap - shown);
    const taken = entries.slice(0, room);
    more += entries.length - taken.length;
    if (taken.length === 0) continue;
    if (grouped)
      items.push({ kind: "group", documentId: g.documentId, docKind: g.kind, title: g.title, pagePath: g.pagePath });
    items.push(...taken);
    shown += taken.length;
  }
  return { items, more };
}

/** "v1 → v2 · ann · 3 d ago": the line's words after its title (the time is an element). */
function lineEl(line: InputChangeLine, now: number): HTMLElement {
  return h(
    "li",
    { class: "ic-line" },
    h("a", { attrs: { href: line.pagePath } }, line.title),
    " ",
    h("span", { class: "ic-step" }, versionStepText(line.from, line.to)),
    line.by ? ` · ${line.by}` : "",
    " · ",
    liveTimeEl(line.at, relativeTime, { now }),
  );
}

export interface InputChangedFlagOptions {
  /** What the flag is on. A set's popover groups lines by document. */
  target: { documentId: string } | { setId: string };
  load: (target: { documentId: string } | { setId: string }) => Promise<InputChangesView>;
  now: () => number;
  /** data-focus-key for the chip, so a redraw keeps focus on it. */
  focusKey?: string;
  /** How many inputs changed, shown on the chip ("Input changed · 2"); null or absent shows the name alone. */
  count?: number | null;
  /**
   * A document's Dismiss flag, in the popover's footer: resolves once the flag is cleared (the popover then closes),
   * rejects when it was refused (the caller says why; the button is offered again). Absent: no button.
   */
  dismiss?: () => Promise<void>;
}

let nextId = 0;
/** The focus key of the popover open now: a redraw of its row (a live update) draws it open again. */
let openKey: string | null = null;

/** The flag: the "Input changed" chip with its popover, in a wrapper the caller places. */
export function inputChangedFlag(opts: InputChangedFlagOptions): HTMLElement {
  const id = `ic-pop-${++nextId}`;
  const headingId = `${id}-h`;
  const isSet = "setId" in opts.target;
  const body = h("div", { class: "ic-body" }, h("p", { class: "muted" }, "Loading…"));
  let dismissButton: HTMLButtonElement | null = null;
  let footer: HTMLElement | null = null;
  if (isSet) footer = h("div", { class: "ic-foot" }, h("p", { class: "muted ic-foot-note" }, SET_DISMISS_FLAG_NOTE));
  else if (opts.dismiss) {
    const helpId = `${id}-dismiss-help`;
    const dismiss = opts.dismiss;
    const btn: HTMLButtonElement = h(
      "button",
      {
        type: "button",
        class: "pill neutral ic-dismiss",
        aria: { describedby: helpId },
        onClick: () => {
          btn.disabled = true;
          dismiss().then(
            () => close(),
            () => {
              // Refused: offered again, with focus back on it (a redraw may have moved it).
              btn.disabled = false;
              if (btn.isConnected && !pop.hidden) btn.focus({ preventScroll: true });
            },
          );
        },
      },
      DISMISS_FLAG_LABEL,
    );
    dismissButton = btn;
    footer = h(
      "div",
      { class: "ic-foot" },
      btn,
      h("p", { class: "muted ic-foot-note", attrs: { id: helpId } }, DISMISS_FLAG_HELP),
    );
  }
  const pop = h(
    "div",
    { class: "ic-popover", hidden: true, role: "dialog", aria: { labelledby: headingId }, attrs: { id } },
    h("h3", { class: "ic-heading", attrs: { id: headingId } }, INPUT_CHANGES_HEADING),
    body,
    footer,
  );
  const button = h(
    "button",
    {
      type: "button",
      class: "ic-flag ic-chip",
      aria: { expanded: "false", controls: id, haspopup: "dialog" },
      ...(opts.focusKey ? { data: { focusKey: opts.focusKey } } : {}),
    },
    icon("flag"),
    inputChangedChipText(opts.count ?? null),
  );
  const wrap = h("span", { class: "ic-wrap" }, button, pop);
  let loaded: Promise<void> | null = null;

  const fill = (view: InputChangesView) => {
    clear(body);
    const { items, more } = inputChangeItems(view, isSet);
    if (items.length === 0) {
      append(body, h("p", { class: "muted" }, "Nothing has changed any more."));
      return;
    }
    const list = h("ul", { class: "ic-lines" });
    let sub: HTMLElement = list;
    for (const item of items) {
      if (item.kind === "group") {
        sub = h("ul", { class: "ic-lines" });
        append(list, h("li", { class: "ic-group" }, h("a", { attrs: { href: item.pagePath } }, item.title), sub));
      } else if (item.kind === "line") append(sub, lineEl(item.line, opts.now()));
      else append(sub, h("li", { class: "ic-line muted" }, unreadableText(item.count)));
    }
    append(body, list);
    if (more > 0) append(body, h("p", { class: "muted ic-more" }, moreText(more)));
  };
  const load = () => {
    loaded ??= opts.load(opts.target).then(fill, () => {
      loaded = null;
      clear(body);
      append(body, h("p", { class: "w-error" }, "The changed inputs could not be loaded."));
    });
  };
  /** A press anywhere outside the flag closes it (also where pressing moves no focus). */
  const outside = (e: Event) => {
    // Redrawn away: this flag is gone, and the one drawn in its place keeps the open state.
    if (!wrap.isConnected) {
      wrap.ownerDocument.removeEventListener("pointerdown", outside, true);
      return;
    }
    if (!(e.target instanceof Node) || !wrap.contains(e.target)) close();
  };
  const open = () => {
    if (!pop.hidden) return;
    pop.hidden = false;
    button.setAttribute("aria-expanded", "true");
    if (dismissButton) dismissButton.disabled = false;
    wrap.ownerDocument.addEventListener("pointerdown", outside, true);
    openKey = opts.focusKey ?? null;
    load();
  };
  const close = () => {
    if (!pop.hidden && openKey === (opts.focusKey ?? null)) openKey = null;
    pop.hidden = true;
    button.setAttribute("aria-expanded", "false");
    wrap.ownerDocument.removeEventListener("pointerdown", outside, true);
  };

  // A click, or Enter or Space on the chip (a button's own click), opens it or closes it again.
  button.addEventListener("click", () => (pop.hidden ? open() : close()));
  wrap.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    // Focus leaving for somewhere else on the page closes it; a click on its own non-focusable text does not.
    if (to instanceof Node && !wrap.contains(to)) close();
  });
  wrap.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || pop.hidden) return;
    e.stopPropagation();
    close();
    button.focus({ preventScroll: true });
  });
  if (opts.focusKey && opts.focusKey === openKey) open();
  return wrap;
}
