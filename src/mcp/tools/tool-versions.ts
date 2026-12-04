/**
 * list/get/restore for a tool's history (#707, src/core/tool-versions.ts).
 *
 * Who sees what follows list_tools exactly: anyone who can see the tool lists its versions (never
 * code); a version's code and paramsZod, the code's size and which fields changed go only to whoever
 * list_tools shows the live tool's code (its owner, or an owner-all caller). Restore is an
 * update (update_tool's rules), except one: it is never refused for agents of other owners and changes
 * none of their grants, since it puts back a form the tool already had (core/tool-admin.ts).
 */
import { z } from "zod";
import type { Tool } from "#prisma";
import { actsForOwner } from "../../core/grants.js";
import { prepareToolUpdate, updateToolGuarded } from "../../core/tool-admin.js";
import { ToolProbeSchema, ToolRequirementsSchema, normalizeRequirements } from "../../core/tool-requirements.js";
import {
  DEFAULT_TOOL_VERSIONS_PAGE,
  MAX_TOOL_VERSIONS_PAGE,
  TOOL_VERSIONS_KEPT,
  changedToolFields,
  listToolVersions,
  readToolVersion,
} from "../../core/tool-versions.js";
import { toolSubject, zod3ToolWarnings } from "../../core/zod3-window.js";
import { actsForOf } from "../auth/access.js";
import { requireToolAccess } from "../auth/ownership.js";
import { isOwnerAll } from "../auth/resource-server.js";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";
import { SUMMARY_MAX_CHARS, assertChangeableTool } from "./tools.js";

const toolId = z.string().min(1).max(128);
const listArgs = z.object({ toolId, limit: z.number().int().min(1).max(MAX_TOOL_VERSIONS_PAGE).optional() }).strict();
const getArgs = z.object({ toolId, versionNumber: z.number().int().min(1) }).strict();
const restoreArgs = getArgs
  .extend({
    baseNumber: z.number().int().min(1).optional(),
    summary: z.string().max(SUMMARY_MAX_CHARS).optional(),
  })
  .strict();

/** Whether the caller may read this tool's code: exactly list_tools' rule (projectTool). */
function canReadCode(ctx: McpRequestContext, tool: Tool): boolean {
  return isOwnerAll(ctx) || actsForOwner(actsForOf(ctx), tool.ownerId);
}

async function mapped<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (error.message === "tool_version_not_found") throw new McpError(404, error.message);
    if (error.message === "tool_version_conflict") {
      throw new McpError(409, `${error.message}: the tool changed since you listed it; call list_tool_versions again`);
    }
    throw error;
  }
}

