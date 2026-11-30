import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { SHIPPED_CATALOG } from "../../providers/llm/catalog-shipped.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerAgentTools } from "./agents.js";
import { registerSolutionGroupTools } from "./solution-groups.js";

const CANONICAL = "https://wardby.example/mcp";
const db = createPrismaClient();
const principalIds: string[] = [];

type Call = (name: string, a?: Record<string, unknown>) => Promise<{ isError: boolean; text: string }>;

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `sg-${randomUUID()}` } });
  principalIds.push(p.id);
  return p;
}

async function connect(p: Principal, extra: Partial<McpRequestContext> = {}): Promise<Call> {
  const providers = {} as unknown as McpProviders;
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL } });
  const ctx: McpRequestContext = {
    principal: p,
    scopes: new Set(["agents:read", "agents:write"]),
    roles: [],
    canonicalUri: CANONICAL,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
    ...extra,
  };
  mcp.setFixedContext(ctx);
  registerSolutionGroupTools(mcp);
  registerAgentTools(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return async (name, a = {}) => {
    const result = (await client.callTool({ name, arguments: a })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    return { isError: Boolean(result.isError), text: result.content[0].text };
  };
}

const teamIds: string[] = [];
async function team(): Promise<{ principalId: string }> {
  const p = await principal();
  const t = await db.team.create({ data: { name: `sg-team-${randomUUID()}`, principalId: p.id } });
  teamIds.push(t.id);
  return { principalId: p.id };
}
const err = (r: { isError: boolean; text: string }) => {
  expect(r.isError).toBe(true);
  return r.text;
};

const ok = (r: { isError: boolean; text: string }) => {
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text);
};

afterAll(async () => {
  await db.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
  await db.team.deleteMany({ where: { id: { in: teamIds } } });
  await db.solutionGroup.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.agent.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.skill.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.principal.deleteMany({ where: { id: { in: principalIds } } });
  await db.$disconnect();
});

describe.skipIf(!process.env.DATABASE_URL)("solution group tools (PostgreSQL)", () => {
  it("groups members of several kinds, in several groups, and cleans up when a member is deleted", async () => {
    const owner = await principal();
    const call = await connect(owner);
    const agent = await db.agent.create({
      data: {
        name: `sg-agent-${randomUUID()}`,
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        ownerId: owner.id,
      },
    });
    const skill = await db.skill.create({
      data: {
        ownerId: owner.id,
        name: `sg-skill-${randomUUID()}`,
        sourceUrl: "https://github.com/a/b",
        commitSha: "0".repeat(40),
      },
    });
    const model = SHIPPED_CATALOG[0];
    const bug = ok(await call("create_solution_group", { name: `Bug fixer ${randomUUID()}` }));
    const other = ok(await call("create_solution_group", { name: `Other ${randomUUID()}` }));

    for (const g of [bug.id, other.id]) {
      ok(await call("add_solution_group_member", { groupId: g, type: "agent", key: agent.id }));
    }
    const add = { groupId: bug.id };
    ok(await call("add_solution_group_member", { ...add, type: "skill", key: skill.id }));
    ok(await call("add_solution_group_member", { ...add, type: "skill", key: skill.id })); // idempotent
    ok(await call("add_solution_group_member", { ...add, type: "model", key: `${model.provider}:${model.modelId}` }));
    ok(await call("add_solution_group_member", { ...add, type: "image", key: "registry.example/worker@sha256:abc" }));

    const got = ok(await call("get_solution_group", { id: bug.id }));
    expect(got.members.map((m: { type: string }) => m.type).sort()).toEqual(["agent", "image", "model", "skill"]);
    const listed = ok(await call("list_solution_groups"));
    expect(listed.find((g: { id: string }) => g.id === bug.id).memberCounts).toMatchObject({ agent: 1, skill: 1 });

    expect((await call("add_solution_group_member", { ...add, type: "agent", key: "nope" })).isError).toBe(true);
    expect((await call("add_solution_group_member", { ...add, type: "model", key: "bad key" })).isError).toBe(true);
    expect((await call("create_solution_group", { name: bug.name })).isError).toBe(true);

    ok(await call("delete_agent", { id: agent.id }));
    for (const g of [bug.id, other.id]) {
      const after = ok(await call("get_solution_group", { id: g }));
      expect(after.members.some((m: { type: string }) => m.type === "agent")).toBe(false);
    }
    expect(await db.solutionGroupMember.count({ where: { memberType: "agent", memberKey: agent.id } })).toBe(0);

    ok(
      await call("remove_solution_group_member", { ...add, type: "image", key: "registry.example/worker@sha256:abc" }),
    );
    ok(await call("delete_solution_group", { id: bug.id }));
    expect(await db.skill.count({ where: { id: skill.id } })).toBe(1); // members survive their group
    expect(await db.solutionGroupMember.count({ where: { groupId: bug.id } })).toBe(0);
  });

  it("hides a group from, and refuses writes by, another principal", async () => {
    const group = ok(
      await (
        await connect(await principal())
      )("create_solution_group", { name: `Mine ${randomUUID()}` }),
    );
    const stranger = await connect(await principal());
    expect((await stranger("get_solution_group", { id: group.id })).isError).toBe(true);
    expect((await stranger("delete_solution_group", { id: group.id })).isError).toBe(true);
    expect(ok(await stranger("list_solution_groups")).some((g: { id: string }) => g.id === group.id)).toBe(false);
  });

  it("can be owned by the caller, a team they belong to, or (admins) any principal", async () => {
    const me = await principal();
    const colleague = await principal();
    const stranger = await principal();
    const t = await team();
    const call = await connect(me, { actsFor: [me.id, t.principalId] });
    const mate = await connect(colleague, { actsFor: [colleague.id, t.principalId] });
    const outsider = await connect(stranger);
    const name = `Own ${randomUUID()}`;

    expect(ok(await call("create_solution_group", { name })).ownerId).toBe(me.id);
    const g = ok(await call("create_solution_group", { name, ownerId: t.principalId }));
    expect(g.ownerId).toBe(t.principalId); // same name under a different owner is fine
    expect(err(await call("create_solution_group", { name, ownerId: t.principalId }))).toMatch(/already has/);
    expect(err(await call("create_solution_group", { name, ownerId: stranger.id }))).toMatch(/only give/);
    expect(err(await call("create_solution_group", { name, ownerId: null as unknown as string }))).toMatch(/Invalid/);

    expect(ok(await mate("get_solution_group", { id: g.id })).id).toBe(g.id);
    ok(await mate("add_solution_group_member", { groupId: g.id, type: "image", key: "img:1" }));
    ok(await mate("update_solution_group", { id: g.id, description: "shared" }));
    err(await outsider("get_solution_group", { id: g.id }));

    expect(ok(await mate("update_solution_group", { id: g.id, ownerId: colleague.id })).ownerId).toBe(colleague.id);
    err(await call("get_solution_group", { id: g.id })); // no longer the team's
    expect(ok(await mate("update_solution_group", { id: g.id, ownerId: t.principalId })).ownerId).toBe(t.principalId);

    const admin = await connect(await principal(), { operator: true });
    expect(ok(await admin("update_solution_group", { id: g.id, ownerId: stranger.id })).ownerId).toBe(stranger.id);
    expect(err(await admin("update_solution_group", { id: g.id, ownerId: "no-such" }))).toMatch(/No principal/);
  });
});
