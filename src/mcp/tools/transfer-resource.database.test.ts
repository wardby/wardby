/** transfer_resource against real PostgreSQL: moving owned resources to a team, then make_owner. */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal, Team } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { buildSecretsAccessor } from "../../core/secrets.js";
import { principalGranteeKey } from "../../core/grants.js";
import { resolveStanding } from "../../core/teams/standing.js";
import { addMember, createTeam, type TeamActor } from "../../core/teams/teams.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerAgentTools } from "./agents.js";
import { registerTransferResourceTool } from "./transfer-resource.js";

const db = createPrismaClient();
const suffix = randomUUID();
const principalIds: string[] = [];
const teamIds: string[] = [];
const agentIds: string[] = [];
const FAKE_VALUE = `fake-secret-value-${suffix}`;
const cipher = { keyId: () => "k", encrypt: async (v: string) => v, decrypt: async (v: string) => v };

type Result = { isError?: boolean; content: { text: string }[] };
const text = (r: Result) => r.content[0].text;

async function principal(label: string): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `xfer-${label}-${suffix}` } });
  principalIds.push(p.id);
  return p;
}

async function team(label: string, member: Principal): Promise<Team> {
  const admin: TeamActor = { principalId: member.id, roles: new Set(["admin"]) };
  const created = await createTeam(db, admin, { name: `xfer-${label}-${suffix}` });
  teamIds.push(created.id);
  principalIds.push(created.principalId);
  await addMember(db, admin, created.id, member.id);
  return created;
}

async function agent(ownerId: string) {
  const a = await db.agent.create({
    data: { name: `xfer-${randomUUID()}`, systemPrompt: "x", model: "m", budgetUsd: 1, ownerId },
  });
  agentIds.push(a.id);
  return a;
}

async function connect(who: Principal, scopes = ["agents:admin"]) {
  const standing = await resolveStanding(db, who.id);
  const providers = {} as McpProviders;
  const ctx: McpRequestContext = {
    principal: who,
    scopes: new Set(scopes),
    roles: ["admin"],
    actsFor: standing.actsFor,
    teamIds: standing.teamIds,
    canonicalUri: "https://host/mcp",
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: "https://host/mcp" } });
  mcp.setFixedContext(ctx);
  registerTransferResourceTool(mcp);
  registerAgentTools(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  return {
    call: async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as Result,
    close: () => client.close(),
  };
}

const secret = (ownerId: string, name: string, extra: object = {}) =>
  db.secret.create({ data: { name, ciphertext: FAKE_VALUE, keyId: "k", ownerId, ...extra } });
const server = (ownerId: string, name: string, secretNames: string[] = []) =>
  db.mcpServer.create({ data: { ownerId, name, url: `https://mcp.example.com/${name}`, secretNames } });

