/**
 * A router's own word on its project (projects/router-finish.ts, router-finish-tools.ts; docs/states.md "How a router
 * finishes"), against real PostgreSQL: only the project's router may speak; project_waiting only for an explicit
 * router; an explicit router's run that starts nothing leaves the stage waiting, once per run, with its reason in
 * the history; project_done closes the project with its reason; reasons are redacted by exact value before they are
 * stored. Skipped without DATABASE_URL.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import { World, type Stage } from "../states/world.test-support.js";
import { finishIdleProjects } from "./finish.js";
import { routerProjectDone, routerProjectWaiting } from "./router-finish.js";
import { handleRouterFinishTool, routerFinishToolDefs } from "../router-finish-tools.js";

describe.skipIf(!process.env.DATABASE_URL)("router finish (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const worlds: World[] = [];
  const secrets: string[] = [];

  afterEach(async () => {
    for (const w of worlds.splice(0)) {
      await db.agentSecret.deleteMany({ where: { agentId: w.writer } });
      await w.tearDown();
    }
    await db.secret.deleteMany({ where: { name: { in: secrets.splice(0) } } });
  }, 60_000);

  /** One project whose only stage Lee approved, its router's run for the approval still deciding. */
  const deciding = async (finish: "implicit" | "explicit") => {
    const w = new World(db);
    worlds.push(w);
    await w.setUp();
    await w.setRouterFinish(finish);
    const stage: Stage = await w.startStage("Directions");
    await w.submit(stage, [w.lee]);
    await w.approve(stage, w.lee);
    await w.routerStarts(stage);
    const runId = (await db.run.findFirstOrThrow({ where: { agentId: w.router, projectId: w.projectId } })).id;
    return { w, stage, projectId: w.projectId as string, runId };
  };
  const events = (setId: string, kind: string) =>
    db.documentReviewEvent.findMany({ where: { kind, document: { setId } }, orderBy: { createdAt: "asc" } });

  it("offers project_done to every native router, and project_waiting only to an explicit one", () => {
    const names = (a: { kind: string; router: boolean; routerFinish: string }) =>
      routerFinishToolDefs(a).map((t) => t.name);
    expect(names({ kind: "native", router: true, routerFinish: "implicit" })).toEqual(["project_done"]);
    expect(names({ kind: "native", router: true, routerFinish: "explicit" })).toEqual([
      "project_done",
      "project_waiting",
    ]);
    expect(names({ kind: "native", router: false, routerFinish: "explicit" })).toEqual([]);
    expect(names({ kind: "coding", router: true, routerFinish: "explicit" })).toEqual([]);
  });

  it("refuses any agent but the project's router, and project_waiting for an implicit router", async () => {
    const { w, runId } = await deciding("implicit");
    await expect(routerProjectDone(db, cipher, { runId, agentId: w.writer, reason: "done" })).rejects.toThrow(
      "document_review_forbidden",
    );
    await expect(routerProjectWaiting(db, cipher, { runId, agentId: w.router, reason: "waiting" })).rejects.toThrow(
      "router_finish_not_explicit",
    );
  });

  it("an explicit router's run that starts nothing leaves the stage waiting once, its redacted reason in the history", async () => {
    const { w, stage, projectId, runId } = await deciding("explicit");
    const name = `RF_KEY_${w.suffix.slice(0, 8)}`;
    const SECRET = `sk-fake-router-finish-${w.suffix}`;
    secrets.push(name);
    await createSecret(name, SECRET, w.owner.id, cipher, db);
    await attachSecret(w.writer, name, w.owner.id, db);

    const out = JSON.parse(
      await handleRouterFinishTool("project_waiting", JSON.stringify({ reason: `target user is empty ${SECRET}` }), {
        db,
        cipher,
        agentId: w.router,
        runId,
      }),
    );
    expect(out).toMatchObject({ projectId, waiting: true });
    await w.routerEnds({ finishProjects: false });
    expect(await finishIdleProjects(db, { projectIds: [projectId] })).toEqual([]);
    expect(await finishIdleProjects(db, { projectIds: [projectId] })).toEqual([]);

    const row = await db.stage.findFirstOrThrow({ where: { projectId } });
    expect(row.outcome).toBeNull();
    expect(row.waitAt).not.toBeNull();
    expect(row.waitRunId).toBe(runId);
    expect(row.waitReason).toContain("target user is empty");
    expect(row.waitReason).not.toContain(SECRET);
    expect((await db.project.findUniqueOrThrow({ where: { id: projectId } })).state).toBe("open");

    const stayed = await events(stage.setId, "router_stayed");
    expect(stayed).toHaveLength(1);
    expect(stayed[0]).toMatchObject({ actorRunId: runId, note: row.waitReason });
  });

  it("project_done closes the project with its redacted reason; refused once it is not open", async () => {
    const { w, stage, projectId, runId } = await deciding("explicit");
    const out = JSON.parse(
      await handleRouterFinishTool("project_done", JSON.stringify({ reason: "All stages are approved." }), {
        db,
        cipher,
        agentId: w.router,
        runId,
      }),
    );
    expect(out).toEqual({ projectId, state: "done" });
    expect((await db.stage.findFirstOrThrow({ where: { projectId } })).outcome).toBe("last_done");
    const done = await events(stage.setId, "router_done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ actorRunId: runId, note: "All stages are approved." });
    const again = JSON.parse(
      await handleRouterFinishTool("project_done", JSON.stringify({ reason: "again" }), {
        db,
        cipher,
        agentId: w.router,
        runId,
      }),
    );
    expect(again.error).toBe("project_not_open");
  });

  it("answers bad arguments with invalid_arguments and never echoes them", async () => {
    const { w, runId } = await deciding("explicit");
    for (const args of ["{", "{}", JSON.stringify({ reason: "" }), JSON.stringify({ reason: "x", extra: "sk-x" })]) {
      const out = await handleRouterFinishTool("project_waiting", args, { db, cipher, agentId: w.router, runId });
      expect(JSON.parse(out).error).toBe("invalid_arguments");
      expect(out).not.toContain("sk-x");
    }
  });
});
