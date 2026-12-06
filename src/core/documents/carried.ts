/**
 * Which replaced documents the loop carried into a later stage (#721 CI), as against a real replacement. One rule for
 * the document page (review.ts replacedByOf: "Closed · Carried into <title>") and every list (Work rows, the project
 * page, list_work, the MCP App cards, the tracker block: "Closed · Carried forward"; review-state.ts stateBadge).
 *
 * Carried: the document's latest `replaced` event is marked "stage" (close-stage.ts), or, for a close recorded before
 * that mark, the replacing document is in another set and by another agent, which Mark replaced by never allows
 * (replace.ts: same set or same agent).
 */
import type { PrismaClient } from "#prisma";

/** The rule on one document: its set and agent, the replacing document's, and its latest `replaced` event's mark. */
export function isCarried(
  doc: { setId: string | null; agentId: string | null },
  by: { setId: string | null; agentId: string | null },
  latestReplacedMark: string | null | undefined,
): boolean {
  if (latestReplacedMark === "stage") return true;
  const otherSet = by.setId !== doc.setId;
  const otherAgent = by.agentId === null || by.agentId !== doc.agentId;
  return doc.setId !== null && otherSet && otherAgent;
}

type CarriedDb = Pick<PrismaClient, "document" | "documentReviewEvent">;

/** The carried documents among `ids` (replaced ones only; ids only come out). */
export async function carriedIds(db: CarriedDb, ids: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const docs = await db.document.findMany({
    where: { id: { in: [...ids] }, reviewState: "replaced", replacedById: { not: null } },
    select: { id: true, setId: true, agentId: true, replacedBy: { select: { setId: true, agentId: true } } },
  });
  if (docs.length === 0) return out;
  const events = await db.documentReviewEvent.findMany({
    where: { documentId: { in: docs.map((d) => d.id) }, kind: "replaced" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["documentId"],
    select: { documentId: true, declinedBy: true },
  });
  const mark = new Map(events.map((e) => [e.documentId, e.declinedBy]));
  for (const d of docs) if (d.replacedBy && isCarried(d, d.replacedBy, mark.get(d.id))) out.add(d.id);
  return out;
}
