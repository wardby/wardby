import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { callExposedTool, EXPOSED_TOOL_SECRETS_UNAVAILABLE_MESSAGE } from "../../core/exposed-tools.js";
import { PostgresDatastore } from "../../providers/datastore/index.js";
import type { McpProviders } from "../context.js";
import { buildMcpServer } from "../server.js";
import { SCOPES_SUPPORTED } from "../auth/resource-server.js";
import { registerExposedToolTools } from "./exposed-tools.js";
import { registerRequestWorkTool } from "./request-work.js";

// Fake values only.
const SECRET = "fake-exposed-tool-secret-QWER5678";
const ORG_SECRET = "fake-exposed-org-secret-ZXCV4321";
const OTHER_SECRET = "fake-other-owner-secret-POIU0987";

const db = createPrismaClient();
const tag = randomUUID().slice(0, 8);
const CANONICAL = "https://host/mcp";
const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
const datastore = new PostgresDatastore(db, cipher);
const principalIds: string[] = [];
const toolIds: string[] = [];
const secretIds: string[] = [];

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `exposed-tools-${randomUUID()}` } });
  principalIds.push(p.id);
  return p;
}

async function tool(ownerId: string, name: string, code: string, description = `The ${name} tool.`) {
  const t = await db.tool.create({
    data: {
      name: `${name}_${tag}`,
      description,
      paramsZod: "z.object({ q: z.string().optional() })",
      jsonSchema: { type: "object", properties: { q: { type: "string" } } },
      code,
      ownerId,
    },
  });
  toolIds.push(t.id);
  return t;
}

async function grant(toolId: string, principalId: string, level: "read" | "use" | "write") {
  await db.resourceGrant.create({
    data: {
      resourceType: "tool",
      resourceId: toolId,
      granteeKind: "principal",
      granteePrincipalId: principalId,
      granteeKey: `principal:${principalId}`,
      level,
    },
  });
}

async function connect(who: Principal, decrypt: (s: string) => Promise<string> = async (s) => s) {
  const providers = { secrets: { ...cipher, decrypt }, datastore } as unknown as McpProviders;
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
  registerExposedToolTools(mcp);
  registerRequestWorkTool(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    return { isError: result.isError === true, text: result.content[0].text };
  };
}

const json = (text: string) => JSON.parse(text) as Record<string, unknown>;

let owner: Principal;
let user: Principal;
let reader: Principal;
let writer: Principal;
let stranger: Principal;
let echo: Awaited<ReturnType<typeof tool>>;

beforeAll(async () => {
  [owner, user, reader, writer, stranger] = await Promise.all([
    principal(),
    principal(),
    principal(),
    principal(),
    principal(),
  ]);
  const own = await db.secret.create({
    data: { name: `api-${tag}`, ciphertext: SECRET, keyId: "test", ownerId: owner.id },
  });
  const org = await db.secret.create({
    data: { name: `org-${tag}`, ciphertext: ORG_SECRET, keyId: "test", ownerId: stranger.id, orgWideAt: new Date() },
  });
  const other = await db.secret.create({
    data: { name: `private-${tag}`, ciphertext: OTHER_SECRET, keyId: "test", ownerId: stranger.id },
  });
  secretIds.push(own.id, org.id, other.id);
  echo = await tool(
    owner.id,
    "kb_lookup",
    `const v = await secrets.get(${JSON.stringify(`api-${tag}`)});
     const o = await secrets.get(${JSON.stringify(`org-${tag}`)});
     if (params.q === "throw") throw new Error("failed with " + v);
     return { echoed: v ?? null, enc: v ? encodeURIComponent(v) : null, org: o ?? null, q: params.q ?? null };`,
    "Looks up services in the knowledge base.",
  );
  await grant(echo.id, user.id, "use");
  await grant(echo.id, reader.id, "read");
  await grant(echo.id, writer.id, "write");
});

