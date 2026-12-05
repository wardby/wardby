// Review-actions swarm: six people in real (headless) browsers type into a live Markdown document of a set with a
// review router while two actors drive review actions through the web API the page uses (the owner and a reviewer,
// each with a session and its CSRF value): Mark finished, a new version from the owner, Submit for review, Request
// changes, Approve (the lock), Reopen for review, and an agent's new version of an input document (Input changed,
// dismissed from the chip's popover by one person). A recorder follows the live copy; each step is checked on every
// page, in the live copy and in the saved versions. See README.md ("Review actions").
import "../../src/env.js";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Page } from "playwright";
import * as Y from "yjs";
import { createPrismaClient } from "../../src/core/db.js";
import { liveDocToMarkdown, normalMarkdown } from "../../src/core/documents/live/markdown.js";
import { publishVersion } from "../../src/core/documents/service.js";
import { buildSecretCipher } from "../../src/providers/secrets/index.js";

import { BASE, HOST, OUT, WS_BASE, stripTags, finish, guardTarget } from "./config.js";
guardTarget();
interface Actor {
  principalId: string;
  cookie: string;
  csrf: string;
}
const setup = JSON.parse(readFileSync(`${OUT}/review-swarm.json`, "utf8")) as {
  documentId: string;
  inputId: string;
  setId: string;
  people: Record<string, string>;
  reviewer: Actor;
  owner: Actor;
};
const { documentId: DOC, inputId: INPUT, people } = setup;
const SECONDS = Number(process.env.SWARM_SECONDS ?? 180);
const BLOCKS = ".editor .ProseMirror p, .editor .ProseMirror li, .editor .ProseMirror h1, .editor .ProseMirror h2";
const LOCK_TIMEOUT_MS = 15000;
const db = createPrismaClient();
const cipher = buildSecretCipher({ secrets: "app-key" } as never);
const t0 = Date.now();
const secs = (t: number) => Math.round((t - t0) / 100) / 10;
const log = (who: string, s: string) => console.log(`${String(secs(Date.now())).padStart(6)}s ${who.padEnd(6)} ${s}`);
let seed = 31;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

interface Typed {
  who: string;
  marker: string;
  start: number;
  end: number;
  phase: string;
}
interface LockedTry {
  who: string;
  marker: string;
  at: number;
  phase: string;
  /** The marker showed in that person's editor right after typing (a locked editor took the keys). */
  shown: boolean;
}
const typed: Typed[] = [];
const lockedTries: LockedTry[] = [];
const problems: string[] = [];
const notes: string[] = [];
const serverErrors: string[] = [];
const steps: { step: string; at: number; ms: number; result: string }[] = [];
const timings: Record<string, Record<string, number | null>> = {};
let phase = "start";
/** While set, people stop typing (the Input changed step needs a quiet document: any publish records its inputs). */
let hold = false;

// ---- recorder: the live copy, as a seventh connection that never edits ----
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
const rdoc = new Y.Doc();
/** When each marker first showed in the live copy. */
const seenAt = new Map<string, number>();
const MARKER = /\b[RL]\d+x\d+\b|OWNERx\d+/g;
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
  for (let i = 0; i < 100 && !prov.synced; i++) await sleep(100);
  rdoc.on("afterTransaction", () => {
    for (const m of plain(rdoc).match(MARKER) ?? []) if (!seenAt.has(m)) seenAt.set(m, Date.now());
  });
  log("rec", `recording (${plain(rdoc).length} characters)`);
}

// ---- the actors: the web API with a session cookie, the Origin and the CSRF value, as the page sends them ----
async function api(actor: Actor, method: string, path: string, body?: unknown) {
  const at = Date.now();
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      cookie: actor.cookie,
      origin: BASE,
      "x-wardby-csrf": actor.csrf,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON: only the status is used.
  }
  if (res.status >= 500) serverErrors.push(`${method} ${path.replace(/[A-Za-z0-9_-]{20,}/g, "<id>")} ${res.status}`);
  const code = typeof json.error === "string" ? json.error : typeof json.code === "string" ? json.code : null;
  return { status: res.status, json, code, ms: Date.now() - at };
}
const review = (actor: Actor, body: Record<string, unknown>) => api(actor, "POST", `/d/api/${DOC}/review`, body);
const current = () =>
  db.document.findUniqueOrThrow({
    where: { id: DOC },
    select: { reviewState: true, currentVersion: { select: { number: true, markdown: true } } },
  });
