/**
 * The page's view of a document's YAML frontmatter (core/documents/frontmatter.ts): one compact, muted line of
 * its properties above the document, so the focus stays on the text. Lists show as small chips; a `title` that
 * repeats the document's first heading is left out. Clicking the line (or Enter on it) opens the YAML as written:
 * an editable box for someone who can edit, read-only otherwise. Edits change only the node's YAML, which is saved
 * back exactly as typed, valid or not; YAML that does not parse is flagged, never rewritten. Copy puts the whole
 * block (with its `---` lines) on the clipboard, for anyone; Remove, or Done on an emptied box, deletes it.
 */
import type { Editor } from "@tiptap/core";
import type { Node as PmNode } from "@tiptap/pm/model";
import type { NodeView } from "@tiptap/pm/view";
import { FrontmatterNode, frontmatterMarkdown, summarizeFrontmatter } from "../../core/documents/frontmatter.js";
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
  private readonly onEditorUpdate = () => this.renderLine();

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
    this.box.value = String(node.attrs.yaml ?? "");
    this.renderLine();
    editor.on("update", this.onEditorUpdate);
  }

  private setOpen(open: boolean): void {
    // Done on an empty box removes the frontmatter.
    if (!open && this.editor.isEditable && this.box.value.trim() === "" && this.remove()) return;
    this.open = open;
    this.panel.hidden = !open;
    this.line.hidden = open;
    this.line.setAttribute("aria-expanded", String(open));
    this.box.readOnly = !this.editor.isEditable;
    this.removeButton.hidden = !this.editor.isEditable;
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

  /** The box's text becomes the node's YAML, as typed. */
  private commit(): void {
    const pos = this.getPos();
    if (pos === undefined || !this.editor.isEditable) return;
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
  }
}

/** The frontmatter node with the page's view: the same node, so the schema and the Markdown are the server's. */
export const FrontmatterWithView = FrontmatterNode.extend({
  addNodeView() {
    return ({ node, editor, getPos }) => new FrontmatterView(node, editor, getPos);
  },
});
