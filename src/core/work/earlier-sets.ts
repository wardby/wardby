/**
 * What came before a set in the same work (work index spec §1 rule 3, §2a): its Inputs (the sets its documents link
 * to) and its origin sets (the sets whose review actions started the router run its work came from). One function,
 * earlierSetsOf, serves the project walk (chains.ts walkChains) and rule 3 (issue-links.ts), so the two cannot drift;
 * both apply the same join rule (sameWorkChain) and bounds (CHAIN_DEPTH, CHAIN_SETS). Inputs alone stay what the
 * Input changed flag, a document's Inputs list and the router's task read. Batched per call; nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import type { VersionContent } from "../documents/content.js";
import { linkedDocumentIds } from "../documents/set-inputs.js";

/** The Inputs chain walk's bounds (spec §1 rule 3). */
export const CHAIN_DEPTH = 10;
export const CHAIN_SETS = 50;

/** What decides whether two sets came from the same work: their router and their root review jobs. */
export interface ChainKey {
  routerAgentId: string | null;
  rootJobs?: ReadonlySet<string>;
}

/**
 * The Inputs chain's join rule (spec §1 rule 3), shared by rule 3 here and the project walk (chains.ts walkChains):
 * the same router (both set and equal), or work under the same root review-job chain.
 */
export function sameWorkChain(a: ChainKey, b: ChainKey): boolean {
  if (a.routerAgentId && a.routerAgentId === b.routerAgentId) return true;
  return !!a.rootJobs && !!b.rootJobs && [...a.rootJobs].some((x) => b.rootJobs!.has(x));
}

/** Whether a set can be in a chain at all: it has a router, or root review jobs. */
export const inSomeChain = (k: ChainKey): boolean => !!k.routerAgentId || !!k.rootJobs;

/** A Map bounded to `max` entries: a read refreshes an entry, and the least recently used goes first. */
export class LruMap<K, V> {
  private readonly map = new Map<K, V>();
  constructor(readonly max: number) {}
  get(key: K): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }
  set(key: K, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as K);
  }
  get size(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
}

/** How many document versions' links are kept in process. */
export const VERSION_INPUTS_CACHE_MAX = 5000;
/**
 * The document ids each version links to, by version id. Versions never change once written, so an entry is never
 * stale; this keeps every index request from reading every set's content again.
 */
const versionInputs = new LruMap<string, string[]>(VERSION_INPUTS_CACHE_MAX);

/** Empties the version cache (tests). */
export function resetVersionInputsCache(): void {
  versionInputs.clear();
}

