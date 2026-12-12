/**
 * The document page's width: the normal reading column, or wide (the page fills the space beside the side
 * panel, so wide tables get their columns' room). A reader's choice for every document, kept in this browser.
 * The button sits in the top bar; on a narrow screen the page already fills the window, so it is hidden there
 * (styles.css).
 */
import { h } from "./dom.js";

export type PageWidth = "normal" | "wide";

export const PAGE_WIDTH = {
  key: "wardby.documentWidth",
  label: "Wide view",
  wideTitle: "Use the full width of the window (tables get more room)",
  normalTitle: "Back to the normal reading width",
  wideClass: "wide",
} as const;

type Store = Pick<Storage, "getItem" | "setItem">;

/** The width this browser last chose; normal when none was chosen or storage is unavailable. */
export function storedPageWidth(store: Store | null = safeStorage()): PageWidth {
  try {
    return store?.getItem(PAGE_WIDTH.key) === "wide" ? "wide" : "normal";
  } catch {
    return "normal";
  }
}

function keepPageWidth(width: PageWidth, store: Store | null): void {
  try {
    store?.setItem(PAGE_WIDTH.key, width);
  } catch {
    /* not kept: this page still switches */
  }
}

function safeStorage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * The Wide view toggle for `stage` (the scrolling area holding the page and the version bar): a pressed
 * button puts the `wide` class on it. Starts from the stored choice and stores each switch.
 */
export function pageWidthToggle(stage: HTMLElement, store: Store | null = safeStorage()): HTMLButtonElement {
  const button = h("button", { type: "button", class: "page-width", data: { action: "page-width" } }, PAGE_WIDTH.label);
  const show = (width: PageWidth) => {
    const wide = width === "wide";
    stage.classList.toggle(PAGE_WIDTH.wideClass, wide);
    button.setAttribute("aria-pressed", String(wide));
    button.title = wide ? PAGE_WIDTH.normalTitle : PAGE_WIDTH.wideTitle;
  };
  show(storedPageWidth(store));
  button.addEventListener("click", () => {
    const next: PageWidth = stage.classList.contains(PAGE_WIDTH.wideClass) ? "normal" : "wide";
    show(next);
    keepPageWidth(next, store);
  });
  return button;
}
