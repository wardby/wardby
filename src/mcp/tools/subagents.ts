/**
 * AgentSubAgent CRUD — agent-composition edges. An edge runs the child
 * (with its owner's bindings) whenever the parent delegates, and hands the
 * child whatever the parent's runs pass it, so it is a binding of the
 * parent: only the parent's owner attaches or detaches one (review I2; a
 * write-grantee could otherwise route every run's data to their own agent).
 * Across owners it also needs an explicit grant (resource-sharing grants
 * spec §3.4.4, N1): the caller needs execute on the child, and the parent's
 * owner must be the child's owner or hold execute on it (canDelegate,
 * re-checked on every delegation at run time). The child's owner can
 * always cut an edge. Attach also rejects any edge that would
 * create a cycle in the parent/child graph (§7 of the design doc) — cycles
 * are not something Postgres can enforce natively.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { atLeast, canDelegate } from "../../core/grants.js";
import {
  agentAccess,
  agentAccessResolver,
  agentNotFound,
  requireAgentAccess,
  requireBindable,
} from "../auth/access.js";
import { McpError } from "../errors.js";
import type { WardbyMcpServer } from "../server.js";
import { textResult } from "./text-result.js";
import { LIVE_AGENT, liveAgentWhere } from "../../core/live-agent.js";

type SubAgentDb = Pick<PrismaClient, "agentSubAgent">;

/**
 * True if `fromAgentId` can already reach `toAgentId` by following existing
 * parent -> child edges. Attaching a new edge parentAgentId -> childAgentId
 * is only safe when childAgentId cannot already reach parentAgentId --
 * otherwise the new edge would close a cycle. Loads the whole edge set and
 * walks it in JS rather than a recursive SQL query: the edge count is
 * expected to stay small (agent-composition graphs, not a general graph
 * store), and this keeps the check readable and easy to unit test.
 */
async function canReach(db: SubAgentDb, fromAgentId: string, toAgentId: string): Promise<boolean> {
  const edges = await db.agentSubAgent.findMany({ select: { parentAgentId: true, childAgentId: true } });
  const childrenOf = new Map<string, string[]>();
  for (const edge of edges) {
    const list = childrenOf.get(edge.parentAgentId) ?? [];
    list.push(edge.childAgentId);
    childrenOf.set(edge.parentAgentId, list);
  }
  const seen = new Set<string>([fromAgentId]);
  const stack = [fromAgentId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current === toAgentId) return true;
    for (const next of childrenOf.get(current) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        stack.push(next);
      }
    }
  }
  return false;
}

export function registerSubAgentTools(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "attach_subagent",
    permission: "agents:write",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        parentAgentId: { type: "string" },
        childAgentId: { type: "string" },
        boundName: { type: "string", minLength: 1 },
      },
      required: ["parentAgentId", "childAgentId"],
    },
    handler: async (args: { parentAgentId: string; childAgentId: string; boundName?: string }, ctx) => {
      if (args.parentAgentId === args.childAgentId) {
        throw new McpError(400, "An agent cannot be its own sub-agent.");
      }
      const { agent: parent } = await requireAgentAccess(ctx, args.parentAgentId, "read");
      await requireBindable(ctx, parent);
      // The caller could trigger the child anyway; the edge must not widen that.
      const { agent: child } = await requireAgentAccess(ctx, args.childAgentId, "execute");
      if (parent.ownerId === null) {
        throw new McpError(
          403,
          `Agent "${parent.id}" has no owner, so it can't take sub-agents; an admin can assign one with make_owner.`,
        );
      }
      if (!(await canDelegate(ctx.db, parent, child))) {
        throw new McpError(
          403,
          `"${child.name}" belongs to another owner, who has not given the owner of "${parent.name}" execute access to it.`,
        );
      }
      if (await canReach(ctx.db, args.childAgentId, args.parentAgentId)) {
        throw new McpError(400, `Attaching "${child.name}" as a sub-agent of "${parent.name}" would create a cycle.`);
      }
      const boundName = args.boundName ?? child.name;
      try {
        await ctx.db.agentSubAgent.upsert({
          where: { parentAgentId_childAgentId: { parentAgentId: args.parentAgentId, childAgentId: args.childAgentId } },
          create: { parentAgentId: args.parentAgentId, childAgentId: args.childAgentId, boundName },
          update: { boundName },
        });
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          throw new McpError(409, `"${parent.name}" already has a different sub-agent bound to name "${boundName}".`);
        }
        throw err;
      }
      return textResult({ attached: true, boundName });
    },
  });

  mcp.registerTool({
    name: "detach_subagent",
    permission: "agents:write",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        parentAgentId: { type: "string" },
        childAgentId: { type: "string" },
      },
      required: ["parentAgentId", "childAgentId"],
    },
    handler: async (args: { parentAgentId: string; childAgentId: string }, ctx) => {
      // The parent's owner (or the stdio operator), or the child's owner: a
      // child's owner can always take its agent back out of someone else's
      // composition.
      const [parent, child] = await Promise.all([
        ctx.db.agent.findUnique({ where: liveAgentWhere({ id: args.parentAgentId }) }),
        ctx.db.agent.findUnique({ where: liveAgentWhere({ id: args.childAgentId }) }),
      ]);
      const parentAccess = parent ? await agentAccess(ctx, parent) : "none";
      const childAccess = child ? await agentAccess(ctx, child) : "none";
      if (parentAccess !== "owner" && childAccess !== "owner") {
        if (!atLeast("agent", parentAccess, "read")) throw agentNotFound(args.parentAgentId);
        throw new McpError(403, `Detaching needs ownership of "${args.parentAgentId}" or of "${args.childAgentId}".`);
      }
      await ctx.db.agentSubAgent.deleteMany({
        where: { parentAgentId: args.parentAgentId, childAgentId: args.childAgentId },
      });
      return textResult({ detached: true });
    },
  });

  mcp.registerTool({
    name: "list_subagents",
    permission: "agents:read",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { agentId: { type: "string" } },
      required: ["agentId"],
    },
    handler: async (args: { agentId: string }, ctx) => {
      await requireAgentAccess(ctx, args.agentId, "read");
      const accessOf = await agentAccessResolver(ctx);
      const [asParent, asChild] = await Promise.all([
        ctx.db.agentSubAgent.findMany({
          where: { parentAgentId: args.agentId, child: LIVE_AGENT },
          include: { child: { select: { id: true, name: true, ownerId: true } } },
        }),
        ctx.db.agentSubAgent.findMany({
          where: { childAgentId: args.agentId, parent: LIVE_AGENT },
          include: { parent: { select: { id: true, name: true, ownerId: true } } },
        }),
      ]);
      // Only agents the caller can read are named; the rest are counted.
      const readable = (agent: { id: string; ownerId: string | null }) => atLeast("agent", accessOf(agent), "read");
      const children = asParent.filter((e) => readable(e.child));
      const parents = asChild.filter((e) => readable(e.parent));
      const hiddenChildren = asParent.length - children.length;
      const hiddenParents = asChild.length - parents.length;
      return textResult({
        children: children.map((e) => ({ boundName: e.boundName, agentId: e.child.id, agentName: e.child.name })),
        parents: parents.map((e) => ({ boundName: e.boundName, agentId: e.parent.id, agentName: e.parent.name })),
        ...(hiddenChildren > 0 ? { hiddenChildren } : {}),
        ...(hiddenParents > 0 ? { hiddenParents } : {}),
      });
    },
  });
}
