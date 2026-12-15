import type { PrismaClient } from "#prisma";
import { LIVE_AGENT } from "../live-agent.js";

/** The marker for an agent working on (or failed on) a set or a child ticket; derived below (workingOnSets, workingOnItems). */
export interface WorkingMark {
  agentName: string;
  startedAt: Date;
  status: "starting" | "working" | "failed";
}

const MAX_DEPTH = 32;

interface RunRow {
  id: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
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
export async function workingOnSets(db: PrismaClient, setIds: string[]): Promise<Map<string, WorkingMark>> {
  const out = new Map<string, WorkingMark>();
  if (setIds.length === 0) return out;

  const docs = await db.document.findMany({
    where: { setId: { in: setIds } },
    select: { id: true, setId: true, updatedAt: true },
  });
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

  // One query per level, walking down the run tree.
  let frontier = [...setsOfRun.keys()];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const children = await db.run.findMany({
      where: { parentRunId: { in: frontier } },
      select: { id: true, parentRunId: true },
    });
    const next: string[] = [];
    for (const c of children) {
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
    select: { id: true, status: true, startedAt: true, finishedAt: true, agent: { select: { name: true } } },
  });
  const bySet = new Map<string, RunRow[]>();
  for (const r of runs) {
    for (const s of setsOfRun.get(r.id) ?? []) bySet.set(s, [...(bySet.get(s) ?? []), r]);
  }
  for (const [setId, rows] of bySet) {
    const live = newest(rows.filter(isLive));
    if (live) {
      out.set(setId, liveMark(live));
      continue;
    }
    const last = newest(rows);
    const changed = lastChange.get(setId);
    if (last && last.status === "failed" && (!changed || (last.finishedAt ?? last.startedAt) > changed)) {
      out.set(setId, { agentName: last.agent.name, startedAt: last.startedAt, status: "failed" });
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
 * The documents a live run is writing, per set (the side bar's pulsing rows, work/projects.ts projectParts): the
 * set's documents a live run wrote a version of, and those whose review a live run, or a run above it, routes (a
 * revision has written nothing yet). A soft-deleted agent's runs count for nothing. Ids only; sets with none are
 * absent.
 */
export async function writingDocuments(db: PrismaClient, setIds: string[]): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (setIds.length === 0) return out;
  const docs = await db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true, setId: true } });
  const setOfDoc = new Map(docs.flatMap((d) => (d.setId ? [[d.id, d.setId] as const] : [])));
  if (setOfDoc.size === 0) return out;
  const docIds = [...setOfDoc.keys()];
  // run id -> documents it writes (its own versions) or routes (passed down to the runs below it)
  const own = new Map<string, Set<string>>();
  const routed = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, runId: string | null, documentId: string | null) => {
    if (!runId || !documentId) return;
    let s = map.get(runId);
    if (!s) map.set(runId, (s = new Set()));
    s.add(documentId);
  };
  const [versions, jobs] = await Promise.all([
    db.documentVersion.findMany({
      where: { documentId: { in: docIds }, runId: { not: null } },
      distinct: ["documentId", "runId"],
      select: { documentId: true, runId: true },
    }),
    db.reviewJob.findMany({
      where: { routerRunId: { not: null }, documentId: { in: docIds } },
      select: { documentId: true, routerRunId: true },
    }),
  ]);
  for (const v of versions) add(own, v.runId, v.documentId);
  for (const j of jobs) add(routed, j.routerRunId, j.documentId);

  // Routed documents pass down the run tree, one query per level.
  let frontier = [...routed.keys()];
  for (let depth = 0; depth < MAX_DEPTH && frontier.length > 0; depth++) {
    const children = await db.run.findMany({
      where: { parentRunId: { in: frontier } },
      select: { id: true, parentRunId: true },
    });
    const next: string[] = [];
    for (const c of children) {
      const before = routed.get(c.id)?.size ?? 0;
      for (const d of routed.get(c.parentRunId as string) ?? []) add(routed, c.id, d);
      if ((routed.get(c.id)?.size ?? 0) > before) next.push(c.id);
    }
    frontier = next;
  }
  const candidates = [...new Set([...own.keys(), ...routed.keys()])];
  if (candidates.length === 0) return out;
  const live = await db.run.findMany({
    where: { id: { in: candidates }, status: { in: ["pending", "running"] }, agent: LIVE_AGENT },
    select: { id: true },
  });
  for (const r of live) {
    for (const d of [...(own.get(r.id) ?? []), ...(routed.get(r.id) ?? [])]) {
      const setId = setOfDoc.get(d) as string;
      let s = out.get(setId);
      if (!s) out.set(setId, (s = new Set()));
      s.add(d);
    }
  }
  return out;
}
