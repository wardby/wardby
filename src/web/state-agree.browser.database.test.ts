/**
 * The one state line in the browser (#721 proposal 2, S-16): for each situation, the page's state chip (the Review
 * tab's pill), the top bar's banner, the set rail's row and the Work page's row show the same label, the one core's
 * state function gives (getReviewView's stateLine). The database guard is core/work/state-line.database.test.ts; this
 * one checks what the bundle renders. Also: the Help link's page (#721 D1). Run `npm run build` first. Skipped without
 * DATABASE_URL or a Playwright Chromium.
 */
import { existsSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getReviewView, reviewDocument, submitForReview } from "../core/documents/review.js";
import { createDocument } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type BrowserCookie, type TestWebServer } from "./test-server.test-support.js";

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "one state label on every page surface (browser)",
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

    const openAs = async (cookie: BrowserCookie, path: string): Promise<Page> => {
      const context = await browser.newContext();
      await context.addCookies([cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}${path}`);
      return page;
    };
    const text = async (p: Page, selector: string) =>
      ((await p.locator(selector).first().textContent({ timeout: 20_000 })) ?? "").trim();

    it("pill, banner, rail and Work row agree: in review, a send-back owed, all verdicts in", async () => {
      const s = Math.random().toString(36).slice(2, 8);
      const owner = await server.member(`Sol Owner ${s}`);
      const sam = await server.member(`Sam Reviewer ${s}`);
      const lee = await server.member(`Lee Reviewer ${s}`);
      const setting = { access: "write", reviewers: [], finalApproverId: null, maxNewPerRun: 20, plans: [] };
      const agent = async (name: string, router: boolean) =>
        (
          await server.db.agent.create({
            data: {
              name,
              systemPrompt: "p",
              model: "m",
              budgetUsd: 1,
              ownerId: owner.principalId,
              router,
              documentTools: setting,
              ...(router ? { loopStages: ["Directions", "Critique"] } : {}),
            },
          })
        ).id;
      const router = await agent(`sa-router-${s}`, true);
      const writer = await agent(`sa-writer-${s}`, false);
      const routerRun = (await server.db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
      const childRun = (
        await server.db.run.create({ data: { agentId: writer, parentRunId: routerRun, status: "succeeded" } })
      ).id;
      const setId = (
        await server.db.documentSet.create({
          data: {
            agentId: writer,
            ownerId: owner.principalId,
            name: `directions-${s}`,
            createdByRunId: childRun,
            routerAgentId: router,
            stage: "Directions",
          },
        })
      ).id;
      const doc = async (title: string) =>
        (
          await createDocument(server.db, TEST_CIPHER, {
            ownerId: owner.principalId,
            title,
            markdown: `# ${title}\n\nText.\n`,
            agentId: writer,
            setId,
          })
        ).id;
      const overview = await doc(`Directions overview ${s}`);
      await doc(`Direction A ${s}`);
      const asOwner = { kind: "principal" as const, principalId: owner.principalId };
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: overview,
        viewer: asOwner,
        reviewers: [sam.principalId, lee.principalId],
      });
      const expected = async () => (await getReviewView(server.db, overview, asOwner, TEST_CIPHER)).stateLine.label;

      /** Every surface's label for the overview, read from fresh pages. */
      const surfaces = async () => {
        const page = await openAs(owner.cookie, `/d/${overview}?tab=review`);
        const banner = await text(page, ".review-banner .rb-text");
        const pill = await text(page, ".rv-state .review-chip");
        const rail = await text(page, `a.plan-review[href*="${overview}"] .plan-state`);
        await page.context().close();
        const work = await openAs(owner.cookie, "/d/?tab=active");
        await work.locator(".work-page").waitFor({ timeout: 20_000 });
        const row = await text(work, `.w-docs li:has(a[href="/d/${overview}"]) .w-doc-state`);
        await work.context().close();
        return { pill, banner: banner.split(" · v")[0], rail, row };
      };
      const agree = async () => {
        const label = await expected();
        expect(await surfaces()).toEqual({ pill: label, banner: label, rail: label, row: label });
        return label;
      };

      expect(await agree()).toBe("In review · 0 of 2 verdicts in");
      // Lee asks for changes while Sam still owes a verdict.
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: overview,
        viewer: { kind: "principal", principalId: lee.principalId },
        verdict: "request_changes",
        versionNumber: 1,
      });
      await agree();
      // Every verdict in.
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: overview,
        viewer: { kind: "principal", principalId: sam.principalId },
        verdict: "approve",
        versionNumber: 1,
      });
      await agree();
    }, 120_000);

    it("the Help link opens the bundled article; an unknown article is not found", async () => {
      const page = await openAs(await server.memberCookie(), "/web/help/document-review");
      expect(await text(page, "main.help-page h1")).toMatch(/^Review and approve documents/);
      const missing = await page.goto(`${server.origin}/web/help/no-such-article`);
      expect(missing?.status()).toBe(404);
      await page.context().close();
    }, 60_000);
  },
);
