import { describe, expect, it } from "vitest";
import {
  applyPublishEdits,
  diffFiles,
  mergeDesignFiles,
  PublishArgumentsError,
  PublishEditError,
  reviewNote,
  staleVerdictNote,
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
    expect(out).toEqual({
      files: { ...design.files, "boards/b.html": "<p style='color:#222'>B</p>" },
      editSummary: [{ edit: 0, path: "boards/b.html", replacements: 1 }],
      warnings: [],
    });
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

  it("summarizes each edit by index, path and replacement count, never its find or replace text", () => {
    const out = applyPublishEdits(design, {
      edits: [
        { path: "boards/a.html", find: "#111", replace: "fake-edit-secret-7c1d", all: true },
        { path: "boards/b.html", find: "color:#111", replace: "color:#222" },
        { path: "boards/a.html", find: "fake-edit-secret-7c1d", replace: "#333", all: true },
      ],
    });
    expect(out.editSummary).toEqual([
      { edit: 0, path: "boards/a.html", replacements: 2 },
      { edit: 1, path: "boards/b.html", replacements: 1 },
      { edit: 2, path: "boards/a.html", replacements: 2 },
    ]);
    expect(JSON.stringify(out.editSummary)).not.toContain("fake-edit-secret-7c1d");
    expect(JSON.stringify(out.editSummary)).not.toContain("#111");
    const onDoc = applyPublishEdits(doc, { edits: [{ find: "Hello", replace: "Hi", all: true }] });
    expect(onDoc.editSummary).toEqual([{ edit: 0, path: "the document", replacements: 2 }]);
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
    // An all: true edit on a path the version does not have is still refused.
    const all = refusal(() =>
      applyPublishEdits(design, { edits: [{ path: "boards/zzz.html", find: "nope", replace: "x", all: true }] }),
    );
    expect(all).toMatchObject({ code: "edit_not_found", index: 0, path: "boards/zzz.html" });
  });

  it("skips an all: true edit that matches nothing, with replacements 0 and a warning", () => {
    const out = applyPublishEdits(design, {
      edits: [
        { path: "boards/b.html", find: "fake-edit-secret-7c1d", replace: "x", all: true },
        { path: "boards/a.html", find: "#111", replace: "#222", all: true },
      ],
    });
    expect(out.files?.["boards/b.html"]).toBe(design.files["boards/b.html"]);
    expect(out.files?.["boards/a.html"]).toBe("<p style='color:#222'>A #222</p>");
    expect(out.editSummary).toEqual([
      { edit: 0, path: "boards/b.html", replacements: 0 },
      { edit: 1, path: "boards/a.html", replacements: 2 },
    ]);
    expect(out.warnings).toEqual(["edit 0 (boards/b.html): no matches, skipped"]);
    expect(JSON.stringify(out.warnings)).not.toContain("fake-edit-secret-7c1d");
    const onDoc = applyPublishEdits(doc, {
      edits: [
        { find: "nope", replace: "x", all: true },
        { find: "world", replace: "there" },
      ],
    });
    expect(onDoc.markdown).toBe("Hello there. Hello again.");
    expect(onDoc.warnings).toEqual(["edit 0 (the document): no matches, skipped"]);
  });

  it("refuses with invalid_arguments: edits when every edit is skipped and nothing else changes", () => {
    const err = refusal(() =>
      applyPublishEdits(design, { edits: [{ path: "boards/b.html", find: "nope", replace: "x", all: true }] }),
    );
    expect(err).toBeInstanceOf(PublishArgumentsError);
    expect(err).toMatchObject({ fields: ["edits"], reason: "nothing to publish: every edit matched nothing" });
    expect(
      (
        refusal(() =>
          applyPublishEdits(doc, { edits: [{ find: "x", replace: "y", all: true }] }),
        ) as PublishArgumentsError
      ).fields,
    ).toEqual(["edits"]);
    // With merged files that change something, the skipped edits do not refuse the publish.
    const merged = applyPublishEdits(design, {
      files: { "boards/b.html": "<p>new</p>" },
      merge: true,
      edits: [{ path: "boards/b.html", find: "nope", replace: "x", all: true }],
    });
    expect(merged.files?.["boards/b.html"]).toBe("<p>new</p>");
    // A dry run reports it instead of refusing.
    const dry = applyPublishEdits(design, {
      edits: [{ path: "boards/b.html", find: "nope", replace: "x", all: true }],
      dryRun: true,
    });
    expect(dry.files).toEqual(design.files);
    expect(dry.warnings).toEqual([
      "edit 0 (boards/b.html): no matches, skipped",
      "nothing to publish: every edit matched nothing",
    ]);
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
      editSummary: [{ edit: 0, path: "the document", replacements: 1 }],
      warnings: [],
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
    expect(out).toEqual({
      files: { ...design.files, "boards/b.html": "<p>new #def</p>" },
      editSummary: [{ edit: 0, path: "boards/b.html", replacements: 1 }],
      warnings: [],
    });
  });

  it("drops a board the edited manifest no longer lists, as merge does", () => {
    const out = applyPublishEdits(design, {
      edits: [{ path: "manifest.json", find: ',{"file":"boards/b.html"}', replace: "" }],
    });
    expect(Object.keys(out.files ?? {}).sort()).toEqual(["boards/a.html", "brand.md", "manifest.json"]);
  });

  it("applies an all: true edit with no path to every text file of a design, in path order", () => {
    const out = applyPublishEdits(
      { ...design, files: { ...design.files, "brand.md": "Primary #111" } },
      { edits: [{ find: "#111", replace: "#222", all: true }] },
    );
    expect(out.files).toEqual({
      "manifest.json": manifest,
      "boards/a.html": "<p style='color:#222'>A #222</p>",
      "boards/b.html": "<p style='color:#222'>B</p>",
      "brand.md": "Primary #222",
    });
    // One summary entry: the total, and each file with matches (files without one are left out).
    expect(out.editSummary).toEqual([
      {
        edit: 0,
        path: "all files",
        replacements: 4,
        files: [
          { path: "boards/a.html", replacements: 2 },
          { path: "boards/b.html", replacements: 1 },
          { path: "brand.md", replacements: 1 },
        ],
      },
    ]);
    expect(out.warnings).toEqual([]);
  });

  it("a design-wide edit counts only the files the publish keeps, not a board the edited manifest drops", () => {
    const out = applyPublishEdits(design, {
      edits: [
        { find: "#111", replace: "#222", all: true },
        { path: "manifest.json", find: ',{"file":"boards/b.html"}', replace: "" },
      ],
    });
    expect(Object.keys(out.files ?? {}).sort()).toEqual(["boards/a.html", "brand.md", "manifest.json"]);
    expect(out.editSummary[0]).toEqual({
      edit: 0,
      path: "all files",
      replacements: 2,
      files: [{ path: "boards/a.html", replacements: 2 }],
    });
  });

  it("skips a design-wide edit that matches nothing anywhere, as a zero-match all: true edit", () => {
    const out = applyPublishEdits(design, {
      edits: [
        { find: "fake-edit-secret-7c1d", replace: "x", all: true },
        { path: "boards/b.html", find: "color:#111", replace: "color:#222" },
      ],
    });
    // No files list when it matched nothing.
    expect(out.editSummary[0]).toEqual({ edit: 0, path: "all files", replacements: 0 });
    expect(out.warnings).toEqual(["edit 0 (all files): no matches, skipped"]);
    expect(JSON.stringify(out)).not.toContain("fake-edit-secret-7c1d");
    const err = refusal(() => applyPublishEdits(design, { edits: [{ find: "nope", replace: "x", all: true }] }));
    expect(err).toMatchObject({ fields: ["edits"], reason: "nothing to publish: every edit matched nothing" });
  });

  it("still refuses an exact edit (no all) without a path on a design", () => {
    const err = refusal(() => applyPublishEdits(design, { edits: [{ find: "B</p>", replace: "x" }] }));
    expect(err).toBeInstanceOf(PublishArgumentsError);
    expect((err as PublishArgumentsError).fields).toEqual(["edits"]);
    // A Markdown document's edits are unchanged: no path, exact or all.
    expect(applyPublishEdits(doc, { edits: [{ find: "Hello", replace: "Hi", all: true }] }).editSummary).toEqual([
      { edit: 0, path: "the document", replacements: 2 },
    ]);
  });

  it("keeps a new board given in files when an edit adds it to the manifest (files merged, edits, then unlisted boards dropped)", () => {
    const out = applyPublishEdits(design, {
      files: { "boards/c.html": "<p>C</p>" },
      merge: true,
      edits: [
        {
          path: "manifest.json",
          find: '{"file":"boards/b.html"}]',
          replace: '{"file":"boards/b.html"},{"file":"boards/c.html"}]',
        },
      ],
    });
    expect(out.files?.["boards/c.html"]).toBe("<p>C</p>");
    expect(Object.keys(out.files ?? {}).sort()).toEqual([
      "boards/a.html",
      "boards/b.html",
      "boards/c.html",
      "brand.md",
      "manifest.json",
    ]);
    // Unlisting a board by a manifest edit still removes it, with merged files too.
    const unlisted = applyPublishEdits(design, {
      files: { "boards/a.html": "<p>A2</p>" },
      merge: true,
      edits: [{ path: "manifest.json", find: ',{"file":"boards/b.html"}', replace: "" }],
    });
    expect(Object.keys(unlisted.files ?? {}).sort()).toEqual(["boards/a.html", "brand.md", "manifest.json"]);
  });
});

