/**
 * The lists stay true between stages and after a stop (#721 R6-2): Work (Waiting for me, Active, Done), Projects and
 * list_work read one state. A set whose last verdict waits out its settle window, or whose router run is being
 * started, is in progress (its router decides what starts next), never Finished. A brief whose router started an
 * agent that has written nothing yet is in progress too. Stopped or finished work's router line goes quiet at once,
 * not once its cancelled run ends. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { getReviewView } from "../documents/review.js";
import { listWork, type WorkList } from "./rows.js";
import { listProjects } from "./projects.js";
import { completionBlockers } from "./work-state.js";
import { routerDecidingNowText, routerStartsSoonText } from "./state.js";

describe.skipIf(!process.env.DATABASE_URL)("list state between stages (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const owner = `ls-owner-${s}`;
  const riley = `ls-riley-${s}`;
  const router = `ls-router-${s}`;
  const writer = `ls-writer-${s}`;
  const critic = `ls-critic-${s}`;

  beforeAll(async () => {
    for (const id of [owner, riley]) await db.principal.create({ data: { id, subject: id } });
    for (const id of [router, writer, critic])
      await db.agent.create({
        data: {
          id,
          name: id,
          systemPrompt: "p",
          model: "m",
          budgetUsd: 1,
          ownerId: owner,
          router: id === router,
          ...(id === router ? { loopStages: ["Brief", "Directions", "Critique", "Proposal"] } : {}),
        },
      });
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer, critic] } } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, critic] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, riley] } } });
    await db.$disconnect();
  });

  const list = async (tab: "waiting" | "active" | "approved", who = owner) =>
    (await listWork(db, who, { tab, cipher })) as WorkList;
  const stage = async (name: string, stageLabel: string, state: string) => {
    const setId = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name, routerAgentId: router, stage: stageLabel },
        select: { id: true },
      })
    ).id;
    const docId = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: `${stageLabel} ${s}`,
        markdown: "# x\n",
        agentId: writer,
        setId,
      })
    ).id;
    await db.document.update({ where: { id: docId }, data: { reviewState: state } });
    return { setId, docId };
  };
  const job = async (docId: string, setId: string, outcome: string, routerRunId: string | null = null) => {
    const event = await db.documentReviewEvent.create({
      data: { documentId: docId, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
    });
    return db.reviewJob.create({
      data: {
        reviewEventId: event.id,
        setId,
        routerAgentId: router,
        routerRunId,
        outcome,
        ...(outcome === "settling" ? { settleUntil: new Date(Date.now() + 60_000) } : {}),
      },
    });
  };

  it("the minute between the last verdict and the router's start: in progress everywhere, never Finished", async () => {
    const { setId, docId } = await stage(`gap-${s}`, "Critique", "approved");
    await job(docId, setId, "settling");

    const active = await list("active");
    const row = active.rows.find((r) => r.id === setId);
    expect(row).toBeDefined();
    // The settle minute reads as on every other surface (one source): the next step starts
    // in about a minute. No Mark done in the gap.
    expect(row!.decision).toBe(routerStartsSoonText());
    expect(row!.canComplete).toBe(false);
    expect((await list("approved")).rows.some((r) => r.id === setId)).toBe(false);
    // Your projects in progress: the feature is moving, its router deciding.
    const moving = (await list("waiting")).summary!.moving.find((m) => m.id === setId);
    expect(moving?.nextStage).toMatchObject({ agentName: router, kind: "deciding" });
    // Projects: open, never under Finished projects, and no Mark project done for "finished" work.
    expect((await listProjects(db, owner, { done: false })).rows.map((p) => p.id)).toContain(setId);
    expect((await listProjects(db, owner, { done: true })).rows.map((p) => p.id)).not.toContain(setId);
    expect(await completionBlockers(db, [setId])).toBeGreaterThan(0);

    // The router run is being started (outcome "starting"): still in progress.
    await db.reviewJob.updateMany({ where: { setId }, data: { outcome: "starting", settleUntil: null } });
    expect((await list("active")).rows.some((r) => r.id === setId)).toBe(true);

    // Its run ended having started nothing: now it is done.
    const run = await db.run.create({ data: { agentId: router, status: "succeeded", finishedAt: new Date() } });
    await db.reviewJob.updateMany({ where: { setId }, data: { outcome: "started", routerRunId: run.id } });
    expect((await list("active")).rows.some((r) => r.id === setId)).toBe(false);
    expect((await list("approved")).rows.some((r) => r.id === setId)).toBe(true);
    expect((await listProjects(db, owner, { done: true })).rows.map((p) => p.id)).toContain(setId);
  });

  it("parked work in its settle window is not in progress: nothing starts from it", async () => {
    const { setId, docId } = await stage(`gap-parked-${s}`, "Critique", "approved");
    await job(docId, setId, "settling");
    await db.documentSet.update({ where: { id: setId }, data: { workState: "parked", workStateReason: "r" } });
    const row = (await list("active")).rows.find((r) => r.id === setId);
    expect(row?.working ?? null).toBeNull();
    expect(row?.decision).toBeUndefined();
  });

  it("a brief whose router started an agent that has written nothing yet is on Active, as on Your projects", async () => {
    const briefId = (
      await createDocument(db, cipher, { ownerId: owner, title: `Brief: wrap ${s}`, markdown: "# Brief\n" })
    ).id;
    await db.document.update({ where: { id: briefId }, data: { routerAgentId: router, reviewState: "finished" } });
    const event = await db.documentReviewEvent.create({
      data: { documentId: briefId, kind: "finished", fromState: "draft", toState: "finished", versionNumber: 1 },
    });
    const run = await db.run.create({ data: { agentId: router, status: "succeeded", finishedAt: new Date() } });
    await db.reviewJob.create({
      data: {
        reviewEventId: event.id,
        documentId: briefId,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "started",
      },
    });
    await db.run.create({ data: { agentId: writer, status: "running", parentRunId: run.id } });

    const waiting = await list("waiting");
    expect(waiting.summary!.moving.some((m) => m.id === briefId)).toBe(true);
    expect((await list("active")).rows.some((r) => r.id === briefId)).toBe(true);
    expect((await list("approved")).rows.some((r) => r.id === briefId)).toBe(false);
  });

  it("after Stop or Mark done, the router line goes quiet at once (its cancelled run may still be ending)", async () => {
    for (const ended of ["stopped", "completed"] as const) {
      const { setId, docId } = await stage(`quiet-${ended}-${s}`, "Proposal", "in_review");
      const run = await db.run.create({ data: { agentId: router, status: "running" } });
      await job(docId, setId, "started", run.id);
      const before = (await list("active")).rows.find((r) => r.id === setId);
      expect(before?.decision).toBe(routerDecidingNowText());

      await db.documentSet.update({
        where: { id: setId },
        data: { workState: ended, workStateReason: null, workStateById: owner },
      });
      const done = await list("approved");
      const after = [...done.rows, ...(done.stopped ?? [])].find((r) => r.id === setId)!;
      expect(after.decision ?? "").not.toContain("is deciding");
      // The document's Routing log says the same, and the Work row keeps its end line (#721 R15 review I1).
      const view = await getReviewView(db, docId, { kind: "principal", principalId: owner }, cipher);
      expect(JSON.stringify(view.routing?.jobs ?? [])).not.toContain("is deciding");
      const logged = (view.routing?.jobs ?? []).map((j) => j.decision).find((d) => d);
      expect(logged).toMatch(ended === "stopped" ? /^Stopped by / : /^Marked done by /);
      expect(after.decision).toBe(logged);
    }
  });
});
