/**
 * The last verdict's settle window (#721): a verdict on a routed document starts nothing while a reviewer still owes
 * one on the current version (its job is recorded "awaiting_verdicts", with no run), and the verdict that completes
 * the reviewers starts the router only after ROUTER_SETTLE_MS, so a note the last reviewer adds right after it reaches
 * the router. The waiting job is a ReviewJob row ("settling", settleUntil), started by the scheduler leader's tick
 * (hook.ts drainQueuedRouting), so a restart never loses it. A note saved, or a verdict given, on the document
 * meanwhile moves the start later. Ids only are logged.
 */
import type { PrismaClient } from "#prisma";

/** How long the last verdict waits before its router starts; a note or verdict change meanwhile restarts it. */
export const ROUTER_SETTLE_MS = 60_000;

/** A settling job the leader took is held this long (a crash meanwhile lets the next tick take it again). */
export const SETTLE_LEASE_MS = 5 * 60 * 1000;

/** Outcomes of a verdict's job that never started a router run. */
export const SETTLING = "settling";
export const AWAITING_VERDICTS = "awaiting_verdicts";
export const SUPERSEDED = "superseded";

type SettleDb = Pick<PrismaClient, "reviewJob" | "documentReviewEvent" | "documentReviewer" | "document">;

/**
 * The reviewers who still owe a verdict on the document's current version (members and guests): no verdict, or one
 * given on an older version. The same rule as the Work row's waiting line (loader.ts owedOn).
 */
export async function owedVerdicts(db: Pick<PrismaClient, "documentReviewer" | "document">, documentId: string) {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { currentVersion: { select: { number: true } } },
  });
  const current = doc?.currentVersion?.number ?? null;
  const reviewers = await db.documentReviewer.findMany({
    where: { documentId },
    select: { verdict: true, verdictAt: true, versionNumber: true },
  });
  return reviewers.filter((r) => !(r.verdict !== "none" && r.verdictAt !== null && r.versionNumber === current)).length;
}

/** The settling jobs of verdicts on this document (a set's jobs are keyed by the set; their events name the document). */
async function settlingOn(db: SettleDb, documentId: string, key: string): Promise<{ id: string }[]> {
  const jobs = await db.reviewJob.findMany({
    where: { outcome: SETTLING, OR: [{ setId: key }, { documentId: key }] },
    select: { id: true, reviewEventId: true },
  });
  if (jobs.length === 0) return [];
  const on = await db.documentReviewEvent.findMany({
    where: { id: { in: jobs.map((j) => j.reviewEventId) }, documentId },
    select: { id: true },
  });
  const ids = new Set(on.map((e) => e.id));
  return jobs.filter((j) => ids.has(j.reviewEventId));
}

/**
 * Records `jobId` (the verdict that completes the reviewers) as settling until ROUTER_SETTLE_MS from now; an earlier
 * settling verdict on the same document is superseded (the newer one carries the decision).
 */
export async function startSettling(
  db: SettleDb,
  input: { jobId: string; documentId: string; key: string },
  now: Date = new Date(),
): Promise<void> {
  const older = (await settlingOn(db, input.documentId, input.key)).filter((j) => j.id !== input.jobId);
  if (older.length > 0) {
    await db.reviewJob.updateMany({
      where: { id: { in: older.map((j) => j.id) }, outcome: SETTLING },
      data: { outcome: SUPERSEDED, settleUntil: null },
    });
  }
  await db.reviewJob.update({
    where: { id: input.jobId },
    data: { outcome: SETTLING, settleUntil: new Date(now.getTime() + ROUTER_SETTLE_MS) },
  });
}

/**
 * A note saved on a verdict of this document: its settling job starts ROUTER_SETTLE_MS from now. A job the leader
 * has already taken (its lease runs past the window) is left alone. Returns how many jobs moved.
 */
export async function postponeSettling(
  db: SettleDb & Pick<PrismaClient, "document">,
  documentId: string,
  now: Date = new Date(),
): Promise<number> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { setId: true, planSet: { select: { setId: true } } },
  });
  if (!doc) return 0;
  const key = doc.planSet?.setId ?? doc.setId ?? documentId;
  const jobs = await settlingOn(db, documentId, key);
  if (jobs.length === 0) return 0;
  const until = new Date(now.getTime() + ROUTER_SETTLE_MS);
  const moved = await db.reviewJob.updateMany({
    where: { id: { in: jobs.map((j) => j.id) }, outcome: SETTLING, settleUntil: { lte: until } },
    data: { settleUntil: until },
  });
  return moved.count;
}

/**
 * Takes the settling jobs whose window has passed (the leader's tick): each is leased for SETTLE_LEASE_MS, so two
 * leaders, or a tick after a crash, never start one twice and a crash never loses one. Returns the jobs taken.
 */
export async function takeSettledJobs(
  db: Pick<PrismaClient, "reviewJob">,
  now: Date = new Date(),
): Promise<{ id: string; reviewEventId: string }[]> {
  const due = await db.reviewJob.findMany({
    where: { outcome: SETTLING, settleUntil: { lte: now } },
    orderBy: [{ settleUntil: "asc" }, { id: "asc" }],
    select: { id: true, reviewEventId: true },
    take: 100,
  });
  const taken: { id: string; reviewEventId: string }[] = [];
  for (const job of due) {
    const leased = await db.reviewJob.updateMany({
      where: { id: job.id, outcome: SETTLING, settleUntil: { lte: now } },
      data: { settleUntil: new Date(now.getTime() + SETTLE_LEASE_MS) },
    });
    if (leased.count === 1) taken.push(job);
  }
  return taken;
}
