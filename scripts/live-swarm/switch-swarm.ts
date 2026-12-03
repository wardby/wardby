// Page-switch swarm: six people in real (headless) browsers move between the documents and designs
// of one plan set through the plan rail (sometimes back/forward), and on each page measure when the page paints, when
// its title, content and editor first show, and whether a frame after the first paint showed #app empty. Right after
// the editor is ready they type a marker into the content; at the end every marker must be kept exactly once and no
// block or board doubled. SWITCH_JOIN=normal|slow|fail: slow holds the live WebSocket's server messages for 1-3 s per
// page, fail closes it so the page falls back to saving versions. See README.md ("Page switches").
import "../../src/env.js";
import { readFileSync, writeFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { chromium, type Page } from "playwright";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { loadVersionFiles } from "../../src/core/documents/files.js";
import { liveDocToMarkdown, normalMarkdown } from "../../src/core/documents/live/markdown.js";
import { boardMaps, htmlOf } from "../../src/core/documents/boards/live/model.js";
import { isBuilt, liveManifest } from "../../src/core/documents/boards/live/design-doc.js";
import { fileParts } from "../../src/core/documents/boards/live/merge.js";
import { writeBoard } from "../../src/core/documents/boards/live/writer.js";

import { BASE, HOST, OUT, stripTags, finish, guardTarget } from "./config.js";
guardTarget();
const { pages, people } = JSON.parse(readFileSync(`${OUT}/switch.json`, "utf8")) as {
  pages: { id: string; kind: "document" | "design"; title: string; path: string }[];
  people: Record<string, string>;
};
const SECONDS = Number(process.env.SWARM_SECONDS ?? 120);
const MODE = (process.env.SWITCH_JOIN ?? "normal") as "normal" | "slow" | "fail";
if (!["normal", "slow", "fail"].includes(MODE)) throw new Error(`SWITCH_JOIN must be normal, slow or fail`);
const EDITOR_TIMEOUT_MS = 15000;
const DOC_BLOCKS = ".editor .ProseMirror p, .editor .ProseMirror li, .editor .ProseMirror h1, .editor .ProseMirror h2";
const DESIGN_TEXT = "main h1, main h2, main h3, main p, main li";
const db = createPrismaClient();
const t0 = Date.now();
const log = (who: string, s: string) =>
  console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s ${who.padEnd(5)} ${s}`);
let seed = { normal: 17, slow: 23, fail: 29 }[MODE];
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

// What each page shows first: its title, and a phrase from the start of its content (designs: Home's heading).
const original: Record<string, { markdown?: string; files?: Record<string, string> }> = {};
const cfg: Record<string, { kind: string; title: string; phrase: string }> = {};
for (const p of pages) {
  const v = await db.documentVersion.findFirstOrThrow({
    where: { documentId: p.id, number: 1 },
    select: { id: true, markdown: true },
  });
  if (p.kind === "document") {
    original[p.id] = { markdown: v.markdown ?? "" };
    const firstPara = (v.markdown ?? "").split("\n\n").find((b) => b.trim() && !b.startsWith("#")) ?? "";
    cfg[p.id] = { kind: p.kind, title: p.title, phrase: firstPara.slice(0, 24) };
  } else {
    const files = await loadVersionFiles(db, v.id);
    original[p.id] = { files };
    // A <br> shows as a line break in the page (innerText), so read it as a space here too (SWARM_BR test data).
    const h1 =
      new JSDOM(files["boards/home.html"].replace(/<br\s*\/?>/gi, " ")).window.document.querySelector("h1")
        ?.textContent ?? "";
    cfg[p.id] = { kind: p.kind, title: p.title, phrase: h1.replace(/\s+/g, " ").trim().slice(0, 24) };
  }
}

// ---- in-page sampler: one sample per animation frame from the start of each page, on the page's own clock ----
// Plain JavaScript in a string: tsx would add name helpers to a function the browser does not have.
const SAMPLER = `(() => {
  const conf = __CONF__;
  const info = conf[location.pathname.split("/")[2] || ""];
  if (!info) return;
  const S = { frames: 0, blank: [], titleAt: null, contentAt: null, editorAt: null, firstFrameAt: null, bf: false,
    timeOrigin: performance.timeOrigin };
  window.__sw = S;
  addEventListener("pageshow", (e) => { if (e.persisted) S.bf = true; });
  function tick(ts) {
    S.frames++;
    if (S.firstFrameAt === null) S.firstFrameAt = ts;
    const app = document.getElementById("app");
    let blank = true;
    if (app) {
      const txt = app.innerText || "";
      const ifr = app.querySelector("iframe.gjs-frame");
      blank = !txt.trim() && !app.querySelector("iframe");
      const t = app.querySelector(".title");
      if (S.titleAt === null && t && t.textContent === info.title) S.titleAt = ts;
      if (S.contentAt === null) {
        let shown = txt;
        // Any same-origin frame in #app: the GrapesJS canvas, or a static board preview drawn before it.
        for (const f of Array.from(app.querySelectorAll("iframe"))) {
          try { shown += (f.contentDocument && f.contentDocument.body && f.contentDocument.body.innerText) || ""; } catch (e) {}
        }
        if (shown.replace(/\\s+/g, " ").includes(info.phrase)) S.contentAt = ts;
      }
      if (S.editorAt === null) {
        const d = ifr && ifr.contentDocument;
        const ready = info.kind === "document"
          ? !!app.querySelector(".editor .ProseMirror[contenteditable=true]")
          : !!(d && d.readyState === "complete" && d.body && d.body.querySelector("h1, h2, p")) && !app.querySelector(".canvas-preview");
        if (ready) S.editorAt = ts;
      }
    }
    if (blank) S.blank.push(Math.round(ts));
    if (ts < 20000 && !(S.editorAt !== null && ts > S.editorAt + 400)) requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
})();`.replace("__CONF__", JSON.stringify(cfg));

interface Nav {
  mode: string;
  who: string;
  kind: string;
  page: string;
  via: "rail" | "back" | "forward";
  bfcache: boolean;
  fp: number | null;
  fcp: number | null;
  firstFrame: number | null;
  /** When the server's response began (navigation timing): the part of first paint that is the server's. */
  responseStart: number | null;
  titleAt: number | null;
  contentAt: number | null;
  editorAt: number | null;
  blankAfterFp: number;
  blankSpanMs: number;
  stuck: boolean;
  navType: string;
  saveText: string;
}
interface Typed {
  who: string;
  page: string;
  kind: string;
  board: string;
  marker: string;
  delayMs: number;
  at: number;
  saveAfter: string;
  refused: boolean;
  /** Designs: the double-clicked element's id, the editing box's id, and ms from double-click to editing. */
  clickedId?: string;
  editedId?: string;
  editMs?: number | null;
  inClicked?: boolean;
  /** Designs: the clicked text box held a line break (<br>) when clicked. */
  hasBr?: boolean;
}
const navs: Nav[] = [];
const typed: Typed[] = [];
const problems: string[] = [];
const notes: string[] = [];
const skippedTypes: Record<string, number> = { document: 0, design: 0 };
let unloadPrompts = 0;

const browser = await chromium.launch();
async function join(who: string) {
  const [name, value] = people[who].split("=");
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addCookies([{ name, value, domain: HOST, path: "/" }]);
  await ctx.addInitScript(SAMPLER);
  const page = await ctx.newPage();
  const errors: string[] = [];
  let loads = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("load", () => loads++);
  page.on("dialog", (d) => {
    if (d.type() === "beforeunload") unloadPrompts++;
    void d.accept();
  });
  if (MODE === "slow") {
    await page.routeWebSocket(/\/d\/live\//, (ws) => {
      const server = ws.connectToServer();
      const holdMs = 1000 + Math.random() * 2000;
      let queue: (string | Buffer)[] | null = [];
      setTimeout(() => {
        for (const m of queue ?? []) ws.send(m);
        queue = null;
      }, holdMs);
      server.onMessage((m) => (queue ? queue.push(m) : ws.send(m)));
    });
  } else if (MODE === "fail") {
    await page.routeWebSocket(/\/d\/live\//, (ws) => {
      void ws.close({ code: 1011, reason: "swarm: live refused" });
    });
  }
  const start = pick(pages);
  await page.goto(`${BASE}/d/${start.id}`);
  await page.waitForFunction(
    () => (window as unknown as { __sw?: { editorAt: number | null } }).__sw?.editorAt != null,
    null,
    {
      timeout: 45000,
    },
  );
  return { who, page, errors, loads: () => loads, expectedLoads: 1, at: start.id, pos: 0, maxPos: 0, n: 0 };
}
type Person = Awaited<ReturnType<typeof join>>;
const idOf = (p: Page) => new URL(p.url()).pathname.split("/")[2] ?? "";
const kindOf = (id: string) => pages.find((p) => p.id === id)?.kind ?? "?";
const saveText = (p: Page) =>
  p
    .locator(".save")
    .first()
    .textContent({ timeout: 2000 })
    .then((t) => (t ?? "").trim())
    .catch(() => "");

async function measure(p: Page, prevOrigin: number) {
  return p.evaluate((prev) => {
    const S = (window as unknown as { __sw?: Record<string, unknown> }).__sw as
      | {
          blank: number[];
          titleAt: number | null;
          contentAt: number | null;
          editorAt: number | null;
          firstFrameAt: number | null;
          bf: boolean;
          timeOrigin: number;
        }
      | undefined;
    const paint = Object.fromEntries(performance.getEntriesByType("paint").map((e) => [e.name, e.startTime]));
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    const fp = paint["first-paint"] ?? null;
    // A sample is drawn in the frame that follows it: count blank samples from one frame before the first paint.
    const after = S && fp !== null ? S.blank.filter((t) => t >= fp - 17) : [];
    return {
      sameDocument: performance.timeOrigin === prev,
      bf: S?.bf ?? false,
      fp,
      fcp: paint["first-contentful-paint"] ?? null,
      firstFrame: S?.firstFrameAt ?? null,
      responseStart: nav ? nav.responseStart : null,
      titleAt: S?.titleAt ?? null,
      contentAt: S?.contentAt ?? null,
      editorAt: S?.editorAt ?? null,
      blankAfterFp: after.length,
      blankSpanMs: after.length ? after[after.length - 1] - after[0] + 16 : 0,
      navType: nav?.type ?? "?",
      timeOrigin: performance.timeOrigin,
    };
  }, prevOrigin);
}

/** Types a marker at the end of a block of the page's content; returns the board it went on, or null when skipped. */
type DesignClick = { clickedId: string; editMs: number | null; editedId: string; inClicked?: boolean; hasBr?: boolean };
/** Why a marker was not typed, by reason. */
const skipWhy: Record<string, number> = {};
const otherElementEdits: string[] = [];
/** Double-clicks that never started editing within 1500 ms (designs). */
const neverEditing: number[] = [];
async function typeMarker(
  p: Page,
  kind: string,
  marker: string,
  out: { design?: DesignClick; why?: string },
): Promise<string | null> {
  if (kind === "document") {
    const count = await p.locator(DOC_BLOCKS).count();
    if (!count) return null;
    const i = Math.floor(rnd() * count);
    await p
      .locator(DOC_BLOCKS)
      .nth(i)
      .evaluate((node) => {
        const doc = node.ownerDocument;
        const r = doc.createRange();
        r.selectNodeContents(node);
        r.collapse(false);
        const s = doc.getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        (node.closest("[contenteditable=true]") as HTMLElement | null)?.focus();
      });
    await p.keyboard.type(` ${marker}`, { delay: 35 });
    return "-";
  }
  const board = ((await p.locator(".boards li.on .pick .name").first().textContent({ timeout: 3000 })) ?? "").trim();
  const frame = p.frameLocator("iframe.gjs-frame");
  const els = frame.locator(DESIGN_TEXT);
  const count = Math.min(await els.count(), 12);
  if (!count) return null;
  const picked = els.nth(Math.floor(rnd() * count));
  // Pinned by its id (read before the click), never by position, so a canvas that changes under the click cannot
  // make the script follow another element.
  const pickedId = await picked.evaluate((node) => (node as HTMLElement).id).catch(() => "");
  const el = pickedId ? frame.locator(`[id="${pickedId}"]`).first() : picked;
  // The element double-clicked (its id, read before the click), and how long until editing starts (up to 1500 ms:
  // an early double-click is held and replayed once the board takes edits).
  const clickedId = await el.evaluate((node) => (node as HTMLElement).id).catch(() => "");
  const hasBr = await el.evaluate((node) => /<br\b/i.test((node as HTMLElement).innerHTML)).catch(() => false);
  const lastDesign: DesignClick = { clickedId, editMs: null, editedId: "", hasBr };
  out.design = lastDesign;
  const clickAt = Date.now();
  await el.dblclick({ timeout: 5000 }).catch(() => undefined);
  let editing = false;
  while (Date.now() - clickAt < 1500) {
    editing = await el.evaluate((node) => !!node.closest("[contenteditable=true]")).catch(() => false);
    if (editing) break;
    await p.waitForTimeout(25);
  }
  if (!editing) {
    // Did editing start somewhere else (the page's fault), or nowhere? Is the clicked element still there?
    const other = await frame
      .locator("[contenteditable=true]")
      .first()
      .evaluate((n) => (n as HTMLElement).id || n.localName, undefined, { timeout: 300 })
      .catch(() => "");
    const gone = pickedId
      ? (await frame
          .locator(`[id="${pickedId}"]`)
          .count()
          .catch(() => 0)) === 0
      : false;
    out.why = other
      ? "double-click started editing in another element"
      : gone
        ? "double-clicked element gone (canvas re-made)"
        : "double-click never started editing (1500 ms)";
    if (other) otherElementEdits.push(`${pickedId} -> ${other}`);
    return null;
  }
  lastDesign.editMs = Date.now() - clickAt;
  lastDesign.editedId = await el
    .evaluate((node) => ((node.closest("[contenteditable=true]") ?? node) as HTMLElement).id)
    .catch(() => "");
  await el.evaluate((node) => {
    const box = (node.closest("[contenteditable=true]") ?? node) as HTMLElement;
    const r = node.ownerDocument.createRange();
    r.selectNodeContents(box);
    r.collapse(false);
    const s = node.ownerDocument.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  });
  await p.keyboard.type(` ${marker}`, { delay: 35 });
  await p.waitForTimeout(300);
  await frame
    .locator("body")
    .click({ position: { x: 3, y: 3 } })
    .catch(() => undefined);
  await p.waitForTimeout(150);
  // Did the marker land in the element that was double-clicked (as the canvas shows it after closing the box)?
  if (lastDesign.clickedId)
    lastDesign.inClicked = await frame
      .locator(`[id="${lastDesign.clickedId}"]`)
      .first()
      .textContent({ timeout: 1000 })
      .then((t) => (t ?? "").includes(marker))
      .catch(() => false);
  return board;
}

async function step(person: Person) {
  const { page: p, who } = person;
  const here = idOf(p);
  const roll = rnd();
  let via: Nav["via"] = "rail";
  const prev = await p.evaluate(() => performance.timeOrigin);
  // Back/Forward only within this person's own history (never back past the first page to about:blank).
  if (roll < 0.1 && person.pos > 0) {
    via = "back";
    await p.goBack({ waitUntil: "commit", timeout: 15000 });
    person.pos--;
  } else if (roll < 0.17 && person.pos < person.maxPos) {
    via = "forward";
    await p.goForward({ waitUntil: "commit", timeout: 15000 });
    person.pos++;
  } else {
    const target = pick(pages.filter((x) => x.id !== here));
    await p.keyboard.press("Escape").catch(() => undefined);
    await p.locator(`a.plan-chip[href^="/d/${target.id}"]`).first().click({ timeout: 8000 });
    await p.waitForURL((u) => u.pathname === `/d/${target.id}`, { waitUntil: "commit", timeout: 15000 });
    person.pos++;
    person.maxPos = person.pos;
  }
  person.n++;
  const id = idOf(p);
  const kind = kindOf(id);
  const ready = await p
    .waitForFunction(
      (o) => {
        const S = (window as unknown as { __sw?: { editorAt: number | null; timeOrigin: number } }).__sw;
        return !!S && (S.editorAt != null || S.timeOrigin === o);
      },
      prev,
      { timeout: EDITOR_TIMEOUT_MS },
    )
    .then(() => true)
    .catch(() => false);
  // Type right after the editor is ready: immediately a third of the time, else within 300 ms.
  const delayMs = rnd() < 0.33 ? 0 : Math.floor(rnd() * 300);
  const m = await measure(p, prev);
  if (m.sameDocument || m.bf) {
    navs.push({ ...emptyNav(who, kind, id, via), bfcache: true });
    log(who, `${via} -> ${kind} ${id.slice(-6)} (restored from the back/forward cache)`);
  } else {
    person.expectedLoads++;
    if (!ready) {
      const state = await p
        .evaluate(() => (document.getElementById("app")?.innerText ?? "").trim().slice(0, 80))
        .catch(() => "?");
      problems.push(
        `${who}: ${kind} ${id} had no editor ${EDITOR_TIMEOUT_MS / 1000} s after ${via} (#app: ${JSON.stringify(state)})`,
      );
    }
    if (delayMs) await p.waitForTimeout(delayMs);
    const marker = `P${who.slice(1)}x${person.n}`;
    const out: { design?: DesignClick; why?: string } = {};
    const board = ready
      ? await typeMarker(p, kind, marker, out).catch((e: Error) => {
          out.why ??= `error: ${e.message.split("\n")[0].slice(0, 60)}`;
          return null;
        })
      : null;
    if (!ready) out.why = "no editor";
    const lastDesign = out.design ?? null;
    let after = "";
    if (board !== null) {
      // Wait for a saving page to finish (the fallback saves versions; live is "Live" at once).
      for (let i = 0; i < 40; i++) {
        after = await saveText(p);
        if (!/Saving|Unsaved/.test(after)) break;
        await p.waitForTimeout(250);
      }
      const refused = await p
        .locator(".save.bad")
        .count()
        .then((c) => c > 0)
        .catch(() => false);
      typed.push({
        who,
        page: id,
        kind,
        board,
        marker,
        delayMs,
        at: Date.now(),
        saveAfter: after,
        refused,
        ...(lastDesign
          ? {
              clickedId: lastDesign.clickedId,
              editedId: lastDesign.editedId,
              editMs: lastDesign.editMs,
              inClicked: lastDesign.inClicked,
              hasBr: lastDesign.hasBr,
            }
          : {}),
      });
    } else {
      skippedTypes[kind] = (skippedTypes[kind] ?? 0) + 1;
      if (lastDesign && lastDesign.editMs === null) neverEditing.push(Date.now() - t0);
      const why = `${kind}: ${out.why ?? "no text element / no board name"}`;
      skipWhy[why] = (skipWhy[why] ?? 0) + 1;
    }
    const m2 = await measure(p, prev);
    navs.push({
      mode: MODE,
      who,
      kind,
      page: id,
      via,
      bfcache: false,
      fp: m2.fp,
      fcp: m2.fcp,
      firstFrame: m2.firstFrame,
      responseStart: m2.responseStart,
      titleAt: m2.titleAt,
      contentAt: m2.contentAt,
      editorAt: m2.editorAt,
      blankAfterFp: m2.blankAfterFp,
      blankSpanMs: m2.blankSpanMs,
      stuck: !ready,
      navType: m2.navType,
      saveText: after || (await saveText(p)),
    });
    const r = (x: number | null) => (x === null ? "-" : String(Math.round(x)));
    log(
      who,
      `${via} -> ${kind} ${id.slice(-6)}: fp ${r(m2.fp)} fcp ${r(m2.fcp)} title ${r(m2.titleAt)} content ${r(m2.contentAt)} editor ${r(m2.editorAt)} blank ${m2.blankAfterFp}` +
        (board !== null ? `; typed ${marker} after ${delayMs} ms (${after})` : "; no marker"),
    );
  }
  await p.waitForTimeout(300 + rnd() * 1200);
}
function emptyNav(who: string, kind: string, page: string, via: Nav["via"]): Nav {
  return {
    mode: MODE,
    who,
    kind,
    page,
    via,
    bfcache: false,
    fp: null,
    fcp: null,
    firstFrame: null,
    responseStart: null,
    titleAt: null,
    contentAt: null,
    editorAt: null,
    blankAfterFp: 0,
    blankSpanMs: 0,
    stuck: false,
    navType: "",
    saveText: "",
  };
}

