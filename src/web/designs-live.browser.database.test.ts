/**
 * Live editing of a design on the real design page (Chromium, real PostgreSQL, the live server): two writers open
 * one design; one builds the board, both say "Live"; typing reaches the other page with no reload and is saved by the
 * server as a version; presence outlines; Undo of your own change; switching boards; renaming a board. The other
 * design browser tests run without the live server, so they keep covering the page's usual saving. Skipped without
 * DATABASE_URL or Playwright's Chromium.
 */
import { existsSync, readFileSync } from "node:fs";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { JSDOM } from "jsdom";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { BOARD_ROOT, boardMaps, htmlOf } from "../core/documents/boards/live/model.js";
import { buildBoard } from "./live/design.test-support.js";
import { loadVersionFiles } from "../core/documents/files.js";
import { createDocument, publishVersion } from "../core/documents/service.js";
import { reopenDocument, reviewDocument, submitForReview } from "../core/documents/review.js";
import { createThread } from "../core/documents/comments.js";
import { anchorForElement } from "../core/documents/element-anchors.js";
import { attachSecret, createSecret } from "../core/secrets.js";
import { startTestWebServer, TEST_CIPHER, type BrowserCookie, type TestWebServer } from "./test-server.test-support.js";

/** GrapesJS 0.23.9's canvas iframe. */
const CANVAS = "iframe.gjs-frame";
const coffee = (p: string) =>
  readFileSync(new URL(`../core/documents/boards/fixtures/coffee/${p}`, import.meta.url), "utf8");
const files = (): Record<string, string> => ({
  "manifest.json": coffee("manifest.json"),
  ...Object.fromEntries(
    ["home", "menu", "about", "visit"].map((id) => [`boards/${id}.html`, coffee(`boards/${id}.html`)]),
  ),
});

/**
 * Holds the server's side of the page's live WebSocket back for `ms` (the join waits that long), then passes it
 * through in order: the page's own messages go out at once.
 */
async function slowLive(page: Page, ms: number): Promise<void> {
  await page.routeWebSocket(/\/d\/live\//, (ws) => {
    const server = ws.connectToServer();
    let queue = new Promise<void>((resolve) => setTimeout(resolve, ms));
    server.onMessage((m) => {
      queue = queue.then(() => ws.send(m));
    });
  });
}

/**
 * In-page, before the bundle: what the first frame after DOMContentLoaded showed (window.__firstFrame), and what
 * the editor's canvas held when the preview went (window.__previewGone).
 */
const PREVIEW_WATCH = `addEventListener("DOMContentLoaded", () => {
  requestAnimationFrame(() => {
    const board = document.querySelector(".canvas-preview iframe")?.contentDocument;
    window.__firstFrame = {
      title: document.querySelector(".topbar .title")?.textContent ?? null,
      preview: document.querySelectorAll(".canvas-preview iframe").length,
      heading: board?.querySelector("h1")?.textContent ?? null,
      styled: board ? board.querySelectorAll("style").length > 0 : false,
      mode: board?.compatMode ?? null,
      tabs: [...document.querySelectorAll(".boards li .name")].map((n) => n.textContent),
      canvas: document.querySelectorAll("${CANVAS}").length,
    };
  });
  if (!document.querySelector(".canvas-preview")) return;
  const watcher = new MutationObserver(() => {
    if (document.querySelector(".canvas-preview")) return;
    watcher.disconnect();
    const canvas = document.querySelector("${CANVAS}");
    window.__previewGone = { heading: canvas?.contentDocument?.querySelector("h1")?.textContent ?? null };
  });
  watcher.observe(document.body, { childList: true, subtree: true });
});`;

/** In-page: for every key the editor's canvas takes, the board list's state then (window.__canvasKeys). */
const KEYS_WATCH = `window.__canvasKeys = [];
setInterval(() => {
  const doc = document.querySelector("${CANVAS}")?.contentDocument;
  if (!doc || doc.__keysWatched) return;
  doc.__keysWatched = true;
  doc.addEventListener(
    "keydown",
    () =>
      window.__canvasKeys.push({
        busy: document.querySelector(".boards")?.getAttribute("aria-busy") ?? null,
        preview: !!document.querySelector(".canvas-preview"),
        marked: document.querySelector(".boards li.on")?.getAttribute("data-board") ?? null,
      }),
    true,
  );
}, 1);`;

/** Whether the canvas, the comment pins and others' outlines are inert (take no clicks or keys). */
const layersInert = (p: Page): Promise<boolean[]> =>
  Promise.all(
    [".canvas", ".pins", ".people"].map((sel) =>
      p.locator(`.canvas-wrap > ${sel}`).evaluate((el: { inert: boolean }) => el.inert),
    ),
  );

/**
 * In-page: once the first fidelity pass starts (the board list turns busy), the canvas's getComputedStyle throws
 * once, so the pass fails part-way (window.__passBroke).
 */
const THROW_IN_PASS = `addEventListener("DOMContentLoaded", () => {
  const watch = new MutationObserver(() => {
    if (document.querySelector(".boards")?.getAttribute("aria-busy") !== "true") return;
    watch.disconnect();
    const win = document.querySelector("${CANVAS}")?.contentWindow;
    if (!win) return;
    const real = win.getComputedStyle;
    win.getComputedStyle = function () {
      win.getComputedStyle = real;
      window.__passBroke = true;
      throw new Error("pass-broke");
    };
  });
  watch.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["aria-busy"] });
});`;

/** In the page: the canvas heading's centre in page coordinates (read at once; a locator would wait). */
async function headingPoint(p: Page): Promise<{ x: number; y: number }> {
  const at = await p.evaluate((sel: string) => {
    type Rect = { x: number; y: number; width: number; height: number };
    type El = { getBoundingClientRect(): Rect; contentDocument?: { querySelector(s: string): El | null } | null };
    const frame = (
      globalThis as unknown as { document: { querySelector(s: string): El | null } }
    ).document.querySelector(sel);
    const h = frame?.contentDocument?.querySelector("h1");
    if (!frame || !h) return null;
    const f = frame.getBoundingClientRect();
    const r = h.getBoundingClientRect();
    return { x: f.x + r.x + r.width / 2, y: f.y + r.y + r.height / 2 };
  }, CANVAS);
  if (!at) throw new Error("no canvas heading");
  return at;
}

/**
 * Holds back the server's board roles ("build this board" or "read it") on the page's live socket until the returned
 * function is called: a board this page opens stays locked (shown, taking no edits) until then.
 */
async function holdBoardRoles(p: Page): Promise<() => void> {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await p.routeWebSocket(/\/d\/live\//, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => {
      if ((typeof m === "string" ? m : m.toString("latin1")).includes('"role"')) void gate.then(() => ws.send(m));
      else ws.send(m);
    });
  });
  return () => release();
}

/** Whether the page holds a double-click for when the board takes edits. */
const heldDouble = (p: Page) => p.locator("#app[data-held-double]").count();
/** The computed pointer over the canvas heading. */
const headingCursor = (p: Page) =>
  p
    .frameLocator(CANVAS)
    .locator("h1")
    .first()
    .evaluate((el: { ownerDocument: { defaultView: unknown } }) => {
      const win = el.ownerDocument.defaultView as { getComputedStyle(e: unknown): { cursor: string } };
      return win.getComputedStyle(el).cursor;
    });
/** Nothing in the canvas is being edited, after the board took edits and a moment passed. */
async function nothingEditing(p: Page): Promise<void> {
  await expect.poll(() => p.locator(".canvas-wrap.busy").count(), { timeout: 15_000 }).toBe(0);
  await p.waitForTimeout(500);
  expect(await p.frameLocator(CANVAS).locator("[contenteditable='true']").count()).toBe(0);
}

/**
 * In-page: the crossfade between pages takes 4 s (styles.css says 140 ms), so a test can act inside it; the test ends
 * it early with skipTransition() (a held double-click expires after 2 s).
 */
const SLOW_ARRIVAL = `(() => {
  const add = () => {
    const st = document.createElement("style");
    st.textContent = "::view-transition-old(root), ::view-transition-new(root) { animation-duration: 4000ms !important; }";
    (document.head || document.documentElement).append(st);
  };
  if (document.documentElement) add();
  else new MutationObserver((_, o) => { if (document.documentElement) { o.disconnect(); add(); } }).observe(document, { childList: true });
})();`;

/**
 * In-page: once the first fidelity pass starts (the board list turns busy), the canvas's animation frames stop, so
 * the pass stalls for good with the preview up over the canvas. The pass asks for its first frame in the same task as
 * the list turns busy, before this stub goes in, so it stalls on a later frame: the canvas under the preview may show
 * a board other than Home by then (any board will do: the test only needs an element of the canvas under the point).
 */
const STALL_PASS = `addEventListener("DOMContentLoaded", () => {
  const watch = new MutationObserver(() => {
    if (document.querySelector(".boards")?.getAttribute("aria-busy") !== "true") return;
    watch.disconnect();
    const win = document.querySelector("${CANVAS}")?.contentWindow;
    if (win) win.requestAnimationFrame = () => 0;
  });
  watch.observe(document.body, { attributes: true, subtree: true, attributeFilter: ["aria-busy"] });
});`;

