// Swarm test (throwaway): six people in real browsers edit the coffee design at random for a few minutes while an
// agent publishes versions; then every page, the live copy and the saved version are checked against each other.
import "../../src/env.js";
import { readFileSync, writeFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { chromium, type Page } from "playwright";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { loadVersionFiles } from "../../src/core/documents/files.js";
import { publishVersion } from "../../src/core/documents/service.js";
import { boardMaps, F } from "../../src/core/documents/boards/live/model.js";
import { isBuilt } from "../../src/core/documents/boards/live/design-doc.js";
import { fileParts } from "../../src/core/documents/boards/live/merge.js";
import { writeBoard } from "../../src/core/documents/boards/live/writer.js";
import { buildSecretCipher } from "../../src/providers/secrets/index.js";

import { BASE, HOST, OUT, WS_BASE, finish, guardTarget } from "./config.js";
guardTarget();
const { documentId: DOC, people } = JSON.parse(readFileSync(`${OUT}/swarm.json`, "utf8")) as {
  documentId: string;
  people: Record<string, string>;
};
const SECONDS = Number(process.env.SWARM_SECONDS ?? 180);
const BOARDS = ["Home", "Menu", "About", "Visit"];
const TEXT = "main h1, main h2, main h3, main p, main li";
// Hot mode: everyone works on the first few text elements of Home (and About), so their changes overlap.
const HOT = process.env.SWARM_HOT === "1";
const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const t0 = Date.now();
const log = (who: string, s: string) =>
  console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s ${who.padEnd(5)} ${s}`);
let seed = 7;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];

interface Typed {
  who: string;
  board: string;
  marker: string;
  undone: boolean;
  at: number;
  elementId?: string;
  inCanvasAfterClose?: boolean;
  next?: string;
}
const typed: Typed[] = [];
const structural: { who: string; kind: string; at: number; board: string }[] = [];
const problems: string[] = [];

const browser = await chromium.launch();
async function join(who: string) {
  const [name, value] = people[who].split("=");
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addCookies([{ name, value, domain: HOST, path: "/" }]);
  const page = await ctx.newPage();
  const errors: string[] = [];
  let loads = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("load", () => loads++);
  await page.goto(`${BASE}/d/${DOC}`);
  await page.frameLocator("iframe.gjs-frame").locator("h1").first().waitFor({ timeout: 45000 });
  for (let i = 0; i < 60 && (await page.locator(".save .save-text").textContent()) !== "Live"; i++)
    await page.waitForTimeout(250);
  return { who, page, errors, loads: () => loads };
}
const frame = (p: Page) => p.frameLocator("iframe.gjs-frame");
const current = async (p: Page) => ((await p.locator(".boards li.on .pick .name").first().textContent()) ?? "").trim();

async function act(person: Awaited<ReturnType<typeof join>>, n: number) {
  const { page: p, who } = person;
  const roll = rnd();
  if (roll < (HOT ? 0.08 : 0.2)) {
    await p.keyboard.press("Escape");
    const b = HOT ? pick(["Home", "About"]) : pick(BOARDS);
    await p.locator(".boards .pick", { hasText: b }).first().click({ timeout: 5000 });
    log(who, `-> ${b}`);
    await p.waitForTimeout(1500);
    return;
  }
  const els = frame(p).locator(TEXT);
  const count = Math.min(await els.count(), HOT ? 4 : Infinity);
  if (!count) return;
  const el = els.nth(Math.floor(rnd() * count));
  if (roll < 0.3) {
    await el.click({ timeout: 5000 }).catch(() => undefined);
    return;
  }
  if (roll < 0.33) {
    // Duplicates an element through the toolbar, and half the time deletes the copy again.
    await el.click({ timeout: 5000 });
    await p.waitForTimeout(300);
    const tools = p.locator(".gjs-toolbar-item");
    if ((await tools.count()) < 4) return;
    await tools.nth(2).click({ timeout: 3000 });
    structural.push({ who, kind: "duplicate", at: Date.now(), board: await current(p) });
    log(who, "duplicated an element");
    if (process.env.SWARM_DELETES === "1" && rnd() < 0.5) {
      await p.waitForTimeout(600);
      await p
        .locator(".gjs-toolbar-item")
        .nth(3)
        .click({ timeout: 3000 })
        .catch(() => undefined);
      structural.push({ who, kind: "delete-copy", at: Date.now(), board: await current(p) });
      log(who, "deleted the copy");
    }
    return;
  }
  if (roll < 0.38) {
    // Changes a style through the Style tab (Typography: font size, or colour).
    await el.click({ timeout: 5000 });
    await p
      .getByRole("tab", { name: /^style$/i })
      .first()
      .click({ timeout: 3000 });
    const typo = p.locator(".gjs-sm-sector", { hasText: "Typography" }).first();
    if (
      !(await typo
        .locator(".gjs-sm-property__font-size input")
        .isVisible()
        .catch(() => false))
    )
      await typo.locator(".gjs-sm-sector-title, .gjs-sm-title").first().click({ timeout: 3000 });
    const which = rnd() < 0.5 ? "font-size" : "color";
    const input = typo.locator(`.gjs-sm-property__${which} input`).first();
    const value =
      which === "font-size" ? `${14 + Math.floor(rnd() * 20)}px` : pick(["#7a2e1d", "#1d4d7a", "#2e7a3a", "#5b1d7a"]);
    await input.fill(value, { timeout: 3000 });
    await input.press("Enter");
    structural.push({ who, kind: `style ${which}=${value}`, at: Date.now(), board: await current(p) });
    log(who, `style ${which} ${value}`);
    return;
  }
  if (roll < 0.42) {
    // Adds a class through the class box.
    await el.click({ timeout: 5000 });
    await p
      .getByRole("tab", { name: /^style$/i })
      .first()
      .click({ timeout: 3000 });
    await p.locator("[data-add]").first().click({ timeout: 3000 });
    const name = pick(["sw-a", "sw-b", "sw-c"]);
    const box = p.locator("input[data-input]").first();
    await box.fill(name, { timeout: 3000 });
    await box.press("Enter");
    structural.push({ who, kind: `class ${name}`, at: Date.now(), board: await current(p) });
    log(who, `class ${name}`);
    return;
  }
  if (roll < 0.45) {
    // Keyboard undo of this person's own last change.
    await frame(p)
      .locator("body")
      .click({ position: { x: 3, y: 3 } })
      .catch(() => undefined);
    await p.keyboard.press("ControlOrMeta+z");
    const last = [...typed].reverse().find((t) => t.who === who && !t.undone);
    if (last) last.undone = true;
    log(who, "undo");
    return;
  }
  const board = await current(p);
  const marker = ` ${who.toUpperCase()}x${n}`;
  await el.dblclick({ timeout: 5000 }).catch(() => undefined);
  await p.waitForTimeout(200);
  if (!(await el.evaluate((node) => !!node.closest("[contenteditable=true]")).catch(() => false))) return;
  await el.evaluate((node) => {
    const box = (node.closest("[contenteditable=true]") ?? node) as HTMLElement;
    const r = node.ownerDocument.createRange();
    r.selectNodeContents(box);
    r.collapse(false);
    const s = node.ownerDocument.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  });
  const elementId = await el
    .evaluate((node) => ((node.closest("[contenteditable=true]") ?? node) as HTMLElement).id)
    .catch(() => "");
  await p.keyboard.type(marker, { delay: 35 });
  await p.waitForTimeout(300);
  await frame(p)
    .locator("body")
    .click({ position: { x: 3, y: 3 } })
    .catch(() => undefined);
  await p.waitForTimeout(150);
  const inCanvasAfterClose = elementId
    ? await frame(p)
        .locator(`[id="${elementId}"]`)
        .first()
        .textContent({ timeout: 1000 })
        .then((t) => (t ?? "").includes(marker.trim()))
        .catch(() => false)
    : undefined;
  const prev = [...typed].reverse().find((t) => t.who === who);
  if (prev && !prev.next) prev.next = "typed";
  typed.push({ who, board, marker: marker.trim(), undone: false, at: Date.now(), elementId, inCanvasAfterClose });
  log(who, `typed ${marker.trim()} on ${board}`);
}

async function agentPublish(k: number) {
  for (let tries = 0; tries < 5; tries++) {
    const latest = await db.document.findUniqueOrThrow({
      where: { id: DOC },
      select: { ownerId: true, currentVersion: { select: { id: true, number: true } } },
    });
    // Every other publish reads an older version, as a slow agent would.
    const baseNumber = k % 2 === 0 ? latest.currentVersion!.number : Math.max(1, latest.currentVersion!.number - 2);
    const base = await db.documentVersion.findUniqueOrThrow({
      where: { documentId_number: { documentId: DOC, number: baseNumber } },
      select: { id: true },
    });
    const files = await loadVersionFiles(db, base.id);
    const board = pick(["home", "menu", "about", "visit"]);
    const dom = new JSDOM(files[`boards/${board}.html`]);
    const target = pick(Array.from(dom.window.document.querySelectorAll("main p")));
    target.insertAdjacentHTML("afterend", `<p>AGENTx${k} added on ${board}</p>`);
    files[`boards/${board}.html`] = dom.serialize();
    try {
      const v = await publishVersion(db, cipher, { documentId: DOC, files, via: "agent", expectedNumber: baseNumber });
      typed.push({
        who: "agent",
        board: board[0].toUpperCase() + board.slice(1),
        marker: `AGENTx${k}`,
        undone: false,
        at: Date.now(),
      });
      log("agent", `published v${v.number} (read v${baseNumber}): new paragraph on ${board}`);
      return;
    } catch (err) {
      log("agent", `publish refused: ${(err as Error).message}; retrying`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  problems.push("agent publish failed 5 times");
}

// ---- the recorder: one more connection that logs every deletion from a text box, every element removed from a
// container, and every text-box value replaced whole (with the time on the swarm's clock) ----
interface Rec {
  t: number;
  board: string;
  id: string;
  kind: string;
  deleted: string;
  inserted: string;
  after: string;
}
const recs: Rec[] = [];
{
  const { HocuspocusProvider, HocuspocusProviderWebsocket } = await import("@hocuspocus/provider");
  const { default: WebSocket } = await import("ws");
  const cookie = people.s1;
  class Sock extends WebSocket {
    constructor(u: string, pr?: string | string[]) {
      super(u, pr, { headers: { cookie, origin: BASE } });
    }
  }
  const rdoc = new Y.Doc();
  const sock = new HocuspocusProviderWebsocket({ url: `${WS_BASE}/d/live/${DOC}`, WebSocketPolyfill: Sock });
  const prov = new HocuspocusProvider({
    websocketProvider: sock,
    name: DOC,
    document: rdoc,
    token: () => JSON.stringify({ epoch: rdoc.getMap("wardby-meta").get("epoch") }),
  });
  prov.attach();
  const cache = new Map<Y.Text, string>();
  const textOf = (t: Y.Text) => t.toJSON();
  const walkTexts = (v: unknown) => {
    if (v instanceof Y.Text) cache.set(v, textOf(v));
    else if (v instanceof Y.Map) for (const x of (v as Y.Map<unknown>).values()) walkTexts(x);
  };
  rdoc.getMap<unknown>("boards").observeDeep((events) => {
    const t = Date.now();
    for (const e of events) {
      const path = e.path.map(String);
      if (e.target instanceof Y.Text) {
        const before = cache.get(e.target) ?? "";
        const after = textOf(e.target);
        cache.set(e.target, after);
        let a = 0;
        while (a < before.length && a < after.length && before[a] === after[a]) a++;
        let z = 0;
        while (
          z < before.length - a &&
          z < after.length - a &&
          before[before.length - 1 - z] === after[after.length - 1 - z]
        )
          z++;
        const deleted = before.slice(a, before.length - z);
        if (deleted.trim())
          recs.push({
            t,
            board: path[0],
            id: path[2],
            kind: "text",
            deleted,
            inserted: after.slice(a, after.length - z),
            after: after.slice(-80),
          });
      } else if (e.target instanceof Y.Array && path[1] === "nodes" && path[3] === "children") {
        for (const d of e.changes.deleted)
          for (const c of d.content.getContent())
            recs.push({
              t,
              board: path[0],
              id: path[2],
              kind: "child removed",
              deleted: String(c),
              inserted: "",
              after: "",
            });
      } else if (e.target instanceof Y.Map) {
        for (const [key, change] of e.changes.keys) {
          if (key === "html" && path[1] === "nodes") {
            const now = (e.target as Y.Map<unknown>).get("html");
            if (now instanceof Y.Text) walkTexts(now);
            recs.push({
              t,
              board: path[0],
              id: path[2],
              kind: `html ${change.action}`,
              deleted:
                typeof change.oldValue === "string"
                  ? change.oldValue.slice(-80)
                  : String(change.oldValue instanceof Y.Text ? "(shared text)" : ""),
              inserted: now instanceof Y.Text ? textOf(now).slice(-80) : String(now ?? ""),
              after: "",
            });
          }
          if (path.length === 2 && path[1] === "nodes" && change.action !== "update") {
            const v = (e.target as Y.Map<unknown>).get(key);
            if (v) walkTexts(v);
            if (change.action === "delete")
              recs.push({ t, board: path[0], id: key, kind: "node deleted", deleted: "", inserted: "", after: "" });
          }
        }
      }
    }
  });
  for (let i = 0; i < 100 && !prov.synced; i++) await new Promise((r) => setTimeout(r, 100));
  walkTexts(rdoc.getMap<unknown>("boards"));
  log("rec", `recording (${cache.size} text boxes)`);
}

const crew = [];
for (const who of Object.keys(people)) crew.push(await join(who));
log("all", `${crew.length} people in`);
const end = t0 + SECONDS * 1000;
const agentTimes = [0.25, 0.5, 0.75].map((f) => t0 + f * SECONDS * 1000);
await Promise.all([
  ...crew.map(async (person) => {
    let n = 0;
    while (Date.now() < end) {
      await act(person, ++n).catch((e: Error) =>
        log(person.who, `action skipped: ${e.message.split("\n")[0].slice(0, 80)}`),
      );
      await person.page.waitForTimeout(300 + rnd() * 1200);
    }
  }),
  (async () => {
    for (let k = 0; k < agentTimes.length; k++) {
      await new Promise((r) => setTimeout(r, Math.max(0, agentTimes[k] - Date.now())));
      await agentPublish(k + 1);
    }
  })(),
]);
log("all", "stop; quiet for 20 s so everything settles and a version is saved");
for (const { page } of crew) await page.keyboard.press("Escape");
await new Promise((r) => setTimeout(r, 20000));

// ---- checks ----
const row = await db.documentLiveState.findUniqueOrThrow({ where: { documentId: DOC } });
const live = new Y.Doc();
Y.applyUpdate(live, new Uint8Array(row.state as Buffer));
const text = (html: string) => {
  const b = new JSDOM(`<body>${html}</body>`).window.document.body;
  for (const st of Array.from(b.querySelectorAll("style, script"))) st.remove();
  return b.textContent!.replace(/\s+/g, " ").trim();
};
const has = (html: string, m: string) => new RegExp(`${m}(?!\\d)`).test(html);
const liveBody: Record<string, string> = {};
for (const b of BOARDS) {
  const id = b.toLowerCase();
  if (!isBuilt(live, id)) continue;
  const maps = boardMaps(live, id);
  liveBody[b] = writeBoard(maps).body;
  // No element in two places.
  const seen = new Map<string, number>();
  for (const [, n] of maps.nodes)
    for (const c of (n.get(F.children) as Y.Array<string> | undefined)?.toArray() ?? [])
      seen.set(c, (seen.get(c) ?? 0) + 1);
  const dup = [...seen].filter(([, k]) => k > 1);
  if (dup.length) problems.push(`${b}: ${dup.length} element(s) in two places`);
  // Everything inside an svg is svg-in.
  const walk = (id2: string, inSvg: boolean) => {
    const n = maps.nodes.get(id2);
    if (!n) return;
    if (inSvg && n.get(F.type) !== "svg-in" && n.get(F.type) !== "textnode")
      problems.push(`${b}: ${String(n.get(F.tag))} inside svg typed ${JSON.stringify(n.get(F.type))}`);
    for (const c of (n.get(F.children) as Y.Array<string> | undefined)?.toArray() ?? [])
      walk(c, inSvg || n.get(F.type) === "svg");
  };
  walk("root", false);
}
// Each page's canvas shows what the live copy holds for its board.
for (const { who, page } of crew) {
  const b = await current(page);
  const canvas = await frame(page).locator("body").innerHTML();
  if (liveBody[b] !== undefined && text(canvas) !== text(liveBody[b])) {
    const [x, y] = [text(canvas), text(liveBody[b])];
    let i = 0;
    while (x[i] === y[i]) i++;
    problems.push(
      `${who}'s canvas (${b}) differs from the live copy at "${x.slice(Math.max(0, i - 30), i + 40)}" vs "${y.slice(Math.max(0, i - 30), i + 40)}"`,
    );
  }
}
// Each page's canvas has the live copy's structure and classes (not only its text).
const shape = (html: string) => {
  const b = new JSDOM(`<body>${html}</body>`).window.document.body;
  for (const st of Array.from(b.querySelectorAll("style, script"))) st.remove();
  return Array.from(b.querySelectorAll("*"))
    .map(
      (e) =>
        `${e.localName}.${(e.getAttribute("class") ?? "")
          .split(/\s+/)
          .filter((c) => c && !c.startsWith("gjs-"))
          .sort()
          .join(".")}`,
    )
    .join(" ");
};
for (const { who, page } of crew) {
  const b = await current(page);
  if (liveBody[b] === undefined) continue;
  const canvas = await frame(page).locator('[data-gjs-type="wrapper"]').first().innerHTML();
  if (shape(canvas) !== shape(liveBody[b])) {
    const [x, y] = [shape(canvas).split(" "), shape(liveBody[b]).split(" ")];
    let i = 0;
    while (x[i] === y[i]) i++;
    problems.push(
      `${who}'s canvas (${b}) structure differs from the live copy at element ${i}: ${x.slice(i, i + 3).join(" ")} vs ${y.slice(i, i + 3).join(" ")}`,
    );
  }
}
// Pages on the same board show the same CSS rules (the editor's own rules, as the canvas has them).
const cssOf = (p: Page) =>
  frame(p)
    .locator("body")
    .evaluate((b) =>
      Array.from(b.ownerDocument.styleSheets)
        .flatMap((sh) => {
          try {
            return Array.from(sh.cssRules).map((r) => r.cssText);
          } catch {
            return [];
          }
        })
        .filter((t) => !t.includes("gjs-"))
        .sort()
        .join("\n"),
    );
