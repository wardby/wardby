/**
 * The diagram frame's pure parts (mermaid.ts is the frame's entry): the mermaid config built from the page's
 * theme, the sanitiser, the SVG's natural size, and where a parse failed. Nothing here touches the page.
 */
import DOMPurify from "dompurify";

const MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

const BASE = {
  startOnLoad: false,
  securityLevel: "strict",
  htmlLabels: false,
  fontSize: 15,
  // One font for measuring (in the frame) and drawing (in the page's image): with mermaid's default list the two
  // can pick different fonts, and text then spills out of the boxes sized for it.
  fontFamily: FONT,
  sequence: {
    wrap: true,
    width: 160,
    noteMargin: 12,
    boxMargin: 10,
    actorFontSize: 14,
    messageFontSize: 14,
    noteFontSize: 14,
    actorFontFamily: FONT,
    messageFontFamily: FONT,
    noteFontFamily: FONT,
  },
  flowchart: { htmlLabels: false, curve: "basis", padding: 10, nodeSpacing: 36, rankSpacing: 44 },
  // Gantt charts take the frame's whole width unless told otherwise: a column-sized chart keeps its text readable
  // once the page fits it, and short day labels stop the axis labels running into each other.
  gantt: {
    useWidth: 640,
    fontSize: 13,
    sectionFontSize: 13,
    barHeight: 24,
    barGap: 6,
    topPadding: 44,
    leftPadding: 72,
    gridLineStartPadding: 30,
    axisFormat: "%b %e",
  },
} as const;

