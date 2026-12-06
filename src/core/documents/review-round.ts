/**
 * Whether a sent-back document's review round is still undecided (#721 WS, PO): a reviewer still owes a verdict on its
 * current version, or the router job of its newest verdict (or change of reviewers) has not acted yet. One rule for
 * the state wording ("Waiting · changes requested") and for a draft's "part of" its sibling's round.
 */
import type { PrismaClient } from "#prisma";
import { SETTLE_KINDS, SETTLE_LEASED, SETTLING } from "../review-routing/settle.js";
import { workingOnSets } from "../work/working.js";
import { documentRouter } from "../review-routing/lineage.js";

/**
 * A router job that has not acted yet: settling (the last verdict's settle window), leased by the scheduler to start,
 * queued behind the work's running router run, or starting. `awaiting_verdicts` is not here: it is the job of a verdict
 * made while others still owed one, which the owed reviewers already cover, and a newer verdict's job replaces it.
 */
const OPEN_JOB_OUTCOMES: readonly string[] = [SETTLING, SETTLE_LEASED, "queued", "starting"];

type RoundDb = Pick<PrismaClient, "document" | "documentReviewer" | "documentReviewEvent" | "reviewJob">;

/**
 * The changes_requested documents among `documentIds` whose round is undecided (see the module comment), with why:
 * "owed" (a reviewer still owes a verdict on the current version) or "router" (the newest verdict's router job has
 * not acted yet).
 */
export async function undecidedRounds(
  db: RoundDb,
  documentIds: readonly string[],
): Promise<Map<string, "owed" | "router">> {
  const out = new Map<string, "owed" | "router">();
  if (documentIds.length === 0) return out;
  const docs = await db.document.findMany({
    where: { id: { in: [...documentIds] }, reviewState: "changes_requested" },
    select: { id: true, currentVersion: { select: { number: true } } },
  });
  if (docs.length === 0) return out;
  const current = new Map(docs.map((d) => [d.id, d.currentVersion?.number ?? null]));
  const ids = [...current.keys()];
  const reviewers = await db.documentReviewer.findMany({
    where: { documentId: { in: ids } },
    select: { documentId: true, verdict: true, verdictAt: true, versionNumber: true },
  });
  // Owed: no verdict, or one given on an older version (settle.ts owedVerdicts, loader.ts owedOn).
  for (const r of reviewers)
    if (!(r.verdict !== "none" && r.verdictAt !== null && r.versionNumber === current.get(r.documentId)))
      out.set(r.documentId, "owed");
  const rest = ids.filter((id) => !out.has(id));
  if (rest.length === 0) return out;
  const newest = await db.documentReviewEvent.findMany({
    where: { documentId: { in: rest }, kind: { in: [...SETTLE_KINDS] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["documentId"],
    select: { id: true, documentId: true, versionNumber: true },
  });
  const onCurrent = newest.filter((e) => e.versionNumber === current.get(e.documentId));
  if (onCurrent.length === 0) return out;
  const open = await db.reviewJob.findMany({
    where: { reviewEventId: { in: onCurrent.map((e) => e.id) }, outcome: { in: [...OPEN_JOB_OUTCOMES] } },
    select: { reviewEventId: true },
  });
  const openEvents = new Set(open.map((j) => j.reviewEventId));
  for (const e of onCurrent) if (openEvents.has(e.id)) out.set(e.documentId, "router");
  return out;
}

/**
 * The changes_requested documents among `docs` that wait rather than work (#721 WS): their round is undecided on a
 * routed document (a reviewer still owes a verdict and a router acts once every verdict is in, or the router has not
 * acted yet) and no agent is working on their set now (a live WorkingMark: workingOnSets' "starting" or "working").
 * They read "Waiting · changes requested"; the rest "Working · changes requested" (the author's turn). Without a
 * router a send-back is the author's at once, as the Work row's "With <writer>" line says.
 */
export async function changesWaitingDocs(
  db: PrismaClient,
  docs: readonly { id: string; setId: string | null; state: string }[],
): Promise<Set<string>> {
  const sentBack = docs.filter((d) => d.state === "changes_requested");
  const undecided = await undecidedRounds(
    db,
    sentBack.map((d) => d.id),
  );
  if (undecided.size === 0) return new Set();
  // A reviewer still owing waits only where a router acts once every verdict is in.
  for (const [id, why] of [...undecided])
    if (why === "owed" && (await documentRouter(db, id)) === null) undecided.delete(id);
  const setIds = [...new Set(sentBack.flatMap((d) => (d.setId && undecided.has(d.id) ? [d.setId] : [])))];
  const marks = await workingOnSets(db, setIds);
  const live = (setId: string | null) => {
    const m = setId ? marks.get(setId) : undefined;
    return m !== undefined && m.status !== "failed";
  };
  return new Set(sentBack.filter((d) => undecided.has(d.id) && !live(d.setId)).map((d) => d.id));
}
