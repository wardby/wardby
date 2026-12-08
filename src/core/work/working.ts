import type { PrismaClient } from "#prisma";
import { LIVE_AGENT } from "../live-agent.js";

/** The marker for an agent working on (or failed on) a set or a child ticket; derived below (workingOnSets, workingOnItems). */
export interface WorkingMark {
  agentName: string;
  startedAt: Date;
  status: "starting" | "working" | "failed";
  /**
   * What the live work is, read from the run tree rather than names (#721 CG), on a live set mark only. `deciding`:
   * the live run is a router run of the set's review jobs itself. `next`: a run below a router run, named by the agent
   * the router started (its top-level run below the router, never a subagent of it, with that run's start time);
   * `published` once that run or one below it has written a document version (the next document exists). `revising`:
   * work below a run that wrote the set's own documents, named by that top-level run.
   */
  stage?: { kind: "deciding" | "next" | "revising"; agentName: string; startedAt: Date; published: boolean };
  /**
   * The router has not started yet: the last verdict's settle minute (settle.ts "settling"). Still the router's
   * (stage "deciding" for the lists), but every surface says it starts in about a minute (#721 R15 1.7, 2.1), as the
   * Review panel does, never "Choosing what starts next…" before it has.
   */
  settling?: true;
}

const MAX_DEPTH = 32;

interface RunRow {
  id: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  agentId?: string;
  agent: { name: string };
}

const isLive = (r: RunRow) => r.status === "pending" || r.status === "running";
const newest = (rows: RunRow[]) =>
  rows.reduce<RunRow | undefined>((a, r) => (!a || r.startedAt > a.startedAt ? r : a), undefined);
// A pending run has a startedAt (set when the row is created), so it is used as is.
const liveMark = (r: RunRow): WorkingMark => ({
  agentName: r.agent.name,
  startedAt: r.startedAt,
  status: r.status === "pending" ? "starting" : "working",
});

/**
 * Which agent is working on each set (work index spec §2c). A set's candidate runs are the runs that wrote its
 * documents, the router runs of its review jobs, and every run below those. The newest live run wins; with none
 * live, a newest run that failed after the set's last document change shows as "failed". Sets with neither are
 * absent. A soft-deleted agent's runs count for nothing. Only the agent's name, the start time and the status leave
 * here.
 */
export async function workingOnSets(db: PrismaClient, asked: string[]): Promise<Map<string, WorkingMark>> {
  const out = await liveOnSets(db, asked);
  // A set with no live run whose router is about to decide (#721 R6-2): read as its router deciding.
  for (const [setId, mark] of await routerPendingOnSets(db, asked)) {
    const had = out.get(setId);
    if (!had || had.status === "failed") out.set(setId, mark);
  }
  return out;
}

/**
 * The outcomes of a review job whose router has not decided yet and will (#721 R6-2): the last verdict waiting out its
 * settle window (settle.ts, "settling" or taken by the leader, "settle_leased"), a router run being started
 * ("starting", swept after a crash by queue.ts), and one queued behind the set's running router run ("queued").
 */
export const ROUTER_PENDING_OUTCOMES: readonly string[] = ["settling", "settle_leased", "starting", "queued"];

/**
 * The sets among `asked` whose router is about to decide what starts next (#721 R6-2): a review job of the set (or of
 * a document in it) with a pending outcome (ROUTER_PENDING_OUTCOMES), its router a live agent, and its work active
 * (a parked, stopped or finished set, or one whose issue is, starts nothing: work-state.ts routedStartRefused). Each
 * reads as that router deciding since the job was made, status "starting": in the minute between the last verdict
 * and the router's run, the work is in progress (Active, an open project, Your projects in progress), never Finished.
 * Names and times only.
 */
