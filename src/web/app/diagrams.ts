/**
 * Mermaid diagrams on the document page (page-only: the shared schema, the saved Markdown and the
 * plain text comments anchor on are unchanged). A ```mermaid code block keeps its source in the
 * document. A card before it shows the drawn diagram (header: Source toggle + Copy) and a bar after it shows
 * a parse error; the code itself sits between them, folded away until asked for. Both are widgets with stable
 * keys, so ProseMirror keeps their DOM and this plugin updates them in place: an edit that breaks the source
 * keeps the last good drawing on screen and only fills the error bar.
 *
 * Diagrams are drawn in the diagram frame (mermaid.ts; the path comes from the page shell's
 * <meta name="wardby-diagram-frame">): a hidden iframe, sandboxed to an opaque origin, added the first time
 * the page meets a diagram, so a page without diagrams never loads mermaid. The frame answers with sanitised
 * SVG text; this page shows it only as a data: image, so none of it enters the DOM as markup.
 */
import { Extension } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { asParseDetail, explainError, type ParseDetail } from "./diagram-errors.js";
import { shapeSpan, validShapes, type DiagramShape } from "./diagram-shapes.js";
import { openDiagramViewer, openViewer, type ViewerShapes } from "./diagram-viewer.js";
import { icon } from "./icons.js";
import { iconButton } from "./ui-parts.js";

/** A diagram's name for screen readers and the full-screen title: its first source line ("flowchart LR"). */
export function diagramName(source: string): string {
  const first = source
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("%%") && l !== "---");
  if (!first) return "Diagram";
  return `Diagram: ${first.length > 60 ? `${first.slice(0, 60)}…` : first}`;
}

type Reply = { id: number; svg?: unknown; shapes?: unknown; error?: unknown; detail?: unknown };
/** A drawing: its data: image URL and its shapes (diagram-shapes.ts), already checked. */
type Drawing = { url: string; shapes: DiagramShape[] };

/** Mermaid could not read the source; `detail` says where, when the parser said so. */
class DiagramError extends Error {
  constructor(
    message: string,
    readonly detail: ParseDetail | undefined,
  ) {
    super(message);
  }
}

/**
 * No frame could run here (blocked, failed to load, or too slow to start). Every diagram then shows its source
 * with one plain line, never an endless "Drawing diagram…".
 */
export class DiagramsUnavailable extends Error {}

/**
 * The frame's sandbox, strongest first. An opaque origin ("allow-scripts" alone) keeps the frame from reaching
 * this page at all; some embedded browsers refuse such frames, so the second try keeps the page's origin. That
 * frame is still bound by its own CSP (security.ts diagramFrameHeaders): only the mermaid bundle can run there
 * (no inline script, no eval) and it can make no requests.
 */
const SANDBOXES = ["allow-scripts", "allow-scripts allow-same-origin"] as const;

/**
 * A frame's load event fires only after its script has run, and the script says "ready" as it starts: no word
 * shortly after load means the frame is blocked (a blocked frame loads the browser's error page at once).
 */
const READY_AFTER_LOAD_MS = 1000;
const READY_AT_MOST_MS = 30000;
/** One diagram that the frame never answers fails on its own. */
const RENDER_AT_MOST_MS = 15000;

let frame: Promise<Window> | null = null;
let nextId = 0;
const pending = new Map<number, { resolve: (drawing: Drawing) => void; reject: (e: Error) => void }>();

