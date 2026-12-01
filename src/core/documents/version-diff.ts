/**
 * The diff a publish returns (publish_version and doc_publish_version, dry run and real): a unified diff from the base
 * version to the result, so the caller sees how the text now reads. Pure; built on the bounded Myers diff in
 * text-diff.ts. Bounded in time (MAX_DIFF_SIDE_LINES, and text-diff's edit cap) and in size (MAX_DIFF_LINES,
 * MAX_DIFF_LINE_CHARS). Its input is stored (or would-be stored) content, never a request's raw text.
 */
import type { VersionContent } from "./content.js";
import { cutText } from "./cut-text.js";
import { splitLines, unifiedDiff } from "./text-diff.js";

/** Unchanged lines shown around each change. */
export const DIFF_CONTEXT = 2;
/** Diff lines returned in all (headers, hunk lines and context); past it the diff stops with a note. */
export const MAX_DIFF_LINES = 400;
/** A longer diff line (a minified board) is cut to this many characters and an ellipsis. */
export const MAX_DIFF_LINE_CHARS = 300;
/** Past this many lines on either side the diff is not run: the whole file shows as changed. */
export const MAX_DIFF_SIDE_LINES = 5000;

/**
 * How both publish tools (MCP publish_version, native doc_publish_version) describe diff: one wording for both.
 */
export const DIFF_NOTE = `The result has diff: a unified diff (@@ hunks, ${DIFF_CONTEXT} lines of context) from baseNumber to what was stored (with dryRun, to what would be stored, sanitised and redacted as stored): for a document, of its Markdown; for a design, one part per changed file ('--- <path>' and '+++ <path>'; an added file from '--- /dev/null', a removed one '+++ /dev/null' with no lines); on a document being edited live, against what the merge stored. It shows how the text now reads: check it (dryRun: what would change) before publishing. At most ${MAX_DIFF_LINES} lines, then '… diff truncated (N more lines)'; a document or file over ${MAX_DIFF_SIDE_LINES.toLocaleString("en-US")} lines shows as one whole-file change (read the part you changed with a section read or search instead); a longer line is cut at ${MAX_DIFF_LINE_CHARS} characters with '…'; empty when nothing changes.`;

/** One file's part of a diff: its --- / +++ header (none for a Markdown document) and its hunk lines. */
type Section = { header: string[]; body: string[] };

/** A hunk replacing every line of `la` with every line of `lb`: the size guard's, and the diff's when it gives up. */
function wholeFileHunk(la: string[], lb: string[]): string {
  const side = (ls: string[], mark: string) =>
    ls.map((l) => (l.endsWith("\n") ? `${mark}${l}` : `${mark}${l}\n\\ No newline at end of file\n`)).join("");
  return `@@ -${la.length ? 1 : 0},${la.length} +${lb.length ? 1 : 0},${lb.length} @@\n${side(la, "-")}${side(lb, "+")}`;
}

/** The hunk lines turning a into b (none when equal), unbounded in count. */
function hunkLines(a: string, b: string): string[] {
  if (a === b) return [];
  const la = splitLines(a);
  const lb = splitLines(b);
  const tooLong = la.length > MAX_DIFF_SIDE_LINES || lb.length > MAX_DIFF_SIDE_LINES;
  const text = (tooLong ? null : unifiedDiff(a, b, DIFF_CONTEXT)) ?? wholeFileHunk(la, lb);
  // Every line of the text ends with "\n".
  return text.split("\n").slice(0, -1);
}

const cut = (line: string) => cutText(line, MAX_DIFF_LINE_CHARS);

/** The sections as one diff of at most MAX_DIFF_LINES lines, then a note counting every line left out (changed
 * lines, context and headers, a removed file's too), so it is never 0. */
function render(sections: Section[]): string {
  const out: string[] = [];
  let left = 0;
  for (const { header, body } of sections) {
    for (const line of [...header, ...body]) {
      if (out.length < MAX_DIFF_LINES) out.push(cut(line));
      else left++;
    }
  }
  if (left > 0) out.push(`… diff truncated (${left} more ${left === 1 ? "line" : "lines"})`);
  return out.length ? `${out.join("\n")}\n` : "";
}

/** One text's bounded diff, hunks only (no file header): "" when equal. */
export function boundedTextDiff(a: string, b: string): string {
  return render([{ header: [], body: hunkLines(a, b) }]);
}

/**
 * The bounded diff from `before` to `after`: for a Markdown document, the Markdown's hunks; for a design, one section
 * per changed file in path order, with --- / +++ headers (an added file against /dev/null, a removed one as
 * `+++ /dev/null` with no body). "" when nothing changed.
 */
export function versionDiff(before: VersionContent, after: VersionContent): string {
  if (before.format === "markdown" || after.format === "markdown") {
    if (before.format !== "markdown" || after.format !== "markdown") return "";
    return boundedTextDiff(before.markdown, after.markdown);
  }
  const sections: Section[] = [];
  const paths = [...new Set([...Object.keys(before.files), ...Object.keys(after.files)])].sort();
  for (const path of paths) {
    const [b, a] = [before.files[path], after.files[path]];
    if (a === b) continue;
    if (a === undefined) sections.push({ header: [`--- ${path}`, "+++ /dev/null"], body: [] });
    else
      sections.push({
        header: [b === undefined ? "--- /dev/null" : `--- ${path}`, `+++ ${path}`],
        body: hunkLines(b ?? "", a),
      });
  }
  return render(sections);
}
