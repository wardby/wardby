import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { InMemoryTransport, inputRequired } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { Prisma } from "#prisma";
import { buildMcpServer, MAX_TOOL_INPUT_ELEMENTS } from "./server.js";
import { TASKS_EXTENSION_ID } from "./capabilities.js";
import type { McpRequestContext } from "./context.js";
import { fakeResourceGrants, type FakeGrantSeed } from "../core/grants.test-support.js";

const fakeProviders = {} as unknown as import("../providers/index.js").ProviderRegistry;
const fakeDb = {} as unknown as import("#prisma").PrismaClient;

function fakeCtx(scopes: string[] = []): McpRequestContext {
  return {
    principal: { id: "p1", subject: "user-1", createdAt: new Date() },
    scopes: new Set(scopes),
    canonicalUri: "https://host/mcp",
    providers: fakeProviders,
    db: fakeDb,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
}

interface FakeAgentRow {
  id: string;
  name: string;
  model: string;
  systemPrompt: string;
  ownerId: string | null;
}

type AgentWhere = { ownerId: string } | { id: { in: string[] } };

function fakeDbWithAgents(agents: FakeAgentRow[], grants: FakeGrantSeed[] = []) {
  const matches = (a: FakeAgentRow, cond: AgentWhere) =>
    "ownerId" in cond ? a.ownerId === cond.ownerId : cond.id.in.includes(a.id);
  return {
    resourceGrant: fakeResourceGrants(grants),
    agent: {
      findMany: async ({
        where: raw,
      }: {
        where: (AgentWhere | { OR: AgentWhere[] } | Record<string, never>) & { deletedAt?: null };
      }) => {
        // The live-agent filter: these fake rows are all live, so drop it before matching.
        const { deletedAt: _live, ...where } = raw as Record<string, unknown> & { deletedAt?: null };
        if ("OR" in where) return agents.filter((a) => (where.OR as AgentWhere[]).some((c) => matches(a, c)));
        if (Object.keys(where).length === 0) return agents;
        return agents.filter((a) => matches(a, where as unknown as AgentWhere));
      },
    },
  } as unknown as import("#prisma").PrismaClient;
}

/** Connects a real Client to a factory-built McpServer over an in-memory transport pair. */
async function connectClient(
  mcp: ReturnType<typeof import("./server.js").buildMcpServer>,
  capabilities?: import("@modelcontextprotocol/client").ClientCapabilities,
) {
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "test-client", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" }, capabilities },
  );
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe("buildMcpServer", () => {
  it("reports the package version in its server info", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    const { client } = await connectClient(mcp);
    const { version } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    expect(client.getServerVersion()?.version).toBe(version);
  });

  it("discover() advertises the Tasks extension", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    const result = await mcp.discover();
    expect(result.capabilities.extensions?.[TASKS_EXTENSION_ID]).toBeDefined();
  });

  it("a registered tool dispatches with the caller's resolved context", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    mcp.setFixedContext(fakeCtx(["agents:read"]));
    let receivedCtx: McpRequestContext | undefined;
    mcp.registerTool({
      name: "echo",
      permission: "agents:read",
      inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
      handler: async (args: { text: string }, ctx) => {
        receivedCtx = ctx;
        return { content: [{ type: "text", text: args.text }] };
      },
    });

    const { client } = await connectClient(mcp);
    const result = await client.callTool({ name: "echo", arguments: { text: "hi" } });

    expect(result.isError).toBeFalsy();
    expect(receivedCtx?.principal.subject).toBe("user-1");
    await client.close();
  });

  it("a tool call whose arguments exceed MAX_TOOL_INPUT_ELEMENTS is refused before the handler runs", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    mcp.setFixedContext(fakeCtx(["agents:read"]));
    let calls = 0;
    mcp.registerTool({
      name: "take",
      permission: "agents:read",
      inputSchema: { type: "object", properties: { items: { type: "array", items: { type: "number" } } } },
      handler: async () => {
        calls += 1;
        return { content: [{ type: "text", text: "ok" }] };
      },
    });

    const { client } = await connectClient(mcp);
    const atLimit = await client.callTool({
      name: "take",
      arguments: { items: new Array<number>(MAX_TOOL_INPUT_ELEMENTS - 1).fill(0) },
    });
    expect(atLimit.isError).toBeFalsy();
    const over = await client
      .callTool({ name: "take", arguments: { items: new Array<number>(MAX_TOOL_INPUT_ELEMENTS).fill(0) } })
      .catch((err: unknown) => ({ isError: true, content: [{ type: "text", text: String(err) }] }));
    expect(over.isError).toBe(true);
    expect(JSON.stringify(over.content)).toContain("maximum");
    expect(calls).toBe(1);
    await client.close();
  });

  it("an image and an embedded resource in a tool result reach the client unchanged", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    mcp.setFixedContext(fakeCtx(["agents:read"]));
    const image = { type: "image" as const, data: Buffer.from("PNG").toString("base64"), mimeType: "image/png" };
    const resource = {
      type: "resource" as const,
      resource: {
        uri: "wardby://export/x.pdf",
        mimeType: "application/pdf",
        blob: Buffer.from("PDF").toString("base64"),
      },
    };
    mcp.registerTool({
      name: "media",
      permission: "agents:read",
      inputSchema: {},
      handler: async () => ({ content: [image, resource, { type: "text", text: "{}" }] }),
    });
    const { client } = await connectClient(mcp);
    const result = await client.callTool({ name: "media", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(result.content).toEqual([image, resource, { type: "text", text: "{}" }]);
    await client.close();
  });

  it("a handler's Prisma unique violation reaches the client as a friendly 409, not the raw Prisma text", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    mcp.setFixedContext(fakeCtx(["agents:write"]));
    mcp.registerTool({
      name: "dup",
      permission: "agents:write",
      inputSchema: {},
      handler: async () => {
        throw new Prisma.PrismaClientKnownRequestError(
          "Invalid `prisma.agent.create()` invocation: Unique constraint",
          {
            code: "P2002",
            clientVersion: "test",
            meta: {
              modelName: "Agent",
              driverAdapterError: { cause: { constraint: { index: "Agent_name_key" } } },
            },
          },
        );
      },
    });

    const { client } = await connectClient(mcp);
    const result = await client.callTool({ name: "dup", arguments: {} });
    expect(result.isError).toBe(true);
    const text = (result.content as { text: string }[])[0].text;
    expect(text).toContain("An agent with that name already exists.");
    expect(text).not.toContain("Invalid `prisma");
    await client.close();
  });

  it("a tool call without the required scope is rejected", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    mcp.setFixedContext(fakeCtx(["agents:read"]));
    mcp.registerTool({
      name: "needs-write",
      permission: "agents:write",
      inputSchema: {},
      handler: async () => ({ content: [{ type: "text", text: "should not run" }] }),
    });

    const { client } = await connectClient(mcp);
    const result = await client.callTool({ name: "needs-write", arguments: {} });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("a tool call with no resolvable context (no fixed context, no authInfo) is rejected", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    mcp.registerTool({
      name: "whoami",
      permission: "agents:read",
      inputSchema: {},
      handler: async () => ({ content: [{ type: "text", text: "should not run" }] }),
    });

    const { client } = await connectClient(mcp);
    const result = await client.callTool({ name: "whoami", arguments: {} });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("an unknown tool name is rejected", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    const { client } = await connectClient(mcp);
    await expect(client.callTool({ name: "not-a-real-tool", arguments: {} })).rejects.toThrow();
    await client.close();
  });

  it("mintRequestState/verifyRequestState round-trip through a real multi-round-trip tool call", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    mcp.setFixedContext(fakeCtx(["agents:read"]));
    let urlVisited: string | undefined;
    mcp.registerTool({
      name: "needs-approval",
      permission: "agents:read",
      inputSchema: {},
      handler: async (_args, ctx) => {
        const state = ctx.mcpReq.requestState<{ step: string }>();
        if (!state) {
          const token = await mcp.mintRequestState({ step: "approve" });
          return inputRequired({
            requestState: token,
            inputRequests: {
              approval: inputRequired.elicitUrl({ url: "https://example.com/approve", message: "Approve?" }),
            },
          });
        }
        expect(state.step).toBe("approve");
        return { content: [{ type: "text" as const, text: "approved" }] };
      },
    });

    const { client } = await connectClient(mcp, { elicitation: { url: {} } });
    client.setRequestHandler("elicitation/create", async (request) => {
      const params = request.params as { mode?: string; url?: string };
      if (params.mode === "url" && params.url) urlVisited = params.url;
      return { action: "accept" };
    });

    const result = await client.callTool({ name: "needs-approval", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect((result.content as { text: string }[])[0].text).toBe("approved");
    expect(urlVisited).toBe("https://example.com/approve");
    await client.close();
  });

  it("verifyRequestState rejects a tampered token", async () => {
    const mcp = buildMcpServer({ providers: fakeProviders, db: fakeDb, config: { canonicalUri: "https://host/mcp" } });
    const token = await mcp.mintRequestState({ ok: true });
    // Flip a character well inside the token: the final characters of a base64url string carry
    // padding bits, so a fixed "xx" suffix can decode to the same bytes and still verify.
    const i = token.length - 6;
    const tampered = token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
    await expect(mcp.verifyRequestState(tampered)).rejects.toThrow();
  });

  it("REQUEST_STATE_KEY unset: two instances mint independent keys, so one instance's token fails on the other", async () => {
    const a = buildMcpServer({
      providers: fakeProviders,
      db: fakeDb,
      config: { canonicalUri: "https://host/mcp" },
      env: {},
    });
    const b = buildMcpServer({
      providers: fakeProviders,
      db: fakeDb,
      config: { canonicalUri: "https://host/mcp" },
      env: {},
    });
    const token = await a.mintRequestState({ ok: true });
    await expect(b.verifyRequestState(token)).rejects.toThrow();
  });

  it("REQUEST_STATE_KEY set: a token minted on one instance verifies on another sharing the same key", async () => {
    const env = { REQUEST_STATE_KEY: "aa".repeat(32) };
    const a = buildMcpServer({
      providers: fakeProviders,
      db: fakeDb,
      config: { canonicalUri: "https://host/mcp" },
      env,
    });
    const b = buildMcpServer({
      providers: fakeProviders,
      db: fakeDb,
      config: { canonicalUri: "https://host/mcp" },
      env,
    });
    const token = await a.mintRequestState({ ok: true, step: "cross-instance" });
    await expect(b.verifyRequestState(token)).resolves.toEqual({ ok: true, step: "cross-instance" });
  });

  describe("REQUEST_STATE_KEY unset, derived from SECRET_APP_KEY over HTTP", () => {
    const build = (env: NodeJS.ProcessEnv, deriveRequestStateKey: boolean) =>
      buildMcpServer({
        providers: fakeProviders,
        db: fakeDb,
        config: { canonicalUri: "https://host/mcp" },
        env,
        deriveRequestStateKey,
      });
    const appKey = "11".repeat(32);

    it("two HTTP instances sharing SECRET_APP_KEY verify each other's tokens", async () => {
      const token = await build({ SECRET_APP_KEY: appKey }, true).mintRequestState({ ok: true });
      await expect(build({ SECRET_APP_KEY: appKey }, true).verifyRequestState(token)).resolves.toEqual({ ok: true });
    });

    it("a different SECRET_APP_KEY does not verify", async () => {
      const token = await build({ SECRET_APP_KEY: appKey }, true).mintRequestState({ ok: true });
      await expect(build({ SECRET_APP_KEY: "22".repeat(32) }, true).verifyRequestState(token)).rejects.toThrow();
    });

    it("the derived key is not SECRET_APP_KEY itself", async () => {
      const token = await build({ SECRET_APP_KEY: appKey }, true).mintRequestState({ ok: true });
      await expect(build({ REQUEST_STATE_KEY: appKey }, false).verifyRequestState(token)).rejects.toThrow();
    });

    it("a stdio server (no derivation) keeps a key of its own, so its tokens never verify over HTTP", async () => {
      const token = await build({ SECRET_APP_KEY: appKey }, false).mintRequestState({ ok: true });
      await expect(build({ SECRET_APP_KEY: appKey }, true).verifyRequestState(token)).rejects.toThrow();
    });

    it("REQUEST_STATE_KEY still wins over the derived key", async () => {
      const env = { SECRET_APP_KEY: appKey, REQUEST_STATE_KEY: "aa".repeat(32) };
      const token = await build(env, true).mintRequestState({ ok: true });
      await expect(build({ REQUEST_STATE_KEY: "aa".repeat(32) }, false).verifyRequestState(token)).resolves.toEqual({
        ok: true,
      });
      await expect(build({ SECRET_APP_KEY: appKey }, true).verifyRequestState(token)).rejects.toThrow();
    });

    it("a malformed SECRET_APP_KEY falls back to a random key", async () => {
      const token = await build({ SECRET_APP_KEY: "abcd" }, true).mintRequestState({ ok: true });
      await expect(build({ SECRET_APP_KEY: "abcd" }, true).verifyRequestState(token)).rejects.toThrow();
    });
  });

  it("a malformed REQUEST_STATE_KEY (wrong byte length) throws at construction", () => {
    expect(() =>
      buildMcpServer({
        providers: fakeProviders,
        db: fakeDb,
        config: { canonicalUri: "https://host/mcp" },
        env: { REQUEST_STATE_KEY: "aabb" },
      }),
    ).toThrow(/32 bytes/);
  });

  it("connecting clients see the shift-left instructions", async () => {
    const mcp = buildMcpServer({
      providers: fakeProviders,
      db: fakeDbWithAgents([]),
      config: { canonicalUri: "https://host/mcp" },
    });
    const { client } = await connectClient(mcp);
    expect(client.getInstructions()).toMatch(/shift.+left/i);
    expect(client.getInstructions()).toContain('read the help article "agent-recipes" with get_help_article');
    // Points models at the help before they guess how a feature works or why a call failed.
    expect(client.getInstructions()).toContain("call search_help with the tool name, feature or error code");
    await client.close();
  });

  it("an agent shared with everyone is registered as an MCP prompt carrying its system prompt", async () => {
    const mcp = buildMcpServer({
      providers: fakeProviders,
      db: fakeDbWithAgents(
        [
          {
            id: "a1",
            name: "public-review-agent",
            model: "claude-sonnet-5",
            systemPrompt: "Review the diff for bugs.",
            ownerId: "owner-1",
          },
          { id: "a2", name: "ungranted-orphan", model: "m", systemPrompt: "x", ownerId: null },
        ],
        [{ resourceType: "agent", resourceId: "a1", granteeKind: "everyone", level: "read" }],
      ),
      config: { canonicalUri: "https://host/mcp" },
    });
    const { client } = await connectClient(mcp);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain("public-review-agent");
    // An owner-less agent is no longer public by itself: only a grant shares it.
    expect(prompts.map((p) => p.name)).not.toContain("ungranted-orphan");

    const result = await client.getPrompt({ name: "public-review-agent" });
    const text = (result.messages[0].content as { type: "text"; text: string }).text;
    expect(text).toContain("Review the diff for bugs.");
    expect(text).toContain("public-review-agent");
    await client.close();
  });

  it("an owned agent is invisible as a prompt without a resolvable identity (HTTP-shaped connection)", async () => {
    const mcp = buildMcpServer({
      providers: fakeProviders,
      db: fakeDbWithAgents([
        { id: "a1", name: "private-agent", model: "m", systemPrompt: "secret process", ownerId: "owner-1" },
      ]),
      config: { canonicalUri: "https://host/mcp" },
    });
    // No setFixedContext call — mirrors the HTTP path, where factory() runs before any per-request identity is known.
    const { client } = await connectClient(mcp);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).not.toContain("private-agent");
    await client.close();
  });

  it("an owned agent IS visible as a prompt once its owner is the fixed context (stdio-shaped connection)", async () => {
    const mcp = buildMcpServer({
      providers: fakeProviders,
      db: fakeDbWithAgents([
        { id: "a1", name: "private-agent", model: "m", systemPrompt: "secret process", ownerId: "owner-1" },
      ]),
      config: { canonicalUri: "https://host/mcp" },
    });
    mcp.setFixedContext({ ...fakeCtx(), principal: { id: "owner-1", subject: "owner-1", createdAt: new Date() } });
    const { client } = await connectClient(mcp);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain("private-agent");
    await client.close();
  });

  it("the stdio operator sees every agent as a prompt", async () => {
    const mcp = buildMcpServer({
      providers: fakeProviders,
      db: fakeDbWithAgents([
        { id: "a1", name: "someone-elses", model: "m", systemPrompt: "x", ownerId: "owner-1" },
        { id: "a2", name: "orphan", model: "m", systemPrompt: "x", ownerId: null },
      ]),
      config: { canonicalUri: "https://host/mcp" },
    });
    mcp.setFixedContext({ ...fakeCtx(), operator: true });
    const { client } = await connectClient(mcp);
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name).sort()).toEqual(["orphan", "someone-elses"]);
    await client.close();
  });
});
