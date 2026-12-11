/**
 * transfer_resource (#746): moves a resource to another owner the caller acts for. One tool for every kind that a
 * person (not only an admin) may move, so like resources move the same way. Agents keep make_owner, the audited admin
 * override, which this tool does not replace.
 *
 * - document: core/documents/transfer.ts. Any member with documents:write who owns the document.
 * - secret, datastore, mcp_server, skill: core/resource-transfer.ts. agents:admin, as for the bindings they carry; move
 *   them before make_owner moves the agents that use them. Results and errors carry ids and names only, never a
 *   secret's value.
 */
import { z } from "zod";
import { Prisma } from "#prisma";
import type { McpRequestContext } from "../context.js";
import type { WardbyMcpServer } from "../server.js";
import { actsForOf, ownsResource, resolveOwner } from "../auth/access.js";
import { authorize } from "../auth/resource-server.js";
import { McpError } from "../errors.js";
import { transferDocument } from "../../core/documents/transfer.js";
import { withSerializableRetry, preferIndexScans } from "../../core/serializable-retry.js";
import {
  ResourceTransferError,
  TRANSFER_KINDS,
  transferResource,
  type TransferKind,
} from "../../core/resource-transfer.js";
import { mapped } from "./documents.js";
import { pageLink } from "./document-context.js";
import { agentsAttachedToServer, agentsReachedBySecret, removeRetainedRoundsOf } from "./retained-rounds.js";
import { textResult } from "./text-result.js";

const KINDS = ["document", ...TRANSFER_KINDS] as const;

const args = z.object({
  kind: z.enum(KINDS),
  id: z.string().min(1).max(200),
  ownerId: z.string().min(1).max(200),
  includeSecrets: z.boolean().optional(),
});

export function registerTransferResourceTool(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "transfer_resource",
    permission: "documents:write",
    description:
      "Moves something you own to another owner: yourself, or a team you belong to (its principalId from list_teams), so every member manages it as its owner. " +
      "kind document: a document or design you own, or one a team you belong to owns. A document in a set moves with its whole set. Grants, review state and reviewers, comments, versions, share links, issue links, its writer agent and its router are kept. " +
      "Refused with document_owner_invalid when ownerId is not you or a team of yours, document_transfer_plan for a planner's plan document, document_transfer_agent_unavailable when the new owner could not run its writer agent or router (grant them execute first), and document_transfer_set_name_taken when the new owner already has a set of that name. " +
      "Moving a team's document to yourself takes it away from the other members. " +
      "kind secret, datastore, mcp_server or skill (admins: agents:admin): do this before make_owner, which removes the bindings the new owner does not own, so move the resources first, then the agents. " +
      "Bindings on your own agents stay until you move them with make_owner; bindings on any other owner's agents are removed and come back as bindingsRemoved. " +
      "Refused (409) on a name the new owner already has, an org-wide secret, a host provider's secret, or a secret an MCP server you keep names. " +
      "An MCP server's secrets must exist for the new owner; includeSecrets: true moves the private ones it names. Grants are kept. Nothing is read or returned from a secret's value.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: [...KINDS] },
        id: { type: "string", description: "the resource's id" },
        ownerId: { type: "string", description: "the new owner: your own principal id, or a team's principalId" },
        includeSecrets: {
          type: "boolean",
          description: "MCP servers only: also move the private secrets the server names that the new owner lacks.",
        },
      },
      required: ["kind", "id", "ownerId"],
    },
    handler: async (raw: unknown, ctx) => {
      const input = args.parse(raw);
      if (input.includeSecrets && input.kind !== "mcp_server")
        throw new McpError(400, "includeSecrets applies to MCP servers only.");
      if (input.kind === "document") {
        const out = await mapped(() =>
          transferDocument(ctx.db, {
            documentId: input.id,
            toOwnerId: input.ownerId,
            mover: { principalId: ctx.principal.id, actsFor: actsForOf(ctx) },
          }),
        );
        return textResult({
          kind: "document",
          id: input.id,
          ownerId: out.toOwnerId,
          previousOwnerId: out.fromOwnerId,
          moved: out.documentIds,
          setId: out.setId,
          ...pageLink(ctx, `/d/${input.id}`),
        });
      }
      authorize(ctx, "agents:admin");
      return textResult(await transferOwnedResource(ctx, { ...input, kind: input.kind }));
    },
  });
}

/** A secret, datastore, MCP server or skill: moved in one serializable transaction, then warm rounds dropped. */
async function transferOwnedResource(
  ctx: McpRequestContext,
  input: { kind: TransferKind; id: string; ownerId: string; includeSecrets?: boolean },
) {
  const newOwner = await resolveOwner(ctx, input.ownerId);
  // Warm rounds hold the old value or wiring: found before the move, removed after it. Best effort.
  const reached = await agentsToReset(ctx, input.kind, input.id);
  let result;
  try {
    result = await withSerializableRetry(() =>
      ctx.db.$transaction(
        async (tx) => {
          await preferIndexScans(tx);
          return transferResource(tx, {
            kind: input.kind,
            id: input.id,
            newOwner,
            includeSecrets: input.includeSecrets,
            callerOwns: (ownerId) => ownsResource(ctx, ownerId),
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  } catch (err) {
    if (err instanceof ResourceTransferError) throw new McpError(err.status, err.message);
    // A concurrent create of the same name loses to the unique constraint.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
      throw new McpError(
        409,
        "The new owner already has a resource with that name (created concurrently). Nothing was changed.",
      );
    throw err;
  }
  await removeRetainedRoundsOf(ctx, reached);
  return result;
}

async function agentsToReset(ctx: McpRequestContext, kind: TransferKind, id: string): Promise<string[] | undefined> {
  try {
    if (kind === "secret") {
      const s = await ctx.db.secret.findUnique({ where: { id }, select: { ownerId: true, name: true } });
      return s?.ownerId ? await agentsReachedBySecret(ctx, s.ownerId, s.name) : [];
    }
    if (kind === "mcp_server") {
      const attached = (await agentsAttachedToServer(ctx, id)) ?? [];
      const s = await ctx.db.mcpServer.findUnique({ where: { id }, select: { ownerId: true, secretNames: true } });
      const viaSecrets = await Promise.all(
        (s?.secretNames ?? []).map((name) => agentsReachedBySecret(ctx, s!.ownerId, name)),
      );
      return [...new Set([...attached, ...viaSecrets.flatMap((a) => a ?? [])])];
    }
  } catch {
    return undefined;
  }
  return [];
}
