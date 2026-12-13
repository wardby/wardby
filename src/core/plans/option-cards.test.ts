import { describe, expect, it } from "vitest";
import { optionExcerpt } from "./option-cards.js";

describe("optionExcerpt: the first paragraph of an option, as its compare card shows it", () => {
  it("skips the title, frontmatter, fences, tables, rules and images, and keeps the first prose paragraph", () => {
    const md = [
      "---",
      "status: draft",
      "---",
      "# Workspace switcher",
      "",
      "![sketch](a.png)",
      "",
      "---",
      "",
      "| a | b |",
      "| - | - |",
      "",
      "```ts",
      "code();",
      "```",
      "",
      "People sign in once and pick a team",
      "from a switcher.",
      "",
      "Second paragraph.",
    ].join("\n");
    expect(optionExcerpt(md)).toBe("People sign in once and pick a team from a switcher.");
  });

  it("reads links and emphasis as their text", () => {
    expect(optionExcerpt("See **the** [spec](/d/x) and `code` _here_.")).toBe("See the spec and code here.");
  });

  it("cuts a long paragraph at a word and marks the cut", () => {
    const out = optionExcerpt(`${"word ".repeat(80)}end`);
    expect(out?.endsWith("…")).toBe(true);
    expect(out?.length).toBeLessThanOrEqual(201);
    expect(out).not.toMatch(/ …$/);
  });

  it("is null for a document with no prose, and for none at all", () => {
    expect(optionExcerpt("# Title only\n")).toBeNull();
    expect(optionExcerpt(null)).toBeNull();
  });
});
