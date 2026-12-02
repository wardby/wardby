/**
 * A Markdown document's outline and one section of it, shared by MCP get_document and native doc_get: the ATX
 * headings (# to ######, not inside fenced code) with 1-based line ranges in the Markdown, and a section's text by
 * its heading. Pure. Headings are document text: callers return them as data (wrapped as untrusted over MCP).
 */
import { cutText } from "./cut-text.js";

/** Headings an outline returns; past it the outline is cut and outlineTruncated is true. */
export const MAX_OUTLINE_ENTRIES = 300;
/** A longer heading is cut to this many characters and an ellipsis in a returned outline. */
export const MAX_OUTLINE_HEADING_CHARS = 200;

/**
 * How get_document and doc_get describe the outline and section (the field holding the outline is named by the tool:
 * outlineText over MCP, outline natively). One wording for both.
 */
export const outlineNote = (field: string): string =>
  `For a Markdown document, ${field} lists every heading (# to ######, not inside fenced code) as { level, heading, line, endLine }: lines are 1-based in the Markdown, and endLine is the line before the next heading of the same or a higher level (or the last line). It lists at most ${MAX_OUTLINE_ENTRIES} headings (then outlineTruncated: true), each cut at ${MAX_OUTLINE_HEADING_CHARS} characters with '…'; underlined (setext) headings are not listed. Give section (a heading's text, case-insensitive; the '## ' marker optional: #'s then a space) to read only that section: the Markdown from its heading to its endLine, with section { line, endLine }. No such heading: document_section_not_found; several: document_section_ambiguous with their line numbers; section on a design: invalid_arguments (a design reads files with paths).`;

/** One heading: its level (1–6), text, line, and the last line of its section. */
export type OutlineEntry = { level: number; heading: string; line: number; endLine: number };

/** A section argument that matches no heading (document_section_not_found) or several (document_section_ambiguous,
 * with their line numbers). Codes and line numbers only, never heading text. */
export class SectionError extends Error {
  readonly lines: number[];
  constructor(code: "document_section_not_found" | "document_section_ambiguous", lines: number[] = []) {
    super(code);
    this.name = "SectionError";
    this.lines = lines;
  }
}

/** The Markdown's lines (a final newline ends the last line rather than starting an empty one). */
function linesOf(markdown: string): string[] {
  const lines = markdown.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") lines.pop();
  return lines;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;

/** Every ATX heading outside fenced code, with its section's line range (to the line before the next heading of the
 * same or a higher level, or the last line). */
export function markdownOutline(markdown: string): OutlineEntry[] {
  const lines = linesOf(markdown);
  const found: { level: number; heading: string; line: number }[] = [];
  let fence: string | null = null;
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, "");
    if (fence !== null) {
      // Closed by a run of the same character, at least as long, and nothing else (up to 3 spaces before).
      const run = line.trim();
      if (/^ {0,3}\S/.test(line) && run.length >= fence.length && run === fence[0].repeat(run.length)) fence = null;
      return;
    }
    const open = FENCE.exec(line);
    // A backtick fence's info string has no backtick.
    if (open && !(open[1][0] === "`" && line.slice(line.indexOf(open[1]) + open[1].length).includes("`"))) {
      fence = open[1];
      return;
    }
    const m = ATX.exec(line);
    if (!m) return;
    // An optional closing run of #'s ("## Title ##") is not part of the text.
    const heading = (m[2] ?? "").replace(/(^|[ \t]+)#+$/, "").trim();
    found.push({ level: m[1].length, heading, line: i + 1 });
  });
  // One pass: a heading closes every open section at its level or deeper (linear in the heading count).
  const out: OutlineEntry[] = found.map((h) => ({ ...h, endLine: lines.length }));
  const open: number[] = [];
  out.forEach((h, i) => {
    while (open.length > 0 && out[open[open.length - 1]].level >= h.level) out[open.pop()!].endLine = h.line - 1;
    open.push(i);
  });
  return out;
}

/**
 * An outline as both tools return it: at most MAX_OUTLINE_ENTRIES headings (truncated says when cut), each heading cut
 * at MAX_OUTLINE_HEADING_CHARS. Sections are still found by the full heading text.
 */
export function boundedOutline(outline: OutlineEntry[]): { outline: OutlineEntry[]; truncated: boolean } {
  return {
    outline: outline
      .slice(0, MAX_OUTLINE_ENTRIES)
      .map((h) => ({ ...h, heading: cutText(h.heading, MAX_OUTLINE_HEADING_CHARS) })),
    truncated: outline.length > MAX_OUTLINE_ENTRIES,
  };
}

const normal = (s: string) => s.trim().toLowerCase();

/**
 * The section whose heading is `section` (exact text, case-insensitive, trimmed; a leading "# " to "###### " marker optional): its Markdown
 * from the heading to its endLine, and its range. Throws SectionError when no heading or several match.
 */
export function findSection(markdown: string, section: string): { line: number; endLine: number; markdown: string } {
  // Only a # run followed by a space or tab is the heading marker: "## #tag" is "#tag", and "#tag" stays "#tag".
  const want = normal(section.trim().replace(/^#{1,6}[ \t]+/, ""));
  const matches = markdownOutline(markdown).filter((h) => normal(h.heading) === want);
  if (matches.length === 0 || want === "") throw new SectionError("document_section_not_found");
  if (matches.length > 1)
    throw new SectionError(
      "document_section_ambiguous",
      matches.map((h) => h.line),
    );
  const { line, endLine } = matches[0];
  return {
    line,
    endLine,
    markdown: linesOf(markdown)
      .slice(line - 1, endLine)
      .join("\n"),
  };
}
