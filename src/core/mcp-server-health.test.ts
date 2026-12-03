import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "#prisma";
import { McpClientError } from "./mcp-client/client.js";
import { healthCodeOf, healthView, probeMcpServers, startMcpHealthLoop } from "./mcp-server-health.js";
import { McpCredentialsUnavailableError, McpServerInputError } from "./mcp-servers.js";

describe("healthCodeOf", () => {
  it("keeps the client's fixed code and maps everything else, never the message", () => {
    for (const code of [
      "mcp_server_unreachable",
      "mcp_server_auth_failed",
      "mcp_server_error",
      "mcp_call_timeout",
    ] as const) {
      expect(healthCodeOf(new McpClientError(code, "secret text"))).toBe(code);
    }
    expect(healthCodeOf(new McpCredentialsUnavailableError("s", "n", "K"))).toBe("mcp_server_credentials_unavailable");
    expect(healthCodeOf(new McpServerInputError("x"))).toBe("mcp_server_error");
    expect(healthCodeOf(new Error("boom"))).toBe("mcp_server_error");
  });
});

describe("healthView", () => {
  it("derives unknown, healthy and failing", () => {
    const at = new Date("2026-12-01T10:00:00.000Z");
    expect(healthView({ healthCheckedAt: null, healthError: null })).toEqual({
      status: "unknown",
      checkedAt: null,
      code: null,
    });
    expect(healthView({ healthCheckedAt: at, healthError: null })).toEqual({
      status: "healthy",
      checkedAt: "2026-12-01T10:00:00.000Z",
      code: null,
    });
    expect(healthView({ healthCheckedAt: at, healthError: "mcp_call_timeout" })).toEqual({
      status: "failing",
      checkedAt: "2026-12-01T10:00:00.000Z",
      code: "mcp_call_timeout",
    });
  });
});

describe("probeMcpServers", () => {
  it("asks for the least recently checked servers first, never-checked first, up to the batch", async () => {
    const findMany = vi.fn(async (_args: unknown) => []);
    const db = { mcpServer: { findMany } } as unknown as PrismaClient;
    expect(await probeMcpServers({ db, cipher: {} as never })).toBe(0);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ healthCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
        take: 20,
      }),
    );
  });

  it("never throws when the server list cannot be read", async () => {
    const db = { mcpServer: { findMany: async () => Promise.reject(new Error("db down")) } } as unknown as PrismaClient;
    expect(await probeMcpServers({ db, cipher: {} as never })).toBe(0);
  });
});

describe("startMcpHealthLoop", () => {
  const saved = process.env.WARDBY_MCP_SERVERS;
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    if (saved === undefined) delete process.env.WARDBY_MCP_SERVERS;
    else process.env.WARDBY_MCP_SERVERS = saved;
  });

  it("probes every 5 minutes from the leader only, and not when WARDBY_MCP_SERVERS=off", async () => {
    delete process.env.WARDBY_MCP_SERVERS;
    let leader = false;
    const probe = vi.fn(async () => 0);
    const loop = startMcpHealthLoop({ isLeader: () => leader, probe });
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(probe).not.toHaveBeenCalled();
    leader = true;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(probe).toHaveBeenCalledTimes(1);
    process.env.WARDBY_MCP_SERVERS = "off";
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(probe).toHaveBeenCalledTimes(1);
    await loop.stop();
  });
});
