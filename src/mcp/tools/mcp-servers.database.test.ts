import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { createSecret } from "../../core/secrets.js";
import { AppKeySecretCipher } from "../../providers/secrets/app-key.js";
import type { SecretCipher } from "../../providers/secrets/types.js";
import type { safeFetch } from "../../sandbox/safe-fetch.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerAgentTools } from "./agents.js";
import { registerGrantTools } from "./grants.js";
import { assertNoClash, registerMcpServerTools } from "./mcp-servers.js";
import { McpError } from "../errors.js";

const logged = vi.hoisted(() => [] as unknown[]);
vi.mock("../../core/logger.js", () => {
  const make = (): Record<string, unknown> => {
    const at = (...line: unknown[]): void => {
      logged.push(line);
    };
    return { child: () => make(), trace: at, debug: at, info: at, warn: at, error: at, fatal: at };
  };
  return { logger: make() };
});

const OFF = "Remote MCP servers are turned off on this server (WARDBY_MCP_SERVERS=off).";
const CANONICAL = "https://wardby.example/mcp";
const URL_ = "https://mcp.example.com/mcp?team=acme";
const SECRET = "sk-test-MCPSERVER-0123456789";
const cipher: SecretCipher = { keyId: () => "k", encrypt: async (v) => v, decrypt: async (c) => c };
const broker = {
  hosts: ["mcp.example.com"],
  placement: { kind: "header" as const, name: "Authorization", format: "Bearer {value}" },
};

type Tool = { name: string; description?: string; inputSchema?: object; annotations?: object };

/** A fake Streamable HTTP MCP server behind the safeFetch seam; `tools` and `failWith` are swapped by tests. */
const fake = {
  tools: [] as Tool[],
  failWith: undefined as string | undefined,
  impl: (async (url: string, init?: { body?: string }) => {
    const body = init?.body ? (JSON.parse(init.body) as { id?: number; method?: string }) : {};
    const respond = (status: number, payload: unknown) => ({
      ok: status < 400,
      status,
      statusText: "OK",
      url,
      headers: { "content-type": "application/json" },
      bodyBase64: Buffer.from(payload === undefined ? "" : JSON.stringify(payload)).toString("base64"),
    });
    if (body.id === undefined) return respond(202, undefined);
    if (fake.failWith && body.method === "tools/list") {
      return respond(200, { jsonrpc: "2.0", id: body.id, error: { code: -1, message: fake.failWith } });
    }
    const result =
      body.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake", version: "1" } }
        : {
            tools: fake.tools.map((t) => ({
              inputSchema: { type: "object" },
              description: `does ${t.name}`,
              ...t,
            })),
          };
    return respond(200, { jsonrpc: "2.0", id: body.id, result });
  }) as unknown as typeof safeFetch,
};

const db = createPrismaClient();
const principalIds: string[] = [];
const agentIds: string[] = [];
const savedMode = process.env.WARDBY_MCP_SERVERS;

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `mcp-servers-${randomUUID()}` } });
  principalIds.push(p.id);
  await createSecret("MCP_TOKEN", SECRET, p.id, cipher, db, { broker });
  return p;
}

async function agent(p: Principal, kind: "native" | "coding" = "native", provider: "codex" | "claude-code" = "codex") {
  const row = await db.agent.create({
    data: {
      name: `mcp-agent-${randomUUID()}`,
      systemPrompt: "x",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      ownerId: p.id,
      kind,
      ...(kind === "coding"
        ? { codingProfile: { create: { provider, repository: "your-org/your-repo", protectedPaths: [] } } }
        : {}),
    },
  });
  agentIds.push(row.id);
  return row;
}

type Call = (name: string, a?: Record<string, unknown>) => Promise<{ isError: boolean; text: string }>;

async function connect(
  p: Principal,
  options: { scopes?: string[]; roles?: string[]; cipher?: SecretCipher; removed?: string[] } = {},
): Promise<Call> {
  const removed = options.removed;
  const executor = removed
    ? {
        removeRetainedRounds: async (agentId: string) => {
          removed.push(agentId);
          return 1;
        },
      }
    : undefined;
  const providers = {
    secrets: options.cipher ?? cipher,
    sandboxFetch: fake.impl,
    ...(executor ? { executor } : {}),
  } as unknown as McpProviders;
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL } });
  const ctx: McpRequestContext = {
    principal: p,
    scopes: new Set(options.scopes ?? ["tools:write", "agents:read", "agents:write", "hosts:admin"]),
    roles: options.roles ?? [],
    canonicalUri: CANONICAL,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
  mcp.setFixedContext(ctx);
  registerMcpServerTools(mcp);
  registerAgentTools(mcp);
  registerGrantTools(mcp);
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

async function register(call: Call, name = "acme", secretNames = ["MCP_TOKEN"]) {
  const result = await call("register_mcp_server", { name, url: URL_, secretNames });
  expect(result.isError, result.text).toBe(false);
  return JSON.parse(result.text) as { id: string; tools: { name: string; description: string }[] };
}

/** A wardby admin's scopes, for update_agent's repositoryAdminOverride (no GitHub App in these tests). */
const ADMIN_SCOPES = ["tools:write", "agents:read", "agents:write", "agents:admin", "hosts:admin"] as const;

const ok = (r: { isError: boolean; text: string }) => {
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text);
};

