/**
 * YAML frontmatter on the document page in a real browser against the real server and the real bundle (run
 * `npm run build:web` first): one line of properties above the document, the YAML opened and edited as typed and
 * saved exactly, a reader who sees it read-only, and nothing the page's CSP refuses. Skipped without DATABASE_URL
 * or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startTestWebServer, type TestWebServer } from "./test-server.test-support.js";

const DOC = "---\ntitle: Budget plan\nstatus: draft\ntags: [budget, q3]\n---\n\n# Budget plan\n\nBody text.\n";

function watchCsp(page: Page) {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content Security Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  return violations;
}

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))("frontmatter (browser)", () => {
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

  it("shows one line, opens the YAML, and saves an edit exactly as typed", async () => {
    const d = await server.design({ title: "Budget plan", kind: "document", markdown: DOC, access: "write" });
    const context = await browser.newContext();
    await context.addCookies([d.cookie]);
    const page = await context.newPage();
    const violations = watchCsp(page);
    await page.goto(`${server.origin}/d/${d.documentId}`);
    const line = page.locator(".fm-line");
    await expect
      .poll(() => line.innerText().then((t) => t.replace(/\s+/g, " ").trim()), { timeout: 30_000 })
      .toBe("status: draft · tags: budget q3");
    // Not locked comment-only: the editor keeps the document as written.
    await expect.poll(() => page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
    await line.click();
    const box = page.locator(".fm-yaml");
    expect(await box.inputValue()).toBe("title: Budget plan\nstatus: draft\ntags: [budget, q3]");
    await box.press("ControlOrMeta+End");
    await page.keyboard.type("\npriority: high");
    await page.locator(".fm-done").click();
    await expect
      .poll(() => line.innerText().then((t) => t.replace(/\s+/g, " ").trim()))
      .toBe("status: draft · tags: budget q3 · priority: high");
    const want =
      "---\ntitle: Budget plan\nstatus: draft\ntags: [budget, q3]\npriority: high\n---\n\n# Budget plan\n\nBody text.";
    await expect
      .poll(
        async () =>
          (
            await server.db.documentVersion.findFirst({
              where: { documentId: d.documentId },
              orderBy: { number: "desc" },
            })
          )?.markdown?.trim(),
        { timeout: 15_000 },
      )
      .toBe(want);
    expect(violations).toEqual([]);
    await context.close();
  }, 60_000);

  it("pasted onto an empty first line, Markdown with frontmatter makes it; pasted lower down it stays text", async () => {
    const d = await server.design({
      title: "Paste",
      kind: "document",
      markdown: "&nbsp;\n\n# Paste\n\nBody.\n",
      access: "write",
    });
    const context = await browser.newContext();
    await context.addCookies([d.cookie]);
    const page = await context.newPage();
    await page.goto(`${server.origin}/d/${d.documentId}`);
    const pm = page.locator(".editor .ProseMirror");
    await expect.poll(() => pm.getAttribute("contenteditable"), { timeout: 30_000 }).toBe("true");
    const paste = (where: "start" | "end") =>
      page.evaluate(`(() => {
        const ed = document.querySelector(".editor .ProseMirror").editor;
        ed.commands.focus("${where}");
        const dt = new DataTransfer();
        dt.setData("text/plain", "---\\ntitle: Plan\\nstatus: draft\\n---\\n\\nHello");
        ed.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      })()`);
    await paste("start");
    await expect
      .poll(() =>
        page
          .locator(".fm-line")
          .innerText()
          .then((t) => t.replace(/\s+/g, " ").trim()),
      )
      .toBe("title: Plan · status: draft");
    await paste("end");
    expect(await page.locator(".fm").count()).toBe(1);
    await expect
      .poll(
        async () =>
          (
            await server.db.documentVersion.findFirst({
              where: { documentId: d.documentId },
              orderBy: { number: "desc" },
            })
          )?.markdown?.trim(),
        { timeout: 15_000 },
      )
      .toMatch(/^---\ntitle: Plan\nstatus: draft\n---\n\nHello\n\n# Paste\n\nBody\.---\n\ntitle: Plan/);
    await context.close();
  }, 60_000);

  it("read only switched on with the YAML open: the box, Remove, the --- button and task boxes take no edits", async () => {
    const md = "---\ntitle: Locked\nstatus: draft\n---\n\n# Locked\n\n- [ ] Ship it\n";
    const d = await server.design({ title: "Locked", kind: "document", markdown: md, access: "owner" });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies([d.cookie]);
    const page = await context.newPage();
    await page.goto(`${server.origin}/d/${d.documentId}`);
    const line = page.locator(".fm-line");
    await expect.poll(() => line.count(), { timeout: 30_000 }).toBe(1);
    await line.click();
    const box = page.locator(".fm-yaml");
    expect(await box.evaluate((b) => (b as unknown as { readOnly: boolean }).readOnly)).toBe(false);
    await page.locator(".review-banner").getByRole("switch", { name: "Read only" }).click();
    await expect.poll(() => page.locator(".save").textContent()).toBe("Read only");
    // The box was open when the lock came: it now takes nothing, and Remove is gone.
    await box.focus();
    await page.keyboard.type("x: 1");
    expect(await box.inputValue()).toBe("title: Locked\nstatus: draft");
    expect(await box.evaluate((b) => (b as unknown as { readOnly: boolean }).readOnly)).toBe(true);
    expect(await page.locator(".fm-remove").isVisible()).toBe(false);
    // The toolbar (with its --- button) is hidden; a task box does not tick.
    expect(await page.locator(".toolbar").isVisible()).toBe(false);
    const task = page.getByRole("checkbox", { name: "Task: Ship it", exact: true });
    await task.click({ force: true });
    expect(await task.isChecked()).toBe(false);
    await page.waitForTimeout(1500);
    const latest = await server.db.documentVersion.findFirst({
      where: { documentId: d.documentId },
      orderBy: { number: "desc" },
    });
    expect(latest?.number).toBe(1);
    await context.close();
  }, 60_000);

  it("shows a reader on a view link the line and the YAML, read-only", async () => {
    const d = await server.design({ title: "Shared", kind: "document", markdown: DOC, access: "write", share: "view" });
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${server.origin}${d.sharePath}`);
    const line = page.locator(".fm-line");
    await expect
      .poll(() => line.innerText().then((t) => t.replace(/\s+/g, " ").trim()), { timeout: 30_000 })
      .toBe("status: draft · tags: budget q3");
    await line.click();
    expect(await page.locator(".fm-yaml").getAttribute("readonly")).not.toBeNull();
    await context.close();
  }, 60_000);
});
