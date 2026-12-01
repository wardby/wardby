/**
 * The editor's edits layer holds only the rules that differ from the base layer (edits-delta.ts). In a real
 * browser, with the real editor: a board saved and loaded again looks the same (every element's computed style),
 * whether its edits layer is a delta or an older board's full copy, and a full copy becomes a delta on the next
 * save. Skipped without Playwright's Chromium.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cssRuleList, editsDelta } from "../core/documents/boards/edits-delta.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = join(here, "../..");
const coffeeDir = join(repo, "src/core/documents/boards/fixtures/coffee");
const coffee = (): Record<string, string> => {
  const files: Record<string, string> = { "manifest.json": readFileSync(join(coffeeDir, "manifest.json"), "utf8") };
  for (const f of readdirSync(join(coffeeDir, "boards")))
    files[`boards/${f}`] = readFileSync(join(coffeeDir, "boards", f), "utf8");
  return files;
};
const one = (board: string): Record<string, string> => ({
  "manifest.json": JSON.stringify({ title: "T", boards: [{ id: "b", name: "B", file: "boards/b.html", width: 1280 }] }),
  "boards/b.html": board,
});

const ENTRY = `
import { createBoardsEditor } from "./boards-editor.js";
let boards = null;
const styles = () => {
  const win = boards.canvasWindow();
  const root = boards.root();
  // The board's elements (GrapesJS keeps a <style> per rule in the canvas too; those are not the board).
  return [root, ...root.querySelectorAll("*")].map((el) => {
    const cs = win.getComputedStyle(el);
    let out = el.tagName;
    for (let i = 0; i < cs.length; i++) out += ";" + cs[i] + ":" + cs.getPropertyValue(cs[i]);
    return out;
  });
};
window.ed = {
  async open(files, board) {
    const root = document.getElementById("canvas");
    root.innerHTML = "";
    const panel = () => document.createElement("div");
    boards = createBoardsEditor({ container: root, panels: { layers: panel(), styles: panel(), selectors: panel(), traits: panel() }, files, editable: true });
    await boards.ready;
    boards.selectBoard(board);
  },
  styles,
  rules() { return boards.editor.Css.getAll().map((r) => r.toCSS() || r.selectorsToString() + "{}"); },
  css() { return boards.editor.getCss({ component: boards.editor.getWrapper() }) ?? ""; },
  changed() { return boards.changedFiles(); },
  /** Sets one property on the first rule with that property and a class selector, outside media. */
  restyle(prop, value) {
    const rule = boards.editor.Css.getAll().find((r) => !r.get("mediaText") && r.selectorsToString().startsWith(".") && r.getStyle()[prop] !== undefined);
    rule.setStyle({ ...rule.getStyle(), [prop]: value });
    return rule.selectorsToString();
  },
  addRule(cls, style) { boards.editor.Css.getAll().add([{ selectors: [cls], style }]); },
  ruleStyles(sel) { return boards.editor.Css.getAll().filter((r) => r.selectorsToString() === sel && !r.get("mediaText")).map((r) => r.getStyle()); },
  parse(css) { return boards.editor.Parser.parseCss(css); },
};
`;

let js = "";
let browser: Browser;
let page: Page;
type Ed = {
  open(files: Record<string, string>, board: string): Promise<void>;
  styles(): string[];
  css(): string;
  changed(): Record<string, string | null>;
  restyle(prop: string, value: string): string;
  addRule(cls: string, style: Record<string, string>): void;
  ruleStyles(sel: string): Record<string, string>[];
  parse(css: string): { selectors?: unknown[]; style?: Record<string, string> }[];
};
/** Calls the page's `ed` helper (arguments as JSON). */
const call = <K extends keyof Ed>(method: K, ...args: Parameters<Ed[K]>): Promise<Awaited<ReturnType<Ed[K]>>> =>
  page.evaluate(`ed.${method}(...${JSON.stringify(args)})`);
const open = async (files: Record<string, string>, board: string) => {
  const errors: string[] = [];
  const onError = (e: Error) => errors.push(e.message);
  page.on("pageerror", onError);
  await call("open", files, board);
  page.off("pageerror", onError);
  expect(errors).toEqual([]);
};
/** Every element's computed style, once the canvas has settled. */
const styles = async () => {
  let last: string[] = [];
  await expect
    .poll(async () => {
      const now = await call("styles");
      const same = JSON.stringify(now) === JSON.stringify(last);
      last = now;
      return same && now.length > 0;
    })
    .toBe(true);
  return last;
};
const editsOf = (text: string) => /<style data-wardby-edits>([\s\S]*?)<\/style>/.exec(text)?.[1] ?? "";
const baseOf = (text: string) => /<style data-wardby-base>([\s\S]*?)<\/style>/.exec(text)?.[1] ?? "";
const withEdits = (text: string, edits: string) =>
  text.replace(/<style data-wardby-edits>[\s\S]*?<\/style>/, `<style data-wardby-edits>${edits}</style>`);

describe.skipIf(!existsSync(chromium.executablePath()))("the editor stores only the edits that differ", () => {
  beforeAll(async () => {
    const out = await build({
      stdin: { contents: ENTRY, resolveDir: join(repo, "src/web/app"), loader: "ts", sourcefile: "delta-entry.ts" },
      bundle: true,
      format: "iife",
      platform: "browser",
      target: ["es2022"],
      write: false,
      tsconfig: join(repo, "src/web/app/tsconfig.json"),
      loader: { ".css": "empty" },
      define: { "process.env.NODE_ENV": '"production"' },
      logLevel: "silent",
    });
    js = out.outputFiles[0].text;
    browser = await chromium.launch();
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
  });
  beforeAll(async () => {
    page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
    await page.setContent(
      '<!doctype html><html><body><div id="canvas" style="width:1200px;height:800px"></div></body></html>',
    );
    await page.addScriptTag({ content: js });
  }, 30_000);

  for (const id of ["home", "menu", "about", "visit"]) {
    it(`coffee/${id}: one style change saves that rule (and what it needs), and reloads looking the same`, async () => {
      const files = coffee();
      const file = `boards/${id}.html`;
      await open(files, id);
      const sel = await call("restyle", "letter-spacing", "3px");
      const edited = await styles();
      const text = (await call("changed"))[file]!;
      const full = await call("css");
      const base = baseOf(text);
      const edits = editsOf(text);
      expect(edits).toBe(editsDelta(base, full));
      // The changed rule and what the cascade needs with it (edits-delta.ts), not every rule: the unchanged
      // :root rule, for one, stays in the base layer only.
      const kept = cssRuleList(edits).filter((r) => r.props.length);
      expect(kept.length).toBeLessThan(cssRuleList(full).length);
      expect(kept.find((r) => r.key.startsWith(`${sel}@@`))?.props).toContainEqual(["letter-spacing", "3px"]);
      expect(edits).not.toContain("--cream:");
      // Loaded again, from the delta and from the same version as an older board would store it (a full copy).
      await open({ ...files, [file]: text }, id);
      const again = await styles();
      expect(again).toEqual(edited);
      await open({ ...files, [file]: withEdits(text, full) }, id);
      expect(await styles()).toEqual(edited);
    }, 60_000);
  }

  it("an older board with a full-copy edits layer loads the same, and its next save writes a delta", async () => {
    const files = coffee();
    await open(files, "home");
    const asWritten = await styles();
    const full = await call("css");
    expect(full).toContain("--cream:");
    // The editor's whole CSS as the edits layer: how boards were saved before.
    const text = files["boards/home.html"]
      .replace("<style>", "<style data-wardby-base>")
      .replace("</style>", `</style>\n<style data-wardby-edits>${full}</style>`);
    await open({ ...files, "boards/home.html": text }, "home");
    expect(await styles()).toEqual(asWritten);
    // Loading saves nothing; the next change saves a delta (no copy of the unchanged :root rule).
    expect(await call("changed")).toEqual({});
    await call("restyle", "letter-spacing", "3px");
    const saved = (await call("changed"))["boards/home.html"]!;
    expect(editsOf(saved)).toBe(editsDelta(baseOf(saved), await call("css")));
    expect(editsOf(saved)).not.toContain("--cream:");
    expect(editsOf(saved)).toContain("letter-spacing:3px");
  }, 60_000);

  it("keeps a second rule the editor added for a selector the base styles, through a save and a reload", async () => {
    const board =
      '<!doctype html><html lang="en"><head><title>B</title><style>.card{color:red}' +
      "@media (max-width:480px){.m{color:blue}}.card{padding:4px}</style></head>" +
      '<body><div class="card m">Hi</div><p class="other">x</p></body></html>';
    await open(one(board), "b");
    await call("addRule", "card", { "margin-top": "7px", color: "green" });
    const edited = await styles();
    expect(edited.join()).toContain("margin-top:7px");
    const text = (await call("changed"))["boards/b.html"]!;
    await open(one(text), "b");
    expect(await styles()).toEqual(edited);
    expect(await call("ruleStyles", ".card")).toEqual([
      { color: "red" },
      { padding: "4px" },
      { "margin-top": "7px", color: "green" },
    ]);
  }, 60_000);

  it("an edits rule with no declarations empties its base rule, so it does not come back", async () => {
    // GrapesJS's parser gives an empty rule its selectors, so the loader can match it.
    const [def] = await call("parse", ".gone{}");
    expect(def?.selectors).toEqual(["gone"]);
    const board =
      '<!doctype html><html lang="en"><head><title>B</title><style data-wardby-base>.x{color:red}.y{margin:0}</style>' +
      '<style data-wardby-edits>.x{}</style></head><body><p class="x y">Hi</p></body></html>';
    await open(one(board), "b");
    expect(await call("ruleStyles", ".x")).toEqual([{}]);
    const before = await styles();
    await call("restyle", "margin", "2px");
    const text = (await call("changed"))["boards/b.html"]!;
    expect(editsOf(text)).toBe(".y{margin:2px;}.x{}");
    await open(one(text), "b");
    expect(await call("ruleStyles", ".x")).toEqual([{}]);
    // The base layer still renders it: the canvas shows what a browser shows for the file.
    expect(before.join()).toContain("color:rgb(255, 0, 0)");
  }, 60_000);
});
