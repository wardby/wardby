import { describe, expect, it } from "vitest";
import { diffFiles, mergeDesignFiles, PublishArgumentsError } from "./publish-files.js";

describe("diffFiles", () => {
  it("lists added, changed and removed files by path with their new UTF-8 size; unchanged files are left out", () => {
    const before = { "manifest.json": "{}", "boards/a.html": "A", "boards/b.html": "B", "brand.md": "x" };
    const after = { "manifest.json": "{}", "boards/a.html": "Á café", "brand.md": "x", "boards/c.html": "CC" };
    expect(diffFiles(before, after)).toEqual([
      // "Á café": Á and é are two bytes each in UTF-8.
      { path: "boards/a.html", change: "changed", bytes: 8 },
      { path: "boards/b.html", change: "removed", bytes: 0 },
      { path: "boards/c.html", change: "added", bytes: 2 },
    ]);
  });

  it("is empty when nothing changed", () => {
    expect(diffFiles({ a: "1" }, { a: "1" })).toEqual([]);
  });
});

describe("mergeDesignFiles", () => {
  it("keeps the base, overlays the changes and drops a board the manifest no longer lists", () => {
    const base = {
      "manifest.json": JSON.stringify({ boards: [{ file: "boards/a.html" }, { file: "boards/b.html" }] }),
      "boards/a.html": "A",
      "boards/b.html": "B",
      "brand.md": "x",
    };
    expect(mergeDesignFiles(base, { "boards/a.html": "A2" })).toEqual({ ...base, "boards/a.html": "A2" });
    const dropped = mergeDesignFiles(base, {
      "manifest.json": JSON.stringify({ boards: [{ file: "boards/a.html" }] }),
    });
    expect(Object.keys(dropped).sort()).toEqual(["boards/a.html", "brand.md", "manifest.json"]);
  });

  it("drops nothing when the manifest cannot be read (the board check refuses it)", () => {
    const base = { "manifest.json": "not json", "boards/a.html": "A" };
    expect(mergeDesignFiles(base, { "boards/b.html": "B" })).toEqual({ ...base, "boards/b.html": "B" });
  });
});

describe("PublishArgumentsError", () => {
  it("is an invalid_arguments error naming its fields", () => {
    const err = new PublishArgumentsError(["merge"]);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe("invalid_arguments");
    expect(err.fields).toEqual(["merge"]);
  });
});
