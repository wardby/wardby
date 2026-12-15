/**
 * The side bar's document card ("Parts of this feature", plan-bar.ts): hovering a document row (after a short delay)
 * or focusing its link shows a small card beside the list with the document's full name, where it sits (stage · kind
 * · version) and its label from the state model (states/words.ts, as the server wrote it). Escape closes it, and so
 * does leaving the row. On a phone (the list is a sheet there) there is no card: a tap opens the document.
 *
 * One card per list, in the page's body so the list's scrolling never clips it; it is a tooltip, so nothing in it
 * takes focus. Every string is set as text (dom.ts h()).
 */
import { clear, h } from "./dom.js";

/** What the card says about one document. */
export interface CardInfo {
  /** Its full title (the row may cut it short). */
  title: string;
  /** Where it sits: "Critique · Document · v2" (the parts that are known). */
  where: string;
  /** Its label, as the server wrote it; empty for none. */
  label: string;
}

/** How long a pointer rests on a row before its card shows. */
export const CARD_DELAY_MS = 350;
/** The width under which the list is a sheet (styles.css): no card there. */
const WIDE = "(min-width: 768px)";

interface CardState {
  el: HTMLElement;
  row: HTMLElement | null;
  timer: ReturnType<typeof setTimeout> | undefined;
}
const cards = new WeakMap<HTMLElement, CardState>();
let next = 0;

/** Whether `host` may show a card now: not inside the phone's sheet, and wide enough. */
function allowed(host: HTMLElement): boolean {
  if (host.closest("dialog")) return false;
  return typeof window.matchMedia !== "function" || window.matchMedia(WIDE).matches;
}

function stateOf(host: HTMLElement): CardState {
  let s = cards.get(host);
  if (!s) {
    const el = h("div", {
      class: "parts-card",
      hidden: true,
      attrs: { id: `parts-card-${next++}`, role: "tooltip" },
    });
    s = { el, row: null, timer: undefined };
    cards.set(host, s);
    const state = s;
    // Escape closes the card wherever focus is; the row keeps focus.
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !state.el.hidden) {
        hideCard(host);
        e.stopPropagation();
      }
    });
  }
  if (!s.el.isConnected) document.body.append(s.el);
  return s;
}

/** Places the card beside the list, level with the row; under the row when there is no room beside it. */
function place(host: HTMLElement, row: HTMLElement, card: HTMLElement): void {
  const list = host.getBoundingClientRect();
  const r = row.getBoundingClientRect();
  const gap = 8;
  const width = card.offsetWidth || 280;
  const height = card.offsetHeight || 0;
  let left = list.right + gap;
  let top = r.top;
  if (left + width > window.innerWidth - gap) {
    left = Math.max(gap, r.left);
    top = r.bottom + 4;
  }
  top = Math.max(gap, Math.min(top, window.innerHeight - height - gap));
  card.style.left = `${Math.round(left)}px`;
  card.style.top = `${Math.round(top)}px`;
}

/** Shows `info` for `row` (its link is described by the card while it shows). */
export function showCard(host: HTMLElement, row: HTMLElement, info: CardInfo): void {
  if (!allowed(host)) return;
  const s = stateOf(host);
  clearTimeout(s.timer);
  if (s.row && s.row !== row) s.row.querySelector(".plan-chip")?.removeAttribute("aria-describedby");
  clear(s.el);
  s.el.append(h("strong", { class: "parts-card-title" }, info.title));
  if (info.where) s.el.append(h("span", { class: "parts-card-where" }, info.where));
  if (info.label) s.el.append(h("span", { class: "parts-card-state" }, info.label));
  s.row = row;
  s.el.hidden = false;
  row.querySelector(".plan-chip")?.setAttribute("aria-describedby", s.el.id);
  place(host, row, s.el);
}

/** Hides the card (and any card waiting to show). */
export function hideCard(host: HTMLElement): void {
  const s = cards.get(host);
  if (!s) return;
  clearTimeout(s.timer);
  s.timer = undefined;
  s.el.hidden = true;
  s.row?.querySelector(".plan-chip")?.removeAttribute("aria-describedby");
  s.row = null;
}

/** The card of `host`, while it shows (tests). */
export function shownCard(host: HTMLElement): HTMLElement | null {
  const s = cards.get(host);
  return s && !s.el.hidden ? s.el : null;
}

/** Wires a row to the card: a resting pointer (after CARD_DELAY_MS) or focus on its link shows it. */
export function cardOnRow(host: HTMLElement, row: HTMLElement, info: CardInfo): void {
  row.addEventListener("mouseenter", () => {
    if (!allowed(host)) return;
    const s = stateOf(host);
    clearTimeout(s.timer);
    s.timer = setTimeout(() => showCard(host, row, info), CARD_DELAY_MS);
  });
  row.addEventListener("mouseleave", () => {
    if (!row.contains(document.activeElement)) hideCard(host);
    else clearTimeout(cards.get(host)?.timer);
  });
  row.addEventListener("focusin", (e) => {
    if ((e.target as HTMLElement).classList.contains("plan-chip")) showCard(host, row, info);
  });
  row.addEventListener("focusout", (e) => {
    if (!row.contains(e.relatedTarget as Node | null)) hideCard(host);
  });
}
