/**
 * clear_input_change and resume_stage over MCP against real PostgreSQL (#721): a read-only viewer cannot clear,
 * and a refused resume carries its code only, never a run's error text. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { createDocument, publishVersion } from "../../core/documents/service.js";
import { principalGranteeKey } from "../../core/grants.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerDocumentTools } from "./documents.js";
import { registerWorkTools } from "./work.js";

describe.skipIf(!process.env.DATABASE_URL)("flag MCP tools (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const ERROR_TEXT = `boom-sk-fake-run-error-${s}`;
  let owner: Principal;
  let reader: Principal;
  let router: string;

  async function connect(p: Principal) {
    const providers = {
      secrets: cipher,
      executor: { start: async () => {}, stop: async () => {} },
    } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      scopes: new Set(["documents:read", "documents:write", "runs:trigger"]),
      roles: [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerDocumentTools(mcp);
    registerWorkTools(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return async (name: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      return { isError: Boolean(result.isError), text: result.content[0].text };
    };
  }

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `fm-owner-${s}` } });
    reader = await db.principal.create({ data: { subject: `fm-reader-${s}` } });
    router = `fm-router-${s}`;
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id, router: true },
    });
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.documentSet.deleteMany({ where: { agentId: router } });
    await db.run.deleteMany({ where: { agentId: router } });
    await db.agent.deleteMany({ where: { id: router } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, reader.id] } } });
    await db.$disconnect();
  });

  it("clear_input_change: a read-only viewer gets document_review_forbidden; the owner clears", async () => {
    const input = (await createDocument(db, cipher, { ownerId: owner.id, title: "In", markdown: "# In\n" })).id;
    const dependent = (
      await createDocument(db, cipher, { ownerId: owner.id, title: "Dep", markdown: `[in](/d/${input})\n` })
    ).id;
    await publishVersion(db, cipher, {
      documentId: input,
      markdown: "# In\nx\n",
      via: "editor",
      createdById: owner.id,
    });
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: dependent,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: principalGranteeKey(reader.id),
        level: "read",
      },
    });
    const asReader = await connect(reader);
    const denied = await asReader("clear_input_change", { documentId: dependent });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("document_review_forbidden");
    const asOwner = await connect(owner);
    const cleared = await asOwner("clear_input_change", { documentId: dependent });
    expect(cleared.isError).toBe(false);
    expect(JSON.parse(cleared.text).inputChanged).toEqual([]);
  });

  it("resume_stage: a refusal carries only its code, never run text", async () => {
    const failed = await db.run.create({
      data: {
        agentId: router,
        status: "failed",
        error: ERROR_TEXT,
        taskOverride: "task text",
        trigger: "review_action",
      },
    });
    const set = await db.documentSet.create({
      data: { agentId: router, ownerId: owner.id, routerAgentId: router, name: `fm-${s}`, createdByRunId: failed.id },
    });
    await createDocument(db, cipher, {
      ownerId: owner.id,
      title: "D",
      markdown: "# D\n",
      agentId: router,
      setId: set.id,
    });
    const agent = await db.agent.findUniqueOrThrow({ where: { id: router }, select: { maxStartsPerDecision: true } });
    await db.reviewJob.create({
      data: {
        reviewEventId: `fm-${s}-j`,
        setId: set.id,
        routerAgentId: router,
        routerRunId: failed.id,
        startsUsed: agent.maxStartsPerDecision,
      },
    });
    const result = await (await connect(owner))("resume_stage", { setId: set.id });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("review_route_limit");
    expect(result.text).not.toContain(ERROR_TEXT);
    expect(result.text).not.toContain("task text");
  });
});