export async function routerPendingOnSets(db: PrismaClient, asked: string[]): Promise<Map<string, WorkingMark>> {
  const out = new Map<string, WorkingMark>();
  if (asked.length === 0) return out;
  const active = (
    await db.documentSet.findMany({ where: { id: { in: asked }, workState: null }, select: { id: true } })
  ).map((x) => x.id);
  if (active.length === 0) return out;
  const heldByIssue = new Set(
    (
      await db.workIssueLink.findMany({
        where: { setId: { in: active }, detachedAt: null, workItem: { workState: { not: null } } },
        select: { setId: true },
      })
    ).flatMap((l) => (l.setId ? [l.setId] : [])),
  );
  const setIds = active.filter((id) => !heldByIssue.has(id));
  if (setIds.length === 0) return out;
  const docs = await db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true, setId: true } });
  const setOfDoc = new Map(docs.map((d) => [d.id, d.setId as string]));
  const jobs = await db.reviewJob.findMany({
    where: {
      outcome: { in: [...ROUTER_PENDING_OUTCOMES] },
      OR: [{ setId: { in: setIds } }, ...(docs.length ? [{ documentId: { in: docs.map((d) => d.id) } }] : [])],
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { setId: true, documentId: true, routerAgentId: true, createdAt: true, outcome: true },
  });
  if (jobs.length === 0) return out;
  const routers = new Map(
    (
      await db.agent.findMany({
        where: { id: { in: [...new Set(jobs.map((j) => j.routerAgentId))] }, ...LIVE_AGENT },
        select: { id: true, name: true },
      })
    ).map((a) => [a.id, a.name]),
  );
  for (const j of jobs) {
    const setId = j.setId && setIds.includes(j.setId) ? j.setId : j.documentId ? setOfDoc.get(j.documentId) : undefined;
    const name = routers.get(j.routerAgentId);
    // The oldest pending job of the set: how long its router has been about to decide.
    if (!setId || !name || out.has(setId)) continue;
    out.set(setId, {
      agentName: name,
      startedAt: j.createdAt,
      status: "starting",
      stage: { kind: "deciding", agentName: name, startedAt: j.createdAt, published: false },
      ...(j.outcome === "settling" ? { settling: true as const } : {}),
    });
  }
  return out;
}

/**
 * The marks of live and failed runs only (workingOnSets, before a pending router decision is added). For a check that
 * must not count a router still about to decide as work under way (review-round.ts changesWaitingDocs: that minute is
 * still the router's, so a sent-back document waits).
 */
