/**
 * A diagram full screen (diagrams.ts opens it from a card's Full screen button): the drawing the card already
 * shows, as the same data: image the diagram frame made, in a modal <dialog> that fills the window. Zoom with the
 * buttons, the + and - keys, the wheel or a pinch; drag (or the arrow keys) to move; Reset fits it to the window
 * again; Escape or Close returns focus to the button that opened it. Nothing here parses or inserts the diagram's
 * source or SVG: only the image URL the renderer produced is shown.
 */
import type { DiagramShape } from "./diagram-shapes.js";
import { h } from "./dom.js";
import type { IconName } from "./icons.js";
import { iconButton } from "./ui-parts.js";

/** Shapes with a thread, by source id: the thread's id and whether it is the one open now. */
export type ViewerMarks = ReadonlyMap<string, { threadId: string; active: boolean }>;

/**
 * The drawing's shapes (diagram-shapes.ts) for the full-screen view: shapes with a thread are outlined; with `pick`,
 * every shape is a button that starts a comment on it, and `commentWhole` adds a toolbar button for the whole
 * diagram. The view stays open: the comment popover opens inside it (see `openViewer`). `owner` is the card the view
 * was opened from; `moved` is called whenever what is on screen moves (zoom, drag, close), so a popover can follow.
 */
export interface ViewerShapes {
  shapes: DiagramShape[];
  marks: ViewerMarks;
  pick?: (node: string) => void;
  commentWhole?: () => void;
  owner?: HTMLElement;
  moved?: () => void;
}

/** The open full-screen view, for a popover to open in and be placed by. */
export interface OpenViewer {
  /** The card it was opened from (ViewerShapes.owner). */
  owner: HTMLElement | null;
  /** The modal dialog: the page behind it is inert, so a popover for it must be inside it. */
  root: HTMLElement;
  /** The toolbar, for placing a popover about the whole diagram below it. */
  bar: HTMLElement;
  /** The box over shape `node`, as drawn now; null when not drawn. */
  shapeEl(node: string): HTMLElement | null;
  /** Outlines the shapes with a thread (markDiagramShapes calls this as threads and the active one change). */
  mark(marks: ViewerMarks): void;
}

/** The view: scale and where the drawing's top-left corner sits in the stage, in CSS pixels. */
export interface ViewState {
  scale: number;
  x: number;
  y: number;
}

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 8;
/** One click of Zoom in / Zoom out, or one + / - key. */
export const ZOOM_STEP = 1.25;
/** Arrow keys move the drawing this far. */
export const PAN_STEP = 60;

const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

/** The drawing fitted to the stage (never above its natural size, at most a 24px margin each side) and centred. */
export function fitView(
  natural: { width: number; height: number },
  stage: { width: number; height: number },
): ViewState {
  const w = Math.max(1, natural.width);
  const ht = Math.max(1, natural.height);
  const room = { width: Math.max(1, stage.width - 48), height: Math.max(1, stage.height - 48) };
  const scale = clampScale(Math.min(1, room.width / w, room.height / ht));
  return { scale, x: (stage.width - w * scale) / 2, y: (stage.height - ht * scale) / 2 };
}

/** Zooms by `factor` around `at` (a stage point): the point of the drawing under it stays where it is. */
export function zoomAt(view: ViewState, factor: number, at: { x: number; y: number }): ViewState {
  const scale = clampScale(view.scale * factor);
  const k = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k };
}

/** The open viewer, if any: one at a time. */
let current: (OpenViewer & { close(): void }) | null = null;

/** The full-screen view open now, if any. */
export function openViewer(): OpenViewer | null {
  return current;
}

/**
 * Opens the drawing `src` (a data: image URL from the diagram frame) full screen. `opener` gets focus back when it
 * closes. Returns a function that closes it.
 */
