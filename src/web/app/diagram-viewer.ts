/**
 * A diagram full screen (diagrams.ts opens it from a card's Full screen button): the drawing the card already
 * shows, as the same data: image the diagram frame made, in a modal <dialog> that fills the window. Zoom with the
 * buttons, the + and - keys, the wheel or a pinch; drag (or the arrow keys) to move; Reset fits it to the window
 * again; Escape or Close returns focus to the button that opened it. Nothing here parses or inserts the diagram's
 * source or SVG: only the image URL the renderer produced is shown.
 */
import { h } from "./dom.js";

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
let current: { close(): void } | null = null;

/**
 * Opens the drawing `src` (a data: image URL from the diagram frame) full screen. `opener` gets focus back when it
 * closes. Returns a function that closes it.
 */
export function openDiagramViewer(src: string, opener: HTMLElement | null, label = "Diagram"): () => void {
  current?.close();
  const img = h("img", { class: "dv-img", attrs: { alt: label, draggable: "false" } });
  const stage = h("div", { class: "dv-stage" }, img);
  const readout = h("span", { class: "dv-zoom", aria: { live: "polite" } }, "100%");
  const button = (cls: string, text: string, aria: string, onClick: () => void) =>
    h("button", { type: "button", class: cls, title: aria, aria: { label: aria }, onClick }, text);
  const center = () => ({ x: stage.clientWidth / 2, y: stage.clientHeight / 2 });
  let view: ViewState = { scale: 1, x: 0, y: 0 };
  const show = (next: ViewState) => {
    view = next;
    // CSSOM, not a style attribute: the page's CSP allows it.
    img.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    readout.textContent = `${Math.round(view.scale * 100)}%`;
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
    button("dv-out", "−", "Zoom out", () => zoom(1 / ZOOM_STEP)),
    readout,
    button("dv-in", "+", "Zoom in", () => zoom(ZOOM_STEP)),
    button("dv-reset", "Reset", "Reset zoom and position", reset),
    button("dv-close", "Close", "Close full screen", () => close()),
  );
  const dialog = h("dialog", { class: "diagram-viewer", aria: { label: `${label}, full screen` } }, bar, stage);

  // Keys: Escape closes; + / - zoom; 0 resets; arrows move. No key reaches the page behind (comment shortcuts,
  // the version view's own Escape).
  const onKey = (e: KeyboardEvent) => {
    if (!dialog.open) return;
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
  stage.addEventListener("pointerdown", (e) => {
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
    if (dialog.open) dialog.close();
    dialog.remove();
    if (current === handle) current = null;
    if (opener?.isConnected) opener.focus();
  }
  const handle = { close };
  current = handle;

  document.body.append(dialog);
  dialog.showModal();
  img.addEventListener("load", reset, { once: true });
  img.src = src;
  if (img.complete && img.naturalWidth) reset();
  dialog.querySelector<HTMLButtonElement>(".dv-close")?.focus();
  return close;
}
