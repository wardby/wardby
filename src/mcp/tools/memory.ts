/**
 * Operator inspection of agent memory, mirroring the Datastore MCP tools
 * (`./datastore.ts`). Memory is agent *data*, written by every triggerer's
 * runs, so every tool here is owner-only whatever the grants (resource-
 * sharing grants spec §3.4.6): showing it at read or execute would leak one
 * triggerer's run output to another (A6 through memory).
 */
import type { WardbyMcpServer } from "../server.js";
import { requireAgentAccess } from "../auth/access.js";
import { textResult } from "./text-result.js";
import { SecretInValueError, SecretCheckUnavailableError } from "../../core/secret-guard.js";
import { McpError } from "../errors.js";
import { isReservedMemoryKey, RESERVED_MEMORY_PREFIX } from "../../core/memory-tools.js";

/** Wardby's own entries (#721 §11): nobody sets or deletes them through a tool. */
function refuseReserved(key: string): void {
  if (isReservedMemoryKey(key)) {
    throw new McpError(
      400,
      `memory_key_reserved: keys starting with "${RESERVED_MEMORY_PREFIX}" are written by Wardby only.`,
    );
  }
}

export function registerMemoryTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "get_agent_memory",
    permission: "agents:read",
    inputSchema: {
      type: "object",
      properties: { agentId: { type: "string" }, key: { type: "string" } },
      required: ["agentId", "key"],
    },
    handler: async (args: { agentId: string; key: string }, ctx) => {
      await requireAgentAccess(ctx, args.agentId, "owner");
      const content = await ctx.providers.memory.get(args.agentId, args.key);
      return textResult({ content: content ?? null });
    },
  });

  mcp.registerTool({
    name: "list_agent_memory",
    permission: "agents:read",
    inputSchema: {
      type: "object",
      properties: { agentId: { type: "string" } },
      required: ["agentId"],
    },
    handler: async (args: { agentId: string }, ctx) => {
      await requireAgentAccess(ctx, args.agentId, "owner");
      const keys = await ctx.providers.memory.list(args.agentId);
      return textResult(keys);
    },
  });

  mcp.registerTool({
    name: "set_agent_memory",
    permission: "memory:write",
    inputSchema: {
      type: "object",
      properties: { agentId: { type: "string" }, key: { type: "string" }, content: { type: "string" } },
      required: ["agentId", "key", "content"],
    },
    handler: async (args: { agentId: string; key: string; content: string }, ctx) => {
      await requireAgentAccess(ctx, args.agentId, "owner");
      refuseReserved(args.key);
      try {
        await ctx.providers.memory.set(args.agentId, args.key, args.content);
      } catch (err) {
        if (err instanceof SecretInValueError || err instanceof SecretCheckUnavailableError) {
          throw new McpError(400, err.message);
        }
        throw err;
      }
      return textResult({ ok: true });
    },
  });

  mcp.registerTool({
    name: "delete_agent_memory",
    permission: "memory:write",
    inputSchema: {
      type: "object",
      properties: { agentId: { type: "string" }, key: { type: "string" } },
      required: ["agentId", "key"],
    },
    handler: async (args: { agentId: string; key: string }, ctx) => {
      await requireAgentAccess(ctx, args.agentId, "owner");
      refuseReserved(args.key);
      await ctx.providers.memory.delete(args.agentId, args.key);
      return textResult({ ok: true });
    },
  });
}
