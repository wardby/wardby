/**
 * Tools over MCP (#701): expose_tool / unexpose_tool for a tool's owner, list_exposed_tools and
 * call_exposed_tool for anyone with `use` on the tool. See core/exposed-tools.ts for how a call runs.
 *
 * Trust model, the same as attach_tool's: the capabilities (allowedSecrets, allowedHosts) are the
 * tool owner's to grant, strictly — neither a grantee nor an owner-all caller can hand the owner's
 * secrets or network to callers. Who may call is the tool's existing `use` grants (grant_access).
 */
import { Prisma } from "#prisma";
import { actsForOwner, grantedIds, ownedByWhere } from "../../core/grants.js";
import {
  acquireExposedCallSlot,
  callExposedTool,
  EXPOSED_TOOL_MAX_CONCURRENT_PER_CALLER,
  TOOL_CALL_BUSY,
  TOOL_NOT_EXPOSED,
} from "../../core/exposed-tools.js";
import { logger } from "../../core/logger.js";
import { findSecretForOwner } from "../../core/secrets.js";
import { readRequirements } from "../../core/tool-requirements.js";
import { ToolCapabilitiesPatchSchema } from "../../sandbox/tool-capabilities.js";
import { actsForOf } from "../auth/access.js";
import { requireToolAccess } from "../auth/ownership.js";
import { isOwnerAll } from "../auth/resource-server.js";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";

const ExposeCapabilities = ToolCapabilitiesPatchSchema.pick({ allowedSecrets: true, allowedHosts: true });

const notExposed = (toolId: string) =>
  new McpError(403, `${TOOL_NOT_EXPOSED}: tool "${toolId}" is not exposed to MCP clients.`);

/** The names among `names` that resolve to no secret the owner owns or that is org-wide (a host provider's webhook secret counts as none). */
async function unusableSecrets(tx: Prisma.TransactionClient, ownerId: string, names: readonly string[]) {
  const missing: string[] = [];
  for (const name of names) {
    const secret = await findSecretForOwner(tx, ownerId, name);
    const webhook = secret ? await tx.hostProvider.count({ where: { webhookSecretId: secret.id } }) : 0;
    if (!secret || webhook > 0) missing.push(name);
  }
  return missing;
}

/** The tool, when the caller is its owner (strictly: an owner-all caller is not). */
async function requireToolOwner(ctx: McpRequestContext, toolId: string, db: Prisma.TransactionClient) {
  const tool = await requireToolAccess(ctx, toolId, "read", db);
  if (tool.ownerId === null || !actsForOwner(actsForOf(ctx), tool.ownerId)) {
    throw new McpError(403, `Tool "${toolId}": only the tool's owner can expose it and grant it capabilities.`);
  }
  return tool;
}

/**
 * The exposed tools the caller can call (needs use), plus its own exposed tools even when paused.
 * Shared by list_exposed_tools and request_work.
 */
