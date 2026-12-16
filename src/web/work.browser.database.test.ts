/**
 * The work page (/d/) and project view in headless Chromium, against the real server and bundle (run
 * `npm run build:web` first): the sidebar (views, counts, search, Ctrl K, Recently opened), the Active board's lanes,
 * Waiting for me's groups and order, cards and their ⋯ menu, Gone quiet and Done, paging, the project view, Attach to
 * issue…, live updates, and phone width. Skipped without DATABASE_URL or a Playwright
 * Chromium.
 */
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { submitForReview } from "../core/documents/review.js";
import { WORK_FAVICON } from "./favicon.js";
import { createDocument } from "../core/documents/service.js";
import { startTestWebServer, TEST_CIPHER, type BrowserCookie, type TestWebServer } from "./test-server.test-support.js";

describe.skipIf(!process.env.DATABASE_URL || !existsSync(chromium.executablePath()))("work index (browser)", () => {
  let server: TestWebServer;
  let browser: Browser;
  const run = randomUUID().slice(0, 8);
  const agents: string[] = [];
  const owners: string[] = [];
  const projectKey = `WB${run.toUpperCase().replace(/[^A-Z]/g, "X")}`;
  /** A project no agent links until the Attach dialog links it. */
  const linkKey = `${projectKey}L`;

  beforeAll(async () => {
    server = await startTestWebServer({
      assetsRoot: "dist/web-assets",
      work: true,
      // A Jira tracker whose issue lookup fails: an attach records the key alone, and a project can be linked.
      extra: {
        trackers: {
          jira: {
            snapshotIssue: async () => {
              throw new Error("offline");
            },
          },
        } as never,
      },
    });
    browser = await chromium.launch();
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    if (server) {
      const db = server.db;
      await db.project.deleteMany({ where: { ownerId: { in: owners } } });
      await db.document.deleteMany({ where: { ownerId: { in: owners } } });
      await db.workIssueLink.deleteMany({ where: { workItem: { scopeKey: { in: [projectKey, linkKey] } } } });
      await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
      await db.run.deleteMany({ where: { agentId: { in: agents } } });
      await db.workItem.deleteMany({ where: { scopeKey: { in: [projectKey, linkKey] } } });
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
  /**
   * A writer's live run, shared by the drafts made below: a draft an agent is writing is on Active (a draft with no
   * live run is its owner's, on Waiting for me: docs/states.md "Being written, no live run").
   */
  let liveRun: string | undefined;
  const writing = async (ownerId: string) => {
    if (!liveRun) {
      const w = await agent(ownerId, `pm-writer-${run}`);
      liveRun = (
        await server.db.run.create({
          data: { agentId: w.id, status: "running", trigger: "manual", startedAt: new Date() },
        })
      ).id;
    }
    return liveRun;
  };
  const doc = async (ownerId: string, title: string, opts: { agentId?: string; setId?: string; runId?: string } = {}) =>
    (
      await createDocument(server.db, TEST_CIPHER, {
        ownerId,
        title,
        markdown: `# ${title}\n`,
        ...opts,
        runId: opts.runId ?? (await writing(ownerId)),
      })
    ).id;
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

  /** A stored project (as a hand-off to a router writes it): one stage per [label, setId]; earlier ones moved on. */
  const storedProject = async (
    ownerId: string,
    stages: [label: string, setId: string][],
    extra: { workItemId?: string; state?: string; parentProjectId?: string } = {},
  ) => {
    const p = await server.db.project.create({
      data: { ownerId, triggerKind: "request", ...extra },
      select: { id: true },
    });
    let previous: string | null = null;
    for (const [i, [label, setId]] of stages.entries()) {
      const id: string = (
        await server.db.stage.create({ data: { projectId: p.id, position: i, label, setId }, select: { id: true } })
      ).id;
      if (previous) {
        await server.db.stage.update({ where: { id: previous }, data: { outcome: "moved_on", nextStageId: id } });
      }
      previous = id;
    }
    if (previous && extra.state === "done") {
      await server.db.stage.update({ where: { id: previous }, data: { outcome: "last_done" } });
    }
    return p.id;
  };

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
  /** The view the sidebar marks current. */
  const selectedTab = (p: Page) => p.locator('.side-link[aria-current="page"] .side-label').textContent();
  /** A sidebar view link, by its label. */
  const view = (p: Page, label: string) => p.locator(".side-nav").getByRole("link", { name: new RegExp(`^${label}`) });
  /** The feature of every card and Waiting for me row in the main area (not the folds). */
  const rowTitles = (p: Page) => p.locator(".work-panel .panel-content .card-feature").allTextContents();
  /** A card or Waiting for me row, by its set's (or document's) id. */
  const card = (p: Page, id: string) => p.locator(`.work-panel [data-row-id="${id}"]`);
  /** Picks an item from a card's ⋯ menu. */
  const more = async (p: Page, id: string, item: string) => {
    await card(p, id)
      .getByRole("button", { name: /^More actions for/ })
      .click();
    await card(p, id).getByRole("menuitem", { name: item }).click();
  };
  const focusKey = (p: Page) =>
    p.evaluate<string | null>("document.activeElement && document.activeElement.getAttribute('data-focus-key')");

  it("opens on Waiting for me when a review is asked, else Active; the sidebar's views switch and live in the URL", async () => {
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
    await expect.poll(() => selectedTab(r)).toBe("Waiting for me");
    await expect.poll(() => rowTitles(r)).toEqual(["Stories"]);
    expect(await r.locator("header .crumbs").textContent()).toBe("Work");
    expect(await r.locator(".side-link .side-label").allTextContents()).toEqual([
      "Waiting for me",
      "Active",
      "Done",
      "Projects",
      "Archived",
    ]);
    expect(await r.locator(".work-index h1").textContent()).toBe("Waiting for me");

    // The asker has nothing waiting: Active.
    const o = await open(asker.cookie);
    await expect.poll(() => selectedTab(o)).toBe("Active");
    await expect.poll(() => rowTitles(o)).toEqual(["Stories"]);
    await view(o, "Done").click();
    await expect.poll(() => selectedTab(o)).toBe("Done");
    expect(new URL(o.url()).searchParams.get("tab")).toBe("approved");
    await expect.poll(() => o.locator(".work-panel .empty").textContent()).toContain("Nothing done yet");
    await view(o, "Archived").click();
    await expect.poll(() => selectedTab(o)).toBe("Archived");
    expect(new URL(o.url()).searchParams.get("tab")).toBe("archived");
    await expect.poll(() => o.locator(".work-panel .empty").textContent()).toContain("Nothing is archived");
    await o.goBack();
    await expect.poll(() => selectedTab(o)).toBe("Done");
    await o.goBack();
    await expect.poll(() => selectedTab(o)).toBe("Active");
    await r.context().close();
    await o.context().close();
  }, 90_000);

  it("a card's title links its first document; Gone quiet folds old open work, archived from its ⋯", async () => {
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
    const link = card(p, s).locator("a.card-link");
    expect(await link.getAttribute("href")).toBe(`/d/${one}`);
    expect(await link.locator("svg").count()).toBe(1);

    const quiet = p.getByRole("button", { name: /^Gone quiet/ });
    expect(await quiet.getAttribute("aria-expanded")).toBe("false");
    expect(await p.locator(".quiet .card-feature").isVisible()).toBe(false);
    await quiet.click();
    expect(await quiet.getAttribute("aria-expanded")).toBe("true");
    expect(await p.locator(".quiet .card-feature").allTextContents()).toEqual(["Old idea"]);
    expect(await p.locator(".quiet a.card-link").getAttribute("href")).toBe(`/d/${quietDoc}`);
    await p
      .locator(".quiet")
      .getByRole("button", { name: /^More actions for/ })
      .click();
    await p.locator(".quiet").getByRole("menuitem", { name: "Archive…" }).click();
    const dialog = p.getByRole("dialog", { name: "Archive Old idea?" });
    expect(await dialog.textContent()).toContain(
      "Archive 1 document? It leaves the index. You can unarchive it from its page.",
    );
    await dialog.getByRole("button", { name: "Archive" }).click();
    await expect.poll(() => p.locator(".quiet .card-feature").count()).toBe(0);
    expect((await server.db.document.findUnique({ where: { id: quietDoc } }))?.reviewState).toBe("archived");
    await p.context().close();
  }, 90_000);

  it("Done loads the next page on scroll", async () => {
    const me = await person("Pia Pager");
    for (let i = 0; i < 27; i++) await approve(await doc(me.principalId, `Approved ${String(i).padStart(2, "0")}`));
    const p = await open(me.cookie, "/d/?tab=approved");
    await expect.poll(() => p.locator(".work-panel .card-feature").count()).toBe(25);
    // A live refresh can redraw the list (and its sentinel) mid-scroll, so the scroll is retried until the page loads.
    await expect
      .poll(async () => {
        await p
          .locator(".more-sentinel")
          .scrollIntoViewIfNeeded({ timeout: 2000 })
          .catch(() => undefined);
        return p.locator(".work-panel .card-feature").count();
      })
      .toBe(27);
    await p.context().close();
  }, 90_000);

  it("a project row opens the project view with its strip, loose sets and child projects; the switch shows finished projects", async () => {
    const me = await person("Jo Projector");
    const a = await agent(me.principalId);
    const epic = await issue(1, "Lead-to-cash");
    const child = await issue(2, "Quote to order", 1);
    const concepts = await set(me.principalId, a.id, "Concepts");
    await approve(await doc(me.principalId, "Concept A", { agentId: a.id, setId: concepts }));
    const stories = await set(me.principalId, a.id, "Stories");
    await doc(me.principalId, "Story: quote", { agentId: a.id, setId: stories });
    const parent = await storedProject(
      me.principalId,
      [
        ["Concepts", concepts],
        ["Stories", stories],
      ],
      { workItemId: epic.id },
    );
    // A loose set on the epic: in no project, so it is not a stage, and the issue view lists it.
    const loose = await set(me.principalId, a.id, "Loose notes");
    await doc(me.principalId, "Notes", { agentId: a.id, setId: loose });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: loose, source: "person" } });
    // A child project on its own issue.
    const plan = await set(me.principalId, a.id, "Plan for quote");
    await doc(me.principalId, "Plan doc", { agentId: a.id, setId: plan });
    await storedProject(me.principalId, [["Plan", plan]], { workItemId: child.id, parentProjectId: parent });
    // A finished project.
    const finished = await issue(3, "Release notes");
    const doneSet = await set(me.principalId, a.id, "Notes");
    await approve(await doc(me.principalId, "Notes v1", { agentId: a.id, setId: doneSet }));
    await storedProject(me.principalId, [["Notes", doneSet]], { workItemId: finished.id, state: "done" });

    const p = await open(me.cookie, "/d/?tab=projects");
    await expect.poll(() => selectedTab(p)).toBe("Projects");
    await expect
      .poll(async () => (await p.locator(".work-panel .p-name").allTextContents()).sort())
      .toEqual(["Lead-to-cash", "Quote to order"]);
    const row = p.locator(".work-panel .p-row", { hasText: "Lead-to-cash" });
    expect(await row.locator(".strip").getAttribute("aria-label")).toMatch(
      /^Concepts · Moved on done, Stories · Being written in progress \(Active · .+\)$/,
    );
    expect(await row.locator(".w-meta").textContent()).toMatch(/^Open/);
    // The parent's row counts its child projects.
    expect(await row.locator(".w-meta").textContent()).toContain("0 of 1 child project done");
    // The child is listed right under its parent, marked ↳ and indented.
    expect(await p.locator(".work-panel .p-row .p-name").allTextContents()).toEqual(["Lead-to-cash", "Quote to order"]);
    const childListed = p.locator(".work-panel .p-row", { hasText: "Quote to order" });
    expect(await childListed.getAttribute("class")).toContain("p-child");
    expect(await childListed.locator(".p-child-mark").textContent()).toBe("↳");
    const indent = (r: typeof row) =>
      r
        .locator(".p-name")
        .evaluate(
          (el) => (el as unknown as { getBoundingClientRect(): { left: number } }).getBoundingClientRect().left,
        );
    expect(await indent(childListed)).toBeGreaterThan(await indent(row));
    const done = p.getByRole("button", { name: "Done and ended" });
    expect(await done.getAttribute("aria-pressed")).toBe("false");
    await done.click();
    await expect.poll(() => p.locator(".work-panel .p-name").allTextContents()).toEqual(["Release notes"]);
    await p.getByRole("button", { name: "Open", exact: true }).click();
    await expect.poll(() => p.locator(".work-panel .p-name").count()).toBe(2);

    await row.locator(".p-name").click();
    await p.locator(".project-view").waitFor();
    expect(new URL(p.url()).searchParams.get("issue")).toBe(`jira:${projectKey}-1`);
    // The header trail starts at Work, as on document pages: no "Wardby /" before it.
    await expect.poll(() => p.locator("header .crumbs").textContent()).toBe(`Work/${projectKey}-1 Lead-to-cash`);
    expect(await p.locator(".project-view h1").textContent()).toContain("Lead-to-cash");
    expect(await p.locator(".project-view h1").textContent()).toContain(`${projectKey}-1`);
    expect(await p.locator(".project-view .p-state").textContent()).toBe("Open");
    // Every open stage carries the Active pill; nothing is marked Current.
    expect(await p.locator(".project-view .p-strip .active-pill").count()).toBeGreaterThan(0);
    expect(await p.locator(".project-view .p-strip .here-pill").count()).toBe(0);
    // The project's stages in order, then the issue's loose set.
    expect(await p.locator(".project-view .w-row .w-title").allTextContents()).toEqual([
      "Concepts",
      "Stories",
      "Loose notes",
    ]);
    expect(await p.locator(`#stage-${stories}`).count()).toBe(1);
    expect(await p.locator(".project-view .p-children-count").textContent()).toBe("0 of 1 child project done");
    expect(await p.locator(".project-view .p-children-hint").count()).toBe(0);
    const childRow = p.locator(".project-view .c-row");
    expect(await childRow.locator(".c-title").textContent()).toBe("Quote to order");
    expect(await childRow.locator(".c-state").textContent()).toBe("Open");
    await childRow.getByRole("link", { name: /Quote to order/ }).click();
    await expect.poll(() => new URL(p.url()).searchParams.get("issue")).toBe(`jira:${projectKey}-2`);
    await expect.poll(() => p.locator(".project-view h1").textContent()).toContain("Quote to order");
    expect(await p.locator(".project-view .w-row .w-title").allTextContents()).toEqual(["Plan for quote"]);
    // Back returns to the epic's view.
    await p.goBack();
    await expect.poll(() => p.locator(".project-view h1").textContent()).toContain("Lead-to-cash");
    // The crumb back to the index.
    await p.locator("header .crumbs").getByRole("link", { name: "Work", exact: true }).click();
    await p.locator(".work-index").waitFor();
    await p.context().close();
  }, 90_000);

  it("project dialogs: Stop needs a reason, Escape cancels and returns focus, Park then offers Unpark", async () => {
    const me = await person("Pia Projowner");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Owned stage");
    await doc(me.principalId, "Owned doc", { agentId: a.id, setId: s });
    const pid = await storedProject(me.principalId, [["Owned stage", s]]);
    const p = await open(me.cookie, `/d/?project=${pid}`);
    await p.locator(".project-view .p-actions").waitFor();
    expect(await p.locator(".project-view .p-line").textContent()).toContain("owned by Pia Projowner");
    expect(await p.locator(".project-view .p-actions button").allTextContents()).toEqual([
      "Park…",
      "Mark project done…",
      "Stop…",
    ]);
    // The agent is writing the stage's document: the pill says so.
    expect(await p.locator(".project-view .p-stage-card .active-pill").textContent()).toBe("Active");
    expect(await p.locator(".project-view .p-stage-card .active-who").textContent()).toMatch(/^.+ writing$/);
    // The stage's details and History, as the design lays them out under the stage cards.
    expect(await p.locator(".project-view .p-current h2").textContent()).toBe("Stage · Owned stage");
    expect(await p.locator(".project-view .p-current-title").allTextContents()).toEqual(["Owned doc v1"]);
    // A click on the card opens its details and names the stage in the address.
    await p.locator(".project-view .p-stage-card .stage-name").click();
    await expect.poll(() => new URL(p.url()).hash).toBe(`#stage-${s}`);
    expect(await p.locator(".project-view .p-stage-card.selected").count()).toBe(1);
    expect(await p.locator(".project-view .p-history-list li").last().textContent()).toContain("Project started");
    // Stop: the reason is focused first; an empty one is refused inside the dialog; Escape cancels.
    const stop = p.getByRole("button", { name: "Stop…" });
    await stop.click();
    const dlg = p.locator("dialog.w-dialog");
    await dlg.waitFor();
    expect(await dlg.locator("h2").textContent()).toBe("Stop Owned stage?");
    expect(await p.evaluate<string | undefined>("document.activeElement?.tagName")).toBe("TEXTAREA");
    await dlg.getByRole("button", { name: "Stop project" }).click();
    expect(await dlg.locator(".dlg-problem").textContent()).toBe("Say why you are stopping it.");
    await p.keyboard.press("Escape");
    await expect.poll(() => dlg.count()).toBe(0);
    expect(await p.evaluate<string | undefined>("document.activeElement?.textContent")).toBe("Stop…");
    expect((await server.db.project.findUniqueOrThrow({ where: { id: pid } })).state).toBe("open");
    // Park: the optional date is focused first; Park parks, and the page then offers Unpark.
    await p.getByRole("button", { name: "Park…" }).click();
    await dlg.waitFor();
    expect(await dlg.locator("h2").textContent()).toBe("Park Owned stage?");
    expect(await p.evaluate<string | undefined>("document.activeElement?.type")).toBe("date");
    await dlg.getByRole("button", { name: "Park", exact: true }).click();
    await expect.poll(() => dlg.count()).toBe(0);
    await expect.poll(() => p.locator(".project-view .p-actions button").first().textContent()).toBe("Unpark");
    expect((await server.db.project.findUniqueOrThrow({ where: { id: pid } })).state).toBe("parked");
    expect(await p.locator(".project-view .p-state").textContent()).toMatch(/^Parked/);
    await p.context().close();
  }, 90_000);

  it("History shows the newest 5 so Work is on the first screen; Show all then Show more reach Project started", async () => {
    const me = await person("Hana Historian");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Busy stage");
    const long = "Checkout: card-on-file storage, tokenisation and the repeat-purchase flow for returning customers";
    const d = await doc(me.principalId, long, { agentId: a.id, setId: s });
    const base = Date.now() - 3_600_000;
    const pid = await storedProject(me.principalId, [["Busy stage", s]]);
    await server.db.project.update({ where: { id: pid }, data: { createdAt: new Date(base - 60_000) } });
    // 24 events, a review loop's worth: more than one page (20) of History.
    for (let i = 0; i < 24; i++) {
      await server.db.documentReviewEvent.create({
        data: {
          documentId: d,
          actorPrincipalId: me.principalId,
          kind: i % 2 ? "approved" : "changes_requested",
          fromState: "in_review",
          toState: "in_review",
          versionNumber: 1,
          note:
            i % 2 ? null : `Round ${i}: say where card details are kept, and who can read them after checkout ends.`,
          createdAt: new Date(base + i * 1000),
        },
      });
    }
    const p = await open(me.cookie, `/d/?project=${pid}`, 1280);
    const rows = p.locator(".project-view .p-history-list > li");
    await rows.first().waitFor();
    expect(await rows.count()).toBe(5);
    // Collapsed, the Work heading is on the first screen (1280 × 800). A live change right after arrival redraws the
    // whole view (the events above notify it), which can detach a node between finding it and measuring it: measure
    // in one step inside the page, and retry until a settled view answers.
    const work = p.locator(".project-view h2", { hasText: /^Work$/ });
    await work.waitFor();
    const bottomOf = (l: typeof work) => l.evaluate((el) => el.getBoundingClientRect().bottom);
    await expect
      .poll(() => bottomOf(work), { message: "the Work heading's bottom edge, in px" })
      .toBeLessThanOrEqual(800);
    // Each row is one line: the long title is cut, its full text the link's tooltip.
    const link = rows.first().locator("a.p-history-doc");
    expect(await link.getAttribute("title")).toBe(`${long} v1`);
    // One 13px line of text is under 24px tall; a wrapped one would be twice that.
    const line = rows.first().locator(".p-history-line");
    expect(await line.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(24);
    await p.getByRole("button", { name: "Show all (25)" }).click();
    expect(await rows.count()).toBe(20);
    await p.getByRole("button", { name: "Show more" }).click();
    await expect.poll(() => rows.count()).toBe(25);
    expect(await rows.last().textContent()).toContain("Project started");
    expect(await p.getByRole("button", { name: "Show more" }).count()).toBe(0);
    await p.context().close();
  }, 90_000);

  it("pins: Pin on a stage document puts it in Pinned and on the project's card; Unpin takes it off", async () => {
    const me = await person("Pat Pinner");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Pin stage");
    const d = await doc(me.principalId, "Chosen proposal", { agentId: a.id, setId: s });
    const pid = await storedProject(me.principalId, [["Pin stage", s]]);
    const p = await open(me.cookie, `/d/?project=${pid}`);
    const stageRow = p.locator(".project-view .w-row", { hasText: "Pin stage" });
    await stageRow.waitFor();
    expect(await p.locator(".project-view .p-pinned").count()).toBe(0);
    const toggle = stageRow.locator(".w-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    const pin = stageRow.getByRole("button", { name: "Pin Chosen proposal" });
    await pin.click();
    const pinned = p.locator(".project-view .p-pinned");
    await pinned.waitFor();
    expect(await pinned.locator(".p-pin-title").allTextContents()).toEqual(["Chosen proposal"]);
    expect(await pinned.locator(".p-pin-title").getAttribute("href")).toBe(`/d/${d}`);
    expect(await pinned.locator(".p-pin-meta").textContent()).toBe("Pinned by Pat Pinner");
    // The project's card in the Projects list names it too.
    await p.goto(`${server.origin}/d/?tab=projects`);
    const listed = p.locator(".work-panel", { hasText: "Pin stage" }).locator(".p-pinned-line a");
    await expect.poll(() => listed.allTextContents()).toEqual(["Chosen proposal"]);
    // Unpin from the Pinned section.
    await p.goto(`${server.origin}/d/?project=${pid}`);
    await pinned.getByRole("button", { name: "Unpin Chosen proposal" }).click();
    await expect.poll(() => p.locator(".project-view .p-pinned").count()).toBe(0);
    expect(await server.db.projectPin.count({ where: { projectId: pid } })).toBe(0);
    await p.context().close();
  }, 90_000);

  it("someone who does not own a project sees no Park or Stop; a stage waiting on them shows Needs you", async () => {
    const owner = await person("Oli Projowner");
    const reviewer = await person("Rae Projreader");
    const a = await agent(owner.principalId);
    const s = await set(owner.principalId, a.id, "Read stage");
    const d = await doc(owner.principalId, "Read doc", { agentId: a.id, setId: s });
    await grant(d, reviewer.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: owner.principalId },
      reviewers: [reviewer.principalId],
    });
    const pid = await storedProject(owner.principalId, [["Read stage", s]]);
    const p = await open(reviewer.cookie, "/d/?tab=projects");
    const listed = p.locator(".work-panel .p-row", { hasText: "Read stage" });
    await listed.waitFor();
    expect(await listed.locator(".card-actions button").count()).toBe(0);
    await p.goto(`${server.origin}/d/?project=${pid}`);
    await p.locator(".project-view .p-needs").waitFor();
    expect(await p.locator(".project-view .p-actions").count()).toBe(0);
    const lead = p.locator(".project-view .p-needs").getByRole("link", { name: "Open to review" });
    expect(await lead.getAttribute("href")).toBe(`/d/${d}?tab=review`);
    await p.context().close();
  }, 90_000);

  it("Open to review on a Work card opens the document on its Review tab, the verdict card in view", async () => {
    const asker = await person("Ora Asker");
    const reviewer = await person("Ivo Reviewclick");
    const a = await agent(asker.principalId);
    const s = await set(asker.principalId, a.id, "Review click");
    const d = await doc(asker.principalId, "Review click doc", { agentId: a.id, setId: s });
    await grant(d, reviewer.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [reviewer.principalId],
    });
    const p = await open(reviewer.cookie, "/d/?tab=active");
    const lead = card(p, s).getByRole("link", { name: "Open to review" });
    expect(new URL((await lead.getAttribute("href")) ?? "", "http://x").searchParams.get("tab")).toBe("review");
    await lead.click();
    await expect.poll(() => new URL(p.url()).pathname).toBe(`/d/${d}`);
    await expect
      .poll(() => p.locator('[role="tab"][aria-selected="true"]').first().textContent(), { timeout: 20_000 })
      .toMatch(/^Review/);
    const approve = p.locator(".rv-card").getByRole("button", { name: "Approve v1", exact: true });
    await approve.waitFor({ timeout: 20_000 });
    expect(await approve.isVisible()).toBe(true);
    await p.context().close();
  }, 90_000);

  it("Cards or List on every view: Waiting for me, Active, Done and Projects each switch and remember it", async () => {
    const asker = await person("Lia Layout");
    const reviewer = await person("Rex Layout");
    const a = await agent(asker.principalId);
    const s = await set(asker.principalId, a.id, "Layout work");
    const d = await doc(asker.principalId, "Layout doc", { agentId: a.id, setId: s });
    await grant(d, reviewer.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [reviewer.principalId],
    });
    const p = await open(reviewer.cookie, "/d/?tab=waiting");
    const layout = (name: "Cards" | "List") => p.getByRole("group", { name: "Layout" }).getByRole("button", { name });
    const pressed = async () => ((await layout("Cards").getAttribute("aria-pressed")) === "true" ? "Cards" : "List");
    // Waiting for me starts as a list; Cards shows its groups as cards, and a reload keeps it.
    await card(p, s).waitFor();
    expect(await pressed()).toBe("List");
    expect(await p.locator(".wl-table").count()).toBe(1);
    await layout("Cards").click();
    await expect.poll(() => p.locator(".wb .w-card").count()).toBeGreaterThan(0);
    // The board's columns are what you are asked to do; a verdict owed is under Review.
    expect(await p.locator(".wb-col-head .lane-name").allTextContents()).toEqual([
      "Review",
      "Choose",
      "Send or decide",
    ]);
    expect(await p.locator(`.wb-review [data-row-id="${s}"]`).count()).toBe(1);
    expect(await p.locator(".wl-table").count()).toBe(0);
    await expect
      .poll(() =>
        card(p, s)
          .getByRole("link", { name: /Approve|Open to review/ })
          .count(),
      )
      .toBeGreaterThan(0);
    await p.reload();
    await card(p, s).waitFor();
    expect(await pressed()).toBe("Cards");
    // Active starts as the board; List shows its lanes as a table. Each view keeps its own choice.
    await p.goto(`${server.origin}/d/?tab=active`);
    await card(p, s).waitFor();
    expect(await pressed()).toBe("Cards");
    expect(await p.locator(".board").count()).toBe(1);
    await layout("List").click();
    await expect.poll(() => p.locator(".wl-table .wl-row").count()).toBeGreaterThan(0);
    expect(await p.locator(".board").count()).toBe(0);
    // Projects starts as a list (the table); Cards shows a card per project.
    await storedProject(reviewer.principalId, [["Brief", await set(reviewer.principalId, a.id, "Layout project")]]);
    await p.goto(`${server.origin}/d/?tab=projects`);
    await p.locator(".pj-table").waitFor();
    expect(await pressed()).toBe("List");
    await layout("Cards").click();
    await expect.poll(() => p.locator(".p-cards .p-card").count()).toBeGreaterThan(0);
    // Done starts as cards.
    await p.goto(`${server.origin}/d/?tab=approved`);
    await p.getByRole("group", { name: "Layout" }).waitFor();
    expect(await pressed()).toBe("Cards");
    // No sideways scroll at phone width in either layout.
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(`${server.origin}/d/?tab=waiting`);
    await card(p, s).waitFor();
    expect(await p.evaluate<number>("document.documentElement.scrollWidth")).toBeLessThanOrEqual(390);
    await p.context().close();
  }, 120_000);

  it("Attach to issue… is a dialog in the page: an untracked key is explained, a tracked one attaches", async () => {
    const me = await person("Al Attacher");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Loose work");
    await doc(me.principalId, "Loose doc", { agentId: a.id, setId: s });
    const p = await open(me.cookie, "/d/?tab=active");
    await more(p, s, "Attach to issue…");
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
    await expect.poll(() => card(p, s).locator(".w-issue").textContent()).toBe(`${projectKey}-9`);
    expect(await server.db.workIssueLink.count({ where: { setId: s, detachedAt: null } })).toBe(1);
    // Detach, from the same card's ⋯.
    await more(p, s, "Detach");
    await p.getByRole("dialog", { name: "Detach from issue" }).getByRole("button", { name: "Detach" }).click();
    await expect.poll(() => card(p, s).locator(".w-issue").count()).toBe(0);
    expect(await server.db.workIssueLink.count({ where: { setId: s, detachedAt: null } })).toBe(0);
    await p.context().close();
  }, 90_000);

  it("Attach to issue…: read access alone is told who can link a not-tracked project; execute access links it and attaches", async () => {
    const other = await person("Ola Owner");
    const a = await agent(other.principalId);
    const me = await person("Nia Linker");
    const s = await set(me.principalId, a.id, "Unlinked work");
    await doc(me.principalId, "Unlinked doc", { agentId: a.id, setId: s });
    const agentGrant = await server.db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: a.id,
        granteeKind: "principal",
        granteePrincipalId: me.principalId,
        granteeKey: `principal:${me.principalId}`,
        level: "read",
      },
    });
    let p = await open(me.cookie, "/d/?tab=active");
    await more(p, s, "Attach to issue…");
    let dialog = p.getByRole("dialog", { name: "Attach to issue" });
    await dialog.getByRole("textbox", { name: "Issue key" }).fill(`${linkKey}-1`);
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    await expect
      .poll(() => dialog.locator(".dlg-link").textContent())
      .toContain(`No agent of yours tracks the Jira project ${linkKey} yet.`);
    expect(await dialog.locator(".dlg-link").textContent()).toContain(
      "To link it here you need write or execute access to a native agent.",
    );
    expect(await dialog.getByRole("combobox").count()).toBe(0);
    expect(await dialog.getByRole("button", { name: "Attach", exact: true }).isVisible()).toBe(true);
    await p.context().close();

    // With execute on the agent, the dialog offers the link, then attaches.
    await server.db.resourceGrant.update({ where: { id: agentGrant.id }, data: { level: "execute" } });
    p = await open(me.cookie, "/d/?tab=active");
    await more(p, s, "Attach to issue…");
    dialog = p.getByRole("dialog", { name: "Attach to issue" });
    const input = dialog.getByRole("textbox", { name: "Issue key" });
    await input.fill(`${linkKey}-1`);
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    const picker = dialog.getByRole("combobox", { name: "Link it to agent" });
    await picker.waitFor();
    expect(await picker.locator("option").allTextContents()).toEqual([a.name]);
    // Changing the key takes the offer back.
    await input.fill(`${linkKey}-2`);
    expect(await picker.count()).toBe(0);
    await input.fill(`${linkKey}-1`);
    await dialog.getByRole("button", { name: "Attach", exact: true }).click();
    await dialog.getByRole("button", { name: "Link and attach" }).click();
    await expect.poll(() => dialog.isVisible()).toBe(false);
    await expect.poll(() => card(p, s).locator(".w-issue").textContent()).toBe(`${linkKey}-1`);
    expect(
      await server.db.agentIssueProject.findFirst({
        where: { agentId: a.id, projectKey: linkKey },
        select: { access: true, authorizedById: true },
      }),
    ).toEqual({ access: "read", authorizedById: me.principalId });
    expect(await server.db.workIssueLink.count({ where: { setId: s, detachedAt: null } })).toBe(1);
    await server.db.resourceGrant.delete({ where: { id: agentGrant.id } });
    await p.context().close();
  }, 90_000);

  it("a review elsewhere moves the card live; a run's start shows on the card as started …", async () => {
    const me = await person("Liv Live");
    const other = await person("Ota Other");
    const a = await agent(me.principalId, `pm-live-${run}`);
    // The writer's run is live: it has the draft and the working marker shows.
    const r = await server.db.run.create({
      data: { agentId: a.id, status: "running", trigger: "manual", startedAt: new Date() },
    });
    const s = await set(me.principalId, a.id, "Live stories");
    const d = await doc(me.principalId, "Live story", { agentId: a.id, setId: s, runId: r.id });
    await grant(d, other.principalId, "comment");
    const p = await open(me.cookie, "/d/?tab=active");
    // Being written: an agent has it, so it is Working.
    await expect.poll(() => p.locator(`.lane-working [data-row-id="${s}"]`).count()).toBe(1);
    await p.locator(".live-state.live").waitFor({ timeout: 10_000 });

    // The writer's run starts again while the document is being written: the card's time says when it started.
    await server.db.run.update({ where: { id: r.id }, data: { status: "running", startedAt: new Date() } });
    await expect.poll(() => card(p, s).locator("time").getAttribute("data-lead"), { timeout: 10_000 }).toBe("started");
    expect(await card(p, s).locator("time").textContent()).toMatch(/^started /);
    // The run ends: nobody is writing, so the draft is back with its owner (docs/states.md), and the card says since when.
    await server.db.run.update({ where: { id: r.id }, data: { status: "succeeded", finishedAt: new Date() } });
    await expect.poll(() => card(p, s).locator("time").getAttribute("data-lead"), { timeout: 10_000 }).toBe("waiting");

    // A review elsewhere moves the card live: in review, the reviewer has it, so it waits for others.
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [other.principalId],
    });
    await expect.poll(() => p.locator(`.lane-others [data-row-id="${s}"]`).count(), { timeout: 10_000 }).toBe(1);
    expect(await card(p, s).locator(".st-chip").textContent()).toContain("waiting for Ota Other");
    await p.context().close();
  }, 90_000);

  it("the sidebar: counts on each view, Recently opened after a document was opened (stage in full, feature cut)", async () => {
    const me = await person("Rex Recent");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "A feature with a name long enough to be cut in the sidebar");
    const d = await doc(me.principalId, "Fresh notes", { agentId: a.id, setId: s });
    await approve(await doc(me.principalId, "Finished one"));
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(() => rowTitles(p)).toContain("A feature with a name long enough to be cut in the sidebar");
    expect(await p.locator(".side-recent").isVisible()).toBe(false);
    const count = (label: string) => view(p, label).locator(".side-count").textContent();
    await expect.poll(() => count("Done")).toBe("1");
    await expect.poll(() => count("Waiting for me")).toBe("0");
    await expect
      .poll(() => view(p, "Waiting for me").locator(".side-count").getAttribute("class"))
      .not.toContain("strong");
    await expect.poll(() => count("Projects")).toBe("0");
    await expect.poll(() => view(p, "Active").getAttribute("aria-current")).toBe("page");

    await p.goto(`${server.origin}/d/${d}`);
    await p.locator(".editor").waitFor({ timeout: 20_000 });
    await p.goto(`${server.origin}/d/`);
    await p.locator(".work-page").waitFor();
    const recent = p.locator(".side-recent");
    await recent.waitFor();
    expect(await recent.locator("h2").textContent()).toBe("Recently opened");
    const item = recent.getByRole("link", { name: /Fresh notes/ });
    expect(await item.getAttribute("href")).toBe(`/d/${d}`);
    expect(await item.getAttribute("title")).toBe(
      "Fresh notes · A feature with a name long enough to be cut in the sidebar",
    );
    // The stage is shown in full; the feature is the part cut with an ellipsis.
    expect(await item.locator(".recent-stage").textContent()).toBe("Fresh notes");
    /** How much wider an element's text is than its box (more than 0: it is cut). */
    type Box = { scrollWidth: number; clientWidth: number };
    const overflow = (cls: string) =>
      item.locator(cls).evaluate((el) => (el as unknown as Box).scrollWidth - (el as unknown as Box).clientWidth);
    await expect.poll(() => overflow(".recent-stage")).toBeLessThanOrEqual(0);
    await expect.poll(() => overflow(".recent-feature")).toBeGreaterThan(0);
    await p.context().close();
  }, 90_000);

  it("Ctrl K focuses the search box; Enter searches the view shown", async () => {
    const me = await person("Kit Keys");
    const a = await agent(me.principalId);
    await doc(me.principalId, "Gamma doc", { agentId: a.id, setId: await set(me.principalId, a.id, "Gamma work") });
    await doc(me.principalId, "Delta doc", { agentId: a.id, setId: await set(me.principalId, a.id, "Delta work") });
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(async () => (await rowTitles(p)).sort()).toEqual(["Delta work", "Gamma work"]);
    expect(await p.locator(".side-kbd").textContent()).toBe("Ctrl K");
    await p.keyboard.press("Control+k");
    expect(
      await p.evaluate<string | null>("document.activeElement && document.activeElement.getAttribute('aria-label')"),
    ).toBe("Search or jump to");
    await p.keyboard.type("Gamma");
    await p.keyboard.press("Enter");
    await expect.poll(() => rowTitles(p)).toEqual(["Gamma work"]);
    expect(new URL(p.url()).searchParams.get("q")).toBe("Gamma");
    expect(new URL(p.url()).searchParams.get("tab")).toBe("active");
    await p.context().close();
  }, 90_000);

  it("the Active board has five lanes, each card placed by its facts", async () => {
    const me = await person("Bo Boarder");
    const asker = await person("Ann Boardasker");
    const other = await person("Oz Boardother");
    const a = await agent(me.principalId);
    // Your turn: asked of me.
    const turn = await set(asker.principalId, a.id, "Lane turn");
    const t = await doc(asker.principalId, "Turn doc", { agentId: a.id, setId: turn });
    await grant(t, me.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: t,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [me.principalId],
    });
    // Waiting for others: mine, asked of someone else.
    const others = await set(me.principalId, a.id, "Lane others");
    const o = await doc(me.principalId, "Others doc", { agentId: a.id, setId: others });
    await grant(o, other.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: o,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [other.principalId],
    });
    // Working: being written.
    const working = await set(me.principalId, a.id, "Lane working");
    await doc(me.principalId, "Working doc", { agentId: a.id, setId: working });
    // Parked: the stage of a parked project.
    const parked = await set(me.principalId, a.id, "Lane parked");
    await doc(me.principalId, "Parked doc", { agentId: a.id, setId: parked });
    await storedProject(me.principalId, [["Parked stage", parked]], { state: "parked" });
    // Done: approved just now.
    const done = await set(me.principalId, a.id, "Lane done");
    await approve(await doc(me.principalId, "Done doc", { agentId: a.id, setId: done }));

    const p = await open(me.cookie, "/d/?tab=active");
    const lane = (id: string) => p.locator(`.lane-${id} .card-feature`).allTextContents();
    await expect.poll(() => lane("turn")).toEqual(["Lane turn"]);
    expect(await p.locator(".lane-name").allTextContents()).toEqual([
      "Your turn",
      "Waiting for others",
      "Working",
      "Parked",
      "Done",
    ]);
    expect(await lane("others")).toEqual(["Lane others"]);
    expect(await lane("working")).toEqual(["Lane working"]);
    expect(await lane("parked")).toEqual(["Lane parked"]);
    expect(await lane("done")).toEqual(["Lane done"]);
    expect(await p.locator(".lane-done .lane-count").textContent()).toBe("1 · last 14 days");
    // Your turn's card leads with Open to review, and ⋯ is last.
    const actions = p.locator(`.lane-turn [data-row-id="${turn}"] .card-actions > *`);
    expect(await actions.first().textContent()).toBe("Open to review");
    expect(await actions.last().getAttribute("class")).toContain("w-overflow");
    // Five columns side by side on a desktop width.
    const tops = await p.locator(".lane").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
    expect(new Set(tops.map((t) => Math.round(t))).size).toBe(1);
    await p.context().close();
  }, 90_000);

  it("Waiting for me groups its rows; the Order picked is remembered after a reload", async () => {
    const me = await person("Gil Grouper");
    const asker = await person("Ama Groupasker");
    const other = await person("Ike Groupother");
    const a = await agent(asker.principalId);
    const ask = async (name: string, reviewers: string[]) => {
      const s = await set(asker.principalId, a.id, name);
      const d = await doc(asker.principalId, `${name} doc`, { agentId: a.id, setId: s });
      for (const r of reviewers) await grant(d, r, "comment");
      await submitForReview(server.db, TEST_CIPHER, {
        documentId: d,
        viewer: { kind: "principal", principalId: asker.principalId },
        reviewers,
      });
      return s;
    };
    // Asked of me alone (the next step waits on me), twice, then of me and someone else.
    await ask("First alone", [me.principalId]);
    await new Promise((r) => setTimeout(r, 20));
    await ask("Second alone", [me.principalId]);
    await ask("Shared ask", [me.principalId, other.principalId]);
    const p = await open(me.cookie, "/d/?tab=waiting");
    const group = (id: string) => p.locator(`.wl-group-${id} .card-feature`).allTextContents();
    await expect.poll(() => group("blocking")).toEqual(["First alone", "Second alone"]);
    expect(await group("only")).toEqual(["Shared ask"]);
    expect(await p.locator(".wl-group-name").allTextContents()).toEqual(["Others wait on you", "Only you"]);
    expect(await p.locator(".wl-group-blocking .wl-group-note").textContent()).toBe(
      "2 · the next step starts when you act",
    );
    expect(await p.locator(".wl-table thead th").allTextContents()).toEqual([
      "Work",
      "What you are asked",
      "State",
      "Waiting",
      "Action",
    ]);
    expect(await p.locator(".work-index h1").textContent()).toBe("Waiting for me");
    const order = p.getByRole("combobox", { name: "Order" });
    expect(await order.inputValue()).toBe("oldest");
    await order.selectOption("newest");
    await expect.poll(() => group("blocking")).toEqual(["Second alone", "First alone"]);
    await p.reload();
    await p.locator(".work-page").waitFor();
    await expect.poll(() => group("blocking")).toEqual(["Second alone", "First alone"]);
    expect(await p.getByRole("combobox", { name: "Order" }).inputValue()).toBe("newest");
    await p.context().close();
  }, 90_000);

  it("at 390 px wide nothing scrolls sideways (board, Waiting for me, Projects and the project view)", async () => {
    const me = await person("Nia Narrow");
    const asker = await person("Nat Narrowasker");
    const a = await agent(me.principalId, `an-agent-with-a-rather-long-name-${run}`);
    const epic = await issue(5, "A project whose title is long enough to wrap across a phone screen");
    const s = await set(me.principalId, a.id, "A set name that is also quite long for a phone");
    const d = await doc(me.principalId, "Doc", { agentId: a.id, setId: s });
    await storedProject(me.principalId, [["A stage label that is long enough to wrap on a phone screen", s]], {
      workItemId: epic.id,
    });
    const asked = await set(asker.principalId, a.id, "Something asked of me with a long feature name too");
    const ad = await doc(asker.principalId, "Asked doc with a long title as well", { agentId: a.id, setId: asked });
    await grant(ad, me.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: ad,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [me.principalId],
    });
    const wide = (p: Page) => p.evaluate<number>("document.documentElement.scrollWidth");
    const p = await open(me.cookie, "/d/?tab=active", 390);
    // Some Recently opened entries, so the sidebar's row has something to scroll.
    await p.goto(`${server.origin}/d/${d}`);
    await p.locator(".editor").waitFor({ timeout: 20_000 });
    await p.goto(`${server.origin}/d/${ad}`);
    await p.locator(".editor").waitFor({ timeout: 20_000 });
    await p.goto(`${server.origin}/d/?tab=active`);
    await p.locator(".side-recent").waitFor();
    await p.locator(".board .w-card").first().waitFor();
    expect(await wide(p)).toBeLessThanOrEqual(390);
    await view(p, "Waiting for me").click();
    await p.locator(".wl-row").first().waitFor();
    expect(await wide(p)).toBeLessThanOrEqual(390);
    await view(p, "Projects").click();
    await p.locator(".work-panel .strip").first().waitFor();
    expect(await wide(p)).toBeLessThanOrEqual(390);
    await p.goto(`${server.origin}/d/?issue=jira:${projectKey}-5`);
    await p.locator(".project-view").waitFor();
    expect(await wide(p)).toBeLessThanOrEqual(390);
    await p.context().close();
  }, 120_000);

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

  it("an issue with only loose sets shows them with no project; the tracker link is http(s) only", async () => {
    const me = await person("Doc Child");
    const a = await agent(me.principalId);
    const epic = await issue(30, "Loose epic");
    const child = await issue(31, "Loose story", 30);
    await server.db.workItem.update({
      where: { id: epic.id },
      data: { url: `https://jira.example.invalid/browse/${projectKey}-30` },
    });
    await server.db.workItem.update({ where: { id: child.id }, data: { url: "javascript:alert(1)" } });
    const stories = await set(me.principalId, a.id, "Loose stories");
    await doc(me.principalId, "Story: loose", { agentId: a.id, setId: stories });
    await server.db.workIssueLink.create({ data: { workItemId: epic.id, setId: stories, source: "person" } });
    const childSet = await set(me.principalId, a.id, "Child set");
    await doc(me.principalId, "Child doc", { agentId: a.id, setId: childSet });
    await server.db.workIssueLink.create({ data: { workItemId: child.id, setId: childSet, source: "person" } });

    const p = await open(me.cookie, `/d/?issue=jira:${projectKey}-30`);
    await p.locator(".project-view h1").waitFor();
    const out = p.getByRole("link", { name: "Open in Jira ↗" });
    expect(await out.getAttribute("href")).toBe(`https://jira.example.invalid/browse/${projectKey}-30`);
    expect(await p.locator(".w-row .w-tracker").first().textContent()).toBe("Jira");
    expect(await p.title()).toBe("Loose epic · Wardby");
    // No project: no strip, a note, and the loose set. A child issue is not walked into the parent's view.
    expect(await p.locator(".project-view .p-strip").count()).toBe(0);
    expect(await p.locator(".project-view .p-none").count()).toBe(1);
    expect(await p.locator(".project-view .w-row .w-title").allTextContents()).toEqual(["Loose stories"]);
    await p.goto(`${server.origin}/d/?issue=jira:${projectKey}-31`);
    await expect.poll(() => p.locator(".project-view h1").textContent()).toContain("Loose story");
    expect(await p.locator(".project-view .w-row .w-title").allTextContents()).toEqual(["Child set"]);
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
      runId: await writing(me.principalId),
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
    expect(await p.locator(".w-card a.card-link").first().getAttribute("href")).toBe(`/d/${byTwo.id}`);
    // The address alone restores the filter.
    await p.reload();
    await p.locator(".work-page").waitFor();
    await expect.poll(() => rowTitles(p)).toEqual(["By two"]);
    expect(await p.getByRole("combobox", { name: "Repository" }).inputValue()).toBe("acme/web");
    await p.context().close();
  }, 90_000);

  it("keeps focus on a card's ⋯, a fold toggle and a sidebar view across redraws and live refreshes", async () => {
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

    // A card's ⋯, focused from the keyboard, keeps focus through a live refresh that moves the card to another lane.
    await card(p, s)
      .getByRole("button", { name: /^More actions for/ })
      .focus();
    expect(await focusKey(p)).toBe(`row:${s}:more`);
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [other.principalId],
    });
    await expect.poll(() => p.locator(`.lane-others [data-row-id="${s}"]`).count(), { timeout: 10_000 }).toBe(1);
    expect(await focusKey(p)).toBe(`row:${s}:more`);

    // The Gone quiet toggle, pressed from the keyboard, stays focused (it is updated in place).
    await p.getByRole("button", { name: /^Gone quiet/ }).focus();
    await p.keyboard.press("Enter");
    await expect.poll(() => p.locator(".quiet .card-feature").allTextContents()).toEqual(["Quiet focus"]);
    expect(await focusKey(p)).toBe("fold:quiet");
    await p.keyboard.press("Enter");
    expect(await p.getByRole("button", { name: /^Gone quiet/ }).getAttribute("aria-expanded")).toBe("false");
    expect(await focusKey(p)).toBe("fold:quiet");

    // A view chosen from the keyboard keeps focus after its data loads.
    await view(p, "Done").focus();
    await p.keyboard.press("Enter");
    await expect.poll(() => selectedTab(p)).toBe("Done");
    await p.locator(".work-panel .empty").waitFor();
    expect(await focusKey(p)).toBe("nav:approved");
    await p.context().close();
  }, 90_000);

  it("an ended session sends the page to sign in on its next request", async () => {
    const me = await person("Sid Session");
    await doc(me.principalId, "Session doc");
    const p = await open(me.cookie, "/d/?tab=active");
    // Settled first: the board and the sidebar's counts have loaded.
    await p.locator(".board").waitFor();
    await expect.poll(() => view(p, "Projects").locator(".side-count").isVisible()).toBe(true);
    await server.db.webSession.deleteMany({ where: { principalId: me.principalId } });
    await view(p, "Done").click();
    await expect.poll(() => new URL(p.url()).pathname, { timeout: 10_000 }).toBe("/web/login");
    await p.context().close();
  }, 90_000);

  it("switching back to a view (by click or Back) refetches it: changes made while away show", async () => {
    const me = await person("Tab Returner");
    const a = await agent(me.principalId);
    await doc(me.principalId, "First active");
    const p = await open(me.cookie, "/d/?tab=active");
    await expect.poll(() => rowTitles(p)).toEqual(["First active"]);
    await view(p, "Done").click();
    await p.locator(".work-panel .empty").waitFor();
    await doc(me.principalId, "Made while away");
    await view(p, "Active").click();
    await expect.poll(async () => (await rowTitles(p)).sort()).toEqual(["First active", "Made while away"]);

    // Projects: a project added while on another view shows on return through Back.
    await view(p, "Projects").click();
    await p.locator(".work-panel .empty").waitFor();
    await view(p, "Done").click();
    await expect.poll(() => selectedTab(p)).toBe("Done");
    const item = await issue(40, "Added while away");
    const s = await set(me.principalId, a.id, "Away set");
    await doc(me.principalId, "Away doc", { agentId: a.id, setId: s });
    await storedProject(me.principalId, [["Away", s]], { workItemId: item.id });
    await p.goBack();
    await expect.poll(() => selectedTab(p)).toBe("Projects");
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

  it("Approve from Waiting for me approves the document and takes the row off it; the icon loses its dot", async () => {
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
    await expect.poll(() => selectedTab(p)).toBe("Waiting for me");
    await expect.poll(() => iconHref(p)).toBe(WORK_FAVICON.waiting);
    const row = card(p, s);
    expect(await row.getByRole("link", { name: "Open to review" }).getAttribute("href")).toBe(`/d/${d}?tab=review`);
    await row.getByRole("button", { name: "Approve v1" }).click();
    await expect.poll(() => rowTitles(p)).toEqual([]);
    expect((await server.db.document.findUnique({ where: { id: d } }))?.reviewState).toBe("approved");
    await expect.poll(() => iconHref(p)).toBe(WORK_FAVICON.plain);
    await p.context().close();
  }, 90_000);

  it("a click on a card's body opens the peek beside the view: the card's words, documents and ⋯ actions; Escape closes it", async () => {
    const asker = await person("Pam Peeker-owner");
    const reviewer = await person("Pete Peeker");
    const a = await agent(asker.principalId);
    const s = await set(asker.principalId, a.id, "Peek work");
    const d = await doc(asker.principalId, "Peek story", { agentId: a.id, setId: s });
    await grant(d, reviewer.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [reviewer.principalId],
    });
    const other = await set(asker.principalId, a.id, "Other work");
    await doc(asker.principalId, "Other draft", { agentId: a.id, setId: other });

    // Waiting for me, as a list (its default): a click on the row's state cell opens the peek.
    const p = await open(reviewer.cookie, "/d/?tab=waiting");
    const row = card(p, s);
    await row.waitFor();
    const peek = p.locator(".work-panel .peek");
    expect(await peek.count()).toBe(0);
    await row.locator(".wl-state").click();
    await peek.waitFor();
    expect(await row.getAttribute("class")).toContain("is-selected");
    expect(await focusKey(p)).toBe("peek:title");
    expect(await peek.getByRole("heading", { level: 2 }).textContent()).toContain("Peek work");
    expect(await peek.locator(".peek-title a").getAttribute("href")).toBe(`/d/${d}`);
    // The state words are the card's own, from the server.
    expect(await peek.locator(".peek-state .peek-headline").textContent()).toBe(
      await row.locator(".wl-state .st-chip").textContent(),
    );
    expect(await peek.locator(".peek-state .st-sentence").allTextContents()).toEqual(
      await row.locator(".wl-ask .st-sentence").allTextContents(),
    );
    expect(await peek.locator(".peek-docs li a").allTextContents()).toEqual(["Peek story"]);
    expect((await peek.locator(".peek-docs .st-chip").textContent())?.length).toBeGreaterThan(0);
    // The bar names it Peek and closes with an icon; under the title, the version and who wrote it.
    expect(await peek.locator(".peek-bar .peek-label").textContent()).toBe("Peek");
    expect(await peek.getByRole("button", { name: "Close peek" }).count()).toBe(1);
    await expect.poll(() => peek.locator(".peek-meta").textContent()).toMatch(/^v1 by pm-.* · /);
    // The reviewers, with their own chips: the viewer's verdict is still owed.
    await expect
      .poll(() => peek.locator(".peek-reviewers li").allTextContents())
      .toEqual(["PPete Peeker (you)Waiting"]);
    // The peek is a column at the page's right edge, beside the whole page (the list stops before it).
    const box = async (sel: string) =>
      p
        .locator(sel)
        .evaluate((el) =>
          (
            el as unknown as { getBoundingClientRect(): { left: number; right: number; top: number } }
          ).getBoundingClientRect(),
        );
    const vw = p.viewportSize()!.width;
    const peekBox = await box(".work-panel .peek-host");
    expect([Math.round(peekBox.right), Math.round(peekBox.top)]).toEqual([vw, 0]);
    expect(peekBox.left).toBeGreaterThanOrEqual((await box(".work-panel .wl-table")).right);
    expect(peekBox.left).toBeGreaterThanOrEqual((await box("header.topbar")).right);
    // The card's lead, then its ⋯ actions (Approve included) as words; Approve works from here.
    expect(await peek.locator(".peek-actions .w-lead").textContent()).toBe("Open to review");
    expect(await peek.locator(".peek-actions button").allTextContents()).toEqual(["Approve v1", "Attach to issue…"]);
    // Escape closes it; focus goes back to the row.
    await p.keyboard.press("Escape");
    await expect.poll(() => peek.count()).toBe(0);
    expect(await focusKey(p)).toBe(`row:${s}:card`);
    expect(await row.getAttribute("class")).not.toContain("is-selected");
    // Space on the focused row opens it again; Approve in it approves and the row leaves Waiting for me.
    await p.keyboard.press(" ");
    await peek.waitFor();
    await peek.getByRole("button", { name: "Approve v1" }).click();
    await expect.poll(() => rowTitles(p)).toEqual([]);
    await expect.poll(() => peek.count()).toBe(0);
    expect((await server.db.document.findUnique({ where: { id: d } }))?.reviewState).toBe("approved");
    await p.context().close();

    // Active, as cards: a click on a card's body opens it; another card switches it; Close closes it.
    const o = await open(asker.cookie, "/d/?tab=active");
    await card(o, other).waitFor();
    const opeek = o.locator(".work-panel .peek");
    await card(o, other).locator(".st-block").click();
    await expect.poll(() => opeek.locator(".peek-title").textContent()).toContain("Other work");
    // A click on the title link opens the document, not the peek.
    expect(await card(o, other).locator("a.card-link").getAttribute("href")).toMatch(/^\/d\//);
    await opeek.getByRole("button", { name: "Close peek" }).click();
    await expect.poll(() => opeek.count()).toBe(0);
    expect(await focusKey(o)).toBe(`row:${other}:card`);
    // Enter on the focused card opens its page.
    await o.keyboard.press("Enter");
    await o.waitForURL(/\/d\/[^/?]+$/);
    await o.context().close();
  }, 90_000);

  it("on a narrow screen the peek slides over the page, nothing on top of it (the top bar included)", async () => {
    const me = await person("Nia Narrow");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Narrow work");
    await doc(me.principalId, "Narrow draft", { agentId: a.id, setId: s });
    const p = await open(me.cookie, "/d/?tab=active", 700);
    await card(p, s).waitFor();
    await card(p, s).locator(".st-block").click();
    const peek = p.locator(".peek");
    await peek.waitFor();
    // Every point down the peek's middle, from its top past the top bar, is the peek's own.
    // (Runs in the page: typed by hand, as this file has no DOM types.)
    type Box = { left: number; width: number; top: number; bottom: number };
    type Node = {
      getBoundingClientRect(): Box;
      contains(other: unknown): boolean;
      ownerDocument: { elementFromPoint(x: number, y: number): unknown };
    };
    const covered = await peek.evaluate((el) => {
      const node = el as unknown as Node;
      const r = node.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const out: number[] = [];
      for (let y = r.top + 2; y < Math.min(r.bottom, 400); y += 8) {
        const at = node.ownerDocument.elementFromPoint(x, y);
        if (!at || !node.contains(at)) out.push(Math.round(y));
      }
      return out;
    });
    expect(covered).toEqual([]);
    await p.context().close();
  }, 90_000);

  it("Archive… in a card's ⋯ asks in a dialog: Escape keeps it and returns focus, Archive removes it", async () => {
    const me = await person("Ada Archiver");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Drafts to drop");
    const one = await doc(me.principalId, "Drop A", { agentId: a.id, setId: s });
    const two = await doc(me.principalId, "Drop B", { agentId: a.id, setId: s });
    const p = await open(me.cookie, "/d/?tab=active");
    // A plain icon: nothing waits for this person.
    expect(await iconHref(p)).toBe(WORK_FAVICON.plain);
    // The Projects count is filled on Active, without opening Projects (its own count request).
    await expect.poll(() => view(p, "Projects").locator(".side-count").isVisible()).toBe(true);
    expect(await view(p, "Projects").locator(".side-count").textContent()).toMatch(/^\d+$/);
    await more(p, s, "Archive…");
    const dialog = p.getByRole("dialog", { name: "Archive Drafts to drop?" });
    expect(await dialog.textContent()).toContain(
      "Archive 2 documents? They leave the index. You can unarchive them from each document's page.",
    );
    await p.keyboard.press("Escape");
    await expect.poll(() => dialog.count()).toBe(0);
    expect(await focusKey(p)).toBe(`row:${s}:more`);
    expect(await rowTitles(p)).toContain("Drafts to drop");
    await more(p, s, "Archive…");
    await p.getByRole("dialog", { name: "Archive Drafts to drop?" }).getByRole("button", { name: "Archive" }).click();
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
    const choose = card(p, s).getByRole("link", { name: "Choose…" });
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
    const box = p.getByRole("searchbox", { name: "Search or jump to" });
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

  it("coming back to Work (the crumb, or Back) restores the view and the scroll", async () => {
    const me = await person("Rita Returner");
    const a = await agent(me.principalId);
    let targetDoc = "";
    for (let i = 0; i < 14; i++) {
      const s = await set(me.principalId, a.id, `Return ${String(i).padStart(2, "0")}`);
      const d = await doc(me.principalId, `Return doc ${i}`, { agentId: a.id, setId: s });
      if (i === 3) targetDoc = d;
    }
    const context = await browser.newContext({ viewport: { width: 1000, height: 500 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    await p.goto(`${server.origin}/d/?tab=active`);
    await p.locator(".work-page").waitFor({ timeout: 20_000 });
    await expect.poll(() => rowTitles(p).then((t) => t.length)).toBe(14);
    await p.evaluate("window.scrollTo(0, 300)");
    const scrolled = await p.evaluate<number>("window.scrollY");
    await expect.poll(() => pageScroll(p, "index:active")).toBe(scrolled);
    expect(scrolled).toBeGreaterThan(100);

    const back = async () => {
      await p.locator(".work-page").waitFor({ timeout: 20_000 });
      await expect.poll(() => selectedTab(p)).toBe("Active");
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

    // An address that names a view wins over what was remembered.
    await p.goto(`${server.origin}/d/?tab=approved`);
    await expect.poll(() => selectedTab(p)).toBe("Done");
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
            runId: await writing(me.principalId),
          })
        ).id,
      );
    await server.db.document.update({ where: { id: ids[1] }, data: { reviewState: "rejected" } });
    const p = await open(me.cookie, "/d/?tab=active");
    await card(p, s).waitFor();
    await more(p, s, "Archive…");
    const dialog = p.getByRole("dialog", { name: "Archive Options gone?" });
    expect(await dialog.textContent()).toContain("Archive 2 documents?");
    await dialog.getByRole("button", { name: "Archive" }).click();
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
    await p.locator(".w-card", { hasText: "Scroll 13" }).locator(".w-issue").dispatchEvent("click");
    await p.locator(".project-view").waitFor();
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(14);
    await p.evaluate("window.scrollTo(0, 120)");
    const issueY = await scrollY();
    await expect.poll(() => entryScroll(p)).toBe(issueY);
    expect(issueY).toBeGreaterThan(60);
    await p.goBack();
    await expect.poll(() => selectedTab(p)).toBe("Active");
    await near(indexY);
    await p.goForward();
    await p.locator(".project-view").waitFor();
    await near(issueY);
    await context.close();
  }, 120_000);

  it("the issue view remembers its open rows and scroll: Back from a document, and through the Projects row", async () => {
    const me = await person("Iris Issueviewer");
    const a = await agent(me.principalId);
    const epic = await issue(88, "Remembered project");
    let target = "";
    let targetDoc = "";
    const stages: [string, string][] = [];
    for (let i = 0; i < 12; i++) {
      const s = await set(me.principalId, a.id, `Remember ${String(i).padStart(2, "0")}`);
      const d = await doc(me.principalId, `Remember doc ${i}`, { agentId: a.id, setId: s });
      stages.push([`Step ${i}`, s]);
      if (i === 6) {
        target = s;
        targetDoc = d;
      }
    }
    // The twelve sets are the stages of one stored project on the issue.
    await storedProject(me.principalId, stages, { workItemId: epic.id });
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
    await view(p, "Projects").click();
    await p.locator(".work-panel .p-name", { hasText: "Remembered project" }).click();
    await p.locator(".project-view").waitFor();
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(12);
    await expect.poll(() => toggle().getAttribute("aria-expanded")).toBe("true");
    await context.close();
  }, 120_000);

  it("a live redraw keeps the scroll: focus put back on a row's toggle does not scroll the page to it", async () => {
    const me = await person("Remy Redrawn");
    const a = await agent(me.principalId);
    const epic = await issue(89, "Redrawn project");
    let target = "";
    let other = "";
    const stages: [string, string][] = [];
    for (let i = 0; i < 12; i++) {
      const s = await set(me.principalId, a.id, `Redraw ${String(i).padStart(2, "0")}`);
      const d = await doc(me.principalId, `Redraw doc ${i}`, { agentId: a.id, setId: s });
      stages.push([`Step ${i}`, s]);
      if (i === 6) target = s;
      if (i === 11) other = d;
    }
    await storedProject(me.principalId, stages, { workItemId: epic.id });
    const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    await p.goto(`${server.origin}/d/?issue=jira:${projectKey}-89`);
    await expect.poll(() => p.locator(".project-view .w-row").count()).toBe(12);
    // Let the arrival's own live refresh land first (the stream sends one when it connects).
    await p.locator(".live-state.live").waitFor();
    await new Promise((r) => setTimeout(r, 2500));
    const toggle = p.locator(`[data-focus-key="row:${target}:toggle"]`);
    await toggle.click();
    await p.evaluate("window.scrollTo(0, 0)");
    const y = await p.evaluate<number>("window.scrollY");
    // The toggle is below the screen now, and still focused.
    expect(await toggle.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThan(420);
    expect(await p.evaluate<string | null>("document.activeElement?.getAttribute('data-focus-key') ?? null")).toBe(
      `row:${target}:toggle`,
    );
    // A review elsewhere on the project: the view refetches and redraws.
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: other,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [me.principalId],
    });
    await expect
      .poll(() => p.locator(".project-view .w-row").last().textContent(), { timeout: 15_000 })
      .toMatch(/review/i);
    // Focus is back on the toggle, and the page did not move to show it.
    expect(await p.evaluate<string | null>("document.activeElement?.getAttribute('data-focus-key') ?? null")).toBe(
      `row:${target}:toggle`,
    );
    expect(await p.evaluate<number>("window.scrollY")).toBe(y);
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
    const context = await browser.newContext({ viewport: { width: 1000, height: 420 } });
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
    for (let i = 0; i < 25; i++)
      await approve(await doc(me.principalId, `Over approved ${String(i).padStart(2, "0")}`));
    const item = await issue(95, "Overtaking project");
    const s = await set(me.principalId, a.id, "Over set");
    await doc(me.principalId, "Over doc", { agentId: a.id, setId: s });
    await storedProject(me.principalId, [["Over", s]], { workItemId: item.id });
    const context = await browser.newContext({ viewport: { width: 1000, height: 400 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    const scrollY = () => p.evaluate<number>("window.scrollY");
    // Done, scrolled well down; then Projects, at the top.
    await p.goto(`${server.origin}/d/?tab=approved`);
    await expect.poll(() => p.locator(".work-panel .card-feature").count()).toBe(25);
    await p.evaluate("window.scrollTo(0, 500)");
    const approvedY = await scrollY();
    expect(approvedY).toBeGreaterThan(300);
    await expect.poll(() => entryScroll(p)).toBe(approvedY);
    // A click that does not scroll the link into view first, so the Done entry keeps its scroll.
    await view(p, "Projects").dispatchEvent("click");
    await expect.poll(() => selectedTab(p)).toBe("Projects");
    await p.locator(".work-panel .p-name").first().waitFor();
    await p.evaluate("window.scrollTo(0, 0)");
    await expect.poll(() => entryScroll(p)).toBe(0);

    // Back to Done and Forward to Projects, both lists held back. Projects' lands first; Done's (the overtaken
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
    const releaseProjects = hold(/\/web\/api\/work\/projects\?/);
    await p.goBack();
    await p.goForward();
    await expect.poll(() => selectedTab(p)).toBe("Projects");
    // Each list, when it lands, redraws the rows: watch the rows for it.
    const watchRows = () =>
      p.evaluate(
        "window.__redrawn = false; new MutationObserver(() => { window.__redrawn = true; }).observe(document.querySelector('.work-panel .panel-content'), { childList: true, subtree: true })",
      );
    await watchRows();
    releaseProjects();
    await expect.poll(() => p.evaluate<boolean>("window.__redrawn")).toBe(true);
    await expect.poll(scrollY).toBe(0);
    await watchRows();
    releaseApproved();
    // Had it still been allowed to, it would now scroll to Done's 500 within a frame or two: watch for a second.
    await expect(expect.poll(scrollY, { timeout: 1000 }).toBeGreaterThan(0)).rejects.toThrow();
    expect(await scrollY()).toBe(0);
    expect(await selectedTab(p)).toBe("Projects");
    await context.close();
  }, 120_000);

  it("the account menu is at the top bar's right end; a long Recently opened title is cut, never scrolling the sidebar", async () => {
    const me = await person("long-recent");
    const w = await agent(me.principalId);
    const long = "Notes on the very long running migration of the billing service to the new platform, part two";
    const d = await doc(me.principalId, long, { agentId: w.id });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    await p.goto(`${server.origin}/d/${d}`);
    await p.locator(".editor").waitFor({ timeout: 20_000 });
    await p.goto(`${server.origin}/d/`);
    await p.locator(".work-page").waitFor({ timeout: 20_000 });
    const recent = p.locator(".side-recent .recent-item").first();
    await expect.poll(() => recent.getAttribute("title")).toContain(long);
    // The sidebar never scrolls sideways, and neither does the page.
    const widths = await p.evaluate<{ side: number[]; page: number[] }>(
      `(() => { const s = document.querySelector(".work-side"); const e = document.documentElement;
        return { side: [s.scrollWidth, s.clientWidth], page: [e.scrollWidth, e.clientWidth] }; })()`,
    );
    expect(widths.side[0]).toBeLessThanOrEqual(widths.side[1]);
    expect(widths.page[0]).toBeLessThanOrEqual(widths.page[1]);
    expect(await p.locator(".work-side .account-button").count()).toBe(0);
    // The account menu is the top bar's last item, at its right end, and opens on screen.
    const button = p.locator(".work-body > .topbar .account-button");
    const bar = await p.locator(".work-body > .topbar").boundingBox();
    const at = await button.boundingBox();
    expect(at && bar && bar.x + bar.width - (at.x + at.width)).toBeLessThan(40);
    await button.click();
    const menu = p.getByRole("menu", { name: /^Account/ });
    await menu.waitFor();
    const box = await menu.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 1280).toBe(true);
    if (process.env.AVATAR_SHOT) await p.screenshot({ path: process.env.AVATAR_SHOT });
    await context.close();
  }, 120_000);

  it("a document page's navigation button slides in the work sidebar: counts, Recently opened, Ctrl K, Escape", async () => {
    const me = await person("nav-drawer");
    const w = await agent(me.principalId);
    const d = await doc(me.principalId, "Drawer notes", { agentId: w.id });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    await context.addCookies([me.cookie]);
    const p = await context.newPage();
    await p.goto(`${server.origin}/d/${d}`);
    await p.locator(".editor").waitFor({ timeout: 20_000 });
    const button = p.locator(".topbar").getByRole("button", { name: "Open navigation" });
    // The button is the top bar's first item, before the trail.
    expect(await p.locator(".topbar > :first-child").getAttribute("aria-label")).toBe("Open navigation");
    expect(await p.locator(".nav-drawer").isVisible()).toBe(false);
    await button.click();
    const drawer = p.locator(".nav-drawer");
    await drawer.waitFor();
    expect(await button.getAttribute("aria-expanded")).toBe("true");
    expect(await drawer.locator(".side-link .side-label").allTextContents()).toEqual([
      "Waiting for me",
      "Active",
      "Done",
      "Projects",
      "Archived",
    ]);
    // The page itself was just opened, so it is in Recently opened; Active counts its set.
    await expect.poll(() => drawer.locator(".recent-stage").allTextContents()).toContain("Drawer notes");
    await expect.poll(() => drawer.locator(".side-count:not([hidden])").count()).toBeGreaterThan(0);
    if (process.env.NAV_DRAWER_SHOT) await p.screenshot({ path: process.env.NAV_DRAWER_SHOT });
    await p.keyboard.press("Escape");
    await expect.poll(() => drawer.isVisible()).toBe(false);
    await expect.poll(() => button.getAttribute("aria-expanded")).toBe("false");
    if (process.env.NAV_DRAWER_SHOT)
      await p.screenshot({ path: process.env.NAV_DRAWER_SHOT.replace(".png", "-closed.png") });
    // Ctrl K opens it with the search focused; a search leaves for Active with it.
    await p.locator("body").click({ position: { x: 5, y: 300 } });
    await p.keyboard.press("Control+k");
    await drawer.waitFor();
    expect(await p.evaluate<string>('document.activeElement?.className ?? ""')).toBe("side-search-input");
    await p.keyboard.type("Drawer");
    await p.keyboard.press("Enter");
    await p.locator(".work-page").waitFor({ timeout: 20_000 });
    expect(new URL(p.url()).search).toBe("?tab=active&q=Drawer");
    await context.close();
  }, 120_000);
});
