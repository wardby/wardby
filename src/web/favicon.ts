/**
 * The browser tab icon of a document or design page: the kind's own shape (core/documents/kind-icons.ts, the same
 * one the page's rail shows), filled in Wardby's navy with a gold accent so it reads at 16 px. An SVG with its own
 * dark-mode colours, inlined as a data: URI (the page CSP allows data: images), so it costs no request or route.
 *
 * The work index (`/d/`) has its own: a list with a gold check on its top row, and a variant with a gold dot that
 * the page switches to while something is waiting for the viewer (WORK_FAVICON, workFaviconHref). This module has
 * no Node imports, so the work bundle imports those from here.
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

/** Three thick rows (a list), the top one shorter with a gold check before it. */
const WORK_BODY =
  `<path class="s" d="M2.5 5.5l2 2 3.5-4" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/>` +
  `<rect class="n" x="10" y="3.5" width="11" height="4" rx="1.5"/>` +
  `<rect class="n" x="3" y="10" width="18" height="4" rx="1.5"/>` +
  `<rect class="n" x="3" y="16.5" width="18" height="4" rx="1.5"/>`;
const WORK = svg(WORK_BODY);
/** The list with a gold dot at the top right, ringed in paper (navy in a dark browser) so it reads on any tab bar. */
const WORK_WAITING = svg(
  WORK_BODY + `<circle class="p" cx="19" cy="5" r="5"/><circle class="g" cx="19" cy="5" r="3.6"/>`,
);

const dataUri = (s: string) => `data:image/svg+xml,${encodeURIComponent(s)}`;

/** The work page's icon hrefs: plain, and with the waiting dot. */
export const WORK_FAVICON = { plain: dataUri(WORK), waiting: dataUri(WORK_WAITING) } as const;

/** The work page's icon for its loaded Waiting for me count: the dot while it is above 0; plain at 0 or unknown. */
export function workFaviconHref(waiting: number | null): string {
  return waiting !== null && waiting > 0 ? WORK_FAVICON.waiting : WORK_FAVICON.plain;
}

const link = (href: string) => `<link rel="icon" type="image/svg+xml" href="${href}">`;
const LINKS = {
  document: link(dataUri(DOCUMENT)),
  design: link(dataUri(DESIGN)),
  work: link(WORK_FAVICON.plain),
} as const;

/** The `<link rel="icon">` for a page of this kind. */
export function faviconLink(kind: "document" | "design" | "work"): string {
  return LINKS[kind];
}
