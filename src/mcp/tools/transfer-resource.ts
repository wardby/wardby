/**
 * transfer_resource (#746): moves a resource to another owner the caller acts for. One tool for every kind that a
 * person (not only an admin) may move, so like resources move the same way; today the kind is "document". Agents keep
 * make_owner, the audited admin override, which this tool does not replace.
 */
import { z } from "zod";
import type { WardbyMcpServer } from "../server.js";
import { actsForOf } from "../auth/access.js";
import { transferDocument } from "../../core/documents/transfer.js";
import { mapped } from "./documents.js";
import { pageLink } from "./document-context.js";
import { textResult } from "./text-result.js";

const args = z.object({
  kind: z.literal("document"),
  id: z.string().min(1).max(200),
  ownerId: z.string().min(1).max(200),
});

export function registerTransferResourceTool(mcp: WardbyMcpServer): void {
  mcp.registerTool({
    name: "transfer_resource",
    permission: "documents:write",
    description:
      "Moves something you own to another owner: yourself, or a team you belong to (its principalId from list_teams), so every member manages it as its owner. kind document: a document or design you own, or one a team you belong to owns. A document in a set moves with its whole set. Grants, review state and reviewers, comments, versions, share links, issue links, its writer agent and its router are kept. " +
      "Refused with document_owner_invalid when ownerId is not you or a team of yours, document_transfer_plan for a planner's plan document, document_transfer_agent_unavailable when the new owner could not run its writer agent or router (grant them execute first), and document_transfer_set_name_taken when the new owner already has a set of that name. " +
      "Moving a team's document to yourself takes it away from the other members. Returns the documents that moved.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["document"] },
        id: { type: "string", description: "the document's id" },
        ownerId: { type: "string", description: "the new owner: your own principal id, or a team's principalId" },
      },
      required: ["kind", "id", "ownerId"],
    },
    handler: async (raw: unknown, ctx) => {
      const input = args.parse(raw);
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
    },
  });
}
