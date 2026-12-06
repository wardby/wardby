/**
 * The next stage written from another version (#721 R6-3). A reviewer asked about v2 of a document (say, a
 * Directions overview) while the next stage (the Critique) is being written, or was written, from v1 or from v2
 * itself before v2's review ended: which version that stage uses, whether it waits for this review, and what a verdict
 * on v2 changes (state.ts stageFromText). Only while the document is open to verdicts.
 *
 * Read in this order:
 * 1. a readable document written from this one (its current version records it as an input) that is on hold because
 *    this one changed (hold.ts): "held" from the version it was written from, or "rewriting" from the current one
 *    while its agent's rewrite runs;
 * 2. else a run this document's router started that is still going and is not this document's own writer: "writing"
 *    from the version of the verdict that started it, when that is older than the current one;
 * 3. else a readable open document written from the current version while it is still in review: "written".
 *
 * Output: titles the viewer can read, names of agents and owners, version numbers. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { principalNames } from "./comments.js";
import { dependentsOf } from "./dependents.js";
import { documentHold } from "./hold.js";
import { TERMINAL_RUN_STATUSES } from "../host-status.js";
import { YOU, type StageFromFacts } from "../work/state.js";

/** How many documents written from this one are looked at (newest first). */
const STAGE_FROM_MAX = 20;
/** How many of this document's newest router jobs are looked at for a running next stage. */
const STAGE_FROM_JOBS = 10;
const OPEN = new Set(["in_review", "changes_requested"]);
const CLOSED = new Set(["approved", "rejected", "replaced", "archived"]);

/** The next stage written from another version of `documentId` (or from its current one while in review), or null. */
export async function stageFromOf(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
): Promise<StageFromFacts | null> {
  if (viewer.kind !== "principal" || viewer.shareLinkId !== undefined) return null;
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: {
      reviewState: true,
      agentId: true,
      set: { select: { agentId: true } },
      currentVersion: { select: { number: true } },
    },
  });
  const current = doc?.currentVersion?.number;
  if (!doc || current === undefined || !OPEN.has(doc.reviewState)) return null;
  const me = viewer.principalId;
  const ownerName = async (id: string) =>
    id === me ? YOU : ((await principalNames(db, [id])).get(id) ?? "Former member");

  // The documents written from it that the viewer can read, newest first.
  const ids = await dependentsOf(db, documentId, STAGE_FROM_MAX);
  const deps = ids.length
    ? await db.document.findMany({
        where: { id: { in: ids } },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          title: true,
          ownerId: true,
          reviewState: true,
          currentVersion: { select: { inputVersions: true } },
        },
      })
    : [];
  const readable: typeof deps = [];
  for (const d of deps) if ((await documentAccess(db, d.id, viewer)) !== "none") readable.push(d);

  // 1. On hold because this one changed: held from the version it was written from, or rewriting from this one.
  for (const d of readable) {
    const hold = await documentHold(db, d.id);
    const input = hold?.inputs.find((i) => i.id === documentId);
    if (!hold || !input) continue;
    const owner = await ownerName(d.ownerId);
    if (hold.rewriting)
      return { title: d.title, agent: hold.rewriting.name, owner, from: current, status: "rewriting" };
    return { title: d.title, agent: hold.agentName, owner, from: input.from, status: "held" };
  }

  // 2. A run its router started from an older version, still going (not this document's own writer).
  const events = await db.documentReviewEvent.findMany({
    where: { documentId, versionNumber: { lt: current } },
    select: { id: true, versionNumber: true },
  });
  if (events.length) {
    const jobs = await db.reviewJob.findMany({
      where: { reviewEventId: { in: events.map((e) => e.id) }, routerRunId: { not: null } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: STAGE_FROM_JOBS,
      select: { reviewEventId: true, routerRunId: true },
    });
    const writers = new Set([doc.agentId, doc.set?.agentId].filter((x): x is string => !!x));
    for (const j of jobs) {
      const child = await db.run.findFirst({
        where: {
          parentRunId: j.routerRunId!,
          status: { notIn: [...TERMINAL_RUN_STATUSES] },
          ...(writers.size ? { agentId: { notIn: [...writers] } } : {}),
        },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        select: { startedAt: true, agent: { select: { name: true } } },
      });
      if (!child) continue;
      const from = events.find((e) => e.id === j.reviewEventId)!.versionNumber;
      return { title: null, agent: child.agent.name, owner: null, from, status: "writing" };
    }
  }

  // 3. Written from this very version while it is still in review.
  for (const d of readable) {
    if (CLOSED.has(d.reviewState)) continue;
    const recorded = d.currentVersion?.inputVersions;
    const at =
      recorded && typeof recorded === "object" && !Array.isArray(recorded)
        ? (recorded as Record<string, unknown>)[documentId]
        : undefined;
    if (at !== current) continue;
    return { title: d.title, agent: null, owner: await ownerName(d.ownerId), from: current, status: "written" };
  }
  return null;
}
