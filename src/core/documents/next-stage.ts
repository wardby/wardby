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
import type { PrismaClient, RunStatus } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { setInputIds } from "./set-inputs.js";
import { reviewedDocumentOf } from "./started-from.js";

export interface StageAfter {
  setId: string;
  documentId: string;
  title: string;
}

type Db = Pick<PrismaClient, "document" | "documentSet" | "reviewJob" | "run">;

/** How many router runs of one document's jobs are followed (a loop that rewrote many times). */
const ROUTER_RUNS_MAX = 50;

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
  // A set holding only status pages is a run's progress note, never a stage (final review I8).
  const statusOnly = new Set<string>();
  if (made.length) {
    const ids = made.map((m) => m.id);
    const withStatus = await db.document.findMany({
      where: { setId: { in: ids }, statusPage: true },
      select: { setId: true },
      distinct: ["setId"],
    });
    const withWork = new Set(
      (
        await db.document.findMany({
          where: { setId: { in: ids }, statusPage: false },
          select: { setId: true },
          distinct: ["setId"],
        })
      ).map((d) => d.setId),
    );
    for (const d of withStatus) if (d.setId && !withWork.has(d.setId)) statusOnly.add(d.setId);
  }
  const rank = new Map(routerRunIds.map((r, i) => [r, i]));
  return made
    .filter((m) => !statusOnly.has(m.id))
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

/** The project a brief started that still runs (#721 critic check G4): its live first stages, and its label. */
export interface BriefLiveProject {
  /** The first stage's label (its set's stage label, else its reviewed document's title), or "the work". */
  label: string;
  /** The first-stage sets its router started that are neither stopped nor done (a parked one still counts). */
  setIds: string[];
  /** An agent its router started is still pending or running. */
  running: boolean;
  /** Those runs (the agents its router started still going), for Start over to stop. */
  runningRunIds: string[];
}

/** Work states a project is still running in: none (live) or parked (paused, not ended). */
const PROJECT_LIVE = new Set<string | null>([null, "parked"]);

/**
 * Whether the work a brief's router started is still running (#721 critic check G4): a first stage it started is
 * not stopped or done, or an agent it started is still going. While it is, finishing the brief again asks its owner
 * to keep that project or stop it and start over; the routing hook never starts a second one beside it. Null when
 * the brief was never routed, its router started nothing, or that project ended.
 */
export async function briefLiveProject(db: Db, briefId: string): Promise<BriefLiveProject | null> {
  const runs = await routerRunsOf(db, briefId, null);
  if (runs.length === 0) return null;
  const started = await setsStartedBy(db, runs);
  const sets = started.length
    ? await db.documentSet.findMany({
        where: { id: { in: started.map((x) => x.setId) } },
        select: { id: true, workState: true, stage: true },
      })
    : [];
  // A set nothing was written in yet is no stage: while its agent writes, `running` says the work is going.
  const written = new Set(
    sets.length
      ? (
          await db.document.findMany({
            where: { setId: { in: sets.map((x) => x.id) }, statusPage: false },
            select: { setId: true },
            distinct: ["setId"],
          })
        ).map((d) => d.setId)
      : [],
  );
  const byId = new Map(sets.map((x) => [x.id, x]));
  const live = started.flatMap((x) => {
    const set = byId.get(x.setId);
    return set && written.has(set.id) && PROJECT_LIVE.has(set.workState) ? [set] : [];
  });
  const runningRunIds = (
    await db.run.findMany({ where: { parentRunId: { in: runs }, status: { in: RUNNING_RUN } }, select: { id: true } })
  ).map((r) => r.id);
  const running = runningRunIds.length > 0;
  if (live.length === 0 && !running) return null;
  const first = live[0];
  const label = first
    ? (first.stage ?? (await reviewedDocumentOf(db, first.id))?.title ?? BRIEF_WORK_LABEL)
    : BRIEF_WORK_LABEL;
  return { label, setIds: [...new Set(live.map((x) => x.id))], running, runningRunIds };
}

/** Where an edit of a handed-off brief lands (#721 R8-4): the stage it holds, by label, and its reviewed document. */
export interface BriefEditLanding {
  /** The stage's label: its set's stage label, else its reviewed document's title; "the work" before any stage. */
  label: string;
  setId: string | null;
  documentId: string | null;
}

const OPEN_FOR_EDIT = new Set(["draft", "in_review", "changes_requested"]);
const RUNNING_RUN: RunStatus[] = ["pending", "running"];
/** The label of the work an edit lands on before any stage exists. */
export const BRIEF_WORK_LABEL = "the work";

/**
 * Where a new version of a handed-off brief lands (#721 R8-4), the one rule the routing hook (no second project), the
 * brief's words and Finish button, and the held stage's choices read. Its newest live first stage (not parked, stopped
 * or done) whose reviewed document is still open (draft, in review, changes requested) and was written from the brief
 * (the brief is among its set's inputs): that stage goes on hold for the new version, and its owner chooses there to
 * redo it or keep it. Before any stage exists, an agent its router started that is still running: its work is built
 * from the old version, and holds when it is submitted. Otherwise null: nothing could hold the edit (the stage was
 * approved, declined, parked, or the project ended), so a finish routes as before and the router is told what it
 * already started.
 */
export async function briefEditLanding(
  db: Db & Pick<PrismaClient, "documentFile">,
  briefId: string,
): Promise<BriefEditLanding | null> {
  const runs = await routerRunsOf(db, briefId, null);
  if (runs.length === 0) return null;
  const running = async () =>
    (await db.run.count({ where: { parentRunId: { in: runs }, status: { in: RUNNING_RUN } } })) > 0;
  const started = await setsStartedBy(db, runs);
  if (started.length === 0)
    return (await running()) ? { label: BRIEF_WORK_LABEL, setId: null, documentId: null } : null;
  const sets = await db.documentSet.findMany({
    where: { id: { in: started.map((x) => x.setId) } },
    select: { id: true, workState: true, stage: true },
  });
  const byId = new Map(sets.map((x) => [x.id, x]));
  const first = started.map((x) => byId.get(x.setId)).find((x) => x && x.workState === null);
  if (!first) return null;
  const reviewed = await reviewedDocumentOf(db, first.id);
  if (!reviewed)
    return (await running()) ? { label: first.stage ?? BRIEF_WORK_LABEL, setId: first.id, documentId: null } : null;
  const doc = await db.document.findUnique({ where: { id: reviewed.id }, select: { reviewState: true } });
  if (!doc || !OPEN_FOR_EDIT.has(doc.reviewState)) return null;
  // A draft is never held (final review I6): it lands only while an agent the router started may still submit it.
  if (doc.reviewState === "draft" && !(await running())) return null;
  const members = (await db.document.findMany({ where: { setId: first.id }, select: { id: true } })).map((m) => m.id);
  if (!(await setInputIds(db, members)).includes(briefId)) return null;
  return { label: first.stage ?? reviewed.title, setId: first.id, documentId: reviewed.id };
}
