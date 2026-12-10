/**
 * The version view's Wrap lines toggle in a real browser against the real server and bundle (run
 * `npm run build:web` first): long lines stay whole and scroll sideways by default, the toggle works from the
 * keyboard and at a phone's width, and the choice is kept in this browser. Skipped without DATABASE_URL or a
 * Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publishVersion } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type TestWebServer } from "./test-server.test-support.js";

const LONG = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))("diff wrap (browser)", () => {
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

  const overflows = (page: Page) => page.locator(".version-view").evaluate((el) => el.scrollWidth > el.clientWidth + 1);

  async function viewLatest(page: Page) {
    await page.getByRole("tab", { name: "History" }).click();
    await expect.poll(() => page.locator(".ed-row").count(), { timeout: 30_000 }).toBeGreaterThan(0);
    await page.locator(".ed-row").first().click();
    await expect.poll(() => page.locator(".vbar").textContent()).toContain("Viewing v2 (latest)");
  }

  for (const width of [1280, 390]) {
    it(`at ${width}px: lines stay whole by default; the keyboard wraps them, and the choice is kept`, async () => {
      const d = await server.design({
        title: "Wrap",
        kind: "document",
        markdown: `# Wrap\n\n${LONG}\n`,
        access: "write",
      });
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: `# Wrap\n\n${LONG.replace("word30", "changed30")}\n`,
        via: "mcp",
      });
      const context = await browser.newContext({ viewport: { width, height: 800 } });
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await viewLatest(page);
      const toggle = page.locator(".vbar").getByRole("button", { name: "Wrap lines" });
      expect(await toggle.getAttribute("aria-pressed")).toBe("false");
      expect(await toggle.isVisible()).toBe(true);
      const box = await toggle.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await expect.poll(() => overflows(page)).toBe(true);
      // The view takes focus and scrolls sideways from the keyboard.
      const view = page.locator(".version-view");
      await view.focus();
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowRight");
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => view.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
      // Wrap from the keyboard.
      await toggle.focus();
      await page.keyboard.press("Enter");
      expect(await toggle.getAttribute("aria-pressed")).toBe("true");
      await expect.poll(() => overflows(page)).toBe(false);
      // Kept for the next document view in this browser.
      await page.reload();
      await viewLatest(page);
      expect(await page.locator(".vbar").getByRole("button", { name: "Wrap lines" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      await expect.poll(() => overflows(page)).toBe(false);
      expect(await page.evaluate(() => localStorage.getItem("wardby.diffWrap"))).toBe("wrap");
      // Space switches it back.
      await page.locator(".vbar").getByRole("button", { name: "Wrap lines" }).focus();
      await page.keyboard.press("Space");
      await expect.poll(() => overflows(page)).toBe(true);
      await context.close();
    }, 60_000);
  }
});
