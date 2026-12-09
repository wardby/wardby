import { describe, expect, it } from "vitest";
import { frontmatterMarkdown, splitFrontmatter, summarizeFrontmatter } from "./frontmatter.js";
import { liveDocToMarkdown, markdownToDoc, normalMarkdown, seedLiveDoc } from "./live/markdown.js";
import { markdownToPlainText } from "./plain-text.js";

const DOC = [
  "---",
  "title: Budget plan",
  "status: draft",
  "tags: [budget, q3]",
  "reviewers:",
  "  - Sam",
  "  - Ana",
  "# a YAML comment",
  "updated: 2026-12-08",
  "---",
  "",
  "# Budget plan",
  "",
  "Body text & more.",
  "",
].join("\n");

describe("splitFrontmatter", () => {
  it("reads a leading --- block and the rest of the document", () => {
    const fm = splitFrontmatter(DOC)!;
    expect(fm.yaml).toBe(DOC.split("\n").slice(1, 9).join("\n"));
    expect(fm.body).toBe("\n# Budget plan\n\nBody text & more.\n");
    expect(fm.raw + fm.body).toBe(DOC);
  });

  it("takes an empty block, Windows line breaks and a block that ends the file", () => {
    expect(splitFrontmatter("---\n---\n# T\n")?.yaml).toBe("");
    expect(splitFrontmatter("---\r\na: 1\r\n---\r\nText")?.yaml).toBe("a: 1");
    expect(splitFrontmatter("---\na: 1\n---")?.body).toBe("");
  });

  it("is not fooled by a document that opens with a horizontal rule, or by --- later on", () => {
    expect(splitFrontmatter("---\n\nA paragraph between rules\n\n---\n")).toBeNull();
    expect(splitFrontmatter("---\nJust a sentence\n---\n")).toBeNull();
    // A rule saved at the top, a "key: value"-looking paragraph and another rule: the blank line gives it away.
    expect(splitFrontmatter("---\n\nNote: draft\n\n---\n\nText\n")).toBeNull();
    expect(splitFrontmatter("---\n  indented: 1\n---\n")).toBeNull();
    expect(splitFrontmatter("# Title\n\n---\na: 1\n---\n")).toBeNull();
    expect(splitFrontmatter(" ---\na: 1\n---\n")).toBeNull();
    expect(splitFrontmatter("---\na: 1\n")).toBeNull();
  });

  it("reads Ruby-flavoured YAML: Jekyll fields, symbol keys and !ruby tags, kept as written", () => {
    const md = "---\n:title: Hello\n:tags: [a, b]\nobj: !ruby/object:Gem::Version\n  version: 1.0\n---\n\n# Hello";
    expect(splitFrontmatter(md)?.yaml).toBe(
      ":title: Hello\n:tags: [a, b]\nobj: !ruby/object:Gem::Version\n  version: 1.0",
    );
    expect(normalMarkdown(md)).toBe(md);
    expect(summarizeFrontmatter("layout: post\npermalink: /blog/:year/:title/")).toEqual({
      ok: true,
      entries: [
        { key: "layout", value: "post" },
        { key: "permalink", value: "/blog/:year/:title/" },
      ],
    });
  });

  it("writes the block back as it was", () => {
    expect(frontmatterMarkdown("a: 1\nb: [x]")).toBe("---\na: 1\nb: [x]\n---");
    expect(frontmatterMarkdown("")).toBe("---\n---");
  });
});

describe("summarizeFrontmatter", () => {
  it("lists top-level keys in order: scalars as text, lists of scalars as items, anything nested as …", () => {
    expect(summarizeFrontmatter("a: 1\nb: [x, y]\nc:\n  d: 2\ne: 2026-12-08\nf: true\ng:\nh: [x, {y: 1}]")).toEqual({
      ok: true,
      entries: [
        { key: "a", value: "1" },
        { key: "b", value: ["x", "y"] },
        { key: "c", value: "…" },
        { key: "e", value: "2026-12-08" },
        { key: "f", value: "true" },
        { key: "g", value: "" },
        { key: "h", value: "…" },
      ],
    });
  });

  it("is not ok for YAML that does not parse, or is not a mapping; empty is ok", () => {
    expect(summarizeFrontmatter("a: [unclosed").ok).toBe(false);
    expect(summarizeFrontmatter("- a\n- b").ok).toBe(false);
    expect(summarizeFrontmatter("just text").ok).toBe(false);
    expect(summarizeFrontmatter("")).toEqual({ ok: true, entries: [] });
    expect(summarizeFrontmatter("# only a comment")).toEqual({ ok: true, entries: [] });
  });

  it("refuses an alias bomb", () => {
    const bomb = ["a: &a [x, x, x, x, x, x, x, x, x]"]
      .concat(
        Array.from(
          { length: 8 },
          (_, i) => `${"bcdefghi"[i]}: &${"bcdefghi"[i]} [${Array(9).fill(`*${"abcdefgh"[i]}`).join(", ")}]`,
        ),
      )
      .join("\n");
    expect(summarizeFrontmatter(bomb).ok).toBe(false);
  });
});

describe("the editor schema (server side)", () => {
  it("keeps frontmatter exactly as written, through the editor and the live document", () => {
    expect(normalMarkdown(DOC)).toBe(DOC.trim());
    expect(liveDocToMarkdown(seedLiveDoc(DOC)).trim()).toBe(DOC.trim());
    const first = markdownToDoc(DOC).firstChild!;
    expect(first.type.name).toBe("frontmatter");
    expect(first.attrs.yaml).toBe(splitFrontmatter(DOC)!.yaml);
    expect(first.textContent).toBe("");
  });

  it("leaves a document that opens with a horizontal rule as it was", () => {
    const md = "---\n\nA paragraph between rules\n\n---\n\nMore.";
    expect(markdownToDoc(md).firstChild!.type.name).toBe("horizontalRule");
    expect(normalMarkdown(md)).toBe(md);
  });
});

describe("comment anchoring text", () => {
  it("leaves frontmatter out, as the editor shows no text for it", () => {
    expect(markdownToPlainText(DOC)).toBe("Budget plan\nBody text & more.");
  });
});
