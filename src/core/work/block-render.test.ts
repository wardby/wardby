import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { AdfNode } from "../../providers/issue-tracker/adf.js";
import { redactExactSecretValues } from "../secret-spans.js";
import {
  BLOCK_HEADING,
  blockAdf,
  blockHash,
  blockMarkdown,
  GITHUB_END,
  GITHUB_START,
  replaceAdfTail,
  replaceGithubSection,
  stripLine,
  type BlockModel,
} from "./block-render.js";

const INDEX = "https://wardby.example.com/work/issues/PROJ-1";

const model = (over: Partial<BlockModel> = {}): BlockModel => ({
  strip: "✓ Concepts · ● Plan · ○ Build",
  sets: [
    { title: "Checkout concepts", summary: "Approved · chose B", url: "https://wardby.example.com/d/set-1" },
    { title: "Checkout plan", summary: "In review 1 of 2", url: "https://wardby.example.com/d/set-2" },
  ],
  children: [
    { key: "PROJ-7", title: "Card form", coarse: "pr_open", url: "https://your-site.atlassian.net/browse/PROJ-7" },
  ],
  indexUrl: INDEX,
  ...over,
});

const section = (block: string) => `---\n${GITHUB_START}\n${block}\n${GITHUB_END}`;

describe("stripLine", () => {
  it("maps marks to ✓ ● ◐ ○ joined by ' · ', keeping an unreadable stage's mark only", () => {
    expect(
      stripLine([
        { label: "Concepts", mark: "done" },
        { label: "Plan", mark: "progress" },
        { label: null, mark: "partial" },
        { label: "Children", mark: "todo" },
      ]),
    ).toBe("✓ Concepts · ● Plan · ◐ · ○ Children");
  });
});