/** "#rrggbb" + alpha → "#rrggbbaa"; anything else (already validated as a hex colour) is kept as it is. */
const withAlpha = (hex: string, alpha: string) => (/^#[0-9a-f]{6}$/i.test(hex) ? `${hex}${alpha}` : hex);

/**
 * The look of the drawing, built here from validated colours only (never CSS sent by the page): rounded boxes,
 * the decision diamond tinted with the accent, labels on the card's own colour. It goes inside the SVG's own
 * <style>, which the page shows as an image, so the page's CSP is never involved.
 */
function themeCss(vars: Record<string, string>): string {
  const accent = vars.wardbyAccent ?? "#2f6fed";
  const surface = vars.wardbySurface ?? "#ffffff";
  const text = vars.textColor ?? "#1b1b1f";
  const line = vars.lineColor ?? "#8a8a92";
  return [
    // Rounded boxes: rectangles only (rx/ry on an ellipse would shrink it to a dot).
    ".node rect, .node rect.label-container { rx: 8px; ry: 8px; }",
    `.node polygon { fill: ${withAlpha(accent, "26")} !important; stroke: ${withAlpha(accent, "80")} !important; }`,
    // Edge labels sit on the card's colour; only their background box takes it, never the text.
    `.edgeLabel rect, .labelBkg { background-color: ${surface} !important; fill: ${surface} !important; }`,
    `.edgeLabel text, .edgeLabel tspan { fill: ${text} !important; stroke: none !important; }`,
    ".edgePath path, .flowchart-link { stroke-width: 1.2px; }",
    // Tree view hard-codes black labels and lines: give it the page's text and line colours, and a monospace
    // face, since its labels are file and folder names.
    `.treeView-node-label { fill: ${text} !important; font-family: ${MONO}; font-size: 14px !important; }`,
    `.treeView-node-line { stroke: ${line} !important; }`,
    // HTML labels (foreignObject) take the page's text colour; event modeling's lane titles are SVG text.
    // (No "foreignObject" in selectors: mermaid lowercases them, and inside an SVG image tag names match exactly.)
    `div, span, p { color: ${text}; }`,
    // Event modeling colours its labels inline (dark, for its default light boxes): the page's text wins.
    `.em-box * { color: ${text} !important; }`,
    `.em-swimlane text, text.em-swimlane { fill: ${line} !important; }`,
    // Use cases: the ovals and boxes take the line colour (the border colour all but vanishes on the card),
    // their SVG-text labels are centred like flowchart labels (mermaid leaves them anchored at the start), and
    // stereotypes lose the stroke they inherit, which smears small text.
    `.usecase-element > ellipse, .usecase-element > rect, .usecase-element > path { stroke: ${line} !important; stroke-width: 1.5px !important; }`,
    ".usecase-element .label text { text-anchor: middle; }",
    `g.usecase-stereotype, g.usecase-stereotype text, tspan.usecase-stereotype { stroke: none !important; fill: ${line} !important; }`,
    `.treeView-node-description { fill: ${line} !important; font-family: ${MONO}; font-size: 13px !important; }`,
  ].join(" ");
}

/**
 * Categorical colours for diagrams that colour by series (pie slices, mindmap and timeline branches, journey
 * sections, git branches). Fixed here, not sent by the page: the page's own colours are neutrals, and these must
 * stay apart from each other and from the card. Lighter steps in dark mode so they hold up on a dark card.
 */
const SERIES = {
  light: [
    "#3f73cc",
    "#b9542f",
    "#3d8a61",
    "#7fa3dc",
    "#b54a70",
    "#8a6bbf",
    "#c28a1e",
    "#3f9aa3",
    "#8d6248",
    "#6f7784",
    "#9a8c2c",
    "#c26e9e",
  ],
  dark: [
    "#5085e0",
    "#c8603a",
    "#4b9e72",
    "#a9c6f2",
    "#c95b82",
    "#9c80d6",
    "#d9a23a",
    "#55b2bb",
    "#a87a5e",
    "#8f98a6",
    "#b8a944",
    "#dc8cbb",
  ],
} as const;

/** Gantt colours from the series and the page's neutrals: tinted bars with a solid edge, quiet row bands. */
function ganttVars(dark: boolean, vars: Record<string, string>): Record<string, string> {
  const [first, second, third] = dark ? SERIES.dark : SERIES.light;
  const text = vars.textColor ?? (dark ? "#e8e8ea" : "#1b1b1f");
  const grid = vars.clusterBorder ?? (dark ? "#3a3a40" : "#d8d8dc");
  const muted = vars.lineColor ?? "#8a8a92";
  return {
    sectionBkgColor: withAlpha(text, "0a"),
    sectionBkgColor2: withAlpha(text, "0a"),
    altSectionBkgColor: withAlpha(text, "00"),
    gridColor: grid,
    taskBkgColor: withAlpha(first, "4d"),
    taskBorderColor: first,
    activeTaskBkgColor: withAlpha(second, "4d"),
    activeTaskBorderColor: second,
    doneTaskBkgColor: withAlpha(muted, "40"),
    doneTaskBorderColor: muted,
    critBkgColor: withAlpha(third, "4d"),
    critBorderColor: third,
    taskTextColor: text,
    taskTextLightColor: text,
    taskTextDarkColor: text,
    taskTextOutsideColor: text,
    taskTextClickableColor: text,
    todayLineColor: dark ? "#ff6b6b" : "#d1242f",
    excludeBkgColor: withAlpha(muted, "1a"),
  };
}

/** Event modeling's lanes and boxes (it ignores the base theme and defaults to light fills). */
function eventModelVars(dark: boolean, vars: Record<string, string>): Record<string, string> {
  const c = dark ? SERIES.dark : SERIES.light;
  const text = vars.textColor ?? (dark ? "#e8e8ea" : "#1b1b1f");
  const muted = vars.lineColor ?? "#8a8a92";
  return {
    emSwimlaneBackgroundOdd: withAlpha(text, "08"),
    emSwimlaneBackgroundStroke: vars.clusterBorder ?? muted,
    emArrowhead: muted,
    emUiFill: withAlpha(text, "14"),
    emUiStroke: muted,
    emCommandFill: withAlpha(c[0], "40"),
    emCommandStroke: c[0],
    emEventFill: withAlpha(c[1], "40"),
    emEventStroke: c[1],
    emReadModelFill: withAlpha(c[2], "40"),
    emReadModelStroke: c[2],
    emProcessorFill: withAlpha(c[4], "40"),
    emProcessorStroke: c[4],
  };
}

function seriesVars(dark: boolean, text: string | undefined, card: string | undefined): Record<string, string> {
  const colours = dark ? SERIES.dark : SERIES.light;
  const out: Record<string, string> = {};
  colours.forEach((c, i) => {
    out[`pie${i + 1}`] = c;
    out[`cScale${i}`] = c;
    if (i < 8) out[`git${i}`] = c;
  });
  // Text on a slice or branch: dark text reads on every step of both palettes.
  const onColour = "#1b1b1f";
  for (let i = 0; i < colours.length; i++) out[`cScaleLabel${i}`] = onColour;
  out.pieSectionTextColor = onColour;
  out.pieOpacity = "1";
  if (card) out.pieStrokeColor = card;
  if (card) out.pieOuterStrokeColor = card;
  if (text) {
    out.pieTitleTextColor = text;
    out.pieLegendTextColor = text;
  }
  return out;
}

/** Only colour variables, only hex values: the page's theme (diagrams.ts pageTheme), nothing else. */
const COLOUR = /^#[0-9a-f]{3,8}$/i;
export function themeConfig(theme: unknown) {
  const t = theme as { darkMode?: unknown; vars?: unknown } | null;
  const vars: Record<string, string> = {};
  if (t?.vars && typeof t.vars === "object") {
    for (const [k, v] of Object.entries(t.vars as Record<string, unknown>)) {
      if (/^[A-Za-z]{1,40}$/.test(k) && typeof v === "string" && COLOUR.test(v)) vars[k] = v;
    }
  }
  return {
    ...BASE,
    theme: "base" as const,
    darkMode: t?.darkMode === true,
    themeVariables: {
      ...vars,
      ...seriesVars(t?.darkMode === true, vars.textColor, vars.wardbySurface),
      ...ganttVars(t?.darkMode === true, vars),
      ...eventModelVars(t?.darkMode === true, vars),
      darkMode: t?.darkMode === true,
      fontFamily: FONT,
    },
    themeCSS: themeCss(vars),
  };
}

/**
 * Gantt axes pick their tick spacing themselves, often finer than the label format shows (a tick every 12 hours
 * labelled by day, so each date twice). Keep the grid line, drop a label that repeats the one before it.
 */
function dropRepeatedTicks(root: Element): void {
  for (const axis of root.querySelectorAll("g.grid")) {
    let previous: string | null = null;
    for (const label of axis.querySelectorAll("g.tick text")) {
      const text = label.textContent ?? "";
      if (text === previous) label.remove();
      else previous = text;
    }
  }
}

/**
 * Mermaid sizes its SVG as width="100%"; shown as an image that becomes a 300 px default and squeezes the
 * diagram. Give it the viewBox's own size instead, so the page shows it at full size and scrolls it sideways.
 */
export function naturalSize(svg: string): string {
  // Parsed as HTML (how DOMPurify wrote it: HTML labels may hold <br> and the like), serialised back as XML,
  // which is the only form an image accepts.
  const root = new DOMParser().parseFromString(svg, "text/html").querySelector("svg");
  if (!root) return svg;
  const box = (root.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite)) {
    dropRepeatedTicks(root);
    root.setAttribute("width", String(Math.ceil(box[2])));
    root.setAttribute("height", String(Math.ceil(box[3])));
    root.removeAttribute("style");
  }
  // The HTML parser keeps "xmlns" as a plain attribute; the serialiser declares namespaces itself, and some
  // serialisers would then write it twice (not well-formed XML, so no image).
  for (const el of root.querySelectorAll("[xmlns]")) el.removeAttribute("xmlns");
  return new XMLSerializer().serializeToString(root);
}

