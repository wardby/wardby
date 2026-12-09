import { getSchema, resolveExtensions } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import { describe, expect, it } from "vitest";
import { documentExtensions } from "./extensions.js";
import { liveDocToMarkdown, seedLiveDoc } from "../../core/documents/live/markdown.js";
import { isLosslessRoundTrip } from "./roundtrip.js";

// What the page does: parse the source into the editor's schema, then getMarkdown().
const schema = getSchema(documentExtensions());
const markdown = new MarkdownManager({ extensions: resolveExtensions(documentExtensions()) });
const saved = (md: string) => markdown.serialize(schema.nodeFromJSON(markdown.parse(md)).toJSON());
const lossless = (md: string) => isLosslessRoundTrip(md, saved(md));

describe("isLosslessRoundTrip", () => {
  it("keeps a document of headings, lists, quotes, tables, code, links and escapes", () => {
    const md = [
      "# Plan",
      "",
      "Some **bold**, _it_, ~~gone~~, `code`, [a link](https://x.test) and snake\\_case.",
      "",
      "- one\n  - nested\n- two",
      "",
      "1. first\n2. second",
      "",
      "> quoted",
      "",
      "| a | b |\n|---|---|\n| c | d |",
      "",
      "---",
      "",
      "```html\n<div>![img](x.png)</div>\n- [ ] not a task\n```",
      "",
      "Tom &amp; Jerry, 3 &lt; 4, x < y, see <https://x.test>, line\\\nbreak.",
    ].join("\n");
    expect(lossless(md)).toBe(true);
  });

  it("refuses images", () => {
    expect(lossless("An ![alt text](x.png) image")).toBe(false);
    expect(lossless("A reference ![alt][logo]\n\n[logo]: x.png")).toBe(false);
  });

  it("keeps bulleted task lists: nested, [X], loose, in quotes, mixed with plain items", () => {
    expect(lossless("- [ ] todo\n- [x] done")).toBe(true);
    expect(lossless("* [X] upper-case x\n+ [ ] plus bullet")).toBe(true);
    expect(lossless("- [ ] parent\n  - [x] child\n  - [ ] child two\n- [ ] next")).toBe(true);
    expect(lossless("- [ ] parent\n  - plain child\n\n  More about it.")).toBe(true);
    expect(lossless("- plain\n  - [x] task under a plain item")).toBe(true);
    expect(lossless("1. step\n   - [ ] task under a numbered item")).toBe(true);
    expect(lossless("> - [ ] quoted\n> - [x] done")).toBe(true);
    expect(lossless("- plain\n- [ ] task after plain")).toBe(true);
    expect(lossless("- [ ] with **bold**, `code` and [a link](https://x.test)")).toBe(true);
    // What the editor writes for an empty item: the marker and a space.
    expect(lossless("- [ ] \n- [x] done")).toBe(true);
  });

  it("writes task lists back as they were read, ticks included", () => {
    const md = "Intro\n\n- [ ] todo\n- [x] done\n  - [ ] nested\n\nOutro";
    expect(saved(md)).toBe(md);
    expect(saved("- [X] upper")).toBe("- [x] upper");
    expect(saved("> - [ ] quoted\n> - [x] done")).toBe("> - [ ] quoted\n> - [x] done");
  });

  it("refuses numbered task lists and a bare marker with nothing after it", () => {
    // Tiptap's task list is bulleted: a numbered one would be written back as escaped text.
    expect(lossless("1. [ ] first\n2. [x] second")).toBe(false);
    expect(lossless("> 1. [X] done in a quote")).toBe(false);
    // "- [ ]" with no space after: Tiptap's tokenizer reads across the line break into the next item.
    expect(lossless("- [ ]\n- [x] done")).toBe(false);
  });

  it("keeps a task list in a document that starts with frontmatter", () => {
    const md = "---\nstatus: draft\n---\n\n# Plan\n\n- [ ] todo\n- [x] done";
    expect(lossless(md)).toBe(true);
    expect(saved(md)).toContain("- [ ] todo\n- [x] done");
    expect(saved(md)).toMatch(/^---\nstatus: draft\n---/);
  });

  it("refuses output that loses a tick, though its plain text is the same", () => {
    expect(isLosslessRoundTrip("- [x] done\n- [ ] todo", "- [ ] done\n- [ ] todo")).toBe(false);
    expect(isLosslessRoundTrip("- [x] done", "- done")).toBe(false);
    expect(isLosslessRoundTrip("- [X] done", "- [x] done")).toBe(true);
  });

  it("lets a document with a task list go live (the live server's own check)", () => {
    const md = "- [ ] todo\n- [x] done\n  - [ ] nested\n";
    expect(isLosslessRoundTrip(md, liveDocToMarkdown(seedLiveDoc(md)))).toBe(true);
    expect(liveDocToMarkdown(seedLiveDoc(md)).trim()).toBe(md.trim());
  });

  it("refuses raw HTML tags and comments", () => {
    expect(lossless("Text with <span>inline</span> html")).toBe(false);
    expect(lossless("Before\n\n<div>block</div>\n\nAfter")).toBe(false);
    expect(lossless("<u>underlined</u>")).toBe(false);
    expect(lossless("a<br/>b")).toBe(false);
    expect(lossless("<!-- hidden -->\nText")).toBe(false);
  });

  it("refuses named entities the editor would rewrite", () => {
    expect(lossless("&copy; 2026 and&nbsp;more")).toBe(false);
  });

  it("keeps the editor's own empty paragraph (a line that is only &nbsp;)", () => {
    expect(lossless("## Review flow\n\n&nbsp;\n\nText after")).toBe(true);
    expect(lossless("Before\n\n&nbsp;\n\n&nbsp;\n\n```ts\nconst a = 1;\n```\n")).toBe(true);
    // What the editor itself writes for two empty paragraphs typed after a heading.
    const typed = saved("## Review flow\n\nText after").replace("\n\nText", "\n\n&nbsp;\n\n&nbsp;\n\nText");
    expect(lossless(typed)).toBe(true);
    // Inside a line it is still an entity the editor would rewrite.
    expect(lossless("a &nbsp; b")).toBe(false);
  });

  it("lets a document with empty paragraphs go live (the live server's own check)", () => {
    const md = "## Review flow\n\n&nbsp;\n\n&nbsp;\n\nText after\n";
    expect(isLosslessRoundTrip(md, liveDocToMarkdown(seedLiveDoc(md)))).toBe(true);
  });

  it("refuses documents whose text changes when written back", () => {
    // Tiptap writes these escapes back unescaped, turning text into a heading and a list.
    expect(lossless("\\# not a heading")).toBe(false);
    expect(lossless("\\- not a list")).toBe(false);
    // The same check, given the editor's output directly.
    expect(isLosslessRoundTrip("Hello world", "Hello")).toBe(false);
  });

  it("ignores image, task and HTML syntax inside code", () => {
    expect(lossless("Use `![x](y)` and `<b>` and ``- [ ]``")).toBe(true);
    expect(lossless("~~~\n<img src=x>\n- [x] y\n~~~")).toBe(true);
  });
});
