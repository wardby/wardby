/**
 * The last verdict's settle window (#721): a verdict on a routed document starts nothing while a reviewer still owes
 * one on the current version (its job is recorded "awaiting_verdicts", with no run), and the verdict that completes
 * the reviewers starts the router only after ROUTER_SETTLE_MS, so a note the last reviewer adds right after it reaches
 * the router. The waiting job is a ReviewJob row ("settling", settleUntil), started by the scheduler leader's tick
 * (hook.ts drainQueuedRouting), so a restart never loses it. A note saved, or a verdict given, on the document
 * meanwhile moves the start later. A change of reviewers counts as a verdict here: removing the last reviewer who
 * owed one completes the others. Ids only are logged.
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
/** A settled job whose router was gone when its minute was up (hook.ts): not a later action's doing (#721 R15 P6). */
export const ROUTER_GONE = "router_gone";
/** A settling job the leader took (takeSettledJobs) and is routing now; reclaimed once its lease (settleUntil) ends. */
export const SETTLE_LEASED = "settle_leased";

/** The review actions that wait for every reviewer's verdict (#721): verdicts, and a change of reviewers. */
export const SETTLE_KINDS: readonly string[] = ["approved", "changes_requested", "reviewers_changed"];
/**
 * The review events that never take a waiting verdict's place (#721 R16 review-2 I2'): a cleared input-change flag,
 * reviewing as is and asking for a rewrite are no review decision. Every other later event does: a verdict or change
 * of reviewers supersedes a settling one (settleVerdict), anything else ends it (stillSettles). The one list both use,
 * and the Routing log's "what took its place" (review.ts laterActions).
 */
export const NEVER_SUPERSEDES: readonly string[] = ["input_change_cleared", "review_as_is", "rewrite_requested"];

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
async function settlingOn(
  db: Pick<PrismaClient, "reviewJob" | "documentReviewEvent">,
  documentId: string,
  key: string,
): Promise<{ id: string }[]> {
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
 * The verdict (or change of reviewers) `jobId` routes, decided under a per-document advisory lock so two verdicts at
 * the same moment cannot both settle: "awaiting" (recorded awaiting_verdicts) while a reviewer still owes a verdict on
 * the current version, else "settling" until ROUTER_SETTLE_MS from now, an earlier settling job on the same document
 * superseded (the newer one carries the decision).
 */
export async function settleVerdict(
  db: Pick<PrismaClient, "$transaction">,
  input: { jobId: string; documentId: string; key: string },
  now: Date = new Date(),
): Promise<"awaiting" | "settling"> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`review-settle:${input.documentId}`}))`;
    if ((await owedVerdicts(tx, input.documentId)) > 0) {
      await tx.reviewJob.update({ where: { id: input.jobId }, data: { outcome: AWAITING_VERDICTS } });
      return "awaiting";
    }
    const older = (await settlingOn(tx, input.documentId, input.key)).filter((j) => j.id !== input.jobId);
    if (older.length > 0) {
      await tx.reviewJob.updateMany({
        where: { id: { in: older.map((j) => j.id) }, outcome: SETTLING },
        data: { outcome: SUPERSEDED, settleUntil: null },
      });
    }
    await tx.reviewJob.update({
      where: { id: input.jobId },
      data: { outcome: SETTLING, settleUntil: new Date(now.getTime() + ROUTER_SETTLE_MS) },
    });
    return "settling";
  });
}

/**
 * Whether a settled job's action still decides the document (#721): it is in review, sent back or approved by its
 * verdicts, and nothing but verdicts, changes of reviewers and cleared input-change flags happened on it since (a
 * reject, force approval, archive, reopen, new version, or the work parked, stopped or reopened routes on its own, and
 * ends what this verdict decided).
 */
export async function stillSettles(
  db: Pick<PrismaClient, "document" | "documentReviewEvent">,
  documentId: string,
  event: { id: string; createdAt: Date; versionNumber: number },
): Promise<boolean> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { reviewState: true, currentVersion: { select: { number: true } } },
  });
  if (!doc || doc.currentVersion?.number !== event.versionNumber) return false;
  if (!["in_review", "changes_requested", "approved"].includes(doc.reviewState)) return false;
  const other = await db.documentReviewEvent.findFirst({
    where: {
      documentId,
      // A cleared input-change flag is no review decision (it is never routed): it ends nothing.
      kind: { notIn: [...SETTLE_KINDS, ...NEVER_SUPERSEDES] },
      OR: [{ createdAt: { gt: event.createdAt } }, { createdAt: event.createdAt, id: { gt: event.id } }],
    },
    select: { id: true },
  });
  return other === null;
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
 * Limits a drain to the jobs of these routers. The server drains every job; a test drains only its own routers', so
 * test files sharing one database never take (and start) each other's jobs.
 */
export interface RoutingScope {
  routerAgentIds: readonly string[];
}

/**
 * Takes the settling jobs whose window has passed (the leader's tick), and the taken ones whose lease ended (a crash
 * while routing one): each is recorded settle_leased for SETTLE_LEASE_MS, so two leaders, or a tick after a crash,
 * never start one twice, a crash never loses one, and a note saved meanwhile is told the router had already started.
 * Returns the jobs taken.
 */
export async function takeSettledJobs(
  db: Pick<PrismaClient, "reviewJob">,
  now: Date = new Date(),
  scope?: RoutingScope,
): Promise<{ id: string; reviewEventId: string }[]> {
  const due = await db.reviewJob.findMany({
    where: {
      outcome: { in: [SETTLING, SETTLE_LEASED] },
      settleUntil: { lte: now },
      ...(scope ? { routerAgentId: { in: [...scope.routerAgentIds] } } : {}),
    },
    orderBy: [{ settleUntil: "asc" }, { id: "asc" }],
    select: { id: true, reviewEventId: true, outcome: true },
    take: 100,
  });
  const taken: { id: string; reviewEventId: string }[] = [];
  for (const job of due) {
    const leased = await db.reviewJob.updateMany({
      where: { id: job.id, outcome: job.outcome, settleUntil: { lte: now } },
      data: { outcome: SETTLE_LEASED, settleUntil: new Date(now.getTime() + SETTLE_LEASE_MS) },
    });
    if (leased.count === 1) taken.push({ id: job.id, reviewEventId: job.reviewEventId });
  }
  return taken;
}
