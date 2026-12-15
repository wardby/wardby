/**
 * A project finishes (spec sections 5 and 6): its last stage was approved and its router, told of the approval,
 * started nothing more. Then the stage records `last_done` and the project is done, so it stops reading "Approved ·
 * … is choosing what comes next" for good. The router decides what comes next; when its run after the newest action on the
 * stage's set (and after the owner's last Reopen) ended, succeeded, and nothing in the project is running or waiting
 * to route, there is no next step.
 *
 * The scheduler leader sweeps open projects on each tick (`finishIdleProjects`, serve.ts). Each finish is one
 * transaction that locks the project row first, so a run starting for it (dispatch.ts reads it FOR SHARE) either
 * committed before the check (and is seen running) or waits and then finds the project done (project_not_open).
 * The owner's Reopen (actions.ts) undoes it and keeps the history.
 *
 * A router whose finish is explicit (docs/states.md "How a router finishes") never finishes here: only its own
 * project_done does (router-finish.ts). When its run after the approval starts nothing, the stage stays approved and
 * waits: the sweep records that once per router run (the stage's wait, and a router_stayed event with the reason the
 * run gave through project_waiting, or none). The next review action on the stage's set ends the wait (hook.ts).
 *
 * Output: ids only. Nothing here reads document text, notes or titles.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { loadSetStages } from "../states/load.js";
import { stageView } from "../states/model.js";
import { requestBlockWrite } from "../work/block-writer.js";
import { drainQueuedRouting } from "../review-routing/hook.js";
import { notifyParentRouter } from "./parent.js";
import { recordProjectEvent } from "../documents/review.js";
import { stageDocumentId } from "./stage-document.js";
import { LIVE_AGENT_SQL } from "../live-agent.js";
import { notifyProjectChange } from "./events.js";

const log = logger.child({ module: "projects" });

type Tx = Prisma.TransactionClient;

interface Candidate {
  projectId: string;
  stageId: string;
  setId: string;
  /** A children stage (docs/states.md check 5): its router started nothing more after its child projects. */
  children?: boolean;
  /** The router's finish (docs/states.md "How a router finishes"); a children stage finishes as before either way. */
  finish?: string;
  /** The newest router run that ran after the newest review action and succeeded: the one that started nothing. */
  runId?: string;
  routerAgentId?: string | null;
}

/**
 * Open projects whose newest stage has no outcome, has a set, and whose router ran (and succeeded) after the newest
 * review action on that set, with no router job of the set still queued, starting or held. Read in one query.
 */
async function candidates(db: PrismaClient | Tx, projectIds: readonly string[] | null): Promise<Candidate[]> {
  const only = projectIds ? Prisma.sql`AND p."id" IN (${Prisma.join(projectIds)})` : Prisma.empty;
  return db.$queryRaw<Candidate[]>`
    SELECT p."id" AS "projectId", s."id" AS "stageId", s."setId" AS "setId", p."routerAgentId" AS "routerAgentId",
      COALESCE(a."routerFinish", 'implicit') AS "finish", run."id" AS "runId"
    FROM "Project" p
    LEFT JOIN "Agent" a ON a."id" = p."routerAgentId" AND ${Prisma.raw(LIVE_AGENT_SQL("a"))}
    JOIN LATERAL (
      SELECT st."id", st."setId", st."outcome" FROM "Stage" st
      WHERE st."projectId" = p."id" ORDER BY st."position" DESC LIMIT 1
    ) s ON true
    JOIN LATERAL (
      SELECT r."id" FROM "ReviewJob" j JOIN "Run" r ON r."id" = j."routerRunId"
      WHERE j."setId" = s."setId" AND r."status" = 'succeeded'
        AND r."startedAt" >= COALESCE((
          SELECT max(e."createdAt") FROM "DocumentReviewEvent" e
          JOIN "Document" d ON d."id" = e."documentId"
          WHERE d."setId" = s."setId"
        ), r."startedAt")
        AND r."startedAt" >= COALESCE(p."reopenedAt", r."startedAt")
      ORDER BY r."startedAt" DESC LIMIT 1
    ) run ON true
    WHERE p."state" = 'open' AND s."outcome" IS NULL AND s."setId" IS NOT NULL ${only}
      AND NOT EXISTS (
        SELECT 1 FROM "ReviewJob" j
        WHERE j."setId" = s."setId" AND j."outcome" IN ('queued', 'starting', 'held')
      )`;
}

