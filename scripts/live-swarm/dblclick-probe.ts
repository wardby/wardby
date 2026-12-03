// Single-person check: arrive at a design from another plan page through the rail (so the
// cross-document view transition runs), double-click a text element (pinned by id) as soon as the canvas shows with
// no preview over it, and poll up to 3 s for editing. TRIES (12), PRE (ms to wait before the double-click, 0).
import { readFileSync } from "node:fs";
import { chromium } from "playwright";
import { BASE, HOST, OUT, guardTarget } from "./config.js";
guardTarget();
const TRIES = Number(process.env.TRIES ?? 12);
const { pages, people } = JSON.parse(readFileSync(`${OUT}/switch.json`, "utf8"));
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
const [name, value] = people.s2.split("=");
await ctx.addCookies([{ name, value, domain: HOST, path: "/" }]);
const p = await ctx.newPage();
const results: { k: number; id: string; editMs: number; textSame: boolean; cursors: string }[] = [];
for (let k = 0; k < TRIES; k++) {
  // Start on a Markdown page of the set, then follow the rail chip to a design.
  await p.goto(`${BASE}/d/${pages[k % 2].id}`);
  await p.locator(".editor .ProseMirror").waitFor({ timeout: 15000 });
  await p.waitForTimeout(500);
  const target = pages[2 + (k % 2)];
  await p.locator(`a.plan-chip[href^="/d/${target.id}"]`).first().click();
  await p.waitForURL((u) => u.pathname === `/d/${target.id}`, { waitUntil: "commit" });
  await p.waitForFunction(
    () => {
      const a = document.getElementById("app");
      const f = a?.querySelector("iframe.gjs-frame") as HTMLIFrameElement | null;
      const d = f?.contentDocument;
      return (
        !!(d && d.readyState === "complete" && d.body?.querySelector("h1")) && !a!.querySelector(".canvas-preview")
      );
    },
    null,
    { timeout: 15000 },
  );
  await p.waitForTimeout(Number(process.env.PRE ?? 0));
  const frame = p.frameLocator("iframe.gjs-frame");
  const id = await frame
    .locator("main h1, main h2, main h3, main p, main li")
    .nth(k)
    .evaluate((n) => (n as HTMLElement).id);
  const el = frame.locator(`[id="${id}"]`).first();
  const before = await el.textContent();
  const c = Date.now();
  await el.dblclick({ timeout: 5000 }).catch(() => undefined);
  let at = -1;
  const cursors: string[] = [];
  while (Date.now() - c < 3000) {
    if (await el.evaluate((n) => !!n.closest("[contenteditable=true]")).catch(() => false)) {
      at = Date.now() - c;
      break;
    }
    const cur = await p.evaluate(() => getComputedStyle(document.documentElement).cursor).catch(() => "?");
    if (cursors[cursors.length - 1] !== cur) cursors.push(cur);
    await p.waitForTimeout(25);
  }
  results.push({
    k,
    id,
    editMs: at,
    textSame: before === (await el.textContent().catch(() => "?")),
    cursors: cursors.join(","),
  });
  console.log(JSON.stringify(results[results.length - 1]));
  await p.keyboard.press("Escape");
}
const ok = results
  .filter((r) => r.editMs >= 0)
  .map((r) => r.editMs)
  .sort((a, b) => a - b);
console.log(
  "RESULT",
  JSON.stringify({
    tries: TRIES,
    edited: ok.length,
    median: ok[Math.floor((ok.length - 1) / 2)] ?? null,
    max: ok[ok.length - 1] ?? null,
  }),
);
await b.close();
