/**
 * Project change events against real PostgreSQL: the writes that change what a project shows notify its id on
 * `wardby_projects` (and its parent's), ids only, after they commit. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { notifyDocumentChange } from "../documents/events.js";
import { createDocument } from "../documents/service.js";
import { removeFromSet } from "../documents/set-membership.js";
import { updateProject } from "./actions.js";
import {
  createProjectEventBus,
  notifyProjectChange,
  notifyProjectOfSet,
  PROJECTS_CHANNEL,
  type ProjectEvent,
  type ProjectEventBus,
} from "./events.js";
import { setProjectParent } from "./parent.js";
import { dismissStageUpdate, markLaterStages } from "./updates.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

describe.skipIf(!process.env.DATABASE_URL)("project events (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const s = randomUUID();
  const agentId = `pe-agent-${s}`;
  let owner: string;
  let bus: ProjectEventBus;
  let stop: () => void;
  let heard: ProjectEvent[] = [];
  const raw: string[] = [];

  /** Waits until the bus has heard `projectId` (ids only), or fails. */
  async function hears(projectId: string, ms = 5000) {
    for (let t = 0; t < ms; t += 50) {
      if (heard.some((e) => e.projectId === projectId)) return;
      await sleep(50);
    }
    throw new Error(`no event for ${projectId}: ${JSON.stringify(heard)}`);
  }

  /** A project with one stage holding a set with one document. */
  async function project(label = "Plan") {
    const setId = (await db.documentSet.create({ data: { agentId, ownerId: owner } })).id;
    const projectId = (await db.project.create({ data: { ownerId: owner, triggerKind: "document" } })).id;
    const stageId = (await db.stage.create({ data: { projectId, position: 0, label, setId } })).id;
    const documentId = (await createDocument(db, cipher, { ownerId: owner, title: "Secret title", markdown: "# x\n" }))
      .id;
    await db.document.update({ where: { id: documentId }, data: { setId } });
    return { projectId, stageId, setId, documentId };
  }

  beforeAll(async () => {
    owner = (await db.principal.create({ data: { subject: `pe-owner-${s}` } })).id;
    await db.agent.create({
      data: { id: agentId, name: agentId, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
    });
    bus = createProjectEventBus({ connectionString: process.env.DATABASE_URL! });
    stop = bus.subscribe((e) => {
      heard.push(e);
      raw.push(JSON.stringify(e));
    });
    for (let i = 0; i < 100 && !bus.connected(); i++) await sleep(50);
  });

  beforeEach(() => {
    heard = [];
  });

  afterAll(async () => {
    stop?.();
    await bus?.close();
    await db.project.deleteMany({ where: { ownerId: owner } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.agent.deleteMany({ where: { id: agentId } });
    await db.principal.deleteMany({ where: { id: owner } });
    await db.$disconnect();
  });

  it("notifies the project and its parent, ids only, on the projects channel", async () => {
    expect(PROJECTS_CHANNEL).toBe("wardby_projects");
    const parent = await project();
    const child = await project();
    await db.project.update({ where: { id: child.projectId }, data: { parentProjectId: parent.projectId } });
    await notifyProjectChange(db, child.projectId);
    await hears(child.projectId);
    await hears(parent.projectId);
    for (const e of raw) expect(Object.keys(JSON.parse(e) as object)).toEqual(["projectId"]);
    expect(raw.join("")).not.toContain("Secret title");
  });

  it("never throws, and sends nothing for a set in no stage", async () => {
    await expect(notifyProjectChange(db, "not a valid id!")).resolves.toBeUndefined();
    await expect(notifyProjectOfSet(db, "no-such-set")).resolves.toBeUndefined();
    const loose = (await db.documentSet.create({ data: { agentId, ownerId: owner } })).id;
    const p = await project();
    await notifyProjectOfSet(db, loose);
    await sleep(300);
    // Other suites share the channel: only this suite's projects count.
    expect(heard.filter((e) => e.projectId === p.projectId)).toEqual([]);
  });

  it("an owner action (park) notifies the project", async () => {
    const p = await project();
    await updateProject(db, cipher, { projectId: p.projectId, action: "park", who: owner });
    await hears(p.projectId);
  });

  it("a version or review of a stage document notifies its project; a thread does not", async () => {
    const p = await project();
    await notifyDocumentChange(db, p.documentId, "thread");
    await sleep(400);
    expect(heard.filter((e) => e.projectId === p.projectId)).toEqual([]);
    await notifyDocumentChange(db, p.documentId, "version");
    await hears(p.projectId);
  });

  it("a document made in a stage's set notifies the project", async () => {
    const p = await project();
    await createDocument(db, cipher, { ownerId: owner, title: "New", markdown: "# n\n", setId: p.setId });
    await hears(p.projectId);
  });

  it("a document taken out of a stage's set notifies the project", async () => {
    const p = await project();
    const second = await createDocument(db, cipher, {
      ownerId: owner,
      title: "Two",
      markdown: "# 2\n",
      setId: p.setId,
    });
    await hears(p.projectId);
    heard = [];
    await removeFromSet(db, { documentId: second.id, viewer: { kind: "principal", principalId: owner } });
    await hears(p.projectId);
  });

  it("the Update marker set and cleared (Not needed) notifies the project", async () => {
    const p = await project();
    const laterSet = (await db.documentSet.create({ data: { agentId, ownerId: owner } })).id;
    const later = await db.stage.create({
      data: { projectId: p.projectId, position: 1, label: "Build", setId: laterSet },
    });
    const event = await db.documentReviewEvent.create({
      data: { documentId: p.documentId, kind: "revised", fromState: "approved", toState: "draft", versionNumber: 1 },
    });
    expect(await markLaterStages(db, [event.id])).toBe(1);
    await hears(p.projectId);
    heard = [];
    await dismissStageUpdate(db, { stageId: later.id, who: owner });
    await hears(p.projectId);
  });

  it("setting and clearing a parent notifies the child, the new parent and the old one", async () => {
    const a = await project();
    const b = await project();
    const child = await project();
    await setProjectParent(db, { projectId: child.projectId, parent: a.projectId, who: owner });
    await hears(child.projectId);
    await hears(a.projectId);
    heard = [];
    await setProjectParent(db, { projectId: child.projectId, parent: b.projectId, who: owner });
    await hears(a.projectId);
    await hears(b.projectId);
    heard = [];
    await setProjectParent(db, { projectId: child.projectId, parent: null, who: owner });
    await hears(b.projectId);
  });
});
