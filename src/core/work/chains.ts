/**
 * The walks projects and crumbs share (spec §2a): a set's Inputs chain back to its first set (same router's work, as
 * rule 3), and an issue's path up to its root issue. Batched per level; nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import type { VersionContent } from "../documents/content.js";
import { linkedDocumentIds } from "../documents/set-inputs.js";
import { CHAIN_DEPTH, CHAIN_SETS } from "./issue-links.js";
import type { LoadedIssue } from "./loader.js";

/** How far up WorkItem.parentKey a root is looked for. */
const MAX_PARENT_DEPTH = 10;

/** The project view of issue-less work, by its first set. */
export function workHref(setId: string): string {
  return `/d/?work=${encodeURIComponent(setId)}`;
}

/** The sets each set's documents link to from their current versions (set-inputs.ts), batched; cached in `cache`. */
export async function inputsOfSets(
  db: Pick<PrismaClient, "document" | "documentFile">,
  setIds: readonly string[],
  cache: Map<string, string[]> = new Map(),
): Promise<Map<string, string[]>> {
  const missing = [...new Set(setIds)].filter((id) => !cache.has(id));
  if (missing.length > 0) {
    const members = await db.document.findMany({
      where: { setId: { in: missing } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, setId: true, currentVersion: { select: { id: true, format: true, markdown: true } } },
    });
    // A design's links are in its HTML board files: one query for every design member (as loadContent would read).
    const designVersions = members.flatMap((m) =>
      m.currentVersion?.format === "boards-v1" ? [m.currentVersion.id] : [],
    );
    const files = designVersions.length
      ? await db.documentFile.findMany({
          where: { versionId: { in: designVersions }, path: { endsWith: ".html" } },
          orderBy: { path: "asc" },
          select: { versionId: true, path: true, content: { select: { text: true } } },
        })
      : [];
    const filesOf = new Map<string, Record<string, string>>();
    for (const f of files) filesOf.set(f.versionId, { ...(filesOf.get(f.versionId) ?? {}), [f.path]: f.content.text });
    const linked = new Map<string, string[]>();
    for (const m of members) {
      const v = m.currentVersion;
      if (!v || !m.setId) continue;
      const content: VersionContent | null =
        v.format === "boards-v1"
          ? { format: "boards-v1", files: filesOf.get(v.id) ?? {} }
          : v.format === "markdown" && v.markdown !== null
            ? { format: "markdown", markdown: v.markdown }
            : null;
      if (!content) continue;
      linked.set(m.setId, [...(linked.get(m.setId) ?? []), ...linkedDocumentIds(content)]);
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

export interface SetInfo {
  id: string;
  routerAgentId: string | null;
  createdAt: Date;
  issue: LoadedIssue | null;
}

async function setInfos(db: PrismaClient, ids: readonly string[], cache: Map<string, SetInfo>): Promise<void> {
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
  for (const r of rows) {
    const w = r.workIssueLinks[0]?.workItem;
    cache.set(r.id, {
      id: r.id,
      routerAgentId: r.routerAgentId,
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
 * Walks each set's Inputs back (spec §2a, as rule 3): only to sets with the same non-null routerAgentId, at most
 * CHAIN_DEPTH levels and CHAIN_SETS sets per start, stopping at a set that has an issue. Batched per level.
 */
export async function walkChains(
  db: PrismaClient,
  startIds: readonly string[],
  caches: { inputs?: Map<string, string[]>; sets?: Map<string, SetInfo> } = {},
): Promise<Map<string, ChainResult>> {
  const inputs = caches.inputs ?? new Map<string, string[]>();
  const infos = caches.sets ?? new Map<string, SetInfo>();
  await setInfos(db, startIds, infos);
  const state = new Map<string, { reached: Set<string>; issue: LoadedIssue | null; frontier: string[] }>();
  for (const id of startIds) {
    const info = infos.get(id);
    if (!info) continue;
    state.set(id, {
      reached: new Set([id]),
      issue: info.issue,
      frontier: info.issue || !info.routerAgentId ? [] : [id],
    });
  }
  for (let depth = 0; depth < CHAIN_DEPTH; depth++) {
    const frontier = [...new Set([...state.values()].flatMap((s) => s.frontier))];
    if (frontier.length === 0) break;
    const ins = await inputsOfSets(db, frontier, inputs);
    await setInfos(db, [...ins.values()].flat(), infos);
    for (const [start, s] of state) {
      const router = infos.get(start)?.routerAgentId;
      const next: string[] = [];
      for (const from of s.frontier) {
        for (const cand of ins.get(from) ?? []) {
          if (s.issue || s.reached.has(cand) || s.reached.size >= CHAIN_SETS) continue;
          const info = infos.get(cand);
          if (!info || info.routerAgentId !== router) continue;
          s.reached.add(cand);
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
