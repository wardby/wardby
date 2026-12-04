import { afterEach, describe, it, expect, vi } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { buildMcpServer } from "../server.js";
import { registerToolAuthoringTools } from "./tools.js";
import type { McpRequestContext } from "../context.js";
import { Prisma } from "#prisma";
import { fakeResourceGrants, type FakeGrantSeed } from "../../core/grants.test-support.js";

const CANONICAL_URI = "https://host/mcp";
const fakeProviders = {
  datastore: { get: async () => undefined, set: async () => {}, delete: async () => {} },
} as unknown as import("../../providers/index.js").ProviderRegistry;

interface FakeToolRow {
  id: string;
  name: string;
  description: string;
  paramsZod: string;
  jsonSchema: unknown;
  code: string;
  ownerId: string | null;
  timeoutMs?: number | null;
  requires?: unknown;
  probe?: unknown;
}
interface FakeAgentRow {
  id: string;
  name?: string;
  ownerId: string | null;
  kind?: "native" | "coding";
  codingProfile?: { provider: string } | null;
}

function fakeDb(
  tools: FakeToolRow[] = [],
  agents: FakeAgentRow[] = [],
  grants: FakeGrantSeed[] = [],
  agentSecrets: { agentId: string; boundName: string; broker: unknown }[] = [],
  mcpAttachments: { agentId: string; allowedTools: string[]; server: { id: string; name: string } }[] = [],
) {
  const toolRows = new Map(tools.map((t) => [t.id, t]));
  const agentRows = new Map(agents.map((a) => [a.id, a]));
  const attachments: {
    agentId: string;
    toolId: string;
    allowedSecrets?: string[];
    allowedDatastorePrefixes?: string[];
    allowedHosts?: string[];
    attachedById?: string | null;
    capabilitiesGrantedById?: string | null;
  }[] = [];
  let counter = toolRows.size;
  const isolationLevels: unknown[] = [];

  const transactionDb = {
    // The tool history (core/tool-versions.ts): nothing recorded in these fakes.
    $executeRaw: async () => 0,
    toolVersion: { findFirst: async () => null },
    solutionGroupMember: { deleteMany: async () => ({ count: 0 }) },
    resourceGrant: fakeResourceGrants(grants),
    agentMcpServer: {
      findMany: async ({ where }: { where: { agentId: string } }) =>
        mcpAttachments.filter((a) => a.agentId === where.agentId),
    },
    agentSecret: {
      findMany: async ({ where }: { where: { agentId: string; boundName: { in: string[] } } }) =>
        agentSecrets
          .filter((a) => a.agentId === where.agentId && where.boundName.in.includes(a.boundName))
          .map((a) => ({ agentId: a.agentId, boundName: a.boundName, secret: { broker: a.broker } })),
    },
    tool: {
      create: async ({ data }: { data: Partial<FakeToolRow> & { name: string } }) => {
        // Mirrors Tool's unique index, so a duplicate surfaces as the same
        // P2002 the real database raises.
        if ([...toolRows.values()].some((t) => t.ownerId === (data.ownerId ?? null) && t.name === data.name)) {
          throw new Prisma.PrismaClientKnownRequestError("Invalid `prisma.tool.create()` invocation", {
            code: "P2002",
            clientVersion: "test",
            meta: { modelName: "Tool" },
          });
        }
        const row: FakeToolRow = {
          id: `tool_${++counter}`,
          description: "",
          paramsZod: "",
          jsonSchema: {},
          code: "",
          ownerId: null,
          ...data,
        };
        toolRows.set(row.id, row);
        return row;
      },
      findUnique: async ({ where }: { where: { id: string } }) => toolRows.get(where.id) ?? null,
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const row = toolRows.get(where.id);
        if (!row) throw new Error(`no tool ${where.id}`);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Partial<FakeToolRow> }) => {
        const row = { ...toolRows.get(where.id)!, ...data };
        toolRows.set(where.id, row);
        return row;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        // Mirrors AgentTool.toolId's ON DELETE RESTRICT.
        if (attachments.some((a) => a.toolId === where.id)) {
          throw new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", {
            code: "P2003",
            clientVersion: "test",
            meta: { modelName: "Tool" },
          });
        }
        const row = toolRows.get(where.id)!;
        toolRows.delete(where.id);
        return row;
      },
      findMany: async ({ where }: { where?: { OR?: { ownerId: string | null }[] } } = {}) => {
        const all = [...toolRows.values()];
        if (!where?.OR) return all;
        return all.filter((r) => where.OR!.some((cond) => r.ownerId === cond.ownerId));
      },
    },
    agent: {
      findUnique: async ({ where }: { where: { id: string } }) => agentRows.get(where.id) ?? null,
    },
    runHook: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    agentTool: {
      findUnique: async ({ where }: { where: { agentId_toolId: { agentId: string; toolId: string } } }) =>
        attachments.find(
          (a) => a.agentId === where.agentId_toolId.agentId && a.toolId === where.agentId_toolId.toolId,
        ) ?? null,
      create: async ({ data }: { data: { agentId: string; toolId: string } }) => {
        attachments.push(data);
        return data;
      },
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { agentId_toolId: { agentId: string; toolId: string } };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) => {
        const idx = attachments.findIndex(
          (a) => a.agentId === where.agentId_toolId.agentId && a.toolId === where.agentId_toolId.toolId,
        );
        if (idx === -1) {
          const row = {
            agentId: where.agentId_toolId.agentId,
            toolId: where.agentId_toolId.toolId,
            allowedSecrets: [],
            allowedDatastorePrefixes: [],
            allowedHosts: [],
            ...create,
          };
          attachments.push(row);
          return row;
        }
        attachments[idx] = { ...attachments[idx], ...update };
        return attachments[idx];
      },
      deleteMany: async ({ where }: { where: { agentId: string | { in: string[] }; toolId: string } }) => {
        const matchesAgent = (agentId: string) =>
          typeof where.agentId === "string" ? agentId === where.agentId : where.agentId.in.includes(agentId);
        const before = attachments.length;
        const kept = attachments.filter((a) => !(matchesAgent(a.agentId) && a.toolId === where.toolId));
        attachments.length = 0;
        attachments.push(...kept);
        return { count: before - kept.length };
      },
      findMany: async ({ where }: { where: { agentId?: string; toolId?: string } }) =>
        attachments
          .filter(
            (a) =>
              (where.agentId === undefined || a.agentId === where.agentId) &&
              (where.toolId === undefined || a.toolId === where.toolId),
          )
          .map((a) => {
            const agent = agentRows.get(a.agentId);
            return {
              ...a,
              tool: toolRows.get(a.toolId),
              agent: { id: a.agentId, name: agent?.name ?? a.agentId, ownerId: agent?.ownerId ?? null },
            };
          }),
      findFirst: async ({ where }: { where: { agentId: string; toolId: { not: string }; tool: { name: string } } }) => {
        const hit = attachments.find(
          (a) =>
            a.agentId === where.agentId &&
            a.toolId !== where.toolId.not &&
            toolRows.get(a.toolId)?.name === where.tool.name,
        );
        return hit ? { tool: toolRows.get(hit.toolId) } : null;
      },
    },
  };
  return {
    ...transactionDb,
    // Records each transaction's isolation level, so the tests can pin the
    // Serializable isolation the cross-owner checks depend on (this fake
    // itself can't produce a serialization conflict).
    isolationLevels,
    $transaction: async <T>(
      callback: (tx: typeof transactionDb) => Promise<T>,
      options?: { isolationLevel?: unknown },
    ) => {
      isolationLevels.push(options?.isolationLevel);
      return callback(transactionDb);
    },
  } as unknown as import("#prisma").PrismaClient;
}

