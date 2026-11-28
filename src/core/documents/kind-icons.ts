/**
 * The two kinds' shapes, on a 24-unit grid: the one source for the page's line icons (web/app/icons.ts, the rail and
 * buttons) and the browser tab icons (web/favicon.ts), so a document or design looks the same wherever it is shown.
 */

/** A document (Markdown): a page with a folded corner. The outline, then the fold. */
export const DOCUMENT_SHAPE = {
  outline: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z",
  fold: "M14 3v5h5",
} as const;

/**
 * A design: a set square (drafting triangle) with its inner cut-out, both outlines, the inner one centred on the
 * outer's incentre (8.27, 15.73) at 0.4 scale, so the band between them is even on all three sides.
 */
export const DESIGN_SHAPE = {
  outline: "M3 21V3l18 18z",
  cutout: "M6.2 10.6v7.2h7.2z",
} as const;
