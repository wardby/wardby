/**
 * Who may turn the issue documents block back on (spec §3, Show on issue): the owner of the agent whose link decides
 * the block, or anyone with write on one of the issue's documents. One rule for the web route and the project view.
 * Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess } from "../documents/access.js";
import { atLeast } from "../grants.js";

export type ShowAccess = "allowed" | "no_block" | "denied" | "hidden";

/** The documents on an issue: those linked to it, and those of the sets linked to it. */
async function issueDocumentIds(db: PrismaClient, workItemId: string): Promise<string[]> {
  const links = await db.workIssueLink.findMany({
    where: { workItemId, detachedAt: null },
    select: { documentId: true, setId: true },
  });
  const setIds = links.flatMap((l) => (l.setId ? [l.setId] : []));
  const inSets = setIds.length
    ? await db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true } })
    : [];
  return [...new Set([...links.flatMap((l) => (l.documentId ? [l.documentId] : [])), ...inSets.map((d) => d.id)])];
}

/**
 * "no_block": the issue has no block row. "hidden": the principal reads none of the issue's documents. "denied":
 * reads some but writes none. "allowed" otherwise.
 */
export async function showOnIssueAccess(
  db: PrismaClient,
  workItemId: string,
  principalId: string,
): Promise<ShowAccess> {
  const block = await db.issueDocumentsBlock.findUnique({
    where: { workItemId },
    select: { agent: { select: { ownerId: true } } },
  });
  if (!block) return "no_block";
  if (block.agent.ownerId === principalId) return "allowed";
  let canRead = false;
  for (const id of await issueDocumentIds(db, workItemId)) {
    const access = await documentAccess(db, id, { kind: "principal", principalId });
    if (access === "none") continue;
    canRead = true;
    if (atLeast("document", access, "write")) return "allowed";
  }
  return canRead ? "denied" : "hidden";
}