describe("blockMarkdown", () => {
  it("renders the heading, strip, sets, children with coarse labels, the index link and the GitHub footer", () => {
    expect(blockMarkdown(model(), "github")).toBe(
      [
        `### ${BLOCK_HEADING}`,
        "",
        "✓ Concepts · ● Plan · ○ Build",
        "",
        "- [Checkout concepts](https://wardby.example.com/d/set-1) — Approved · chose B",
        "- [Checkout plan](https://wardby.example.com/d/set-2) — In review 1 of 2",
        "",
        "**Child tickets**",
        "",
        "- [PROJ-7 Card form](https://your-site.atlassian.net/browse/PROJ-7) — PR open",
        "",
        `[Open in Wardby](${INDEX})`,
        "",
        "_Kept up to date by Wardby. Delete this block to stop it._",
      ].join("\n"),
    );
  });

  it("uses the Jira footer for Jira", () => {
    expect(blockMarkdown(model(), "jira")).toContain("_Kept up to date by Wardby. Delete this section to stop it._");
    expect(blockMarkdown(model(), "jira")).not.toContain("Delete this block");
  });

  it("shows the parent and says so when there is nothing yet", () => {
    const md = blockMarkdown(
      model({ sets: [], children: [], strip: "", parent: { key: "PROJ-1", title: "Epic" } }),
      "github",
    );
    expect(md).toContain("Part of PROJ-1 Epic");
    expect(md).toContain("No documents yet.");
  });

  it("neutralises link syntax, headings, markers and mentions in titles (GitHub)", () => {
    const md = blockMarkdown(
      model({
        strip: "# not a heading",
        sets: [
          {
            title: `[click](https://evil.example) ${GITHUB_END} <!-- wardby:x --> --> @wardby\n# Heading`,
            summary: "Draft",
            url: "https://wardby.example.com/d/s",
          },
        ],
        children: [],
      }),
      "github",
    );
    expect(md).not.toContain("](https://evil.example)");
    expect(md).not.toContain("<!--");
    expect(md).not.toContain("-->");
    expect(md).not.toContain(GITHUB_END);
    expect(md).not.toMatch(/@wardby/);
    expect(md).not.toMatch(/^#\s/m);
    expect(md.split("\n").filter((l) => l.startsWith("#"))).toEqual([`### ${BLOCK_HEADING}`]);
  });

  it("a forged end marker in a title does not end the section early", () => {
    const block = blockMarkdown(
      model({ sets: [{ title: `x ${GITHUB_END} y`, summary: "Draft", url: "https://wardby.example.com/d/s" }] }),
      "github",
    );
    const first = replaceGithubSection("Body", block, false);
    if (!("body" in first)) throw new Error("expected a body");
    const next = blockMarkdown(model(), "github");
    const second = replaceGithubSection(first.body, next, true);
    expect(second).toEqual({ body: `Body\n\n${section(next)}` });
  });

  it("neutralises link syntax in titles for Jira's Markdown", () => {
    const md = blockMarkdown(
      model({
        sets: [{ title: "[click](https://evil.example)", summary: "Draft", url: "https://wardby.example.com/d/s" }],
      }),
      "jira",
    );
    expect(md).not.toContain("](https://evil.example)");
  });

  it("links only http(s) urls without whitespace or brackets", () => {
    const md = blockMarkdown(
      model({
        sets: [
          { title: "A", summary: "Draft", url: "javascript:alert(1)" },
          { title: "B", summary: "Draft", url: "https://x.example/a) [y](https://evil" },
          { title: "C", summary: "Draft", url: "http://x.example/c" },
        ],
        children: [],
      }),
      "github",
    );
    expect(md).toContain("- A — Draft");
    expect(md).toContain("- B — Draft");
    expect(md).toContain("- [C](http://x.example/c) — Draft");
    expect(md).not.toContain("javascript:");
  });

  it("with the writer's redaction, fake secret values in titles never reach the block", () => {
    const secrets = ["sk-fake_SECRET.value-123", "pa$$w0rd@db.example"];
    const redact = (t: string) => redactExactSecretValues(t, secrets);
    const m = model({
      strip: `✓ ${secrets[0]}`,
      sets: [
        { title: `Plan ${secrets[0]}`, summary: `In review ${secrets[1]}`, url: "https://wardby.example.com/d/s" },
      ],
      children: [
        { key: "PROJ-2", title: secrets[1], coarse: "story", url: "https://your-site.atlassian.net/browse/PROJ-2" },
      ],
      parent: { key: "PROJ-1", title: secrets[0] },
    });
    for (const provider of ["github", "jira"] as const) {
      const md = redact(blockMarkdown(m, provider, { redact }));
      for (const s of secrets) expect(md).not.toContain(s);
      const adf = JSON.stringify(blockAdf(m, { redact }));
      for (const s of secrets) expect(adf).not.toContain(s);
    }
    // Escaping changes bytes, so redacting only the rendered Markdown would miss a value with punctuation in it:
    // the escaped value still reads as the secret once GitHub renders it. Hence the redact option.
    expect(redact(blockMarkdown(m, "github")).replace(/\\/g, "")).toContain(secrets[0]);
  });
});

describe("blockMarkdown list lines with urls that are not linked", () => {
  const probe = model({
    strip: "",
    sets: [
      { title: "# Big", summary: "- nested", url: "javascript:x" },
      { title: "1. one", summary: "s", url: "javascript:x" },
      { title: "2) two", summary: "s", url: "" },
      { title: "> quote", summary: "s", url: "" },
      { title: "+ plus", summary: "s", url: "" },
      { title: "* star", summary: "s", url: "" },
    ],
    children: [{ key: "#7", title: "x", coarse: "story", url: "javascript:x" }],
  });

  it.each(["github", "jira"] as const)("never lets a title start a heading, list or quote (%s)", (provider) => {
    const lines = blockMarkdown(probe, provider)
      .split("\n")
      .filter((l) => l.startsWith("- "))
      .map((l) => l.slice(2));
    expect(lines).toHaveLength(7);
    for (const content of lines) expect(content).not.toMatch(/^(?:[#>+\-*]|\d+[.)])/);
  });

  it("GitHub escapes the leading syntax so it reads as written", () => {
    const md = blockMarkdown(probe, "github");
    expect(md).toContain("- \\# Big — - nested");
    expect(md).toContain("- 1\\. one — s");
    expect(md).toContain("- 2\\) two — s");
    expect(md).toContain("- \\#7 x — story");
  });

  it("ADF keeps the same titles as plain text with no link", () => {
    const json = JSON.stringify(blockAdf(probe));
    expect(json).toContain('"text":"# Big"');
    expect(json).toContain('"text":"1. one"');
    expect(json).not.toContain("javascript:");
  });
});

describe("blockHash", () => {
  it("is the sha256 hex of the rendered Markdown and changes with the model", () => {
    const m = model();
    expect(blockHash(m)).toBe(createHash("sha256").update(blockMarkdown(m, "github")).digest("hex"));
    expect(blockHash(model({ strip: "○ Concepts" }))).not.toBe(blockHash(m));
  });

  it("hashes what is written: the redacted Markdown", () => {
    const secret = "sk-fake_SECRET.value-123";
    const redact = (t: string) => redactExactSecretValues(t, [secret]);
    const m = model({ sets: [{ title: `Plan ${secret}`, summary: "Draft", url: "https://wardby.example.com/d/s" }] });
    const written = redact(blockMarkdown(m, "github", { redact }));
    expect(blockHash(m, { redact })).toBe(createHash("sha256").update(written).digest("hex"));
    expect(blockHash(m, { redact })).not.toBe(blockHash(m));
  });
});

describe("replaceGithubSection", () => {
  const block = blockMarkdown(model(), "github");
  const next = blockMarkdown(model({ strip: "✓ Concepts · ✓ Plan · ● Build" }), "github");

  it.each([
    ["empty", "", section(block)],
    ["without a trailing newline", "Steps", `Steps\n\n${section(block)}`],
    ["whose last line ends in spaces", "Steps   ", `Steps   \n\n${section(block)}`],
    ["whose last line ends in a NBSP, then blank lines", "Steps\u00a0\r\n  \n", `Steps\u00a0\n\n${section(block)}`],
    ["of only blank lines", "  \n\n ", section(block)],
    ["with trailing blank lines", "Steps\n\n\n", `Steps\n\n${section(block)}`],
    ["containing ---", "Intro\n\n---\n\nMore", `Intro\n\n---\n\nMore\n\n${section(block)}`],
    [
      "containing another comment",
      "<!-- a person's note -->\nText",
      `<!-- a person's note -->\nText\n\n${section(block)}`,
    ],
  ])("appends the section to a body %s", (_label, body, expected) => {
    expect(replaceGithubSection(body, block, false)).toEqual({ body: expected });
  });

  it.each([
    ["plain", "Intro\r\nwith CRLF  ", "\r\nAfter text\r\n"],
    ["with --- and comments around", "<!-- x -->\n---\n", "\n\n---\n<!-- y -->"],
    ["empty around", "", ""],
  ])("replaces only between the markers, keeping text outside byte for byte (%s)", (_label, before, after) => {
    const body = `${before}${GITHUB_START}\n${block}\n${GITHUB_END}${after}`;
    expect(replaceGithubSection(body, next, true)).toEqual({
      body: `${before}${GITHUB_START}\n${next}\n${GITHUB_END}${after}`,
    });
  });

  it("round trips: append, then replace, then unchanged", () => {
    const first = replaceGithubSection("Story text\n", block, false);
    if (!("body" in first)) throw new Error("expected a body");
    const second = replaceGithubSection(first.body, next, true);
    if (!("body" in second)) throw new Error("expected a body");
    expect(second.body).toBe(`Story text\n\n${section(next)}`);
    expect(replaceGithubSection(second.body, next, true)).toEqual({ unchanged: true });
  });

  it("matches markers inside a person's code fence too (documented behaviour)", () => {
    const body = `Example:\n\n\`\`\`\n${GITHUB_START}\nquoted\n${GITHUB_END}\n\`\`\``;
    expect(replaceGithubSection(body, next, true)).toEqual({
      body: `Example:\n\n\`\`\`\n${GITHUB_START}\n${next}\n${GITHUB_END}\n\`\`\``,
    });
  });

  it("reports removal when wardby wrote before and the markers are gone", () => {
    expect(replaceGithubSection("A person deleted it\n\n---\n", block, true)).toEqual({ removed: true });
  });

  it.each([
    ["only the start", `x\n${GITHUB_START}\nold`],
    ["only the end", `x\nold\n${GITHUB_END}`],
    ["two starts", `${GITHUB_START}\n${GITHUB_START}\nold\n${GITHUB_END}`],
    ["the markers twice", `${GITHUB_START}\na\n${GITHUB_END}\n${GITHUB_START}\nb\n${GITHUB_END}`],
    ["the end before the start", `${GITHUB_END}\nold\n${GITHUB_START}`],
  ])("refuses malformed markers: %s", (_label, body) => {
    expect(replaceGithubSection(body, next, true)).toEqual({ refused: true });
    expect(replaceGithubSection(body, next, false)).toEqual({ refused: true });
  });

  it("refuses a block that carries a marker itself", () => {
    expect(replaceGithubSection("x", `a\n${GITHUB_END}\nb`, false)).toEqual({ refused: true });
  });

  it("trims trailing blank lines in linear time (65k newlines, then text)", () => {
    const body = `${"\n".repeat(65_001)}x`;
    const started = performance.now();
    const out = replaceGithubSection(body, block, false);
    expect(performance.now() - started).toBeLessThan(100);
    expect(out).toEqual({ body: `${body}\n\n${section(block)}` });
  });

  it("trims a long run of trailing blank lines in linear time", () => {
    const body = `Steps \t${"\r\n \t".repeat(65_000)}`;
    const started = performance.now();
    const out = replaceGithubSection(body, block, false);
    expect(performance.now() - started).toBeLessThan(100);
    expect(out).toEqual({ body: `Steps \t\n\n${section(block)}` });
  });

  it.each([
    ["a lone CR before the blank lines", "a\r\r\n\n", "a\r"],
    ["CRLF blank lines with tabs", "a\t\r\n\t\r\n", "a\t"],
    ["no newline at all", "  a  ", "  a  "],
  ])("keeps the last non-blank line byte for byte: %s", (_label, body, kept) => {
    expect(replaceGithubSection(body, block, false)).toEqual({ body: `${kept}\n\n${section(block)}` });
  });
});

describe("blockAdf", () => {
  it("is a rule, a level 3 heading, a paragraph per line with link marks, and the Jira footer", () => {
    const nodes = blockAdf(model());
    expect(nodes[0]).toEqual({ type: "rule" });
    expect(nodes[1]).toEqual({
      type: "heading",
      attrs: { level: 3 },
      content: [{ type: "text", text: BLOCK_HEADING }],
    });
    expect(nodes.slice(2).every((n) => n.type === "paragraph")).toBe(true);
    expect(nodes[3]).toEqual({
      type: "paragraph",
      content: [
        {
          type: "text",
          text: "Checkout concepts",
          marks: [{ type: "link", attrs: { href: "https://wardby.example.com/d/set-1" } }],
        },
        { type: "text", text: " — Approved · chose B" },
      ],
    });
    const json = JSON.stringify(nodes);
    expect(json).toContain(`"href":"${INDEX}"`);
    expect(json).toContain("Kept up to date by Wardby. Delete this section to stop it.");
    expect(json).toContain("PR open");
    // Every text node is non-empty (Jira rejects empty text nodes).
    const texts: AdfNode[] = [];
    const walk = (n: AdfNode) => {
      if (n.type === "text") texts.push(n);
      n.content?.forEach(walk);
    };
    nodes.forEach(walk);
    expect(texts.every((t) => (t.text ?? "").length > 0)).toBe(true);
  });

  it("writes a title as text, never as a link, and links only http(s) urls", () => {
    const nodes = blockAdf(
      model({
        sets: [{ title: "[x](https://evil.example)", summary: "Draft", url: "javascript:alert(1)" }],
        children: [],
      }),
    );
    const json = JSON.stringify(nodes);
    expect(json).not.toContain("javascript:");
    expect(json).not.toContain('"href":"https://evil.example"');
  });

  it("links the same urls as the Markdown does (no whitespace, brackets or quotes)", () => {
    const bad = "https://x.example/a) [y](https://evil";
    const nodes = blockAdf(model({ sets: [{ title: "B", summary: "Draft", url: bad }], children: [] }));
    expect(JSON.stringify(nodes)).not.toContain(JSON.stringify(bad));
  });
});

describe("replaceAdfTail", () => {
  const p = (text: string): AdfNode => ({ type: "paragraph", content: [{ type: "text", text }] });
  const doc = (...content: AdfNode[]): AdfNode => ({ type: "doc", version: 1, content });
  const ours = blockAdf(model());
  const next = blockAdf(model({ strip: "✓ Concepts · ✓ Plan · ● Build" }));

  it("appends to an empty or missing description", () => {
    expect(replaceAdfTail(null, ours, INDEX, false)).toEqual({ doc: doc(...ours) });
    expect(replaceAdfTail(doc(), ours, INDEX, false)).toEqual({ doc: doc(...ours) });
  });

  it("appends after a description with no rule", () => {
    expect(replaceAdfTail(doc(p("Story")), ours, INDEX, false)).toEqual({ doc: doc(p("Story"), ...ours) });
  });

  it("keeps a person's own rule and replaces only wardby's tail", () => {
    const theirs = doc(p("Story"), { type: "rule" }, p("Notes"), ...ours);
    expect(replaceAdfTail(theirs, next, INDEX, true)).toEqual({
      doc: doc(p("Story"), { type: "rule" }, p("Notes"), ...next),
    });
  });

  it("does not treat a person's rule and heading without the index link as the tail", () => {
    const theirs = doc(
      p("Story"),
      { type: "rule" },
      { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: BLOCK_HEADING }] },
    );
    expect(replaceAdfTail(theirs, ours, INDEX, false)).toEqual({ doc: doc(...(theirs.content ?? []), ...ours) });
    expect(replaceAdfTail(theirs, ours, INDEX, true)).toEqual({ removed: true });
  });

  it("reports removal when wardby wrote before and the tail is gone", () => {
    expect(replaceAdfTail(doc(p("Story"), { type: "rule" }, p("Notes")), ours, INDEX, true)).toEqual({ removed: true });
    expect(replaceAdfTail(null, ours, INDEX, true)).toEqual({ removed: true });
  });

  it("is unchanged when the tail is already current, ignoring Jira's localId attributes", () => {
    const stored = JSON.parse(JSON.stringify(ours)) as AdfNode[];
    stored[1].attrs = { ...stored[1].attrs, localId: "abc" };
    expect(replaceAdfTail(doc(p("Story"), ...stored), ours, INDEX, true)).toEqual({ unchanged: true });
  });

  it("round trips: append, replace, unchanged", () => {
    const first = replaceAdfTail(doc(p("Story")), ours, INDEX, false);
    if (!("doc" in first)) throw new Error("expected a doc");
    const second = replaceAdfTail(first.doc, next, INDEX, true);
    if (!("doc" in second)) throw new Error("expected a doc");
    expect(second.doc).toEqual(doc(p("Story"), ...next));
    expect(replaceAdfTail(second.doc, next, INDEX, true)).toEqual({ unchanged: true });
  });
});

describe("status pages and pins in the block (#721)", () => {
  const extras = model({
    status: [{ title: "Loop status", url: "https://wardby.example.com/d/st", updatedAt: "2026-12-04T10:30:15.000Z" }],
    pinned: [
      {
        title: "Decision",
        url: "https://wardby.example.com/d/dc",
        state: "Closed · Accepted",
        label: "Approved",
        note: "see **this** @ops tok-9137",
      },
    ],
  });

  it("lists status pages first as links with their update time, then pins, then the sets", () => {
    const md = blockMarkdown(extras, "github");
    expect(md).toContain(
      "**Status**\n\n- [Loop status](https://wardby.example.com/d/st) — updated 2026-12-04 10:30 UTC",
    );
    expect(md).toContain(
      "**Pinned**\n\n- [Decision](https://wardby.example.com/d/dc) — Closed · Accepted · Approved: ",
    );
    expect(md.indexOf("**Status**")).toBeLessThan(md.indexOf("**Pinned**"));
    expect(md.indexOf("**Pinned**")).toBeLessThan(md.indexOf("Checkout concepts"));
    // The note is text: no mention notifies anyone.
    expect(md).not.toMatch(/@(?!\u200B)/);
    const adf = JSON.stringify(blockAdf(extras));
    expect(adf.indexOf("Loop status")).toBeLessThan(adf.indexOf("Decision"));
    expect(adf.indexOf("Decision")).toBeLessThan(adf.indexOf("Checkout concepts"));
  });

  it("redacts a note and writes nothing when there are none", () => {
    const redact = (t: string) => redactExactSecretValues(t, ["tok-9137"]);
    expect(blockMarkdown(extras, "github", { redact })).not.toContain("tok-9137");
    expect(blockMarkdown(model(), "github")).toBe(blockMarkdown(model({ status: [], pinned: [] }), "github"));
  });
});