describe("staleVerdictNote", () => {
  type R = {
    id: string;
    verdict: "none" | "approved" | "changes_requested";
    versionNumber: number | null;
    current: boolean;
  };
  const view = (state: string, reviewers: R[]) => ({ state, reviewers }) as Parameters<typeof staleVerdictNote>[1];
  const approved = (id: string, v: number, current: boolean): R => ({
    id,
    verdict: "approved",
    versionNumber: v,
    current,
  });
  const changes = (id: string, v: number, current: boolean): R => ({
    id,
    verdict: "changes_requested",
    versionNumber: v,
    current,
  });

  it("counts the approvals and change requests that counted before and do not after, naming the versions", () => {
    expect(
      staleVerdictNote(view("in_review", [approved("a", 12, true)]), view("in_review", [approved("a", 12, false)]), 13),
    ).toBe("1 approval on v12 no longer counts: v13 needs review again.");
    expect(
      staleVerdictNote(
        view("changes_requested", [approved("a", 12, true), changes("b", 12, true), approved("c", 12, true)]),
        view("in_review", [approved("a", 12, false), changes("b", 12, false), approved("c", 12, false)]),
        14,
      ),
    ).toBe("2 approvals and 1 change request on v12 no longer count: v14 needs review again.");
    expect(
      staleVerdictNote(
        view("changes_requested", [changes("b", 3, true), changes("c", 3, true)]),
        view("in_review", [changes("b", 3, false), changes("c", 3, false)]),
        4,
      ),
    ).toBe("2 change requests on v3 no longer count: v4 needs review again.");
  });

  it("is null when no verdict counted: a draft, no reviewers, none reviewed, or a verdict already stale", () => {
    expect(staleVerdictNote(view("draft", []), view("draft", []), 2)).toBeNull();
    expect(staleVerdictNote(view("in_review", []), view("in_review", []), 2)).toBeNull();
    const none: R = { id: "a", verdict: "none", versionNumber: null, current: false };
    expect(staleVerdictNote(view("in_review", [none]), view("in_review", [none]), 2)).toBeNull();
    expect(
      staleVerdictNote(view("in_review", [approved("a", 1, false)]), view("in_review", [approved("a", 1, false)]), 3),
    ).toBeNull();
    expect(staleVerdictNote(null, view("in_review", []), 3)).toBeNull();
  });
});

