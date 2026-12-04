import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { identityCipher } from "../../native-worker/fixtures.test-support.js";
import type { McpProviders } from "../context.js";
import { buildMcpServer } from "../server.js";
import { SCOPES_SUPPORTED } from "../auth/resource-server.js";
import { registerToolAuthoringTools } from "./tools.js";
import { registerToolVersionTools } from "./tool-versions.js";

const db = createPrismaClient();
const toolIds: string[] = [];
const agentIds: string[] = [];
const principalIds: string[] = [];
const CANONICAL = "https://host/mcp";

type Result = { isError?: boolean; content: { text: string }[] };

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `tv-${randomUUID()}` } });
  principalIds.push(p.id);
  return p;
}

async function agent(ownerId: string) {
  const a = await db.agent.create({
    data: { name: `tv-${randomUUID()}`, systemPrompt: "p", model: "gpt-5.6-luna", budgetUsd: 1, ownerId },
  });
  agentIds.push(a.id);
  return a;
}

async function connect(who: Principal) {
  const providers = { secrets: identityCipher } as unknown as McpProviders;
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL } });
  mcp.setFixedContext({
    principal: who,
    scopes: new Set(SCOPES_SUPPORTED),
    roles: [],
    canonicalUri: CANONICAL,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  });
  registerToolAuthoringTools(mcp);
  registerToolVersionTools(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.callTool({ name, arguments: args })) as Result;
  return {
    call,
    json: async (name: string, args: Record<string, unknown>) => {
      const result = await call(name, args);
      if (result.isError) throw new Error(result.content[0].text);
      return JSON.parse(result.content[0].text);
    },
    close: () => client.close(),
  };
}

describe.skipIf(!process.env.DATABASE_URL)("tool version tools (PostgreSQL)", () => {
  let owner: Principal;
  let user: Principal;
  let stranger: Principal;

  beforeAll(async () => {
    owner = await principal();
    user = await principal();
    stranger = await principal();
  });

  afterAll(async () => {
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: toolIds } } });
    await db.agentTool.deleteMany({ where: { toolId: { in: toolIds } } });
    await db.tool.deleteMany({ where: { id: { in: toolIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  async function createTool(mcp: Awaited<ReturnType<typeof connect>>) {
    const tool = await mcp.json("create_tool", {
      name: `tv_${randomUUID().slice(0, 8)}`,
      description: "first",
      paramsZod: "z.object({})",
      code: "return 'one';",
    });
    toolIds.push(tool.id);
    return tool;
  }

  it("records create and update, lists without code, and restores as a new version", async () => {
    const mcp = await connect(owner);
    const tool = await createTool(mcp);
    expect(tool.version).toBe(1);
    const updated = await mcp.json("update_tool", { toolId: tool.id, code: "return 'two';", summary: "second" });
    expect(updated.version).toBe(2);
    // The same code again changes nothing, so no version.
    expect((await mcp.json("update_tool", { toolId: tool.id, code: "return 'two';" })).version).toBe(2);

    const listed = await mcp.json("list_tool_versions", { toolId: tool.id });
    expect(listed.versions.map((v: { number: number; via: string }) => [v.number, v.via])).toEqual([
      [2, "update"],
      [1, "create"],
    ]);
    expect(listed.versions[0]).toMatchObject({ summary: "second", changed: ["code"], createdById: owner.id });
    expect(JSON.stringify(listed)).not.toContain("return 'two'");

    const got = await mcp.json("get_tool_version", { toolId: tool.id, versionNumber: 1 });
    expect(got).toMatchObject({ number: 1, code: "return 'one';", paramsZod: "z.object({})", description: "first" });

    const stale = await mcp.call("restore_tool_version", { toolId: tool.id, versionNumber: 1, baseNumber: 1 });
    expect(stale.isError).toBe(true);
    expect(stale.content[0].text).toMatch(/tool_version_conflict/);
    const latest = await mcp.call("restore_tool_version", { toolId: tool.id, versionNumber: 2 });
    expect(latest.isError).toBe(true);
    expect(latest.content[0].text).toMatch(/tool_version_is_latest/);

    const restored = await mcp.json("restore_tool_version", { toolId: tool.id, versionNumber: 1, baseNumber: 2 });
    expect(restored).toMatchObject({ toolId: tool.id, restored: 1, version: 3 });
    const live = await db.tool.findUniqueOrThrow({ where: { id: tool.id } });
    expect(live).toMatchObject({ code: "return 'one';", healthCheckedAt: null });
    const after = await mcp.json("list_tool_versions", { toolId: tool.id, limit: 1 });
    expect(after.versions[0]).toMatchObject({ number: 3, via: "restore", summary: "Restored v1", changed: ["code"] });
    await mcp.close();
  });

  it("restores while attached to another owner's agent, keeping every grant", async () => {
    const mcp = await connect(owner);
    const tool = await createTool(mcp);
    await mcp.json("update_tool", { toolId: tool.id, code: "return 'two';" });
    const mine = await agent(owner.id);
    const theirs = await agent(user.id);
    await db.agentTool.create({ data: { agentId: mine.id, toolId: tool.id, capabilitiesGrantedById: owner.id } });
    await db.agentTool.create({ data: { agentId: theirs.id, toolId: tool.id, capabilitiesGrantedById: user.id } });

    // update_tool keeps refusing.
    const refused = await mcp.call("update_tool", { toolId: tool.id, code: "return 'three';" });
    expect(refused.isError).toBe(true);

    const restored = await mcp.json("restore_tool_version", { toolId: tool.id, versionNumber: 1 });
    expect(restored).toMatchObject({ version: 3 });
    expect(restored).not.toHaveProperty("consentCleared");
    const grants = await db.agentTool.findMany({
      where: { toolId: tool.id },
      select: { agentId: true, capabilitiesGrantedById: true },
    });
    expect(grants.find((g) => g.agentId === mine.id)?.capabilitiesGrantedById).toBe(owner.id);
    expect(grants.find((g) => g.agentId === theirs.id)?.capabilitiesGrantedById).toBe(user.id);
    await mcp.close();
  });

  it("lists to a grantee without code, refuses their restore, and hides the tool from a stranger", async () => {
    const o = await connect(owner);
    const tool = await createTool(o);
    await o.close();
    await db.resourceGrant.create({
      data: {
        resourceType: "tool",
        resourceId: tool.id,
        granteeKind: "principal",
        granteePrincipalId: user.id,
        granteeKey: `principal:${user.id}`,
        level: "use",
      },
    });
    const u = await connect(user);
    const listed = await u.json("list_tool_versions", { toolId: tool.id });
    expect(listed.versions).toHaveLength(1);
    expect(listed.versions[0]).not.toHaveProperty("codeChars");
    expect(listed.versions[0]).not.toHaveProperty("changed");
    const got = await u.json("get_tool_version", { toolId: tool.id, versionNumber: 1 });
    expect(got).toMatchObject({ number: 1, description: "first" });
    expect(got).not.toHaveProperty("code");
    expect(got).not.toHaveProperty("paramsZod");
    const denied = await u.call("restore_tool_version", { toolId: tool.id, versionNumber: 1 });
    expect(denied.isError).toBe(true);
    await u.close();

    const s = await connect(stranger);
    const hidden = await s.call("list_tool_versions", { toolId: tool.id });
    expect(hidden.isError).toBe(true);
    expect(hidden.content[0].text).toMatch(/not found/);
    await s.close();
  });
});
