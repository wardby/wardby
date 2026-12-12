/**
 * YAML frontmatter on the document page in a real browser against the real server and the real bundle (run
 * `npm run build:web` first): one line of properties above the document, the YAML opened and edited as typed and
 * saved exactly, a reader who sees it read-only, and nothing the page's CSP refuses. Skipped without DATABASE_URL
 * or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reviewDocument, setReadOnly, submitForReview } from "../core/documents/review.js";
import { startTestWebServer, TEST_CIPHER, type TestDesign, type TestWebServer } from "./test-server.test-support.js";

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
    await page.locator(".ro-slot").getByRole("switch", { name: "Read only" }).click();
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

  describe("read only, every way in", () => {
    const md = "---\ntitle: Locked\nstatus: draft\n---\n\n# Locked\n\nBody.\n";
    const yaml = "title: Locked\nstatus: draft";
    const readOnlyNow = (page: Page) =>
      page.locator(".fm-yaml").evaluate((b) => (b as unknown as { readOnly: boolean }).readOnly);
    const latestNumber = async (documentId: string) =>
      (await server.db.documentVersion.findFirst({ where: { documentId }, orderBy: { number: "desc" } }))?.number;

    /** The box takes no typing, Remove is gone, Copy is there and copies the whole block. */
    async function expectLockedBox(page: Page) {
      const box = page.locator(".fm-yaml");
      await expect.poll(() => readOnlyNow(page)).toBe(true);
      expect(await page.locator(".fm-remove").isVisible()).toBe(false);
      await box.click();
      await page.keyboard.type("x: 1");
      await page.keyboard.press("Backspace");
      expect(await box.inputValue()).toBe(yaml);
      expect(await page.locator(".fm-copy").isVisible()).toBe(true);
      await page.locator(".fm-copy").click();
      await expect.poll(() => page.locator(".fm-copy").textContent()).toBe("Copied");
      expect(await page.evaluate<string>("navigator.clipboard.readText()")).toBe(`---\n${yaml}\n---\n`);
      // Done on the locked box closes it; the frontmatter stays.
      await page.locator(".fm-done").click();
      expect(await page.locator(".fm-line").isVisible()).toBe(true);
    }

    async function openPage(cookie: TestDesign["cookie"], documentId: string): Promise<Page> {
      const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
      await context.addCookies([cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${documentId}`);
      await expect.poll(() => page.locator(".fm-line").count(), { timeout: 30_000 }).toBe(1);
      return page;
    }

    it("opened after read only is on: the box is read-only, Remove hidden, Copy works", async () => {
      const d = await server.design({ title: "Locked", kind: "document", markdown: md, access: "write" });
      await server.db.document.update({ where: { id: d.documentId }, data: { readOnly: true } });
      const page = await openPage(d.cookie, d.documentId);
      await expect.poll(() => page.locator(".save").textContent()).toBe("Read only");
      await page.locator(".fm-line").click();
      await expectLockedBox(page);
      await page.waitForTimeout(1500);
      expect(await latestNumber(d.documentId)).toBe(1);
      await page.context().close();
    }, 60_000);

    it("switched on by someone else while the box is open with the cursor in it", async () => {
      const d = await server.design({ title: "Locked", kind: "document", markdown: md, access: "write" });
      const page = await openPage(d.cookie, d.documentId);
      await expect.poll(() => page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
      await page.locator(".fm-line").click();
      const box = page.locator(".fm-yaml");
      expect(await readOnlyNow(page)).toBe(false);
      expect(await page.locator(".fm-remove").isVisible()).toBe(true);
      await box.press("ControlOrMeta+End");
      await setReadOnly(server.db, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.owner },
        readOnly: true,
      });
      await expect.poll(() => page.locator(".save").textContent()).toBe("Read only");
      // The box still has the cursor: it turns read-only and Remove goes without the box being focused again.
      expect(await box.evaluate((b) => b === b.ownerDocument.activeElement)).toBe(true);
      await expect.poll(() => readOnlyNow(page)).toBe(true);
      expect(await page.locator(".fm-remove").isVisible()).toBe(false);
      await page.keyboard.type("x: 1");
      expect(await box.inputValue()).toBe(yaml);
      await expectLockedBox(page);
      // Switched off again: the box takes edits and Remove is back.
      await setReadOnly(server.db, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.owner },
        readOnly: false,
      });
      await expect.poll(() => page.locator(".save").textContent()).toBe("Saved");
      await page.locator(".fm-line").click();
      await expect.poll(() => readOnlyNow(page)).toBe(false);
      expect(await page.locator(".fm-remove").isVisible()).toBe(true);
      expect(await latestNumber(d.documentId)).toBe(1);
      await page.context().close();
    }, 60_000);

    it("approved while the box is open, and opened while approved", async () => {
      const d = await server.design({ title: "Locked", kind: "document", markdown: md, access: "write" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.owner },
        reviewers: [d.principalIds.second],
      });
      const page = await openPage(d.cookie, d.documentId);
      await expect.poll(() => page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
      await page.locator(".fm-line").click();
      await page.locator(".fm-yaml").press("ControlOrMeta+End");
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      await expect.poll(() => page.locator(".save").textContent()).toBe("Read only: approved");
      await expect.poll(() => readOnlyNow(page)).toBe(true);
      expect(await page.locator(".fm-remove").isVisible()).toBe(false);
      await page.keyboard.type("x: 1");
      expect(await page.locator(".fm-yaml").inputValue()).toBe(yaml);
      await expectLockedBox(page);
      const later = await openPage(d.cookie, d.documentId);
      await expect.poll(() => later.locator(".save").textContent()).toBe("Read only: approved");
      await later.locator(".fm-line").click();
      await expectLockedBox(later);
      expect(await latestNumber(d.documentId)).toBe(1);
      await page.context().close();
      await later.context().close();
    }, 60_000);

    it("the --- shortcut and pasted frontmatter make nothing while read only", async () => {
      const d = await server.design({
        title: "Plain",
        kind: "document",
        markdown: "&nbsp;\n\n# Plain\n\nBody.\n",
        access: "write",
      });
      await server.db.document.update({ where: { id: d.documentId }, data: { readOnly: true } });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => page.locator(".save").textContent(), { timeout: 30_000 }).toBe("Read only");
      expect(await page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("false");
      // Typed: the first line takes no keys.
      await page.locator(".editor .ProseMirror p").first().click();
      await page.keyboard.type("---\ntitle: x\n---\n");
      // Pasted onto the empty first line (as the paste test above does when editable).
      await page.evaluate(`(() => {
        const ed = document.querySelector(".editor .ProseMirror").editor;
        ed.commands.setTextSelection(1);
        const dt = new DataTransfer();
        dt.setData("text/plain", "---\\ntitle: Plan\\n---\\n\\nHello");
        ed.view.dom.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      })()`);
      // No toolbar, so no frontmatter button either.
      expect(await page.locator(".toolbar").isVisible()).toBe(false);
      expect(await page.locator(".fm").count()).toBe(0);
      expect(await page.locator(".editor .ProseMirror hr").count()).toBe(0);
      await page.waitForTimeout(1500);
      expect(await latestNumber(d.documentId)).toBe(1);
      await context.close();
    }, 60_000);
  });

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
