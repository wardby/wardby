/**
 * Finishing a brief again while the project it started still runs (#721 critic check G4). Its owner chooses:
 * `keep` lets the project run on (the finish is recorded, nothing starts: review-routing/hook.ts holds it), or
 * `start_over` stops that project first (every stage of it, as Stop work on Projects does, and the runs still going)
 * and then finishes, so the router starts afresh from the new version. finishDocument refuses a person's finish with
 * neither (document_finish_refused `project_running`).
 *
 * Ids and fixed text only: the stop reason is a constant, so nothing a person or agent wrote reaches a log or event.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, requireDocumentAccess, type Viewer } from "./access.js";
import { finishDocument, stopIfAllowed } from "./finish.js";
import { briefLiveProject } from "./next-stage.js";
import type { Cipher, ReviewView } from "./review.js";
import { walkChains } from "../work/chains.js";
import { setWorkState, type WorkStateTarget } from "../work/work-state.js";
import type { RunStopper } from "../work/stop-runs.js";

export type FinishThen = "start_over" | "keep";
export const FINISH_THEN: readonly FinishThen[] = ["start_over", "keep"];

/** The reason a started-over project's stages record (shown as their Stopped reason). */
export const START_OVER_REASON = "Started over from a new version of its brief";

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

/** Finishes a document; for a brief whose project still runs, `then` says what happens to that project first. */
export async function finishBrief(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; note?: string; then?: FinishThen },
  deps: { runStopper?: RunStopper } = {},
): Promise<{ view: ReviewView; runsStopped: number; runsNotStopped: number }> {
  let stopped = { runsStopped: 0, runsNotStopped: 0 };
  if (input.then === "start_over") {
    // Only the person who owns a draft may start over (finish's own rule); nothing is stopped for anyone else.
    await requireDocumentAccess(db, input.documentId, input.viewer, "read");
    if (input.viewer.kind !== "principal" || (await documentAccess(db, input.documentId, input.viewer)) !== "owner")
      throw new Error("document_finish_refused", { cause: "author" });
    const doc = await db.document.findUniqueOrThrow({ where: { id: input.documentId }, select: { reviewState: true } });
    if (doc.reviewState !== "draft") throw new Error("document_finish_refused", { cause: "state" });
    stopped = await stopBriefProject(db, cipher, { briefId: input.documentId, viewer: input.viewer }, deps);
  }
  const view = await finishDocument(db, cipher, input);
  return { view, ...stopped };
}
