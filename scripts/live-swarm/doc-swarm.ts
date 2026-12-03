// Document swarm: six people in real browsers edit a live Markdown document at random while an agent
// publishes versions; a recorder logs every deletion; then each page, the live copy, the saved version, the typed
// markers and the comments are checked. See README.md.
import "../../src/env.js";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { liveDocToMarkdown, normalMarkdown } from "../../src/core/documents/live/markdown.js";
import { publishVersion } from "../../src/core/documents/service.js";
import { buildSecretCipher } from "../../src/providers/secrets/index.js";

import { BASE, HOST, OUT, WS_BASE, stripTags, finish, guardTarget } from "./config.js";
guardTarget();
const { documentId: DOC, people } = JSON.parse(readFileSync(`${OUT}/doc-swarm.json`, "utf8")) as {
  documentId: string;
  people: Record<string, string>;
};
const SECONDS = Number(process.env.SWARM_SECONDS ?? 180);
// Hot mode: everyone works in the first three blocks.
const HOT = process.env.SWARM_HOT === "1";
const BLOCKS = ".editor .ProseMirror p, .editor .ProseMirror li, .editor .ProseMirror h1, .editor .ProseMirror h2";
const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const t0 = Date.now();
const log = (who: string, s: string) =>
  console.log(`${String(Math.round((Date.now() - t0) / 1000)).padStart(4)}s ${who.padEnd(5)} ${s}`);
let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

interface Typed {
  who: string;
  marker: string;
  undone: boolean;
  at: number;
}
interface Commented {
  who: string;
  quote: string;
  body: string;
  at: number;
}
const typed: Typed[] = [];
const comments: Commented[] = [];
const problems: string[] = [];
/** Text of the shared document (all text nodes, in order). */
const plain = (doc: Y.Doc) => {
  const out: string[] = [];
  const walk = (n: Y.XmlElement | Y.XmlFragment | Y.XmlText) => {
    if (n instanceof Y.XmlText) out.push(stripTags(n.toString()));
    else for (const c of n.toArray()) walk(c as Y.XmlElement | Y.XmlText);
    if (n instanceof Y.XmlElement) out.push(" ");
  };
  walk(doc.getXmlFragment("default"));
  return out.join("");
};

// ---- recorder: deletions from the document's text, on the swarm's clock ----
interface Rec {
  t: number;
  deleted: string;
  inserted: string;
}
const recs: Rec[] = [];
const rdoc = new Y.Doc();
{
  const { HocuspocusProvider, HocuspocusProviderWebsocket } = await import("@hocuspocus/provider");
  const { default: WebSocket } = await import("ws");
  const cookie = people.s1;
  class Sock extends WebSocket {
    constructor(u: string, pr?: string | string[]) {
      super(u, pr, { headers: { cookie, origin: BASE } });
    }
  }
  const sock = new HocuspocusProviderWebsocket({ url: `${WS_BASE}/d/live/${DOC}`, WebSocketPolyfill: Sock });
  const prov = new HocuspocusProvider({
    websocketProvider: sock,
    name: DOC,
    document: rdoc,
    token: () => JSON.stringify({ epoch: rdoc.getMap("wardby-meta").get("epoch") }),
  });
  prov.attach();
  for (let i = 0; i < 100 && !prov.synced; i++) await new Promise((r) => setTimeout(r, 100));
  let before = plain(rdoc);
  rdoc.on("afterTransaction", () => {
    const after = plain(rdoc);
    if (after === before) return;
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
    if (deleted.trim()) recs.push({ t: Date.now(), deleted, inserted: after.slice(a, after.length - z) });
    before = after;
  });
  log("rec", `recording (${before.length} characters)`);
}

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
  await page.locator(".editor .ProseMirror").waitFor({ timeout: 45000 });
  for (let i = 0; i < 60 && !/Live/.test((await page.locator(".save").textContent()) ?? ""); i++)
    await page.waitForTimeout(250);
  return { who, page, errors, loads: () => loads };
}
/** Puts the caret at the end of `block` (or at a random word boundary in it). */
const caretIn = (p: Page, i: number, atEnd: boolean) =>
  p
    .locator(BLOCKS)
    .nth(i)
    .evaluate((node, end) => {
      const doc = node.ownerDocument;
      const walker = doc.createTreeWalker(node, 4);
      const texts: Text[] = [];
      for (let t = walker.nextNode(); t; t = walker.nextNode()) texts.push(t as Text);
      const r = doc.createRange();
      if (!texts.length || end) {
        r.selectNodeContents(node);
        r.collapse(false);
      } else {
        const t = texts[Math.floor(Math.random() * texts.length)];
        const spaces = [...t.data.matchAll(/ /g)].map((m) => m.index ?? 0);
        r.setStart(t, spaces.length ? spaces[Math.floor(Math.random() * spaces.length)] : t.data.length);
        r.collapse(true);
      }
      const s = doc.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
      (node.closest("[contenteditable=true]") as HTMLElement | null)?.focus();
    }, atEnd);

