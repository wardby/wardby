/**
 * Admin operations on system tools (#529), shared by the MCP tools (an admin)
 * and the CLI (the operator): make a tool public, and grant or revoke a
 * server connection on a public tool. Callers bring their own authorization;
 * the rules here are the same for both.
 */
import { Prisma, type PrismaClient, type Tool, type ToolConnectionGrant } from "#prisma";
import { EVERYONE_KEY, everyoneGrantData, isPublicTool, publicToolIds } from "../grants.js";
import type { ToolConnectionName } from "./connections.js";

export type SystemToolErrorCode =
  "tool_not_found" | "tool_already_public" | "public_tool_name_taken" | "tool_not_public";

export class SystemToolError extends Error {
  constructor(
    readonly code: SystemToolErrorCode,
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.name = "SystemToolError";
  }
}

/**
 * Makes a tool public: it keeps its owner, who stays responsible for it and may change it, and gets an
 * everyone grant at use, so anyone can attach or hook it (never read its code). Existing grants stay.
 * Every attachment and hook stays, other owners' agents included: their grants came from the agent's owner,
 * not the tool's. Records who published it (null: the operator's CLI).
 */
export async function makeToolPublic(
  db: Pick<PrismaClient, "$transaction">,
  toolId: string,
  publishedById: string | null,
): Promise<Tool> {
  return db.$transaction(
    async (tx) => {
      const tool = await tx.tool.findUnique({ where: { id: toolId } });
      if (!tool) throw new SystemToolError("tool_not_found", `Tool "${toolId}" not found.`);
      if (await isPublicTool(tx, tool))
        throw new SystemToolError("tool_already_public", `Tool "${tool.name}" is already public.`);
      // (ownerId, name) is unique per owner only, so two owners can both publish one name.
      const publicIds = await publicToolIds(tx);
      if (
        await tx.tool.findFirst({
          where: { id: { not: toolId }, name: tool.name, OR: [{ ownerId: null }, { id: { in: [...publicIds] } }] },
          select: { id: true },
        })
      ) {
        throw new SystemToolError(
          "public_tool_name_taken",
          `A public tool named "${tool.name}" already exists; rename this one (create a new tool) first.`,
        );
      }
      const grant = everyoneGrantData("tool", toolId, "use", publishedById === null ? "operator" : "owner");
      await tx.resourceGrant.upsert({
        where: {
          resourceType_resourceId_granteeKey: { resourceType: "tool", resourceId: toolId, granteeKey: EVERYONE_KEY },
        },
        create: { ...grant, grantedById: publishedById },
        update: { level: "use", grantedById: publishedById },
      });
      return tx.tool.update({ where: { id: toolId }, data: { publishedById, publishedAt: new Date() } });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

async function requirePublicTool(db: Pick<PrismaClient, "tool" | "resourceGrant">, toolId: string): Promise<Tool> {
  const tool = await db.tool.findUnique({ where: { id: toolId } });
  if (!tool) throw new SystemToolError("tool_not_found", `Tool "${toolId}" not found.`);
  if (!(await isPublicTool(db, tool))) {
    throw new SystemToolError(
      "tool_not_public",
      `Tool "${tool.name}" is private; only a public tool can use a server connection (make it public first).`,
    );
  }
  return tool;
}

/** Grants (or replaces) a connection on a public tool. `channels` must already be parsed (parseChannelScope). */
export async function grantToolConnection(
  db: Pick<PrismaClient, "tool" | "toolConnectionGrant" | "resourceGrant">,
  toolId: string,
  connection: ToolConnectionName,
  channels: string[],
  grantedById: string | null,
): Promise<ToolConnectionGrant> {
  await requirePublicTool(db, toolId);
  return db.toolConnectionGrant.upsert({
    where: { toolId_connection: { toolId, connection } },
    create: { toolId, connection, channels, grantedById },
    update: { channels, grantedById },
  });
}

/** Removes a connection grant; false when there was none. */
export async function revokeToolConnection(
  db: Pick<PrismaClient, "tool" | "toolConnectionGrant">,
  toolId: string,
  connection: ToolConnectionName,
): Promise<boolean> {
  const tool = await db.tool.findUnique({ where: { id: toolId }, select: { id: true } });
  if (!tool) throw new SystemToolError("tool_not_found", `Tool "${toolId}" not found.`);
  const { count } = await db.toolConnectionGrant.deleteMany({ where: { toolId, connection } });
  return count > 0;
}