export async function liveOnSets(db: PrismaClient, asked: string[]): Promise<Map<string, WorkingMark>> {
  const out = new Map<string, WorkingMark>();
  if (asked.length === 0) return out;
  // Stopped or done work has no agent at work (#721): the router told of the stop, or a run that could not be
  // stopped, can start and write nothing there (work-state.ts), so it never reads "<router> working" or "writing".
  const ended = new Set(
    (
      await db.documentSet.findMany({
        where: { id: { in: asked }, workState: { in: ["stopped", "completed"] } },
        select: { id: true },
      })
    ).map((x) => x.id),
  );
  // A set with no state of its own whose issue was stopped or marked done (one the stopper could not write, #721 M4)
  // reads as its issue does (work-state.ts workStateOf: the set's own state, else its issue's).
  const ownState = new Set(
    (
      await db.documentSet.findMany({
        where: { id: { in: asked.filter((id) => !ended.has(id)) }, workState: { not: null } },
        select: { id: true },
      })
    ).map((x) => x.id),
  );
  const byIssue = await db.workIssueLink.findMany({
    where: {
      setId: { in: asked.filter((id) => !ended.has(id) && !ownState.has(id)) },
      detachedAt: null,
      workItem: { workState: { in: ["stopped", "completed"] } },
    },
    select: { setId: true },
  });
  for (const l of byIssue) if (l.setId) ended.add(l.setId);
  const setIds = asked.filter((id) => !ended.has(id));
  if (setIds.length === 0) return out;

  const [docs, setRows] = await Promise.all([
    db.document.findMany({
      where: { setId: { in: setIds } },
      select: { id: true, setId: true, updatedAt: true, agentId: true },
    }),
    db.documentSet.findMany({ where: { id: { in: setIds } }, select: { id: true, agentId: true } }),
  ]);
  // The agents that write each set (its own and its documents'): one the router starts revises it (#721 R15 SC1), the
  // same test as routerDecisionOf's `writesThis`, until it writes into another set.
  const writersOf = new Map<string, Set<string>>(setRows.map((x) => [x.id, new Set(x.agentId ? [x.agentId] : [])]));
  for (const d of docs) if (d.setId && d.agentId) writersOf.get(d.setId)?.add(d.agentId);
  const setOfDoc = new Map<string, string>();
  const lastChange = new Map<string, Date>();
  for (const d of docs) {
    if (!d.setId) continue;
    setOfDoc.set(d.id, d.setId);
    const prev = lastChange.get(d.setId);
    if (!prev || d.updatedAt > prev) lastChange.set(d.setId, d.updatedAt);
  }

  // run id -> sets it counts toward
  const setsOfRun = new Map<string, Set<string>>();
  const add = (runId: string | null, setId: string | undefined) => {
    if (!runId || !setId) return;
    let s = setsOfRun.get(runId);
    if (!s) setsOfRun.set(runId, (s = new Set()));
    s.add(setId);
  };
  const docIds = [...setOfDoc.keys()];
  const [versions, jobs] = await Promise.all([
    docIds.length
      ? db.documentVersion.findMany({
          where: { documentId: { in: docIds }, runId: { not: null } },
          select: { documentId: true, runId: true },
        })
      : [],
    db.reviewJob.findMany({
      where: {
        routerRunId: { not: null },
        OR: [{ setId: { in: setIds } }, ...(docIds.length ? [{ documentId: { in: docIds } }] : [])],
      },
      select: { setId: true, documentId: true, routerRunId: true },
    }),
  ]);
  for (const v of versions) add(v.runId, setOfDoc.get(v.documentId));
  for (const j of jobs) {
    if (j.setId && setIds.includes(j.setId)) add(j.routerRunId, j.setId);
    if (j.documentId) add(j.routerRunId, setOfDoc.get(j.documentId));
  }

  // The router runs of the sets' review jobs (a live one is the router deciding), and each run's parent in the tree.
  const routerRuns = new Set(jobs.flatMap((j) => (j.routerRunId ? [j.routerRunId] : [])));
  // The sets each run counts toward on its own (it wrote a version there, or is a set's router run), before the
  // tree walk adds its ancestors' sets: a run started by one set's router can be another set's writer in this call.
  const directSets = new Map([...setsOfRun].map(([id, sets]) => [id, new Set(sets)]));
  const parentOf = new Map<string, string>();
  // One query per level, walking down the run tree.
  let frontier = [...setsOfRun.keys()];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const children = await db.run.findMany({
      where: { parentRunId: { in: frontier } },
      select: { id: true, parentRunId: true },
    });
    const next: string[] = [];
    for (const c of children) {
      if (c.parentRunId) parentOf.set(c.id, c.parentRunId);
      const before = setsOfRun.get(c.id)?.size ?? 0;
      for (const s of setsOfRun.get(c.parentRunId as string) ?? []) add(c.id, s);
      if ((setsOfRun.get(c.id)?.size ?? 0) > before) next.push(c.id);
    }
    frontier = next;
  }
  if (setsOfRun.size === 0) return out;

  // A soft-deleted agent's runs give no mark (live-agent.ts: it does not exist for any caller).
  const runs = await db.run.findMany({
    where: { id: { in: [...setsOfRun.keys()] }, agent: LIVE_AGENT },
    select: {
      id: true,
      status: true,
      startedAt: true,
      finishedAt: true,
      agentId: true,
      agent: { select: { name: true } },
    },
  });
  const runById = new Map(runs.map((r) => [r.id, r]));
  /** The path from the top of the live run's tree (as loaded) down to it: [top, …, live]. */
  const pathTo = (id: string): string[] => {
    const path = [id];
    for (let at = parentOf.get(id); at && path.length <= MAX_DEPTH && !path.includes(at); at = parentOf.get(at))
      path.unshift(at);
    return path;
  };
  const counts = (runId: string, setId: string) => directSets.get(runId)?.has(setId) === true;
  const childrenOf = new Map<string, string[]>();
  for (const [child, parent] of parentOf) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), child]);
  /**
   * What the set's live run is doing: walk up to the set's router run, if any. The router itself is deciding; the
   * agent it started (the top-level run below it) writes the next stage, or revises when it has written into this set.
   * With no router above it, the set's own topmost writer run is revising.
   */
  const stageOf = (live: RunRow, setId: string): { named: RunRow; kind: "deciding" | "next" | "revising" } => {
    const path = pathTo(live.id);
    const r = path.findIndex((id) => routerRuns.has(id) && counts(id, setId));
    // The router's own run is the live one. Once it started an agent it is not deciding any more, even while its run
    // is still ending: the same fact the Routing log reads (state.ts routerDecisionOf, #721 R15 2.1). Its newest
    // started agent is the stage.
    const startedId =
      r === path.length - 1
        ? newest((childrenOf.get(live.id) ?? []).flatMap((id) => runById.get(id) ?? []))?.id
        : undefined;
    if (r === path.length - 1 && !startedId) return { named: live, kind: "deciding" };
    if (r >= 0) {
      const namedId = startedId ?? path[r + 1];
      return { named: runById.get(namedId) ?? live, kind: counts(namedId, setId) ? "revising" : "next" };
    }
    const writer = path.find((id) => counts(id, setId)) ?? live.id;
    return { named: runById.get(writer) ?? live, kind: "revising" };
  };
  const subtree = (id: string): string[] => {
    const out = [id];
    for (let i = 0; i < out.length && out.length < 10_000; i++) out.push(...(childrenOf.get(out[i]) ?? []));
    return out;
  };
  const bySet = new Map<string, RunRow[]>();
  for (const r of runs) {
    for (const s of setsOfRun.get(r.id) ?? []) bySet.set(s, [...(bySet.get(s) ?? []), r]);
  }
  const nextRuns = new Map<string, string[]>();
  // Sets whose started agent is their own writer: revising, unless it has written into another set (moved on).
  const writerStarted = new Set<string>();
  for (const [setId, rows] of bySet) {
    const live = newest(rows.filter(isLive));
    if (live) {
      const { named, kind } = stageOf(live, setId);
      out.set(setId, {
        ...liveMark(live),
        stage: { kind, agentName: named.agent.name, startedAt: named.startedAt, published: false },
      });
      if (kind === "next") nextRuns.set(setId, subtree(named.id));
      if (kind === "next" && named.agentId && writersOf.get(setId)?.has(named.agentId)) writerStarted.add(setId);
      continue;
    }
    const last = newest(rows);
    const changed = lastChange.get(setId);
    if (last && last.status === "failed" && (!changed || (last.finishedAt ?? last.startedAt) > changed)) {
      out.set(setId, { agentName: last.agent.name, startedAt: last.startedAt, status: "failed" });
    }
  }
  // The next document exists once the started agent (or a run below it) has written a document version.
  const allNext = [...new Set([...nextRuns.values()].flat())];
  if (allNext.length) {
    const wrote = new Set(
      (
        await db.documentVersion.findMany({
          where: { runId: { in: allNext } },
          distinct: ["runId"],
          select: { runId: true },
        })
      ).map((v) => v.runId),
    );
    for (const [setId, ids] of nextRuns) {
      const mark = out.get(setId);
      if (mark?.stage && ids.some((id) => wrote.has(id))) mark.stage.published = true;
    }
  }
  // The set's own writer, started by its router, that has written nowhere else: it revises this set (sent back), as the
  // Routing log says, never "writing the next stage".
  for (const setId of writerStarted) {
    const mark = out.get(setId);
    if (mark?.stage && !mark.stage.published) {
      mark.stage.kind = "revising";
      nextRuns.delete(setId);
    }
  }
  return out;
}

