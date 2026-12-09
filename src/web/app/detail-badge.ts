/**
 * A badge whose visible text is its accessible name, with a detail (an agent's level and tier) that a screen reader
 * reads after it and a mouse shows on hover. Not `title` or `aria-description`: on a plain span, `title` becomes the
 * accessible name and hides the visible text (WCAG 2.5.3, Label in Name). The hover tip is CSS (`data-tip`, styles.css),
 * shown only on hover, so it is never read twice.
 */
import { h } from "./dom.js";

export function detailBadge(className: string, text: string, detail: string | null): HTMLSpanElement {
  if (!detail) return h("span", { class: className }, text);
  return h(
    "span",
    { class: `${className} has-tip`, data: { tip: detail } },
    text,
    h("span", { class: "sr-only" }, `, ${detail}`),
  );
}
