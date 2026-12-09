/** Projects and their strips (spec §2a) against real PostgreSQL: an epic with child tickets, an issue-less chain. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { stageAfterUnchecked } from "../documents/next-stage.js";
import { inputsOfSets } from "./chains.js";
import { getProject, listProjects } from "./projects.js";
import { listWork, type WorkList } from "./rows.js";

describe.skipIf(!process.env.DATABASE_URL)("work projects (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const writer = `wp-writer-${s}`;
  const router = `wp-router-${s}`;
  const secretAgent = `wp-secret-agent-${s}`;
  const project = `WP${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const key = (n: number) => `${project}-${n}`;
  const principals: string[] = [];
  const fresh = async (tag: string) => {
    const id = (await db.principal.create({ data: { subject: `wp-${tag}-${s}` } })).id;
    principals.push(id);
    return id;
  };

  beforeAll(async () => {
    const ownerId = await fresh("agents");
    await db.agent.create({ data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
    await db.agent.create({
      data: { id: secretAgent, name: secretAgent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: { in: principals } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.run.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: router } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principals } } });
    await db.issuePullRequest.deleteMany({ where: { issueKey: { startsWith: project } } });
    await db.run.deleteMany({ where: { agentId: secretAgent } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router, secretAgent] } } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  const newSet = async (ownerId: string, name: string, routed = false) =>
    (
      await db.documentSet.create({
        data: { agentId: writer, ownerId, name, routerAgentId: routed ? router : null },
        select: { id: true },
      })
    ).id;
  const doc = async (ownerId: string, title: string, setId?: string, markdown?: string) =>
    (
      await createDocument(db, cipher, {
        ownerId,
        title,
        markdown: markdown ?? `# ${title}\n`,
        agentId: writer,
        ...(setId ? { setId } : {}),
      })
    ).id;
  const item = async (n: number, title: string, parent?: number) =>
    (
      await db.workItem.create({
        data: { provider: "jira", key: key(n), scopeKey: project, title, parentKey: parent ? key(parent) : null },
      })
    ).id;
  const linkSet = (workItemId: string, setId: string) =>
    db.workIssueLink.create({ data: { workItemId, setId, source: "person" } });
  const linkDoc = (workItemId: string, documentId: string) =>
    db.workIssueLink.create({ data: { workItemId, documentId, source: "created_ticket" } });
  const liveRun = async () =>
    (await db.run.create({ data: { agentId: secretAgent, status: "running", trigger: "manual" } })).id;
  const grantRead = (documentId: string, principalId: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level: "read",
      },
    });
  const approve = (id: string) => db.document.update({ where: { id }, data: { reviewState: "approved" } });

  /** A writer run under a router run that a review action on `job` started. */
  const startedFrom = async (job: { setId?: string; documentId: string }) => {
    const routerRun = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
    await db.reviewJob.create({
      data: {
        reviewEventId: `wp-origin-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: routerRun,
        outcome: "started",
        setId: job.setId ?? null,
        // A set's job names the set only (production writes documentId null when setId is set).
        documentId: job.setId ? null : job.documentId,
      },
    });
    return (await db.run.create({ data: { agentId: writer, status: "succeeded", parentRunId: routerRun } })).id;
  };
  /** A routed set made by `createdByRunId`. */
  const stage = async (ownerId: string, name: string, createdByRunId: string) =>
    (
      await db.documentSet.create({
        data: { agentId: writer, ownerId, name, routerAgentId: router, createdByRunId },
        select: { id: true },
      })
    ).id;

  it("an epic groups its sets and its child tickets; a child opens its own view", async () => {
    const owner = await fresh("epic-owner");
    const reader = await fresh("epic-reader");
    const epic = await item(1, "Lead-to-cash");
    const child = await item(2, "Quote to order", 1);
    const concepts = await newSet(owner, "Concepts");
    const concept = await doc(owner, "Concept A", concepts);
    await approve(concept);
    const stories = await newSet(owner, "Stories");
    const story = await doc(owner, "Story: quote to order", stories, `# Story\n\nFrom [concept](/d/${concept}).\n`);
    await approve(story);
    await linkSet(epic, concepts);
    await linkSet(epic, stories);
    await linkDoc(child, story);
    const plan = await newSet(owner, "Plan for quote");
    await doc(owner, "Plan doc", plan);
    await linkSet(child, plan);
    await db.issuePullRequest.create({
      data: {
        issueProvider: "jira",
        issueKey: key(2),
        codeProvider: "github",
        repository: "o/r",
        number: 7,
        url: "https://example.invalid/7",
        agentId: writer,
        openedByRunId: "r",
        state: "open",
      },
    });

    const { rows } = await listProjects(db, owner, { done: false });
    expect(rows).toHaveLength(1);
    const p = rows[0];
    expect(p).toMatchObject({
      id: epic,
      name: "Lead-to-cash",
      issue: { provider: "jira", key: key(1), title: "Lead-to-cash" },
      href: `/d/?issue=jira:${key(1)}`,
    });
    expect(p.strip.stages.map((st) => st.label)).toEqual(["Concepts", "Stories", "Children"]);
    expect(p.strip.stages[1].href).toBe(`/d/?issue=jira:${key(1)}#stage-${stories}`);
    expect(p.strip.children).toEqual([
      expect.objectContaining({
        key: key(2),
        title: "Quote to order",
        coarse: "pr_open",
        href: `/d/?issue=jira:${key(2)}`,
      }),
    ]);
    expect(p.strip.stages[2].here).toBe(true);

    const view = await getProject(db, owner, { issue: { provider: "jira", key: key(1) } });
    expect(view?.sets.map((r) => r.id)).toEqual([concepts, stories, plan]);
    expect(view?.children[0].strip.map((st) => st.label)).toEqual(["Plan for quote"]);

    const childView = await getProject(db, owner, { issue: { provider: "jira", key: key(2) } });
    expect(childView).toMatchObject({ id: child, name: "Quote to order" });
    expect(childView?.strip.stages.map((st) => st.label)).toEqual(["Plan for quote"]);

    // Live runs on work the reader cannot read: one wrote the Concepts document, one is attributed to a second
    // child ticket whose only set the reader cannot read either.
    await db.documentVersion.updateMany({ where: { documentId: concept }, data: { runId: await liveRun() } });
    const hiddenChild = await item(3, "Hidden child", 1);
    const hiddenSet = await newSet(owner, "Hidden child set");
    await doc(owner, "Hidden child doc", hiddenSet);
    await linkSet(hiddenChild, hiddenSet);
    await db.runAttribution.create({ data: { runId: await liveRun(), workItemId: hiddenChild, source: "explicit" } });
    const ownerView = (await listProjects(db, owner, { done: false })).rows[0];
    expect(ownerView.strip.stages[0].working).toMatchObject({ agentName: secretAgent, status: "working" });
    expect(ownerView.strip.children.find((c) => c.key === key(3))?.working).toMatchObject({ agentName: secretAgent });

    // A reader of the stories only: the project shows, the Concepts stage keeps its mark without its name or link.
    const storyGrant = { resourceType: "document", resourceId: story, granteeKind: "principal" };
    await db.resourceGrant.create({
      data: { ...storyGrant, granteePrincipalId: reader, granteeKey: `principal:${reader}`, level: "read" },
    });
    const seen = (await listProjects(db, reader, { done: false })).rows;
    expect(seen).toHaveLength(1);
    expect(seen[0].strip.stages[0]).toMatchObject({ label: null, href: null, mark: "done" });
    expect(seen[0].strip.stages[1].label).toBe("Stories");
    expect(seen[0].strip.children[0]).toMatchObject({ key: key(2), title: "Quote to order" });
    expect(JSON.stringify(seen)).not.toContain("Concepts");
    // No agent name or start time from work the reader cannot read: not on the stage, not on the hidden child.
    expect(seen[0].strip.stages[0].working).toBeNull();
    expect(seen[0].strip.children.find((c) => c.key === key(3))).toMatchObject({
      title: null,
      href: null,
      working: null,
    });
    expect(JSON.stringify(seen)).not.toContain(secretAgent);
    const readerView = await getProject(db, reader, { issue: { provider: "jira", key: key(1) } });
    expect(JSON.stringify(readerView)).not.toContain(secretAgent);
    // Someone who reads none of it sees no project.
    expect((await listProjects(db, await fresh("nobody"), { done: false })).rows).toEqual([]);
    expect(await getProject(db, await fresh("nobody2"), { issue: { provider: "jira", key: key(1) } })).toBeNull();

    // The Projects count comes with the Projects list only; the other tabs leave it null (not computed).
    expect((await listProjects(db, owner, { done: false })).openCount).toBe(1);
    expect((await listProjects(db, owner, { done: true })).openCount).toBe(1);
    expect(((await listWork(db, owner, { tab: "active" })) as WorkList).counts.projects).toBeNull();
  });

  it("a child ticket linked only through a document opens a view of that document, its strip from its coarse state", async () => {
    const owner = await fresh("doc-child-owner");
    const reader = await fresh("doc-child-reader");
    const epic = await item(20, "Doc-only epic");
    const child = await item(21, "Doc-only story", 20);
    const stories = await newSet(owner, "Doc stories");
    const story = await doc(owner, "Story: doc-only", stories);
    const other = await doc(owner, "Story: other", stories);
    await linkSet(epic, stories);
    await linkDoc(child, story);
    await db.workItem.update({ where: { id: child }, data: { url: "https://jira.example.invalid/browse/X" } });
    // The story was written by another agent than the set's: the lone row names that agent, id and name alike.
    await db.document.update({ where: { id: story }, data: { agentId: router } });

    const view = await getProject(db, owner, { issue: { provider: "jira", key: key(21) } });
    expect(view).toMatchObject({
      id: child,
      name: "Doc-only story",
      issue: { provider: "jira", key: key(21), url: "https://jira.example.invalid/browse/X" },
      href: `/d/?issue=jira:${key(21)}`,
      children: [],
    });
    expect(view?.sets.map((r) => [r.id, r.kind, r.title])).toEqual([[story, "document", "Story: doc-only"]]);
    expect(view?.sets[0].issue).toMatchObject({ workItemId: child, key: key(21) });
    expect(view?.sets[0]).toMatchObject({ agentId: router, agentName: router });
    expect(view?.sets[0].documents.map((d) => d.pagePath)).toEqual([`/d/${story}`]);
    expect(JSON.stringify(view)).not.toContain(other);
    expect(view?.strip.stages.map((st) => [st.label, st.mark, st.here])).toEqual([
      ["Story", "progress", true],
      ["Plan", "todo", false],
      ["Building", "todo", false],
      ["PR open", "todo", false],
      ["Merged", "todo", false],
    ]);
    // The parent's child row and the child's own view agree on the coarse state.
    const epicView = await getProject(db, owner, { issue: { provider: "jira", key: key(20) } });
    expect(epicView?.children.map((c) => [c.key, c.coarse])).toEqual([[key(21), "story"]]);

    // A reader of the other story only: the child's document is not theirs, so no view.
    await grantRead(other, reader);
    expect(await getProject(db, reader, { issue: { provider: "jira", key: key(21) } })).toBeNull();
    // Once they can read it, the view shows that document only.
    await grantRead(story, reader);
    const readerView = await getProject(db, reader, { issue: { provider: "jira", key: key(21) } });
    expect(readerView?.sets.map((r) => r.id)).toEqual([story]);
  });

  it("an epic with no work of its own is the project of its child tickets' work", async () => {
    const owner = await fresh("bare-epic-owner");
    const epic = await item(30, "Bare epic");
    const child = await item(31, "Child with work", 30);
    const grandchild = await item(32, "Grandchild with work", 31);
    const plan = await newSet(owner, "Child plan");
    await doc(owner, "Child plan doc", plan);
    await linkSet(child, plan);
    const sub = await newSet(owner, "Grandchild plan");
    await doc(owner, "Grandchild plan doc", sub);
    await linkSet(grandchild, sub);
    // A tracked grandparent of the epic with nothing linked anywhere near it stays out (only a linked child's parent).
    await db.workItem.create({ data: { provider: "jira", key: key(29), scopeKey: project, title: "Far" } });
    await db.workItem.update({ where: { id: epic }, data: { parentKey: key(29) } });

    const { rows } = await listProjects(db, owner, { done: false });
    const mine = rows.filter((r) => [epic, child, grandchild].includes(r.id) || r.issue?.key === key(29));
    expect(mine.map((r) => r.id)).toEqual([epic]);
    expect(mine[0].strip.children.map((c) => c.key)).toEqual([key(31)]);

    const view = await getProject(db, owner, { issue: { provider: "jira", key: key(30) } });
    expect(view).toMatchObject({ id: epic, name: "Bare epic" });
    expect(view?.children.map((c) => [c.key, c.title])).toEqual([[key(31), "Child with work"]]);
    // The child still opens its own view.
    expect((await getProject(db, owner, { issue: { provider: "jira", key: key(31) } }))?.id).toBe(child);
  });

  it("issue-less work groups by its Inputs chain, named after the first set; it moves under the issue once linked", async () => {
    const owner = await fresh("chain-owner");
    const first = await newSet(owner, "Concepts round", true);
    const a = await doc(owner, "Concept", first);
    const second = await newSet(owner, "Wireframes round", true);
    await doc(owner, "Wire", second, `# Wire\n\nBuilds on [concept](/d/${a}).\n`);
    // Another router's set linking the same document is its own project.
    const stray = await newSet(owner, "Unrelated", false);
    await doc(owner, "Stray", stray, `# Stray\n\nSee [concept](/d/${a}).\n`);

    const { rows } = await listProjects(db, owner, { done: false });
    const chain = rows.find((r) => r.id === first);
    expect(chain).toMatchObject({ name: "Concepts round", issue: null, href: `/d/?work=${first}` });
    expect(chain?.strip.stages.map((st) => st.setId)).toEqual([first, second]);
    expect(chain?.strip.stages[1].href).toBe(`/d/?work=${first}#stage-${second}`);
    expect(rows.find((r) => r.id === stray)?.strip.stages.map((st) => st.setId)).toEqual([stray]);
    expect((await getProject(db, owner, { work: second }))?.id).toBe(first);

    // The first set gets an issue: the chain is that issue's project, nothing duplicated.
    const issue = await item(10, "Chain epic");
    await linkSet(issue, first);
    const after = (await listProjects(db, owner, { done: false })).rows;
    expect(after.find((r) => r.id === first)).toBeUndefined();
    const issued = after.find((r) => r.id === issue);
    expect(issued?.strip.stages.map((st) => st.setId).sort()).toEqual([first, second].sort());
    expect((await getProject(db, owner, { work: second }))?.id).toBe(issue);

    // A reader of the first set only sees the same shape: the joined second set is a stage without name or link.
    const reader = await fresh("chain-reader");
    await grantRead(a, reader);
    const theirs = (await listProjects(db, reader, { done: false })).rows.find((r) => r.id === issue);
    expect(theirs?.strip.stages.map((st) => st.setId).sort()).toEqual([first, second].sort());
    const hidden = theirs?.strip.stages.find((st) => st.setId === second);
    expect(hidden).toMatchObject({ label: null, href: null });
    expect(JSON.stringify(theirs)).not.toContain("Wireframes round");
  });

  it("an unlinked loop is one project: each stage joins the set its work was started from, with no links", async () => {
    const owner = await fresh("origin-owner");
    const brief = await doc(owner, "Brief");
    const directions = await stage(owner, "Directions round", await startedFrom({ documentId: brief }));
    const overview = await doc(owner, "Overview", directions);
    const critique = await stage(
      owner,
      "Critique round",
      await startedFrom({ setId: directions, documentId: overview }),
    );
    await doc(owner, "Critique", critique);

    const { rows } = await listProjects(db, owner, { done: false });
    expect(rows.find((r) => r.id === directions)?.strip.stages.map((st) => st.setId)).toEqual([directions, critique]);
    expect(rows.find((r) => r.id === critique)).toBeUndefined();
    expect((await getProject(db, owner, { work: critique }))?.id).toBe(directions);
    // Nothing links anywhere: no issue, and Inputs (links only) stay empty.
    expect(await db.workIssueLink.count({ where: { setId: { in: [directions, critique] } } })).toBe(0);
    expect(await inputsOfSets(db, [directions, critique])).toEqual(
      new Map([
        [directions, []],
        [critique, []],
      ]),
    );
  });

  it("get_project strip and Next name the same next document", async () => {
    const owner = await fresh("agree-owner");
    const brief = await doc(owner, "Brief agree");
    const dirs = await stage(owner, "Directions agree", await startedFrom({ documentId: brief }));
    const overview = await doc(owner, "Overview agree", dirs);
    const crit = await stage(owner, "Critique agree", await startedFrom({ setId: dirs, documentId: overview }));
    const critique = await doc(owner, "Critique agree", crit);
    // The proposer links the brief, not the Critique.
    const prop = await stage(owner, "Proposal agree", await startedFrom({ setId: crit, documentId: critique }));
    await doc(owner, "Proposal agree", prop, `# P\n\n[brief](/d/${brief})\n`);

    const stages = (await getProject(db, owner, { work: dirs }))!.strip.stages.filter((st) => st.setId !== null);
    expect(stages.map((st) => st.setId)).toEqual([dirs, crit, prop]);
    for (const st of stages) expect(st.href).not.toBeNull();
    expect((await stageAfterUnchecked(db, overview))?.setId).toBe(crit);
    expect((await stageAfterUnchecked(db, critique))?.setId).toBe(prop);
  });

  it("an origin set the viewer cannot read is a stage with no name or link, and does not name the project", async () => {
    const owner = await fresh("origin-reader");
    const other = await fresh("origin-other");
    const brief = await doc(other, "Brief");
    const directions = await stage(other, "Hidden directions", await startedFrom({ documentId: brief }));
    const overview = await doc(other, "Hidden overview", directions);
    const critique = await stage(
      owner,
      "Critique visible",
      await startedFrom({ setId: directions, documentId: overview }),
    );
    await doc(owner, "Critique", critique);
    const { rows } = await listProjects(db, owner, { done: false });
    // The first set is unreadable: the project keeps its id and href, named after the first readable stage.
    const project = rows.find((r) => r.id === directions);
    expect(project).toMatchObject({ name: "Critique visible", href: `/d/?work=${directions}` });
    expect(project?.strip.stages.map((st) => st.setId)).toEqual([directions, critique]);
    expect(project?.strip.stages.find((st) => st.setId === directions)).toMatchObject({ label: null, href: null });
    expect(JSON.stringify(project)).not.toContain("Hidden");
  });

  it("a set detached from an issue is not pulled back into it through its origin", async () => {
    const owner = await fresh("origin-detach");
    const d = await newSet(owner, "Directions linked", true);
    const overview = await doc(owner, "Overview", d);
    const issue = await item(91, "Detach epic");
    await linkSet(issue, d);
    const c = await stage(owner, "Critique detached", await startedFrom({ setId: d, documentId: overview }));
    await doc(owner, "Critique", c);
    await db.workIssueLink.create({ data: { workItemId: issue, setId: c, source: "person", detachedAt: new Date() } });
    // A set started later from the detached one does not bring it (or itself) back under the issue.
    const cDoc = (await db.document.findFirstOrThrow({ where: { setId: c }, select: { id: true } })).id;
    const p = await stage(owner, "Proposal after detach", await startedFrom({ setId: c, documentId: cDoc }));
    await doc(owner, "Proposal", p);
    const { rows } = await listProjects(db, owner, { done: false });
    expect(rows.find((r) => r.id === issue)?.strip.stages.map((st) => st.setId)).toEqual([d]);
    expect(rows.find((r) => r.id === c)?.strip.stages.map((st) => st.setId)).toEqual([c, p]);
  });

  it("an archived issue-less set (every document archived) is not a chain start for others' strips", async () => {
    const owner = await fresh("archived-owner");
    const other = await fresh("archived-other");
    const linked = await newSet(owner, "Linked round", true);
    const a = await doc(owner, "Linked doc", linked);
    const issue = await item(11, "Archived chain epic");
    await linkSet(issue, linked);
    // Someone else's routed sets build on it: one live, one whose documents are all archived.
    const live = await newSet(other, "Live follow-up", true);
    await doc(other, "Live", live, `# Live\n\nFrom [doc](/d/${a}).\n`);
    const archived = await newSet(other, "Archived follow-up", true);
    const old = await doc(other, "Old", archived, `# Old\n\nFrom [doc](/d/${a}).\n`);
    await db.document.update({ where: { id: old }, data: { reviewState: "archived" } });

    // The archived set is never walked: no query reads its documents (their content is what a walk loads).
    const asked: string[] = [];
    const spied = db.$extends({
      query: {
        document: {
          async findMany({ args, query }) {
            const inSets = (args.where?.setId as { in?: string[] } | undefined)?.in;
            if (inSets) asked.push(...inSets);
            return query(args);
          },
        },
      },
    }) as unknown as typeof db;
    const strip = (await listProjects(spied, owner, { done: false })).rows.find((r) => r.id === issue)?.strip;
    expect(strip?.stages.map((st) => st.setId).sort()).toEqual([linked, live].sort());
    expect(asked).toContain(live);
    expect(asked).not.toContain(archived);
  });

  it("a stage's mark comes from all of its set's documents: a reader of 1 of 2 sees the owner's mark", async () => {
    const owner = await fresh("mark-owner");
    const reader = await fresh("mark-reader");
    const epic = await item(12, "Mark epic");
    const setId = await newSet(owner, "Half approved");
    const approved = await doc(owner, "Approved one", setId);
    await approve(approved);
    await doc(owner, "Draft one", setId);
    await linkSet(epic, setId);
    await grantRead(approved, reader);
    const markOf = async (p: string) =>
      (await listProjects(db, p, { done: false })).rows.find((r) => r.id === epic)?.strip.stages[0]?.mark;
    expect(await markOf(owner)).toBe("partial");
    expect(await markOf(reader)).toBe("partial");
  });

  it("a design's board links count as its set's Inputs (files batched)", async () => {
    const owner = await fresh("design-owner");
    const upstream = await newSet(owner, "Upstream");
    const target = await doc(owner, "Target", upstream);
    const designSet = await newSet(owner, "Design set");
    const design = await db.document.create({
      data: { title: "Board", kind: "design", ownerId: owner, setId: designSet },
    });
    const html = `<a href="/d/${target}">target</a>`;
    await db.documentContent.create({ data: { documentId: design.id, hash: "h1", text: html, size: html.length } });
    const version = await db.documentVersion.create({
      data: { documentId: design.id, number: 1, format: "boards-v1", contentHash: "c1", via: "mcp" },
    });
    await db.documentFile.create({
      data: { versionId: version.id, path: "boards/home.html", documentId: design.id, hash: "h1", mime: "text/html" },
    });
    await db.document.update({ where: { id: design.id }, data: { currentVersionId: version.id } });
    expect((await inputsOfSets(db, [designSet, upstream])).get(designSet)).toEqual([upstream]);
  });

  it("a finished project moves to the Done group", async () => {
    const owner = await fresh("done-owner");
    const setId = await newSet(owner, "Only set");
    await approve(await doc(owner, "Finished", setId));
    const open = await listProjects(db, owner, { done: false });
    expect(open.rows).toEqual([]);
    // The Done projects fold's count comes with either list (#721 4d).
    expect(open.doneCount).toBe(1);
    const done = await listProjects(db, owner, { done: true });
    expect(done.doneCount).toBe(1);
    expect(done.rows.map((r) => r.id)).toEqual([setId]);
    expect(done.rows[0].strip.done).toBe(true);
  });

  describe("the issue documents block (Show on issue)", () => {
    const setup = async (n: number) => {
      const owner = (await db.agent.findUniqueOrThrow({ where: { id: writer } })).ownerId ?? "";
      expect(owner).not.toBe("");
      const reader = await fresh(`block-reader-${n}`);
      const setId = await newSet(owner, `Block set ${n}`);
      const d = await doc(owner, `Block doc ${n}`, setId);
      await grantRead(d, reader);
      const workItemId = await item(n, `Block issue ${n}`);
      await linkSet(workItemId, setId);
      return { owner, reader, workItemId };
    };
    const blockOf = async (principal: string) =>
      (await getProject(db, principal, { issue: { provider: "jira", key: key(60) } }))?.block;

    it("is null when no block row exists", async () => {
      const { owner } = await setup(60);
      expect(await blockOf(owner)).toBeNull();
    });

    it("state: pending, body, comment, off; and canShow for the agent's owner but not a reader", async () => {
      const { owner, reader, workItemId } = await setup(61);
      const at = (p: string) => getProject(db, p, { issue: { provider: "jira", key: key(61) } }).then((x) => x?.block);
      await db.issueDocumentsBlock.create({ data: { workItemId, agentId: writer } });
      expect(await at(owner)).toEqual({
        workItemId,
        state: "pending",
        lastWrittenAt: null,
        lastError: null,
        canShow: true,
      });
      expect((await at(reader))?.canShow).toBe(false);

      const when = new Date("2026-11-29T10:00:00Z");
      await db.issueDocumentsBlock.update({ where: { workItemId }, data: { lastWrittenAt: when } });
      expect(await at(owner)).toEqual({
        workItemId,
        state: "body",
        lastWrittenAt: when.toISOString(),
        lastError: null,
        canShow: true,
      });

      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { mode: "comment", lastError: "tracker_permission_denied 403" },
      });
      const comment = await at(owner);
      expect(comment?.state).toBe("comment");
      expect(comment?.lastError).toBe("tracker_permission_denied 403");

      await db.issueDocumentsBlock.update({ where: { workItemId }, data: { blockRemovedAt: new Date() } });
      expect((await at(owner))?.state).toBe("off");
      expect((await at(reader))?.canShow).toBe(false);

      // Show on issue (or any change) asks for a write: pending until something is written after the request.
      // (Due far ahead: a drain in another test file must never claim this row.)
      const asked = new Date("2026-11-29T11:00:00Z");
      const due = new Date("2099-01-01T00:00:00Z");
      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { blockRemovedAt: null, mode: "body", pendingSince: asked, nextAttemptAt: due },
      });
      expect((await at(owner))?.state).toBe("pending");
      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { lastWrittenAt: new Date("2026-11-29T11:02:00Z"), pendingSince: null, nextAttemptAt: null },
      });
      expect((await at(owner))?.state).toBe("body");
      // A change while a drain writes keeps pendingSince newer than the write: still pending.
      await db.issueDocumentsBlock.update({
        where: { workItemId },
        data: { pendingSince: new Date("2026-11-29T11:03:00Z"), nextAttemptAt: due },
      });
      expect((await at(owner))?.state).toBe("pending");
    });

    it("canShow for a writer on one of the issue's documents who does not own the agent", async () => {
      const { reader, workItemId } = await setup(62);
      await db.issueDocumentsBlock.create({ data: { workItemId, agentId: writer, blockRemovedAt: new Date() } });
      await db.resourceGrant.updateMany({ where: { granteePrincipalId: reader }, data: { level: "write" } });
      const p = await getProject(db, reader, { issue: { provider: "jira", key: key(62) } });
      expect(p?.block).toMatchObject({ state: "off", canShow: true });
    });
  });
});
