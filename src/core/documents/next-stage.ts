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
import { REDO_REASON } from "./brief-addition-words.js";
import type { PrismaClient, RunStatus } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { REVIEWED, reviewedDocumentOf, startedFromOfSets } from "./started-from.js";

export interface StageAfter {
  setId: string;
  documentId: string;
  title: string;
}

type Db = Pick<PrismaClient, "document" | "documentSet" | "reviewJob" | "run" | "documentReviewEvent">;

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
async function candidates(db: Db, documentId: string, named = false): Promise<StageAfter[]> {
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
  const stoppedSets = await db.documentSet.findMany({
    where: { id: { in: started.map((x) => x.setId) }, workState: "stopped" },
    select: { id: true, workStateReason: true },
  });
  const stopped = new Set(stoppedSets.map((x) => x.id));
  // Named: a stage a redo stopped is being built again, so a page never names it as Next (critic round 12).
  const rebuilt = new Set(stoppedSets.filter((x) => x.workStateReason === REDO_REASON).map((x) => x.id));
  // Named (a page's Next): a stage whose agent is still writing it has no document to name yet unless one went to
  // review (critic round 10): its first draft is not the stage ("Next: Direction A" while the overview is still being
  // written). Unnamed (a reject window, a chain's label): the stage counts as started as soon as it has a document.
  const makers = await db.documentSet.findMany({
    where: { id: { in: started.map((x) => x.setId) } },
    select: { id: true, createdByRunId: true },
  });
  const runningMakers = new Set(
    (
      await db.run.findMany({
        where: {
          id: { in: makers.flatMap((m) => (m.createdByRunId ? [m.createdByRunId] : [])) },
          status: { in: RUNNING_RUN },
        },
        select: { id: true },
      })
    ).map((r) => r.id),
  );
  const writing = new Set(
    makers.filter((m) => m.createdByRunId && runningMakers.has(m.createdByRunId)).map((m) => m.id),
  );
  for (const wantStopped of [false, true]) {
    for (const { setId } of started) {
      // Named (a page's Next): never a stopped stage (#721 R15 1.9); a redo's stop was already left out (round 12).
      if (stopped.has(setId) !== wantStopped || (named && (rebuilt.has(setId) || stopped.has(setId)))) continue;
      const d = await reviewedDocumentOf(db, setId);
      if (!d || (named && writing.has(setId) && !REVIEWED.has(d.reviewState))) continue;
      if (!out.some((o) => o.documentId === d.id)) out.push({ setId, documentId: d.id, title: d.title });
    }
  }
  return out;
}

/** How many stages a brief's project is followed to its current one. */
const CHAIN_MAX = 20;

/** The newest stage of the chain that starts at `first`: each stage after the one before, until there is none. */
async function chainEnd(db: Db, first: StageAfter, named = false): Promise<StageAfter> {
  const seen = new Set([first.setId]);
  let current = first;
  for (let i = 0; i < CHAIN_MAX; i++) {
    const next = (await candidates(db, current.documentId, named))[0] ?? null;
    if (!next || seen.has(next.setId)) break;
    seen.add(next.setId);
    current = next;
  }
  return current;
}

/**
 * The current stage of the project a brief started (critic round 10): the stage after the brief, followed stage by
 * stage to the newest. A brief's page names this as Next, so it follows the work rather than staying on the first
 * stage. Null for a viewer who can't read it (as stageAfter), a share-link visitor or an agent.
 */
export async function briefCurrentStage(
  db: Db & Parameters<typeof documentAccess>[0],
  briefId: string,
  viewer: Viewer,
): Promise<StageAfter | null> {
  if (viewer.kind !== "principal" || viewer.shareLinkId !== undefined) return null;
  const first = (await candidates(db, briefId, true))[0];
  if (!first) return null;
  const end = await chainEnd(db, first, true);
  return (await documentAccess(db, end.documentId, viewer)) === "none" ? null : end;
}

/**
 * The new copy of a stage a redo stopped (critic round 12): the stage its router started again from the document it
 * was first started from, once written. Null before then, or for any other set.
 */
export async function rebuiltCopyOf(db: Db, setId: string): Promise<StageAfter | null> {
  const from = (await startedFromOfSets(db, [setId])).get(setId)?.[0];
  if (!from) return null;
  return (await candidates(db, from, true)).find((c) => c.setId !== setId) ?? null;
}

/**
 * The copy a stage replaced when its owner redid it (critic round 13): the stopped stage whose new copy is `setId`,
 * with the brief version it was built again from. The redo records brief_changed on the document the stage was
 * started from, naming the stopped stage (start-over.ts), so the new copy finds it there. Null for any other set.
 */