async function act(person: Awaited<ReturnType<typeof join>>, n: number) {
  const { page: p, who } = person;
  const count = Math.min(await p.locator(BLOCKS).count(), HOT ? 3 : Infinity);
  if (!count) return;
  const i = Math.floor(rnd() * count);
  const roll = rnd();
  await p.keyboard.press("Escape");
  if (roll < 0.08) {
    // Comment on a word.
    const block = p.locator(BLOCKS).nth(i);
    await block.dblclick({ timeout: 5000 });
    const quote = await p.evaluate(() => document.getSelection()?.toString() ?? "");
    if (!quote.trim()) return;
    const bubble = p.locator(".bubble");
    if (!(await bubble.isVisible().catch(() => false))) return;
    await bubble.click({ timeout: 3000 });
    const ta = p.locator(".cpop textarea").first();
    const body = `${who.toUpperCase()} note ${n}`;
    await ta.fill(body, { timeout: 3000 });
    await ta.press("ControlOrMeta+Enter");
    comments.push({ who, quote: quote.trim(), body, at: Date.now() });
    log(who, `commented on "${quote.trim()}"`);
    await p.waitForTimeout(500);
    await p.keyboard.press("Escape");
    return;
  }
  if (roll < 0.15) {
    // Bold a word.
    await p.locator(BLOCKS).nth(i).dblclick({ timeout: 5000 });
    await p.keyboard.press("ControlOrMeta+b");
    log(who, "bold");
    return;
  }
  if (roll < 0.21) {
    await p
      .locator(".editor .ProseMirror")
      .click({ position: { x: 3, y: 3 } })
      .catch(() => undefined);
    await p.keyboard.press("ControlOrMeta+z");
    const last = [...typed].reverse().find((t) => t.who === who && !t.undone);
    if (last) last.undone = true;
    log(who, "undo");
    return;
  }
  const marker = `D${who.slice(1)}x${n}`;
  const newLine = roll < 0.3;
  await caretIn(p, i, newLine || roll < 0.7);
  if (newLine) await p.keyboard.press("Enter");
  await p.keyboard.type(` ${marker}`, { delay: 35 });
  typed.push({ who, marker, undone: false, at: Date.now() });
  log(who, `typed ${marker}${newLine ? " on a new line" : ""}`);
}

