import { describe, expect, it } from "vitest";
import { PANE_MIN_CLAUDE_CODE, SYNC_MIN_CLAUDE_CODE } from "../command.js";
import { cacheRoot, claudeBinPath, legAtLeast, legsFromEnv } from "./install-claude.js";

describe("legsFromEnv", () => {
  it("gates the pane floor, the sync floor and the latest release; e2e starts at the sync floor", () => {
    expect(legsFromEnv("gate", {})).toEqual([PANE_MIN_CLAUDE_CODE, SYNC_MIN_CLAUDE_CODE, "latest"]);
    expect(legsFromEnv("e2e", {})).toEqual([SYNC_MIN_CLAUDE_CODE, "latest"]);
  });

  it("lets CLAUDE_VERSION replace the list, with aliases, and e2e drops legs below the sync floor", () => {
    expect(legsFromEnv("e2e", { CLAUDE_VERSION: "latest" })).toEqual(["latest"]);
    expect(legsFromEnv("gate", { CLAUDE_VERSION: " 2.1.340, latest " })).toEqual(["2.1.340", "latest"]);
    expect(legsFromEnv("gate", { CLAUDE_VERSION: "pane-floor,floor" })).toEqual([
      PANE_MIN_CLAUDE_CODE,
      SYNC_MIN_CLAUDE_CODE,
    ]);
    expect(legsFromEnv("e2e", { CLAUDE_VERSION: "pane-floor,floor" })).toEqual([SYNC_MIN_CLAUDE_CODE]);
    expect(legsFromEnv("gate", { CLAUDE_VERSION: "" })).toEqual([PANE_MIN_CLAUDE_CODE, SYNC_MIN_CLAUDE_CODE, "latest"]);
  });
});

describe("legAtLeast", () => {
  it("compares versions by number, and latest is always enough", () => {
    expect(legAtLeast("2.1.333", "2.1.333")).toBe(true);
    expect(legAtLeast("2.1.332", "2.1.333")).toBe(false);
    expect(legAtLeast("2.1.1000", "2.1.333")).toBe(true);
    expect(legAtLeast("2.2.0", "2.1.333")).toBe(true);
    expect(legAtLeast("2.1.330-dev.1", "2.1.333")).toBe(false);
    expect(legAtLeast("latest", "2.1.333")).toBe(true);
  });
});

describe("install location", () => {
  it("is keyed by version under a cache folder the environment can move", () => {
    expect(cacheRoot({ WARDBY_CLAUDE_CACHE: "/x" })).toBe("/x");
    expect(claudeBinPath("/x/2.1.333")).toBe("/x/2.1.333/node_modules/.bin/claude");
  });
});
