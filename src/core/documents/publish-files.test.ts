import { describe, expect, it } from "vitest";
import {
  applyPublishEdits,
  diffFiles,
  mergeDesignFiles,
  PublishArgumentsError,
  PublishEditError,
} from "./publish-files.js";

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

describe("applyPublishEdits", () => {
  const manifest = JSON.stringify({ boards: [{ file: "boards/a.html" }, { file: "boards/b.html" }] });
  const design = {
    format: "boards-v1" as const,
    files: {
      "manifest.json": manifest,
      "boards/a.html": "<p style='color:#111'>A #111</p>",
      "boards/b.html": "<p style='color:#111'>B</p>",
      "brand.md": "brand",
    },
  };
  const doc = { format: "markdown" as const, markdown: "Hello world. Hello again." };
  const refusal = (run: () => unknown) => {
    try {
      run();
    } catch (err) {
      return err;
    }
    throw new Error("expected a refusal");
  };

  it("applies one exact edit to one file and keeps every other file of the base", () => {
    const out = applyPublishEdits(design, {
      edits: [{ path: "boards/b.html", find: "color:#111", replace: "color:#222" }],
    });
    expect(out).toEqual({ files: { ...design.files, "boards/b.html": "<p style='color:#222'>B</p>" } });
  });

  it("applies edits in order, each to the result of the previous ones", () => {
    const out = applyPublishEdits(design, {
      edits: [
        { path: "boards/b.html", find: "color:#111", replace: "color:#222" },
        { path: "boards/b.html", find: "color:#222'>B", replace: "color:#333'>B2" },
      ],
    });
    expect(out.files?.["boards/b.html"]).toBe("<p style='color:#333'>B2</p>");
  });

  it("all: true replaces every occurrence, taking replace literally", () => {
    const out = applyPublishEdits(design, {
      edits: [{ path: "boards/a.html", find: "#111", replace: "$&#999", all: true }],
    });
    expect(out.files?.["boards/a.html"]).toBe("<p style='color:$&#999'>A $&#999</p>");
  });

  it("refuses edit_not_found by index and path only when find does not occur", () => {
    const err = refusal(() =>
      applyPublishEdits(design, {
        edits: [
          { path: "boards/a.html", find: "A", replace: "Z" },
          { path: "boards/b.html", find: "fake-edit-secret-7c1d", replace: "x" },
        ],
      }),
    );
    expect(err).toBeInstanceOf(PublishEditError);
    expect(err).toMatchObject({ message: "edit_not_found", code: "edit_not_found", index: 1, path: "boards/b.html" });
    expect(JSON.stringify(err) + String(err)).not.toContain("fake-edit-secret-7c1d");
    // all: true still needs at least one occurrence.
    const all = refusal(() =>
      applyPublishEdits(design, { edits: [{ path: "boards/b.html", find: "nope", replace: "x", all: true }] }),
    );
    expect(all).toMatchObject({ code: "edit_not_found", index: 0 });
  });

  it("refuses edit_ambiguous when find occurs more than once without all", () => {
    const err = refusal(() =>
      applyPublishEdits(design, { edits: [{ path: "boards/a.html", find: "#111", replace: "#222" }] }),
    );
    expect(err).toMatchObject({ code: "edit_ambiguous", index: 0, path: "boards/a.html" });
  });

  it("refuses edit_not_found for a path the version does not have", () => {
    const err = refusal(() =>
      applyPublishEdits(design, { edits: [{ path: "boards/zzz.html", find: "x", replace: "y" }] }),
    );
    expect(err).toMatchObject({ code: "edit_not_found", index: 0, path: "boards/zzz.html" });
  });

  it("edits a Markdown document, which names no path", () => {
    expect(applyPublishEdits(doc, { edits: [{ find: "world", replace: "there" }] })).toEqual({
      markdown: "Hello there. Hello again.",
    });
    const err = refusal(() => applyPublishEdits(doc, { edits: [{ find: "Hello", replace: "Hi" }] }));
    expect(err).toMatchObject({ code: "edit_ambiguous", index: 0 });
    expect((err as PublishEditError).path).toBeUndefined();
  });

  it("refuses a path on a Markdown document, and a design edit without a path, with invalid_arguments: edits", () => {
    const onDoc = refusal(() => applyPublishEdits(doc, { edits: [{ path: "a.md", find: "world", replace: "x" }] }));
    expect(onDoc).toBeInstanceOf(PublishArgumentsError);
    expect((onDoc as PublishArgumentsError).fields).toEqual(["edits"]);
    const noPath = refusal(() => applyPublishEdits(design, { edits: [{ find: "A", replace: "x" }] }));
    expect((noPath as PublishArgumentsError).fields).toEqual(["edits"]);
  });

  it("refuses edits with markdown, or with files without merge", () => {
    const withMarkdown = refusal(() =>
      applyPublishEdits(doc, { markdown: "x", edits: [{ find: "world", replace: "x" }] }),
    );
    expect((withMarkdown as PublishArgumentsError).fields).toEqual(["edits"]);
    const withFiles = refusal(() =>
      applyPublishEdits(design, {
        files: { "boards/a.html": "x" },
        edits: [{ path: "boards/a.html", find: "x", replace: "y" }],
      }),
    );
    expect((withFiles as PublishArgumentsError).fields).toEqual(["edits"]);
  });

  it("with files and merge applies the files over the base first, then the edits", () => {
    const out = applyPublishEdits(design, {
      files: { "boards/b.html": "<p>new #abc</p>" },
      merge: true,
      edits: [{ path: "boards/b.html", find: "#abc", replace: "#def" }],
    });
    expect(out).toEqual({ files: { ...design.files, "boards/b.html": "<p>new #def</p>" } });
  });

  it("drops a board the edited manifest no longer lists, as merge does", () => {
    const out = applyPublishEdits(design, {
      edits: [{ path: "manifest.json", find: ',{"file":"boards/b.html"}', replace: "" }],
    });
    expect(Object.keys(out.files ?? {}).sort()).toEqual(["boards/a.html", "brand.md", "manifest.json"]);
  });
});
