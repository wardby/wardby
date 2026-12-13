import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { check, readDesign, renderReadme, sha256, status } from "./design-sync.mjs";

const dirs = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const CANVAS = {
  title: "Test canvas",
  pages: [{ id: "drafts", name: "Drafts" }],
  order: ["A.dc.html"],
  boards: { "A.dc.html": { page: "drafts", title: "Board A", w: 100, h: 50 } },
  notes: { s1: { page: "drafts", text: "A note\nline two" } },
};

function fixture({ boards = { "A.dc.html": "<p>a</p>" }, readme = true, source } = {}) {
  const root = mkdtempSync(join(tmpdir(), "design-sync-"));
  dirs.push(root);
  mkdirSync(join(root, "canvas"));
  writeFileSync(join(root, "canvas", "canvas.json"), JSON.stringify(CANVAS));
  for (const [n, body] of Object.entries(boards)) writeFileSync(join(root, "canvas", n), body);
  if (readme) writeFileSync(join(root, "README.md"), renderReadme(CANVAS, {}));
  if (source) writeFileSync(join(root, "SOURCE.json"), JSON.stringify(source));
  return root;
}

describe("design-sync", () => {
  it("passes a complete design folder and warns about missing pictures", () => {
    const { errors, warnings } = check(readDesign(fixture()));
    expect(errors).toEqual([]);
    expect(warnings).toEqual(["A.dc.html has no picture yet (design/png/drafts/A.png)"]);
  });

  it("fails a stale README, a missing board file and a stray file", () => {
    const d = readDesign(fixture({ boards: { "B.dc.html": "x" }, readme: false }));
    expect(check(d).errors).toEqual([
      "board A.dc.html is in canvas.json but design/canvas/A.dc.html is missing",
      "design/canvas/B.dc.html is not a board in canvas.json",
      "design/README.md is stale: run node scripts/design-sync.mjs",
    ]);
  });

  it("renders boards and notes into the README", () => {
    const md = renderReadme(CANVAS, {});
    expect(md).toContain("| Board A | 100×50 | [A.dc.html](canvas/A.dc.html) | not exported yet |");
    expect(md).toContain("> A note\n> line two");
    expect(md).not.toContain("View the live canvas");
    expect(renderReadme(CANVAS, {}, "https://example.com/c")).toContain(
      "**View the live canvas:** https://example.com/c",
    );
  });

  it("escapes pipes and backslashes in board titles", () => {
    const canvas = { ...CANVAS, boards: { "A.dc.html": { ...CANVAS.boards["A.dc.html"], title: "a|b\\c" } } };
    expect(renderReadme(canvas, {})).toContain("| a\\|b\\\\c | 100×50 |");
  });

  it("says which side moved since the last sync", () => {
    const files = { "A.dc.html": sha256("<p>a</p>"), "canvas.json": sha256(JSON.stringify(CANVAS)) };
    const synced = readDesign(fixture({ source: { canvasVersion: "v1", files } }));
    expect(status(synced, "v1").action).toBe("in sync");
    expect(status(synced, "v2").action).toMatch(/^the canvas has edits/);
    const edited = readDesign(fixture({ boards: { "A.dc.html": "<p>b</p>" }, source: { canvasVersion: "v1", files } }));
    expect(status(edited, "v1")).toMatchObject({ repoChanged: ["A.dc.html"], canvasMoved: false });
    expect(status(edited, "v2").action).toMatch(/^both moved/);
  });
});