async function agentPublish(k: number) {
  for (let tries = 0; tries < 5; tries++) {
    const latest = await db.document.findUniqueOrThrow({
      where: { id: DOC },
      select: { currentVersion: { select: { number: true } } },
    });
    const baseNumber = k % 2 === 0 ? latest.currentVersion!.number : Math.max(1, latest.currentVersion!.number - 2);
    const base = await db.documentVersion.findUniqueOrThrow({
      where: { documentId_number: { documentId: DOC, number: baseNumber } },
      select: { markdown: true },
    });
    const paras = (base.markdown ?? "").split("\n\n");
    const at = 1 + Math.floor(rnd() * (paras.length - 1));
    paras.splice(at, 0, `AGENTx${k} added this paragraph.`);
    try {
      const v = await publishVersion(db, cipher, {
        documentId: DOC,
        markdown: paras.join("\n\n"),
        via: "agent",
        expectedNumber: baseNumber,
      });
      typed.push({ who: "agent", marker: `AGENTx${k}`, undone: false, at: Date.now() });
      log("agent", `published v${v.number} (read v${baseNumber})`);
      return;
    } catch (err) {
      log("agent", `publish refused: ${(err as Error).message}; retrying`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  problems.push("agent publish failed 5 times");
}

const crew = [];
for (const who of Object.keys(people)) crew.push(await join(who));
log("all", `${crew.length} people in${HOT ? " (hot)" : ""}`);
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
log("all", "stop; quiet for 20 s");
for (const { page } of crew) await page.keyboard.press("Escape");
await new Promise((r) => setTimeout(r, 20000));

// ---- checks ----
const squash = (s: string) => s.replace(/\s+/g, "");
const livePlain = plain(rdoc);
for (const { who, page } of crew) {
  // Without other people's carets and their name labels (drawn inside the editor, not part of the text).
  const shown = await page.locator(".editor .ProseMirror").evaluate((node) => {
    const copy = node.cloneNode(true) as HTMLElement;
    for (const c of Array.from(copy.querySelectorAll('[class*="caret"], [class*="cursor"]'))) c.remove();
    return copy.textContent ?? "";
  });
  if (squash(shown) !== squash(livePlain)) {
    const [x, y] = [squash(shown), squash(livePlain)];
    let i = 0;
    while (x[i] === y[i]) i++;
    problems.push(
      `${who}'s editor differs from the live copy at "${x.slice(Math.max(0, i - 20), i + 30)}" vs "${y.slice(Math.max(0, i - 20), i + 30)}"`,
    );
  }
}
const v = await db.documentVersion.findFirstOrThrow({
  where: { documentId: DOC },
  orderBy: { number: "desc" },
  select: { number: true, markdown: true },
});
if (normalMarkdown(v.markdown ?? "") !== normalMarkdown(liveDocToMarkdown(rdoc)))
  problems.push(`saved v${v.number} differs from the live copy`);
const has = (text: string, m: string) => new RegExp(`${m}(?!\\d)`).test(text);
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
let kept = 0;
let interleavedCount = 0;
const lost: Typed[] = [];
for (const t of typed) {
  if (has(livePlain, t.marker)) kept++;
  else if (interleaved(livePlain, t.marker)) {
    kept++;
    interleavedCount++;
  } else if (!t.undone) lost.push(t);
}
// Comments: each open thread's words are still in the document (outdated only when its words are gone).
const threads = await db.commentThread.findMany({ where: { documentId: DOC }, select: { status: true, anchor: true } });
let openOk = 0;
for (const th of threads) {
  const quote = String((th.anchor as { quote?: unknown } | null)?.quote ?? "");
  if (th.status === "open" && quote && !livePlain.replace(/\s+/g, " ").includes(quote))
    problems.push(`open comment on "${quote}" but those words are gone`);
  // Outdated although its words were never removed (the recorder saw no deletion that took them out).
  const pat = new RegExp(`${quote.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`);
  if (
    th.status === "outdated" &&
    quote &&
    pat.test(livePlain) &&
    !recs.some((r) => pat.test(r.deleted) && !pat.test(r.inserted))
  )
    problems.push(`comment on "${quote}" is outdated but its words were never removed`);
  else if (th.status === "open") openOk++;
}
for (const { who, errors, loads } of crew) {
  if (errors.length) problems.push(`${who}: page errors: ${errors.slice(0, 2).join(" | ")}`);
  if (loads() > 1) problems.push(`${who}: page reloaded ${loads() - 1} time(s)`);
}
const summary = {
  seconds: SECONDS,
  people: crew.length,
  edits: typed.length,
  undos: typed.filter((t) => t.undone).length,
  kept,
  interleaved: interleavedCount,
  lost: lost.map((t) => `${t.marker} (${t.who}, ${Math.round((t.at - t0) / 1000)}s)`),
  comments: {
    made: comments.length,
    threads: threads.length,
    openWithWords: openOk,
    outdated: threads.filter((t) => t.status === "outdated").length,
  },
  savedVersion: v.number,
  problems,
};
writeFileSync(`${OUT}/doc-swarm-result.json`, JSON.stringify({ summary, typed, comments, recs }, null, 2));
console.log("RESULT", JSON.stringify(summary, null, 2));
for (const t of lost) {
  const hits = recs.filter((r) => r.deleted.includes(t.marker));
  console.log(`LOST ${t.marker} (typed ${Math.round((t.at - t0) / 1000)}s by ${t.who}):`);
  for (const h of hits)
    console.log(
      `   deleted at ${((h.t - t0) / 1000).toFixed(1)}s: ${JSON.stringify(h.deleted.slice(0, 100))} -> ${JSON.stringify(h.inserted.slice(0, 100))}`,
    );
  if (!hits.length) console.log("   no deletion of it was seen");
}
await browser.close();
await db.$disconnect();
finish(lost.length > 0 || problems.length > 0);