const versionOf = (n: number) =>
  db.documentVersion.findUniqueOrThrow({
    where: { documentId_number: { documentId: DOC, number: n } },
    select: { markdown: true },
  });
/** A verdict on the current version; a version published meanwhile is refused (document_version_conflict): retry. */
async function verdict(kind: "approve" | "request_changes"): Promise<number | null> {
  for (let tries = 1; tries <= 30; tries++) {
    const n = (await current()).currentVersion!.number;
    const r = await review(setup.reviewer, { action: "verdict", verdict: kind, versionNumber: n });
    steps.push({
      step: `${kind} v${n} (try ${tries})`,
      at: secs(Date.now()),
      ms: r.ms,
      result: r.code ?? `${r.status}`,
    });
    if (r.status === 200) {
      log("review", `${kind} v${n} after ${tries} tries (${r.ms} ms)`);
      return n;
    }
    if (r.code !== "document_version_conflict") {
      problems.push(`${kind} refused with ${r.code ?? r.status}`);
      return null;
    }
    await sleep(150);
  }
  problems.push(`${kind}: 30 version conflicts in a row`);
  return null;
}

// ---- the people ----
const browser = await chromium.launch();
async function join(who: string) {
  const [name, value] = people[who].split("=");
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.addCookies([{ name, value, domain: HOST, path: "/" }]);
  const page = await ctx.newPage();
  const errors: string[] = [];
  let loads = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(`console: ${m.text().slice(0, 160)}`);
  });
  page.on("response", (r) => {
    if (r.status() >= 500)
      serverErrors.push(`${who} ${r.request().method()} ${new URL(r.url()).pathname} ${r.status()}`);
  });
  page.on("load", () => loads++);
  // The live connection's closes, on the swarm's clock (a page that drops out of the live copy shows here).
  const sockets: string[] = [];
  page.on("websocket", (ws) => {
    if (!ws.url().includes("/d/live/")) return;
    const opened = secs(Date.now());
    ws.on("close", () => sockets.push(`${opened}s-${secs(Date.now())}s`));
  });
  await page.goto(`${BASE}/d/${DOC}`);
  await page.locator(".editor .ProseMirror").waitFor({ timeout: 45000 });
  for (let i = 0; i < 60 && !/Live/.test((await page.locator(".save").textContent()) ?? ""); i++)
    await page.waitForTimeout(250);
  return { who, page, errors, sockets, loads: () => loads, expectedLoads: 1, busy: Promise.resolve() };
}
type Person = Awaited<ReturnType<typeof join>>;
const editable = (p: Page) =>
  p
    .locator(".editor .ProseMirror")
    .getAttribute("contenteditable", { timeout: 2000 })
    .catch(() => null);
const banner = (p: Page) =>
  p
    .locator(".review-banner")
    .first()
    .textContent({ timeout: 2000 })
    .then((t) => t ?? "")
    .catch(() => "");
const editorText = (p: Page) =>
  p.locator(".editor .ProseMirror").evaluate((node) => {
    const copy = node.cloneNode(true) as HTMLElement;
    for (const c of Array.from(copy.querySelectorAll('[class*="caret"], [class*="cursor"]'))) c.remove();
    return copy.textContent ?? "";
  });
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
      (node.closest(".ProseMirror") as HTMLElement | null)?.focus();
    }, atEnd);

async function act(person: Person, n: number) {
  const { page: p, who } = person;
  const count = await p.locator(BLOCKS).count();
  if (!count) return;
  const i = Math.floor(rnd() * count);
  const roll = rnd();
  if ((await editable(p)) !== "true") {
    // Locked (or not yet editable): try to type anyway; the editor must not take it.
    const marker = `L${who.slice(1)}x${n}`;
    await p
      .locator(BLOCKS)
      .nth(i)
      .click({ timeout: 3000 })
      .catch(() => undefined);
    await p.keyboard.type(` ${marker}`, { delay: 20 });
    const shown = (await editorText(p).catch(() => "")).includes(marker);
    lockedTries.push({ who, marker, at: Date.now(), phase, shown });
    log(who, `tried ${marker} on a read-only page${shown ? " (it showed!)" : ""}`);
    return;
  }
  const marker = `R${who.slice(1)}x${n}`;
  const newLine = roll < 0.15;
  await caretIn(p, i, newLine || roll < 0.6);
  if (newLine) await p.keyboard.press("Enter");
  const start = Date.now();
  await p.keyboard.type(` ${marker}`, { delay: 35 });
  typed.push({ who, marker, start, end: Date.now(), phase });
}

