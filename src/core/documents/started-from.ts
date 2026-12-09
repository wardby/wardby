/**
 * What a set was started from (#721 critic check G2): the documents its router was asked about when it started the
 * agent that made the set, read from routing facts (the set's root router run → the review jobs that run served),
 * never from links in the text. A job on a lone document (a brief) names that document; a job on a set names that
 * set's reviewed document. These are the set's first inputs (set-inputs.ts setInputIds), so the hold, Input changed,
 * late notes and a brief's edit treat a stage as written from what started it, whether or not its agent linked it.
 * Ids only.
 */
import type { PrismaClient } from "#prisma";

type Db = Pick<PrismaClient, "document" | "documentSet" | "reviewJob" | "run">;

/** How many runs up a set's creating run are followed to reach its router's run. */
const ROOT_DEPTH = 4;
const CLOSED_FOR_GOOD = ["archived", "replaced", "rejected"];
/** States of a document that went to review: preferred over a draft or scratch document of the same set. */
export const REVIEWED = new Set(["in_review", "changes_requested", "approved", "finished"]);

/**
 * The document people review in a set: its oldest non-option, non-status-page document in review or past it, else its
 * oldest such document still standing (never a rejected, replaced or archived one). The one rule next-stage.ts and
 * this file read.
 */
export async function reviewedDocumentOf(
  db: Pick<PrismaClient, "document">,
  setId: string,
): Promise<{ id: string; title: string; reviewState: string } | null> {
  const docs = await db.document.findMany({
    where: { setId, option: null, statusPage: false, reviewState: { notIn: CLOSED_FOR_GOOD } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, title: true, reviewState: true },
  });
  const pick = docs.find((d) => REVIEWED.has(d.reviewState)) ?? docs[0];
  return pick ? { id: pick.id, title: pick.title, reviewState: pick.reviewState } : null;
}

/** For each of `setIds`, the documents its router was started for (see the file comment); sets with none are absent. */
export async function startedFromOfSets(db: Db, setIds: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const ids = [...new Set(setIds)];
  if (ids.length === 0) return out;
  const sets = await db.documentSet.findMany({
    where: { id: { in: ids }, createdByRunId: { not: null } },
    select: { id: true, createdByRunId: true },
  });
  if (sets.length === 0) return out;
  // Each set's chain of runs, its creating run first.
  const chainOf = new Map(sets.map((x) => [x.id, [x.createdByRunId!]]));
  let open = [...new Set(sets.map((x) => x.createdByRunId!))];
  const parentOf = new Map<string, string | null>();
  for (let i = 0; open.length > 0 && i < ROOT_DEPTH; i++) {
    const rows = await db.run.findMany({ where: { id: { in: open } }, select: { id: true, parentRunId: true } });
    for (const r of rows) parentOf.set(r.id, r.parentRunId);
    open = [...new Set(rows.flatMap((r) => (r.parentRunId && !parentOf.has(r.parentRunId) ? [r.parentRunId] : [])))];
  }
  for (const chain of chainOf.values()) {
    for (let next = parentOf.get(chain.at(-1)!); next && chain.length <= ROOT_DEPTH; next = parentOf.get(next))
      chain.push(next);
  }
  const runs = [...new Set([...chainOf.values()].flat())];
  const jobs = await db.reviewJob.findMany({
    where: { routerRunId: { in: runs } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, routerRunId: true, documentId: true, setId: true },
  });
  if (jobs.length === 0) return out;
  // Jobs combined into one of these (they share its run).
  const combined = await db.reviewJob.findMany({
    where: { combinedIntoId: { in: jobs.map((j) => j.id) } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { combinedIntoId: true, documentId: true, setId: true },
  });
  const runOfJob = new Map(jobs.map((j) => [j.id, j.routerRunId!]));
  const sourcesOfRun = new Map<string, { documentId: string | null; setId: string | null }[]>();
  for (const j of [
    ...jobs.map((j) => ({ run: j.routerRunId!, ...j })),
    ...combined.map((c) => ({ run: runOfJob.get(c.combinedIntoId!)!, ...c })),
  ]) {
    const list = sourcesOfRun.get(j.run) ?? [];
    list.push({ documentId: j.documentId, setId: j.setId });
    sourcesOfRun.set(j.run, list);
  }
  const reviewedOfSet = new Map<string, string | null>();
  for (const [setId, chain] of chainOf) {
    // The nearest router run above the set's creating run: the one that started this work.
    const run = chain.find((r) => sourcesOfRun.has(r));
    if (!run) continue;
    const docs: string[] = [];
    for (const src of sourcesOfRun.get(run)!) {
      let id: string | null;
      if (src.setId) {
        if (src.setId === setId) continue; // the router writing into the set it was asked about: not a source
        if (!reviewedOfSet.has(src.setId))
          reviewedOfSet.set(src.setId, (await reviewedDocumentOf(db, src.setId))?.id ?? null);
        id = reviewedOfSet.get(src.setId)!;
      } else id = src.documentId;
      if (id && !docs.includes(id)) docs.push(id);
    }
    if (docs.length) out.set(setId, docs);
  }
  return out;
}
