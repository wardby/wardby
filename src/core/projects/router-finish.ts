/**
 * A router's own word on its project (docs/states.md "How a router finishes"), through two native tools:
 *
 * | Tool            | Allowed                                                | Does                                                    |
 * | --------------- | ------------------------------------------------------ | ------------------------------------------------------- |
 * | project_done    | the newest stage is approved                           | the stage is Last stage done, the project is done, and a |
 * |                 |                                                        | router_done event with the reason is in its history     |
 * | project_waiting | the router's finish is explicit; the newest stage open | keeps the reason for this run: when the run ends having |
 * |                 |                                                        | started nothing, the stage waits on it (finish.ts)      |
 *
 * Only the project's router, in a run working for the project (projects/create.ts projectForRun): any other agent
 * gets document_review_forbidden. A project that is not open: project_not_open. Refusals are codes.
 *
 * Secrets: the reason is text the router wrote. It is redacted by exact value against every agent in the project and
 * the router's own (actions.ts storedReason) before it is stored; results are ids and codes only. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { loadSetStages } from "../states/load.js";
import { stageView } from "../states/model.js";
import { recordProjectEvent } from "../documents/review.js";
import { storedReason, MAX_END_REASON_CHARS } from "./actions.js";
import { projectForRun } from "./create.js";
import { afterProjectFinished } from "./finish.js";
import { stageDocumentId } from "./stage-document.js";
import { notifyProjectChange } from "./events.js";

type Cipher = Parameters<typeof storedReason>[1];

/** The longest reason, in characters (as a Stop reason). */
export const MAX_ROUTER_REASON_CHARS = MAX_END_REASON_CHARS;

const refuse = (code: string): never => {
  throw new Error(code);
};

interface RouterRun {
  runId: string;
  agentId: string;
}

/** The project this router run works for, open, whose router is this run's agent; and its newest stage. */
async function routerProject(db: PrismaClient, run: RouterRun) {
  const projectId = await projectForRun(db, run.runId);
  if (!projectId) return refuse("document_review_forbidden");
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      state: true,
      routerAgentId: true,
      routerAgent: { select: { routerFinish: true } },
      stages: { orderBy: { position: "desc" }, take: 1, select: { id: true, setId: true, outcome: true } },
    },
  });
  if (!project || project.routerAgentId !== run.agentId) return refuse("document_review_forbidden");
  if (project.state !== "open") return refuse("project_not_open");
  return { project, stage: project.stages[0] ?? null };
}

const reasonOf = async (db: PrismaClient, cipher: Cipher, projectId: string, run: RouterRun, reason: string) =>
  storedReason(db, cipher, projectId, reason.slice(0, MAX_ROUTER_REASON_CHARS), [run.agentId]);

/** The router says the work is done (project_done). Refused project_done_not_approved unless the newest stage is. */
export async function routerProjectDone(
  db: PrismaClient,
  cipher: Cipher,
  input: RouterRun & { reason: string },
): Promise<{ projectId: string; state: "done" }> {
  const { project, stage } = await routerProject(db, input);
  if (!stage?.setId || stage.outcome !== null) return refuse("project_done_not_approved");
  const note = await reasonOf(db, cipher, project.id, input, input.reason);
  const now = new Date();
  await db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ state: string }[]>`
      SELECT "state" FROM "Project" WHERE "id" = ${project.id} FOR UPDATE`;
    if (locked[0]?.state !== "open") refuse("project_not_open");
    const current = await tx.stage.findUnique({ where: { id: stage.id }, select: { outcome: true } });
    if (current?.outcome !== null) refuse("project_done_not_approved");
    const loaded = (await loadSetStages(tx, [stage.setId as string])).get(stage.setId as string);
    if (!loaded || stageView(loaded.facts, now).state !== "approved") refuse("project_done_not_approved");
    await tx.stage.update({
      where: { id: stage.id },
      data: { outcome: "last_done", waitAt: null, waitRunId: null, waitReason: null },
    });
    await tx.project.update({ where: { id: project.id }, data: { state: "done", endedAt: now } });
  });
  await notifyProjectChange(db, project.id);
  const documentId = await stageDocumentId(db, { stageId: stage.id });
  if (documentId) {
    await recordProjectEvent(db, {
      documentId,
      viewer: { kind: "agent", agentId: input.agentId, runId: input.runId },
      kind: "router_done",
      note,
    });
  }
  await afterProjectFinished(db, project.id);
  return { projectId: project.id, state: "done" };
}

/**
 * The router says what it is waiting on (project_waiting): kept for this run, and shown once the run ends having
 * started nothing (finish.ts). Refused router_finish_not_explicit for a router whose finish is implicit (its project
 * would finish instead), and project_not_waiting_stage when the newest stage has ended or moved on.
 */
export async function routerProjectWaiting(
  db: PrismaClient,
  cipher: Cipher,
  input: RouterRun & { reason: string },
): Promise<{ projectId: string; stageId: string }> {
  const { project, stage } = await routerProject(db, input);
  if (project.routerAgent?.routerFinish !== "explicit") return refuse("router_finish_not_explicit");
  if (!stage?.setId || stage.outcome !== null) return refuse("project_not_waiting_stage");
  const reason = await reasonOf(db, cipher, project.id, input, input.reason);
  await db.stage.update({
    where: { id: stage.id },
    data: { waitRunId: input.runId, waitReason: reason, waitAt: null },
  });
  return { projectId: project.id, stageId: stage.id };
}
