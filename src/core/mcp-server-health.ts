/**
 * Remote MCP server health (docs/mcp-servers.md, "Health checks"): the scheduler leader runs the same
 * read-only check refresh_mcp_server does (initialize + tools/list) and stores only when it finished and a
 * fixed code from a closed list. No error text, URL or server message is ever stored or logged, so secret
 * values cannot reach this output by construction.
 */
import type { PrismaClient } from "#prisma";
import { loadMcpServersMode } from "../config/mcp-servers.js";
import type { SecretCipher } from "../providers/secrets/types.js";
import type { safeFetch } from "../sandbox/safe-fetch.js";
import { startInterval, type IntervalHandle } from "./interval.js";
import { logger } from "./logger.js";
import { McpClientError } from "./mcp-client/client.js";
import { fetchSnapshot, logCredentialsUnavailable, McpCredentialsUnavailableError } from "./mcp-servers.js";

const healthLog = logger.child({ module: "mcp-server-health" });

export type McpHealthCode =
  | "mcp_server_unreachable"
  | "mcp_server_auth_failed"
  | "mcp_server_error"
  | "mcp_call_timeout"
  | "mcp_server_credentials_unavailable";
export type McpHealthStatus = "unknown" | "healthy" | "failing";

/** The stored code for a failed check; any unexpected error is mcp_server_error. Never the message. */
export function healthCodeOf(err: unknown): McpHealthCode {
  if (err instanceof McpClientError) return err.code;
  if (err instanceof McpCredentialsUnavailableError) return "mcp_server_credentials_unavailable";
  return "mcp_server_error";
}

export function healthView(row: { healthCheckedAt: Date | null; healthError: string | null }): {
  status: McpHealthStatus;
  checkedAt: string | null;
  code: string | null;
} {
  return {
    status: !row.healthCheckedAt ? "unknown" : row.healthError ? "failing" : "healthy",
    checkedAt: row.healthCheckedAt?.toISOString() ?? null,
    code: row.healthError ?? null,
  };
}

/** Prisma data for a finished check: a passing check has no code. */
export function healthData<C extends string>(code: C | null): { healthCheckedAt: Date; healthError: C | null } {
  return { healthCheckedAt: new Date(), healthError: code };
}

const PROBE_BATCH = 20;
const PROBE_TIMEOUT_MS = 10_000;
const PROBE_EVERY_MS = 5 * 60_000;
const PROBE_TICK_TIMEOUT_MS = 11 * 60_000;

/** One pass: the least recently checked servers, one at a time. Returns how many were checked. Never throws. */
export async function probeMcpServers(deps: {
  db: PrismaClient;
  cipher: SecretCipher;
  fetchImpl?: typeof safeFetch;
  batch?: number;
  timeoutMs?: number;
}): Promise<number> {
  // shortcut: 20 per 5-minute pass checks ~1,200 servers an hour; raise the batch or add concurrency past that.
  const rows = await deps.db.mcpServer
    .findMany({
      select: {
        id: true,
        ownerId: true,
        name: true,
        url: true,
        secretNames: true,
        healthCheckedAt: true,
        healthError: true,
      },
      orderBy: [{ healthCheckedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
      take: deps.batch ?? PROBE_BATCH,
    })
    .catch((err: unknown) => {
      healthLog.warn({ code: (err as { code?: unknown }).code }, "MCP server health pass could not list servers");
      return [];
    });
  let checked = 0;
  for (const row of rows) {
    let code: McpHealthCode | null = null;
    try {
      await fetchSnapshot(row, {
        db: deps.db,
        cipher: deps.cipher,
        ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
        timeoutMs: deps.timeoutMs ?? PROBE_TIMEOUT_MS,
      });
    } catch (err) {
      if (err instanceof McpCredentialsUnavailableError) logCredentialsUnavailable(healthLog, err);
      code = healthCodeOf(err);
    }
    try {
      // updateMany: a server deleted meanwhile is a no-op.
      await deps.db.mcpServer.updateMany({ where: { id: row.id }, data: healthData(code) });
      checked++;
    } catch {
      healthLog.warn({ serverId: row.id }, "MCP server health not saved");
      continue;
    }
    if (row.healthCheckedAt === null || code !== row.healthError) {
      healthLog.info(
        { event: "mcp.server.health", serverId: row.id, status: code ? "failing" : "healthy", code },
        "MCP server health changed",
      );
    }
  }
  return checked;
}

/** The probe's own loop (serve.ts, cli scheduler): from the scheduler leader only, and not when WARDBY_MCP_SERVERS=off. */
export function startMcpHealthLoop(deps: { isLeader: () => boolean; probe: () => Promise<number> }): IntervalHandle {
  return startInterval({
    name: "mcp-server-health",
    everyMs: PROBE_EVERY_MS,
    timeoutMs: PROBE_TICK_TIMEOUT_MS,
    tick: async () => {
      if (!deps.isLeader() || loadMcpServersMode() === "off") return;
      await deps.probe();
    },
  });
}
