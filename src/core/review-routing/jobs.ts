/**
 * Review jobs (#646, spec §2, §3.4–3.5, §4): one per review action that reached a router (the event id is the
 * claim); a job for an agent's own action points at the person's job it continues (rootJobId). Ids only.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { issueOfSet, issuesOfDocument } from "../work/issue-links.js";

const MAX_DEPTH = 32;

/**
 * The issue a router run for this work carries (work index rule 4): the set's live issue, or for a document outside
 * a set its first live issue; null when the work has none.
 */
export async function routedIssue(
  db: Pick<PrismaClient, "document" | "workIssueLink">,
  work: { setId: string | null; documentId: string | null },
): Promise<string | null> {
  if (work.setId) return issueOfSet(db, work.setId);
  if (work.documentId) return (await issuesOfDocument(db, work.documentId))[0] ?? null;
  return null;
}

export interface JobRef {
  id: string;
  routerAgentId: string;
  rootJobId: string | null;
  /** The router run the job's documents were granted to (RunDocumentGrant). */
  routerRunId: string | null;
}

/** Claims the job for a review event: null when the event already has one (a repeated click, a retried hook). */
export async function claimJob(
  db: Pick<PrismaClient, "reviewJob">,
  input: {
    reviewEventId: string;
    documentId: string | null;
    setId: string | null;
    routerAgentId: string;
    startedById: string | null;
    rootJobId: string | null;
  },
): Promise<{ id: string } | null> {
  try {
    return await db.reviewJob.create({ data: input, select: { id: true } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return null;
    throw err;
  }
}

/** The job a run belongs to: the one whose router run is this run or the nearest run above it. */
export async function jobForRun(db: Pick<PrismaClient, "run" | "reviewJob">, runId: string): Promise<JobRef | null> {
  let id: string | null = runId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    const job = await db.reviewJob.findFirst({
      where: { routerRunId: id },
      orderBy: { createdAt: "desc" },
      select: { id: true, routerAgentId: true, rootJobId: true, routerRunId: true },
    });
    if (job) return job;
    const row: { parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { parentRunId: true },
    });
    id = row?.parentRunId ?? null;
  }
  return null;
}

/**
 * The job an agent's own action continues; null for a person's (or guest's) action. `runId` is the run the action
 * was made for when its event records none (a plan publish submits as the plan's owner for the planner run).
 */
export async function continuedJob(
  db: Pick<PrismaClient, "run" | "reviewJob" | "documentReviewEvent">,
  reviewEventId: string,
  runId?: string | null,
): Promise<JobRef | null> {
  const event = await db.documentReviewEvent.findUnique({ where: { id: reviewEventId }, select: { actorRunId: true } });
  const actorRunId = event?.actorRunId ?? runId ?? null;
  return actorRunId ? jobForRun(db, actorRunId) : null;
}

/** The refusal of a start past the router's maxStartsPerDecision (fixed text: never a caller's value). */
export const REVIEW_ROUTE_LIMIT_REFUSAL = JSON.stringify({
  error: "review_route_limit",
  message:
    "This decision has already started the most agents its router allows (maxStartsPerDecision). A person's next review action starts a new count.",
});

/** The refusal of a start from a run routed for parked, stopped or done work (#721; fixed text). */
export const ROUTED_WORK_HELD_REFUSAL = JSON.stringify({
  error: "work_parked",
  message:
    "A person parked, stopped or marked done the work this run was routed for, so it starts no agent. Do nothing more; a person reopens the work to start it again.",
});

/** The refusal of a native agent without documentTools as the target of routed work. */
export const REVIEW_ROUTE_TARGET_NO_DOCUMENTS_REFUSAL = JSON.stringify({
  error: "review_route_target_no_documents",
  message:
    "This agent cannot read documents (it has no documentTools), so it cannot take work routed from a review. Give it documentTools or start another agent.",
});

/**
 * Counts one start against the decision's limit (spec §4): on the root job (`rootJobId ?? id`), atomically, only
 * while under the router's maxStartsPerDecision. Past it, the start is refused. A job whose router run has started
 * no agent records review_route_limit as its outcome; one that started some keeps `started` (its agents show).
 */
export async function countJobStart(
  db: Pick<PrismaClient, "reviewJob" | "run" | "$queryRaw">,
  job: JobRef,
): Promise<{ refusal: string } | null> {
  const rootId = job.rootJobId ?? job.id;
  const counted = await db.$queryRaw<{ id: string }[]>`
    UPDATE "ReviewJob" j SET "startsUsed" = j."startsUsed" + 1, "updatedAt" = now()
    FROM "Agent" a WHERE j."id" = ${rootId} AND a."id" = j."routerAgentId" AND a."deletedAt" IS NULL AND j."startsUsed" < a."maxStartsPerDecision"
    RETURNING j."id"`;
  if (counted.length > 0) return null;
  const startedAny = job.routerRunId !== null && (await db.run.count({ where: { parentRunId: job.routerRunId } })) > 0;
  if (!startedAny) {
    await db.reviewJob.updateMany({
      where: { id: job.id, outcome: "started" },
      data: { outcome: "review_route_limit" },
    });
  }
  return { refusal: REVIEW_ROUTE_LIMIT_REFUSAL };
}

/** A start from a run: null when the run belongs to no job (no limit), else as countJobStart. */
export async function countRoutedStart(
  db: Pick<PrismaClient, "run" | "reviewJob" | "$queryRaw">,
  parentRunId: string,
): Promise<{ refusal: string } | null> {
  const job = await jobForRun(db, parentRunId);
  return job ? countJobStart(db, job) : null;
}
