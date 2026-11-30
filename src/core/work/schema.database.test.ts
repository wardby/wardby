/**
 * Work index schema against real PostgreSQL: a link names exactly one of a set or a document.
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";

describe.skipIf(!process.env.DATABASE_URL)("work index schema (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const s = randomUUID();
  let ownerId: string;
  let agentId: string;
  let setId: string;
  let documentId: string;
  let workItemId: string;

  beforeAll(async () => {
    const owner = await db.principal.create({ data: { subject: `wi-owner-${s}` } });
    ownerId = owner.id;
    agentId = `wi-agent-${s}`;
    await db.agent.create({
      data: { id: agentId, name: agentId, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
    setId = (await db.documentSet.create({ data: { agentId, ownerId } })).id;
    documentId = (await db.document.create({ data: { title: "t", ownerId } })).id;
    workItemId = (await db.workItem.create({ data: { provider: "jira", key: `W-${s}`, scopeKey: "W" } })).id;
  });

  afterAll(async () => {
    await db.workItem.deleteMany({ where: { id: workItemId } });
    await db.document.deleteMany({ where: { id: documentId } });
    await db.documentSet.deleteMany({ where: { id: setId } });
    await db.agent.deleteMany({ where: { id: agentId } });
    await db.principal.deleteMany({ where: { id: ownerId } });
    await db.$disconnect();
  });

  it("a link names exactly one of a set or a document", async () => {
    await expect(db.workIssueLink.create({ data: { workItemId, source: "person" } })).rejects.toThrow();
    await expect(
      db.workIssueLink.create({ data: { workItemId, source: "person", setId, documentId } }),
    ).rejects.toThrow();
    await db.workIssueLink.create({ data: { workItemId, source: "person", setId } });
    await db.workIssueLink.create({ data: { workItemId, source: "person", documentId } });
  });

  it("the same issue links a set only once, and deleting the issue removes its links", async () => {
    await expect(db.workIssueLink.create({ data: { workItemId, source: "run", setId } })).rejects.toThrow();
    await db.issueDocumentsBlock.create({ data: { workItemId, agentId } });
    await db.workItem.delete({ where: { id: workItemId } });
    expect(await db.workIssueLink.count({ where: { workItemId } })).toBe(0);
    expect(await db.issueDocumentsBlock.count({ where: { workItemId } })).toBe(0);
  });
});