/**
 * Mermaid's SVG, sanitised: no script, no event handlers, no links out. Some diagrams (event modeling, and any
 * using HTML labels) put their labels in <foreignObject> as HTML: that is kept, sanitised like the rest. DOMPurify
 * 3.5 no longer lets HTML sit inside foreignObject unless asked; it is asked here because the page shows the result
 * only as an image (no script runs and nothing loads there).
 */
export function sanitizeSvg(svg: string): string {
  return DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true, html: true },
    ADD_TAGS: ["style", "foreignObject"],
    HTML_INTEGRATION_POINTS: { foreignobject: true },
  });
}

/**
 * Where a parse failed, from the parser's own record (jison's `hash`): the 1-based line and column of the last
 * token it read, whether the input simply ended, the text it found, and the token names it wanted. The page
 * turns these into words (diagrams.ts explainError). Absent for errors that are not parse errors.
 */
export function parseDetail(e: unknown) {
  const hash = (
    e as {
      hash?: {
        text?: unknown;
        token?: unknown;
        loc?: { first_line?: unknown; first_column?: unknown };
        expected?: unknown;
      };
    }
  )?.hash;
  if (!hash || typeof hash.loc?.first_line !== "number") return undefined;
  return {
    line: hash.loc.first_line,
    column: typeof hash.loc.first_column === "number" ? hash.loc.first_column : 0,
    ended: hash.token === 1 || hash.token === "EOF",
    found: typeof hash.text === "string" ? hash.text.slice(0, 80) : "",
    expected: Array.isArray(hash.expected)
      ? hash.expected.filter((x): x is string => typeof x === "string").slice(0, 30)
      : [],
  };
}
