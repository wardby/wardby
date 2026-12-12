/**
 * The create tools take an optional ownerId, checked like create_solution_group's: omitted is the
 * caller, a team the caller belongs to owns the resource, any other principal is refused. Against
 * real PostgreSQL; fake values only. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal, Team } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { addMember, createTeam, type TeamActor } from "../../core/teams/teams.js";
import { resolveStanding } from "../../core/teams/standing.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerAgentTools } from "./agents.js";
import { registerBudgetGroupTools } from "./budget-groups.js";
import { registerDatastoreTools } from "./datastore.js";
import { registerSecretsTools } from "./secrets.js";

const db = createPrismaClient();
const s = randomUUID().slice(0, 8);
const principalIds: string[] = [];
const teamIds: string[] = [];
const FAKE_VALUE = "fake-create-owner-value";
const cipher = { keyId: () => "k", encrypt: async (v: string) => v, decrypt: async (v: string) => v };

async function principal(label: string): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `co-${label}-${s}` } });
  principalIds.push(p.id);
  return p;
}

async function team(label: string, member: Principal): Promise<Team> {
  const admin: TeamActor = { principalId: member.id, roles: new Set(["admin"]) };
  const created = await createTeam(db, admin, { name: `co-${label}-${s}` });
  teamIds.push(created.id);
  principalIds.push(created.principalId);
  await addMember(db, admin, created.id, member.id).catch(() => undefined);
  return created;
}

async function connect(who: Principal) {
  const standing = await resolveStanding(db, who.id);
  const providers = { secrets: cipher } as unknown as McpProviders;
  const canonicalUri = "https://host/mcp";
  const ctx: McpRequestContext = {
    principal: who,
    scopes: new Set(["wardby:write", "secrets:write", "budget_groups:write", "datastore:write", "agents:write"]),
    roles: [...standing.roles],
    actsFor: standing.actsFor,
    teamIds: standing.teamIds,
    canonicalUri,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
  mcp.setFixedContext(ctx);
  registerBudgetGroupTools(mcp);
  registerDatastoreTools(mcp);
  registerAgentTools(mcp);
  registerSecretsTools(mcp, {
    buildElicitationUrl: async (token) => `https://test.invalid/elicit/secret?t=${token}`,
    protocolElicitation: false,
    oauthLoopback: { origin: async () => "https://test.invalid", audience: "http" },
  });
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: Boolean(r.isError), text: r.content[0].text };
  };
}

describe.skipIf(!process.env.DATABASE_URL)("create tools take an owner (database)", () => {
  afterAll(async () => {
    await db.budgetGroup.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.datastore.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.secret.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.secretElicitationOutcome.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.agent.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
    await db.team.deleteMany({ where: { id: { in: teamIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("budget groups and datastores: caller by default, own team on request, refused for a foreign team", async () => {
    const me = await principal("me");
    const other = await principal("other");
    const mine = await team("mine", me);
    const theirs = await team("theirs", other);
    const call = await connect(me);

    const own = await call("create_budget_group", { name: `bg-${s}`, dailyBudgetUsd: 1 });
    expect((await db.budgetGroup.findFirstOrThrow({ where: { name: `bg-${s}` } })).ownerId).toBe(me.id);
    const forTeam = await call("create_budget_group", {
      name: `bgt-${s}`,
      dailyBudgetUsd: 1,
      ownerId: mine.principalId,
    });
    expect(forTeam.isError).toBe(false);
    expect((await db.budgetGroup.findFirstOrThrow({ where: { name: `bgt-${s}` } })).ownerId).toBe(mine.principalId);
    expect(own.isError).toBe(false);
    const refused = await call("create_budget_group", {
      name: `bgx-${s}`,
      dailyBudgetUsd: 1,
      ownerId: theirs.principalId,
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/only give a resource/);
    expect(await db.budgetGroup.count({ where: { name: `bgx-${s}` } })).toBe(0);

    expect((await call("create_datastore", { name: `ds-${s}`, ownerId: mine.principalId })).isError).toBe(false);
    expect((await db.datastore.findFirstOrThrow({ where: { name: `ds-${s}` } })).ownerId).toBe(mine.principalId);
    // The name is unique per owner: the same name for yourself is a different datastore.
    expect((await call("create_datastore", { name: `ds-${s}` })).isError).toBe(false);
    expect((await call("create_datastore", { name: `dsx-${s}`, ownerId: theirs.principalId })).isError).toBe(true);
  });

  it("a brokered secret for a team lands on the team on both calls; the name is per owner", async () => {
    const me = await principal("sec");
    const mine = await team("sec", me);
    const call = await connect(me);
    const name = `sec-${s}`;

    const first = await call("create_secret", { name, ownerId: mine.principalId });
    expect(first.text).toContain("pending");
    expect(first.text).not.toContain(FAKE_VALUE);
    const done = await call("create_secret", { name, value: FAKE_VALUE, ownerId: mine.principalId });
    expect(done.isError).toBe(false);
    expect(done.text).not.toContain(FAKE_VALUE);
    const rows = await db.secret.findMany({ where: { name } });
    expect(rows.map((r) => r.ownerId)).toEqual([mine.principalId]);
    // The same name for yourself is a different secret.
    expect((await call("create_secret", { name, value: FAKE_VALUE })).isError).toBe(false);
    expect(await db.secret.count({ where: { name } })).toBe(2);
    expect(
      (await call("create_secret", { name, oauth: { resource: "https://x.invalid" }, ownerId: mine.principalId })).text,
    ).toMatch(/oauth_owner_self_only/);
  });

  it("create_agent: a team owns it, a foreign team is refused", async () => {
    const me = await principal("ag");
    const other = await principal("ag-other");
    const mine = await team("ag", me);
    const theirs = await team("ag-theirs", other);
    const call = await connect(me);
    const base = { systemPrompt: "p", model: "gpt-5.6-luna", budgetUsd: 1 };

    const ok = await call("create_agent", { ...base, name: `ag-${s}`, ownerId: mine.principalId });
    expect(ok.isError).toBe(false);
    expect((await db.agent.findFirstOrThrow({ where: { name: `ag-${s}` } })).ownerId).toBe(mine.principalId);
    expect((await call("create_agent", { ...base, name: `ag2-${s}` })).isError).toBe(false);
    expect((await db.agent.findFirstOrThrow({ where: { name: `ag2-${s}` } })).ownerId).toBe(me.id);
    const refused = await call("create_agent", { ...base, name: `ag3-${s}`, ownerId: theirs.principalId });
    expect(refused.isError).toBe(true);
    expect(await db.agent.count({ where: { name: `ag3-${s}` } })).toBe(0);
  });
});