const crew: Person[] = [];
for (const who of Object.keys(people)) crew.push(await join(who));
log("all", `${crew.length} people in (${MODE})`);
const end = Date.now() + SECONDS * 1000;
await Promise.all(
  crew.map(async (person) => {
    while (Date.now() < end) {
      await step(person).catch((e: Error) => {
        log(person.who, `step skipped: ${e.message.split("\n")[0].slice(0, 100)}`);
        notes.push(`${person.who}: step skipped: ${e.message.split("\n")[0].slice(0, 100)}`);
      });
    }
  }),
);
log("all", "stop; quiet for 20 s");
for (const { page } of crew) await page.keyboard.press("Escape").catch(() => undefined);
await new Promise((r) => setTimeout(r, 20000));

// ---- checks ----
const text = (html: string) => {
  const b = new JSDOM(`<body>${html}</body>`).window.document.body;
  for (const st of Array.from(b.querySelectorAll("style, script"))) st.remove();
  return b.textContent!.replace(/\s+/g, " ").trim();
};
const blocksOf = (html: string) =>
  Array.from(new JSDOM(`<body>${html}</body>`).window.document.body.querySelectorAll("h1, h2, h3, p, li")).map((e) =>
    (e.textContent ?? "").replace(/\s+/g, " ").trim(),
  );
