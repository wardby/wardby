/**
 * The feature a set belongs to, named after the brief it started from (#721 proposal 1 and critique P1-6): the set's
 * chain (chains.ts walkChains) back to its first set, whose root run is the run of a job on a brief
 * (brief-handoff.ts briefsOfRootRuns). One rule for the Work row's link text, the set rail's header and the
 * breadcrumb, so the set's slug never names the project where a brief does.
 *
 * The name is one name for everyone who sees the set (#721 D1): a reviewer who cannot open the brief still reads the
 * feature as the owner does. Only the title's feature words are given, never the brief's link or body (briefOfSet,
 * the "Based on" link, stays for the brief's readers). Callers only name sets the viewer can already see. A set whose
 * chain reaches an issue is the issue's work: left out (the issue names it).
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "../documents/access.js";
import { briefsOfRootRuns } from "../documents/brief-handoff.js";
import { walkChains } from "./chains.js";
import { rootRunsOfSets } from "./earlier-sets.js";
import { briefFeatureName } from "./state.js";

/** Each set's feature name (from its brief), for the sets among `setIds` whose chain started from a brief. */
export async function briefFeatureNames(
  db: PrismaClient,
  setIds: readonly string[],
  viewer: Viewer,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(setIds)];
  if (ids.length === 0 || viewer.kind !== "principal") return out;
  const chains = await walkChains(db, ids);
  const firstOf = new Map<string, string>();
  for (const [setId, c] of chains) if (!c.issue) firstOf.set(setId, c.firstSetId);
  if (firstOf.size === 0) return out;
  const briefOf = await briefsOfRootRuns(db, await rootRunsOfSets(db, [...new Set(firstOf.values())]));
  const briefIds = [...new Set(briefOf.values())];
  if (briefIds.length === 0) return out;
  const titles = new Map<string, string>();
  for (const b of await db.document.findMany({
    where: { id: { in: briefIds }, reviewState: { not: "archived" } },
    select: { id: true, title: true },
  }))
    titles.set(b.id, briefFeatureName(b.title));
  for (const [setId, first] of firstOf) {
    const brief = briefOf.get(first);
    const name = brief ? titles.get(brief) : undefined;
    if (name) out.set(setId, name);
  }
  return out;
}

/** One set's feature name from its brief, or null. */
export async function briefFeatureNameOf(db: PrismaClient, setId: string, viewer: Viewer): Promise<string | null> {
  return (await briefFeatureNames(db, [setId], viewer)).get(setId) ?? null;
}

/**
 * The brief a set's work started from (#721 E2, E11): its chain back to the first set, whose root run is a job on a
 * brief. Only a brief the viewer can read, and not archived; null otherwise (and for work an issue names). Id and title.
 */
export async function briefOfSet(
  db: PrismaClient,
  setId: string,
  viewer: Viewer,
): Promise<{ id: string; title: string } | null> {
  if (viewer.kind !== "principal") return null;
  const chain = (await walkChains(db, [setId])).get(setId);
  if (!chain || chain.issue) return null;
  const briefId = (await briefsOfRootRuns(db, await rootRunsOfSets(db, [chain.firstSetId]))).get(chain.firstSetId);
  if (!briefId) return null;
  const brief = await db.document.findFirst({
    where: { id: briefId, reviewState: { not: "archived" } },
    select: { id: true, title: true },
  });
  if (!brief || (await documentAccess(db, brief.id, viewer)) === "none") return null;
  return brief;
}

/**
 * The brief each set's work started from, for the sets among `setIds` (#721 R7 fix 7): its chain back to the first set,
 * whose root run is a job on a brief. Ids only, not archived, and only a brief the viewer can read. For agent tools
 * (doc_list, doc_get), so a router tells which brief a set came from without matching names.
 */
export async function briefIdsOfSets(
  db: PrismaClient,
  setIds: readonly string[],
  viewer: Viewer,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(setIds)];
  if (ids.length === 0) return out;
  const chains = await walkChains(db, ids);
  const firstOf = new Map<string, string>();
  for (const [setId, c] of chains) if (!c.issue) firstOf.set(setId, c.firstSetId);
  if (firstOf.size === 0) return out;
  const briefOf = await briefsOfRootRuns(db, await rootRunsOfSets(db, [...new Set(firstOf.values())]));
  const live = new Set(
    (
      await db.document.findMany({
        where: { id: { in: [...new Set(briefOf.values())] }, reviewState: { not: "archived" } },
        select: { id: true },
      })
    ).map((b) => b.id),
  );
  const readable = new Map<string, boolean>();
  for (const [setId, first] of firstOf) {
    const brief = briefOf.get(first);
    if (!brief || !live.has(brief)) continue;
    if (!readable.has(brief)) readable.set(brief, (await documentAccess(db, brief, viewer)) !== "none");
    if (readable.get(brief)) out.set(setId, brief);
  }
  return out;
}
