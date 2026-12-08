/**
 * Adding to a finished brief after Take it back is too late (#721 R6-8), against real PostgreSQL: the owner is offered
 * "Add to the brief" with what an edit does to the running work; the edit is the brief's own new version (reworked, back
 * to draft), and the draft then says that finishing it hands it to the router again. The page (reviewJson) and MCP
 * (reviewPayload) carry the same words. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import {
  addToBriefText,
  briefEditHoldText,
  briefHeldDraftText,
  handAgainAfterEditText,
} from "./brief-addition-words.js";
import { finishDocument } from "./finish.js";
import { getReviewView } from "./review.js";
import { createDocument, publishVersion } from "./service.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { reviewJson } from "../../web/api.js";

describe.skipIf(!process.env.DATABASE_URL)("adding to a finished brief (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const owner = `ba-owner-${s}`;
  const other = `ba-other-${s}`;
  const router = `ba-router-${s}`;
  const writer = `ba-writer-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };

  beforeAll(async () => {
    for (const id of [owner, other]) await db.principal.create({ data: { id, subject: id } });
    const setting = { access: "write", reviewers: [], finalApproverId: null, maxNewPerRun: 20, plans: [] };
    for (const id of [router, writer])
      await db.agent.create({
        data: {
          id,
          name: id,
          systemPrompt: "p",
          model: "m",
          budgetUsd: 1,
          ownerId: owner,
          router: id === router,
          documentTools: setting,
        },
      });
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.document.deleteMany({ where: { ownerId: { in: [owner, other] } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, other] } } });
    await db.$disconnect();
  });

  const brief = async (title: string) => {
    const id = (await createDocument(db, cipher, { ownerId: owner, title, markdown: `# ${title}` })).id;
    await db.document.update({ where: { id }, data: { routerAgentId: router } });
    return id;
  };
  const newestFinish = (id: string) =>
    db.documentReviewEvent.findFirstOrThrow({
      where: { documentId: id, kind: "finished" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  /** The router's run took the newest finish and started the writer. */
  const started = async (id: string, status: "running" | "succeeded" = "running") => {
    const run = await db.run.create({ data: { agentId: router, status: "succeeded", triggeredById: owner } });
    await db.reviewJob.create({
      data: {
        reviewEventId: (await newestFinish(id)).id,
        documentId: id,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "started",
      },
    });
    return db.run.create({ data: { agentId: writer, parentRunId: run.id, status, triggeredById: owner } });
  };

  it("before an agent started: Take it back, and no Add to the brief", async () => {
    const id = await brief(`Brief: early ${s}`);
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    const view = await getReviewView(db, id, asOwner, cipher);
    expect(view.can.takeBack).toBe(true);
    expect(view.can.addToBrief).toBe(false);
    expect(view.addToBrief ?? null).toBeNull();
  });

  it("too late to take back: Add to the brief says what an edit does; its new version is a draft that says what finishing does", async () => {
    const id = await brief(`Brief: split shipments ${s}`);
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    // Its agent ran and wrote no stage: nothing could hold an edit, so the finish routes as before.
    await started(id, "succeeded");
    let view = await getReviewView(db, id, asOwner, cipher);
    expect(view.can.takeBack).toBe(false);
    expect(view.can.addToBrief).toBe(true);
    const line = addToBriefText({ version: 1 });
    expect(line).toBe(
      "To add to the brief, edit it: your edit makes v2 and puts it back to Working. The work already started from v1; your edit does not reach it or stop it. Finish v2 to send it on again: what already started is passed on with it, and the next step is chosen.",
    );
    // Agent names stay in the details (#721 D8).
    expect(line).not.toContain(writer);
    expect(line).not.toContain(router);
    expect(view.addToBrief).toBe(line);
    // The same words on the page and in MCP.
    expect(reviewJson(view).addToBrief).toBe(line);
    expect(reviewJson(view).can.addToBrief).toBe(true);
    const payload = reviewPayload(view);
    expect(payload.reviewText).toContain(line);
    expect(payload.handoff).toMatchObject({ canAddToBrief: true });
    // Only the person who owns it is offered it.
    const others = await getReviewView(db, id, { kind: "principal", principalId: other }, cipher).catch(() => null);
    expect(others?.can.addToBrief ?? false).toBe(false);

    // The owner's edit: v2, back to a draft (the existing new-version path); the router is not told yet.
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: `# Brief: split shipments ${s}\n\nAlso: gift orders ship together.`,
      via: "editor",
      createdById: owner,
      expectedNumber: 1,
    });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.state).toBe("draft");
    expect(view.can.finish).toBe(true);
    const again = handAgainAfterEditText({ version: 1 });
    expect(again).toBe(
      "Work already started from v1. Finishing this version sends it on again: what already started is passed on with it, and the next step is chosen. Nothing already started is stopped.",
    );
    expect(view.handAgainAfterEdit).toBe(again);
    expect(reviewJson(view).handAgainAfterEdit).toBe(again);
    expect(reviewPayload(view).reviewText).toContain(again);
    expect(view.addToBrief ?? null).toBeNull();

    // Finish v2: handed to the router again; until it starts something, Take it back is back.
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.state).toBe("finished");
    expect(view.can.takeBack).toBe(true);
    expect(view.can.addToBrief).toBe(false);
    expect(view.handAgainAfterEdit ?? null).toBeNull();
  });

  it("the agent already finished: the same offer, naming the version it started from", async () => {
    const id = await brief(`Brief: done writer ${s}`);
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# v2",
      via: "editor",
      createdById: owner,
      expectedNumber: 1,
    });
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    await started(id, "succeeded");
    const view = await getReviewView(db, id, asOwner, cipher);
    expect(view.addToBrief).toBe(addToBriefText({ version: 2 }));
  });

  it("the add-to-brief panel no longer promises the work is untouched", async () => {
    const id = await brief(`Brief: staged ${s}`);
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    const explorer = await started(id);
    const set = await db.documentSet.create({
      data: { agentId: writer, ownerId: owner, name: `ba-dirs-${s}`, stage: "Directions", createdByRunId: explorer.id },
    });
    await createDocument(db, cipher, {
      ownerId: owner,
      title: "Directions overview",
      markdown: `# O\n\n[brief](/d/${id})`,
      agentId: writer,
      setId: set.id,
      runId: explorer.id,
    });
    let view = await getReviewView(db, id, asOwner, cipher);
    expect(view.addToBrief).toBe(briefEditHoldText("Directions", 1));
    expect(view.addToBrief).toContain("keep going, redo from a stage, or start over");
    expect(reviewPayload(view).reviewText).toContain(view.addToBrief!);
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# v2",
      via: "editor",
      createdById: owner,
      expectedNumber: 1,
    });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.handAgainAfterEdit).toBe(briefHeldDraftText("Directions", 2));
    // Its draft is not offered "Finish and hand to <router>": finishing hands nothing on (Fable I2).
    expect(view.routing?.finishRoutes).toBe(false);
    // Finishing asks first (critic check G4): start over or keep it running.
    expect(view.routing?.finishProject).toBe("Directions");
    expect(view.handAgainAfterEdit).not.toContain("hands it to");
    // Finishing v2 hands nothing on: the brief keeps its earlier hand-off (still too late to take back, still Add to
    // the brief), never "Handed to <router>" again.
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner, then: "keep" });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.can.takeBack).toBe(false);
    expect(view.addToBrief).toBe(briefEditHoldText("Directions", 1));
    // #721 R16 4.3: the choice is recorded on the finish event when it is made, so History and the panel agree, also
    // without the hook's job (a later step that found no job read it as a finish handed to nobody).
    const kept = view.events.find((e) => e.kind === "finished" && e.versionNumber === 2)!;
    expect(kept.then).toBe("keep");
    expect(view.routing!.keptFinishes).toContain(kept.id);
    await db.reviewJob.deleteMany({ where: { reviewEventId: kept.id } });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.events.find((e) => e.id === kept.id)?.then).toBe("keep");
    expect(view.routing!.keptFinishes).toContain(kept.id);
  });

  it("a then with no project running records nothing: History never says it kept work running (#721 R16 I2)", async () => {
    const id = await brief(`Brief: no project ${s}`);
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner, then: "keep" });
    const view = await getReviewView(db, id, asOwner, cipher);
    const event = view.events.find((e) => e.kind === "finished")!;
    expect(event.then).toBeUndefined();
    expect(view.routing?.keptFinishes ?? []).not.toContain(event.id);
    expect((await newestFinish(id)).evidence).toBeNull();
  });

  it("the agent still writing before any stage: finishing an edit asks first, never handed on again", async () => {
    const id = await brief(`Brief: still writing ${s}`);
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    await started(id, "running");
    let view = await getReviewView(db, id, asOwner, cipher);
    expect(view.addToBrief).toBe(briefEditHoldText("the work"));
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# v2",
      via: "editor",
      createdById: owner,
      expectedNumber: 1,
    });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.handAgainAfterEdit).toBe(briefHeldDraftText("the work", 2));
    expect(view.handAgainAfterEdit).toContain("The work already started is still running");
    expect(view.handAgainAfterEdit).not.toContain("on hold");
  });
});
