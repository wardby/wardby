/**
 * Links in a document's text and History's rows, in headless Chromium against the real server and bundle (run
 * `npm run build:web` first). Skipped without DATABASE_URL or a Playwright Chromium.
 *
 * - Every link the page renders in the text opens its destination; a link the page cannot open (a relative path
 *   with no document behind it, a scheme it does not open) is shown as text, never as a link that does nothing.
 * - A History row shows its edit's change when clicked; the thread it answered is a separate, labelled control.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDocument, getDocument, publishVersion } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type TestWebServer } from "./test-server.test-support.js";

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "links in the text and History rows (browser, #721 R8-6)",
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

    const open = async (
      cookie: Parameters<Awaited<ReturnType<Browser["newContext"]>>["addCookies"]>[0][0],
      id: string,
    ) => {
      const context = await browser.newContext();
      await context.addCookies([cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${id}`);
      await expect.poll(() => page.locator(".editor .ProseMirror").count(), { timeout: 20_000 }).toBe(1);
      return page;
    };

    /** A document whose text links to another document (as the round-8 Critique linked its overview) and more. */
    async function linked() {
      const d = await server.design({
        title: "Critique: Directions overview",
        kind: "document",
        markdown: "# C\n",
        access: "comment",
      });
      const overview = (
        await createDocument(server.db, TEST_CIPHER, {
          ownerId: d.principalIds.owner,
          title: "Directions overview",
          markdown: "# O\n",
        })
      ).id;
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        via: "mcp",
        markdown:
          `# C\n\nReviewed: [Directions overview](/d/${overview}) and [the notes](notes.md), ` +
          `[the archive](ftp://files.example.test/a) and [the site](https://example.test/x).\n`,
      });
      return { ...d, overview };
    }

    it("an in-body link the page renders always navigates", async () => {
      const d = await linked();
      // A reader opens a link with a plain click; while editing, a plain click places the cursor (a link to another
      // document still opens), so the editor opens it with Cmd/Ctrl-click (link-open.ts).
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      for (const [cookie, modifiers] of [
        [d.cookie, []],
        [d.ownerCookie, [mod]],
      ] as const) {
        const page = await open(cookie, d.documentId);
        await expect.poll(() => page.locator(".editor a", { hasText: "Directions overview" }).count()).toBe(1);
        // Every link the text shows opens something: this tab for a Wardby page, a new tab for another site.
        const links = await page
          .locator(".editor .ProseMirror a[href]")
          .evaluateAll((as) => as.map((a) => a.textContent ?? ""));
        for (const text of links) {
          const a = page.locator(".editor .ProseMirror a[href]", { hasText: text });
          const before = page.url();
          const popup = page
            .context()
            .waitForEvent("page", { timeout: 3000 })
            .catch(() => null);
          await a.click({ modifiers: [...modifiers] });
          const opened = await Promise.race([
            page.waitForURL((u) => u.toString() !== before, { timeout: 3000 }).then(() => "here" as const),
            popup.then((p) => (p ? ("tab" as const) : null)),
          ]).catch(() => null);
          expect({ text, opened }).toEqual({ text, opened: expect.stringMatching(/^(here|tab)$/) });
          if (opened === "here") {
            expect(page.url()).toBe(`${server.origin}/d/${d.overview}`);
            await page.goBack();
            await expect
              .poll(() => page.locator(".editor .ProseMirror a[href]").count(), { timeout: 20_000 })
              .toBe(links.length);
          }
        }
        expect(links).toContain("Directions overview");
        await page.context().close();
      }
    }, 90_000);

    it("a link the page cannot open is rendered as text, not a link", async () => {
      const d = await linked();
      const page = await open(d.cookie, d.documentId);
      const body = page.locator(".editor .ProseMirror");
      await expect.poll(() => body.locator("a", { hasText: "Directions overview" }).count()).toBe(1);
      for (const text of ["the notes", "the archive"]) {
        expect(await body.locator("a", { hasText: text }).count()).toBe(0);
        expect(await body.getByText(text, { exact: true }).count()).toBe(1);
      }
      expect(await body.locator("a", { hasText: "the site" }).getAttribute("href")).toBe("https://example.test/x");
      await page.context().close();
    }, 60_000);

    it("clicking a History row shows its diff, the thread link is its own control", async () => {
      const d = await server.design({ title: "Brief", kind: "document", markdown: "# B\n\none\n", access: "comment" });
      const doc = await getDocument(server.db, d.documentId);
      const runId = `run-r86-${d.documentId}`;
      await server.db.commentThread.create({
        data: {
          documentId: d.documentId,
          number: 1,
          versionId: doc.version.id,
          anchor: { type: "text", quote: "one", prefix: "", suffix: "" },
          sentRunId: runId,
          comments: { create: { body: "Say more", authorId: d.principalIds.owner } },
        },
      });
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: "# B\n\none and two\n",
        via: "agent",
        runId,
        summary: "Said more",
      });
      const page: Page = await open(d.ownerCookie, d.documentId);
      await page.getByRole("tab", { name: "History" }).click();
      await expect.poll(() => page.locator(".ed-row").count(), { timeout: 20_000 }).toBe(2);

      // The thread is its own control, named as one, outside the control that shows the change.
      const thread = page.getByRole("button", { name: "Open thread #1" });
      expect(await thread.count()).toBe(1);
      expect(await thread.textContent()).toBe("Open thread #1");
      const show = page.getByRole("button", { name: /^v2 · / });
      expect(await show.count()).toBe(1);
      expect(await thread.evaluate((b) => b.parentElement?.closest('button, [role="button"]') === null)).toBe(true);

      // Anywhere on the row but the thread control shows the change: the row's text, its time.
      for (const target of [
        page.locator(".ed-row").first().locator(".t"),
        page.locator(".ed-row").first().locator("time"),
      ]) {
        await target.click();
        await expect
          .poll(() => page.locator(".vbar").textContent())
          .toContain("Viewing v2 (latest) — changes since v1");
        expect(await page.locator(".cpop").count()).toBe(0);
        await page.locator(".vbar").getByRole("button", { name: "Done" }).click();
        await expect.poll(() => page.locator(".version-view").count()).toBe(0);
      }

      // The thread control opens the thread, not the change.
      await thread.click();
      await expect.poll(() => page.locator('.cpop[role="dialog"]').count()).toBe(1);
      expect(await page.locator(".version-view").count()).toBe(0);
      await page.context().close();
    }, 60_000);
  },
);
