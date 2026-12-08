/**
 * Finishing a brief again while the project it started still runs (#721 critic check G4). Its owner chooses:
 * `keep` lets the project run on (the finish is recorded, nothing starts: review-routing/hook.ts holds it; the stages
 * after the current one read the new version), `redo` from a stage keeps the stages before it and builds that stage
 * and the ones after it again from the new version (they are stopped, and the router of the stage before is asked
 * again), or `start_over` stops that project first (every stage of it, as Stop work on Projects does, and the runs
 * still going) and then finishes, so the router starts afresh from the new version. Redo from the first stage is
 * start over. finishDocument refuses a person's finish with none (document_finish_refused `project_running`).
 *
 * Ids and fixed text only: the stop reason is a constant, so nothing a person or agent wrote reaches a log or event.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, requireDocumentAccess, type Viewer } from "./access.js";
import { finishDocument, stopIfAllowed } from "./finish.js";
import { briefLiveProject, briefStages, stagesRunningRunIds, type BriefStage } from "./next-stage.js";
import { runReviewHooks } from "./review-hooks.js";
import { REDO_REASON } from "./brief-addition-words.js";
import type { Cipher, ReviewView } from "./review.js";
import { walkChains } from "../work/chains.js";
import { setWorkState, type WorkStateTarget } from "../work/work-state.js";
import type { RunStopper } from "../work/stop-runs.js";

export { briefStages, type BriefStage } from "./next-stage.js";

export type FinishThen = "start_over" | "keep" | "redo";
export const FINISH_THEN: readonly FinishThen[] = ["start_over", "keep", "redo"];

/** The reason a started-over project's stages record (shown as their Stopped reason). */
export const START_OVER_REASON = "Started over from a new version of its brief";
export { REDO_REASON } from "./brief-addition-words.js";

/**
 * Stops the project the brief started that is still running: each live first stage's whole chain (its issue, when
 * the work is linked to one), then nothing else. Returns the runs really stopped and those still going.
 */
export async function stopBriefProject(
  db: PrismaClient,
  cipher: Cipher,
  input: { briefId: string; viewer: Viewer },
  deps: { runStopper?: RunStopper } = {},
): Promise<{ runsStopped: number; runsNotStopped: number }> {
  const live = await briefLiveProject(db, input.briefId);
  let runsStopped = 0;
  let runsNotStopped = 0;
  if (!live) return { runsStopped, runsNotStopped };
  const chains = await walkChains(db, live.setIds);
  const seen = new Set<string>();
  for (const setId of live.setIds) {
    const c = chains.get(setId);
    const target: WorkStateTarget = c?.issue ? { workItemId: c.issue.workItemId } : { work: c?.firstSetId ?? setId };
    const key = JSON.stringify(target);
    if (seen.has(key)) continue;
    seen.add(key);
    const stop = (t: WorkStateTarget) =>
      setWorkState(db, cipher, { target: t, state: "stopped", reason: START_OVER_REASON, viewer: input.viewer }, deps);
    // A first stage nothing is written in yet is in no one's work list: it is the whole project, stopped alone.
    const r = await stop(target).catch((err: unknown) => {
      if ("work" in target && err instanceof Error && err.message === "work_not_found") return stop({ setId });
      throw err;
    });
    runsStopped += r.runsStopped;
    runsNotStopped += r.runsNotStopped;
  }
  // The agents its router started that are still going (one may not have written a stage yet): each stopped only
  // when the person may stop it (stop_run's rule), as Stop the work does.
  if (input.viewer.kind === "principal") {
    const viewer = input.viewer;
    for (const runId of live.runningRunIds) {
      const r = await stopIfAllowed(db, viewer, deps.runStopper, runId, START_OVER_REASON, "stop_work");
      if (r === "stopped") runsStopped++;
      else if (r === "refused") runsNotStopped++;
    }
  }
  return { runsStopped, runsNotStopped };
}

/** Only the person who owns a draft may stop its project (finish's own rule); nothing is stopped for anyone else. */
async function requireOwnerDraft(db: PrismaClient, documentId: string, viewer: Viewer): Promise<void> {
  await requireDocumentAccess(db, documentId, viewer, "read");
  if (viewer.kind !== "principal" || (await documentAccess(db, documentId, viewer)) !== "owner")
    throw new Error("document_finish_refused", { cause: "author" });
  const doc = await db.document.findUniqueOrThrow({ where: { id: documentId }, select: { reviewState: true } });
  if (doc.reviewState !== "draft") throw new Error("document_finish_refused", { cause: "state" });
}

/**
 * Stops `stages` (the chosen one and every one after it) and the runs still going from them and from the router of
 * the stage before, each run only when the person may stop it.
 */
