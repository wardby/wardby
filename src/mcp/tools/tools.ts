/**
 * Tool authoring — raw path only (Amendment A: the guided Elicitation/Tasks
 * flow is deferred; this ships create_tool + dry_run_tool as the
 * test-before-commit loop instead). A compile/validation failure is a
 * NORMAL tool result carrying `{ok:false, errorKind, errorMessage}` — not
 * an isError — since the call itself succeeded (compilation was attempted
 * and correctly reported a problem the caller can fix and retry), matching
 * runInSandbox's own SandboxResult convention. Ownership/scope failures
 * (attach/detach on an agent or tool you don't own) DO throw, same
 * convention as every other tool in this codebase.
 */
import { Prisma, type PrismaClient, type Tool } from "#prisma";
import { deriveJsonSchema, validateParams } from "../../sandbox/zod-params.js";
import {
  cachedZod4Compatibility,
  toolSubject,
  withZod3ToolWarnings,
  zod3SampleArgsWarning,
  zod3ToolWarnings,
  zod3WindowWarning,
} from "../../core/zod3-window.js";
import { runInSandbox } from "../../sandbox/run-in-sandbox.js";
import { effectiveToolTimeoutMs, toolTimeoutProblem } from "../../sandbox/tool-timeout.js";
import { loadToolMaxTimeoutMs } from "../../config/tool-timeout.js";
import { ToolCapabilitiesPatchSchema } from "../../sandbox/tool-capabilities.js";
import { buildSharedDatastoreAccessor } from "../../core/datastores.js";
import {
  NATIVE_TOOL_DESCRIPTION_MAX_CHARS,
  codingAgentAttachProblem,
  findSameNamedAttachedTool,
  findSameNamedMcpTool,
  reservedToolNameReason,
  sameNamedMcpToolMessage,
} from "../../core/tool-names.js";
import {
  ToolAttachedError,
  deleteToolGuarded,
  hasToolChanges,
  prepareToolUpdate,
  updateToolGuarded,
  type AttachedAgent,
} from "../../core/tool-admin.js";
import { recordToolVersion } from "../../core/tool-versions.js";
import type { WardbyMcpServer } from "../server.js";
import { McpError } from "../errors.js";
import { actsForOwner, grantedIds, type Acting } from "../../core/grants.js";
import { assertStrictlyOwnedTool, canReadFor, readableToolsWhere, requireToolAccess } from "../auth/ownership.js";
import {
  OWNER_ID_PROP,
  actsForOf,
  agentAccessResolver,
  assertAgentAccess,
  ownsAgent,
  requireAgentAccess,
  resolveCreateOwner,
} from "../auth/access.js";
import { atLeast, isPublicWritable, publicToolIds } from "../../core/grants.js";
import type { McpRequestContext } from "../context.js";
import { isOwnerAll } from "../auth/resource-server.js";
import { textResult } from "./text-result.js";
import { brokerCompatibilityWarnings } from "./secret-broker-compat.js";
import { check } from "../../authz/index.js";
import { liveAgentWhere } from "../../core/live-agent.js";
import { attachSecret, findSecretForOwner } from "../../core/secrets.js";
import { healthView } from "../../core/mcp-server-health.js";
import {
  type ToolProbe,
  ToolProbeSchema,
  ToolRequirementsSchema,
  issueMessages,
  normalizeRequirements,
  readRequirements,
  validateProbeArgs,
} from "../../core/tool-requirements.js";

/**
 * Names the agents the caller can read (its own and ones granted to it)
 * and only counts the rest, so a refusal never reveals another principal's
 * agent names or ids.
 */
async function describeAgents(agents: AttachedAgent[], ctx: McpRequestContext): Promise<string> {
  const accessOf = await agentAccessResolver(ctx);
  const readable = agents.filter((agent) => atLeast("agent", accessOf(agent), "read"));
  const hidden = agents.length - readable.length;
  const parts = readable.map((agent) => `"${agent.name}" (${agent.id})`);
  if (hidden > 0) parts.push(`${hidden} agent(s) owned by other principals`);
  return parts.join(", ");
}

/**
 * A tool row as a caller who doesn't own it may see it: name and
 * description, never code or paramsZod (A7). `public` tells an owner-less
 * tool apart from the caller's own same-named one (names are unique per
 * owner, not globally). Shared by list_tools and get_agent.
 */