/** ms from `since` until `test` holds on each page (null: not within `timeout`). */
async function untilEveryPage(
  crew: Person[],
  since: number,
  test: (p: Page) => Promise<boolean>,
  timeout: number,
): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  await Promise.all(
    crew.map(async ({ who, page }) => {
      out[who] = null;
      while (Date.now() - since < timeout) {
        if (await test(page).catch(() => false)) {
          out[who] = Date.now() - since;
          return;
        }
        await sleep(100);
      }
    }),
  );
  return out;
}

const crew: Person[] = [];
for (const who of Object.keys(people)) crew.push(await join(who));
log("all", `${crew.length} people in`);
const end = t0 + SECONDS * 1000;

// ---- the actors' script ----
const record: {
  finishedVersions?: { from: number; to: number; state: string };
  approved?: { number: number; hash: string; at: number };
  reopened?: { number: number; same: boolean };
  versionsWhileLocked?: number;
  inputChanged?: { chipShownOn: number; dismissedBy: string; cleared: boolean; goneOn: number };
} = {};
async function step(name: string, fraction: number, fn: () => Promise<void>) {
  await sleep(Math.max(0, t0 + fraction * SECONDS * 1000 - Date.now()));
  phase = name;
  log("actor", `--- ${name} ---`);
  try {
    await fn();
  } catch (err) {
    problems.push(`${name}: ${(err as Error).message.split("\n")[0].slice(0, 160)}`);
  }
}
const script = async () => {
  await step("finish", 0.08, async () => {
    const r = await review(setup.owner, { action: "finish", note: "Working notes for now" });
    steps.push({ step: "finish", at: secs(Date.now()), ms: r.ms, result: r.code ?? `${r.status}` });
    if (r.status !== 200) return void problems.push(`finish refused: ${r.code ?? r.status}`);
    const since = Date.now();
    const from = (await current()).currentVersion!.number;
    timings.finishBanner = await untilEveryPage(crew, since, async (p) => /Finished/.test(await banner(p)), 15000);
    for (const [who, ms] of Object.entries(timings.finishBanner))
      if (ms === null) problems.push(`finish: ${who}'s banner never said Finished`);
    // People keep typing: their versions leave it finished; the page stays editable (finished is not locked).
    // Until at least one of their versions is saved (the live copy saves at most 15 s after an edit), or 25 s.
    for (let i = 0; i < 100 && (await current()).currentVersion!.number === from; i++) await sleep(250);
    await sleep(1000);
    const now = await current();
    record.finishedVersions = { from, to: now.currentVersion!.number, state: now.reviewState };
    if (now.reviewState !== "finished")
      problems.push(`finish: people's versions moved it from finished to ${now.reviewState}`);
    for (const { who, page } of crew)
      if ((await editable(page)) !== "true") problems.push(`finish: ${who}'s editor is not editable while finished`);
  });
  await step("owner-version", 0.2, async () => {
    // The owner's own new version makes a finished document a draft again (PUT content, the editor's save path).
    for (let tries = 1; tries <= 20; tries++) {
      const cur = await current();
      const markdown = `${cur.currentVersion!.markdown ?? ""}\n\nOWNERx1 added this paragraph.\n`;
      const r = await api(setup.owner, "PUT", `/d/api/${DOC}/content`, {
        baseNumber: cur.currentVersion!.number,
        markdown,
      });
      steps.push({
        step: `owner version (try ${tries})`,
        at: secs(Date.now()),
        ms: r.ms,
        result: r.code ?? `${r.status}`,
      });
      if (r.status === 200) break;
      if (r.code !== "document_version_conflict") return void problems.push(`owner version refused: ${r.code}`);
      await sleep(200);
    }
    const since = Date.now();
    const state = (await current()).reviewState;
    if (state !== "draft") problems.push(`owner version: state is ${state}, expected draft`);
    timings.draftBanner = await untilEveryPage(crew, since, async (p) => /Working/.test(await banner(p)), 15000);
    for (const [who, ms] of Object.entries(timings.draftBanner))
      if (ms === null) problems.push(`owner version: ${who}'s banner never said Working`);
  });
  await step("submit", 0.3, async () => {
    const r = await review(setup.owner, { action: "submit", reviewers: [setup.reviewer.principalId] });
    steps.push({ step: "submit", at: secs(Date.now()), ms: r.ms, result: r.code ?? `${r.status}` });
    if (r.status !== 200) return void problems.push(`submit refused: ${r.code ?? r.status}`);
    timings.waitingBanner = await untilEveryPage(crew, Date.now(), async (p) => /Waiting/.test(await banner(p)), 15000);
  });
  await step("request-changes", 0.4, async () => {
    if ((await verdict("request_changes")) === null) return;
    const state = (await current()).reviewState;
    if (state !== "changes_requested") problems.push(`request changes: state is ${state}`);
  });
  await step("approve", 0.5, async () => {
    const n = await verdict("approve");
    if (n === null) return;
    const lockAt = Date.now();
    const approvedMd = (await versionOf(n)).markdown ?? "";
    record.approved = { number: n, hash: sha(approvedMd), at: lockAt };
    const state = (await current()).reviewState;
    if (state !== "approved") problems.push(`approve: state is ${state}`);
    timings.lock = await untilEveryPage(
      crew,
      lockAt,
      async (p) => (await editable(p)) === "false" && /Closed/.test(await banner(p)),
      LOCK_TIMEOUT_MS,
    );
    for (const [who, ms] of Object.entries(timings.lock))
      if (ms === null) problems.push(`approve: ${who}'s page did not lock within ${LOCK_TIMEOUT_MS} ms`);
  });
  await step("reopen", 0.64, async () => {
    const before = (await current()).currentVersion!.number;
    record.versionsWhileLocked = before - (record.approved?.number ?? before);
    if (record.versionsWhileLocked !== 0)
      problems.push(`lock: ${record.versionsWhileLocked} version(s) were saved while the document was approved`);
    const r = await review(setup.owner, { action: "reopen" });
    steps.push({ step: "reopen", at: secs(Date.now()), ms: r.ms, result: r.code ?? `${r.status}` });
    if (r.status !== 200) return void problems.push(`reopen refused: ${r.code ?? r.status}`);
    const since = Date.now();
    const after = await current();
    // The reopen's version is a copy of the approved one (read before anyone's next edit lands on it).
    const reopenedNumber = before + 1;
    const copy = (await versionOf(reopenedNumber)).markdown ?? "";
    const approvedMd = record.approved ? ((await versionOf(record.approved.number)).markdown ?? "") : "";
    record.reopened = { number: reopenedNumber, same: normalMarkdown(copy) === normalMarkdown(approvedMd) };
    if (!record.reopened.same)
      problems.push(`reopen: v${reopenedNumber} is not a copy of approved v${record.approved?.number}`);
    if (after.reviewState !== "in_review") problems.push(`reopen: state is ${after.reviewState}`);
    timings.unlock = await untilEveryPage(
      crew,
      since,
      async (p) => (await editable(p)) === "true" && /Waiting/.test(await banner(p)),
      15000,
    );
    for (const [who, ms] of Object.entries(timings.unlock))
      if (ms === null) problems.push(`reopen: ${who}'s editor stuck read-only (or banner not Waiting) after 15 s`);
  });
  await step("input-changed", 0.78, async () => {
    hold = true;
    await Promise.all(crew.map((c) => c.busy));
    // Quiet: wait until no version has been saved for 5 s (the live copy saves 3 s after the last edit).
    let last = (await current()).currentVersion!.number;
    let stableSince = Date.now();
    while (Date.now() - stableSince < 5000 && Date.now() - stableSince < 30000) {
      await sleep(250);
      const n = (await current()).currentVersion!.number;
      if (n !== last) {
        last = n;
        stableSince = Date.now();
      }
    }
    for (const { page } of crew)
      await page
        .getByRole("tab", { name: "Review" })
        .click({ timeout: 5000 })
        .catch(() => undefined);
    const inputNow = await db.document.findUniqueOrThrow({
      where: { id: INPUT },
      select: { currentVersion: { select: { number: true, markdown: true } } },
    });
    const v = await publishVersion(db, cipher, {
      documentId: INPUT,
      markdown: `${inputNow.currentVersion!.markdown ?? ""}\nAn agent added a line.\n`,
      via: "agent",
      expectedNumber: inputNow.currentVersion!.number,
    });
    log("agent", `published input v${v.number}`);
    const since = Date.now();
    const chip = (p: Page) => p.locator(".rv-flag-input button.ic-chip");
    timings.chip = await untilEveryPage(crew, since, async (p) => (await chip(p).count()) > 0, 20000);
    const shownOn = Object.values(timings.chip).filter((ms) => ms !== null).length;
    for (const [who, ms] of Object.entries(timings.chip))
      if (ms === null) problems.push(`input changed: no chip on ${who}'s open page within 20 s (live)`);
    if (shownOn < crew.length) {
      // The open pages did not learn of it: does a page loaded now show it? (Reloads are expected from here.)
      for (const c of crew) {
        if ((await chip(c.page).count()) > 0) continue;
        c.expectedLoads++;
        await c.page.reload();
        await c.page.locator(".editor .ProseMirror").waitFor({ timeout: 45000 });
        await c.page
          .getByRole("tab", { name: "Review" })
          .click({ timeout: 5000 })
          .catch(() => undefined);
      }
      timings.chipAfterReload = await untilEveryPage(crew, Date.now(), async (p) => (await chip(p).count()) > 0, 15000);
      for (const [who, ms] of Object.entries(timings.chipAfterReload))
        if (ms === null) problems.push(`input changed: no chip on ${who}'s page after a reload either`);
    }
    const dismisser = crew[Math.floor(rnd() * crew.length)];
    let cleared = false;
    if ((await chip(dismisser.page).count()) > 0) {
      await chip(dismisser.page).click({ timeout: 5000 });
      const pop = dismisser.page.locator(".rv-flag-input .ic-popover");
      await pop.getByRole("button", { name: "Dismiss flag" }).click({ timeout: 10000 });
      const goneSince = Date.now();
      timings.chipGone = await untilEveryPage(crew, goneSince, async (p) => (await chip(p).count()) === 0, 15000);
      for (const [who, ms] of Object.entries(timings.chipGone))
        if (ms === null) problems.push(`input changed: the chip stayed on ${who}'s page after Dismiss flag`);
      cleared = !!(await db.document.findUniqueOrThrow({ where: { id: DOC }, select: { inputVersionsCleared: true } }))
        .inputVersionsCleared;
      if (!cleared) problems.push("input changed: Dismiss flag stored nothing");
    }
    record.inputChanged = {
      chipShownOn: shownOn,
      dismissedBy: dismisser.who,
      cleared,
      goneOn: Object.values(timings.chipGone ?? {}).filter((ms) => ms !== null).length,
    };
    hold = false;
    phase = "after-input";
  });
};

