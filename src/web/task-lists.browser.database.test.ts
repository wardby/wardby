/**
 * Task lists (- [ ] / - [x]) on the document page in a real browser against the real server and the real bundle
 * (run `npm run build:web` first): the document opens editable, ticking a box saves "- [x]" in the next version,
 * a reader's click changes nothing, and in live editing a tick reaches the other person. Skipped without
 * DATABASE_URL or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestWebServer, type BrowserCookie, type TestWebServer } from "./test-server.test-support.js";

const MARKDOWN = "# Launch\n\n- [ ] Write the brief\n- [x] Book the room\n  - [ ] Order coffee\n\nAfter the list.\n";

/** Each task item's text and whether its box is ticked, in document order. */
const boxes = (page: Page): Promise<[string, boolean][]> =>
  page.evaluate(`[...document.querySelectorAll('.editor .ProseMirror ul[data-type="taskList"] > li')].map((li) => [
    li.querySelector(":scope > div > p")?.textContent ?? "",
    li.querySelector(":scope > label input").checked,
  ])`);

/** A task item's checkbox, by its accessible name: the item's own line (not its nested items'). */
const box = (page: Page, text: string) => page.getByRole("checkbox", { name: `Task: ${text}`, exact: true });

const latestMarkdown = async (server: TestWebServer, documentId: string): Promise<string | null> =>
  (await server.db.documentVersion.findFirst({ where: { documentId }, orderBy: { number: "desc" } }))?.markdown ?? null;

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))("task lists (browser)", () => {
  let server: TestWebServer;
  let live: TestWebServer;
  let browser: Browser;
  const contexts: BrowserContext[] = [];
  beforeAll(async () => {
    server = await startTestWebServer({ assetsRoot: "dist/web-assets" });
    live = await startTestWebServer({ assetsRoot: "dist/web-assets", live: true });
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    for (const c of contexts) await c.close().catch(() => undefined);
    await browser?.close();
    await server?.close();
    await live?.close();
  });

  async function open(on: TestWebServer, cookie: BrowserCookie, documentId: string): Promise<Page> {
    const context = await browser.newContext();
    contexts.push(context);
    await context.addCookies([cookie]);
    const page = await context.newPage();
    await page.goto(`${on.origin}/d/${documentId}`);
    await expect.poll(async () => (await boxes(page)).length, { timeout: 30_000 }).toBe(3);
    return page;
  }

  it("opens a document with a task list editable, and ticking a box saves it in the Markdown", async () => {
    const d = await server.design({ title: "Launch", kind: "document", markdown: MARKDOWN, access: "write" });
    const page = await open(server, d.cookie, d.documentId);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    expect(await boxes(page)).toEqual([
      ["Write the brief", false],
      ["Book the room", true],
      ["Order coffee", false],
    ]);
    await expect.poll(() => page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
    expect(await page.locator(".banner", { hasText: "can't keep" }).isVisible()).toBe(false);

    await box(page, "Write the brief").click();
    await box(page, "Order coffee").click();
    await box(page, "Book the room").click();
    expect(await boxes(page)).toEqual([
      ["Write the brief", true],
      ["Book the room", false],
      ["Order coffee", true],
    ]);
    await expect
      .poll(() => latestMarkdown(server, d.documentId), { timeout: 15_000 })
      .toBe("# Launch\n\n- [x] Write the brief\n- [ ] Book the room\n  - [x] Order coffee\n\nAfter the list.");

    // The toolbar's checklist button turns a paragraph into a task item.
    await page.locator(".editor .ProseMirror p", { hasText: "After the list." }).click();
    await page.locator(".toolbar button[aria-label^='Checklist']").click();
    await expect.poll(async () => (await boxes(page)).length).toBe(4);
    await expect
      .poll(() => latestMarkdown(server, d.documentId), { timeout: 15_000 })
      .toContain("- [ ] After the list.");
    expect(errors).toEqual([]);
  }, 60_000);

  it("a reader sees the boxes but cannot tick them", async () => {
    const d = await server.design({ title: "Launch", kind: "document", markdown: MARKDOWN, access: "comment" });
    const page = await open(server, d.cookie, d.documentId);
    expect(await page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("false");
    await box(page, "Write the brief").click({ force: true });
    await box(page, "Write the brief").dispatchEvent("click");
    expect((await boxes(page))[0]).toEqual(["Write the brief", false]);
    expect(await server.db.documentVersion.count({ where: { documentId: d.documentId } })).toBe(1);
  }, 60_000);

  it("in live editing, a tick reaches the other person", async () => {
    const d = await live.design({ title: "Launch", kind: "document", markdown: MARKDOWN, access: "write" });
    const a = await open(live, d.cookie, d.documentId);
    const b = await open(live, d.secondCookie, d.documentId);
    await expect.poll(() => a.locator(".save").innerText(), { timeout: 15_000 }).toContain("Live");
    await expect.poll(() => b.locator(".save").innerText(), { timeout: 15_000 }).toContain("Live");
    await box(a, "Write the brief").click();
    await expect.poll(async () => (await boxes(b))[0], { timeout: 10_000 }).toEqual(["Write the brief", true]);
  }, 60_000);
});
