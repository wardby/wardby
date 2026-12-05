/** The page or design icon that sits left of a document's title in the work app's lists (#721). */
import { h } from "./dom.js";
import { icon } from "./icons.js";

/** A design gets the design icon; anything else is a document and gets the page icon. */
export const kindIcon = (kind: string | null | undefined): HTMLElement =>
  h("span", { class: "plan-kind", aria: { hidden: "true" } }, icon(kind === "design" ? "design" : "page"));

/**
 * The kind, said in words: the icon is hidden from assistive technology, so the title it sits beside carries the
 * kind in its tooltip and name (as the plan bar's chips do).
 */
export const kindTitle = (kind: string | null | undefined, name: string): string =>
  `${name} (${kind === "design" ? "design" : "document"})`;
