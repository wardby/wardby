/**
 * The stage loader against real PostgreSQL, driven through the scenario world: what the state model makes of a loose
 * set at each step of the smooth path, and of a set in a project stage. Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { loadSetStages } from "./load.js";
import { stageView } from "./model.js";
import { World, type Stage } from "./world.test-support.js";

describe.skipIf(!process.env.DATABASE_URL)("stage loader (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const world = new World(db);
  let directions: Stage;

  const view = async (s: Stage) => {
    const loaded = (await loadSetStages(db, [s.setId])).get(s.setId);
    if (!loaded) throw new Error("not loaded");
    return { loaded, view: stageView(loaded.facts) };
  };

  beforeAll(async () => {
    await world.setUp();
    directions = await world.startStage("Directions");
  }, 60_000);

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId: world.owner.id } });
    await world.tearDown();
    await db.$disconnect();
  }, 60_000);

  it("walks a loose set through the smooth path", async () => {
    let v = await view(directions);
    expect(v.loaded).toMatchObject({ stageId: null, projectId: null, label: "Directions" });
    expect(v.view.state).toBe("being_written");
    expect(v.view.facts).toEqual({ done: false, holder: [world.writer], working: true });

    await world.submit(directions, [world.lee, world.priya]);
    v = await view(directions);
    expect(v.view.state).toBe("in_review");
    expect(v.view.facts).toEqual({ done: false, holder: ["Lee", "Priya"], working: false });

    await world.approve(directions, world.lee);
    v = await view(directions);
    expect(v.view.facts.holder).toEqual(["Priya"]);

    await world.approve(directions, world.priya);
    v = await view(directions);
    expect(v.view.state).toBe("approved");
    expect(v.view.facts).toEqual({ done: true, holder: [], working: false });
  });

  it("reads a set in a project stage from the stored facts", async () => {
    const project = await db.project.create({
      data: { ownerId: world.owner.id, routerAgentId: world.router, triggerKind: "request" },
    });
    const critique = await world.startStage("Critique");
    await db.stage.create({
      data: {
        projectId: project.id,
        position: 0,
        label: "Directions",
        setId: directions.setId,
        currentDocumentId: directions.documentId,
      },
    });
    const stage = await db.stage.create({
      data: {
        projectId: project.id,
        position: 1,
        label: "Critique",
        setId: critique.setId,
        currentDocumentId: critique.documentId,
      },
    });
    let v = await view(directions);
    expect(v.loaded.projectId).toBe(project.id);
    expect(v.view.state).toBe("approved");
    expect(v.view.facts).toEqual({ done: false, holder: [world.router], working: true });

    await db.stage.update({
      where: { setId: directions.setId },
      data: { outcome: "moved_on", nextStageId: stage.id },
    });
    v = await view(directions);
    expect(v.view.state).toBe("moved_on");
    expect(v.view.nextStageLabel).toBe("Critique");
    expect(v.view.facts.done).toBe(true);

    await db.project.update({
      where: { id: project.id },
      data: { state: "parked", parkedById: world.owner.id },
    });
    v = await view(critique);
    expect(v.view.markers.parked).toEqual({ until: null, by: "Dana" });
    expect(v.view.facts).toEqual({ done: false, holder: [], working: false });
  });
});
