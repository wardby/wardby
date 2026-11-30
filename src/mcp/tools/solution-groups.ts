/** SolutionGroup CRUD and membership. A group is a label and a view: no behaviour hangs off it. */
import { z } from "zod";
import { Prisma } from "#prisma";
import { atLeast, accessFor } from "../../core/grants.js";
import { parseModelKey, SOLUTION_MEMBER_TYPES, type SolutionMemberType } from "../../core/solution-groups.js";
import { loadAdminModels } from "../../viewer/models.js";
import { actsForOf, agentAccessResolver, ownsResource, requireAgentAccess } from "../auth/access.js";
import {
  readableSolutionGroupsWhere,
  requireSolutionGroupAccess,
  requireToolAccess,
  toolAccess,
} from "../auth/ownership.js";
import { isOwnerAll } from "../auth/resource-server.js";
import type { McpRequestContext } from "../context.js";
import { McpError } from "../errors.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";
import { liveAgentWhere } from "../../core/live-agent.js";

const IdSchema = z.object({ id: z.string().min(1).max(128) }).strict();
const CreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(2000).optional(),
    ownerId: z.string().min(1).max(128).optional(),
  })
  .strict();
const UpdateSchema = z
  .object({
    id: z.string().min(1).max(128),
    name: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(2000).nullable().optional(),
    ownerId: z.string().min(1).max(128).optional(),
  })
  .strict();
