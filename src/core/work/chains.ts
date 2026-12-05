/**
 * The walks projects and crumbs share (spec §2a): a set's chain of earlier sets (its Inputs and the sets its work
 * was started from, earlier-sets.ts) back to its first set (same router's work, as rule 3), and an issue's path up to
 * its root issue. Batched per level; nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import {
  CHAIN_DEPTH,
  CHAIN_SETS,
  earlierSetsOf,
  inSomeChain,
  rootJobsOfSets,
  sameWorkChain,
  type RootRunCache,
} from "./earlier-sets.js";
import type { LoadedIssue } from "./loader.js";

export { inputsOfSets, LruMap, resetVersionInputsCache, VERSION_INPUTS_CACHE_MAX } from "./earlier-sets.js";

/** How far up WorkItem.parentKey a root is looked for. */
const MAX_PARENT_DEPTH = 10;

/** The project view of issue-less work, by its first set. */
export function workHref(setId: string): string {
  return `/d/?work=${encodeURIComponent(setId)}`;
}

export interface SetInfo {
  id: string;
  routerAgentId: string | null;
  /** The root review jobs the set's work came from (issue-links.ts rootJobsOfSets), when there are any. */
  rootJobs?: ReadonlySet<string>;
  createdAt: Date;
  issue: LoadedIssue | null;
  /** Issues a person detached from the set (tombstones): its chain never takes one of them. */
  detached?: ReadonlySet<string>;
}

async function setInfos(
  db: PrismaClient,
  ids: readonly string[],
  cache: Map<string, SetInfo>,
  runs: RootRunCache,
): Promise<void> {
  const missing = [...new Set(ids)].filter((id) => !cache.has(id));
  if (missing.length === 0) return;
  const rows = await db.documentSet.findMany({
    where: { id: { in: missing } },
    select: {
      id: true,
      routerAgentId: true,
      createdAt: true,
      workIssueLinks: {
        where: { detachedAt: null },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { workItem: { select: { id: true, provider: true, key: true, title: true, parentKey: true } } },
      },
    },
  });
  const foundIds = rows.map((r) => r.id);
  const [jobs, tombstones] = await Promise.all([
    rootJobsOfSets(db, foundIds, runs),
    db.workIssueLink.findMany({
      where: { setId: { in: foundIds }, detachedAt: { not: null } },
      select: { setId: true, workItemId: true },
    }),
  ]);
  const detachedOf = new Map<string, Set<string>>();
  for (const l of tombstones) {
    if (!l.setId) continue;
    detachedOf.set(l.setId, (detachedOf.get(l.setId) ?? new Set<string>()).add(l.workItemId));
  }
  for (const r of rows) {
    const w = r.workIssueLinks[0]?.workItem;
    const rootJobs = jobs.get(r.id);
    const detached = detachedOf.get(r.id);
    cache.set(r.id, {
      id: r.id,
      routerAgentId: r.routerAgentId,
      ...(rootJobs ? { rootJobs } : {}),
      ...(detached ? { detached } : {}),
      createdAt: r.createdAt,
      issue: w ? { workItemId: w.id, provider: w.provider, key: w.key, title: w.title, parentKey: w.parentKey } : null,
    });
  }
}

export interface ChainResult {
  /** Every set the walk reached (the start included). */
  reached: string[];
  /** The nearest reached set's issue: the chain is that issue's work. */
  issue: LoadedIssue | null;
  /** The earliest reached set, when there is no issue. */
  firstSetId: string;
}

/**
 * Walks each set's earlier sets back (spec §2a, as rule 3: its Inputs and its origin sets, earlierSetsOf): only to
 * sets of the same work (sameWorkChain: the same router, or the same root review-job chain), at most CHAIN_DEPTH
 * levels and CHAIN_SETS sets per start, stopping at a set that has an issue. A detach is a person's override: a set
 * whose issue was detached from the start set, or from any set the walk reached before it, is not reached, and the
 * walk does not go past it. Batched per
 * level.
 */
