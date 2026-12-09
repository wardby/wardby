import { describe, expect, it } from "vitest";
import { explainError, type ParseDetail } from "./diagram-errors.js";

const text = (e: ReturnType<typeof explainError>) => e.parts.map((p) => (p.code ? `\`${p.text}\`` : p.text)).join("");

// Details as mermaid 12.4.1's parser reports them (mermaid.ts parseDetail over e.hash).
const detail = (d: Partial<ParseDetail>): ParseDetail => ({
  line: 1,
  column: 0,
  ended: false,
  found: "",
  expected: [],
  ...d,
});

describe("explainError", () => {
  it("names an arrow with no target on the real last line, not one past it", () => {
    const src = "flowchart LR\n  A[Write plan] --> B\n  g --";
    const raw = "Parse error on line 4:\n...\nExpecting 'STR', 'MD_STR', 'UNICODE_TEXT', 'EDGE_TEXT', got '1'";
    const e = explainError(
      src,
      raw,
      detail({ line: 3, ended: true, expected: ["'STR'", "'MD_STR'", "'UNICODE_TEXT'", "'EDGE_TEXT'"] }),
    );
    expect(e.line).toBe(3);
    expect(text(e)).toBe("Line 3: `g --` has an arrow with no target. Finish it, for example `g --> B`.");
  });

  it("clamps a line past the end and skips trailing blank lines", () => {
    const e = explainError(
      "flowchart LR\n  A --> B\n  g --\n\n",
      "",
      detail({ line: 5, ended: true, expected: ["'EDGE_TEXT'"] }),
    );
    expect(e.line).toBe(3);
  });

  it("names the shape that is never closed", () => {
    const e = explainError(
      "flowchart TD\n  X[[broken",
      "",
      detail({ line: 2, ended: true, expected: ["'SQE'", "'SUBROUTINEEND'", "'PE'", "'TEXT'"] }),
    );
    expect(text(e)).toBe("Line 2: `X[[broken` opens a shape with `[[` but never closes it. Add `]]` after the label.");
  });

  it("names a plain bracket that is never closed", () => {
    const e = explainError(
      "flowchart TD\n  A[Start --> B",
      "",
      detail({ line: 2, ended: true, expected: ["'SQE'", "'TEXT'"] }),
    );
    expect(text(e)).toContain("opens a shape with `[` but never closes it. Add `]`");
  });

  it("says what was found where something else was expected", () => {
    const e = explainError(
      "sequenceDiagram\n  Alice->>: hi",
      "",
      detail({ line: 2, found: ": hi", expected: ["'link'", "'+'", "'-'", "'()'", "'ACTOR'"] }),
    );
    expect(text(e)).toBe(
      "Line 2: `Alice->>: hi` has `: hi` where Mermaid did not expect it. It expected an arrow such as --> or a participant name.",
    );
  });

  it("explains a misspelt diagram type", () => {
    const e = explainError(
      "flowchrt LR\n A-->B",
      "No diagram type detected matching given configuration for text: flowchrt LR",
      undefined,
    );
    expect(e.line).toBe(1);
    expect(text(e)).toBe(
      "The first line must name the diagram type, for example `flowchart LR` or `sequenceDiagram`. `flowchrt` is not one.",
    );
  });

  it("falls back to mermaid's first line for anything else", () => {
    expect(text(explainError("pie\n x", "Something odd\nmore", undefined))).toBe("Something odd");
  });
});
