import { describe, expect, it } from "vitest";
import { MAX_SHAPES, shapeSpan, sourceIdOf, validShapes } from "./diagram-shapes.js";

const at = (source: string, id: string) => {
  const s = shapeSpan(source, id);
  return s ? source.slice(s.start, s.end) : null;
};

describe("sourceIdOf", () => {
  it("reads the source id of flowchart, state, class and entity shapes", () => {
    expect(sourceIdOf("wardby-mermaid-1-flowchart-B-1", "wardby-mermaid-1")).toBe("B");
    expect(sourceIdOf("wardby-mermaid-1-state-Draft-1", "wardby-mermaid-1")).toBe("Draft");
    expect(sourceIdOf("wardby-mermaid-2-classId-Animal-0", "wardby-mermaid-2")).toBe("Animal");
    expect(sourceIdOf("wardby-mermaid-3-entity-LINE-ITEM-2", "wardby-mermaid-3")).toBe("LINE-ITEM");
  });

  it("skips what the source does not name, and other drawings' ids", () => {
    expect(sourceIdOf("wardby-mermaid-1-state-root_start-0", "wardby-mermaid-1")).toBeNull();
    expect(sourceIdOf("wardby-mermaid-4-S", "wardby-mermaid-4")).toBeNull();
    expect(sourceIdOf("wardby-mermaid-1-flowchart-B-1", "wardby-mermaid-11")).toBeNull();
  });
});

describe("validShapes", () => {
  const good = { id: "B", label: " Reviewed?\n", x: 0.4, y: 0.1, w: 0.2, h: 0.8 };

  it("keeps well-formed shapes, tidying labels", () => {
    expect(validShapes([good])).toEqual([{ ...good, label: "Reviewed?" }]);
  });

  it("drops anything malformed, outside the drawing, repeated or past the limit", () => {
    expect(validShapes("nope")).toEqual([]);
    expect(
      validShapes([
        null,
        { ...good, id: 3 },
        { ...good, id: "" },
        { ...good, id: 'B" onclick="x' },
        { ...good, id: "x".repeat(129) },
        { ...good, id: "C", label: 7 },
        { ...good, id: "D", x: -0.1 },
        { ...good, id: "E", w: 0 },
        { ...good, id: "F", x: 0.9, w: 0.5 },
        { ...good, id: "G", h: Number.NaN },
        good,
        good,
      ]),
    ).toHaveLength(1);
    const many = Array.from({ length: MAX_SHAPES + 50 }, (_, i) => ({ ...good, id: `n${i}` }));
    expect(validShapes(many)).toHaveLength(MAX_SHAPES);
  });
});

describe("shapeSpan", () => {
  const flow = "flowchart LR\n  A[Write plan] --> B{Reviewed?}\n  B -- yes --> C[Ship]\n  B -- no --> A";

  it("finds a node's definition with its shape and label", () => {
    expect(at(flow, "A")).toBe("A[Write plan]");
    expect(at(flow, "B")).toBe("B{Reviewed?}");
    expect(at(flow, "C")).toBe("C[Ship]");
  });

  it("handles nested and quoted brackets", () => {
    expect(at("flowchart TD\n  Y([Stadium]) --> Z[(DB)]", "Y")).toBe("Y([Stadium])");
    expect(at("flowchart TD\n  Y([Stadium]) --> Z[(DB)]", "Z")).toBe("Z[(DB)]");
    expect(at('flowchart TD\n  Q["a ] b"] --> R', "Q")).toBe('Q["a ] b"]');
  });

  it("falls back to the first mention when the id has no shape, and never matches a longer name", () => {
    expect(at("flowchart LR\n  AB --> A\n  A --> B", "A")).toBe("A");
    expect(shapeSpan("flowchart LR\n  AB --> A", "A")).toEqual({ start: 22, end: 23 });
    expect(at("erDiagram\n  CUSTOMER ||--o{ ORDER : places\n  ORDER ||--|{ LINE-ITEM : contains", "ORDER")).toBe(
      "ORDER",
    );
    expect(at("erDiagram\n  ORDER ||--|{ LINE-ITEM : contains", "LINE-ITEM")).toBe("LINE-ITEM");
    expect(at("classDiagram\n  class Animal {\n    +name\n  }\n  Animal <|-- Duck", "Animal")).toBe("Animal");
  });

  it("never matches the diagram type line, and is null for an id the source lacks", () => {
    expect(at("flowchart\n  flowchart --> x", "flowchart")).toBe("flowchart");
    expect(shapeSpan("flowchart\n  flowchart --> x", "flowchart")).toEqual({ start: 12, end: 21 });
    expect(shapeSpan(flow, "Z")).toBeNull();
    expect(shapeSpan(flow, "")).toBeNull();
  });
});
