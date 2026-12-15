/**
 * "Parts of this feature" on the document and design pages in headless Chromium, against the real server and bundle
 * (run `npm run build:web` first): a project's stages with their documents nested, a loose set's documents, the side
 * panel's tab kept when moving between documents, the phone's sheet, and no sideways scroll at 390px. Skipped without
 * DATABASE_URL or a Playwright Chromium.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { submitForReview } from "../core/documents/review.js";
import { createDocument } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type BrowserCookie, type TestWebServer } from "./test-server.test-support.js";

const coffee = (p: string) =>
  readFileSync(new URL(`../core/documents/boards/fixtures/coffee/${p}`, import.meta.url), "utf8");
const files = (): Record<string, string> => ({
  "manifest.json": coffee("manifest.json"),
  ...Object.fromEntries(
    ["home", "menu", "about", "visit"].map((id) => [`boards/${id}.html`, coffee(`boards/${id}.html`)]),
  ),
});

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "Parts of this feature (browser)",
  () => {
    let server: TestWebServer;
    let browser: Browser;
    const contexts: BrowserContext[] = [];
    beforeAll(async () => {
      server = await startTestWebServer({ assetsRoot: "dist/web-assets" });
      browser = await chromium.launch();
    }, 60_000);
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });

    const open = async (
      cookie: BrowserCookie,
      path: string,
      viewport?: { width: number; height: number },
    ): Promise<Page> => {
      const context = await browser.newContext(viewport ? { viewport } : {});
      contexts.push(context);
      await context.addCookies([cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}${path}`);
      await expect.poll(() => page.locator(".review-banner .rb-text").textContent(), { timeout: 20_000 }).toMatch(/\w/);
      return page;
    };
    /** How wide the page's content is (no sideways scroll when it fits the viewport). */
    const scrollWidth = (p: Page) => p.locator("html").evaluate((el) => el.scrollWidth);
    /** Whether the focused element is inside `selector`. */
    const focusIn = (p: Page, selector: string) =>
      p.locator("html").evaluate((el, sel) => el.ownerDocument.activeElement?.closest(sel) != null, selector);
    /** The side panel's selected tab, by its words ("Comments 0" reads as "Comments"). */
    const selectedTab = (p: Page) =>
      p
        .locator('[role="tab"][aria-selected="true"]')
        .first()
        .textContent()
        .then((t) => (t ?? "").replace(/\s*\d+$/, "").trim());
    const parts = (p: Page) => p.getByRole("navigation", { name: "Parts of this feature" });
    const stageLabels = (p: Page) => parts(p).locator(".parts-stage-label").allTextContents();

    /**
     * A project, as a router hands work on: Brief (approved, moved on) → Directions (options: two approved, one
     * rejected; nobody chose yet) → Build (not run, from the router's stage list), on a Jira issue. `kind` is the
     * first option's kind (the page opened).
     */
    async function project(kind: "document" | "design") {
      const d = await server.design({
        title: "Option A",
        access: "owner",
        ...(kind === "document" ? { kind: "document" as const, markdown: "# A\n\nx\n" } : { files: files() }),
      });
      const ownerId = d.principalIds.owner;
      const make = async (title: string) =>
        (await createDocument(server.db, TEST_CIPHER, { ownerId, title, markdown: `# ${title}\n\ny\n` })).id;
      const brief = await make("The brief");
      const b = await make("Option B");
      const c = await make("Option C");
      const tag = randomUUID().slice(0, 8);
      const router = await server.db.agent.create({
        data: {
          name: `parts-router-${tag}`,
          systemPrompt: "r",
          model: "m",
          budgetUsd: 1,
          ownerId,
          router: true,
          stages: [
            { label: "Brief", shape: "single", optional: false },
            { label: "Directions", shape: "options", optional: false },
            { label: "Build", shape: "single", optional: true },
            { label: "Release", shape: "single", optional: false },
          ],
        },
      });
      const item = await server.db.workItem.create({
        data: { provider: "jira", key: `PARTS-${tag}`, scopeKey: `PARTS${tag}`, title: "Issue title" },
      });
      const briefSet = await server.db.documentSet.create({ data: { ownerId, name: "Brief set" } });
      const dirSet = await server.db.documentSet.create({ data: { ownerId, name: "Directions set" } });
      await server.db.document.update({ where: { id: brief }, data: { setId: briefSet.id, reviewState: "approved" } });
      for (const [id, option, reviewState] of [
        [d.documentId, "a", "approved"],
        [b, "b", "approved"],
        [c, "c", "rejected"],
      ] as const) {
        await server.db.document.update({ where: { id }, data: { setId: dirSet.id, option, reviewState } });
      }
      const p = await server.db.project.create({
        data: { ownerId, routerAgentId: router.id, triggerKind: "request", workItemId: item.id },
      });
      const second = await server.db.stage.create({
        data: { projectId: p.id, position: 1, label: "Directions", shape: "options", setId: dirSet.id },
      });
      await server.db.stage.create({
        data: {
          projectId: p.id,
          position: 0,
          label: "Brief",
          shape: "single",
          setId: briefSet.id,
          currentDocumentId: brief,
          outcome: "moved_on",
          nextStageId: second.id,
        },
      });
      const cleanup = async () => {
        await server.db.project.deleteMany({ where: { id: p.id } });
        await server.db.document.deleteMany({ where: { id: { in: [d.documentId, brief, b, c] } } });
        await server.db.documentSet.deleteMany({ where: { id: { in: [briefSet.id, dirSet.id] } } });
        await server.db.workItem.deleteMany({ where: { id: item.id } });
        await server.db.agent.deleteMany({ where: { id: router.id } });
      };
      return { d, brief, b, c, key: item.key, cleanup };
    }

    afterAll(async () => {
      for (const c of contexts) await c.close().catch(() => undefined);
    });

    it("lists the project's stages with their documents: the current stage open, removed last, Pick an option…, Inputs at the bottom", async () => {
      const w = await project("document");
      try {
        const p = await open(w.d.ownerCookie, `/d/${w.d.documentId}`);
        await expect.poll(() => stageLabels(p), { timeout: 20_000 }).toEqual(["Brief", "Directions", "Release"]);
        const nav = parts(p);
        expect(await nav.locator(".parts-name").textContent()).toBe("Issue title");
        expect(await nav.locator(".parts-summary").textContent()).toBe("Open · stage 2 of 3");
        expect(await nav.locator(".parts-mark").allTextContents()).toEqual(["✓", "●", "○"]);
        // Each stage's states/words.ts label (this fixture's options have no overview, so the count is not checked).
        expect((await nav.locator(".parts-stage-state").allTextContents()).map((t) => t.split(" · ")[0])).toEqual([
          "Moved on",
          "Choosing",
          "Not run",
        ]);
        // Directions (this page's stage) is open; Brief is folded until opened.
        const brief = nav.locator(".parts-stage").nth(0);
        const dirs = nav.locator(".parts-stage").nth(1);
        expect(await brief.locator("button.parts-stage-toggle").getAttribute("aria-expanded")).toBe("false");
        expect(await brief.locator(".parts-docs").isHidden()).toBe(true);
        expect(await dirs.locator("button.parts-stage-toggle").getAttribute("aria-expanded")).toBe("true");
        await brief.locator("button.parts-stage-toggle").click();
        await expect.poll(() => brief.locator(".plan-title").allTextContents()).toEqual(["The brief"]);
        expect(await brief.locator(".parts-docs").isVisible()).toBe(true);
        // Options by label; the rejected one struck through and last; this page current.
        expect(await dirs.locator(".plan-title").allTextContents()).toEqual(["a", "b", "c"]);
        expect(await dirs.locator(".parts-doc").last().getAttribute("class")).toContain("removed");
        // Polled: a live refresh can replace the list between finding the row and reading its style, and a detached
        // element has no computed style.
        await expect
          .poll(() =>
            dirs
              .locator(".parts-doc.removed .plan-title")
              .evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).textDecorationLine),
          )
          .toBe("line-through");
        expect(await dirs.locator('[aria-current="page"] .plan-title').textContent()).toBe("a");
        expect(await dirs.locator(".plan-kind").first().getAttribute("aria-label")).toBe("Document");
        // Choosing: Pick an option… opens the choose step.
        const pick = dirs.getByRole("link", { name: "Pick an option…" });
        expect(await pick.getAttribute("href")).toMatch(/^\/d\/[^?]+\?step=choose$/);
        // The issue, uncounted, at the bottom.
        const inputs = nav.locator(".parts-inputs");
        expect(await inputs.locator(".parts-inputs-label").textContent()).toBe("Inputs · not counted");
        expect(await inputs.locator(".plan-title").textContent()).toBe(`${w.key} · Jira`);
        expect(await nav.evaluate((el) => el.lastElementChild?.classList.contains("parts-inputs"))).toBe(true);
        // Light and dark: the list's text keeps to the theme tokens.
        for (const theme of ["light", "dark"]) {
          await p.locator("html").evaluate((el, t) => el.setAttribute("data-theme", t), theme);
          const colors = await nav.evaluate((el) => {
            const doc = el.ownerDocument;
            const view = doc.defaultView!;
            const css = view.getComputedStyle(doc.documentElement);
            // A token's value as the browser computes a colour, to compare with the list's own.
            const rgb = (v: string) => {
              const probe = doc.createElement("span");
              probe.style.color = v;
              doc.body.append(probe);
              const c = view.getComputedStyle(probe).color;
              probe.remove();
              return c;
            };
            return {
              text: view.getComputedStyle(el).color,
              tx: rgb(css.getPropertyValue("--tx")),
              bg: view.getComputedStyle(el).backgroundColor,
              side: rgb(css.getPropertyValue("--side")),
            };
          });
          expect(colors.text).toBe(colors.tx);
          expect(colors.bg).toBe(colors.side);
        }
      } finally {
        await w.cleanup();
      }
    }, 90_000);

    it("keeps the side panel's tab when moving to another document of the list", async () => {
      const w = await project("document");
      try {
        const p = await open(w.d.ownerCookie, `/d/${w.d.documentId}`);
        await expect.poll(() => stageLabels(p), { timeout: 20_000 }).toContain("Directions");
        await p.getByRole("tab", { name: "History" }).click();
        const next = parts(p).locator(`a.plan-chip[href^="/d/${w.b}"]`);
        await expect.poll(() => next.getAttribute("href")).toBe(`/d/${w.b}?tab=history`);
        await next.click();
        await p.waitForURL(new RegExp(`/d/${w.b}$`));
        await expect
          .poll(() => p.getByRole("tab", { name: "History" }).getAttribute("aria-selected"), { timeout: 20_000 })
          .toBe("true");
        // And on to another with Review open.
        await p.getByRole("tab", { name: "Review" }).click();
        await parts(p).locator(`a.plan-chip[href^="/d/${w.d.documentId}"]`).click();
        await p.waitForURL(new RegExp(`/d/${w.d.documentId}$`));
        await expect
          .poll(() => p.getByRole("tab", { name: "Review" }).getAttribute("aria-selected"), { timeout: 20_000 })
          .toBe("true");
      } finally {
        await w.cleanup();
      }
    }, 90_000);

    for (const kind of ["document", "design"] as const) {
      it(`Open to review lands on Review on a ${kind}: ?tab=review, or a verdict owed; others keep the usual tab`, async () => {
        const d = await server.design({
          title: `Landing ${kind}`,
          access: "comment",
          ...(kind === "document" ? { kind: "document" as const, markdown: "# L\n\nx\n" } : { files: files() }),
        });
        try {
          const owner = { kind: "principal" as const, principalId: d.principalIds.owner };
          await submitForReview(server.db, TEST_CIPHER, {
            documentId: d.documentId,
            viewer: owner,
            reviewers: [d.principalIds.first],
          });
          const usual = kind === "document" ? "Comments" : "Style";
          // The reviewer owes a verdict: the bare address opens on Review, the verdict card in view.
          const reviewer = await open(d.cookie, `/d/${d.documentId}`);
          await expect.poll(() => selectedTab(reviewer), { timeout: 20_000 }).toBe("Review");
          const approve = reviewer.locator(".rv-card").getByRole("button", { name: "Approve v1", exact: true });
          expect(await approve.isVisible()).toBe(true);
          // The owner owes nothing: the usual tab; with ?tab=review, Review (and the parameter leaves the address).
          const plain = await open(d.ownerCookie, `/d/${d.documentId}`);
          await expect.poll(() => selectedTab(plain), { timeout: 20_000 }).toBe(usual);
          const asked = await open(d.ownerCookie, `/d/${d.documentId}?tab=review`);
          await expect.poll(() => selectedTab(asked), { timeout: 20_000 }).toBe("Review");
          expect(await asked.locator(".rv-card").isVisible()).toBe(true);
          expect(new URL(asked.url()).search).toBe("");
          // Any tab the page has, by name.
          const history = await open(d.cookie, `/d/${d.documentId}?tab=history`);
          await expect.poll(() => selectedTab(history), { timeout: 20_000 }).toBe("History");
        } finally {
          await server.db.document.deleteMany({ where: { id: d.documentId } });
        }
      }, 90_000);
    }

    it("the design viewer's list keeps the open tab when moving to another document", async () => {
      const w = await project("design");
      try {
        const p = await open(w.d.ownerCookie, `/d/${w.d.documentId}`);
        await expect.poll(() => stageLabels(p), { timeout: 20_000 }).toContain("Directions");
        await p.getByRole("tab", { name: "History" }).click();
        const next = parts(p).locator(`a.plan-chip[href^="/d/${w.b}"]`);
        await expect.poll(() => next.getAttribute("href")).toBe(`/d/${w.b}?tab=history`);
        await next.click();
        await p.waitForURL(new RegExp(`/d/${w.b}$`));
        await expect.poll(() => selectedTab(p), { timeout: 20_000 }).toBe("History");
      } finally {
        await w.cleanup();
      }
    }, 90_000);

    it("lists a loose set's documents with no stages, the removed one struck through last", async () => {
      const d = await server.design({ title: "Notes one", kind: "document", markdown: "# One\n", access: "owner" });
      const ownerId = d.principalIds.owner;
      const two = (await createDocument(server.db, TEST_CIPHER, { ownerId, title: "Notes two", markdown: "# 2\n" })).id;
      const old = (await createDocument(server.db, TEST_CIPHER, { ownerId, title: "Old draft", markdown: "# O\n" })).id;
      const set = await server.db.documentSet.create({ data: { ownerId, name: "Loose notes" } });
      try {
        for (const id of [d.documentId, two])
          await server.db.document.update({ where: { id }, data: { setId: set.id } });
        await server.db.document.update({ where: { id: old }, data: { setId: set.id, reviewState: "archived" } });
        const p = await open(d.ownerCookie, `/d/${d.documentId}`);
        const nav = p.getByRole("navigation", { name: "Documents in this set" });
        await expect.poll(() => nav.locator(".parts-name").textContent(), { timeout: 20_000 }).toBe("Loose notes");
        expect(await nav.locator(".parts-stage").count()).toBe(0);
        const titles = await nav.locator(".plan-title").allTextContents();
        expect(titles.slice(0, 2).sort()).toEqual(["Notes one", "Notes two"]);
        expect(await nav.locator('[aria-current="page"] .plan-title').textContent()).toBe("Notes one");
      } finally {
        await server.db.document.deleteMany({ where: { id: { in: [d.documentId, two, old] } } });
        await server.db.documentSet.deleteMany({ where: { id: set.id } });
      }
    }, 90_000);

    it("on a phone, the list opens as a sheet from the button above the page; Escape closes it; nothing scrolls sideways", async () => {
      const w = await project("document");
      try {
        const p = await open(w.d.ownerCookie, `/d/${w.d.documentId}`, { width: 390, height: 844 });
        const button = p.locator("button.parts-sheet-open");
        await expect.poll(() => button.isVisible(), { timeout: 20_000 }).toBe(true);
        expect(await button.textContent()).toContain("Parts of this feature");
        expect(await parts(p).isVisible()).toBe(false);
        expect(await scrollWidth(p)).toBeLessThanOrEqual(390);
        await button.click();
        const sheet = p.getByRole("dialog", { name: "Parts of this feature" });
        await expect.poll(() => sheet.isVisible()).toBe(true);
        expect(await sheet.locator(".parts-stage-label").allTextContents()).toEqual(["Brief", "Directions", "Release"]);
        expect(await focusIn(p, "dialog")).toBe(true);
        await p.keyboard.press("Escape");
        await expect.poll(() => p.locator("dialog.parts-sheet").count()).toBe(0);
        expect(await focusIn(p, "button.parts-sheet-open")).toBe(true);
        expect(await scrollWidth(p)).toBeLessThanOrEqual(390);
      } finally {
        await w.cleanup();
      }
    }, 90_000);

    it("shows the same list in the design viewer's left panel, above its boards", async () => {
      const w = await project("design");
      try {
        const p = await open(w.d.ownerCookie, `/d/${w.d.documentId}`);
        await expect.poll(() => stageLabels(p), { timeout: 20_000 }).toEqual(["Brief", "Directions", "Release"]);
        expect(await p.locator(".dside.left").getByRole("navigation", { name: "Parts of this feature" }).count()).toBe(
          1,
        );
        expect(await parts(p).locator('[aria-current="page"] .plan-kind').getAttribute("aria-label")).toBe("Design");
        const above = await parts(p).evaluate((list) => {
          const boards = list.ownerDocument.querySelector('nav[aria-label="Boards"]')!;
          // Node.DOCUMENT_POSITION_FOLLOWING: the boards come after the list.
          return (list.compareDocumentPosition(boards) & 4) !== 0;
        });
        expect(above).toBe(true);
        // A phone: the sheet's button, and no sideways scroll.
        await p.setViewportSize({ width: 390, height: 844 });
        await expect.poll(() => p.locator("button.parts-sheet-open").isVisible()).toBe(true);
        expect(await scrollWidth(p)).toBeLessThanOrEqual(390);
      } finally {
        await w.cleanup();
      }
    }, 90_000);
  },
);
