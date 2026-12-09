/**
 * A send to a native writer reads its document's Inputs (#721 R6-7) against real PostgreSQL. A run started by "Send
 * to <agent>" (trigger `comment`, no parent run) gets read on exactly the document's Inputs (the Inputs rail's list: its
 * set's links, or a lone document's own links) that both the document's owner and the sender can read, and nothing
 * else. The page and get_document say when the newest run of the document's agent could not open one of them.
 * The executor is a fake. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Principal } from "#prisma";
import type { Executor } from "../../providers/executor/types.js";
import type { RateLimiter } from "../../mcp/auth/self-hosted/rate-limit.js";
import { createPrismaClient } from "../db.js";
import { handleDocumentTool } from "../document-tools.js";
import type { Viewer } from "./access.js";
import { sendThreadsToAgent } from "./agent-loop.js";
import { createThread } from "./comments.js";
import { createDocument } from "./service.js";
import { inputsAgentCouldNotOpen } from "./input-reach.js";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { buildMcpServer } from "../../mcp/server.js";
import type { McpProviders, McpRequestContext } from "../../mcp/context.js";
import { registerDocumentTools } from "../../mcp/tools/documents.js";
import { documentPayload } from "../../web/api.js";
import type { WebDeps } from "../../web/context.js";

const anchor = (quote: string) => ({ type: "text", quote, prefix: "", suffix: "" });

describe.skipIf(!process.env.DATABASE_URL)(
  "a send run reads its document's inputs (database)",
  { timeout: 30_000 },
  () => {
    const db = createPrismaClient();
    const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
    const s = randomUUID();
    const executor: Executor = { start: vi.fn(async () => {}), async stop() {} };
    const allow: RateLimiter = { check: async () => {} };
    const deps = { executor, cipher, rateLimiter: allow };
    let owner: Principal;
    let writer: Principal;
    let agentId: string;
    let otherAgentId: string;
    const asOwner = (): Viewer => ({ kind: "principal", principalId: owner.id });
    const asWriter = (): Viewer => ({ kind: "principal", principalId: writer.id });

    beforeAll(async () => {
      owner = await db.principal.create({ data: { subject: `air-owner-${s}` } });
      writer = await db.principal.create({ data: { subject: `air-writer-${s}` } });
      const mk = (name: string) =>
        db.agent.create({
          data: {
            name,
            systemPrompt: "Write documents.",
            model: "claude-haiku-4-5",
            budgetUsd: 1,
            ownerId: owner.id,
            documentTools: { access: "write", reviewers: [owner.id] },
          },
        });
      agentId = (await mk(`air-critic-${s}`)).id;
      otherAgentId = (await mk(`air-explorer-${s}`)).id;
    });

    afterAll(async () => {
      await db.document.deleteMany({ where: { ownerId: owner.id } });
      await db.run.deleteMany({ where: { agentId: { in: [agentId, otherAgentId] } } });
      await db.resourceGrant.deleteMany({ where: { granteePrincipalId: writer.id } });
      await db.agent.deleteMany({ where: { id: { in: [agentId, otherAgentId] } } });
      await db.principal.deleteMany({ where: { id: { in: [owner.id, writer.id] } } });
      await db.$disconnect();
    });

    /** An input written by another agent (as a stage's documents are), a stray document, and the critique linking the input. */
    async function setup() {
      const input = await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Directions overview",
        markdown: "# Overview\n\nThree directions.",
        agentId: otherAgentId,
      });
      const stray = await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Unrelated",
        markdown: "Not linked.",
      });
      const critique = await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Critique",
        markdown: `# Critique\n\nOf [the overview](/d/${input.id}).`,
        agentId,
      });
      return { input: input.id, stray: stray.id, critique: critique.id };
    }

    const docGet = (runId: string, documentId: string) =>
      handleDocumentTool("doc_get", JSON.stringify({ documentId }), { db, cipher, agentId, runId }).then(
        (r) => JSON.parse(r) as { error?: string; title?: string },
      );

    it("the send run reads the document's input, and still not a document that is no input", async () => {
      const { input, stray, critique } = await setup();
      const t = await createThread(db, cipher, {
        documentId: critique,
        viewer: asOwner(),
        anchor: anchor("Critique"),
        body: "Answer Riley's question",
      });
      const { runId } = await sendThreadsToAgent(db, deps, {
        documentId: critique,
        viewer: asOwner(),
        threadIds: [t.threadId],
      });
      expect((await docGet(runId, input)).title).toBe("Directions overview");
      expect((await docGet(runId, stray)).error).toBe("document_not_found");
      expect(await inputsAgentCouldNotOpen(db, critique, asOwner())).toBeNull();
    });

    it("a sender who cannot read an input gives the run no read on it, and the page says the agent could not open it", async () => {
      const { input, critique } = await setup();
      await db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: critique,
          granteeKind: "principal",
          granteePrincipalId: writer.id,
          granteeKey: `principal:${writer.id}`,
          level: "write",
        },
      });
      const t = await createThread(db, cipher, {
        documentId: critique,
        viewer: asWriter(),
        anchor: anchor("Critique"),
        body: "Tighten it",
      });
      const { runId } = await sendThreadsToAgent(db, deps, {
        documentId: critique,
        viewer: asWriter(),
        threadIds: [t.threadId],
      });
      expect((await docGet(runId, input)).error).toBe("document_not_found");
      // The owner (who reads the input) is told; the writer, who cannot read it, is not told it exists.
      expect(await inputsAgentCouldNotOpen(db, critique, asOwner())).toEqual({
        agent: `air-critic-${s}`,
        inputs: [{ id: input, title: "Directions overview" }],
      });
      expect(await inputsAgentCouldNotOpen(db, critique, asWriter())).toBeNull();
    });

    it("a run from before the grant (no read on the input) is reported; no run yet is not", async () => {
      const { input, critique } = await setup();
      expect(await inputsAgentCouldNotOpen(db, critique, asOwner())).toBeNull();
      // A run of the agent that wrote a version, with no read on the input (as a send before this fix).
      const run = await db.run.create({
        data: { agentId, status: "succeeded", trigger: "comment", startedAt: new Date() },
      });
      await db.documentVersion.updateMany({ where: { documentId: critique }, data: { runId: run.id, via: "agent" } });
      expect(await inputsAgentCouldNotOpen(db, critique, asOwner())).toEqual({
        agent: `air-critic-${s}`,
        inputs: [{ id: input, title: "Directions overview" }],
      });
      // The page and get_document say the same.
      const page = await documentPayload({ db, cipher } as unknown as WebDeps, critique, asOwner(), false);
      expect(page.inputsNotOpened).toEqual({
        agent: `air-critic-${s}`,
        inputs: [{ id: input, title: "Directions overview" }],
      });
      const call = await connect(owner);
      const got = await call("get_document", { documentId: critique, omitContent: true });
      expect(got.json.inputsNotOpened).toEqual({ agent: `air-critic-${s}`, documentIds: [input] });
      expect(got.json.reviewText).toContain(
        `air-critic-${s} could not open "Directions overview" the last time it worked on this document, so what it wrote leaves it out.`,
      );
    });

    async function connect(p: Principal) {
      const providers = { secrets: cipher, executor } as unknown as McpProviders;
      const canonicalUri = "https://wardby.example/mcp";
      const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
      const ctx: McpRequestContext = {
        principal: p,
        scopes: new Set(["documents:read", "documents:write"]),
        roles: [],
        canonicalUri,
        providers,
        db,
        clientSupportsTasks: false,
        mcpReq: { requestState: () => undefined },
      };
      mcp.setFixedContext(ctx);
      registerDocumentTools(mcp);
      const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      return async (name: string, args: Record<string, unknown> = {}) => {
        const result = (await client.callTool({ name, arguments: args })) as {
          content: { type: string; text: string }[];
        };

        return { json: JSON.parse(result.content[0].text) };
      };
    }
  },
);
