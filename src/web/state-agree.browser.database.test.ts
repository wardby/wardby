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
import { closeStage } from "../core/documents/close-stage.js";
import { createDocument, publishVersion } from "../core/documents/service.js";
import { ON_HOLD_LABEL } from "../core/work/state.js";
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

    it("pill, banner, rail and Work row agree: in review, a send-back owed, all verdicts in, its stage closed, on hold", async () => {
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
      const expected = async (id = overview) =>
        (await getReviewView(server.db, id, asOwner, TEST_CIPHER)).stateLine.label;

      /** Every surface's label for the overview, read from fresh pages. */
      const surfaces = async (id = overview) => {
        const page = await openAs(owner.cookie, `/d/${id}?tab=review`);
        // The pill's full line (its hover title): the label, then the version and progress.
        const banner = (await page.locator(".review-banner .rb-text").getAttribute("title")) ?? "";
        const pill = await text(page, ".rv-state .review-chip");
        const rail = await text(page, `a.plan-review[href*="${id}"] .plan-state`);
        await page.context().close();
        // Open work is on Active; a closed stage's work is on Done (approved).
        const work = await openAs(owner.cookie, "/d/?tab=active");
        await work.locator(".work-page").waitFor({ timeout: 20_000 });
        const rowSel = `.w-docs li:has(a[href="/d/${id}"]) .w-doc-state`;
        await work.locator(".work-panel .w-row, .work-panel .empty").first().waitFor({ timeout: 20_000 });
        if ((await work.locator(rowSel).count()) === 0) {
          await work.goto(`${server.origin}/d/?tab=approved`);
          await work.locator(".work-page").waitFor({ timeout: 20_000 });
        }
        const row = await text(work, rowSel);
        await work.context().close();
        return { pill, banner: banner.split(" · v")[0], rail, row };
      };
      const agree = async (id = overview) => {
        const label = await expected(id);
        expect(await surfaces(id)).toEqual({ pill: label, banner: label, rail: label, row: label });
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
      // A request for changes always sends the document back (#721 R8-5), so a stage is only carried forward once
      // Lee changes his mind and approves.
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: overview,
        viewer: { kind: "principal", principalId: lee.principalId },
        verdict: "approve",
        versionNumber: 1,
      });
      await agree();

      // Carried: the router closes the stage into the next one.
      const critiqueSet = (
        await server.db.documentSet.create({
          data: {
            agentId: writer,
            ownerId: owner.principalId,
            name: `critique-${s}`,
            createdByRunId: childRun,
            routerAgentId: router,
            stage: "Critique",
          },
        })
      ).id;
      const critique = (
        await createDocument(server.db, TEST_CIPHER, {
          ownerId: owner.principalId,
          title: `Critique ${s}`,
          markdown: "# C",
          agentId: writer,
          setId: critiqueSet,
        })
      ).id;
      await closeStage(server.db, TEST_CIPHER, {
        setId,
        outcome: "replaced",
        byDocumentId: critique,
        viewer: { kind: "agent", agentId: router, runId: routerRun },
      });
      // An accepted document stays Done · Accepted on every surface when the router closes its stage; "Carried into"
      // is for open work the close carries on (close-stage and state-line database tests).
      expect(await agree()).toBe("Done · Accepted");

      // On hold: a document of the next stage in review whose input changed after it was written.
      const input = (
        await createDocument(server.db, TEST_CIPHER, {
          ownerId: owner.principalId,
          title: `Brief input ${s}`,
          markdown: "Go north.",
        })
      ).id;
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: input,
        viewer: asOwner,
        reviewers: [sam.principalId],
      });
      const held = (
        await createDocument(server.db, TEST_CIPHER, {
          ownerId: owner.principalId,
          title: `Direction B ${s}`,
          markdown: `From [the brief](/d/${input}).`,
          agentId: writer,
          setId: critiqueSet,
        })
      ).id;
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: held,
        viewer: asOwner,
        reviewers: [lee.principalId],
      });
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: input,
        markdown: "Go south.",
        via: "editor",
        createdById: owner.principalId,
      });
      expect(await agree(held)).toBe(ON_HOLD_LABEL);
    }, 180_000);

    it("the Help link opens the bundled article; an unknown article is not found", async () => {
      const page = await openAs(await server.memberCookie(), "/web/help/document-review");
      expect(await text(page, "main.help-page h1")).toMatch(/^Review and approve documents/);
      // Readable type, the summary as a lead, and On this page (#721 e1, e2, e3).
      expect(
        await page
          .locator(".help-article > p:not(.help-lead)")
          .first()
          .evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).fontSize),
      ).toBe("16px");
      expect(await page.locator(".help-lead").count()).toBe(1);
      const px = (sel: string) =>
        page
          .locator(sel)
          .first()
          .evaluate((el) => parseFloat(el.ownerDocument.defaultView!.getComputedStyle(el).fontSize));
      // List items read at the same 16px, and the lead stands apart by size (#721 step B).
      expect(await px(".help-article > :is(ul, ol) > li")).toBe(16);
      expect(await px(".help-lead")).toBeGreaterThan(16);
      expect(await page.locator(".help-toc a").count()).toBeGreaterThanOrEqual(4);
      expect(await page.title()).toBe("Review and approve documents · Wardby help");
      // A phone never scrolls sideways: wide tables scroll in their own box (#721 e6).
      await page.setViewportSize({ width: 390, height: 800 });
      expect(
        await page.locator("html").evaluate((root) => root.scrollWidth <= root.ownerDocument.defaultView!.innerWidth),
      ).toBe(true);
      await page.setViewportSize({ width: 1280, height: 800 });
      // Help in the top line opens the index: groups and a search box; a search lists what search_help finds (e4).
      await page.locator(".help-nav").getByRole("link", { name: "Help" }).click();
      await expect.poll(() => page.locator("h2").count()).toBeGreaterThan(2);
      // The fixed groups lead; error codes are last and folded (#721 step B).
      expect(await page.locator("main .help-group > h2").first().textContent()).toBe("Getting started");
      expect(await page.locator("details.help-errors").evaluate((d) => (d as unknown as { open: boolean }).open)).toBe(
        false,
      );
      await page.getByRole("searchbox", { name: "Search help" }).fill("park");
      await page.getByRole("button", { name: "Search" }).click();
      await expect.poll(() => page.url()).toContain("q=park");
      expect(await page.locator(".help-list a").count()).toBeGreaterThan(0);
      // A missing article: a 404 in the help layout, with the search box and All help (e5).
      const missing = await page.goto(`${server.origin}/web/help/no-such-article`);
      expect(missing?.status()).toBe(404);
      expect(await page.locator("main.help-page .help-search").count()).toBe(1);
      expect(await page.getByRole("link", { name: "All help" }).count()).toBe(1);
      await page.context().close();
    }, 60_000);
  },
);