const MemberSchema = z
  .object({
    groupId: z.string().min(1).max(128),
    type: z.enum(SOLUTION_MEMBER_TYPES),
    key: z.string().trim().min(1).max(512),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, label: string, raw: unknown): T {
  const result = schema.safeParse(raw);
  if (result.success) return result.data;
  const details = result.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
  throw new McpError(400, `Invalid ${label}: ${details}`);
}

const memberProps = {
  groupId: { type: "string" },
  type: { type: "string", enum: [...SOLUTION_MEMBER_TYPES] },
  key: {
    type: "string",
    description:
      "Row id for agent, tool, skill, mcp_server and service; provider:modelId for a model; the image reference for an image.",
  },
};

/** The caller may read this member (404 otherwise). Services, models and images are deployment-level. */
async function requireMemberReadable(ctx: McpRequestContext, type: SolutionMemberType, key: string): Promise<void> {
  const notFound = () => new McpError(404, `No ${type.replace("_", " ")} "${key}" found.`);
  switch (type) {
    case "agent":
      await requireAgentAccess(ctx, key, "read");
      return;
    case "tool":
      await requireToolAccess(ctx, key, "read");
      return;
    case "skill": {
      const skill = await ctx.db.skill.findUnique({ where: { id: key }, select: { ownerId: true } });
      if (!skill || !(isOwnerAll(ctx) || ownsResource(ctx, skill.ownerId))) throw notFound();
      return;
    }
    case "mcp_server": {
      const server = await ctx.db.mcpServer.findUnique({ where: { id: key }, select: { id: true, ownerId: true } });
      const access = server
        ? await accessFor(ctx.db, "mcp_server", server, actsForOf(ctx), { operator: isOwnerAll(ctx) })
        : "none";
      if (!atLeast("mcp_server", access, "read")) throw notFound();
      return;
    }
    case "service":
      if (!(await ctx.db.codingService.findUnique({ where: { id: key }, select: { id: true } }))) throw notFound();
      return;
    case "model": {
      const parsed = parseModelKey(key);
      if (!parsed)
        throw new McpError(400, 'A model key is "provider:modelId" (provider is lowercase letters, digits, - or _).');
      const { models } = await loadAdminModels(ctx.db);
      if (!models.some((m) => m.provider === parsed.provider && m.modelId === parsed.modelId)) throw notFound();
      return;
    }
    case "image":
      return; // images come from env config and run history: shape-checked by the schema only
  }
}

type Resolved = { type: SolutionMemberType; key: string; name: string };

/** Members as { type, key, name }, dropping dangling ones and ones the caller cannot read. */
async function resolveMembers(
  ctx: McpRequestContext,
  members: { memberType: string; memberKey: string }[],
): Promise<Resolved[]> {
  const keys = (type: SolutionMemberType) => members.filter((m) => m.memberType === type).map((m) => m.memberKey);
  const out: Resolved[] = [];
  const add = (type: SolutionMemberType, key: string, name: string) => out.push({ type, key, name });

  const agents = await ctx.db.agent.findMany({
    where: liveAgentWhere({ id: { in: keys("agent") } }),
    select: { id: true, name: true, ownerId: true },
  });
  const agentAccess = await agentAccessResolver(ctx);
  for (const a of agents) if (atLeast("agent", agentAccess(a), "read")) add("agent", a.id, a.name);

  const tools = await ctx.db.tool.findMany({
    where: { id: { in: keys("tool") } },
    select: { id: true, name: true, ownerId: true },
  });
  for (const t of tools) if (atLeast("tool", await toolAccess(ctx, t), "read")) add("tool", t.id, t.name);

  const skills = await ctx.db.skill.findMany({
    where: { id: { in: keys("skill") } },
    select: { id: true, name: true, ownerId: true },
  });
  for (const s of skills) if (isOwnerAll(ctx) || ownsResource(ctx, s.ownerId)) add("skill", s.id, s.name);

  const servers = await ctx.db.mcpServer.findMany({
    where: { id: { in: keys("mcp_server") } },
    select: { id: true, name: true, ownerId: true },
  });
  for (const s of servers) {
    const access = await accessFor(ctx.db, "mcp_server", s, actsForOf(ctx), { operator: isOwnerAll(ctx) });
    if (atLeast("mcp_server", access, "read")) add("mcp_server", s.id, s.name);
  }

  const services = await ctx.db.codingService.findMany({
    where: { id: { in: keys("service") } },
    select: { id: true, name: true, version: true },
  });
  for (const s of services) add("service", s.id, `${s.name} ${s.version}`);

  const modelKeys = keys("model");
  if (modelKeys.length > 0) {
    const { models } = await loadAdminModels(ctx.db);
    for (const key of modelKeys) {
      const p = parseModelKey(key);
      if (p && models.some((m) => m.provider === p.provider && m.modelId === p.modelId)) add("model", key, key);
    }
  }
  for (const key of keys("image")) add("image", key, key);
  return out;
}

const OWNER_PROP = {
  type: "string",
  description: "Principal id of the owner: yours (default) or a team you belong to (the principalId from list_teams).",
};

/** The principal that may own a group: one the caller acts for, or (owner-all/operator) any existing one. */
async function resolveOwner(ctx: McpRequestContext, ownerId: string): Promise<string> {
  if (actsForOf(ctx).includes(ownerId)) return ownerId;
  if (isOwnerAll(ctx) || ctx.operator === true) {
    if (!(await ctx.db.principal.findUnique({ where: { id: ownerId }, select: { id: true } })))
      throw new McpError(404, `No principal "${ownerId}" found.`);
    return ownerId;
  }
  throw new McpError(403, "You can only give a solution group to yourself or to a team you belong to.");
}

export function registerSolutionGroupTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "create_solution_group",
    permission: "agents:write",
    description:
      "Create a solution group: a named collection (for example Bug fixer) of agents, tools, skills, MCP servers, coding services, models and images, viewed together. A label only; it changes no behaviour.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { name: { type: "string" }, description: { type: "string" }, ownerId: OWNER_PROP },
      required: ["name"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const { ownerId, ...data } = parse(CreateSchema, "create_solution_group arguments", rawArgs);
      const owner = await resolveOwner(ctx, ownerId ?? ctx.principal.id);
      try {
        return textResult(await ctx.db.solutionGroup.create({ data: { ...data, ownerId: owner } }));
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new McpError(409, `That owner already has a solution group named "${data.name}".`);
        }
        throw err;
      }
    },
  });

  mcp.registerTool({
    name: "update_solution_group",
    permission: "agents:write",
    description:
      "Rename a solution group, change its description (null clears it), or give it to another owner (yours or a team you belong to).",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        id: { type: "string" },
        name: { type: "string" },
        description: { type: ["string", "null"] },
        ownerId: OWNER_PROP,
      },
      required: ["id"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const { id, ...updates } = parse(UpdateSchema, "update_solution_group arguments", rawArgs);
      await requireSolutionGroupAccess(ctx, id, "write");
      if (updates.ownerId !== undefined) updates.ownerId = await resolveOwner(ctx, updates.ownerId);
      try {
        return textResult(await ctx.db.solutionGroup.update({ where: { id }, data: updates }));
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new McpError(409, "That owner already has a solution group with that name.");
        }
        throw err;
      }
    },
  });

  mcp.registerTool({
    name: "delete_solution_group",
    permission: "agents:write",
    description:
      "Delete a solution group only. Every member (agent, skill, MCP server, ...) is unlinked from the group and stays active and unchanged: nothing it contains is deleted. Do not delete or remove the members yourself first. To take a single member out of a group that stays, use remove_solution_group_member.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    handler: async (rawArgs: unknown, ctx) => {
      const { id } = parse(IdSchema, "delete_solution_group arguments", rawArgs);
      await requireSolutionGroupAccess(ctx, id, "write");
      await ctx.db.solutionGroup.delete({ where: { id } }); // memberships cascade
      return textResult({ deleted: id });
    },
  });

  mcp.registerTool({
    name: "add_solution_group_member",
    permission: "agents:write",
    description:
      "Add an agent, tool, skill, mcp_server, service, model or image to a solution group. Idempotent. An item can be in several groups.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: memberProps,
      required: ["groupId", "type", "key"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const { groupId, type, key } = parse(MemberSchema, "add_solution_group_member arguments", rawArgs);
      await requireSolutionGroupAccess(ctx, groupId, "write");
      await requireMemberReadable(ctx, type, key);
      await ctx.db.solutionGroupMember.upsert({
        where: { groupId_memberType_memberKey: { groupId, memberType: type, memberKey: key } },
        create: { groupId, memberType: type, memberKey: key, addedById: ctx.principal.id },
        update: {},
      });
      return textResult({ groupId, type, key });
    },
  });

  mcp.registerTool({
    name: "remove_solution_group_member",
    permission: "agents:write",
    description: "Remove a member from a solution group. The member itself is not touched.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: memberProps,
      required: ["groupId", "type", "key"],
    },
    handler: async (rawArgs: unknown, ctx) => {
      const { groupId, type, key } = parse(MemberSchema, "remove_solution_group_member arguments", rawArgs);
      await requireSolutionGroupAccess(ctx, groupId, "write");
      await ctx.db.solutionGroupMember.deleteMany({ where: { groupId, memberType: type, memberKey: key } });
      return textResult({ removed: { groupId, type, key } });
    },
  });

  mcp.registerTool({
    name: "list_solution_groups",
    permission: "agents:read",
    description: "List the solution groups you can read, with a member count per type.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    handler: async (_args: Record<string, never>, ctx) => {
      const groups = await ctx.db.solutionGroup.findMany({
        where: readableSolutionGroupsWhere(ctx),
        orderBy: { name: "asc" },
        include: { members: { select: { memberType: true } } },
      });
      return textResult(
        groups.map(({ members, ...group }) => {
          const counts: Record<string, number> = {};
          for (const m of members) counts[m.memberType] = (counts[m.memberType] ?? 0) + 1;
          return { ...group, memberCounts: counts };
        }),
      );
    },
  });

  mcp.registerTool({
    name: "get_solution_group",
    permission: "agents:read",
    description:
      "Show a solution group and everything that composes it, as { type, key, name }. Members you cannot read, and members that no longer exist, are omitted.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false,
    },
    handler: async (rawArgs: unknown, ctx) => {
      const { id } = parse(IdSchema, "get_solution_group arguments", rawArgs);
      await requireSolutionGroupAccess(ctx, id, "read");
      const group = await ctx.db.solutionGroup.findUniqueOrThrow({ where: { id }, include: { members: true } });
      const { members, ...rest } = group;
      return textResult({ ...rest, members: await resolveMembers(ctx, members) });
    },
  });
}
