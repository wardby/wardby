/**
 * Line wrapping in fenced code blocks (a ```diff, a log, a long command): a reader's choice for every code block
 * on every document, kept in this browser. Not wrapping is the default: each line stays whole and the block
 * scrolls sideways, so a diff's `+` and `-` lines keep their columns. Wrapping fits long lines to the page again.
 *
 * Each code block (not a Mermaid diagram's source, which has its own card) gets a small Wrap button in its corner,
 * as a widget decoration: no change to the document or the saved Markdown. The choice is one class on the root
 * element (`code-wrap`), so every block on the page, in the editor, the preview and the History view, follows it.
 */
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { h } from "./dom.js";

export type CodeWrap = "wrap" | "nowrap";

export const CODE_WRAP = {
  key: "wardby.codeWrap",
  label: "Wrap",
  wrapTitle: "Wrap long lines in code blocks",
  nowrapTitle: "Keep code lines whole and scroll sideways",
  /** On the root element while code wraps. */
  rootClass: "code-wrap",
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
export function storedCodeWrap(store: Store | null = safeStorage()): CodeWrap {
  try {
    return store?.getItem(CODE_WRAP.key) === "wrap" ? "wrap" : "nowrap";
  } catch {
    return "nowrap";
  }
}

/** Puts a choice on the page: the root class, and every Wrap button's pressed state and title. */
export function applyCodeWrap(wrap: CodeWrap, root: HTMLElement = document.documentElement): void {
  root.classList.toggle(CODE_WRAP.rootClass, wrap === "wrap");
  for (const b of root.querySelectorAll<HTMLButtonElement>("button.code-wrap-toggle")) showButton(b, wrap);
}

function showButton(button: HTMLButtonElement, wrap: CodeWrap): void {
  button.setAttribute("aria-pressed", String(wrap === "wrap"));
  button.title = wrap === "wrap" ? CODE_WRAP.nowrapTitle : CODE_WRAP.wrapTitle;
}

/** Switches wrapping for the whole page and keeps the choice. */
export function toggleCodeWrap(
  store: Store | null = safeStorage(),
  root: HTMLElement = document.documentElement,
): CodeWrap {
  const next: CodeWrap = root.classList.contains(CODE_WRAP.rootClass) ? "nowrap" : "wrap";
  applyCodeWrap(next, root);
  try {
    store?.setItem(CODE_WRAP.key, next);
  } catch {
    /* not kept: this page still switches */
  }
  return next;
}

/** One code block's Wrap button: a plain button, so Enter and Space work; pressed while code wraps. */
export function codeWrapButton(): HTMLElement {
  const button = h("button", { type: "button", class: "code-wrap-toggle" }, CODE_WRAP.label);
  showButton(button, document.documentElement.classList.contains(CODE_WRAP.rootClass) ? "wrap" : "nowrap");
  // Keep the editor's selection where it is.
  button.addEventListener("mousedown", (e) => e.preventDefault());
  button.addEventListener("click", () => toggleCodeWrap());
  // A zero-height holder just before the block, so the button sits in the block's top corner (styles.css).
  return h("div", { class: "code-tools", attrs: { contenteditable: "false" } }, button);
}

const key = new PluginKey<DecorationSet>("wardby-code-wrap");

/** Positions of the code blocks that get a Wrap button: every one but a Mermaid diagram's source. */
export function codeBlockStarts(state: EditorState): number[] {
  const out: number[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") {
      if (node.attrs.language !== "mermaid") out.push(pos);
      return false;
    }
    return true;
  });
  return out;
}

function decorations(state: EditorState): DecorationSet {
  return DecorationSet.create(
    state.doc,
    codeBlockStarts(state).map((pos) =>
      Decoration.widget(pos, codeWrapButton, {
        side: -1,
        key: "code-wrap",
        ignoreSelection: true,
        stopEvent: () => true,
      }),
    ),
  );
}

/** The plugin that puts a Wrap button on each code block, and the stored choice on the page once. */
export function codeWrapPlugin(): Plugin<DecorationSet> {
  applyCodeWrap(storedCodeWrap());
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, state) => decorations(state),
      apply: (tr, old, _prev, state) => (tr.docChanged ? decorations(state) : old),
    },
    props: { decorations: (state) => key.getState(state) },
  });
}
