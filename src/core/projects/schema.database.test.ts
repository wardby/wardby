/**
 * Project and stage schema against real PostgreSQL: the stored facts the clean state model reads (a project, its
 * stages, an option's overview, a router's stage list, a pending issue link). States are never stored on a stage; only
 * the facts it is computed from. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";

describe.skipIf(!process.env.DATABASE_URL)("project schema (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const s = randomUUID();
  let ownerId: string;
  let routerId: string;
  let workItemId: string;
  const sets: string[] = [];
  const documents: string[] = [];

  const newSet = async () => {
    const id = (await db.documentSet.create({ data: { ownerId, routerAgentId: routerId } })).id;
    sets.push(id);
    return id;
  };
  const newDocument = async (data: { setId?: string; partOfId?: string } = {}) => {
    const id = (await db.document.create({ data: { title: "t", ownerId, ...data } })).id;
    documents.push(id);
    return id;
  };
  const newProject = (data: Record<string, unknown> = {}) =>
    db.project.create({ data: { ownerId, routerAgentId: routerId, triggerKind: "request", ...data } });

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `proj-owner-${s}` } })).id;
    routerId = `proj-router-${s}`;
    await db.agent.create({
      data: {
        id: routerId,
        name: routerId,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId,
        router: true,
        stages: [
          { label: "Directions", shape: "options" },
          { label: "Critique", shape: "single" },
          { label: "Wait for tickets", shape: "children", optional: true },
        ],
      },
    });
    workItemId = (await db.workItem.create({ data: { provider: "jira", key: `P-${s}`, scopeKey: "P" } })).id;
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId } });
    await db.workIssueLink.deleteMany({ where: { workItemId } });
    await db.document.deleteMany({ where: { id: { in: documents } } });
    await db.documentSet.deleteMany({ where: { id: { in: sets } } });
    await db.workItem.deleteMany({ where: { id: workItemId } });
    await db.agent.deleteMany({ where: { id: routerId } });
    await db.principal.deleteMany({ where: { id: ownerId } });
    await db.$disconnect();
  });

  it("a router keeps its ordered stage list", async () => {
    const agent = await db.agent.findUniqueOrThrow({ where: { id: routerId }, select: { stages: true } });
    expect(agent.stages).toEqual([
      { label: "Directions", shape: "options" },
      { label: "Critique", shape: "single" },
      { label: "Wait for tickets", shape: "children", optional: true },
    ]);
  });

  it("a project starts open, with no issue, parent or ending", async () => {
    const p = await newProject();
    expect(p).toMatchObject({
      state: "open",
      workItemId: null,
      parentProjectId: null,
      parkedUntil: null,
      endKind: null,
      startStage: null,
    });
  });

  it("only the agreed project states, trigger kinds and end kinds are stored", async () => {
    await expect(newProject({ state: "finished" })).rejects.toThrow();
    await expect(newProject({ triggerKind: "brief_edit" })).rejects.toThrow();
    await expect(newProject({ state: "ended", endKind: "rejected" })).rejects.toThrow();
    const ended = await newProject({ state: "ended", endKind: "stopped", endReason: "Out of scope" });
    expect(ended.endKind).toBe("stopped");
  });

  it("one project per issue", async () => {
    await newProject({ workItemId });
    await expect(newProject({ workItemId })).rejects.toThrow();
  });

  it("a child project points to its parent", async () => {
    const parent = await newProject();
    const child = await newProject({ parentProjectId: parent.id });
    const read = await db.project.findUniqueOrThrow({ where: { id: parent.id }, select: { children: true } });
    expect(read.children.map((c) => c.id)).toEqual([child.id]);
  });

  it("a stage stores its shape and pointers, never its state", async () => {
    const p = await newProject();
    const setId = await newSet();
    const overview = await newDocument({ setId });
    const option = await newDocument({ setId, partOfId: overview });
    const stage = await db.stage.create({
      data: {
        projectId: p.id,
        position: 0,
        label: "Directions",
        shape: "options",
        setId,
        currentDocumentId: overview,
        chosenDocumentId: option,
      },
    });
    expect(stage).toMatchObject({ shape: "options", outcome: null, nextStageId: null });
    expect(Object.keys(stage)).not.toContain("state");
    const next = await db.stage.create({ data: { projectId: p.id, position: 1, label: "Critique" } });
    expect(next.shape).toBe("single");
    const moved = await db.stage.update({
      where: { id: stage.id },
      data: { outcome: "moved_on", nextStageId: next.id },
    });
    expect(moved.nextStageId).toBe(next.id);
  });

  it("only the agreed shapes and outcomes are stored", async () => {
    const p = await newProject();
    await expect(
      db.stage.create({ data: { projectId: p.id, position: 0, label: "x", shape: "pair" } }),
    ).rejects.toThrow();
    await expect(
      db.stage.create({ data: { projectId: p.id, position: 0, label: "x", outcome: "rejected" } }),
    ).rejects.toThrow();
  });

  it("a set belongs to at most one stage, and positions are unique in a project", async () => {
    const p = await newProject();
    const setId = await newSet();
    await db.stage.create({ data: { projectId: p.id, position: 0, label: "A", setId } });
    await expect(db.stage.create({ data: { projectId: p.id, position: 1, label: "B", setId } })).rejects.toThrow();
    await expect(db.stage.create({ data: { projectId: p.id, position: 0, label: "C" } })).rejects.toThrow();
  });

  it("deleting a project deletes its stages but not their sets", async () => {
    const p = await newProject();
    const setId = await newSet();
    await db.stage.create({ data: { projectId: p.id, position: 0, label: "A", setId } });
    await db.project.delete({ where: { id: p.id } });
    expect(await db.stage.count({ where: { projectId: p.id } })).toBe(0);
    expect(await db.documentSet.count({ where: { id: setId } })).toBe(1);
  });

  it("an option points to its overview", async () => {
    const overview = await newDocument();
    const option = await newDocument({ partOfId: overview });
    const read = await db.document.findUniqueOrThrow({ where: { id: overview }, select: { parts: true } });
    expect(read.parts.map((d) => d.id)).toEqual([option]);
  });

  it("an issue link is not pending unless marked", async () => {
    const setId = await newSet();
    const link = await db.workIssueLink.create({ data: { workItemId, setId, source: "person" } });
    expect(link.pending).toBe(false);
    const marked = await db.workIssueLink.update({ where: { id: link.id }, data: { pending: true } });
    expect(marked.pending).toBe(true);
  });
});
