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
type Blocks = {
  count: number;
  keyword: string | null;
  keywordColour: string | null;
  stringColour: string | null;
  plainColour: string | null;
  secondHighlighted: boolean;
};

async function blocks(page: Page): Promise<Blocks> {
  return page.evaluate<Blocks>(`(() => {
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

    it("shows a diff's added and removed lines as bands across the whole block, and a typed line gets one", async () => {
      const markdown = "# Diff\n\n```diff\n@@ -1,2 +1,2 @@\n keep\n-old line\n+new line\n```\n";
      const d = await server.design({ title: "Diff", kind: "document", markdown, access: "write" });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${d.documentId}`);
      const bands = () =>
        page.evaluate<{ text: string; kind: string; full: boolean; background: string }[]>(`(() => {
          const pre = document.querySelector(".editor .ProseMirror pre");
          const width = pre.getBoundingClientRect().width;
          return [...pre.querySelectorAll(".hljs-addition, .hljs-deletion")].map((el) => ({
            text: el.textContent,
            kind: el.classList.contains("hljs-addition") ? "added" : "removed",
            full: Math.abs(el.getBoundingClientRect().width - width) < 2,
            background: getComputedStyle(el).backgroundColor,
          }));
        })()`);
      await expect.poll(async () => (await bands()).length, { timeout: 30_000 }).toBe(2);
      const [removed, added] = await bands();
      expect([removed.kind, removed.text, removed.full]).toEqual(["removed", "-old line", true]);
      expect([added.kind, added.text, added.full]).toEqual(["added", "+new line", true]);
      expect(removed.background).not.toBe(added.background);
      expect(removed.background).not.toBe("rgba(0, 0, 0, 0)");
      // Type a new added line at the end of the last one.
      await expect.poll(() => page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
      await page.locator(".editor .ProseMirror .hljs-addition").click();
      await page.keyboard.press("End");
      await expect
        .poll(() =>
          page.evaluate(
            'document.querySelector(".editor .ProseMirror").editor?.state.selection.$from.parent.type.name',
          ),
        )
        .toBe("codeBlock");
      await page.keyboard.press("Enter");
      await page.keyboard.type("+another");
      await expect.poll(async () => (await bands()).map((b) => b.text)).toEqual(["-old line", "+new line", "+another"]);
      expect((await bands()).every((b) => b.full)).toBe(true);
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