afterAll(async () => {
  await db.resourceGrant.deleteMany({ where: { resourceType: "tool", resourceId: { in: toolIds } } });
  await db.toolExposure.deleteMany({ where: { toolId: { in: toolIds } } });
  await db.tool.deleteMany({ where: { id: { in: toolIds } } });
  await db.secret.deleteMany({ where: { id: { in: secretIds } } });
  await db.principal.deleteMany({ where: { id: { in: principalIds } } });
  await db.$disconnect();
});

describe("tools over MCP", () => {
  it("lets only the tool's owner expose it, with secrets the owner can use", async () => {
    const asWriter = await connect(writer);
    const refused = await asWriter("expose_tool", { toolId: echo.id, allowedSecrets: [`api-${tag}`] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("only the tool's owner");

    const asOwner = await connect(owner);
    const foreign = await asOwner("expose_tool", { toolId: echo.id, allowedSecrets: [`private-${tag}`] });
    expect(foreign.isError).toBe(true);
    expect(foreign.text).toContain("No secret named");

    const ok = await asOwner("expose_tool", {
      toolId: echo.id,
      allowedSecrets: [`api-${tag}`, `org-${tag}`],
      allowedHosts: ["api.example.com"],
    });
    expect(ok.isError).toBe(false);
    expect(json(ok.text)).toEqual({
      toolId: echo.id,
      enabled: true,
      allowedSecrets: [`api-${tag}`, `org-${tag}`],
      allowedHosts: ["api.example.com"],
    });
    expect(ok.text).not.toContain(SECRET);
  });

  it("lists it to people with use and runs it with the owner's secrets, never returning a value", async () => {
    const asUser = await connect(user);
    const listed = json((await asUser("list_exposed_tools")).text).tools as Record<string, unknown>[];
    const entry = listed.find((t) => t.toolId === echo.id);
    expect(entry).toEqual({
      toolId: echo.id,
      name: echo.name,
      description: echo.description,
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
    });

    const called = await asUser("call_exposed_tool", { toolId: echo.id, arguments: { q: "hi" } });
    expect(called.isError).toBe(false);
    expect(called.text).not.toContain(SECRET);
    expect(called.text).not.toContain(encodeURIComponent(SECRET));
    expect(called.text).not.toContain(ORG_SECRET);
    expect(json(called.text).q).toBe("hi");
    expect(json(called.text).echoed).not.toBeNull();

    const thrown = await asUser("call_exposed_tool", { toolId: echo.id, arguments: { q: "throw" } });
    expect(thrown.text).not.toContain(SECRET);
    expect(json(thrown.text).error).toBeTypeOf("string");
  });

  it("refuses callers without use, and hides the tool from callers who can't read it", async () => {
    const asReader = await connect(reader);
    const readerCall = await asReader("call_exposed_tool", { toolId: echo.id, arguments: {} });
    expect(readerCall.isError).toBe(true);
    expect(readerCall.text).toContain("use access");
    const readerList = json((await asReader("list_exposed_tools")).text).tools as { toolId: string }[];
    expect(readerList.map((t) => t.toolId)).not.toContain(echo.id);

    const asStranger = await connect(stranger);
    const strangerCall = await asStranger("call_exposed_tool", { toolId: echo.id, arguments: {} });
    expect(strangerCall.isError).toBe(true);
    expect(strangerCall.text).toContain("not found");
  });

  it("suggests the tool from request_work when the request fits", async () => {
    const asUser = await connect(user);
    const answer = json((await asUser("request_work", { request: "which services are in the knowledge base?" })).text);
    expect(answer.tools).toEqual([
      expect.objectContaining({ toolId: echo.id, name: echo.name, description: echo.description }),
    ]);
    // Sharing only common words (the description's "the") is no fit.
    const common = json((await asUser("request_work", { request: "what is the plan for this?" })).text);
    expect(common.tools ?? []).toEqual([]);
  });

  it("ranks on the whole description, shortening only what it repeats", async () => {
    const long = await tool(
      owner.id,
      "long_doc",
      "return {};",
      `${"Background detail. ".repeat(20)}Covers zephyrines.`,
    );
    await grant(long.id, user.id, "use");
    const asOwner = await connect(owner);
    expect((await asOwner("expose_tool", { toolId: long.id })).isError).toBe(false);
    const asUser = await connect(user);
    const answer = json((await asUser("request_work", { request: "anything on zephyrines?" })).text);
    expect(answer.tools).toEqual([expect.objectContaining({ toolId: long.id })]);
    expect((answer.tools as { description: string }[])[0].description).toHaveLength(300);
  });

  it("refuses every call while paused, and still lists it to its owner", async () => {
    const asOwner = await connect(owner);
    await asOwner("expose_tool", { toolId: echo.id, enabled: false });
    const asUser = await connect(user);
    const paused = await asUser("call_exposed_tool", { toolId: echo.id, arguments: {} });
    expect(paused.isError).toBe(true);
    expect(paused.text).toContain("tool_not_exposed");
    const userList = json((await asUser("list_exposed_tools")).text).tools as { toolId: string }[];
    expect(userList.map((t) => t.toolId)).not.toContain(echo.id);
    const ownerList = json((await asOwner("list_exposed_tools")).text).tools as Record<string, unknown>[];
    expect(ownerList.find((t) => t.toolId === echo.id)).toMatchObject({
      mine: true,
      enabled: false,
      allowedSecrets: [`api-${tag}`, `org-${tag}`],
    });
    // Re-enabling keeps the grants.
    const back = json((await asOwner("expose_tool", { toolId: echo.id, enabled: true })).text);
    expect(back).toMatchObject({ enabled: true, allowedSecrets: [`api-${tag}`, `org-${tag}`] });
  });

  it("fails closed when the secrets can't be read to redact the result", async () => {
    const failing = await connect(user, async () => {
      throw new Error("kms down");
    });
    const called = await failing("call_exposed_tool", { toolId: echo.id, arguments: {} });
    expect(json(called.text)).toEqual({
      error: "secret_check_unavailable",
      message: EXPOSED_TOOL_SECRETS_UNAVAILABLE_MESSAGE,
    });
  });

  it("logs ids and sizes only, never the arguments, the result or a secret", async () => {
    const info = vi.fn();
    const exposure = await db.toolExposure.findUniqueOrThrow({ where: { toolId: echo.id } });
    const text = await callExposedTool(echo, exposure, JSON.stringify({ q: "private question" }), {
      db,
      secrets: cipher,
      datastore,
      callerId: user.id,
      log: { info },
    });
    expect(text).not.toContain(SECRET);
    expect(info).toHaveBeenCalledTimes(1);
    const line = JSON.stringify(info.mock.calls[0]);
    expect(line).not.toContain(SECRET);
    expect(line).not.toContain("private question");
    expect(info.mock.calls[0][0]).toMatchObject({ callerId: user.id, toolId: echo.id, outcome: "ok" });
  });

  it("stops honouring the grants when the tool changes owner", async () => {
    await db.tool.update({ where: { id: echo.id }, data: { ownerId: writer.id } });
    try {
      const asUser = await connect(user);
      const called = json((await asUser("call_exposed_tool", { toolId: echo.id, arguments: {} })).text);
      expect(called.echoed).toBeNull();
      expect(called.org).toBeNull();
    } finally {
      await db.tool.update({ where: { id: echo.id }, data: { ownerId: owner.id } });
    }
  });

  it("unexpose_tool removes it: the next call is refused", async () => {
    const asOwner = await connect(owner);
    expect(json((await asOwner("unexpose_tool", { toolId: echo.id })).text)).toEqual({
      toolId: echo.id,
      unexposed: true,
    });
    const asUser = await connect(user);
    const gone = await asUser("call_exposed_tool", { toolId: echo.id, arguments: {} });
    expect(gone.isError).toBe(true);
    expect(gone.text).toContain("tool_not_exposed");
  });
});

describe("tool requirements on an exposure", () => {
  const declaring = async (requires: Record<string, string[]>) => {
    const t = await tool(
      owner.id,
      `declared_${randomUUID().slice(0, 6)}`,
      `const v = await secrets.get(${JSON.stringify(`api-${tag}`)});
       return { secret: v ? "read" : "none" };`,
    );
    await db.tool.update({ where: { id: t.id }, data: { requires } });
    await grant(t.id, user.id, "use");
    return t;
  };

  it("grants exactly the declared secrets and hosts, never the datastore prefixes", async () => {
    const t = await declaring({ secrets: [`api-${tag}`], hosts: ["api.example.com"], datastorePrefixes: ["kb/"] });
    const asOwner = await connect(owner);
    const exposed = json((await asOwner("expose_tool", { toolId: t.id, acceptRequirements: true })).text);
    expect(exposed.granted).toEqual({ secrets: [`api-${tag}`], hosts: ["api.example.com"] });
    expect(exposed.allowedSecrets).toEqual([]);
    expect((exposed.warnings as string[])[0]).toContain("kb/");
    expect(JSON.stringify(exposed)).not.toContain(SECRET);

    const asUser = await connect(user);
    const called = await asUser("call_exposed_tool", { toolId: t.id, arguments: {} });
    expect(json(called.text)).toEqual({ secret: "read" });
    expect(called.text).not.toContain(SECRET);

    const listed = json((await asOwner("list_exposed_tools")).text).tools as Record<string, unknown>[];
    expect(listed.find((x) => x.toolId === t.id)?.acceptedRequirements).toEqual({
      secrets: [`api-${tag}`],
      hosts: ["api.example.com"],
      datastorePrefixes: [],
    });
  });

  it("refuses a declared secret the owner can't use and changes nothing", async () => {
    const t = await declaring({ secrets: [`private-${tag}`] });
    const asOwner = await connect(owner);
    const refused = await asOwner("expose_tool", { toolId: t.id, acceptRequirements: true });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(`Missing secret(s): private-${tag}`);
    expect(await db.toolExposure.findUnique({ where: { toolId: t.id } })).toBeNull();
  });

  it("refuses acceptRequirements on a tool that declares nothing", async () => {
    const asOwner = await connect(owner);
    const t = await tool(owner.id, `bare_${randomUUID().slice(0, 6)}`, "return 1;");
    const refused = await asOwner("expose_tool", { toolId: t.id, acceptRequirements: true });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("declares no requirements");
  });

  it("follows the declaration: a narrowed one drops at once, a widened one grants nothing new", async () => {
    const t = await declaring({ secrets: [`api-${tag}`] });
    const asOwner = await connect(owner);
    await asOwner("expose_tool", { toolId: t.id, acceptRequirements: true });
    const asUser = await connect(user);
    await db.tool.update({ where: { id: t.id }, data: { requires: { secrets: [] } } });
    expect(json((await asUser("call_exposed_tool", { toolId: t.id, arguments: {} })).text)).toEqual({
      secret: "none",
    });
    // Accepted while declaring nothing; declaring the secret again grants nothing until re-accepted.
    await asOwner("expose_tool", { toolId: t.id, acceptRequirements: true });
    await db.tool.update({ where: { id: t.id }, data: { requires: { secrets: [`api-${tag}`] } } });
    expect(json((await asUser("call_exposed_tool", { toolId: t.id, arguments: {} })).text)).toEqual({
      secret: "none",
    });
    await asOwner("expose_tool", { toolId: t.id, acceptRequirements: true });
    expect(json((await asUser("call_exposed_tool", { toolId: t.id, arguments: {} })).text)).toEqual({
      secret: "read",
    });
  });

  it("stops honouring an acceptance when the tool changes owner", async () => {
    const t = await declaring({ secrets: [`api-${tag}`] });
    const asOwner = await connect(owner);
    await asOwner("expose_tool", { toolId: t.id, acceptRequirements: true });
    await db.tool.update({ where: { id: t.id }, data: { ownerId: writer.id } });
    try {
      const asUser = await connect(user);
      expect(json((await asUser("call_exposed_tool", { toolId: t.id, arguments: {} })).text)).toEqual({
        secret: "none",
      });
    } finally {
      await db.tool.update({ where: { id: t.id }, data: { ownerId: owner.id } });
    }
  });
});
