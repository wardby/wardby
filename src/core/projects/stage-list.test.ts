import { describe, expect, it } from "vitest";
import {
  entryForSet,
  entryIndex,
  matchIndex,
  notRunEntries,
  parseStageList,
  stageListLines,
  StageListError,
  storedStageList,
  type StageListEntry,
} from "./stage-list.js";

const LIST: StageListEntry[] = [
  { label: "Directions", shape: "options", optional: false },
  { label: "Critique", shape: "single", optional: false },
  { label: "Plan", shape: "bundle", optional: false },
  { label: "Wait for tickets", shape: "children", optional: true },
];

describe("parseStageList", () => {
  it("keeps the order, trims labels and defaults optional to false", () => {
    expect(
      parseStageList([
        { label: " Directions ", shape: "options" },
        { label: "Wait", shape: "children", optional: true },
      ]),
    ).toEqual([
      { label: "Directions", shape: "options", optional: false },
      { label: "Wait", shape: "children", optional: true },
    ]);
  });

  it.each([
    ["not a list", "Directions"],
    ["an empty list", []],
    ["21 entries", Array.from({ length: 21 }, (_, i) => ({ label: `S${i}`, shape: "single" }))],
    ["an entry that is not an object", ["Directions"]],
    ["a blank label", [{ label: "  ", shape: "single" }]],
    ["a 61-character label", [{ label: "x".repeat(61), shape: "single" }]],
    ["an unknown shape", [{ label: "A", shape: "pair" }]],
    ["a non-boolean optional", [{ label: "A", shape: "single", optional: "yes" }]],
    ["an unknown field", [{ label: "A", shape: "single", extra: 1 }]],
    ["an empty match", [{ label: "A", shape: "single", match: " " }]],
    ["a match that is not text", [{ label: "A", shape: "single", match: 3 }]],
    ["a match of a lone *", [{ label: "A", shape: "single", match: "*" }]],
    ["a match with two *", [{ label: "A", shape: "single", match: "*-a*" }]],
    ["a match with * not at the start", [{ label: "A", shape: "single", match: "a-*" }]],
    ["a 121-character match", [{ label: "A", shape: "single", match: "x".repeat(121) }]],
    [
      "two matches one name could fit",
      [
        { label: "Epic", shape: "bundle", match: "*-epic" },
        { label: "Big epic", shape: "bundle", match: "*-big-epic" },
      ],
    ],
    [
      "a match that fits another entry's label",
      [
        { label: "Final-epic", shape: "single" },
        { label: "Epic", shape: "bundle", match: "*-EPIC" },
      ],
    ],
    [
      "an exact match equal to another entry's label",
      [
        { label: "Plan", shape: "bundle" },
        { label: "Build", shape: "single", match: "plan" },
      ],
    ],
    [
      "labels that repeat ignoring case",
      [
        { label: "Plan", shape: "bundle" },
        { label: "plan ", shape: "single" },
      ],
    ],
  ])("refuses %s", (_name, raw) => {
    expect(() => parseStageList(raw)).toThrow(StageListError);
  });

  it("allows 20 entries and 60-character labels", () => {
    const raw = Array.from({ length: 20 }, (_, i) => ({ label: `${i}`.padEnd(60, "x"), shape: "single" }));
    expect(parseStageList(raw)).toHaveLength(20);
  });
});

describe("parseStageList match", () => {
  it("keeps a trimmed match only on the entries that give one", () => {
    expect(
      parseStageList([
        { label: "Concepts", shape: "options", match: " *-concepts " },
        { label: "Epic", shape: "bundle", match: "feature-epic" },
        { label: "Prototype", shape: "bundle" },
      ]),
    ).toEqual([
      { label: "Concepts", shape: "options", optional: false, match: "*-concepts" },
      { label: "Epic", shape: "bundle", optional: false, match: "feature-epic" },
      { label: "Prototype", shape: "bundle", optional: false },
    ]);
  });

  it("allows an entry's own label to fit its match, and suffixes that cannot overlap", () => {
    expect(
      parseStageList([
        { label: "Concepts", shape: "options", match: "*concepts" },
        { label: "Epic", shape: "bundle", match: "*-epic" },
        { label: "Prototype", shape: "bundle", match: "*-prototype" },
      ]),
    ).toHaveLength(3);
  });
});

const FEATURE_LOOP: StageListEntry[] = [
  { label: "Concepts", shape: "options", optional: false, match: "*-concepts" },
  { label: "Stories", shape: "bundle", optional: false, match: "*-stories" },
  { label: "Design brief", shape: "single", optional: false, match: "*-design-brief" },
  { label: "Prototype", shape: "bundle", optional: false, match: "*-prototype" },
  { label: "Release", shape: "single", optional: false },
];

