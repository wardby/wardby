import { describe, expect, it } from "vitest";
import { boardHasContent, emptiedBoardProblems } from "./emptied.js";

const board = (body: string) => `<!doctype html><html><head><style>h1{}</style></head><body>${body}</body></html>`;

describe("emptiedBoardProblems", () => {
  it("names a board whose body had content and is now empty, a comment or missing", () => {
    const before = { "boards/home.html": board("<h1>Hi</h1>"), "boards/menu.html": board("<p>Menu</p>") };
    expect(
      emptiedBoardProblems(before, {
        "boards/home.html": board("<!-- unchanged -->"),
        "boards/menu.html": "<!doctype html><html><head></head></html>",
      }),
    ).toEqual([expect.stringMatching(/^board home: its body is empty/), expect.stringMatching(/^board menu: /)]);
  });

  it("allows edits, new boards, and boards that were already empty", () => {
    const before = { "boards/home.html": board("<h1>Hi</h1>"), "boards/blank.html": board("") };
    expect(
      emptiedBoardProblems(before, {
        "boards/home.html": board("<h1>Hello</h1>"),
        "boards/blank.html": board(" "),
        "boards/new.html": board(""),
        "manifest.json": "{}",
      }),
    ).toEqual([]);
    expect(boardHasContent(board("text only"))).toBe(true);
  });

  it("reads whitespace and comments as empty, as an HTML parser does, and anything after them as content", () => {
    expect(boardHasContent(board(" \n<!-- a --> <!--b-->\t"))).toBe(false);
    // An unclosed comment runs to the end of the body.
    expect(boardHasContent(board("<!-- unchanged"))).toBe(false);
    expect(boardHasContent(board("<!-- a --><p>x</p>"))).toBe(true);
    expect(boardHasContent(board("<!-- a -->x<!-- b -->"))).toBe(true);
    expect(boardHasContent("<p>no body tag</p>")).toBe(false);
    // `<!-->` and `<!--->` are empty comments, closed at once.
    expect(boardHasContent(board("<!--><p>x</p>"))).toBe(true);
    expect(boardHasContent(board("<!---><p>x</p>"))).toBe(true);
    expect(boardHasContent(board("<!--> <!--->"))).toBe(false);
  });
});
