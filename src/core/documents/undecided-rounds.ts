/**
 * Whether a sent-back document's review round is still undecided (#721 WS, PO): a reviewer still owes a verdict on its
 * current version, or the router job of its newest verdict (or change of reviewers) has not acted yet. One rule for
 * the state wording ("Waiting · changes requested", review-round.ts) and for a draft's "part of" its sibling's round
 * (draft-part-of.ts). Kept apart from review-round.ts so the page's wording modules can import draft-part-of.ts
 * without the routing lineage.
 */
import type { PrismaClient } from "#prisma";
import { AWAITING_VERDICTS, SETTLE_KINDS, SETTLE_LEASED, SETTLING } from "../review-routing/settle.js";

/**
 * A router job that has not acted yet: not decided yet (no outcome), awaiting the verdicts still owed, settling (the
 * last verdict's settle window), leased by the scheduler to start, queued behind the work's running router run, or
 * starting. Every other outcome (started, combined, superseded, a refusal) has acted or never will.
 */
const OPEN_JOB_OUTCOMES: readonly string[] = [AWAITING_VERDICTS, SETTLING, SETTLE_LEASED, "queued", "starting"];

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
    where: {
      reviewEventId: { in: onCurrent.map((e) => e.id) },
      OR: [{ outcome: null }, { outcome: { in: [...OPEN_JOB_OUTCOMES] } }],
    },
    select: { reviewEventId: true },
  });
  const openEvents = new Set(open.map((j) => j.reviewEventId));
  for (const e of onCurrent) if (openEvents.has(e.id)) out.set(e.documentId, "router");
  return out;
}