describe("matchIndex", () => {
  it("matches by match (exact or suffix, ignoring case), else by label", () => {
    expect(matchIndex(FEATURE_LOOP, "expense-hub-first-visit-prototype")).toBe(3);
    expect(matchIndex(FEATURE_LOOP, " Expense-Hub-CONCEPTS ")).toBe(0);
    expect(matchIndex(FEATURE_LOOP, "release")).toBe(4);
    expect(matchIndex(FEATURE_LOOP, "Prototype")).toBe(-1);
    expect(matchIndex(FEATURE_LOOP, "expense-hub-prototype-notes")).toBe(-1);
    expect(matchIndex(FEATURE_LOOP, null)).toBe(-1);
    expect(matchIndex([{ label: "Epic", shape: "bundle", optional: false, match: "the-epic" }], "x-the-epic")).toBe(-1);
  });
});

describe("storedStageList", () => {
  it("reads a stored list, and null for none or a list that no longer parses", () => {
    expect(storedStageList(LIST)).toEqual(LIST);
    expect(storedStageList(null)).toBeNull();
    expect(storedStageList({ nope: true })).toBeNull();
  });
});

describe("entryIndex", () => {
  it("matches labels ignoring case and surrounding spaces", () => {
    expect(entryIndex(LIST, " critique")).toBe(1);
    expect(entryIndex(LIST, "Review")).toBe(-1);
    expect(entryIndex(LIST, null)).toBe(-1);
  });
});

describe("entryForSet", () => {
  it("starts a project with no stage at its start stage, whatever the set is called", () => {
    expect(entryForSet(LIST, { name: "Directions", storedLabels: [], startStage: "Critique" })).toBe(1);
  });

  it("matches the set's name, else takes the next entry that is not optional", () => {
    expect(entryForSet(LIST, { name: "plan", storedLabels: ["Directions"], startStage: null })).toBe(2);
    expect(entryForSet(LIST, { name: "Something", storedLabels: ["Directions"], startStage: null })).toBe(1);
    expect(entryForSet(LIST, { name: "Something", storedLabels: [], startStage: null })).toBe(0);
  });

  it("gives no stage for an entry already started, or past the end of the list", () => {
    expect(entryForSet(LIST, { name: "Directions", storedLabels: ["Directions"], startStage: null })).toBeNull();
    expect(
      entryForSet(LIST, { name: "More", storedLabels: ["Directions", "Critique", "Plan"], startStage: null }),
    ).toBeNull();
  });

  it("adds an optional entry only when the set names it", () => {
    expect(
      entryForSet(LIST, {
        name: "Wait for tickets",
        storedLabels: ["Directions", "Critique", "Plan"],
        startStage: null,
      }),
    ).toBe(3);
  });
});

describe("entryForSet with match", () => {
  it("places sets by their match, mid-loop and in parallel, and keeps the label for the stage", () => {
    // Work that starts mid-loop: the first set is the prototype, not entry 1.
    expect(entryForSet(FEATURE_LOOP, { name: "hub-prototype", storedLabels: [], startStage: null })).toBe(3);
    // Two stages started in the same router run, in either order.
    expect(entryForSet(FEATURE_LOOP, { name: "hub-design-brief", storedLabels: ["Concepts"], startStage: null })).toBe(
      2,
    );
    expect(
      entryForSet(FEATURE_LOOP, { name: "hub-stories", storedLabels: ["Concepts", "Design brief"], startStage: null }),
    ).toBe(1);
    // An entry already started is not started again.
    expect(
      entryForSet(FEATURE_LOOP, { name: "other-concepts", storedLabels: ["Concepts"], startStage: null }),
    ).toBeNull();
    // A name that matches nothing still takes the next entry.
    expect(entryForSet(FEATURE_LOOP, { name: "notes", storedLabels: ["Concepts"], startStage: null })).toBe(1);
  });
});

describe("stageListLines", () => {
  it("carries an entry's match", () => {
    expect(stageListLines(FEATURE_LOOP, [], null)[0]).toMatchObject({ label: "Concepts", match: "*-concepts" });
    expect(stageListLines(FEATURE_LOOP, [], null)[4]).not.toHaveProperty("match");
  });

  it("marks started, current, not run and still to come", () => {
    expect(stageListLines(LIST, ["Critique"], "Critique").map((l) => l.status)).toEqual([
      "not_run",
      "current",
      "next",
      "next",
    ]);
    expect(stageListLines(LIST, ["Directions", "Plan"], null).map((l) => l.status)).toEqual([
      "started",
      "not_run",
      "current",
      "next",
    ]);
  });
});

describe("notRunEntries", () => {
  it("lists entries before the start, passed over, and after the last stored stage", () => {
    expect(notRunEntries(LIST, ["Critique"], { finished: false })).toEqual([
      { index: 0, entry: LIST[0], before: 0 },
      { index: 2, entry: LIST[2], before: null },
    ]);
    expect(notRunEntries(LIST, ["Directions", "Plan"], { finished: false })).toEqual([
      { index: 1, entry: LIST[1], before: 1 },
    ]);
  });

  it("drops the entries after the last stored stage on a finished project", () => {
    expect(notRunEntries(LIST, ["Critique"], { finished: true })).toEqual([{ index: 0, entry: LIST[0], before: 0 }]);
  });

  it("shows nothing when no stored stage is on the list", () => {
    expect(notRunEntries(LIST, ["Brief"], { finished: false })).toEqual([]);
  });
});