export function projectTool(
  tool: ToolWithGrants,
  principal: Acting,
  ownerAll = false,
  /** Tools with an everyone grant (publicToolIds): public, and still owned. */
  publicIds: ReadonlySet<string> = new Set(),
) {
  const { connectionGrants, healthCheckedAt, healthError, ...row } = tool;
  // A fixed code from a static check (src/core/tool-health.ts): reveals nothing of the code or schema.
  const health = healthView({ healthCheckedAt, healthError });
  const isPublic = row.ownerId === null || publicIds.has(row.id);
  if (ownerAll || actsForOwner(principal, row.ownerId)) return { ...row, public: isPublic, health };
  // timeoutMs is not code: anyone who sees the tool sees how long its calls may take.
  // What the tool declares it needs and how it is tested are not code either: attaching it means accepting them.
  const declared = {
    ...(row.requires != null ? { requires: row.requires } : {}),
    ...(row.probe != null ? { probe: row.probe } : {}),
  };
  const shown = {
    id: row.id,
    name: row.name,
    description: row.description,
    timeoutMs: row.timeoutMs,
    ...declared,
    health,
  };
  if (!isPublic) return { ...shown, public: false, ownerIsCaller: false };
  // A public tool shows the server connections an admin granted it (#529): what
  // attaching or hooking it can reach is the agent owner's to know.
  const connections = (connectionGrants ?? []).map((grant) => ({
    connection: grant.connection,
    channels: grant.channels,
  }));
  return { ...shown, public: true, ...(connections.length ? { connections } : {}) };
}

/** The ids of the tools the caller holds at least read on through a Grant (ownership and public tools are separate). */
async function readableToolIds(ctx: McpRequestContext, db: Pick<PrismaClient, "resourceGrant"> = ctx.db) {
  return new Set(await grantedIds(db, "tool", actsForOf(ctx), "read"));
}

/** Whether the caller may see a tool: its own, public, granted, or anything for an owner-all caller. */
function canSeeTool(ctx: McpRequestContext, granted: Set<string>, tool: { id: string; ownerId: string | null }) {
  return canReadFor(ctx, tool.ownerId) || granted.has(tool.id);
}

/** A tool row, with its connection grants when the query included them. */
export type ToolWithGrants = Tool & { connectionGrants?: { connection: string; channels: string[] }[] };

/** The include that gives projectTool a public tool's connections. */
export const TOOL_GRANTS_INCLUDE = { connectionGrants: { select: { connection: true, channels: true } } } as const;

/** agents:admin with the admin role: may change and delete public tools over MCP (#529). */
export function isToolAdmin(ctx: McpRequestContext): boolean {
  return check(ctx, ["agents:admin"]) === null;
}

/**
 * The tool update_tool/delete_tool may change: the caller's own, or -- for an
 * admin -- a public one. Everyone else gets the strict owner rule.
 */
export function assertChangeableTool(tool: Tool | null, id: string, ctx: McpRequestContext): Tool {
  if (tool && tool.ownerId === null && isToolAdmin(ctx)) return tool;
  return assertStrictlyOwnedTool(tool, id, actsForOf(ctx), isOwnerAll(ctx));
}

export const SUMMARY_MAX_CHARS = 500;
const SUMMARY_DESCRIPTION = "Optional note on this change, kept with the version (list_tool_versions shows it).";

/** Refuses (400) a summary over SUMMARY_MAX_CHARS. */
export function assertSummary(summary: unknown): void {
  if (summary === undefined) return;
  if (typeof summary !== "string" || summary.length > SUMMARY_MAX_CHARS) {
    throw new McpError(400, `summary must be a string of at most ${SUMMARY_MAX_CHARS} characters.`);
  }
}

const TIMEOUT_MS_DESCRIPTION =
  "The tool's time limit per call, in milliseconds (at least 1000). Omitted: the default of 10000. Capped by the server's WARDBY_TOOL_MAX_TIMEOUT_MS (default 300000); a larger value is refused. Each fetch times out just before it, and sleep() is capped at it.";

/** Refuses (400) a timeoutMs this server can't store, naming its ceiling. */
function assertToolTimeout(timeoutMs: unknown): void {
  const problem = toolTimeoutProblem(timeoutMs, loadToolMaxTimeoutMs());
  if (problem) throw new McpError(400, problem);
}

/**
 * Non-blocking: which of the secrets just granted to this attachment are
 * brokered on the agent, and does the tool still read them with
 * secrets.get()? Reveals only that fact about a tool the caller may not own
 * (attach_tool already lets the agent's owner grant capabilities to such code).
 */
async function brokeredSecretWarnings(
  db: PrismaClient,
  agentId: string,
  tool: { name: string; code: string } | undefined,
  allowedSecrets: readonly string[] | undefined,
): Promise<string[]> {
  if (!tool || !allowedSecrets?.length) return [];
  const bindings = await db.agentSecret.findMany({
    where: { agentId, boundName: { in: [...allowedSecrets] } },
    include: { secret: { select: { broker: true } } },
  });
  const brokered = new Set(bindings.filter((b) => b.secret.broker != null).map((b) => b.boundName));
  return brokerCompatibilityWarnings([{ ...tool, allowedSecrets }], brokered);
}

