/**
 * Supporting documents: a document can name the one document it supports, such as a wireframe design for an
 * epic. Each keeps its own versions and review; the link only records that they belong together, shows each on
 * the other's page, and tells agents and the router. One level: a document that supports another has none
 * supporting it, and a supported document supports none. Only a writer of the supporting document sets or
 * clears its link, and only to a document it can read. Lists show only what the viewer can read. A supporting
 * document with no router of its own takes the router of the document it supports when linked.
 */
import type { Document, PrismaClient } from "#prisma";
import { documentAccess, requireDocumentAccess, type DocumentDb, type Viewer } from "./access.js";

export interface RelatedDocument {
  id: string;
  title: string;
  kind: "document" | "design";
  reviewState: string;
  pagePath: string;
}

export interface SupportsView {
  /** The document this one supports, when the viewer can read it. */
  supports: RelatedDocument | null;
  /** The documents supporting this one that the viewer can read, oldest link first. */
  supporting: RelatedDocument[];
}

/** At most this many supporting documents are listed for one document. */
export const MAX_SUPPORTING_LISTED = 50;

const related = (d: Pick<Document, "id" | "title" | "kind" | "reviewState">): RelatedDocument => ({
  id: d.id,
  title: d.title,
  kind: d.kind === "design" ? "design" : "document",
  reviewState: d.reviewState,
  pagePath: `/d/${d.id}`,
});

/**
 * Sets (or with null clears) the document `documentId` supports. Needs write on `documentId` and read on the
 * target. Refused with document_supports_invalid for itself, a target that supports another document, or a
 * document that others already support (one level only). Returns the document it now supports, or null.
 */
export async function setSupports(
  db: DocumentDb & Pick<PrismaClient, "documentSet">,
  input: { documentId: string; supportsId: string | null; viewer: Viewer },
): Promise<RelatedDocument | null> {
  const doc = await requireDocumentAccess(db, input.documentId, input.viewer, "write");
  if (input.supportsId === null) {
    await db.document.update({ where: { id: doc.id }, data: { supportsId: null } });
    return null;
  }
  if (input.supportsId === doc.id) throw new Error("document_supports_invalid");
  const target = await requireDocumentAccess(db, input.supportsId, input.viewer, "read");
  if (target.supportsId !== null) throw new Error("document_supports_invalid");
  if ((await db.document.count({ where: { supportsId: doc.id } })) > 0) throw new Error("document_supports_invalid");
  // A supporting document with no router of its own follows the one it supports (its set's, in a set), so a
  // review action on it reaches the same router. resolveRouter still checks it is runnable at route time.
  const inherited =
    doc.routerAgentId ??
    target.routerAgentId ??
    (target.setId
      ? ((await db.documentSet.findUnique({ where: { id: target.setId }, select: { routerAgentId: true } }))
          ?.routerAgentId ?? null)
      : null);
  await db.document.update({
    where: { id: doc.id },
    data: { supportsId: target.id, ...(doc.routerAgentId === null && inherited ? { routerAgentId: inherited } : {}) },
  });
  return related(target);
}

/** What `documentId` supports and what supports it, limited to what the viewer can read. */
export async function supportsView(db: DocumentDb, documentId: string, viewer: Viewer): Promise<SupportsView> {
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { supportsId: true } });
  if (!doc) return { supports: null, supporting: [] };
  const readable = async (id: string) => (await documentAccess(db, id, viewer)) !== "none";
  const select = { id: true, title: true, kind: true, reviewState: true } as const;
  const parent = doc.supportsId ? await db.document.findUnique({ where: { id: doc.supportsId }, select }) : null;
  const children = await db.document.findMany({
    where: { supportsId: documentId },
    select,
    orderBy: { createdAt: "asc" },
    take: MAX_SUPPORTING_LISTED,
  });
  const supporting: RelatedDocument[] = [];
  for (const c of children) if (await readable(c.id)) supporting.push(related(c));
  return { supports: parent && (await readable(parent.id)) ? related(parent) : null, supporting };
}
