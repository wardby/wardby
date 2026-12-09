// Work-pages swarm: six people in real (headless) browsers sit on an issue's view (/d/?issue=…) and on the work
// index's tabs, and act at random on the same sets: Park / Unpark and Stop / Reopen, Pin / Unpin past the limit, row
// expand and collapse, Approve; they hold the ⋯ menu and the Input changed popover open across live redraws, and keep
// keyboard focus on a control while others act. Scheduled races: two people press Resume stage at once, and one
// approves while another stops the same set. Sampled during the run (pins never past the limit, never Parked and
// Stopped at once) and checked at the end: each set's state is the same on every page, on a freshly loaded page and in
// the database. See README.md ("Work pages").
import "../../src/env.js";
import { readFileSync, writeFileSync } from "node:fs";
import { chromium, type Page, type Response } from "playwright";
import { createPrismaClient } from "../../src/core/db.js";
import { MAX_PINS_PER_ISSUE } from "../../src/core/work/pins.js";

import { BASE, HOST, OUT, finish, guardTarget } from "./config.js";
guardTarget();
interface SetInfo {
  id: string;
  stage: string;
  name: string;
  documents: string[];
  /** Waiting document id -> the person asked to review it. */
  waiting: Record<string, string>;
}
const setup = JSON.parse(readFileSync(`${OUT}/work-swarm.json`, "utf8")) as {
  workItemId: string;
  issue: string;
  writerAgentId: string;
  failedSetId: string;
  inputSetId: string;
  principals: Record<string, string>;
  sets: SetInfo[];
  people: Record<string, string>;
};
const { sets, people } = setup;
const SECONDS = Number(process.env.SWARM_SECONDS ?? 180);
const HOLD_MS = 2500;
const db = createPrismaClient();
const t0 = Date.now();
const secs = (t: number) => Math.round((t - t0) / 100) / 10;
const log = (who: string, s: string) => console.log(`${String(secs(Date.now())).padStart(6)}s ${who.padEnd(6)} ${s}`);
let seed = 47;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const key = (setId: string, control: string) => `[data-focus-key="row:${setId}:${control}"]`;

const problems: string[] = [];
const notes: string[] = [];
const serverErrors: string[] = [];
/** Every work API write the pages made: path -> status/code -> count. */
const writes: Record<string, Record<string, number>> = {};
const counts = {
  actions: {} as Record<string, number>,
  menuHolds: 0,
  menuClosedByRedraw: 0,
  menuHoldsWithRedraw: 0,
  menuClosedOtherwise: 0,
  popoverHolds: 0,
  popoverClosedByRedraw: 0,
  popoverHoldsWithRedraw: 0,
  popoverClosedOtherwise: 0,
  focusHolds: 0,
  focusHoldsWithRedraw: 0,
  focusStolen: 0,
  focusMovedRowLeft: 0,
  bothParkedAndStopped: 0,
};
const focusSteals: string[] = [];
const resumeRaces: {
  at: number;
  who: string[];
  results: string[];
  started: number;
  overlapping: number;
  runs: { startMs: number; endMs: number | null; status: string }[];
}[] = [];
const approveStopRaces: {
  at: number;
  approver: string;
  stopper: string;
  approve: string;
  stop: string;
  setState: string | null;
  docState: string;
}[] = [];
let maxPins = 0;
const pinSamples: number[] = [];

