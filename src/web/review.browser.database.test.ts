/**
 * Document review on the Markdown and design pages in headless Chromium, against the real server and
 * bundle (run `npm run build` first). Skipped without DATABASE_URL or a Playwright Chromium.
 */
import { existsSync, readFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createThread, reply } from "../core/documents/comments.js";
import { createDocument, publishVersion } from "../core/documents/service.js";
import {
  getReviewView,
  reopenDocument,
  reviewDocument,
  setArchived,
  submitForReview,
} from "../core/documents/review.js";
import { reopenMeaningText } from "../core/work/state.js";
import { setReviewActionHook } from "../core/documents/review-hooks.js";
import { createReviewRouterHook, drainSettledRouting, type StartRouter } from "../core/review-routing/hook.js";
import { startTestWebServer, TEST_CIPHER, type BrowserCookie, type TestWebServer } from "./test-server.test-support.js";

const CANVAS = "iframe.gjs-frame";
const SUBMIT = process.platform === "darwin" ? "Meta+Enter" : "Control+Enter";
const coffee = (p: string) =>
  readFileSync(new URL(`../core/documents/boards/fixtures/coffee/${p}`, import.meta.url), "utf8");
const files = (): Record<string, string> => ({
  "manifest.json": coffee("manifest.json"),
  ...Object.fromEntries(
    ["home", "menu", "about", "visit"].map((id) => [`boards/${id}.html`, coffee(`boards/${id}.html`)]),
  ),
});

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))(
  "document review (browser)",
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

    const open = async (cookie: BrowserCookie, documentId: string): Promise<Page> => {
      const context = await browser.newContext();
      await context.addCookies([cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${documentId}`);
      await expect
        .poll(() => page.locator(".review-banner .rb-text").getAttribute("title"), { timeout: 20_000 })
        .toMatch(/v\d/);
      return page;
    };
    /** The banner as read: its visible text, then the pill's full line (state, version, count) from its hover title. */
    const banner = async (p: Page) =>
      `${await p.locator(".review-banner").textContent()} | ${await p.locator(".review-banner .rb-text").getAttribute("title")}`;
    const editable = (p: Page) => p.locator(".editor .ProseMirror").getAttribute("contenteditable");
    /** The Markdown page's version badge ("v3"). */
    const shownVersion = (p: Page) => p.locator(".badge", { hasText: /^v\d+$/ }).textContent();
    const owner = (ids: { owner: string }) => ({ kind: "principal" as const, principalId: ids.owner });
    /** Reopen for review's line beside the button, from the core function the page uses (#721 S-11). */
    const reopenLine = async (documentId: string, ids: { owner: string }) =>
      reopenMeaningText(await getReviewView(server.db, documentId, owner(ids), TEST_CIPHER));

    it("the owner submits from the page; reviewers approve; the editor locks and reopens", async () => {
      const d = await server.design({
        title: "Plan",
        kind: "document",
        markdown: "# Plan\n\nhello\n",
        access: "comment",
      });
      const o = await open(d.ownerCookie, d.documentId);
      expect(await banner(o)).toContain("Working · v1");
      await o.getByRole("tab", { name: "Review" }).click();
      await o.getByRole("button", { name: "Start review" }).click();
      await o.getByRole("checkbox", { name: "Ada Member" }).check();
      await o.getByRole("checkbox", { name: "Bo Member" }).check();
      await o.locator(".rv-form").getByRole("button", { name: "Submit for review" }).click();
      await expect.poll(() => banner(o)).toContain("Waiting · v1 · 0 of 2 reviewers approved");
      // A wide window: the top bar's buttons and the avatar sit together at the right, no hole between (#721 a1).
      await o.setViewportSize({ width: 1440, height: 900 });
      const lastAction = (await o.locator(".topbar .page-actions > :not([hidden])").last().boundingBox())!;
      const save = (await o.locator(".topbar .save").boundingBox())!;
      const avatar = (await o.locator(".topbar .account").boundingBox())!;
      expect(save.x - (lastAction.x + lastAction.width)).toBeLessThanOrEqual(16);
      expect(avatar.x - (save.x + save.width)).toBeLessThanOrEqual(16);
      // On a phone the avatar stays at the right end of its line, not on a line of its own at the left (#721 step B).
      await o.setViewportSize({ width: 390, height: 800 });
      const phoneAvatar = (await o.locator(".topbar .account").boundingBox())!;
      expect(phoneAvatar.x + phoneAvatar.width).toBeGreaterThan(390 - 40);
      await o.setViewportSize({ width: 1280, height: 800 });
      expect(await o.locator(".rv-reviewers li").allTextContents()).toEqual([
        expect.stringContaining("No verdict yet"),
        expect.stringContaining("No verdict yet"),
      ]);

      const a = await open(d.cookie, d.documentId);
      await a.getByRole("tab", { name: "Review" }).click();
      // The reviewer sees one filled button, the card's Approve: Comment in the top bar is never filled (#721 D3).
      expect(
        (await a.locator(".topbar .page-actions").getByRole("button", { name: "Comment" }).getAttribute("class")) ?? "",
      ).not.toContain("primary");
      await a.getByRole("textbox", { name: "Your note (optional): sent with your verdict" }).fill("Looks right");
      await a.getByRole("button", { name: "Approve v1", exact: true }).click();
      await expect.poll(() => banner(o)).toContain("1 of 2 reviewers approved");
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      await expect.poll(() => banner(o)).toContain("Done · Accepted · v1 · 2 of 2 reviewers approved");
      await expect.poll(() => editable(o)).toBe("false");
      expect(await o.locator(".toolbar").isVisible()).toBe(false);
      // Comment in the top bar is a chrome button, never filled: the panel's next step is the one primary (#721 D3).
      const commentClass = async () =>
        (await o.locator(".topbar .page-actions").getByRole("button", { name: "Comment" }).getAttribute("class")) ?? "";
      expect(await commentClass()).not.toContain("primary");
      // Reopening starts v2, a copy of the approved v1, in review: the page moves to it, unlocked.
      // Reopen is a confirm step: the first click only opens it.
      await o.locator(".rv-panel").getByRole("button", { name: "Reopen for review", exact: true }).click();
      await o.getByRole("button", { name: "Reopen", exact: true }).click();
      await expect.poll(() => banner(o)).toContain("Waiting · v2 · 0 of 2 reviewers approved");
      await expect.poll(() => shownVersion(o)).toBe("v2");
      await expect.poll(() => editable(o)).toBe("true");
      expect(await commentClass()).not.toContain("primary");
      // The reviewer's page moves too: v2 holds what they read, so it is not news to review.
      await expect.poll(() => banner(a)).toContain("Waiting · v2");
      await expect.poll(() => shownVersion(a)).toBe("v2");
      expect(await banner(a)).not.toContain("was published while");
      // The owner's next edit saves over v2.
      await o.locator(".editor .ProseMirror p").click();
      await o.keyboard.press("End");
      await o.keyboard.type(" again");
      await expect.poll(() => shownVersion(o), { timeout: 10_000 }).toBe("v3");
      expect(await o.locator(".save").textContent()).toBe("Saved");
    }, 90_000);

    it("a reviewer who owes a verdict lands on Review; anyone else on Comments; an address naming a tab wins", async () => {
      const d = await server.design({ title: "Landing", kind: "document", markdown: "# L\n\nx\n", access: "comment" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      const selected = (p: Page) => p.locator('[role="tab"][aria-selected="true"]').first().textContent();
      const a = await open(d.cookie, d.documentId);
      await expect.poll(() => selected(a)).toBe("Review");
      const o = await open(d.ownerCookie, d.documentId);
      await expect.poll(() => selected(o)).toMatch(/^Comments/);
      await a.goto(`${server.origin}/d/${d.documentId}?tab=history`);
      await expect.poll(() => selected(a)).toBe("History");
      await a.context().close();
      await o.context().close();
    }, 60_000);

    it("the last reviewer is told the router starts in about a minute; a note saved then is in what it reads", async () => {
      const d = await server.design({ title: "Critique", kind: "document", markdown: "# C\n\nx\n", access: "comment" });
      const router = await server.db.agent.create({
        data: {
          name: `settle-router-${d.documentId.slice(-6)}`,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: d.principalIds.owner,
          router: true,
        },
      });
      await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: router.id } });
      const calls: Parameters<StartRouter>[0][] = [];
      const deps = {
        startRouter: (async (input) => {
          calls.push(input);
          const run = await server.db.run.create({ data: { agentId: input.routerAgentId, status: "succeeded" } });
          return { runId: run.id };
        }) satisfies StartRouter,
        secretValues: async () => [] as string[],
      };
      setReviewActionHook(createReviewRouterHook(deps));
      try {
        await submitForReview(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          viewer: owner(d.principalIds),
          reviewers: [d.principalIds.first, d.principalIds.second],
        });
        await reviewDocument(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          viewer: { kind: "principal", principalId: d.principalIds.second },
          verdict: "approve",
          versionNumber: 1,
        });
        // The work index's Approve v1… lands on the note box (?step=approve): the last reviewer's button says what it
        // does (no agent named, #721 D8), and one click sends the note with the verdict (#721 LN, R7-3).
        const context = await browser.newContext();
        await context.addCookies([d.cookie]);
        const a = await context.newPage();
        await a.goto(`${server.origin}/d/${d.documentId}?step=approve`);
        const panel = a.locator(".rv-panel");
        await expect
          .poll(() => panel.locator(".rv-last").textContent(), { timeout: 20_000 })
          .toContain("Your approval sends this on. Add anything the next step should know first.");
        expect(await a.getByRole("button", { name: "Approve v1", exact: true }).count()).toBe(0);
        const before = calls.length;
        await a
          .getByRole("textbox", { name: "Your note (optional): sent with your verdict" })
          .fill("Mind the totals line");
        await a.getByRole("button", { name: "Approve: the next stage starts" }).click();
        await expect
          .poll(
            async () =>
              (
                await server.db.documentReviewer.findFirst({
                  where: { documentId: d.documentId, principalId: d.principalIds.first },
                  select: { verdict: true, note: true },
                })
              )?.note,
          )
          .toBe("Mind the totals line");
        expect(calls).toHaveLength(before);
        await expect
          .poll(() => panel.textContent())
          .toContain(
            "You're the last reviewer. The next step starts in about a minute: add or change your note before then.",
          );
        await a.getByRole("textbox", { name: "Add a note to your approval" }).fill("Keep the totals line");
        await a.getByRole("button", { name: "Save note" }).click();
        await expect.poll(() => panel.textContent()).toContain("Note saved");
        expect(calls.filter((c) => c.routerAgentId === router.id && c.task.includes("approved"))).toHaveLength(0);
        // The window passes (made to pass here); the leader's tick starts the router with the note in its task.
        await server.db.reviewJob.updateMany({
          where: { routerAgentId: router.id, outcome: "settling" },
          data: { settleUntil: new Date(Date.now() - 1000) },
        });
        await drainSettledRouting(server.db, deps, { routerAgentIds: [router.id] });
        const started = calls.filter((c) => c.task.includes("Review action: approved"));
        expect(started).toHaveLength(1);
        expect(started[0].task).toContain("Keep the totals line");
        await a.reload();
        await a.getByRole("tab", { name: "Review" }).click();
        // Once its run has decided, the panel says what it decided, never "decides what comes next" (#721 R7-3).
        await expect
          .poll(() => panel.textContent())
          .toMatch(/Moved on: |Sent back: |Nothing started after this|Waiting for /u);
        expect(await panel.textContent()).not.toContain("decides what comes next");
        await a.context().close();
      } finally {
        setReviewActionHook(undefined);
        await server.db.reviewJob.deleteMany({ where: { routerAgentId: router.id } });
        await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: null } });
        await server.db.run.deleteMany({ where: { agentId: router.id } });
        await server.db.agent.delete({ where: { id: router.id } });
      }
    }, 90_000);

    it("Input changed on the document page is the work index's chip: its popover lists the input, and its footer's Dismiss flag clears it", async () => {
      const d = await server.design({
        title: "Dependent",
        kind: "document",
        markdown: "# D\n\nx\n",
        access: "comment",
      });
      const input = await createDocument(server.db, TEST_CIPHER, {
        ownerId: d.principalIds.owner,
        title: "Upstream brief",
        markdown: "# Upstream\n",
      });
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: `# D\n\n[brief](/d/${input.id})\n`,
        via: "editor",
        createdById: d.principalIds.owner,
      });
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: input.id,
        markdown: "# Upstream\nv2\n",
        via: "editor",
        createdById: d.principalIds.owner,
      });
      const o = await open(d.ownerCookie, d.documentId);
      await o.getByRole("tab", { name: "Review" }).click();
      const chip = o.locator(".rv-flag-input button.ic-chip");
      await chip.waitFor();
      expect((await chip.textContent())?.trim()).toBe("Input changed · 1");
      expect(await chip.getAttribute("aria-haspopup")).toBe("dialog");
      // No Dismiss flag outside the popover; focus opens nothing.
      expect(await o.locator(".rv-panel > .rv-flag-input > button", { hasText: "Dismiss flag" }).count()).toBe(0);
      await chip.focus();
      const pop = o.locator(".rv-flag-input .ic-popover");
      expect(await pop.isVisible()).toBe(false);
      await o.keyboard.press("Enter");
      await expect.poll(() => pop.locator(".ic-line").first().textContent()).toContain("Upstream brief v1 → v2");
      expect(await pop.locator(".ic-foot-note").textContent()).toBe(
        "Hides it without a new version. It comes back if an input changes again.",
      );
      // Escape returns focus to the chip.
      await o.keyboard.press("Tab");
      await o.keyboard.press("Escape");
      await expect.poll(() => pop.isVisible()).toBe(false);
      expect(await o.evaluate<string>("document.activeElement ? document.activeElement.className : ''")).toContain(
        "ic-chip",
      );
      await chip.click();
      await pop.getByRole("button", { name: "Dismiss flag" }).click();
      await expect.poll(() => o.locator(".rv-flag-input").count()).toBe(0);
      expect(
        (await server.db.document.findUniqueOrThrow({ where: { id: d.documentId } })).inputVersionsCleared,
      ).toBeTruthy();
      await o.context().close();
    }, 90_000);

    it("an approved document says why it is locked: Reopen for review opens the confirm step; a commenter is told to ask", async () => {
      const d = await server.design({ title: "Locked", kind: "document", markdown: "# L\n\nx\n", access: "comment" });
      const writer = await server.db.agent.create({
        data: {
          name: `Doc writer ${d.documentId.slice(-8)}`,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: d.principalIds.owner,
          kind: "native",
          documentTools: {
            access: "write",
            reviewers: [d.principalIds.owner],
            finalApproverId: null,
            maxNewPerRun: 1,
            plans: [],
          },
        },
      });
      await server.db.document.update({ where: { id: d.documentId }, data: { agentId: writer.id } });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.first },
        verdict: "approve",
        versionNumber: 1,
      });
      const lock = (p: Page) => p.locator(".lock-banner");
      const o = await open(d.ownerCookie, d.documentId);
      expect(await lock(o).textContent()).toBe(
        `Done · Accepted (v1). It's locked, so it can't be edited or sent to its agent. Reopen for review to make changes.` +
          // What reopening does (#721 RO, S-11: the confirm's own words), on its own line beside the button.
          (await reopenLine(d.documentId, d.principalIds)),
      );
      // The button opens the Review tab's confirm step; nothing is reopened yet.
      await lock(o).getByRole("button", { name: "Reopen for review", exact: true }).click();
      await expect.poll(() => o.getByRole("group", { name: "Reopen for review" }).isVisible()).toBe(true);
      // The confirm step lists what reopening does (#721 recovery 1), naming the reviewer asked again.
      const preview = o.locator("ul.rv-reopen-preview li");
      expect((await preview.allTextContents()).join("\n")).toMatch(
        /^Earlier verdicts no longer count: .+ is asked again\.$/m,
      );
      expect(await preview.allTextContents()).toContain("No agent starts.");
      expect(await o.locator("#tray-review").isVisible()).toBe(true);
      expect(await banner(o)).toContain("Done · Accepted · v1");
      // The reviewer who approved it, without write: their own Request changes unlocks it, and the banner carries
      // that action (#721 R6-6): it opens the Review tab's Request changes step; no agent is named.
      const c = await open(d.cookie, d.documentId);
      expect(await lock(c).textContent()).toBe(
        "Done · Accepted (v1) and locked. Request changes to unlock it, or ask someone who can edit it to reopen it.",
      );
      expect(await lock(c).getByRole("button").allTextContents()).toEqual(["Request changes"]);
      await lock(c).getByRole("button", { name: "Request changes" }).click();
      await expect.poll(() => c.locator("#tray-review").isVisible()).toBe(true);
      await expect.poll(() => c.locator(".rv-changes textarea").isVisible()).toBe(true);
      // Archived: the owner is offered Unarchive, which unarchives it; the banner follows live.
      await setArchived(server.db, { documentId: d.documentId, viewer: owner(d.principalIds), archived: true });
      await expect
        .poll(() => lock(c).textContent())
        .toBe("Archived (v1) and locked. To change it, ask its owner to unarchive it.");
      await o.getByRole("button", { name: "Cancel" }).click();
      await expect
        .poll(() => lock(o).textContent())
        .toBe("Archived (v1). It's locked, so it can't be edited or sent to its agent. Unarchive to make changes.");
      await lock(o).getByRole("button", { name: "Unarchive" }).click();
      await expect.poll(() => lock(o).textContent()).toContain("Done · Accepted (v1). It's locked");
      // Confirming the reopen: the banner goes, and the page is editable.
      await lock(o).getByRole("button", { name: "Reopen for review", exact: true }).click();
      await o.getByRole("button", { name: "Reopen", exact: true }).click();
      await expect.poll(() => lock(o).isVisible()).toBe(false);
      await expect.poll(() => editable(o)).toBe("true");
      await expect.poll(() => lock(c).isVisible()).toBe(false);
      await o.context().close();
      await c.context().close();
      await server.db.document.update({ where: { id: d.documentId }, data: { agentId: null } });
      await server.db.agent.delete({ where: { id: writer.id } });
    }, 90_000);

    it("a reviewer is offered only the verdict they have not given: once approved, only Request changes on vN", async () => {
      const d = await server.design({ title: "Offer", kind: "document", markdown: "# O\n\nx\n", access: "comment" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.first },
        verdict: "approve",
        versionNumber: 1,
      });
      const a = await open(d.cookie, d.documentId);
      expect(await banner(a)).toContain("Done · Accepted · v1");
      await a.getByRole("tab", { name: "Review" }).click();
      const verdicts = a.locator(".rv-panel .rv-verdict");
      expect(await verdicts.getByRole("button").allTextContents()).toEqual(["Save note", "Request changes on v1"]);
      expect(await verdicts.textContent()).toContain("You approved v1");
      await verdicts.getByRole("button", { name: "Request changes on v1" }).click();
      // Nothing is recorded until the request is sent from its own step, which grows to show the whole reason.
      const reason = verdicts.getByRole("textbox", { name: "What needs to change?" });
      await reason.fill(Array.from({ length: 12 }, (_, i) => `Point ${i + 1}`).join("\n"));
      expect(await reason.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(2);
      await reason.fill("Say why");
      await verdicts.getByRole("button", { name: "Send request for changes" }).click();
      await expect.poll(() => banner(a)).toContain("changes requested · v1");
      await expect.poll(() => verdicts.getByRole("button").allTextContents()).toEqual(["Save note", "Approve v1"]);
      expect(await verdicts.textContent()).toContain("You requested changes on v1");
    }, 90_000);

    it("a note added after approving is saved on the approval: it shows in Reviewers and History after a reload", async () => {
      const d = await server.design({ title: "Noted", kind: "document", markdown: "# N\n\nx\n", access: "comment" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first, d.principalIds.second],
      });
      const a = await open(d.cookie, d.documentId);
      await a.getByRole("tab", { name: "Review" }).click();
      const verdicts = a.locator(".rv-panel .rv-verdict");
      await verdicts.getByRole("button", { name: "Approve v1", exact: true }).click();
      const box = verdicts.getByRole("textbox", { name: "Add a note to your approval" });
      await box.fill("Reads well; ship it");
      await expect.poll(() => verdicts.locator(".rv-unsaved").isVisible()).toBe(true);
      await verdicts.getByRole("button", { name: "Save note" }).click();
      await expect.poll(() => verdicts.locator(".rv-unsaved").textContent()).toBe("Note saved");
      await a.reload();
      await a.getByRole("tab", { name: "Review" }).click();
      const panel = a.locator(".rv-panel");
      await expect.poll(() => panel.locator(".rv-events").textContent()).toContain("Reads well; ship it");
      expect(await panel.locator(".rv-reviewers").textContent()).toContain("Reads well; ship it");
      expect(await a.locator(".rv-panel .rv-verdict textarea").inputValue()).toBe("Reads well; ship it");
      // One approval, no second event for the note (the order of rows is not asked for: sorted).
      const events = await server.db.documentReviewEvent.findMany({ where: { documentId: d.documentId } });
      expect(events.map((e) => e.kind).sort()).toEqual(["approved", "submitted"]);
    }, 90_000);

    it("a reviewer's 'Left N comments on this version' opens the Comments panel on exactly those comments", async () => {
      const d = await server.design({
        title: "Commented",
        kind: "document",
        markdown: "# C\n\nhello world\n\nsecond line\n",
        access: "comment",
      });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first, d.principalIds.second],
      });
      const thread = (principalId: string, quote: string, body: string) =>
        createThread(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          viewer: { kind: "principal", principalId },
          anchor: { type: "text", quote, prefix: "", suffix: "" },
          body,
        });
      await thread(d.principalIds.first, "hello world", "First's remark");
      await thread(d.principalIds.second, "second line", "Second's remark");
      const o = await open(d.ownerCookie, d.documentId);
      await o.getByRole("tab", { name: "Review" }).click();
      const links = o.locator(".rv-panel .rv-reviewers .rv-comments");
      await expect.poll(() => links.count()).toBe(2);
      expect(await links.first().textContent()).toBe("Left 1 comment on this version");
      await links.first().click();
      const by = o.locator(".tp-by");
      await expect.poll(() => by.textContent()).toMatch(/^Comments by .+ on this version/);
      const body = () => o.locator("body").textContent();
      await expect.poll(body).toContain("First's remark");
      expect(await body()).not.toContain("Second's remark");
    }, 90_000);

    it("the Review tab shows where review actions were routed and the agent each one started", async () => {
      const d = await server.design({ title: "Routed", kind: "document", markdown: "# R\n\nx\n", access: "comment" });
      const tag = d.documentId.slice(-8);
      const agent = (name: string, router: boolean) =>
        server.db.agent.create({
          data: {
            name: `${name} ${tag}`,
            systemPrompt: "t",
            model: "t",
            budgetUsd: 1,
            ownerId: d.principalIds.owner,
            router,
          },
        });
      const router = await agent("Review router", true);
      const child = await agent("Builder bee", false);
      await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: router.id } });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      const event = await server.db.documentReviewEvent.findFirstOrThrow({ where: { documentId: d.documentId } });
      const routerRun = await server.db.run.create({ data: { agentId: router.id } });
      await server.db.run.create({
        data: { agentId: child.id, parentRunId: routerRun.id, taskOverride: "Draft the rollout\nmore detail" },
      });
      await server.db.reviewJob.create({
        data: {
          reviewEventId: event.id,
          documentId: d.documentId,
          routerAgentId: router.id,
          routerRunId: routerRun.id,
          outcome: "started",
        },
      });
      try {
        const o = await open(d.ownerCookie, d.documentId);
        await o.getByRole("tab", { name: "Review" }).click();
        const panel = o.locator(".rv-panel");
        await expect.poll(() => panel.textContent()).toContain(`Routed to Review router ${tag}`);
        const text = (await panel.textContent()) ?? "";
        expect(text).toContain(`Review router ${tag} started Builder bee ${tag}`);
        // The task is folded under "Task for <agent>", its first line only.
        const task = panel.locator("details.rv-task");
        expect(await task.getAttribute("open")).toBeNull();
        expect(await task.locator("summary").textContent()).toBe(`Task for Builder bee ${tag}`);
        expect(await task.textContent()).toContain("Draft the rollout");
        expect(text).not.toContain("more detail");
        // A job shows its own router after the document's router changed, and a null outcome shows Routing...
        const other = await agent("Other router", true);
        const event2 = await server.db.documentReviewEvent.create({
          data: {
            documentId: d.documentId,
            kind: "approved",
            fromState: "in_review",
            toState: "approved",
            versionNumber: 1,
          },
        });
        await server.db.reviewJob.create({
          data: { reviewEventId: event2.id, documentId: d.documentId, routerAgentId: router.id, outcome: null },
        });
        await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: other.id } });
        try {
          await o.reload();
          await o.getByRole("tab", { name: "Review" }).click();
          await expect.poll(() => panel.textContent()).toContain(`Routed to Other router ${tag}`);
          const after = (await panel.textContent()) ?? "";
          expect(after).toContain(`Review router ${tag} started Builder bee ${tag}`);
          expect(after).not.toContain(`Other router ${tag} started`);
          expect(after).toContain("Routing…");
          expect(after).not.toContain("started nothing.");
        } finally {
          await server.db.reviewJob.deleteMany({ where: { documentId: d.documentId } });
          await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: null } });
          await server.db.agent.deleteMany({ where: { id: other.id } });
        }
      } finally {
        await server.db.reviewJob.deleteMany({ where: { documentId: d.documentId } });
        await server.db.run.deleteMany({ where: { agentId: { in: [router.id, child.id] } } });
        await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: null } });
        await server.db.agent.deleteMany({ where: { id: { in: [router.id, child.id] } } });
      }
    }, 90_000);

    it("with a router, Finish and hand to <router> leads the draft card and the top bar; the finished card shows the hand-off", async () => {
      const d = await server.design({
        title: "Handed: a long direction title that needs more room than a narrow top bar has",
        kind: "document",
        markdown: "# H\n\nx\n",
        access: "comment",
      });
      const tag = d.documentId.slice(-8);
      const agent = (name: string, router: boolean) =>
        server.db.agent.create({
          data: {
            name: `${name} ${tag}`,
            systemPrompt: "t",
            model: "t",
            budgetUsd: 1,
            ownerId: d.principalIds.owner,
            router,
          },
        });
      const router = await agent("Loop router", true);
      const child = await agent("Critic", false);
      await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: router.id } });
      try {
        const o = await open(d.ownerCookie, d.documentId);
        await o.getByRole("tab", { name: "Review" }).click();
        const card = o.locator(".rv-panel .rv-card");
        await expect
          .poll(() => card.textContent())
          .toContain("Marking it finished sends it on. Then the next step is chosen.");
        // Finish and hand to <router> is the card's one primary action; Start review is beside it, tonal.
        const finishName = "Finish and send on";
        expect(await card.locator("button.primary").count()).toBe(1);
        expect(await card.getByRole("button", { name: finishName }).count()).toBe(1);
        // The top bar shows it too, as a visible button beside the status: it opens the finish step.
        const top = o.locator(".topbar .rb-finish");
        await expect.poll(() => top.textContent()).toBe(finishName);
        // A narrow top bar cuts the title short: it never runs under the status or the button (#721 AA).
        await o.setViewportSize({ width: 1000, height: 800 });
        const title = (await o.locator(".topbar .crumbs .title").boundingBox())!;
        for (const other of [".topbar .rb-status", ".topbar .rb-finish", ".topbar .page-actions"]) {
          const b = (await o.locator(other).boundingBox())!;
          const apart =
            title.x + title.width <= b.x + 1 ||
            b.x + b.width <= title.x + 1 ||
            title.y + title.height <= b.y + 1 ||
            b.y + b.height <= title.y + 1;
          expect(apart, other).toBe(true);
        }
        const clipped = await o
          .locator(".topbar .crumbs .title")
          .evaluate(
            (el) =>
              el.scrollWidth > el.clientWidth &&
              el.ownerDocument.defaultView!.getComputedStyle(el).textOverflow === "ellipsis",
          );
        expect(clipped).toBe(true);
        // Cut, but still readable: "Next:" gives way first (#721 a2).
        expect(title.width).toBeGreaterThanOrEqual(112);
        await o.setViewportSize({ width: 1280, height: 800 });
        await top.click();
        await o.locator(".rv-form").getByRole("button", { name: finishName }).click();
        await expect.poll(() => o.locator(".topbar .rb-finish").count()).toBe(0);
        // A brief (no set, a router): the state line's label and sentence (#721 proposal 1), no "Nothing waits on it".
        // The card's heading is the label; its sentence is the hand-off line while the router decides.
        await expect.poll(() => card.locator("h3").textContent()).toBe("Sent on");
        expect(await card.textContent()).not.toContain("Nothing waits on it");
        // Announced as it changes: the hand-off line is one polite status region.
        expect(await card.getByRole("status").textContent()).toBe("Choosing what starts next…");
        // No Submit while the hand-off is in progress.
        expect(await card.textContent()).not.toContain("Want it reviewed?");
        // Take it back is offered until the router starts an agent (#721 recovery 3).
        expect(await card.getByRole("button", { name: "Take it back" }).count()).toBe(1);
        // The router's outcome arrives: the card asks again and shows it.
        const event = await server.db.documentReviewEvent.findFirstOrThrow({
          where: { documentId: d.documentId, kind: "finished" },
        });
        const routerRun = await server.db.run.create({ data: { agentId: router.id } });
        await server.db.run.create({
          data: { agentId: child.id, parentRunId: routerRun.id, taskOverride: "Critique it" },
        });
        await server.db.reviewJob.create({
          data: {
            reviewEventId: event.id,
            documentId: d.documentId,
            routerAgentId: router.id,
            routerRunId: routerRun.id,
            outcome: "started",
          },
        });
        // ...and then it is too late: the card says so about the work (the names are in the Routing details, #721 D8),
        // and Stop the work… takes the button's place.
        await expect
          .poll(() => card.textContent(), { timeout: 15_000 })
          .toContain("Too late to take back: the next stage is already being written.");
        expect(await card.textContent()).not.toContain(`Critic ${tag}`);
        expect(await o.locator(".rv-panel").textContent()).toContain(`Critic ${tag}`);
        expect(await card.getByRole("button", { name: "Take it back" }).count()).toBe(0);
        expect(await card.getByRole("button", { name: "Stop the work…" }).count()).toBe(1);
      } finally {
        await server.db.reviewJob.deleteMany({ where: { documentId: d.documentId } });
        await server.db.run.deleteMany({ where: { agentId: child.id } });
        await server.db.run.deleteMany({ where: { agentId: router.id } });
        await server.db.document.update({ where: { id: d.documentId }, data: { routerAgentId: null } });
        await server.db.agent.deleteMany({ where: { id: { in: [router.id, child.id] } } });
      }
    }, 90_000);

    it("a draft whose set has moved on reads Part of <document in review>, with no Finish and hand", async () => {
      const d = await server.design({
        title: "Direction A",
        kind: "document",
        markdown: "# A\n\nx\n",
        access: "comment",
      });
      const tag = d.documentId.slice(-8);
      const owner = d.principalIds.owner;
      const router = await server.db.agent.create({
        data: {
          name: `Feature router ${tag}`,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: owner,
          router: true,
        },
      });
      const set = await server.db.documentSet.create({
        data: { agentId: router.id, ownerId: owner, name: `Directions ${tag}`, routerAgentId: router.id },
      });
      const overview = await createDocument(server.db, TEST_CIPHER, {
        kind: "document",
        ownerId: owner,
        title: `Directions overview ${tag}`,
        markdown: "# Overview\n",
      });
      // Another alternative of the draft's group, still a draft: finishing this one alone would not route the group,
      // so no "Finish and hand to" (finishRoutes false).
      const sibling = await createDocument(server.db, TEST_CIPHER, {
        kind: "document",
        ownerId: owner,
        title: `Direction B ${tag}`,
        markdown: "# B\n",
      });
      try {
        await server.db.document.updateMany({
          where: { id: { in: [d.documentId, overview.id, sibling.id] } },
          data: { setId: set.id },
        });
        await server.db.document.update({ where: { id: d.documentId }, data: { option: "direction-a" } });
        await server.db.document.update({ where: { id: sibling.id }, data: { option: "direction-b" } });
        await server.db.document.update({ where: { id: overview.id }, data: { reviewState: "in_review" } });
        const o = await open(d.ownerCookie, d.documentId);
        const status = o.locator(".topbar .rb-status");
        await expect.poll(() => status.textContent()).toContain(`Part of Directions overview ${tag}`);
        expect(await o.locator(".topbar .rb-finish").count()).toBe(0);
        // A narrow one-row top bar (#721 AA): the trail and title give way, and the version pill never runs under the
        // status (it did between about 940 and 1060 px wide).
        for (const width of [940, 1000, 1060, 1200]) {
          await o.setViewportSize({ width, height: 800 });
          const pill = (await o.locator(".topbar .crumbs > :last-child").boundingBox())!;
          const state = (await status.boundingBox())!;
          expect(pill.x + pill.width, `${width}px`).toBeLessThanOrEqual(state.x + 1);
        }
        // A mid-size window puts the set above the page: the page keeps a readable width (#721 c4).
        await o.setViewportSize({ width: 1000, height: 800 });
        expect(await o.locator(".plan-rail").isVisible()).toBe(true);
        expect((await o.locator(".main > .stage").boundingBox())!.width).toBeGreaterThanOrEqual(560);
        // A phone: the set is one line; a tap opens the list in the page, which never scrolls sideways (#721 c5).
        await o.setViewportSize({ width: 390, height: 600 });
        const phoneToggle = o.locator(".plan-phone-toggle");
        expect(await phoneToggle.isVisible()).toBe(true);
        expect(await o.locator(".plan-rail .plan-chips").first().isVisible()).toBe(false);
        await phoneToggle.click();
        expect(await o.locator(".plan-rail .plan-chips").first().isVisible()).toBe(true);
        const [scroll, inner] = await o
          .locator("html")
          .evaluate((root) => [root.scrollWidth, root.ownerDocument.defaultView!.innerWidth]);
        expect(scroll).toBeLessThanOrEqual(inner);
        // Open, the list grows to its content in the page: no box inside it scrolls (#721 D2, step C).
        const boxed = await o
          .locator(".plan-rail")
          .evaluate((rail) =>
            [rail, ...rail.querySelectorAll("*")].some(
              (el) =>
                el.scrollHeight > el.clientHeight + 1 &&
                ["auto", "scroll"].includes(el.ownerDocument.defaultView!.getComputedStyle(el).overflowY),
            ),
          );
        expect(boxed).toBe(false);
        // Nor does the open list run under the document: the rail's row holds all of it, the page comes after it,
        // and the page scrolls down to the list's last row (step 6, Dana).
        const railBottom = (await o.locator(".plan-rail li").last().boundingBox())!;
        const stageTop = (await o.locator(".main > .stage").boundingBox())!.y;
        expect(railBottom.y + railBottom.height).toBeLessThanOrEqual(stageTop + 1);
        await o.locator(".plan-rail li").last().scrollIntoViewIfNeeded();
        expect(await o.locator(".plan-rail li").last().isVisible()).toBe(true);
        await phoneToggle.click();
        // A cut title and crumbs keep their whole text on hover.
        const titleEl = o.locator(".topbar .crumbs .title");
        expect(await titleEl.getAttribute("title")).toBe(await titleEl.textContent());
        for (const crumb of await o.locator(".topbar .crumbs .crumb").all())
          expect(await crumb.getAttribute("title")).toBe(await crumb.textContent());
        await o.setViewportSize({ width: 1280, height: 800 });
        await o.getByRole("tab", { name: "Review" }).click();
        const card = o.locator(".rv-panel .rv-card");
        await expect
          .poll(() => card.textContent())
          .toContain(`Part of Directions overview ${tag}. Nothing is being worked on it now.`);
        expect(await card.textContent()).not.toContain("Finish and hand");
        // The set's rail says the same of the draft.
        await expect.poll(() => o.locator(".plan-rail").textContent()).toContain(`Part of Directions overview ${tag}`);
      } finally {
        await server.db.document.updateMany({
          where: { id: { in: [d.documentId, overview.id] } },
          data: { setId: null, option: null },
        });
        await server.db.document.deleteMany({ where: { id: { in: [overview.id, sibling.id] } } });
        await server.db.documentSet.deleteMany({ where: { id: set.id } });
        await server.db.agent.deleteMany({ where: { id: router.id } });
      }
    }, 90_000);
    it("a native option set shows the set bar on each option, and Choose on one rejects the other", async () => {
      const d = await server.design({
        title: "Concept A title",
        kind: "document",
        markdown: "# A\n\nx\n",
        access: "owner",
      });
      const ownerId = d.principalIds.owner;
      const b = (
        await createDocument(server.db, TEST_CIPHER, { ownerId, title: "Concept B title", markdown: "# B\n\ny\n" })
      ).id;
      const writer = await server.db.agent.create({
        data: { name: `options-${b}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId },
      });
      try {
        const set = await server.db.documentSet.create({
          data: { agentId: writer.id, ownerId, name: "landing", createdByRunId: `run-${b}` },
        });
        for (const [id, option] of [
          [d.documentId, "concept-a"],
          [b, "concept-b"],
        ] as const) {
          await server.db.document.update({ where: { id }, data: { setId: set.id, option } });
          await submitForReview(server.db, TEST_CIPHER, {
            documentId: id,
            viewer: owner(d.principalIds),
            reviewers: [ownerId],
          });
        }

        // concept-a's page: the set bar lists both options by label.
        const a = await open(d.ownerCookie, d.documentId);
        const barA = a.getByRole("navigation", { name: "Set" });
        await expect.poll(() => barA.locator(".plan-count").textContent()).toBe("landing · 0 of 2 documents approved");
        expect(await barA.locator(".plan-title").allTextContents()).toEqual(["concept-a", "concept-b"]);
        expect(await barA.locator('[aria-current="page"] .plan-title').textContent()).toBe("concept-a");
        await a.context().close();

        // concept-b's page: Choose this option, with a note; concept-a is rejected.
        const p = await open(d.ownerCookie, b);
        const bar = p.getByRole("navigation", { name: "Set" });
        await expect.poll(() => bar.locator(".plan-count").textContent()).toBe("landing · 0 of 2 documents approved");
        await p.getByRole("tab", { name: "Review" }).click();
        await p.locator(".rv-panel").getByRole("button", { name: "Choose this option" }).click();
        const step = p.locator(".rv-form");
        expect(await step.locator("h3").first().textContent()).toBe("Choose concept-b");
        expect(await step.getByRole("checkbox", { name: /concept-a/ }).isChecked()).toBe(true);
        expect(await step.locator(".ch-summary").textContent()).toBe("This approves concept-b and rejects concept-a.");
        await step.getByRole("textbox", { name: "Choice note" }).fill("cleaner layout");
        await step.getByRole("button", { name: "Approve and reject 1" }).click();
        await expect
          .poll(() => p.locator(".rv-card").first().textContent())
          .toContain("You chose concept-b. Not chosen: concept-a.");
        expect(await p.locator(".rv-card").first().textContent()).not.toContain("plan");
        // The bar follows: concept-b approved, concept-a out of the set.
        await expect.poll(() => bar.locator(".plan-count").textContent()).toBe("landing · 1 of 1 document approved");
        expect(await bar.locator(".plan-out summary").textContent()).toBe("Out of the set (1)");
        expect(await bar.locator(".plan-out .plan-state").textContent()).toBe("Done · Declined");
        const rejected = await server.db.document.findUniqueOrThrow({ where: { id: d.documentId } });
        expect(rejected).toMatchObject({ reviewState: "rejected", removedFromPlan: true });
        const ev = await server.db.documentReviewEvent.findFirstOrThrow({
          where: { documentId: d.documentId, kind: "rejected" },
        });
        expect(ev.note).toContain("cleaner layout");
        await p.context().close();
      } finally {
        await server.db.document.deleteMany({ where: { id: b } });
        await server.db.documentSet.deleteMany({ where: { agentId: writer.id } });
        await server.db.agent.delete({ where: { id: writer.id } });
      }
    }, 90_000);

    it("a work set lists its own documents beside a group of alternatives; Approve says what else is still open", async () => {
      const d = await server.design({
        title: "Loyalty epic",
        kind: "document",
        markdown: "# E\n\nx\n",
        access: "owner",
      });
      const ownerId = d.principalIds.owner;
      const make = async (title: string, body = "y") =>
        (await createDocument(server.db, TEST_CIPHER, { ownerId, title, markdown: `# ${title}\n\n${body}\n` })).id;
      // An input: outside the set, linked from one of its documents.
      const brief = await make("Feature brief");
      const cards = await make("Cards", `From the [brief](/d/${brief}).`);
      const list = await make("List");
      const writer = await server.db.agent.create({
        data: { name: `work-${cards}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId },
      });
      try {
        const set = await server.db.documentSet.create({
          data: { agentId: writer.id, ownerId, name: "Coffee Shop Loyalty", createdByRunId: `run-${cards}` },
        });
        for (const [id, option] of [
          [d.documentId, null],
          [cards, "wireframes-a"],
          [list, "wireframes-b"],
        ] as const) {
          await server.db.document.update({ where: { id }, data: { setId: set.id, option } });
        }
        await submitForReview(server.db, TEST_CIPHER, {
          documentId: d.documentId,
          viewer: owner(d.principalIds),
          reviewers: [ownerId],
        });
        const p = await open(d.ownerCookie, d.documentId);
        const bar = p.getByRole("navigation", { name: "Set" });
        await expect
          .poll(() => bar.locator(".plan-count").textContent())
          .toBe("Coffee Shop Loyalty · 0 of 3 documents approved");
        expect(await bar.locator(".plan-group-head h3").allTextContents()).toEqual([
          "Wireframes options",
          "Other documents",
          "Inputs",
        ]);
        // The input is listed, uncounted (0 of 3 above), and links to its page.
        const input = bar.locator(".plan-group").filter({ has: p.locator("h3", { hasText: "Inputs" }) });
        expect(await input.locator(".plan-title").allTextContents()).toEqual(["Feature brief"]);
        expect(await input.locator("a.plan-chip").getAttribute("href")).toMatch(new RegExp(`^/d/${brief}`));
        expect(await bar.getByRole("button", { name: "Pick wireframes" }).count()).toBe(0); // drafts: not open yet
        await p.getByRole("tab", { name: "Review" }).click();
        const panel = p.locator(".rv-panel");
        await expect
          .poll(() => panel.locator(".rv-set-note").textContent())
          .toBe(
            "Not closed yet in this set: Cards (Part of Loyalty epic) and List (Part of Loyalty epic). Approving approves only this document.",
          );
        // The epic is no one's alternative: no Choose.
        expect(await panel.getByRole("button", { name: "Choose this option" }).count()).toBe(0);
        // Opening the input from the rail keeps the set's rail, read-only, with the input marked.
        await input.locator("a.plan-chip").click();
        await p.waitForURL(new RegExp(`/d/${brief}\\?set=`));
        const kept = p.getByRole("navigation", { name: "Set" });
        await expect
          .poll(() => kept.locator(".plan-count").textContent())
          .toBe("Coffee Shop Loyalty · 0 of 3 documents approved");
        expect(await kept.locator('[aria-current="page"] .plan-title').textContent()).toBe("Feature brief");
        expect(await kept.locator(".plan-pick-open").count()).toBe(0);
        // Anything that is not a set linking this page gives no rail.
        await p.goto(`${server.origin}/d/${brief}?set=${d.documentId}`);
        await p.locator(".ProseMirror").first().waitFor();
        expect(await p.locator("nav.plan-rail").isHidden()).toBe(true);
        // A link in a set document's text to the input opens it with the set too.
        await p.goto(`${server.origin}/d/${cards}`);
        await p.locator(".ProseMirror a", { hasText: "brief" }).click({ modifiers: ["ControlOrMeta"] });
        await p.waitForURL(new RegExp(`/d/${brief}\\?set=${set.id}`));
        await expect
          .poll(() => p.locator('nav.plan-rail [aria-current="page"] .plan-title').textContent())
          .toBe("Feature brief");
        await p.context().close();
      } finally {
        await server.db.document.deleteMany({ where: { id: { in: [cards, list, brief] } } });
        await server.db.document.update({ where: { id: d.documentId }, data: { setId: null } });
        await server.db.documentSet.deleteMany({ where: { agentId: writer.id } });
        await server.db.agent.delete({ where: { id: writer.id } });
      }
    }, 90_000);

    it("the Review tab of a document with no router says review actions start nothing", async () => {
      const d = await server.design({ title: "Unrouted", kind: "document", markdown: "# U\n\nx\n", access: "comment" });
      const o = await open(d.ownerCookie, d.documentId);
      await o.getByRole("tab", { name: "Review" }).click();
      await expect
        .poll(() => o.locator(".rv-panel").textContent())
        .toContain("No router: review actions start nothing.");
    }, 90_000);

    it("a deleted comment before a reply shows as Comment deleted; deleting a thread's only comment removes it", async () => {
      const d = await server.design({
        title: "Del",
        kind: "document",
        markdown: "# D\n\nhello world\n\nsecond line\n",
        access: "comment",
      });
      const me = { kind: "principal" as const, principalId: d.principalIds.first };
      const withReply = await createThread(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: me,
        anchor: { type: "text", quote: "hello world", prefix: "", suffix: "" },
        body: "Deleted words",
      });
      await reply(server.db, TEST_CIPHER, {
        threadId: withReply.threadId,
        viewer: owner(d.principalIds),
        body: "Owner answer",
      });
      const alone = await createThread(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: me,
        anchor: { type: "text", quote: "second line", prefix: "", suffix: "" },
        body: "Only comment",
      });
      const a = await open(d.cookie, d.documentId);
      const deleteMine = async () => {
        await a.locator(".cpop [data-act=menu]").click();
        await a.getByRole("menuitem", { name: "Delete my comment" }).click();
        await a.locator(".cpop .confirm").getByRole("button", { name: "Delete" }).click();
      };

      await a.locator(".tp-row", { hasText: "Deleted words" }).click();
      await deleteMine();
      const msgs = a.locator(".cpop .msg");
      await expect.poll(() => msgs.first().textContent(), { timeout: 10_000 }).toBe("–Comment deleted");
      expect(await msgs.nth(1).textContent()).toContain("Owner answer");
      expect(await a.locator(".cpop").textContent()).not.toContain("Deleted words");
      // I started it, so Resolve is still mine to use.
      expect(await a.locator(".cpop .resolvebtn").count()).toBe(1);
      await a.locator(".cpop [data-act=close]").click();
      const row = a.locator(".tp-row", { hasText: "Owner answer" });
      expect(await row.textContent()).toContain("1 message");

      expect(await a.locator(`.comment-mark[data-comment-id="${alone.threadId}"]`).count()).toBe(1);
      await a.locator(".tp-row", { hasText: "Only comment" }).click();
      await deleteMine();
      await expect.poll(() => a.locator(".tp-row", { hasText: "Only comment" }).count(), { timeout: 10_000 }).toBe(0);
      expect(await a.locator(`.comment-mark[data-comment-id="${alone.threadId}"]`).count()).toBe(0);
      expect(await a.locator(".cpop").count()).toBe(0);
      expect(await a.locator(".tp-row").count()).toBe(1);
    }, 60_000);

    it("an outdated thread takes a reply from the page", async () => {
      const d = await server.design({
        title: "Out",
        kind: "document",
        markdown: "# O\n\nhello world\n",
        access: "comment",
      });
      const t = await createThread(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        anchor: { type: "text", quote: "hello world", prefix: "", suffix: "" },
        body: "Is this right?",
      });
      const out = await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: "# O\n\nsomething else\n",
        via: "mcp",
      });
      expect(out.reanchored).toEqual({ kept: 0, outdated: 1 });
      const a = await open(d.cookie, d.documentId);
      const row = a.locator(".tp-row", { hasText: "Is this right?" });
      await expect.poll(() => row.locator(".chip.out").count(), { timeout: 10_000 }).toBe(1);
      await row.click();
      await a.locator(".cpop textarea").fill("Still worth asking");
      await a.locator(".cpop textarea").press(SUBMIT);
      await expect.poll(() => a.locator(".cpop").textContent(), { timeout: 10_000 }).toContain("Still worth asking");
      expect(await a.locator(".cpop [role=alert]").count()).toBe(0);
      const bodies = await server.db.comment.findMany({
        where: { threadId: t.threadId },
        orderBy: { createdAt: "asc" },
      });
      expect(bodies.map((c) => c.body)).toEqual(["Is this right?", "Still worth asking"]);
    }, 90_000);

    it("force approve lists who it overrides and needs a note", async () => {
      const d = await server.design({ title: "Force", kind: "document", markdown: "# F\n\nx\n", access: "comment" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first, d.principalIds.second],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.first },
        verdict: "request_changes",
        versionNumber: 1,
      });
      const o = await open(d.ownerCookie, d.documentId);
      await o.getByRole("tab", { name: "Review" }).click();
      // A step takes focus on open, Escape cancels it, and focus goes back to the button that opened it (#721 4f).
      await o.getByRole("button", { name: "Force approve", exact: true }).click();
      const focusedLabel = () =>
        o.locator("body").evaluate((b) => {
          const a = b.ownerDocument.activeElement;
          return a?.getAttribute("aria-label") ?? a?.textContent ?? "";
        });
      await expect.poll(focusedLabel).toBe("Force approve note");
      await o.keyboard.press("Escape");
      await expect.poll(() => o.locator(".rv-form").count()).toBe(0);
      await expect.poll(focusedLabel).toBe("Force approve");
      await o.getByRole("button", { name: "Force approve", exact: true }).click();
      expect(await o.locator(".rv-pending li").allTextContents()).toEqual([
        "Ada Member has requested changes on v1",
        "Bo Member has not reviewed v1",
      ]);
      const confirm = o.locator(".rv-form").getByRole("button", { name: "Force approve", exact: true });
      expect(await confirm.isDisabled()).toBe(true);
      await o.getByRole("textbox", { name: "Force approve note" }).fill("Deadline");
      await confirm.click();
      await expect.poll(() => banner(o)).toContain("Done · Accepted (forced by Olive Owner)");
      // The pill stays short (critic round 14); the whole line, with who was overridden, is on hover.
      expect(await o.locator(".topbar .rb-text").getAttribute("title")).toBe(
        "Done · Accepted (forced by Olive Owner) · Ada Member had requested changes on v1 · Bo Member had not reviewed v1",
      );
    }, 90_000);

    it("a newer version shown live counts as read: Approve vN and Show changes since the reviewer's last verdict; a lost race keeps the note and one click approves vN", async () => {
      const d = await server.design({
        title: "Newer",
        kind: "document",
        markdown: "# N\n\nfirst\n",
        access: "comment",
      });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      const a = await open(d.cookie, d.documentId);
      await a.getByRole("tab", { name: "Review" }).click();
      const verdicts = a.locator(".rv-panel .rv-verdict");
      // The verdict row's ⓘ is 26px tall and starts folded; opening it never moves it (#721 4f, step C, R16 3.7).
      const toggle = a.getByRole("button", { name: "What the verdict buttons do" });
      await toggle.waitFor();
      const tBox = (await toggle.boundingBox())!;
      expect(Math.round(tBox.height)).toBeLessThanOrEqual(26);
      expect(await toggle.getAttribute("aria-expanded")).toBe("false");
      expect(await verdicts.locator(".rv-help-line").first().isVisible()).toBe(false);
      await toggle.click();
      await expect.poll(() => toggle.getAttribute("aria-expanded")).toBe("true");
      expect(await verdicts.locator(".rv-help-line").first().isVisible()).toBe(true);
      expect(Math.abs((await toggle.boundingBox())!.y - tBox.y)).toBeLessThanOrEqual(1);
      await toggle.click();
      // A reason typed in the labelled note box is sent at once with Request changes (#721 RQ).
      await verdicts.getByLabel("Your note (optional): sent with your verdict").fill("Say why");
      await verdicts.getByRole("button", { name: "Request changes on v1" }).click();
      await expect.poll(() => banner(a)).toContain("changes requested · v1");
      expect(await verdicts.getByRole("group", { name: "What needs to change?" }).count()).toBe(0);
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: "# N\n\nsecond\n",
        via: "mcp",
      });
      // The page shows v2 in place, so the verdicts are on it: no Review v2 step.
      await expect.poll(() => shownVersion(a)).toBe("v2");
      await expect
        .poll(() => verdicts.locator("button:not(.rv-explain-toggle)").allTextContents())
        .toEqual(["Approve v2", "Request changes on v2", "Show changes since v1"]);
      expect(await banner(a)).not.toContain("was published while you were reviewing");
      await verdicts.getByRole("button", { name: "Show changes since v1" }).click();
      await expect.poll(() => a.locator(".vbar").textContent()).toContain("Viewing v2 (latest) — changes since v1");
      expect(await a.locator(".vbar").getByRole("button", { name: "Back to latest" }).count()).toBe(0);
      await a.locator(".vbar").getByRole("button", { name: "Done" }).click();
      await expect.poll(() => a.locator(".vbar").isVisible()).toBe(false);

      // Lose the race: no live events reach this page, a v3 lands, then the reviewer approves v2.
      await a.route("**/events", (r) => r.abort());
      await a.reload();
      await expect.poll(() => banner(a)).toContain("v2");
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: "# N\n\nthird\n",
        via: "mcp",
      });
      await a.getByRole("tab", { name: "Review" }).click();
      await a
        .getByRole("textbox", { name: "Your note (optional): sent with your verdict" })
        .first()
        .fill("Keep this note");
      await a.getByRole("button", { name: "Approve v2", exact: true }).click();
      await expect
        .poll(() => banner(a))
        .toContain("v3 was published just before your approval, so it wasn't recorded. Here's what changed.");
      await expect.poll(() => a.locator(".vbar").textContent()).toContain("Viewing v3 (latest) — changes since v2");
      expect(
        await a.getByRole("textbox", { name: "Your note (optional): sent with your verdict" }).first().inputValue(),
      ).toBe("Keep this note");
      await a.getByRole("button", { name: "Approve v3" }).first().click();
      await expect.poll(() => banner(a)).toContain("Done · Accepted · v3");
      const row = await server.db.documentReviewer.findFirstOrThrow({ where: { documentId: d.documentId } });
      expect([row.verdict, row.versionNumber, row.note]).toEqual(["approved", 3, "Keep this note"]);
    }, 90_000);

    it("a newer version the page cannot show (a conflict holds unsaved edits): Review vN shows the changes", async () => {
      const d = await server.design({ title: "Held", kind: "document", markdown: "# H\n\nfirst\n", access: "write" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const a = await context.newPage();
      // The reviewer's own edit is refused as stale: the page keeps it and stops taking new versions in place.
      await a.route(
        (url) => url.pathname.startsWith("/d/api/"),
        (route) =>
          route.request().method() === "PUT"
            ? route.fulfill({
                status: 409,
                contentType: "application/json",
                body: JSON.stringify({ error: "document_version_conflict" }),
              })
            : route.fallback(),
      );
      await a.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => editable(a), { timeout: 20_000 }).toBe("true");
      await a.locator(".editor .ProseMirror p").click();
      await a.keyboard.press("End");
      await a.keyboard.type(" mine");
      await expect.poll(() => editable(a), { timeout: 10_000 }).toBe("false");
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: "# H\n\nsecond\n",
        via: "mcp",
      });
      await expect.poll(() => banner(a)).toContain("v2 was published while you were reviewing v1");
      expect(await shownVersion(a)).toBe("v1");
      await a.getByRole("tab", { name: "Review" }).click();
      expect(await a.locator(".rv-panel .rv-verdict").getByRole("button").allTextContents()).toEqual(["Review v2"]);
      await a.getByRole("button", { name: "Review v2" }).click();
      await expect.poll(() => a.locator(".vbar").textContent()).toContain("Viewing v2 — changes since v1");
      await context.close();
    }, 90_000);

    it("a Markdown save refused as locked keeps the edits unsaved: no retry on a timer, the next edit saves them", async () => {
      const d = await server.design({ title: "Lock", kind: "document", markdown: "# L\n\nfirst\n", access: "write" });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      // The first save is refused as locked (approved and reopened inside one save cycle).
      let refused = 0;
      await page.route(
        (url) => url.pathname.startsWith("/d/api/"),
        async (route) => {
          if (route.request().method() === "PUT" && refused === 0) {
            refused += 1;
            return route.fulfill({
              status: 409,
              contentType: "application/json",
              body: JSON.stringify({ error: "document_locked" }),
            });
          }
          return route.fallback();
        },
      );
      const puts: string[] = [];
      page.on("request", (r) => r.method() === "PUT" && puts.push(r.postData() ?? ""));
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => editable(page), { timeout: 20_000 }).toBe("true");
      const save = () => page.locator(".save").textContent();
      await page.locator(".editor .ProseMirror p").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" one");
      await expect.poll(() => refused, { timeout: 10_000 }).toBe(1);
      await expect.poll(() => save()).toBe("Unsaved changes");
      await page.waitForTimeout(2500);
      expect(puts.length).toBe(1);
      await page.keyboard.type(" two");
      await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(2);
      expect(puts[1]).toContain("first one two");
      await expect.poll(() => save(), { timeout: 10_000 }).toBe("Saved");
      await context.close();
    }, 90_000);

    it("a Markdown page approved while typing saves nothing while locked; after a reopen the edits wait for the next edit", async () => {
      const d = await server.design({ title: "Lock", kind: "document", markdown: "# L\n\nfirst\n", access: "write" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.second],
      });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      const puts: string[] = [];
      page.on("request", (r) => r.method() === "PUT" && puts.push(r.postData() ?? ""));
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => editable(page), { timeout: 20_000 }).toBe("true");
      const save = () => page.locator(".save").textContent();
      await page.locator(".editor .ProseMirror p").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" one");
      // The approval lands inside the save delay, while the edit is still unsaved.
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      await expect.poll(() => save()).toBe("Read only: approved · unsaved changes");
      await page.waitForTimeout(2500);
      expect(puts).toEqual([]);

      await reopenDocument(server.db, TEST_CIPHER, { documentId: d.documentId, viewer: owner(d.principalIds) });
      await expect.poll(() => save()).toBe("Unsaved changes");
      // The reopen's v2 is a copy of v1: the page moves to it and keeps the edits.
      await expect.poll(() => shownVersion(page)).toBe("v2");
      expect(await page.getByText("This document changed").isVisible()).toBe(false);
      await page.waitForTimeout(2500);
      expect(puts).toEqual([]);
      await page.locator(".editor .ProseMirror p").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" two");
      await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(1);
      expect(puts[0]).toContain("first one two");
      expect(JSON.parse(puts[0]).baseNumber).toBe(2);
      await expect.poll(() => save(), { timeout: 10_000 }).toBe("Saved");
      await context.close();
    }, 90_000);

    it("an approved document offers no Restore; reopening gives each viewer back their own save state", async () => {
      const d = await server.design({ title: "Lock", kind: "document", markdown: "# L\n\nfirst\n", access: "comment" });
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        markdown: "# L\n\nsecond\n",
        via: "mcp",
      });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      const save = (p: Page) => p.locator(".save").textContent();
      const o = await open(d.ownerCookie, d.documentId);
      const a = await open(d.cookie, d.documentId);
      expect(await save(o)).toBe("Saved");
      // A requested reviewer with comment access can give a verdict: "Reviewer" (#721 CO); someone else, "Comment only".
      expect(await save(a)).toBe("Reviewer");
      const other = await open(d.secondCookie, d.documentId);
      expect(await save(other)).toBe("Comment only");
      await other.context().close();
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.first },
        verdict: "approve",
        versionNumber: 2,
      });
      await expect.poll(() => save(o)).toBe("Read only: approved");
      await expect.poll(() => save(a)).toBe("Read only: approved");
      // Opened while approved: the same text from the start.
      const later = await open(d.secondCookie, d.documentId);
      expect(await save(later)).toBe("Read only: approved");
      await later.context().close();
      const viewV1 = async (rows: number) => {
        await o.getByRole("tab", { name: "History" }).click();
        await expect.poll(() => o.locator(".ed-row").count()).toBe(rows);
        await o.locator(".ed-row").last().click();
        await expect.poll(() => o.locator(".vbar").textContent()).toContain("Viewing v1");
      };
      await viewV1(2);
      expect(await o.getByRole("button", { name: "Restore this version" }).count()).toBe(0);
      await o.getByRole("button", { name: "Back to latest" }).click();

      await reopenDocument(server.db, TEST_CIPHER, { documentId: d.documentId, viewer: owner(d.principalIds) });
      await expect.poll(() => save(o)).toBe("Saved");
      await expect.poll(() => save(a)).toBe("Reviewer");
      // The reopen's copy of v2 is the newest row; v2 stays in the list as the approved version.
      await viewV1(3);
      expect(await o.locator(".ed-row").first().textContent()).toContain("Reopened for review from v2");
      expect(await o.getByRole("button", { name: "Restore this version" }).count()).toBe(1);
    }, 90_000);

    it("an approved design opens read-only: no Style tab, no save, Send hidden, comments still work", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      // Linked, so it could be sent to an agent: only the lock hides Send.
      await server.db.document.update({
        where: { id: d.documentId },
        data: { repository: "acme/web", path: "designs/coffee", baseRef: "main" },
      });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.first },
        verdict: "approve",
        versionNumber: 1,
      });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      const puts: string[] = [];
      page.on("request", (r) => r.method() === "PUT" && puts.push(r.url()));
      await page.goto(`${server.origin}/d/${d.documentId}`);
      const h1 = page.frameLocator(CANVAS).locator("h1").first();
      await expect.poll(() => h1.textContent(), { timeout: 20_000 }).toMatch(/\S/);
      expect(await banner(page)).toContain("Done · Accepted · v1");
      // Opened approved: the lock banner says so from the start (no agent is linked by name here).
      expect(await page.locator(".lock-banner").textContent()).toBe(
        "Done · Accepted (v1). It's locked, so it can't be edited. Reopen for review to make changes." +
          // What Reopen does (#721 RO), on its own line.
          (await reopenLine(d.documentId, d.principalIds)),
      );
      expect(await page.locator(".reopen-banner").isVisible()).toBe(false);
      expect(await page.locator("[data-tab=style]").isVisible()).toBe(false);
      // Comment in the top bar is never filled (#721 D3).
      expect((await page.locator('.topbar button[data-action="comment"]').getAttribute("class")) ?? "").not.toContain(
        "primary",
      );
      await h1.dblclick();
      await page.keyboard.type("x");
      await page.waitForTimeout(2500);
      expect(puts).toEqual([]);
      expect(await page.locator("[data-tab=review]").isVisible()).toBe(true);
      // A comment can still be posted, and the composer offers no Send to agent.
      await page.locator(".save").click();
      await page.keyboard.press("c");
      const created = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/threads"));
      await h1.click();
      await expect.poll(() => page.locator(".cpop textarea").count()).toBe(1);
      expect(await page.locator(".cpop label", { hasText: "Send to agent" }).isVisible()).toBe(false);
      await page.locator(".cpop textarea").fill("Looks good");
      await page.locator(".cpop textarea").press(SUBMIT);
      expect((await created).status()).toBe(201);
      await expect.poll(() => page.locator(".pin").count(), { timeout: 10_000 }).toBeGreaterThan(0);
      // Opened read-only, then reopened: a reload is needed to edit it.
      await page.keyboard.press("Escape");
      await reopenDocument(server.db, TEST_CIPHER, { documentId: d.documentId, viewer: owner(d.principalIds) });
      await expect
        .poll(() => page.locator(".reopen-banner").textContent(), { timeout: 10_000 })
        .toBe("This design was reopened for review. Reload to edit it. Reload");
      expect(await page.locator(".reopen-banner button", { hasText: "Reload" }).isVisible()).toBe(true);
      expect(await page.locator(".lock-banner").isVisible()).toBe(false);
      expect(await page.locator(".version").textContent()).toBe("design · v2");
      await context.close();
    }, 90_000);

    it("a design approved while open is read-only in place; the state word follows; reopening saves nothing on its own", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.second],
      });
      const page = await (async () => {
        const context = await browser.newContext();
        await context.addCookies([d.cookie]);
        return context.newPage();
      })();
      const puts: string[] = [];
      page.on("request", (r) => r.method() === "PUT" && puts.push(r.url()));
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => page.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      const canvas = page.frameLocator(CANVAS);
      const h1 = canvas.locator("h1").first();
      const before = await h1.textContent();
      const h1s = await canvas.locator("h1").count();
      // Typing in the heading when the approval lands.
      await h1.dblclick();
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      const save = () => page.locator(".save").textContent();
      await expect.poll(() => save()).toBe("Read only: approved");
      // Locked live looks like locked at load: no undo or redo, no Layers.
      expect(await page.getByRole("button", { name: "Undo" }).isVisible()).toBe(false);
      expect(await page.getByRole("heading", { name: "Layers" }).isVisible()).toBe(false);
      // The canvas takes no edits: typing (on, and after a new double click), then deleting the selected element.
      await page.keyboard.type("x");
      await h1.dblclick();
      await page.keyboard.type("x");
      await h1.click();
      // Selected while locked: its toolbar keeps no move, copy or delete.
      const moveTool = page.locator(".gjs-toolbar .gjs-toolbar-item.gjs-no-touch-actions");
      await expect.poll(() => page.locator(".gjs-toolbar [title=Comment]").count()).toBe(1);
      expect(await moveTool.count()).toBe(0);
      await page.keyboard.press("Delete");
      await page.keyboard.press("Backspace");
      expect(await h1.textContent()).toBe(before);
      expect(await canvas.locator("h1").count()).toBe(h1s);
      // The canvas still scrolls and takes comments: the pin mode starts.
      await page.locator(".save").click();
      await page.keyboard.press("c");
      await expect.poll(() => page.getByText("Click anything on the board to comment").isVisible()).toBe(true);
      await page.keyboard.press("Escape");

      // Archived, then back to approved: the word follows each state.
      await setArchived(server.db, { documentId: d.documentId, viewer: owner(d.principalIds), archived: true });
      await expect.poll(() => save()).toBe("Read only: archived");
      await setArchived(server.db, { documentId: d.documentId, viewer: owner(d.principalIds), archived: false });
      await expect.poll(() => save()).toBe("Read only: approved");

      // Reopened: v2, a copy of v1, editable again, and nothing was published on a timer.
      await reopenDocument(server.db, TEST_CIPHER, { documentId: d.documentId, viewer: owner(d.principalIds) });
      await expect.poll(() => save()).toBe("Saved");
      await expect.poll(() => page.locator(".version").textContent()).toBe("design · v2");
      expect(await page.getByText("This design changed.").isVisible()).toBe(false);
      expect(await page.locator(".lock-banner").isVisible()).toBe(false);
      expect(await page.locator(".reopen-banner").isVisible()).toBe(false);
      expect(await page.getByRole("button", { name: "Undo" }).isVisible()).toBe(true);
      await page.waitForTimeout(2500);
      expect(puts).toEqual([]);
      expect(await h1.textContent()).toBe(before);
      // The element selected while locked gets its full toolbar back: move, copy and delete, and 💬.
      await h1.click();
      await expect.poll(() => moveTool.count()).toBe(1);
      expect(await page.locator(".gjs-toolbar .gjs-toolbar-item").count()).toBe(5);
      expect(await page.locator(".gjs-toolbar [title=Comment]").count()).toBe(1);
      // The next edit saves.
      await h1.dblclick();
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await page.locator(".save").click();
      await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(1);
      // Saved over the reopen's v2.
      await expect.poll(() => page.locator(".version").textContent(), { timeout: 10_000 }).toBe("design · v3");
      await page.context().close();
    }, 90_000);

    it("a save refused as locked, when the refetch finds it open again, keeps the edits unsaved until the next edit", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      // The first save is refused as locked (approved and reopened inside one save cycle).
      let refused = 0;
      await page.route(
        (url) => url.pathname.startsWith("/d/api/"),
        async (route) => {
          if (route.request().method() === "PUT" && refused === 0) {
            refused += 1;
            return route.fulfill({
              status: 409,
              contentType: "application/json",
              body: JSON.stringify({ error: "document_locked" }),
            });
          }
          return route.fallback();
        },
      );
      const puts: string[] = [];
      page.on("request", (r) => r.method() === "PUT" && puts.push(r.url()));
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => page.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      const h1 = page.frameLocator(CANVAS).locator("h1").first();
      await h1.dblclick();
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await page.locator(".save").click();
      const save = () => page.locator(".save").textContent();
      await expect.poll(() => refused, { timeout: 10_000 }).toBe(1);
      await expect.poll(() => save()).toBe("Unsaved changes");
      await page.waitForTimeout(2500);
      expect(puts.length).toBe(1);
      await h1.dblclick();
      await page.keyboard.press("End");
      await page.keyboard.type("?");
      await page.locator(".save").click();
      await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(2);
      await expect.poll(() => save(), { timeout: 10_000 }).toBe("Saved");
      await context.close();
    }, 90_000);

    it("a design's Show changes since vM shows the boards changed since the reviewer's last verdict, not just the last step", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "comment" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.first],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.first },
        verdict: "request_changes",
        versionNumber: 1,
      });
      const page = await open(d.cookie, d.documentId);
      const menu = files()["boards/menu.html"].replace("</body>", "<p>v2</p></body>");
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        files: { ...files(), "boards/menu.html": menu },
        via: "mcp",
      });
      const home = files()["boards/home.html"].replace("</body>", "<p>v3</p></body>");
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        files: { ...files(), "boards/menu.html": menu, "boards/home.html": home },
        via: "mcp",
      });
      // The boards show v3 in place: the verdicts are on it, with the changes since the reviewer's v1 a click away.
      await expect.poll(() => page.locator(".badge.version").textContent()).toBe("design · v3");
      await page.getByRole("tab", { name: "Review" }).click();
      const verdicts = page.locator(".rv-panel .rv-verdict");
      await expect
        .poll(() => verdicts.locator("button:not(.rv-explain-toggle)").allTextContents())
        .toEqual(["Approve v3", "Request changes on v3", "Show changes since v1"]);
      expect(await banner(page)).not.toContain("was published while you were reviewing");
      await verdicts.getByRole("button", { name: "Show changes since v1" }).click();
      await expect.poll(() => page.locator(".vbar").textContent()).toContain("Viewing v3 (latest) — changes since v1");
      expect(await page.locator(".vbar").getByRole("button", { name: "Done" }).count()).toBe(1);
      const changed = page.locator(".vv-boards [data-changed]");
      expect(await changed.evaluateAll((els) => els.map((e) => e.getAttribute("data-board")))).toEqual([
        "home",
        "menu",
      ]);
      await page.context().close();
    }, 90_000);

    it("a design's edits from before a lock survive a reopen and a newer version: the changed banner shows", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.second],
      });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      // While `held` is set, the page's refetches wait, so one refetch sees the reopen and the new version together.
      let release: () => void = () => undefined;
      let held: Promise<void> | null = null;
      await page.route(
        (url) => url.pathname === `/d/api/${d.documentId}`,
        async (route) => {
          if (route.request().method() === "GET" && held) await held;
          return route.fallback();
        },
      );
      const puts: string[] = [];
      page.on("request", (r) => r.method() === "PUT" && puts.push(r.url()));
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => page.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      const h1 = page.frameLocator(CANVAS).locator("h1").first();
      // Still typing (nothing is saved while text is being edited) when the approval lands.
      await h1.dblclick();
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      const save = () => page.locator(".save").textContent();
      await expect.poll(() => save()).toBe("Read only: approved · unsaved changes");
      // Let the autosave timer armed by the typing run out while the design is locked, as the test above
      // does: a timer still pending at the reopen could save the old edits over the version the page is
      // about to be told about, and the page would show a conflict instead of "Unsaved changes".
      await page.waitForTimeout(2500);
      expect(puts).toEqual([]);
      const typed = await h1.textContent();
      expect(typed).toContain("!");

      held = new Promise<void>((r) => (release = r));
      await reopenDocument(server.db, TEST_CIPHER, { documentId: d.documentId, viewer: owner(d.principalIds) });
      const home = files()["boards/home.html"].replace("</body>", "<p>v2</p></body>");
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        files: { ...files(), "boards/home.html": home },
        via: "mcp",
      });
      await page.waitForTimeout(500);
      held = null;
      release();
      await expect.poll(() => page.getByText("This design changed.").isVisible()).toBe(true);
      await expect.poll(() => save()).toBe("Unsaved changes");
      expect(await h1.textContent()).toBe(typed);
      expect(await page.locator(".version").textContent()).toBe("design · v1");
      expect(puts).toEqual([]);
      await context.close();
    }, 90_000);

    it("a design's edits from before a lock survive a reopen: the page moves to the copy and saves over it", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.second],
      });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      const puts: string[] = [];
      page.on("request", (r) => r.method() === "PUT" && puts.push(r.postData() ?? ""));
      // Saves wait here until the lock and the reopen are seen, so an autosave cannot land before the approval.
      let releaseSaves: () => void = () => undefined;
      const savesHeld = new Promise<void>((r) => (releaseSaves = r));
      await page.route(
        (url) => url.pathname === `/d/api/${d.documentId}`,
        async (route) => {
          if (route.request().method() === "PUT") await savesHeld;
          return route.fallback();
        },
      );
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => page.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      const h1 = page.frameLocator(CANVAS).locator("h1").first();
      await h1.dblclick();
      await page.keyboard.press("End");
      await page.keyboard.type("!");
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      const save = () => page.locator(".save").textContent();
      await expect.poll(() => save()).toBe("Read only: approved · unsaved changes");
      await reopenDocument(server.db, TEST_CIPHER, { documentId: d.documentId, viewer: owner(d.principalIds) });
      await expect.poll(() => page.locator(".version").textContent()).toBe("design · v2");
      await expect.poll(() => save()).toBe("Unsaved changes");
      expect(await page.getByText("This design changed.").isVisible()).toBe(false);
      expect(puts).toEqual([]);
      releaseSaves();
      // The next edit saves the waiting edits over v2.
      await h1.dblclick();
      await page.keyboard.press("End");
      await page.keyboard.type("?");
      await page.locator(".save").click();
      await expect.poll(() => puts.length, { timeout: 10_000 }).toBe(1);
      expect(JSON.parse(puts[0]).baseNumber).toBe(2);
      await expect.poll(() => page.locator(".version").textContent(), { timeout: 10_000 }).toBe("design · v3");
      await context.close();
    }, 90_000);

    it("a design approved while open stops saving and the lock banner says why, with Reopen for review and no Reload", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.second],
      });
      const context = await browser.newContext();
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect.poll(() => page.locator("[data-fidelity-done]").count(), { timeout: 20_000 }).toBe(1);
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 1,
      });
      await expect
        .poll(() => page.locator(".lock-banner").textContent())
        .toBe(
          "Done · Accepted (v1). It's locked, so it can't be edited. Reopen for review to make changes." +
            (await reopenLine(d.documentId, d.principalIds)),
        );
      expect(await page.locator(".lock-banner button").allTextContents()).toEqual(["Reopen for review"]);
      expect(await page.locator(".reopen-banner").isVisible()).toBe(false);
      expect(await page.locator("[data-tab=style]").isVisible()).toBe(false);
      await context.close();
    }, 90_000);

    it("an approved design's History offers no Restore", async () => {
      const d = await server.design({ title: "Coffee", files: files(), access: "write" });
      const home = files()["boards/home.html"].replace("</body>", "<p>v2</p></body>");
      await publishVersion(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        files: { ...files(), "boards/home.html": home },
        via: "mcp",
      });
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: owner(d.principalIds),
        reviewers: [d.principalIds.second],
      });
      await reviewDocument(server.db, TEST_CIPHER, {
        documentId: d.documentId,
        viewer: { kind: "principal", principalId: d.principalIds.second },
        verdict: "approve",
        versionNumber: 2,
      });
      const page = await open(d.cookie, d.documentId);
      expect(await page.locator(".save").textContent()).toBe("Read only: approved");
      await page.locator("[data-tab=history]").click();
      await page.locator('.tp-row[data-version="1"]').click();
      await expect.poll(() => page.locator(".vbar").textContent()).toContain("Viewing v1");
      expect(await page.getByRole("button", { name: "Restore this version" }).count()).toBe(0);
      await page.context().close();
    }, 90_000);

    it("a writer's Share copies a comment link on the document and design pages; a commenter has no Share", async () => {
      const COPIED = "Comment link copied. Anyone with it can read and comment for 14 days.";
      const doc = await server.design({ title: "Share", kind: "document", markdown: "# S\n\nx\n", access: "write" });
      const design = await server.design({ title: "Coffee", files: files(), access: "write" });
      for (const d of [doc, design]) {
        const context = await browser.newContext({ permissions: ["clipboard-read", "clipboard-write"] });
        await context.addCookies([d.cookie]);
        const page = await context.newPage();
        await page.goto(`${server.origin}/d/${d.documentId}`);
        await expect
          .poll(() => page.locator(".review-banner .rb-text").getAttribute("title"), { timeout: 20_000 })
          .toMatch(/v\d/);
        await page.locator(".topbar").getByRole("button", { name: "Share" }).click();
        await expect.poll(() => page.locator(".share-note").textContent()).toBe(COPIED);
        const copied = await page.evaluate<string>("navigator.clipboard.readText()");
        expect(copied).toMatch(new RegExp(`^${server.origin}/s/[A-Za-z0-9_-]{43}$`));
        const row = await server.db.documentShareLink.findFirstOrThrow({ where: { documentId: d.documentId } });
        expect([row.permission, row.createdById]).toEqual(["comment", d.principalIds.first]);
        // The link is never put in the page's URL or storage.
        expect(page.url()).not.toContain("/s/");
        const stored = await page.evaluate(
          () => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }),
        );
        expect(stored).not.toContain(copied.split("/s/")[1]);
        await context.close();
      }
      const c = await server.design({ title: "NoShare", kind: "document", markdown: "# N\n\nx\n", access: "comment" });
      const page = await open(c.cookie, c.documentId);
      expect(await page.locator(".topbar").getByRole("button", { name: "Share" }).count()).toBe(0);
      await page.context().close();
    }, 90_000);

    it("opens links: a click edits, the card and ⌘/Ctrl-click open; a document link opens on a click; Wardby pages in this tab, others in a new one", async () => {
      const d = await server.design({
        title: "Links",
        kind: "document",
        markdown:
          "# L\n\n[the site](https://example.com/x) is first,  \n[the wireframes](/d/elsewhere) is on the line under it.\n",
        access: "write",
      });
      const context = await browser.newContext();
      await context.addInitScript(() => {
        // Runs in the page: record window.open instead of opening a tab.
        const w = globalThis as unknown as { opened: string[]; open: (url?: string) => null };
        w.opened = [];
        w.open = (url?: string) => {
          w.opened.push(String(url));
          return null;
        };
      });
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect
        .poll(() => page.locator(".review-banner .rb-text").getAttribute("title"), { timeout: 20_000 })
        .toMatch(/v\d/);
      expect(await page.locator(".editor .ProseMirror").getAttribute("contenteditable")).toBe("true");
      const local = page.locator(".editor .ProseMirror a", { hasText: "the wireframes" });
      const site = page.locator(".editor .ProseMirror a", { hasText: "the site" });

      // A plain click on another site's link places the cursor: the page stays, and the card shows where it goes.
      await site.click();
      expect(new URL(page.url()).pathname).toBe(`/d/${d.documentId}`);
      const card = page.locator(".link-card");
      await expect.poll(() => card.isVisible()).toBe(true);
      expect(await card.locator(".link-card-href").textContent()).toBe("https://example.com/x");
      expect(await card.getByRole("link", { name: "Open" }).getAttribute("rel")).toBe("noopener noreferrer");

      // Another site opens in a new tab, without an opener.
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      await site.click({ modifiers: [mod] });
      await expect
        .poll(() => page.evaluate(() => (globalThis as unknown as { opened: string[] }).opened))
        .toEqual(["https://example.com/x"]);

      // A link to another document opens on a plain click even while editing (#721 E14), in this tab: right after a
      // Cmd/Ctrl-click (which leaves a node selection), and with the card shown over it.
      await site.click();
      await expect.poll(() => card.isVisible()).toBe(true);
      const [cardBox, localBox] = [await card.boundingBox(), await local.boundingBox()];
      expect(cardBox!.y + cardBox!.height).toBeGreaterThan(localBox!.y);
      expect(cardBox!.y).toBeLessThan(localBox!.y + localBox!.height);
      await site.click({ modifiers: [mod] });
      await local.click({ position: { x: 4, y: localBox!.height / 2 } });
      await expect.poll(() => new URL(page.url()).pathname).toBe("/d/elsewhere");
      await context.close();
    }, 90_000);

    it("when the clipboard refuses, Share shows the link in a read-only box with Copy", async () => {
      const d = await server.design({ title: "Box", kind: "document", markdown: "# B\n\nx\n", access: "write" });
      const context = await browser.newContext();
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: () => Promise.reject(new Error("denied")) },
        });
      });
      await context.addCookies([d.cookie]);
      const page = await context.newPage();
      await page.goto(`${server.origin}/d/${d.documentId}`);
      await expect
        .poll(() => page.locator(".review-banner .rb-text").getAttribute("title"), { timeout: 20_000 })
        .toMatch(/v\d/);
      await page.locator(".topbar").getByRole("button", { name: "Share" }).click();
      const field = page.getByRole("textbox", { name: "Comment link" });
      await expect.poll(() => field.inputValue()).toMatch(/\/s\/[A-Za-z0-9_-]{43}$/);
      expect(await field.getAttribute("readonly")).not.toBeNull();
      expect(await page.locator(".share-note").getByRole("button", { name: "Copy" }).count()).toBe(1);
      // Escape closes the box, and the link goes with it.
      await page.keyboard.press("Escape");
      await expect.poll(() => page.locator(".share-note").isVisible()).toBe(false);
      expect(await page.getByRole("textbox", { name: "Comment link" }).count()).toBe(0);
      await context.close();
    }, 90_000);
    /** A linked set: agent, an issue, a set holding `title`, and a run that created it (status as given). */
    const linked = async (
      title: string,
      opts: { kind?: "document" | "design"; runStatus?: "running" | "pending" | "failed" | null } = {},
    ) => {
      const kind = opts.kind ?? "document";
      const d = await server.design({
        title,
        kind: kind === "document" ? "document" : undefined,
        ...(kind === "document" ? { markdown: `# ${title}\n` } : { files: files() }),
        access: "owner",
      });
      const db = server.db;
      const key = `CR${Math.random()
        .toString(36)
        .slice(2, 7)
        .toUpperCase()
        .replace(/[^A-Z]/g, "X")}`;
      const agent = await db.agent.create({
        data: {
          name: `pm-${key.toLowerCase()}`,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: d.principalIds.owner,
        },
      });
      const set = await db.documentSet.create({
        data: { agentId: agent.id, ownerId: d.principalIds.owner, name: "Stories" },
        select: { id: true },
      });
      const item = await db.workItem.create({
        data: { provider: "jira", key: `${key}-1`, scopeKey: key, title: "Lead-to-cash" },
      });
      await db.workIssueLink.create({ data: { workItemId: item.id, setId: set.id, source: "person" } });
      await db.document.update({ where: { id: d.documentId }, data: { setId: set.id, agentId: agent.id } });
      if (opts.runStatus) {
        const r = await db.run.create({
          data: {
            agentId: agent.id,
            status: opts.runStatus,
            trigger: "manual",
            startedAt: new Date(Date.now() - 4 * 60_000),
          },
        });
        await db.documentVersion.updateMany({ where: { documentId: d.documentId }, data: { runId: r.id } });
      }
      const extraSets: string[] = [];
      const cleanup = async () => {
        await db.document.deleteMany({ where: { OR: [{ id: d.documentId }, { setId: { in: extraSets } }] } });
        await db.workIssueLink.deleteMany({ where: { workItemId: item.id } });
        await db.documentSet.deleteMany({ where: { id: { in: [set.id, ...extraSets] } } });
        await db.run.deleteMany({ where: { agentId: agent.id } });
        await db.workItem.deleteMany({ where: { scopeKey: key } });
        await db.agent.deleteMany({ where: { id: agent.id } });
      };
      return { d, key, agentId: agent.id, setId: set.id, itemId: item.id, extraSets, cleanup };
    };
    const trail = (p: Page) =>
      p.locator(".topbar .crumbs a").evaluateAll((as) => as.map((a) => [a.textContent, a.getAttribute("href")]));

    it("a document in a linked set shows Work / project / set / title with working links, and the working bar", async () => {
      const x = await linked("Story: quote", { runStatus: "running" });
      try {
        const p = await open(x.d.cookie, x.d.documentId);
        expect(await trail(p)).toEqual([
          ["Work", "/d/"],
          [`${x.key}-1 Lead-to-cash`, `/d/?issue=jira:${x.key}-1`],
          ["Stories", `/d/?issue=jira:${x.key}-1#stage-${x.setId}`],
        ]);
        expect(await p.locator(".topbar .crumbs .title").textContent()).toBe("Story: quote");
        // The working bar's own status region (the pill beside the title says the state, "Being written", too).
        const bar = p.locator(".working-bar-host[role=status]");
        expect(await bar.textContent()).toMatch(/^Being written · started [34] min ago$/);
        await p.locator(".topbar .crumbs a", { hasText: "Work" }).click();
        await p.waitForURL(/\/d\/$/);
        await p.context().close();
      } finally {
        await x.cleanup();
      }
    }, 90_000);

    const barCount = (p: Page) => p.locator(".working-bar").count();
    /** Ends the set's run, publishes a version (the page's live stream refetches), and the bar goes without a reload;
     *  a new run's version brings it back. */
    const liveBar = async (
      x: Awaited<ReturnType<typeof linked>>,
      p: Page,
      publish: (runId?: string) => Promise<void>,
    ) => {
      expect(await barCount(p)).toBe(1);
      await server.db.run.updateMany({
        where: { agentId: x.agentId },
        data: { status: "succeeded", finishedAt: new Date() },
      });
      await publish();
      await expect.poll(() => barCount(p), { timeout: 15_000 }).toBe(0);
      const next = await server.db.run.create({ data: { agentId: x.agentId, status: "running", trigger: "manual" } });
      await publish(next.id);
      await expect.poll(() => barCount(p), { timeout: 15_000 }).toBe(1);
    };

    it("the document page's bar follows live events without a reload", async () => {
      const x = await linked("Story: live", { runStatus: "running" });
      try {
        const p = await open(x.d.cookie, x.d.documentId);
        let n = 1;
        await liveBar(x, p, async (runId) => {
          n += 1;
          await publishVersion(server.db, TEST_CIPHER, {
            documentId: x.d.documentId,
            markdown: `# Story: live\n\nedit ${n}\n`,
            via: "agent",
            ...(runId ? { runId } : {}),
          });
        });
        await p.context().close();
      } finally {
        await x.cleanup();
      }
    }, 90_000);

    it("a design shows the same trail, and its bar follows live events without a reload", async () => {
      const x = await linked("Concept B", { kind: "design", runStatus: "running" });
      try {
        const p = await open(x.d.cookie, x.d.documentId);
        expect(await trail(p)).toEqual([
          ["Work", "/d/"],
          [`${x.key}-1 Lead-to-cash`, `/d/?issue=jira:${x.key}-1`],
          ["Stories", `/d/?issue=jira:${x.key}-1#stage-${x.setId}`],
        ]);
        let n = 1;
        await liveBar(x, p, async (runId) => {
          n += 1;
          const next = files();
          next["boards/about.html"] = next["boards/about.html"].replace("</h1>", ` ${n}</h1>`);
          await publishVersion(server.db, TEST_CIPHER, {
            documentId: x.d.documentId,
            files: next,
            via: "agent",
            ...(runId ? { runId } : {}),
          });
        });
        await p.context().close();
      } finally {
        await x.cleanup();
      }
    }, 90_000);

    it("a share-link guest sees only the title; ?set= never replaces a document's own stage; a phone folds the middle", async () => {
      const x = await linked("Story: ctx");
      try {
        const shared = await server.design({
          title: "Guest view",
          kind: "document",
          markdown: "# G\n",
          access: "owner",
          share: "view",
        });
        const guestCtx = await browser.newContext();
        const g = await guestCtx.newPage();
        await g.goto(`${server.origin}${shared.sharePath}`);
        await g.locator(".topbar .crumbs .title").waitFor({ timeout: 20_000 });
        expect(await g.locator(".topbar .crumbs a").count()).toBe(0);
        expect(await g.locator(".working-bar").count()).toBe(0);
        await guestCtx.close();

        // Opened from another set's rail, a document in a set of its own still names its own stage (#721 R16 P10).
        const other = await server.db.documentSet.create({
          data: { agentId: x.agentId, ownerId: x.d.principalIds.owner, name: "Elsewhere" },
          select: { id: true },
        });
        x.extraSets.push(other.id);
        await createDocument(server.db, TEST_CIPHER, {
          ownerId: x.d.principalIds.owner,
          title: "Elsewhere doc",
          markdown: "# E\n",
          setId: other.id,
        });
        await server.db.workIssueLink.create({ data: { workItemId: x.itemId, setId: other.id, source: "person" } });
        const own = await open(x.d.cookie, x.d.documentId);
        expect((await trail(own)).map((t) => t[0])).toEqual(["Work", `${x.key}-1 Lead-to-cash`, "Stories"]);
        await own.context().close();
        const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
        await ctx.addCookies([x.d.cookie]);
        const p = await ctx.newPage();
        await p.goto(`${server.origin}/d/${x.d.documentId}?set=${other.id}`);
        await p.locator(".topbar .crumbs .title").waitFor({ timeout: 20_000 });
        await expect
          .poll(async () => (await trail(p)).map((t) => t[0]), { timeout: 15_000 })
          .toEqual(["Work", `${x.key}-1 Lead-to-cash`, "Stories"]);
        expect((await trail(p))[2][1]).not.toContain(other.id);
        // Phone: the project folds behind "…"; the button expands it.
        const fold = p.locator(".crumb-fold");
        expect(await fold.isVisible()).toBe(true);
        expect(await fold.getAttribute("aria-expanded")).toBe("false");
        expect(await p.locator(".crumb-mid").first().isVisible()).toBe(false);
        await fold.click();
        expect(await fold.getAttribute("aria-expanded")).toBe("true");
        expect(await p.locator(".crumb-mid").first().isVisible()).toBe(true);
        await ctx.close();
      } finally {
        await x.cleanup();
      }
    }, 90_000);

    it("a wide table stays inside the editor: long links wrap, many columns scroll in the table, a small table fills the width", async () => {
      const cols = 14;
      const wide =
        `| ${Array.from({ length: cols }, (_, i) => `Column ${i + 1}`).join(" | ")} |\n|${" --- |".repeat(cols)}\n` +
        `|${" value |".repeat(cols)}\n`;
      const link = `| Link | Note |\n| --- | --- |\n| https://example.com/${"a".repeat(160)} | short |\n`;
      const small = "| A | B |\n| --- | --- |\n| 1 | 2 |\n";
      const d = await server.design({
        title: "Tables",
        kind: "document",
        markdown: `# Tables\n\n${wide}\n${link}\n${small}`,
        access: "comment",
      });
      const o = await open(d.ownerCookie, d.documentId);
      await expect.poll(() => o.locator(".editor .ProseMirror table").count()).toBe(3);
      const sizes = await o.locator(".editor .ProseMirror").evaluate((editor) => {
        const root = editor.ownerDocument.documentElement;
        return {
          editor: editor.clientWidth,
          editorScroll: editor.scrollWidth,
          page: root.scrollWidth - root.clientWidth,
          tables: [...editor.querySelectorAll("table")].map((t) => ({
            box: t.getBoundingClientRect().width,
            scroll: t.scrollWidth,
            client: t.clientWidth,
            rows: t.querySelector("tbody")!.getBoundingClientRect().width,
          })),
        };
      });
      expect(sizes.editorScroll).toBeLessThanOrEqual(sizes.editor);
      expect(sizes.page).toBe(0);
      const [many, links, two] = sizes.tables;
      // Many columns: the table box keeps the editor's width and its rows scroll inside it.
      expect(many.box).toBeLessThanOrEqual(sizes.editor);
      expect(many.scroll).toBeGreaterThan(many.client);
      // A long link wraps inside its cell: nothing to scroll.
      expect(links.scroll).toBeLessThanOrEqual(links.client);
      // A small table still spans the editor, with no scrollbar.
      expect(two.rows).toBe(two.client);
      expect(two.scroll).toBeLessThanOrEqual(two.client);
    });

    it("Wide view gives tables the window's width: words never break mid-word, the choice is kept, very wide tables still scroll", async () => {
      const header = (n: number, w: string) =>
        `| ${Array.from({ length: n }, (_, i) => `${w} ${i + 1}`).join(" | ")} |\n|${" --- |".repeat(n)}\n`;
      const seven = header(7, "Milestone") + `|${" Deliver the onboarding flow |".repeat(7)}\n`;
      const many = header(14, "Column") + `|${" value |".repeat(14)}\n`;
      const d = await server.design({
        title: "Wide tables",
        kind: "document",
        markdown: `# Wide tables\n\n${seven}\n${many}`,
        access: "comment",
      });
      const o = await open(d.ownerCookie, d.documentId);
      await o.setViewportSize({ width: 1440, height: 900 });
      await expect.poll(() => o.locator(".editor .ProseMirror table").count()).toBe(2);
      const button = o.locator(".page-actions .page-width");
      const measure = () =>
        o.locator(".editor .ProseMirror").evaluate((editor) => {
          const root = editor.ownerDocument.documentElement;
          // Each table's first header word ("Milestone", "Column") stays on one line: one rect, not two halves.
          const wordRects = [...editor.querySelectorAll("table")].map((t) => {
            const th = t.querySelector("th")!;
            const text = th.querySelector("p")!.firstChild!; // a cell holds a paragraph
            const range = th.ownerDocument.createRange();
            range.setStart(text, 0);
            range.setEnd(text, text.textContent!.indexOf(" "));
            return range.getClientRects().length;
          });
          return {
            editor: editor.clientWidth,
            page: root.scrollWidth - root.clientWidth,
            wordRects,
            tables: [...editor.querySelectorAll("table")].map((t) => ({
              scroll: t.scrollWidth,
              client: t.clientWidth,
              // A styled scrollbar, which macOS keeps visible (an unstyled one hides until a trackpad scroll).
              bar: editor.ownerDocument.defaultView!.getComputedStyle(t, "::-webkit-scrollbar").height,
            })),
          };
        });

      // Normal width (the default): the seven columns keep whole words and scroll in their box.
      expect(await button.getAttribute("aria-pressed")).toBe("false");
      const normal = await measure();
      expect(normal.page).toBe(0);
      expect(normal.wordRects).toEqual([1, 1]);
      expect(normal.tables[0].scroll).toBeGreaterThan(normal.tables[0].client);
      expect(normal.tables[0].bar).toBe("10px");

      // Wide: the editor grows and the seven columns fit; fourteen still scroll inside the table, not the page.
      await button.click();
      expect(await button.getAttribute("aria-pressed")).toBe("true");
      await expect.poll(async () => (await measure()).editor).toBeGreaterThan(normal.editor + 100);
      const wide = await measure();
      expect(wide.page).toBe(0);
      expect(wide.wordRects).toEqual([1, 1]);
      expect(wide.tables[0].scroll).toBeLessThanOrEqual(wide.tables[0].client);
      expect(wide.tables[1].scroll).toBeGreaterThan(wide.tables[1].client);
      expect(wide.tables[1].client).toBe(wide.editor);

      // The choice is kept in this browser: a reload opens wide; switching back restores the reading width.
      await o.reload();
      await expect.poll(() => o.locator(".editor .ProseMirror table").count()).toBe(2);
      expect(await button.getAttribute("aria-pressed")).toBe("true");
      await button.click();
      await expect.poll(async () => (await measure()).editor).toBe(normal.editor);
    });

    it("finish_from_review_bar: the owner marks a draft finished, which closes it without review but leaves it editable; others are not offered it", async () => {
      const d = await server.design({
        title: "Notes",
        kind: "document",
        markdown: "# Notes\n\nx\n",
        access: "comment",
      });
      const o = await open(d.ownerCookie, d.documentId);
      await o.getByRole("tab", { name: "Review" }).click();
      await o.locator(".rv-panel").getByRole("button", { name: "Mark finished" }).click();
      // A confirm step first: it says what finishing does, and takes a note.
      expect(await o.locator(".rv-form").textContent()).toContain("closes the document as finished without a review");
      await o.getByRole("textbox", { name: "Finish note" }).fill("Done <b>for now</b>");
      await o.locator(".rv-form").getByRole("button", { name: "Mark finished" }).click();
      await expect.poll(() => banner(o)).toContain("Finished by author · v1");
      // Visible text, then the detail a screen reader reads after it; the same detail is the hover tip.
      expect(await o.locator(".review-chip").textContent()).toBe(
        "Finished by author, Its author finished it without asking for review.",
      );
      expect(await o.locator(".review-chip").getAttribute("data-tip")).toBe(
        "Its author finished it without asking for review.",
      );
      // Finished is not locked: the owner may still edit, and the note is shown as text.
      expect(await o.locator(".lock-banner").isVisible()).toBe(false);
      expect(await o.locator(".rv-card").textContent()).toContain("Note: “Done <b>for now</b>”");
      expect(await o.locator(".rv-card b").count()).toBe(0);
      const event = await server.db.documentReviewEvent.findFirst({
        where: { documentId: d.documentId, kind: "finished" },
      });
      expect(event?.toState).toBe("finished");
      expect(event?.note).toBe("Done <b>for now</b>");
      // The owner may still send it for review as it is.
      expect(await o.locator(".rv-card").getByRole("button", { name: "Submit for review" }).count()).toBe(1);
      // A commenter, on another draft, is not offered it.
      const e = await server.design({ title: "Other", kind: "document", markdown: "# O\n", access: "comment" });
      const a = await open(e.cookie, e.documentId);
      await a.getByRole("tab", { name: "Review" }).click();
      expect(await a.getByRole("button", { name: "Mark finished" }).count()).toBe(0);
    }, 90_000);

    it("Mark replaced by… takes a link to a newer document by the same agent, and says Done · Replaced by it", async () => {
      const d = await server.design({ title: "Round 2", kind: "document", markdown: "# R2\n", access: "comment" });
      const writer = await server.db.agent.create({
        data: {
          name: `Replacer ${d.documentId.slice(-8)}`,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: d.principalIds.owner,
        },
      });
      const newer = await createDocument(server.db, TEST_CIPHER, {
        ownerId: d.principalIds.owner,
        title: "Round 3",
        markdown: "# R3\n",
        agentId: writer.id,
      });
      await server.db.document.update({ where: { id: d.documentId }, data: { agentId: writer.id } });
      const o = await open(d.ownerCookie, d.documentId);
      await o.getByRole("tab", { name: "Review" }).click();
      await o.locator(".rv-panel").getByRole("button", { name: "Mark replaced by…" }).click();
      const confirm = o.locator(".rv-form").getByRole("button", { name: "Mark replaced" });
      expect(await confirm.isDisabled()).toBe(true);
      await o.getByRole("textbox", { name: "Newer document" }).fill(`/d/${newer.id}`);
      await confirm.click();
      await expect.poll(() => banner(o)).toContain("Done · Replaced by Round 3 · v1");
      expect(await o.locator(`.rv-card a[href="/d/${newer.id}"]`).textContent()).toBe("Round 3");
      expect((await server.db.document.findUnique({ where: { id: d.documentId } }))?.replacedById).toBe(newer.id);
      // The Comments panel says once where to comment instead (#721 RC), and after a reload too.
      for (const page of [o, await open(d.ownerCookie, d.documentId)]) {
        await page.getByRole("tab", { name: /^Comments/ }).click();
        const note = page.locator(".tp-replaced");
        await expect
          .poll(() => note.textContent())
          .toBe(
            "This document was replaced by Round 3. Comment there: comments here stay on this document and are not sent to anyone working on it.",
          );
        expect(await note.count()).toBe(1);
        expect(await note.locator("a").getAttribute("href")).toBe(`/d/${newer.id}`);
      }
    }, 90_000);
  },
);