describe("reviewNote", () => {
  type R = {
    id: string;
    verdict: "none" | "approved" | "changes_requested";
    versionNumber: number | null;
    current: boolean;
  };
  const view = (state: string, currentVersion: number, reviewers: R[], router: string | null = null) =>
    ({
      state,
      currentVersion,
      reviewers,
      routing: { router: router ? { id: router, name: "Router" } : null },
    }) as Parameters<typeof reviewNote>[0] & object;
  const approved = (id: string, v: number, current: boolean): R => ({
    id,
    verdict: "approved",
    versionNumber: v,
    current,
  });
  const publish = { byAgentRun: false };

  it("is always present for a document in review or with changes requested", () => {
    const stale = view("in_review", 15, [approved("a", 14, false)]);
    expect(reviewNote(stale, view("in_review", 16, []), 16, publish)).toBe(
      "Nobody has approved or asked for changes on v15 yet: v16 needs review.",
    );
    expect(reviewNote(view("in_review", 15, [approved("a", 15, true)]), view("in_review", 16, []), 16, publish)).toBe(
      "1 approval on v15 no longer counts: v16 needs review again.",
    );
  });

  it("is null for a draft or an unknown review", () => {
    expect(reviewNote(view("draft", 3, []), view("draft", 4, []), 4, publish)).toBeNull();
    expect(reviewNote(null, view("in_review", 4, []), 4, publish)).toBeNull();
  });

  it("says the review router is told when the publish records a review action for it", () => {
    // Changes requested: any publish is the review action "revised".
    const asked = view(
      "changes_requested",
      15,
      [{ id: "a", verdict: "changes_requested", versionNumber: 14, current: false }],
      "r1",
    );
    expect(reviewNote(asked, view("in_review", 16, []), 16, publish)).toBe(
      "Nobody has approved or asked for changes on v15 yet: v16 needs review. The review router is told about it.",
    );
    // In review: only an agent run's publish is the review action "updated".
    const inReview = view("in_review", 15, [], "r1");
    expect(reviewNote(inReview, view("in_review", 16, []), 16, publish)).toBe(
      "Nobody has approved or asked for changes on v15 yet: v16 needs review.",
    );
    expect(reviewNote(inReview, view("in_review", 16, []), 16, { byAgentRun: true })).toBe(
      "Nobody has approved or asked for changes on v15 yet: v16 needs review. The review router is told about it.",
    );
    // No router: no router sentence.
    expect(reviewNote(view("in_review", 15, []), view("in_review", 16, []), 16, { byAgentRun: true })).toBe(
      "Nobody has approved or asked for changes on v15 yet: v16 needs review.",
    );
  });

  it("says what would happen in a dry run", () => {
    const one = view("in_review", 15, [approved("a", 15, true)], "r1");
    expect(reviewNote(one, view("in_review", 15, []), 16, { byAgentRun: true, dryRun: true })).toBe(
      "1 approval on v15 would stop counting: v16 would need review. The review router is told about it.",
    );
    expect(
      reviewNote(view("in_review", 15, []), view("in_review", 15, []), 16, { byAgentRun: false, dryRun: true }),
    ).toBe("Nobody has approved or asked for changes on v15 yet: v16 would need review.");
  });
});
