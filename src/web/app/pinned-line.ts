/**
 * A project's pinned documents as one compact line: the pin icon, the first few titles as links (each with its state
 * words as its tooltip), then "+N more". Shared by the Projects card and row (work-projects.ts) and the document
 * page's side bar (plan-bar.ts). No pins: nothing. Every string is set as text (dom.ts h()).
 */
import { h } from "./dom.js";
import { icon } from "./icons.js";

/** How many pinned documents a card or row names before "+N more". */
export const PINS_SHOWN = 3;

/** What the line needs of a pin: its document, title, state words and page. */
export interface PinLink {
  documentId: string;
  title: string;
  words: string;
  pagePath: string;
}

/**
 * A project's pinned documents on its card or row: the first few as links, then how many more; none: nothing.
 * `limit` names how many to show (the side bar's filter shows them all, so every pin can match).
 */
export function pinnedLine(
  p: { id: string; pinned?: readonly PinLink[] },
  limit: number = PINS_SHOWN,
): HTMLElement | null {
  const pins = p.pinned ?? [];
  if (pins.length === 0) return null;
  const shown = pins.slice(0, limit);
  const more = pins.length - shown.length;
  return h(
    "div",
    { class: "p-pinned-line", aria: { label: "Pinned" } },
    icon("pin"),
    ...shown.flatMap((pin, i) => [
      i > 0 ? h("span", { class: "muted", aria: { hidden: "true" } }, " · ") : null,
      h(
        "a",
        {
          attrs: { href: pin.pagePath, title: pin.words },
          data: { focusKey: `project:${p.id}:pin-${pin.documentId}` },
        },
        pin.title,
      ),
    ]),
    more > 0 ? h("span", { class: "muted", aria: { hidden: "true" } }, " · ") : null,
    more > 0 ? h("span", { class: "muted p-pinned-more" }, `+${more} more`) : null,
  );
}