export { CODEX_NATIVE_TOOLS_MESSAGE } from "../../core/tool-names.js";

/** The update_agent warning when an agent becomes Codex with native tools attached (#622). */
export function codexNativeToolsWarning(names: readonly string[]): string {
  return `These native tools won't be available to Codex runs: ${names.join(", ")}.`;
}

/**
 * The update_agent warning when an agent becomes Claude Code with attached tools its runs can't be
 * offered (a name Claude Code can't take, or a description over the coding proxy's limit): each run
 * leaves them out.
 */
export function claudeCodeUnofferedToolsWarning(names: readonly string[]): string {
  return `These native tools won't be available to Claude Code runs (a name with characters other than letters, digits, "_" and "-" or over 64 characters, or a description over ${NATIVE_TOOL_DESCRIPTION_MAX_CHARS} characters): ${names.map((name) => name.slice(0, 80)).join(", ")}.`;
}

/** The names of the native tools attached to `agentId`, sorted: a Codex run never gets them. */
export async function codexUnavailableNativeTools(
  db: Pick<PrismaClient, "agentTool">,
  agentId: string,
): Promise<string[]> {
  const rows = await db.agentTool.findMany({ where: { agentId }, select: { tool: { select: { name: true } } } });
  return [...new Set(rows.map((row) => row.tool.name))].sort();
}

const REQUIRES_DESCRIPTION =
  'What the tool needs to run, as { secrets?: names (max 20), hosts?: bare hostnames, never "*" (max 20), datastorePrefixes?: private datastore key prefixes (max 20) }. A request only: the agent owner gets it granted by attach_tool with acceptRequirements: true. null clears it.';
const PROBE_DESCRIPTION =
  'How to test the tool: { args } for one read-only call of its own code (they must satisfy paramsZod). The tool is healthy only while that call ends without an error, without an object result that has an "error" key and without ok: false. null clears it.';

/** Validates the optional requires / probe of create_tool and update_tool; 400 on a problem. null passes through (clear). */
async function parseDeclaration(args: { requires?: unknown; probe?: unknown }, paramsZod: string | undefined) {
  let requires: ReturnType<typeof normalizeRequirements> | null | undefined;
  if (args.requires === null) requires = null;
  else if (args.requires !== undefined) {
    const parsed = ToolRequirementsSchema.safeParse(args.requires);
    if (!parsed.success) throw new McpError(400, `Invalid requires: ${issueMessages(parsed.error)}`);
    requires = normalizeRequirements(parsed.data);
  }
  let probe: ToolProbe | null | undefined;
  if (args.probe === null) probe = null;
  else if (args.probe !== undefined) {
    const parsed = ToolProbeSchema.safeParse(args.probe);
    if (!parsed.success) throw new McpError(400, `Invalid probe: ${issueMessages(parsed.error)}`);
    probe = parsed.data;
  }
  if (probe && paramsZod !== undefined) {
    const valid = await validateProbeArgs(paramsZod, probe.args);
    if (!valid.ok)
      throw new McpError(400, `tool_probe_args_invalid: probe args do not satisfy paramsZod: ${valid.message}`);
  }
  return { requires, probe };
}

/** Refuses a name one of the runner's built-ins would shadow (see core/tool-names.ts). */
function assertToolNameAllowed(name: string): void {
  const reason = reservedToolNameReason(name);
  if (reason) throw new McpError(400, reason);
}

