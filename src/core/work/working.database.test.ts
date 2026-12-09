/** Which agent is working on a set or a ticket (work index spec §2c), against real PostgreSQL. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { setsWorkedOnByRun, workingOnItems, workingOnSets } from "./working.js";

describe.skipIf(!process.env.DATABASE_URL)("working runs (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const writer = `ww-writer-${s}`;
  const router = `ww-router-${s}`;
  const project = `WW${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  let ownerId: string;

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `ww-owner-${s}` } })).id;
    await db.agent.create({
      data: {
        id: writer,
        name: writer,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId,
        documentTools: { access: "write", reviewers: [ownerId] },
      },
    });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
  });

  afterAll(async () => {
    const agents = [writer, router];
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
    for (let i = 0; i < 4; i++) {
      await db.run.deleteMany({ where: { agentId: { in: agents }, childRuns: { none: {} } } });
    }
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.principal.deleteMany({ where: { id: ownerId } });
    await db.$disconnect();
  });

  const run = async (
    agentId: string,
    status: "pending" | "running" | "failed" | "succeeded",
    opts: { parentRunId?: string; finishedAt?: Date; startedAt?: Date } = {},
  ) =>
    (
      await db.run.create({
        data: {
          agentId,
          status,
          trigger: "manual",
          parentRunId: opts.parentRunId ?? null,
          finishedAt: opts.finishedAt ?? null,
          ...(opts.startedAt ? { startedAt: opts.startedAt } : {}),
        },
      })
    ).id;
  const newSet = async () =>
    (await db.documentSet.create({ data: { agentId: writer, ownerId, routerAgentId: router }, select: { id: true } }))
      .id;
  const doc = async (runId: string, setId: string) =>
    (await createDocument(db, cipher, { ownerId, title: "Doc", markdown: "# D\n", agentId: writer, runId, setId })).id;

  it("a writer's running run marks the set; only name, start and status come out", async () => {
    const setId = await newSet();
    const runId = await run(writer, "running");
    await doc(runId, setId);
    const marks = await workingOnSets(db, [setId]);
    const started = (await db.run.findUniqueOrThrow({ where: { id: runId } })).startedAt;
    expect(marks.get(setId)).toEqual({
      agentName: writer,
      startedAt: started,
      status: "working",
      stage: { kind: "revising", agentName: writer, startedAt: started, published: false },
    });
  });

  it("the stage comes from the run tree, not names: router deciding, the agent it started (never a subagent), gone once it published (#721 CG)", async () => {
    // A set with no recorded router: routing used another router; its run is the set's review job's.
    const setId = (await db.documentSet.create({ data: { agentId: writer, ownerId }, select: { id: true } })).id;
    await doc(await run(writer, "succeeded", { finishedAt: new Date() }), setId);
    const routerRun = await run(router, "running");
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${randomUUID()}`, setId, routerAgentId: router, routerRunId: routerRun },
    });
    expect((await workingOnSets(db, [setId])).get(setId)?.stage).toMatchObject({ kind: "deciding", agentName: router });
    // The router started the writer (the next stage); the writer's own subagent is the newest live run.
    const started = await run(writer, "running", { parentRunId: routerRun, startedAt: new Date(Date.now() - 120_000) });
    const startedAt = (await db.run.findUniqueOrThrow({ where: { id: started } })).startedAt;
    await run(router, "running", { parentRunId: started });
    const mark = (await workingOnSets(db, [setId])).get(setId);
    expect(mark?.agentName).toBe(router);
    // The router started the set's own writer, which has written nothing yet: it revises this set, as the Routing log
    // says "Sent back" (routerDecisionOf writesThis, #721 R15 SC1), never "writing the next stage".
    expect(mark?.stage).toEqual({ kind: "revising", agentName: writer, startedAt, published: false });
    // The started agent publishes the next document (in another set): the next document exists.
    const nextSet = await newSet();
    await doc(started, nextSet);
    expect((await workingOnSets(db, [setId])).get(setId)?.stage).toMatchObject({ kind: "next", published: true });
    // Both sets in one call (a project loads its sets together): the started agent is the next set's writer too,
    // and the reviewed set still reads it as the router's next stage, published.
    const both = await workingOnSets(db, [setId, nextSet]);
    expect(both.get(setId)?.stage).toEqual({ kind: "next", agentName: writer, startedAt, published: true });
    expect(both.get(nextSet)?.stage).toMatchObject({ kind: "revising", agentName: writer, startedAt });
  });

  it("the router still running after it started an agent is not deciding: the same fact as the Routing log (#721 R15 2.1)", async () => {
    const setId = await newSet();
    await doc(await run(writer, "succeeded", { finishedAt: new Date() }), setId);
    const routerRun = await run(router, "running");
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${randomUUID()}`, setId, routerAgentId: router, routerRunId: routerRun },
    });
    // The agent it started finished writing the next stage while the router's own run is still ending.
    const started = await run(writer, "succeeded", { parentRunId: routerRun, finishedAt: new Date() });
    await doc(started, await newSet());
    const startedAt = (await db.run.findUniqueOrThrow({ where: { id: started } })).startedAt;
    expect((await workingOnSets(db, [setId])).get(setId)?.stage).toEqual({
      kind: "next",
      agentName: writer,
      startedAt,
      published: true,
    });
  });

  it("stopped_stage_never_router_deciding: a stopped or done set has no working mark; a parked one keeps it", async () => {
    const setId = await newSet();
    await doc(await run(writer, "succeeded", { finishedAt: new Date() }), setId);
    // The router told of the stop (its run starts after the stop) and a writer it started that could not be stopped.
    const routerRun = await run(router, "running");
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${randomUUID()}`, setId, routerAgentId: router, routerRunId: routerRun },
    });
    await run(writer, "running", { parentRunId: routerRun });
    expect((await workingOnSets(db, [setId])).get(setId)?.status).toBe("working");
    for (const workState of ["stopped", "completed"]) {
      await db.documentSet.update({ where: { id: setId }, data: { workState } });
      expect((await workingOnSets(db, [setId])).has(setId)).toBe(false);
    }
    // Parking pauses: a run already going carries on, and the mark says so.
    await db.documentSet.update({ where: { id: setId }, data: { workState: "parked" } });
    expect((await workingOnSets(db, [setId])).get(setId)?.status).toBe("working");
    // Stopped through its issue only (the stopper could not write this set, M4): no mark either.
    await db.documentSet.update({ where: { id: setId }, data: { workState: null } });
    const item = await db.workItem.create({
      data: { provider: "jira", key: `WK-${randomUUID().slice(0, 6)}`, scopeKey: "WK", workState: "stopped" },
    });
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "manual" } });
    expect((await workingOnSets(db, [setId])).has(setId)).toBe(false);
    await db.workIssueLink.deleteMany({ where: { workItemId: item.id } });
    await db.workItem.delete({ where: { id: item.id } });
  });

  it("an agent the router started to revise this set's document reads as revising, not the next stage (#721 CG)", async () => {
    const setId = await newSet();
    const routerRun = await run(router, "running");
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${randomUUID()}`, setId, routerAgentId: router, routerRunId: routerRun },
    });
    const reviser = await run(writer, "running", { parentRunId: routerRun });
    await doc(reviser, setId);
    expect((await workingOnSets(db, [setId])).get(setId)?.stage).toMatchObject({
      kind: "revising",
      agentName: writer,
      published: false,
    });
  });

  it("a router run for the set's review, and a run two levels below it, mark the set", async () => {
    const setId = await newSet();
    const old = await run(writer, "succeeded", { finishedAt: new Date() });
    await doc(old, setId);
    const routerRun = await run(router, "succeeded", { finishedAt: new Date() });
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${randomUUID()}`, setId, routerAgentId: router, routerRunId: routerRun },
    });
    expect((await workingOnSets(db, [setId])).has(setId)).toBe(false);

    const live = await run(router, "running", { parentRunId: routerRun });
    expect((await workingOnSets(db, [setId])).get(setId)?.agentName).toBe(router);
    await db.run.update({ where: { id: live }, data: { status: "succeeded", finishedAt: new Date() } });
    const grandchild = await run(writer, "running", {
      parentRunId: await run(router, "succeeded", { parentRunId: routerRun }),
    });
    expect((await workingOnSets(db, [setId])).get(setId)).toMatchObject({ agentName: writer, status: "working" });
    expect(grandchild).toBeTruthy();
  });

  it("a review job on a document of the set counts", async () => {
    const setId = await newSet();
    const d = await doc(await run(writer, "succeeded", { finishedAt: new Date() }), setId);
    const routerRun = await run(router, "running");
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${randomUUID()}`, documentId: d, routerAgentId: router, routerRunId: routerRun },
    });
    expect((await workingOnSets(db, [setId])).get(setId)?.agentName).toBe(router);
  });

  it("a soft-deleted agent's runs give no mark: neither its live run nor its failure", async () => {
    const ghost = `ww-ghost-${s}`;
    await db.agent.create({ data: { id: ghost, name: ghost, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    try {
      const live = await newSet();
      await doc(await run(ghost, "running"), live);
      const failed = await newSet();
      await doc(await run(ghost, "failed", { finishedAt: new Date(Date.now() + 1000) }), failed);
      const item = await db.workItem.create({ data: { provider: "jira", key: `${project}-90`, scopeKey: project } });
      await db.runAttribution.create({
        data: { runId: await run(ghost, "running"), workItemId: item.id, source: "issue_event" },
      });
      expect((await workingOnSets(db, [live, failed])).size).toBe(2);
      expect((await workingOnItems(db, [item.id])).size).toBe(1);

      await db.agent.update({ where: { id: ghost }, data: { deletedAt: new Date() } });
      expect((await workingOnSets(db, [live, failed])).size).toBe(0);
      expect((await workingOnItems(db, [item.id])).size).toBe(0);
    } finally {
      await db.run.deleteMany({ where: { agentId: ghost } });
      await db.agent.deleteMany({ where: { id: ghost } });
    }
  });

  it("pending is starting", async () => {
    const setId = await newSet();
    await doc(await run(writer, "pending"), setId);
    expect((await workingOnSets(db, [setId])).get(setId)?.status).toBe("starting");
  });

  it("a failed run after the last change shows failed until a new run starts; a failure before the change does not", async () => {
    const setId = await newSet();
    const failed = await run(writer, "failed", { finishedAt: new Date(Date.now() + 1000) });
    await doc(failed, setId);
    expect((await workingOnSets(db, [setId])).get(setId)).toMatchObject({ agentName: writer, status: "failed" });

    const pending = await run(writer, "pending", { parentRunId: failed });
    expect((await workingOnSets(db, [setId])).get(setId)?.status).toBe("starting");
    await db.run.update({ where: { id: pending }, data: { status: "succeeded", finishedAt: new Date() } });

    const other = await newSet();
    const early = await run(writer, "failed", { finishedAt: new Date(Date.now() - 60_000) });
    await doc(early, other);
    expect((await workingOnSets(db, [other])).has(other)).toBe(false);
  });

  it("a set with no runs is absent; an empty list is empty; the newest live run wins", async () => {
    const quiet = await newSet();
    expect((await workingOnSets(db, [quiet])).size).toBe(0);
    expect((await workingOnSets(db, [])).size).toBe(0);
    const setId = await newSet();
    await doc(await run(writer, "running", { startedAt: new Date(Date.now() - 600_000) }), setId);
    await doc(await run(router, "pending"), setId);
    expect((await workingOnSets(db, [setId])).get(setId)?.agentName).toBe(router);
  });

  it("setsWorkedOnByRun finds the sets a run counts toward in workingOnSets: writer, router job, runs below", async () => {
    const written = await newSet();
    const writerRun = await run(writer, "running");
    await doc(writerRun, written);
    const routed = await newSet();
    const viaDoc = await newSet();
    const d = await doc(await run(writer, "succeeded", { finishedAt: new Date() }), viaDoc);
    const routerRun = await run(router, "running");
    await db.reviewJob.createMany({
      data: [
        { reviewEventId: `ev-${randomUUID()}`, setId: routed, routerAgentId: router, routerRunId: routerRun },
        { reviewEventId: `ev-${randomUUID()}`, documentId: d, routerAgentId: router, routerRunId: routerRun },
      ],
    });
    const below = await run(writer, "running", {
      parentRunId: await run(router, "running", { parentRunId: routerRun }),
    });
    expect((await setsWorkedOnByRun(db, writerRun)).sort()).toEqual([written]);
    expect((await setsWorkedOnByRun(db, routerRun)).sort()).toEqual([routed, viaDoc].sort());
    expect((await setsWorkedOnByRun(db, below)).sort()).toEqual([routed, viaDoc].sort());
    // The same sets see those runs as working.
    for (const setId of [written, routed, viaDoc]) expect((await workingOnSets(db, [setId])).has(setId)).toBe(true);
    expect(await setsWorkedOnByRun(db, await run(writer, "running"))).toEqual([]);
    expect(await setsWorkedOnByRun(db, "no-such-run")).toEqual([]);
  });

  it("an item's attributed running run marks it, including a created_ticket attribution", async () => {
    const a = (await db.workItem.create({ data: { provider: "jira", key: `${project}-1`, scopeKey: project } })).id;
    const b = (await db.workItem.create({ data: { provider: "jira", key: `${project}-2`, scopeKey: project } })).id;
    const c = (await db.workItem.create({ data: { provider: "jira", key: `${project}-3`, scopeKey: project } })).id;
    const r1 = await run(writer, "running");
    await db.runAttribution.create({ data: { runId: r1, workItemId: a, source: "issue_event" } });
    const r2 = await run(router, "pending");
    await db.runAttribution.create({ data: { runId: r2, workItemId: b, source: "created_ticket" } });
    const r3 = await run(writer, "succeeded", { finishedAt: new Date() });
    await db.runAttribution.create({ data: { runId: r3, workItemId: c, source: "issue_event" } });
    const marks = await workingOnItems(db, [a, b, c]);
    expect(marks.get(a)).toMatchObject({ agentName: writer, status: "working" });
    expect(marks.get(b)).toMatchObject({ agentName: router, status: "starting" });
    expect(marks.has(c)).toBe(false);
    expect(Object.keys(marks.get(a)!).sort()).toEqual(["agentName", "startedAt", "status"]);
  });
});
