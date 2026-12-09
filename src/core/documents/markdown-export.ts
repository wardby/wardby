/**
 * A Markdown document as a printable page for the PDF renderer (spec "Export"). The Markdown is
 * rendered with `marked`, then sanitised with the board allow-list (sanitizeFragment, images
 * dropped): no script, no handler, no external reference, so the renderer never fetches anything.
 * The stored Markdown was redacted when written; this adds no new secret path. A fenced code block in a
 * language lowlight knows is highlighted as on the page (code-highlight.ts): escaped text in `hljs-*` spans,
 * coloured by PRINT_CSS. A task-list item's checkbox is a glyph (☐ / ☑): the allow-list keeps no form fields.
 */
import { Marked } from "marked";
import { escapeHtml } from "../html-escape.js";
import { sanitizeFragment } from "./boards/sanitize.js";
import { highlightCodeHtml, knownLanguage } from "./code-highlight.js";
import { splitFrontmatter, summarizeFrontmatter } from "./frontmatter.js";

/** `marked` with highlighted code blocks and task-list glyphs; any other block renders as marked's default. */
const markdownRenderer = new Marked({
  gfm: true,
  renderer: {
    checkbox({ checked }) {
      return checked
        ? '<span class="task-box" data-checked="true">\u2611</span> '
        : '<span class="task-box" data-checked="false">\u2610</span> ';
    },
    listitem(item) {
      if (!item.task) return false;
      return `<li class="task-item">${this.parser.parse(item.tokens)}</li>\n`;
    },
    code({ text, lang }) {
      const html = highlightCodeHtml(lang, text);
      if (html === null) return false;
      return `<pre><code class="hljs language-${knownLanguage(lang)}">${html}\n</code></pre>\n`;
    },
  },
});

/** A4 at 96 dpi: the width the PDF renderer lays the page out at. */
export const MARKDOWN_PDF_WIDTH = 794;

const PRINT_CSS =
  "@page{size:A4;margin:18mm}html{font:11pt/1.55 Georgia,'Times New Roman',serif;color:#1b1f27}" +
  "body{margin:0}h1,h2,h3,h4{font-family:system-ui,sans-serif;line-height:1.25;page-break-after:avoid}" +
  "h1{font-size:22pt}h2{font-size:16pt}h3{font-size:13pt}pre,code{font-family:ui-monospace,Menlo,monospace;font-size:9.5pt}" +
  "pre{background:#f3f4f7;padding:8px 10px;border-radius:4px;white-space:pre-wrap;page-break-inside:avoid}" +
  "blockquote{margin:0;padding-left:12px;border-left:3px solid #d6dae1;color:#4a5160}" +
  "table{border-collapse:collapse;max-width:100%}th,td{border:1px solid #d6dae1;padding:4px 8px;overflow-wrap:anywhere}" +
  "img{max-width:100%}" +
  "li.task-item{list-style:none}li.task-item>.task-box:first-child,li.task-item>p:first-child>.task-box:first-child{margin-left:-1.25em;display:inline-block;width:1.25em}" +
  // Code colours: the page's light-mode ones (styles.css), dark enough for paper. Diff lines are bands across
  // the block, past its padding, as on the page.
  "pre{-webkit-print-color-adjust:exact;print-color-adjust:exact}" +
  ".hljs-keyword,.hljs-built_in,.hljs-literal,.hljs-selector-tag,.hljs-doctag{color:#b3195f}" +
  ".hljs-string,.hljs-regexp,.hljs-template-tag,.hljs-symbol{color:#1f7a3a}" +
  ".hljs-number,.hljs-variable,.hljs-template-variable,.hljs-link{color:#1d5fb8}" +
  ".hljs-comment,.hljs-quote{color:#6a7280;font-style:italic}" +
  ".hljs-title,.hljs-section,.hljs-selector-id,.hljs-selector-class{color:#7041b8}" +
  ".hljs-type,.hljs-class,.hljs-name{color:#95520f}" +
  ".hljs-attr,.hljs-attribute,.hljs-property,.hljs-selector-attr{color:#1d5fb8}" +
  ".hljs-meta,.hljs-subst,.hljs-punctuation{color:#5d6675}" +
  ".hljs-addition,.hljs-deletion{display:inline-block;box-sizing:border-box;width:calc(100% + 20px);margin:0 -10px;padding:0 10px}" +
  ".hljs-addition{background:#d8f5e2;color:#14562c}.hljs-deletion{background:#fde2e1;color:#8f1d14}" +
  ".hljs-emphasis{font-style:italic}.hljs-strong{font-weight:600}" +
  // Frontmatter: one small muted line of properties above the document, as on the page.
  ".fm{font:8.5pt/1.5 system-ui,sans-serif;color:#5d6675;margin:0 0 10px}.fm-k{color:#7a8291}" +
  "pre.fm{font:8.5pt/1.45 ui-monospace,Menlo,monospace;background:#f6f7f9}";

/**
 * Leading YAML frontmatter as one line of `key: value` pairs (a list's items joined by commas), leaving out a
 * `title` that repeats the document's first heading; YAML that does not parse prints as written.
 */
function frontmatterHtml(yaml: string, body: string): string {
  const summary = summarizeFrontmatter(yaml);
  if (!summary.ok) return `<pre class="fm">${escapeHtml(yaml)}</pre>`;
  const heading = /^\s*#\s+(.+?)\s*#*\s*$/m.exec(body.trimStart().split("\n", 1)[0] ?? "")?.[1] ?? null;
  const parts = summary.entries
    .filter((e) => !(e.key === "title" && e.value === heading))
    .map(
      (e) =>
        `<span class="fm-k">${escapeHtml(e.key)}:</span> ${escapeHtml(Array.isArray(e.value) ? e.value.join(", ") : e.value)}`,
    );
  return parts.length ? `<p class="fm">${parts.join(" &#183; ")}</p>` : "";
}

/** The sanitised HTML body for Markdown, and how many external references were dropped. */
export function markdownToSafeHtml(source: string): { html: string; droppedImages: number } {
  const fm = splitFrontmatter(source);
  const raw =
    (fm ? frontmatterHtml(fm.yaml, fm.body) : "") + markdownRenderer.parse(fm ? fm.body : source, { async: false });
  const clean = sanitizeFragment(raw, { images: "drop" });
  return { html: clean.html, droppedImages: clean.removed.images };
}

export function markdownPrintFile(title: string, html: string): string {
  const csp = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'";
  return (
    `<!doctype html>\n<html lang="en"><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">` +
    `<title>${escapeHtml(title)}</title><style>${PRINT_CSS}</style></head><body>${html}</body></html>\n`
  );
}