function tryFrame(path: string, sandbox: string): Promise<Window> {
  return new Promise<Window>((resolve, reject) => {
    const iframe = document.createElement("iframe");
    iframe.className = "diagram-frame";
    iframe.title = "Diagram renderer";
    iframe.setAttribute("aria-hidden", "true");
    iframe.tabIndex = -1;
    iframe.setAttribute("sandbox", sandbox);
    iframe.src = path;
    let ready = false;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow) return;
      const data = event.data as (Reply & { ready?: boolean }) | null;
      if (data?.ready) {
        ready = true;
        window.clearTimeout(overall);
        resolve(iframe.contentWindow!);
        return;
      }
      if (typeof data?.id !== "number") return;
      const waiter = pending.get(data.id);
      if (!waiter) return;
      pending.delete(data.id);
      if (typeof data.svg === "string" && data.svg.startsWith("<svg")) {
        // Not parsed here: parsing the SVG in this page would apply its styles against this page's CSP. It is
        // shown only as an image, which runs no script and loads nothing; the frame has already sanitised it.
        // The shapes are checked field by field (validShapes): ids, label text and box fractions, nothing else.
        waiter.resolve({
          url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data.svg)}`,
          shapes: validShapes(data.shapes),
        });
      } else
        waiter.reject(
          new DiagramError(
            typeof data.error === "string" ? data.error : "The diagram could not be drawn.",
            asParseDetail(data.detail),
          ),
        );
    };
    const fail = () => {
      if (ready) return;
      window.clearTimeout(overall);
      window.removeEventListener("message", onMessage);
      iframe.remove();
      reject(new DiagramsUnavailable("Diagrams can't be drawn in this browser, so the source is shown."));
    };
    const overall = window.setTimeout(fail, READY_AT_MOST_MS);
    iframe.addEventListener("load", () => window.setTimeout(fail, READY_AFTER_LOAD_MS));
    iframe.addEventListener("error", fail);
    window.addEventListener("message", onMessage);
    document.body.append(iframe);
  });
}

function openFrame(): Promise<Window> {
  // A failure stays for the page's life: no new frame on every edit or redraw (reloading tries again).
  frame ??= (async () => {
    const path = document.querySelector<HTMLMetaElement>('meta[name="wardby-diagram-frame"]')?.content;
    if (!path) throw new DiagramsUnavailable("Diagrams are not available on this server.");
    let last: unknown;
    for (const sandbox of SANDBOXES) {
      try {
        return await tryFrame(path, sandbox);
      } catch (e) {
        last = e;
      }
    }
    throw last;
  })();
  return frame;
}

/** Mermaid "base" theme variables from the page's own colours (styles.css), for light and dark alike. */
export type DiagramTheme = { darkMode: boolean; vars: Record<string, string> };

function pageTheme(): DiagramTheme {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  const [bg, surface, border, text, muted, accent] = [
    "--bg",
    "--surface",
    "--border",
    "--text",
    "--muted",
    "--accent",
  ].map(v);
  return {
    darkMode: matchMedia("(prefers-color-scheme: dark)").matches,
    vars: {
      background: surface,
      mainBkg: surface,
      primaryColor: surface,
      primaryTextColor: text,
      primaryBorderColor: border,
      secondaryColor: surface,
      tertiaryColor: surface,
      nodeBorder: border,
      clusterBkg: surface,
      clusterBorder: border,
      lineColor: muted,
      textColor: text,
      titleColor: text,
      edgeLabelBackground: surface,
      actorBkg: bg,
      actorBorder: muted,
      actorTextColor: text,
      actorLineColor: muted,
      signalColor: text,
      signalTextColor: text,
      labelBoxBkgColor: bg,
      labelBoxBorderColor: muted,
      labelTextColor: text,
      loopTextColor: text,
      noteBkgColor: surface,
      noteBorderColor: accent,
      noteTextColor: text,
      activationBkgColor: surface,
      activationBorderColor: muted,
      // Read by the frame's own style rules (mermaid.ts themeCss), not by mermaid.
      wardbyAccent: accent,
      wardbySurface: surface,
    },
  };
}

/** Drawn diagrams by theme and source, so the same diagram is never drawn twice. */
const drawn = new Map<string, Promise<Drawing>>();
const modeNow = () => (darkQuery().matches ? "dark" : "light");
const darkQuery = () => matchMedia("(prefers-color-scheme: dark)");

function draw(source: string): Promise<Drawing> {
  const theme = pageTheme();
  const cacheKey = `${modeNow()}\n${source}`;
  let p = drawn.get(cacheKey);
  if (!p) {
    p = openFrame().then(
      (win) =>
        new Promise<Drawing>((resolve, reject) => {
          const id = ++nextId;
          pending.set(id, { resolve, reject });
          window.setTimeout(() => {
            if (pending.delete(id)) reject(new Error("Drawing took too long."));
          }, RENDER_AT_MOST_MS);
          // The frame's origin may be opaque, so no narrower target is possible; it is our own page in our own iframe.
          win.postMessage({ id, source, theme }, "*");
        }),
    );
    drawn.set(cacheKey, p);
    p.catch(() => drawn.delete(cacheKey));
  }
  return p;
}

/** Fills the error bar: plain words, with source text as code (textContent only, never markup). */
function fillBar(bar: HTMLElement, parts: Array<{ text: string; code?: boolean }>): void {
  bar.replaceChildren(
    ...parts.map((p) => {
      if (!p.code) return document.createTextNode(p.text);
      const c = document.createElement("code");
      c.textContent = p.text;
      return c;
    }),
  );
}

const isMermaid = (node: PmNode) => node.type.name === "codeBlock" && node.attrs.language === "mermaid";

/** Typing pauses this long before a redraw (the first drawing of a block is not delayed). */
const REDRAW_AFTER_MS = 250;

/** One diagram's widgets, found by its block id; the plugin view updates them in place. */
interface Card {
  top: HTMLElement;
  toggle: HTMLButtonElement;
  copy: HTMLButtonElement;
  full: HTMLButtonElement;
  revert: HTMLButtonElement;
  img: HTMLImageElement;
  /** Over the drawing: one box per shape, for picking a shape to comment on and marking commented ones. */
  layer: HTMLElement;
  /** Shown while picking: "Pick a shape…", Whole diagram, Cancel. */
  pick: HTMLElement;
  bar: HTMLElement;
  /** The shapes of the drawing on screen. */
  shapes: DiagramShape[];
  /** Shapes with an open thread (source id → thread id; the active one emphasised), set by text-surface.ts. */
  marks: ShapeMarks;
  picking: boolean;
  /** What is on screen (mode + source), what was last asked for, and the last drawing that worked. */
  drawnKey: string | null;
  wantedKey: string | null;
  good: string | null;
  /** The source of the last drawing that worked: what Revert puts back. */
  goodSource: string | null;
  source: string;
  timer: number | undefined;
  /** The 1-based source line the current error points at, marked in the code (null: none). */
  badLine: number | null;
  /** Asks the editor to redraw decorations (the marked line); set by the plugin view. */
  changed: () => void;
  /** Starts a comment on a picked shape. */
  onPick: (node: string) => void;
}
const cards = new Map<number, Card>();
let nextBlockId = 0;

/** The diagrams plugin's key (one plugin per editor, each with its own state). */
const diagramKey = new PluginKey<DiagramState>("wardby-mermaid");

/** The event a card's Comment button sends up from the editor's DOM (text-surface.ts starts the comment). */
export const DIAGRAM_COMMENT_EVENT = "wardby-diagram-comment";
/** Its detail: the diagram block's text, as document positions (the code block's content). */
export type DiagramCommentDetail = { from: number; to: number; node?: string };
/**
 * The event a card sends up when its full-screen view moves (zoom, drag) or closes: a comment popover placed by
 * that view is placed again (text-surface.ts).
 */
export const DIAGRAM_VIEW_MOVED_EVENT = "wardby-diagram-view-moved";
/** Shapes with a thread, by source id: the thread's id and whether it is the one open now. */
export type ShapeMarks = Map<string, { threadId: string; active: boolean }>;

const cardOfTop = new WeakMap<HTMLElement, Card>();
/** A word for screen readers and tooltips: the shape's drawn label, or its id when it has none. */
const shapeName = (s: DiagramShape) => s.label || s.id;

/** Marks a card's shapes that have threads (text-surface.ts calls this as threads and the active one change). */
export function markDiagramShapes(cardTop: HTMLElement, marks: ShapeMarks): void {
  const card = cardOfTop.get(cardTop);
  if (!card) return;
  const same =
    marks.size === card.marks.size &&
    [...marks].every(([k, v]) => {
      const o = card.marks.get(k);
      return o && o.threadId === v.threadId && o.active === v.active;
    });
  if (same) return;
  card.marks = marks;
  const view = openViewer();
  if (view?.owner === cardTop) view.mark(marks);
  renderShapes(card);
}

/** The box drawn over shape `node` of a card, for placing a popover or a badge; null when it is not drawn. */
export function diagramShapeEl(cardTop: HTMLElement, node: string): HTMLElement | null {
  const card = cardOfTop.get(cardTop);
  if (!card) return null;
  for (const el of card.layer.children) if ((el as HTMLElement).dataset.node === node) return el as HTMLElement;
  return null;
}

/** Whether comments can start on this card now: the page says so (text-surface.ts), and it is not a version view. */
const canCommentOn = (card: Card) => !!card.top.closest(".page.can-comment") && !card.top.closest(".version-view");

/** The shape boxes over a card's drawing, for its shapes, marks and picking state. */
function renderShapes(card: Card): void {
  const boxes = card.shapes.map((s) => {
    const el = document.createElement("div");
    el.className = "mermaid-shape";
    el.dataset.node = s.id;
    // CSSOM, not a style attribute, so the page's CSP allows it.
    el.style.left = `${s.x * 100}%`;
    el.style.top = `${s.y * 100}%`;
    el.style.width = `${s.w * 100}%`;
    el.style.height = `${s.h * 100}%`;
    const mark = card.marks.get(s.id);
    if (card.picking) {
      el.setAttribute("role", "button");
      el.tabIndex = 0;
      el.setAttribute("aria-label", `Comment on “${shapeName(s)}”`);
      el.title = `Comment on “${shapeName(s)}”`;
      el.addEventListener("click", () => card.onPick(s.id));
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          card.onPick(s.id);
        }
      });
    } else if (mark) {
      // Clicking a commented shape opens its thread (text-surface.ts reads data-comment-id).
      el.dataset.commentId = mark.threadId;
      el.title = `Comment on “${shapeName(s)}”`;
      el.setAttribute("aria-hidden", "true");
    } else el.setAttribute("aria-hidden", "true");
    el.classList.toggle("is-commented", !!mark);
    el.classList.toggle("is-active", !!mark?.active);
    return el;
  });
  card.layer.replaceChildren(...boxes);
}

/** Starts or stops picking a shape on a card. */
function setPicking(card: Card, on: boolean, focus: HTMLElement | null): void {
  card.picking = on;
  card.top.classList.toggle("is-picking", on);
  card.pick.hidden = !on;
  renderShapes(card);
  focus?.focus();
}

/** The diagram block holding document position `pos` (inside its code), as the block's position and size. */
function blockAt(state: EditorState, pos: number): { id: number; pos: number; end: number } | null {
  for (const b of diagramKey.getState(state)?.blocks ?? []) {
    const node = state.doc.nodeAt(b.pos);
    if (node && pos > b.pos && pos < b.pos + node.nodeSize) return { id: b.id, pos: b.pos, end: b.pos + node.nodeSize };
  }
  return null;
}

/** The card drawn for the diagram whose code holds `pos`; null when `pos` is not in a diagram. */
export function diagramCardAt(state: EditorState, pos: number): HTMLElement | null {
  const b = blockAt(state, pos);
  return (b && cards.get(b.id)?.top) ?? null;
}

function newCard(
  id: number,
  onToggle: () => void,
  onRevert: (source: string) => void,
  onComment: (from: HTMLElement, node?: string) => void,
): Card {
  const top = document.createElement("div");
  top.className = "mermaid-card is-loading";
  top.contentEditable = "false";
  const head = document.createElement("div");
  head.className = "mermaid-head";
  // The bar's buttons are icons, each named by its words (aria-label and tooltip); Source's tooltip says what it
  // will do (Show / Hide source, set where the card opens), and aria-expanded says whether the source is open.
  // The others' clicks are wired below, once the card exists.
  const noop = () => undefined;
  const toggle = iconButton("Source", "code", onToggle, { iconOnly: true, class: "mermaid-toggle" });
  toggle.title = "Show source";
  toggle.setAttribute("aria-expanded", "false");
  const copy = iconButton("Copy", "copy", noop, { iconOnly: true, class: "mermaid-copy" });
  // Shown only while the source does not parse and an earlier drawing is still on screen (dimmed).
  const status = document.createElement("span");
  status.className = "mermaid-status";
  status.textContent = "error";
  // Puts back the source of the drawing shown.
  const revert = iconButton("Revert", "undo", noop, { iconOnly: true, class: "mermaid-revert" });
  const spacer = document.createElement("span");
  spacer.className = "mermaid-spacer";
  // Shown once something has drawn (styles.css): the drawing on screen, full screen (diagram-viewer.ts).
  const full = iconButton("Full screen", "fullscreen", noop, { iconOnly: true, class: "mermaid-full" });
  // Comment on the whole diagram, or on one of its shapes: shown only where comments can start now
  // (text-surface.ts, styles.css).
  const comment = iconButton("Comment", "comment", noop, { iconOnly: true, class: "mermaid-comment" });
  // Picking a shape: a line under the header while it lasts.
  const whole = document.createElement("button");
  whole.type = "button";
  whole.className = "mermaid-pick-whole";
  whole.textContent = "Whole diagram";
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "mermaid-pick-cancel";
  cancel.textContent = "Cancel";
  const pick = document.createElement("div");
  pick.className = "mermaid-pick";
  pick.hidden = true;
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "Comment on");
  const pickText = document.createElement("span");
  pickText.textContent = "Click a shape to comment on it, or comment on the";
  pick.append(pickText, whole, cancel);
  for (const b of [toggle, copy, revert, full, comment, whole, cancel])
    b.addEventListener("mousedown", (e) => e.preventDefault());
  head.append(toggle, status, revert, spacer, comment, full, copy);
  const canvas = document.createElement("div");
  canvas.className = "mermaid-canvas";
  const pic = document.createElement("div");
  pic.className = "mermaid-pic";
  const layer = document.createElement("div");
  layer.className = "mermaid-shapes";
  const img = document.createElement("img");
  img.alt = "Diagram";
  // Fit the column: shrink a wide diagram, but never below 60% of its size (smaller text stops being
  // readable); past that it scrolls sideways. The floor is on the box holding the drawing and its shape layer,
  // not on the image: an image wider than its box would leave the layer (sized to the box) narrower than the
  // drawing, and every shape box off its shape. CSSOM, not a style attribute, so the page's CSP allows it.
  img.addEventListener("load", () => {
    pic.style.minWidth = `${Math.round(img.naturalWidth * 0.6)}px`;
  });
  pic.append(img, layer);
  canvas.append(pic);
  top.append(head, pick, canvas);
  const bar = document.createElement("div");
  bar.className = "mermaid-bar";
  bar.contentEditable = "false";
  bar.setAttribute("role", "status");
  const card: Card = {
    top,
    toggle,
    copy,
    full,
    revert,
    img,
    layer,
    pick,
    bar,
    shapes: [],
    marks: new Map(),
    picking: false,
    onPick: () => {},
    drawnKey: null,
    wantedKey: null,
    good: null,
    goodSource: null,
    source: "",
    timer: undefined,
    badLine: null,
    changed: () => {},
  };
  // Comment: with shapes to pick, pick one (or the whole diagram); without, the whole diagram at once.
  card.onPick = (node) => {
    setPicking(card, false, null);
    onComment(comment, node);
  };
  comment.addEventListener("click", () => {
    if (card.picking) setPicking(card, false, comment);
    else if (card.shapes.length === 0) onComment(comment);
    else setPicking(card, true, whole);
  });
  whole.addEventListener("click", () => {
    setPicking(card, false, null);
    onComment(comment);
  });
  cancel.addEventListener("click", () => setPicking(card, false, comment));
  top.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !card.picking) return;
    // Esc leaves picking only: the page's own Esc (closing a view or popover) does not also run.
    e.preventDefault();
    e.stopPropagation();
    setPicking(card, false, comment);
  });
  full.addEventListener("click", () => {
    if (!card.good) return;
    const shapes: ViewerShapes = {
      shapes: card.shapes,
      marks: card.marks,
      owner: card.top,
      moved: () => comment.dispatchEvent(new CustomEvent(DIAGRAM_VIEW_MOVED_EVENT, { bubbles: true })),
    };
    if (canCommentOn(card)) {
      shapes.pick = (node) => onComment(comment, node);
      shapes.commentWhole = () => onComment(comment);
    }
    openDiagramViewer(card.good, full, diagramName(card.goodSource ?? card.source), shapes);
  });
  revert.addEventListener("click", () => {
    if (card.goodSource !== null) onRevert(card.goodSource);
  });
  // Copied: a tick in place of the copy icon for a moment, and Copied as its name and tooltip; then Copy again. The
  // icon is swapped, never animated, so reduced motion needs nothing more.
  let copied: number | undefined;
  const showCopy = (done: boolean) => {
    copy.replaceChildren(icon(done ? "done" : "copy"));
    copy.setAttribute("aria-label", done ? "Copied" : "Copy");
    copy.title = done ? "Copied" : "Copy";
  };
  copy.addEventListener("click", () => {
    void navigator.clipboard?.writeText(card.source).then(() => {
      showCopy(true);
      window.clearTimeout(copied);
      copied = window.setTimeout(() => showCopy(false), 1500);
    });
  });
  cards.set(id, card);
  cardOfTop.set(top, card);
  return card;
}

/** Draws (or redraws) a card for its block's source; a failure keeps the last good drawing and fills the bar. */
function refresh(card: Card, source: string, immediate: boolean): void {
  card.source = source;
  const key = `${modeNow()}\n${source}`;
  if (key === card.wantedKey) return;
  card.wantedKey = key;
  window.clearTimeout(card.timer);
  const run = () => {
    draw(source).then(
      ({ url, shapes }) => {
        if (card.wantedKey !== key) return;
        card.img.src = url;
        card.img.alt = diagramName(source);
        card.good = url;
        card.shapes = shapes;
        if (card.picking && shapes.length === 0) setPicking(card, false, null);
        else renderShapes(card);
        card.goodSource = source;
        card.drawnKey = key;
        card.bar.textContent = "";
        card.top.classList.remove("is-loading", "has-error", "is-unavailable", "no-drawing");
        if (card.badLine !== null) {
          card.badLine = null;
          card.changed();
        }
      },
      (e: unknown) => {
        if (card.wantedKey !== key) return;
        card.top.classList.remove("is-loading");
        card.top.classList.add("has-error");
        if (e instanceof DiagramsUnavailable) card.top.classList.add("is-unavailable");
        const explained =
          e instanceof DiagramsUnavailable
            ? { line: null, parts: [{ text: e.message }] }
            : explainError(
                source,
                e instanceof Error ? e.message : String(e),
                e instanceof DiagramError ? e.detail : undefined,
              );
        fillBar(card.bar, explained.parts);
        if (card.badLine !== explained.line) {
          card.badLine = explained.line;
          card.changed();
        }
        // Nothing drawn yet: the code shows instead of an empty card.
        card.top.classList.toggle("no-drawing", card.good === null);
      },
    );
  };
  if (immediate) run();
  else card.timer = window.setTimeout(run, REDRAW_AFTER_MS);
}

/** Block ids by position (mapped through every change) and which blocks show their code on request. */
type DiagramState = { blocks: Array<{ id: number; pos: number }>; shown: number[]; deco: DecorationSet };
type Toggle = { id: number; show: boolean };

function blocksOf(doc: PmNode, previous: Array<{ id: number; pos: number }>): Array<{ id: number; pos: number }> {
  const out: Array<{ id: number; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (!isMermaid(node)) return;
    out.push({ id: previous.find((b) => b.pos === pos)?.id ?? ++nextBlockId, pos });
    return false;
  });
  return out;
}

function decorations(
  state: EditorState,
  blocks: DiagramState["blocks"],
  shown: readonly number[],
  key: PluginKey<DiagramState>,
): DecorationSet {
  const { from, to } = state.selection;
  const out: Decoration[] = [];
  for (const { id, pos } of blocks) {
    const node = state.doc.nodeAt(pos)!;
    const end = pos + node.nodeSize;
    const visible = shown.includes(id) || (from > pos && to < end);
    out.push(Decoration.node(pos, end, { class: visible ? "mermaid-src is-shown" : "mermaid-src" }));
    const bad = cards.get(id)?.badLine;
    if (bad) {
      // The line the error points at, underlined in the code: offsets of that line inside the block's text.
      const lines = node.textContent.split("\n");
      if (bad <= lines.length) {
        const start = pos + 1 + lines.slice(0, bad - 1).reduce((n, l) => n + l.length + 1, 0);
        const stop = start + lines[bad - 1].length;
        if (stop > start) out.push(Decoration.inline(start, stop, { class: "mermaid-bad-line" }));
      }
    }
    out.push(
      Decoration.widget(
        pos,
        (view) =>
          newCard(
            id,
            () => {
              const st = key.getState(view.state);
              const b = st?.blocks.find((x) => x.id === id);
              if (!st || !b) return;
              const bEnd = b.pos + view.state.doc.nodeAt(b.pos)!.nodeSize;
              const sel = view.state.selection;
              const open = st.shown.includes(id) || (sel.from > b.pos && sel.to < bEnd);
              const tr = view.state.tr
                .setMeta(key, { id, show: !open } satisfies Toggle)
                .setMeta("addToHistory", false);
              // Hiding the code the cursor is in: move the cursor just past it, so the code really folds away.
              if (open && sel.from > b.pos && sel.to < bEnd) tr.setSelection(TextSelection.near(tr.doc.resolve(bEnd)));
              view.dispatch(tr);
              view.focus();
            },
            (good) => {
              const b = key.getState(view.state)?.blocks.find((x) => x.id === id);
              const node = b && view.state.doc.nodeAt(b.pos);
              if (!b || !node) return;
              // An ordinary edit (undoable, saved as a new version): the block's text becomes the last source that drew.
              view.dispatch(
                view.state.tr.replaceWith(b.pos + 1, b.pos + node.nodeSize - 1, view.state.schema.text(good)),
              );
              view.focus();
            },
            (button, shape) => {
              const b = key.getState(view.state)?.blocks.find((x) => x.id === id);
              const node = b && view.state.doc.nodeAt(b.pos);
              if (!b || !node) return;
              // A shape: where its id is written in the source now (a shape the source no longer names: the whole).
              const span = shape ? shapeSpan(node.textContent, shape) : null;
              const detail: DiagramCommentDetail = span
                ? { from: b.pos + 1 + span.start, to: b.pos + 1 + span.end, node: shape }
                : { from: b.pos + 1, to: b.pos + node.nodeSize - 1 };
              button.dispatchEvent(new CustomEvent(DIAGRAM_COMMENT_EVENT, { bubbles: true, detail }));
            },
          ).top,
        { side: -1, key: `mermaid-card:${id}`, ignoreSelection: true, stopEvent: () => true },
      ),
    );
    out.push(
      Decoration.widget(end, () => cards.get(id)?.bar ?? document.createElement("div"), {
        side: -1,
        key: `mermaid-bar:${id}`,
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    );
  }
  return DecorationSet.create(state.doc, out);
}

export const MermaidDiagrams = Extension.create({
  name: "wardbyMermaidDiagrams",
  addProseMirrorPlugins() {
    const key = diagramKey;
    return [
      new Plugin<DiagramState>({
        key,
        state: {
          init: (_, state) => {
            const blocks = blocksOf(state.doc, []);
            return { blocks, shown: [], deco: decorations(state, blocks, [], key) };
          },
          apply: (tr, old, _oldState, state) => {
            const meta = tr.getMeta(key) as Toggle | true | undefined;
            if (!tr.docChanged && !tr.selectionSet && !meta) return old;
            const blocks = tr.docChanged
              ? blocksOf(
                  state.doc,
                  old.blocks.map((b) => ({ id: b.id, pos: tr.mapping.map(b.pos, 1) })),
                )
              : old.blocks;
            let shown = old.shown.filter((id) => blocks.some((b) => b.id === id));
            if (meta && meta !== true) {
              shown = shown.filter((id) => id !== meta.id);
              if (meta.show) shown = [...shown, meta.id];
            }
            return { blocks, shown, deco: decorations(state, blocks, shown, key) };
          },
        },
        props: { decorations: (state) => key.getState(state)?.deco },
        view(view) {
          const sync = (first: boolean) => {
            const st = key.getState(view.state);
            if (!st) return;
            const sel = view.state.selection;
            for (const { id, pos } of st.blocks) {
              const card = cards.get(id);
              const node = view.state.doc.nodeAt(pos);
              if (!card || !node) continue;
              // The read-only preview's editor is destroyed while drawings may still be on their way: a late answer
              // must not dispatch to a view that is gone.
              card.changed = () => {
                if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true).setMeta("addToHistory", false));
              };
              const open = st.shown.includes(id) || (sel.from > pos && sel.to < pos + node.nodeSize);
              card.top.classList.toggle("is-open", open);
              card.toggle.setAttribute("aria-expanded", String(open));
              card.toggle.title = open ? "Hide source" : "Show source";
              refresh(card, node.textContent, first || card.good === null);
            }
          };
          // Light ↔ dark follows the system (styles.css): redraw the diagrams in the new colours.
          const query = darkQuery();
          const onMode = () => sync(true);
          query.addEventListener("change", onMode);
          sync(true);
          return {
            update: () => sync(false),
            destroy: () => query.removeEventListener("change", onMode),
          };
        },
      }),
    ];
  },
});
