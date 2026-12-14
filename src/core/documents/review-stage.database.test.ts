/**
 * The document page's stage part against real PostgreSQL (review-stage.ts, spec sections 12 and 13): the words the
 * page shows, the actions it offers each viewer, and the review flags and actions narrowed to them. Driven through the
 * state scenarios' world. Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { World, type Person, type Stage } from "../states/world.test-support.js";
import { createDocument } from "./service.js";
import {
  forceApprove,
  getReviewView,
  rejectDocument,
  reopenDocument,
  reviewDocument,
  submitForReview,
} from "./review.js";

const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

describe.skipIf(!process.env.DATABASE_URL)("review stage part (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const world = new World(db);
  const as = (p: Person) => ({ kind: "principal" as const, principalId: p.id });
  const view = (s: Stage | string, p: Person) => getReviewView(db, typeof s === "string" ? s : s.documentId, as(p));

  /** A project with the stage's set as its first stage, routed by the world's router. */
  const inProject = async (s: Stage) => {
    const project = await db.project.create({
      data: { ownerId: world.owner.id, routerAgentId: world.router, triggerKind: "request" },
    });
    const stage = await db.stage.create({
      data: { projectId: project.id, position: 0, label: s.label, setId: s.setId, currentDocumentId: s.documentId },
    });
    return { project, stage };
  };

  beforeAll(async () => {
    await world.setUp();
  }, 60_000);

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId: world.owner.id } });
    await world.tearDown();
    await db.$disconnect();
  }, 60_000);

  it("an approved, routed document shows Approved · the router is choosing what comes next; a reviewer who approved is offered only Change my verdict", async () => {
    const s = await world.startStage("Directions");
    await inProject(s);
    await world.submit(s, [world.lee, world.priya]);
    await world.approve(s, world.lee);
    await world.approve(s, world.priya);
    await world.routerStarts(s);

    const owner = await view(s, world.owner);
    expect(owner.stage).toMatchObject({
      of: "stage",
      state: "approved",
      headline: `Approved · ${world.router} is choosing what comes next`,
      line: null,
      actions: ["stop"],
    });
    expect(owner.stage?.facts).toMatchObject({ done: false, holder: [world.router], working: true });
    // The router is choosing: nobody reopens it now (M5).
    expect(owner.can).toMatchObject({ review: false, force: false, reopen: false });
    await expect(reopenDocument(db, cipher, { documentId: s.documentId, viewer: as(world.owner) })).rejects.toThrow(
      "document_review_state_invalid",
    );

    const lee = await view(s, world.lee);
    expect(lee.stage?.actions).toEqual(["change_my_verdict"]);
    expect(lee.can).toMatchObject({ review: true, force: false, reopen: false });
  });

  it("waits on a reviewer until they give their verdict, then on the others only (the Review tab's next step)", async () => {
    const s = await world.startStage("Waiting");
    await inProject(s);
    await world.submit(s, [world.lee, world.priya]);
    expect((await view(s, world.lee)).stage?.waitingOnMe).toBe(true);
    expect((await view(s, world.priya)).stage?.waitingOnMe).toBe(true);
    expect((await view(s, world.owner)).stage?.waitingOnMe).toBe(false);

    await world.approve(s, world.lee);
    const lee = await view(s, world.lee);
    expect(lee.stage?.waitingOnMe).toBe(false);
    expect(lee.stage?.facts.holder).toEqual([world.priya.name]);
    expect((await view(s, world.priya)).stage?.waitingOnMe).toBe(true);
  });

  it("the final approver is offered Approve without waiting while others owe; the owner is not", async () => {
    const s = await world.startStage("Critique");
    await inProject(s);
    await submitForReview(db, cipher, {
      documentId: s.documentId,
      viewer: as(world.owner),
      reviewers: [world.lee.id, world.priya.id],
      finalApproverId: world.priya.id,
    });
    await world.approve(s, world.lee);

    const priya = await view(s, world.priya);
    expect(priya.stage?.actions).toEqual(["approve", "request_changes", "approve_without_waiting"]);
    expect(priya.can.force).toBe(true);
    const lee = await view(s, world.lee);
    expect(lee.stage?.actions).toEqual(["change_my_verdict"]);
    expect(lee.can.force).toBe(false);
    const owner = await view(s, world.owner);
    expect(owner.stage?.actions).toEqual(["change_reviewers", "stop"]);
    expect(owner.can.force).toBe(false);
    await expect(
      forceApprove(db, cipher, { documentId: s.documentId, viewer: as(world.owner), note: "go" }),
    ).rejects.toThrow("document_review_state_invalid");

    const { view: after } = await forceApprove(db, cipher, {
      documentId: s.documentId,
      viewer: as(world.priya),
      note: "go",
    });
    expect(after.state).toBe("approved");
  });

  it("a stage that has moved on shows Approved · moved on to its next stage; its owner may reopen it", async () => {
    const s = await world.startStage("Ideas");
    const { project } = await inProject(s);
    await world.submit(s, [world.lee]);
    await world.approve(s, world.lee);
    const next = await db.stage.create({ data: { projectId: project.id, position: 1, label: "Outline" } });
    await db.stage.update({ where: { setId: s.setId }, data: { outcome: "moved_on", nextStageId: next.id } });

    const owner = await view(s, world.owner);
    expect(owner.stage).toMatchObject({ state: "moved_on", headline: "Moved on · to Outline", line: null });
    expect(owner.stage?.facts).toMatchObject({ done: true, holder: [], working: false });
    expect(owner.stage?.actions).toEqual(["reopen"]);
    expect(owner.can.reopen).toBe(true);
    const lee = await view(s, world.lee);
    expect(lee.stage?.actions).toEqual(["change_my_verdict"]);
    // Change my verdict is the other verdict: the late change moves it to changes asked.
    const changed = await reviewDocument(db, cipher, {
      documentId: s.documentId,
      viewer: as(world.lee),
      verdict: "request_changes",
      note: "Needs changes",
      versionNumber: 1,
    });
    expect(changed.state).toBe("changes_requested");
  });

  it("an ended stage offers no review action, and refuses a verdict", async () => {
    const s = await world.startStage("Spike");
    await inProject(s);
    await world.submit(s, [world.lee, world.priya]);
    await db.stage.update({ where: { setId: s.setId }, data: { outcome: "ended" } });
    const lee = await view(s, world.lee);
    expect(lee.stage?.actions).toEqual([]);
    expect(lee.can.review).toBe(false);
    await expect(
      reviewDocument(db, cipher, {
        documentId: s.documentId,
        viewer: as(world.lee),
        verdict: "approve",
        versionNumber: 1,
      }),
    ).rejects.toThrow("document_review_state_invalid");
    // Nor is anything rejected or chosen in a stage the work has left.
    expect((await view(s, world.owner)).can.reject).toBe(false);
    await expect(
      rejectDocument(db, cipher, { documentId: s.documentId, viewer: as(world.owner), note: "No." }),
    ).rejects.toThrow("document_review_state_invalid");
  });

  it("a set's document the viewer cannot open adds no name or count to their stage", async () => {
    const s = await world.startStage("Two docs");
    await world.submit(s, [world.lee]);
    const run = await db.run.create({ data: { agentId: world.writer, status: "running", trigger: "manual" } });
    const other = await createDocument(db, cipher, {
      ownerId: world.owner.id,
      title: "Private one",
      markdown: "# Private\n",
      agentId: world.writer,
      runId: run.id,
      setId: s.setId,
    });
    await submitForReview(db, cipher, {
      documentId: other.id,
      viewer: { kind: "agent", agentId: world.writer, runId: run.id },
      reviewers: [world.priya.id],
    });
    const lee = await view(s, world.lee);
    expect(lee.stage?.facts.holder).toEqual(["Lee"]);
    expect(JSON.stringify(lee.stage)).not.toContain("Priya");
    // The owner reads both.
    expect((await view(s, world.owner)).stage?.facts.holder).toEqual(["Lee", "Priya"]);
  });

  it("a loose set ends at Approved with no next step, and its owner is offered nothing; a document in no set reads the Work card's words", async () => {
    const s = await world.startStage("Loose");
    await world.submit(s, [world.lee]);
    await world.approve(s, world.lee);
    const owner = await view(s, world.owner);
    expect(owner.stage).toMatchObject({ state: "approved", headline: "Approved · no next step", line: null });
    expect(owner.stage?.facts.done).toBe(true);
    expect(owner.stage?.actions).toEqual([]);
    expect(owner.can.reopen).toBe(true);

    const lone = await createDocument(db, cipher, { ownerId: world.owner.id, title: "Lone", markdown: "# Lone\n" });
    // Its own stage, as the Work card loads it (states/load.ts loadDocumentStages): the same words on both.
    expect((await view(lone.id, world.owner)).stage).toMatchObject({
      state: "being_written",
      headline: "Being written · nobody is writing",
    });
  });

  it("a share-link guest's stage words carry no agent names", async () => {
    const s = await world.startStage("Guest view");
    const link = await db.documentShareLink.create({
      data: {
        documentId: s.documentId,
        permission: "view",
        createdById: world.owner.id,
        tokenHash: `t-${s.setId}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    const guest = await db.documentGuest.create({ data: { shareLinkId: link.id, name: "Gus" } });
    const v = await getReviewView(db, s.documentId, {
      kind: "guest",
      guestId: guest.id,
      shareLinkId: link.id,
      permission: "view",
    });
    expect(JSON.stringify(v.stage)).not.toContain(world.writer);
    expect(v.stage?.headline).toBe("Being written · the writer is writing v1");
  });
});
