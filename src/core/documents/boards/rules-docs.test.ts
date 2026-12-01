import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOARD_FORMAT_RULES, BOARD_PICTURE_NOTE, SEARCH_TEXT_NOTE, STYLE_BLOCKS_NOTE } from "./rules.js";

describe("board format docs", () => {
  it("help/design-boards-format.md states every rule as the code does", () => {
    const help = readFileSync(new URL("../../../../help/design-boards-format.md", import.meta.url), "utf8");
    for (const rule of BOARD_FORMAT_RULES) expect(help).toContain(rule);
  });

  it("help/design-boards-format.md explains the two style blocks as the tool descriptions do", () => {
    const help = readFileSync(new URL("../../../../help/design-boards-format.md", import.meta.url), "utf8");
    expect(help).toContain(STYLE_BLOCKS_NOTE);
  });

  it("help/design-boards-format.md carries the picture and search notes the tool descriptions use", () => {
    const help = readFileSync(new URL("../../../../help/design-boards-format.md", import.meta.url), "utf8");
    expect(help).toContain(BOARD_PICTURE_NOTE);
    expect(help).toContain(SEARCH_TEXT_NOTE);
  });
});
