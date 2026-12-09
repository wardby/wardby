/**
 * Mermaid's parse errors in plain words. Mermaid reports its parser's token names ("Expecting 'STR', 'MD_STR',
 * 'UNICODE_TEXT', got '1'") and, when a diagram simply ends too soon, a line number one past the last line. This
 * names the real line, quotes it, and says what to type: a closing bracket, an arrow's target, text.
 */

/** What the diagram frame sends with a parse error (mermaid.ts parseDetail), checked here before use. */
export interface ParseDetail {
  /** 1-based line and column of the last token the parser read. */
  line: number;
  column: number;
  /** The input ended where the parser wanted more. */
  ended: boolean;
  /** The text it found instead ("" when the input ended). */
  found: string;
  /** Token names it wanted, quoted as the parser prints them ("'SQE'"). */
  expected: string[];
}

/** A message in parts, so source text can be shown as code (rendered with textContent, never as markup). */
export type Part = { text: string; code?: boolean };
export interface Explained {
  /** The 1-based source line to mark, when known. */
  line: number | null;
  parts: Part[];
}

export function asParseDetail(value: unknown): ParseDetail | undefined {
  const v = value as Partial<ParseDetail> | null | undefined;
  if (!v || typeof v.line !== "number" || !Number.isInteger(v.line) || v.line < 1) return undefined;
  return {
    line: v.line,
    column: typeof v.column === "number" ? v.column : 0,
    ended: v.ended === true,
    found: typeof v.found === "string" ? v.found.slice(0, 80) : "",
    expected: Array.isArray(v.expected)
      ? v.expected.filter((x): x is string => typeof x === "string").slice(0, 30)
      : [],
  };
}

/** Shape openers, longest first, and what closes each. */
const SHAPES: Array<[string, string]> = [
  ["[[", "]]"],
  ["[(", ")]"],
  ["((", "))"],
  ["([", "])"],
  ["{{", "}}"],
  ["[/", "/]"],
  ["[\\", "\\]"],
  ["[", "]"],
  ["(", ")"],
  ["{", "}"],
];
const CLOSERS = new Set([
  "SQE",
  "PE",
  "DOUBLECIRCLEEND",
  "STADIUMEND",
  "SUBROUTINEEND",
  "CYLINDEREND",
  "DIAMOND_STOP",
  "TAGEND",
  "TRAPEND",
  "INVTRAPEND",
]);
const TEXT = new Set(["STR", "MD_STR", "UNICODE_TEXT", "TEXT", "EDGE_TEXT", "NODE_STRING", "TXT", "ALPHA"]);
const ARROW = new Set(["LINK", "link", "ARROW", "ARROW_POINT", "ARROW_CROSS", "ARROW_CIRCLE", "ARROW_OPEN"]);
const LINE_END = new Set(["NEWLINE", "SEMI", "NL", "EOF"]);

/** The opener on this line that is never closed after it, if any ("X[[broken" → ["[[", "]]"]). */
function unclosedShape(line: string): [string, string] | null {
  for (let i = line.length - 1; i >= 0; i--) {
    for (const [open, close] of SHAPES) {
      if (line.startsWith(open, i) && !line.slice(i + open.length).includes(close)) {
        // A longer opener that ends here wins ("[[" over its second "[").
        const longer = SHAPES.find(
          ([o]) =>
            o.length > open.length &&
            i - (o.length - open.length) >= 0 &&
            line.startsWith(o, i - (o.length - open.length)),
        );
        return longer && !line.slice(i + open.length).includes(longer[1]) ? longer : [open, close];
      }
    }
  }
  return null;
}

/** The parser's wants, as things a writer types; unknown token names are left out. */
function wants(expected: string[]): string[] {
  const names = expected.map((e) => e.replace(/^'|'$/g, ""));
  const out: string[] = [];
  if (names.some((n) => ARROW.has(n))) out.push("an arrow such as -->");
  if (names.some((n) => n === "ACTOR")) out.push("a participant name");
  else if (names.some((n) => TEXT.has(n))) out.push("text");
  if (names.some((n) => LINE_END.has(n))) out.push("the end of the line");
  return out;
}

const list = (items: string[]) =>
  items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;

export function explainError(source: string, raw: string, detail: ParseDetail | undefined): Explained {
  const lines = source.split("\n");
  if (!detail) {
    const head = raw.split("\n")[0] ?? "";
    if (/^No diagram type detected/.test(head)) {
      const first = (lines.find((l) => l.trim()) ?? "").trim().split(/\s+/)[0] ?? "";
      return {
        line: 1,
        parts: [
          { text: "The first line must name the diagram type, for example " },
          { text: "flowchart LR", code: true },
          { text: " or " },
          { text: "sequenceDiagram", code: true },
          ...(first ? [{ text: ". " }, { text: first, code: true }, { text: " is not one." }] : [{ text: "." }]),
        ],
      };
    }
    return { line: null, parts: [{ text: head || "This diagram could not be drawn." }] };
  }
  // Ended too soon: the parser's line can be one past the end; point at the last line with words on it.
  let at = Math.min(detail.line, lines.length);
  while (at > 1 && !lines[at - 1].trim()) at--;
  const text = lines[at - 1].trim();
  const names = detail.expected.map((e) => e.replace(/^'|'$/g, ""));
  const where: Part[] = [{ text: `Line ${at}: ` }, { text: text || "(empty)", code: true }];

  const shape = names.some((n) => CLOSERS.has(n)) ? unclosedShape(text) : null;
  if (shape) {
    return {
      line: at,
      parts: [
        ...where,
        { text: " opens a shape with " },
        { text: shape[0], code: true },
        { text: " but never closes it. Add " },
        { text: shape[1], code: true },
        { text: " after the label." },
      ],
    };
  }
  const arrowEnds = /(--|-\.|==|~~)\s*$/.test(text) || /--\s+[^->]+$/.test(text);
  if (detail.ended && arrowEnds) {
    const from = text.split(/[\s\-=.~]/)[0] || "A";
    return {
      line: at,
      parts: [
        ...where,
        { text: " has an arrow with no target. Finish it, for example " },
        { text: `${from} --> B`, code: true },
        { text: "." },
      ],
    };
  }
  const wanted = list(wants(detail.expected));
  if (detail.ended) {
    return {
      line: at,
      parts: [...where, { text: wanted ? ` is unfinished. Mermaid expected ${wanted} after it.` : " is unfinished." }],
    };
  }
  const found = detail.found.trim();
  return {
    line: at,
    parts: [
      ...where,
      ...(found
        ? [{ text: " has " }, { text: found, code: true }, { text: " where Mermaid did not expect it" }]
        : [{ text: " could not be read" }]),
      { text: wanted ? `. It expected ${wanted}.` : "." },
    ],
  };
}
