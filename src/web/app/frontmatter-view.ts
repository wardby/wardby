/**
 * The page's view of a document's YAML frontmatter (core/documents/frontmatter.ts): one compact, muted line of
 * its properties above the document, so the focus stays on the text. Lists show as small chips; a `title` that
 * repeats the document's first heading is left out. Clicking the line (or Enter on it) opens the YAML as written:
 * an editable box for someone who can edit, read-only otherwise. Edits change only the node's YAML, which is saved
 * back exactly as typed, valid or not; YAML that does not parse is flagged, never rewritten. Copy puts the whole
 * block (with its `---` lines) on the clipboard, for anyone; Remove, or Done on an emptied box, deletes it.
 */
import { Extension, InputRule, type Editor } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { NodeView } from "@tiptap/pm/view";
import {
  FrontmatterNode,
  frontmatterMarkdown,
  splitFrontmatter,
  summarizeFrontmatter,
} from "../../core/documents/frontmatter.js";
import { h } from "./dom.js";

/** The document's first heading, if the document's first block after the frontmatter is one. */
function firstHeading(doc: PmNode): string | null {
  for (let i = 0; i < doc.childCount; i++) {
    const child = doc.child(i);
    if (child.type.name === "frontmatter") continue;
    return child.type.name === "heading" ? child.textContent.trim() : null;
  }
  return null;
}

const INVALID = "Not valid YAML. Your text is kept as written.";

/** Each editor's frontmatter views, so a change in whether the editor takes edits reaches an open box at once. */
const viewsOf = new WeakMap<Editor, Set<FrontmatterView>>();

/** Editors whose next frontmatter view opens its box at once: one just added from the toolbar. */
const openOnCreate = new WeakSet<Editor>();

class FrontmatterView implements NodeView {
  readonly dom: HTMLElement;
  private readonly line: HTMLElement;
  private readonly panel: HTMLElement;
  private readonly box: HTMLTextAreaElement;
  private readonly note: HTMLElement;
  private readonly copyButton: HTMLButtonElement;
  private readonly removeButton: HTMLButtonElement;
  private node: PmNode;
  private open = false;
  private readonly onEditorUpdate = () => {
    this.renderLine();
    this.syncEditable();
  };

