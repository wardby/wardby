/**
 * A stage of a project starts once (#804), against real PostgreSQL: parallel router runs of one project that both
 * start the same stage list entry, at delegation (claimStageForDelegation) or when their sub-agents make the stage's
 * set (ensureNamedSet, doc_create), end with one stage, one set and one refusal (stage_exists) naming who holds it.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { ensureNamedSet } from "../documents/sets.js";
import { handleDocumentTool } from "../document-tools.js";
import { createProject } from "./create.js";
import { claimStageForDelegation, StageExistsError } from "./stage-claim.js";

describe.skipIf(!process.env.DATABASE_URL)("stage claims (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const s = Math.random().toString(36).slice(2, 10);
  let ownerId: string;
  let router: string;
  let writer: string;
  let loopRouter: string;
  const STAGES = [
    { label: "Kickoff", shape: "single", optional: false },
    { label: "Brief", shape: "single", optional: false },
    { label: "Explore", shape: "options", optional: false },
  ];
  const DOC_TOOLS = {
    access: "write",
    reviewers: ["x"],
    finalApproverId: null,
    maxNewPerRun: 5,
    plans: [],
    readOnly: false,
  };

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `sc-owner-${s}` } })).id;
    const base = { systemPrompt: "p", model: "m", budgetUsd: 1, ownerId };
    router = (await db.agent.create({ data: { ...base, name: `sc-router-${s}`, router: true, stages: STAGES } })).id;
    writer = (await db.agent.create({ data: { ...base, name: `sc-writer-${s}`, documentTools: DOC_TOOLS } })).id;
    // A feature loop router (#793): its sets are named per feature, matched to the list by suffix.
    const loop = [
      { label: "Kickoff", shape: "single", optional: false },
      { label: "Brief", shape: "single", optional: false, match: "*-brief" },
    ];
    loopRouter = (await db.agent.create({ data: { ...base, name: `sc-loop-${s}`, router: true, stages: loop } })).id;
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId } });
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { ownerId } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer, loopRouter] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer, loopRouter] } } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, loopRouter] } } });
    await db.principal.deleteMany({ where: { id: ownerId } });
    await db.$disconnect();
  });

  /** A project at its Kickoff stage, as a router run's project is. */
  const project = async () => {
    const kickoff = (await db.documentSet.create({ data: { ownerId, name: "Kickoff" } })).id;
    return (await createProject(db, { ownerId, routerAgentId: router, triggerKind: "document", setId: kickoff }))
      .projectId;
  };
  /** A router run working for the project, and the writer sub-agent run it delegated to. */
  const routerRun = async (projectId: string) =>
    (await db.run.create({ data: { agentId: router, status: "running", projectId } })).id;
  const writerRun = async (parentRunId: string) =>
    (await db.run.create({ data: { agentId: writer, status: "running", parentRunId } })).id;
  const makeSet = (runId: string, name = "Brief") => ensureNamedSet(db, { agentId: writer, ownerId, runId, name });
  const stages = (projectId: string) =>
    db.stage.findMany({ where: { projectId }, orderBy: { position: "asc" }, select: { label: true, setId: true } });
  /** Every set these writer runs made. */
  const writerSets = (writerRuns: string[]) =>
    db.documentSet.findMany({ where: { createdByRunId: { in: writerRuns } }, select: { id: true } });

  it("two sub-agents of parallel router runs making the same stage's set at once: one stage, one set, one refusal", async () => {
    const projectId = await project();
    const routers = [await routerRun(projectId), await routerRun(projectId)];
    const writers = [await writerRun(routers[0]), await writerRun(routers[1])];
    const results = await Promise.allSettled(writers.map((w) => makeSet(w)));
    const made = results.filter((r) => r.status === "fulfilled");
    const refused = results.filter((r) => r.status === "rejected");
    expect(made).toHaveLength(1);
    expect(refused).toHaveLength(1);
    const err = refused[0].reason;
    expect(err).toBeInstanceOf(StageExistsError);
    expect((err as StageExistsError).holder.stage).toBe("Brief");
    // The winner's set is the Brief stage; no second set was made to fall off the project.
    const winner = made[0].value;
    expect(await stages(projectId)).toEqual([
      { label: "Kickoff", setId: expect.any(String) },
      { label: "Brief", setId: winner },
    ]);
    expect(await writerSets(writers)).toEqual([{ id: winner }]);
  });

  it("many at once: exactly one Brief stage", async () => {
    const projectId = await project();
    const writers: string[] = [];
    const routers: string[] = [];
    for (let i = 0; i < 6; i++) {
      routers.push(await routerRun(projectId));
      writers.push(await writerRun(routers[i]));
    }
    const results = await Promise.allSettled(writers.map((w) => makeSet(w)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((x) => x.status === "rejected")) {
      expect(r.reason).toBeInstanceOf(StageExistsError);
    }
    expect((await stages(projectId)).map((st) => st.label)).toEqual(["Kickoff", "Brief"]);
    expect(await writerSets(writers)).toHaveLength(1);
  });

  it("a set named after a stage already started is refused with its set and the run that made it", async () => {
    const projectId = await project();
    const first = await writerRun(await routerRun(projectId));
    const setId = await makeSet(first, "brief");
    const later = await writerRun(await routerRun(projectId));
    const err = await makeSet(later).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StageExistsError);
    expect((err as StageExistsError).holder).toEqual({ stage: "Brief", setId, setName: "brief", runId: first });
    // The same run naming its set again gets its set back, as before.
    expect(await makeSet(first, "brief")).toBe(setId);
  });

  it("parallel router delegations of one stage: the first claims it, the other is refused before any sub-agent", async () => {
    const projectId = await project();
    const routers = [await routerRun(projectId), await routerRun(projectId)];
    const results = await Promise.all(
      routers.map((runId) => claimStageForDelegation(db, { runId, agentId: router, projectId, stage: "brief" })),
    );
    const refusals = results.filter((r): r is string => r !== null);
    expect(refusals).toHaveLength(1);
    const holder = routers[results.indexOf(null)];
    expect(JSON.parse(refusals[0])).toMatchObject({ error: "stage_exists", stage: "Brief", runId: holder });
    // The holder's sub-agent makes the set; the other router's sub-agent (if it ran anyway) is refused.
    const other = routers.find((r) => r !== holder)!;
    const setId = await makeSet(await writerRun(holder));
    await expect(makeSet(await writerRun(other))).rejects.toBeInstanceOf(StageExistsError);
    // Once the stage exists, a delegation is refused with its set.
    const late = await routerRun(projectId);
    expect(
      JSON.parse((await claimStageForDelegation(db, { runId: late, agentId: router, projectId, stage: "Brief" }))!),
    ).toMatchObject({
      error: "stage_exists",
      stage: "Brief",
      setId,
      setName: "Brief",
    });
  });

  it("the holder may delegate the stage again; a claim whose run ended passes to the next run", async () => {
    const projectId = await project();
    const first = await routerRun(projectId);
    expect(
      await claimStageForDelegation(db, { runId: first, agentId: router, projectId, stage: "Explore" }),
    ).toBeNull();
    expect(
      await claimStageForDelegation(db, { runId: first, agentId: router, projectId, stage: "Explore" }),
    ).toBeNull();
    const second = await routerRun(projectId);
    expect(
      await claimStageForDelegation(db, { runId: second, agentId: router, projectId, stage: "Explore" }),
    ).toContain("stage_exists");
    // The first router run ended without making the stage (its sub-agent failed): the stage is free again.
    await db.run.update({ where: { id: first }, data: { status: "failed" } });
    expect(
      await claimStageForDelegation(db, { runId: second, agentId: router, projectId, stage: "Explore" }),
    ).toBeNull();
    expect(await db.stageClaim.findMany({ where: { projectId }, select: { labelKey: true, runId: true } })).toEqual([
      { labelKey: "explore", runId: second },
    ]);
  });

  it("a set whose name fits an entry's match claims that entry; the stage keeps the entry's label (#793)", async () => {
    const kickoff = (await db.documentSet.create({ data: { ownerId, name: "Kickoff" } })).id;
    const { projectId } = await createProject(db, {
      ownerId,
      routerAgentId: loopRouter,
      triggerKind: "document",
      setId: kickoff,
    });
    const run = async () =>
      writerRun((await db.run.create({ data: { agentId: loopRouter, status: "running", projectId } })).id);
    const first = await run();
    const setId = await makeSet(first, "expense-hub-brief");
    expect((await stages(projectId)).map((st) => st.label)).toEqual(["Kickoff", "Brief"]);
    const err = await makeSet(await run(), "other-feature-BRIEF").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StageExistsError);
    expect((err as StageExistsError).holder).toMatchObject({ stage: "Brief", setId, runId: first });
    // A set named after the label alone matches nothing: it is not this entry's set name.
    expect(await makeSet(await run(), "Brief")).toEqual(expect.any(String));
    // Delegation still names the stage by its label.
    const routerRunId = (await db.run.create({ data: { agentId: loopRouter, status: "running", projectId } })).id;
    expect(
      await claimStageForDelegation(db, { runId: routerRunId, agentId: loopRouter, projectId, stage: "brief" }),
    ).toContain("stage_exists");
  });

  it("an agent whose router is off names no stage, even with its list kept (#799)", async () => {
    const projectId = await project();
    const runId = await routerRun(projectId);
    await db.agent.update({ where: { id: router }, data: { router: false } });
    try {
      expect(
        JSON.parse((await claimStageForDelegation(db, { runId, agentId: router, projectId, stage: "Brief" }))!),
      ).toMatchObject({ error: "project_stage_unknown" });
    } finally {
      await db.agent.update({ where: { id: router }, data: { router: true } });
    }
  });

  it("refuses a stage not on the list; a run working for no project claims nothing", async () => {
    const projectId = await project();
    const runId = await routerRun(projectId);
    expect(
      JSON.parse((await claimStageForDelegation(db, { runId, agentId: router, projectId, stage: "Deploy" }))!),
    ).toMatchObject({
      error: "project_stage_unknown",
    });
    expect(await claimStageForDelegation(db, { runId, agentId: router, projectId: null, stage: "Brief" })).toBeNull();
    // An agent with no stage list of its own was never offered stage.
    expect(
      JSON.parse((await claimStageForDelegation(db, { runId, agentId: writer, projectId, stage: "Brief" }))!),
    ).toMatchObject({ error: "project_stage_unknown" });
    // A set whose name is no entry, and a run in no project, make their sets as before.
    expect(await makeSet(await writerRun(runId), `Notes ${s}`)).toEqual(expect.any(String));
    const loose = (await db.run.create({ data: { agentId: writer, status: "running" } })).id;
    expect(await makeSet(loose)).toEqual(expect.any(String));
  });

  it("doc_create with a set named after a started stage returns stage_exists and makes no document", async () => {
    const projectId = await project();
    const first = await writerRun(await routerRun(projectId));
    const call = async (runId: string, args: unknown) =>
      JSON.parse(
        await handleDocumentTool("doc_create", JSON.stringify(args), {
          db,
          cipher: { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x },
          agentId: writer,
          runId,
        }),
      );
    const made = await call(first, { title: "The brief", markdown: "# Brief", set: "Brief" });
    expect(made.set).toMatchObject({ name: "Brief" });
    const second = await writerRun(await routerRun(projectId));
    const before = await db.document.count({ where: { ownerId } });
    expect(await call(second, { title: "Another brief", markdown: "# Brief", set: "Brief" })).toMatchObject({
      error: "stage_exists",
      stage: "Brief",
      setId: made.setId,
      runId: first,
    });
    expect(await db.document.count({ where: { ownerId } })).toBe(before);
  });
});