export function openDiagramViewer(
  src: string,
  opener: HTMLElement | null,
  label = "Diagram",
  withShapes: ViewerShapes = { shapes: [], marks: new Map() },
): () => void {
  current?.close();
  const img = h("img", { class: "dv-img", attrs: { alt: label, draggable: "false" } });
  // The drawing and its shape boxes move and zoom together: boxes are placed in fractions of the drawing.
  const layer = h("div", { class: "dv-layer" }, img);
  const { pick, commentWhole, moved } = withShapes;
  // A zoom or move eases into place (styles.css, unless reduced motion): what is on screen moves again when it ends.
  if (moved) layer.addEventListener("transitionend", () => moved());
  // A press turned into a click (below) and the browser's own click arrive together: one comment, not two.
  let lastPick = 0;
  const boxes = new Map<string, HTMLElement>();
  for (const s of withShapes.shapes) {
    const name = s.label || s.id;
    const box = pick
      ? h(
          "button",
          {
            type: "button",
            class: "dv-shape",
            title: `Comment on “${name}”`,
            aria: { label: `Comment on “${name}”` },
            onClick: () => {
              if (closed || performance.now() - lastPick < 300) return;
              lastPick = performance.now();
              pick(s.id);
            },
          },
          "",
        )
      : h("div", { class: "dv-shape", aria: { hidden: "true" } });
    box.dataset.node = s.id;
    box.style.left = `${s.x * 100}%`;
    box.style.top = `${s.y * 100}%`;
    box.style.width = `${s.w * 100}%`;
    box.style.height = `${s.h * 100}%`;
    boxes.set(s.id, box);
    layer.append(box);
  }
  const mark = (marks: ViewerMarks) => {
    for (const [node, box] of boxes) {
      const m = marks.get(node);
      box.classList.toggle("is-commented", !!m);
      box.classList.toggle("is-active", !!m?.active);
    }
  };
  mark(withShapes.marks);
  const stage = h("div", { class: `dv-stage${pick ? " can-pick" : ""}` }, layer);
  const readout = h("span", { class: "dv-zoom", aria: { live: "polite" } }, "100%");
  // Icons only: each button's words are its label and tooltip.
  const button = (cls: string, name: IconName, words: string, onClick: () => void) =>
    iconButton(words, name, onClick, { iconOnly: true, class: cls });
  const center = () => ({ x: stage.clientWidth / 2, y: stage.clientHeight / 2 });
  let view: ViewState = { scale: 1, x: 0, y: 0 };
  const show = (next: ViewState) => {
    view = next;
    // CSSOM, not a style attribute: the page's CSP allows it.
    layer.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    readout.textContent = `${Math.round(view.scale * 100)}%`;
    moved?.();
  };
  const reset = () =>
    show(
      fitView(
        { width: img.naturalWidth, height: img.naturalHeight },
        { width: stage.clientWidth, height: stage.clientHeight },
      ),
    );
  const zoom = (factor: number, at = center()) => show(zoomAt(view, factor, at));
  const bar = h(
    "div",
    { class: "dv-bar", role: "toolbar", aria: { label: "Diagram view" } },
    h("span", { class: "dv-title" }, label),
    button("dv-out", "zoomOut", "Zoom out", () => zoom(1 / ZOOM_STEP)),
    readout,
    button("dv-in", "zoomIn", "Zoom in", () => zoom(ZOOM_STEP)),
    button("dv-reset", "reopen", "Reset zoom and position", reset),
    commentWhole ? button("dv-comment", "comment", "Comment on the whole diagram", () => commentWhole()) : null,
    button("dv-close", "reject", "Close full screen", () => close()),
  );
  const dialog = h("dialog", { class: "diagram-viewer", aria: { label: `${label}, full screen` } }, bar, stage);

  // What the page put in the view (the comment popover): anything but the toolbar and the stage.
  const hosted = () => [...dialog.children].filter((c) => c !== bar && c !== stage);

  // Keys: Escape closes; + / - zoom; 0 resets; arrows move. No key reaches the page behind (comment shortcuts,
  // the version view's own Escape). Keys typed in a popover opened in the view are its own; while one is open,
  // Escape closes it (the comments dialog's own Escape), not the view.
  const onKey = (e: KeyboardEvent) => {
    if (!dialog.open) return;
    const popover = hosted();
    if (popover.some((p) => p.contains(e.target as Node))) return;
    if (e.key === "Escape" && popover.length) return;
    const inBar = (e.target as Element | null)?.closest?.("button");
    let handled = true;
    if (e.key === "Escape") close();
    else if (e.key === "+" || e.key === "=") zoom(ZOOM_STEP);
    else if (e.key === "-" || e.key === "_") zoom(1 / ZOOM_STEP);
    else if (e.key === "0") reset();
    else if (e.key === "ArrowLeft") show({ ...view, x: view.x + PAN_STEP });
    else if (e.key === "ArrowRight") show({ ...view, x: view.x - PAN_STEP });
    else if (e.key === "ArrowUp") show({ ...view, y: view.y + PAN_STEP });
    else if (e.key === "ArrowDown") show({ ...view, y: view.y - PAN_STEP });
    else handled = false;
    // Enter and Space keep activating the focused button.
    if (handled && !(inBar && (e.key === "Enter" || e.key === " "))) e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener("keydown", onKey, true);

  // The wheel zooms around the pointer; a trackpad pinch arrives as a wheel event with ctrlKey.
  stage.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = stage.getBoundingClientRect();
      const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      zoom(factor, { x: e.clientX - r.left, y: e.clientY - r.top });
    },
    { passive: false },
  );

  // Drag with one pointer; pinch with two (touch).
  const pointers = new Map<number, { x: number; y: number }>();
  let pinch: { distance: number } | null = null;
  // A press on a shape that hardly moves is a click on it (the capture below sends the click to the stage instead).
  let press: { shape: HTMLButtonElement | null; x: number; y: number } | null = null;
  stage.addEventListener("pointerdown", (e) => {
    press = {
      shape: (e.target as Element).closest?.<HTMLButtonElement>("button.dv-shape") ?? null,
      x: e.clientX,
      y: e.clientY,
    };
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    stage.classList.add("is-dragging");
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y) };
    }
  });
  stage.addEventListener("pointermove", (e) => {
    const last = pointers.get(e.pointerId);
    if (!last) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) {
      show({ ...view, x: view.x + e.clientX - last.x, y: view.y + e.clientY - last.y });
    } else if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(a.x - b.x, a.y - b.y);
      const r = stage.getBoundingClientRect();
      if (pinch.distance > 0)
        zoom(distance / pinch.distance, { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top });
      pinch.distance = distance;
    }
  });
  const lift = (e: PointerEvent) => {
    const p = press;
    press = null;
    if (e.type === "pointerup" && p?.shape && pointers.size === 1 && Math.hypot(e.clientX - p.x, e.clientY - p.y) < 5)
      p.shape.click();
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) stage.classList.remove("is-dragging");
  };
  stage.addEventListener("pointerup", lift);
  stage.addEventListener("pointercancel", lift);

  // The native cancel (Escape) closes through close(), so focus goes back to the opener.
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });

  let closed = false;
  function close(): void {
    if (closed) return;
    closed = true;
    document.removeEventListener("keydown", onKey, true);
    // A popover open in the view goes back to the page, where it is placed again (moved).
    const popover = hosted();
    const typing = popover.find((p) => p.contains(document.activeElement)) ? document.activeElement : null;
    if (dialog.open) dialog.close();
    dialog.remove();
    if (current === handle) current = null;
    document.body.append(...popover);
    if (typing instanceof HTMLElement) typing.focus();
    else if (opener?.isConnected) opener.focus();
    moved?.();
  }
  const handle: OpenViewer & { close(): void } = {
    owner: withShapes.owner ?? null,
    root: dialog,
    bar,
    shapeEl: (node) => boxes.get(node) ?? null,
    mark,
    close,
  };
  current = handle;

  document.body.append(dialog);
  dialog.showModal();
  const sized = () => {
    layer.style.width = `${img.naturalWidth}px`;
    layer.style.height = `${img.naturalHeight}px`;
    reset();
  };
  img.addEventListener("load", sized, { once: true });
  img.src = src;
  if (img.complete && img.naturalWidth) sized();
  dialog.querySelector<HTMLButtonElement>(".dv-close")?.focus();
  return close;
}