  constructor(
    node: PmNode,
    private readonly editor: Editor,
    private readonly getPos: () => number | undefined,
  ) {
    this.node = node;
    this.line = h("div", {
      class: "fm-line",
      role: "button",
      tabIndex: 0,
      title: "Show the frontmatter",
      aria: { expanded: "false", label: "Frontmatter" },
      onClick: () => this.setOpen(true),
      onKeyDown: (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          this.setOpen(true);
        }
      },
    });
    this.box = h("textarea", {
      class: "fm-yaml",
      attrs: { spellcheck: "false", rows: "4", "aria-label": "Frontmatter (YAML)" },
      onInput: () => this.commit(),
      onKeyDown: (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          this.setOpen(false);
        }
      },
    });
    this.note = h("span", { class: "fm-note" });
    this.copyButton = h("button", { type: "button", class: "fm-copy", onClick: () => this.copy() }, "Copy");
    this.removeButton = h(
      "button",
      {
        type: "button",
        class: "fm-remove",
        title: "Remove the frontmatter (Undo brings it back)",
        onClick: () => this.remove(),
      },
      "Remove",
    );
    this.panel = h(
      "div",
      { class: "fm-panel", hidden: true },
      this.copyButton,
      this.box,
      h(
        "div",
        { class: "fm-bar" },
        this.note,
        h(
          "span",
          { class: "fm-actions" },
          this.removeButton,
          h("button", { type: "button", class: "fm-done", onClick: () => this.setOpen(false) }, "Done"),
        ),
      ),
    );
    this.dom = h("div", { class: "fm", attrs: { contenteditable: "false" } }, this.line, this.panel);
    // The page can lock the editor while the box is open (read only, a review lock): focus re-checks it.
    this.box.addEventListener("focus", () => this.syncEditable());
    this.box.value = String(node.attrs.yaml ?? "");
    this.renderLine();
    editor.on("update", this.onEditorUpdate);
    let views = viewsOf.get(editor);
    if (!views) viewsOf.set(editor, (views = new Set()));
    views.add(this);
    if (openOnCreate.has(editor)) {
      openOnCreate.delete(editor);
      // After ProseMirror has put the view in the page, so the box can take focus.
      queueMicrotask(() => this.setOpen(true));
    }
  }

  private setOpen(open: boolean): void {
    // Done on an empty box removes the frontmatter.
    if (!open && this.editor.isEditable && this.box.value.trim() === "" && this.remove()) return;
    this.open = open;
    this.panel.hidden = !open;
    this.line.hidden = open;
    this.line.setAttribute("aria-expanded", String(open));
    this.syncEditable();
    this.box.value = String(this.node.attrs.yaml ?? "");
    this.renderNote();
    if (open) this.box.focus();
    else {
      this.renderLine();
      this.line.focus();
    }
  }

  /** Deletes the frontmatter (one undo step brings it back). False when it cannot. */
  private remove(): boolean {
    const pos = this.getPos();
    if (pos === undefined || !this.editor.isEditable) return false;
    this.editor.view.dispatch(this.editor.view.state.tr.delete(pos, pos + this.node.nodeSize));
    this.editor.commands.focus();
    return true;
  }

  /** The whole block, `---` lines included, as it would be saved. */
  private copy(): void {
    const text = frontmatterMarkdown(String(this.node.attrs.yaml ?? "")) + "\n";
    void navigator.clipboard
      ?.writeText(text)
      .then(() => {
        this.copyButton.textContent = "Copied";
        window.setTimeout(() => (this.copyButton.textContent = "Copy"), 1200);
      })
      .catch(() => undefined);
  }

  /**
   * The box and Remove follow whether the editor takes edits now. Called on every view update too (the plugin
   * below): the page locks the editor (read only, a review lock) without an editor "update" event.
   */
  syncEditable(): void {
    this.box.readOnly = !this.editor.isEditable;
    this.removeButton.hidden = !this.editor.isEditable;
  }

  /** The box's text becomes the node's YAML, as typed. A locked editor takes nothing: the box shows the YAML again. */
  private commit(): void {
    const pos = this.getPos();
    if (pos === undefined) return;
    if (!this.editor.isEditable) {
      this.box.value = String(this.node.attrs.yaml ?? "");
      this.syncEditable();
      return;
    }
    const yaml = this.box.value.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
    if (yaml === this.node.attrs.yaml) return;
    this.editor.view.dispatch(this.editor.view.state.tr.setNodeMarkup(pos, undefined, { ...this.node.attrs, yaml }));
    this.renderNote();
  }

  private renderNote(): void {
    const ok = summarizeFrontmatter(this.box.value).ok;
    this.note.textContent = ok ? "Frontmatter · YAML · saved as written" : INVALID;
    this.note.classList.toggle("is-invalid", !ok);
  }

  private renderLine(): void {
    const yaml = String(this.node.attrs.yaml ?? "");
    const summary = summarizeFrontmatter(yaml);
    this.line.replaceChildren();
    this.line.classList.toggle("is-invalid", !summary.ok);
    if (!summary.ok) {
      this.line.append(h("span", { class: "fm-k" }, "Frontmatter"), h("span", { class: "fm-bad" }, "not valid YAML"));
      return;
    }
    const heading = firstHeading(this.editor.state.doc);
    const shown = summary.entries.filter((e) => !(e.key === "title" && e.value === heading));
    if (!shown.length) {
      this.line.append(h("span", { class: "fm-k" }, summary.entries.length ? "Frontmatter" : "Frontmatter (empty)"));
      return;
    }
    shown.forEach((entry, i) => {
      if (i) this.line.append(h("span", { class: "fm-sep", aria: { hidden: "true" } }, "·"));
      const item = h("span", { class: "fm-item" }, h("span", { class: "fm-k" }, `${entry.key}:`));
      if (Array.isArray(entry.value)) for (const v of entry.value) item.append(h("span", { class: "fm-chip" }, v));
      else item.append(h("span", { class: "fm-v" }, entry.value));
      this.line.append(item);
    });
  }

  update(node: PmNode): boolean {
    if (node.type !== this.node.type) return false;
    this.node = node;
    const yaml = String(node.attrs.yaml ?? "");
    // Someone else's change (live co-editing, undo): take it, unless it is what the box already holds.
    if (this.box.value.replace(/\r\n?/g, "\n").replace(/\n+$/, "") !== yaml) this.box.value = yaml;
    this.renderLine();
    if (this.open) this.renderNote();
    return true;
  }

  /** The line and the box handle their own keys and clicks; the editor never sees them. */
  stopEvent(event: Event): boolean {
    return event.target instanceof globalThis.Node && this.dom.contains(event.target);
  }

  ignoreMutation(): boolean {
    return true;
  }

  destroy(): void {
    this.editor.off("update", this.onEditorUpdate);
    viewsOf.get(this.editor)?.delete(this);
  }
}

