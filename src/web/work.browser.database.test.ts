/**
 * The work index (/d/) and project view in headless Chromium, against the real server and bundle (run
 * `npm run build:web` first): tabs, rows, Gone quiet and Done, paging, the project view, Attach to issue…, live
 * updates and the working marker, Recently opened, and phone width. Skipped without DATABASE_URL or a Playwright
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
  const selectedTab = (p: Page) => p.locator('[role="tab"][aria-selected="true"]').textContent();
  const rowTitles = (p: Page) => p.locator(".work-panel .panel-content > .rows > .w-row .w-title").allTextContents();
  const focusKey = (p: Page) =>
    p.evaluate<string | null>("document.activeElement && document.activeElement.getAttribute('data-focus-key')");

  it("opens on Waiting for me when a review is asked, else Active; the tabs switch and live in the URL", async () => {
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
    expect(await r.locator("header .crumbs").textContent()).toBe("Work");
    expect(await r.locator('[role="tab"]').allTextContents()).toEqual([
      expect.stringMatching(/^Waiting for me/),
      expect.stringMatching(/^Active/),
      expect.stringMatching(/^Approved/),
      expect.stringMatching(/^Projects/),
    ]);
    // One tablist in two captioned groups: Documents, then Projects.
    expect(await r.locator(".work-tab-caption").allTextContents()).toEqual(["Documents", "Projects"]);
    expect(await r.locator('[role="tablist"]').count()).toBe(1);

    // The asker has nothing waiting: Active.
    const o = await open(asker.cookie);
    expect(await selectedTab(o)).toMatch(/^Active/);
    expect(await rowTitles(o)).toEqual(["Stories"]);
    await o.getByRole("tab", { name: /^Approved/ }).click();
    expect(await selectedTab(o)).toMatch(/^Approved/);
    expect(new URL(o.url()).searchParams.get("tab")).toBe("approved");
    await expect.poll(() => o.locator(".work-panel .empty").textContent()).toContain("Nothing approved yet");
    await o.goBack();
    await expect.poll(() => selectedTab(o)).toMatch(/^Active/);
    await r.context().close();
    await o.context().close();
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
    expect(await rowTitles(p)).toEqual(["Concepts"]);
    const toggle = p.getByRole("button", { name: "Concepts" });
    expect(await toggle.getAttribute("aria-expanded")).toBe("false");
    await toggle.click();
    expect(await toggle.getAttribute("aria-expanded")).toBe("true");
    const docs = p.locator(".w-row .w-docs a");
    expect(await docs.allTextContents()).toEqual(["Concept A", "Concept B"]);
    expect(await docs.first().getAttribute("href")).toBe(`/d/${one}`);

    const quiet = p.getByRole("button", { name: /^Gone quiet/ });
    expect(await quiet.getAttribute("aria-expanded")).toBe("false");
    expect(await p.locator(".quiet .w-title").isVisible()).toBe(false);
    await quiet.click();
    expect(await quiet.getAttribute("aria-expanded")).toBe("true");
    expect(await p.locator(".quiet .w-title").allTextContents()).toEqual(["Old idea"]);
    expect(await p.locator(".quiet").getByRole("link", { name: "Open" }).getAttribute("href")).toBe(`/d/${quietDoc}`);
    await p.locator(".quiet").getByRole("button", { name: "Archive" }).click();
    await expect
      .poll(() => p.locator(".quiet .w-confirm").textContent())
      .toContain("Archive 1 document? It leaves the index. You can unarchive it from its page.");
    await p.locator(".quiet .w-confirm").getByRole("button", { name: "Archive" }).click();
    await expect.poll(() => p.locator(".quiet .w-title").count()).toBe(0);
    expect((await server.db.document.findUnique({ where: { id: quietDoc } }))?.reviewState).toBe("archived");
    await p.context().close();
  }, 90_000);

  it("Approved loads the next page on scroll, grouped by month", async () => {
    const me = await person("Pia Pager");
    for (let i = 0; i < 27; i++) await approve(await doc(me.principalId, `Approved ${String(i).padStart(2, "0")}`));
    const p = await open(me.cookie, "/d/?tab=approved");
    await expect.poll(() => p.locator(".work-panel .w-title").count()).toBe(25);
    expect(await p.locator(".work-panel .month").count()).toBeGreaterThanOrEqual(1);
    await p.locator(".more-sentinel").scrollIntoViewIfNeeded();
    await expect.poll(() => p.locator(".work-panel .w-title").count()).toBe(27);
    await p.context().close();
  }, 90_000);

  it("a project row opens the project view with its strip, loose sets and child projects; Done folds finished projects", async () => {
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
    expect(await selectedTab(p)).toMatch(/^Projects/);
    await expect
      .poll(async () => (await p.locator(".work-panel .p-name").allTextContents()).sort())
      .toEqual(["Lead-to-cash", "Quote to order"]);
    const row = p.locator(".work-panel .p-row", { hasText: "Lead-to-cash" });
    expect(await row.locator(".strip").getAttribute("aria-label")).toMatch(
      /^Concepts · Moved on done, Stories · Being written in progress$/,
    );
    expect(await row.locator(".w-meta").textContent()).toMatch(/^Open/);
    // The parent's row counts its child projects.
    expect(await row.locator(".w-meta").textContent()).toContain("0 of 1 child project done");
    const done = p.getByRole("button", { name: /^Done/ });
    expect(await done.getAttribute("aria-expanded")).toBe("false");
    await done.click();
    await expect.poll(() => p.locator(".done-group .p-name").allTextContents()).toEqual(["Release notes"]);

    await row.locator(".p-name").click();
    await p.locator(".project-view").waitFor();
    expect(new URL(p.url()).searchParams.get("issue")).toBe(`jira:${projectKey}-1`);
    // The header trail starts at Work, as on document pages: no "Wardby /" before it.
    await expect.poll(() => p.locator("header .crumbs").textContent()).toBe(`Work/${projectKey}-1 Lead-to-cash`);
    expect(await p.locator(".project-view h1").textContent()).toContain("Lead-to-cash");
    expect(await p.locator(".project-view h1").textContent()).toContain(`${projectKey}-1`);
    expect(await p.locator(".project-view .p-state").textContent()).toBe("Open");
    expect(await p.locator(".project-view .p-strip .here-pill").count()).toBe(1);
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
    await p.getByRole("link", { name: "Work", exact: true }).click();
    await p.locator('[role="tablist"]').waitFor();
    await p.context().close();
  }, 90_000);

  it("Attach to issue… is a dialog in the page: an untracked key is explained, a tracked one attaches", async () => {
    const me = await person("Al Attacher");
    const a = await agent(me.principalId);
    const s = await set(me.principalId, a.id, "Loose work");
    await doc(me.principalId, "Loose doc", { agentId: a.id, setId: s });
    const p = await open(me.cookie, "/d/?tab=active");
    await p.getByRole("button", { name: "Attach to issue…" }).click();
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
    await p.getByRole("button", { name: "Detach" }).click();
    await p.getByRole("dialog", { name: "Detach from issue" }).getByRole("button", { name: "Detach" }).click();
    await expect.poll(() => p.locator(".w-row .w-issue").count()).toBe(0);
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
    await p.getByRole("button", { name: "Attach to issue…" }).click();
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
    await p.getByRole("button", { name: "Attach to issue…" }).click();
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
    await expect.poll(() => p.locator(".w-row .w-issue").textContent()).toBe(`${linkKey}-1`);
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

  it("a review elsewhere updates the row live; the working marker shows while a run is live and clears when it ends", async () => {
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
    const row = p.locator(".w-row", { hasText: "Live stories" });
    expect(await row.locator(".w-state").textContent()).toBe(`Being written · pm-live-${run} is writing v1`);
    expect(await row.locator(".working").textContent()).toBe(`pm-live-${run} working · 0 min`);
    await p.locator(".live-state.live").waitFor({ timeout: 10_000 });

    // The run ends: the marker clears (nobody is writing now; the draft is its owner's).
    await server.db.run.update({ where: { id: r.id }, data: { status: "succeeded", finishedAt: new Date() } });
    await expect.poll(() => row.locator(".working").count(), { timeout: 10_000 }).toBe(0);

    // A review elsewhere updates the row live; in review, the reviewers have it and nobody is working.
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: me.principalId },
      reviewers: [other.principalId],
    });
    await expect
      .poll(() => row.locator(".w-state").textContent(), { timeout: 10_000 })
      .toBe("In review · 0 of 1 approved · waiting for Ota Other");
    expect(await row.locator(".working").count()).toBe(0);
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
    await storedProject(me.principalId, [["A stage label that is long enough to wrap on a phone screen", s]], {
      workItemId: epic.id,
    });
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
    await p.context().close();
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
    expect((await rowTitles(p)).sort()).toEqual(["By one", "By two"]);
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
    await expect
      .poll(() => row.locator(".w-state").textContent(), { timeout: 10_000 })
      .toBe("In review · 0 of 1 approved · waiting for Kip Other");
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
    await expect.poll(() => selectedTab(p)).toMatch(/^Approved/);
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
    await p.getByRole("tab", { name: /^Approved/ }).click();
    await expect.poll(() => new URL(p.url()).pathname, { timeout: 10_000 }).toBe("/web/login");
    await p.context().close();
  }, 90_000);

  it("switching back to a tab (by click or Back) refetches it: changes made while away show", async () => {
    const me = await person("Tab Returner");
    const a = await agent(me.principalId);
    await doc(me.principalId, "First active");
    const p = await open(me.cookie, "/d/?tab=active");
    expect(await rowTitles(p)).toEqual(["First active"]);
    await p.getByRole("tab", { name: /^Approved/ }).click();
    await p.locator(".work-panel .empty").waitFor();
    await doc(me.principalId, "Made while away");
    await p.getByRole("tab", { name: /^Active/ }).click();
    await expect.poll(async () => (await rowTitles(p)).sort()).toEqual(["First active", "Made while away"]);

    // Projects: a project added while on another tab shows on return through Back.
    await p.getByRole("tab", { name: /^Projects/ }).click();
    await p.locator(".work-panel .empty").waitFor();
    await p.getByRole("tab", { name: /^Approved/ }).click();
    await expect.poll(() => selectedTab(p)).toMatch(/^Approved/);
    const item = await issue(40, "Added while away");
    const s = await set(me.principalId, a.id, "Away set");
    await doc(me.principalId, "Away doc", { agentId: a.id, setId: s });
    await storedProject(me.principalId, [["Away", s]], { workItemId: item.id });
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
    await row.getByRole("button", { name: "Archive" }).click();
    const confirm = row.locator(".w-confirm");
    expect(await confirm.textContent()).toContain(
      "Archive 2 documents? They leave the index. You can unarchive them from each document's page.",
    );
    expect(await focusKey(p)).toBe(`row:${s}:archive-cancel`);
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(await row.locator(".w-confirm").count()).toBe(0);
    expect(await focusKey(p)).toBe(`row:${s}:archive`);
    await p.keyboard.press("Enter");
    await p.keyboard.press("Escape");
    expect(await row.locator(".w-confirm").count()).toBe(0);
    expect(await rowTitles(p)).toContain("Drafts to drop");
    await row.getByRole("button", { name: "Archive" }).click();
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
    await expect.poll(() => selectedTab(p)).toMatch(/^Approved/);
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
    const row = p.locator(".w-row", { hasText: "Options gone" });
    await row.getByRole("button", { name: "Archive" }).click();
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

  it("each tab remembers its own open rows: a row open on Waiting for me stays open after a visit to Active", async () => {
    const asker = await person("Tom Tabasker");
    const me = await person("Tia Tabber");
    const other = await person("Theo Third");
    const a = await agent(asker.principalId);
    // One row waits on me; another, readable but with someone else, is on Active.
    const mine = await set(asker.principalId, a.id, "Waits on me");
    const d = await doc(asker.principalId, "Mine doc", { agentId: a.id, setId: mine });
    await grant(d, me.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: d,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [me.principalId],
    });
    const theirs = await set(asker.principalId, a.id, "With someone else");
    const t = await doc(asker.principalId, "Their doc", { agentId: a.id, setId: theirs });
    await grant(t, me.principalId, "comment");
    await grant(t, other.principalId, "comment");
    await submitForReview(server.db, TEST_CIPHER, {
      documentId: t,
      viewer: { kind: "principal", principalId: asker.principalId },
      reviewers: [other.principalId],
    });
    const p = await open(me.cookie, "/d/?tab=waiting");
    const toggle = (setId: string) => p.locator(`[data-focus-key="row:${setId}:toggle"]`);
    await toggle(mine).click();
    expect(await toggle(mine).getAttribute("aria-expanded")).toBe("true");
    // Active has its own rows, closed: the row waiting on me is not repeated there.
    await p.getByRole("tab", { name: /^Active/ }).click();
    await expect.poll(() => selectedTab(p)).toMatch(/^Active/);
    await expect.poll(() => toggle(theirs).count()).toBe(1);
    expect(await toggle(theirs).getAttribute("aria-expanded")).toBe("false");
    expect(await toggle(mine).count()).toBe(0);
    // Back on Waiting for me (and after a reload of another tab): open again.
    await p.getByRole("tab", { name: /^Waiting for me/ }).click();
    await expect.poll(() => toggle(mine).getAttribute("aria-expanded")).toBe("true");
    await p.goto(`${server.origin}/d/?tab=active`);
    await p.locator(".work-page").waitFor({ timeout: 20_000 });
    await p.getByRole("tab", { name: /^Waiting for me/ }).click();
    await expect.poll(() => toggle(mine).count()).toBe(1);
    await expect.poll(() => toggle(mine).getAttribute("aria-expanded")).toBe("true");
    await p.context().close();
  }, 90_000);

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
    await p.getByRole("tab", { name: /^Approved/ }).click();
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
});
