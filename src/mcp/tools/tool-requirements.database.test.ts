/**
 * Tool requirements over MCP against real PostgreSQL: a consumer attaches a shared tool with one call
 * (acceptRequirements) and gets the declared secrets, hosts and datastore prefixes, with no secret of
 * their own; a missing secret leaves nothing half-attached; the grant follows the declaration.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { resolveStanding } from "../../core/teams/standing.js";
import { effectiveToolGrants } from "../../core/user-tool-host.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerGrantTools } from "./grants.js";
import { registerToolAuthoringTools } from "./tools.js";

const db = createPrismaClient();
const suffix = randomUUID().slice(0, 8);
const SECRET_NAME = `TR_KEY_${suffix}`;
const FAKE_VALUE = `fake-secret-value-${suffix}`;
const requires = { secrets: [SECRET_NAME], hosts: [`api-${suffix}.example.com`], datastorePrefixes: ["tr/"] };
const principalIds: string[] = [];
const toolIds: string[] = [];
const agentIds: string[] = [];
const secretIds: string[] = [];

type Result = { isError?: boolean; content: { text: string }[] };
const text = (r: Result) => r.content[0].text;

async function principal(label: string): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `tool-req-${label}-${suffix}` } });
  principalIds.push(p.id);
  return p;
}

async function tool(ownerId: string, declared: object | null = requires) {
  const t = await db.tool.create({
    data: {
      name: `tool-${randomUUID()}`,
      description: "packaged tool",
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: "return 1;",
      ownerId,
      ...(declared ? { requires: declared } : {}),
    },
  });
  toolIds.push(t.id);
  return t;
}

async function agent(ownerId: string) {
  const a = await db.agent.create({
    data: { name: `tr-${randomUUID()}`, systemPrompt: "x", model: "gpt-5.6-luna", budgetUsd: 1, ownerId },
  });
  agentIds.push(a.id);
  return a;
}

/** The org-wide secret `name`, created once (names are global while org-wide, so tests share it). */
async function orgSecret(ownerId: string, name = SECRET_NAME) {
  const existing = await db.secret.findFirst({ where: { name, orgWideAt: { not: null } } });
  if (existing) return existing;
  const s = await db.secret.create({
    data: { name, ciphertext: FAKE_VALUE, keyId: "k", ownerId, orgWideAt: new Date() },
  });
  secretIds.push(s.id);
  return s;
}