const occurrences = (s: string, m: string) => (s.match(new RegExp(`${m}(?!\\d)`, "g")) ?? []).length;
const interleaved = (s: string, m: string) => {
  for (let st = s.indexOf(m[0]); st >= 0; st = s.indexOf(m[0], st + 1)) {
    let i = 1;
    let j = st + 1;
    while (i < m.length && j < s.length && j - st < m.length * 2 + 2) {
      if (s[j] === m[i]) i++;
      j++;
    }
    if (i === m.length) return true;
  }
  return false;
};
/** Original blocks each start once (or as often as before) in `now`: more = doubled, fewer = missing. */
function doubledBlocks(label: string, before: string[], now: string[]) {
  const key = (s: string) => s.replace(/\s?P\d+x\d+/g, "").slice(0, 28);
  const count = (xs: string[]) =>
    xs.reduce((m, x) => m.set(key(x), (m.get(key(x)) ?? 0) + 1), new Map<string, number>());
  const [b, n] = [count(before.filter((x) => x.trim())), count(now.filter((x) => x.trim()))];
  for (const [k, c] of b) {
    const got = [...n].filter(([nk]) => nk.startsWith(k.slice(0, 20))).reduce((s, [, v]) => s + v, 0);
    if (got > c) problems.push(`${label}: block "${k}" appears ${got} times (was ${c}): doubled`);
    if (got < c) problems.push(`${label}: block "${k}" appears ${got} times (was ${c}): missing`);
  }
}
const finalText: Record<string, Record<string, string>> = {}; // page -> board ("-" for documents) -> text
let liveCopies = 0;
const liveDocs: Record<string, Y.Doc> = {};
for (const pg of pages) {
  const row = await db.documentLiveState.findUnique({ where: { documentId: pg.id } });
  const latest = await db.documentVersion.findFirstOrThrow({
    where: { documentId: pg.id },
    orderBy: { number: "desc" },
    select: { id: true, number: true, markdown: true },
  });
  // Fail mode never joins live: the saved versions are the document (a live row would be from before the run).
  const live = row && MODE !== "fail" ? new Y.Doc() : null;
  if (live && row) Y.applyUpdate(live, new Uint8Array(row.state as Buffer));
  if (live) liveCopies++;
  if (live) liveDocs[pg.id] = live;
  if (pg.kind === "document") {
    const md = live ? liveDocToMarkdown(live) : (latest.markdown ?? "");
    if (live && normalMarkdown(latest.markdown ?? "") !== normalMarkdown(md))
      problems.push(`${pg.path}: saved v${latest.number} differs from the live copy`);
    finalText[pg.id] = { "-": md };
    const lines = (s: string) => s.split("\n").map((l) => l.replace(/^[#\-*\s]+/, "").trim());
    doubledBlocks(pg.path, lines(original[pg.id].markdown ?? ""), lines(md));
  } else {
    const saved = await loadVersionFiles(db, latest.id);
    const ids = ["home", "menu", "about", "visit"];
    finalText[pg.id] = {};
    if (live) {
      const boards = liveManifest(live).boards.map((b) => b.id);
      if (boards.length !== new Set(boards).size || boards.length !== 4)
        problems.push(`${pg.path}: live boards ${JSON.stringify(boards)}`);
    }
    for (const id of ids) {
      const name = id[0].toUpperCase() + id.slice(1);
      const body =
        live && isBuilt(live, id)
          ? writeBoard(boardMaps(live, id)).body
          : fileParts(saved[`boards/${id}.html`]).bodyHtml;
      if (live && isBuilt(live, id) && text(fileParts(saved[`boards/${id}.html`]).bodyHtml) !== text(body))
        problems.push(`${pg.path} ${name}: saved v${latest.number} differs from the live copy`);
      finalText[pg.id][name] = body;
      doubledBlocks(
        `${pg.path} ${name}`,
        blocksOf(fileParts(original[pg.id].files![`boards/${id}.html`]).bodyHtml),
        blocksOf(body),
      );
    }
  }
}
// Each page now shows an editor, and (live) the same text as the live copy.
for (const { who, page } of crew) {
  const id = idOf(page);
  const kind = kindOf(id);
  const S = await page
    .evaluate(() => (window as unknown as { __sw?: { editorAt: number | null } }).__sw?.editorAt ?? null)
    .catch(() => null);
  if (S === null) problems.push(`${who}: final page ${kind} ${id} shows no editor`);
  if (MODE === "fail") continue;
  if (!finalText[id]) {
    problems.push(`${who}: final page ${page.url()} is not a page of the set`);
    continue;
  }
  if (kind === "document") {
    const shown = await page.locator(".editor .ProseMirror").evaluate((node) => {
      const copy = node.cloneNode(true) as HTMLElement;
      for (const c of Array.from(copy.querySelectorAll('[class*="caret"], [class*="cursor"]'))) c.remove();
      return copy.textContent ?? "";
    });
    const live = finalText[id]["-"].replace(/^[#\-*]+ /gm, "").replace(/[*_`]/g, "");
    if (shown.replace(/\s+/g, "") !== live.replace(/\s+/g, ""))
      problems.push(`${who}'s editor (${id}) differs from the live copy`);
  } else {
    const board = ((await page.locator(".boards li.on .pick .name").first().textContent()) ?? "").trim();
    const canvas = await page.frameLocator("iframe.gjs-frame").locator("body").innerHTML();
    if (finalText[id][board] !== undefined && text(canvas) !== text(finalText[id][board]))
      problems.push(`${who}'s canvas (${id} ${board}) differs from the live copy`);
  }
}
/** Whether `s` is a merge (shuffle keeping each one's order) of `a` and `b`. */
function isMerge(s: string, a: string, b: string): boolean {
  const ok: boolean[][] = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(false));
  ok[0][0] = true;
  for (let i = 0; i <= a.length; i++)
    for (let j = 0; j <= b.length; j++) {
      if (i > 0 && ok[i - 1][j] && a[i - 1] === s[i + j - 1]) ok[i][j] = true;
      if (j > 0 && ok[i][j - 1] && b[j - 1] === s[i + j - 1]) ok[i][j] = true;
    }
  return ok[a.length][b.length];
}
/**
 * Same-spot typing, strictly: a stretch of the text is an exact merge of this marker and another person's marker
 * typed on the same page within 5 s (both with their leading space). The older loose test (characters in order in
 * a short window) could count a lost marker as kept when other markers sat nearby.
 */
function mergedWithConcurrent(text: string, t: Typed): boolean {
  const a = ` ${t.marker}`;
  return typed.some((o) => {
    if (o === t || o.page !== t.page || o.who === t.who || Math.abs(o.at - t.at) > 5000) return false;
    const b = ` ${o.marker}`;
    for (let st = 0; st + a.length + b.length <= text.length; st++)
      if (isMerge(text.slice(st, st + a.length + b.length), a, b)) return true;
    return false;
  });
}
let kept = 0;
let interleavedCount = 0;
const lost: Typed[] = [];
const refusedLost: Typed[] = [];
const duplicated: string[] = [];
for (const t of typed) {
  const own = t.kind === "document" ? finalText[t.page]["-"] : text(finalText[t.page][t.board] ?? "");
  const n = occurrences(own, t.marker);
  if (n > 1) duplicated.push(`${t.marker} (${n}x on ${t.kind} ${t.page} ${t.board})`);
  const elsewhere = Object.entries(finalText).flatMap(([pid, bs]) =>
    Object.entries(bs)
      .filter(
        ([b, s]) =>
          !(pid === t.page && b === t.board) && occurrences(t.kind === "document" ? s : text(s), t.marker) > 0,
      )
      .map(([b]) => `${pid} ${b}`),
  );
  if (elsewhere.length && n === 0)
    problems.push(`${t.marker} (typed on ${t.page} ${t.board}) is on ${elsewhere.join(", ")}`);
  if (n >= 1) kept++;
  else if (mergedWithConcurrent(own, t)) {
    kept++;
    interleavedCount++;
  } else if (t.refused) refusedLost.push(t);
  else lost.push(t);
}
for (const d of duplicated) problems.push(`marker duplicated: ${d}`);
// Designs: the marker is in the element that was double-clicked, in the canvas right after typing and (live) in the
// live copy's node of that id at the end.
const wrongElement: string[] = [];
for (const t of typed.filter((x) => x.kind === "design" && x.clickedId)) {
  const live = liveDocs[t.page];
  let inLive: boolean | undefined;
  if (live) {
    const n = boardMaps(live, t.board.toLowerCase()).nodes.get(t.clickedId!);
    const h = n ? htmlOf(n) : undefined;
    inLive = h !== undefined && (occurrences(h, t.marker) > 0 || mergedWithConcurrent(stripTags(h), t));
  }
  if (t.inClicked === false || inLive === false)
    wrongElement.push(
      `${t.marker} on ${t.page} ${t.board}: clicked ${t.clickedId}, editing box ${t.editedId}, in clicked element in canvas: ${t.inClicked}, in live node: ${inLive}`,
    );
}
for (const w of wrongElement) problems.push(`marker not in the double-clicked element: ${w}`);
const editDelays = typed.filter((x) => typeof x.editMs === "number").map((x) => x.editMs!);
for (const t of lost)
  problems.push(
    `marker lost: ${t.marker} on ${t.kind} ${t.page} ${t.board} (typed ${Math.round((t.at - t0) / 1000)} s, ${t.delayMs} ms after ready, save "${t.saveAfter}")`,
  );
for (const { who, errors, loads, expectedLoads } of crew) {
  if (errors.length) problems.push(`${who}: page errors: ${[...new Set(errors)].slice(0, 3).join(" | ")}`);
  if (loads() > expectedLoads) problems.push(`${who}: ${loads() - expectedLoads} reload(s) beyond its navigations`);
}
for (const n of navs) if (n.navType === "reload") problems.push(`${n.who}: ${n.kind} ${n.page} was a reload`);

const stat = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const q = (f: number) => (s.length ? Math.round(s[Math.min(s.length - 1, Math.ceil(f * s.length) - 1)]) : null);
  return { n: s.length, median: q(0.5), p95: q(0.95) };
};
const byKind: Record<string, unknown> = {};
for (const kind of ["document", "design"]) {
  const ns = navs.filter((n) => n.kind === kind && !n.bfcache && n.fp !== null);
  const d = (f: (n: Nav) => number | null) =>
    stat(ns.map((n) => (f(n) === null ? null : f(n)! - n.fp!)).filter((x): x is number => x !== null));
  const ts = typed.filter((t) => t.kind === kind);
  byKind[kind] = {
    navigations: navs.filter((n) => n.kind === kind).length,
    bfcacheRestores: navs.filter((n) => n.kind === kind && n.bfcache).length,
    firstPaint: stat(ns.map((n) => n.fp!)),
    responseStart: stat(ns.filter((n) => n.responseStart !== null).map((n) => n.responseStart!)),
    fpMinusResponse: stat(ns.filter((n) => n.responseStart !== null).map((n) => n.fp! - n.responseStart!)),
    fcpMinusFp: d((n) => n.fcp),
    titleMinusFp: d((n) => n.titleAt),
    contentMinusFp: d((n) => n.contentAt),
    editorMinusFp: d((n) => n.editorAt),
    titleMissing: ns.filter((n) => n.titleAt === null).length,
    blankFrames: ns.reduce((s, n) => s + n.blankAfterFp, 0),
    navsWithBlank: ns.filter((n) => n.blankAfterFp > 0).length,
    blankSpanMs: stat(ns.filter((n) => n.blankAfterFp > 0).map((n) => n.blankSpanMs)),
    stuck: navs.filter((n) => n.kind === kind && n.stuck).length,
    markers: {
      typed: ts.length,
      kept: ts.filter((t) => !lost.includes(t) && !refusedLost.includes(t)).length,
      lost: ts.filter((t) => lost.includes(t)).length,
      lostRefusedSave: ts.filter((t) => refusedLost.includes(t)).length,
      duplicated: ts.filter((t) => duplicated.some((d) => d.startsWith(`${t.marker} `))).length,
      skipped: skippedTypes[kind],
    },
  };
}
const summary = {
  mode: MODE,
  seconds: SECONDS,
  people: crew.length,
  pages: pages.map((p) => `${p.kind} ${p.path} ${p.id}`),
  liveCopies,
  byKind,
  markers: {
    typed: typed.length,
    kept,
    interleaved: interleavedCount,
    lost: lost.length,
    lostRefusedSave: refusedLost.length,
    duplicated: duplicated.length,
  },
  unloadPrompts,
  designDoubleClick: {
    editMs: stat(editDelays),
    over200ms: editDelays.filter((x) => x > 200).length,
    neverEditing: neverEditing.length,
    wrongElement: wrongElement.length,
    clickedIdMissing: typed.filter((x) => x.kind === "design" && !x.clickedId).length,
    inBoxWithBreak: typed.filter((x) => x.kind === "design" && x.hasBr).length,
  },
  skipWhy,
  otherElementEdits,
  problems,
  notes: [...new Set(notes)].slice(0, 20),
};
writeFileSync(`${OUT}/switch-result-${MODE}.json`, JSON.stringify({ summary, navs, typed }, null, 2));
console.log("RESULT", JSON.stringify(summary, null, 2));
await browser.close();
await db.$disconnect();
finish(lost.length > 0 || duplicated.length > 0 || problems.length > 0);
