/**
 * Runtime paths for a soft-deleted agent against real PostgreSQL: no run can
 * start (dispatchRun, scheduler, createRun by name), secrets do not resolve,
 * and budget-group spend still counts its runs (the spend exception).
 * Every row starts with PREFIX.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "./db.js";
import { dispatchRun } from "./dispatch.js";
import { findDueCandidates } from "./scheduler.js";
import { createRun } from "./runner.js";
import { buildSecretsAccessor } from "./secrets.js";
import { computeGroupSpend } from "./budget-groups.js";
import type { Executor } from "../providers/executor/types.js";

const db = createPrismaClient();
const PREFIX = "asdr-";
const suffix = randomUUID();
const id = (name: string) => `${PREFIX}${name}-${suffix}`;
const ownerId = id("owner");
const noopExecutor: Executor = { async start() {}, async stop() {} };
const cipher = {
  encrypt: async (value: string) => ({ ciphertext: value, keyId: "k" }),
  decrypt: async (ciphertext: string) => ciphertext,
} as never;

async function cleanup(): Promise<void> {
  const where = { startsWith: PREFIX };
  const agent = { OR: [{ id: where }, { name: where }] };
  await db.run.deleteMany({ where: { agent } });
  await db.agentSecret.deleteMany({ where: { agent } });
  await db.agent.deleteMany({ where: agent });
  await db.secret.deleteMany({ where: { name: where } });
  await db.budgetGroup.deleteMany({ where: { name: where } });
  await db.principal.deleteMany({ where: { id: where } });
}

async function deletedAgent(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const agentId = id(name);
  await db.agent.create({
    data: {
      id: agentId,
      name: `${agentId} (deleted ${agentId})`,
      systemPrompt: "t",
      model: "t",
      budgetUsd: 1,
      ownerId,
      deletedAt: new Date(),
      ...extra,
    },
  });
  return agentId;
}

describe.skipIf(!process.env.DATABASE_URL)("soft-deleted agent at runtime (PostgreSQL)", () => {
  beforeAll(async () => {
    await cleanup();
    await db.principal.create({ data: { id: ownerId, subject: ownerId } });
  });
  afterAll(async () => {
    await cleanup();
    await db.$disconnect();
  });

  it("dispatchRun refuses it as an unknown agent and creates no run", async () => {
    const agentId = await deletedAgent("dispatch");
    await expect(dispatchRun({ db, executor: noopExecutor, agentId })).rejects.toThrow(`Unknown agent "${agentId}".`);
    expect(await db.run.count({ where: { agentId } })).toBe(0);
  });

  it("the scheduler never picks it, even with a due schedule left on", async () => {
    const agentId = await deletedAgent("scheduled", { schedule: "* * * * *", scheduleEnabled: true });
    const due = await findDueCandidates(db, new Date());
    expect(due.map((a) => a.id)).not.toContain(agentId);
  });

  it("createRun cannot find it by its stored name", async () => {
    const agentId = await deletedAgent("by-name");
    await expect(createRun(db as never, `${agentId} (deleted ${agentId})`)).rejects.toThrow(/Unknown agent/);
  });

  it("its secrets do not resolve", async () => {
    const agentId = await deletedAgent("secrets");
    const secret = await db.secret.create({ data: { name: id("secret"), ciphertext: "v", keyId: "k", ownerId } });
    await db.agentSecret.create({ data: { agentId, secretId: secret.id, boundName: "token" } });
    expect(await buildSecretsAccessor(agentId, cipher, db).get("token")).toBeUndefined();
  });

  it("budget-group spend still counts its runs", async () => {
    const group = await db.budgetGroup.create({ data: { name: id("group"), monthlyBudgetUsd: 100 } });
    const agentId = await deletedAgent("spender", { budgetGroupId: group.id });
    await db.run.create({ data: { agentId, status: "succeeded", costUsd: 7, startedAt: new Date() } });
    const members = await db.agent.findMany({
      where: { budgetGroupId: group.id },
      select: { id: true, budgetUsd: true },
    });
    const spend = await computeGroupSpend(db, group, members, new Date());
    expect(spend.find((p) => p.period === "month")?.spentUsd).toBe(7);
  });
});
