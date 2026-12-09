/**
 * Syntax highlighting for fenced code blocks, shared by the document page (web/app/code-highlight.ts) and the
 * PDF export (markdown-export.ts), so both colour the same languages the same way: highlight.js's common
 * languages through lowlight (lowlight.mjs), giving `hljs-*` class names. A block with no language, or one
 * lowlight does not know (```mermaid, ```env), stays plain.
 */
import { escapeHtml } from "../html-escape.js";
import { lowlight, type HighlightNode as HastNode } from "./lowlight.mjs";

function toHtml(node: HastNode): string {
  if (node.type === "text") return escapeHtml(node.value ?? "");
  const inner = (node.children ?? []).map(toHtml).join("");
  if (node.type !== "element") return inner;
  // Only highlight.js's own class names: nothing from the code reaches an attribute.
  const classes = Array.isArray(node.properties?.className)
    ? (node.properties.className as unknown[]).filter(
        (c): c is string => typeof c === "string" && /^hljs-[\w-]+$/.test(c),
      )
    : [];
  return classes.length ? `<span class="${classes.join(" ")}">${inner}</span>` : inner;
}

/**
 * The fence's language as lowlight names it (its first word, any case), or null when there is none or lowlight
 * does not know it.
 */
export function knownLanguage(info: string | null | undefined): string | null {
  const lang = (info ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return lang && /^[\w+#.-]+$/.test(lang) && lowlight.registered(lang) ? lang : null;
}

/** `code` as escaped HTML with `hljs-*` spans, or null when its language is not one lowlight knows. */
export function highlightCodeHtml(info: string | null | undefined, code: string): string | null {
  const lang = knownLanguage(info);
  return lang ? toHtml(lowlight.highlight(lang, code)) : null;
}
