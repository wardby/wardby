import { describe, expect, it } from "vitest";
import { locateAnchor, parseTextAnchor, textAnchorLabel } from "./anchors.js";
import { markdownFormat } from "./formats/markdown.js";
import { markdownToPlainText } from "./plain-text.js";

const text = "Warm, plain-spoken, a little poetic without trying hard. We write like we talk.";

describe("text anchors", () => {
  it("finds the quote using its context", () => {
    const a = parseTextAnchor({ type: "text", quote: "a little poetic", prefix: "plain-spoken, ", suffix: " without" });
    expect(locateAnchor(text, a)).toEqual({ start: 20, end: 35 });
  });

  it("prefers the occurrence whose context matches", () => {
    const t = "the menu. Read the menu now.";
    const a = parseTextAnchor({ type: "text", quote: "the menu", prefix: "Read ", suffix: " now" });
    expect(locateAnchor(t, a)).toEqual({ start: 15, end: 23 });
  });

  it("returns null when the quote is gone", () => {
    expect(
      locateAnchor("nothing here", parseTextAnchor({ type: "text", quote: "poetic", prefix: "", suffix: "" })),
    ).toBeNull();
  });

  it("rejects oversized or empty quotes", () => {
    expect(() => parseTextAnchor({ type: "text", quote: "", prefix: "", suffix: "" })).toThrow(
      "comment_anchor_invalid",
    );
    expect(() => parseTextAnchor({ type: "text", quote: "x".repeat(10_001), prefix: "", suffix: "" })).toThrow(
      "comment_anchor_invalid",
    );
    // Up to 10,000 characters: a long selection keeps its comment (live editing anchors it by position).
    expect(parseTextAnchor({ type: "text", quote: "x".repeat(10_000), prefix: "", suffix: "" }).quote).toHaveLength(
      10_000,
    );
  });

  it("names words by their quote and a whole diagram by its first line", () => {
    expect(textAnchorLabel(parseTextAnchor({ type: "text", quote: "a little poetic", prefix: "", suffix: "" }))).toBe(
      'the text "a little poetic"',
    );
    const diagram = parseTextAnchor({
      type: "text",
      quote: "flowchart LR\nA[Write plan] --> B{Reviewed?}",
      prefix: "",
      suffix: "",
      block: "diagram",
    });
    expect(diagram.block).toBe("diagram");
    expect(textAnchorLabel(diagram)).toBe('the diagram starting "flowchart LR"…');
    expect(markdownFormat.anchorLabel(diagram)).toBe('the diagram starting "flowchart LR"…');
    // A one-line diagram has nothing more to elide.
    expect(textAnchorLabel({ ...diagram, quote: "pie" })).toBe('the diagram starting "pie"');
    // Any other block kind is refused.
    expect(() => parseTextAnchor({ ...diagram, block: "table" })).toThrow("comment_anchor_invalid");
  });

  it("keeps the diagram hint through redaction", () => {
    const a = parseTextAnchor({
      type: "text",
      quote: "flowchart LR\nA --> B[sk-SECRET]",
      prefix: "",
      suffix: "",
      block: "diagram",
    });
    const r = markdownFormat.redactAnchor(a, ["sk-SECRET"]) as typeof a;
    expect(r.block).toBe("diagram");
    expect(r.quote).not.toContain("sk-SECRET");
  });

  it("a diagram's source is found in the document's plain text; deleting the diagram outdates its thread", () => {
    const source = "flowchart LR\n  A[Write plan] --> B{Reviewed?}\n  B -- yes --> C[Ship]";
    const md = `# Plan\n\nIntro.\n\n\`\`\`mermaid\n${source}\n\`\`\`\n\nEnd.\n`;
    const plain = markdownToPlainText(md);
    const quote = "flowchart LR\nA[Write plan] --> B{Reviewed?}\nB -- yes --> C[Ship]";
    expect(plain).toContain(quote);
    const anchor = { type: "text", quote, prefix: "Intro.\n", suffix: "\nEnd.", block: "diagram" };
    const threads = [{ id: "t1", anchor }];
    expect(markdownFormat.outdated({ format: "markdown", markdown: md }, threads)).toEqual([]);
    // An edit elsewhere keeps it.
    const edited = md.replace("Intro.", "A new intro.").replace("End.", "The end.");
    expect(markdownFormat.outdated({ format: "markdown", markdown: edited }, threads)).toEqual([]);
    // The diagram deleted: the thread is kept but outdated.
    const gone = `# Plan\n\nIntro.\n\nEnd.\n`;
    expect(markdownFormat.outdated({ format: "markdown", markdown: gone }, threads)).toEqual(["t1"]);
  });

  it("names one shape of a diagram by how its source writes it, and checks the shape id", () => {
    const shape = parseTextAnchor({
      type: "text",
      quote: "B{Reviewed?}",
      prefix: "A[Write plan] --> ",
      suffix: "",
      block: "diagram",
      node: "B",
    });
    expect(shape.node).toBe("B");
    expect(textAnchorLabel(shape)).toBe('the diagram shape "B{Reviewed?}" (id "B")');
    for (const node of ["", "a b", 'B"', "<x>", "x".repeat(129)]) {
      expect(() => parseTextAnchor({ ...shape, node }), node).toThrow("comment_anchor_invalid");
    }
  });

  it("redacts a shape id like the rest, falling back to the whole diagram when the id cannot stay one", () => {
    const shape = parseTextAnchor({ type: "text", quote: "S{x}", prefix: "", suffix: "", block: "diagram", node: "S" });
    expect((markdownFormat.redactAnchor(shape, []) as typeof shape).node).toBe("S");
    const secret = { ...shape, node: "sk-SECRET" };
    const r = markdownFormat.redactAnchor(secret, ["sk-SECRET"]) as typeof shape;
    expect(JSON.stringify(r)).not.toContain("sk-SECRET");
    expect(r.block).toBe("diagram");
    expect(r.node).toBeUndefined();
  });
});