// ---- the people ----
// Redraws: removals under the work panel or the project view, counted by the page (an init script, plain JavaScript).
const REDRAWS = `(() => {
  window.__redraws = 0;
  const start = () => {
    new MutationObserver((ms) => {
      if (ms.some((m) => m.removedNodes.length > 0)) window.__redraws++;
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else addEventListener("DOMContentLoaded", start);
})();`;
type View = "issue" | "active" | "waiting";
const views: Record<string, View> = { s1: "issue", s2: "issue", s3: "issue", s4: "issue", s5: "active", s6: "waiting" };
const urlOf = (v: View) => (v === "issue" ? `${BASE}/d/?issue=${setup.issue}` : `${BASE}/d/?tab=${v}`);
const browser = await chromium.launch();
async function join(who: string) {
  const [name, value] = people[who].split("=");
  const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
  await ctx.addCookies([{ name, value, domain: HOST, path: "/" }]);
  await ctx.addInitScript(REDRAWS);
  const page = await ctx.newPage();
  const errors: string[] = [];
  let loads = 0;
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    // A refused write (pin_limit, a version conflict) is a 4xx the page answers in its status line: not an error.
    if (m.type() === "error" && !/status of 4\d\d/.test(m.text())) errors.push(`console: ${m.text().slice(0, 160)}`);
  });
  page.on("dialog", (d) => {
    errors.push(`browser dialog: ${d.type()}`);
    void d.dismiss();
  });
  page.on("load", () => loads++);
  page.on("response", (r) => void noteResponse(who, r));
  const view = views[who];
  await page.goto(urlOf(view));
  await page.locator(view === "issue" ? ".project-view" : ".work-page").waitFor({ timeout: 45000 });
  await page
    .locator(sets.map((s) => key(s.id, "toggle")).join(", "))
    .first()
    .waitFor({ timeout: 20000 });
  return { who, view, page, errors, loads: () => loads, busy: Promise.resolve() as Promise<unknown>, reserved: false };
}
type Person = Awaited<ReturnType<typeof join>>;
async function noteResponse(who: string, r: Response) {
  const url = new URL(r.url());
  if (r.status() >= 500) serverErrors.push(`${who} ${r.request().method()} ${url.pathname} ${r.status()}`);
  if (r.request().method() !== "POST" || !url.pathname.startsWith("/web/api/work/")) return;
  let code = String(r.status());
  if (r.status() >= 400) {
    const body = (await r.json().catch(() => ({}))) as { error?: string };
    code = body.error ?? code;
  }
  const path = url.pathname.slice("/web/api/work/".length);
  writes[path] ??= {};
  writes[path][code] = (writes[path][code] ?? 0) + 1;
}
const count = (what: string) => (counts.actions[what] = (counts.actions[what] ?? 0) + 1);
const redraws = (p: Page) => p.evaluate<number>("window.__redraws || 0").catch(() => 0);
const activeKey = (p: Page) =>
  p.evaluate<string | null>("document.activeElement && document.activeElement.getAttribute('data-focus-key')");
const visible = (p: Page, sel: string) =>
  p
    .locator(sel)
    .first()
    .isVisible()
    .catch(() => false);
/** Clicks the first visible match; false when there is none. */
async function clickIf(p: Page, sel: string): Promise<boolean> {
  const l = p.locator(sel).first();
  if (!(await l.isVisible().catch(() => false))) return false;
  if (await l.isDisabled().catch(() => true)) return false;
  await l.click({ timeout: 3000 });
  return true;
}
async function expand(p: Page, setId: string) {
  const t = p.locator(key(setId, "toggle")).first();
  if ((await t.getAttribute("aria-expanded").catch(() => null)) === "false") await t.click({ timeout: 3000 });
}

/** Park… or Stop… through its dialog; the reason, then the dialog's own button. Returns what the dialog said. */
async function workStateDialog(p: Page, setId: string, state: "park" | "stop", go?: Promise<void>): Promise<string> {
  for (let i = 0; i < 20 && !(await visible(p, key(setId, state))); i++) await sleep(100);
  if (!(await clickIf(p, key(setId, state)))) return "no button";
  const dialog = p.locator("dialog.work-dialog[open]");
  await dialog.waitFor({ timeout: 3000 });
  await dialog.locator("textarea").fill(`swarm ${state} ${secs(Date.now())}`);
  if (go) await go;
  await dialog.getByRole("button", { name: state === "park" ? "Park" : "Stop", exact: true }).click({ timeout: 3000 });
  for (let i = 0; i < 50; i++) {
    if (!(await dialog.isVisible().catch(() => false))) return "done";
    const err = await dialog
      .locator(".dlg-error")
      .textContent({ timeout: 200 })
      .catch(() => "");
    if (err) {
      await p.keyboard.press("Escape");
      return `refused: ${err}`;
    }
    const result = await dialog
      .locator(".dlg-result")
      .textContent({ timeout: 200 })
      .catch(() => "");
    if (result) {
      await dialog.getByRole("button", { name: "Close" }).click({ timeout: 3000 });
      return `done: ${result}`;
    }
    await sleep(100);
  }
  await p.keyboard.press("Escape");
  return "dialog stuck";
}

