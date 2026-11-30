/**
 * delete_agent's data change against real PostgreSQL: hard delete for an agent
 * with no runs (its non-cascading attachments go first), soft delete for one
 * with runs, refusal while a run is active. Every row starts with PREFIX.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "./db.js";
import { AgentRunInProgressError, deleteAgentInTx } from "./agent-delete.js";

const db = createPrismaClient();
const PREFIX = "adel-";
const suffix = randomUUID();
const id = (name: string) => `${PREFIX}${name}-${suffix}`;
const ownerId = id("owner");

async function cleanup(): Promise<void> {
  const where = { startsWith: PREFIX };
  const agent = { OR: [{ id: where }, { name: where }] };
  await db.run.deleteMany({ where: { agent } });
  await db.agentTool.deleteMany({ where: { agent } });
  await db.agentSecret.deleteMany({ where: { agent } });
  await db.agentDatastore.deleteMany({ where: { agent } });
  await db.webhook.deleteMany({ where: { agent } });
  await db.agentSubAgent.deleteMany({ where: { OR: [{ parent: agent }, { child: agent }] } });
  await db.document.deleteMany({ where: { title: where } });
  await db.resourceGrant.deleteMany({ where: { resourceId: where } });
  await db.agent.deleteMany({ where: agent });
  await db.tool.deleteMany({ where: { name: where } });
  await db.secret.deleteMany({ where: { name: where } });
  await db.datastore.deleteMany({ where: { name: where } });
  await db.budgetGroup.deleteMany({ where: { name: where } });
  await db.principal.deleteMany({ where: { id: where } });
}

async function agentWithLinks(name: string): Promise<string> {
  const agentId = id(name);
  await db.agent.create({
    data: { id: agentId, name: agentId, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, scheduleEnabled: true },
  });
  const tool = await db.tool.create({
    data: { name: id(`${name}-tool`), description: "t", paramsZod: "z.object({})", jsonSchema: {}, code: "x", ownerId },
  });
  await db.agentTool.create({ data: { agentId, toolId: tool.id } });
  await db.secret.create({ data: { name: id(`${name}-secret`), ciphertext: "x", keyId: "k", ownerId } });
  const secret = await db.secret.findFirstOrThrow({ where: { name: id(`${name}-secret`) } });
  await db.agentSecret.create({ data: { agentId, secretId: secret.id, boundName: "token" } });
  const datastore = await db.datastore.create({ data: { name: id(`${name}-ds`), ownerId } });
  await db.agentDatastore.create({ data: { agentId, datastoreId: datastore.id, boundName: "kb" } });
  await db.webhook.create({ data: { agentId, secretHash: "h", ownerId } });
  await db.resourceGrant.create({
    data: {
      resourceType: "agent",
      resourceId: agentId,
      granteeKind: "everyone",
      granteeKey: "everyone",
      level: "read",
    },
  });
  return agentId;
}

const remove = (agentId: string) =>
  db.$transaction(async (tx) => {
    const row = await tx.agent.findUniqueOrThrow({ where: { id: agentId }, select: { id: true, name: true } });
    return deleteAgentInTx(tx, row);
  });

describe.skipIf(!process.env.DATABASE_URL)("deleteAgentInTx (PostgreSQL)", () => {
  beforeAll(async () => {
    await cleanup();
    await db.principal.create({ data: { id: ownerId, subject: ownerId } });
  });
  afterAll(async () => {
    await cleanup();
    await db.$disconnect();
  });

  it("hard-deletes an agent with no runs, its tool, secret, datastore and webhook links included", async () => {
    const agentId = await agentWithLinks("hard");
    expect(await remove(agentId)).toEqual({ soft: false });
    expect(await db.agent.count({ where: { id: agentId } })).toBe(0);
    expect(await db.webhook.count({ where: { agentId } })).toBe(0);
  });

  it("soft-deletes an agent with runs: renamed, schedule off, links gone, runs, budget group and history kept", async () => {
    const group = await db.budgetGroup.create({ data: { name: id("group") } });
    const agentId = await agentWithLinks("soft");
    await db.agent.update({ where: { id: agentId }, data: { budgetGroupId: group.id } });
    const child = id("child");
    await db.agent.create({
      data: { id: child, name: child, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
    await db.agentSubAgent.create({ data: { parentAgentId: agentId, childAgentId: child, boundName: "helper" } });
    const doc = await db.document.create({ data: { title: id("doc"), ownerId, agentId } });
    await db.run.create({ data: { agentId, status: "succeeded" } });

    expect(await remove(agentId)).toEqual({ soft: true });

    const row = await db.agent.findUniqueOrThrow({ where: { id: agentId } });
    expect(row.deletedAt).toBeInstanceOf(Date);
    expect(row.scheduleEnabled).toBe(false);
    expect(row.name).toBe(`${agentId} (deleted ${agentId})`);
    expect(row.budgetGroupId).toBe(group.id);
    expect(await db.run.count({ where: { agentId } })).toBe(1);
    for (const count of [
      db.agentTool.count({ where: { agentId } }),
      db.agentSecret.count({ where: { agentId } }),
      db.agentDatastore.count({ where: { agentId } }),
      db.webhook.count({ where: { agentId } }),
      db.agentSubAgent.count({ where: { parentAgentId: agentId } }),
      db.resourceGrant.count({ where: { resourceId: agentId } }),
    ]) {
      expect(await count).toBe(0);
    }
    expect((await db.document.findUniqueOrThrow({ where: { id: doc.id } })).agentId).toBeNull();

    // The original name is free again.
    await db.agent.create({
      data: { id: id("reborn"), name: agentId, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
  });

  it("refuses while a run is active and changes nothing", async () => {
    const agentId = await agentWithLinks("busy");
    const run = await db.run.create({ data: { agentId, status: "running" } });
    await expect(remove(agentId)).rejects.toEqual(new AgentRunInProgressError(run.id));
    const row = await db.agent.findUniqueOrThrow({ where: { id: agentId } });
    expect(row.deletedAt).toBeNull();
    expect(await db.agentTool.count({ where: { agentId } })).toBe(1);
  });
});
