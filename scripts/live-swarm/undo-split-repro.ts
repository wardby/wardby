// Undo-split reproduction: A types a word at the end of the first paragraph and
// presses Ctrl/Cmd+Z once, while B is idle (control) or typing elsewhere at the same time. Prints what the undo left.
// Uses <SWARM_OUT>/doc-swarm.json (doc-swarm-setup.ts). SWARM_BASE (default http://localhost:3430).
import { readFileSync } from "node:fs";
import { chromium, type Page } from "playwright";
import { BASE, HOST, OUT } from "./config.js";
const ROUNDS = Number(process.env.ROUNDS ?? 6);
const { documentId, people } = JSON.parse(readFileSync(`${OUT}/doc-swarm.json`, "utf8"));
const b = await chromium.launch();
async function open(who: string) {
  const [name, value] = people[who].split("=");
  const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addCookies([{ name, value, domain: HOST, path: "/" }]);
  const p = await ctx.newPage();
  await p.goto(`${BASE}/d/${documentId}`);
  await p.locator(".editor .ProseMirror").waitFor({ timeout: 30000 });
  for (let i = 0; i < 40 && !/Live/.test((await p.locator(".save").textContent()) ?? ""); i++)
    await p.waitForTimeout(250);
  return p;
}
const caretEnd = (p: Page, sel: string) =>
  p
    .locator(sel)
    .first()
    .evaluate((node) => {
      const r = node.ownerDocument.createRange();
      r.selectNodeContents(node);
      r.collapse(false);
      const s = node.ownerDocument.getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
      (node.closest("[contenteditable=true]") as HTMLElement).focus();
    });
const A = await open("s1");
const B = await open("s2");
const para = (p: Page) => p.locator(".editor .ProseMirror p").first().textContent();
for (const busy of [false, true]) {
  for (let k = 0; k < ROUNDS; k++) {
    const word = ` W${busy ? "b" : "i"}${k}xyz`;
    let stop = false;
    const bTyping = busy
      ? (async () => {
          await caretEnd(B, ".editor .ProseMirror h2");
          while (!stop) await B.keyboard.type("q", { delay: 0 }).then(() => B.waitForTimeout(40));
        })()
      : Promise.resolve();
    await A.waitForTimeout(200);
    await caretEnd(A, ".editor .ProseMirror p");
    await A.keyboard.type(word, { delay: 35 });
    await A.waitForTimeout(100);
    await A.keyboard.press("ControlOrMeta+z");
    await A.waitForTimeout(300);
    stop = true;
    await bTyping;
    const text = (await para(A)) ?? "";
    const left = text.slice(
      text.lastIndexOf(" W") >= 0 && text.endsWith(word.trim().slice(0, 1)) ? text.lastIndexOf(" W") : text.length,
    );
    const tail = text.slice(-14);
    console.log(
      `${busy ? "B typing" : "B idle  "} typed ${JSON.stringify(word)} -> undo left paragraph ending ${JSON.stringify(tail)}`,
    );
    // Clean up what is left of the word so rounds don't stack.
    await caretEnd(A, ".editor .ProseMirror p");
    const rest = text.endsWith(word) ? word.length : (text.match(/ W[bi]\d+x?y?z?$/)?.[0].length ?? 0);
    for (let i = 0; i < rest; i++) await A.keyboard.press("Backspace");
    await A.waitForTimeout(300);
  }
}
await b.close();