/** The frontmatter node with the page's view: the same node, so the schema and the Markdown are the server's. */
export const FrontmatterWithView = FrontmatterNode.extend({
  addProseMirrorPlugins() {
    const editor = this.editor;
    // setEditable() updates the view's state (with or without an "update" event): every open box re-checks.
    return [
      new Plugin({
        view: () => ({
          update: () => {
            for (const v of viewsOf.get(editor) ?? []) v.syncEditable();
          },
        }),
      }),
    ];
  },
  addNodeView() {
    return ({ node, editor, getPos }) => new FrontmatterView(node, editor, getPos);
  },
});

/** The YAML a typed block stands for: a paragraph is its lines (a line break is a new line), a bulleted list is
 * one "  - item" line per item. Null for anything else: only what reads as YAML text turns into frontmatter. */
function typedYaml(blocks: PmNode[]): string | null {
  const lines: string[] = [];
  for (const block of blocks) {
    if (block.type.name === "paragraph") {
      lines.push(block.textBetween(0, block.content.size, undefined, "\n"));
    } else if (block.type.name === "bulletList") {
      for (let i = 0; i < block.childCount; i++) lines.push(`  - ${block.child(i).textContent}`);
    } else return null;
  }
  return lines.join("\n");
}

/**
 * Frontmatter typed as Markdown: `---` makes a horizontal rule as anywhere, and when the document starts with that
 * rule, then `key: value` lines, then `---` typed alone on the next line, the rule, the lines and the closing `---`
 * become one frontmatter block (Undo gives them back). A lone `---` stays a rule. Ahead of the rule's own shortcut
 * by priority; an extension of its own, so the schema's node order is untouched.
 *
 * Pasting text that starts with a frontmatter block onto an empty first line (a new document, or the line above
 * the title) makes the frontmatter, and the rest pastes as usual. Anywhere else the text pastes as it is:
 * frontmatter belongs only at the top.
 */
export const FrontmatterShortcut = Extension.create({
  name: "frontmatterShortcut",
  priority: 1000,
  addInputRules() {
    return [
      new InputRule({
        find: /^---$/,
        handler: ({ state, range }) => {
          const { doc, tr } = state;
          const $from = doc.resolve(range.from);
          const type = state.schema.nodes.frontmatter;
          const here = $from.index(0);
          // An otherwise empty paragraph holding just the dashes (the last one may already be in it when the rule
          // runs), right below the opening rule and the YAML lines.
          const block = $from.parent;
          if (!type || $from.depth !== 1 || block.type.name !== "paragraph" || !/^-{2,3}$/.test(block.textContent))
            return null;
          if (here < 1 || doc.child(0).type.name !== "horizontalRule") return null;
          const blocks: PmNode[] = [];
          for (let i = 1; i < here; i++) blocks.push(doc.child(i));
          const yaml = typedYaml(blocks);
          if (yaml === null || !splitFrontmatter(frontmatterMarkdown(yaml))) return null;
          const end = $from.after(1);
          const last = here === doc.childCount - 1;
          const replacement = last
            ? [type.create({ yaml }), state.schema.nodes.paragraph.create()]
            : [type.create({ yaml })];
          tr.replaceWith(0, end, replacement);
          const after = replacement[0].nodeSize;
          tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1)));
        },
      }),
    ];
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handlePaste: (view, event) => {
            const text = event.clipboardData?.getData("text/plain") ?? "";
            const fm = splitFrontmatter(text);
            const type = view.state.schema.nodes.frontmatter;
            const { $from, empty } = view.state.selection;
            const first = view.state.doc.firstChild;
            if (!fm || !type || !empty || !view.editable) return false;
            if ($from.depth !== 1 || $from.index(0) !== 0 || first?.type.name !== "paragraph" || first.content.size)
              return false;
            view.dispatch(view.state.tr.insert(0, type.create({ yaml: fm.yaml })));
            const body = fm.body.replace(/^(?:\r?\n)+/, "");
            if (body) view.pasteText(body);
            return true;
          },
        },
      }),
    ];
  },
});

/** Adds empty frontmatter at the top and opens its box; false when the document already has it or is read-only. */
export function addFrontmatter(editor: Editor): boolean {
  const type = editor.schema.nodes.frontmatter;
  if (!type || !editor.isEditable || editor.state.doc.firstChild?.type === type) return false;
  openOnCreate.add(editor);
  editor.view.dispatch(editor.state.tr.insert(0, type.create({ yaml: "" })).scrollIntoView());
  return true;
}
