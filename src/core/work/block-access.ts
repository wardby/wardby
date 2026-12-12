/**
 * Who may turn the issue documents block back on (spec §3, Show on issue): the owner of the agent whose link decides
 * the block, or anyone with write on one of the issue's documents. One rule for the web route and the project view.
 * Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess } from "../documents/access.js";
import { actsForOwner, atLeast } from "../grants.js";
import { accessViewer, workViewer, type WorkWho } from "./loader.js";
import { COUNTED_LINK } from "./project-issue.js";

export type ShowAccess = "allowed" | "no_block" | "denied" | "hidden";

/**
 * The documents on an issue: those linked to it, those of the sets linked to it, and those of the stages of the
 * project that holds it (spec section 9).
 */
async function issueDocumentIds(db: PrismaClient, workItemId: string): Promise<string[]> {
  const links = await db.workIssueLink.findMany({
    where: { workItemId, ...COUNTED_LINK },
    select: { documentId: true, setId: true },
  });
  const stages = await db.stage.findMany({
    where: { project: { workItemId } },
    select: { setId: true, currentDocumentId: true },
  });
  const setIds = [
    ...links.flatMap((l) => (l.setId ? [l.setId] : [])),
    ...stages.flatMap((st) => (st.setId ? [st.setId] : [])),
  ];
  const stageDocs = stages.flatMap((st) => (!st.setId && st.currentDocumentId ? [st.currentDocumentId] : []));
  const inSets = setIds.length
    ? await db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true } })
    : [];
  return [
    ...new Set([
      ...links.flatMap((l) => (l.documentId ? [l.documentId] : [])),
      ...stageDocs,
      ...inSets.map((d) => d.id),
    ]),
  ];
}

/**
 * "no_block": the issue has no block row. "hidden": the viewer reads none of the issue's documents. "denied":
 * reads some but writes none. "allowed" otherwise. The agent's owner counts when the viewer acts for it (a Team's
 * agent: its members) and the agent is live (a soft-deleted agent has no owner here, live-agent.ts).
 */
export async function showOnIssueAccess(db: PrismaClient, workItemId: string, who: WorkWho): Promise<ShowAccess> {
  const viewer = workViewer(who);
  const block = await db.issueDocumentsBlock.findUnique({
    where: { workItemId },
    select: { agent: { select: { ownerId: true, deletedAt: true } } },
  });
  if (!block) return "no_block";
  if (block.agent.deletedAt === null && actsForOwner(viewer.actsFor, block.agent.ownerId)) return "allowed";
  let canRead = false;
  for (const id of await issueDocumentIds(db, workItemId)) {
    const access = await documentAccess(db, id, accessViewer(viewer));
    if (access === "none") continue;
    canRead = true;
    if (atLeast("document", access, "write")) return "allowed";
  }
  return canRead ? "denied" : "hidden";
}
