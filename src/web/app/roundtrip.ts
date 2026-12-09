/**
 * Whether the editor can keep a document as written (ruling R17). Tiptap
 * parses Markdown into its schema and writes it back on save; anything the
 * schema has no place for (images, numbered task lists, raw HTML) would be
 * dropped or rewritten by the first keystroke. Such documents open
 * comment-only. Bulleted task lists (- [ ] / - [x]) are kept: the schema has
 * Tiptap's TaskList and TaskItem (editor-schema.ts).
 */
import { markdownToPlainText } from "../../core/documents/plain-text.js";

export const LOSSY_NOTICE =
  "This document uses formatting the editor can't keep (images, numbered checklists or HTML). Comment here; edit it in the repository or ask the agent.";

/** A line that is only "&nbsp;": how the editor writes an empty paragraph. */
const EMPTY_PARAGRAPH_LINE = /^[ \t]*&nbsp;[ \t]*$/;
const withoutEmptyParagraphs = (markdown: string) =>
  markdown
    .split(/\r?\n/)
    .map((line) => (EMPTY_PARAGRAPH_LINE.test(line) ? "" : line))
    .join("\n");

/** The source with fenced code blocks and code spans removed: syntax inside code is text. */
function outsideCode(markdown: string): string {
  const kept: string[] = [];
  let fence: { ch: string; len: number } | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence.ch && m[1].length >= fence.len && !/[^\s`~]/.test(line)) fence = null;
      continue;
    }
    if (m) {
      fence = { ch: m[1][0], len: m[1].length };
      continue;
    }
    // A line that is only "&nbsp;" is the editor's own empty paragraph (Tiptap's paragraph extension writes an
    // empty paragraph that way so it survives the round trip): the editor keeps it, so it is not a named entity.
    if (EMPTY_PARAGRAPH_LINE.test(line)) continue;
    kept.push(line.replace(/\\`/g, "").replace(/(`+)[\s\S]*?\1/g, ""));
  }
  return kept.join("\n");
}

/** Image syntax: ![alt](url) or ![alt][ref]. */
const IMAGE = /!\[[^\]]*\]\s*[([]/;
/**
 * Task-list items the editor cannot keep (inside quotes too): a numbered one (1. [ ] …), since Tiptap's task
 * list is a bulleted list, and a bulleted marker with nothing at all after it (- [ ] at the end of the line),
 * which Tiptap's task-list tokenizer reads across the line break into the next item. The editor writes an empty
 * item as "- [ ] " (a space after the marker), which it reads back as written.
 */
const ORDERED_TASK_ITEM = /^\s*(?:>\s*)*\d+[.)]\s+\[[ xX]\](?:\s|$)/m;
const BARE_TASK_MARKER = /^\s*(?:>\s*)*[-*+]\s+\[[ xX]\]\r?$/m;
/** An HTML tag or comment. Autolinks (<https://…>, <a@b.c>) are not tags. */
const HTML_TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>|<!--/;
/** Named entities other than the ones the editor writes back (&amp; &lt; &gt; &quot;): e.g. &copy; &nbsp;. */
const NAMED_ENTITY = /&(?!(?:amp|lt|gt|quot);)[A-Za-z][A-Za-z0-9]*;/;

/**
 * True when saving from the editor keeps the document: no images, numbered
 * task lists or raw HTML outside code, and the plain text of what the editor
 * writes back (`serialized`, Tiptap's getMarkdown() of the parsed source)
 * equals the source's, with every task box ticked or not as before.
 */
export function isLosslessRoundTrip(source: string, serialized: string): boolean {
  if (hasUnkeepableSyntax(source)) return false;
  // The editor reads its own "&nbsp;" line back as an empty paragraph and may write it as a blank line: compare
  // the text without them.
  return (
    markdownToPlainText(withoutEmptyParagraphs(serialized)) === markdownToPlainText(withoutEmptyParagraphs(source)) &&
    taskBoxes(serialized) === taskBoxes(source)
  );
}

/** A bulleted task item's box, as the editor reads it: the plain text leaves it out, so ticks are compared apart. */
const TASK_BOX = /^\s*(?:>\s*)*[-*+]\s+\[([ xX])\](?=[ \t])/gm;

/** Every task box outside code, in order: " " for an open one, "x" for a ticked one. */
function taskBoxes(markdown: string): string {
  return [...outsideCode(markdown).matchAll(TASK_BOX)].map((m) => m[1].toLowerCase()).join("");
}

/** Syntax the editor has no place for (images, numbered task lists, raw HTML, other named entities), outside code. */
export function hasUnkeepableSyntax(source: string): boolean {
  const text = outsideCode(source);
  return (
    IMAGE.test(text) ||
    ORDERED_TASK_ITEM.test(text) ||
    BARE_TASK_MARKER.test(text) ||
    HTML_TAG.test(text) ||
    NAMED_ENTITY.test(text)
  );
}
