/**
 * Two review-panel facts about a document's neighbours in a loop (#721 fix round):
 *
 * - E3 review order: the input it was written from that is still waiting in review, so its reviewer is told "Do this
 *   after <input title>." above the verdict buttons, as Waiting for me orders the two. Display only: who is asked and
 *   the verdict rules are unchanged.
 * - E6 the input's banner: a document written from this one that is on hold (or being rewritten) because of it, so
 *   the input's page shows the hold too, never just "waiting" beside its owner's item.
 *
 * Output: ids, titles of documents the viewer can read, and names. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { principalNames } from "./comments.js";
import { documentHold, routerHeldBy } from "./hold.js";
import { YOU } from "../work/state.js";

/** A document the viewer can read: its id, title and page. */
export interface LinkedDocument {
  documentId: string;
  title: string;
  pagePath: string;
}

/** Still waiting on its reviewers: what "do this after" points at. */
const WAITING_INPUT = ["in_review", "changes_requested"];

/**
 * The first input (in the current version's own order) of `documentId` that is still in review and that the viewer
 * can read. Null when none: an input the viewer cannot read is never named.
 */
export async function doAfterOf(db: PrismaClient, documentId: string, viewer: Viewer): Promise<LinkedDocument | null> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { currentVersion: { select: { inputVersions: true } } },
  });
  const iv = doc?.currentVersion?.inputVersions;
  const ids =
    iv && typeof iv === "object" && !Array.isArray(iv) ? Object.keys(iv).filter((id) => id !== documentId) : [];
  if (ids.length === 0) return null;
  const waiting = new Map(
    (
      await db.document.findMany({
        where: { id: { in: ids }, reviewState: { in: WAITING_INPUT } },
        select: { id: true, title: true },
      })
    ).map((d) => [d.id, d.title]),
  );
  for (const id of ids) {
    const title = waiting.get(id);
    if (title === undefined || (await documentAccess(db, id, viewer)) === "none") continue;
    return { documentId: id, title, pagePath: `/d/${id}` };
  }
  return null;
}

/** A document written from this one, on hold because of it: whose decision it is, or the agent rewriting it. */
export interface DependentHold extends LinkedDocument {
  /** Its owner's name; YOU for the viewer. */
  owner: string;
  /** The agent rewriting it now; null while its owner decides. */
  rewriting: string | null;
}

/** The held document written from `documentId` that the viewer can read; null when none. */
export async function dependentHoldOf(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
): Promise<DependentHold | null> {
  const held = await routerHeldBy(db, { documentId, setId: null, eventKind: "approved" });
  if (!held || (await documentAccess(db, held.id, viewer)) === "none") return null;
  const hold = await documentHold(db, held.id);
  if (!hold) return null;
  const me = viewer.kind === "principal" ? viewer.principalId : null;
  const owner =
    hold.ownerId === me ? YOU : ((await principalNames(db, [hold.ownerId])).get(hold.ownerId) ?? "Former member");
  return {
    documentId: held.id,
    title: held.title,
    pagePath: `/d/${held.id}`,
    owner,
    rewriting: hold.rewriting?.name ?? null,
  };
}
