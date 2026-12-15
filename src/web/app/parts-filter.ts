/**
 * The side bar's name filter ("Parts of this feature", plan-bar.ts): narrows what the list already shows to the
 * documents whose full name holds the typed text, any case, anywhere in it. No request is made. The matched text is
 * bold; stages with no match fold into one line ("No match in Directions, Plan"), stages with a match open while
 * filtering (and go back to how they were once it closes, as the list is drawn again then), and the inputs show how
 * many of theirs match. Nothing at all: "No documents named …" with Clear. Every string is set as text (dom.ts h()).
 *
 * Rows carry their full name in `data-name` (plan-bar.ts docRow); the pinned line's links are matched by their text.
 */
import { clear, h } from "./dom.js";

/** Bolds every occurrence of `q` (lower case) in `el`'s text, as text nodes and <b>; no match leaves it as is. */
export function boldMatches(el: Element, q: string): void {
  const text = el.textContent ?? "";
  const lower = text.toLowerCase();
  if (!q || !lower.includes(q)) return;
  const parts: (string | HTMLElement)[] = [];
  let at = 0;
  for (let i = lower.indexOf(q); i >= 0; i = lower.indexOf(q, at)) {
    if (i > at) parts.push(text.slice(at, i));
    parts.push(h("b", { class: "parts-hit" }, text.slice(i, i + q.length)));
    at = i + q.length;
  }
  if (at < text.length) parts.push(text.slice(at));
  clear(el);
  el.append(...parts);
}

const matches = (name: string | undefined, q: string) => (name ?? "").toLowerCase().includes(q);

/** What the pass found: how many documents match of how many listed. */
export interface FilterResult {
  matched: number;
  total: number;
}

/**
 * Applies `query` to the list in `host`. `onClear` empties the field (the "No documents named …" line's Clear).
 * Returns the counts, or null when there is nothing to filter by (an empty query): then the list is left as drawn.
 */
export function applyFilter(host: HTMLElement, query: string, onClear: () => void): FilterResult | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  const rows = [...host.querySelectorAll<HTMLElement>("li.parts-doc")];
  let matched = 0;
  for (const row of rows) {
    const hit = matches(row.dataset.name, q);
    row.hidden = !hit;
    if (hit) {
      matched++;
      const title = row.querySelector(".plan-title");
      if (title) boldMatches(title, q);
    }
  }
  // Groups of a set (alternatives, Other documents) with nothing left in them.
  for (const group of host.querySelectorAll<HTMLElement>(".parts-set .plan-group")) {
    group.hidden = !group.querySelector("li.parts-doc:not([hidden])");
  }
  // Stages: those with a match open (without remembering it), the rest fold into one line.
  const missing: string[] = [];
  const stages = [...host.querySelectorAll<HTMLElement>("li.parts-stage")];
  for (const stage of stages) {
    const hit = stage.querySelector("li.parts-doc:not([hidden])") !== null;
    stage.hidden = !hit;
    if (!hit) {
      missing.push(stage.dataset.label ?? "");
      continue;
    }
    const toggle = stage.querySelector<HTMLElement>(":scope > .parts-stage-toggle");
    const docs = toggle?.getAttribute("aria-controls");
    // The stage's own documents (plan-bar.ts stageRow names them `parts-stage-<n>`).
    const list = docs ? [...stage.querySelectorAll<HTMLElement>("[id]")].find((e) => e.id === docs) : null;
    if (list) list.hidden = false;
    toggle?.setAttribute("aria-expanded", "true");
    const fold = toggle?.querySelector(".parts-fold");
    if (fold) fold.textContent = "▾";
  }
  // The inputs: open while filtering, with how many of theirs match.
  const inputs = host.querySelector<HTMLElement>(".parts-inputs");
  if (inputs) {
    const all = inputs.querySelectorAll("li.parts-doc").length;
    const hits = inputs.querySelectorAll("li.parts-doc:not([hidden])").length;
    inputs.hidden = hits === 0;
    const list = inputs.querySelector<HTMLElement>(".parts-docs");
    if (list) list.hidden = false;
    const count = inputs.querySelector(".parts-inputs-count");
    if (count) count.textContent = `${hits} of ${all}`;
  }
  // The pinned line: only the pins that match.
  const pinned = host.querySelector<HTMLElement>(".p-pinned-line");
  if (pinned) {
    const links = [...pinned.querySelectorAll<HTMLAnchorElement>("a")];
    let shown = 0;
    for (const a of links) {
      const hit = matches(a.textContent ?? "", q);
      a.hidden = !hit;
      if (hit) {
        shown++;
        boldMatches(a, q);
      }
    }
    // Separators and "+N more" only make sense around the whole line.
    for (const s of pinned.querySelectorAll<HTMLElement>("span.muted")) s.hidden = true;
    pinned.hidden = shown === 0;
  }
  const stagesList = host.querySelector<HTMLElement>(".parts-stages");
  if (matched === 0) {
    if (stagesList) stagesList.hidden = true;
    const clearButton = h("button", { type: "button", class: "link", onClick: onClear }, "Clear");
    const set = host.querySelector<HTMLElement>(".parts-set");
    (stagesList ?? set)?.after(
      h("p", { class: "parts-nomatch" }, `No documents named “${query.trim()}”. `, clearButton),
    );
  } else if (missing.some(Boolean) && stagesList) {
    stagesList.after(h("p", { class: "parts-nomatch" }, `No match in ${missing.filter(Boolean).join(", ")}`));
  }
  return { matched, total: rows.length };
}