/** One sampled frame (BOARD_FRAMES). */
interface BoardFrame {
  marked: string | null;
  busy: boolean;
  preview: boolean;
  heading: string | null;
  cover: [number, number] | null;
}
/**
 * A pass was seen (some frame had the list busy, under the cover), and in every frame the list marks Home and what is
 * seen is Home: the canvas, or a cover of it drawn exactly where the canvas frame is.
 */
function expectHomeOnly(frames: BoardFrame[], homeHeading: string | null): void {
  expect(frames.some((f) => f.busy)).toBe(true);
  expect(frames.some((f) => f.busy && f.preview)).toBe(true);
  expect(frames.filter((f) => f.marked !== "home")).toEqual([]);
  expect(frames.filter((f) => !f.preview && f.heading !== homeHeading)).toEqual([]);
  expect(frames.filter((f) => f.cover && (Math.abs(f.cover[0]) > 1 || Math.abs(f.cover[1]) > 1))).toEqual([]);
}

/**
 * In-page: every animation frame, from `window.__sampleBoards = true` on (window.__boardFrames): the board the list
 * marks, whether the list is busy (a fidelity pass), whether a preview covers the canvas, the canvas's heading, and
 * where the cover is drawn against the canvas frame.
 */
const BOARD_FRAMES = `window.__boardFrames = [];
const sample = () => {
  if (window.__sampleBoards) {
    const frame = document.querySelector("${CANVAS}");
    const canvas = frame?.contentDocument;
    const cover = document.querySelector(".canvas-preview iframe");
    window.__boardFrames.push({
      marked: document.querySelector(".boards li.on")?.getAttribute("data-board") ?? null,
      busy: document.querySelector(".boards")?.getAttribute("aria-busy") === "true",
      preview: !!document.querySelector(".canvas-preview"),
      heading: canvas?.querySelector("h1, h2")?.textContent ?? null,
      // Where the cover is drawn against the canvas frame (left and width, in pixels).
      cover: cover && frame ? [Math.round(cover.getBoundingClientRect().left - frame.getBoundingClientRect().left), Math.round(cover.getBoundingClientRect().width - frame.getBoundingClientRect().width)] : null,
    });
  }
  requestAnimationFrame(sample);
};
requestAnimationFrame(sample);`;

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "live design page (browser)",
  () => {
    let server: TestWebServer;
    let browser: Browser;
    const contexts: BrowserContext[] = [];
    beforeAll(async () => {
      server = await startTestWebServer({ assetsRoot: "dist/web-assets", live: true });
      browser = await chromium.launch();
    }, 60_000);
    afterAll(async () => {
      for (const c of contexts) await c.close().catch(() => undefined);
      await browser?.close();
      await server?.close();
    });

    async function open(
      cookie: BrowserCookie,
      documentId: string,
    ): Promise<Page & { errors: string[]; puts: string[] }> {
      const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      contexts.push(context);
      await context.addCookies([cookie]);
      const page = (await context.newPage()) as Page & { errors: string[]; puts: string[] };
      page.errors = [];
      page.puts = [];
      page.on("pageerror", (e) => page.errors.push(e.message));
      page.on("console", (m) => {
        if (/Content Security Policy|Refused to/i.test(m.text())) page.errors.push(m.text());
      });
      page.on("request", (r) => {
        if (r.method() === "PUT") page.puts.push(r.url());
      });
      await page.goto(`${server.origin}/d/${documentId}`);
      await expect
        .poll(() => page.frameLocator(CANVAS).locator("h1").first().textContent(), { timeout: 20_000 })
        .toMatch(/\S/);
      await expect.poll(() => page.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      return page;
    }
    const h1Text = (p: Page) => p.frameLocator(CANVAS).locator("h1").first().textContent();
    /** Types at the end of the heading, retyping when Playwright's keystrokes miss GrapesJS's text box (a tool quirk). */
    async function typeInHeading(p: Page, text: string): Promise<void> {
      const h1 = p.frameLocator(CANVAS).locator("h1").first();
      for (let tries = 0; tries < 4; tries++) {
        await h1.dblclick();
        await p.waitForTimeout(150);
        await p.keyboard.press("End");
        await p.keyboard.type(text, { delay: 15 });
        if ((await h1.textContent())?.includes(text)) break;
      }
      // Close the box (click outside the text).
      await p
        .frameLocator(CANVAS)
        .locator("body")
        .click({ position: { x: 5, y: 5 } });
    }

    it("two writers edit one board live: one builds, both say Live, typing arrives without a reload and is saved", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      for (const p of [a, b])
        await expect.poll(() => p.locator(".save .save-text").textContent(), { timeout: 10_000 }).toBe("Live");
      await typeInHeading(a, " LIVE-A");
      await expect.poll(() => h1Text(b), { timeout: 10_000 }).toContain("LIVE-A");
      // Saved by the server from the live copy, not by the page.
      await expect
        .poll(
          async () => {
            const v = await server.db.documentVersion.findFirst({
              where: { documentId },
              orderBy: { number: "desc" },
              select: { id: true },
            });
            return v ? ((await loadVersionFiles(server.db, v.id))["boards/home.html"] ?? "").includes("LIVE-A") : false;
          },
          { timeout: 15_000 },
        )
        .toBe(true);
      expect([...a.puts, ...b.puts].filter((u) => u.includes("/content"))).toEqual([]);
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    /** A page of `cookie`'s on the design, opened with `prepare` set up first; returns once the HTML is parsed. */
    async function openEarly(
      cookie: BrowserCookie,
      documentId: string,
      prepare: (p: Page) => Promise<void>,
    ): Promise<Page & { errors: string[]; puts: string[] }> {
      const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      contexts.push(context);
      await context.addCookies([cookie]);
      const page = (await context.newPage()) as Page & { errors: string[]; puts: string[] };
      page.errors = [];
      page.puts = [];
      page.on("pageerror", (e) => page.errors.push(e.message));
      page.on("console", (m) => {
        if (/Content Security Policy|Refused to/i.test(m.text())) page.errors.push(m.text());
      });
      page.on("request", (r) => {
        if (r.method() === "PUT") page.puts.push(r.url());
      });
      await page.addInitScript(PREVIEW_WATCH);
      await prepare(page);
      await page.goto(`${server.origin}/d/${documentId}`, { waitUntil: "domcontentloaded" });
      return page;
    }

    it("draws the page and the first board before the live join settles, read-only; the canvas takes over once it shows the board", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const b = await open(secondCookie, documentId);
      const a = await openEarly(cookie, documentId, (p) => slowLive(p, 2000));
      // The first frame already has the title, the board tabs and the first board (no editor yet: the join is held).
      await expect.poll(() => a.evaluate("window.__firstFrame ?? null")).not.toBeNull();
      const first: {
        title: string;
        preview: number;
        heading: string | null;
        styled: boolean;
        mode: string | null;
        tabs: string[];
        canvas: number;
      } = await a.evaluate("window.__firstFrame");
      // The Home board's own heading, with its styles, is in the preview on that first frame.
      const homeHeading = new JSDOM(coffee("boards/home.html")).window.document.querySelector("h1")?.textContent;
      expect(homeHeading).toMatch(/\S/);
      expect(first).toEqual({
        title: "Coffee",
        preview: 1,
        heading: homeHeading,
        styled: true,
        // Standards mode, as in the canvas (a quirks-mode preview would lay out differently).
        mode: "CSS1Compat",
        tabs: ["Home", "Menu", "About", "Visit"],
        canvas: 0,
      });
      // While the join waits: the board shows read-only, and nothing that needs the editor can be used.
      expect(await layersInert(a)).toEqual([true, true, true]);
      expect(await a.locator(".canvas-preview").evaluate((el: { inert: boolean }) => el.inert)).toBe(true);
      // No scripts can run in the preview's frame.
      expect(await a.locator(".canvas-preview iframe").getAttribute("sandbox")).toBe("allow-same-origin");
      expect(await a.locator(CANVAS).count()).toBe(0);
      for (const action of ["overview", "play", "export", "comment"])
        expect(await a.locator(`button[data-action="${action}"]`).isDisabled()).toBe(true);
      // The side panel's tabs work meanwhile; History, picked now, loads its list once the editor is there.
      await a.locator(".tray-tabs button", { hasText: "Review" }).click();
      expect(await a.locator(".tray-tabs button", { hasText: "Review" }).getAttribute("aria-selected")).toBe("true");
      await a.locator(".tray-tabs button", { hasText: "History" }).click();
      expect(await a.locator(".tray-tabs button", { hasText: "History" }).getAttribute("aria-selected")).toBe("true");
      // Then the editor's canvas takes the preview's place, only once it shows the board.
      await expect.poll(() => a.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 10_000 }).toBe(0);
      const gone: { heading: string | null } | null = await a.evaluate("window.__previewGone ?? null");
      expect(gone?.heading ?? "").toMatch(/\S/);
      // The History list picked during the wait has loaded.
      await expect
        .poll(() => a.locator(".dside.right .tp-list .vn").first().textContent(), { timeout: 10_000 })
        .toContain("v1");
      await expect.poll(() => a.locator(".save .save-text").textContent(), { timeout: 10_000 }).toBe("Live");
      expect(await a.locator('button[data-action="overview"]').isDisabled()).toBe(false);
      expect(await layersInert(a)).toEqual([false, false, false]);
      await typeInHeading(a, " SLOW-JOIN");
      await expect.poll(() => h1Text(b), { timeout: 10_000 }).toContain("SLOW-JOIN");
      expect(a.puts.filter((u) => u.includes("/content"))).toEqual([]);
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    /** Opens the design with the board roles held; returns once the board shows, locked, with a double-click held. */
    async function heldDoubleOnHome(cookie: BrowserCookie, documentId: string) {
      let release: () => void = () => undefined;
      const a = await openEarly(cookie, documentId, async (p) => {
        release = await holdBoardRoles(p);
      });
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 20_000 }).toBe(0);
      await expect.poll(() => a.locator(".canvas-wrap.busy").count()).toBe(1);
      const at = await headingPoint(a);
      await a.mouse.dblclick(at.x, at.y);
      // When the double-click was held: it expires HELD_DOUBLE_MS (2 s) later.
      const heldAt = Date.now();
      expect(await heldDouble(a)).toBe(1);
      return { a, release, heldAt };
    }
    /**
     * The held double-click is dropped, and well before its 2 s expiry (by `heldAt` + 1.5 s): so it was the drop being
     * tested, never the expiry. `within` bounds how long after now the drop may take.
     */
    async function droppedBeforeExpiry(p: Page, heldAt: number, within = 500): Promise<void> {
      const left = Math.min(within, heldAt + 1500 - Date.now());
      expect(left, "too slow to tell a drop from the expiry").toBeGreaterThan(0);
      await expect.poll(() => heldDouble(p), { timeout: left, interval: 25 }).toBe(0);
      expect(Date.now() - heldAt).toBeLessThan(1600);
    }
    /** A newer version of the design from an agent, with Home's file changed by `edit`. */
    async function agentEditsHome(documentId: string, edit: (home: string) => string): Promise<void> {
      const latest = await server.db.documentVersion.findFirstOrThrow({
        where: { documentId },
        orderBy: { number: "desc" },
      });
      const next = { ...(await loadVersionFiles(server.db, latest.id)) };
      next["boards/home.html"] = edit(next["boards/home.html"]);
      await publishVersion(server.db, TEST_CIPHER, {
        documentId,
        files: next,
        via: "agent",
        expectedNumber: latest.number,
      });
    }

    it("a double-click made before the board takes edits is replayed on its element once it does, under a busy pointer, and the edit goes live", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const { a, release } = await heldDoubleOnHome(cookie, documentId);
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      // The board shows but takes no edits: the pointer is busy over it, and the double-click opened nothing yet.
      expect(await headingCursor(a)).toBe("progress");
      expect(await h1.getAttribute("contenteditable")).not.toBe("true");
      release();
      // Once the board takes edits, editing starts on that heading by itself, and typing lands there.
      await expect.poll(() => a.locator(".canvas-wrap.busy").count(), { timeout: 15_000 }).toBe(0);
      await expect.poll(() => h1.getAttribute("contenteditable"), { timeout: 5000 }).toBe("true");
      expect(await heldDouble(a)).toBe(0);
      expect(await headingCursor(a)).not.toBe("progress");
      await a.keyboard.press("End");
      await a.keyboard.type(" HELD-DBL");
      await expect.poll(() => h1Text(a), { timeout: 5000 }).toContain("HELD-DBL");
      await a.locator(".topbar .crumbs").click();
      // The edit reached the live copy: another person opening the design sees it.
      const b = await open(secondCookie, documentId);
      await expect.poll(() => h1Text(b), { timeout: 10_000 }).toContain("HELD-DBL");
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    it("a held double-click survives the board's own reload to the newest version before it takes edits", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      // The page hears of the newer version only from its build's own refetch (its live updates are held), so the
      // reload comes in order: after the double-click, before the board takes edits.
      let release: () => void = () => undefined;
      const a = await openEarly(cookie, documentId, async (p) => {
        release = await holdBoardRoles(p);
        await p.route(/\/events$/, () => undefined);
      });
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 20_000 }).toBe(0);
      await expect.poll(() => a.locator(".canvas-wrap.busy").count()).toBe(1);
      const at = await headingPoint(a);
      await a.mouse.dblclick(at.x, at.y);
      const heldAt = Date.now();
      expect(await heldDouble(a)).toBe(1);
      // An agent's newer version changes the paragraph under the heading (the heading is unchanged).
      await agentEditsHome(documentId, (home) => home.replace("is small on purpose", "is tiny on purpose"));
      release();
      // The build reloads Home from it, and then editing starts on the heading: the hold survived the reload.
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      await expect.poll(() => h1.getAttribute("contenteditable"), { timeout: 5000 }).toBe("true");
      expect(Date.now() - heldAt).toBeLessThan(2000);
      expect(await a.frameLocator(CANVAS).locator("h1 + p").first().textContent()).toContain("tiny on purpose");
      await a.keyboard.press("End");
      await a.keyboard.type(" AFTER-RELOAD");
      await expect.poll(() => h1Text(a), { timeout: 5000 }).toContain("AFTER-RELOAD");
      expect(a.errors).toEqual([]);
    }, 120_000);

    /**
     * A plan with a Markdown document and the design (`designFiles`): the person opens the document and moves to the
     * design by the plan rail, so the browser crossfades between them (a cross-document view transition, lengthened
     * by SLOW_ARRIVAL). Nothing on the live socket is held unless `prepare` does it. Returns once `ready` holds.
     */
    async function arriveByRail(opts: {
      designFiles?: Record<string, string>;
      prepare?: (p: Page, d: { documentId: string; principalIds: { owner: string } }) => Promise<void>;
      ready: (p: Page) => Promise<unknown>;
    }) {
      const d = await server.design({ title: "Coffee", files: opts.designFiles ?? files(), access: "owner" });
      const owner = d.principalIds.owner;
      const doc = (
        await createDocument(server.db, TEST_CIPHER, { ownerId: owner, title: "Notes", markdown: "# Notes\n" })
      ).id;
      const agent = await server.db.agent.create({
        data: { name: `vt-${doc}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner },
      });
      const set = await server.db.planSet.create({
        data: { agentId: agent.id, repository: `acme/${doc}`, number: 7, store: "wardby", createdByRunId: "run" },
      });
      await server.db.document.update({ where: { id: doc }, data: { planSetId: set.id, planPath: "notes.md" } });
      await server.db.document.update({ where: { id: d.documentId }, data: { planSetId: set.id, planPath: "coffee" } });
      const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
      contexts.push(context);
      await context.addCookies([d.ownerCookie]);
      await context.addInitScript(SLOW_ARRIVAL);
      const a = (await context.newPage()) as Page & { errors: string[] };
      a.errors = [];
      a.on("pageerror", (e) => a.errors.push(e.message));
      await opts.prepare?.(a, d);
      await a.goto(`${server.origin}/d/${doc}`);
      await a.locator(".editor .ProseMirror[contenteditable=true]").waitFor({ timeout: 20_000 });
      await a.locator(`a.plan-chip[href="/d/${d.documentId}"]`).first().click();
      await expect.poll(() => opts.ready(a), { timeout: 20_000, interval: 25 }).toBe(true);
      // Still inside the arrival transition.
      expect(await a.evaluate("!!document.activeViewTransition")).toBe(true);
      return { a, d };
    }
    /** The canvas has its board's heading and no preview over it. */
    const canvasShown = (p: Page) =>
      p.evaluate(
        `!!document.querySelector("${CANVAS}")?.contentDocument?.querySelector("h1") && !document.querySelector(".canvas-preview")`,
      );
    /** Ends the (lengthened) arrival transition now, as the browser would at its end. */
    const endArrival = (p: Page) => p.evaluate("document.activeViewTransition?.skipTransition()");
    /** The centre of the first element matching `sel` on the page, in page coordinates. */
    async function centreOf(p: Page, sel: string): Promise<{ x: number; y: number }> {
      const box = await p.locator(sel).first().boundingBox();
      if (!box) throw new Error(`no ${sel}`);
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    }

    it("a double-click during the arrival transition from another page of the plan is held, then replayed (real flow)", async () => {
      const { a } = await arriveByRail({ ready: canvasShown });
      // The pointer says the board is not ready; the double-click is held, not lost on the transition.
      expect(await a.evaluate("getComputedStyle(document.documentElement).cursor")).toBe("progress");
      const at = await headingPoint(a);
      await a.mouse.dblclick(at.x, at.y);
      const heldAt = Date.now();
      expect(await heldDouble(a)).toBe(1);
      await endArrival(a);
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      await expect.poll(() => h1.getAttribute("contenteditable"), { timeout: 5000 }).toBe("true");
      expect(Date.now() - heldAt).toBeLessThan(2000);
      expect(await a.evaluate("!!document.activeViewTransition")).toBe(false);
      await a.keyboard.press("End");
      await a.keyboard.type(" AFTER-ARRIVAL");
      await expect.poll(() => h1Text(a), { timeout: 5000 }).toContain("AFTER-ARRIVAL");
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a double-click outside the canvas during the arrival transition is not held", async () => {
      const { a } = await arriveByRail({ ready: canvasShown });
      // A board tab: outside the canvas.
      const at = await centreOf(a, ".boards li.on .pick");
      await a.mouse.dblclick(at.x, at.y);
      expect(await a.evaluate("!!document.activeViewTransition")).toBe(true);
      expect(await heldDouble(a)).toBe(0);
      await endArrival(a);
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a double-click on a comment pin over the canvas during the arrival transition is not held", async () => {
      const { a } = await arriveByRail({
        // A comment pinned on Home's heading.
        prepare: async (_p, d) => {
          const home = new JSDOM(coffee("boards/home.html")).window.document;
          await createThread(server.db, TEST_CIPHER, {
            documentId: d.documentId,
            viewer: { kind: "principal", principalId: d.principalIds.owner },
            anchor: anchorForElement("home", home.querySelector("h1")!, 0.5, 0.5, home.body),
            body: "A pin on the heading",
          });
        },
        ready: async (p) => (await canvasShown(p)) && (await p.locator(".pins .pin").count()) > 0,
      });
      const at = await centreOf(a, ".pins .pin");
      // Over the heading: without the pin there, this double-click would be held for the heading.
      expect(
        await a.evaluate(
          `(([x, y]) => { const f = document.querySelector("${CANVAS}"); const r = f.getBoundingClientRect(); return f.contentDocument.elementFromPoint(x - r.left, y - r.top)?.closest("h1") !== null; })([${at.x}, ${at.y}])`,
        ),
      ).toBe(true);
      await a.mouse.dblclick(at.x, at.y);
      expect(await a.evaluate("!!document.activeViewTransition")).toBe(true);
      expect(await heldDouble(a)).toBe(0);
      await endArrival(a);
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a double-click on the read-only preview during the arrival transition is not held", async () => {
      // Saved the usual way (no live socket), and the fidelity pass stalls on its first board (Home, measured in
      // place): the preview stays up over the editor's canvas, which shows Home under it.
      const { a } = await arriveByRail({
        prepare: async (p) => {
          await p.routeWebSocket(/\/d\/live\//, (ws) => void ws.close());
          await p.addInitScript(STALL_PASS);
        },
        ready: (p) =>
          p.evaluate(
            `!!document.querySelector(".canvas-preview") && document.querySelector(".boards")?.getAttribute("aria-busy") === "true"`,
          ),
      });
      // On the preview, over the heading of the hidden canvas under it. The preview is inert, so the page's own
      // hit test passes over it: only the canvas's inertness keeps this double-click from being held.
      const at = await headingPoint(a);
      await a.mouse.dblclick(at.x, at.y);
      expect(await a.evaluate("!!document.activeViewTransition")).toBe(true);
      expect(await heldDouble(a)).toBe(0);
      await endArrival(a);
      expect(await heldDouble(a)).toBe(0);
      expect(await a.frameLocator(CANVAS).locator("[contenteditable='true']").count()).toBe(0);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a later fidelity pass (another person's version) never marks or shows another board than the current one (#692)", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      // Saved the usual way: each newer version is measured by a fidelity pass that loads every board in turn.
      const a = await openEarly(cookie, documentId, async (p) => {
        await p.routeWebSocket(/\/d\/live\//, (ws) => void ws.close());
        await p.addInitScript(BOARD_FRAMES);
      });
      await expect.poll(() => a.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 10_000 }).toBe(0);
      const homeHeading = await h1Text(a);
      // On Tablet width: the cover must sit where the (narrower) canvas frame is.
      await a.locator(".design-toolbar button", { hasText: "Tablet" }).click();
      await a.waitForTimeout(500);
      await a.evaluate("window.__sampleBoards = true");
      // Another person's version arrives: the page loads it and measures it.
      await agentEditsHome(documentId, (home) => home.replace("is small on purpose", "is tiny on purpose"));
      await expect.poll(() => a.locator(".badge.version").textContent(), { timeout: 20_000 }).toContain("v2");
      await expect.poll(() => a.evaluate("window.__boardFrames.some((f) => f.busy)"), { timeout: 20_000 }).toBe(true);
      await expect.poll(() => a.locator(".boards").getAttribute("aria-busy"), { timeout: 20_000 }).toBe("false");
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 10_000 }).toBe(0);
      await a.waitForTimeout(300);
      const frames: BoardFrame[] = await a.evaluate("window.__boardFrames");
      expectHomeOnly(frames, homeHeading);
      // And a double-click edits Home, the board the list marks.
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      await h1.dblclick({ timeout: 5000 });
      await a.keyboard.press("End");
      await a.keyboard.type(" AFTER-PASS");
      await expect.poll(() => h1Text(a), { timeout: 5000 }).toContain("AFTER-PASS");
      expect(await a.locator(".boards li.on").getAttribute("data-board")).toBe("home");
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("two fidelity passes in a row (the second starting before the first's results are sent) never show or mark another board", async () => {
      // Many boards, so the second pass lasts long enough for the first steps to end while it runs.
      const many = files();
      const manifest = JSON.parse(many["manifest.json"]) as { boards: { id: string; name: string; file: string }[] };
      for (let n = 1; n <= 40; n++) {
        manifest.boards.push({ id: `extra-${n}`, name: `Extra ${n}`, file: `boards/extra-${n}.html` });
        many[`boards/extra-${n}.html`] = coffee("boards/menu.html");
      }
      many["manifest.json"] = JSON.stringify(manifest);
      const { documentId, cookie } = await server.design({ title: "Coffee", files: many, access: "write" });
      // The first pass's results wait until let go; the page's first steps end only after they are sent.
      let sendResults: () => void = () => undefined;
      const held = new Promise<void>((resolve) => (sendResults = resolve));
      const a = await openEarly(cookie, documentId, async (p) => {
        await p.routeWebSocket(/\/d\/live\//, (ws) => void ws.close());
        await p.addInitScript(BOARD_FRAMES);
        let first = true;
        await p.route(/\/fidelity$/, async (route) => {
          if (first) {
            first = false;
            await held;
          }
          await route.continue();
        });
      });
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 20_000 }).toBe(0);
      expect(await a.locator("[data-fidelity-done]").count()).toBe(0);
      const homeHeading = await h1Text(a);
      await a.evaluate("window.__sampleBoards = true");
      // Another person's version: a second pass starts (covered) while the first's results are still on their way.
      await agentEditsHome(documentId, (home) => home.replace("is small on purpose", "is tiny on purpose"));
      await expect.poll(() => a.locator(".boards").getAttribute("aria-busy"), { timeout: 20_000 }).toBe("true");
      // Now the first steps end (they release the page's own preview, never the second pass's cover).
      sendResults();
      await expect.poll(() => a.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      await expect.poll(() => a.locator(".boards").getAttribute("aria-busy"), { timeout: 20_000 }).toBe("false");
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 10_000 }).toBe(0);
      await a.waitForTimeout(300);
      const frames: BoardFrame[] = await a.evaluate("window.__boardFrames");
      expectHomeOnly(frames, homeHeading);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a fidelity check after a save that measures only the board in place draws no cover", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const a = await openEarly(cookie, documentId, async (p) => {
        await p.routeWebSocket(/\/d\/live\//, (ws) => void ws.close());
        await p.addInitScript(BOARD_FRAMES);
      });
      await expect.poll(() => a.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 10_000 }).toBe(0);
      // This person's own edit on Home, saved: the check that follows measures Home only (the other boards keep
      // their results), in place.
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      await h1.dblclick({ timeout: 5000 });
      await a.keyboard.press("End");
      await a.keyboard.type(" SAVED-HERE");
      await a.locator(".topbar .crumbs").click();
      await expect.poll(() => a.locator(".badge.version").textContent(), { timeout: 20_000 }).toContain("v2");
      await a.evaluate("window.__sampleBoards = true");
      await expect.poll(() => a.evaluate("window.__boardFrames.some((f) => f.busy)"), { timeout: 20_000 }).toBe(true);
      await expect.poll(() => a.locator(".boards").getAttribute("aria-busy"), { timeout: 20_000 }).toBe("false");
      await a.waitForTimeout(300);
      const frames: BoardFrame[] = await a.evaluate("window.__boardFrames");
      expect(frames.filter((f) => f.preview)).toEqual([]);
      expect(frames.filter((f) => f.marked !== "home")).toEqual([]);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a double-click on a modal dialog's backdrop over the canvas during the arrival transition is not held", async () => {
      const { a } = await arriveByRail({ ready: canvasShown });
      // A modal dialog is open (as the page's own dialogs are: showModal); its backdrop covers the canvas.
      await a.evaluate(`(() => {
        const d = document.createElement("dialog");
        d.className = "wdialog";
        d.append("A question");
        document.body.append(d);
        d.showModal();
      })()`);
      // Over the canvas heading, outside the dialog's own box: on the backdrop.
      const at = await headingPoint(a);
      const box = await a.locator("dialog").boundingBox();
      expect(box && at.x >= box.x && at.x < box.x + box.width && at.y >= box.y && at.y < box.y + box.height).toBe(
        false,
      );
      await a.mouse.dblclick(at.x, at.y);
      expect(await a.evaluate("!!document.activeViewTransition")).toBe(true);
      expect(await heldDouble(a)).toBe(0);
      await endArrival(a);
      await a.evaluate('document.querySelector("dialog").close()');
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a held double-click is dropped on a board switch, even when the person comes back to its board", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const { a, release, heldAt } = await heldDoubleOnHome(cookie, documentId);
      await a.locator(".boards .pick", { hasText: "Menu" }).first().click();
      await droppedBeforeExpiry(a, heldAt);
      // Back on Home (where the #692 check alone would let it through): it stays dropped.
      await a.locator(".boards .pick", { hasText: "Home" }).first().click();
      await expect.poll(() => a.locator(".boards li.on .name").textContent()).toBe("Home");
      release();
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a held double-click is dropped when History opens", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const { a, release, heldAt } = await heldDoubleOnHome(cookie, documentId);
      await a.locator(".tray-tabs button", { hasText: "History" }).click();
      await droppedBeforeExpiry(a, heldAt);
      release();
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a held double-click is dropped when its element is gone from the board", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const { a, release, heldAt } = await heldDoubleOnHome(cookie, documentId);
      // The newest version has a sub-heading where the heading was: the reload keeps the board, not the element.
      await agentEditsHome(documentId, (home) => home.replace("<h1", "<h2").replace("</h1>", "</h2>"));
      await droppedBeforeExpiry(a, heldAt, 1500);
      // It was that reload (the heading is a sub-heading now) that dropped it.
      expect(await a.frameLocator(CANVAS).locator("h1").count()).toBe(0);
      release();
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a held double-click is dropped when another element of its kind now stands where it was", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const { a, release, heldAt } = await heldDoubleOnHome(cookie, documentId);
      // Someone inserts another heading above it: the same place and kind now hold another element (other text).
      await agentEditsHome(documentId, (home) => home.replace("<h1>", "<h1>Now open late</h1>\n        <h1>"));
      await droppedBeforeExpiry(a, heldAt, 1500);
      expect(await a.frameLocator(CANVAS).locator("h1").count()).toBe(2);
      release();
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a held double-click expires after about two seconds", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const { a, release, heldAt } = await heldDoubleOnHome(cookie, documentId);
      // Held well inside the 2 s, gone well after it.
      await a.waitForTimeout(Math.max(0, heldAt + 1200 - Date.now()));
      expect(await heldDouble(a)).toBe(1);
      await expect.poll(() => heldDouble(a), { timeout: Math.max(500, heldAt + 3500 - Date.now()) }).toBe(0);
      release();
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("a held double-click is dropped when the design locks", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      const { a, release, heldAt } = await heldDoubleOnHome(d.cookie, d.documentId);
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.owner },
        reviewers: [d.principalIds.second],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      // Dropped by the lock, well before it would expire.
      await droppedBeforeExpiry(a, heldAt, 1500);
      await expect.poll(() => a.locator(".lock-banner").isVisible()).toBe(true);
      // Reopened at once: the design takes edits again while the double-click would still be inside its 2 s, and it
      // does not come back (the lock dropped it, not the expiry).
      await reopenDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.owner },
      });
      release();
      await expect
        .poll(() => a.locator(".canvas-wrap.busy").count(), {
          timeout: Math.max(100, heldAt + 1900 - Date.now()),
          interval: 25,
        })
        .toBe(0);
      expect(Date.now() - heldAt, "too slow to tell the lock's drop from the expiry").toBeLessThan(2000);
      await nothingEditing(a);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("the preview comes down when the fidelity pass is done, without waiting for its results to be sent", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const a = await openEarly(cookie, documentId, async (p) => {
        await p.routeWebSocket(/\/d\/live\//, (ws) => void ws.close());
        // The pass's report never gets an answer (a stalled network).
        await p.route(/\/fidelity$/, () => undefined);
      });
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 20_000 }).toBe(0);
      expect(await layersInert(a)).toEqual([false, false, false]);
      // Still waiting for the report: the first steps are not done, but the editor already is usable.
      expect(await a.locator("[data-fidelity-done]").count()).toBe(0);
      await expect.poll(() => a.locator(".save .save-text").textContent(), { timeout: 10_000 }).toBe("Saved");
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      await h1.dblclick({ timeout: 5000 });
      await a.keyboard.press("End");
      await a.keyboard.type(" NO-WAIT");
      await expect.poll(() => h1Text(a), { timeout: 5000 }).toContain("NO-WAIT");
    }, 120_000);

    it("a fidelity pass that throws still takes the preview down and leaves the canvas usable", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const a = await openEarly(cookie, documentId, async (p) => {
        await p.routeWebSocket(/\/d\/live\//, (ws) => void ws.close());
        await p.addInitScript(THROW_IN_PASS);
      });
      await expect.poll(() => a.evaluate("window.__passBroke === true"), { timeout: 20_000 }).toBe(true);
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 10_000 }).toBe(0);
      // The failed pass is caught: the first steps still end, with no unhandled error.
      await expect.poll(() => a.locator("[data-fidelity-done]").count(), { timeout: 10_000 }).toBe(1);
      expect(await layersInert(a)).toEqual([false, false, false]);
      expect(await a.locator(".boards").getAttribute("aria-busy")).toBe("false");
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      await h1.dblclick({ timeout: 5000 });
      await a.keyboard.press("End");
      await a.keyboard.type(" AFTER-THROW");
      await expect.poll(() => h1Text(a), { timeout: 5000 }).toContain("AFTER-THROW");
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("when the live join fails, the preview gives way to the editor that saves versions", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      // No live server behind the socket: it closes after a while, before any sync.
      const a = await openEarly(cookie, documentId, (p) =>
        p.routeWebSocket(/\/d\/live\//, (ws) => {
          setTimeout(() => void ws.close(), 1500);
        }),
      );
      await expect.poll(() => a.locator(".canvas-preview").count()).toBe(1);
      expect(await a.locator(CANVAS).count()).toBe(0);
      await expect.poll(() => a.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      await expect.poll(() => a.locator(".canvas-preview").count(), { timeout: 10_000 }).toBe(0);
      await expect.poll(() => a.locator(".save .save-text").textContent(), { timeout: 10_000 }).toBe("Saved");
      // An edit is saved by the page as a new version (the text box closes with a click outside the canvas).
      const h1 = a.frameLocator(CANVAS).locator("h1").first();
      await h1.dblclick();
      await a.keyboard.press("End");
      await a.keyboard.type(" FALLBACK");
      await a.locator(".topbar .crumbs").click();
      await expect.poll(() => a.locator(".badge.version").textContent(), { timeout: 20_000 }).toContain("v2");
      expect(a.puts.filter((u) => u.includes("/content"))).toHaveLength(1);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("in fallback mode, typing as soon as the editor shows lands on the board the list marks as current (#692)", async () => {
      // Many boards, so the pass that loads each one in turn lasts long enough for typing to start during it.
      const many = files();
      const manifest = JSON.parse(many["manifest.json"]) as { boards: { id: string; name: string; file: string }[] };
      for (let n = 1; n <= 40; n++) {
        manifest.boards.push({ id: `extra-${n}`, name: `Extra ${n}`, file: `boards/extra-${n}.html` });
        many[`boards/extra-${n}.html`] = coffee("boards/menu.html");
      }
      many["manifest.json"] = JSON.stringify(manifest);
      const { documentId, cookie } = await server.design({ title: "Coffee", files: many, access: "write" });
      // No live server: the join fails at once and the page saves versions the usual way (with a fidelity pass).
      const a = await openEarly(cookie, documentId, async (p) => {
        await p.routeWebSocket(/\/d\/live\//, (ws) => void ws.close());
        await p.addInitScript(KEYS_WATCH);
      });
      // Type into the canvas heading from the moment it shows, retrying until the text is in it.
      await a.waitForFunction(
        (sel: string) => {
          type Doc = { querySelector(s: string): { contentDocument?: Doc | null } | null };
          const doc = (globalThis as unknown as { document: Doc }).document;
          return !!doc.querySelector(sel)?.contentDocument?.querySelector("h1, h2");
        },
        CANVAS,
        { polling: "raf", timeout: 20_000 },
      );
      const heading = a.frameLocator(CANVAS).locator("h1, h2").first();
      for (let tries = 0; tries < 100; tries++) {
        // Where the canvas heading is now, read in the page at once (a locator would wait for the pass to settle).
        const at = await a.evaluate((sel: string) => {
          type Rect = { x: number; y: number; width: number; height: number };
          type El = { getBoundingClientRect(): Rect; contentDocument?: { querySelector(s: string): El | null } | null };
          const frame = (
            globalThis as unknown as { document: { querySelector(s: string): El | null } }
          ).document.querySelector(sel);
          const h = frame?.contentDocument?.querySelector("h1, h2");
          if (!frame || !h) return null;
          const f = frame.getBoundingClientRect();
          const r = h.getBoundingClientRect();
          return { x: f.x + r.x + r.width / 2, y: f.y + r.y + r.height / 2 };
        }, CANVAS);
        if (at) await a.mouse.dblclick(at.x, at.y);
        await a.keyboard.press("End");
        await a.keyboard.type(" EARLY-692");
        if (((await heading.textContent({ timeout: 1000 }).catch(() => "")) ?? "").includes("EARLY-692")) break;
      }
      // Every key the canvas took came while the list was settled (no pass running) and no preview covered it.
      const keys: { busy: string | null; preview: boolean; marked: string | null }[] =
        await a.evaluate("window.__canvasKeys");
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.filter((k) => k.busy !== "false" || k.preview)).toEqual([]);
      await expect.poll(() => a.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      await a.locator(".topbar .crumbs").click();
      await expect.poll(() => a.locator(".badge.version").textContent(), { timeout: 20_000 }).toContain("v2");
      // The text was saved on the board the list marks as current, and on no other.
      const current = await a.locator(".boards li.on").getAttribute("data-board");
      expect(new Set(keys.map((k) => k.marked))).toEqual(new Set([current]));
      const latest = await server.db.documentVersion.findFirstOrThrow({
        where: { documentId },
        orderBy: { number: "desc" },
        select: { id: true },
      });
      const saved = await loadVersionFiles(server.db, latest.id);
      expect(Object.keys(saved).filter((path) => saved[path].includes("EARLY-692"))).toEqual([
        `boards/${current}.html`,
      ]);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("shows who selected what, and Undo removes your own change only", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      const aName = ((await a.locator("button.account-button").getAttribute("title")) ?? "").replace(
        /^Signed in as /,
        "",
      );
      await a.frameLocator(CANVAS).locator("h1").first().click();
      await expect.poll(() => b.locator(".people .who span").first().textContent(), { timeout: 10_000 }).toBe(aName);
      // Bo edits a paragraph; Ann edits the heading, then undoes: Bo's paragraph stays.
      const para = (p: Page) => p.frameLocator(CANVAS).locator(".hero p").first();
      for (let tries = 0; tries < 4; tries++) {
        await para(b).dblclick();
        await b.waitForTimeout(150);
        await b.keyboard.press("End");
        await b.keyboard.type(" BO-PARA", { delay: 15 });
        if ((await para(b).textContent())?.includes("BO-PARA")) break;
      }
      await b
        .frameLocator(CANVAS)
        .locator("body")
        .click({ position: { x: 5, y: 5 } });
      await expect.poll(() => para(a).textContent(), { timeout: 10_000 }).toContain("BO-PARA");
      await typeInHeading(a, " ANN-UNDO");
      await expect.poll(() => h1Text(b), { timeout: 10_000 }).toContain("ANN-UNDO");
      await a.locator('button[title^="Undo"], button[aria-label^="Undo"]').first().click();
      await expect.poll(() => h1Text(b), { timeout: 10_000 }).not.toContain("ANN-UNDO");
      expect(await para(b).textContent()).toContain("BO-PARA");
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    it("on a slow page, one Undo takes back all the typing in a box, however long the keystrokes and the close take", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const a = await open(cookie, documentId);
      const before = await h1Text(a);
      // A slow computer: keystrokes and the box's close land more than Yjs's 500 ms between Undo steps apart.
      await (await a.context().newCDPSession(a)).send("Emulation.setCPUThrottlingRate", { rate: 16 });
      await typeInHeading(a, " SLOW-UNDO");
      await a.waitForTimeout(3000);
      await a.locator('button[title^="Undo"], button[aria-label^="Undo"]').first().click();
      await expect.poll(() => h1Text(a), { timeout: 10_000 }).toBe(before);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("opening a design, visiting and playing every board, and taking in a version with no edit saves nothing", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const versions = () =>
        server.db.documentVersion.findMany({
          where: { documentId },
          orderBy: { number: "asc" },
          select: { via: true },
        });
      const first = (await versions()).map((v) => v.via);
      const a = await open(cookie, documentId);
      await expect.poll(() => a.locator(".save .save-text").textContent(), { timeout: 10_000 }).toBe("Live");
      // Every board is built by this page (the editor prints it in its own form), then played.
      for (const name of ["Menu", "About", "Visit", "Home"]) {
        await a.locator(".boards .pick", { hasText: name }).first().click();
        await expect
          .poll(() => a.frameLocator(CANVAS).locator("body *").count(), { timeout: 10_000 })
          .toBeGreaterThan(0);
        await a.waitForTimeout(400);
      }
      await a.locator('button[data-action="play"]').click();
      for (const id of ["home", "menu", "about", "visit"]) {
        await a.evaluate((board) => {
          (globalThis as unknown as { location: { hash: string } }).location.hash = `#board-${board}`;
        }, id);
        await a.waitForTimeout(300);
      }
      await a.keyboard.press("Escape");
      // The server's checkpoints run 300 ms after a change here: well past them, still the one version.
      await a.waitForTimeout(2500);
      expect((await versions()).map((v) => v.via)).toEqual(first);
      // An agent's version while the page is open: merged into the page, and the page's echo of it is no edit.
      const latest = await server.db.documentVersion.findFirstOrThrow({
        where: { documentId },
        orderBy: { number: "desc" },
      });
      const next = { ...(await loadVersionFiles(server.db, latest.id)) };
      next["boards/about.html"] = next["boards/about.html"].replace("</h1>", " today</h1>");
      await publishVersion(server.db, TEST_CIPHER, { documentId, files: next, via: "agent", expectedNumber: 1 });
      await a.waitForTimeout(2500);
      expect((await versions()).map((v) => v.via)).toEqual([...first, "agent"]);
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("another board is built by whoever opens it first and read by the others", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      const tab = (p: Page, name: string) => p.locator(".boards .pick", { hasText: name }).first();
      await tab(a, "Menu").click();
      await expect
        .poll(() => a.frameLocator(CANVAS).locator("h1, h2").first().textContent(), { timeout: 10_000 })
        .toMatch(/\S/);
      await a.waitForTimeout(500);
      await tab(b, "Menu").click();
      const first = (p: Page) => p.frameLocator(CANVAS).locator("h1, h2").first();
      for (let tries = 0; tries < 4; tries++) {
        await first(a).dblclick();
        await a.waitForTimeout(150);
        await a.keyboard.press("End");
        await a.keyboard.type(" MENU-EDIT", { delay: 15 });
        if ((await first(a).textContent())?.includes("MENU-EDIT")) break;
      }
      await a
        .frameLocator(CANVAS)
        .locator("body")
        .click({ position: { x: 5, y: 5 } });
      await expect.poll(() => first(b).textContent(), { timeout: 10_000 }).toContain("MENU-EDIT");
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    it("switching boards never writes one board into another: each board keeps its own content and edits", async () => {
      const { documentId, cookie } = await server.design({ title: "Coffee", files: files(), access: "write" });
      const a = await open(cookie, documentId);
      const tab = (name: string) => a.locator(".boards .pick", { hasText: name }).first();
      const heading = () => a.frameLocator(CANVAS).locator("h1, h2").first();
      const typeInFirstHeading = async (text: string) => {
        for (let tries = 0; tries < 4; tries++) {
          await heading().dblclick();
          await a.waitForTimeout(150);
          await a.keyboard.press("Control+End");
          await a.keyboard.type(text, { delay: 15 });
          if ((await heading().textContent())?.includes(text)) break;
        }
      };
      // Types on Home and switches to Menu with the text box still open (the switch closes it), then types on Menu,
      // then switches back and forth again.
      await typeInFirstHeading(" HOME-EDIT");
      await tab("Menu").click();
      await expect.poll(async () => (await heading().textContent()) ?? "", { timeout: 15_000 }).toMatch(/short list/i);
      await a.waitForTimeout(800);
      await typeInFirstHeading(" MENU-EDIT");
      await a
        .frameLocator(CANVAS)
        .locator("body")
        .click({ position: { x: 5, y: 5 } });
      await tab("Home").click();
      await a.waitForTimeout(800);
      await tab("Menu").click();
      await a.waitForTimeout(800);
      await tab("Home").click();
      const latestFiles = async () => {
        const v = await server.db.documentVersion.findFirst({
          where: { documentId },
          orderBy: { number: "desc" },
          select: { id: true },
        });
        return v ? loadVersionFiles(server.db, v.id) : ({} as Record<string, string>);
      };
      await expect
        .poll(
          async () => {
            const f = await latestFiles();
            return (
              (f["boards/home.html"] ?? "").includes("HOME-EDIT") && (f["boards/menu.html"] ?? "").includes("MENU-EDIT")
            );
          },
          { timeout: 20_000 },
        )
        .toBe(true);
      const f = await latestFiles();
      const original = (path: string) => new JSDOM(files()[path]).window.document;
      const saved = (path: string) => new JSDOM(f[path]).window.document;
      // Each board is still itself: its own heading, sections and element count, and only its own edit.
      for (const [path, edit, other] of [
        ["boards/home.html", "HOME-EDIT", "MENU-EDIT"],
        ["boards/menu.html", "MENU-EDIT", "HOME-EDIT"],
      ] as const) {
        const [o, n] = [original(path), saved(path)];
        expect(n.querySelector("h1, h2")?.textContent).toContain(
          (o.querySelector("h1, h2")?.textContent ?? "").trim().slice(0, 12),
        );
        expect(n.body.querySelectorAll("*").length, path).toBe(o.body.querySelectorAll("*").length);
        expect(f[path]).toContain(edit);
        expect(f[path]).not.toContain(other);
      }
      expect(a.errors).toEqual([]);
    }, 120_000);

    it("the keyboard's Undo undoes your own change only, like the button, never someone else's later change", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      await typeInHeading(a, " ANN-KEY");
      await expect.poll(() => h1Text(b), { timeout: 10_000 }).toContain("ANN-KEY");
      // Bo then changes the same heading.
      await typeInHeading(b, " BO-AFTER");
      await expect.poll(() => h1Text(a), { timeout: 10_000 }).toContain("BO-AFTER");
      // Ann presses Cmd/Ctrl+Z in the canvas: her change was overwritten by Bo's, so nothing of Bo's goes.
      await a
        .frameLocator(CANVAS)
        .locator("body")
        .click({ position: { x: 5, y: 5 } });
      await a.keyboard.press("ControlOrMeta+z");
      await a.waitForTimeout(1500);
      expect(await h1Text(b)).toContain("BO-AFTER");
      expect(await h1Text(a)).toContain("BO-AFTER");
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    it("two people typing at once in different text boxes: each keeps their caret and their text, in order", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      /** Opens a text box and puts the caret at its very end (not the first line's end). */
      const openAtEnd = async (p: Page, sel: string) => {
        const el = p.frameLocator(CANVAS).locator(sel).first();
        for (let tries = 0; tries < 4; tries++) {
          await el.dblclick();
          await p.waitForTimeout(200);
          if (await el.evaluate((n) => !!n.closest("[contenteditable=true]"))) break;
        }
        await el.evaluate((node) => {
          const r = node.ownerDocument.createRange();
          r.selectNodeContents(node);
          r.collapse(false);
          const s = node.ownerDocument.getSelection()!;
          s.removeAllRanges();
          s.addRange(r);
        });
        return el;
      };
      const [ha, pb] = [await openAtEnd(a, "h1"), await openAtEnd(b, ".hero p")];
      await Promise.all([
        a.keyboard.type(" ANN-TYPES-IN-ORDER", { delay: 70 }),
        b.keyboard.type(" BO-TYPES-IN-ORDER", { delay: 70 }),
      ]);
      // While open, each box holds its own typing in order (at the end, where the caret was).
      expect((await ha.textContent())?.trimEnd()).toMatch(/ ANN-TYPES-IN-ORDER$/);
      expect((await pb.textContent())?.trimEnd()).toMatch(/ BO-TYPES-IN-ORDER$/);
      for (const p of [a, b])
        await p
          .frameLocator(CANVAS)
          .locator("body")
          .click({ position: { x: 5, y: 5 } });
      // Once closed, everyone has both.
      for (const p of [a, b]) {
        await expect
          .poll(() => p.frameLocator(CANVAS).locator("h1").first().textContent(), { timeout: 10_000 })
          .toMatch(/ ANN-TYPES-IN-ORDER\s*$/);
        await expect
          .poll(() => p.frameLocator(CANVAS).locator(".hero p").first().textContent(), { timeout: 10_000 })
          .toMatch(/ BO-TYPES-IN-ORDER\s*$/);
      }
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    it("two people typing in the same text box at once: both keep their words", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      const openAtEnd = async (p: Page) => {
        const el = p.frameLocator(CANVAS).locator(".hero p").first();
        for (let tries = 0; tries < 4; tries++) {
          await el.dblclick();
          await p.waitForTimeout(200);
          if (await el.evaluate((n) => !!n.closest("[contenteditable=true]"))) break;
        }
        await el.evaluate((node) => {
          const r = node.ownerDocument.createRange();
          r.selectNodeContents(node);
          r.collapse(false);
          const s = node.ownerDocument.getSelection()!;
          s.removeAllRanges();
          s.addRange(r);
        });
      };
      await openAtEnd(a);
      await openAtEnd(b);
      await Promise.all([
        a.keyboard.type(" ANN-SAME-BOX", { delay: 70 }),
        b.keyboard.type(" BO-SAME-BOX", { delay: 70 }),
      ]);
      for (const p of [a, b])
        await p
          .frameLocator(CANVAS)
          .locator("body")
          .click({ position: { x: 5, y: 5 } });
      for (const p of [a, b]) {
        const para = () => p.frameLocator(CANVAS).locator(".hero p").first().textContent();
        await expect.poll(async () => (await para()) ?? "", { timeout: 10_000 }).toContain("ANN-SAME-BOX");
        await expect.poll(async () => (await para()) ?? "", { timeout: 10_000 }).toContain("BO-SAME-BOX");
      }
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    it("a person's words typed next to a space another person's box still shows as &nbsp; survive that box closing", async () => {
      // Ann types a space at the end of a paragraph (it goes out as "&nbsp;"). Bo opens the paragraph then (his box
      // shows Ann's "&nbsp;") and types after it. Ann goes on typing her word there; both close. GrapesJS's model of
      // Bo's box writes that "&nbsp;" as a plain space: a difference Bo never made, which must not take Ann's word
      // out of the live copy when Bo's box closes.
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      const para = (p: Page) => p.frameLocator(CANVAS).locator(".hero p").first();
      const openAtEnd = async (p: Page) => {
        const el = para(p);
        for (let tries = 0; tries < 4; tries++) {
          await el.dblclick();
          await p.waitForTimeout(200);
          if (await el.evaluate((n) => !!n.closest("[contenteditable=true]"))) break;
        }
        await el.evaluate((node) => {
          const r = node.ownerDocument.createRange();
          r.selectNodeContents(node);
          r.collapse(false);
          const s = node.ownerDocument.getSelection()!;
          s.removeAllRanges();
          s.addRange(r);
        });
      };
      const close = (p: Page) =>
        p
          .frameLocator(CANVAS)
          .locator("body")
          .click({ position: { x: 5, y: 5 } });
      await openAtEnd(a);
      await a.keyboard.type(" ");
      // Bo's page has Ann's space before he opens the box.
      await expect
        .poll(() => para(b).evaluate((n) => (n as { innerHTML: string }).innerHTML), { timeout: 5000 })
        .toMatch(/&nbsp;$/);
      await openAtEnd(b);
      await b.keyboard.type(" BO-NBSP", { delay: 35 });
      await a.keyboard.type("ANN-NBSP", { delay: 35 });
      await close(a);
      await close(b);
      // Well past the time a closed box waits for GrapesJS to catch up (1.5 s): both words stay, everywhere.
      await a.waitForTimeout(2500);
      for (const p of [a, b]) {
        const text = (await para(p).textContent()) ?? "";
        expect(text).toContain("ANN-NBSP");
        expect(text).toContain("BO-NBSP");
      }
      const c = await open(cookie, documentId);
      const text = (await para(c).textContent()) ?? "";
      expect(text).toContain("ANN-NBSP");
      expect(text).toContain("BO-NBSP");
      expect([...a.errors, ...b.errors, ...c.errors]).toEqual([]);
    }, 120_000);

    it("while a page waits for someone else to build a board, the board is not editable; then it is, and typing goes out", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      // Bo (a scripted page) is told to build Menu and holds off.
      class Sock extends WebSocket {
        constructor(url: string, protocols?: string | string[]) {
          super(url, protocols, { headers: { cookie: `${secondCookie.name}=${secondCookie.value}` } });
        }
      }
      const ydoc = new Y.Doc();
      const roles: string[] = [];
      const socket = new HocuspocusProviderWebsocket({
        url: `${server.origin.replace(/^http/, "ws")}/d/live/${documentId}`,
        WebSocketPolyfill: Sock,
        maxAttempts: 1,
      });
      const bo = new HocuspocusProvider({
        websocketProvider: socket,
        name: documentId,
        document: ydoc,
        token: () => JSON.stringify({ epoch: ydoc.getMap("wardby-meta").get("epoch") }),
        onStateless: ({ payload }) => {
          const m = JSON.parse(payload) as { type?: string; board?: string; role?: string };
          if (m.type === "board" && m.board === "menu" && m.role) roles.push(m.role);
        },
      });
      bo.attach();
      await expect.poll(() => bo.synced, { timeout: 10_000 }).toBe(true);
      bo.sendStateless(JSON.stringify({ type: "open-board", board: "menu" }));
      await expect.poll(() => roles[0], { timeout: 10_000 }).toBe("build");
      try {
        const a = await open(cookie, documentId);
        await a.locator(".boards .pick", { hasText: "Menu" }).first().click();
        const heading = () => a.frameLocator(CANVAS).locator("h1, h2").first();
        await expect
          .poll(async () => (await heading().textContent()) ?? "", { timeout: 10_000 })
          .toMatch(/short list/i);
        await a.waitForTimeout(800);
        // Waiting: a double-click opens no text box.
        await heading().dblclick();
        await a.waitForTimeout(300);
        expect(await heading().evaluate((n) => !!n.closest("[contenteditable=true]"))).toBe(false);
        // Bo builds Menu: Ann's page reads it and can edit; her typing reaches Bo.
        buildBoard(ydoc, "menu", files()["boards/menu.html"]);
        await a.waitForTimeout(1500);
        for (let tries = 0; tries < 4; tries++) {
          await heading().dblclick();
          await a.waitForTimeout(200);
          if (await heading().evaluate((n) => !!n.closest("[contenteditable=true]"))) break;
        }
        await heading().evaluate((node) => {
          const r = node.ownerDocument.createRange();
          r.selectNodeContents(node);
          r.collapse(false);
          const sel = node.ownerDocument.getSelection()!;
          sel.removeAllRanges();
          sel.addRange(r);
        });
        await a.keyboard.type(" AFTER-WAIT", { delay: 30 });
        await a
          .frameLocator(CANVAS)
          .locator("body")
          .click({ position: { x: 5, y: 5 } });
        const menuText = () => [...boardMaps(ydoc, "menu").nodes.values()].map((n) => htmlOf(n) ?? "").join(" ");
        await expect.poll(menuText, { timeout: 10_000 }).toContain("AFTER-WAIT");
        expect(boardMaps(ydoc, "menu").nodes.has(BOARD_ROOT)).toBe(true);
        expect(a.errors).toEqual([]);
      } finally {
        bo.destroy();
        socket.destroy();
      }
    }, 120_000);

    it("two people duplicating elements in one container at once: every original and every copy stays", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      const cards = (p: Page) => p.frameLocator(CANVAS).locator(".grid > *");
      const before = await cards(a).count();
      const duplicate = async (p: Page, i: number) => {
        await cards(p)
          .nth(i)
          .click({ position: { x: 5, y: 5 } });
        await p.waitForTimeout(200);
        await p.locator(".gjs-toolbar-item").nth(2).click();
      };
      // Different elements three times (Bo copies his own copies), then both copy the same element at once.
      for (let round = 0; round < 3; round++) {
        await Promise.all([duplicate(a, 0), duplicate(b, (await cards(b).count()) - 1)]);
        await a.waitForTimeout(700);
      }
      await Promise.all([duplicate(a, 1), duplicate(b, 1)]);
      await a.waitForTimeout(700);
      const texts = (p: Page) =>
        cards(p).evaluateAll((els) => els.map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 24)));
      const ids = (p: Page) => cards(p).evaluateAll((els) => els.map((e) => e.id));
      await expect.poll(async () => (await texts(a)).length, { timeout: 10_000 }).toBe(before + 8);
      await expect
        .poll(async () => JSON.stringify(await texts(b)), { timeout: 10_000 })
        .toBe(JSON.stringify(await texts(a)));
      // Every element has its own id.
      expect(new Set(await ids(a)).size).toBe(before + 8);
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);

    it("typing in a box and switching boards right after keeps what was typed", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      const tab = (name: string) => a.locator(".boards .pick", { hasText: name }).first();
      await tab("About").click();
      await a.waitForTimeout(1500);
      const words: string[] = [];
      for (let i = 0; i < 10; i++) {
        const el = a
          .frameLocator(CANVAS)
          .locator("main p")
          .nth(i % 3);
        for (let tries = 0; tries < 4; tries++) {
          await el.dblclick();
          await a.waitForTimeout(150);
          if (await el.evaluate((n) => !!n.closest("[contenteditable=true]"))) break;
        }
        // Type only into an open box (elsewhere a letter is a shortcut: C starts a comment).
        expect(await el.evaluate((n) => !!n.closest("[contenteditable=true]"))).toBe(true);
        await el.evaluate((node) => {
          const r = node.ownerDocument.createRange();
          r.selectNodeContents(node);
          r.collapse(false);
          const sel = node.ownerDocument.getSelection()!;
          sel.removeAllRanges();
          sel.addRange(r);
        });
        const word = `SWITCH${i}`;
        await a.keyboard.type(` ${word}`, { delay: 25 });
        words.push(word);
        await a
          .frameLocator(CANVAS)
          .locator("body")
          .click({ position: { x: 5, y: 5 } });
        // Switches away almost at once (sooner each time), then back.
        await a.waitForTimeout(400 - i * 40);
        await a.keyboard.press("Escape");
        await tab("Menu").click();
        await a.waitForTimeout(600);
        await tab("About").click();
        await a.waitForTimeout(800);
      }
      // Bo, on About, sees every word.
      await b.locator(".boards .pick", { hasText: "About" }).first().click();
      const aboutText = async () => (await b.frameLocator(CANVAS).locator("main").first().textContent()) ?? "";
      for (const w of words) await expect.poll(aboutText, { timeout: 10_000 }).toContain(w);
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 180_000);

    it("an edit the server refuses (a secret value) reloads the page and says why; the value is gone", async () => {
      const { documentId, ownerCookie, principalIds } = await server.design({
        title: "Coffee",
        files: files(),
        access: "owner",
      });
      const FAKE = `sk-test-${Math.random().toString(36).slice(2, 12)}`;
      const agent = await server.db.agent.create({
        data: {
          name: `refuse-${documentId}`,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: principalIds.owner,
        },
      });
      const name = `REFUSE_${documentId.slice(-8).toUpperCase()}`;
      await createSecret(name, FAKE, principalIds.owner, TEST_CIPHER, server.db);
      await attachSecret(agent.id, name, principalIds.owner, server.db);
      await server.db.document.update({ where: { id: documentId }, data: { agentId: agent.id } });
      const a = await open(ownerCookie, documentId);
      await typeInHeading(a, ` ${FAKE}`);
      // The page reloads from the server's copy and says why.
      await expect
        .poll(() => a.locator(".save").textContent(), { timeout: 20_000 })
        .toContain("contained a secret value");
      await expect.poll(() => h1Text(a), { timeout: 20_000 }).not.toContain(FAKE);
    }, 120_000);

    it("a styled element duplicated, then its copy duplicated: everyone sees the same styles and the original keeps its own", async () => {
      const { documentId, cookie, secondCookie } = await server.design({
        title: "Coffee",
        files: files(),
        access: "write",
      });
      const a = await open(cookie, documentId);
      const b = await open(secondCookie, documentId);
      const cards = (p: Page) => p.frameLocator(CANVAS).locator(".grid > *");
      // Ann gives the first card its own font size through the Style tab (a rule for that element's id).
      await cards(a)
        .first()
        .click({ position: { x: 5, y: 5 } });
      await a
        .getByRole("tab", { name: /^style$/i })
        .first()
        .click();
      const typo = a.locator(".gjs-sm-sector", { hasText: "Typography" }).first();
      if (
        !(await typo
          .locator(".gjs-sm-property__font-size input")
          .isVisible()
          .catch(() => false))
      )
        await typo.locator(".gjs-sm-sector-title, .gjs-sm-title").first().click();
      const size = typo.locator(".gjs-sm-property__font-size input").first();
      await size.fill("31px");
      await size.press("Enter");
      await a.waitForTimeout(600);
      // Duplicates it, then duplicates the copy.
      const duplicate = async (i: number) => {
        await cards(a)
          .nth(i)
          .click({ position: { x: 5, y: 5 } });
        await a.waitForTimeout(200);
        await a.locator(".gjs-toolbar-item").nth(2).click();
        await a.waitForTimeout(700);
      };
      await duplicate(0);
      await duplicate(1);
      const fontSizes = (p: Page) =>
        cards(p).evaluateAll((els) =>
          els.map(
            (e) =>
              (
                e.ownerDocument.defaultView as unknown as { getComputedStyle(x: unknown): { fontSize: string } }
              ).getComputedStyle(e).fontSize,
          ),
        );
      const css = (p: Page) =>
        p
          .frameLocator(CANVAS)
          .locator("body")
          .evaluate((body) =>
            Array.from(
              body.ownerDocument.styleSheets as unknown as ArrayLike<{ cssRules: ArrayLike<{ cssText: string }> }>,
            )
              .flatMap((sh) => Array.from(sh.cssRules).map((r) => r.cssText))
              .filter((t) => t.startsWith("#"))
              .sort()
              .join("\n"),
          );
      // The original and both copies are 31px on Ann's page and on Bo's, and the two pages have the same rules.
      await expect
        .poll(async () => (await fontSizes(a)).slice(0, 3), { timeout: 10_000 })
        .toEqual(["31px", "31px", "31px"]);
      await expect
        .poll(async () => (await fontSizes(b)).slice(0, 3), { timeout: 10_000 })
        .toEqual(["31px", "31px", "31px"]);
      await expect.poll(() => css(b), { timeout: 10_000 }).toBe(await css(a));
      expect([...a.errors, ...b.errors]).toEqual([]);
    }, 120_000);
  },
);
