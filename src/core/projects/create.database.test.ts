/**
 * createProject and the stages a project's runs add (spec section 6), against real PostgreSQL: a router's own run
 * makes its project before it starts; a set a run inside the project makes is its next stage, and the stage before it
 * records the move; nothing else makes a project. The router hook and request_work are covered in their own tests.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPrismaClient } from "../db.js";
import { dispatchRun } from "../dispatch.js";
import { ensureNamedSet } from "../documents/sets.js";
import { createDocument } from "../documents/service.js";
import { submitForReview } from "../documents/review.js";
import { getProject } from "../work/projects.js";
import { loadSetStages } from "../states/load.js";
import { issueOfSet } from "../work/issue-links.js";
import { routedIssue } from "../review-routing/jobs.js";
import type { Executor } from "../../providers/executor/types.js";
import { addStageForRunSet, createProject, projectForRun } from "./create.js";

describe.skipIf(!process.env.DATABASE_URL)("createProject (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const s = Math.random().toString(36).slice(2, 10);
  let ownerId: string;
  let router: string;
  let writer: string;
  const executor: Executor = { start: vi.fn(async () => {}), async stop() {} };

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `cp-owner-${s}` } })).id;
    const base = { systemPrompt: "p", model: "m", budgetUsd: 1, ownerId };
    router = (await db.agent.create({ data: { ...base, name: `cp-router-${s}`, router: true } })).id;
    writer = (await db.agent.create({ data: { ...base, name: `cp-writer-${s}` } })).id;
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { ownerId } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer] } } });
    await db.workItem.deleteMany({ where: { key: { startsWith: `CP-${s}` } } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer] } } });
    await db.principal.deleteMany({ where: { id: ownerId } });
    await db.$disconnect();
  });

  const run = async (agentId: string, parentRunId: string | null = null) =>
    (await db.run.create({ data: { agentId, status: "running", parentRunId } })).id;

  it("a router's own run makes its project before it starts; a plain agent's run makes none", async () => {
    const started = await dispatchRun({
      db,
      executor,
      agentId: router,
      taskOverride: "weekly sweep",
      newProject: true,
    });
    const routerRun = await db.run.findUniqueOrThrow({ where: { id: started!.run.id } });
    expect(routerRun.projectId).not.toBeNull();
    const project = await db.project.findUniqueOrThrow({ where: { id: routerRun.projectId! } });
    expect(project).toMatchObject({ ownerId, routerAgentId: router, triggerKind: "brief", state: "open" });

    const plain = await dispatchRun({ db, executor, agentId: writer, taskOverride: "write", newProject: true });
    expect((await db.run.findUniqueOrThrow({ where: { id: plain!.run.id } })).projectId).toBeNull();
    // A router run that is no hand-off (a reply to comments, a continuation, a notice) makes none either.
    const reply = await dispatchRun({ db, executor, agentId: router, taskOverride: "answer the thread" });
    expect((await db.run.findUniqueOrThrow({ where: { id: reply!.run.id } })).projectId).toBeNull();
    // A project with no stage yet is not listed.
    expect(await getProject(db, ownerId, { project: routerRun.projectId! })).toBeNull();
  });

  it("a router that makes no project (routerProject none) runs on its own: its own run makes none", async () => {
    await db.agent.update({ where: { id: router }, data: { routerProject: "none" } });
    try {
      const started = await dispatchRun({ db, executor, agentId: router, taskOverride: "sweep", newProject: true });
      expect(started!.run.status).not.toBe("refused");
      expect((await db.run.findUniqueOrThrow({ where: { id: started!.run.id } })).projectId).toBeNull();
    } finally {
      await db.agent.update({ where: { id: router }, data: { routerProject: "per_request" } });
    }
  });

  it("the stage the router acted on records the move, not just the last one", async () => {
    const a = (await db.documentSet.create({ data: { ownerId, name: `Acted A ${s}` } })).id;
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: router,
      triggerKind: "document",
      setId: a,
    });
    const lone = await run(writer);
    await db.run.update({ where: { id: lone }, data: { projectId } });
    const b = await ensureNamedSet(db, { agentId: writer, ownerId, runId: lone, name: `Acted B ${s}` });
    // A router run acting on A (its job's set) starts a writer that makes C: A moves on to C; B stays as it was.
    const routerRun = await run(router);
    await db.run.update({ where: { id: routerRun }, data: { projectId } });
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${s}-acted`, setId: a, routerAgentId: router, routerRunId: routerRun },
    });
    const c = await ensureNamedSet(db, {
      agentId: writer,
      ownerId,
      runId: await run(writer, routerRun),
      name: `Acted C ${s}`,
    });
    const byId = new Map((await db.stage.findMany({ where: { projectId } })).map((x) => [x.setId, x]));
    expect(byId.get(a)?.nextStageId).toBe(byId.get(b)?.id);
    expect(byId.get(b)?.nextStageId).toBeNull();
    expect(byId.get(c)?.position).toBe(2);
    await db.reviewJob.deleteMany({ where: { reviewEventId: `ev-${s}-acted` } });
  });

  it("a document in no set handed to a router is put in a set of its own first, and that set is the stage", async () => {
    const doc = await createDocument(
      db,
      { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x },
      {
        ownerId,
        title: `Lone doc ${s}`,
        markdown: "# Lone\n",
      },
    );
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: router,
      triggerKind: "document",
      documentId: doc.id,
    });
    const reviewer = (await db.principal.create({ data: { subject: `cp-rev-${s}` } })).id;
    await submitForReview(
      db,
      { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x },
      {
        documentId: doc.id,
        viewer: { kind: "principal", principalId: ownerId },
        reviewers: [reviewer],
      },
    );
    // The document is in a new set named after it, with the router; the stage points at that set, single, with the
    // document as its current one. No stage is ever stored with a document and no set.
    const { setId } = await db.document.findUniqueOrThrow({ where: { id: doc.id }, select: { setId: true } });
    expect(setId).not.toBeNull();
    expect(await db.documentSet.findUniqueOrThrow({ where: { id: setId! } })).toMatchObject({
      name: `Lone doc ${s}`,
      ownerId,
      routerAgentId: router,
    });
    expect(await db.stage.findFirstOrThrow({ where: { projectId } })).toMatchObject({
      setId,
      shape: "single",
      currentDocumentId: doc.id,
    });
    // A second hand-off of the same document finds the same project.
    expect(
      (await createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", documentId: doc.id }))
        .projectId,
    ).toBe(projectId);
    const view = await getProject(db, ownerId, { project: projectId });
    expect(view?.project?.strip.stages[0]).toMatchObject({ code: "in_review", setId });
    expect(view?.project?.strip.stages[0].href).toMatch(new RegExp(`#stage-${setId}$`));
    await db.document.deleteMany({ where: { id: doc.id } });
    await db.principal.deleteMany({ where: { id: reviewer } });
  });

  it("sets the project's runs make become its stages, in order; the stage before records the move", async () => {
    const { projectId } = await createProject(db, { ownerId, routerAgentId: router, triggerKind: "request" });
    const routerRun = await run(router);
    await db.run.update({ where: { id: routerRun }, data: { projectId } });
    const writerRun = await run(writer, routerRun);
    expect(await projectForRun(db, writerRun)).toBe(projectId);

    const first = await ensureNamedSet(db, { agentId: writer, ownerId, runId: writerRun, name: `Directions ${s}` });
    const second = await ensureNamedSet(db, { agentId: writer, ownerId, runId: writerRun, name: `Critique ${s}` });
    // The same set again adds nothing.
    await ensureNamedSet(db, { agentId: writer, ownerId, runId: writerRun, name: `Critique ${s}` });
    const stages = await db.stage.findMany({ where: { projectId }, orderBy: { position: "asc" } });
    expect(stages.map((x) => [x.position, x.label, x.setId, x.shape])).toEqual([
      [0, `Directions ${s}`, first, "bundle"],
      [1, `Critique ${s}`, second, "bundle"],
    ]);
    expect(stages[0]).toMatchObject({ nextStageId: stages[1].id, outcome: "moved_on" });
    expect(stages[1]).toMatchObject({ nextStageId: null, outcome: null });
  });

  it("a set made by a run outside any project, or by a person, is no stage", async () => {
    const loneRun = await run(writer);
    const setId = await ensureNamedSet(db, { agentId: writer, ownerId, runId: loneRun, name: `Loose ${s}` });
    expect(await db.stage.count({ where: { setId } })).toBe(0);
    expect(await addStageForRunSet(db, { runId: loneRun, setId })).toBeNull();
  });

  it("a set already in a project keeps it; a hand-off takes the set's issue unless another project holds it", async () => {
    const item = async (key: string) =>
      (await db.workItem.create({ data: { provider: "jira", key, scopeKey: "jira", title: key } })).id;
    const issue = await item(`CP-${s}-1`);
    const set = async (name: string) => (await db.documentSet.create({ data: { ownerId, name } })).id;
    const a = await set(`A ${s}`);
    const b = await set(`B ${s}`);
    await db.workIssueLink.create({ data: { workItemId: issue, setId: a, source: "person" } });
    await db.workIssueLink.create({ data: { workItemId: issue, setId: b, source: "person" } });

    const first = await createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", setId: a });
    expect(first.created).toBe(true);
    expect(await db.project.findUniqueOrThrow({ where: { id: first.projectId } })).toMatchObject({
      workItemId: issue,
    });
    // The issue moved up: the set's own link is gone.
    expect(await db.workIssueLink.findFirstOrThrow({ where: { setId: a } })).toMatchObject({ pending: false });
    expect((await db.workIssueLink.findFirstOrThrow({ where: { setId: a } })).detachedAt).not.toBeNull();
    const again = await createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", setId: a });
    expect(again).toEqual({ projectId: first.projectId, created: false });

    // One project per issue: a second set on the same issue starts its project without it.
    const other = await createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", setId: b });
    expect(other.projectId).not.toBe(first.projectId);
    expect((await db.project.findUniqueOrThrow({ where: { id: other.projectId } })).workItemId).toBeNull();
    // The set keeps its link as it was: the issue is another project's.
    expect(await db.workIssueLink.findFirstOrThrow({ where: { setId: b } })).toMatchObject({
      detachedAt: null,
      pending: false,
    });
  });

  describe("a set joining a project settles its issue (spec section 9)", () => {
    const item = async (key: string) =>
      (await db.workItem.create({ data: { provider: "jira", key, scopeKey: "jira", title: key } })).id;
    let n = 0;
    /** A project (with the given issue) whose router run is `runId`, and a set with the given link. */
    const joining = async (projectIssue: string | null, setIssue: string | null) => {
      n++;
      const projectId = (
        await db.project.create({
          data: { ownerId, routerAgentId: router, triggerKind: "request", workItemId: projectIssue },
        })
      ).id;
      const runId = await run(router);
      await db.run.update({ where: { id: runId }, data: { projectId } });
      const setId = (await db.documentSet.create({ data: { ownerId, name: `Join ${n} ${s}` } })).id;
      if (setIssue) await db.workIssueLink.create({ data: { workItemId: setIssue, setId, source: "run" } });
      return { projectId, runId, setId };
    };
    const linkOf = (setId: string) => db.workIssueLink.findFirst({ where: { setId } });
    const issueOf = async (projectId: string) =>
      (await db.project.findUniqueOrThrow({ where: { id: projectId } })).workItemId;

    it("the same issue: the set's link is detached and the project keeps it", async () => {
      const x = await item(`CP-${s}-same`);
      const j = await joining(x, x);
      expect(await addStageForRunSet(db, j)).not.toBeNull();
      expect((await linkOf(j.setId))?.detachedAt).not.toBeNull();
      expect(await issueOf(j.projectId)).toBe(x);
    });

    it("a set with no issue joins as it is", async () => {
      const x = await item(`CP-${s}-none`);
      const j = await joining(x, null);
      await addStageForRunSet(db, j);
      expect(await linkOf(j.setId)).toBeNull();
      expect(await issueOf(j.projectId)).toBe(x);
    });

    it("the project has no issue: the set's moves up and its link is detached", async () => {
      const y = await item(`CP-${s}-up`);
      const j = await joining(null, y);
      await addStageForRunSet(db, j);
      expect(await issueOf(j.projectId)).toBe(y);
      expect((await linkOf(j.setId))?.detachedAt).not.toBeNull();
      // The set reads the project's issue now that its own link is gone.
      expect(await issueOfSet(db, j.setId)).toBe(y);
    });

    it("the project has no issue and another project holds the set's: the link stays as it is", async () => {
      const y = await item(`CP-${s}-held`);
      await joining(y, null);
      const j = await joining(null, y);
      await addStageForRunSet(db, j);
      expect(await issueOf(j.projectId)).toBeNull();
      expect(await linkOf(j.setId)).toMatchObject({ detachedAt: null, pending: false });
    });

    it("the issues differ: the join happens, the link is pending and the stage shows issue to confirm", async () => {
      const x = await item(`CP-${s}-px`);
      const y = await item(`CP-${s}-py`);
      const j = await joining(x, y);
      const stageId = await addStageForRunSet(db, j);
      expect(stageId).not.toBeNull();
      expect(await linkOf(j.setId)).toMatchObject({ workItemId: y, detachedAt: null, pending: true });
      expect(await issueOf(j.projectId)).toBe(x);
      const loaded = (await loadSetStages(db, [j.setId])).get(j.setId);
      expect(loaded?.facts.markers.issueToConfirm).toEqual({ set: `CP-${s}-py`, project: `CP-${s}-px` });
      // Until the owner confirms, the project's issue is the set's everywhere it is read.
      expect(await issueOfSet(db, j.setId)).toBe(x);
      expect(await routedIssue(db, { setId: j.setId, documentId: null })).toBe(x);
    });
  });

  it("an archived document in no set is never made a stage's current document", async () => {
    const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
    const doc = await createDocument(db, cipher, { ownerId, title: `Archived ${s}`, markdown: "# A\n" });
    await db.document.update({ where: { id: doc.id }, data: { reviewState: "archived" } });
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: router,
      triggerKind: "document",
      documentId: doc.id,
    });
    expect(await db.stage.count({ where: { projectId } })).toBe(0);
    await db.document.deleteMany({ where: { id: doc.id } });
  });

  it("concurrent hand-offs of one set agree on one project", async () => {
    const setId = (await db.documentSet.create({ data: { ownerId, name: `Race ${s}` } })).id;
    const both = await Promise.all(
      [1, 2].map(() => createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", setId })),
    );
    expect(both[0].projectId).toBe(both[1].projectId);
    expect(both.filter((x) => x.created)).toHaveLength(1);
  });
});
