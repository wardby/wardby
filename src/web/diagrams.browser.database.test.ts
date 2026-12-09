/**
 * Mermaid diagrams on the document page in real browsers against the real server and the real bundles (run
 * `npm run build:web` first): drawn in the sandboxed frame and shown as images under the page CSP, the last good
 * drawing kept through a broken edit, Revert, readers, and diagram text that tries to run script. Skipped without
 * DATABASE_URL or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestWebServer, type TestWebServer } from "./test-server.test-support.js";

const FLOW = "flowchart LR\n  A[Write plan] --> B{Reviewed?}\n  B -- yes --> C[Ship]";
const doc = (...blocks: string[]) =>
  `# Diagrams\n\nIntro.\n\n${blocks.map((b) => "```mermaid\n" + b + "\n```\n").join("\nBetween.\n\n")}\nEnd.\n`;

/** CSP violations, page errors, dialogs and requests that leave the server's origin. */
function watch(page: Page, origin: string) {
  const out = { violations: [] as string[], errors: [] as string[], external: [] as string[], dialogs: 0 };
  // Requests that left for another origin. One the diagram frame's CSP stopped never left the browser.
  const outside = (url: string) => !url.startsWith(`${origin}/`) && !/^(?:about|data|blob):/.test(url);
  page.on("requestfinished", (r) => {
    if (outside(r.url())) out.external.push(r.url());
  });
  page.on("requestfailed", (r) => {
    if (outside(r.url()) && r.failure()?.errorText !== "csp") out.external.push(r.url());
  });
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) out.violations.push(m.text());
  });
  page.on("pageerror", (e) => out.errors.push(e.message));
  page.on("dialog", (d) => {
    out.dialogs++;
    void d.dismiss();
  });
  return out;
}

/** The SVG a card shows, decoded from its data: image. */
async function drawnSvg(page: Page, n = 0): Promise<string> {
  const src = await page.locator(".mermaid-card img").nth(n).getAttribute("src");
  expect(src).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
  return decodeURIComponent(src!.slice(src!.indexOf(",") + 1));
}

