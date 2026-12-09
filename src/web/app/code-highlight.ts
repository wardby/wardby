/**
 * Syntax highlighting for fenced code blocks on the document page (editor, read-only preview and the History
 * view): Tiptap's code-block-lowlight in place of StarterKit's code block. It is the same `codeBlock` node, so
 * the schema and the saved Markdown are unchanged; only the page gains highlight.js class names
 * (`hljs-keyword` …) as decorations, coloured by styles.css — classes, never inline styles, so the page's CSP
 * is untouched.
 *
 * A block with no language, or one lowlight does not know (```mermaid, ```env), stays plain: the extension
 * would otherwise guess with `highlightAuto`, which runs every grammar on each edit and often colours plain
 * text as some language.
 */
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";

/** highlight.js's common languages (about 35, with their aliases). */
const base = createLowlight(common);

export const lowlight: typeof base = {
  ...base,
  highlightAuto: (value: string) => ({
    type: "root",
    children: [{ type: "text", value }],
    data: { language: undefined, relevance: 0 },
  }),
};

export const HighlightedCodeBlock = CodeBlockLowlight.configure({ lowlight });
