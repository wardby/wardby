/**
 * Which stage a set becomes under a router's stage list (step 7a.3), and Start at (7a.4), against real PostgreSQL:
 * the entry whose label is the set's name, else the next entry that is not optional; none for an entry already
 * started or past the end; a project with a start stage begins there.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { addStageForRunSet, createProject } from "./create.js";

describe.skipIf(!process.env.DATABASE_URL)("router stage list (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const s = Math.random().toString(36).slice(2, 10);
  let ownerId: string;
  let listed: string;
  let plain: string;
  let writer: string;
  const STAGES = [
    { label: "Directions", shape: "options", optional: false },
    { label: "Critique", shape: "single", optional: false },
    { label: "Plan", shape: "single", optional: false },
    { label: "Wait for tickets", shape: "children", optional: true },
  ];

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `sl-owner-${s}` } })).id;
    const base = { systemPrompt: "p", model: "m", budgetUsd: 1, ownerId };
    listed = (await db.agent.create({ data: { ...base, name: `sl-router-${s}`, router: true, stages: STAGES } })).id;
    plain = (await db.agent.create({ data: { ...base, name: `sl-plain-${s}`, router: true } })).id;
    writer = (await db.agent.create({ data: { ...base, name: `sl-writer-${s}` } })).id;
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId } });
    await db.planSet.deleteMany({ where: { agentId: writer } });
    await db.documentSet.deleteMany({ where: { ownerId } });
    await db.run.deleteMany({ where: { agentId: { in: [listed, plain, writer] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [listed, plain, writer] } } });
    await db.agent.deleteMany({ where: { id: { in: [listed, plain, writer] } } });
    await db.principal.deleteMany({ where: { id: ownerId } });
    await db.$disconnect();
  });

  const set = async (name: string) => (await db.documentSet.create({ data: { ownerId, name: `${name}` } })).id;
  /** A run working for the project, as the router's own run is. */
  const projectRun = async (projectId: string) =>
    (await db.run.create({ data: { agentId: writer, status: "running", projectId } })).id;
  const stages = (projectId: string) =>
    db.stage.findMany({ where: { projectId }, orderBy: { position: "asc" }, select: { label: true, shape: true } });

  it("a set handed over becomes the entry its name matches, with the entry's label and shape", async () => {
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: listed,
      triggerKind: "document",
      setId: await set("critique"),
    });
    expect(await stages(projectId)).toEqual([{ label: "Critique", shape: "single" }]);
  });

  it("a set whose name matches nothing becomes the next entry that is not optional; none past the end", async () => {
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: listed,
      triggerKind: "document",
      setId: await set(`First ${s}`),
    });
    const runId = await projectRun(projectId);
    expect(await addStageForRunSet(db, { runId, setId: await set(`Second ${s}`) })).not.toBeNull();
    expect(await addStageForRunSet(db, { runId, setId: await set(`Third ${s}`) })).not.toBeNull();
    const loose = await set(`Fourth ${s}`);
    expect(await addStageForRunSet(db, { runId, setId: loose })).toBeNull();
    expect(await stages(projectId)).toEqual([
      { label: "Directions", shape: "options" },
      { label: "Critique", shape: "single" },
      { label: "Plan", shape: "single" },
    ]);
    expect(await db.stage.findUnique({ where: { setId: loose } })).toBeNull();
    // An optional entry is added when the set names it.
    expect(await addStageForRunSet(db, { runId, setId: await set("Wait for tickets") })).not.toBeNull();
    expect((await stages(projectId)).at(-1)).toEqual({ label: "Wait for tickets", shape: "children" });
  });

  it("a set naming an entry already started gets no stage", async () => {
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: listed,
      triggerKind: "document",
      setId: await set("Directions"),
    });
    const again = await set("DIRECTIONS");
    expect(await addStageForRunSet(db, { runId: await projectRun(projectId), setId: again })).toBeNull();
    expect(await stages(projectId)).toEqual([{ label: "Directions", shape: "options" }]);
  });

  it("a plan set matched to an entry takes the entry's shape (the list wins)", async () => {
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: listed,
      triggerKind: "document",
      setId: await set(`Brief ${s}`),
    });
    const planSet = await set("Plan");
    const planner = await projectRun(projectId);
    await db.planSet.create({
      data: {
        setId: planSet,
        agentId: writer,
        repository: "o/r",
        number: Math.floor(Math.random() * 1e9),
        store: "repo",
        createdByRunId: planner,
      },
    });
    // The project's first stage is Directions (first entry); the plan set names Plan.
    expect(await addStageForRunSet(db, { runId: await projectRun(projectId), setId: planSet })).not.toBeNull();
    expect((await stages(projectId)).at(-1)).toEqual({ label: "Plan", shape: "single" });
  });

  it("a project with a start stage stores it, and its first set becomes that entry", async () => {
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: listed,
      triggerKind: "request",
      startStage: "Critique",
    });
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).startStage).toBe("Critique");
    const runId = await projectRun(projectId);
    expect(await addStageForRunSet(db, { runId, setId: await set(`Anything ${s}`) })).not.toBeNull();
    expect(await addStageForRunSet(db, { runId, setId: await set(`Next ${s}`) })).not.toBeNull();
    expect(await stages(projectId)).toEqual([
      { label: "Critique", shape: "single" },
      { label: "Plan", shape: "single" },
    ]);
  });

  it("without a list, a set is a bundle stage named after the set, as before", async () => {
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: plain,
      triggerKind: "document",
      setId: await set(`Loose ${s}`),
    });
    expect(await stages(projectId)).toEqual([{ label: `Loose ${s}`, shape: "bundle" }]);
  });
});