export function registerToolVersionTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "list_tool_versions",
    permission: "agents:read",
    description:
      "Lists a tool's history, newest first: number, how it was made (via: create, update, restore, import, cli, backfill), " +
      "who, the optional summary and when; never the code. The tool's owner also gets the code's size (codeChars) and which " +
      `fields changed from the version before (changed), and reads a whole version with get_tool_version. Every change to description, paramsZod, code, timeoutMs, requires or probe is kept, up to the latest ${TOOL_VERSIONS_KEPT}.`,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        toolId: { type: "string" },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: MAX_TOOL_VERSIONS_PAGE,
          description: `Default ${DEFAULT_TOOL_VERSIONS_PAGE}.`,
        },
      },
      required: ["toolId"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const args = listArgs.parse(rawArgs);
      const tool = await requireToolAccess(ctx, args.toolId, "read");
      const versions = await listToolVersions(ctx.db, tool.id, args.limit);
      // Size and changed fields say something about code the caller can't read: owner only.
      const shown = canReadCode(ctx, tool) ? versions : versions.map(({ codeChars: _c, changed: _f, ...meta }) => meta);
      return textResult({ toolId: tool.id, versions: shown });
    },
  });

  mcp.registerTool({
    name: "get_tool_version",
    permission: "agents:read",
    description:
      "Reads one version of a tool. Its owner gets the whole snapshot: description, paramsZod, code, timeoutMs, requires and " +
      "probe. Anyone else who can see the tool gets it without code and paramsZod, as list_tools shows the live tool.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { toolId: { type: "string" }, versionNumber: { type: "integer", minimum: 1 } },
      required: ["toolId", "versionNumber"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const args = getArgs.parse(rawArgs);
      const tool = await requireToolAccess(ctx, args.toolId, "read");
      const {
        id: _id,
        code,
        paramsZod,
        ...version
      } = await mapped(() => readToolVersion(ctx.db, tool.id, args.versionNumber));
      return textResult(canReadCode(ctx, tool) ? { ...version, paramsZod, code } : version);
    },
  });

  mcp.registerTool({
    name: "restore_tool_version",
    permission: "tools:write",
    description:
      "Restores an earlier version of a tool you may change (as update_tool: your own, or a public one for an admin). Its " +
      "description, paramsZod, code, timeoutMs, requires and probe become the live tool AND a NEW version (summary defaults to " +
      '"Restored v<N>"); nothing is deleted. Optional baseNumber (the latest version you saw) refuses with tool_version_conflict ' +
      "if the tool changed since; without it, nothing is checked. Refused with tool_version_is_latest when the live tool already has that form. Unlike update_tool, " +
      "a restore is not refused while the tool is attached to (or hooked on) agents of other owners, and it changes no one's " +
      "grants: every agent the tool is attached to runs the restored version on its next run, with the secrets and hosts its owner " +
      "already granted. As with update_tool, health goes back to unknown, and a restored `requires` wider than what an agent owner accepted needs " +
      "another attach_tool (or expose_tool) with acceptRequirements before the extra is granted. Runs already started keep the version they loaded.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        toolId: { type: "string" },
        versionNumber: { type: "integer", minimum: 1 },
        baseNumber: { type: "integer", minimum: 1 },
        summary: { type: "string", maxLength: SUMMARY_MAX_CHARS },
      },
      required: ["toolId", "versionNumber"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const args = restoreArgs.parse(rawArgs);
      // Checked up front so a caller who may not change the tool reads no snapshot; again inside the transaction.
      const live = assertChangeableTool(await ctx.db.tool.findUnique({ where: { id: args.toolId } }), args.toolId, ctx);
      const target = await mapped(() => readToolVersion(ctx.db, live.id, args.versionNumber));
      if (changedToolFields(live, target).length === 0) {
        throw new McpError(409, "tool_version_is_latest: the live tool already has that version's form.");
      }
      // Stored forms passed these checks when written; parse again so a restore never writes what update_tool would refuse.
      const requires = target.requires === null ? null : ToolRequirementsSchema.safeParse(target.requires);
      const probe = target.probe === null ? null : ToolProbeSchema.safeParse(target.probe);
      if ((requires && !requires.success) || (probe && !probe.success)) {
        throw new McpError(409, "tool_version_invalid: that version's requires or probe no longer validates.");
      }
      const prepared = await prepareToolUpdate({
        description: target.description,
        paramsZod: target.paramsZod,
        code: target.code,
        timeoutMs: target.timeoutMs,
        requires: requires ? normalizeRequirements(requires.data) : null,
        probe: probe ? probe.data : null,
      });
      if (!prepared.ok) {
        return textResult({ ok: false, errorKind: prepared.errorKind, errorMessage: prepared.errorMessage });
      }
      const tool = await mapped(() =>
        updateToolGuarded(ctx.db, live.id, prepared.data, (row) => assertChangeableTool(row, args.toolId, ctx), {
          version: {
            via: "restore",
            createdById: ctx.principal.id,
            summary: args.summary ?? `Restored v${args.versionNumber}`,
          },
          otherOwners: "keep",
          ...(args.baseNumber !== undefined ? { baseNumber: args.baseNumber } : {}),
        }),
      );
      const warnings = await zod3ToolWarnings(toolSubject(tool.name), tool.paramsZod);
      return textResult({
        toolId: tool.id,
        restored: args.versionNumber,
        version: tool.version,
        ...(warnings.length ? { warnings } : {}),
      });
    },
  });
}
