/**
 * Code highlighting on the document page in a real browser against the real server and the real bundle (run
 * `npm run build:web` first): highlight.js class names on the code of a known language, coloured by the page's
 * styles under its CSP, plain code for an unknown language, and the same for a reader on a view link. Skipped
 * without DATABASE_URL or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestWebServer, type TestWebServer } from "./test-server.test-support.js";

const MARKDOWN = [
  "# Code",
  "",
  "```ts",
  'const greeting: string = "hi"; // say it',
  "```",
  "",
  "```mermaid",
  "flowchart LR",
  "  A --> B",
  "```",
  "",
].join("\n");

/** What the first and second code blocks show: their keyword and string colours, and any highlighted token. */
async function blocks(page: Page) {
  return page.evaluate(`(() => {
    const pres = [...document.querySelectorAll(".editor .ProseMirror pre")];
    const colour = (el) => (el ? getComputedStyle(el).color : null);
    return {
      count: pres.length,
      keyword: pres[0]?.querySelector(".hljs-keyword")?.textContent ?? null,
      keywordColour: colour(pres[0]?.querySelector(".hljs-keyword")),
      stringColour: colour(pres[0]?.querySelector(".hljs-string")),
      plainColour: colour(pres[0]),
      secondHighlighted: Boolean(pres[1]?.querySelector("[class*=hljs-]")),
    };
  })()`);
}

function watchCsp(page: Page) {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  return violations;
}

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "code highlighting (browser)",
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

    it("colours code of a known language under the page CSP, and leaves an unknown language plain", async () => {
      const d = await server.design({ title: "Code", kind: "document", markdown: MARKDOWN, access: "write" });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      const violations = watchCsp(page);
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(async () => (await blocks(page)).keyword, { timeout: 30_000 }).toBe("const");
      const seen = await blocks(page);
      expect(seen.count).toBe(2);
      // The page's styles colour the tokens: keyword, string and plain text all differ.
      expect(new Set([seen.keywordColour, seen.stringColour, seen.plainColour]).size).toBe(3);
      expect(seen.secondHighlighted).toBe(false);
      expect(violations).toEqual([]);
      await context.close();
    }, 60_000);

    it("highlights for a reader on a view link too", async () => {
      const d = await server.design({
        title: "Shared",
        kind: "document",
        markdown: MARKDOWN,
        access: "write",
        share: "view",
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${server.origin}${d.sharePath}`);
      await expect.poll(async () => (await blocks(page)).keyword, { timeout: 30_000 }).toBe("const");
      await context.close();
    }, 60_000);
  },
);
