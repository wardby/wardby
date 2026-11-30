/**
 * Boards a publish would empty: a board whose body had content in the version it replaces and has none now (only
 * whitespace or comments, or no body). An agent that sends a board's head and style with its body left out, or
 * replaced by a placeholder such as <!-- unchanged -->, would otherwise wipe the board without a word: the
 * cleanup keeps an empty body as valid. Fixed text naming the board, never its content.
 */
const BODY = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i;

/**
 * Whether a board file's body has anything in it beyond whitespace and comments. A scan, not a strip: the body is
 * only tested, never rewritten or rendered. An unclosed comment runs to the end, as an HTML parser reads it.
 */
export function boardHasContent(html: string): boolean {
  const body = BODY.exec(html)?.[1] ?? "";
  let at = 0;
  while (at < body.length) {
    if (/\s/.test(body[at])) {
      at += 1;
    } else if (body.startsWith("<!--", at)) {
      // `<!-->` and `<!--->` are whole (empty) comments to an HTML parser, so the close is searched from the
      // second character on, not after the opening `<!--`.
      if (body.startsWith("<!-->", at)) {
        at += 5;
        continue;
      }
      if (body.startsWith("<!--->", at)) {
        at += 6;
        continue;
      }
      const end = body.indexOf("-->", at + 4);
      if (end === -1) return false;
      at = end + 3;
    } else {
      return true;
    }
  }
  return false;
}

/** The problems for boards that had content `before` and are sent empty `after` (paths both versions have). */
export function emptiedBoardProblems(before: Record<string, string>, after: Record<string, string>): string[] {
  const problems: string[] = [];
  for (const [path, text] of Object.entries(after)) {
    if (!/^boards\/[^/]+\.html$/.test(path) || before[path] === undefined) continue;
    if (boardHasContent(before[path]) && !boardHasContent(text)) {
      const id = path.slice("boards/".length, -".html".length);
      problems.push(
        `board ${id}: its body is empty, but it had content; send every board's whole HTML, unchanged boards included (doc_get returns them), or remove the board from manifest.json to delete it`,
      );
    }
  }
  return problems;
}
