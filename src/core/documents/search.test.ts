import { describe, expect, it } from "vitest";
import { MAX_SEARCH_LIMIT, searchContent, SearchPathsError } from "./search.js";

const design = {
  format: "boards-v1" as const,
  files: {
    "manifest.json": '{"boards":[{"file":"boards/a.html"},{"file":"boards/b.html"}]}',
    "boards/b.html": "<style>\n  .hero{color:#4A1A7A;}\n</style>\n<h1>Welcome home</h1>",
    "boards/a.html": "<p style='color:#4a1a7a'>Plum #4A1A7A</p>\n<p>welcome</p>",
    "brand.md": "# Brand\n\nPrimary: #4A1A7A (plum).",
  },
};

describe("searchContent", () => {
  it("finds plain text in every file of a design, in path order, with exact text, line and context", () => {
    const out = searchContent(design, { query: "#4a1a7a" });
    // Case-insensitive by default: text is the text as it appears in the file, ready for an edit's find.
    expect(out.matches).toEqual([
      { path: "boards/a.html", line: 1, text: "#4a1a7a", context: "<p style='color:#4a1a7a'>Plum #4A1A7A</p>" },
      { path: "boards/a.html", line: 1, text: "#4A1A7A", context: "<p style='color:#4a1a7a'>Plum #4A1A7A</p>" },
      { path: "boards/b.html", line: 2, text: "#4A1A7A", context: "  .hero{color:#4A1A7A;}" },
      { path: "brand.md", line: 3, text: "#4A1A7A", context: "Primary: #4A1A7A (plum)." },
    ]);
    expect(out.counts).toEqual([
      { path: "boards/a.html", matches: 2 },
      { path: "boards/b.html", matches: 1 },
      { path: "brand.md", matches: 1 },
    ]);
    expect(out).toMatchObject({ total: 4, truncated: false });
  });

  it("matchCase matches only the exact case", () => {
    const out = searchContent(design, { query: "#4a1a7a", matchCase: true });
    expect(out.matches.map((m) => [m.path, m.text])).toEqual([["boards/a.html", "#4a1a7a"]]);
    expect(out.total).toBe(1);
    expect(searchContent(design, { query: "Welcome", matchCase: true }).total).toBe(1);
    expect(searchContent(design, { query: "Welcome" }).total).toBe(2);
  });

  it("takes the query as plain text, never a pattern", () => {
    const files = { "boards/a.html": "a.b axb (x) [y] $1 \\d" };
    const d = { format: "boards-v1" as const, files };
    expect(searchContent(d, { query: "a.b" }).total).toBe(1);
    expect(searchContent(d, { query: "(x)" }).matches[0].text).toBe("(x)");
    expect(searchContent(d, { query: "[y]" }).total).toBe(1);
    expect(searchContent(d, { query: "\\d" }).total).toBe(1);
    expect(searchContent(d, { query: "$1" }).total).toBe(1);
  });

  it("searches only the given paths, and refuses a path the design does not have", () => {
    const out = searchContent(design, { query: "#4A1A7A", paths: ["brand.md", "boards/b.html"] });
    expect(out.counts).toEqual([
      { path: "boards/b.html", matches: 1 },
      { path: "brand.md", matches: 1 },
    ]);
    expect(() => searchContent(design, { query: "x", paths: ["boards/zzz.html"] })).toThrow(SearchPathsError);
    const err = (() => {
      try {
        searchContent(design, { query: "x", paths: ["boards/zzz.html"] });
      } catch (e) {
        return e as SearchPathsError;
      }
    })();
    expect(err?.message).toBe("document_file_not_found");
  });

  it("refuses paths on a Markdown document with invalid_arguments", () => {
    const err = (() => {
      try {
        searchContent({ format: "markdown", markdown: "x" }, { query: "x", paths: ["a"] });
      } catch (e) {
        return e as SearchPathsError;
      }
    })();
    expect(err).toBeInstanceOf(SearchPathsError);
    expect(err?.message).toBe("invalid_arguments");
  });

  it("returns at most limit matches, with full counts and truncated", () => {
    const out = searchContent(design, { query: "#4A1A7A", limit: 2 });
    expect(out.matches).toHaveLength(2);
    expect(out).toMatchObject({ total: 4, truncated: true });
    expect(out.counts!.reduce((n, c) => n + c.matches, 0)).toBe(4);
    expect(MAX_SEARCH_LIMIT).toBe(200);
  });

  it("searches a Markdown document without paths", () => {
    const out = searchContent({ format: "markdown", markdown: "# Plan\n\nShip the plan.\nPlan B" }, { query: "plan" });
    expect(out.matches).toEqual([
      { line: 1, text: "Plan", context: "# Plan" },
      { line: 3, text: "plan", context: "Ship the plan." },
      { line: 4, text: "Plan", context: "Plan B" },
    ]);
    expect(out).toMatchObject({ total: 3, truncated: false });
    expect("counts" in out).toBe(false);
  });

  it("cuts context to about 80 characters each side, within the match's line", () => {
    const line = `${"a".repeat(100)}NEEDLE${"b".repeat(100)}`;
    const out = searchContent({ format: "markdown", markdown: `first\n${line}\nlast` }, { query: "needle" });
    expect(out.matches[0]).toEqual({
      line: 2,
      text: "NEEDLE",
      context: `${"a".repeat(80)}NEEDLE${"b".repeat(80)}`,
    });
    // Handles \r\n line ends: the \r is not part of the context.
    const crlf = searchContent({ format: "markdown", markdown: "one\r\ntwo x\r\nthree" }, { query: "x" });
    expect(crlf.matches[0]).toEqual({ line: 2, text: "x", context: "two x" });
  });

  it("counts matches that do not overlap, as an all: true edit replaces them", () => {
    const out = searchContent({ format: "markdown", markdown: "aaaa" }, { query: "aa" });
    expect(out.total).toBe(2);
  });
});
