import { describe, expect, it } from "vitest";
import {
  boundedOutline,
  findSection,
  markdownOutline,
  MAX_OUTLINE_ENTRIES,
  MAX_OUTLINE_HEADING_CHARS,
  SectionError,
} from "./outline.js";

const doc = [
  "# Plan", // 1
  "", // 2
  "intro", // 3
  "## Goals", // 4
  "- one", // 5
  "### Detail ###", // 6
  "text", // 7
  "## Risks", // 8
  "```md", // 9
  "# not a heading", // 10
  "```", // 11
  "~~~~", // 12
  "## also not", // 13
  "~~~", // 14
  "~~~~", // 15
  "#hashtag is text", // 16
  "    # indented code", // 17
  "## goals", // 18
  "end", // 19
].join("\n");

describe("markdownOutline", () => {
  it("lists ATX headings with levels and 1-based line ranges, skipping fenced code", () => {
    expect(markdownOutline(`${doc}\n`)).toEqual([
      { level: 1, heading: "Plan", line: 1, endLine: 19 },
      { level: 2, heading: "Goals", line: 4, endLine: 7 },
      { level: 3, heading: "Detail", line: 6, endLine: 7 },
      { level: 2, heading: "Risks", line: 8, endLine: 17 },
      { level: 2, heading: "goals", line: 18, endLine: 19 },
    ]);
  });

  it("is empty without headings, and ends a heading at the last line", () => {
    expect(markdownOutline("just text\nmore")).toEqual([]);
    expect(markdownOutline("a\n# Last")).toEqual([{ level: 1, heading: "Last", line: 2, endLine: 2 }]);
    expect(markdownOutline("####### seven\n#\tTab")).toEqual([{ level: 1, heading: "Tab", line: 2, endLine: 2 }]);
  });

  it("ends each section where the rescanning rule would, on random heading levels", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let n = 0; n < 200; n++) {
      const lines = Array.from({ length: 1 + Math.floor(rand() * 40) }, (_, i) =>
        rand() < 0.5 ? `${"#".repeat(1 + Math.floor(rand() * 6))} h${i}` : `text ${i}`,
      );
      const out = markdownOutline(lines.join("\n"));
      out.forEach((h, i) => {
        const next = out.slice(i + 1).find((x) => x.level <= h.level);
        expect(h.endLine).toBe(next ? next.line - 1 : lines.length);
      });
    }
  });

  it("stays linear in the heading count: a 1 MiB document of bare # lines", () => {
    const md = "#\n".repeat(512 * 1024);
    const start = performance.now();
    const out = markdownOutline(md);
    expect(performance.now() - start).toBeLessThan(5_000);
    expect(out).toHaveLength(512 * 1024);
    expect(out[0]).toEqual({ level: 1, heading: "", line: 1, endLine: 1 });
    expect(out.at(-1)).toEqual({ level: 1, heading: "", line: 512 * 1024, endLine: 512 * 1024 });
  });
});

describe("findSection", () => {
  it("returns a section's Markdown and range by heading text, case-insensitive, # optional", () => {
    expect(findSection(doc, "risks")).toEqual({
      line: 8,
      endLine: 17,
      markdown: doc.split("\n").slice(7, 17).join("\n"),
    });
    expect(findSection(doc, "  ### detail ")).toMatchObject({ line: 6, endLine: 7, markdown: "### Detail ###\ntext" });
  });

  it("finds a heading that itself starts with #: only a # run followed by a space is the marker", () => {
    const tagged = "# Top\n\n## #tag\n\nx\n\n## tag\n\ny";
    expect(findSection(tagged, "#tag")).toMatchObject({ line: 3, endLine: 6 });
    expect(findSection(tagged, "## #tag")).toMatchObject({ line: 3, endLine: 6 });
    expect(findSection(tagged, "## tag")).toMatchObject({ line: 7, endLine: 9 });
    expect(findSection(tagged, "tag")).toMatchObject({ line: 7, endLine: 9 });
  });

  it("refuses no match and several matches, giving only the matching lines", () => {
    expect(() => findSection(doc, "nope")).toThrow(SectionError);
    expect(() => findSection(doc, "not a heading")).toThrow("document_section_not_found");
    try {
      findSection(doc, "Goals");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(SectionError);
      expect((err as SectionError).message).toBe("document_section_ambiguous");
      expect((err as SectionError).lines).toEqual([4, 18]);
    }
  });
});

describe("boundedOutline", () => {
  it("keeps at most MAX_OUTLINE_ENTRIES headings and cuts long ones, without splitting a surrogate pair", () => {
    const many = Array.from({ length: MAX_OUTLINE_ENTRIES + 50 }, (_, i) => `## h${i}`).join("\n");
    const cut = boundedOutline(markdownOutline(many));
    expect(cut.outline).toHaveLength(MAX_OUTLINE_ENTRIES);
    expect(cut.truncated).toBe(true);
    const few = boundedOutline(markdownOutline("# a\n# b"));
    expect(few).toEqual({ outline: markdownOutline("# a\n# b"), truncated: false });
    const long = `${"x".repeat(MAX_OUTLINE_HEADING_CHARS - 1)}😀tail`;
    const [entry] = boundedOutline(markdownOutline(`# ${long}`)).outline;
    expect(entry.heading).toBe(`${"x".repeat(MAX_OUTLINE_HEADING_CHARS - 1)}…`);
  });
});