/**
 * The sets a run is a candidate for in workingOnSets, worked out from the run's side: the sets of the documents a
 * version of which this run or a run above it wrote, and of the review jobs this run or a run above it routes.
 * The work index's live stream asks this per run event (work-events.ts), so it reads one row per ancestor and two
 * indexed queries. Ids only.
 */
export async function setsWorkedOnByRun(db: PrismaClient, runId: string): Promise<string[]> {
  const chain: string[] = [];
  let at: string | null = runId;
  for (let depth = 0; depth <= MAX_DEPTH && at && !chain.includes(at); depth++) {
    chain.push(at);
    const row: { parentRunId: string | null } | null = await db.run.findUnique({
      where: { id: at },
      select: { parentRunId: true },
    });
    at = row?.parentRunId ?? null;
  }
  const [versions, jobs] = await Promise.all([
    db.documentVersion.findMany({
      where: { runId: { in: chain } },
      distinct: ["documentId"],
      select: { document: { select: { setId: true } } },
    }),
    db.reviewJob.findMany({ where: { routerRunId: { in: chain } }, select: { setId: true, documentId: true } }),
  ]);
  const out = new Set<string>();
  for (const v of versions) if (v.document.setId) out.add(v.document.setId);
  for (const j of jobs) if (j.setId) out.add(j.setId);
  const jobDocs = jobs.flatMap((j) => (j.documentId ? [j.documentId] : []));
  if (jobDocs.length) {
    const docs = await db.document.findMany({ where: { id: { in: jobDocs } }, select: { setId: true } });
    for (const d of docs) if (d.setId) out.add(d.setId);
  }
  return [...out];
}

