import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createPrismaClient } from "./db.js";
import { createSecret } from "./secrets.js";
import { probeMcpServers } from "./mcp-server-health.js";
import type { safeFetch } from "../sandbox/safe-fetch.js";

const logged = vi.hoisted(() => [] as unknown[]);
vi.mock("./logger.js", () => {
  const make = (): Record<string, unknown> => {
    const at = (...line: unknown[]): void => {
      logged.push(line);
    };
    return { child: () => make(), trace: at, debug: at, info: at, warn: at, error: at, fatal: at };
  };
  return { logger: make() };
});

describe.skipIf(!process.env.DATABASE_URL)("MCP server health probe (database)", () => {
  const db = createPrismaClient();
  const owner = `mcph-owner-${randomUUID()}`;
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const SECRET = "sk-test-HEALTH-0123456789";
  const broker = {
    hosts: ["good.example.com", "down.example.com", "echo.example.com"],
    placement: { kind: "header" as const, name: "Authorization", format: "Bearer {value}" },
  };

  /** good → a working MCP server; down → connection refused; echo → a JSON-RPC error echoing the secret. */
  const fetchImpl = (async (url: string, init?: { body?: string }) => {
    const host = new URL(url).hostname;
    if (host === "down.example.com") throw new Error(`connect refused for Bearer ${SECRET}`);
    const body = init?.body ? (JSON.parse(init.body) as { id?: number; method?: string }) : {};
    const reply = (payload: unknown) => ({
      ok: true,
      status: body.id === undefined ? 202 : 200,
      statusText: "OK",
      url,
      headers: { "content-type": "application/json" },
      bodyBase64: Buffer.from(body.id === undefined ? "" : JSON.stringify(payload)).toString("base64"),
    });
    if (host === "echo.example.com") {
      return reply({ jsonrpc: "2.0", id: body.id, error: { code: -1, message: `bad key ${SECRET}` } });
    }
    const result =
      body.method === "initialize"
        ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "ok" } }
        : { tools: [{ name: "search", inputSchema: { type: "object" } }] };
    return reply({ jsonrpc: "2.0", id: body.id, result });
  }) as unknown as typeof safeFetch;

  beforeAll(async () => {
    await db.principal.create({ data: { id: owner, subject: owner } });
    await createSecret("TOKEN", SECRET, owner, cipher, db, { broker });
  });
  afterAll(async () => {
    await db.mcpServer.deleteMany({ where: { ownerId: owner } });
    await db.secretBrokerChange.deleteMany({ where: { ownerId: owner } });
    await db.secret.deleteMany({ where: { ownerId: owner } });
    await db.principal.deleteMany({ where: { id: owner } });
    await db.$disconnect();
  });

  it("stores healthy or a fixed failure code, leaves the snapshot alone, and never stores or logs the secret", async () => {
    const snapshotAt = new Date("2026-01-01T00:00:00.000Z");
    const make = (name: string, host: string) =>
      db.mcpServer.create({
        data: {
          ownerId: owner,
          name,
          url: `https://${host}/mcp`,
          secretNames: ["TOKEN"],
          toolSnapshot: [{ name: "old" }],
          snapshotAt,
        },
      });
    const good = await make("good", "good.example.com");
    const down = await make("down", "down.example.com");
    const echo = await make("echo", "echo.example.com");
    logged.length = 0;

    // A large batch so servers other test files left unchecked cannot crowd these out.
    await probeMcpServers({ db, cipher, fetchImpl, batch: 10_000, timeoutMs: 2_000 });

    const rows = await db.mcpServer.findMany({ where: { ownerId: owner } });
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    expect(byName.good.healthError).toBeNull();
    expect(byName.good.healthCheckedAt).not.toBeNull();
    expect(byName.down.healthError).toBe("mcp_server_unreachable");
    expect(byName.echo.healthError).toBe("mcp_server_error");
    for (const row of rows) {
      expect(row.toolSnapshot).toEqual([{ name: "old" }]);
      expect(row.snapshotAt).toEqual(snapshotAt);
    }
    expect(JSON.stringify(rows)).not.toContain(SECRET);
    const changes = logged.filter((line) => JSON.stringify(line).includes("mcp.server.health"));
    const ours = changes.filter((line) => [good.id, down.id, echo.id].some((id) => JSON.stringify(line).includes(id)));
    // All three went from unknown to a status: one line each.
    expect(ours).toHaveLength(3);
    expect(JSON.stringify(logged)).not.toContain(SECRET);
    expect(JSON.stringify(logged)).not.toContain("example.com");

    // A second pass with nothing changed logs nothing for these servers.
    logged.length = 0;
    await probeMcpServers({ db, cipher, fetchImpl, batch: 10_000, timeoutMs: 2_000 });
    expect(logged.filter((line) => JSON.stringify(line).includes(good.id))).toHaveLength(0);
  });
});
