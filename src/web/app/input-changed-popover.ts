/**
 * The Input changed flag as a button that opens a popover (#721): "Inputs changed since this was written", one line
 * per changed input the viewer can read (its title linked to it, `vN → vM`, who published vM and when, the exact time
 * on hover), and the inputs the viewer cannot read only as a count. A set's flag lists each flagged document's inputs
 * under its title. At most INPUT_CHANGE_LINES lines, then "and N more".
 *
 * The lines are asked for when the popover first opens (GET /web/api/work/input-changes), never with the list.
 * Hover, focus or a tap opens it; the pointer leaving it, focus moving out of it, or Escape closes it (Escape returns
 * focus to the flag).
 * It is not modal and traps no focus. Every string from the server is set as text.
 */
import { relativeTime } from "./comments.js";
import { append, clear, h } from "./dom.js";
import { icon } from "./icons.js";
import { timeEl } from "./time.js";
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
    timeEl(line.at, relativeTime(line.at, now)),
  );
}

export interface InputChangedFlagOptions {
  /** What the flag is on. A set's popover groups lines by document. */
  target: { documentId: string } | { setId: string };
  load: (target: { documentId: string } | { setId: string }) => Promise<InputChangesView>;
  now: () => number;
  /** data-focus-key for the flag's button, so a redraw keeps focus on it. */
  focusKey?: string;
}

let nextId = 0;

/** The flag: a button "Input changed" with its popover, in a wrapper the caller places. */
export function inputChangedFlag(opts: InputChangedFlagOptions): HTMLElement {
  const id = `ic-pop-${++nextId}`;
  const headingId = `${id}-h`;
  const body = h("div", { class: "ic-body" }, h("p", { class: "muted" }, "Loading…"));
  const pop = h(
    "div",
    { class: "ic-popover", hidden: true, role: "dialog", aria: { labelledby: headingId }, attrs: { id } },
    h("h3", { class: "ic-heading", attrs: { id: headingId } }, INPUT_CHANGES_HEADING),
    body,
  );
  const button = h(
    "button",
    {
      type: "button",
      class: "link ic-flag",
      aria: { expanded: "false", controls: id, haspopup: "dialog" },
      ...(opts.focusKey ? { data: { focusKey: opts.focusKey } } : {}),
    },
    "Input changed",
  );
  const wrap = h("span", { class: "ic-wrap" }, button, pop);
  let loaded: Promise<void> | null = null;
  let closeTimer: ReturnType<typeof setTimeout> | null = null;

  const fill = (view: InputChangesView) => {
    clear(body);
    const { items, more } = inputChangeItems(view, "setId" in opts.target);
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
  const open = () => {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = null;
    if (!pop.hidden) return;
    pop.hidden = false;
    button.setAttribute("aria-expanded", "true");
    load();
  };
  const close = () => {
    if (closeTimer) clearTimeout(closeTimer);
    closeTimer = null;
    pop.hidden = true;
    button.setAttribute("aria-expanded", "false");
  };
  const focusInside = () => wrap.contains(wrap.ownerDocument.activeElement);

  wrap.addEventListener("mouseenter", open);
  // A short grace, so the pointer can cross the gap into the popover; never while focus is inside.
  wrap.addEventListener("mouseleave", () => {
    if (focusInside()) return;
    closeTimer = setTimeout(close, 200);
  });
  button.addEventListener("focus", open);
  // A tap or a click opens it (it may already be open from the hover or focus that came first); a tap elsewhere
  // moves focus out and closes it.
  button.addEventListener("click", open);
  wrap.addEventListener("focusout", (e) => {
    const to = e.relatedTarget;
    if (!(to instanceof Node) || !wrap.contains(to)) close();
  });
  wrap.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || pop.hidden) return;
    e.stopPropagation();
    close();
    button.focus({ preventScroll: true });
    // Focusing the button opens it again: keep it closed until focus leaves and comes back.
    close();
  });
  return wrap;
}

/** The Input changed mark: the flag icon, then the flag (with its popover). */
export function inputChangedMark(opts: InputChangedFlagOptions): Element[] {
  return [icon("flag"), inputChangedFlag(opts)];
}
