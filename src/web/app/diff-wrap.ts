/**
 * Line wrapping in the version view (edits-ui.ts): a reader's choice for every document, kept in this browser.
 * Not wrapping is the default: each paragraph stays on one line and the view scrolls sideways, so a change keeps
 * its place on the line instead of reflowing the paragraph. Wrapping fits the text to the page again, which suits
 * long prose paragraphs read on a narrow screen.
 */
import { h } from "./dom.js";

export type DiffWrap = "wrap" | "nowrap";

export const DIFF_WRAP = {
  key: "wardby.diffWrap",
  label: "Wrap lines",
  wrapTitle: "Wrap long lines to the page width",
  nowrapTitle: "Keep each line whole and scroll sideways",
  nowrapClass: "nowrap",
} as const;

type Store = Pick<Storage, "getItem" | "setItem">;

function safeStorage(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}

/** The choice this browser last made; no wrapping when none was made or storage is unavailable. */
export function storedDiffWrap(store: Store | null = safeStorage()): DiffWrap {
  try {
    return store?.getItem(DIFF_WRAP.key) === "wrap" ? "wrap" : "nowrap";
  } catch {
    return "nowrap";
  }
}

function keepDiffWrap(wrap: DiffWrap, store: Store | null): void {
  try {
    store?.setItem(DIFF_WRAP.key, wrap);
  } catch {
    /* not kept: this view still switches */
  }
}

/** Puts the stored choice on a version view (`view`: the element holding the version's text). */
export function applyDiffWrap(view: HTMLElement, wrap: DiffWrap = storedDiffWrap()): void {
  view.classList.toggle(DIFF_WRAP.nowrapClass, wrap === "nowrap");
}

/**
 * The Wrap lines toggle for a version view: pressed while lines wrap. Starts from the stored choice and stores each
 * switch. A plain button, so Enter and Space work and it wraps with the rest of the version bar on a narrow screen.
 */
export function diffWrapToggle(view: HTMLElement, store: Store | null = safeStorage()): HTMLButtonElement {
  const button = h("button", { type: "button", class: "diff-wrap" }, DIFF_WRAP.label);
  const show = (wrap: DiffWrap) => {
    applyDiffWrap(view, wrap);
    button.setAttribute("aria-pressed", String(wrap === "wrap"));
    button.title = wrap === "wrap" ? DIFF_WRAP.nowrapTitle : DIFF_WRAP.wrapTitle;
  };
  show(storedDiffWrap(store));
  button.addEventListener("click", () => {
    const next: DiffWrap = view.classList.contains(DIFF_WRAP.nowrapClass) ? "wrap" : "nowrap";
    show(next);
    keepDiffWrap(next, store);
  });
  return button;
}
