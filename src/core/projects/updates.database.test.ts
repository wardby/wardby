/**
 * The Update marker writer (projects/updates.ts markLaterStages), against real PostgreSQL: which review events count
 * as a change (a new version, or leaving approved other than by archiving), that only later stages are marked, and
 * that a newer change from another earlier stage replaces the marker. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { World } from "../states/world.test-support.js";
import { markLaterStages } from "./updates.js";

const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

describe.skipIf(!process.env.DATABASE_URL)("Update marker writer (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const worlds: World[] = [];

  afterEach(async () => {
    for (const w of worlds.splice(0)) await w.tearDown();
  }, 60_000);

  /** A project of three stages, Directions → Critique → Plan, each one set with one document. */
  const project = async () => {
    const w = new World(db);
    worlds.push(w);
    await w.setUp();
    const stages = [];
    for (const label of ["Directions", "Critique", "Plan"]) stages.push(await w.startStage(label));
    const { id: projectId } = await db.project.create({ data: { ownerId: w.owner.id, triggerKind: "request" } });
    const ids: string[] = [];
    for (const [position, s] of stages.entries()) {
      const row = await db.stage.create({
        data: { projectId, position, label: s.label, shape: "single", setId: s.setId, currentDocumentId: s.documentId },
      });
      ids.push(row.id);
    }
    return { w, docs: stages.map((s) => s.documentId), stageIds: ids };
  };
  const event = async (documentId: string, kind: string, fromState: string, toState: string) =>
    (
      await db.documentReviewEvent.create({
        data: { documentId, kind, fromState, toState, versionNumber: 1 },
        select: { id: true },
      })
    ).id;
  const markers = async (stageIds: string[]) =>
    (await db.stage.findMany({ where: { id: { in: stageIds } }, orderBy: { position: "asc" } })).map(
      (s) => s.updateFromStageId,
    );

  it.each([
    ["submitted", "draft", "in_review"],
    ["approved", "in_review", "approved"],
    ["force_approved", "in_review", "approved"],
    ["changes_requested", "in_review", "changes_requested"],
    ["archived", "approved", "archived"],
    ["reviewers_changed", "approved", "approved"],
  ])("%s (%s → %s) is no change: nothing is marked", async (kind, from, to) => {
    const { docs, stageIds } = await project();
    expect(await markLaterStages(db, [await event(docs[0], kind, from, to)])).toBe(0);
    expect(await markers(stageIds)).toEqual([null, null, null]);
  });

  it.each([
    ["changes_requested", "approved", "changes_requested"],
    ["reopened", "approved", "in_review"],
    ["revised", "changes_requested", "in_review"],
    ["revised", "draft", "draft"],
  ])("%s (%s → %s) marks every later stage, never the stage itself or an earlier one", async (kind, from, to) => {
    const { docs, stageIds } = await project();
    const at = new Date("2026-06-01T00:00:00Z");
    expect(await markLaterStages(db, [await event(docs[1], kind, from, to)], at)).toBe(1);
    expect(await markers(stageIds)).toEqual([null, null, stageIds[1]]);
    expect((await db.stage.findUniqueOrThrow({ where: { id: stageIds[2] } })).updateAt).toEqual(at);
    // The first stage's change marks both later stages.
    expect(await markLaterStages(db, [await event(docs[0], kind, from, to)])).toBe(2);
    expect(await markers(stageIds)).toEqual([null, stageIds[0], stageIds[0]]);
  });

  it("a newer change from another earlier stage replaces the marker", async () => {
    const { docs, stageIds } = await project();
    await markLaterStages(db, [await event(docs[0], "reopened", "approved", "in_review")]);
    expect(await markers(stageIds)).toEqual([null, stageIds[0], stageIds[0]]);
    await markLaterStages(db, [await event(docs[1], "revised", "draft", "draft")]);
    expect(await markers(stageIds)).toEqual([null, stageIds[0], stageIds[1]]);
  });

  it("a document in no set, or in a set that is no stage, marks nothing; no events, nothing", async () => {
    const { w, stageIds } = await project();
    const lone = (await createDocument(db, cipher, { ownerId: w.owner.id, title: "Lone", markdown: "# x\n" })).id;
    expect(await markLaterStages(db, [await event(lone, "revised", "draft", "draft")])).toBe(0);
    const loose = await w.startStage(`Loose ${randomUUID().slice(0, 4)}`);
    expect(await markLaterStages(db, [await event(loose.documentId, "revised", "draft", "draft")])).toBe(0);
    expect(await markLaterStages(db, [])).toBe(0);
    expect(await markers(stageIds)).toEqual([null, null, null]);
  });
});
