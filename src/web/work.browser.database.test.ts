/**
 * The work index (/d/) and project view in headless Chromium, against the real server and bundle (run
 * `npm run build:web` first): tabs, rows, Gone quiet and Done, paging, the project view, Attach to issue…, live
 * updates and the working marker, Recently opened, and phone width. Skipped without DATABASE_URL or a Playwright
 * Chromium.
 */
import {
  DISMISS_FLAG_HELP,
  DISMISS_FLAG_LABEL,
  SET_DISMISS_FLAG_NOTE,
  WORK_STATE_CONTROL_HELP,
  WORK_STATE_CONTROL_LINES,
  WORK_STATE_OPEN_TEXT,
} from "../core/work/work-state-wording.js";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reviewDocument, submitForReview } from "../core/documents/review.js";
import { closeStage } from "../core/documents/close-stage.js";
import { publishPlanFromRun } from "../core/plans/publish.js";
import { WORK_FAVICON } from "./favicon.js";
import { createDocument, publishVersion } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type BrowserCookie, type TestWebServer } from "./test-server.test-support.js";

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))("work index (browser)", () => {
  let server: TestWebServer;
  let browser: Browser;
  const run = randomUUID().slice(0, 8);
  const agents: string[] = [];
  const owners: string[] = [];
  const resumed: string[] = [];
  const projectKey = `WB${run.toUpperCase().replace(/[^A-Z]/g, "X")}`;

  beforeAll(async () => {
    server = await startTestWebServer({
      assetsRoot: "dist/web-assets",
      work: true,
      extra: {
        // Resume stage is the core's own (resume-stage.database.test.ts); here the page's side is under test.
        resumeStage: async (input) => {
          resumed.push(input.setId);
          return { runId: "run-resumed" };
        },
        // As an executor does: the stop makes the run's terminal write itself.
        runStopper: {
          stop: async (runId: string, reason?: string) => {
            await server.db.run.updateMany({
              where: { id: runId, status: { in: ["pending", "running"] } },
              data: { status: "cancelled", error: reason ?? null, finishedAt: new Date() },
            });
          },
        },
      },
    });
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    if (server) {
      const db = server.db;
      await db.document.deleteMany({ where: { ownerId: { in: owners } } });
      await db.workIssueLink.deleteMany({ where: { workItem: { scopeKey: projectKey } } });
      await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
      await db.run.deleteMany({ where: { agentId: { in: agents }, parentRunId: { not: null } } });
      await db.run.deleteMany({ where: { agentId: { in: agents } } });
      await db.workItem.deleteMany({ where: { scopeKey: projectKey } });
      await db.agentIssueProject.deleteMany({ where: { agentId: { in: agents } } });
      await db.agent.deleteMany({ where: { id: { in: agents } } });
      await server.close();
    }
  });

  // ---- fixtures ----
  const person = async (name: string) => {
    const m = await server.member(name);
    owners.push(m.principalId);
    return m;
  };
  const agent = async (ownerId: string, name = `pm-${randomUUID().slice(0, 6)}`) => {
    const a = await server.db.agent.create({
      data: { name, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
    agents.push(a.id);
    return a;
  };
  const set = async (ownerId: string, agentId: string, name: string) =>
    (await server.db.documentSet.create({ data: { agentId, ownerId, name }, select: { id: true } })).id;
  const doc = async (ownerId: string, title: string, opts: { agentId?: string; setId?: string; runId?: string } = {}) =>
    (await createDocument(server.db, TEST_CIPHER, { ownerId, title, markdown: `# ${title}\n`, ...opts })).id;
  const approve = (id: string) => server.db.document.update({ where: { id }, data: { reviewState: "approved" } });
  const grant = (documentId: string, principalId: string, level: string) =>
    server.db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level,
      },
    });
  const issue = (n: number, title: string, parent?: number) =>
    server.db.workItem.create({
      data: {
        provider: "jira",
        key: `${projectKey}-${n}`,
        scopeKey: projectKey,
        title,
        parentKey: parent ? `${projectKey}-${parent}` : null,
      },
    });

  const open = async (cookie: BrowserCookie, path = "/d/", width?: number): Promise<Page> => {
    const context = await browser.newContext(width ? { viewport: { width, height: 800 } } : {});
    await context.addCookies([cookie]);
    const page = await context.newPage();
    page.on("dialog", (d) => {
      throw new Error(`unexpected browser dialog: ${d.type()}`);
    });
    await page.goto(`${server.origin}${path}`);
    await page.locator(".work-page").waitFor({ timeout: 20_000 });
    return page;
  };
  const selectedTab = (p: Page) => p.locator('[role="tab"][aria-selected="true"]').textContent();
  const rowTitles = (p: Page) => p.locator(".work-panel .panel-content > .rows > .w-row .w-title").allTextContents();
  /** Chooses an item of a row's "⋯" menu (Attach to issue…, Detach, Archive). */
  const menuItem = async (scope: Page | ReturnType<Page["locator"]>, name: string) => {
    await scope.getByRole("button", { name: "More actions" }).click();
    await scope.getByRole("menuitem", { name }).click();
  };
  const focusKey = (p: Page) =>
    p.evaluate<string | null>("document.activeElement && document.activeElement.getAttribute('data-focus-key')");

  it("Waiting for me says what needs you, then your features moving on without you, quieter, each with Open <stage>", async () => {
    const dana = await person("Dana Owner");
    const lee = await person("Lee Reviewer");
    const writer = await agent(dana.principalId);
    const router = await server.db.agent.create({
      data: {
        name: `loop-${run}`,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: dana.principalId,
        router: true,
      },
    });
    agents.push(router.id);
    const stageSet = async (ownerId: string, name: string, stage: string) =>
      (
        await server.db.documentSet.create({
          data: { agentId: writer.id, ownerId, name, stage, routerAgentId: router.id },
          select: { id: true },
        })
      ).id;
    const staged = async (ownerId: string, title: string, setId: string, markdown = `# ${title}\n`) =>
      (await createDocument(server.db, TEST_CIPHER, { ownerId, title, markdown, agentId: writer.id, setId })).id;
    // Dana's first feature: its brief done, its critique in review with Lee (nothing waits on Dana).
    const notesBrief = await stageSet(dana.principalId, "ux1-order-notes", "Brief");
    const brief = await staged(dana.principalId, "Brief: order notes", notesBrief);
    await approve(brief);
    const notesCritique = await stageSet(dana.principalId, "ux1-order-notes-critique", "Critique");
    const critique = await staged(
      dana.principalId,
      "Critique: order notes",
      notesCritique,
      `# C\n\n[brief](/d/${brief})\n`,
    );
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: critique,
      viewer: { kind: "principal", principalId: dana.principalId },
      reviewers: [lee.principalId],
    });
    // Dana's second feature: a brief still being written.
    const reorder = await stageSet(dana.principalId, "ux-reorder", "Brief");
    await staged(dana.principalId, "Brief: reorder", reorder);
    // Someone else's feature asks Dana's review: the one thing that needs her.
    const leeSet = await stageSet(lee.principalId, "saved-card-reminders", "Proposal");
    const proposal = await staged(lee.principalId, "Proposal", leeSet);
    await grant(proposal, dana.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: proposal,
      viewer: { kind: "principal", principalId: lee.principalId },
      reviewers: [dana.principalId],
    });

    const p = await open(dana.cookie, "/d/?tab=waiting");
    const line = p.locator(".work-panel .w-summary");
    await expect
      .poll(() => line.textContent())
      .toBe("1 thing needs you. Newest: Proposal, just now. 2 of your projects are in progress.");
    expect(await rowTitles(p)).toHaveLength(1);
    // The line, then the waiting row, then the quieter section; no reviewer section (no rows).
    const order = await p
      .locator(".work-panel .panel-content")
      .evaluate((el) => [...el.children].map((c) => c.className));
    expect(order[0]).toContain("w-summary");
    expect(order.findIndex((c) => c.includes("w-moving"))).toBeGreaterThan(order.findIndex((c) => c === "rows"));
    expect(await p.locator(".w-reviewed").count()).toBe(0);
    const moving = p.locator("section.w-moving");
    expect(await moving.locator("h3").textContent()).toBe("Your projects in progress");
    const rows = moving.locator("li.w-moving-row");
    expect(await rows.locator("a.p-name").allTextContents()).toEqual(["ux-reorder", "ux1-order-notes"]);
    const notes = rows.nth(1);
    expect(await notes.locator(".strip .stage-name").allTextContents()).toEqual(["Brief", "Critique"]);
    expect(await notes.locator(".w-meta").textContent()).toContain("Nothing for you to do");
    const openStage = notes.getByRole("link", { name: "Open Critique" });
    expect(await openStage.getAttribute("href")).toBe(`/d/${critique}`);
    await p.close();
  }, 90_000);

  it("waiting_sort: Waiting for me is newest first; a chosen order sticks across a reload, and the address's wins for that view", async () => {
    const sam = await person("Sam Sorter");
    const lee = await person("Lee Asker");
    const asked = async (title: string, hoursAgo: number) => {
      const id = await doc(lee.principalId, title);
      await grant(id, sam.principalId, "comment");
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: id,
        viewer: { kind: "principal", principalId: lee.principalId },
        reviewers: [sam.principalId],
      });
      const at = new Date(Date.now() - hoursAgo * 60 * 60 * 1000);
      await server.db.documentReviewEvent.updateMany({ where: { documentId: id }, data: { createdAt: at } });
      await server.db.documentReviewer.updateMany({ where: { documentId: id }, data: { createdAt: at } });
    };
    await asked("Sort middle", 30);
    await asked("Sort newest", 2);
    await asked("Sort oldest", 80);
    const p = await open(sam.cookie, "/d/?tab=waiting");
    await expect.poll(() => rowTitles(p)).toEqual(["Sort newest", "Sort middle", "Sort oldest"]);
    const sort = p.locator(".work-panel .w-summary-bar select");
    expect(await sort.inputValue()).toBe("newest");
    await sort.selectOption("oldest");
    await expect.poll(() => rowTitles(p)).toEqual(["Sort oldest", "Sort middle", "Sort newest"]);
    // The count and the line do not change with the order.
    expect(await p.locator(".work-panel .w-summary").textContent()).toMatch(/^3 things need you\. Newest: Sort newest/);
    await p.reload();
    await expect.poll(() => rowTitles(p)).toEqual(["Sort oldest", "Sort middle", "Sort newest"]);
    expect(await p.locator(".work-panel .w-summary-bar select").inputValue()).toBe("oldest");
    // An address that names an order wins for that view only; the kept choice stays.
    await p.goto(`${server.origin}/d/?tab=waiting&sort=newest`);
    await expect.poll(() => rowTitles(p)).toEqual(["Sort newest", "Sort middle", "Sort oldest"]);
    expect(await p.evaluate(() => localStorage.getItem("wardby.waitingSort"))).toBe("oldest");
    // Leave no kept order behind for a later check of the default order.
    await p.evaluate(() => localStorage.removeItem("wardby.waitingSort"));
    await p.close();
  }, 90_000);

  it("opens on Waiting for me when only a quiet section has rows: your verdict waiting for others", async () => {
    const asker = await person("Wes Writer");
    const quiet = await person("Quinn Quiet");
    const other = await person("Otto Other");
    const a = await agent(asker.principalId);
    const s = await set(asker.principalId, a.id, "Quiet stories");
    const d = await doc(asker.principalId, "Quiet story", { agentId: a.id, setId: s });
    for (const p of [quiet, other]) await grant(d, p.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [quiet.principalId, other.principalId],
    });
    await reviewDocument(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: quiet.principalId },
      verdict: "approve",
      versionNumber: 1,
    });
    const p = await open(quiet.cookie);
    expect(await selectedTab(p)).toMatch(/^Waiting for me/);
    expect(await rowTitles(p)).toEqual([]);
    // The link leads with its set's name (#721 FN).
    expect(await p.locator("section.w-reviewed a.w-title-link").allTextContents()).toEqual([
      "Quiet stories · Quiet story",
    ]);
    // Its title opens the document's own page.
    await p.locator("section.w-reviewed a.w-title-link").click();
    await p.waitForURL(`**/d/${d}`);
    await p.locator(".work-page").waitFor({ state: "detached" });
    await p.close();
  }, 90_000);

  it("opens on Waiting for me when a review is asked or your work moves on, else Active; the tabs switch and live in the URL", async () => {
    const asker = await person("Ari Asker");
    const reviewer = await person("Rae Reviewer");
    const a = await agent(asker.principalId);
    const s = await set(asker.principalId, a.id, "Stories");
    const d = await doc(asker.principalId, "Story one", { agentId: a.id, setId: s });
    await grant(d, reviewer.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [reviewer.principalId],
    });
    const r = await open(reviewer.cookie);
    expect(await selectedTab(r)).toMatch(/^Waiting for me/);
    expect(await rowTitles(r)).toEqual(["Stories"]);
    // The row leads with the reviewer's task, and their document shows, tagged, without opening the row.
    // Asked under a day ago: the meta line's time is the card's one time, no "today" (#721 RW).
    expect(await r.locator(".w-row .w-task").textContent()).toBe("Your review · Story one");
    expect(await r.locator(".w-row .w-meta").textContent()).toContain("Waiting for you");
    expect(await r.locator(".w-docs li.needs-you .w-needs-you").textContent()).toBe("Needs you");
    expect(await r.locator(".w-docs li.needs-you").isVisible()).toBe(true);
    expect(await r.locator("header .crumbs").textContent()).toBe("Work");
    expect(await r.locator('[role="tab"]').allTextContents()).toEqual([
      expect.stringMatching(/^Waiting for me/),
      expect.stringMatching(/^Active/),
      expect.stringMatching(/^Done/),
      expect.stringMatching(/^Projects/),
    ]);
    // One tablist in two captioned groups: Documents, then Projects.
    expect(await r.locator(".work-tab-caption").allTextContents()).toEqual(["Documents", "Projects"]);
    expect(await r.locator('[role="tablist"]').count()).toBe(1);
    // #721 E12: the Projects tab opens on a click on its own label, and on its group's caption above it.
    await r.getByRole("tab", { name: /^Projects/ }).click();
    await expect.poll(() => selectedTab(r)).toMatch(/^Projects/);
    expect(new URL(r.url()).searchParams.get("tab")).toBe("projects");
    await r.getByRole("tab", { name: /^Active/ }).click();
    await expect.poll(() => selectedTab(r)).toMatch(/^Active/);
    await r.locator(".work-tab-caption", { hasText: "Projects" }).click();
    await expect.poll(() => selectedTab(r)).toMatch(/^Projects/);

    // The asker owes nothing, but their work moves on without them: Waiting for me still, for that section.
    const o = await open(asker.cookie);
    expect(await selectedTab(o)).toMatch(/^Waiting for me/);
    expect(await rowTitles(o)).toEqual([]);
    expect(await o.locator("section.w-moving a.p-name").allTextContents()).toEqual(["Stories"]);
    await o.getByRole("tab", { name: /^Active/ }).click();
    expect(await selectedTab(o)).toMatch(/^Active/);
    await expect.poll(() => rowTitles(o)).toEqual(["Stories"]);
    await o.getByRole("tab", { name: /^Done/ }).click();
    expect(await selectedTab(o)).toMatch(/^Done/);
    expect(new URL(o.url()).searchParams.get("tab")).toBe("approved");
    await expect.poll(() => o.locator(".work-panel .empty").textContent()).toContain("Nothing approved yet");
    await o.goBack();
    await expect.poll(() => selectedTab(o)).toMatch(/^Active/);
    // Someone with nothing asking them and nothing of theirs moving: Active.
    const idle = await open((await person("Ida Idle")).cookie);
    expect(await selectedTab(idle)).toMatch(/^Active/);
    await r.context().close();
    await o.context().close();
    await idle.context().close();
  }, 90_000);

  it("expanding a set row lists its documents; Gone quiet folds old open work", async () => {
    const me = await person("Exa Expander");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Concepts");
    const one = await doc(me.principalId, "Concept A", { agentId: a.id, setId: s });
    await doc(me.principalId, "Concept B", { agentId: a.id, setId: s });
    const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    const quietSet = await set(me.principalId, a.id, "Old idea");
    const quietDoc = await doc(me.principalId, "Old doc", { agentId: a.id, setId: quietSet });
    await server.db.document.update({ where: { id: quietDoc }, data: { updatedAt: old } });
    await server.db.documentSet.update({ where: { id: quietSet }, data: { updatedAt: old } });

    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(() => rowTitles(p)).toEqual(["Concepts"]);
    const toggle = p.getByRole("button", { name: "Concepts" });
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await toggle.click();
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    const docs = p.locator(".w-row .w-docs a");
    expect(await docs.allTextContents()).toEqual(["Concepts · Concept A", "Concepts · Concept B"]);
    expect(await docs.first().getAttribute("href")).toBe(`/d/${one}`);

    const quiet = p.getByRole("button", { name: /^Gone quiet/ });
    expect(await quiet.getAttribute("aria-expanded")).toBe("false");
    expect(await p.locator(".quiet .w-title").isVisible()).toBe(false);
    await quiet.click();
    expect(await quiet.getAttribute("aria-expanded")).toBe("true");
    expect(await p.locator(".quiet .w-title").allTextContents()).toEqual(["Old idea"]);
    // No extra Open (#721 E2): the title opens the document.
    expect(await p.locator(".quiet").getByRole("link", { name: "Open", exact: true }).count()).toBe(0);
    expect(await p.locator(".quiet a.w-title-link").getAttribute("href")).toBe(`/d/${quietDoc}`);
    await menuItem(p.locator(".quiet"), "Archive");
    await expect
      .poll(() => p.locator(".quiet .w-confirm").textContent())
      .toContain("Archive 1 document? It leaves the index. You can unarchive it from its page.");
    await p.locator(".quiet .w-confirm").getByRole("button", { name: "Archive" }).click();
    await expect.poll(() => p.locator(".quiet .w-title").count()).toBe(0);
    expect((await server.db.document.findUnique({ where: { id: quietDoc } }))?.reviewState).toBe("archived");
    await p.context().close();
  }, 90_000);

  it("Done loads the next page on scroll, grouped by month", async () => {
    const me = await person("Pia Pager");
    for (let i = 0; i < 27; i++) await approve(await doc(me.principalId, `Approved ${String(i).padStart(2, "0")}`));
    const p = await open(me.cookie, "/d/?tab=approved");
    await expect.poll(() => p.locator(".work-panel .w-title").count()).toBe(25);
    expect(await p.locator(".work-panel .month").count()).toBeGreaterThanOrEqual(1);
    await p.locator(".more-sentinel").scrollIntoViewIfNeeded();
    await expect.poll(() => p.locator(".work-panel .w-title").count()).toBe(27);
    await p.context().close();
  }, 90_000);

  it("a project row opens the project view with its strip and child rows; the Done projects fold holds finished ones", async () => {
    const me = await person("Jo Projector");
    const a = await agent(me.principalId);
    const epic = await issue(1, "Lead-to-cash");
    const child = await issue(2, "Quote to order", 1);
    const concepts = await set(me.principalId, a.id, "Concepts");
    await approve(await doc(me.principalId, "Concept A", { agentId: a.id, setId: concepts }));
    const stories = await set(me.principalId, a.id, "Stories");
    const story = await doc(me.principalId, "Story: quote", { agentId: a.id, setId: stories });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: concepts, source: "person" } });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: stories, source: "person" } });
    await server.db.workIssueLink.create({
      data: { workItemId: child.id, documentId: story, source: "created_ticket" },
    });
    const plan = await set(me.principalId, a.id, "Plan for quote");
    await doc(me.principalId, "Plan doc", { agentId: a.id, setId: plan });
    await server.db.workIssueLink.create({ data: { workItemId: child.id, setId: plan, source: "person" } });
    // A finished project: one approved set on its own issue.
    const finished = await issue(3, "Release notes");
    const doneSet = await set(me.principalId, a.id, "Notes");
    await approve(await doc(me.principalId, "Notes v1", { agentId: a.id, setId: doneSet }));
    await server.db.workIssueLink.create({ data: { workItemId: finished.id, setId: doneSet, source: "person" } });

    const p = await open(me.cookie, "/d/?tab=projects");
    expect(await selectedTab(p)).toMatch(/^Projects/);
    await expect.poll(() => p.locator(".work-panel .p-name").allTextContents()).toEqual(["Lead-to-cash"]);
    const strip = p.locator(".work-panel .strip").first();
    expect(await strip.getAttribute("aria-label")).toMatch(/^Concepts done, Stories /);
    const done = p.getByRole("button", { name: /^Done projects/ });
    expect(await done.getAttribute("aria-expanded")).toBe("false");
    await done.click();
    await expect.poll(() => p.locator(".done-group .p-name").allTextContents()).toEqual(["Release notes"]);

    await p.locator(".work-panel .p-name", { hasText: "Lead-to-cash" }).click();
    await p.locator(".project-view").waitFor();
    expect(new URL(p.url()).searchParams.get("issue")).toBe(`jira:${projectKey}-1`);
    // The header trail starts at Work, as on document pages: no "Wardby /" before it.
    await expect.poll(() => p.locator("header .crumbs").textContent()).toBe(`Work/${projectKey}-1 Lead-to-cash`);
    expect(await p.locator(".project-view h1").textContent()).toContain("Lead-to-cash");
    expect(await p.locator(".project-view h1").textContent()).toContain(`${projectKey}-1`);
    expect(await p.locator(".project-view .p-strip .here-pill").count()).toBe(1);
    expect(await p.locator(".project-view .p-strip .here-pill").textContent()).toBe("Current");
    // Nothing asks this person here: no Needs you bar. The done Concepts set starts closed.
    expect(await p.locator(".project-view .p-needs").count()).toBe(0);
    expect(await p.locator(`[data-focus-key="row:${concepts}:toggle"]`).getAttribute("aria-expanded")).toBe("false");
    // A strip stage scrolls to its set and opens it.
    await p.locator(".project-view .p-strip .stage-name", { hasText: "Concepts" }).click();
    await expect
      .poll(() => p.locator(`[data-focus-key="row:${concepts}:toggle"]`).getAttribute("aria-expanded"))
      .toBe("true");
    expect(new URL(p.url()).hash).toBe(`#stage-${concepts}`);
    // The epic holds its own sets and its child tickets' (spec §2a).
    expect(await p.locator(".project-view .w-row .w-title").allTextContents()).toEqual([
      "Concepts",
      "Stories",
      "Plan for quote",
    ]);
    expect(await p.locator(`#stage-${stories}`).count()).toBe(1);
    const childRow = p.locator(".project-view .c-row");
    expect(await childRow.locator(".c-key").textContent()).toBe(`${projectKey}-2`);
    expect(await childRow.textContent()).toContain("Quote to order");
    expect(await childRow.locator(".c-state").textContent()).toBe("story");
    await childRow.getByRole("link", { name: /Quote to order/ }).click();
    await expect.poll(() => new URL(p.url()).searchParams.get("issue")).toBe(`jira:${projectKey}-2`);
    await expect.poll(() => p.locator(".project-view h1").textContent()).toContain("Quote to order");
    expect(await p.locator(".project-view .w-row .w-title").allTextContents()).toEqual(["Plan for quote"]);
    // Back returns to the epic's view.
    await p.goBack();
    await expect.poll(() => p.locator(".project-view h1").textContent()).toContain("Lead-to-cash");
    // The crumb back to the index.
    await p.getByRole("link", { name: "Work", exact: true }).click();
    await p.locator('[role="tablist"]').waitFor();
    await p.context().close();
  }, 90_000);

  it("an unlinked loop is one project: Directions and Critique stages, joined by where their work was started", async () => {
    const me = await person("Lou Looper");
    const writer = await agent(me.principalId);
    const router = await agent(me.principalId);
    await server.db.agent.update({ where: { id: router.id }, data: { router: true } });
    /** A writer run under a router run that a review action on `job` started (no links, no issue). */
    const startedFrom = async (job: { setId?: string; documentId: string }) => {
      const routerRun = (await server.db.run.create({ data: { agentId: router.id, status: "succeeded" } })).id;
      await server.db.reviewJob.create({
        data: {
          reviewEventId: `wb-origin-${randomUUID()}`,
          routerAgentId: router.id,
          routerRunId: routerRun,
          outcome: "started",
          setId: job.setId ?? null,
          documentId: job.documentId,
        },
      });
      return (await server.db.run.create({ data: { agentId: writer.id, status: "succeeded", parentRunId: routerRun } }))
        .id;
    };
    const stage = async (name: string, createdByRunId: string) =>
      (
        await server.db.documentSet.create({
          data: { agentId: writer.id, ownerId: me.principalId, name, routerAgentId: router.id, createdByRunId },
          select: { id: true },
        })
      ).id;
    const brief = await doc(me.principalId, "Brief", { agentId: writer.id });
    const directions = await stage("Directions", await startedFrom({ documentId: brief }));
    const overview = await doc(me.principalId, "Overview", { agentId: writer.id, setId: directions });
    const critique = await stage("Critique", await startedFrom({ setId: directions, documentId: overview }));
    await doc(me.principalId, "Critique notes", { agentId: writer.id, setId: critique });

    const p = await open(me.cookie, "/d/?tab=projects");
    await expect.poll(() => p.locator(".work-panel .p-name").allTextContents()).toEqual(["Directions"]);
    expect(await p.locator(".work-panel .strip").first().getAttribute("aria-label")).toMatch(
      /^Directions .*, Critique /,
    );
    await p.context().close();
  }, 60_000);

  it("Attach to issue… is a dialog in the page: an untracked key is explained, a tracked one attaches", async () => {
    const me = await person("Al Attacher");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Loose work");
    await doc(me.principalId, "Loose doc", { agentId: a.id, setId: s });
    const p = await open(me.cookie, "/d/?tab=active");
    await menuItem(p, "Attach to issue…");
    const dialog = p.getByRole("dialog", { name: "Attach to issue" });
    await dialog.waitFor();
    const input = dialog.getByRole("textbox", { name: "Issue key" });
    await input.fill("NOPE-1");
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    await expect
      .poll(() => dialog.getByRole("alert").textContent())
      .toBe("That issue isn't in a project or repository Wardby tracks.");
    await input.fill("not a key");
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    await expect.poll(() => dialog.getByRole("alert").textContent()).toMatch(/^That isn't an issue key/);

    await server.db.agentIssueProject.create({
      data: { agentId: a.id, provider: "jira", projectKey, access: "read", authorizedById: me.principalId },
    });
    await input.fill(`${projectKey.toLowerCase()}-9`);
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    await expect.poll(() => dialog.isVisible()).toBe(false);
    await expect.poll(() => p.locator(".w-row .w-issue").textContent()).toBe(`${projectKey}-9`);
    expect(await server.db.workIssueLink.count({ where: { setId: s, detachedAt: null } })).toBe(1);
    // Detach, from the same row.
    expect(await p.getByRole("button", { name: "Detach" }).count()).toBe(0);
    await menuItem(p, "Detach");
    await p.getByRole("dialog", { name: "Detach from issue" }).getByRole("button", { name: "Detach" }).click();
    await expect.poll(() => p.locator(".w-row .w-issue").count()).toBe(0);
    expect(await server.db.workIssueLink.count({ where: { setId: s, detachedAt: null } })).toBe(0);
    await p.context().close();
  }, 90_000);

  it("a review elsewhere updates the row live; the working marker appears when a run starts and clears when it ends", async () => {
    const me = await person("Liv Live");
    const other = await person("Ota Other");
    const a = await agent(me.principalId, `pm-live-${run}`);
    const r = await server.db.run.create({ data: { agentId: a.id, status: "succeeded", trigger: "manual" } });
    const s = await set(me.principalId, a.id, "Live stories");
    const d = await doc(me.principalId, "Live story", { agentId: a.id, setId: s, runId: r.id });
    await grant(d, other.principalId, "comment");
    const p = await open(me.cookie, "/d/?tab=active");
    const row = p.locator(".w-row", { hasText: "Live stories" });
    expect(await row.locator(".w-state").textContent()).toBe("Working");
    // A Working set is with its author, never "waiting on working": the row names its agent once, at the end.
    expect(await row.locator(".w-meta").textContent()).toContain(`by pm-live-${run}`);
    expect(await row.locator(".w-meta").textContent()).not.toContain("With ");
    expect(await row.locator(".w-meta").textContent()).not.toContain("waiting on working");
    // The last change is a <time>: the machine time, and the exact local time on hover.
    const when = row.locator(".w-meta time");
    expect(await when.getAttribute("datetime")).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(await when.getAttribute("title")).toBeTruthy();
    expect(await row.locator(".working").count()).toBe(0);
    await p.locator(".live-state.live").waitFor({ timeout: 10_000 });

    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [other.principalId],
    });
    await expect.poll(() => row.locator(".w-state").textContent(), { timeout: 10_000 }).toMatch(/^In review/);
    expect(await row.locator(".w-meta").textContent()).toMatch(/^Waiting for Ota Other · /);

    await server.db.run.update({ where: { id: r.id }, data: { status: "running", startedAt: new Date() } });
    await expect
      .poll(() => row.locator(".working").textContent(), { timeout: 10_000 })
      .toBe(`pm-live-${run} working · 0 min`);
    await server.db.run.update({ where: { id: r.id }, data: { status: "succeeded", finishedAt: new Date() } });
    await expect.poll(() => row.locator(".working").count(), { timeout: 10_000 }).toBe(0);
    await p.context().close();
  }, 90_000);

  it("menu_survives_refresh: an open ⋯ menu stays open, its item focused, when a live refresh redraws its row", async () => {
    const me = await person("Mo Menu");
    const other = await person("Rae Reviewer");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Menu stories");
    const d = await doc(me.principalId, "Menu story", { agentId: a.id, setId: s });
    await grant(d, other.principalId, "comment");
    const p = await open(me.cookie, "/d/?tab=active");
    await p.locator(".live-state.live").waitFor({ timeout: 10_000 });
    const row = p.locator(".w-row", { hasText: "Menu stories" });
    expect(await row.locator(".w-state").textContent()).toBe("Working");
    const more = row.getByRole("button", { name: "More actions" });
    await more.click();
    // Attach to issue… stays on the row's menu whatever its state (Archive does not, once it is in review).
    await row.getByRole("menuitem", { name: "Attach to issue…" }).focus();
    // A review elsewhere: the row is redrawn live.
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [other.principalId],
    });
    await expect.poll(() => row.locator(".w-state").textContent(), { timeout: 15_000 }).toMatch(/^In review/);
    expect(await more.getAttribute("aria-expanded")).toBe("true");
    expect(await row.getByRole("menuitem", { name: "Attach to issue…" }).isVisible()).toBe(true);
    await expect.poll(() => focusKey(p)).toBe(`row:${s}:more-attach`);
    // Escape still closes it and returns focus to the button.
    await p.keyboard.press("Escape");
    expect(await more.getAttribute("aria-expanded")).toBe("false");
    expect(await focusKey(p)).toBe(`row:${s}:more`);
    await p.context().close();
  }, 90_000);

  it("Recently opened lists a document after it was opened", async () => {
    const me = await person("Rex Recent");
    const d = await doc(me.principalId, "Fresh notes");
    const p = await open(me.cookie);
    expect(await p.locator(".recent").count()).toBe(0);
    await p.goto(`${server.origin}/d/${d}`);
    await p.locator(".editor").waitFor({ timeout: 20_000 });
    await p.goto(`${server.origin}/d/`);
    await p.locator(".work-page").waitFor();
    const recent = p.locator(".recent");
    expect(await recent.locator("h2").textContent()).toBe("Recently opened by you");
    expect(await recent.getByRole("link", { name: /Fresh notes/ }).getAttribute("href")).toBe(`/d/${d}`);
    await p.context().close();
  }, 90_000);

  it("at 390 px wide nothing scrolls sideways (index and project view)", async () => {
    const me = await person("Nia Narrow");
    const a = await agent(me.principalId, `an-agent-with-a-rather-long-name-${run}`);
    const epic = await issue(5, "A project whose title is long enough to wrap across a phone screen");
    const s = await set(me.principalId, a.id, "A set name that is also quite long for a phone");
    await doc(me.principalId, "Doc", { agentId: a.id, setId: s });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    const sideways = (p: Page) =>
      p.evaluate<number>("document.documentElement.scrollWidth - document.documentElement.clientWidth");
    const p = await open(me.cookie, "/d/?tab=active", 390);
    expect(await sideways(p)).toBe(0);
    await p.getByRole("tab", { name: /^Projects/ }).click();
    await p.locator(".work-panel .strip").first().waitFor();
    expect(await sideways(p)).toBe(0);
    await p.goto(`${server.origin}/d/?issue=jira:${projectKey}-5`);
    await p.locator(".project-view").waitFor();
    expect(await sideways(p)).toBe(0);
    // The strip scrolls sideways in its own box rather than wrapping.
    const strip = p.locator(".project-view .p-strip .strip");
    expect(await strip.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).flexWrap)).toBe("nowrap");
    expect(await strip.evaluate((el) => el.ownerDocument.defaultView!.getComputedStyle(el).overflowX)).toBe("auto");
    // A row's actions take their own line, the ⋯ menu at its right end, a 24px target at least.
    await p.locator(".project-view .w-row button.w-more").waitFor();
    const fit = await p.evaluate<{ gap: number; width: number; height: number }>(`(() => {
      const more = document.querySelector(".project-view .w-row button.w-more").getBoundingClientRect();
      const line = document.querySelector(".project-view .w-row .w-actions").getBoundingClientRect();
      return { gap: Math.abs(line.right - more.right), width: more.width, height: more.height };
    })()`);
    expect(fit.gap).toBeLessThan(2);
    expect(fit.width).toBeGreaterThanOrEqual(24);
    expect(fit.height).toBeGreaterThanOrEqual(24);
    await p.context().close();
  }, 90_000);

  it("at 375 px the project title row, the stage strip and the index filters fit a phone", async () => {
    const me = await person("Pho Narrow");
    const a = await agent(me.principalId);
    const epic = await issue(6, "A project whose title is long enough to wrap across a phone screen");
    const s = await set(me.principalId, a.id, "Phone set");
    await doc(me.principalId, "Phone doc", { agentId: a.id, setId: s });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-6`, 375);
    await p.locator(".project-view .p-strip .strip").waitFor();
    // The tracker line sits with the title, above the actions (which wrap below both).
    // Measured in one pass and polled: a live refresh may redraw the header between separate reads.
    await expect
      .poll(() =>
        p.evaluate<boolean>(`(() => {
          const r = (sel) => document.querySelector(sel)?.getBoundingClientRect();
          const title = r(".project-view .p-head .p-title");
          const tracker = r(".project-view .p-head .p-tracker");
          const actions = r(".project-view .p-head-actions");
          if (!title || !tracker || !actions) return false;
          return tracker.top >= title.bottom - 1 && actions.top >= tracker.bottom - 1;
        })()`),
      )
      .toBe(true);
    // The top bar is one line.
    expect(await p.locator(".topbar").evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(60);
    // The strip is scrolled to the current stage, so it is in view, and the strip is faded where it scrolls on.
    await expect
      .poll(() =>
        p.evaluate<boolean>(`(() => {
          const strip = document.querySelector(".project-view .p-strip .strip").getBoundingClientRect();
          const here = document.querySelector(".project-view .p-strip .stage.here").getBoundingClientRect();
          return here.left >= strip.left - 1 && here.right <= strip.right + 1;
        })()`),
      )
      .toBe(true);
    // The index folds the filters behind a button; the search box stays.
    await p.goto(`${server.origin}/d/?tab=active`);
    const toggle = p.getByRole("button", { name: /^Filters/ });
    await toggle.waitFor();
    expect(await p.locator("#filter-agent").isVisible()).toBe(false);
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await toggle.click();
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await p.locator("#filter-agent").isVisible()).toBe(true);
    await p.context().close();
    // A wide screen shows the filters and no button.
    const w = await open(me.cookie, "/d/?tab=active", 1000);
    await w.locator("#filter-agent").waitFor();
    expect(await w.locator("#filter-agent").isVisible()).toBe(true);
    expect(await w.locator(".work-filters-toggle").isVisible()).toBe(false);
    await w.context().close();
  }, 90_000);

  it("the issue's block state shows on the issue view; Show on issue turns it back on for someone who may", async () => {
    const owner = await person("Blk Owner");
    const reader = await person("Blk Reader");
    const a = await agent(owner.principalId);
    const epic = await issue(70, "Block epic");
    const s = await set(owner.principalId, a.id, "Block set");
    const d = await doc(owner.principalId, "Block doc", { agentId: a.id, setId: s });
    await grant(d, reader.principalId, "read");
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    // The agent's run started the issue and its write link turns the block on: it decides the block.
    const started = await server.db.run.create({ data: { agentId: a.id, status: "succeeded", trigger: "manual" } });
    await server.db.runAttribution.create({ data: { runId: started.id, workItemId: epic.id, source: "issue_event" } });
    await server.db.agentIssueProject.create({
      data: {
        agentId: a.id,
        provider: "jira",
        projectKey,
        access: "write",
        issueDocumentsBlock: true,
        authorizedById: owner.principalId,
      },
    });
    await server.db.issueDocumentsBlock.create({
      data: {
        workItemId: epic.id,
        agentId: a.id,
        // Written once, then a person deleted it.
        lastWrittenAt: new Date(Date.now() - 60 * 60 * 1000),
        blockRemovedAt: new Date(),
        lastError: "tracker_permission_denied 403",
      },
    });

    const r = await open(reader.cookie, `/d/?issue=jira:${projectKey}-70`);
    await r.locator(".p-block").waitFor();
    expect(await r.locator(".p-block").textContent()).toBe(
      "Turned off on the issue · Last error: tracker_permission_denied 403",
    );
    expect(await r.getByRole("button", { name: "Show on issue" }).count()).toBe(0);
    await r.context().close();

    const p = await open(owner.cookie, `/d/?issue=jira:${projectKey}-70`);
    await p.locator(".p-block").waitFor();
    expect(await p.locator(".p-block-state").textContent()).toBe("Turned off on the issue");
    await p.getByRole("button", { name: "Show on issue" }).click();
    await expect
      .poll(
        async () =>
          (await server.db.issueDocumentsBlock.findUnique({ where: { workItemId: epic.id } }))?.blockRemovedAt,
      )
      .toBe(null);
    await expect.poll(() => p.locator(".p-block-state").textContent()).toBe("Waiting to be written to the issue");
    // Unschedule it at once: a block drain in another test file must not claim this row.
    await server.db.issueDocumentsBlock.update({
      where: { workItemId: epic.id },
      data: { pendingSince: null, nextAttemptAt: null },
    });
    expect(await p.getByRole("button", { name: "Show on issue" }).count()).toBe(0);
    await p.context().close();
  }, 60_000);

  it("the issue view shows the shared name prefix once and keeps each full name as the link's accessible name", async () => {
    const me = await person("Pre Fix");
    const a = await agent(me.principalId);
    const epic = await issue(71, "Widget epic");
    for (const name of ["acme-widget-brief", "acme-widget-design", "acme-widget-qa"]) {
      const s = await set(me.principalId, a.id, name);
      await doc(me.principalId, `Notes for ${name.slice(-3)}`, { agentId: a.id, setId: s });
      await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    }
    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-71`);
    await p.locator(".p-shared").waitFor();
    expect(await p.locator(".p-shared").textContent()).toBe("Shared name: acme-widget");
    expect(await p.locator(".w-title").allTextContents()).toEqual(["brief", "design", "qa"]);
    for (const name of ["acme-widget-brief", "acme-widget-design", "acme-widget-qa"])
      expect(await p.getByRole("button", { name, exact: true }).count()).toBe(1);
    await p.context().close();
  }, 60_000);

  it("a child ticket linked only through a document opens a view of that document; the tracker link is http(s) only", async () => {
    const me = await person("Doc Child");
    const a = await agent(me.principalId);
    const epic = await issue(30, "Doc-linked epic");
    const child = await issue(31, "Doc-linked story", 30);
    await server.db.workItem.update({
      where: { id: epic.id },
      data: { url: `https://jira.example.invalid/browse/${projectKey}-30` },
    });
    await server.db.workItem.update({ where: { id: child.id }, data: { url: "javascript:alert(1)" } });
    const stories = await set(me.principalId, a.id, "Doc stories");
    const story = await doc(me.principalId, "Story: doc-linked", { agentId: a.id, setId: stories });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: stories, source: "person" } });
    await server.db.workIssueLink.create({
      data: { workItemId: child.id, documentId: story, source: "created_ticket" },
    });

    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-30`);
    await p.locator(".project-view h1").waitFor();
    const out = p.getByRole("link", { name: "Open in Jira ↗" });
    expect(await out.getAttribute("href")).toBe(`https://jira.example.invalid/browse/${projectKey}-30`);
    expect(await p.locator(".w-row .w-tracker").first().textContent()).toBe("Jira");
    expect(await p.title()).toBe("Doc-linked epic · Wardby");
    await p
      .locator(".c-row")
      .getByRole("link", { name: /Doc-linked story/ })
      .click();
    await expect.poll(() => p.locator(".project-view h1").textContent()).toContain("Doc-linked story");
    expect(await p.locator(".project-view .w-row .w-title").allTextContents()).toEqual(["Story: doc-linked"]);
    expect(await p.locator(".project-view .p-strip .strip").getAttribute("aria-label")).toBe(
      "Story in progress, Plan not started, Building not started, PR open not started, Merged not started",
    );
    // A javascript: tracker URL is never a link.
    expect(await p.locator(".tracker-link").count()).toBe(0);
    expect(await p.locator('a[href^="javascript"]').count()).toBe(0);
    await p.context().close();
  }, 90_000);

  it("the agent and repository selects filter the rows and live in the address", async () => {
    const me = await person("Fil Filter");
    const one = await agent(me.principalId, `filter-one-${run}`);
    const two = await agent(me.principalId, `filter-two-${run}`);
    await doc(me.principalId, "By one", { agentId: one.id });
    const byTwo = await createDocument(server.db, TEST_CIPHER, {
      ownerId: me.principalId,
      title: "By two",
      markdown: "# By two\n",
      agentId: two.id,
      repository: "acme/web",
    });
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(async () => (await rowTitles(p)).sort()).toEqual(["By one", "By two"]);
    await p.getByRole("combobox", { name: "Agent" }).selectOption({ label: `filter-one-${run}` });
    await expect.poll(() => rowTitles(p)).toEqual(["By one"]);
    expect(new URL(p.url()).searchParams.get("agent")).toBe(one.id);
    await p.getByRole("combobox", { name: "Agent" }).selectOption({ label: "All agents" });
    await expect.poll(async () => (await rowTitles(p)).sort()).toEqual(["By one", "By two"]);
    await p.getByRole("combobox", { name: "Repository" }).selectOption("acme/web");
    await expect.poll(() => rowTitles(p)).toEqual(["By two"]);
    expect(new URL(p.url()).searchParams.get("repo")).toBe("acme/web");
    expect(await p.locator(".w-row a").first().getAttribute("href")).toBe(`/d/${byTwo.id}`);
    // The address alone restores the filter.
    await p.reload();
    await p.locator(".work-page").waitFor();
    await expect.poll(() => rowTitles(p)).toEqual(["By two"]);
    expect(await p.getByRole("combobox", { name: "Repository" }).inputValue()).toBe("acme/web");
    await p.context().close();
  }, 90_000);

  it("keeps focus on a keyboard-toggled control and on a tab across redraws and live refreshes", async () => {
    const me = await person("Kay Keyboard");
    const other = await person("Kip Other");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Focus set");
    const d = await doc(me.principalId, "Focus doc", { agentId: a.id, setId: s });
    await grant(d, other.principalId, "comment");
    const old = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000);
    const quietSet = await set(me.principalId, a.id, "Quiet focus");
    const quietDoc = await doc(me.principalId, "Quiet doc", { agentId: a.id, setId: quietSet });
    await server.db.document.update({ where: { id: quietDoc }, data: { updatedAt: old } });
    await server.db.documentSet.update({ where: { id: quietSet }, data: { updatedAt: old } });
    const p = await open(me.cookie, "/d/?tab=active");
    await p.locator(".live-state.live").waitFor({ timeout: 10_000 });

    // A row's toggle, opened from the keyboard, keeps focus through a live refresh.
    await p.getByRole("button", { name: "Focus set" }).focus();
    await p.keyboard.press("Enter");
    expect(await focusKey(p)).toBe(`row:${s}:toggle`);
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [other.principalId],
    });
    const row = p.locator(".w-row", { hasText: "Focus set" });
    await expect.poll(() => row.locator(".w-state").textContent(), { timeout: 10_000 }).toMatch(/^In review/);
    expect(await focusKey(p)).toBe(`row:${s}:toggle`);
    expect(await row.locator(".w-toggle").getAttribute("aria-expanded")).toBe("true");

    // The Gone quiet toggle, pressed from the keyboard, stays focused (it is updated in place).
    await p.getByRole("button", { name: /^Gone quiet/ }).focus();
    await p.keyboard.press("Enter");
    await expect.poll(() => p.locator(".quiet .w-title").allTextContents()).toEqual(["Quiet focus"]);
    expect(await focusKey(p)).toBe("fold:quiet");
    await p.keyboard.press("Enter");
    expect(await p.getByRole("button", { name: /^Gone quiet/ }).getAttribute("aria-expanded")).toBe("false");
    expect(await focusKey(p)).toBe("fold:quiet");

    // A tab chosen with the arrow keys keeps focus after its data loads.
    await p.getByRole("tab", { name: /^Active/ }).focus();
    await p.keyboard.press("ArrowRight");
    await expect.poll(() => selectedTab(p)).toMatch(/^Done/);
    await p.locator(".work-panel .empty").waitFor();
    expect(await focusKey(p)).toBe("tab:approved");
    await p.keyboard.press("ArrowRight");
    await expect.poll(() => selectedTab(p)).toMatch(/^Projects/);
    await p.locator(".work-panel .empty, .work-panel .strip").first().waitFor();
    expect(await focusKey(p)).toBe("tab:projects");
    await p.context().close();
  }, 90_000);

  it("an ended session sends the page to sign in on its next request", async () => {
    const me = await person("Sid Session");
    await doc(me.principalId, "Session doc");
    const p = await open(me.cookie, "/d/?tab=active");
    await server.db.webSession.deleteMany({ where: { principalId: me.principalId } });
    await p.getByRole("tab", { name: /^Done/ }).click();
    await expect.poll(() => new URL(p.url()).pathname, { timeout: 10_000 }).toBe("/web/login");
    await p.context().close();
  }, 90_000);

  it("switching back to a tab (by click or Back) refetches it: changes made while away show", async () => {
    const me = await person("Tab Returner");
    const a = await agent(me.principalId);
    await doc(me.principalId, "First active");
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(() => rowTitles(p)).toEqual(["First active"]);
    await p.getByRole("tab", { name: /^Done/ }).click();
    await p.locator(".work-panel .empty").waitFor();
    await doc(me.principalId, "Made while away");
    await p.getByRole("tab", { name: /^Active/ }).click();
    await expect.poll(async () => (await rowTitles(p)).sort()).toEqual(["First active", "Made while away"]);

    // Projects: a project added while on another tab shows on return through Back.
    await p.getByRole("tab", { name: /^Projects/ }).click();
    await p.locator(".work-panel .empty").waitFor();
    await p.getByRole("tab", { name: /^Done/ }).click();
    await expect.poll(() => selectedTab(p)).toMatch(/^Done/);
    const item = await issue(40, "Added while away");
    const s = await set(me.principalId, a.id, "Away set");
    await doc(me.principalId, "Away doc", { agentId: a.id, setId: s });
    await server.db.workIssueLink.create({ data: { workItemId: item.id, setId: s, source: "person" } });
    await p.goBack();
    await expect.poll(() => selectedTab(p)).toMatch(/^Projects/);
    await expect.poll(() => p.locator(".work-panel .p-name").allTextContents()).toEqual(["Added while away"]);
    await p.context().close();
  }, 90_000);

  // ---- row actions, the favicon dot, the search box, and coming back ----

  const iconHref = (p: Page) => p.locator('link[rel="icon"]').getAttribute("href");
  /** The scroll the current history entry recorded (work.ts markEntry), or null. */
  const entryScroll = (p: Page) =>
    p.evaluate<number | null>(
      "(history.state && typeof history.state.workScroll === 'number') ? history.state.workScroll : null",
    );
  /** The scroll the page map remembers for a page key (work-view-state.ts), or null. */
  const pageScroll = (p: Page, key: string) =>
    p.evaluate<number | null>(
      `(() => { try { const list = JSON.parse(sessionStorage.getItem("wardby.work.pages") || "[]"); const e = list.find((x) => x[0] === ${JSON.stringify(key)}); return e ? e[1].scrollY : null; } catch { return null; } })()`,
    );

  it("Approve from the index approves the document and takes the row off Waiting for me; the icon loses its dot", async () => {
    const asker = await person("Abe Asker");
    const reviewer = await person("Rey Approver");
    const a = await agent(asker.principalId);
    const s = await set(asker.principalId, a.id, "Approve me");
    const d = await doc(asker.principalId, "Approve story", { agentId: a.id, setId: s });
    await grant(d, reviewer.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [reviewer.principalId],
    });
    const p = await open(reviewer.cookie);
    expect(await selectedTab(p)).toMatch(/^Waiting for me/);
    await expect.poll(() => iconHref(p)).toBe(WORK_FAVICON.waiting);
    await p.getByRole("button", { name: "Approve me" }).click();
    const row = p.locator(".w-row", { hasText: "Approve me" });
    expect(await row.getByRole("link", { name: "Open to review" }).getAttribute("href")).toBe(`/d/${d}?tab=review`);
    await row.getByRole("button", { name: "Approve v1" }).click();
    await expect.poll(() => rowTitles(p)).toEqual([]);
    expect((await server.db.document.findUnique({ where: { id: d } }))?.reviewState).toBe("approved");
    await expect.poll(() => iconHref(p)).toBe(WORK_FAVICON.plain);
    await p.context().close();
  }, 90_000);

  it("Archive on an Active row asks in the row: Cancel keeps it, Archive removes it", async () => {
    const me = await person("Ada Archiver");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Drafts to drop");
    const one = await doc(me.principalId, "Drop A", { agentId: a.id, setId: s });
    const two = await doc(me.principalId, "Drop B", { agentId: a.id, setId: s });
    const p = await open(me.cookie, "/d/?tab=active");
    // A plain icon: nothing waits for this person.
    expect(await iconHref(p)).toBe(WORK_FAVICON.plain);
    // The Projects badge is filled on Active, without opening Projects (its own count request).
    await expect.poll(() => p.locator("#tab-projects .count").isVisible()).toBe(true);
    expect(await p.locator("#tab-projects .count").textContent()).toMatch(/^\d+$/);
    const row = p.locator(".w-row", { hasText: "Drafts to drop" });
    await menuItem(row, "Archive");
    const confirm = row.locator(".w-confirm");
    expect(await confirm.textContent()).toContain(
      "Archive 2 documents? They leave the index. You can unarchive them from each document's page.",
    );
    expect(await focusKey(p)).toBe(`row:${s}:archive-cancel`);
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(await row.locator(".w-confirm").count()).toBe(0);
    expect(await focusKey(p)).toBe(`row:${s}:more`);
    // The keyboard: Enter opens the menu, End reaches Archive (last), Enter asks, Escape cancels.
    await p.keyboard.press("Enter");
    await p.keyboard.press("End");
    expect(await focusKey(p)).toBe(`row:${s}:more-archive`);
    await p.keyboard.press("Enter");
    expect(await row.locator(".w-confirm").count()).toBe(1);
    await p.keyboard.press("Escape");
    expect(await row.locator(".w-confirm").count()).toBe(0);
    expect(await rowTitles(p)).toContain("Drafts to drop");
    await menuItem(row, "Archive");
    await row.locator(".w-confirm").getByRole("button", { name: "Archive" }).click();
    await expect.poll(() => rowTitles(p)).not.toContain("Drafts to drop");
    for (const id of [one, two])
      expect((await server.db.document.findUnique({ where: { id } }))?.reviewState).toBe("archived");
    await p.context().close();
  }, 90_000);

  it("Choose… opens the first option's page with the choice step open", async () => {
    const asker = await person("Cy Chooser-owner");
    const chooser = await person("Cleo Chooser");
    const a = await agent(asker.principalId);
    const s = await set(asker.principalId, a.id, "Layouts");
    const ids: string[] = [];
    for (const letter of ["a", "b"]) {
      const id = (
        await createDocument(server.db, TEST_CIPHER, {
          ownerId: asker.principalId,
          title: `Layout ${letter.toUpperCase()}`,
          markdown: `# Layout ${letter}\n`,
          agentId: a.id,
          setId: s,
          option: `layout-${letter}`,
        })
      ).id;
      ids.push(id);
      await grant(id, chooser.principalId, "comment");
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: id,
        viewer: { kind: "principal", principalId: asker.principalId },
        reviewers: [chooser.principalId],
      });
    }
    const p = await open(chooser.cookie);
    const choose = p.locator(".w-row", { hasText: "Layouts" }).getByRole("link", { name: "Choose…" });
    const href = await choose.getAttribute("href");
    expect(href).toMatch(new RegExp(`^/d/(${ids.join("|")})\\?step=choose$`));
    await choose.click();
    await p.waitForURL((u) => u.pathname !== "/d/");
    await p.locator('[role="group"][aria-label="Choose this option"]').waitFor({ timeout: 20_000 });
    // The step parameter is dropped from the address once read.
    expect(new URL(p.url()).searchParams.get("step")).toBeNull();
    expect(await server.db.document.count({ where: { id: { in: ids }, reviewState: "approved" } })).toBe(0);
    await p.context().close();
  }, 90_000);

  it("clearing the search box re-runs the list without pressing Search", async () => {
    const me = await person("Sam Searcher");
    const a = await agent(me.principalId);
    await doc(me.principalId, "Alpha doc", { agentId: a.id, setId: await set(me.principalId, a.id, "Alpha work") });
    await doc(me.principalId, "Beta doc", { agentId: a.id, setId: await set(me.principalId, a.id, "Beta work") });
    const p = await open(me.cookie, "/d/?tab=active&q=Beta");
    await expect.poll(() => rowTitles(p)).toEqual(["Beta work"]);
    const box = p.getByRole("searchbox", { name: "Search work" });
    await box.fill("");
    await p.evaluate("document.querySelector('input[type=search]').dispatchEvent(new Event('search'))");
    await expect.poll(() => rowTitles(p)).toEqual(expect.arrayContaining(["Alpha work", "Beta work"]));
    expect(new URL(p.url()).searchParams.get("q")).toBeNull();
    // Escape in the box clears an applied search too.
    await box.fill("Beta");
    await box.press("Enter");
    await expect.poll(() => rowTitles(p)).toEqual(["Beta work"]);
    await box.press("Escape");
    await expect.poll(() => rowTitles(p)).toEqual(expect.arrayContaining(["Alpha work", "Beta work"]));
    expect(new URL(p.url()).searchParams.get("q")).toBeNull();
    await p.context().close();
  }, 90_000);

  it("coming back to Work (the crumb, or Back) restores the tab, the open row and the scroll", async () => {
    const me = await person("Rita Returner");
    const a = await agent(me.principalId);
    let target = "";
    let targetDoc = "";
    for (let i = 0; i < 14; i++) {
      const s = await set(me.principalId, a.id, `Return ${String(i).padStart(2, "0")}`);
      const d = await doc(me.principalId, `Return doc ${i}`, { agentId: a.id, setId: s });
      if (i === 3) {
        target = s;
        targetDoc = d;
      }
    }
    const context = await browser.newContext({ viewport: { width: 1000, height: 500 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    await p.goto(`${server.origin}/d/?tab=active`);
    await p.locator(".work-page").waitFor({ timeout: 20_000 });
    await expect.poll(() => rowTitles(p).then((t) => t.length)).toBe(14);
    const toggle = p.locator(`[data-focus-key="row:${target}:toggle"]`);
    await toggle.click();
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    await p.evaluate("window.scrollTo(0, 300)");
    const scrolled = await p.evaluate<number>("window.scrollY");
    await expect.poll(() => pageScroll(p, "index:active")).toBe(scrolled);
    expect(scrolled).toBeGreaterThan(100);

    const back = async () => {
      await p.locator(".work-page").waitFor({ timeout: 20_000 });
      await expect.poll(() => selectedTab(p)).toMatch(/^Active/);
      await expect
        .poll(() => p.locator(`[data-focus-key="row:${target}:toggle"]`).getAttribute("aria-expanded"))
        .toBe("true");
      await expect.poll(async () => Math.abs((await p.evaluate<number>("window.scrollY")) - scrolled)).toBeLessThan(60);
    };

    // Open a document, then its "Work" crumb (a bare /d/).
    await p.goto(`${server.origin}/d/${targetDoc}`);
    await p.locator("a.crumb", { hasText: "Work" }).click();
    await p.waitForURL((u) => u.pathname === "/d/");
    await back();
    expect(new URL(p.url()).searchParams.get("tab")).toBe("active");

    // Again with the browser's Back.
    await p.goto(`${server.origin}/d/${targetDoc}`);
    await p.goBack();
    await back();

    // An address that names a tab wins over what was remembered.
    await p.goto(`${server.origin}/d/?tab=approved`);
    await expect.poll(() => selectedTab(p)).toMatch(/^Done/);
    await context.close();
  }, 120_000);

  it("Archive on a set with a rejected option archives every member, and the set leaves the index", async () => {
    const me = await person("Opal Optioner");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Options gone");
    const ids: string[] = [];
    for (const letter of ["a", "b"])
      ids.push(
        (
          await createDocument(server.db, TEST_CIPHER, {
            ownerId: me.principalId,
            title: `Opt ${letter}`,
            markdown: `# Opt ${letter}\n`,
            agentId: a.id,
            setId: s,
            option: `opt-${letter}`,
          })
        ).id,
      );
    await server.db.document.update({ where: { id: ids[1] }, data: { reviewState: "rejected" } });
    const p = await open(me.cookie, "/d/?tab=active");
    const row = p.locator(".w-row", { hasText: "Options gone" });
    await menuItem(row, "Archive");
    expect(await row.locator(".w-confirm").textContent()).toContain("Archive 2 documents?");
    await row.locator(".w-confirm").getByRole("button", { name: "Archive" }).click();
    await expect.poll(() => rowTitles(p)).not.toContain("Options gone");
    for (const id of ids)
      expect((await server.db.document.findUnique({ where: { id } }))?.reviewState).toBe("archived");
    await p.context().close();
  }, 90_000);

  it("Back and Forward inside the page land where each entry was scrolled to (index tab and issue view)", async () => {
    const me = await person("Sol Scroller");
    const a = await agent(me.principalId);
    const epic = await issue(77, "Tall project");
    for (let i = 0; i < 14; i++) {
      const s = await set(me.principalId, a.id, `Scroll ${String(i).padStart(2, "0")}`);
      await doc(me.principalId, `Scroll doc ${i}`, { agentId: a.id, setId: s });
      await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    }
    const context = await browser.newContext({ viewport: { width: 1000, height: 400 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    const scrollY = () => p.evaluate<number>("window.scrollY");
    // Waits until the scroll is within 60 px of `want` (it is put back after the view draws).
    const near = async (want: number) => {
      await expect.poll(async () => Math.abs((await scrollY()) - want)).toBeLessThan(60);
    };
    await p.goto(`${server.origin}/d/?tab=active`);
    await expect.poll(() => rowTitles(p).then((t) => t.length)).toBe(14);
    await p.evaluate("window.scrollTo(0, 280)");
    const indexY = await scrollY();
    await expect.poll(() => entryScroll(p)).toBe(indexY);
    expect(indexY).toBeGreaterThan(150);

    // To the issue view (in the page), scroll it, then Back to the index and Forward to the issue view.
    // A click that does not scroll the link into view first (the row may be above the fold).
    await p.locator(".w-row", { hasText: "Scroll 13" }).locator(".w-issue").dispatchEvent("click");
    await p.locator(".project-view").waitFor();
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(14);
    await p.evaluate("window.scrollTo(0, 120)");
    const issueY = await scrollY();
    await expect.poll(() => entryScroll(p)).toBe(issueY);
    expect(issueY).toBeGreaterThan(60);
    await p.goBack();
    await expect.poll(() => selectedTab(p)).toMatch(/^Active/);
    await near(indexY);
    await p.goForward();
    await p.locator(".project-view").waitFor();
    await near(issueY);
    await context.close();
  }, 120_000);

  it("each tab remembers its own open rows: a row open on Waiting for me is not open on Active, and is again on return", async () => {
    const asker = await person("Tom Tabasker");
    const me = await person("Tia Tabber");
    const a = await agent(asker.principalId);
    const shared = await set(asker.principalId, a.id, "On both tabs");
    const d = await doc(asker.principalId, "Both doc", { agentId: a.id, setId: shared });
    await grant(d, me.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [me.principalId],
    });
    const p = await open(me.cookie, "/d/?tab=waiting");
    const toggle = () => p.locator(`[data-focus-key="row:${shared}:toggle"]`);
    await toggle().click();
    expect(await toggle().getAttribute("aria-expanded")).toBe("true");
    // The same row on Active is that tab's own: closed.
    await p.getByRole("tab", { name: /^Active/ }).click();
    await expect.poll(() => selectedTab(p)).toMatch(/^Active/);
    await expect.poll(() => toggle().count()).toBe(1);
    expect(await toggle().getAttribute("aria-expanded")).toBe("false");
    // Back on Waiting for me (and after a reload of another tab): open again.
    await p.getByRole("tab", { name: /^Waiting for me/ }).click();
    await expect.poll(() => toggle().getAttribute("aria-expanded")).toBe("true");
    await p.goto(`${server.origin}/d/?tab=active`);
    await p.locator(".work-page").waitFor({ timeout: 20_000 });
    await p.getByRole("tab", { name: /^Waiting for me/ }).click();
    await expect.poll(() => toggle().count()).toBe(1);
    await expect.poll(() => toggle().getAttribute("aria-expanded")).toBe("true");
    await p.context().close();
  }, 90_000);

  it("the issue view remembers its open rows and scroll: Back from a document, and through the Projects row", async () => {
    const me = await person("Iris Issueviewer");
    const a = await agent(me.principalId);
    const epic = await issue(88, "Remembered project");
    let target = "";
    let targetDoc = "";
    for (let i = 0; i < 12; i++) {
      const s = await set(me.principalId, a.id, `Remember ${String(i).padStart(2, "0")}`);
      const d = await doc(me.principalId, `Remember doc ${i}`, { agentId: a.id, setId: s });
      await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
      if (i === 6) {
        target = s;
        targetDoc = d;
      }
    }
    const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    const scrollY = () => p.evaluate<number>("window.scrollY");
    const toggle = () => p.locator(`[data-focus-key="row:${target}:toggle"]`);
    await p.goto(`${server.origin}/d/?issue=jira:${projectKey}-88`);
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(12);
    await toggle().click();
    expect(await toggle().getAttribute("aria-expanded")).toBe("true");
    await p.evaluate("window.scrollTo(0, 200)");
    const y = await scrollY();
    await expect.poll(() => pageScroll(p, `issue:jira:${projectKey}-88`)).toBe(y);
    expect(y).toBeGreaterThan(100);

    // Open one of its documents, then Back.
    await p.goto(`${server.origin}/d/${targetDoc}`);
    await p.goBack();
    await p.locator(".project-view").waitFor({ timeout: 20_000 });
    await expect.poll(() => toggle().getAttribute("aria-expanded")).toBe("true");
    await expect.poll(async () => Math.abs((await scrollY()) - y)).toBeLessThan(60);

    // Leave through the Work crumb and come back through the Projects row.
    await p.locator("header .crumbs a", { hasText: "Work" }).click();
    await p.locator(".work-index").waitFor();
    await p.getByRole("tab", { name: /^Projects/ }).click();
    await p.locator(".work-panel .p-name", { hasText: "Remembered project" }).click();
    await p.locator(".project-view").waitFor();
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(12);
    await expect.poll(() => toggle().getAttribute("aria-expanded")).toBe("true");
    await context.close();
  }, 120_000);

  it("a set crumb's #stage- link puts that stage at the top, over the view's remembered scroll", async () => {
    const me = await person("Hal Hashfollower");
    const a = await agent(me.principalId);
    const epic = await issue(91, "Hash project");
    let target = "";
    let targetDoc = "";
    for (let i = 0; i < 12; i++) {
      const s = await set(me.principalId, a.id, `Hash ${String(i).padStart(2, "0")}`);
      const d = await doc(me.principalId, `Hash doc ${i}`, { agentId: a.id, setId: s });
      await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
      if (i === 3) {
        target = s;
        targetDoc = d;
      }
    }
    const context = await browser.newContext({ viewport: { width: 1200, height: 420 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    const key = `issue:jira:${projectKey}-91`;
    await p.goto(`${server.origin}/d/?issue=jira:${projectKey}-91`);
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(12);
    // Scrolled to the top of the view: that is what it remembers.
    await p.evaluate("window.scrollTo(0, 0)");
    await p.evaluate("window.scrollTo(0, 1)");
    await expect.poll(() => pageScroll(p, key)).toBe(1);
    // A document of a lower set, then its set crumb (?issue=…#stage-<id>).
    await p.goto(`${server.origin}/d/${targetDoc}`);
    const crumb = p.locator("a.crumb", { hasText: "Hash 03" });
    expect(await crumb.getAttribute("href")).toBe(`/d/?issue=jira:${projectKey}-91#stage-${target}`);
    await crumb.click();
    await p.locator(".project-view").waitFor({ timeout: 20_000 });
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(12);
    await expect
      .poll(async () => Math.abs((await p.locator(`#stage-${target}`).boundingBox())?.y ?? 999))
      .toBeLessThan(40);
    await context.close();
  }, 120_000);

  it("a slow arrival that a later one overtook does not move the page when it finally lands", async () => {
    const me = await person("Ola Overtaker");
    const a = await agent(me.principalId);
    for (let i = 0; i < 14; i++)
      await doc(me.principalId, `Overtaken ${i}`, {
        agentId: a.id,
        setId: await set(me.principalId, a.id, `Over ${i}`),
      });
    for (let i = 0; i < 25; i++)
      await approve(await doc(me.principalId, `Over approved ${String(i).padStart(2, "0")}`));
    const context = await browser.newContext({ viewport: { width: 1000, height: 400 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    const scrollY = () => p.evaluate<number>("window.scrollY");
    await p.goto(`${server.origin}/d/?tab=active`);
    await expect.poll(() => rowTitles(p).then((t) => t.length)).toBe(14);
    // Approved, scrolled well down; then Active, at the top.
    await p.getByRole("tab", { name: /^Done/ }).click();
    await expect.poll(() => p.locator(".work-panel .w-title").count()).toBe(25);
    await p.evaluate("window.scrollTo(0, 500)");
    const approvedY = await scrollY();
    expect(approvedY).toBeGreaterThan(300);
    await expect.poll(() => entryScroll(p)).toBe(approvedY);
    // A click that does not scroll the tab into view first, so the Approved entry keeps its scroll.
    await p.getByRole("tab", { name: /^Active/ }).dispatchEvent("click");
    await expect.poll(() => selectedTab(p)).toMatch(/^Active/);
    await p.evaluate("window.scrollTo(0, 0)");
    await expect.poll(() => entryScroll(p)).toBe(0);

    // Back to Approved and Forward to Active, both lists held back. Active's lands first; Approved's (the overtaken
    // arrival's) after it.
    const hold = (pattern: RegExp) => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((r) => (release = r));
      void p.route(pattern, async (route) => {
        await held;
        await route.continue();
      });
      return release;
    };
    const releaseApproved = hold(/\/web\/api\/work\?tab=approved/);
    const releaseActive = hold(/\/web\/api\/work\?tab=active/);
    await p.goBack();
    await p.goForward();
    await expect.poll(() => selectedTab(p)).toMatch(/^Active/);
    // Each list, when it lands, redraws the rows: watch the rows for it.
    const watchRows = () =>
      p.evaluate(
        "window.__redrawn = false; new MutationObserver(() => { window.__redrawn = true; }).observe(document.querySelector('.work-panel .panel-content'), { childList: true, subtree: true })",
      );
    await watchRows();
    releaseActive();
    await expect.poll(() => p.evaluate<boolean>("window.__redrawn")).toBe(true);
    await expect.poll(scrollY).toBe(0);
    await watchRows();
    releaseApproved();
    await expect.poll(() => p.evaluate<boolean>("window.__redrawn")).toBe(true);
    // Had it still been allowed to, it would now scroll to Approved's 500 within a frame or two: watch for a second.
    await expect(expect.poll(scrollY, { timeout: 1000 }).toBeGreaterThan(0)).rejects.toThrow();
    expect(await scrollY()).toBe(0);
    expect(await selectedTab(p)).toMatch(/^Active/);
    await context.close();
  }, 120_000);

  it("park_issue_with_reason: Park… asks for a reason, parks the issue's sets, shows Parked with the reason, and Unpark undoes it", async () => {
    const me = await person("Pia Parker");
    const a = await agent(me.principalId);
    const epic = await issue(95, "Parked project");
    const s = await set(me.principalId, a.id, "Parked set");
    await doc(me.principalId, "Parked doc", { agentId: a.id, setId: s });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-95`);
    // Park… and Stop… show their icon and label, named for their action, with a tooltip that explains it: the
    // issue's own wording on the issue header.
    const parkButton = p.getByRole("button", { name: "Park…" }).first();
    expect((await parkButton.textContent())?.trim()).toBe("Park…");
    const issueControls = p.locator(".p-head-actions");
    expect(await issueControls.getByRole("button", { name: "Park…" }).getAttribute("title")).toBe(
      WORK_STATE_CONTROL_HELP.issue.parked,
    );
    expect(await issueControls.getByRole("button", { name: "Stop…" }).getAttribute("title")).toBe(
      WORK_STATE_CONTROL_HELP.issue.stopped,
    );
    expect(await p.locator(".w-row").getByRole("button", { name: "Stop…" }).first().getAttribute("title")).toBe(
      WORK_STATE_CONTROL_HELP.set.stopped,
    );
    // A short line under each, visible on the issue header and the rows alike (#721 D3).
    expect(await issueControls.locator(".w-control-note").allTextContents()).toEqual([
      WORK_STATE_CONTROL_LINES.parked,
      WORK_STATE_CONTROL_LINES.stopped,
    ]);
    expect(await p.locator(".w-row .w-control-note").first().isVisible()).toBe(true);
    // Keyboard focus shows a visible outline (reached by the keyboard, so :focus-visible applies).
    await parkButton.focus();
    await p.keyboard.press("Tab");
    await p.keyboard.press("Shift+Tab");
    // Read from the focused element itself: a live refresh may redraw the button meanwhile (focus is kept by its key).
    expect(await focusKey(p)).toBe("issue-park");
    expect(
      await p.evaluate<string>("document.activeElement ? getComputedStyle(document.activeElement).outlineStyle : ''"),
    ).toBe("solid");
    await parkButton.click();
    const dialog = p.locator("dialog.work-dialog");
    expect(await dialog.locator("h2").textContent()).toBe("Park the work");
    // A reason is required: an empty one is explained, and the dialog stays open.
    await dialog.getByRole("button", { name: "Park", exact: true }).click();
    await expect.poll(() => dialog.locator(".dlg-error").textContent()).toBe("Say why: a reason is required.");
    // The box takes at most 500 characters.
    await dialog.locator("textarea").fill("x".repeat(520));
    expect(await dialog.locator("textarea").inputValue()).toHaveLength(500);
    await dialog.locator("textarea").fill("Waiting on <b>legal</b>");
    await dialog.getByRole("button", { name: "Park", exact: true }).click();
    await expect.poll(() => p.locator(".p-work .w-flag-parked").textContent()).toBe("Parked: Waiting on <b>legal</b>");
    // The reason is text: no markup came of it.
    expect(await p.locator(".p-work .w-reason b").count()).toBe(0);
    const row = await server.db.documentSet.findUnique({ where: { id: s }, select: { workState: true } });
    expect(row?.workState).toBe("parked");
    // The set's row says it is parked with the issue, and gives the issue's reason.
    await expect
      .poll(() => p.locator(".w-row .w-flag-parked").textContent())
      .toBe(`Parked with ${projectKey}-95: Waiting on <b>legal</b>`);
    // Its state badge and its strip stage read Parked, never Working or not started; it waits on no one.
    expect(await p.locator(".w-row .w-state").textContent()).toBe("Parked");
    expect(await p.locator(".strip .stage-sub").first().textContent()).toBe("Parked");
    expect(await p.locator(".strip").first().getAttribute("aria-label")).toBe("Parked set parked");
    expect(await p.locator(".w-row .w-meta").textContent()).not.toContain("waiting on");
    expect(await p.locator(".p-waiting").count()).toBe(0);
    // Parked work offers Unpark (the secondary pill, explained), on the issue and on its set, never Reopen.
    expect(await p.getByRole("button", { name: "Reopen", exact: true }).count()).toBe(0);
    expect(await p.locator(".w-row").getByRole("button", { name: "Unpark" }).getAttribute("class")).toBe(
      "pill neutral",
    );
    const unpark = issueControls.getByRole("button", { name: "Unpark" });
    expect(await unpark.getAttribute("class")).toBe("pill neutral");
    expect(await unpark.getAttribute("title")).toBe(WORK_STATE_OPEN_TEXT.parked.help);
    await unpark.click();
    await expect.poll(() => p.locator(".w-flag-parked").count()).toBe(0);
    expect((await server.db.documentSet.findUnique({ where: { id: s }, select: { workState: true } }))?.workState).toBe(
      null,
    );
    await p.context().close();
  }, 90_000);

  it("stage_close: a set its router closed as replaced leaves Active for Done, its documents badged Carried forward", async () => {
    const me = await person("Cleo Closer");
    const writer = await agent(me.principalId);
    const router = await server.db.agent.create({
      data: {
        name: `rt-${randomUUID().slice(0, 6)}`,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: me.principalId,
        router: true,
      },
    });
    agents.push(router.id);
    const routed = async (name: string) =>
      (
        await server.db.documentSet.create({
          data: { agentId: writer.id, ownerId: me.principalId, name, routerAgentId: router.id },
          select: { id: true },
        })
      ).id;
    const directions = await routed("Directions closed");
    const one = await doc(me.principalId, "Direction one", { agentId: writer.id, setId: directions });
    const two = await doc(me.principalId, "Direction two", { agentId: writer.id, setId: directions });
    // Draft options: a request for changes on one counts for that option alone, so the stage may still carry on
    // (#721 R8-5: only the set's reviewed document, never an option, blocks a carry).
    await server.db.document.update({ where: { id: one }, data: { option: "A" } });
    await server.db.document.update({ where: { id: two }, data: { option: "B" } });
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: one,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [me.principalId],
    });
    // Every reviewer has spoken (changes requested): the stage may close.
    await reviewDocument(server.db, TEST_CIPHER, {
      documentId: one,
      viewer: { kind: "principal", principalId: me.principalId },
      verdict: "request_changes",
      versionNumber: 1,
    });
    const critique = await doc(me.principalId, "Critique", {
      agentId: writer.id,
      setId: await routed("Critique next"),
    });
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(() => rowTitles(p)).toContain("Directions closed");
    const run = await server.db.run.create({ data: { agentId: router.id } });
    await closeStage(server.db, TEST_CIPHER, {
      setId: directions,
      outcome: "replaced",
      byDocumentId: critique,
      viewer: { kind: "agent", agentId: router.id, runId: run.id },
    });
    await p.reload();
    await p.locator(".work-page").waitFor();
    await expect.poll(() => rowTitles(p)).not.toContain("Directions closed");
    await p.getByRole("tab", { name: /^Done/ }).click();
    const row = p.locator(".w-row", { hasText: "Directions closed" });
    await row.waitFor();
    expect(await row.locator(".w-state").textContent()).toBe("Done · nothing accepted");
    await row.getByRole("button", { name: "Directions closed" }).click();
    await expect
      .poll(() => row.locator(".w-doc-state").allTextContents())
      .toEqual(["Carried forward", "Carried forward"]);
    await p.context().close();
  }, 90_000);

  it("stop_work_from_row: Stop… stops the work's run and says so, the just-stopped set is open on the Done tab (not folded away), and Reopen brings it back", async () => {
    const me = await person("Sol Stopper");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Stopped set");
    const d = await doc(me.principalId, "Stopped doc", { agentId: a.id, setId: s });
    const going = await server.db.run.create({ data: { agentId: a.id, status: "running", trigger: "manual" } });
    await server.db.runDocumentGrant.create({ data: { runId: going.id, documentId: d } });
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(() => rowTitles(p)).toEqual(["Stopped set"]);
    await p.locator(".w-row").getByRole("button", { name: "Stop…" }).click();
    const dialog = p.locator("dialog.work-dialog");
    // It opens on its reason box, never on Stop: Enter never confirms it by accident (#721 4f).
    await expect
      .poll(() => dialog.locator("textarea").evaluate((el) => el === el.ownerDocument.activeElement))
      .toBe(true);
    // Cancel is a neutral pill; Stop is the danger action (#721 4f).
    expect(await dialog.getByRole("button", { name: "Cancel" }).getAttribute("class")).toBe("pill neutral");
    await dialog.locator("textarea").fill("No longer needed");
    await dialog.getByRole("button", { name: "Stop", exact: true }).click();
    // The dialog says what happened to the runs, then closes on Close.
    await expect
      .poll(() => dialog.locator(".dlg-result").textContent())
      .toBe("Stopped: no one is asked any more and nothing new starts. 1 run stopped.");
    expect((await server.db.run.findUniqueOrThrow({ where: { id: going.id } })).status).toBe("cancelled");
    await dialog.getByRole("button", { name: "Close" }).click();
    // It leaves Active (and Gone quiet) for the Done tab, open there for a day (#721 R6-4), not in the Stopped fold.
    await expect.poll(() => rowTitles(p)).toEqual([]);
    await p.getByRole("tab", { name: /^Done/ }).click();
    // Done lists its rows under month headings.
    await expect
      .poll(() => p.locator(".work-panel .panel-content .month-group .w-row .w-title").allTextContents())
      .toEqual(["Stopped set"]);
    expect(await p.locator(".stopped-group").isHidden()).toBe(true);
    // The chip says Stopped once; one line says who (#721 D-R16-4), no flag repeats it.
    expect(await p.locator(".w-row .w-flag-stopped").count()).toBe(0);
    expect(await p.locator(".w-row .w-ended-stopped").textContent()).toMatch(/^Stopped by /);
    // Stopped work keeps Reopen, a quiet (tonal) pill in a list of ended work.
    const reopen = p.locator(".w-row").getByRole("button", { name: "Reopen" });
    expect(await reopen.getAttribute("class")).toBe("pill");
    await reopen.click();
    await expect.poll(() => rowTitles(p)).toEqual([]);
    await p.getByRole("tab", { name: /^Active/ }).click();
    await expect.poll(() => rowTitles(p)).toEqual(["Stopped set"]);
    // Reopening restarts no run.
    expect((await server.db.run.findUniqueOrThrow({ where: { id: going.id } })).status).toBe("cancelled");
    await server.db.runDocumentGrant.deleteMany({ where: { runId: going.id } });
    await p.context().close();
  }, 90_000);

  it("mark_project_done: Mark project done is offered while work is still open, wraps the issue's work up as Finished (not Stopped), says so, and Reopen brings it back (#721 recovery 4, R6-1)", async () => {
    const me = await person("Dana Done");
    const a = await agent(me.principalId);
    const epic = await issue(98, "Done project");
    const s = await set(me.principalId, a.id, "Done set");
    await doc(me.principalId, "Done doc", { agentId: a.id, setId: s });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    // A draft still waits on its writer: the project's wrap-up is offered all the same, beside Stop….
    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-98`);
    const done = p.locator(".p-head-actions").getByRole("button", { name: "Mark project done" });
    await done.waitFor();
    expect(await p.locator(".p-head-actions").getByRole("button", { name: "Stop…" }).count()).toBe(1);
    await done.click();
    const dialog = p.locator("dialog.work-dialog");
    expect(await dialog.locator("h2").textContent()).toBe("Mark project done");
    // The reason is optional: submitted empty. The dialog says what it did, then closes on Close.
    await dialog.getByRole("button", { name: "Mark project done", exact: true }).click();
    await expect
      .poll(() => dialog.locator(".dlg-result").textContent())
      .toBe("Done: no one is asked any more and nothing new starts. No agent was working on it.");
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => p.locator(".p-work .w-flag-completed").textContent()).toBe("Done");
    // The project reads Done; its draft stage, which nothing accepted, is stopped rather than marked Done (critic
    // round 10: a wrap-up never makes an unfinished stage read as accepted).
    expect((await server.db.documentSet.findUnique({ where: { id: s }, select: { workState: true } }))?.workState).toBe(
      "stopped",
    );
    expect(await p.locator(".p-work .w-flag-stopped").count()).toBe(0);
    const reopen = p.locator(".p-head-actions").getByRole("button", { name: "Reopen" });
    await reopen.click();
    await expect.poll(() => p.locator(".w-flag-completed").count()).toBe(0);
    expect((await server.db.documentSet.findUnique({ where: { id: s }, select: { workState: true } }))?.workState).toBe(
      null,
    );
    await p.context().close();
  }, 90_000);

  it("input_changed_popover: the Input changed chip opens on click (never focus), lists the input with v1 → v2, and its footer's Dismiss flag clears it", async () => {
    const me = await person("Ivy Inputs");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Popover set");
    const input = await doc(me.principalId, "Brief input");
    const dependent = await createDocument(server.db, TEST_CIPHER, {
      ownerId: me.principalId,
      title: "Depends on brief",
      markdown: `[brief](/d/${input})\n`,
      agentId: a.id,
      setId: s,
    });
    await publishVersion(server.db, TEST_CIPHER, {
      documentId: input,
      markdown: "# Brief input\nv2\n",
      via: "editor",
      createdById: me.principalId,
    });
    const p = await open(me.cookie, "/d/?tab=active");
    const flag = p.locator(".w-marks .ic-flag");
    await flag.waitFor();
    // An amber chip with the count, a button that says it opens a dialog.
    expect((await flag.textContent())?.trim()).toBe("Input changed · 1");
    expect(await flag.getAttribute("aria-haspopup")).toBe("dialog");
    expect(await flag.getAttribute("aria-expanded")).toBe("false");
    const pop = p.locator(".w-marks .ic-popover");
    // Hover and focus open nothing.
    await flag.hover();
    await flag.focus();
    expect(await pop.isVisible()).toBe(false);
    expect(await flag.getAttribute("aria-expanded")).toBe("false");
    // A click opens it, and it lists the input.
    await flag.click();
    await expect.poll(() => pop.isVisible()).toBe(true);
    expect(await flag.getAttribute("aria-expanded")).toBe("true");
    expect(await pop.locator("h3").textContent()).toBe("Inputs changed since this was written");
    await expect.poll(() => pop.locator(".ic-line").first().textContent()).toContain("v1 → v2");
    expect(await pop.locator(".ic-group > a").first().textContent()).toBe("Depends on brief");
    expect(await pop.locator(".ic-line a").first().textContent()).toBe("Brief input");
    expect(await pop.locator(".ic-line a").first().getAttribute("href")).toBe(`/d/${input}`);
    expect(await pop.locator(".ic-line time").first().getAttribute("title")).toBeTruthy();
    // A set's footer says where to dismiss; it has no button.
    expect(await pop.locator(".ic-foot").textContent()).toBe(SET_DISMISS_FLAG_NOTE);
    expect(await pop.locator(".ic-foot button").count()).toBe(0);
    // Escape closes it and returns focus to the chip.
    await p.locator(".w-marks .ic-group > a").first().focus();
    await p.keyboard.press("Escape");
    await expect.poll(() => pop.isVisible()).toBe(false);
    expect(await focusKey(p)).toBe(`row:${s}:inputs`);
    // Enter opens it again; a click outside closes it.
    await p.keyboard.press("Enter");
    await expect.poll(() => pop.isVisible()).toBe(true);
    await p.mouse.click(5, 5);
    await expect.poll(() => pop.isVisible()).toBe(false);
    // The document's own flag, in the expanded row: no standalone Dismiss link, the same input, and a footer
    // Dismiss flag reached by Tab after the list's links.
    await p.getByRole("button", { name: "Popover set" }).click();
    expect(await p.locator(".w-docs").getByRole("button", { name: DISMISS_FLAG_LABEL }).count()).toBe(0);
    const docFlag = p.locator(".w-docs .ic-flag");
    expect((await docFlag.textContent())?.trim()).toBe("Input changed · 1");
    await docFlag.focus();
    await p.keyboard.press("Space");
    const docPop = p.locator(".w-docs .ic-popover");
    await expect.poll(() => docPop.locator(".ic-line").first().textContent()).toContain("Brief input v1 → v2");
    expect(await docPop.locator(".ic-group").count()).toBe(0);
    expect(await docPop.locator(".ic-foot-note").textContent()).toBe(DISMISS_FLAG_HELP);
    // On a phone the chip stays on the document's line and the popover fits the viewport.
    await p.setViewportSize({ width: 375, height: 812 });
    const lineBox = (await p.locator(`[data-focus-key="row:${s}:doc-${dependent.id}"]`).boundingBox())!;
    const chipBox = (await docFlag.boundingBox())!;
    expect(chipBox.y).toBeLessThan(lineBox.y + lineBox.height + 40);
    const popBox = (await docPop.boundingBox())!;
    expect(popBox.x).toBeGreaterThanOrEqual(0);
    expect(popBox.x + popBox.width).toBeLessThanOrEqual(375);
    expect(await p.evaluate<number>("document.documentElement.scrollWidth")).toBeLessThanOrEqual(375);
    await p.setViewportSize({ width: 1280, height: 800 });
    await docFlag.focus();
    await p.keyboard.press("Space");
    await p.keyboard.press("Space");
    await expect.poll(() => docPop.isVisible()).toBe(true);
    await p.keyboard.press("Tab");
    expect(await p.evaluate<string>("document.activeElement ? document.activeElement.textContent : null")).toBe(
      "Brief input",
    );
    await p.keyboard.press("Tab");
    expect(await p.evaluate<string>("document.activeElement ? document.activeElement.textContent : null")).toBe(
      DISMISS_FLAG_LABEL,
    );
    await p.keyboard.press("Enter");
    // Cleared: the flag is gone, and focus is on the document's title link.
    await expect.poll(() => p.locator(".ic-flag").count()).toBe(0);
    expect(await focusKey(p)).toBe(`row:${s}:doc-${dependent.id}`);
    expect(
      (await server.db.document.findUniqueOrThrow({ where: { id: dependent.id } })).inputVersionsCleared,
    ).toBeTruthy();
    await p.context().close();
  }, 90_000);

  it("resume_stage_button: a failed stage shows Run failed with Resume stage, which asks the server and clears nothing by itself", async () => {
    const me = await person("Rex Resumer");
    const a = await agent(me.principalId);
    const failed = await server.db.run.create({ data: { agentId: a.id, status: "failed", startedAt: new Date() } });
    const s = await set(me.principalId, a.id, "Failed set");
    await server.db.documentSet.update({ where: { id: s }, data: { createdByRunId: failed.id } });
    await doc(me.principalId, "Failed doc", { agentId: a.id, setId: s });
    const p = await open(me.cookie, "/d/?tab=active");
    await expect
      .poll(() => p.locator(".w-flag-failed").textContent())
      .toContain("Run failed: the latest run for this set failed.");
    await p.getByRole("button", { name: "Resume stage" }).click();
    await expect.poll(() => resumed).toContain(s);
    // The project page's Needs you bar leads with it, and its item opens and scrolls to the set.
    await p.goto(`${server.origin}/d/?work=${s}`);
    await p.locator(".project-view .p-needs").waitFor({ timeout: 20_000 });
    const item = p.locator(".p-needs a");
    expect(await item.textContent()).toBe("Run failed in Failed set → Resume stage");
    expect(await item.getAttribute("href")).toBe(`#stage-${s}`);
    expect(await p.locator(".project-view h2").first().textContent()).toBe("Needs you");
    await item.click();
    expect(new URL(p.url()).hash).toBe(`#stage-${s}`);
    expect(await p.locator(`[data-focus-key="row:${s}:toggle"]`).getAttribute("aria-expanded")).toBe("true");
    await p.context().close();
  }, 90_000);

  it("Status shows each status page's excerpt above Pinned, and Pin and Unpin work for a person with access", async () => {
    const me = await person("Sia Status");
    const a = await agent(me.principalId);
    const epic = await issue(96, "Status project");
    const s = await set(me.principalId, a.id, "Loop set");
    const work = await doc(me.principalId, "Proposal", { agentId: a.id, setId: s });
    const status = await doc(me.principalId, "Loop status", { agentId: a.id, setId: s });
    await server.db.document.update({ where: { id: status }, data: { statusPage: true } });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-96`);
    expect(await p.locator(".project-view h2").allTextContents()).toEqual(["Status", "Work"]);
    expect(await p.locator(".status-doc h3").textContent()).toBe("Loop status");
    // The title is printed once: the excerpt leaves out its first line when it repeats it ("# Loop status").
    expect(await p.locator(".status-excerpt").textContent()).not.toContain("Loop status");
    expect(await p.locator(".status-meta").textContent()).toMatch(/^.+ · v1 · updated .+ · Open$/);
    // The status page keeps its row in the set's accordion, badged Status; the current stage's set starts open.
    expect(await p.getByRole("button", { name: "Loop set" }).getAttribute("aria-expanded")).toBe("true");
    await expect.poll(() => p.locator(".w-doc-state.status-page").textContent()).toBe("Status");
    // Pin the proposal with the row's icon toggle: Pinned appears between Status and Work, and the toggle reads Unpin.
    const toggle = p.locator(`[data-focus-key="row:${s}:pin-${work}"]`);
    expect(await toggle.getAttribute("aria-label")).toBe("Pin");
    expect(await toggle.getAttribute("title")).toBe("Pin");
    expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    await toggle.click();
    await expect.poll(() => p.locator(".project-view h2").allTextContents()).toEqual(["Status", "Pinned", "Work"]);
    expect(await p.locator(".pin-row").textContent()).toContain("Proposal");
    await expect.poll(() => toggle.getAttribute("aria-label")).toBe("Unpin");
    expect(await toggle.getAttribute("title")).toBe("Unpin");
    expect(await toggle.getAttribute("aria-pressed")).toBe("true");
    // Unpin from the row: back to Pin, and Pinned is gone.
    await toggle.click();
    await expect.poll(() => p.locator(".project-view h2").allTextContents()).toEqual(["Status", "Work"]);
    await expect.poll(() => toggle.getAttribute("aria-label")).toBe("Pin");
    expect(await toggle.getAttribute("aria-pressed")).toBe("false");
    // The Pinned entry's own toggle is the rows' pin toggle, pressed, at the entry's right end; it unpins.
    await toggle.click();
    await expect.poll(() => p.locator(".project-view h2").allTextContents()).toEqual(["Status", "Pinned", "Work"]);
    const unpin = p.locator(`[data-focus-key="unpin:${work}"]`);
    expect(await unpin.getAttribute("aria-pressed")).toBe("true");
    expect(await unpin.getAttribute("aria-label")).toBe("Unpin");
    expect(await unpin.getAttribute("class")).toBe(await toggle.getAttribute("class"));
    const entry = (await p.locator(".pin-row").boundingBox())!;
    const box = (await unpin.boundingBox())!;
    expect(Math.abs(entry.x + entry.width - (box.x + box.width))).toBeLessThan(2);
    expect(box.width).toBeGreaterThanOrEqual(24);
    expect(box.height).toBeGreaterThanOrEqual(24);
    await unpin.focus();
    await p.keyboard.press("Enter");
    // The list is empty: the heading stays and takes focus, so a keyboard user keeps their place.
    await expect.poll(() => focusKey(p)).toBe("pinned-heading");
    expect(await p.locator(".pin-row").count()).toBe(0);
    await p.context().close();
  }, 90_000);

  it("pin_live: a pin and an unpin on one page show on another page of the same issue without a reload", async () => {
    const me = await person("Pia Pinner");
    const other = await person("Owen Onlooker");
    const a = await agent(me.principalId);
    const epic = await issue(97, "Live pins project");
    const s = await set(me.principalId, a.id, "Pin set");
    const work = await doc(me.principalId, "Pinned proposal", { agentId: a.id, setId: s });
    await grant(work, other.principalId, "write");
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: s, source: "person" } });
    const pa = await open(me.cookie, `/d/?issue=jira:${projectKey}-97`);
    const pb = await open(other.cookie, `/d/?issue=jira:${projectKey}-97`);
    await pb.locator(".live-state.live").waitFor({ timeout: 10_000 });
    const toggleOf = (p: Page) => p.locator(`[data-focus-key="row:${s}:pin-${work}"]`);
    await expect.poll(() => toggleOf(pb).getAttribute("aria-label"), { timeout: 10_000 }).toBe("Pin");
    expect(await pb.locator(".pin-row").count()).toBe(0);
    // A pins: B's Pinned list and toggle follow, with no reload.
    await toggleOf(pa).click();
    await expect.poll(() => pb.locator(".pin-row").count(), { timeout: 15_000 }).toBe(1);
    expect(await pb.locator(".pin-row").textContent()).toContain("Pinned proposal");
    await expect.poll(() => toggleOf(pb).getAttribute("aria-label"), { timeout: 15_000 }).toBe("Unpin");
    // A unpins: so does B.
    await expect.poll(() => toggleOf(pa).getAttribute("aria-label")).toBe("Unpin");
    await toggleOf(pa).click();
    await expect.poll(() => pb.locator(".pin-row").count(), { timeout: 15_000 }).toBe(0);
    await expect.poll(() => toggleOf(pb).getAttribute("aria-label"), { timeout: 15_000 }).toBe("Pin");
    await pa.context().close();
    await pb.context().close();
  }, 90_000);

  it("the Label filter narrows the rows to those with a document carrying that label, and lives in the address", async () => {
    const me = await person("Lia Labeler");
    const a = await agent(me.principalId);
    const s1 = await set(me.principalId, a.id, "Labelled set");
    const d1 = await doc(me.principalId, "Labelled doc", { agentId: a.id, setId: s1 });
    await server.db.document.update({ where: { id: d1 }, data: { label: "Design draft" } });
    const s2 = await set(me.principalId, a.id, "Plain set");
    await doc(me.principalId, "Plain doc", { agentId: a.id, setId: s2 });
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(async () => (await rowTitles(p)).sort()).toEqual(["Labelled set", "Plain set"]);
    await p.locator("#filter-label").selectOption("Design draft");
    await expect.poll(() => rowTitles(p)).toEqual(["Labelled set"]);
    expect(new URL(p.url()).searchParams.get("label")).toBe("Design draft");
    await p.getByRole("button", { name: "Labelled set" }).click();
    expect(await p.locator(".w-doc-state").textContent()).toBe("Working · Design draft");
    await p.context().close();
  }, 90_000);

  it("stage_labels: the issue view titles a staged set by its stage, the set name beside it, and the strip by stage order; the index leads with the stage, then the set name", async () => {
    const me = await person("Sam Stager");
    const router = await server.db.agent.create({
      data: {
        name: `pm-router-${randomUUID().slice(0, 6)}`,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: me.principalId,
        router: true,
        description: "routes",
        loopStages: ["Epic", "Design", "Prototype"],
      },
    });
    agents.push(router.id);
    const a = await agent(me.principalId);
    const epicIssue = await issue(140, "Expense hub");
    const staged = async (name: string, stage: string | null) =>
      (
        await server.db.documentSet.create({
          data: { agentId: a.id, ownerId: me.principalId, name, routerAgentId: router.id, stage },
          select: { id: true },
        })
      ).id;
    // Made out of order: the strip follows the router's loopStages, then an unstaged set.
    const proto = await staged("expense-hub-mockups", "Prototype");
    await doc(me.principalId, "Prototype F1", { agentId: a.id, setId: proto });
    const notes = await staged("expense-hub-notes", null);
    await doc(me.principalId, "Notes", { agentId: a.id, setId: notes });
    const design = await staged("expense-hub-design", "Design");
    await doc(me.principalId, "Design D1", { agentId: a.id, setId: design });
    for (const setId of [proto, notes, design]) {
      await server.db.workIssueLink.create({ data: { workItemId: epicIssue.id, setId, source: "person" } });
    }

    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-140`);
    await p.locator(".project-view").waitFor();
    await expect
      .poll(() => p.locator(".project-view .p-strip .stage-name").allTextContents())
      .toEqual(["Design", "Prototype", "expense-hub-notes"]);
    const title = p.locator(`#stage-${design} .w-title`);
    expect(await title.textContent()).toBe("Design");
    expect(await title.getAttribute("title")).toBe("Set: expense-hub-design");
    // The issue view drops the page's shared name prefix ("expense hub") from the set name beside the stage, and from
    // a plain title; the full name stays in the tooltip and accessible name. A set name that only repeats its stage
    // ("design" beside "Design") is not shown again.
    expect(await p.locator(`#stage-${design} .w-set-name`).count()).toBe(0);
    expect(await p.locator(`#stage-${proto} .w-title`).textContent()).toBe("Prototype");
    expect(await p.locator(`#stage-${proto} .w-set-name`).textContent()).toBe("mockups");
    // A set without a stage displays as before: its name (less the shared prefix), no secondary text.
    expect(await p.locator(`#stage-${notes} .w-title`).textContent()).toBe("notes");
    expect(await p.locator(`#stage-${notes} .w-toggle`).getAttribute("aria-label")).toBe("expense-hub-notes");
    expect(await p.locator(`#stage-${notes} .w-set-name`).count()).toBe(0);
    await p.context().close();

    // The work index leads with the feature (the set name without its trailing stage word), then the stage, muted;
    // the tooltip and the accessible name keep the full set name, and there is no stage chip. The title links to the
    // set's document; the toggle beside it is named by the full set name.
    const idx = await open(me.cookie, "/d/?tab=active");
    const row = idx.locator(`.work-panel .w-row:has([data-focus-key="row:${design}:toggle"])`);
    await expect.poll(() => row.locator(".w-title").textContent()).toBe("expense hub");
    expect(await row.locator(".w-set-name").textContent()).toBe("· Design");
    expect(await row.locator(".w-title").getAttribute("title")).toBe("Stage: Design · Set: expense-hub-design");
    expect(
      await row.getByRole("link", { name: /^expense hub\s*·\s*Design\s*, Set: expense-hub-design$/ }).count(),
    ).toBe(1);
    expect(await row.getByRole("button", { name: "expense-hub-design", exact: true }).count()).toBe(1);
    expect(await row.locator(".w-stage-chip").count()).toBe(0);
    // An unstaged set is titled by its name, as before.
    await expect.poll(() => rowTitles(idx)).toContain("expense hub notes");
    // At phone width the stage-titled row still fits: nothing scrolls sideways.
    await idx.setViewportSize({ width: 375, height: 800 });
    expect(await idx.evaluate<boolean>("document.documentElement.scrollWidth <= window.innerWidth")).toBe(true);
    await idx.context().close();
  }, 90_000);

  it("report_set_display: a report reads Report #N everywhere, reads Done once ended, names its agent as pinner and offers no gate", async () => {
    const me = await person("Rhea Reporter");
    const repo = `rep-${run}/audit`;
    const number = 142;
    const key = `${repo}#${number}`;
    const reporter = await server.db.agent.create({
      data: {
        name: `Audit Reporter ${run}`,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: me.principalId,
        kind: "coding",
        codingProfile: {
          create: {
            repository: repo,
            protectedPaths: [],
            planDocument: { store: "wardby", review: "none", pin: true },
          },
        },
      },
    });
    agents.push(reporter.id);
    // A simulated coding run that answered the issue with two report files.
    const runRow = await server.db.run.create({
      data: { agentId: reporter.id, status: "succeeded", trigger: "manual" },
    });
    await server.db.codingRun.create({
      data: {
        runId: runRow.id,
        task: "t",
        repository: repo,
        baseRef: "main",
        headRef: `wardby/run-${runRow.id}`,
        provider: "codex",
        model: "m",
        timeoutSec: 60,
        protectedPaths: [],
        budgetReservedUsd: 0.1,
        collectPlanFiles: true,
        planNumber: number,
        issueProvider: "github",
        issueKey: key,
        planFilesStatus: "stored",
      },
    });
    await server.db.codingRunPlanFile.createMany({
      data: [
        {
          runId: runRow.id,
          direction: "output",
          path: "plan.md",
          content: "# Card-on-file checkout: code audit\n\nSee [the call map](map.md).\n",
        },
        { runId: runRow.id, direction: "output", path: "map.md", content: "# Call map\n" },
      ],
    });
    const plan = await publishPlanFromRun(server.db, { cipher: TEST_CIPHER, origin: null }, runRow.id);
    if (!plan || "error" in plan || "pending" in plan) throw new Error(`report not published: ${JSON.stringify(plan)}`);
    expect(plan.pin).toEqual({ pinned: true });
    const planMd = plan.documents.find((d) => d.path === "plan.md")!.id;
    try {
      // The project page: the row and the strip say Report #142, the ended row reads Done (no count once nothing is in
      // review, #721 R7-7), the pin names the agent.
      const p = await open(me.cookie, `/d/?issue=${encodeURIComponent(`github:${key}`)}`);
      await p.locator(".project-view").waitFor();
      await expect
        .poll(() => p.locator(".project-view .w-row .w-title").allTextContents())
        .toEqual([`Report #${number}`]);
      expect(await p.locator(".project-view .p-strip .stage-name").allTextContents()).toEqual([`Report #${number}`]);
      expect(await p.locator(".project-view .w-row").first().textContent()).toContain("Done");
      const pin = p.locator(".pin-row");
      expect(await pin.count()).toBe(1);
      expect(await pin.textContent()).toContain("Card-on-file checkout: code audit");
      expect(await pin.textContent()).toContain(`pinned by ${reporter.name}`);
      expect(await pin.locator(".w-doc-state").textContent()).toBe(
        "Finished by author, Its author finished it without asking for review.",
      );
      expect(await pin.locator(".w-doc-state").getAttribute("data-tip")).toBe(
        "Its author finished it without asking for review.",
      );
      await p.context().close();

      // The document page: the breadcrumb and the rail say Report; the Review tab is true for a report, with no gate.
      const context = await browser.newContext();
      await context.addCookies([me.cookie]);
      const d = await context.newPage();
      await d.goto(`${server.origin}/d/${planMd}`);
      const rail = d.getByRole("navigation", { name: "Plan" });
      await expect
        .poll(() => rail.locator(".plan-count").textContent(), { timeout: 20_000 })
        .toBe(`Report #${number} · 2 of 2 finished`);
      await expect.poll(() => d.locator("header .crumbs").textContent()).toContain(`Report #${number}`);
      expect(await d.locator("header .crumbs").textContent()).not.toContain("Plan #");
      await d.getByRole("tab", { name: "Review" }).click();
      const card = d.locator(".rv-card");
      await expect.poll(() => card.textContent()).toContain(`Finished v1 by ${reporter.name}`);
      expect(await card.textContent()).toContain(
        "A new run of the report keeps it finished; its owner's own edit puts it back to Working.",
      );
      expect(await d.getByRole("button", { name: "Make this set a gate" }).count()).toBe(0);
      await context.close();
    } finally {
      await server.db.documentPin.deleteMany({ where: { documentId: { in: plan.documents.map((x) => x.id) } } });
      await server.db.document.deleteMany({ where: { id: { in: plan.documents.map((x) => x.id) } } });
      await server.db.planSet.deleteMany({ where: { agentId: reporter.id } });
      await server.db.workIssueLink.deleteMany({ where: { workItem: { provider: "github", key } } });
      await server.db.workItem.deleteMany({ where: { provider: "github", key } });
    }
  }, 90_000);
});
