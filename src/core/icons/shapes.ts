/**
 * Small line icons for the review actions (24-unit grid, 1.75 stroke, `currentColor`): the one source for the web
 * page's buttons (web/app/icons.ts) and the MCP card's (mcp/apps/document-card.ts), so an action looks the same on
 * both. Decorative: a button's label names the action, so each icon is aria-hidden.
 */
import { DESIGN_SHAPE, DOCUMENT_SHAPE } from "../documents/kind-icons.js";

export type Shape =
  ["path", string] | ["circle", number, number, number] | ["rect", number, number, number, number, number];

export const SHAPES = {
  /** Choose this option: one picked out of several (a selected radio). */
  choose: [
    ["circle", 12, 12, 9],
    ["circle", 12, 12, 3.5],
  ],
  /** Approve. */
  approve: [["path", "M20 6.5 9.5 17 4 11.5"]],
  /** Request changes: edit it. */
  changes: [["path", "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4zM13.5 6.5l4 4"]],
  /** Start review: send it to the reviewers. */
  send: [["path", "M21 3 10 14M21 3l-7 18-4-7-7-4 18-7z"]],
  /** Unarchive: back out of the archive. */
  unarchive: [
    ["rect", 3, 4, 18, 4.5, 1],
    ["path", "M5 8.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5M12 17v-5.5M9.5 14 12 11.5l2.5 2.5"],
  ],
  /** Reject: out of the plan. */
  reject: [["path", "M17 7 7 17M7 7l10 10"]],
  /** Edit reviewers: people. */
  reviewers: [
    ["circle", 9, 8, 3.5],
    ["path", "M3 20v-1.5A4.5 4.5 0 0 1 7.5 14h3a4.5 4.5 0 0 1 4.5 4.5V20"],
    ["path", "M16 4.6a3.5 3.5 0 0 1 0 6.8M21 20v-1.5a4.5 4.5 0 0 0-3-4.2"],
  ],
  /** Force approve: over the missing verdicts. */
  force: [["path", "M13 3 5 13.5h6L10 21l8-10.5h-6L13 3z"]],
  /** Reopen for review: back around. */
  reopen: [
    ["path", "M4 12a8 8 0 1 0 2.6-5.9"],
    ["path", "M4 4v4.5h4.5"],
  ],
  /** Archive: put away. */
  archive: [
    ["rect", 3, 4, 18, 4.5, 1],
    ["path", "M5 8.5V18a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8.5M10 12.5h4"],
  ],
  /** Comment: a speech bubble. */
  comment: [["path", "M20 11.5a7.5 7.5 0 0 1-10.9 6.7L4 19.5l1.3-4.6A7.5 7.5 0 1 1 20 11.5z"]],
  /** A comment link: two links of a chain. */
  link: [
    ["path", "M10 14a4 4 0 0 0 5.7 0l3.1-3.1a4 4 0 0 0-5.7-5.7l-1 1"],
    ["path", "M14 10a4 4 0 0 0-5.7 0l-3.1 3.1a4 4 0 0 0 5.7 5.7l1-1"],
  ],
  /** Share: an arrow leaving an open-top box. */
  share: [
    [
      "path",
      "M8 10H6.5A1.5 1.5 0 0 0 5 11.5v7A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5v-7a1.5 1.5 0 0 0-1.5-1.5H16",
    ],
    ["path", "M12 14.5V3.5M8.5 7 12 3.5 15.5 7"],
  ],
  /** Overview: every board at once. */
  overview: [
    ["rect", 4, 4, 6.5, 6.5, 1],
    ["rect", 13.5, 4, 6.5, 6.5, 1],
    ["rect", 4, 13.5, 6.5, 6.5, 1],
    ["rect", 13.5, 13.5, 6.5, 6.5, 1],
  ],
  /** Play: the prototype. */
  play: [["path", "M7 4.5v15l12-7.5z"]],
  /** Export: out of the page. */
  export: [["path", "M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14"]],
  /** Undo: back one step. */
  undo: [
    ["path", "M9 14 4 9l5-5"],
    ["path", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
  ],
  /** Redo: forward one step. */
  redo: [
    ["path", "m15 14 5-5-5-5"],
    ["path", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13"],
  ],
  /** More actions: an overflow menu ("⋯"). */
  more: [
    ["circle", 5, 12, 1],
    ["circle", 12, 12, 1],
    ["circle", 19, 12, 1],
  ],
  /** A document (Markdown): a page with a folded corner (core/documents/kind-icons.ts, shared with the tab icon). */
  page: [
    ["path", DOCUMENT_SHAPE.outline],
    ["path", DOCUMENT_SHAPE.fold],
  ],
  /** A design: a set square with its inner cut-out (core/documents/kind-icons.ts, shared with the tab icon). */
  design: [
    ["path", DESIGN_SHAPE.outline],
    ["path", DESIGN_SHAPE.cutout],
  ],
  /** Park: pause. */
  park: [["path", "M8.5 5v14M15.5 5v14"]],
  /** Unpark: carry on. */
  unpark: [["path", "M6 5v14M10.5 5l9 7-9 7z"]],
  /** Stop: a square. */
  stop: [["rect", 6, 6, 12, 12, 1.5]],
  /** Mark done: a tick. */
  done: [["path", "M4.5 12.5l4.5 4.5 10.5-10.5"]],
  /** Search or jump to. */
  search: [
    ["circle", 10.5, 10.5, 6.5],
    ["path", "M15.5 15.5 21 21"],
  ],
  /** Zoom in: a magnifier with a plus. */
  zoomIn: [
    ["circle", 10.5, 10.5, 6.5],
    ["path", "M15.5 15.5 21 21M10.5 7.75v5.5M7.75 10.5h5.5"],
  ],
  /** Zoom out: a magnifier with a minus. */
  zoomOut: [
    ["circle", 10.5, 10.5, 6.5],
    ["path", "M15.5 15.5 21 21M7.75 10.5h5.5"],
  ],
  /** Source: code brackets. */
  code: [["path", "M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5M13.5 4.5l-3 15"]],
  /** Copy: one sheet over another. */
  copy: [
    ["rect", 8.5, 8.5, 11.5, 11.5, 1.5],
    ["path", "M15.5 8.5V5.5A1.5 1.5 0 0 0 14 4H5.5A1.5 1.5 0 0 0 4 5.5V14a1.5 1.5 0 0 0 1.5 1.5h3"],
  ],
  /** Full screen: four corners pointing out. */
  fullscreen: [["path", "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"]],
  /** Waiting for me: an inbox. */
  inbox: [["path", "M3 13.5 6.75 4.5h10.5L21 13.5v6H3zM3 13.5h5.25l1.5 3h4.5l1.5-3H21"]],
  /** Active: board columns. */
  board: [["path", "M3.75 4.5h4.5v15h-4.5zM9.75 4.5h4.5V15h-4.5zM15.75 4.5h4.5V12h-4.5z"]],
  /** List layout: rows. */
  list: [["path", "M8.25 6h12M8.25 12h12M8.25 18h12M3.75 6h.01M3.75 12h.01M3.75 18h.01"]],
  pin: [
    [
      "path",
      "M15 3.75l5.25 5.25-3 1.5-3.75 3.75.75 4.5-1.5 1.5-3.75-3.75L4.5 21l-.75-.75 4.5-4.5L4.5 12l1.5-1.5 4.5.75 3.75-3.75z",
    ],
  ],
  /** Open the navigation (the work sidebar, as a drawer): a panel with its left column marked. */
  sidebar: [
    ["rect", 3.75, 4.5, 16.5, 15, 2],
    ["path", "M9.75 4.5v15"],
  ],
  /** Projects: a folder. */
  folder: [["path", "M3 6h6l2.25 2.25H21V19.5H3z"]],
  /** Attach to issue: a link. */
  attach: [
    [
      "path",
      "M9.75 14.25l4.5-4.5M10.5 6.75l1.8-1.8a3.75 3.75 0 0 1 5.25 5.25L15.75 12M13.5 17.25l-1.8 1.8a3.75 3.75 0 0 1-5.25-5.25L8.25 12",
    ],
  ],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof SHAPES;

/** The icon's root attributes, as both surfaces draw it. */
export function iconAttributes(name: IconName): Record<string, string> {
  return {
    viewBox: "0 0 24 24",
    width: "15",
    height: "15",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": name === "design" ? "1.5" : "1.75",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
    focusable: "false",
    class: "icon",
  };
}

/** The icon as SVG markup (fixed shapes and numbers only: no data reaches it), for a page built as a string. */
export function iconSvg(name: IconName): string {
  const attrs = (o: Record<string, string | number>) =>
    Object.entries(o)
      .map(([k, v]) => ` ${k}="${v}"`)
      .join("");
  const parts = (SHAPES[name] as Shape[]).map((shape) => {
    if (shape[0] === "path") return `<path${attrs({ d: shape[1] })}/>`;
    if (shape[0] === "circle") return `<circle${attrs({ cx: shape[1], cy: shape[2], r: shape[3] })}/>`;
    const [, x, y, width, height, rx] = shape;
    return `<rect${attrs({ x, y, width, height, rx })}/>`;
  });
  return `<svg${attrs(iconAttributes(name))}>${parts.join("")}</svg>`;
}
