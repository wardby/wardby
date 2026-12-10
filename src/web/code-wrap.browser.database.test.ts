/**
 * Code blocks' Wrap button in a real browser against the real server and bundle (run `npm run build:web` first):
 * a ```diff with long lines stays whole and scrolls sideways by default, with its line colours across the whole
 * scrolled width; Wrap works from the keyboard and at a phone's width, is kept in this browser, and is on the
 * History view's code blocks too. Skipped without DATABASE_URL or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publishVersion } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type TestWebServer } from "./test-server.test-support.js";

const LONG = Array.from({ length: 40 }, (_, i) => `arg${i}`).join(", ");
const doc = (fn: string) =>
  ["# Change", "", "```diff", `-${fn}(${LONG});`, `+${fn}(${LONG}, extra);`, " unchanged();", "```", ""].join("\n");

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "code block wrap (browser)",
  () => {
    let server: TestWebServer;
    let browser: Browser;
    beforeAll(async () => {
      server = await startTestWebServer({ assetsRoot: "dist/web-assets" });
      browser = await chromium.launch();
    }, 60_000);
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });

    const pre = (page: Page, scope = ".editor:not(.version-view)") => page.locator(`${scope} pre`).first();
    const overflows = (page: Page, scope?: string) =>
      pre(page, scope).evaluate((el) => el.scrollWidth > el.clientWidth + 1);

    for (const width of [1280, 390]) {
      it(`at ${width}px: long lines scroll by default; Wrap from the keyboard wraps every block, and is kept`, async () => {
        const d = await server.design({ title: "Diff", kind: "document", markdown: doc("call"), access: "comment" });
        const context = await browser.newContext({ viewport: { width, height: 800 } });
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        await page.goto(`${server.origin}/d/${d.documentId}`);
        const toggle = page.locator(".editor:not(.version-view)").getByRole("button", { name: "Wrap", exact: true });
        await expect.poll(() => toggle.count(), { timeout: 30_000 }).toBe(1);
        expect(await toggle.getAttribute("aria-pressed")).toBe("false");
        // The button sits in the block's top corner, on screen.
        const btn = (await toggle.boundingBox())!;
        const block = (await pre(page).boundingBox())!;
        expect(btn.x + btn.width).toBeLessThanOrEqual(Math.min(width, block.x + block.width));
        expect(btn.y).toBeGreaterThanOrEqual(block.y);
        await expect.poll(() => overflows(page)).toBe(true);
        // An added line's colour runs the whole scrolled width, not just the visible part.
        const widths = await pre(page).evaluate((el) => ({
          scroll: el.scrollWidth,
          line: Math.round(el.querySelector(".hljs-addition")!.getBoundingClientRect().width),
        }));
        expect(widths.line).toBeGreaterThanOrEqual(widths.scroll - 2);

        await toggle.focus();
        await page.keyboard.press("Enter");
        expect(await toggle.getAttribute("aria-pressed")).toBe("true");
        await expect.poll(() => overflows(page)).toBe(false);
        await page.reload();
        await expect.poll(() => toggle.getAttribute("aria-pressed"), { timeout: 30_000 }).toBe("true");
        await expect.poll(() => overflows(page)).toBe(false);
        expect(await page.evaluate<string | null>('localStorage.getItem("wardby.codeWrap")')).toBe("wrap");
        await toggle.focus();
        await page.keyboard.press("Space");
        await expect.poll(() => overflows(page)).toBe(true);
        await context.close();
      }, 60_000);
    }

    it("the History view's code blocks have it too, following the same choice", async () => {
      const d = await server.design({ title: "Diff", kind: "document", markdown: doc("call"), access: "write" });
      await publishVersion(server.db, TEST_CIPHER, { documentId: d.documentId, markdown: doc("invoke"), via: "mcp" });
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await page.getByRole("tab", { name: "History" }).click();
      await expect.poll(() => page.locator(".ed-row").count(), { timeout: 30_000 }).toBeGreaterThan(0);
      await page.locator(".ed-row").first().click();
      const toggle = page.locator(".version-view").getByRole("button", { name: "Wrap", exact: true });
      await expect.poll(() => toggle.count()).toBe(1);
      await expect.poll(() => overflows(page, ".version-view")).toBe(true);
      await toggle.click();
      await expect.poll(() => overflows(page, ".version-view")).toBe(false);
      // Back on the editor, its block follows the same choice.
      await page.keyboard.press("Escape");
      await expect.poll(() => overflows(page)).toBe(false);
      await context.close();
    }, 60_000);
  },
);