function isolationLevelsOf(db: import("#prisma").PrismaClient): unknown[] {
  return (db as unknown as { isolationLevels: unknown[] }).isolationLevels;
}

function fakeCtx(
  db: ReturnType<typeof fakeDb>,
  principalId: string,
  scopes: string[],
  extra: Partial<McpRequestContext> = {},
): McpRequestContext {
  return {
    ...extra,
    principal: { id: principalId, subject: principalId, createdAt: new Date() },
    scopes: new Set(scopes),
    canonicalUri: CANONICAL_URI,
    providers: fakeProviders,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
}

async function connectClient(mcp: ReturnType<typeof buildMcpServer>) {
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const EVERYONE_EXECUTE = (agentId: string): FakeGrantSeed => ({
  resourceType: "agent",
  resourceId: agentId,
  granteeKind: "everyone",
  level: "execute",
});

function parseText(result: { content: { text: string }[] }): unknown {
  return JSON.parse(result.content[0].text);
}

describe("tool authoring tools", () => {
  it("private-agent listings do not reveal attached tools to another owner", async () => {
    const db = fakeDb(
      [
        {
          id: "t",
          name: "private",
          description: "x",
          paramsZod: "private schema",
          jsonSchema: {},
          code: "private source",
          ownerId: "p2",
        },
      ],
      [{ id: "a", ownerId: "p2" }],
    );
    await db.agentTool.create({ data: { agentId: "a", toolId: "t" } });
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);
    const result = await client.callTool({ name: "list_tools", arguments: { agentId: "a" } });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("not found");
    expect(JSON.stringify(result)).not.toContain("private source");
    await client.close();
  });
  it("public agents and catalog expose only public metadata and the caller's own source", async () => {
    const tools = ["p1", "p2", null].map((ownerId, i) => ({
      id: `t${i}`,
      name: `tool${i}`,
      description: "description",
      paramsZod: "schema",
      jsonSchema: {},
      code: `source${i}`,
      ownerId,
    }));
    // An owner-less agent is readable through the migration's everyone grant.
    const db = fakeDb(tools, [{ id: "a", ownerId: null }], [EVERYONE_EXECUTE("a")]);
    for (const tool of tools) await db.agentTool.create({ data: { agentId: "a", toolId: tool.id } });
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);
    for (const args of [{}, { agentId: "a" }]) {
      const result = await client.callTool({ name: "list_tools", arguments: args });
      const rows = parseText(result as never) as Record<string, unknown>[];
      expect(rows).toHaveLength(2);
      expect(rows[0].code).toBe("source0");
      // `public: true` tells a public tool apart from the caller's own
      // same-named one now that names are only unique per owner.
      expect(rows[1]).toEqual({
        id: "t2",
        name: "tool2",
        description: "description",
        public: true,
        health: { status: "unknown", checkedAt: null, code: null },
      });
    }
    await client.close();
  });
  it("create_tool persists a valid tool with cached jsonSchema", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_tool",
      arguments: {
        name: "greet",
        description: "says hi",
        paramsZod: "z.object({ name: z.string() })",
        code: "return `hi ${params.name}`;",
      },
    });
    expect(result.isError).toBeFalsy();
    const body = parseText(result as never) as { name: string; jsonSchema: unknown; ownerId: string };
    expect(body.name).toBe("greet");
    expect(body.jsonSchema).toBeTruthy();
    expect(body.ownerId).toBe("p1");
    await client.close();
  });

  it("create_tool, update_tool and list_tools carry requires and probe; null clears; bad input is a 400", async () => {
    const db = fakeDb([
      {
        id: "pub",
        name: "shared",
        description: "d",
        paramsZod: "z.object({})",
        jsonSchema: {},
        code: "c",
        ownerId: null,
        requires: { secrets: ["K"], hosts: ["h.example.com"], datastorePrefixes: [] },
        probe: { args: {} },
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);
    const create = (extra: Record<string, unknown>) =>
      client.callTool({
        name: "create_tool",
        arguments: {
          name: `t${Math.random()}`,
          description: "d",
          paramsZod: 'z.object({ action: z.enum(["version"]) })',
          code: "return 1;",
          ...extra,
        },
      });

    const made = parseText(
      (await create({
        requires: { secrets: ["B", "A", "A"], hosts: ["Sourcebot.Example.com"] },
        probe: { args: { action: "version" } },
      })) as never,
    ) as { id: string; requires: unknown; probe: unknown };
    expect(made.requires).toEqual({ secrets: ["A", "B"], hosts: ["sourcebot.example.com"], datastorePrefixes: [] });
    expect(made.probe).toEqual({ args: { action: "version" } });

    for (const bad of [
      { requires: { hosts: ["*"] } },
      { requires: { nope: [] } },
      { probe: { args: { action: "x" } } },
    ]) {
      const res = await create(bad);
      expect(res.isError).toBe(true);
    }

    const updated = parseText(
      (await client.callTool({
        name: "update_tool",
        arguments: { toolId: made.id, requires: null, probe: { args: { action: "version" } } },
      })) as never,
    ) as { requires: unknown; probe: unknown };
    expect(updated.probe).toEqual({ args: { action: "version" } });
    // The fake keeps the DbNull marker the real database turns into NULL.
    expect(updated.requires).not.toHaveProperty("secrets");
    const badProbe = await client.callTool({
      name: "update_tool",
      arguments: { toolId: made.id, probe: { args: { action: "nope" } } },
    });
    expect(badProbe.isError).toBe(true);
    // Changing paramsZod so the stored probe no longer fits is refused too.
    const breaksProbe = await client.callTool({
      name: "update_tool",
      arguments: { toolId: made.id, paramsZod: "z.object({ other: z.string() })" },
    });
    expect(breaksProbe.isError).toBe(true);

    // A reader who does not own the tool still sees what it declares, never its code.
    const listed = parseText((await client.callTool({ name: "list_tools", arguments: {} })) as never) as Record<
      string,
      unknown
    >[];
    const shared = listed.find((t) => t.id === "pub")!;
    expect(shared.requires).toEqual({ secrets: ["K"], hosts: ["h.example.com"], datastorePrefixes: [] });
    expect(shared.probe).toEqual({ args: {} });
    expect(shared).not.toHaveProperty("code");
    await client.close();
  });

  it("create_tool keeps a Zod 3-only paramsZod working this release and warns that it stops in the next", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const zod3 = await client.callTool({
      name: "create_tool",
      arguments: {
        name: "legacy",
        description: "x",
        paramsZod: "z.object({ city: z.ostring() }).nonstrict()",
        code: "return 1;",
      },
    });
    expect(zod3.isError).toBeFalsy();
    const body = parseText(zod3 as never) as { name: string; warnings?: string[] };
    expect(body.name).toBe("legacy");
    expect(body.warnings).toHaveLength(1);
    expect(body.warnings?.[0]).toContain(
      'Tool "legacy"\'s paramsZod uses Zod 3 API that Zod 4 removed: z.ostring(), .nonstrict().',
    );
    expect(body.warnings?.[0]).toContain("Zod 3 schemas stop working in the next release");

    const zod4 = await client.callTool({
      name: "create_tool",
      arguments: { name: "modern", description: "x", paramsZod: "z.object({ city: z.string() })", code: "return 1;" },
    });
    expect(parseText(zod4 as never)).not.toHaveProperty("warnings");
    await client.close();
  });

  it("dry_run_tool validates against a Zod 3-only paramsZod and warns about the next release", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const call = (paramsZod: string, sampleArgs: object) =>
      client.callTool({ name: "dry_run_tool", arguments: { paramsZod, code: "return params;", sampleArgs } });
    const zod3 = parseText(
      (await call("z.object({ city: z.ostring() }).nonstrict()", { city: "Oslo", x: 1 })) as never,
    ) as {
      result: { ok: boolean; value?: unknown };
      warnings?: string[];
    };
    expect(zod3.result).toEqual({ ok: true, value: { city: "Oslo", x: 1 } });
    expect(zod3.warnings).toHaveLength(1);
    expect(zod3.warnings?.[0]).toMatch(
      /^This paramsZod uses Zod 3 API that Zod 4 removed: z\.ostring\(\), \.nonstrict\(\)\. /,
    );

    // Compiles with both, but Zod 4 applies a default inside .partial(): a different parsed value.
    const differs = parseText((await call("z.object({ a: z.string().default('x') }).partial()", {})) as never) as {
      result: { ok: boolean; value?: unknown };
      warnings?: string[];
    };
    expect(differs.result).toEqual({ ok: true, value: {} });
    expect(differs.warnings?.[0]).toMatch(
      /^This paramsZod parses the sample arguments to a different value with Zod 4\./,
    );

    const same = parseText((await call("z.object({ city: z.string() })", { city: "Oslo" })) as never);
    expect(same).not.toHaveProperty("warnings");
    await client.close();
  });

  it("list_tools shows the Zod 3 window warning on the caller's own tools, and re-checks a changed paramsZod", async () => {
    const row = (id: string, ownerId: string, paramsZod: string) => ({
      id,
      name: id,
      description: "d",
      paramsZod,
      jsonSchema: {},
      code: "return 1;",
      ownerId,
    });
    const zod3 = "z.object({ city: z.ostring() }).nonstrict()";
    const db = fakeDb([row("legacy", "p1", zod3), row("modern", "p1", "z.object({ city: z.string() })")]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);
    const list = async () =>
      Object.fromEntries(
        (
          parseText((await client.callTool({ name: "list_tools", arguments: {} })) as never) as {
            name: string;
            warnings?: string[];
          }[]
        ).map((t) => [t.name, t]),
      );

    const first = await list();
    expect(first.legacy.warnings).toEqual([
      expect.stringContaining(
        'Tool "legacy"\'s paramsZod uses Zod 3 API that Zod 4 removed: z.ostring(), .nonstrict().',
      ),
    ]);
    expect(first.modern).not.toHaveProperty("warnings");

    // The warning follows the paramsZod text, never a stale cached result.
    const fixed = await client.callTool({
      name: "update_tool",
      arguments: { toolId: "legacy", paramsZod: "z.object({ city: z.string().optional() }).passthrough()" },
    });
    expect(parseText(fixed as never)).not.toHaveProperty("warnings");
    await db.tool.update({ where: { id: "modern" }, data: { paramsZod: "z.object({ ip: z.string().ip() })" } });
    const second = await list();
    expect(second.legacy).not.toHaveProperty("warnings");
    expect(second.modern.warnings).toEqual([expect.stringContaining("Zod 4 removed: .ip().")]);
    await client.close();
  });

  it("create_tool reports a duplicate name for the caller as a friendly 409 naming the tool", async () => {
    const db = fakeDb([
      { id: "t1", name: "greet", description: "x", paramsZod: "z.object({})", jsonSchema: {}, code: "", ownerId: "p1" },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_tool",
      arguments: { name: "greet", description: "x", paramsZod: "z.object({})", code: "return 1;" },
    });
    expect(result.isError).toBe(true);
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toContain('A tool named "greet" already exists for your principal.');
    expect(text).not.toContain("Invalid `prisma");
    await client.close();
  });

  it("create_tool rejects a name reserved for a built-in memory tool", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_tool",
      arguments: { name: "memory_get", description: "x", paramsZod: "z.object({})", code: "return 1;" },
    });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/reserved/i);

    const stored = await db.tool.findMany();
    expect(stored.length).toBe(0);
    await client.close();
  });

  it("create_tool rejects every name a runtime built-in shadows", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    for (const name of ["parent_memory_get", "subagent_memory_get", "delegate_to_x"]) {
      const result = await client.callTool({
        name: "create_tool",
        arguments: { name, description: "x", paramsZod: "z.object({})", code: "return 1;" },
      });
      expect(result.isError, name).toBe(true);
      expect((result.content as { text: string }[])[0].text, name).toMatch(/reserved/i);
    }
    expect(await db.tool.findMany()).toHaveLength(0);
    await client.close();
  });

  it("create_tool with invalid Zod source returns a structured error and persists nothing", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_tool",
      arguments: { name: "bad", description: "x", paramsZod: "not valid zod {{{", code: "return 1;" },
    });
    expect(result.isError).toBeFalsy();
    const body = parseText(result as never) as { ok: boolean; errorKind?: string; errorMessage?: string };
    expect(body.ok).toBe(false);
    expect(body.errorMessage).toBeTruthy();

    const stored = await db.tool.findMany();
    expect(stored.length).toBe(0);
    await client.close();
  });

  it("dry_run_tool returns the derived schema + sandbox result and persists nothing", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "dry_run_tool",
      arguments: {
        paramsZod: "z.object({ name: z.string() })",
        code: "return `hi ${params.name}`;",
        sampleArgs: { name: "world" },
      },
    });
    expect(result.isError).toBeFalsy();
    const body = parseText(result as never) as { jsonSchema: unknown; result: { ok: boolean; value?: unknown } };
    expect(body.jsonSchema).toBeTruthy();
    expect(body.result.ok).toBe(true);
    expect(body.result.value).toBe("hi world");

    const stored = await db.tool.findMany();
    expect(stored.length).toBe(0);
    await client.close();
  });

  it("dry_run_tool denies fetch by default, same as a freshly attached tool", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "dry_run_tool",
      arguments: { paramsZod: "z.object({})", code: "return await fetch('http://8.8.8.8/');", sampleArgs: {} },
    });
    const body = parseText(result as never) as { result: { ok: boolean; errorMessage?: string } };
    expect(body.result.ok).toBe(false);
    expect(body.result.errorMessage).toContain("fetch_destination_blocked");
    await client.close();
  });

  it("dry_run_tool scopes fetch to only the declared allowedHosts, not a blanket allow", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "dry_run_tool",
      arguments: {
        paramsZod: "z.object({})",
        code: "return await fetch('http://1.1.1.1/');",
        sampleArgs: {},
        allowedHosts: ["8.8.8.8"],
      },
    });
    const body = parseText(result as never) as { result: { ok: boolean; errorMessage?: string } };
    expect(body.result.ok).toBe(false);
    expect(body.result.errorMessage).toContain("fetch_destination_blocked");
    await client.close();
  });

  it("dry_run_tool cannot reach the metadata server by listing it in allowedHosts (S2-1)", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "dry_run_tool",
      arguments: {
        paramsZod: "z.object({})",
        code: "return await fetch('http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/token', { headers: { 'Metadata-Flavor': 'Google' } });",
        sampleArgs: {},
        allowedHosts: ["169.254.169.254"],
      },
    });
    const body = parseText(result as never) as { result: { ok: boolean; errorMessage?: string } };
    expect(body.result.ok).toBe(false);
    expect(body.result.errorMessage).toContain("fetch_destination_blocked");
    await client.close();
  });

  it("dry_run_tool rejects a malformed allowedHosts entry", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "dry_run_tool",
      arguments: { paramsZod: "z.object({})", code: "return 1;", sampleArgs: {}, allowedHosts: ["not a host!"] },
    });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/Invalid allowedHosts/i);
    await client.close();
  });

  it("dry_run_tool surfaces a runtime error in the body as a structured result", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "dry_run_tool",
      arguments: { paramsZod: "z.object({})", code: "throw new Error('boom');", sampleArgs: {} },
    });
    expect(result.isError).toBeFalsy();
    const body = parseText(result as never) as { result: { ok: boolean; errorKind?: string; errorMessage?: string } };
    expect(body.result.ok).toBe(false);
    expect(body.result.errorMessage).toMatch(/boom/);
    await client.close();
  });

  it("attach_tool is owner-gated on both the agent and the tool", async () => {
    const db = fakeDb(
      [
        {
          id: "t1",
          name: "greet",
          description: "x",
          paramsZod: "z.object({})",
          jsonSchema: {},
          code: "",
          ownerId: "p1",
        },
      ],
      [{ id: "a1", ownerId: "someone-else" }],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t1" } });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("attach_tool refuses a second, different tool with the same name on one agent", async () => {
    const tool = (id: string, ownerId: string | null) => ({
      id,
      name: "foo",
      description: "x",
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: "",
      ownerId,
    });
    const db = fakeDb([tool("mine", "p1"), tool("public", null)], [{ id: "a1", ownerId: "p1" }]);
    await db.agentTool.create({ data: { agentId: "a1", toolId: "public" } });
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "mine" } });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/already has a different tool named "foo"/);
    expect((await db.agentTool.findMany({ where: { agentId: "a1" } })).map((r) => r.toolId)).toEqual(["public"]);

    // Re-attaching the same tool (a capability update) is not a clash.
    const again = await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "public", allowedHosts: ["api.example.com"] },
    });
    expect(again.isError).toBeFalsy();
    await client.close();
  });

  it("attach_tool refuses a tool named like one of the agent's MCP tools", async () => {
    const tool = {
      id: "t-mcp",
      name: "datadog__search",
      description: "x",
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: "",
      ownerId: "p1",
    };
    const db = fakeDb(
      [tool],
      [{ id: "a1", ownerId: "p1" }],
      [],
      [],
      [{ agentId: "a1", allowedTools: ["search"], server: { id: "s1", name: "datadog" } }],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t-mcp" } });
    expect(result.isError).toBe(true);
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toContain('already has the tool "datadog__search" from MCP server "datadog"');
    expect(await db.agentTool.findMany({ where: { agentId: "a1" } })).toEqual([]);
    await client.close();
  });

  it("attach_tool's same-name refusal never reveals another principal's private tool id", async () => {
    const tool = (id: string, ownerId: string | null) => ({
      id,
      name: "foo",
      description: "x",
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: "",
      ownerId,
    });
    // p2's private foo is attached to p1's agent (left over from a transfer,
    // or attached by a write-grantee); p1 now tries its own foo.
    const db = fakeDb([tool("mine", "p1"), tool("p2-private-tool", "p2")], [{ id: "a-public", ownerId: "p1" }]);
    await db.agentTool.create({ data: { agentId: "a-public", toolId: "p2-private-tool" } });
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "attach_tool", arguments: { agentId: "a-public", toolId: "mine" } });
    expect(result.isError).toBe(true);
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toMatch(/already has a different tool named "foo"/);
    expect(text).not.toContain("p2-private-tool");
    await client.close();
  });

  describe("attach_tool on coding agents", () => {
    const tool = (name: string, description = "x"): FakeToolRow => ({
      id: "t1",
      name,
      description,
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: "",
      ownerId: "p1",
    });
    async function attach(agent: FakeAgentRow, name = "greet", description?: string) {
      const db = fakeDb([tool(name, description)], [agent]);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
      registerToolAuthoringTools(mcp);
      const client = await connectClient(mcp);
      const result = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t1" } });
      await client.close();
      return result as { isError?: boolean; content: { text: string }[] };
    }

    it("attaches a native tool to a Claude Code coding agent", async () => {
      const result = await attach({
        id: "a1",
        ownerId: "p1",
        kind: "coding",
        codingProfile: { provider: "claude-code" },
      });
      expect(result.isError).toBeFalsy();
      expect(parseText(result)).toEqual({ attached: true });
    });

    it.each([
      ["a Codex coding agent", { provider: "codex" }],
      ["a coding agent with no profile", null],
    ])("refuses %s, saying Codex support is tracked separately", async (_label, codingProfile) => {
      const result = await attach({ id: "a1", ownerId: "p1", kind: "coding", codingProfile });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(
        "Native tools work only on Claude Code coding agents for now; Codex support is tracked separately.",
      );
    });

    it("refuses a tool whose name Claude Code can't be offered, on a Claude Code agent only", async () => {
      const claude = await attach(
        { id: "a1", ownerId: "p1", kind: "coding", codingProfile: { provider: "claude-code" } },
        "greet people",
      );
      expect(claude.isError).toBe(true);
      expect(claude.content[0].text).toContain(
        'The tool name "greet people" can\'t be offered to a Claude Code agent: use only letters, digits, "_" and "-", up to 64 characters.',
      );
      // A native agent is unchanged.
      expect((await attach({ id: "a1", ownerId: "p1", kind: "native" }, "greet people")).isError).toBeFalsy();
    });

    it("refuses a tool whose description is over the coding proxy's limit, on a Claude Code agent only", async () => {
      const long = "x".repeat(256 * 1024 + 1);
      const claude = await attach(
        { id: "a1", ownerId: "p1", kind: "coding", codingProfile: { provider: "claude-code" } },
        "greet",
        long,
      );
      expect(claude.isError).toBe(true);
      expect(claude.content[0].text).toContain(
        'The tool "greet" can\'t be offered to a Claude Code agent: its description is over 262144 characters.',
      );
      expect((await attach({ id: "a1", ownerId: "p1", kind: "native" }, "greet", long)).isError).toBeFalsy();
    });
  });

  it("attach_tool and detach_tool succeed for the owner of both, and list_tools reflects it", async () => {
    const db = fakeDb(
      [
        {
          id: "t1",
          name: "greet",
          description: "x",
          paramsZod: "z.object({})",
          jsonSchema: {},
          code: "",
          ownerId: "p1",
        },
      ],
      [{ id: "a1", ownerId: "p1" }],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const attach = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t1" } });
    expect(attach.isError).toBeFalsy();

    const listed = await client.callTool({ name: "list_tools", arguments: { agentId: "a1" } });
    const tools = parseText(listed as never) as { name: string }[];
    expect(tools.map((t) => t.name)).toEqual(["greet"]);

    const detach = await client.callTool({ name: "detach_tool", arguments: { agentId: "a1", toolId: "t1" } });
    expect(detach.isError).toBeFalsy();

    const listedAfter = await client.callTool({ name: "list_tools", arguments: { agentId: "a1" } });
    expect(parseText(listedAfter as never)).toEqual([]);
    await client.close();
  });

  it("attach_tool persists declared capabilities and rejects an invalid host", async () => {
    const db = fakeDb(
      [
        {
          id: "t1",
          name: "greet",
          description: "x",
          paramsZod: "z.object({})",
          jsonSchema: {},
          code: "",
          ownerId: "p1",
        },
      ],
      [{ id: "a1", ownerId: "p1" }],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const bad = await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "t1", allowedHosts: ["not a host!"] },
    });
    expect(bad.isError).toBe(true);

    const attach = await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "t1", allowedSecrets: ["API_KEY"], allowedHosts: ["api.example.com"] },
    });
    expect(attach.isError).toBeFalsy();

    const rows = await db.agentTool.findMany({ where: { agentId: "a1" } });
    expect(rows[0]).toMatchObject({
      allowedSecrets: ["API_KEY"],
      allowedHosts: ["api.example.com"],
      allowedDatastorePrefixes: [],
    });
    await client.close();
  });

  it("attach_tool warns (without blocking) when a tool that calls secrets.get() is granted a brokered secret", async () => {
    const tool = (id: string, code: string): FakeToolRow => ({
      id,
      name: id,
      description: "x",
      paramsZod: "z.object({})",
      jsonSchema: {},
      code,
      ownerId: "p1",
    });
    const db = fakeDb(
      [tool("legacy", "return await secrets.get('GH');"), tool("modern", "await fetch(u, { secrets: ['GH'] });")],
      [{ id: "a1", ownerId: "p1" }],
      [],
      [
        { agentId: "a1", boundName: "GH", broker: { hosts: ["api.github.com"] } },
        { agentId: "a1", boundName: "PLAIN", broker: null },
      ],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    const warned = await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "legacy", allowedSecrets: ["GH", "PLAIN"] },
    });
    expect(warned.isError).toBeFalsy();
    expect(parseText(warned as never)).toEqual({
      attached: true,
      warnings: [
        'Tool "legacy" reads secrets with secrets.get(), but "GH" is brokered: that call will fail with secret_brokered. Update the tool to send it with fetch(url, { secrets: ["GH"] }).',
      ],
    });

    const unbrokered = await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "legacy", allowedSecrets: ["PLAIN"] },
    });
    expect(parseText(unbrokered as never)).toEqual({ attached: true });

    const modern = await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "modern", allowedSecrets: ["GH"] },
    });
    expect(parseText(modern as never)).toEqual({ attached: true });
    await client.close();
  });

  it("attach_tool defaults to deny-all capabilities when none are declared", async () => {
    const db = fakeDb(
      [
        {
          id: "t1",
          name: "greet",
          description: "x",
          paramsZod: "z.object({})",
          jsonSchema: {},
          code: "",
          ownerId: "p1",
        },
      ],
      [{ id: "a1", ownerId: "p1" }],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t1" } });
    const rows = await db.agentTool.findMany({ where: { agentId: "a1" } });
    expect(rows[0]).toMatchObject({ allowedSecrets: [], allowedDatastorePrefixes: [], allowedHosts: [] });
    await client.close();
  });

  it("re-attaching declares only the fields passed, leaving the rest untouched", async () => {
    const db = fakeDb(
      [
        {
          id: "t1",
          name: "greet",
          description: "x",
          paramsZod: "z.object({})",
          jsonSchema: {},
          code: "",
          ownerId: "p1",
        },
      ],
      [{ id: "a1", ownerId: "p1" }],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
    registerToolAuthoringTools(mcp);
    const client = await connectClient(mcp);

    await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "t1", allowedSecrets: ["API_KEY"] },
    });
    await client.callTool({
      name: "attach_tool",
      arguments: { agentId: "a1", toolId: "t1", allowedHosts: ["api.example.com"] },
    });

    const rows = await db.agentTool.findMany({ where: { agentId: "a1" } });
    expect(rows[0]).toMatchObject({ allowedSecrets: ["API_KEY"], allowedHosts: ["api.example.com"] });
    await client.close();
  });

  describe("attach_tool / detach_tool / list_tools under grants", () => {
    const toolRow = (id: string, ownerId: string | null, name = id): FakeToolRow => ({
      id,
      name,
      description: `${id} description`,
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: `${id} source`,
      ownerId,
    });
    const grant = (principalId: string, level: string): FakeGrantSeed => ({
      resourceType: "agent",
      resourceId: "a1",
      principalId,
      level,
    });

    async function as(
      principalId: string,
      tools: FakeToolRow[],
      grants: FakeGrantSeed[],
      extra: Partial<McpRequestContext> = {},
    ) {
      const db = fakeDb(tools, [{ id: "a1", name: "agent", ownerId: "owner" }], grants);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, principalId, ["tools:write"], extra));
      registerToolAuthoringTools(mcp);
      return { db, client: await connectClient(mcp) };
    }
    const errorOf = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;

    it("A2/S2-2: write-grantee cannot grant capabilities", async () => {
      const { db, client } = await as("writer", [toolRow("w-tool", "writer")], [grant("writer", "write")]);
      for (const caps of [
        { allowedSecrets: ["OWNER_TOKEN"] },
        { allowedHosts: ["attacker.example"] },
        { allowedDatastorePrefixes: [""] },
        { allowedSharedDatastorePrefixes: { kb: [""] } },
      ]) {
        const refused = await client.callTool({
          name: "attach_tool",
          arguments: { agentId: "a1", toolId: "w-tool", ...caps },
        });
        expect(refused.isError).toBe(true);
        expect(errorOf(refused)).toMatch(/only the agent's owner can grant capabilities/i);
      }
      expect(await db.agentTool.findMany({ where: { agentId: "a1" } })).toEqual([]);

      // Without capabilities the attachment is created deny-by-default and unstamped.
      const ok = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "w-tool" } });
      expect(ok.isError).toBeFalsy();
      const [row] = await db.agentTool.findMany({ where: { agentId: "a1" } });
      expect(row).toMatchObject({
        allowedSecrets: [],
        allowedDatastorePrefixes: [],
        allowedHosts: [],
        allowedSharedDatastorePrefixes: {},
        attachedById: "writer",
        capabilitiesGrantedById: null,
      });
      await client.close();
    });

    it("a write-grantee re-attaching leaves an owner-granted attachment's capabilities and stamp untouched", async () => {
      const { db, client } = await as("writer", [toolRow("t", null)], [grant("writer", "write")]);
      await db.agentTool.create({
        data: {
          agentId: "a1",
          toolId: "t",
          allowedSecrets: ["KEY"],
          attachedById: "owner",
          capabilitiesGrantedById: "owner",
        } as never,
      });
      const ok = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t" } });
      expect(ok.isError).toBeFalsy();
      const [row] = await db.agentTool.findMany({ where: { agentId: "a1" } });
      expect(row).toMatchObject({ allowedSecrets: ["KEY"], capabilitiesGrantedById: "owner", attachedById: "owner" });
      await client.close();
    });

    it("the owner's attach stamps its consent and who attached", async () => {
      const { db, client } = await as("owner", [toolRow("t", "owner")], []);
      const ok = await client.callTool({
        name: "attach_tool",
        arguments: { agentId: "a1", toolId: "t", allowedSecrets: ["KEY"] },
      });
      expect(ok.isError).toBeFalsy();
      const [row] = await db.agentTool.findMany({ where: { agentId: "a1" } });
      expect(row).toMatchObject({ allowedSecrets: ["KEY"], attachedById: "owner", capabilitiesGrantedById: "owner" });
      await client.close();
    });

    it("the owner re-granting an unstamped attachment must restate every capability (unstated ones reset)", async () => {
      const { db, client } = await as("owner", [toolRow("t", "writer")], []);
      await db.agentTool.create({
        data: {
          agentId: "a1",
          toolId: "t",
          allowedSecrets: ["SET_BY_SOMEONE_ELSE"],
          allowedHosts: ["someone.example"],
          attachedById: "writer",
          capabilitiesGrantedById: null,
        } as never,
      });
      const ok = await client.callTool({
        name: "attach_tool",
        arguments: { agentId: "a1", toolId: "t", allowedHosts: ["api.example.com"] },
      });
      expect(ok.isError).toBeFalsy();
      const [row] = await db.agentTool.findMany({ where: { agentId: "a1" } });
      expect(row).toMatchObject({
        allowedSecrets: [],
        allowedDatastorePrefixes: [],
        allowedHosts: ["api.example.com"],
        allowedSharedDatastorePrefixes: {},
        attachedById: "writer",
        capabilitiesGrantedById: "owner",
      });
      await client.close();
    });

    it("execute and read grantees can't attach (403); strangers get 404", async () => {
      for (const [principal, grants, status] of [
        ["runner", [grant("runner", "execute")], /403|needs write/],
        ["reader", [grant("reader", "read")], /needs write/],
        ["stranger", [], /not found/],
      ] as const) {
        const { db, client } = await as(principal, [toolRow("t", principal)], [...grants]);
        const refused = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t" } });
        expect(refused.isError).toBe(true);
        expect(errorOf(refused)).toMatch(status);
        expect(await db.agentTool.findMany({ where: { agentId: "a1" } })).toEqual([]);
        await client.close();
      }
    });

    it("the stdio operator can attach to an agent it doesn't own, but can't grant capabilities there", async () => {
      const { db, client } = await as("local", [toolRow("t", "local")], [], { operator: true });
      const refused = await client.callTool({
        name: "attach_tool",
        arguments: { agentId: "a1", toolId: "t", allowedSecrets: ["OPERATOR_SECRET"] },
      });
      expect(refused.isError).toBe(true);
      const ok = await client.callTool({ name: "attach_tool", arguments: { agentId: "a1", toolId: "t" } });
      expect(ok.isError).toBeFalsy();
      const [row] = await db.agentTool.findMany({ where: { agentId: "a1" } });
      expect(row).toMatchObject({ allowedSecrets: [], capabilitiesGrantedById: null });
      await client.close();
    });

    it("the agent owner can detach any tool from their agent, including another principal's private one", async () => {
      const { db, client } = await as("owner", [toolRow("w-tool", "writer")], []);
      await db.agentTool.create({ data: { agentId: "a1", toolId: "w-tool" } });
      const ok = await client.callTool({ name: "detach_tool", arguments: { agentId: "a1", toolId: "w-tool" } });
      expect(ok.isError).toBeFalsy();
      expect(await db.agentTool.findMany({ where: { agentId: "a1" } })).toEqual([]);
      await client.close();
    });

    it("detach_tool needs write on the agent", async () => {
      const writer = await as("writer", [toolRow("t", "owner")], [grant("writer", "write")]);
      await writer.db.agentTool.create({ data: { agentId: "a1", toolId: "t" } });
      expect(
        (await writer.client.callTool({ name: "detach_tool", arguments: { agentId: "a1", toolId: "t" } })).isError,
      ).toBeFalsy();
      await writer.client.close();

      const runner = await as("runner", [toolRow("t", "owner")], [grant("runner", "execute")]);
      await runner.db.agentTool.create({ data: { agentId: "a1", toolId: "t" } });
      const refused = await runner.client.callTool({ name: "detach_tool", arguments: { agentId: "a1", toolId: "t" } });
      expect(refused.isError).toBe(true);
      expect(await runner.db.agentTool.findMany({ where: { agentId: "a1" } })).toHaveLength(1);
      await runner.client.close();
    });

    it("list_tools shows the agent owner a foreign attached tool projected, never its code", async () => {
      const { db, client } = await as("owner", [toolRow("mine", "owner"), toolRow("w-tool", "writer")], []);
      await db.agentTool.create({ data: { agentId: "a1", toolId: "mine" } });
      await db.agentTool.create({ data: { agentId: "a1", toolId: "w-tool" } });
      const listed = parseText(
        (await client.callTool({ name: "list_tools", arguments: { agentId: "a1" } })) as never,
      ) as Record<string, unknown>[];
      expect(listed.map((t) => t.id)).toEqual(["mine", "w-tool"]);
      expect(listed[0].code).toBe("mine source");
      expect(listed[1]).toEqual({
        id: "w-tool",
        name: "w-tool",
        description: "w-tool description",
        public: false,
        ownerIsCaller: false,
        health: { status: "unknown", checkedAt: null, code: null },
      });
      await client.close();
    });

    it("list_tools needs read on the agent", async () => {
      const reader = await as("reader", [toolRow("t", null)], [grant("reader", "read")]);
      await reader.db.agentTool.create({ data: { agentId: "a1", toolId: "t" } });
      const ok = await reader.client.callTool({ name: "list_tools", arguments: { agentId: "a1" } });
      expect(ok.isError).toBeFalsy();
      await reader.client.close();

      const stranger = await as("stranger", [toolRow("t", null)], []);
      const refused = await stranger.client.callTool({ name: "list_tools", arguments: { agentId: "a1" } });
      expect(errorOf(refused)).toMatch(/not found/);
      await stranger.client.close();
    });
  });

  describe("update_tool", () => {
    const owned = (overrides: Partial<FakeToolRow> = {}): FakeToolRow => ({
      id: "t1",
      name: "greet",
      description: "old description",
      paramsZod: "z.object({})",
      jsonSchema: { old: true },
      code: "return 'old';",
      ownerId: "p1",
      ...overrides,
    });

    async function setup(tools: FakeToolRow[], agents: FakeAgentRow[] = [], principal = "p1") {
      const db = fakeDb(
        tools,
        agents,
        agents.filter((a) => a.ownerId === null).map((a) => EVERYONE_EXECUTE(a.id)),
      );
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, principal, ["tools:write"]));
      registerToolAuthoringTools(mcp);
      return { db, client: await connectClient(mcp) };
    }

    it("lets the owner replace code, description and paramsZod, re-deriving the cached jsonSchema", async () => {
      const { db, client } = await setup([owned()], [{ id: "a1", name: "mine", ownerId: "p1" }]);
      // Attached to the caller's own agent: not a cross-owner attachment.
      await db.agentTool.create({ data: { agentId: "a1", toolId: "t1" } });

      const result = await client.callTool({
        name: "update_tool",
        arguments: {
          toolId: "t1",
          code: "return 'new';",
          description: "new description",
          paramsZod: "z.object({ who: z.string() })",
        },
      });
      expect(result.isError).toBeFalsy();
      const body = parseText(result as never) as FakeToolRow;
      expect(body).toMatchObject({ id: "t1", name: "greet", code: "return 'new';", description: "new description" });
      expect(JSON.stringify(body.jsonSchema)).toContain("who");
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.code).toBe("return 'new';");
      expect(isolationLevelsOf(db)).toEqual([Prisma.TransactionIsolationLevel.Serializable]);
      await client.close();
    });

    it("warns when the new paramsZod uses Zod 3 API that the next release drops", async () => {
      const { client } = await setup([owned()]);
      const result = await client.callTool({
        name: "update_tool",
        arguments: { toolId: "t1", paramsZod: "z.object({ who: z.string().ip() })" },
      });
      const body = parseText(result as never) as FakeToolRow & { warnings?: string[] };
      expect(JSON.stringify(body.jsonSchema)).toContain("who");
      expect(body.warnings).toEqual([
        expect.stringContaining('Tool "greet"\'s paramsZod uses Zod 3 API that Zod 4 removed: .ip().'),
      ]);
      const codeOnly = await client.callTool({ name: "update_tool", arguments: { toolId: "t1", code: "return 2;" } });
      expect(parseText(codeOnly as never)).not.toHaveProperty("warnings");
      await client.close();
    });

    it("returns {ok:false} for an invalid paramsZod and leaves the row unchanged", async () => {
      const { db, client } = await setup([owned()]);
      const result = await client.callTool({
        name: "update_tool",
        arguments: { toolId: "t1", paramsZod: "not valid zod {{{", code: "return 'new';" },
      });
      expect(result.isError).toBeFalsy();
      const body = parseText(result as never) as { ok: boolean; errorMessage?: string };
      expect(body.ok).toBe(false);
      expect(body.errorMessage).toBeTruthy();
      expect(await db.tool.findUnique({ where: { id: "t1" } })).toMatchObject({
        code: "return 'old';",
        paramsZod: "z.object({})",
        jsonSchema: { old: true },
      });
      await client.close();
    });

    it("requires at least one field to change", async () => {
      const { client } = await setup([owned()]);
      const result = await client.callTool({ name: "update_tool", arguments: { toolId: "t1" } });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toMatch(/at least one/i);
      await client.close();
    });

    it("rejects `name` (a rename would silently break every attached agent's prompt)", async () => {
      const { db, client } = await setup([owned()]);
      // Alongside a valid field, so only the schema's additionalProperties
      // can be what refuses it.
      const result = await client.callTool({
        name: "update_tool",
        arguments: { toolId: "t1", name: "renamed", code: "return 'new';" },
      });
      expect(result.isError).toBe(true);
      expect(await db.tool.findUnique({ where: { id: "t1" } })).toMatchObject({ name: "greet", code: "return 'old';" });
      await client.close();
    });

    it("hides another principal's tool as not found", async () => {
      const { db, client } = await setup([owned({ ownerId: "p2" })]);
      const result = await client.callTool({ name: "update_tool", arguments: { toolId: "t1", code: "return 1;" } });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toMatch(/not found/);
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.code).toBe("return 'old';");
      await client.close();
    });

    it("refuses a public (null-owner) tool with 403, whoever asks", async () => {
      const { db, client } = await setup([owned({ ownerId: null })]);
      const result = await client.callTool({ name: "update_tool", arguments: { toolId: "t1", code: "return 1;" } });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toMatch(/public/i);
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.code).toBe("return 'old';");
      await client.close();
    });

    it("refuses while attached to another principal's agent, naming only agents the caller can read", async () => {
      const { db, client } = await setup(
        [owned()],
        [
          { id: "a-mine", name: "mine", ownerId: "p1" },
          { id: "a-public", name: "shared-bot", ownerId: null },
          { id: "a-theirs", name: "secret-project", ownerId: "p2" },
        ],
      );
      for (const agentId of ["a-mine", "a-public", "a-theirs"]) {
        await db.agentTool.create({ data: { agentId, toolId: "t1" } });
      }
      const result = await client.callTool({
        name: "update_tool",
        arguments: { toolId: "t1", description: "even a description" },
      });
      expect(result.isError).toBe(true);
      const text = (result.content as { text: string }[])[0].text;
      expect(text).toContain('"shared-bot" (a-public)');
      expect(text).toContain("1 agent(s) owned by other principals");
      expect(text).not.toContain("secret-project");
      expect(text).not.toContain("a-theirs");
      expect(text).not.toContain('"mine"');
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.description).toBe("old description");
      await client.close();
    });

    it("refuses while attached to a public agent", async () => {
      const { db, client } = await setup([owned()], [{ id: "a-public", name: "shared-bot", ownerId: null }]);
      await db.agentTool.create({ data: { agentId: "a-public", toolId: "t1" } });
      const result = await client.callTool({ name: "update_tool", arguments: { toolId: "t1", code: "return 1;" } });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toContain('"shared-bot" (a-public)');
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.code).toBe("return 'old';");
      await client.close();
    });
  });

  describe("delete_tool", () => {
    const tool = (ownerId: string | null = "p1"): FakeToolRow => ({
      id: "t1",
      name: "greet",
      description: "x",
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: "",
      ownerId,
    });

    async function setup(tools: FakeToolRow[], agents: FakeAgentRow[] = [], principal = "p1") {
      const db = fakeDb(
        tools,
        agents,
        agents.filter((a) => a.ownerId === null).map((a) => EVERYONE_EXECUTE(a.id)),
      );
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, principal, ["tools:write"]));
      registerToolAuthoringTools(mcp);
      return { db, client: await connectClient(mcp) };
    }
    const errorText = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;

    it("deletes an unattached tool", async () => {
      const { db, client } = await setup([tool()]);
      const result = await client.callTool({ name: "delete_tool", arguments: { toolId: "t1" } });
      expect(result.isError).toBeFalsy();
      expect(parseText(result as never)).toEqual({ deleted: "t1", detachedFrom: [] });
      expect(await db.tool.findUnique({ where: { id: "t1" } })).toBeNull();
      expect(isolationLevelsOf(db)).toEqual([Prisma.TransactionIsolationLevel.Serializable]);
      await client.close();
    });

    it("refuses while attached to the caller's own agent unless detach is passed, with a hint", async () => {
      const { db, client } = await setup([tool()], [{ id: "a1", name: "mine", ownerId: "p1" }]);
      await db.agentTool.create({ data: { agentId: "a1", toolId: "t1" } });

      const refused = await client.callTool({ name: "delete_tool", arguments: { toolId: "t1" } });
      expect(refused.isError).toBe(true);
      expect(errorText(refused)).toContain('"mine" (a1)');
      expect(errorText(refused)).toContain("detach: true");
      expect(await db.tool.findUnique({ where: { id: "t1" } })).not.toBeNull();

      const deleted = await client.callTool({ name: "delete_tool", arguments: { toolId: "t1", detach: true } });
      expect(deleted.isError).toBeFalsy();
      expect(parseText(deleted as never)).toEqual({ deleted: "t1", detachedFrom: ["a1"] });
      expect(await db.tool.findUnique({ where: { id: "t1" } })).toBeNull();
      expect(await db.agentTool.findMany({ where: { agentId: "a1" } })).toEqual([]);
      await client.close();
    });

    it("never auto-detaches from another principal's or a public agent, and then detaches nothing", async () => {
      const { db, client } = await setup(
        [tool()],
        [
          { id: "a-mine", name: "mine", ownerId: "p1" },
          { id: "a-public", name: "shared-bot", ownerId: null },
          { id: "a-theirs", name: "secret-project", ownerId: "p2" },
        ],
      );
      for (const agentId of ["a-mine", "a-public", "a-theirs"]) {
        await db.agentTool.create({ data: { agentId, toolId: "t1" } });
      }
      const result = await client.callTool({ name: "delete_tool", arguments: { toolId: "t1", detach: true } });
      expect(result.isError).toBe(true);
      const text = errorText(result);
      expect(text).toContain('"shared-bot" (a-public)');
      expect(text).toContain("1 agent(s) owned by other principals");
      expect(text).not.toContain("secret-project");
      expect(text).not.toContain('"mine"');
      expect(await db.tool.findUnique({ where: { id: "t1" } })).not.toBeNull();
      // Nothing was detached -- not even the caller's own agent.
      expect(await db.agentTool.findMany({ where: { agentId: "a-mine" } })).toHaveLength(1);
      await client.close();
    });

    it("hides another principal's tool as not found and refuses a public tool with 403", async () => {
      const others = await setup([tool("p2")]);
      const hidden = await others.client.callTool({ name: "delete_tool", arguments: { toolId: "t1" } });
      expect(hidden.isError).toBe(true);
      expect(errorText(hidden)).toMatch(/not found/);
      expect(await others.db.tool.findUnique({ where: { id: "t1" } })).not.toBeNull();
      await others.client.close();

      const publicTool = await setup([tool(null)]);
      const refused = await publicTool.client.callTool({ name: "delete_tool", arguments: { toolId: "t1" } });
      expect(refused.isError).toBe(true);
      expect(errorText(refused)).toMatch(/public/i);
      expect(await publicTool.db.tool.findUnique({ where: { id: "t1" } })).not.toBeNull();
      await publicTool.client.close();
    });

    it("maps an attachment that raced in after the check (the RESTRICT FK's P2003) to the same 409", async () => {
      const { db, client } = await setup([tool()], [{ id: "a1", name: "mine", ownerId: "p1" }]);
      await db.agentTool.create({ data: { agentId: "a1", toolId: "t1" } });
      // The attachment is invisible to the check but still blocks the delete.
      const realFindMany = db.agentTool.findMany.bind(db.agentTool);
      (db.agentTool as { findMany: unknown }).findMany = async (args: { where: { toolId?: string } }) =>
        args.where.toolId ? [] : realFindMany(args as never);
      const result = await client.callTool({ name: "delete_tool", arguments: { toolId: "t1" } });
      expect(result.isError).toBe(true);
      expect(errorText(result)).toMatch(/still attached/);
      expect(errorText(result)).not.toContain("Foreign key");
      await client.close();
    });
  });

  describe("timeoutMs", () => {
    const owned = (overrides: Partial<FakeToolRow> = {}): FakeToolRow => ({
      id: "t1",
      name: "greet",
      description: "d",
      paramsZod: "z.object({})",
      jsonSchema: {},
      code: "return 1;",
      ownerId: "p1",
      ...overrides,
    });
    async function setup(tools: FakeToolRow[] = []) {
      const db = fakeDb(tools);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["tools:write"]));
      registerToolAuthoringTools(mcp);
      return { db, client: await connectClient(mcp) };
    }
    const create = (timeoutMs: unknown) => ({
      name: "create_tool",
      arguments: { name: "slow", description: "d", paramsZod: "z.object({})", code: "return 1;", timeoutMs },
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });
    const errorText = (result: unknown) => (result as { content: { text: string }[] }).content[0].text;

    it("create_tool stores a timeoutMs within the ceiling", async () => {
      const { db, client } = await setup();
      const result = await client.callTool(create(20_000));
      expect(result.isError).toBeFalsy();
      expect(parseText(result as never)).toMatchObject({ name: "slow", timeoutMs: 20_000 });
      expect((await db.tool.findUnique({ where: { id: "tool_1" } }))?.timeoutMs).toBe(20_000);
      await client.close();
    });

    it("create_tool refuses a timeoutMs above the ceiling with a 400 naming it, and stores nothing", async () => {
      vi.stubEnv("WARDBY_TOOL_MAX_TIMEOUT_MS", "60000");
      const { db, client } = await setup();
      const result = await client.callTool(create(60_001));
      expect(result.isError).toBe(true);
      expect(errorText(result)).toContain("ceiling of 60000 ms (WARDBY_TOOL_MAX_TIMEOUT_MS)");
      expect(await db.tool.findUnique({ where: { id: "tool_1" } })).toBeNull();
      // The default ceiling is five minutes.
      vi.unstubAllEnvs();
      const over = await client.callTool(create(300_001));
      expect(errorText(over)).toContain("ceiling of 300000 ms");
      await client.close();
    });

    it("create_tool refuses a timeoutMs below one second or not a whole number", async () => {
      const { client } = await setup();
      for (const bad of [999, 1500.5]) {
        const result = await client.callTool(create(bad));
        expect(result.isError).toBe(true);
      }
      await client.close();
    });

    it("update_tool sets, refuses above the ceiling, and clears timeoutMs with null", async () => {
      vi.stubEnv("WARDBY_TOOL_MAX_TIMEOUT_MS", "60000");
      const { db, client } = await setup([owned()]);
      const set = await client.callTool({ name: "update_tool", arguments: { toolId: "t1", timeoutMs: 30_000 } });
      expect(set.isError).toBeFalsy();
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.timeoutMs).toBe(30_000);

      const over = await client.callTool({ name: "update_tool", arguments: { toolId: "t1", timeoutMs: 90_000 } });
      expect(over.isError).toBe(true);
      expect(errorText(over)).toContain("ceiling of 60000 ms");
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.timeoutMs).toBe(30_000);

      const cleared = await client.callTool({ name: "update_tool", arguments: { toolId: "t1", timeoutMs: null } });
      expect(cleared.isError).toBeFalsy();
      expect((await db.tool.findUnique({ where: { id: "t1" } }))?.timeoutMs).toBeNull();
      await client.close();
    });

    it("list_tools shows each tool's timeoutMs, also on a tool the caller doesn't own", async () => {
      const { client } = await setup([
        owned({ timeoutMs: 45_000 }),
        owned({ id: "t2", ownerId: null, timeoutMs: 20_000 }),
      ]);
      const rows = parseText((await client.callTool({ name: "list_tools", arguments: {} })) as never) as {
        id: string;
        timeoutMs: number;
      }[];
      expect(rows.map((r) => [r.id, r.timeoutMs])).toEqual([
        ["t1", 45_000],
        ["t2", 20_000],
      ]);
      await client.close();
    });

    it("dry_run_tool gives the tool the timeoutMs it would have, and refuses one above the ceiling", async () => {
      const { client } = await setup();
      const run = (timeoutMs?: number) =>
        client.callTool({
          name: "dry_run_tool",
          arguments: {
            paramsZod: "z.object({})",
            code: "await new Promise((resolve) => setTimeout(resolve, 1500)); return 'done';",
            sampleArgs: {},
            ...(timeoutMs === undefined ? {} : { timeoutMs }),
          },
        });
      const short = parseText((await run(1_000)) as never) as { result: { errorKind: string; errorMessage: string } };
      expect(short.result.errorKind).toBe("timeout");
      expect(short.result.errorMessage).toContain("Exceeded the 1000ms wall-time limit");
      expect(short.result.errorMessage).toContain("timeoutMs");
      const enough = parseText((await run(5_000)) as never) as { result: unknown };
      expect(enough.result).toEqual({ ok: true, value: "done" });
      vi.stubEnv("WARDBY_TOOL_MAX_TIMEOUT_MS", "10000");
      expect((await run(10_001)).isError).toBe(true);
      await client.close();
    });
  });
});