export async function walkChains(
  db: PrismaClient,
  startIds: readonly string[],
  caches: {
    inputs?: Map<string, string[]>;
    origins?: Map<string, string[]>;
    runs?: RootRunCache;
    sets?: Map<string, SetInfo>;
  } = {},
): Promise<Map<string, ChainResult>> {
  const earlier = {
    inputs: caches.inputs ?? new Map<string, string[]>(),
    origins: caches.origins ?? new Map<string, string[]>(),
    runs: caches.runs ?? new Map<string, string | null>(),
  };
  const infos = caches.sets ?? new Map<string, SetInfo>();
  await setInfos(db, startIds, infos, earlier.runs);
  const state = new Map<
    string,
    { reached: Set<string>; issue: LoadedIssue | null; frontier: string[]; detached: Set<string> }
  >();
  for (const id of startIds) {
    const info = infos.get(id);
    if (!info) continue;
    state.set(id, {
      reached: new Set([id]),
      // Every issue detached from a set the walk has reached: never taken from the chain beyond it.
      detached: new Set(info.detached ?? []),
      issue: info.issue,
      frontier: info.issue || !inSomeChain(info) ? [] : [id],
    });
  }
  for (let depth = 0; depth < CHAIN_DEPTH; depth++) {
    const frontier = [...new Set([...state.values()].flatMap((s) => s.frontier))];
    if (frontier.length === 0) break;
    const ins = await earlierSetsOf(db, frontier, earlier);
    await setInfos(db, [...ins.values()].flat(), infos, earlier.runs);
    for (const [start, s] of state) {
      const startInfo = infos.get(start)!;
      const next: string[] = [];
      for (const from of s.frontier) {
        for (const cand of ins.get(from) ?? []) {
          if (s.issue || s.reached.has(cand) || s.reached.size >= CHAIN_SETS) continue;
          const info = infos.get(cand);
          // The same join rule as rule 3 (issue-links.ts joinInputsChain).
          if (!info || !sameWorkChain(startInfo, info)) continue;
          // A person detached this issue from the start set or a set on the way: the chain never brings it back.
          if (info.issue && s.detached.has(info.issue.workItemId)) continue;
          s.reached.add(cand);
          for (const x of info.detached ?? []) s.detached.add(x);
          if (info.issue) s.issue = info.issue;
          else next.push(cand);
        }
      }
      s.frontier = s.issue ? [] : next;
    }
  }
  const out = new Map<string, ChainResult>();
  for (const [start, s] of state) {
    const reached = [...s.reached];
    const first = reached
      .map((id) => infos.get(id)!)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))[0];
    out.set(start, { reached, issue: s.issue, firstSetId: first.id });
  }
  return out;
}

/**
 * Each issue's path up to its root: itself, then its parent while the parent is a tracked WorkItem that has a live
 * link or is the parent of an issue that has one (an epic whose work is all on its child tickets is still their
 * project), at most MAX_PARENT_DEPTH up. The given issues count as linked. Batched per level.
 */
export async function rootPaths(db: PrismaClient, issues: readonly LoadedIssue[]): Promise<Map<string, LoadedIssue[]>> {
  const paths = new Map<string, LoadedIssue[]>(issues.map((i) => [i.workItemId, [i]]));
  const linked = new Set(issues.map((i) => i.workItemId));
  for (let depth = 0; depth < MAX_PARENT_DEPTH; depth++) {
    const open = [...paths.values()].filter((p) => {
      const top = p[p.length - 1];
      return top.parentKey !== null;
    });
    if (open.length === 0) break;
    const wanted = open.map((p) => p[p.length - 1]);
    const parents = await db.workItem.findMany({
      where: {
        OR: wanted.map((w) => ({ provider: w.provider, key: w.parentKey as string })),
      },
      select: {
        id: true,
        provider: true,
        key: true,
        title: true,
        parentKey: true,
        workIssueLinks: { where: { detachedAt: null }, take: 1, select: { id: true } },
      },
    });
    for (const p of parents) if (p.workIssueLinks.length > 0) linked.add(p.id);
    const byKey = new Map(parents.map((p) => [`${p.provider}:${p.key}`, p]));
    let moved = false;
    for (const p of open) {
      const top = p[p.length - 1];
      const parent = byKey.get(`${top.provider}:${top.parentKey}`);
      // A parent is climbed to when it has work, or when the top (its child) has.
      if (
        !parent ||
        p.some((x) => x.workItemId === parent.id) ||
        !(linked.has(top.workItemId) || linked.has(parent.id))
      ) {
        // No tracked parent of linked work (or a loop): the top is the root.
        p[p.length - 1] = { ...top, parentKey: null };
        continue;
      }
      p.push({
        workItemId: parent.id,
        provider: parent.provider,
        key: parent.key,
        title: parent.title,
        parentKey: parent.parentKey,
      });
      moved = true;
    }
    if (!moved) break;
  }
  return paths;
}
