/**
 * GET /admin/api/documents: the documents and designs the authenticated admin owns or was granted
 * read access to. The same query as MCP list_documents (core/documents/list.ts). Metadata only: no
 * content, no comments. Titles of agent-linked documents were redacted by exact secret value when
 * they were written (createDocument), so no secret value is read or sent here.
 */
import type { PrismaClient } from "#prisma";
import { listDocumentsFor } from "../core/documents/list.js";
import { outcome, superState } from "../core/documents/review-state.js";
import type { DocumentList } from "./api-schema.js";

export async function loadViewerDocuments(
  db: PrismaClient,
  principalId: string,
  opts: { agentId?: string; repository?: string; limit: number },
): Promise<DocumentList> {
  const { rows, truncated } = await listDocumentsFor(db, principalId, opts);
  // Who declined each declined document: its newest `rejected` event's marker (a fixed enum, no text).
  const declined = rows.filter((d) => d.reviewState === "rejected").map((d) => d.id);
  const declinedBy = new Map<string, "person" | "choice">();
  if (declined.length > 0) {
    const events = await db.documentReviewEvent.findMany({
      where: { documentId: { in: declined }, kind: "rejected" },
      orderBy: { createdAt: "desc" },
      select: { documentId: true, declinedBy: true },
    });
    for (const e of events) {
      if (!declinedBy.has(e.documentId) && (e.declinedBy === "person" || e.declinedBy === "choice")) {
        declinedBy.set(e.documentId, e.declinedBy);
      }
    }
  }
  return {
    documents: rows.map((d) => ({
      id: d.id,
      title: d.title,
      kind: d.kind,
      mine: d.ownerId === principalId,
      agent: d.agentId && d.agentName !== null ? { id: d.agentId, name: d.agentName } : null,
      repository: d.repository,
      path: d.path,
      updatedAt: d.updatedAt.toISOString(),
      latestVersion: d.latestVersion,
      reviewState: d.reviewState,
      superState: superState(d.reviewState),
      outcome: outcome(d.reviewState),
      declinedBy: declinedBy.get(d.id) ?? null,
      pagePath: `/d/${d.id}`,
    })),
    truncated,
  };
}
