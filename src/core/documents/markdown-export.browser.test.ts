/**
 * The PDF print file's layout in headless Chromium: a wide table fits the printed page instead of
 * running off its right edge. Skipped without a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markdownPrintFile, markdownToSafeHtml } from "./markdown-export.js";

/** A4 width minus the print file's 18 mm margins, at 96 dpi: the width the printed content gets. */
const PRINTED_WIDTH = 794 - 2 * Math.round((18 / 25.4) * 96);

const wideTable = (): string => {
  const cols = 12;
  const head = `| ${Array.from({ length: cols }, (_, i) => `Column ${i + 1}`).join(" | ")} |`;
  const rule = `|${" --- |".repeat(cols)}`;
  const row = `| https://example.com/${"a".repeat(160)} |${" value |".repeat(cols - 1)}`;
  return `# Wide\n\n${head}\n${rule}\n${row}\n`;
};

describe.skipIf(!existsSync(chromium.executablePath()))("Markdown PDF print file (browser)", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("a table with a long link and many columns fits the printed page width", async () => {
    const page = await browser.newPage({ viewport: { width: PRINTED_WIDTH, height: 1000 } });
    await page.setContent(markdownPrintFile("Wide", markdownToSafeHtml(wideTable()).html));
    await page.emulateMedia({ media: "print" });
    const sizes = await page.locator("body").evaluate((body) => ({
      body: body.clientWidth,
      table: body.querySelector("table")!.getBoundingClientRect().width,
      page: body.ownerDocument.documentElement.scrollWidth,
    }));
    expect(sizes.table).toBeLessThanOrEqual(sizes.body);
    expect(sizes.page).toBeLessThanOrEqual(PRINTED_WIDTH);
    await page.close();
  });
});
