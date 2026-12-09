/**
 * YAML frontmatter: a block at the very start of a Markdown document, between two `---` lines, that holds
 * metadata (title, status, tags …). The editor keeps it as one `frontmatter` node holding the YAML exactly as
 * written, so a save writes it back unchanged; the page shows it as a compact line (web/app/frontmatter-view.ts),
 * the PDF export as a small table, and comment anchors skip it (plain-text.ts), as the editor shows no text for it.
 *
 * A document that merely opens with a horizontal rule is not frontmatter: the line right after the opening `---`
 * must be a `key:` line or a YAML comment, or the block must be empty.
 */
import { Node } from "@tiptap/core";
import { parseDocument } from "yaml";

export type Frontmatter = {
  /** The YAML between the fences, exactly as written (no trailing newline). */
  yaml: string;
  /** The whole block, fences and the line break after the closing one included. */
  raw: string;
  /** The rest of the document. */
  body: string;
};

const BLOCK = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;
// A `key:` line (a Ruby symbol key such as `:title:` too, as Jekyll and Rails write), a quoted key, or a comment.
const FIRST_LINE = /^(?:#|:?[^\s:#-][^:]*:(?:\s|$)|"[^"]*"\s*:|'[^']*'\s*:)/;

/** The document's frontmatter, or null when it has none. */
export function splitFrontmatter(markdown: string): Frontmatter | null {
  const m = BLOCK.exec(markdown);
  if (!m) return null;
  const yaml = m[1] ?? "";
  // The line right after the opening `---` must hold YAML: a horizontal rule saved at the top is followed by a
  // blank line, so a rule, a short "Note: …" paragraph and another rule never read back as frontmatter.
  const first = yaml.split(/\r?\n/)[0];
  if (yaml !== "" && !FIRST_LINE.test(first)) return null;
  return { yaml, raw: m[0], body: markdown.slice(m[0].length) };
}

/** The frontmatter block as Markdown. */
export function frontmatterMarkdown(yaml: string): string {
  return yaml === "" ? "---\n---" : `---\n${yaml}\n---`;
}

export type FrontmatterEntry = { key: string; value: string | string[] };
export type FrontmatterSummary = { ok: true; entries: FrontmatterEntry[] } | { ok: false };

/** A scalar as one short line of text. */
function scalarText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string") return value.replace(/\s+/g, " ").trim();
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return "";
}

/**
 * The properties the line shows: top-level keys in order, a list of scalars as its items, anything nested as
 * "…". `ok: false` when the YAML does not parse, or is not a mapping (a list or a bare value at the top).
 */
export function summarizeFrontmatter(yaml: string): FrontmatterSummary {
  if (yaml.trim() === "") return { ok: true, entries: [] };
  const doc = parseDocument(yaml, { prettyErrors: false });
  if (doc.errors.length) return { ok: false };
  let data: unknown;
  try {
    // A small alias budget: YAML whose aliases would expand without bound (an "alias bomb") throws here.
    data = doc.toJS({ maxAliasCount: 50 });
  } catch {
    return { ok: false };
  }
  if (data === null || data === undefined) return { ok: true, entries: [] };
  if (typeof data !== "object" || Array.isArray(data) || data instanceof Date) return { ok: false };
  const entries: FrontmatterEntry[] = [];
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      const items = value.map(scalarText);
      entries.push({ key, value: items.every((t, i) => t !== "" || value[i] === "") ? items.filter(Boolean) : "…" });
    } else if (value !== null && typeof value === "object" && !(value instanceof Date)) {
      entries.push({ key, value: "…" });
    } else {
      entries.push({ key, value: scalarText(value) });
    }
  }
  return { ok: true, entries };
}

type FrontmatterToken = { type: "frontmatter"; raw: string; yaml: string };

/**
 * The editor's frontmatter node: an atom (no editable text of its own) holding the YAML in `yaml`. Only the
 * Markdown parser makes one, and only for a block at the start of the document; nothing parses it from HTML,
 * so pasting cannot put one mid-document.
 */
export const FrontmatterNode = Node.create({
  name: "frontmatter",
  group: "block",
  atom: true,
  // Not selectable: the page would open with it selected (it is the first node), offering to comment on text that
  // comments cannot anchor to.
  selectable: false,
  draggable: false,
  addAttributes() {
    return { yaml: { default: "", rendered: false } };
  },
  renderHTML({ node }) {
    return ["pre", { "data-frontmatter": "" }, String(node.attrs.yaml ?? "")];
  },
  markdownTokenizer: {
    name: "frontmatter",
    level: "block",
    start: (src: string) => (splitFrontmatter(src) ? 0 : -1),
    // Only the first token of the document: `tokens` is what the lexer has read before this point.
    tokenize(src, tokens) {
      if (tokens.length > 0) return undefined;
      const fm = splitFrontmatter(src);
      return fm ? ({ type: "frontmatter", raw: fm.raw, yaml: fm.yaml } satisfies FrontmatterToken) : undefined;
    },
  },
  parseMarkdown: (token) => ({
    type: "frontmatter",
    attrs: { yaml: String((token as unknown as FrontmatterToken).yaml) },
  }),
  renderMarkdown: (node) => {
    const yaml = (node.attrs as { yaml?: unknown } | undefined)?.yaml;
    return frontmatterMarkdown(typeof yaml === "string" ? yaml : "");
  },
});
