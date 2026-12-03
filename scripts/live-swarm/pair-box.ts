// Same-box pairs: pairs of people on one design (Home) double-click the SAME
// text box within 0–200 ms of each other, each type a marker (Q<n>x<k>) at its end and close the box. After 20 s quiet
// every marker must be in the live copy exactly, or as an exact merge with its partner's marker; none twice.
// Uses <SWARM_OUT>/switch.json (switch-setup.ts, SWARM_BR=1 for boxes with line breaks). PAIR_ROUNDS (40).
import "../../src/env.js";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { boardMaps, htmlOf } from "../../src/core/documents/boards/live/model.js";

import { BASE, HOST, OUT, stripTags, finish, guardTarget } from "./config.js";
guardTarget();
const ROUNDS = Number(process.env.PAIR_ROUNDS ?? 40);
const { pages, people } = JSON.parse(readFileSync(`${OUT}/switch.json`, "utf8")) as {
  pages: { id: string; kind: string }[];
  people: Record<string, string>;
};
const designs = pages.filter((p) => p.kind === "design").map((p) => p.id);
const TEXT = "main h1, main h2, main h3, main p, main li";
let seed = 41;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const b = await chromium.launch();
const errors: string[] = [];
async function open(who: string, doc: string) {
  const [name, value] = people[who].split("=");
  const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addCookies([{ name, value, domain: HOST, path: "/" }]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(`${who}: ${e.message}`));
  await p.goto(`${BASE}/d/${doc}`);
  await p.frameLocator("iframe.gjs-frame").locator("main h1").first().waitFor({ timeout: 45000 });
  for (let i = 0; i < 60 && ((await p.locator(".save .save-text").textContent()) ?? "") !== "Live"; i++)
    await p.waitForTimeout(250);
  await p.waitForTimeout(1500);
  return p;
}
interface Typed {
  who: string;
  doc: string;
  box: string;
  hasBr: boolean;
  marker: string;
  round: number;
  offsetMs: number;
  at: number;
  edited: boolean;
}
const typed: Typed[] = [];
async function typeIn(
  p: Page,
  who: string,
  doc: string,
  box: string,
  marker: string,
  round: number,
  offsetMs: number,
  hasBr: boolean,
) {
  const frame = p.frameLocator("iframe.gjs-frame");
  const el = frame.locator(`[id="${box}"]`).first();
  if (offsetMs) await p.waitForTimeout(offsetMs);
  await el.dblclick({ timeout: 5000 }).catch(() => undefined);
  let editing = false;
  for (const t0 = Date.now(); Date.now() - t0 < 1500;) {
    editing = await el.evaluate((n) => !!n.closest("[contenteditable=true]")).catch(() => false);
    if (editing) break;
    await p.waitForTimeout(25);
  }
  if (editing) {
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
  }
  typed.push({ who, doc, box, hasBr, marker, round, offsetMs, at: Date.now(), edited: editing });
  await p.waitForTimeout(300);
  await frame
    .locator("body")
    .click({ position: { x: 3, y: 3 } })
    .catch(() => undefined);
}
// Two pairs, one per design: s1+s2 on the first, s3+s4 on the second.
const pairs = [
  { doc: designs[0], a: "s1", b: "s2" },
  { doc: designs[1], a: "s3", b: "s4" },
];
const opened = [];
for (const pr of pairs) opened.push({ ...pr, pa: await open(pr.a, pr.doc), pb: await open(pr.b, pr.doc) });
console.log(`pairs open; ${ROUNDS} rounds each`);
await Promise.all(
  opened.map(async ({ doc, a, b: bb, pa, pb }) => {
    for (let k = 1; k <= ROUNDS; k++) {
      const els = pa.frameLocator("iframe.gjs-frame").locator(TEXT);
      const count = Math.min(await els.count(), 12);
      const el = els.nth(Math.floor(rnd() * count));
      const box = await el.evaluate((n) => (n as HTMLElement).id).catch(() => "");
      const hasBr = await el.evaluate((n) => /<br\b/i.test((n as HTMLElement).innerHTML)).catch(() => false);
      if (!box) continue;
      const off = Math.floor(rnd() * 200);
      const first = rnd() < 0.5;
      await Promise.all([
        typeIn(pa, a, doc, box, `Q${a.slice(1)}x${k}`, k, first ? 0 : off, hasBr),
        typeIn(pb, bb, doc, box, `Q${bb.slice(1)}x${k}`, k, first ? off : 0, hasBr),
      ]);
      await pa.waitForTimeout(500 + rnd() * 1000);
    }
  }),
);
console.log("done; quiet 20 s");
await new Promise((r) => setTimeout(r, 20000));
const db = createPrismaClient();
const strip = (s: string) => stripTags(s).replace(/&nbsp;/g, " ");
function isMerge(s: string, x: string, y: string): boolean {
  const ok: boolean[][] = Array.from({ length: x.length + 1 }, () => Array(y.length + 1).fill(false));
  ok[0][0] = true;
  for (let i = 0; i <= x.length; i++)
    for (let j = 0; j <= y.length; j++) {
      if (i > 0 && ok[i - 1][j] && x[i - 1] === s[i + j - 1]) ok[i][j] = true;
      if (j > 0 && ok[i][j - 1] && y[j - 1] === s[i + j - 1]) ok[i][j] = true;
    }
  return ok[x.length][y.length];
}
const liveBox: Record<string, Record<string, string>> = {};
for (const { doc } of pairs) {
  const row = await db.documentLiveState.findUniqueOrThrow({ where: { documentId: doc } });
  const d = new Y.Doc();
  Y.applyUpdate(d, new Uint8Array(row.state as Buffer));
  liveBox[doc] = {};
  for (const [id, n] of boardMaps(d, "home").nodes) liveBox[doc][id] = strip(htmlOf(n) ?? "");
}
const lost: string[] = [];
let merged = 0;
let dup = 0;
let skipped = 0;
for (const t of typed) {
  if (!t.edited) {
    skipped++;
    continue;
  }
  const all = Object.values(liveBox[t.doc]).join(" | ");
  const n = (all.match(new RegExp(`${t.marker}(?!\\d)`, "g")) ?? []).length;
  if (n > 1) dup++;
  if (n >= 1) continue;
  const partner = typed.find((o) => o !== t && o.doc === t.doc && o.round === t.round);
  const text = liveBox[t.doc][t.box] ?? "";
  const m =
    partner &&
    [...Array(Math.max(0, text.length + 1)).keys()].some((st) =>
      isMerge(text.slice(st, st + t.marker.length + partner.marker.length + 2), ` ${t.marker}`, ` ${partner.marker}`),
    );
  if (m) merged++;
  else
    lost.push(
      `${t.marker} (box ${t.box}${t.hasBr ? ", has a line break" : ""}, offset ${t.offsetMs} ms; box now ends ${JSON.stringify(text.slice(-60))})`,
    );
}
const summary = {
  rounds: ROUNDS,
  pairs: pairs.length,
  typed: typed.filter((t) => t.edited).length,
  inBoxWithBreak: typed.filter((t) => t.edited && t.hasBr).length,
  neverEditing: skipped,
  exact: typed.filter((t) => t.edited).length - merged - lost.length,
  mergedWithPartner: merged,
  lost,
  duplicated: dup,
  pageErrors: errors.slice(0, 5),
};
writeFileSync(`${OUT}/pair-box-result.json`, JSON.stringify({ summary, typed }, null, 2));
console.log("RESULT", JSON.stringify(summary, null, 2));
await b.close();
await db.$disconnect();
finish(lost.length > 0 || dup > 0);
