/**
 * The finish sweep (projects/finish.ts), against real PostgreSQL: a project finishes only when its newest stage is
 * approved, has no outcome, its router ran (and succeeded) after the newest review action on the stage and after the
 * owner's last Reopen, no router job of the set waits, and nothing in the project's run tree is pending or running.
 * Each gate is checked on its own against one ready project; the sweep never throws. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "#prisma";
import { createPrismaClient } from "../db.js";
import { World, type Stage } from "../states/world.test-support.js";
import { finishIdleProjects } from "./finish.js";

describe.skipIf(!process.env.DATABASE_URL)("finish sweep (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const worlds: World[] = [];

  afterEach(async () => {
    for (const w of worlds.splice(0)) await w.tearDown();
  }, 60_000);

  /**
   * One project ready to finish: its only stage approved by its reviewer, then its router's run started (after the
   * approval) and ended, succeeded. `approve: false` leaves the stage in review.
   */
  const ready = async (opts: { approve?: boolean } = {}) => {
    const w = new World(db);
    worlds.push(w);
    await w.setUp();
    const stage: Stage = await w.startStage("Directions");
    await w.submit(stage, [w.lee]);
    if (opts.approve !== false) await w.approve(stage, w.lee);
    await w.routerStarts(stage);
    const projectId = w.projectId!;
    const { routerRunId } = await db.reviewJob.findFirstOrThrow({
      where: { setId: stage.setId },
      orderBy: { createdAt: "desc" },
    });
    await w.routerEnds({ finishProjects: false });
    return { w, stage, projectId, routerRunId: routerRunId! };
  };
  const sweep = (projectId: string) => finishIdleProjects(db, { projectIds: [projectId] });
  const stateOf = async (projectId: string) => {
    const project = await db.project.findUniqueOrThrow({ where: { id: projectId } });
    const stage = await db.stage.findFirstOrThrow({ where: { projectId } });
    return { project: project.state, endedAt: project.endedAt, outcome: stage.outcome };
  };

  it("finishes a ready project once: its stage records last_done and the project is done; a second sweep does nothing", async () => {
    const { projectId } = await ready();
    expect(await sweep(projectId)).toEqual([projectId]);
    const after = await stateOf(projectId);
    expect(after).toMatchObject({ project: "done", outcome: "last_done" });
    expect(after.endedAt).not.toBeNull();
    expect(await sweep(projectId)).toEqual([]);
  });

  it("touches only the projects it is given", async () => {
    const { projectId } = await ready();
    expect(await finishIdleProjects(db, { projectIds: [randomUUID()] })).toEqual([]);
    expect(await finishIdleProjects(db, { projectIds: [] })).toEqual([]);
    expect((await stateOf(projectId)).project).toBe("open");
  });

  it("does not finish a stage that is not approved", async () => {
    const { projectId } = await ready({ approve: false });
    expect(await sweep(projectId)).toEqual([]);
    expect(await stateOf(projectId)).toMatchObject({ project: "open", outcome: null });
  });

  it.each(["queued", "starting", "held"])("waits while a router job of the set is %s", async (outcome) => {
    const { w, stage, projectId } = await ready();
    await db.reviewJob.create({
      data: { reviewEventId: `ev-${randomUUID()}`, setId: stage.setId, routerAgentId: w.router, outcome },
    });
    expect(await sweep(projectId)).toEqual([]);
    expect((await stateOf(projectId)).project).toBe("open");
  });

  it("does not finish when the router's run failed", async () => {
    const { projectId, routerRunId } = await ready();
    await db.run.update({ where: { id: routerRunId }, data: { status: "failed" } });
    expect(await sweep(projectId)).toEqual([]);
  });

  it.each(["pending", "running"] as const)("waits while a run below the router's run is %s", async (status) => {
    const { w, projectId, routerRunId } = await ready();
    const child = await db.run.create({ data: { agentId: w.writer, status, parentRunId: routerRunId } });
    // Two levels down: the run tree is followed all the way.
    await db.run.create({ data: { agentId: w.writer, status: "succeeded", parentRunId: child.id } });
    expect(await sweep(projectId)).toEqual([]);
    await db.run.update({ where: { id: child.id }, data: { status: "succeeded", finishedAt: new Date() } });
    expect(await sweep(projectId)).toEqual([projectId]);
  });

  it("waits for the router to run after the newest review action on the stage", async () => {
    const { projectId, routerRunId } = await ready();
    // The router's run started before the approval: it has not been told of it.
    await db.run.update({ where: { id: routerRunId }, data: { startedAt: new Date(Date.now() - 60 * 60 * 1000) } });
    expect(await sweep(projectId)).toEqual([]);
  });

  it("after the owner's Reopen, waits for the router to run again", async () => {
    const { projectId } = await ready();
    await db.project.update({ where: { id: projectId }, data: { reopenedAt: new Date(Date.now() + 60 * 1000) } });
    expect(await sweep(projectId)).toEqual([]);
  });

  it.each(["parked", "done", "ended"])("leaves a %s project alone", async (state) => {
    const { projectId } = await ready();
    await db.project.update({ where: { id: projectId }, data: { state } });
    expect(await sweep(projectId)).toEqual([]);
    expect((await stateOf(projectId)).outcome).toBeNull();
  });

  it("does not finish when the newest stage already has an outcome", async () => {
    const { projectId } = await ready();
    await db.stage.updateMany({ where: { projectId }, data: { outcome: "moved_on" } });
    expect(await sweep(projectId)).toEqual([]);
    expect((await stateOf(projectId)).project).toBe("open");
  });

  it("never throws: a failure reading the candidates finishes nothing", async () => {
    const broken = {
      $queryRaw: () => Promise.reject(new Error("db down")),
    } as unknown as PrismaClient;
    await expect(finishIdleProjects(broken)).resolves.toEqual([]);
  });
});
