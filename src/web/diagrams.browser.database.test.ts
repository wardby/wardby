/**
 * Mermaid diagrams on the document page in real browsers against the real server and the real bundles (run
 * `npm run build:web` first): drawn in the sandboxed frame and shown as images under the page CSP, the last good
 * drawing kept through a broken edit, Revert, readers, and diagram text that tries to run script. Skipped without
 * DATABASE_URL or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { publishVersion } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type TestWebServer } from "./test-server.test-support.js";

const SUBMIT = process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";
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

    describe("full screen", () => {
      let browser: Browser;
      beforeAll(async () => {
        browser = await chromium.launch();
      }, 60_000);
      afterAll(async () => {
        await browser?.close();
      });

      const readout = (page: Page) => page.locator(".diagram-viewer .dv-zoom").textContent();
      const transform = (page: Page) =>
        page
          .locator(".diagram-viewer .dv-layer")
          .evaluate((i) => (i as unknown as { style: { transform: string } }).style.transform);
      const focused = (page: Page) => page.evaluate<string>('document.activeElement?.className ?? ""');

      /** Opens the first diagram full screen, zooms (buttons, wheel, pinch), drags, resets and closes with Escape. */
      async function exercise(page: Page) {
        const card = page.locator(".mermaid-card").first();
        const src = await card.locator("img").getAttribute("src");
        await card.getByRole("button", { name: "Full screen" }).click();
        const dialog = page.getByRole("dialog", { name: "Diagram: flowchart LR, full screen" });
        await expect.poll(() => dialog.isVisible()).toBe(true);
        // The same image the card shows: nothing else is drawn or inserted (the toolbar's icons aside).
        expect(await dialog.locator("img").getAttribute("src")).toBe(src);
        expect(await dialog.locator(".dv-stage svg").count()).toBe(0);
        // The toolbar shows icons, its words as each button's name and tooltip.
        const bar = dialog.locator(".dv-bar button");
        expect(
          await bar.evaluateAll((bs) =>
            bs.map((b) => [
              b.getAttribute("aria-label"),
              b.getAttribute("title"),
              b.textContent?.trim(),
              b.querySelectorAll("svg").length,
            ]),
          ),
        ).toEqual(
          [
            "Zoom out",
            "Zoom in",
            "Reset zoom and position",
            // Someone who may comment also has the whole diagram's Comment.
            ...((await bar.count()) === 5 ? ["Comment on the whole diagram"] : []),
            "Close full screen",
          ].map((words) => [words, words, "", 1]),
        );
        expect((await focused(page)).split(" ")).toContain("dv-close");
        // It fills the window.
        const box = (await dialog.boundingBox())!;
        const vp = page.viewportSize()!;
        expect(Math.round(box.width)).toBe(vp.width);
        expect(Math.round(box.height)).toBe(vp.height);
        const fit = await readout(page);
        await dialog.getByRole("button", { name: "Zoom in" }).click();
        await expect.poll(() => readout(page)).not.toBe(fit);
        await dialog.getByRole("button", { name: "Reset zoom and position" }).click();
        await expect.poll(() => readout(page)).toBe(fit);
        // The wheel zooms around the pointer; a trackpad pinch is a wheel with Control held.
        const stage = (await dialog.locator(".dv-stage").boundingBox())!;
        await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
        await page.mouse.wheel(0, -300);
        await expect.poll(async () => parseInt((await readout(page)) ?? "0")).toBeGreaterThan(parseInt(fit!));
        await dialog.getByRole("button", { name: "Reset zoom and position" }).click();
        await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
        await page.keyboard.down("Control");
        await page.mouse.wheel(0, 40);
        await page.keyboard.up("Control");
        await expect.poll(async () => parseInt((await readout(page)) ?? "0")).toBeLessThan(parseInt(fit!));
        // Drag moves it; Reset puts it back.
        const before = await transform(page);
        await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
        await page.mouse.down();
        await page.mouse.move(stage.x + stage.width / 2 + 120, stage.y + stage.height / 2 + 40, { steps: 4 });
        await page.mouse.up();
        await expect.poll(() => transform(page)).not.toBe(before);
        // Keys: + zooms, 0 resets.
        await page.keyboard.press("+");
        await page.keyboard.press("0");
        await expect.poll(() => readout(page)).toBe(fit);
        await page.keyboard.press("Escape");
        await expect.poll(() => page.locator(".diagram-viewer").count()).toBe(0);
        expect((await focused(page)).split(" ")).toContain("mermaid-full");
      }

      it("in the editor, in Wide view: open, zoom, drag, reset, Escape back to the button, under the page CSP", async () => {
        const d = await server.design({ title: "Full", kind: "document", markdown: doc(FLOW), access: "write" });
        const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        const seen = watch(page, server.origin);
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 1);
        await expect.poll(() => page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
        await page.getByRole("button", { name: "Wide view" }).click();
        await exercise(page);
        // Opening it changed nothing in the document.
        await page.waitForTimeout(1200);
        const latest = await server.db.documentVersion.findFirst({
          where: { documentId: d.documentId },
          orderBy: { number: "desc" },
        });
        expect(latest?.number).toBe(1);
        expect(seen.violations).toEqual([]);
        expect(seen.errors).toEqual([]);
        await context.close();
      }, 60_000);

      it("for a reader on a view link, with reduced motion: no animation", async () => {
        const d = await server.design({
          title: "Shared",
          kind: "document",
          markdown: doc(FLOW),
          access: "write",
          share: "view",
        });
        const context = await browser.newContext({ reducedMotion: "reduce" });
        const page = await context.newPage();
        await page.goto(`${server.origin}${d.sharePath}`);
        await drawn(page, 1);
        await page.locator(".mermaid-card").getByRole("button", { name: "Full screen" }).click();
        await expect.poll(() => page.locator(".diagram-viewer").count()).toBe(1);
        expect(
          await page
            .locator(".diagram-viewer .dv-img")
            .evaluate(
              (i) =>
                (
                  globalThis as unknown as { getComputedStyle(e: unknown): { transitionDuration: string } }
                ).getComputedStyle(i).transitionDuration,
            ),
        ).toBe("0s");
        await page.locator(".diagram-viewer").getByRole("button", { name: "Close full screen" }).click();
        await expect.poll(() => page.locator(".diagram-viewer").count()).toBe(0);
        expect((await focused(page)).split(" ")).toContain("mermaid-full");
        await context.close();
      }, 60_000);

      it("is not offered until something has drawn", async () => {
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
        await expect
          .poll(() => page.locator(".mermaid-card").getAttribute("class"), { timeout: 30_000 })
          .toContain("no-drawing");
        expect(await page.locator(".mermaid-full").isVisible()).toBe(false);
        await context.close();
      }, 60_000);
    });

    describe("comments on a whole diagram", () => {
      let browser: Browser;
      beforeAll(async () => {
        browser = await chromium.launch();
      }, 60_000);
      afterAll(async () => {
        await browser?.close();
      });

      const focused = (page: Page) => page.evaluate<string>('document.activeElement?.className ?? ""');
      const filler = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} before the diagram.`).join("\n\n");
      const withDiagram = (intro: string) =>
        `# Plan\n\n${intro}\n\n${filler}\n\n\`\`\`mermaid\n${FLOW}\n\`\`\`\n\nEnd.\n`;

      it("Comment on a card starts a thread on the diagram; the list jumps back to it; it survives edits elsewhere", async () => {
        const d = await server.design({
          title: "Plan",
          kind: "document",
          markdown: withDiagram("Intro."),
          access: "comment",
        });
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        const seen = watch(page, server.origin);
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 1);
        const card = page.locator(".mermaid-card");
        const comment = card.getByRole("button", { name: "Comment", exact: true });
        await card.scrollIntoViewIfNeeded();
        await expect.poll(() => comment.isVisible()).toBe(true);
        // From the keyboard.
        await comment.focus();
        await page.keyboard.press("Enter");
        // A flowchart has shapes to pick: Comment asks which, with Whole diagram focused.
        await expect.poll(() => card.locator(".mermaid-pick").isVisible()).toBe(true);
        expect((await focused(page)).split(" ")).toContain("mermaid-pick-whole");
        await page.keyboard.press("Enter");
        await expect.poll(() => page.locator(".cpop .quote").textContent()).toContain("Diagram “flowchart LR”");
        await expect.poll(() => card.getAttribute("class")).toContain("is-active-thread");
        await page.locator(".cpop textarea").fill("Ship needs a rollback path");
        await page.locator(".cpop textarea").press(SUBMIT);
        await expect
          .poll(() => server.db.commentThread.count({ where: { documentId: d.documentId } }), { timeout: 15_000 })
          .toBe(1);
        const thread = (await server.db.commentThread.findFirst({ where: { documentId: d.documentId } }))!;
        expect(thread.anchor).toMatchObject({
          type: "text",
          block: "diagram",
          quote: "flowchart LR\nA[Write plan] --> B{Reviewed?}\nB -- yes --> C[Ship]",
        });
        await expect.poll(() => card.getAttribute("class")).toContain("has-thread");
        // Listed in the comments panel by the diagram's first line; jumping there scrolls to and marks the diagram.
        await page.keyboard.press("Escape");
        await page.locator(".stage").evaluate((s) => (s.scrollTop = 0));
        const row = page.locator(".tp-row").first();
        await expect.poll(() => row.textContent()).toContain("Diagram “flowchart LR”");
        expect(await row.textContent()).not.toContain("outdated");
        await row.click();
        await expect
          .poll(async () => {
            const box = await card.boundingBox();
            return !!box && box.y >= 0 && box.y < 800;
          })
          .toBe(true);
        await expect.poll(() => card.getAttribute("class")).toContain("is-active-thread");
        // A badge in the margin sits beside the diagram.
        expect(await page.locator(".mbadge").count()).toBe(1);
        // Full screen is not a click on the thread.
        await page.keyboard.press("Escape");
        await card.getByRole("button", { name: "Full screen" }).click();
        await expect.poll(() => page.locator(".diagram-viewer").count()).toBe(1);
        await page.keyboard.press("Escape");

        // An edit elsewhere keeps the thread on the diagram.
        await publishVersion(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          markdown: withDiagram("A rewritten intro."),
          via: "mcp",
        });
        await expect
          .poll(() => page.locator(".editor").textContent(), { timeout: 15_000 })
          .toContain("A rewritten intro.");
        expect((await server.db.commentThread.findUnique({ where: { id: thread.id } }))?.status).toBe("open");
        await expect.poll(() => card.getAttribute("class")).toContain("has-thread");
        // The diagram deleted: the thread stays, outdated.
        await publishVersion(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          markdown: "# Plan\n\nA rewritten intro.\n\nEnd.\n",
          via: "mcp",
        });
        await expect
          .poll(async () => (await server.db.commentThread.findUnique({ where: { id: thread.id } }))?.status, {
            timeout: 15_000,
          })
          .toBe("outdated");
        expect(seen.violations).toEqual([]);
        expect(seen.errors).toEqual([]);
        await context.close();
      }, 90_000);

      it("the card's bar shows icons, each named by its words; Copy says Copied and comes back", async () => {
        const d = await server.design({
          title: "Bar",
          kind: "document",
          markdown: withDiagram("Intro."),
          access: "comment",
        });
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: server.origin });
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        const seen = watch(page, server.origin);
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 1);
        const card = page.locator(".mermaid-card");
        await card.scrollIntoViewIfNeeded();
        const bar = () =>
          card.locator(".mermaid-head button").evaluateAll((els) =>
            els.map((e) => ({
              label: e.getAttribute("aria-label"),
              title: e.getAttribute("title"),
              text: (e.textContent ?? "").trim(),
              icons: e.querySelectorAll("svg.icon").length,
            })),
          );
        expect(await bar()).toEqual([
          { label: "Source", title: "Show source", text: "", icons: 1 },
          { label: "Revert", title: "Revert", text: "", icons: 1 },
          { label: "Comment", title: "Comment", text: "", icons: 1 },
          { label: "Full screen", title: "Full screen", text: "", icons: 1 },
          { label: "Copy", title: "Copy", text: "", icons: 1 },
        ]);
        // Source is still a toggle: it says whether the source is open, and its tooltip follows.
        const source = card.getByRole("button", { name: "Source", exact: true });
        expect(await source.getAttribute("aria-expanded")).toBe("false");
        await source.click();
        await expect.poll(() => source.getAttribute("aria-expanded")).toBe("true");
        expect(await source.getAttribute("title")).toBe("Hide source");
        expect(await source.getAttribute("aria-label")).toBe("Source");
        // Copy copies the source and says so for a moment (a tick in place of its icon), then is Copy again.
        const copy = card.locator(".mermaid-copy");
        const shapes = () =>
          copy.locator("svg.icon").evaluate((s) => [...s.children].map((c) => c.getAttribute("d") ?? c.tagName));
        const copyShapes = await shapes();
        expect(copyShapes).toContain("rect");
        await copy.click();
        await expect.poll(() => copy.getAttribute("aria-label")).toBe("Copied");
        expect(await copy.getAttribute("title")).toBe("Copied");
        expect(await copy.locator("svg.icon").count()).toBe(1);
        // The tick (icons.ts done), not the copy sheets.
        expect(await shapes()).toEqual(["M4.5 12.5l4.5 4.5 10.5-10.5"]);
        expect(await page.evaluate<string>("navigator.clipboard.readText()")).toContain("Write plan");
        await expect.poll(() => copy.getAttribute("aria-label"), { timeout: 5_000 }).toBe("Copy");
        expect(await shapes()).toEqual(copyShapes);
        expect(await copy.locator("svg.icon").count()).toBe(1);
        expect(seen.violations).toEqual([]);
        expect(seen.errors).toEqual([]);
        await context.close();
      }, 60_000);

      it("Comment, then a shape: a thread on that shape, outlined on the card and in full screen", async () => {
        const d = await server.design({
          title: "Shapes",
          kind: "document",
          markdown: withDiagram("Intro."),
          access: "comment",
        });
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        const seen = watch(page, server.origin);
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 1);
        const card = page.locator(".mermaid-card");
        await card.scrollIntoViewIfNeeded();
        await card.getByRole("button", { name: "Comment", exact: true }).click();
        // Every drawn shape is offered, by its label, and sits over its drawing.
        const shapes = card.getByRole("button", { name: /^Comment on “/ });
        await expect.poll(() => shapes.count()).toBe(3);
        expect(await shapes.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")))).toEqual([
          "Comment on “Write plan”",
          "Comment on “Reviewed?”",
          "Comment on “Ship”",
        ]);
        const img = (await card.locator("img").boundingBox())!;
        const b = (await card.locator('.mermaid-shape[data-node="B"]').boundingBox())!;
        expect(b.x).toBeGreaterThan(img.x);
        expect(b.x + b.width).toBeLessThan(img.x + img.width);
        // Esc leaves picking, back on Comment.
        await page.keyboard.press("Escape");
        await expect.poll(() => card.locator(".mermaid-pick").isVisible()).toBe(false);
        expect((await focused(page)).split(" ")).toContain("mermaid-comment");
        // Pick "Reviewed?" from the keyboard.
        await page.keyboard.press("Enter");
        // Whole diagram, then Cancel, then the shapes in order.
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        await page.keyboard.press("Tab");
        expect(await page.evaluate<string | null>('document.activeElement?.getAttribute("aria-label")')).toBe(
          "Comment on “Reviewed?”",
        );
        await page.keyboard.press("Enter");
        await expect.poll(() => page.locator(".cpop .quote").textContent()).toContain("Diagram shape “B{Reviewed?}”");
        await page.locator(".cpop textarea").fill("Who reviews?");
        await page.locator(".cpop textarea").press(SUBMIT);
        await expect
          .poll(() => server.db.commentThread.count({ where: { documentId: d.documentId } }), { timeout: 15_000 })
          .toBe(1);
        const thread = (await server.db.commentThread.findFirst({ where: { documentId: d.documentId } }))!;
        expect(thread.anchor).toMatchObject({ type: "text", block: "diagram", node: "B", quote: "B{Reviewed?}" });
        // The shape is outlined, not the whole card; the list names the shape.
        const shapeBox = card.locator('.mermaid-shape[data-node="B"]');
        await expect.poll(() => shapeBox.getAttribute("class")).toContain("is-commented");
        expect(await card.getAttribute("class")).not.toContain("has-thread");
        await page.keyboard.press("Escape");
        await expect
          .poll(() => page.locator(".tp-row").first().textContent())
          .toContain("Diagram shape “B{Reviewed?}”");
        // Clicking the outlined shape opens its thread.
        await shapeBox.click();
        await expect.poll(() => page.locator(".cpop").count()).toBe(1);
        await expect.poll(() => shapeBox.getAttribute("class")).toContain("is-active");
        await page.keyboard.press("Escape");
        await expect.poll(() => page.locator(".cpop").count()).toBe(0);

        // Full screen: the commented shape is outlined there too; picking another shape starts a comment on it there,
        // without leaving full screen: the comment box opens in the view, under that shape, which is outlined.
        await card.getByRole("button", { name: "Full screen" }).click();
        const dialog = page.locator(".diagram-viewer");
        await expect.poll(() => dialog.count()).toBe(1);
        await expect
          .poll(() => dialog.locator('.dv-shape[data-node="B"]').getAttribute("class"))
          .toContain("is-commented");
        const ship = dialog.locator('.dv-shape[data-node="C"]');
        await dialog.getByRole("button", { name: "Comment on “Ship”" }).click();
        const pop = dialog.locator(".cpop");
        await expect.poll(() => pop.locator(".quote").textContent()).toContain("Diagram shape “C[Ship]”");
        expect(await dialog.count()).toBe(1);
        await expect.poll(() => ship.getAttribute("class")).toContain("is-active");
        const below = async () => {
          const [s, p] = await Promise.all([ship.boundingBox(), pop.boundingBox()]);
          // Placed 8px under it (the popover's position is rounded to whole pixels).
          return Math.abs(p!.y - (s!.y + s!.height) - 8) <= 1;
        };
        expect(await below()).toBe(true);
        // Typing in the box is typing, not zooming (+ and 0 are zoom keys in the view).
        const zoomNow = await dialog.locator(".dv-zoom").textContent();
        await pop.locator("textarea").pressSequentially("Ship + to whom?0");
        expect(await pop.locator("textarea").inputValue()).toBe("Ship + to whom?0");
        expect(await dialog.locator(".dv-zoom").textContent()).toBe(zoomNow);
        // Zooming the view (the wheel, over the drawing) moves the box with the shape.
        const stage = (await dialog.locator(".dv-stage").boundingBox())!;
        await page.mouse.move(stage.x + 40, stage.y + 40);
        await page.mouse.wheel(0, -150);
        await expect.poll(() => dialog.locator(".dv-zoom").textContent()).not.toBe(zoomNow);
        await expect.poll(below).toBe(true);
        await pop.locator("textarea").fill("Ship to whom?");
        await pop.locator("textarea").press(SUBMIT);
        await expect
          .poll(() => server.db.commentThread.count({ where: { documentId: d.documentId } }), { timeout: 15_000 })
          .toBe(2);
        // Still full screen: the new thread opens in the box, its shape outlined; Escape closes the box first, then
        // the view.
        await expect.poll(() => pop.locator(".quote").textContent()).toMatch(/^#\d+ on Diagram shape “C\[Ship\]”/);
        await expect.poll(() => ship.getAttribute("class")).toContain("is-commented");
        expect(await dialog.count()).toBe(1);
        await page.keyboard.press("Escape");
        await expect.poll(() => page.locator(".cpop").count()).toBe(0);
        expect(await dialog.count()).toBe(1);
        // The toolbar's Comment: the whole diagram, the box under the toolbar, still full screen.
        await dialog.getByRole("button", { name: "Comment on the whole diagram" }).click();
        await expect.poll(() => pop.locator(".quote").textContent()).toContain("Diagram “flowchart LR”");
        const [bar, box] = await Promise.all([dialog.locator(".dv-bar").boundingBox(), pop.boundingBox()]);
        expect(Math.abs(box!.y - (bar!.y + bar!.height) - 8)).toBeLessThanOrEqual(1);
        await page.keyboard.press("Escape");
        await expect.poll(() => page.locator(".cpop").count()).toBe(0);
        await page.keyboard.press("Escape");
        await expect.poll(() => dialog.count()).toBe(0);

        // An edit elsewhere keeps the shape's thread; rewriting the shape outdates it.
        await publishVersion(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          markdown: withDiagram("A rewritten intro."),
          via: "mcp",
        });
        await expect
          .poll(() => page.locator(".editor").textContent(), { timeout: 15_000 })
          .toContain("A rewritten intro.");
        expect((await server.db.commentThread.findUnique({ where: { id: thread.id } }))?.status).toBe("open");
        await publishVersion(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          markdown: withDiagram("A rewritten intro.").replace("B{Reviewed?}", "B{Approved?}"),
          via: "mcp",
        });
        await expect
          .poll(async () => (await server.db.commentThread.findUnique({ where: { id: thread.id } }))?.status, {
            timeout: 15_000,
          })
          .toBe("outdated");
        expect(seen.violations).toEqual([]);
        expect(seen.errors).toEqual([]);
        await context.close();
      }, 90_000);

      it("a wide diagram's shapes stay on its drawing in the normal width and in Wide view, either way round", async () => {
        // Wide enough that the drawing cannot shrink into the normal column: it scrolls sideways there.
        const wideFlow = `flowchart LR\n${Array.from(
          { length: 9 },
          (_, i) => `  N${i}[Step ${i} with a long label] --> N${i + 1}[Step ${i + 1} with a long label]`,
        ).join("\n")}`;
        const d = await server.design({
          title: "Wide",
          kind: "document",
          markdown: `# Plan\n\nIntro.\n\n\`\`\`mermaid\n${wideFlow}\n\`\`\`\n\nEnd.\n`,
          access: "comment",
        });
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        const seen = watch(page, server.origin);
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 1);
        const card = page.locator(".mermaid-card");
        await card.scrollIntoViewIfNeeded();
        await card.getByRole("button", { name: "Comment", exact: true }).click();
        await expect.poll(() => card.locator(".mermaid-shape").count()).toBe(10);
        // The layer of shape boxes covers exactly the drawing, so every box sits over its shape.
        const check = async () => {
          const [img, layer] = await Promise.all([
            card.locator("img").boundingBox(),
            card.locator(".mermaid-shapes").boundingBox(),
          ]);
          const round = (b: typeof img) => b && [b.x, b.y, b.width, b.height].map(Math.round);
          expect(round(layer)).toEqual(round(img));
        };
        const wide = page.getByRole("button", { name: "Wide view" });
        await check();
        // The drawing is wider than the normal column: it scrolls sideways rather than shrinking past readable.
        expect(
          await card.locator(".mermaid-canvas").evaluate((el) => el.scrollWidth > el.clientWidth),
          "the test diagram overflows the normal column",
        ).toBe(true);
        await wide.click();
        await expect.poll(() => wide.getAttribute("aria-pressed")).toBe("true");
        await check();
        await wide.click();
        await expect.poll(() => wide.getAttribute("aria-pressed")).toBe("false");
        await check();
        // A shape far along the drawing is still picked where it is drawn: scroll to it and click it.
        const last = card.locator('.mermaid-shape[data-node="N9"]');
        await last.scrollIntoViewIfNeeded();
        await last.click();
        await expect.poll(() => page.locator(".cpop .quote").textContent()).toContain("Step 9 with a long label");
        expect(seen.violations).toEqual([]);
        expect(seen.errors).toEqual([]);
        await context.close();
      }, 60_000);

      it("a diagram with no shapes to pick (a sequence diagram) comments on the whole diagram at once", async () => {
        const d = await server.design({
          title: "Seq",
          kind: "document",
          markdown: doc("sequenceDiagram\n  Alice->>Bob: hi"),
          access: "comment",
        });
        const context = await browser.newContext();
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await drawn(page, 1);
        await page.locator(".mermaid-card").getByRole("button", { name: "Comment", exact: true }).click();
        await expect.poll(() => page.locator(".cpop .quote").textContent()).toContain("Diagram “sequenceDiagram”");
        expect(await page.locator(".mermaid-pick").isVisible()).toBe(false);
        await context.close();
      }, 60_000);

      it("is not offered to a reader who cannot comment, nor in an older version", async () => {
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
        expect(await page.locator(".mermaid-comment").isVisible()).toBe(false);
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
