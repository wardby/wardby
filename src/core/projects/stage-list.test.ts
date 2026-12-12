import { describe, expect, it } from "vitest";
import {
  entryForSet,
  entryIndex,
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

describe("stageListLines", () => {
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
