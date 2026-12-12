/**
 * Shapes in a drawn diagram, for comments on one shape. The diagram frame (mermaid.ts) measures each shape the
 * drawing has (a flowchart node, a state, a class, an entity) and sends its id, its label and its box as fractions
 * of the drawing; this page checks them (validShapes) and finds where each shape is written in the source
 * (shapeSpan), so a comment on a shape is an ordinary text anchor on those characters. Pure code: no DOM here, so
 * the frame, the page and the tests share it.
 */

/** A shape on a drawing: its id in the source, its label as drawn, and its box as fractions (0-1) of the drawing. */
export interface DiagramShape {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** At most this many shapes per diagram are offered; a bigger drawing is commented on whole or by its source. */
export const MAX_SHAPES = 400;
export const MAX_SHAPE_ID = 128;
export const MAX_SHAPE_LABEL = 120;

/** Mermaid's ids for shapes that come from the source: `<render id>-<kind>-<source id>-<counter>`. */
const SHAPE_ID = /^(?:flowchart|state|classId|entity)-(.+)-\d+$/;

/**
 * The source id of a drawn shape's element id (render id prefix removed), or null for one the source does not name
 * (a state diagram's start and end dots, clusters, edges).
 */
export function sourceIdOf(elementId: string, renderId: string): string | null {
  if (!elementId.startsWith(`${renderId}-`)) return null;
  const m = SHAPE_ID.exec(elementId.slice(renderId.length + 1));
  const id = m?.[1];
  if (!id || id.length > MAX_SHAPE_ID || id === "root_start" || id === "root_end") return null;
  return id;
}

const fraction = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1;

/**
 * Shapes as received from the frame, checked: well-formed entries only (strings of bounded length, boxes inside
 * the drawing), one per id, at most MAX_SHAPES. Anything else is dropped, never trusted.
 */
export function validShapes(value: unknown): DiagramShape[] {
  if (!Array.isArray(value)) return [];
  const out: DiagramShape[] = [];
  const seen = new Set<string>();
  for (const s of value.slice(0, MAX_SHAPES)) {
    if (!s || typeof s !== "object") continue;
    const { id, label, x, y, w, h } = s as Record<string, unknown>;
    if (typeof id !== "string" || !id || id.length > MAX_SHAPE_ID || /[\s<>"'`]/.test(id) || seen.has(id)) continue;
    if (typeof label !== "string") continue;
    if (![x, y, w, h].every(fraction)) continue;
    const box = { x: x as number, y: y as number, w: w as number, h: h as number };
    if (box.w <= 0 || box.h <= 0 || box.x + box.w > 1.0001 || box.y + box.h > 1.0001) continue;
    seen.add(id);
    out.push({ id, label: label.replace(/\s+/g, " ").trim().slice(0, MAX_SHAPE_LABEL), ...box });
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const OPEN: Record<string, string> = { "[": "]", "(": ")", "{": "}" };

/**
 * Where shape `id` is written in a diagram's source: the characters [start, end) of its first definition (the id
 * with its shape and label, `B{Reviewed?}`), else of its first mention (`Animal`, `CUSTOMER`). The first line (the
 * diagram type) is never a match. Null when the source does not name it.
 */
export function shapeSpan(source: string, id: string): { start: number; end: number } | null {
  if (!id) return null;
  const firstBreak = source.indexOf("\n");
  const from = firstBreak < 0 ? source.length : firstBreak + 1;
  // The id as a whole token: not part of a longer name (letters, digits, _ and - continue a Mermaid id).
  const token = new RegExp(`(?<![\\w-])${escape(id)}(?![\\w-])`, "g");
  token.lastIndex = from;
  let first: { start: number; end: number } | null = null;
  for (let m = token.exec(source); m; m = token.exec(source)) {
    const start = m.index;
    const after = start + id.length;
    const opener = source[after];
    if (opener && OPEN[opener]) {
      const end = closeOf(source, after);
      if (end !== null) return { start, end };
    }
    first ??= { start, end: after };
  }
  return first;
}

/** The index just past the bracket that closes the one at `at` (nested brackets and quoted text skipped). */
function closeOf(source: string, at: number): number | null {
  const stack: string[] = [];
  let quote: string | null = null;
  for (let i = at; i < source.length; i++) {
    const c = source[i];
    if (c === "\n") return null;
    if (quote) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"') quote = c;
    else if (OPEN[c]) stack.push(OPEN[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i + 1;
    }
  }
  return null;
}

/**
 * Measures the shapes of a sanitised drawing laid out in a document (the frame does this). `svg` must be in a
 * rendered document so boxes can be read. Boxes are fractions of the SVG's own box, so they fit the image at any
 * size.
 */
export function measureShapes(svg: SVGSVGElement, renderId: string): DiagramShape[] {
  const whole = svg.getBoundingClientRect();
  if (whole.width <= 0 || whole.height <= 0) return [];
  const out: unknown[] = [];
  for (const el of svg.querySelectorAll<SVGGElement>("g.node[id]")) {
    const id = sourceIdOf(el.id, renderId);
    if (!id) continue;
    const r = el.getBoundingClientRect();
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    const x = clamp((r.left - whole.left) / whole.width);
    const y = clamp((r.top - whole.top) / whole.height);
    out.push({
      id,
      label: el.textContent ?? "",
      x,
      y,
      w: clamp((r.right - whole.left) / whole.width) - x,
      h: clamp((r.bottom - whole.top) / whole.height) - y,
    });
  }
  return validShapes(out);
}