/**
 * Which agent is working on each ticket: the newest live run attributed to it (any attribution source), of a live
 * agent.
 */
export async function workingOnItems(db: PrismaClient, workItemIds: string[]): Promise<Map<string, WorkingMark>> {
  const out = new Map<string, WorkingMark>();
  if (workItemIds.length === 0) return out;
  const rows = await db.runAttribution.findMany({
    where: { workItemId: { in: workItemIds }, run: { status: { in: ["pending", "running"] }, agent: LIVE_AGENT } },
    select: {
      workItemId: true,
      run: { select: { id: true, status: true, startedAt: true, finishedAt: true, agent: { select: { name: true } } } },
    },
  });
  const best = new Map<string, RunRow>();
  for (const r of rows) {
    const cur = best.get(r.workItemId);
    if (!cur || r.run.startedAt > cur.startedAt) best.set(r.workItemId, r.run);
  }
  for (const [id, run] of best) out.set(id, liveMark(run));
  return out;
}

/**
 * The agent still writing a next stage that this set's router started (#721 I5): a run below one of the set's review
 * jobs' router runs, still going, that has written into another set or nothing yet. Marking the set done does not stop
 * it, so the Mark done dialog names it. Its agent's name, or null.
 */
export async function nextStageWriter(
  db: Pick<PrismaClient, "reviewJob" | "run">,
  setId: string,
): Promise<string | null> {
  const jobs = await db.reviewJob.findMany({
    where: { setId, routerRunId: { not: null } },
    select: { routerRunId: true },
  });
  let level = jobs.map((j) => j.routerRunId as string);
  for (let i = 0; level.length > 0 && i < 4; i++) {
    const rows = await db.run.findMany({
      where: { parentRunId: { in: level } },
      select: { id: true, status: true, agent: { select: { name: true } } },
    });
    const going = rows.find((r) => r.status === "pending" || r.status === "running");
    if (going) return going.agent.name;
    level = rows.map((r) => r.id);
  }
  return null;
}
