/**
 * Where each document sits in its stage (states/load.ts documentPlacements), the facts every list words a document
 * from: an option of an options stage and the stage's choice, a document its stage does not count (Content), or
 * neither. Against real PostgreSQL; skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { documentPayload, reviewJson } from "../../web/api.js";
import type { WebDeps } from "../../web/context.js";
import { createPrismaClient } from "../db.js";
import { getReviewView } from "../documents/review.js";
import { pinsFor } from "../projects/pins.js";
import { loadWork } from "../work/loader.js";
import { projectParts } from "../work/projects.js";
import { documentPlacements } from "./load.js";
import { documentListWords } from "./words.js";
import { World } from "./world.test-support.js";

describe.skipIf(!process.env.DATABASE_URL)("document placements (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  // One project each: an options stage, and a single stage.
  const world = new World(db);
  const other = new World(db);

  beforeAll(async () => {
    await world.setUp();
    await other.setUp();
  }, 60_000);

  afterAll(async () => {
    for (const w of [world, other]) {
      await db.project.deleteMany({ where: { ownerId: w.owner.id } });
      await w.tearDown();
    }
    await db.$disconnect();
  }, 60_000);

  const plainCipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };

  const wordsOf = async (ids: string[]) => {
    const placed = await documentPlacements(db, ids);
    const rows = await db.document.findMany({
      where: { id: { in: ids } },
      select: { id: true, reviewState: true, option: true, planSetId: true, currentVersion: true },
    });
    return Object.fromEntries(
      rows.map((d) => [
        d.id,
        documentListWords({
          reviewState: d.reviewState,
          version: d.currentVersion?.number ?? 1,
          option: d.option !== null || d.planSetId !== null,
          ...placed.get(d.id),
        }),
      ]),
    );
  };

  it("an options stage's options read Option, then Chosen or Not chosen; its overview reads its own state", async () => {
    const directions = await world.startOptionsStage("Directions", ["a", "b"]);
    const [a, b] = [directions.options.a, directions.options.b];

    // The compare page's cards: each option on the overview's set bar carries its writer, open comments and opening
    // paragraph; the overview itself carries none.
    const version = await db.document.findUniqueOrThrow({ where: { id: a }, select: { currentVersionId: true } });
    await db.commentThread.create({
      data: { documentId: a, number: 1, versionId: version.currentVersionId as string, anchor: {} },
    });
    const writerName = (await db.agent.findUniqueOrThrow({ where: { id: world.writer }, select: { name: true } })).name;
    const onOverview = await documentPayload(
      { db, cipher: plainCipher } as unknown as WebDeps,
      directions.documentId,
      { kind: "principal", principalId: world.owner.id },
      false,
    );
    const rows = (onOverview as { planSet?: { documents: { id: string; card?: unknown }[] } }).planSet?.documents ?? [];
    expect(rows.find((d) => d.id === a)?.card).toEqual({ by: writerName, openComments: 1, excerpt: null, board: null });
    expect(rows.find((d) => d.id === b)?.card).toEqual({ by: writerName, openComments: 0, excerpt: null, board: null });
    expect(rows.find((d) => d.id === directions.documentId)?.card).toBeUndefined();

    const placed = await documentPlacements(db, [directions.documentId, a, b]);
    expect(placed.get(directions.documentId)).toEqual({});
    expect(placed.get(a)).toEqual({ id: a, chosenDocumentId: null });
    expect(await wordsOf([a, b])).toEqual({ [a]: "Option · not chosen yet", [b]: "Option · not chosen yet" });

    // The owner may choose only once the stage is Choosing: from an option's page or from the overview.
    const canChoose = async (id: string) =>
      (await getReviewView(db, id, { kind: "principal", principalId: world.owner.id })).can.choose;
    await world.submit(directions, [world.lee]);
    expect(await canChoose(a)).toBe(false);
    await world.approve(directions, world.lee);
    expect(await canChoose(a)).toBe(true);
    expect(await canChoose(directions.documentId)).toBe(true);
    // The stage bar's Pick an option… opens the overview's choose step, where every option is listed.
    const choosing = await projectParts(db, world.owner.id, directions.documentId);
    expect(choosing?.stages.find((st) => st.chooseHref)?.chooseHref).toBe(`/d/${directions.documentId}?step=choose`);
    // Every Choose… on Work (a board card, a list row, the project's Needs you, the peek) opens the same compare page.
    const workRow = (await loadWork(db, world.owner.id)).rows.find((r) => r.setId === directions.setId);
    expect(workRow?.row.chooseHref).toBe(`/d/${directions.documentId}?step=choose`);
    await world.choose(directions, "b");
    expect(await canChoose(a)).toBe(false);
    expect(await wordsOf([a, b])).toEqual({ [a]: "Not chosen", [b]: "Chosen" });

    // The project's parts list and a pinned card word them the same way.
    const parts = await projectParts(db, world.owner.id, directions.documentId);
    const docs = parts?.stages.flatMap((st) => st.documents) ?? [];
    expect(docs.find((d) => d.id === b)?.stateWords).toBe("Chosen");
    expect(docs.find((d) => d.id === a)?.stateWords).toBe("Not chosen");
    const projectId = world.projectId as string;
    await db.projectPin.create({
      data: { projectId, documentId: b, position: 0, pinnedByPrincipalId: world.owner.id },
    });
    const pins = await pinsFor(db, [projectId], new Set([b]));
    expect(pins.get(projectId)?.[0]?.words).toBe("Chosen");
    // The document page's own chip says the same.
    const chip = async (id: string) =>
      reviewJson(await getReviewView(db, id, { kind: "principal", principalId: world.owner.id })).stateWords;
    expect(await chip(b)).toBe("Chosen");
    expect(await chip(a)).toBe("Not chosen");
  });

  it("a document its single stage does not count is Content; the counted one and a document in no set are neither", async () => {
    await other.useStageList();
    const critique = await other.startFirstStage("Critique");
    const second = await other.addDocument(critique, "Critique second draft");
    const lone = await other.writeLoneDocument("Lone");
    const placed = await documentPlacements(db, [critique.documentId, second.documentId, lone.documentId]);
    expect(placed.get(critique.documentId)).toEqual({ content: true });
    expect(placed.get(second.documentId)).toEqual({});
    expect(placed.get(lone.documentId) ?? {}).toEqual({});
    expect((await wordsOf([critique.documentId]))[critique.documentId]).toBe("Content · not in review");
    const page = await getReviewView(db, critique.documentId, { kind: "principal", principalId: other.owner.id });
    expect(reviewJson(page).stateWords).toBe("Content · not in review");

    // The page's set bar lists the set's documents with the same words.
    const payload = await documentPayload(
      { db, cipher: plainCipher } as unknown as WebDeps,
      second.documentId,
      { kind: "principal", principalId: other.owner.id },
      false,
    );
    const bar = (payload as { planSet?: { documents: { id: string; stateWords: string }[] } }).planSet;
    expect(bar?.documents.find((d) => d.id === critique.documentId)?.stateWords).toBe("Content · not in review");
  });
});