/**
 * Open projects whose newest stage is an open children stage whose child projects have all finished, and whose
 * router, asked after the last of them, ran (and succeeded) on the project's work (the set of its newest stage that
 * has one) and left no router job of it queued, starting or held: the router started nothing more.
 */
async function childrenCandidates(db: PrismaClient | Tx, projectIds: readonly string[] | null): Promise<Candidate[]> {
  const only = projectIds ? Prisma.sql`AND p."id" IN (${Prisma.join(projectIds)})` : Prisma.empty;
  const rows = await db.$queryRaw<Candidate[]>`
    SELECT p."id" AS "projectId", s."id" AS "stageId", w."setId" AS "setId"
    FROM "Project" p
    JOIN LATERAL (
      SELECT st."id", st."shape", st."outcome" FROM "Stage" st
      WHERE st."projectId" = p."id" ORDER BY st."position" DESC LIMIT 1
    ) s ON true
    JOIN LATERAL (
      SELECT st."setId" FROM "Stage" st
      WHERE st."projectId" = p."id" AND st."setId" IS NOT NULL ORDER BY st."position" DESC LIMIT 1
    ) w ON true
    WHERE p."state" = 'open' AND s."outcome" IS NULL AND s."shape" = 'children' ${only}
      AND EXISTS (SELECT 1 FROM "Project" c WHERE c."parentProjectId" = p."id")
      AND NOT EXISTS (
        SELECT 1 FROM "Project" c WHERE c."parentProjectId" = p."id" AND c."state" NOT IN ('done', 'ended')
      )
      AND EXISTS (
        SELECT 1 FROM "ReviewJob" j JOIN "Run" r ON r."id" = j."routerRunId"
        WHERE j."setId" = w."setId" AND r."status" = 'succeeded'
          AND r."startedAt" >= COALESCE((
            SELECT max(c."endedAt") FROM "Project" c WHERE c."parentProjectId" = p."id"
          ), r."startedAt")
          AND r."startedAt" >= COALESCE(p."reopenedAt", r."startedAt")
      )
      AND NOT EXISTS (
        SELECT 1 FROM "ReviewJob" j
        WHERE j."setId" = w."setId" AND j."outcome" IN ('queued', 'starting', 'held')
      )`;
  return rows.map((r) => ({ ...r, children: true }));
}

/** Whether any run working for the project (its router runs and every run below them) is pending or running. */
async function hasLiveRun(tx: Tx, projectId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ one: number }[]>`
    WITH RECURSIVE tree AS (
      SELECT "id" FROM "Run" WHERE "projectId" = ${projectId}
      UNION
      SELECT r."id" FROM "Run" r JOIN tree t ON r."parentRunId" = t."id"
    )
    SELECT 1 AS one FROM "Run" r JOIN tree t ON t."id" = r."id"
    WHERE r."status" IN ('pending', 'running')
    LIMIT 1`;
  return rows.length > 0;
}

/**
 * One candidate, when it still holds inside the transaction: finished (returns "finished"), or, for an explicit
 * router, its stage waits (returns "stayed"); else "none".
 */
async function finishOne(db: PrismaClient, c: Candidate, now: Date): Promise<"finished" | "stayed" | "none"> {
  const outcome = await db.$transaction(async (tx): Promise<"finished" | "stayed" | "none"> => {
    const locked = await tx.$queryRaw<{ state: string }[]>`
      SELECT "state" FROM "Project" WHERE "id" = ${c.projectId} FOR UPDATE`;
    if (locked[0]?.state !== "open") return "none";
    const still = await (c.children ? childrenCandidates : candidates)(tx, [c.projectId]);
    if (still.length !== 1 || still[0].stageId !== c.stageId) return "none";
    if (await hasLiveRun(tx, c.projectId)) return "none";
    if (!c.children) {
      const loaded = (await loadSetStages(tx, [c.setId])).get(c.setId);
      // The whole stage as stored (every document counted, whoever reads it later): only an approved stage finishes.
      if (!loaded || stageView(loaded.facts, now).state !== "approved") return "none";
    }
    const explicit = !c.children && still[0].finish === "explicit" && !!still[0].runId;
    if (explicit) {
      // The router's run started nothing and did not say the work is done: the stage waits, once per router run.
      const stage = await tx.stage.findUniqueOrThrow({
        where: { id: c.stageId },
        select: { waitAt: true, waitRunId: true, waitReason: true },
      });
      if (stage.waitAt && stage.waitRunId === still[0].runId) return "none";
      const reason = stage.waitRunId === still[0].runId ? stage.waitReason : null;
      await tx.stage.update({
        where: { id: c.stageId },
        data: { waitAt: now, waitRunId: still[0].runId, waitReason: reason },
      });
      return "stayed";
    }
    await tx.stage.update({
      where: { id: c.stageId },
      data: { outcome: "last_done", waitAt: null, waitRunId: null, waitReason: null },
    });
    await tx.project.update({ where: { id: c.projectId }, data: { state: "done", endedAt: now } });
    return "finished";
  });
  if (outcome === "stayed") await recordStay(db, c);
  // Pages showing the project hear it finish, or its stage wait (events.ts).
  if (outcome !== "none") await notifyProjectChange(db, c.projectId);
  return outcome;
}

