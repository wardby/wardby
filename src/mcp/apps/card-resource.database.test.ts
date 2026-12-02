/**
 * The MCP Apps card resource and tool _meta against real PostgreSQL: the ui:// view is served with the
 * mcp-app mime type, get_document names it, and ctx.clientSupportsApps follows the client's declared
 * capabilities (also over stdio's fixed context). Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerDocumentTools } from "../tools/documents.js";
import { MCP_APP_MIME, MCP_APPS_EXTENSION_ID } from "../capabilities.js";
import { DOCUMENT_CARD_URI } from "./document-card.js";

const APPS_CAPABILITIES = { extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME] } } };

describe.skipIf(!process.env.DATABASE_URL)("MCP Apps card resource (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let owner: Principal;

  const executor = { start: async () => {}, stop: async () => {} };
  async function connect(p: Principal, capabilities: Record<string, unknown> = APPS_CAPABILITIES) {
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
    // A probe tool that reports the flag the wrapper computed for this call.
    mcp.registerTool({
      name: "probe_apps_flag",
      permission: "documents:read",
      inputSchema: { type: "object", properties: {} },
      handler: async (_args, c) => ({ content: [{ type: "text", text: String(c.clientSupportsApps) }] }),
    });
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client(
      { name: "t", version: "1" },
      { versionNegotiation: { mode: "auto" }, capabilities },
    );
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return client;
  }

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `cardres-owner-${s}` } });
  });
  afterAll(async () => {
    await db.principal.deleteMany({ where: { id: owner.id } });
    await db.$disconnect();
  });

  it("serves the card view as an mcp-app resource without the spike's test controls", async () => {
    const client = await connect(owner);
    const read = await client.readResource({ uri: DOCUMENT_CARD_URI });
    expect(read.contents).toHaveLength(1);
    const [content] = read.contents as { uri: string; mimeType?: string; text?: string }[];
    expect(content.mimeType).toBe("text/html;profile=mcp-app");
    expect(content.text).toContain("ui/initialize");
    expect(content.text).not.toContain('id="log"');
    expect(content.text).not.toContain('id="t1"');
  });

  it("names the card view in get_document's tool _meta", async () => {
    const client = await connect(owner);
    const { tools } = await client.listTools();
    const getDocument = tools.find((t) => t.name === "get_document");
    expect((getDocument?._meta as { ui?: { resourceUri?: string } } | undefined)?.ui?.resourceUri).toBe(
      "ui://wardby/document-card.html",
    );
  });

  it("sets clientSupportsApps from the client's declared capabilities over the fixed context", async () => {
    const withApps = await connect(owner);
    const on = await withApps.callTool({ name: "probe_apps_flag", arguments: {} });
    expect((on.content as { text: string }[])[0].text).toBe("true");

    const withoutApps = await connect(owner, {});
    const off = await withoutApps.callTool({ name: "probe_apps_flag", arguments: {} });
    expect((off.content as { text: string }[])[0].text).toBe("false");

    const wrongMime = await connect(owner, { extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: ["text/html"] } } });
    const wrong = await wrongMime.callTool({ name: "probe_apps_flag", arguments: {} });
    expect((wrong.content as { text: string }[])[0].text).toBe("false");
  });
});