beforeAll(() => {
  delete process.env.WARDBY_MCP_SERVERS;
});
afterEach(() => {
  delete process.env.WARDBY_MCP_SERVERS;
  fake.tools = [{ name: "search" }, { name: "get_issue" }];
  fake.failWith = undefined;
});
afterAll(async () => {
  if (savedMode === undefined) delete process.env.WARDBY_MCP_SERVERS;
  else process.env.WARDBY_MCP_SERVERS = savedMode;
  await db.agent.deleteMany({ where: { id: { in: agentIds } } });
  // Only this file's own servers' grants (grants have no FK), collected before the servers go.
  const ownServers = await db.mcpServer.findMany({ where: { ownerId: { in: principalIds } }, select: { id: true } });
  await db.resourceGrant.deleteMany({
    where: { resourceType: "mcp_server", resourceId: { in: ownServers.map((x) => x.id) } },
  });
  await db.mcpServer.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.tool.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.secretBrokerChange.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.secret.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.principal.deleteMany({ where: { id: { in: principalIds } } });
  await db.$disconnect();
});

fake.tools = [{ name: "search" }, { name: "get_issue" }];

describe.skipIf(!process.env.DATABASE_URL)("MCP server tools (PostgreSQL)", () => {
  it("off mode refuses every MCP server tool except the cleanup ones (detach, delete)", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
    process.env.WARDBY_MCP_SERVERS = "off";
    for (const [name, args] of [
      ["register_mcp_server", { name: "other", url: URL_, secretNames: [] }],
      ["update_mcp_server", { id }],
      ["refresh_mcp_server", { id }],
      ["list_mcp_servers", {}],
      ["get_mcp_server", { id }],
      ["attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toContain(OFF);
    }
    // Cleanup stays possible with the feature off.
    expect(ok(await call("detach_mcp_server", { agentId: a.id, serverId: id }))).toEqual({ detached: true });
    expect(ok(await call("delete_mcp_server", { id }))).toEqual({ deleted: id });
    expect(await db.mcpServer.count({ where: { id } })).toBe(0);
  });

  it("admins mode needs hosts:admin (with a role granting it) to register, update or refresh", async () => {
    process.env.WARDBY_MCP_SERVERS = "admins";
    const p = await principal();
    const member = await connect(p, { roles: [] });
    const refused = await member("register_mcp_server", { name: "acme", url: URL_, secretNames: ["MCP_TOKEN"] });
    expect(refused.isError).toBe(true);
    expect(await db.mcpServer.count({ where: { ownerId: p.id } })).toBe(0);
    const admin = await connect(p, { roles: ["host-manager"] });
    const { id } = await register(admin);
    expect((await member("refresh_mcp_server", { id })).isError).toBe(true);
    expect((await member("update_mcp_server", { id })).isError).toBe(true);
    ok(await member("list_mcp_servers"));
    ok(await admin("refresh_mcp_server", { id }));
  });

  it("registers a server: validates input, saves the snapshot, refuses a duplicate name", async () => {
    const p = await principal();
    const call = await connect(p);
    fake.tools = [{ name: "search", description: "x".repeat(500), annotations: { readOnlyHint: true } }];
    const view = ok(await call("register_mcp_server", { name: "acme", url: URL_, secretNames: ["MCP_TOKEN"] }));
    expect(view).toMatchObject({ name: "acme", url: URL_, secretNames: ["MCP_TOKEN"], serverInfo: { name: "fake" } });
    expect(view.tools).toEqual([{ name: "search", description: "x".repeat(300), annotations: { readOnlyHint: true } }]);
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id: view.id } });
    expect(row.snapshotAt).not.toBeNull();
    expect((row.toolSnapshot as Tool[])[0].description).toBe("x".repeat(500));

    const dup = await call("register_mcp_server", { name: "acme", url: URL_, secretNames: [] });
    expect(dup.isError).toBe(true);
    expect(dup.text).toContain("acme");
    for (const bad of [
      { name: "Bad Name", url: URL_, secretNames: [] },
      { name: "plain", url: "http://mcp.example.com/mcp", secretNames: [] },
      { name: "nosecret", url: URL_, secretNames: ["NOPE"] },
    ]) {
      const result = await call("register_mcp_server", bad);
      expect(result.isError, JSON.stringify(bad)).toBe(true);
    }
    expect(await db.mcpServer.count({ where: { ownerId: p.id } })).toBe(1);
    const audit = logged.find((line) => JSON.stringify(line).includes("mcp.server.register"));
    expect(JSON.stringify(audit)).toContain("mcp.example.com");
    expect(JSON.stringify(audit)).not.toContain("team=acme");
  });

  it("maps a server error to a 502-style message with the client code, and saves nothing", async () => {
    const p = await principal();
    const call = await connect(p);
    fake.failWith = "upstream exploded";
    const result = await call("register_mcp_server", { name: "acme", url: URL_, secretNames: ["MCP_TOKEN"] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("mcp_server_error");
    expect(await db.mcpServer.count({ where: { ownerId: p.id } })).toBe(0);
  });

  it("reports mcp_server_credentials_unavailable (500) on register, update and refresh when a secret can't be decrypted", async () => {
    // Fake keys: the secret is stored under one key and read with another.
    const keyA = new AppKeySecretCipher("a".repeat(64));
    const keyB = new AppKeySecretCipher("b".repeat(64));
    const p = await principal();
    const { id } = await register(await connect(p));
    const ciphertext = await keyA.encrypt(SECRET);
    await db.secret.update({ where: { ownerId_name: { ownerId: p.id, name: "MCP_TOKEN" } }, data: { ciphertext } });
    const call = await connect(p, { cipher: keyB });
    logged.length = 0;
    for (const [tool, args] of [
      ["refresh_mcp_server", { id }],
      ["update_mcp_server", { id, secretNames: ["MCP_TOKEN"] }],
      ["register_mcp_server", { name: "acme2", url: URL_, secretNames: ["MCP_TOKEN"] }],
    ] as const) {
      const result = await call(tool, args);
      expect(result.isError, tool).toBe(true);
      expect(result.text).toContain("mcp_server_credentials_unavailable");
      expect(result.text).toContain("same SECRET_APP_KEY");
      expect(result.text).not.toContain(SECRET);
      expect(result.text).not.toContain(ciphertext);
    }
    expect(await db.mcpServer.count({ where: { ownerId: p.id } })).toBe(1);
    const warns = logged.filter((line) => JSON.stringify(line).includes("mcp_secret_decrypt_failed"));
    expect(warns).toHaveLength(3);
    // A server being registered has no id yet.
    expect(warns[2]).toEqual([
      { reason: "mcp_secret_decrypt_failed", serverName: "acme2", secretName: "MCP_TOKEN" },
      "MCP server secret could not be decrypted",
    ]);
    expect(warns[0]).toEqual([
      { reason: "mcp_secret_decrypt_failed", serverId: id, serverName: "acme", secretName: "MCP_TOKEN" },
      "MCP server secret could not be decrypted",
    ]);
    expect(JSON.stringify(logged)).not.toContain(SECRET);
    expect(JSON.stringify(logged)).not.toContain(ciphertext);
    // A missing secret is still an input problem.
    const missing = await call("register_mcp_server", { name: "acme3", url: URL_, secretNames: ["NOPE"] });
    expect(missing.isError).toBe(true);
    expect(missing.text).toContain('Secret "NOPE" was not found among your secrets or org secrets.');
    expect(missing.text).not.toContain("mcp_server_credentials_unavailable");
  });

  it("never shows a secret value in register or get output, the stored snapshot, errors or logs", async () => {
    const p = await principal();
    const call = await connect(p);
    fake.tools = [{ name: "search", description: `Search with ${SECRET}` }];
    const registered = await call("register_mcp_server", { name: "acme", url: URL_, secretNames: ["MCP_TOKEN"] });
    expect(registered.text).not.toContain(SECRET);
    const { id } = ok(registered);
    const got = await call("get_mcp_server", { id });
    expect(got.text).not.toContain(SECRET);
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id } });
    expect(JSON.stringify(row.toolSnapshot)).not.toContain(SECRET);
    fake.failWith = `bad key ${SECRET}`;
    const failed = await call("refresh_mcp_server", { id });
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("mcp_server_error");
    expect(failed.text).not.toContain(SECRET);
    expect(JSON.stringify(logged)).not.toContain(SECRET);
  });

  it("update re-checks and re-snapshots, returning a diff; only the owner may update", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    fake.tools = [{ name: "search", description: "new words" }, { name: "create_issue" }];
    const view = ok(await call("update_mcp_server", { id, secretNames: [] }));
    expect(view.secretNames).toEqual([]);
    expect(view.diff).toEqual({ added: ["create_issue"], removed: ["get_issue"], changed: ["search"] });
    expect((await call("update_mcp_server", { id, url: "http://x.example.com/" })).isError).toBe(true);

    const stranger = await connect(await principal());
    const refused = await stranger("update_mcp_server", { id, secretNames: [] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("not found");
  });

  it("refresh applies straight away and reports the diff and agents left with missing tools", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search", "get_issue"] }));
    fake.tools = [{ name: "search" }, { name: "list_projects" }];
    const result = ok(await call("refresh_mcp_server", { id }));
    expect(result.diff).toEqual({ added: ["list_projects"], removed: ["get_issue"], changed: [] });
    expect(result.affectedAgents).toEqual([{ agentId: a.id, missingTools: ["get_issue"] }]);

    const got = ok(await call("get_agent", { id: a.id }));
    expect(got.mcpServers).toEqual([
      {
        serverId: id,
        serverName: "acme",
        allowedTools: ["search", "get_issue"],
        exposedNames: ["acme__search", "acme__get_issue"],
        callTimeoutMs: null,
        missingTools: ["get_issue"],
      },
    ]);
  });

  it("records health: register passes, a failed refresh stores the code and still errors, a good one clears it", async () => {
    const p = await principal();
    const call = await connect(p);
    const registered = await register(call);
    const { id } = registered;
    expect((registered as unknown as { health: unknown }).health).toMatchObject({ status: "healthy", code: null });

    fake.failWith = `bad key ${SECRET}`;
    const failed = await call("refresh_mcp_server", { id });
    expect(failed.isError).toBe(true);
    expect(failed.text).toContain("mcp_server_error");
    const row = await db.mcpServer.findUniqueOrThrow({ where: { id } });
    expect(row.healthError).toBe("mcp_server_error");
    expect(row.healthCheckedAt).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain(SECRET);
    const listed = ok(await call("list_mcp_servers"));
    expect(listed.servers[0].health).toEqual({
      status: "failing",
      checkedAt: row.healthCheckedAt!.toISOString(),
      code: "mcp_server_error",
    });

    fake.failWith = undefined;
    ok(await call("refresh_mcp_server", { id }));
    expect(ok(await call("get_mcp_server", { id })).health).toMatchObject({ status: "healthy", code: null });
  });

  it("lists only the caller's servers, with host and tool count, never the URL's query", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const other = await connect(await principal());
    await register(other, "theirs");
    const list = ok(await call("list_mcp_servers"));
    expect(list.servers).toEqual([
      expect.objectContaining({ id, name: "acme", host: "mcp.example.com", ownerId: p.id, toolCount: 2, yours: true }),
    ]);
    expect(JSON.stringify(list)).not.toContain("team=acme");
    expect((await other("get_mcp_server", { id })).isError).toBe(true);
    const got = ok(await call("get_mcp_server", { id }));
    expect(got.tools.map((t: Tool) => t.name)).toEqual(["search", "get_issue"]);
    expect(got.tools[0].inputSchema).toEqual({ type: "object" });
  });

  it("delete removes the server and its attachments; only the owner may delete", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
    const stranger = await connect(await principal());
    expect((await stranger("delete_mcp_server", { id })).isError).toBe(true);
    ok(await call("delete_mcp_server", { id }));
    expect(await db.mcpServer.findUnique({ where: { id } })).toBeNull();
    expect(await db.agentMcpServer.count({ where: { agentId: a.id } })).toBe(0);
  });

  describe("warm rounds: kept rounds go when the secrets an agent gets through a server change", () => {
    it("attach (new, with secrets), detach, a secretNames change and delete remove the affected agents' rounds", async () => {
      const p = await principal();
      const removed: string[] = [];
      const call = await connect(p, { removed });
      const { id } = await register(call);
      const a = await agent(p, "coding", "claude-code");
      const b = await agent(p, "coding", "claude-code");
      ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
      expect(removed).toEqual([a.id]);
      // Re-attaching only changes the allowlist: the secrets delivered are the same.
      ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search", "get_issue"] }));
      expect(removed).toEqual([a.id]);
      ok(await call("attach_mcp_server", { agentId: b.id, serverId: id, allowedTools: ["search"] }));
      removed.length = 0;

      // The same names in another order change nothing; a new list removes every attached agent's rounds.
      ok(await call("update_mcp_server", { id, secretNames: ["MCP_TOKEN"] }));
      expect(removed).toEqual([]);
      ok(await call("update_mcp_server", { id, secretNames: [] }));
      expect(removed.sort()).toEqual([a.id, b.id].sort());
      removed.length = 0;
      ok(await call("update_mcp_server", { id, secretNames: ["MCP_TOKEN"] }));
      expect(removed.sort()).toEqual([a.id, b.id].sort());
      removed.length = 0;
      ok(await call("update_mcp_server", { id, url: "https://mcp.example.com/mcp?team=other" }));
      expect(removed).toEqual([]);

      expect(ok(await call("detach_mcp_server", { agentId: a.id, serverId: id }))).toEqual({ detached: true });
      expect(removed).toEqual([a.id]);
      ok(await call("detach_mcp_server", { agentId: a.id, serverId: id }));
      expect(removed).toEqual([a.id]);
      removed.length = 0;

      ok(await call("delete_mcp_server", { id }));
      expect(removed).toEqual([b.id]);
    });

    it("attaching a server with no secrets removes nothing", async () => {
      const p = await principal();
      const removed: string[] = [];
      const call = await connect(p, { removed });
      const { id } = await register(call, "plain", []);
      const a = await agent(p, "coding", "claude-code");
      ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
      expect(removed).toEqual([]);
    });
  });

  describe("coding agents", () => {
    it("attaches to a Claude Code agent, including a 64-character exposed name, with no read-only rule", async () => {
      const p = await principal();
      const call = await connect(p);
      const long = "t".repeat(58); // "acme__" + 58 = 64 characters exposed
      fake.tools = [{ name: "search" }, { name: long }];
      const { id } = await register(call);
      const coding = await agent(p, "coding", "claude-code");
      ok(await call("attach_mcp_server", { agentId: coding.id, serverId: id, allowedTools: ["search", long] }));
      const rows = await db.agentMcpServer.findMany({ where: { agentId: coding.id } });
      expect(rows.map((r) => r.allowedTools)).toEqual([["search", long]]);
    });

    it("attaches only read-only tools to a Codex agent", async () => {
      const p = await principal();
      const call = await connect(p);
      fake.tools = [
        { name: "search", annotations: { readOnlyHint: true } },
        { name: "get_issue", annotations: { readOnlyHint: false } },
        { name: "plain" },
      ];
      const { id } = await register(call);
      const coding = await agent(p, "coding", "codex");
      ok(await call("attach_mcp_server", { agentId: coding.id, serverId: id, allowedTools: ["search"] }));
      for (const name of ["get_issue", "plain"]) {
        const refused = await call("attach_mcp_server", {
          agentId: coding.id,
          serverId: id,
          allowedTools: ["search", name],
        });
        expect(refused.isError).toBe(true);
        expect(refused.text).toContain(`Codex agents can use only tools the server marks read-only (${name} isn't).`);
      }
      // The refused attempts left the earlier allowlist alone.
      expect((await db.agentMcpServer.findFirstOrThrow({ where: { agentId: coding.id } })).allowedTools).toEqual([
        "search",
      ]);
    });

    it("treats a coding agent with no profile as Codex: a tool not marked read-only is refused", async () => {
      const p = await principal();
      const call = await connect(p);
      fake.tools = [{ name: "search", annotations: { readOnlyHint: true } }, { name: "plain" }];
      const { id } = await register(call);
      const bare = await db.agent.create({
        data: {
          name: `mcp-agent-${randomUUID()}`,
          systemPrompt: "x",
          model: "gpt-5.6-luna",
          budgetUsd: 1,
          ownerId: p.id,
          kind: "coding",
        },
      });
      agentIds.push(bare.id);
      const refused = await call("attach_mcp_server", { agentId: bare.id, serverId: id, allowedTools: ["plain"] });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("Codex agents can use only tools the server marks read-only (plain isn't).");
      ok(await call("attach_mcp_server", { agentId: bare.id, serverId: id, allowedTools: ["search"] }));
    });

    it("warns when update_agent switches an agent to Codex while it has tools not marked read-only", async () => {
      const p = await principal();
      const call = await connect(p);
      fake.tools = [
        { name: "search", annotations: { readOnlyHint: true } },
        { name: "get_issue", annotations: { readOnlyHint: false } },
        { name: "plain" },
      ];
      const { id } = await register(call);
      const coding = await agent(p, "coding", "claude-code");
      // update_agent re-validates the stored profile, which needs at least one protected path.
      await db.codingAgentProfile.update({ where: { agentId: coding.id }, data: { protectedPaths: [".github/**"] } });
      ok(
        await call("attach_mcp_server", {
          agentId: coding.id,
          serverId: id,
          allowedTools: ["search", "get_issue", "plain"],
        }),
      );
      const switched = ok(await call("update_agent", { id: coding.id, codingProfile: { provider: "codex" } }));
      expect(switched.codingProfile.provider).toBe("codex");
      expect(switched.warnings).toEqual([
        "These MCP tools aren't read-only and won't be available to Codex runs: acme__get_issue, acme__plain.",
      ]);
      // Already Codex: no repeat on an unrelated edit.
      expect(ok(await call("update_agent", { id: coding.id, systemPrompt: "y" })).warnings).toBeUndefined();
      // Back to Claude Code: nothing to warn about.
      const back = ok(
        await call("update_agent", {
          id: coding.id,
          model: "claude-sonnet-5",
          codingProfile: { provider: "claude-code" },
        }),
      );
      expect(back.warnings).toBeUndefined();
    });

    it("warns when update_agent switches an agent with native tools to Codex, and lets the change go ahead", async () => {
      const p = await principal();
      const call = await connect(p, { scopes: [...ADMIN_SCOPES], roles: ["admin"] });
      const tool = await db.tool.create({
        data: {
          name: "code_search",
          description: "x",
          paramsZod: "z.object({})",
          jsonSchema: { type: "object" },
          code: "return 1;",
          ownerId: p.id,
        },
      });
      const coding = await agent(p, "coding", "claude-code");
      const native = await agent(p);
      await db.codingAgentProfile.update({ where: { agentId: coding.id }, data: { protectedPaths: [".github/**"] } });
      try {
        for (const a of [coding, native]) {
          await db.agentTool.create({ data: { agentId: a.id, toolId: tool.id, capabilitiesGrantedById: p.id } });
        }
        // An unrelated edit of a Claude Code agent with native tools is no longer refused.
        expect(ok(await call("update_agent", { id: coding.id, systemPrompt: "y" })).warnings).toBeUndefined();
        const switched = ok(await call("update_agent", { id: coding.id, codingProfile: { provider: "codex" } }));
        expect(switched.codingProfile.provider).toBe("codex");
        expect(switched.warnings).toEqual(["These native tools won't be available to Codex runs: code_search."]);
        // Already Codex: no repeat.
        expect(ok(await call("update_agent", { id: coding.id, systemPrompt: "z" })).warnings).toBeUndefined();

        // A native agent with tools may become a coding agent: Claude Code keeps them, quietly.
        const becameClaude = ok(
          await call("update_agent", {
            id: native.id,
            kind: "coding",
            model: "claude-sonnet-5",
            codingProfile: {
              provider: "claude-code",
              repository: "your-org/your-repo",
              protectedPaths: [".github/**"],
            },
            repositoryAdminOverride: true,
          }),
        );
        expect(becameClaude.kind).toBe("coding");
        expect(becameClaude.warnings).toBeUndefined();
      } finally {
        await db.agentTool.deleteMany({ where: { toolId: tool.id } });
      }
    });

    it("warns when an agent with tools Claude Code can't be offered becomes a Claude Code agent", async () => {
      const p = await principal();
      const call = await connect(p, { scopes: [...ADMIN_SCOPES], roles: ["admin"] });
      const make = (name: string, description = "x") =>
        db.tool.create({
          data: {
            name,
            description,
            paramsZod: "z.object({})",
            jsonSchema: { type: "object" },
            code: "return 1;",
            ownerId: p.id,
          },
        });
      const good = await make("kb_ok");
      const badName = await make("kb lookup!");
      const longDescription = await make("kb_long", "x".repeat(256 * 1024 + 1));
      const native = await agent(p);
      const codex = await agent(p, "coding", "codex");
      await db.codingAgentProfile.update({ where: { agentId: codex.id }, data: { protectedPaths: [".github/**"] } });
      try {
        for (const a of [native, codex]) {
          for (const t of [good, badName, longDescription]) {
            await db.agentTool.create({ data: { agentId: a.id, toolId: t.id, capabilitiesGrantedById: p.id } });
          }
        }
        const expected = [
          'These native tools won\'t be available to Claude Code runs (a name with characters other than letters, digits, "_" and "-" or over 64 characters, or a description over 262144 characters): kb lookup!, kb_long.',
        ];
        // A native agent becoming Claude Code.
        const becameClaude = ok(
          await call("update_agent", {
            id: native.id,
            kind: "coding",
            model: "claude-sonnet-5",
            codingProfile: {
              provider: "claude-code",
              repository: "your-org/your-repo",
              protectedPaths: [".github/**"],
            },
            repositoryAdminOverride: true,
          }),
        );
        expect(becameClaude.warnings).toEqual(expected);
        // Already Claude Code: no repeat.
        expect(ok(await call("update_agent", { id: native.id, systemPrompt: "y" })).warnings).toBeUndefined();
        // A Codex agent switching to Claude Code.
        const switched = ok(
          await call("update_agent", {
            id: codex.id,
            model: "claude-sonnet-5",
            codingProfile: { provider: "claude-code" },
          }),
        );
        expect(switched.codingProfile.provider).toBe("claude-code");
        expect(switched.warnings).toEqual(expected);
      } finally {
        await db.agentTool.deleteMany({ where: { toolId: { in: [good.id, badName.id, longDescription.id] } } });
      }
    });

    it("warns when a native agent with tools becomes a Codex coding agent", async () => {
      const p = await principal();
      const call = await connect(p, { scopes: [...ADMIN_SCOPES], roles: ["admin"] });
      const tool = await db.tool.create({
        data: {
          name: "kb_lookup",
          description: "x",
          paramsZod: "z.object({})",
          jsonSchema: { type: "object" },
          code: "return 1;",
          ownerId: p.id,
        },
      });
      const native = await agent(p);
      try {
        await db.agentTool.create({ data: { agentId: native.id, toolId: tool.id, capabilitiesGrantedById: p.id } });
        const switched = ok(
          await call("update_agent", {
            id: native.id,
            kind: "coding",
            codingProfile: { provider: "codex", repository: "your-org/your-repo", protectedPaths: [".github/**"] },
            repositoryAdminOverride: true,
          }),
        );
        expect(switched.kind).toBe("coding");
        expect(switched.warnings).toEqual(["These native tools won't be available to Codex runs: kb_lookup."]);
      } finally {
        await db.agentTool.deleteMany({ where: { toolId: tool.id } });
      }
    });

    it("gives no warning on a switch to Codex when every attached tool is read-only", async () => {
      const p = await principal();
      const call = await connect(p);
      fake.tools = [{ name: "search", annotations: { readOnlyHint: true } }];
      const { id } = await register(call);
      const coding = await agent(p, "coding", "claude-code");
      await db.codingAgentProfile.update({ where: { agentId: coding.id }, data: { protectedPaths: [".github/**"] } });
      ok(await call("attach_mcp_server", { agentId: coding.id, serverId: id, allowedTools: ["search"] }));
      const switched = ok(await call("update_agent", { id: coding.id, codingProfile: { provider: "codex" } }));
      expect(switched.warnings).toBeUndefined();
    });

    it("leaves native agents free to attach tools that are not read-only", async () => {
      const p = await principal();
      const call = await connect(p);
      fake.tools = [{ name: "plain" }];
      const { id } = await register(call);
      const a = await agent(p);
      ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["plain"] }));
    });
  });

  it("attach checks agent ownership, kind, server ownership, tool names and the time limit", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);

    const q = await principal();
    const theirs = await agent(q);
    expect(
      (await call("attach_mcp_server", { agentId: theirs.id, serverId: id, allowedTools: ["search"] })).isError,
    ).toBe(true);
    const qCall = await connect(q);
    const qServer = await register(qCall, "qserver");
    const foreign = await call("attach_mcp_server", { agentId: a.id, serverId: qServer.id, allowedTools: ["search"] });
    expect(foreign.isError).toBe(true);
    expect(foreign.text).toContain("not found");

    expect((await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: [] })).isError).toBe(true);
    expect((await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["*"] })).isError).toBe(true);
    const unknown = await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search", "nope"] });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain("nope");
    const dup = await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search", "search"] });
    expect(dup.isError).toBe(true);
    const slow = await call("attach_mcp_server", {
      agentId: a.id,
      serverId: id,
      allowedTools: ["search"],
      callTimeoutMs: 10_000_000,
    });
    expect(slow.isError).toBe(true);
    expect(slow.text).toMatch(/at most \d+/);
    expect(
      (await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"], callTimeoutMs: 999 }))
        .isError,
    ).toBe(true);

    ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"], callTimeoutMs: 5000 }));
    let row = await db.agentMcpServer.findUniqueOrThrow({
      where: { agentId_serverId: { agentId: a.id, serverId: id } },
    });
    expect(row).toMatchObject({ allowedTools: ["search"], callTimeoutMs: 5000, attachedById: p.id });
    // Re-attach replaces; an omitted callTimeoutMs is cleared.
    ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["get_issue"] }));
    row = await db.agentMcpServer.findUniqueOrThrow({ where: { agentId_serverId: { agentId: a.id, serverId: id } } });
    expect(row).toMatchObject({ allowedTools: ["get_issue"], callTimeoutMs: null });

    ok(await call("detach_mcp_server", { agentId: a.id, serverId: id }));
    expect(await db.agentMcpServer.count({ where: { agentId: a.id } })).toBe(0);
  });

  it("attach refuses exposed names that clash with built-ins, attached tools or another server's tools", async () => {
    const p = await principal();
    const call = await connect(p);
    fake.tools = [{ name: "search" }, { name: "get_issue" }];
    const acme = await register(call, "acme");
    const a = await agent(p);

    const tool = await db.tool.create({
      data: {
        name: "acme__search",
        description: "d",
        paramsZod: "z.object({})",
        jsonSchema: {},
        code: "",
        ownerId: p.id,
      },
    });
    await db.agentTool.create({ data: { agentId: a.id, toolId: tool.id, attachedById: p.id } });
    const clash = await call("attach_mcp_server", { agentId: a.id, serverId: acme.id, allowedTools: ["search"] });
    expect(clash.isError).toBe(true);
    expect(clash.text).toContain("acme__search");
    await db.agentTool.deleteMany({ where: { agentId: a.id } });

    // Server "delegate_to_x" makes reserved delegate_to_* names.
    const delegate = await register(call, "delegate_to_x");
    const reserved = await call("attach_mcp_server", {
      agentId: a.id,
      serverId: delegate.id,
      allowedTools: ["search"],
    });
    expect(reserved.isError).toBe(true);
    expect(reserved.text).toContain("delegate_to_x__search");

    // Two tools of one server mapping to the same exposed name.
    fake.tools = [{ name: "get.issue" }, { name: "get_issue" }, { name: "get__issue" }];
    const odd = await register(call, "odd");
    const same = await call("attach_mcp_server", {
      agentId: a.id,
      serverId: odd.id,
      allowedTools: ["get.issue", "get_issue"],
    });
    expect(same.isError).toBe(true);
    expect(same.text).toContain("odd__get_issue");

    // Another server's exposed name already on the agent: odd + get__issue = odd__get + issue.
    ok(await call("attach_mcp_server", { agentId: a.id, serverId: odd.id, allowedTools: ["get__issue"] }));
    fake.tools = [{ name: "issue" }];
    const odd2 = await register(call, "odd__get");
    const cross = await call("attach_mcp_server", { agentId: a.id, serverId: odd2.id, allowedTools: ["issue"] });
    expect(cross.isError).toBe(true);
    expect(cross.text).toContain("odd__get__issue");
  });

  it("the clash check refuses a built-in repository tool name (no server and tool name can produce one)", async () => {
    const p = await principal();
    const a = await agent(p);
    const refused = assertNoClash(db, a.id, "no-server", ["acme__search", "repo_read_file"]);
    await expect(refused).rejects.toBeInstanceOf(McpError);
    await expect(refused).rejects.toMatchObject({
      httpStatus: 409,
      message: expect.stringContaining('"repo_read_file" clashes with a built-in repository tool'),
    });
    await expect(assertNoClash(db, a.id, "no-server", ["acme__search"])).resolves.toBeUndefined();
  });

  it("attach to an agent the caller can't read is a 404; only the agent's owner may detach", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));

    const q = await principal();
    const qCall = await connect(q);
    const qServer = await register(qCall, "qserver");
    // q has no grant on p's agent at all: the same answer as a missing agent.
    const hidden = await qCall("attach_mcp_server", { agentId: a.id, serverId: qServer.id, allowedTools: ["search"] });
    const missing = await qCall("attach_mcp_server", {
      agentId: "no-such-agent",
      serverId: qServer.id,
      allowedTools: ["search"],
    });
    expect(hidden.isError).toBe(true);
    expect(missing.isError).toBe(true);
    expect(hidden.text).toBe(missing.text.replace("no-such-agent", a.id));
    expect(hidden.text).toMatch(/not found/i);

    const detach = await qCall("detach_mcp_server", { agentId: a.id, serverId: id });
    expect(detach.isError).toBe(true);
    expect(await db.agentMcpServer.count({ where: { agentId: a.id, serverId: id } })).toBe(1);
  });

  describe("sharing through grants", () => {
    const grant = (call: Call, resourceId: string, to: Principal | "everyone", level: string) =>
      call("grant_access", {
        resourceType: "mcp_server",
        resourceId,
        grantee: to === "everyone" ? "everyone" : { subject: to.subject },
        level,
      });

    async function shared(level: string) {
      const owner = await principal();
      const guest = await principal();
      const ownerCall = await connect(owner);
      const guestCall = await connect(guest);
      const { id } = await register(ownerCall);
      ok(await grant(ownerCall, id, guest, level));
      return { owner, guest, ownerCall, guestCall, id };
    }

    it("only the owner grants; anyone else gets a 404", async () => {
      const { guestCall, id, ownerCall } = await shared("use");
      const third = await principal();
      const stranger = await connect(await principal());
      expect((await grant(stranger, id, third, "use")).text).toContain("not found");
      // The grantee can't re-grant either, nor list or revoke.
      const g = await grant(guestCall, id, third, "read");
      expect(g.isError).toBe(true);
      expect(g.text).toContain("not found");
      expect(
        (await guestCall("revoke_access", { resourceType: "mcp_server", resourceId: id, grantee: "everyone" })).isError,
      ).toBe(true);
      expect((await guestCall("list_access", { resourceType: "mcp_server", resourceId: id })).isError).toBe(true);
      const listed = ok(await ownerCall("list_access", { resourceType: "mcp_server", resourceId: id }));
      expect(listed.grants).toHaveLength(1);
      expect(listed.grants[0].level).toBe("use");
    });

    it("use lets the grantee attach to their own agent; read gets 403 'needs use access' but can get the server", async () => {
      const { guest, guestCall, id, ownerCall, owner } = await shared("use");
      const a = await agent(guest);
      ok(await guestCall("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
      expect(await db.agentMcpServer.count({ where: { agentId: a.id } })).toBe(1);
      // Not their own agent: still refused, by the agent check.
      const ownersAgent = await agent(owner);
      expect(
        (await guestCall("attach_mcp_server", { agentId: ownersAgent.id, serverId: id, allowedTools: ["search"] }))
          .isError,
      ).toBe(true);
      // Downgrade to read: new attaches refused.
      ok(await grant(ownerCall, id, guest, "read"));
      const b = await agent(guest);
      const refused = await guestCall("attach_mcp_server", { agentId: b.id, serverId: id, allowedTools: ["search"] });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("needs use access");
      const got = ok(await guestCall("get_mcp_server", { id }));
      expect(got.tools.map((t: Tool) => t.name)).toEqual(["search", "get_issue"]);
      expect(got.yours).toBe(false);
      expect(got.secretNames).toBeUndefined();
      expect(JSON.stringify(got)).not.toContain("team=acme");
      expect(got.host).toBe("mcp.example.com");
    });

    it("a grantee can't update, refresh or delete; list shows the shared server with yours false and no secretNames", async () => {
      const { guestCall, id } = await shared("write");
      for (const [tool, args] of [
        ["update_mcp_server", { id, url: "https://mcp.example.com/other" }],
        ["refresh_mcp_server", { id }],
        ["delete_mcp_server", { id }],
      ] as const) {
        const r = await guestCall(tool, args);
        expect(r.isError, tool).toBe(true);
        expect(r.text, tool).toContain("not found");
      }
      const own = await register(guestCall, "guestsrv");
      const list = ok(await guestCall("list_mcp_servers"));
      const row = list.servers.find((s: { id: string }) => s.id === id);
      expect(row).toMatchObject({ yours: false, name: "acme", host: "mcp.example.com" });
      expect(row.secretNames).toBeUndefined();
      expect(list.servers.find((s: { id: string }) => s.id === own.id)).toMatchObject({
        yours: true,
        secretNames: ["MCP_TOKEN"],
      });
      expect(JSON.stringify(list)).not.toContain(SECRET);
    });

    it("revoke_access stops new attaches and removes the grantee's attachments; the owner's stay", async () => {
      const { owner, guest, guestCall, id, ownerCall } = await shared("use");
      const a = await agent(guest);
      ok(await guestCall("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
      const own = await agent(owner);
      ok(await ownerCall("attach_mcp_server", { agentId: own.id, serverId: id, allowedTools: ["search"] }));
      // Someone else still holding use through their own grant keeps theirs.
      const third = await principal();
      ok(await grant(ownerCall, id, third, "use"));
      const thirdAgent = await agent(third);
      ok(
        await (
          await connect(third)
        )("attach_mcp_server", { agentId: thirdAgent.id, serverId: id, allowedTools: ["search"] }),
      );
      const revoked = ok(
        await ownerCall("revoke_access", {
          resourceType: "mcp_server",
          resourceId: id,
          grantee: { subject: guest.subject },
        }),
      );
      expect(revoked).toEqual({ revoked: true, attachmentsRemoved: 1 });
      const b = await agent(guest);
      expect(
        (await guestCall("attach_mcp_server", { agentId: b.id, serverId: id, allowedTools: ["search"] })).isError,
      ).toBe(true);
      expect((await guestCall("get_mcp_server", { id })).isError).toBe(true);
      expect((ok(await guestCall("list_mcp_servers")).servers as unknown[]).length).toBe(0);
      expect(await db.agentMcpServer.count({ where: { agentId: a.id } })).toBe(0);
      expect(await db.agentMcpServer.count({ where: { agentId: own.id, serverId: id } })).toBe(1);
      expect(await db.agentMcpServer.count({ where: { agentId: thirdAgent.id, serverId: id } })).toBe(1);
      // Revoking again removes nothing more.
      expect(
        ok(
          await ownerCall("revoke_access", {
            resourceType: "mcp_server",
            resourceId: id,
            grantee: { subject: guest.subject },
          }),
        ),
      ).toEqual({ revoked: false });
    });

    it("lowering a grant to read removes the grantee's attachments; raising one removes nothing", async () => {
      const { owner, guest, guestCall, id, ownerCall } = await shared("use");
      const a = await agent(guest);
      ok(await guestCall("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
      const own = await agent(owner);
      ok(await ownerCall("attach_mcp_server", { agentId: own.id, serverId: id, allowedTools: ["search"] }));
      const raised = ok(await grant(ownerCall, id, guest, "write"));
      expect(raised.attachmentsRemoved).toBeUndefined();
      expect(await db.agentMcpServer.count({ where: { agentId: a.id } })).toBe(1);
      const lowered = ok(await grant(ownerCall, id, guest, "read"));
      expect(lowered).toMatchObject({ granted: true, level: "read", attachmentsRemoved: 1 });
      expect(await db.agentMcpServer.count({ where: { agentId: a.id } })).toBe(0);
      expect(await db.agentMcpServer.count({ where: { agentId: own.id, serverId: id } })).toBe(1);
    });

    it("lowering or revoking an everyone use grant removes attachments that relied on it", async () => {
      const owner = await principal();
      const ownerCall = await connect(owner);
      const { id } = await register(ownerCall);
      ok(await grant(ownerCall, id, "everyone", "use"));
      const own = await agent(owner);
      ok(await ownerCall("attach_mcp_server", { agentId: own.id, serverId: id, allowedTools: ["search"] }));
      const attachAs = async () => {
        const guest = await principal();
        const a = await agent(guest);
        ok(
          await (
            await connect(guest)
          )("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }),
        );
        return a;
      };
      // A guest with their own use grant keeps theirs when everyone drops.
      const named = await principal();
      ok(await grant(ownerCall, id, named, "use"));
      const namedAgent = await agent(named);
      ok(
        await (
          await connect(named)
        )("attach_mcp_server", { agentId: namedAgent.id, serverId: id, allowedTools: ["search"] }),
      );

      const first = await attachAs();
      expect(ok(await grant(ownerCall, id, "everyone", "read")).attachmentsRemoved).toBe(1);
      expect(await db.agentMcpServer.count({ where: { agentId: first.id } })).toBe(0);

      ok(await grant(ownerCall, id, "everyone", "use"));
      const second = await attachAs();
      expect(
        ok(await ownerCall("revoke_access", { resourceType: "mcp_server", resourceId: id, grantee: "everyone" })),
      ).toEqual({ revoked: true, attachmentsRemoved: 1 });
      expect(await db.agentMcpServer.count({ where: { agentId: second.id } })).toBe(0);
      expect(await db.agentMcpServer.count({ where: { agentId: own.id, serverId: id } })).toBe(1);
      expect(await db.agentMcpServer.count({ where: { agentId: namedAgent.id, serverId: id } })).toBe(1);
    });

    it("delete_mcp_server removes the server's grants", async () => {
      const { guest, ownerCall, id } = await shared("use");
      expect(await db.resourceGrant.count({ where: { resourceType: "mcp_server", resourceId: id } })).toBe(1);
      ok(await ownerCall("delete_mcp_server", { id }));
      expect(await db.resourceGrant.count({ where: { resourceType: "mcp_server", resourceId: id } })).toBe(0);
      void guest;
    });

    it("everyone may get at most use, and use works for any signed-in principal", async () => {
      const owner = await principal();
      const ownerCall = await connect(owner);
      const { id } = await register(ownerCall);
      const tooHigh = await grant(ownerCall, id, "everyone", "write");
      expect(tooHigh.isError).toBe(true);
      expect(tooHigh.text).toContain("at most use");
      ok(await grant(ownerCall, id, "everyone", "use"));
      const guest = await principal();
      const guestCall = await connect(guest);
      const a = await agent(guest);
      ok(await guestCall("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
      // Bad level for the type.
      expect((await grant(ownerCall, id, guest, "execute")).isError).toBe(true);
    });

    it("an agent holding an MCP server can't be made public-write", async () => {
      const owner = await principal();
      const call = await connect(owner);
      const { id } = await register(call);
      const a = await agent(owner);
      ok(await call("attach_mcp_server", { agentId: a.id, serverId: id, allowedTools: ["search"] }));
      const r = await call("grant_access", {
        resourceType: "agent",
        resourceId: a.id,
        grantee: "everyone",
        level: "write",
      });
      expect(r.isError).toBe(true);
      expect(r.text).toContain("MCP servers");
    });
  });
});
