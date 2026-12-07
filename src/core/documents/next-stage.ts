/**
 * The stage after a document (#721 R8-1): what its router actually started, read from routing facts and never from
 * body links. A review job on the document, or on its set, names the router's run; the runs that run started (and
 * their own sub-runs) made or wrote into another set: that set is the next stage. Within it, the document people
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

type Db = Pick<PrismaClient, "document" | "documentSet" | "documentVersion" | "reviewJob" | "run">;

/** How many router runs of one document's jobs are followed (a loop that rewrote many times). */
const ROUTER_RUNS_MAX = 50;
const CLOSED_FOR_GOOD = ["archived", "replaced"];

/**
 * The sets started by the given router runs (runs below them, two levels: the agent the router started and its own
 * sub-runs), each with the time it was first made or written, oldest first. Sets in `exclude` are left out.
 */
export async function setsStartedBy(
  db: Db,
  routerRunIds: readonly string[],
  exclude: readonly string[] = [],
): Promise<{ setId: string; at: Date }[]> {
  if (routerRunIds.length === 0) return [];
  const children = await db.run.findMany({ where: { parentRunId: { in: [...routerRunIds] } }, select: { id: true } });
  const childIds = children.map((c) => c.id);
  if (childIds.length === 0) return [];
  const grandchildren = await db.run.findMany({ where: { parentRunId: { in: childIds } }, select: { id: true } });
  const runIds = [...childIds, ...grandchildren.map((g) => g.id)];
  const [made, written] = await Promise.all([
    db.documentSet.findMany({
      where: { createdByRunId: { in: runIds }, id: { notIn: [...exclude] } },
      select: { id: true, createdAt: true },
    }),
    db.documentVersion.findMany({
      where: { runId: { in: runIds }, document: { setId: { not: null, notIn: [...exclude] } } },
      select: { createdAt: true, document: { select: { setId: true } } },
    }),
  ]);
  const at = new Map<string, Date>();
  const note = (id: string, when: Date) => {
    const had = at.get(id);
    if (!had || when < had) at.set(id, when);
  };
  for (const m of made) note(m.id, m.createdAt);
  for (const v of written) if (v.document.setId) note(v.document.setId, v.createdAt);
  return [...at.entries()]
    .map(([setId, when]) => ({ setId, at: when }))
    .sort((a, b) => a.at.getTime() - b.at.getTime() || a.setId.localeCompare(b.setId));
}

/** The router runs of the review jobs on a document or its set (a combined job reads its leader's run). */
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

/** The document people review in a set: its oldest non-option document still standing. */
async function reviewedDocumentOf(db: Db, setId: string): Promise<{ id: string; title: string } | null> {
  return db.document.findFirst({
    where: { setId, option: null, reviewState: { notIn: CLOSED_FOR_GOOD } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, title: true },
  });
}

/**
 * Candidates, newest first: the document's own replacement in another set (a stage close's carry) leads, then each set
 * its router started, newest first, live ones before stopped ones.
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
  const ordered = [...started].reverse();
  for (const wantStopped of [false, true]) {
    for (const { setId } of ordered) {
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