export async function rebuiltFromOf(
  db: Db,
  setId: string,
): Promise<{ setId: string; documentId: string; title: string; version: number } | null> {
  const from = (await startedFromOfSets(db, [setId])).get(setId)?.[0];
  if (!from) return null;
  const asks = await db.documentReviewEvent.findMany({
    where: { documentId: from, kind: "brief_changed" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { evidence: true },
  });
  for (const a of asks) {
    const e = a.evidence as Record<string, unknown> | null;
    const stopped = typeof e?.stageSetId === "string" ? e.stageSetId : null;
    if (!stopped || stopped === setId || typeof e?.version !== "number") continue;
    if ((await rebuiltCopyOf(db, stopped))?.setId !== setId) continue;
    const old = await reviewedDocumentOf(db, stopped);
    if (old) return { setId: stopped, documentId: old.id, title: old.title, version: e.version };
  }
  return null;
}

/** One stage of a brief's project, as the redo picker lists it (start-over.ts). */
export interface BriefStage extends StageAfter {
  /** Its set's stage label, else its reviewed document's title. */
  label: string;
  /**
   * The brief's version its reviewed document's current version was written from: the one it links, else the version
   * the brief's finish handed on before the stage was made. Null only when neither is known.
   */
  briefVersion: number | null;
}

/**
 * The stages of the project a brief started, first to current (the chain briefCurrentStage follows), each with its
 * label. Without an access check: for core callers that already decided access (the brief's owner).
 */
export async function briefStages(db: Db, briefId: string): Promise<BriefStage[]> {
  const out: StageAfter[] = [];
  const seen = new Set<string>();
  let next = (await candidates(db, briefId))[0] ?? null;
  for (let i = 0; next && !seen.has(next.setId) && i <= CHAIN_MAX; i++) {
    seen.add(next.setId);
    out.push(next);
    next = (await candidates(db, next.documentId))[0] ?? null;
  }
  if (out.length === 0) return [];
  const sets = await db.documentSet.findMany({
    where: { id: { in: out.map((s) => s.setId) } },
    select: { id: true, stage: true, createdAt: true },
  });
  const label = new Map(sets.map((x) => [x.id, x.stage]));
  // A stage that never links the brief was still written from the version its finish handed on (#721 R15 2.4): the
  // newest finish of the brief before the stage's set was made. Never "an earlier version" for want of a link.
  const finishes = await db.documentReviewEvent.findMany({
    where: { documentId: briefId, kind: "finished" },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true, versionNumber: true },
  });
  const made = new Map(sets.map((x) => [x.id, x.createdAt]));
  const handedOn = (setId: string): number | null => {
    const at = made.get(setId);
    const before = at ? finishes.filter((e) => e.createdAt <= at) : [];
    return before[before.length - 1]?.versionNumber ?? null;
  };
  const docs = await db.document.findMany({
    where: { id: { in: out.map((s) => s.documentId) } },
    select: { id: true, currentVersion: { select: { inputVersions: true } } },
  });
  const read = new Map(
    docs.map((d) => {
      const v = d.currentVersion?.inputVersions;
      const n = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>)[briefId] : undefined;
      return [d.id, typeof n === "number" ? n : null];
    }),
  );
  return out.map((s) => ({
    ...s,
    label: label.get(s.setId) ?? s.title,
    briefVersion: read.get(s.documentId) ?? handedOn(s.setId),
  }));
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
  const list = await candidates(db, documentId, true);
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
  /** The stage running now was stopped by a redo and is being built again from a new version of the brief. */
  rebuilding: boolean;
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
  // Named by the stage running now (critic round 10), not the first: the Critique once the Directions moved on to it.
  const first = live[0];
  const reviewed = first ? await reviewedDocumentOf(db, first.id) : null;
  const end =
    first && reviewed ? await chainEnd(db, { setId: first.id, documentId: reviewed.id, title: reviewed.title }) : null;
  const endSet = end
    ? await db.documentSet.findUnique({
        where: { id: end.setId },
        select: { stage: true, workState: true, workStateReason: true },
      })
    : null;
  const label = end ? (endSet?.stage ?? end.title) : BRIEF_WORK_LABEL;
  const rebuilding = endSet?.workState === "stopped" && endSet.workStateReason === REDO_REASON;
  return { label, setIds: [...new Set(live.map((x) => x.id))], running, runningRunIds, rebuilding };
}

const RUNNING_RUN: RunStatus[] = ["pending", "running"];

/**
 * The runs still going from these stages' routers (redo, start-over.ts): each router run that is going and each agent
 * it started that is.
 */
export async function stagesRunningRunIds(db: Db, stages: readonly StageAfter[]): Promise<string[]> {
  const routers = [...new Set((await Promise.all(stages.map((s) => routerRunsOf(db, s.documentId, s.setId)))).flat())];
  if (routers.length === 0) return [];
  const going = await db.run.findMany({
    where: { OR: [{ id: { in: routers } }, { parentRunId: { in: routers } }], status: { in: RUNNING_RUN } },
    select: { id: true },
  });
  return going.map((r) => r.id);
}
/** The label of the work an edit lands on before any stage exists. */
export const BRIEF_WORK_LABEL = "the work";
