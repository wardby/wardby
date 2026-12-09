import { describe, expect, it } from "vitest";
import { REVIEW_STATES } from "./review-state.js";
import {
  DEFAULT_LOOP_LABELS,
  labelFits,
  labelsInForce,
  MAX_LOOP_LABELS,
  parseLoopLabels,
  type LoopLabel,
} from "./labels.js";

const causeOf = (raw: unknown) => {
  try {
    parseLoopLabels(raw);
  } catch (e) {
    expect((e as Error).message).toBe("loop_labels_invalid");
    return (e as Error).cause;
  }
  return null;
};

describe("parseLoopLabels", () => {
  it("accepts labels and trims names", () => {
    expect(
      parseLoopLabels([
        { name: "  QA: Fail ", superState: "closed", outcome: "finished" },
        { name: "Working on it", superState: "working" },
        { name: "Out", superState: "waiting", outcome: null },
      ]),
    ).toEqual([
      { name: "QA: Fail", superState: "closed", outcome: "finished" },
      { name: "Working on it", superState: "working", outcome: null },
      { name: "Out", superState: "waiting", outcome: null },
    ]);
    expect(parseLoopLabels([])).toEqual([]);
  });

  it("refuses each rule with its cause", () => {
    expect(causeOf("nope")).toBe("shape");
    expect(causeOf([null])).toBe("shape");
    expect(causeOf([[]])).toBe("shape");
    const many = Array.from({ length: MAX_LOOP_LABELS + 1 }, (_, i) => ({ name: `L${i}`, superState: "working" }));
    expect(causeOf(many)).toBe("too_many");
    expect(causeOf(many.slice(0, MAX_LOOP_LABELS))).toBeNull();
    expect(causeOf([{ name: "", superState: "working" }])).toBe("name");
    expect(causeOf([{ name: "   ", superState: "working" }])).toBe("name");
    expect(causeOf([{ name: "x".repeat(61), superState: "working" }])).toBe("name");
    expect(causeOf([{ name: "x".repeat(60), superState: "working" }])).toBeNull();
    expect(causeOf([{ name: 5, superState: "working" }])).toBe("name");
    expect(
      causeOf([
        { name: "Same", superState: "working" },
        { name: " same ", superState: "waiting" },
      ]),
    ).toBe("duplicate");
    expect(causeOf([{ name: "A", superState: "archived" }])).toBe("super_state");
    expect(causeOf([{ name: "A", superState: "bogus" }])).toBe("super_state");
    expect(causeOf([{ name: "A" }])).toBe("super_state");
    expect(causeOf([{ name: "A", superState: "closed" }])).toBe("outcome");
    expect(causeOf([{ name: "A", superState: "closed", outcome: "rejected" }])).toBe("outcome");
    expect(causeOf([{ name: "A", superState: "working", outcome: "finished" }])).toBe("outcome");
  });
});

describe("labelFits", () => {
  const label = (superState: LoopLabel["superState"], outcome: LoopLabel["outcome"]): LoopLabel => ({
    name: "L",
    superState,
    outcome,
  });
  it("matches the super state and outcome of the state", () => {
    expect(labelFits(label("working", null), "draft")).toBe(true);
    expect(labelFits(label("working", null), "changes_requested")).toBe(true);
    expect(labelFits(label("working", null), "in_review")).toBe(false);
    expect(labelFits(label("waiting", null), "in_review")).toBe(true);
    expect(labelFits(label("closed", "accepted"), "approved")).toBe(true);
    expect(labelFits(label("closed", "declined"), "rejected")).toBe(true);
    expect(labelFits(label("closed", "finished"), "finished")).toBe(true);
    expect(labelFits(label("closed", "replaced"), "replaced")).toBe(true);
    expect(labelFits(label("closed", "finished"), "approved")).toBe(false);
  });

  it("fits no archived document", () => {
    for (const l of DEFAULT_LOOP_LABELS) expect(labelFits(l, "archived")).toBe(false);
  });

  it("every state has a default label", () => {
    for (const state of REVIEW_STATES) {
      if (state === "archived") continue;
      expect(DEFAULT_LOOP_LABELS.some((l) => labelFits(l, state))).toBe(true);
    }
  });
});

describe("labelsInForce", () => {
  it("uses the defaults when none are declared or the stored value is unreadable", () => {
    expect(labelsInForce(null)).toBe(DEFAULT_LOOP_LABELS);
    expect(labelsInForce([])).toBe(DEFAULT_LOOP_LABELS);
    expect(labelsInForce("garbage")).toBe(DEFAULT_LOOP_LABELS);
    expect(labelsInForce([{ name: "A", superState: "working" }])).toEqual([
      { name: "A", superState: "working", outcome: null },
    ]);
  });
});
