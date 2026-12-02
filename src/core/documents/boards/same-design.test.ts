import { describe, expect, it } from "vitest";
import { editsDelta } from "./edits-delta.js";
import { comparableBoard, sameDesign } from "./same-design.js";

const board = (base: string, edits: string | null, body: string) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Home</title>\n` +
  `<style data-wardby-base>${base}</style>\n` +
  (edits === null ? "" : `<style data-wardby-edits>${edits}</style>\n`) +
  `</head>\n<body>${body}</body>\n</html>\n`;

const BASE =
  ".card{padding:20px;border-radius:8px}.row{display:grid;gap:20px;grid-template-columns:auto 1fr}.unused{color:red}" +
  "@media (max-width: 768px){.card{padding:15px}}.foot{color:#999}";
const WRITTEN = board(
  BASE,
  null,
  `<div class="card"><p style="margin: 0 0 5px 0; color: #666;">Points</p><div class="row">x</div></div>`,
);
// The editor's printout of the same board: ids for inline styles, the base rules it uses copied (at-rules last), and
// one rule's declarations in another order.
const PRINTED = board(
  BASE,
  ".card{padding:20px;border-radius:8px;}.row{display:grid;grid-template-columns:auto 1fr;gap:20px;}.foot{color:#999;}" +
    "#igvhl{margin:0 0 5px 0;color:#666;}@media (max-width: 768px){.card{padding:15px;}}",
  `<div class="card"><p id="igvhl">Points</p><div class="row">x</div></div>`,
);

describe("sameDesign", () => {
  it("takes the editor's printout of a board for the board as written", () => {
    expect(comparableBoard(PRINTED)).toBe(comparableBoard(WRITTEN));
    expect(
      sameDesign(
        { "boards/home.html": WRITTEN, "manifest.json": "{}" },
        { "boards/home.html": PRINTED, "manifest.json": "{}" },
      ),
    ).toBe(true);
    // Nor is the printout stored as a delta (edits-delta.ts): the rules that differ, and an empty rule for each
    // base rule it leaves out.
    const css = /<style data-wardby-edits>([\s\S]*?)<\/style>/.exec(PRINTED)![1];
    const delta = editsDelta(BASE, css);
    expect(delta).toContain(".unused{}");
    const stored = PRINTED.replace(css, delta);
    expect(comparableBoard(stored)).toBe(comparableBoard(WRITTEN));
    expect(comparableBoard(stored.replace(".unused{}", ".unused{color:blue}"))).not.toBe(comparableBoard(WRITTEN));
    // An empty edits block is no change either.
    expect(comparableBoard(board(BASE, "", "<p>x</p>"))).toBe(comparableBoard(board(BASE, null, "<p>x</p>")));
  });

  it("still sees a real edit: a style, a text, a new rule, or a reordering that matters", () => {
    const edited = [
      PRINTED.replace("color:#666;}", "color:#333;}"),
      PRINTED.replace(">Points<", ">Points earned<"),
      PRINTED.replace(".foot{color:#999;}", ".foot{color:#999;}.card h2{margin:0;}"),
      PRINTED.replace(".foot{color:#999;}", ".foot{color:#999;font-weight:600;}"),
    ];
    for (const html of edited) expect(comparableBoard(html)).not.toBe(comparableBoard(WRITTEN));
    // A shorthand and its own longhand keep their order: swapping them changes the page.
    const a = board("", ".x{margin:0;margin-top:5px}", "<p class=x>x</p>");
    const b = board("", ".x{margin-top:5px;margin:0}", "<p class=x>x</p>");
    expect(comparableBoard(a)).not.toBe(comparableBoard(b));
  });

  it("keeps an id that something else names, and compares other files exactly", () => {
    const linked = PRINTED.replace(`<div class="row">`, `<a href="#igvhl">to points</a><div class="row">`);
    const written = WRITTEN.replace(`<div class="row">`, `<a href="#igvhl">to points</a><div class="row">`);
    expect(comparableBoard(linked)).not.toBe(comparableBoard(written));
    expect(sameDesign({ "manifest.json": "{}" }, { "manifest.json": '{"a":1}' })).toBe(false);
    expect(sameDesign({ "boards/a.html": WRITTEN }, { "boards/b.html": WRITTEN })).toBe(false);
  });
});