async function stopStages(
  db: PrismaClient,
  cipher: Cipher,
  input: { before: BriefStage; stages: BriefStage[]; viewer: Viewer },
  deps: { runStopper?: RunStopper },
): Promise<{ runsStopped: number; runsNotStopped: number }> {
  let runsStopped = 0;
  let runsNotStopped = 0;
  const going = await stagesRunningRunIds(db, [input.before, ...input.stages]);
  for (const stage of input.stages) {
    const r = await setWorkState(
      db,
      cipher,
      { target: { setId: stage.setId }, state: "stopped", reason: REDO_REASON, viewer: input.viewer },
      deps,
    );
    runsStopped += r.runsStopped;
    runsNotStopped += r.runsNotStopped;
  }
  if (input.viewer.kind === "principal") {
    for (const runId of going) {
      const r = await stopIfAllowed(db, input.viewer, deps.runStopper, runId, REDO_REASON, "stop_work");
      if (r === "stopped") runsStopped++;
      else if (r === "refused") runsNotStopped++;
    }
  }
  return { runsStopped, runsNotStopped };
}

/**
 * Asks the router of the stage before the redone one again (the shared routing path): a `brief_changed` event on its
 * reviewed document, carrying the brief, its new version and the redone stage's label, so its router starts the
 * redone stage from it.
 */
async function askAgain(
  db: PrismaClient,
  input: { before: BriefStage; stage: BriefStage; briefId: string; viewer: Viewer },
): Promise<void> {
  const [doc, brief] = await Promise.all([
    db.document.findUniqueOrThrow({
      where: { id: input.before.documentId },
      select: { reviewState: true, currentVersion: { select: { number: true } } },
    }),
    db.document.findUniqueOrThrow({
      where: { id: input.briefId },
      select: { currentVersion: { select: { number: true } } },
    }),
  ]);
  const actorId = input.viewer.kind === "principal" ? input.viewer.principalId : null;
  const event = await db.documentReviewEvent.create({
    data: {
      documentId: input.before.documentId,
      actorPrincipalId: actorId,
      kind: "brief_changed",
      fromState: doc.reviewState,
      toState: doc.reviewState,
      versionNumber: doc.currentVersion?.number ?? 1,
      // The redone stage's label too: the brief's card says which stage is being built again.
      evidence: {
        briefId: input.briefId,
        version: brief.currentVersion?.number ?? 1,
        stage: input.stage.label,
        stageSetId: input.stage.setId,
      },
    },
    select: { id: true },
  });
  await runReviewHooks(db, { documentId: input.before.documentId, eventIds: [event.id], actorId });
}

/** Finishes a document; for a brief whose project still runs, `then` says what happens to that project first. */
export async function finishBrief(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; note?: string; then?: FinishThen; redoFrom?: string },
  deps: { runStopper?: RunStopper } = {},
): Promise<{ view: ReviewView; runsStopped: number; runsNotStopped: number }> {
  let stopped = { runsStopped: 0, runsNotStopped: 0 };
  let then = input.then;
  // Read before anything is stopped: the finish records the choice only when the project was running (#721 R16 I2).
  const projectRan = (await briefLiveProject(db, input.documentId)) !== null;
  let redo: { before: BriefStage; stages: BriefStage[] } | null = null;
  if (then === "redo") {
    await requireOwnerDraft(db, input.documentId, input.viewer);
    const stages = await briefStages(db, input.documentId);
    const at = stages.findIndex((s) => s.setId === input.redoFrom);
    if (at < 0) throw new Error("document_finish_refused", { cause: "stage" });
    // Redo from the first stage keeps nothing: it is start over.
    if (at === 0) then = "start_over";
    else redo = { before: stages[at - 1], stages: stages.slice(at) };
  }
  if (then === "start_over") {
    await requireOwnerDraft(db, input.documentId, input.viewer);
    stopped = await stopBriefProject(db, cipher, { briefId: input.documentId, viewer: input.viewer }, deps);
  }
  if (redo) stopped = await stopStages(db, cipher, { ...redo, viewer: input.viewer }, deps);
  // Redo keeps the project (its first stages stay): the finish is held as Keep's, and the stage before is asked again.
  const { redoFrom: _, ...finish } = input;
  // Recorded as the owner chose it (#721 R16 4.3): a redo is held as Keep's by the hook, and History says redo.
  const view = await finishDocument(db, cipher, { ...finish, then: redo ? "redo" : then, projectRan });
  if (redo)
    await askAgain(db, { before: redo.before, stage: redo.stages[0], briefId: input.documentId, viewer: input.viewer });
  return { view, ...stopped };
}