/**
 * The project's history shows the stay (docs/states.md "How a router finishes"): a router_stayed event on the stage's
 * document, by the router's run, with its reason (stored redacted by project_waiting). Never throws: the wait stands.
 */
async function recordStay(db: PrismaClient, c: Candidate): Promise<void> {
  try {
    const stage = await db.stage.findUniqueOrThrow({
      where: { id: c.stageId },
      select: { waitRunId: true, waitReason: true },
    });
    const run = stage.waitRunId
      ? await db.run.findUnique({ where: { id: stage.waitRunId }, select: { id: true, agentId: true } })
      : null;
    const documentId = await stageDocumentId(db, { stageId: c.stageId });
    if (!run || !documentId) return;
    await recordProjectEvent(db, {
      documentId,
      viewer: { kind: "agent", agentId: run.agentId, runId: run.id },
      kind: "router_stayed",
      note: stage.waitReason,
    });
  } catch (err) {
    log.warn(
      { projectId: c.projectId, errorName: err instanceof Error ? err.name : typeof err },
      "router stay not recorded",
    );
  }
}

/**
 * After a project finished (here, or by its router's project_done): its parent's router is asked what comes next,
 * and its issue's documents block is written again. Never throws.
 */
export async function afterProjectFinished(db: PrismaClient, projectId: string): Promise<void> {
  const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err);
  // A child project that finished: its parent's router is asked what comes next (docs/states.md, children stage).
  try {
    if (await notifyParentRouter(db, projectId)) await drainQueuedRouting(db).catch(() => 0);
  } catch (err) {
    log.warn({ projectId, errorName: errorName(err) }, "finished project's parent not told");
  }
  try {
    // The issue's documents block shows the project's state.
    const issue = await db.project.findUnique({ where: { id: projectId }, select: { workItemId: true } });
    if (issue?.workItemId) await requestBlockWrite(db, issue.workItemId);
  } catch (err) {
    log.warn({ projectId, errorName: errorName(err) }, "finished project's issue block not requested");
  }
}

/**
 * Finishes the open projects whose last stage is approved, or is a children stage whose child projects all finished,
 * and whose router started nothing more (all of them, or
 * only `projectIds`). Returns the ids finished. Never throws: the leader tick goes on to its other chores. A failure
 * reading the candidates is logged and finishes nothing; a failure on one project is logged (ids and the error name)
 * and the others go on; a failed issue-block request after a finish is logged as that, the finish stands.
 */
export async function finishIdleProjects(
  db: PrismaClient,
  options: { projectIds?: readonly string[]; now?: Date } = {},
): Promise<string[]> {
  if (options.projectIds && options.projectIds.length === 0) return [];
  const now = options.now ?? new Date();
  const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err);
  let found: Candidate[];
  try {
    const ids = options.projectIds ?? null;
    found = [...(await candidates(db, ids)), ...(await childrenCandidates(db, ids))];
  } catch (err) {
    log.warn({ errorName: errorName(err) }, "finished projects not read");
    return [];
  }
  const finished: string[] = [];
  for (const c of found) {
    try {
      if ((await finishOne(db, c, now)) !== "finished") continue;
    } catch (err) {
      log.warn({ projectId: c.projectId, errorName: errorName(err) }, "project not finished");
      continue;
    }
    finished.push(c.projectId);
    await afterProjectFinished(db, c.projectId);
  }
  return finished;
}