await Promise.all([
  ...crew.map(async (person) => {
    let n = 0;
    while (Date.now() < end) {
      if (hold) {
        await sleep(200);
        continue;
      }
      person.busy = act(person, ++n).catch((e: Error) =>
        log(person.who, `action skipped: ${e.message.split("\n")[0].slice(0, 80)}`),
      );
      await person.busy;
      await person.page.waitForTimeout(400 + rnd() * 1200);
    }
  }),
  script(),
]);
log("all", "stop; quiet for 20 s");
for (const { page } of crew) await page.keyboard.press("Escape");
await sleep(20000);

// ---- checks ----
const squash = (s: string) => s.replace(/\s+/g, "");
const livePlain = plain(rdoc);
const pages: Record<string, { save: string; banner: string; liveClosed: string[] }> = {};
const diverged: Record<string, { onlyInPage: string[]; onlyInLive: string[] }> = {};
for (const { who, page, sockets } of crew) {
  pages[who] = {
    save: (
      (await page
        .locator(".save")
        .first()
        .textContent()
        .catch(() => "")) ?? ""
    ).trim(),
    banner: ((await banner(page)) ?? "").trim(),
    liveClosed: sockets,
  };
}
for (const { who, page } of crew) {
  if ((await editable(page)) !== "true") problems.push(`${who}'s editor is not editable at the end`);
  const shown = await editorText(page);
  if (squash(shown) !== squash(livePlain)) {
    const [x, y] = [squash(shown), squash(livePlain)];
    let i = 0;
    while (x[i] === y[i]) i++;
    problems.push(
      `${who}'s editor differs from the live copy at "${x.slice(Math.max(0, i - 20), i + 30)}" vs "${y.slice(Math.max(0, i - 20), i + 30)}"`,
    );
    // Which markers only one side has: the evidence for a page that left the live copy.
    const mine = new Set(shown.match(MARKER) ?? []);
    const live = new Set(livePlain.match(MARKER) ?? []);
    const at = (m: string) => {
      const t = typed.find((x) => x.marker === m);
      return t ? `${m}@${secs(t.start)}s` : m;
    };
    diverged[who] = {
      onlyInPage: [...mine].filter((m) => !live.has(m)).map(at),
      onlyInLive: [...live].filter((m) => !mine.has(m)).map(at),
    };
  }
}
const last = await db.documentVersion.findFirstOrThrow({
  where: { documentId: DOC },
  orderBy: { number: "desc" },
  select: { number: true, markdown: true },
});
if (normalMarkdown(last.markdown ?? "") !== normalMarkdown(liveDocToMarkdown(rdoc)))
  problems.push(`saved v${last.number} differs from the live copy`);