/** Holds something open (or focused) for HOLD_MS while others act, and says whether a redraw happened meanwhile. */
async function hold(p: Page, still: () => Promise<boolean>): Promise<{ redrawn: boolean; kept: boolean }> {
  const before = await redraws(p);
  await sleep(HOLD_MS);
  const kept = await still();
  return { redrawn: (await redraws(p)) > before, kept };
}

async function act(person: Person) {
  const { page: p, who, view } = person;
  const set = pick(sets);
  const roll = rnd();
  await p.keyboard.press("Escape");
  if (roll < 0.25) {
    // Park / Unpark / Stop / Reopen.
    count("workState");
    if (await clickIf(p, key(set.id, "work-reopen"))) return log(who, `reopen/unpark ${set.stage}`);
    const state = rnd() < 0.6 ? "park" : "stop";
    log(who, `${state} ${set.stage}: ${await workStateDialog(p, set.id, state)}`);
    return;
  }
  if (roll < 0.45) {
    // Pins are on the issue view only; the index people expand or collapse a row instead.
    if (view !== "issue") {
      count("toggle");
      await clickIf(p, key(set.id, "toggle"));
      return;
    }
    count("pin");
    const doc = pick(set.documents);
    await expand(p, set.id);
    if (await clickIf(p, key(set.id, `pin-${doc}`))) log(who, `pin toggle ${set.stage}`);
    return;
  }
  if (roll < 0.48 && view === "waiting") {
    // Approve from Waiting for me (the issue view's approvals are kept for the Approve-against-Stop race).
    count("approve");
    const btn = p.locator('[data-focus-key*=":approve-"]');
    if (await clickIf(p, '[data-focus-key*=":approve-"]')) log(who, `approve (${await btn.count()} offered)`);
    return;
  }
  if (roll < 0.62) {
    // The ⋯ menu stays open across live redraws.
    if (!(await clickIf(p, key(set.id, "more")))) return;
    counts.menuHolds++;
    const btn = p.locator(key(set.id, "more")).first();
    const r = await hold(
      p,
      async () =>
        (await btn.getAttribute("aria-expanded").catch(() => null)) === "true" &&
        (await visible(p, `${key(set.id, "more")} ~ [role="menu"]`)),
    );
    if (r.redrawn) counts.menuHoldsWithRedraw++;
    if (!r.kept && r.redrawn) counts.menuClosedByRedraw++;
    if (!r.kept && !r.redrawn) counts.menuClosedOtherwise++;
    await p.keyboard.press("Escape");
    return;
  }
  if (roll < 0.7) {
    // The Input changed popover stays open across live redraws.
    if (!(await clickIf(p, key(setup.inputSetId, "inputs")))) return;
    counts.popoverHolds++;
    const r = await hold(p, () => visible(p, ".w-marks .ic-popover"));
    if (r.redrawn) counts.popoverHoldsWithRedraw++;
    if (!r.kept && r.redrawn) counts.popoverClosedByRedraw++;
    if (!r.kept && !r.redrawn) counts.popoverClosedOtherwise++;
    await p.keyboard.press("Escape");
    return;
  }
  if (roll < 0.82) {
    // Keyboard focus on a row's toggle, then Tab: a redraw must not take focus away.
    const t = p.locator(key(set.id, "toggle")).first();
    if (!(await t.isVisible().catch(() => false))) return;
    await t.focus();
    // Reached by the keyboard: Tab away and back.
    await p.keyboard.press("Tab");
    await p.keyboard.press("Shift+Tab");
    const focused = await activeKey(p);
    if (!focused) return;
    counts.focusHolds++;
    const r = await hold(p, async () => (await activeKey(p)) === focused);
    if (r.redrawn) counts.focusHoldsWithRedraw++;
    if (!r.kept) {
      // The held row left the list (its set was stopped or approved off this index tab): focus moving to another
      // row's control or to the selected tab is the intended behaviour. Only focus lost from the controls counts.
      const now = await activeKey(p);
      const rowGone = (await p.locator(`[data-focus-key="${focused}"]`).count()) === 0;
      if (rowGone && now && (now.startsWith("row:") || now.startsWith("tab:"))) {
        counts.focusMovedRowLeft++;
        return;
      }
      counts.focusStolen++;
      focusSteals.push(
        `${who} ${secs(Date.now())}s ${focused.replace(/[A-Za-z0-9_-]{20,}/g, "<id>")} -> ${String(await activeKey(p)).replace(/[A-Za-z0-9_-]{20,}/g, "<id>")}`,
      );
    }
    return;
  }
  count("toggle");
  await clickIf(p, key(set.id, "toggle"));
}

