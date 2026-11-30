/**
 * Org secrets against real PostgreSQL: only a wardby owner (owner:all through the wardby_owner role)
 * opens or closes one; an admin is refused even with the owner:all scope. Another owner attaches it
 * by name and lists only its name; closing detaches it from other owners' agents; deleting needs a
 * close first. The fake value never appears in a tool result. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { buildSecretsAccessor } from "../../core/secrets.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerSecretsTools } from "./secrets.js";

const FAKE_VALUE = "fake-org-value-7f3c";

describe.skipIf(!process.env.DATABASE_URL)("org secrets MCP tools (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "k", encrypt: async (v: string) => v, decrypt: async (v: string) => v };
  const s = randomUUID();
  const id = (name: string) => `orgsec-${name}-${s}`;
  let it_: Principal; // the secret's owner (for example IT)
  let bob: Principal; // another owner
  let boss: Principal; // the wardby owner
  let admin: Principal;
  const bobAgent = id("bob-agent");
  const itAgent = id("it-agent");
  const texts: string[] = [];

  type Caller = "owner" | "admin" | "user";
  async function connect(p: Principal, as: Caller = "user") {
    const providers = { secrets: cipher } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      scopes: new Set(["agents:read", "agents:write", "secrets:write", ...(as === "user" ? [] : ["owner:all"])]),
      roles: as === "owner" ? ["wardby_owner"] : as === "admin" ? ["admin"] : [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerSecretsTools(mcp, {
      buildElicitationUrl: async (token) => `https://test.invalid/elicit/secret?t=${token}`,
      protocolElicitation: false,
      oauthLoopback: { origin: async () => "https://test.invalid", audience: "http" },
    });
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      const text = result.content[0].text;
      texts.push(text);
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // an error message
      }
      return { isError: Boolean(result.isError), text, json };
    };
  }

  const secret = (name: string, ownerId: string | null, broker?: object) =>
    db.secret.create({
      data: {
        id: id(name),
        name: id(name),
        ciphertext: FAKE_VALUE,
        keyId: "k",
        ownerId,
        ...(broker ? { broker } : {}),
      },
    });

  beforeAll(async () => {
    [it_, bob, boss, admin] = await Promise.all(
      ["it", "bob", "boss", "admin"].map((n) => db.principal.create({ data: { subject: id(n) } })),
    );
    await db.agent.create({
      data: { id: bobAgent, name: bobAgent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: bob.id },
    });
    await db.agent.create({
      data: { id: itAgent, name: itAgent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: it_.id },
    });
  });

  afterAll(async () => {
    const principals = [it_, bob, boss, admin].map((p) => p.id);
    await db.agentSecret.deleteMany({ where: { agentId: { in: [bobAgent, itAgent] } } });
    await db.hostProvider.deleteMany({ where: { name: { endsWith: s } } });
    await db.secretBrokerChange.deleteMany({ where: { ownerId: { in: principals } } });
    await db.secret.deleteMany({ where: { name: { endsWith: s } } });
    await db.agent.deleteMany({ where: { id: { in: [bobAgent, itAgent] } } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
    // Secrets never leave their boundary: no result carried the value.
    expect(texts.join("\n")).not.toContain(FAKE_VALUE);
  });

  it("refuses an admin (even with the owner:all scope) and a plain user", async () => {
    await secret("gate", it_.id);
    for (const as of ["admin", "user"] as const) {
      const call = await connect(as === "admin" ? admin : bob, as);
      for (const orgWide of [true, false]) {
        const res = await call("set_secret_org_wide", { id: id("gate"), orgWide });
        expect(res.isError).toBe(true);
        if (as === "admin") expect(res.text).toMatch(/Forbidden[\s\S]*wardby_owner|wardby_owner[\s\S]*Forbidden/);
      }
    }
    expect((await db.secret.findUniqueOrThrow({ where: { id: id("gate") } })).orgWideAt).toBeNull();
  });

  it("opens, lets another owner attach and list only its name, then closes and detaches", async () => {
    await secret("shared", it_.id);
    const owner = await connect(boss, "owner");
    const opened = await owner("set_secret_org_wide", { id: id("shared"), orgWide: true });
    expect(opened.isError).toBe(false);
    expect(opened.json).toMatchObject({ id: id("shared"), orgWide: true, orgWideById: boss.id });
    expect(opened.json.warnings?.[0]).toMatch(/readable/);
    // Idempotent.
    expect((await owner("set_secret_org_wide", { id: id("shared"), orgWide: true })).json.orgWide).toBe(true);

    const asBob = await connect(bob);
    const listed = (await asBob("list_secrets")).json as Record<string, unknown>[];
    expect(listed.find((e) => e.name === id("shared"))).toEqual({ name: id("shared"), orgWide: true });
    expect((await asBob("attach_secret", { agentId: bobAgent, name: id("shared") })).isError).toBe(false);
    expect(await buildSecretsAccessor(bobAgent, cipher, db).get(id("shared"))).toBe(FAKE_VALUE);

    // Bob can't delete it; nor can its owner while it is org-wide.
    expect((await asBob("delete_secret", { id: id("shared") })).isError).toBe(true);
    const asIt = await connect(it_);
    await db.agentSecret.create({ data: { agentId: itAgent, secretId: id("shared"), boundName: id("shared") } });
    const refused = await asIt("delete_secret", { id: id("shared") });
    expect(refused.text).toContain("secret_org_wide");

    const closed = await owner("set_secret_org_wide", { id: id("shared"), orgWide: false });
    expect(closed.json).toEqual({ id: id("shared"), name: id("shared"), orgWide: false, detachedBindings: 1 });
    expect(await db.agentSecret.count({ where: { agentId: bobAgent } })).toBe(0);
    // The owner's own binding stays.
    expect(await db.agentSecret.count({ where: { agentId: itAgent, secretId: id("shared") } })).toBe(1);
    expect((await asBob("attach_secret", { agentId: bobAgent, name: id("shared") })).isError).toBe(true);
  });

  it("refuses a name clash, a host provider's secret and an owner-less secret", async () => {
    const owner = await connect(boss, "owner");
    const first = await secret("dup-a", it_.id);
    await db.secret.update({ where: { id: first.id }, data: { orgWideAt: new Date() } });
    const clash = await db.secret.create({
      data: { id: id("dup-b"), name: first.name, ciphertext: FAKE_VALUE, keyId: "k", ownerId: bob.id },
    });
    expect((await owner("set_secret_org_wide", { id: clash.id, orgWide: true })).text).toContain(
      "org_secret_name_taken",
    );
    await db.secret.update({ where: { id: first.id }, data: { orgWideAt: null } });

    await secret("webhook", it_.id);
    await db.hostProvider.create({
      data: {
        name: id("host"),
        contractVersion: 1,
        gitHost: "git.example.com",
        apiHosts: ["api.example.com"],
        gitUsername: "x-token-auth",
        pullRequestUrlTemplate: "https://git.example.com/{repository}/pull/{number}",
        repositoryApiPath: "/2.0/repositories/{repository}",
        webhook: { header: "X-Sig", algorithm: "sha256", deliveryHeader: "X-Id", eventHeader: "X-Event" },
        webhookSecretId: id("webhook"),
        createdById: "p",
      },
    });
    expect((await owner("set_secret_org_wide", { id: id("webhook"), orgWide: true })).isError).toBe(true);

    await secret("ownerless", null);
    expect((await owner("set_secret_org_wide", { id: id("ownerless"), orgWide: true })).isError).toBe(true);
    expect(
      await db.secret.count({ where: { id: { in: [id("webhook"), id("ownerless")] }, orgWideAt: { not: null } } }),
    ).toBe(0);
  });
});