const byBoard = new Map<string, { who: string; css: string }[]>();
for (const { who, page } of crew) {
  const b = await current(page);
  byBoard.set(b, [...(byBoard.get(b) ?? []), { who, css: await cssOf(page) }]);
}
for (const [b, list] of byBoard)
  for (const o of list.slice(1))
    if (o.css !== list[0].css) {
      const [x, y] = [new Set(o.css.split("\n")), new Set(list[0].css.split("\n"))];
      const onlyO = [...x].filter((l) => !y.has(l)).slice(0, 3);
      const onlyF = [...y].filter((l) => !x.has(l)).slice(0, 3);
      problems.push(
        `${o.who} and ${list[0].who} on ${b} show different CSS: only ${o.who}: ${JSON.stringify(onlyO)} | only ${list[0].who}: ${JSON.stringify(onlyF)}`,
      );
    }
// The latest saved version is the live copy.
const v = await db.documentVersion.findFirstOrThrow({
  where: { documentId: DOC },
  orderBy: { number: "desc" },
  select: { id: true, number: true },
});
const saved = await loadVersionFiles(db, v.id);
for (const b of BOARDS) {
  if (liveBody[b] === undefined) continue;
  const s = text(fileParts(saved[`boards/${b.toLowerCase()}.html`]).bodyHtml);
  if (s !== text(liveBody[b])) problems.push(`saved v${v.number} ${b} differs from the live copy`);
  if (shape(fileParts(saved[`boards/${b.toLowerCase()}.html`]).bodyHtml) !== shape(liveBody[b]))
    problems.push(`saved v${v.number} ${b} structure differs from the live copy`);
}
// Every typed marker is on its own board (unless undone), and on no other board.
let kept = 0;
let interleavedCount = 0;
/** A marker split by someone else typing at the same spot at the same moment: its characters in order, close together. */
const interleaved = (text: string, m: string) => {
  for (let st = text.indexOf(m[0]); st >= 0; st = text.indexOf(m[0], st + 1)) {
    let i = 1;
    let j = st + 1;
    while (i < m.length && j < text.length && j - st < m.length * 2 + 2) {
      if (text[j] === m[i]) i++;
      j++;
    }
    if (i === m.length) return true;
  }
  return false;
};
const lost: Typed[] = [];
for (const t of typed) {
  const own = liveBody[t.board] ?? "";
  // On another board only if it is not also on its own (an interleaving fragment can look like a short marker).
  const elsewhere = has(liveBody[t.board] ?? "", t.marker)
    ? []
    : BOARDS.filter((b) => b !== t.board && has(liveBody[b] ?? "", t.marker));
  if (elsewhere.length) problems.push(`${t.marker} (typed on ${t.board}) is on ${elsewhere.join(", ")}`);
  if (liveBody[t.board] === undefined) continue; // a board nobody opened has no live copy (its file is in the versions)
  if (has(own, t.marker)) kept++;
  else if (interleaved(own.replace(/<[^>]+>/g, " "), t.marker)) {
    kept++;
    interleavedCount++;
  } else if (!t.undone) lost.push(t);
}
for (const { who, errors, loads } of crew) {
  if (errors.length) problems.push(`${who}: page errors: ${errors.slice(0, 2).join(" | ")}`);
  if (loads() > 1) problems.push(`${who}: page reloaded ${loads() - 1} time(s) (a refused edit or a stale copy)`);
}
const summary = {
  seconds: SECONDS,
  people: crew.length,
  edits: typed.length,
  undos: typed.filter((t) => t.undone).length,
  structural: Object.entries(
    structural.reduce<Record<string, number>>(
      (m, x) => ((m[x.kind.split(" ")[0]] = (m[x.kind.split(" ")[0]] ?? 0) + 1), m),
      {},
    ),
  ),
  kept,
  interleaved: interleavedCount,
  lost: lost.map((t) => {
    const n = t.elementId ? boardMaps(live, t.board.toLowerCase()).nodes.get(t.elementId) : undefined;
    const now = n
      ? typeof n.get(F.html) === "string"
        ? (n.get(F.html) as string)
        : n.get(F.html) instanceof Y.Text
          ? (n.get(F.html) as Y.Text).toJSON()
          : "(not a text box)"
      : undefined;
    return `${t.marker} on ${t.board}: element ${t.elementId ?? "?"} ${n ? "exists" : "GONE"}, in own canvas after close: ${t.inCanvasAfterClose}, element now ends: ${JSON.stringify((now ?? "").replace(/\s+/g, " ").slice(-70))}`;
  }),
  savedVersion: v.number,
  problems,
};
writeFileSync(`${OUT}/swarm-result.json`, JSON.stringify({ summary, typed, structural, recs }, null, 2));
for (const t of lost) {
  const hits = recs.filter(
    (r) =>
      r.deleted.includes(t.marker) ||
      (r.kind === "text" && t.marker.startsWith(r.deleted.trim()) && r.deleted.trim().length >= 2),
  );
  console.log(`LOST ${t.marker} (typed ${Math.round((t.at - t0) / 1000)}s on ${t.board}, element ${t.elementId}):`);
  for (const h of hits)
    console.log(
      `   deleted at ${((h.t - t0) / 1000).toFixed(1)}s ${h.kind} in ${h.board}/${h.id}: ${JSON.stringify(h.deleted.slice(0, 80))} -> ${JSON.stringify(h.inserted.slice(0, 80))}`,
    );
  if (!hits.length) console.log("   no deletion of it was seen (it may never have reached the live copy)");
  const at = hits[0]?.t ?? t.at;
  for (const x of [...typed, ...structural].filter((x) => Math.abs(x.at - at) < 3000).sort((p, q) => p.at - q.at))
    console.log(
      `   around: ${((x.at - t0) / 1000).toFixed(1)}s ${x.who} ${"marker" in x ? `typed ${x.marker} on ${x.board}` : `${x.kind} on ${x.board}`}`,
    );
}
console.log("RESULT", JSON.stringify(summary, null, 2));
await browser.close();
await db.$disconnect();
// The recorder's connection would keep the process alive.
finish(lost.length > 0 || problems.length > 0);