/** Rows that show Parked and Stopped at once (flags, or Unpark beside Reopen). */
const bothFlags = (p: Page) =>
  p.evaluate<number>(`[...document.querySelectorAll(".w-row")].filter((r) =>
    r.querySelector(".w-flag-parked") && r.querySelector(".w-flag-stopped")).length`);

const crew: Person[] = [];
for (const who of Object.keys(people)) crew.push(await join(who));
log("all", `${crew.length} people in`);
const end = t0 + SECONDS * 1000;
const issuePeople = crew.filter((c) => c.view === "issue");
/** Waits for a person's current action and keeps their loop out until released. */
async function reserve(...ps: Person[]) {
  for (const p of ps) p.reserved = true;
  await Promise.all(ps.map((p) => p.busy));
  for (const p of ps) await p.page.keyboard.press("Escape");
}
const release = (...ps: Person[]) => ps.forEach((p) => (p.reserved = false));

async function resumeRace() {
  const [a, b] = [...issuePeople].sort(() => rnd() - 0.5).slice(0, 2);
  await reserve(a, b);
  try {
    const sel = key(setup.failedSetId, "resume");
    // Parked or stopped work offers no Resume stage: one of them unparks (or reopens) it first.
    if (await clickIf(a.page, key(setup.failedSetId, "work-reopen"))) log(a.who, "reopen/unpark Build for the race");
    await expand(a.page, setup.failedSetId);
    await expand(b.page, setup.failedSetId);
    for (let i = 0; i < 50 && !((await visible(a.page, sel)) && (await visible(b.page, sel))); i++) await sleep(100);
    if (!(await visible(a.page, sel)) || !(await visible(b.page, sel))) {
      const flag = await a.page
        .locator(`${key(setup.failedSetId, "toggle")}`)
        .first()
        .evaluate((t) => t.closest(".w-row")?.querySelector(".w-marks")?.textContent ?? "")
        .catch(() => "");
      notes.push(
        `${secs(Date.now())}s resume race skipped: Resume stage not shown (row marks: "${flag.slice(0, 80)}")`,
      );
      return;
    }
    const since = new Date();
    const wait = (p: Page) =>
      p
        .waitForResponse((r) => r.url().includes("/web/api/work/resume"), { timeout: 15000 })
        .then(async (r) =>
          r.status() === 200
            ? "started"
            : (((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status()}`),
        )
        .catch(() => "no response");
    const results = await Promise.all(
      [a, b].map(async (x) => {
        const res = wait(x.page);
        await x.page.locator(sel).first().click({ timeout: 3000, noWaitAfter: true });
        return res;
      }),
    );
    await sleep(3000);
    // Runs the two of them started since (they are held out of every other action meanwhile). Here a started run
    // fails at once (its model is not in the catalog), so a second start after the first ended is a fresh resume,
    // not a duplicate: only runs that were going at the same time count as a double start.
    const runs = await db.run.findMany({
      where: { triggeredById: { in: [setup.principals[a.who], setup.principals[b.who]] }, startedAt: { gte: since } },
      orderBy: { startedAt: "asc" },
      select: { startedAt: true, finishedAt: true, status: true },
    });
    const started = runs.length;
    const overlapping = runs.filter(
      (r, i) => i > 0 && r.startedAt.getTime() < (runs[i - 1].finishedAt?.getTime() ?? Infinity),
    ).length;
    resumeRaces.push({
      at: secs(since.getTime()),
      who: [a.who, b.who],
      results,
      started,
      overlapping,
      runs: runs.map((r) => ({
        startMs: r.startedAt.getTime() - since.getTime(),
        endMs: r.finishedAt ? r.finishedAt.getTime() - since.getTime() : null,
        status: r.status,
      })),
    });
    log("race", `resume ${a.who}+${b.who}: ${results.join(", ")}; runs started ${started}, at once ${overlapping}`);
    if (overlapping > 0)
      problems.push(`double Resume at ${secs(since.getTime())}s: ${overlapping + 1} runs going at once`);
  } finally {
    release(a, b);
  }
}

async function approveStopRace() {
  // A set with a document still waiting for one of the issue-view people, and not parked or stopped.
  const rows = await db.documentSet.findMany({
    where: { id: { in: sets.map((s) => s.id) } },
    select: { id: true, workState: true },
  });
  const candidates: { set: SetInfo; doc: string; reviewer: Person }[] = [];
  for (const s of sets) {
    if (rows.find((r) => r.id === s.id)?.workState) continue;
    for (const [doc, who] of Object.entries(s.waiting)) {
      const d = await db.document.findUniqueOrThrow({ where: { id: doc }, select: { reviewState: true } });
      const reviewer = issuePeople.find((c) => c.who === who);
      if (d.reviewState === "in_review" && reviewer) candidates.push({ set: s, doc, reviewer });
    }
  }
  if (!candidates.length) return void notes.push(`${secs(Date.now())}s approve/stop race skipped: nothing waiting`);
  const { set, doc, reviewer } = pick(candidates);
  const stopper = pick(issuePeople.filter((c) => c !== reviewer));
  await reserve(reviewer, stopper);
  try {
    await expand(reviewer.page, set.id);
    await expand(stopper.page, set.id);
    const approveSel = key(set.id, `approve-${doc}`);
    if (!(await visible(reviewer.page, approveSel))) {
      notes.push(`${secs(Date.now())}s approve/stop race skipped: no Approve on ${reviewer.who}'s page`);
      return;
    }
    let fire!: () => void;
    const go = new Promise<void>((r) => (fire = r));
    const approveRes = reviewer.page
      .waitForResponse((r) => r.url().includes(`/d/api/${doc}/review`), { timeout: 15000 })
      .then(async (r) =>
        r.status() === 200
          ? "approved"
          : (((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status()}`),
      )
      .catch(() => "no response");
    const stopDone = workStateDialog(stopper.page, set.id, "stop", go);
    // The stopper's reason is typed: both buttons are pressed together.
    await sleep(800);
    fire();
    await reviewer.page.locator(approveSel).first().click({ timeout: 3000, noWaitAfter: true });
    const [approve, stop] = await Promise.all([approveRes, stopDone]);
    const s = await db.documentSet.findUniqueOrThrow({ where: { id: set.id }, select: { workState: true } });
    const d = await db.document.findUniqueOrThrow({ where: { id: doc }, select: { reviewState: true } });
    approveStopRaces.push({
      at: secs(Date.now()),
      approver: reviewer.who,
      stopper: stopper.who,
      approve,
      stop,
      setState: s.workState,
      docState: d.reviewState,
    });
    log(
      "race",
      `approve(${reviewer.who})=${approve} vs stop(${stopper.who})=${stop}: set ${s.workState}, doc ${d.reviewState}`,
    );
    if (approve === "approved" && d.reviewState !== "approved")
      problems.push(`approve answered ok but the document is ${d.reviewState}`);
    if (approve !== "approved" && d.reviewState === "approved")
      problems.push(`approve refused (${approve}) but the document is approved`);
    // Others keep acting meanwhile (a park may follow at once): a note, not a problem.
    if (stop.startsWith("done") && s.workState !== "stopped")
      notes.push(`${secs(Date.now())}s stop answered done; the set is already ${s.workState}`);
  } finally {
    release(reviewer, stopper);
  }
}

// Pins: sampled from the database every 200 ms; never past the limit.
const sampler = setInterval(() => {
  void db.documentPin.count({ where: { workItemId: setup.workItemId } }).then((n) => {
    pinSamples.push(n);
    if (n > maxPins) maxPins = n;
  });
}, 200);

await Promise.all([
  ...crew.map(async (person) => {
    while (Date.now() < end) {
      if (person.reserved) {
        await sleep(100);
        continue;
      }
      person.busy = act(person).catch((e: Error) =>
        log(person.who, `action skipped: ${e.message.split("\n")[0].slice(0, 90)}`),
      );
      await person.busy;
      const both = await bothFlags(person.page).catch(() => 0);
      if (both) {
        counts.bothParkedAndStopped += both;
        problems.push(`${person.who} at ${secs(Date.now())}s: a row shows Parked and Stopped at once`);
      }
      await sleep(300 + rnd() * 900);
    }
  }),
  (async () => {
    // Races, spaced through the run: Resume stage twice at once, then Approve against Stop.
    let k = 0;
    for (let at = 0.12; at < 0.95; at += 0.12) {
      await sleep(Math.max(0, t0 + at * SECONDS * 1000 - Date.now()));
      if (Date.now() >= end) break;
      try {
        if (k++ % 2 === 0) await resumeRace();
        else await approveStopRace();
      } catch (err) {
        notes.push(`race failed: ${(err as Error).message.trim().split("\n").slice(-1)[0].slice(0, 160)}`);
      }
    }
  })(),
]);
clearInterval(sampler);
log("all", "stop; quiet for 15 s");
for (const { page } of crew) await page.keyboard.press("Escape");
await sleep(15000);

// ---- one last pin change on a quiet page: the other issue pages should show it without any other event ----
const pinLive: { by: string; pinned: boolean; shownOn: string[]; notShownOn: string[] } | null = await (async () => {
  const [by, ...others] = issuePeople;
  const s = sets[0];
  const doc = s.documents[3];
  await expand(by.page, s.id);
  for (const o of others) await expand(o.page, s.id);
  const sel = key(s.id, `pin-${doc}`);
  const was = (await by.page.locator(sel).first().getAttribute("aria-pressed")) === "true";
  if (!was && (await db.documentPin.count({ where: { workItemId: setup.workItemId } })) >= MAX_PINS_PER_ISSUE) {
    // At the limit: unpin it somewhere else first is not needed; unpinning shows the same.
    notes.push("last pin check: at the limit, skipped");
    return null;
  }
  await by.page.locator(sel).first().click({ timeout: 3000 });
  await sleep(10000);
  const shownOn: string[] = [];
  const notShownOn: string[] = [];
  for (const o of others)
    ((await o.page.locator(sel).first().getAttribute("aria-pressed")) === String(!was) ? shownOn : notShownOn).push(
      o.who,
    );
  log(
    "check",
    `${by.who} ${was ? "unpinned" : "pinned"} a document: shown live on ${shownOn.length} of ${others.length}`,
  );
  if (notShownOn.length)
    problems.push(
      `${by.who}'s ${was ? "unpin" : "pin"} on a quiet issue view did not reach ${notShownOn.join(", ")} within 10 s`,
    );
  return { by: by.who, pinned: !was, shownOn, notShownOn };
})();

// ---- checks: every page, a freshly loaded page and the database agree on each set ----
interface Seen {
  present: boolean;
  state: string;
  parked: boolean;
  stopped: boolean;
  pinned: string[];
}
const readPage = (p: Page): Promise<Record<string, Seen>> =>
  p.evaluate(
    ({ ids, docs }) => {
      const out: Record<string, Seen> = {};
      for (const id of ids) {
        const toggle = document.querySelector(`[data-focus-key="row:${id}:toggle"]`);
        const row = toggle?.closest(".w-row");
        const pinned = (docs[id] as string[]).filter(
          (d) =>
            document.querySelector(`[data-focus-key="row:${id}:pin-${d}"]`)?.getAttribute("aria-pressed") === "true",
        );
        out[id] = {
          present: !!row,
          state: row?.querySelector(".w-state")?.textContent?.trim() ?? "",
          parked: !!row?.querySelector(".w-flag-parked"),
          stopped: !!row?.querySelector(".w-flag-stopped"),
          pinned,
        };
      }
      return out;
    },
    { ids: sets.map((s) => s.id), docs: Object.fromEntries(sets.map((s) => [s.id, s.documents])) },
  );
const truth = Object.fromEntries(
  await Promise.all(
    sets.map(async (s) => {
      const row = await db.documentSet.findUniqueOrThrow({ where: { id: s.id }, select: { workState: true } });
      const pins = await db.documentPin.findMany({
        where: { workItemId: setup.workItemId, documentId: { in: s.documents } },
        select: { documentId: true },
      });
      const docs = await db.document.findMany({
        where: { id: { in: s.documents } },
        select: { id: true, reviewState: true },
      });
      return [
        s.id,
        {
          workState: row.workState,
          pinned: pins.map((p) => p.documentId).sort(),
          states: Object.fromEntries(docs.map((d) => [d.id.slice(-6), d.reviewState])),
        },
      ] as const;
    }),
  ),
);
// A fresh page of the issue view (s1's session) is the reference the live pages are compared with.
const freshCtx = await browser.newContext({ viewport: { width: 1300, height: 900 } });
{
  const [name, value] = people.s1.split("=");
  await freshCtx.addCookies([{ name, value, domain: HOST, path: "/" }]);
}
const fresh = await freshCtx.newPage();
await fresh.goto(urlOf("issue"));
await fresh.locator(".project-view").waitFor({ timeout: 45000 });
await fresh.locator(key(sets[0].id, "toggle")).first().waitFor({ timeout: 20000 });
await sleep(1000);
const reference = await readPage(fresh);
const stageOf = (id: string) => sets.find((s) => s.id === id)?.stage ?? id;
const pageViews: Record<string, Record<string, Seen>> = { fresh: reference };
for (const s of sets) {
  const t = truth[s.id];
  const ref = reference[s.id];
  if (ref.parked !== (t.workState === "parked"))
    problems.push(`fresh page: ${s.stage} parked=${ref.parked}, database ${t.workState}`);
  if (ref.stopped !== (t.workState === "stopped"))
    problems.push(`fresh page: ${s.stage} stopped=${ref.stopped}, database ${t.workState}`);
  if (JSON.stringify([...ref.pinned].sort()) !== JSON.stringify(t.pinned))
    problems.push(`fresh page: ${s.stage} pins differ from the database`);
}
for (const { who, view, page } of crew) {
  const seen = await readPage(page);
  pageViews[who] = seen;
  for (const s of sets) {
    const got = seen[s.id];
    const t = truth[s.id];
    if (view === "issue") {
      const ref = reference[s.id];
      for (const f of ["present", "state", "parked", "stopped"] as const)
        if (got[f] !== ref[f])
          problems.push(`${who}: ${stageOf(s.id)} ${f} "${got[f]}" on the live page, "${ref[f]}" on a fresh one`);
      if (JSON.stringify([...got.pinned].sort()) !== JSON.stringify(t.pinned))
        problems.push(`${who}: ${s.stage} shows ${got.pinned.length} pinned, the database ${t.pinned.length}`);
    } else if (got.present) {
      // The index: a stopped set has left Waiting and Active; a shown row's flags are the database's.
      if (t.workState === "stopped") problems.push(`${who}: stopped ${s.stage} still on the ${view} tab`);
      if (got.parked !== (t.workState === "parked"))
        problems.push(`${who}: ${s.stage} parked=${got.parked}, database ${t.workState}`);
    }
  }
}
// Pinned section of each issue page = the database's pins.
const dbPins = await db.documentPin.count({ where: { workItemId: setup.workItemId } });
for (const { who, page } of [...issuePeople, { who: "fresh", page: fresh }]) {
  const n = await page.locator(".pin-row").count();
  if (n !== dbPins) problems.push(`${who}: Pinned lists ${n}, the database ${dbPins}`);
}
if (maxPins > MAX_PINS_PER_ISSUE) problems.push(`pins reached ${maxPins}, over the limit of ${MAX_PINS_PER_ISSUE}`);
for (const { who, errors, loads } of crew) {
  if (errors.length) problems.push(`${who}: page errors: ${errors.slice(0, 2).join(" | ")}`);
  if (loads() > 1) problems.push(`${who}: page reloaded ${loads() - 1} time(s)`);
}
if (serverErrors.length) problems.push(`5xx responses: ${serverErrors.slice(0, 3).join(" | ")}`);
if (counts.focusStolen) problems.push(`focus was taken from a focused control ${counts.focusStolen} time(s)`);
const summary = {
  seconds: SECONDS,
  people: crew.map((c) => `${c.who}:${c.view}`),
  counts,
  maxPins,
  pinLimit: MAX_PINS_PER_ISSUE,
  pinSamples: pinSamples.length,
  writes,
  resumeRaces,
  approveStopRaces,
  focusSteals,
  pinLive,
  truth: Object.fromEntries(Object.entries(truth).map(([id, t]) => [stageOf(id), t])),
  serverErrors: serverErrors.length,
  notes,
  problems,
};
writeFileSync(`${OUT}/work-swarm-result.json`, JSON.stringify({ summary, pageViews }, null, 2));
console.log("RESULT", JSON.stringify(summary, null, 2));
await browser.close();
await db.$disconnect();
finish(problems.length > 0);
