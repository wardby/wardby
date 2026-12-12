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

  it("a document in no set handed to a router is a stage that reads its own review state", async () => {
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
    const view = await getProject(db, ownerId, { project: projectId });
    expect(view?.project?.strip.stages[0]).toMatchObject({ code: "in_review", href: `/d/${doc.id}` });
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
    const again = await createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", setId: a });
    expect(again).toEqual({ projectId: first.projectId, created: false });

    // One project per issue: a second set on the same issue starts its project without it.
    const other = await createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", setId: b });
    expect(other.projectId).not.toBe(first.projectId);
    expect((await db.project.findUniqueOrThrow({ where: { id: other.projectId } })).workItemId).toBeNull();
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
