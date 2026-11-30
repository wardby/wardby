/**
 * The browser tab icon of a document or design page: the kind's own shape (core/documents/kind-icons.ts, the same
 * one the page's rail shows), filled in Wardby's navy with a gold accent so it reads at 16 px. An SVG with its own
 * dark-mode colours, inlined as a data: URI (the page CSP allows data: images), so it costs no request or route.
 */
import { DESIGN_SHAPE, DOCUMENT_SHAPE } from "../core/documents/kind-icons.js";

const NAVY = "#0a2850";
const GOLD = "#c8aa70";
const PAPER = "#fffaf0";
/** In a dark browser the shape turns light, so it stands out on a dark tab bar. */
const DARK = { navy: "#dbe4f3", gold: "#d9bf86", paper: "#0a2850" };

const style =
  `.n{fill:${NAVY}}.g{fill:${GOLD}}.s{stroke:${GOLD}}.p{fill:${PAPER}}` +
  `@media (prefers-color-scheme:dark){.n{fill:${DARK.navy}}.g{fill:${DARK.gold}}.s{stroke:${DARK.gold}}.p{fill:${DARK.paper}}}`;

const svg = (body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><style>${style}</style>${body}</svg>`;

/** The page, its fold in gold, and two thick text lines (three blur together at 16 px). */
const DOCUMENT = svg(
  `<path class="n" d="${DOCUMENT_SHAPE.outline}"/>` +
    `<path class="g" d="${DOCUMENT_SHAPE.fold}z"/>` +
    `<rect class="p" x="8" y="11.5" width="8" height="2" rx="1"/>` +
    `<rect class="p" x="8" y="15.5" width="5.5" height="2" rx="1"/>`,
);

/** The set square with its cut-out, and a gold edge along the long side. */
const DESIGN = svg(
  `<path class="n" fill-rule="evenodd" d="${DESIGN_SHAPE.outline} ${DESIGN_SHAPE.cutout}"/>` +
    `<path class="s" d="M3 3l18 18" stroke-width="2" stroke-linecap="round" fill="none"/>`,
);

const dataUri = (s: string) => `data:image/svg+xml,${encodeURIComponent(s)}`;
const LINKS = {
  document: `<link rel="icon" type="image/svg+xml" href="${dataUri(DOCUMENT)}">`,
  design: `<link rel="icon" type="image/svg+xml" href="${dataUri(DESIGN)}">`,
} as const;

/** The `<link rel="icon">` for a page of this kind. */
export function faviconLink(kind: "document" | "design"): string {
  return LINKS[kind];
}
