/**
 * The stage after a document (#721 R8-1): what its router actually started, read from routing facts and never from
 * body links. A review job on the document, or on its set, names the router's run; the runs that run started (and
 * their own sub-runs) made another set: that set is the next stage. Within it, the document people
 * review (option null), never a draft option. When several sets were started (a brief finished again, a stage redone),
 * the newest live one wins: a set that was stopped, or whose documents were all replaced or archived, gives way.
 *
 * Every surface that names what came next reads this one rule (the page's Next, the too-late line, the hold line), so
 * they cannot disagree. Ids and titles only: titles are stored text, shown as text by callers.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";

export interface StageAfter {
  setId: string;
  documentId: string;
  title: string;
}

type Db = Pick<PrismaClient, "document" | "documentSet" | "reviewJob" | "run">;

/** How many router runs of one document's jobs are followed (a loop that rewrote many times). */
const ROUTER_RUNS_MAX = 50;
const CLOSED_FOR_GOOD = ["archived", "replaced", "rejected"];
/** States of a document that went to review: preferred over a draft or scratch document of the same set. */
const REVIEWED = new Set(["in_review", "changes_requested", "approved", "finished"]);

/**
 * The sets started by the given router runs: the sets that runs below them made (two levels: the agent the router
 * started and its own sub-runs). Only sets those runs created count, never a set they merely wrote into: an earlier
 * stage rewritten on a send-back is not the stage after. Ordered as `routerRunIds` are given; within one router run,
 * oldest first, since the first set a run made is the stage it started. Sets in `exclude` are left out.
 */
export async function setsStartedBy(
  db: Db,
  routerRunIds: readonly string[],
  exclude: readonly string[] = [],
): Promise<{ setId: string; at: Date; routerRunId: string }[]> {
  if (routerRunIds.length === 0) return [];
  const children = await db.run.findMany({
    where: { parentRunId: { in: [...routerRunIds] } },
    select: { id: true, parentRunId: true },
  });
  if (children.length === 0) return [];
  const rootOf = new Map(children.map((c) => [c.id, c.parentRunId!]));
  const grandchildren = await db.run.findMany({
    where: { parentRunId: { in: [...rootOf.keys()] } },
    select: { id: true, parentRunId: true },
  });
  for (const g of grandchildren) rootOf.set(g.id, rootOf.get(g.parentRunId!)!);
  const made = await db.documentSet.findMany({
    where: { createdByRunId: { in: [...rootOf.keys()] }, id: { notIn: [...exclude] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, createdAt: true, createdByRunId: true },
  });
  const rank = new Map(routerRunIds.map((r, i) => [r, i]));
  return made
    .map((m) => ({ setId: m.id, at: m.createdAt, routerRunId: rootOf.get(m.createdByRunId!)! }))
    .sort((a, b) => rank.get(a.routerRunId)! - rank.get(b.routerRunId)!);
}

/**
 * The router runs of the review jobs on a document or its set, newest job first (a combined job reads its leader's
 * run).
 */
async function routerRunsOf(db: Db, documentId: string, setId: string | null): Promise<string[]> {
  const jobs = await db.reviewJob.findMany({
    where: { OR: [{ documentId }, ...(setId ? [{ setId }] : [])] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: ROUTER_RUNS_MAX,
    select: { routerRunId: true, combinedIntoId: true },
  });
  const leaders = [...new Set(jobs.flatMap((j) => (!j.routerRunId && j.combinedIntoId ? [j.combinedIntoId] : [])))];
  const leaderRun = new Map(
    leaders.length
      ? (await db.reviewJob.findMany({ where: { id: { in: leaders } }, select: { id: true, routerRunId: true } })).map(
          (l) => [l.id, l.routerRunId],
        )
      : [],
  );
  const runs = jobs.flatMap((j) => {
    const run = j.routerRunId ?? (j.combinedIntoId ? (leaderRun.get(j.combinedIntoId) ?? null) : null);
    return run ? [run] : [];
  });
  return [...new Set(runs)];
}

/**
 * The document people review in a set: its oldest non-option document in review or past it, else its oldest
 * non-option document still standing (never a rejected, replaced or archived one).
 */
async function reviewedDocumentOf(db: Db, setId: string): Promise<{ id: string; title: string } | null> {
  const docs = await db.document.findMany({
    where: { setId, option: null, reviewState: { notIn: CLOSED_FOR_GOOD } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, title: true, reviewState: true },
  });
  const pick = docs.find((d) => REVIEWED.has(d.reviewState)) ?? docs[0];
  return pick ? { id: pick.id, title: pick.title } : null;
}

/**
 * Candidates, newest first: the document's own replacement in another set (a stage close's carry) leads, then each set
 * its router started (newest router run first; within one run, the first set it made), live ones before stopped ones.
 */
async function candidates(db: Db, documentId: string): Promise<StageAfter[]> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { setId: true, replacedBy: { select: { id: true, title: true, setId: true } } },
  });
  if (!doc) return [];
  const out: StageAfter[] = [];
  const by = doc.replacedBy;
  if (by && by.setId && by.setId !== doc.setId) out.push({ setId: by.setId, documentId: by.id, title: by.title });
  const started = await setsStartedBy(db, await routerRunsOf(db, documentId, doc.setId), doc.setId ? [doc.setId] : []);
  if (started.length === 0) return out;
  const stopped = new Set(
    (
      await db.documentSet.findMany({
        where: { id: { in: started.map((x) => x.setId) }, workState: "stopped" },
        select: { id: true },
      })
    ).map((x) => x.id),
  );
  for (const wantStopped of [false, true]) {
    for (const { setId } of started) {
      if (stopped.has(setId) !== wantStopped) continue;
      const d = await reviewedDocumentOf(db, setId);
      if (d && !out.some((o) => o.documentId === d.id)) out.push({ setId, documentId: d.id, title: d.title });
    }
  }
  return out;
}