async function drawn(page: Page, count: number): Promise<void> {
  const bars = () => page.locator(".mermaid-bar").allTextContents();
  await expect
    .poll(
      () =>
        page
          .locator(".mermaid-card img")
          .evaluateAll(
            (imgs) => imgs.filter((i) => (i as unknown as { naturalWidth: number }).naturalWidth > 0).length,
          ),
      { timeout: 30_000, message: `drawn diagrams (errors: ${JSON.stringify(await bars().catch(() => []))})` },
    )
    .toBe(count);
}

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "mermaid diagrams (browser)",
  () => {
    let server: TestWebServer;
    beforeAll(async () => {
      server = await startTestWebServer({ assetsRoot: "dist/web-assets" });
    }, 60_000);
    afterAll(async () => {
      await server?.close();
    });

    describe("drawing", () => {
      let browser: Browser;
      beforeAll(async () => {
        browser = await chromium.launch();
      }, 60_000);
      afterAll(async () => {
        await browser?.close();
      });

      it("draws each diagram as an image under the page CSP, from a sandboxed frame, with nothing external", async () => {
        const d = await server.design({
          title: "Diagrams",
          kind: "document",
          markdown: doc(FLOW, "sequenceDiagram\n  Alice->>Bob: hi", 'pie title Pets\n  "Dogs" : 3\n  "Cats" : 2'),
          access: "write",
        });
        const context = await browser.newContext();
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        const seen = watch(page, server.origin);
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 3);
        expect(await drawnSvg(page, 0)).toContain("Reviewed?");
        // The strongest sandbox (an opaque origin) is the one a browser that allows it ends up with.
        expect(await page.locator("iframe.diagram-frame").getAttribute("sandbox")).toBe("allow-scripts");
        // The source stays in the document, hidden until asked for.
        await expect.poll(() => page.locator("pre.mermaid-src").first().isVisible()).toBe(false);
        await page.locator(".mermaid-toggle").first().click();
        await expect.poll(() => page.locator("pre.mermaid-src").first().isVisible()).toBe(true);
        expect(await page.locator("pre.mermaid-src").first().textContent()).toContain("Write plan");
        expect(seen.violations).toEqual([]);
        expect(seen.errors).toEqual([]);
        expect(seen.external).toEqual([]);
        await context.close();
      }, 60_000);

      it("never runs script from diagram text, and shows none in the drawing", async () => {
        const d = await server.design({
          title: "Hostile",
          kind: "document",
          markdown: doc(
            'flowchart LR\n  A["<img src=x onerror=alert(1)>"] --> B["<script>alert(2)</script>"]\n  click A href "javascript:alert(3)"',
            '%%{init: {"securityLevel": "loose", "htmlLabels": true, "themeCSS": ".node rect { fill: url(https://example.test/x.png) }"}}%%\nflowchart LR\n  X["<a href=javascript:alert(5)>go</a>"] --> Y',
          ),
          access: "write",
        });
        const context = await browser.newContext();
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        const seen = watch(page, server.origin);
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 2);
        const svg = await drawnSvg(page, 0);
        expect(svg).not.toMatch(/<script|onerror=|javascript:/i);
        await page.waitForTimeout(500);
        expect(seen.dialogs).toBe(0);
        expect(seen.errors).toEqual([]);
        // Whatever a diagram's styles name, nothing is fetched: the frame's CSP stops it, and a drawing is an image.
        expect(seen.external).toEqual([]);
        await context.close();
      }, 60_000);
    });

    describe("editing", () => {
      let browser: Browser;
      beforeAll(async () => {
        browser = await chromium.launch();
      }, 60_000);
      afterAll(async () => {
        await browser?.close();
      });

      it("keeps the last good drawing through a broken edit, says what is wrong, and Revert puts the source back", async () => {
        const d = await server.design({ title: "Edit", kind: "document", markdown: doc(FLOW), access: "write" });
        const context = await browser.newContext();
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 1);
        const good = await page.locator(".mermaid-card img").getAttribute("src");
        await page.locator(".mermaid-toggle").click();
        await expect.poll(() => page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
        // The end of the source's last line.
        const pre = page.locator("pre.mermaid-src");
        const box = (await pre.boundingBox())!;
        await pre.click({ position: { x: box.width - 4, y: box.height - 10 } });
        await page.keyboard.press("End");
        // Enter acts at the editor's selection, which follows the browser's a moment after the click.
        await expect
          .poll(() =>
            page.evaluate(
              'document.querySelector(".editor .ProseMirror").editor?.state.selection.$from.parent.type.name',
            ),
          )
          .toBe("codeBlock");
        await page.keyboard.press("Enter");
        await page.keyboard.type("  X[[broken");
        const card = page.locator(".mermaid-card");
        await expect
          .poll(() => card.getAttribute("class"), {
            timeout: 15_000,
            message: `source now: ${JSON.stringify(await page.locator("pre.mermaid-src").textContent())}`,
          })
          .toContain("has-error");
        expect(await page.locator(".mermaid-bar").textContent()).toBe(
          "Line 4: X[[broken opens a shape with [[ but never closes it. Add ]] after the label.",
        );
        // The drawing on screen is still the good one.
        expect(await page.locator(".mermaid-card img").getAttribute("src")).toBe(good);
        expect(await page.locator(".mermaid-bad-line").textContent()).toContain("X[[broken");
        await page.locator(".mermaid-revert").click();
        await expect.poll(() => card.getAttribute("class")).not.toContain("has-error");
        expect(await page.locator("pre.mermaid-src").textContent()).toBe(FLOW);
        expect(await page.locator(".mermaid-bar").textContent()).toBe("");
        await context.close();
      }, 60_000);

      it("shows the source and a plain error, with no drawing, when a diagram never drew", async () => {
        const d = await server.design({
          title: "Typo",
          kind: "document",
          markdown: doc("flowchrt LR\n  A --> B"),
          access: "write",
        });
        const context = await browser.newContext();
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        await page.goto(`${server.origin}/d/${d.documentId}`);
        const card = page.locator(".mermaid-card");
        await expect.poll(() => card.getAttribute("class"), { timeout: 30_000 }).toContain("no-drawing");
        expect(await page.locator(".mermaid-bar").textContent()).toContain("`flowchrt` is not one".replace(/`/g, ""));
        await expect.poll(() => page.locator("pre.mermaid-src").isVisible()).toBe(true);
        await context.close();
      }, 60_000);

      it("draws for a reader on a view link, who cannot change the source", async () => {
        const d = await server.design({
          title: "Shared",
          kind: "document",
          markdown: doc(FLOW),
          access: "write",
          share: "view",
        });
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(`${server.origin}${d.sharePath}`);
        await drawn(page, 1);
        expect(await page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("false");
        await page.locator(".mermaid-toggle").click();
        await expect.poll(() => page.locator("pre.mermaid-src").isVisible()).toBe(true);
        await context.close();
      }, 60_000);
    });
  },
);