if (record.approved) {
  const now = sha((await versionOf(record.approved.number)).markdown ?? "");
  if (now !== record.approved.hash) problems.push(`approved v${record.approved.number} changed after approval`);
}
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
const lockAt = record.approved?.at ?? Infinity;
const approvedText = record.approved ? ((await versionOf(record.approved.number)).markdown ?? "") : "";
let kept = 0;
let interleavedCount = 0;
const lost: Typed[] = [];
/** Typed and seen in the live copy before the lock: in the approved version, or kept and saved later. */
const beforeLock = { typed: 0, inApproved: 0, savedLater: 0 };
for (const t of typed) {
  const k = has(livePlain, t.marker) || interleaved(livePlain, t.marker);
  if (k) kept++;
  if (k && !has(livePlain, t.marker)) interleavedCount++;
  if (!k) lost.push(t);
  if (t.end < lockAt && (seenAt.get(t.marker) ?? Infinity) < lockAt) {
    beforeLock.typed++;
    if (has(approvedText, t.marker)) beforeLock.inApproved++;
    else if (k) beforeLock.savedLater++;
  }
}
// A read-only page never takes a key: no locked try shows in the editor, the live copy or any version.
const allVersions = await db.documentVersion.findMany({ where: { documentId: DOC }, select: { markdown: true } });
for (const l of lockedTries) {
  if (l.shown) problems.push(`${l.who}: ${l.marker} showed in a read-only editor (${l.phase})`);
  if (has(livePlain, l.marker)) problems.push(`${l.marker}, typed on a read-only page, is in the live copy`);
  if (allVersions.some((v) => has(v.markdown ?? "", l.marker)))
    problems.push(`${l.marker}, typed on a read-only page, is in a saved version`);
}
for (const { who, errors, loads, expectedLoads } of crew) {
  if (errors.length) problems.push(`${who}: page errors: ${errors.slice(0, 2).join(" | ")}`);
  if (loads() > expectedLoads) problems.push(`${who}: page reloaded ${loads() - expectedLoads} time(s) by itself`);
}
if (serverErrors.length) problems.push(`5xx responses: ${serverErrors.slice(0, 3).join(" | ")}`);
const stats = (o: Record<string, number | null> | undefined) => {
  const xs = Object.values(o ?? {})
    .filter((x): x is number => x !== null)
    .sort((a, b) => a - b);
  return xs.length
    ? { pages: xs.length, minMs: xs[0], medianMs: xs[Math.floor(xs.length / 2)], maxMs: xs.at(-1) }
    : null;
};
const summary = {
  seconds: SECONDS,
  people: crew.length,
  typed: typed.length,
  kept,
  interleaved: interleavedCount,
  lost: lost.map((t) => `${t.marker} (${t.who}, ${secs(t.start)}s, ${t.phase})`),
  lockedTries: lockedTries.length,
  beforeLock,
  record,
  timings: Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, stats(v)])),
  finalVersion: last.number,
  finalState: (await current()).reviewState,
  serverErrors: serverErrors.length,
  pages,
  diverged,
  notes,
  problems,
};
writeFileSync(
  `${OUT}/review-swarm-result.json`,
  JSON.stringify({ summary, timings, steps, typed, lockedTries }, null, 2),
);
console.log("RESULT", JSON.stringify(summary, null, 2));
await browser.close();
await db.$disconnect();
finish(lost.length > 0 || problems.length > 0);
