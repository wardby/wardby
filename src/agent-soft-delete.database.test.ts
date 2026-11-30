/**
 * End to end against real PostgreSQL: delete_agent soft-deletes an agent with
 * runs, and then it does not exist for any MCP tool, the MCP prompt list,
 * the scheduler, dispatch or the admin viewer, while its spend still counts
 * (spec Decision 1). Also the hard path for an agent with no runs.
 * Every row starts with PREFIX. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "./core/db.js";
import { dispatchRun } from "./core/dispatch.js";
import { findDueCandidates } from "./core/scheduler.js";
import { createRun } from "./core/runner.js";
import type { McpRequestContext } from "./mcp/context.js";
import { McpError } from "./mcp/errors.js";
import type { WardbyMcpServer } from "./mcp/server.js";
import { registerAgentTools } from "./mcp/tools/agents.js";
import { registerAgentLinkTools } from "./mcp/tools/agent-links.js";
import { registerAgentPromptVersionTools } from "./mcp/tools/agent-prompt-versions.js";
import { registerBudgetGroupTools } from "./mcp/tools/budget-groups.js";
import { registerCostReportTools } from "./mcp/tools/cost-report.js";
import { registerGrantTools } from "./mcp/tools/grants.js";
import { registerMemoryTools } from "./mcp/tools/memory.js";
import { registerRunTools } from "./mcp/tools/runs.js";
import { registerSchedulingTools } from "./mcp/tools/scheduling.js";
import { registerSubAgentTools } from "./mcp/tools/subagents.js";
import { registerTriggerTool } from "./mcp/tools/trigger.js";
import type { Executor } from "./providers/executor/types.js";

const db = createPrismaClient();
const PREFIX = "asde-";
const suffix = randomUUID();
const id = (name: string) => `${PREFIX}${name}-${suffix}`;
const ownerId = id("owner");
const noopExecutor: Executor = { async start() {}, async stop() {} };

type Handler = (args: never, ctx: McpRequestContext) => Promise<{ content: { text: string }[] }>;
const handlers = new Map<string, Handler>();
const mcp = {
  registerTool: (spec: { name: string; handler: Handler }) => handlers.set(spec.name, spec.handler),
  registerRequestHandler: () => undefined,
} as unknown as WardbyMcpServer;
for (const register of [
  registerAgentTools,
  registerAgentLinkTools,
  registerAgentPromptVersionTools,
  registerBudgetGroupTools,
  registerCostReportTools,
  registerGrantTools,
  registerMemoryTools,
  registerRunTools,
  registerSchedulingTools,
  registerSubAgentTools,
  registerTriggerTool,
]) {
  register(mcp);
}

function ctx(operator = false): McpRequestContext {
  return {
    principal: { id: ownerId, subject: ownerId, createdAt: new Date() },
    scopes: new Set(["agents:read", "agents:write", "agents:execute", "budget_groups:write", "admin:view"]),
    roles: ["admin"],
    canonicalUri: "https://host/mcp",
    providers: {} as McpRequestContext["providers"],
    db,
    operator,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
}

async function call(name: string, args: Record<string, unknown>, operator = false): Promise<unknown> {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`no handler for ${name}`);
  const result = await handler(args as never, ctx(operator));
  return JSON.parse(result.content[0].text);
}

async function notFound(name: string, args: Record<string, unknown>, operator = false): Promise<McpError> {
  try {
    await call(name, args, operator);
  } catch (err) {
    return err as McpError;
  }
  throw new Error(`${name} did not fail`);
}

async function cleanup(): Promise<void> {
  const where = { startsWith: PREFIX };
  const agent = { OR: [{ id: where }, { name: where }] };
  await db.run.deleteMany({ where: { agent } });
  await db.agentTool.deleteMany({ where: { agent } });
  await db.webhook.deleteMany({ where: { agent } });
  await db.agentSubAgent.deleteMany({ where: { OR: [{ parent: agent }, { child: agent }] } });
  await db.resourceGrant.deleteMany({ where: { resourceId: where } });
  await db.agent.deleteMany({ where: agent });
  await db.tool.deleteMany({ where: { name: where } });
  await db.budgetGroup.deleteMany({ where: { name: where } });
  await db.principal.deleteMany({ where: { id: where } });
}

describe.skipIf(!process.env.DATABASE_URL)("agent soft delete across every surface (PostgreSQL)", () => {
  const a = id("a");
  const b = id("b");
  let groupId = "";
  let runId = "";

  beforeAll(async () => {
    await cleanup();
    await db.principal.create({ data: { id: ownerId, subject: ownerId } });
    groupId = (await db.budgetGroup.create({ data: { name: id("group"), ownerId, monthlyBudgetUsd: "100" } })).id;
    const base = { systemPrompt: "t", model: "gpt-4o", budgetUsd: 1, ownerId, budgetGroupId: groupId };
    await db.agent.create({ data: { ...base, id: a, name: a, schedule: "* * * * *", scheduleEnabled: true } });
    await db.agent.create({ data: { ...base, id: b, name: b } });
    await db.agentSubAgent.create({ data: { parentAgentId: b, childAgentId: a, boundName: "helper" } });
    await db.webhook.create({ data: { agentId: a, secretHash: "h", ownerId } });
    runId = (await db.run.create({ data: { agentId: a, status: "succeeded", costUsd: "4", startedAt: new Date() } }))
      .id;
    await db.run.create({ data: { agentId: a, status: "succeeded", costUsd: "1", startedAt: new Date() } });

    expect(await call("delete_agent", { id: a })).toEqual({ deleted: a, softDeleted: true });
  });

  afterAll(async () => {
    await cleanup();
    await db.$disconnect();
  });

  it.each([false, true])("every MCP tool answers not found (operator: %s)", async (operator) => {
    for (const [name, args] of [
      ["get_agent", { id: a }],
      ["update_agent", { id: a, budgetUsd: 2 }],
      ["delete_agent", { id: a }],
      ["trigger_agent", { agentId: a }],
      ["set_schedule", { agentId: a, schedule: "0 6 * * *", timezone: "UTC" }],
      ["disable_schedule", { agentId: a }],
      ["list_subagents", { agentId: a }],
      ["grant_access", { resourceType: "agent", resourceId: a, grantee: { subject: ownerId }, level: "read" }],
      ["list_access", { resourceType: "agent", resourceId: a }],
      ["get_agent_memory", { agentId: a, key: "k" }],
      ["list_agent_prompt_versions", { agentId: a }],
      ["get_run", { runId }],
    ] as const) {
      const err = await notFound(name, args, operator);
      expect(err.httpStatus, `${name}: ${err.message}`).toBe(404);
    }
  });

  it("listings leave it out", async () => {
    const ids = (rows: unknown) => (rows as { id: string }[]).map((r) => r.id);
    expect(ids(await call("list_agents", {}))).not.toContain(a);
    expect(ids(await call("list_agents", { all: true }))).not.toContain(a);
    expect(ids(((await call("list_agent_links", { all: true }, true)) as { agents: unknown }).agents)).not.toContain(a);
    const subs = (await call("list_subagents", { agentId: b })) as { children: unknown[]; parents: unknown[] };
    expect(subs.children).toEqual([]);
    const group = (await call("get_budget_group", { id: groupId })) as { agents: { id: string }[] };
    expect(group.agents.map((g) => g.id)).toEqual([b]);
  });

  it("nothing can start a run for it", async () => {
    const due = await findDueCandidates(db, new Date(Date.now() + 3_600_000));
    expect(due.map((d) => d.id)).not.toContain(a);
    await expect(dispatchRun({ db, executor: noopExecutor, agentId: a })).rejects.toThrow(/Unknown agent/);
    await expect(createRun(db as never, `${a} (deleted ${a})`)).rejects.toThrow(/Unknown agent/);
    expect(await db.run.count({ where: { agentId: a } })).toBe(2);
    expect(await db.webhook.count({ where: { agentId: a } })).toBe(0);
  });

  it("its spend still counts", async () => {
    const report = (await call("cost_report", {})) as {
      totals: { costUsd: string };
      unattributed: { costUsd: string };
    };
    expect(Number(report.totals.costUsd) + Number(report.unattributed.costUsd)).toBeGreaterThanOrEqual(5);
    const group = (await call("get_budget_group", { id: groupId })) as {
      spend: { period: string; spentUsd: number }[];
    };
    expect(group.spend.find((p) => p.period === "month")?.spentUsd).toBe(5);
  });

  it("its name is free again", async () => {
    const created = (await call("create_agent", {
      name: a,
      systemPrompt: "t",
      model: "gpt-4o",
      budgetUsd: 1,
    })) as { id: string };
    expect(created.id).not.toBe(a);
  });

  it("an agent with no runs is deleted outright, attachments and webhook included", async () => {
    const c = id("c");
    await db.agent.create({ data: { id: c, name: c, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    const tool = await db.tool.create({
      data: { name: id("tool"), description: "t", paramsZod: "z.object({})", jsonSchema: {}, code: "x", ownerId },
    });
    await db.agentTool.create({ data: { agentId: c, toolId: tool.id } });
    await db.webhook.create({ data: { agentId: c, secretHash: "h", ownerId } });
    expect(await call("delete_agent", { id: c })).toEqual({ deleted: c });
    expect(await db.agent.count({ where: { id: c } })).toBe(0);
  });
});