/** The stage after `documentId`, without an access check: for core callers that already decided access. */
export async function stageAfterUnchecked(db: Db, documentId: string): Promise<StageAfter | null> {
  return (await candidates(db, documentId))[0] ?? null;
}

/**
 * The stage after `documentId` that `viewer` reads, or null. A share-link visitor or an agent gets none: the chain of
 * a project is for its members.
 */
export async function stageAfter(
  db: Db & Parameters<typeof documentAccess>[0],
  documentId: string,
  viewer: Viewer,
): Promise<StageAfter | null> {
  if (viewer.kind !== "principal" || viewer.shareLinkId !== undefined) return null;
  const list = await candidates(db, documentId);
  const first = list[0];
  if (!first) return null;
  // The first candidate is the stage after; a viewer who can't read it gets nothing rather than a later one.
  return (await documentAccess(db, first.documentId, viewer)) === "none" ? null : first;
}

/**
 * Whether any router was ever asked about the document or its set (a review job on either). With none, the chain was
 * built by people and the stage after is read from links (the page's fallback); with any, routing facts decide.
 */
export async function routedEver(db: Db, documentId: string): Promise<boolean> {
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { setId: true } });
  if (!doc) return false;
  const job = await db.reviewJob.findFirst({
    where: { OR: [{ documentId }, ...(doc.setId ? [{ setId: doc.setId }] : [])] },
    select: { id: true },
  });
  return job !== null;
}

/**
 * Whether a brief's project is still going (#721 R8-4): a set its router started from any finish of it is neither
 * parked, stopped nor done (workState null) and still holds a document that is not archived. A new finish of a brief
 * whose project is going hands nothing on: the stages built on the earlier version go on hold (hold.ts) and its owner
 * chooses there to redo them from the new version or keep them. With no such set the finish routes as before.
 */
export async function briefProjectLive(db: Db, briefId: string): Promise<boolean> {
  const started = await setsStartedBy(db, await routerRunsOf(db, briefId, null));
  if (started.length === 0) return false;
  const live = await db.documentSet.findFirst({
    where: {
      id: { in: started.map((x) => x.setId) },
      workState: null,
      documents: { some: { reviewState: { not: "archived" } } },
    },
    select: { id: true },
  });
  return live !== null;
}
