/**
 * The stage loader against real PostgreSQL, driven through the scenario world: what the state model makes of a loose
 * set at each step of the smooth path, and of a set in a project stage. Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { loadDocumentStages, loadSetStages } from "./load.js";
import { stageView } from "./model.js";
import { World, type Stage } from "./world.test-support.js";

const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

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
    expect(v.view.facts).toEqual({ done: false, holder: [world.writer], holderIds: [world.writer], working: true });

    await world.submit(directions, [world.lee, world.priya]);
    v = await view(directions);
    expect(v.view.state).toBe("in_review");
    expect(v.view.facts).toEqual({
      done: false,
      holder: ["Lee", "Priya"],
      holderIds: [world.lee.id, world.priya.id],
      working: false,
    });

    await world.approve(directions, world.lee);
    v = await view(directions);
    expect(v.view.facts.holder).toEqual(["Priya"]);

    await world.approve(directions, world.priya);
    v = await view(directions);
    expect(v.view.state).toBe("approved");
    expect(v.view.facts).toEqual({ done: true, holder: [], holderIds: [], working: false });
  });

  it("reads a document in no set as a loose single stage", async () => {
    const runId = (await db.run.create({ data: { agentId: world.writer, status: "running", trigger: "manual" } })).id;
    const doc = await createDocument(db, cipher, {
      ownerId: world.owner.id,
      title: "Loose note",
      markdown: "# Loose note\n",
      agentId: world.writer,
      runId,
    });
    const loaded = (await loadDocumentStages(db, [doc.id, directions.documentId])).get(doc.id);
    expect(loaded).toMatchObject({ setId: doc.id, stageId: null, projectId: null, label: "Loose note" });
    expect(stageView(loaded!.facts).facts).toEqual({
      done: false,
      holder: [world.writer],
      holderIds: [world.writer],
      working: true,
    });
    // A document in a set is loadSetStages's.
    expect((await loadDocumentStages(db, [directions.documentId])).size).toBe(0);

    await submitForReview(db, cipher, {
      documentId: doc.id,
      viewer: { kind: "agent", agentId: world.writer, runId },
      reviewers: [world.lee.id],
    });
    await db.run.update({ where: { id: runId }, data: { status: "succeeded", finishedAt: new Date() } });
    const review = stageView((await loadDocumentStages(db, [doc.id])).get(doc.id)!.facts);
    expect(review.state).toBe("in_review");
    expect(review.facts).toEqual({ done: false, holder: ["Lee"], holderIds: [world.lee.id], working: false });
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
    expect(v.view.facts).toEqual({ done: false, holder: [world.router], holderIds: [world.router], working: true });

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
    expect(v.view.facts).toEqual({ done: false, holder: [], holderIds: [], working: false });
  });
});