export function registerToolAuthoringTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "create_tool",
    permission: "tools:write",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        description: { type: "string" },
        paramsZod: { type: "string" },
        code: { type: "string" },
        timeoutMs: { type: "integer", description: TIMEOUT_MS_DESCRIPTION },
        requires: { type: ["object", "null"], description: REQUIRES_DESCRIPTION },
        probe: { type: ["object", "null"], description: PROBE_DESCRIPTION },
        ownerId: OWNER_ID_PROP,
      },
      required: ["name", "description", "paramsZod", "code"],
    },
    handler: async (
      args: {
        name: string;
        description: string;
        paramsZod: string;
        code: string;
        timeoutMs?: number;
        requires?: unknown;
        probe?: unknown;
        ownerId?: string;
      },
      ctx,
    ) => {
      assertToolNameAllowed(args.name);
      const ownerId = await resolveCreateOwner(ctx, args.ownerId);
      if (args.timeoutMs !== undefined) assertToolTimeout(args.timeoutMs);
      const declared = await parseDeclaration(args, args.paramsZod);
      const schemaResult = await deriveJsonSchema(args.paramsZod);
      if (!schemaResult.ok) {
        return textResult({ ok: false, errorKind: schemaResult.errorKind, errorMessage: schemaResult.errorMessage });
      }
      try {
        const tool = await ctx.db.$transaction(async (tx) => {
          const created = await tx.tool.create({
            data: {
              name: args.name,
              description: args.description,
              paramsZod: args.paramsZod,
              code: args.code,
              jsonSchema: schemaResult.value as object,
              ownerId,
              ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
              ...(declared.requires ? { requires: declared.requires } : {}),
              ...(declared.probe ? { probe: declared.probe } : {}),
            },
          });
          await recordToolVersion(tx, { toolId: created.id, via: "create", createdById: ctx.principal.id });
          return { ...created, version: 1 };
        });
        const warnings = await zod3ToolWarnings(toolSubject(tool.name), args.paramsZod);
        return textResult(warnings.length ? { ...tool, warnings } : tool);
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new McpError(409, `A tool named "${args.name}" already exists for your principal.`);
        }
        throw err;
      }
    },
  });

  mcp.registerTool({
    name: "update_tool",
    permission: "tools:write",
    description:
      "Replaces a tool's description, paramsZod, code, timeoutMs (null: back to the default limit), requires and/or probe (null clears each; see create_tool) in place (its name can't change: agents' prompts call it by name). Your own tools (yours or your team's, public or not); an owner-less system tool only for an admin (agents:admin with the admin role). A private tool is refused while it is attached to (or hooked on) any agent you don't own, including owner-less ones and agents shared with you, since the change would reach another owner's agent; detach it there first or create a new tool. A public tool (one with an everyone grant) is updated anyway, and every attachment and run hook on another owner's agent loses that owner's capability grants (secrets, hosts) until they grant them again; the result's consentCleared counts them. Runs already started keep the version they loaded for their whole lifetime; the next run picks up the new one. Every change is kept as a numbered version (the result's `version`; list_tool_versions, restore_tool_version); an optional summary describes it.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        toolId: { type: "string" },
        description: { type: "string" },
        paramsZod: { type: "string" },
        code: { type: "string" },
        timeoutMs: {
          type: ["integer", "null"],
          description: `${TIMEOUT_MS_DESCRIPTION} Pass null to go back to the default.`,
        },
        requires: { type: ["object", "null"], description: REQUIRES_DESCRIPTION },
        probe: { type: ["object", "null"], description: PROBE_DESCRIPTION },
        summary: { type: "string", maxLength: SUMMARY_MAX_CHARS, description: SUMMARY_DESCRIPTION },
      },
      required: ["toolId"],
    },
    handler: async (
      args: {
        toolId: string;
        description?: string;
        paramsZod?: string;
        code?: string;
        timeoutMs?: number | null;
        requires?: unknown;
        probe?: unknown;
        summary?: string;
      },
      ctx,
    ) => {
      assertSummary(args.summary);
      const declared = await parseDeclaration(args, undefined);
      const changes = {
        ...declared,
        description: args.description,
        paramsZod: args.paramsZod,
        code: args.code,
        timeoutMs: args.timeoutMs,
      };
      if (!hasToolChanges(changes)) {
        throw new McpError(
          400,
          "update_tool needs at least one of description, paramsZod, code, timeoutMs, requires or probe.",
        );
      }
      if (args.timeoutMs !== undefined && args.timeoutMs !== null) assertToolTimeout(args.timeoutMs);
      // Checked once up front so a non-owner never gets as far as a sandbox
      // compile, and again (with the attachments) inside the transaction.
      const existing = assertChangeableTool(
        await ctx.db.tool.findUnique({ where: { id: args.toolId } }),
        args.toolId,
        ctx,
      );
      // The probe must keep satisfying the schema it will run against: the new probe against the
      // new or stored paramsZod, or the stored probe when only paramsZod changes.
      const probeToCheck =
        declared.probe ?? (declared.probe === undefined ? ToolProbeSchema.safeParse(existing.probe).data : undefined);
      if (probeToCheck && (declared.probe || args.paramsZod !== undefined)) {
        const valid = await validateProbeArgs(args.paramsZod ?? existing.paramsZod, probeToCheck.args);
        if (!valid.ok) {
          throw new McpError(400, `tool_probe_args_invalid: probe args do not satisfy paramsZod: ${valid.message}`);
        }
      }
      const prepared = await prepareToolUpdate(changes);
      if (!prepared.ok) {
        return textResult({ ok: false, errorKind: prepared.errorKind, errorMessage: prepared.errorMessage });
      }
      // Any attachment to an agent the caller doesn't own (an owner-less one
      // included) blocks every field; see core/tool-admin.ts for why, and
      // for the Serializable transaction that keeps a concurrent attach from
      // landing between the check and the write.
      try {
        const tool = await updateToolGuarded(
          ctx.db,
          args.toolId,
          prepared.data,
          (row) => assertChangeableTool(row, args.toolId, ctx),
          { version: { via: "update", createdById: ctx.principal.id, summary: args.summary ?? null } },
        );
        const warnings =
          args.paramsZod === undefined ? [] : await zod3ToolWarnings(toolSubject(tool.name), args.paramsZod);
        return textResult(warnings.length ? { ...tool, warnings } : tool);
      } catch (err) {
        if (err instanceof ToolAttachedError) {
          throw new McpError(
            409,
            `Tool "${args.toolId}" is attached to agents you don't own: ${await describeAgents(err.agents, ctx)}. Detach it from those agents first (or ask their owners to), or create a new tool instead.`,
          );
        }
        throw err;
      }
    },
  });

  mcp.registerTool({
    name: "delete_tool",
    permission: "tools:write",
    description:
      "Deletes a tool you own, yours or your team's (an admin may delete an owner-less system tool). Refused while it is attached to any agent; pass detach: true to detach it from your own agents first. It is never detached from an agent you don't own -- use detach_tool where you hold write on the agent, or ask its owner. Past runs are unaffected, and a run already under way keeps the version it loaded.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { toolId: { type: "string" }, detach: { type: "boolean" } },
      required: ["toolId"],
    },
    handler: async (args: { toolId: string; detach?: boolean }, ctx) => {
      try {
        const detachedFrom = await deleteToolGuarded(ctx.db, args.toolId, {
          detach: args.detach === true,
          authorize: (row) => assertChangeableTool(row, args.toolId, ctx),
        });
        return textResult({ deleted: args.toolId, detachedFrom });
      } catch (err) {
        if (!(err instanceof ToolAttachedError)) throw err;
        const agents = await describeAgents(err.agents, ctx);
        switch (err.reason) {
          // Public agents are included: pulling a tool from a shared agent
          // should be an explicit detach_tool.
          case "other_owners":
            throw new McpError(
              409,
              `Tool "${args.toolId}" is still attached to ${agents}. Only your own agents can be detached here; use detach_tool where you hold write on the agent, or ask the other owners to.`,
            );
          case "needs_detach":
            throw new McpError(
              409,
              `Tool "${args.toolId}" is still attached to ${agents}. Pass detach: true to detach it from these agents and delete it.`,
            );
          case "race":
            throw new McpError(409, `Tool "${args.toolId}" is still attached to an agent; nothing was deleted.`);
        }
      }
    },
  });

  mcp.registerTool({
    name: "dry_run_tool",
    permission: "tools:write",
    description:
      "Test-runs tool code against sample args without persisting it, with the same time limit a run would give it (timeoutMs, as on create_tool). Fetch is denied by default, same as a freshly attached tool — pass allowedHosts to test code that calls fetch(). For this release a paramsZod is still compiled with Zod 3; a `warnings` list in the result means the next release, which compiles it with Zod 4 only, will reject it or treat the sample args differently.",
    inputSchema: {
      type: "object",
      properties: {
        paramsZod: { type: "string" },
        code: { type: "string" },
        sampleArgs: { type: "object" },
        allowedHosts: { type: "array", items: { type: "string" } },
        timeoutMs: { type: "integer", description: TIMEOUT_MS_DESCRIPTION },
      },
      required: ["paramsZod", "code", "sampleArgs"],
    },
    handler: async (
      args: { paramsZod: string; code: string; sampleArgs: unknown; allowedHosts?: string[]; timeoutMs?: number },
      ctx,
    ) => {
      if (args.timeoutMs !== undefined) assertToolTimeout(args.timeoutMs);
      const hosts = ToolCapabilitiesPatchSchema.pick({ allowedHosts: true }).safeParse({
        allowedHosts: args.allowedHosts,
      });
      if (!hosts.success) {
        throw new McpError(400, `Invalid allowedHosts: ${hosts.error.issues.map((i) => i.message).join("; ")}`);
      }

      const schemaResult = await deriveJsonSchema(args.paramsZod);
      if (!schemaResult.ok) {
        return textResult({ ok: false, errorKind: schemaResult.errorKind, errorMessage: schemaResult.errorMessage });
      }
      const jsonSchema = schemaResult.value;

      const validated = await validateParams(args.paramsZod, args.sampleArgs);
      // Zod 3 compatibility window: would the next release (Zod 4 only) compile
      // this schema, and treat the sample arguments the same way?
      const subject = "This paramsZod";
      const compatibility = await cachedZod4Compatibility(args.paramsZod);
      const compatWarning =
        compatibility.compatible === true
          ? zod3SampleArgsWarning(subject, validated, await validateParams(args.paramsZod, args.sampleArgs, ["v4"]))
          : zod3WindowWarning(subject, compatibility);
      const warnings = compatWarning ? { warnings: [compatWarning] } : {};
      if (!validated.ok) {
        return textResult({
          jsonSchema,
          result: { ok: false, errorKind: validated.errorKind, errorMessage: validated.errorMessage },
          ...warnings,
        });
      }

      // No real agent exists for a dry run — the caller's own principal
      // scopes the sandbox's datastore access, keeping dry-run reads/writes
      // isolated per-caller rather than colliding across authors. Fetch is
      // deny-by-default here too — same posture as a freshly attached tool
      // (OWASP LLM08) — rather than the unconditional wildcard this used to
      // pass; a caller testing fetch-dependent code must declare the hosts
      // it needs, same as at attach_tool time. sharedDatastore is likewise
      // unscoped here: there's no tool attachment to carry
      // allowedSharedDatastorePrefixes for a dry run, so it resolves exactly
      // like a real agent with no shared-datastore attachments at all
      // (empty reads, throwing writes) — never a capability-scoping bypass.
      const sandboxResult = await runInSandbox({
        code: args.code,
        params: validated.value,
        agentId: ctx.principal.id,
        datastore: ctx.providers.datastore,
        sharedDatastore: buildSharedDatastoreAccessor(ctx.principal.id, ctx.providers.datastore, ctx.db),
        toolName: "dry_run_tool",
        allowedFetchHosts: hosts.data.allowedHosts ?? [],
        timeoutMs: effectiveToolTimeoutMs(args.timeoutMs, loadToolMaxTimeoutMs()),
      });
      return textResult({ jsonSchema, result: sandboxResult, ...warnings });
    },
  });

  mcp.registerTool({
    name: "attach_tool",
    permission: "tools:write",
    description:
      "Attaches a tool to an agent (needs write on the agent). The four capability fields (allowedSecrets, allowedDatastorePrefixes, allowedHosts, allowedSharedDatastorePrefixes) are the agent owner's to grant: anyone else passing one gets 403, and their attachment runs with none until the owner re-runs attach_tool with the capabilities. When the owner grants an attachment it had not granted before (someone else attached it, or the agent changed owner), every capability not passed is reset to empty, so state each one you want. Granting capabilities to a tool someone else owns vouches for code you can't read (only its owner sees it); the tool's owner can't change it while it's attached to your agent, and detaching drops your grant. Granting a brokered secret lets the tool send it only via fetch(url, { secrets: [name] }), never read it; the result includes warnings when the tool calls secrets.get() on one. A coding agent can take native tools only when it runs Claude Code: its runs call the tool as mcp__wardby_mcp__<tool name>, through the same gateway and per-run call limit as its MCP tools (Codex agents are refused for now). acceptRequirements: true (the agent's owner only) grants exactly what the tool declares in `requires` (secrets, hosts, private datastore prefixes) and binds those secrets to the agent, so no other argument is needed; it is refused (409, naming each) while a declared secret is neither the owner's own nor org-wide, and nothing is attached then. The result's `granted` lists what was granted. The grant follows the declaration: only what the tool still declares and the owner accepted is honoured, so a widened declaration needs another attach_tool with acceptRequirements, while a rotated secret or an update that keeps `requires` needs no action. Explicit capability fields keep working beside it.",
    inputSchema: {
      type: "object",
      properties: {
        agentId: { type: "string" },
        toolId: { type: "string" },
        acceptRequirements: {
          type: "boolean",
          description: "Grant the tool's declared `requires` (agent owner only).",
        },
        allowedSecrets: { type: "array", items: { type: "string" } },
        allowedDatastorePrefixes: { type: "array", items: { type: "string" } },
        allowedHosts: { type: "array", items: { type: "string" } },
        // { [boundName]: allowedKeyPrefixes[] } — per shared-datastore
        // attachment, the same default-deny grant as allowedDatastorePrefixes
        // is for the agent's private store. A boundName absent from this map
        // denies that shared store entirely.
        allowedSharedDatastorePrefixes: {
          type: "object",
          additionalProperties: { type: "array", items: { type: "string" } },
        },
      },
      required: ["agentId", "toolId"],
    },
    handler: async (
      args: {
        agentId: string;
        toolId: string;
        acceptRequirements?: boolean;
        allowedSecrets?: string[];
        allowedDatastorePrefixes?: string[];
        allowedHosts?: string[];
        allowedSharedDatastorePrefixes?: Record<string, string[]>;
      },
      ctx,
    ) => {
      const patch = ToolCapabilitiesPatchSchema.safeParse({
        allowedSecrets: args.allowedSecrets,
        allowedDatastorePrefixes: args.allowedDatastorePrefixes,
        allowedHosts: args.allowedHosts,
        allowedSharedDatastorePrefixes: args.allowedSharedDatastorePrefixes,
      });
      if (!patch.success) {
        throw new McpError(400, `Invalid tool capabilities: ${patch.error.issues.map((i) => i.message).join("; ")}`);
      }
      const accept = args.acceptRequirements === true;
      const capabilitiesPassed = Object.values(patch.data).some((value) => value !== undefined) || accept;
      let attachedTool: { name: string; code: string } | undefined;
      let granted: ReturnType<typeof readRequirements> | undefined;
      await ctx.db.$transaction(
        async (tx) => {
          const { agent } = await assertAgentAccess(
            ctx,
            await tx.agent.findUnique({ where: liveAgentWhere({ id: args.agentId }) }),
            args.agentId,
            "write",
            tx,
          );
          // Capabilities carry the owner's consent (resource-sharing grants
          // spec §3.4.2). Strict ownership: neither a write-grantee nor the
          // stdio operator may hand the owner's secrets, datastores or
          // network to code on the agent.
          const isOwner = ownsAgent(ctx, agent);
          if (capabilitiesPassed && !isOwner) {
            throw new McpError(
              403,
              "Only the agent's owner can grant capabilities to an attachment; ask them to re-run attach_tool with the capabilities.",
            );
          }
          if (capabilitiesPassed && (await isPublicWritable(tx, agent.id))) {
            throw new McpError(
              409,
              `Agent "${agent.id}" is writable by everyone, so tool capabilities cannot be granted on it; revoke or lower the everyone grant first.`,
            );
          }
          const existing = await tx.agentTool.findUnique({
            where: { agentId_toolId: { agentId: args.agentId, toolId: args.toolId } },
          });
          // Creating an attachment needs a tool the caller may attach (Phase
          // 1: its own or an owner-less one). Re-attaching an existing one
          // only changes its capabilities: that is how the agent's owner
          // grants them to a write-grantee's tool, or re-grants them after a
          // make_owner transfer, so the tool check does not apply.
          const tool = existing
            ? await tx.tool.findUniqueOrThrow({ where: { id: args.toolId } })
            : await requireToolAccess(ctx, args.toolId, "use", tx);
          // The runtime dispatches by name, and names are only unique per
          // owner: a second same-named tool on one agent would be a
          // duplicate tool name to the model and silently shadow one of them.
          attachedTool = { name: tool.name, code: tool.code };
          // A coding agent's native tools run through its MCP token (#622): Claude Code only, and only
          // a tool its runs can be offered (name and description). Shared with every attach path.
          const codingProblem = await codingAgentAttachProblem(tx, args.agentId, tool);
          if (codingProblem) throw new McpError(400, codingProblem);
          const clash = await findSameNamedAttachedTool(tx, args.agentId, tool);
          if (clash) {
            // The clashing tool may be another principal's private one (a
            // write-grantee's, or one left from before a transfer): name its
            // id only when the caller could read it anyway.
            const which = canSeeTool(ctx, await readableToolIds(ctx, tx), clash)
              ? ` (${clash.id})`
              : " (a tool owned by another principal)";
            throw new McpError(
              409,
              `Agent "${args.agentId}" already has a different tool named "${tool.name}" attached${which}; detach it first.`,
            );
          }
          // Nor a name one of the agent's MCP servers already gives the model.
          const mcpClash = await findSameNamedMcpTool(tx, args.agentId, tool.name);
          if (mcpClash) throw new McpError(409, sameNamedMcpToolMessage(args.agentId, tool.name, mcpClash.serverName));
          // Re-granting an attachment this owner never vouched for: what is
          // not restated is reset, never silently adopted.
          const keepUnstated = existing?.capabilitiesGrantedById === agent.ownerId;
          const field = <K extends keyof typeof patch.data>(key: K, empty: NonNullable<(typeof patch.data)[K]>) =>
            patch.data[key] !== undefined ? { [key]: patch.data[key] } : keepUnstated ? {} : { [key]: empty };
          // The declared set, accepted whole: secrets are resolved (own, else org-wide) and bound before
          // any write, so a missing one leaves nothing half-attached.
          let accepted: { acceptedRequirements: object; requirementsAcceptedById: string | null } | undefined;
          if (accept) {
            if (tool.requires == null)
              throw new McpError(400, `Tool "${tool.name}" declares no requirements to accept.`);
            if (agent.ownerId === null) {
              throw new McpError(
                409,
                `Agent "${agent.id}" has no owner, so there is nobody to accept the requirements.`,
              );
            }
            granted = readRequirements(tool.requires);
            const resolved = await Promise.all(
              granted.secrets.map(async (name) => ({
                name,
                secret: await findSecretForOwner(tx, agent.ownerId!, name),
              })),
            );
            const missing = resolved.filter((r) => !r.secret).map((r) => r.name);
            if (missing.length > 0) {
              throw new McpError(
                409,
                `Missing secret(s): ${missing.join(", ")}; create it or ask a wardby owner to make it org-wide.`,
              );
            }
            const bound = new Set(
              (await tx.agentSecret.findMany({ where: { agentId: agent.id, boundName: { in: granted.secrets } } })).map(
                (b) => b.boundName,
              ),
            );
            for (const { name } of resolved) {
              if (!bound.has(name)) await attachSecret(agent.id, name, agent.ownerId, tx, name);
            }
            accepted = { acceptedRequirements: granted, requirementsAcceptedById: agent.ownerId };
          }
          const ownerGrant = isOwner
            ? {
                ...accepted,
                ...field("allowedSecrets", []),
                ...field("allowedDatastorePrefixes", []),
                ...field("allowedHosts", []),
                ...field("allowedSharedDatastorePrefixes", {}),
                capabilitiesGrantedById: agent.ownerId,
              }
            : {};
          await tx.agentTool.upsert({
            where: { agentId_toolId: { agentId: args.agentId, toolId: args.toolId } },
            create: {
              agentId: args.agentId,
              toolId: args.toolId,
              allowedSecrets: (isOwner && patch.data.allowedSecrets) || [],
              allowedDatastorePrefixes: (isOwner && patch.data.allowedDatastorePrefixes) || [],
              allowedHosts: (isOwner && patch.data.allowedHosts) || [],
              allowedSharedDatastorePrefixes: (isOwner && patch.data.allowedSharedDatastorePrefixes) || {},
              attachedById: ctx.principal.id,
              capabilitiesGrantedById: isOwner ? agent.ownerId : null,
              ...accepted,
            },
            // A non-owner's re-attach leaves an existing attachment's
            // capabilities and consent stamp untouched.
            update: ownerGrant,
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
      const warnings = await brokeredSecretWarnings(ctx.db, args.agentId, attachedTool, patch.data.allowedSecrets);
      return textResult({ attached: true, ...(granted ? { granted } : {}), ...(warnings.length ? { warnings } : {}) });
    },
  });

  mcp.registerTool({
    name: "detach_tool",
    permission: "tools:write",
    inputSchema: {
      type: "object",
      properties: { agentId: { type: "string" }, toolId: { type: "string" } },
      required: ["agentId", "toolId"],
    },
    handler: async (args: { agentId: string; toolId: string }, ctx) => {
      // Write on the agent is enough, whoever owns the tool: an agent's
      // owner (or write-grantee) can always pull a tool off it.
      await requireAgentAccess(ctx, args.agentId, "write");
      await ctx.db.agentTool.deleteMany({ where: { agentId: args.agentId, toolId: args.toolId } });
      return textResult({ detached: true });
    },
  });

  mcp.registerTool({
    name: "list_tools",
    permission: "tools:write",
    inputSchema: { type: "object", properties: { agentId: { type: "string" } } },
    handler: async (args: { agentId?: string }, ctx) => {
      // Zod 3 window: the caller's own tools carry their warnings (cached per paramsZod text).
      const publicIds = await publicToolIds(ctx.db);
      const project = (tool: ToolWithGrants) =>
        withZod3ToolWarnings(projectTool(tool, actsForOf(ctx), isOwnerAll(ctx), publicIds));
      if (args.agentId) {
        const { access } = await requireAgentAccess(ctx, args.agentId, "read");
        const rows = await ctx.db.agentTool.findMany({
          where: { agentId: args.agentId },
          include: { tool: { include: TOOL_GRANTS_INCLUDE } },
        });
        // The agent's owner sees every tool on it (projected: code only for
        // the tool's own owner); anyone else only tools they could see anyway.
        const readable = await readableToolIds(ctx);
        return textResult(
          await Promise.all(
            rows
              .map((r) => r.tool)
              .filter((tool) => access === "owner" || canSeeTool(ctx, readable, tool))
              .map(project),
          ),
        );
      }
      const tools = await ctx.db.tool.findMany({
        where: await readableToolsWhere(ctx),
        include: TOOL_GRANTS_INCLUDE,
      });
      return textResult(await Promise.all(tools.map(project)));
    },
  });
}