export async function exposedToolsFor(ctx: McpRequestContext, { callableOnly = false } = {}) {
  const acting = actsForOf(ctx);
  const where = isOwnerAll(ctx)
    ? {}
    : {
        OR: [
          { ownerId: { not: null }, id: { in: await grantedIds(ctx.db, "tool", acting, "use") } },
          ownedByWhere(acting),
        ],
      };
  const rows = await ctx.db.tool.findMany({
    where: { ...where, ownerId: { not: null }, exposure: { isNot: null } },
    include: { exposure: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  return rows.flatMap((row) => {
    const exposure = row.exposure!;
    if (!exposure.enabled && (callableOnly || !actsForOwner(acting, row.ownerId))) return [];
    return [{ row, exposure }];
  });
}

export function registerExposedToolTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "expose_tool",
    permission: "tools:write",
    description:
      "Exposes a tool you own to people's own MCP clients (Claude Code, claude.ai, Claude Desktop): everyone with use on the tool (grant_access) can then list it with list_exposed_tools and call it with call_exposed_tool, with no agent, model or budget involved. allowedSecrets (secret names: your own, or org-wide) and allowedHosts are what the tool may use, as on attach_tool; a brokered secret can only be sent with fetch, never read. Calling again changes them; when you had not granted the exposure before (the tool changed owner), a field you don't pass is reset to empty, so state each one. enabled: false stops every call and keeps the settings. A call runs the tool's current code, so an update_tool reaches callers on their next call. acceptRequirements: true grants what the tool declares in `requires` (its secrets and hosts; declared datastore prefixes are not granted, since an exposed tool has no datastore), as on attach_tool: refused (409, naming each) while a declared secret is neither your own nor org-wide, and the result's `granted` lists what was granted. The grant follows the declaration: only what the tool still declares and you accepted is honoured, so widening `requires` needs another expose_tool with acceptRequirements. Exposing does not make a tool read-only: anyone with use can make it do whatever its code does with these secrets and hosts.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        toolId: { type: "string" },
        allowedSecrets: { type: "array", items: { type: "string" } },
        allowedHosts: { type: "array", items: { type: "string" } },
        enabled: { type: "boolean" },
        acceptRequirements: {
          type: "boolean",
          description: "Grant the secrets and hosts the tool declares in `requires`.",
        },
      },
      required: ["toolId"],
    },
    handler: async (
      args: {
        toolId: string;
        allowedSecrets?: string[];
        allowedHosts?: string[];
        enabled?: boolean;
        acceptRequirements?: boolean;
      },
      ctx,
    ) => {
      const patch = ExposeCapabilities.safeParse({
        allowedSecrets: args.allowedSecrets,
        allowedHosts: args.allowedHosts,
      });
      if (!patch.success) {
        throw new McpError(400, `Invalid tool capabilities: ${patch.error.issues.map((i) => i.message).join("; ")}`);
      }
      if (args.enabled !== undefined && typeof args.enabled !== "boolean") {
        throw new McpError(400, "Invalid expose_tool arguments: enabled must be true or false.");
      }
      if (args.acceptRequirements !== undefined && typeof args.acceptRequirements !== "boolean") {
        throw new McpError(400, "Invalid expose_tool arguments: acceptRequirements must be true or false.");
      }
      const accept = args.acceptRequirements === true;
      let granted: { secrets: string[]; hosts: string[] } | undefined;
      let notGranted: string[] = [];
      const exposure = await ctx.db.$transaction(
        async (tx) => {
          const tool = await requireToolOwner(ctx, args.toolId, tx);
          const ownerId = tool.ownerId!;
          const unknown = await unusableSecrets(tx, ownerId, patch.data.allowedSecrets ?? []);
          if (unknown.length > 0) {
            throw new McpError(
              400,
              `No secret named "${unknown[0].slice(0, 200)}" that the tool's owner owns or that is shared org-wide.`,
            );
          }
          // The declared set, accepted whole: a missing secret refuses the call and changes nothing.
          let accepted: { acceptedRequirements: object; requirementsAcceptedById: string } | undefined;
          if (accept) {
            if (tool.requires == null)
              throw new McpError(400, `Tool "${tool.name}" declares no requirements to accept.`);
            const declared = readRequirements(tool.requires);
            const missing = await unusableSecrets(tx, ownerId, declared.secrets);
            if (missing.length > 0) {
              throw new McpError(
                409,
                `Missing secret(s): ${missing.join(", ")}; create it or ask a wardby owner to make it org-wide.`,
              );
            }
            granted = { secrets: declared.secrets, hosts: declared.hosts };
            notGranted = declared.datastorePrefixes;
            accepted = {
              acceptedRequirements: { ...granted, datastorePrefixes: [] },
              requirementsAcceptedById: ownerId,
            };
          }
          const existing = await tx.toolExposure.findUnique({ where: { toolId: tool.id } });
          // A grant this owner never made: what is not restated is reset, never silently adopted.
          const keep = existing?.grantedById === ownerId;
          const field = (key: "allowedSecrets" | "allowedHosts") =>
            patch.data[key] !== undefined ? { [key]: patch.data[key] } : keep ? {} : { [key]: [] };
          // An acceptance another owner made is dropped with the rest of their grant.
          const requirements =
            accepted ?? (keep ? {} : { acceptedRequirements: Prisma.DbNull, requirementsAcceptedById: null });
          return tx.toolExposure.upsert({
            where: { toolId: tool.id },
            create: {
              toolId: tool.id,
              allowedSecrets: patch.data.allowedSecrets ?? [],
              allowedHosts: patch.data.allowedHosts ?? [],
              enabled: args.enabled ?? true,
              grantedById: ownerId,
              ...accepted,
            },
            update: {
              ...field("allowedSecrets"),
              ...field("allowedHosts"),
              ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
              ...requirements,
              grantedById: ownerId,
            },
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      return textResult({
        toolId: exposure.toolId,
        enabled: exposure.enabled,
        allowedSecrets: exposure.allowedSecrets,
        allowedHosts: exposure.allowedHosts,
        ...(granted ? { granted } : {}),
        ...(notGranted.length > 0
          ? {
              warnings: [
                `The tool also declares datastore prefixes (${notGranted.join(", ")}); an exposed tool has no datastore, so they are not granted.`,
              ],
            }
          : {}),
      });
    },
  });

  mcp.registerTool({
    name: "unexpose_tool",
    permission: "tools:write",
    description:
      "Stops exposing a tool to MCP clients and drops its exposure settings (the tool's owner, or an owner-all caller). Calls already running finish; the next call is refused with tool_not_exposed. To pause without losing the settings, use expose_tool with enabled: false.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { toolId: { type: "string" } },
      required: ["toolId"],
    },
    handler: async (args: { toolId: string }, ctx) => {
      await requireToolAccess(ctx, args.toolId, "owner");
      const { count } = await ctx.db.toolExposure.deleteMany({ where: { toolId: args.toolId } });
      return textResult({ toolId: args.toolId, unexposed: count > 0 });
    },
  });

  mcp.registerTool({
    name: "list_exposed_tools",
    permission: "agents:read",
    description:
      "Lists the Wardby tools you can call from this MCP session with call_exposed_tool: each one's toolId, name, description and inputSchema. Tools you own are listed even when paused (enabled: false), with the secrets and hosts you granted them and any requirements you accepted (acceptedRequirements).",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    handler: async (_args: Record<string, never>, ctx) => {
      const acting = actsForOf(ctx);
      const tools = (await exposedToolsFor(ctx)).map(({ row, exposure }) => {
        const listed = { toolId: row.id, name: row.name, description: row.description, inputSchema: row.jsonSchema };
        if (!actsForOwner(acting, row.ownerId)) return listed;
        return {
          ...listed,
          mine: true,
          enabled: exposure.enabled,
          allowedSecrets: exposure.allowedSecrets,
          allowedHosts: exposure.allowedHosts,
          ...(exposure.requirementsAcceptedById === row.ownerId && exposure.acceptedRequirements
            ? { acceptedRequirements: readRequirements(exposure.acceptedRequirements) }
            : {}),
        };
      });
      return textResult({ tools });
    },
  });

  mcp.registerTool({
    name: "call_exposed_tool",
    permission: "runs:trigger",
    description: `Calls a Wardby tool exposed to MCP clients (see list_exposed_tools) with arguments matching its inputSchema, and returns the tool's result. It runs in Wardby's sandbox with the secrets and hosts its owner granted; their values never reach you. Needs use on the tool. At most ${EXPOSED_TOOL_MAX_CONCURRENT_PER_CALLER} of your calls run at once (tool_call_busy otherwise). A tool error comes back as {"error", "message"}.`,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        toolId: { type: "string" },
        arguments: { type: "object", description: "The tool's arguments, matching its inputSchema." },
      },
      required: ["toolId"],
    },
    handler: async (args: { toolId: string; arguments?: Record<string, unknown> }, ctx) => {
      const tool = await requireToolAccess(ctx, args.toolId, "use");
      const exposure = await ctx.db.toolExposure.findUnique({ where: { toolId: tool.id } });
      if (!exposure || !exposure.enabled || tool.ownerId === null) throw notExposed(args.toolId);
      const release = acquireExposedCallSlot(ctx.principal.id);
      if (!release) {
        throw new McpError(
          429,
          `${TOOL_CALL_BUSY}: you already have ${EXPOSED_TOOL_MAX_CONCURRENT_PER_CALLER} exposed-tool calls running; wait for one to finish.`,
        );
      }
      try {
        const text = await callExposedTool(tool, exposure, JSON.stringify(args.arguments ?? {}), {
          db: ctx.db,
          secrets: ctx.providers.secrets,
          datastore: ctx.providers.datastore,
          callerId: ctx.principal.id,
          log: logger,
          sandboxFetch: ctx.providers.sandboxFetch,
        });
        return { content: [{ type: "text" as const, text }] };
      } finally {
        release();
      }
    },
  });
}
