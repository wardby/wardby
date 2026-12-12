/**
 * Syntax highlighting for fenced code blocks on the document page (editor, read-only preview and the History
 * view): Tiptap's code-block-lowlight in place of StarterKit's code block. It is the same `codeBlock` node, so
 * the schema and the saved Markdown are unchanged; only the page gains highlight.js class names
 * (`hljs-keyword` …) as decorations, coloured by styles.css — classes, never inline styles, so the page's CSP
 * is untouched. The lowlight setup (languages, no guessing) is the one the PDF export uses too. Each block also
 * gets a Wrap button (code-wrap.ts): long lines scroll sideways unless the reader chose to wrap them.
 */
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { lowlight } from "../../core/documents/lowlight.mjs";
import { codeWrapPlugin } from "./code-wrap.js";

export const HighlightedCodeBlock = CodeBlockLowlight.extend({
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), codeWrapPlugin()];
  },
}).configure({ lowlight });
