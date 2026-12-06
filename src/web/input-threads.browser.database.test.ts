/**
 * Comments on a document's inputs in headless Chromium (#721, option C), against the real server and bundle (run
 * `npm run build` first): a Critique-like page whose input carries an open comment lists it under "Comments on inputs",
 * live, with Send to the document's agent; after the send the entry leaves the section and the page's own list
 * shows the new thread sent. The executor is a fake. Skipped without DATABASE_URL or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createThread } from "../core/documents/comments.js";
import { sendWithInputThreads } from "../core/documents/input-threads.js";
import { reviewDocument, submitForReview } from "../core/documents/review.js";
import { createDocument } from "../core/documents/service.js";
import type { Executor } from "../providers/executor/types.js";
import { startTestWebServer, TEST_CIPHER, type TestWebServer } from "./test-server.test-support.js";

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "comments on a document's inputs (browser)",
  () => {
    let server: TestWebServer;
    let browser: Browser;
    const agents: string[] = [];
    const executor: Executor = { start: async () => {}, stop: async () => {} };
    beforeAll(async () => {
      server = await startTestWebServer({
        assetsRoot: "dist/web-assets",
        extra: {
          sendThreads: (input) =>
            sendWithInputThreads(
              server.db,
              { executor, cipher: TEST_CIPHER, rateLimiter: { check: async () => {} } },
              input,
            ),
        },
      });
      browser = await chromium.launch();
    }, 60_000);
    afterAll(async () => {
      await browser?.close();
      if (server) {
        await server.db.commentThread.updateMany({
          where: { fromThreadId: { not: null }, document: { agentId: { in: agents } } },
          data: { fromThreadId: null },
        });
        await server.db.document.deleteMany({ where: { agentId: { in: agents } } });
        await server.db.run.deleteMany({ where: { agentId: { in: agents } } });
        await server.db.agent.deleteMany({ where: { id: { in: agents } } });
        await server.close();
      }
    });

    const section = (p: Page) => p.locator(".tp-inputs");

    it("lists an input's open comment live, sends it to the agent, and the entry moves to the page's own list", async () => {
      const input = await server.design({
        title: "Directions",
        kind: "document",
        markdown: "# Directions\n\nGo north.\n",
        access: "comment",
      });
      const owner = input.principalIds.owner;
      const agent = await server.db.agent.create({
        data: {
          name: `critic-${input.documentId.slice(-6)}`,
          systemPrompt: "Edit documents.",
          model: "claude-haiku-4-5",
          budgetUsd: 1,
          ownerId: owner,
          documentTools: { access: "write", reviewers: [owner] },
        },
      });
      agents.push(agent.id);
      const critique = await createDocument(server.db, TEST_CIPHER, {
        ownerId: owner,
        title: "Critique",
        markdown: `# Critique\n\nBuilt on [the directions](/d/${input.documentId}).\n`,
        agentId: agent.id,
      });

      const context = await browser.newContext();
      await context.addCookies([input.ownerCookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${critique.id}`);
      await expect.poll(() => page.locator(".tp-empty").count(), { timeout: 20_000 }).toBeGreaterThan(0);
      expect(await section(page).count()).toBe(0);

      // A reviewer comments on the input: the Critique's open page hears it (dependents' thread event).
      await createThread(server.db, TEST_CIPHER, {
        documentId: input.documentId,
        viewer: { kind: "principal", principalId: input.principalIds.first },
        anchor: { type: "text", quote: "north", prefix: "", suffix: "" },
        body: "Go further north",
      });
      await expect
        .poll(() => section(page).locator("h3").textContent(), { timeout: 20_000 })
        .toBe("Comments on inputs (1)");
      // The tab counts them, and the empty state says the document has none of its own (not "No open comments").
      expect(await page.locator(".tp-empty").textContent()).toBe("This document has no open comments of its own.");
      expect(
        await page
          .getByRole("tab", { name: /Comments/ })
          .first()
          .textContent(),
      ).toContain("(0 · 1 from inputs)");
      expect(await section(page).textContent()).toContain(
        `Send starts ${agent.name} on this document with that comment.`,
      );
      const entry = section(page).locator(".tp-input");
      expect(await entry.textContent()).toContain("Directions");
      expect(await entry.textContent()).toContain('the text "north"');
      expect(await entry.textContent()).toContain("Ada Member: Go further north");
      expect(await entry.getByRole("link", { name: "Open in Directions" }).getAttribute("href")).toBe(
        `/d/${input.documentId}#thread-1`,
      );

      await entry.getByRole("button", { name: `✦ Send to ${agent.name}` }).click();
      await expect.poll(() => section(page).count(), { timeout: 20_000 }).toBe(0);
      const own = page.locator(".tp-list .tp-row").first();
      await expect.poll(() => own.textContent(), { timeout: 20_000 }).toContain("From Ada Member's comment");
      expect(await own.textContent()).toMatch(/✦ (working|sent)/);
      await context.close();
    }, 90_000);

    it("a late verdict note on an input: a notice for readers, an entry under Comments on inputs, sent like a comment (#721 change 2)", async () => {
      const input = await server.design({
        title: "Directions",
        kind: "document",
        markdown: "# Directions\n\nGo north.\n",
        access: "comment",
      });
      const owner = input.principalIds.owner;
      const reviewer = { kind: "principal" as const, principalId: input.principalIds.first };
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: input.documentId,
        viewer: { kind: "principal", principalId: owner },
        reviewers: [input.principalIds.first],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: input.documentId,
        viewer: reviewer,
        verdict: "approve",
        versionNumber: 1,
      });
      const agent = await server.db.agent.create({
        data: {
          name: `critic-late-${input.documentId.slice(-6)}`,
          systemPrompt: "Edit documents.",
          model: "claude-haiku-4-5",
          budgetUsd: 1,
          ownerId: owner,
          documentTools: { access: "write", reviewers: [owner] },
        },
      });
      agents.push(agent.id);
      const critique = await createDocument(server.db, TEST_CIPHER, {
        ownerId: owner,
        title: "Critique",
        markdown: `# Critique\n\nBuilt on [the directions](/d/${input.documentId}). No reviewer left a note.\n`,
        agentId: agent.id,
      });
      const context = await browser.newContext();
      await context.addCookies([input.ownerCookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${critique.id}`);
      await expect.poll(() => page.locator(".tp-empty").count(), { timeout: 20_000 }).toBeGreaterThan(0);
      expect(await page.locator(".late-notes").isHidden()).toBe(true);

      // The reviewer adds a note to the verdict after the Critique was written: the open page hears it.
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: input.documentId,
        viewer: reviewer,
        verdict: "approve",
        versionNumber: 1,
        note: "Gift wrap must be optional",
      });
      await expect
        .poll(() => page.locator(".late-notes").textContent(), { timeout: 20_000 })
        .toBe("Ada Member added a note to their verdict after this was written. It isn't reflected below. Read it →");
      expect(await section(page).locator("h3").textContent()).toBe("Comments on inputs (1)");
      const entry = section(page).locator(".tp-input-late");
      expect(await entry.textContent()).toContain(
        "Ada Member added a note to their verdict (Approved) after this was written:",
      );
      expect(await entry.textContent()).toContain("Gift wrap must be optional");
      expect(await entry.getByRole("link", { name: "Open in Directions" }).getAttribute("href")).toBe(
        `/d/${input.documentId}?tab=review`,
      );
      expect(await section(page).textContent()).toContain(
        `Send starts ${agent.name} on this document with that comment or note.`,
      );

      await entry.getByRole("button", { name: `✦ Send to ${agent.name}` }).click();
      await expect.poll(() => section(page).count(), { timeout: 20_000 }).toBe(0);
      const own = page.locator(".tp-list .tp-row").first();
      await expect
        .poll(() => own.textContent(), { timeout: 20_000 })
        .toContain("Ada Member's note on their verdict on");
      // Sent in, but no new version yet: the notice stays, now pointing at the thread here.
      expect(await page.locator(".late-notes a").getAttribute("href")).toBe("#thread-1");
      await context.close();
    }, 90_000);

    it("a reader without write access sees the comments and why they can't be sent, with no Send button", async () => {
      const input = await server.design({
        title: "Overview",
        kind: "document",
        markdown: "# Overview\n\nScope.\n",
        access: "read",
      });
      const doc = await createDocument(server.db, TEST_CIPHER, {
        ownerId: input.principalIds.owner,
        title: "Critique",
        markdown: `# Critique\n\nSee [the overview](/d/${input.documentId}).\n`,
      });
      await server.db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: doc.id,
          granteeKind: "principal",
          granteePrincipalId: input.principalIds.first,
          granteeKey: `principal:${input.principalIds.first}`,
          level: "read",
        },
      });
      await createThread(server.db, TEST_CIPHER, {
        documentId: input.documentId,
        viewer: { kind: "principal", principalId: input.principalIds.owner },
        anchor: { type: "text", quote: "Scope", prefix: "", suffix: "" },
        body: "Narrow it",
      });
      const context = await browser.newContext();
      await context.addCookies([input.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${doc.id}`);
      await expect
        .poll(() => section(page).locator("h3").textContent(), { timeout: 20_000 })
        .toBe("Comments on inputs (1)");
      expect(await section(page).getByRole("note").textContent()).toBe(
        "Only the owner or a writer can send these to agent.",
      );
      expect(await section(page).getByRole("button").count()).toBe(0);
      await server.db.document.delete({ where: { id: doc.id } });
      await context.close();
    }, 60_000);
  },
);