describe.skipIf(!process.env.DATABASE_URL)("transfer_resource (PostgreSQL)", () => {
  afterAll(async () => {
    await db.agentSecret.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.agentDatastore.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.agentSkill.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.agentMcpServer.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.hostProvider.deleteMany({ where: { createdById: `xfer-${suffix}` } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principalIds } } });
    await db.mcpServer.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.skill.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.secretBrokerChange.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.secret.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.datastore.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
    await db.team.deleteMany({ where: { id: { in: teamIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("moves a secret to a team: a third party's binding goes, old and new owner agents' stay, org-wide untouched", async () => {
    const me = await principal("s-me");
    const other = await principal("s-other");
    const t = await team("s", me);
    const s = await secret(me.id, `S_${suffix}`);
    const org = await secret(other.id, `ORG_${suffix}`, { orgWideAt: new Date() });
    const mine = await agent(me.id);
    const teamAgent = await agent(t.principalId);
    const thirdParty = await agent(other.id);
    await db.agentSecret.createMany({
      data: [
        { agentId: mine.id, secretId: s.id, boundName: "S" },
        { agentId: thirdParty.id, secretId: s.id, boundName: "S" },
        { agentId: teamAgent.id, secretId: s.id, boundName: "S" },
        { agentId: mine.id, secretId: org.id, boundName: "ORG" },
      ],
    });
    const c = await connect(me);
    const r = await c.call("transfer_resource", { kind: "secret", id: s.id, ownerId: t.principalId });
    await c.close();
    expect(r.isError).toBeFalsy();
    expect(JSON.parse(text(r)).bindingsRemoved).toEqual([{ kind: "secret", boundName: "S", resourceId: s.id }]);
    expect((await db.secret.findUniqueOrThrow({ where: { id: s.id } })).ownerId).toBe(t.principalId);
    expect(await db.agentSecret.count({ where: { agentId: teamAgent.id, secretId: s.id } })).toBe(1);
    expect(await db.agentSecret.count({ where: { agentId: thirdParty.id, secretId: s.id } })).toBe(0);
    // The old owner's agent keeps its binding until make_owner moves it.
    expect(await db.agentSecret.count({ where: { agentId: mine.id, secretId: s.id } })).toBe(1);
    expect(await db.agentSecret.count({ where: { agentId: mine.id, secretId: org.id } })).toBe(1);
    expect(await buildSecretsAccessor(teamAgent.id, cipher, db).get("S")).toBe(FAKE_VALUE);
  });

  it("refuses: org-wide, host-provider secret, secret of a staying server, name collision", async () => {
    const me = await principal("r-me");
    const t = await team("r", me);
    const c = await connect(me);
    const move = (id: string) => c.call("transfer_resource", { kind: "secret", id, ownerId: t.principalId });

    const orgWide = await secret(me.id, `OW_${suffix}`, { orgWideAt: new Date() });
    expect(text(await move(orgWide.id))).toContain("org-wide");

    const hp = await secret(me.id, `HP_${suffix}`);
    await db.hostProvider.create({
      data: {
        name: `xfer-host-${suffix}`,
        contractVersion: 1,
        gitHost: "git.example.com",
        apiHosts: ["api.example.com"],
        gitUsername: "x-token-auth",
        pullRequestUrlTemplate: "https://git.example.com/{repository}/pull/{number}",
        repositoryApiPath: "/2.0/repositories/{repository}",
        webhook: { header: "X-Sig", algorithm: "sha256", deliveryHeader: "X-Id", eventHeader: "X-Event" },
        webhookSecretId: hp.id,
        createdById: `xfer-${suffix}`,
      },
    });
    expect(text(await move(hp.id))).toContain("host provider");

    const named = await secret(me.id, `NAMED_${suffix}`);
    await server(me.id, `stay-${suffix}`, [named.name]);
    const named409 = await move(named.id);
    expect(named409.isError).toBe(true);
    expect(text(named409)).toContain("includeSecrets");

    const clashMine = await secret(me.id, `CLASH_${suffix}`);
    const clashTeam = await secret(t.principalId, `CLASH_${suffix}`);
    const clash = await move(clashMine.id);
    expect(clash.isError).toBe(true);
    expect(text(clash)).toContain(clashTeam.id);
    expect((await db.secret.findUniqueOrThrow({ where: { id: clashMine.id } })).ownerId).toBe(me.id);
    await c.close();
  });

  it("refuses a caller who does not own the resource, does not act for the target, or lacks agents:admin (documents:write is not enough)", async () => {
    const me = await principal("a-me");
    const stranger = await principal("a-stranger");
    const t = await team("a", me);
    const s = await secret(me.id, `AUTH_${suffix}`);

    const asStranger = await connect(stranger);
    expect(
      (await asStranger.call("transfer_resource", { kind: "secret", id: s.id, ownerId: stranger.id })).isError,
    ).toBe(true);
    await asStranger.close();

    const asMe = await connect(me);
    expect((await asMe.call("transfer_resource", { kind: "secret", id: s.id, ownerId: stranger.id })).isError).toBe(
      true,
    );
    await asMe.close();

    const noScope = await connect(me, ["agents:write"]);
    expect(
      (await noScope.call("transfer_resource", { kind: "secret", id: s.id, ownerId: t.principalId })).isError,
    ).toBe(true);
    await noScope.close();
    // documents:write opens the tool (documents move with it); a secret still needs agents:admin.
    const documentsOnly = await connect(me, ["documents:write"]);
    const refused = await documentsOnly.call("transfer_resource", { kind: "secret", id: s.id, ownerId: t.principalId });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused.content)).toContain("agents:admin");
    await documentsOnly.close();
    expect((await db.secret.findUniqueOrThrow({ where: { id: s.id } })).ownerId).toBe(me.id);
  });

  it("an MCP server: refused with a missing secret; includeSecrets moves both; a third party's attachment is pruned", async () => {
    const me = await principal("m-me");
    const other = await principal("m-other");
    const t = await team("m", me);
    const sec = await secret(me.id, `MS_${suffix}`);
    const srv = await server(me.id, `srv-${suffix}`, [sec.name]);
    const mine = await agent(me.id);
    const foreign = await agent(other.id);
    const teamAgent = await agent(t.principalId);
    await db.resourceGrant.create({
      data: {
        resourceType: "mcp_server",
        resourceId: srv.id,
        granteeKey: principalGranteeKey(t.principalId),
        granteeKind: "principal",
        granteePrincipalId: t.principalId,
        level: "use",
        source: "test",
      },
    });
    await db.agentMcpServer.createMany({
      data: [mine, foreign, teamAgent].map((a) => ({ agentId: a.id, serverId: srv.id, attachedById: me.id })),
    });
    const c = await connect(me);
    const refused = await c.call("transfer_resource", { kind: "mcp_server", id: srv.id, ownerId: t.principalId });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(sec.name);
    expect((await db.mcpServer.findUniqueOrThrow({ where: { id: srv.id } })).ownerId).toBe(me.id);

    const ok = await c.call("transfer_resource", {
      kind: "mcp_server",
      id: srv.id,
      ownerId: t.principalId,
      includeSecrets: true,
    });
    await c.close();
    expect(ok.isError).toBeFalsy();
    const body = JSON.parse(text(ok));
    expect(body.secretsMoved).toEqual([{ id: sec.id, name: sec.name }]);
    expect(body.redundantGrantsRemoved).toBe(1);
    expect(body.bindingsRemoved).toEqual([{ kind: "mcp_server", boundName: srv.name, resourceId: srv.id }]);
    expect((await db.secret.findUniqueOrThrow({ where: { id: sec.id } })).ownerId).toBe(t.principalId);
    const left = (await db.agentMcpServer.findMany({ where: { serverId: srv.id } })).map((b) => b.agentId);
    expect(left.sort()).toEqual([mine.id, teamAgent.id].sort());
  });

  it("moves a datastore and a skill, dropping bindings the new owner's agents don't hold", async () => {
    const me = await principal("d-me");
    const t = await team("d", me);
    const mine = await agent(me.id);
    const teamAgent = await agent(t.principalId);
    const thirdParty = await agent((await principal("d-other")).id);
    const store = await db.datastore.create({ data: { name: `ds-${suffix}`, ownerId: me.id } });
    const skill = await db.skill.create({
      data: {
        ownerId: me.id,
        name: `sk-${suffix}`,
        sourceUrl: "https://github.com/acme/skills",
        commitSha: "a".repeat(40),
      },
    });
    await db.agentDatastore.createMany({
      data: [mine, thirdParty, teamAgent].map((a) => ({ agentId: a.id, datastoreId: store.id, boundName: "DS" })),
    });
    await db.agentSkill.createMany({
      data: [mine, thirdParty, teamAgent].map((a) => ({
        agentId: a.id,
        skillId: skill.id,
        skillNames: ["x"],
        attachedById: me.id,
      })),
    });
    const c = await connect(me);
    const ds = await c.call("transfer_resource", { kind: "datastore", id: store.id, ownerId: t.principalId });
    const sk = await c.call("transfer_resource", { kind: "skill", id: skill.id, ownerId: t.principalId });
    await c.close();
    expect(JSON.parse(text(ds)).bindingsRemoved).toHaveLength(1);
    expect(JSON.parse(text(sk)).bindingsRemoved).toHaveLength(1);
    expect((await db.datastore.findUniqueOrThrow({ where: { id: store.id } })).ownerId).toBe(t.principalId);
    expect((await db.skill.findUniqueOrThrow({ where: { id: skill.id } })).ownerId).toBe(t.principalId);
    expect(await db.agentDatastore.count({ where: { datastoreId: store.id } })).toBe(2);
    expect(await db.agentSkill.count({ where: { skillId: skill.id } })).toBe(2);
  });

  it("transfer first, then make_owner: nothing is dropped; no output carries the secret value", async () => {
    const me = await principal("e-me");
    const t = await team("e", me);
    const sec = await secret(me.id, `E_${suffix}`);
    const srv = await server(me.id, `e-srv-${suffix}`);
    const a = await agent(me.id);
    await db.agentSecret.create({ data: { agentId: a.id, secretId: sec.id, boundName: "E" } });
    await db.agentMcpServer.create({ data: { agentId: a.id, serverId: srv.id, attachedById: me.id } });
    const c = await connect(me);
    const outputs: string[] = [];
    const captured: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    process.stdout.write = (chunk: string | Uint8Array, ...rest: unknown[]) => {
      captured.push(String(chunk));
      return (orig as (...a: unknown[]) => boolean)(chunk, ...rest);
    };
    try {
      outputs.push(text(await c.call("transfer_resource", { kind: "secret", id: sec.id, ownerId: t.principalId })));
      outputs.push(text(await c.call("transfer_resource", { kind: "mcp_server", id: srv.id, ownerId: t.principalId })));
      // Errors too: a second move to the same owner, and an unknown id.
      outputs.push(text(await c.call("transfer_resource", { kind: "secret", id: sec.id, ownerId: t.principalId })));
      outputs.push(text(await c.call("transfer_resource", { kind: "secret", id: "nope", ownerId: t.principalId })));
    } finally {
      process.stdout.write = orig;
    }
    // The agent keeps its bindings across the move, so make_owner has nothing left to drop.
    expect(await db.agentSecret.count({ where: { agentId: a.id } })).toBe(1);
    expect(await db.agentMcpServer.count({ where: { agentId: a.id } })).toBe(1);
    const made = await c.call("make_owner", { agentId: a.id, ownerId: t.principalId });
    await c.close();
    outputs.push(text(made));
    expect(JSON.parse(text(made)).bindingsRemoved).toEqual([]);
    expect(await buildSecretsAccessor(a.id, cipher, db).get("E")).toBe(FAKE_VALUE);
    const all = [...outputs, ...captured].join("\n");
    expect(all).not.toContain(FAKE_VALUE);
  });
});