async function connect(who: Principal) {
  const standing = await resolveStanding(db, who.id);
  const providers = {} as McpProviders;
  const ctx: McpRequestContext = {
    principal: who,
    scopes: new Set(["wardby:write"]),
    roles: [...standing.roles],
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
  registerToolAuthoringTools(mcp);
  registerGrantTools(mcp);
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

const share = (resourceType: string, resourceId: string, grantee: Principal, level: string) => ({
  resourceType,
  resourceId,
  grantee: { principalId: grantee.id },
  level,
});

async function grantsOf(agentId: string, toolId: string, ownerId: string | null) {
  const row = await db.agentTool.findUniqueOrThrow({
    where: { agentId_toolId: { agentId, toolId } },
    include: { tool: true },
  });
  return effectiveToolGrants(ownerId, row);
}

describe.skipIf(!process.env.DATABASE_URL)("tool requirements over MCP (PostgreSQL)", () => {
  afterAll(async () => {
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: [...toolIds, ...agentIds] } } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.agentTool.deleteMany({ where: { toolId: { in: toolIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.tool.deleteMany({ where: { id: { in: toolIds } } });
    await db.secret.deleteMany({ where: { id: { in: secretIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("one attach call gives a consumer the declared set and binds the org-wide secret; no secret value is returned", async () => {
    const author = await principal("author1");
    const consumer = await principal("consumer1");
    const t = await tool(author.id);
    await orgSecret(author.id);
    const mine = await agent(consumer.id);
    const asAuthor = await connect(author);
    await asAuthor.call("grant_access", share("tool", t.id, consumer, "use"));
    await asAuthor.close();

    const asConsumer = await connect(consumer);
    const attached = await asConsumer.call("attach_tool", { agentId: mine.id, toolId: t.id, acceptRequirements: true });
    expect(attached.isError).toBeFalsy();
    expect(JSON.parse(text(attached))).toMatchObject({ attached: true, granted: requires });
    expect(text(attached)).not.toContain(FAKE_VALUE);

    expect(await grantsOf(mine.id, t.id, consumer.id)).toMatchObject({
      allowedSecrets: [SECRET_NAME],
      allowedHosts: requires.hosts,
      allowedDatastorePrefixes: requires.datastorePrefixes,
    });
    expect(await db.agentSecret.count({ where: { agentId: mine.id, boundName: SECRET_NAME } })).toBe(1);

    // Rotating the secret's value needs no action; attaching again does not bind twice.
    await db.secret.updateMany({ where: { name: SECRET_NAME }, data: { ciphertext: `${FAKE_VALUE}-rotated` } });
    expect((await grantsOf(mine.id, t.id, consumer.id)).allowedSecrets).toEqual([SECRET_NAME]);
    expect(
      (await asConsumer.call("attach_tool", { agentId: mine.id, toolId: t.id, acceptRequirements: true })).isError,
    ).toBeFalsy();
    expect(await db.agentSecret.count({ where: { agentId: mine.id } })).toBe(1);

    // An owner change leaves the acceptance unhonoured.
    const other = await principal("other1");
    expect(await grantsOf(mine.id, t.id, other.id)).toMatchObject({ allowedSecrets: [], allowedHosts: [] });
    await asConsumer.close();
  });

  it("a public-tool update that keeps requires changes nothing; a widened requires grants only what was accepted", async () => {
    const author = await principal("author2");
    const consumer = await principal("consumer2");
    const t = await tool(author.id);
    await orgSecret(author.id, `TR_EXTRA_${suffix}`);
    await orgSecret(author.id);
    const mine = await agent(consumer.id);
    const asAuthor = await connect(author);
    await asAuthor.call("grant_access", share("tool", t.id, consumer, "use"));
    const asConsumer = await connect(consumer);
    await asConsumer.call("attach_tool", { agentId: mine.id, toolId: t.id, acceptRequirements: true });
    // The author can't change a tool attached to another owner's agent: do it as the database would after a public update.
    await db.tool.update({
      where: { id: t.id },
      data: {
        code: "return 2;",
        requires: {
          ...requires,
          secrets: [SECRET_NAME, `TR_EXTRA_${suffix}`],
          hosts: [...requires.hosts, "new.example.com"],
        },
      },
    });
    const widened = await grantsOf(mine.id, t.id, consumer.id);
    expect(widened.allowedSecrets).toEqual([SECRET_NAME]);
    expect(widened.allowedHosts).toEqual(requires.hosts);
    // Re-accepting binds the new secret and grants the widened set.
    await asConsumer.call("attach_tool", { agentId: mine.id, toolId: t.id, acceptRequirements: true });
    expect((await grantsOf(mine.id, t.id, consumer.id)).allowedSecrets.sort()).toEqual(
      [SECRET_NAME, `TR_EXTRA_${suffix}`].sort(),
    );
    await asAuthor.close();
    await asConsumer.close();
  });

  it("a missing secret is a 409 naming it and leaves no attachment or binding; a tool with no requires is a 400", async () => {
    const consumer = await principal("consumer3");
    const missing = { secrets: [`TR_NOPE_${suffix}`], hosts: [], datastorePrefixes: [] };
    const t = await tool(consumer.id, missing);
    const bare = await tool(consumer.id, null);
    const mine = await agent(consumer.id);
    const asConsumer = await connect(consumer);
    const refused = await asConsumer.call("attach_tool", { agentId: mine.id, toolId: t.id, acceptRequirements: true });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain(`TR_NOPE_${suffix}`);
    expect(await db.agentTool.count({ where: { agentId: mine.id } })).toBe(0);
    expect(await db.agentSecret.count({ where: { agentId: mine.id } })).toBe(0);
    const none = await asConsumer.call("attach_tool", { agentId: mine.id, toolId: bare.id, acceptRequirements: true });
    expect(none.isError).toBe(true);
    expect(text(none)).toContain("declares no requirements");
    await asConsumer.close();
  });

  it("only the agent's owner may accept; a write-grantee gets the 403", async () => {
    const owner = await principal("owner4");
    const writer = await principal("writer4");
    const t = await tool(writer.id);
    await orgSecret(owner.id);
    const mine = await agent(owner.id);
    const asOwner = await connect(owner);
    await asOwner.call("grant_access", share("agent", mine.id, writer, "write"));
    await asOwner.close();
    const asWriter = await connect(writer);
    const refused = await asWriter.call("attach_tool", { agentId: mine.id, toolId: t.id, acceptRequirements: true });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("Only the agent's owner");
    await asWriter.close();
  });

  it("lowering a tool grant to read detaches it, and the acceptance goes with the attachment", async () => {
    const author = await principal("author5");
    const consumer = await principal("consumer5");
    const t = await tool(author.id);
    await orgSecret(author.id);
    const mine = await agent(consumer.id);
    const asAuthor = await connect(author);
    await asAuthor.call("grant_access", share("tool", t.id, consumer, "use"));
    const asConsumer = await connect(consumer);
    await asConsumer.call("attach_tool", { agentId: mine.id, toolId: t.id, acceptRequirements: true });
    expect(await db.agentTool.count({ where: { agentId: mine.id, toolId: t.id } })).toBe(1);
    await asAuthor.call("grant_access", share("tool", t.id, consumer, "read"));
    expect(await db.agentTool.count({ where: { agentId: mine.id, toolId: t.id } })).toBe(0);
    await asAuthor.close();
    await asConsumer.close();
  });
});