/** The links of these versions, from the cache, reading the content of only the versions it does not hold. */
async function linksOfVersions(
  db: Pick<PrismaClient, "documentVersion" | "documentFile">,
  versions: readonly { id: string; format: string }[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const missing: { id: string; format: string }[] = [];
  for (const v of versions) {
    const hit = versionInputs.get(v.id);
    if (hit) out.set(v.id, hit);
    else missing.push(v);
  }
  const markdownIds = missing.filter((v) => v.format === "markdown").map((v) => v.id);
  // A design's links are in its HTML board files: one query for every design version missed (as loadContent reads).
  const designIds = missing.filter((v) => v.format === "boards-v1").map((v) => v.id);
  const [markdown, files] = await Promise.all([
    markdownIds.length
      ? db.documentVersion.findMany({ where: { id: { in: markdownIds } }, select: { id: true, markdown: true } })
      : [],
    designIds.length
      ? db.documentFile.findMany({
          where: { versionId: { in: designIds }, path: { endsWith: ".html" } },
          orderBy: { path: "asc" },
          select: { versionId: true, path: true, content: { select: { text: true } } },
        })
      : [],
  ]);
  const filesOf = new Map<string, Record<string, string>>(designIds.map((id) => [id, {}]));
  for (const f of files) filesOf.set(f.versionId, { ...(filesOf.get(f.versionId) ?? {}), [f.path]: f.content.text });
  // A markdown version without text links nothing (as before: no content, no Inputs).
  const found: [string, VersionContent][] = [
    ...markdown.map((v): [string, VersionContent] => [v.id, { format: "markdown", markdown: v.markdown ?? "" }]),
    ...[...filesOf].map(([id, f]): [string, VersionContent] => [id, { format: "boards-v1", files: f }]),
  ];
  for (const [id, content] of found) {
    const ids = linkedDocumentIds(content);
    versionInputs.set(id, ids);
    out.set(id, ids);
  }
  return out;
}

/**
 * The sets each set's documents link to from their current versions (set-inputs.ts), batched; cached in `cache` (per
 * request) and, per version, in process (versionInputs).
 */
export async function inputsOfSets(
  db: Pick<PrismaClient, "document" | "documentVersion" | "documentFile">,
  setIds: readonly string[],
  cache: Map<string, string[]> = new Map(),
): Promise<Map<string, string[]>> {
  const missing = [...new Set(setIds)].filter((id) => !cache.has(id));
  if (missing.length > 0) {
    // Version ids only: content is read for the versions the in-process cache does not hold.
    const members = await db.document.findMany({
      where: { setId: { in: missing } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, setId: true, currentVersion: { select: { id: true, format: true } } },
    });
    const links = await linksOfVersions(
      db,
      members.flatMap((m) => (m.currentVersion ? [m.currentVersion] : [])),
    );
    const linked = new Map<string, string[]>();
    for (const m of members) {
      const ids = m.currentVersion ? links.get(m.currentVersion.id) : undefined;
      if (!ids || !m.setId) continue;
      linked.set(m.setId, [...(linked.get(m.setId) ?? []), ...ids]);
    }
    const targets = [...new Set([...linked.values()].flat())];
    const targetSet = new Map(
      targets.length
        ? (await db.document.findMany({ where: { id: { in: targets } }, select: { id: true, setId: true } })).map(
            (d) => [d.id, d.setId],
          )
        : [],
    );
    for (const id of missing) {
      const sets: string[] = [];
      for (const doc of linked.get(id) ?? []) {
        const s = targetSet.get(doc);
        if (s && s !== id && !sets.includes(s)) sets.push(s);
      }
      cache.set(id, sets);
    }
  }
  return new Map(setIds.map((id) => [id, cache.get(id) ?? []]));
}

/** How far up Run.parentRunId a set's creating run is traced (as review-routing/lineage.ts). */
const MAX_RUN_DEPTH = 32;

/** Per-request cache of each set's root run (null: none), shared by rootJobsOfSets and originSetsOf. */
export type RootRunCache = Map<string, string | null>;

/**
 * Each set's creating run (DocumentSet.createdByRunId, else the run that wrote version 1 of its earliest document)
 * traced up Run.parentRunId to its root run. Sets with no such run are left out. One query per level, for every set
 * not in `cache` together.
 */
export async function rootRunsOfSets(
  db: PrismaClient,
  setIds: readonly string[],
  cache: RootRunCache = new Map(),
): Promise<Map<string, string>> {
  const missing = [...new Set(setIds)].filter((id) => !cache.has(id));
  if (missing.length > 0) {
    const runOf = new Map<string, string>();
    const sets = await db.documentSet.findMany({
      where: { id: { in: missing } },
      select: { id: true, createdByRunId: true },
    });
    for (const row of sets) if (row.createdByRunId) runOf.set(row.id, row.createdByRunId);
    const unrecorded = sets.filter((row) => !row.createdByRunId).map((row) => row.id);
    if (unrecorded.length > 0) {
      const docs = await db.document.findMany({
        where: { setId: { in: unrecorded } },
        orderBy: { createdAt: "asc" },
        select: { setId: true, versions: { where: { number: 1 }, select: { runId: true } } },
      });
      for (const d of docs) {
        const runId = d.versions[0]?.runId;
        if (d.setId && runId && !runOf.has(d.setId)) runOf.set(d.setId, runId);
      }
    }
    const rootOf = new Map<string, string>(runOf);
    let open = [...new Set(rootOf.values())];
    for (let i = 0; open.length > 0 && i < MAX_RUN_DEPTH; i++) {
      const rows = await db.run.findMany({ where: { id: { in: open } }, select: { id: true, parentRunId: true } });
      const parentOf = new Map(rows.map((r) => [r.id, r.parentRunId]));
      for (const [setId, runId] of rootOf) {
        const parent = parentOf.get(runId);
        if (parent) rootOf.set(setId, parent);
      }
      open = [...new Set(rows.map((r) => r.parentRunId).filter((p): p is string => p !== null))];
    }
    for (const id of missing) cache.set(id, rootOf.get(id) ?? null);
  }
  const out = new Map<string, string>();
  for (const id of setIds) {
    const root = cache.get(id);
    if (root) out.set(id, root);
  }
  return out;
}

/**
 * The root review jobs each set's work came from: its root run (rootRunsOfSets), then the ReviewJobs that started
 * that root run as their router run, each by its root job (rootJobId, else itself). Batched per call.
 */
export async function rootJobsOfSets(
  db: PrismaClient,
  setIds: readonly string[],
  runs: RootRunCache = new Map(),
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  const rootOf = await rootRunsOfSets(db, setIds, runs);
  const roots = [...new Set(rootOf.values())];
  if (roots.length === 0) return out;
  const jobs = await db.reviewJob.findMany({
    where: { routerRunId: { in: roots } },
    select: { id: true, rootJobId: true, routerRunId: true },
  });
  const jobsOfRun = new Map<string, Set<string>>();
  for (const job of jobs) {
    if (!job.routerRunId) continue;
    const set = jobsOfRun.get(job.routerRunId) ?? new Set<string>();
    set.add(job.rootJobId ?? job.id);
    jobsOfRun.set(job.routerRunId, set);
  }
  for (const [setId, rootRun] of rootOf) {
    const found = jobsOfRun.get(rootRun);
    if (found) out.set(setId, found);
  }
  return out;
}

/**
 * Each set's origin sets: the sets of the review actions that started its root run (rootRunsOfSets): the ReviewJobs
 * with that routerRunId, each by its setId, or the set of its documentId. (Jobs combined into a run share its work
 * key, review-routing/queue.ts, so they add no other set.) A job on a document outside any set (a brief) gives none;
 * a set is never its own origin. A fixed number of queries per call (the run walk aside), cached per set in `cache`.
 */
export async function originSetsOf(
  db: PrismaClient,
  setIds: readonly string[],
  cache: Map<string, string[]> = new Map(),
  runs: RootRunCache = new Map(),
): Promise<Map<string, string[]>> {
  const missing = [...new Set(setIds)].filter((id) => !cache.has(id));
  if (missing.length > 0) {
    const rootOf = await rootRunsOfSets(db, missing, runs);
    const roots = [...new Set(rootOf.values())];
    const jobs = roots.length
      ? await db.reviewJob.findMany({
          where: { routerRunId: { in: roots } },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          select: { routerRunId: true, setId: true, documentId: true },
        })
      : [];
    const docIds = [...new Set(jobs.flatMap((j) => (j.setId === null && j.documentId ? [j.documentId] : [])))];
    const setOfDoc = new Map(
      docIds.length
        ? (await db.document.findMany({ where: { id: { in: docIds } }, select: { id: true, setId: true } })).map(
            (d) => [d.id, d.setId],
          )
        : [],
    );
    const setsOfRun = new Map<string, string[]>();
    for (const j of jobs) {
      const origin = j.setId ?? (j.documentId ? (setOfDoc.get(j.documentId) ?? null) : null);
      if (!origin || !j.routerRunId) continue;
      const list = setsOfRun.get(j.routerRunId) ?? [];
      if (!list.includes(origin)) list.push(origin);
      setsOfRun.set(j.routerRunId, list);
    }
    for (const id of missing) {
      const root = rootOf.get(id);
      cache.set(
        id,
        (root ? (setsOfRun.get(root) ?? []) : []).filter((s) => s !== id),
      );
    }
  }
  return new Map(setIds.map((id) => [id, cache.get(id) ?? []]));
}

/**
 * Per-request caches for earlierSetsOf: Inputs (links only, shared with the Inputs lists), origins, and root runs
 * (shared with rootJobsOfSets).
 */
export interface EarlierCaches {
  inputs?: Map<string, string[]>;
  origins?: Map<string, string[]>;
  runs?: RootRunCache;
}

/** Reads each set's Inputs as sets: inputsOfSets for the project walk; rule 3 passes its own (issue-links.ts). */
export type InputSetsReader = (setIds: readonly string[]) => Promise<Map<string, string[]>>;

/**
 * The sets that came before each set in its work: its Inputs (inputsOfSets, or `readInputs`), then its origin sets
 * (originSetsOf), without repeats and never the set itself. The caller applies the join rule (sameWorkChain) and the
 * bounds.
 */
export async function earlierSetsOf(
  db: PrismaClient,
  setIds: readonly string[],
  caches: EarlierCaches = {},
  readInputs?: InputSetsReader,
): Promise<Map<string, string[]>> {
  const [ins, origins] = await Promise.all([
    readInputs ? readInputs(setIds) : inputsOfSets(db, setIds, caches.inputs ?? new Map<string, string[]>()),
    originSetsOf(
      db,
      setIds,
      caches.origins ?? new Map<string, string[]>(),
      caches.runs ?? new Map<string, string | null>(),
    ),
  ]);
  return new Map(
    setIds.map((id) => [
      id,
      [...new Set([...(ins.get(id) ?? []), ...(origins.get(id) ?? [])])].filter((s) => s !== id),
    ]),
  );
}
