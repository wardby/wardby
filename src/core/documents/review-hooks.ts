/**
 * After-commit review hooks, in order (#646, spec §3.2): the issue documents block's request (work/block-writer.ts),
 * the plan hook (approval, build chain), the review action hook (the router), then the router's level memory
 * (agent-levels.ts, #721 §11). They run after the action's transaction commits; neither can undo or fail it.
 */
import type { PrismaClient } from "#prisma";
import { planReviewHook } from "../plans/approval.js";
import { requestBlockWritesForDocument } from "../work/block-writer.js";
import { refreshLevelMemoryForDocument } from "./agent-levels.js";

export interface ReviewAction {
  documentId: string;
  /** Every review event the action wrote, in order (chooseOption writes several). */
  eventIds: string[];
  /** The person who acted, or null for an agent or guest. */
  actorId: string | null;
  /**
   * The run the action was made for, when its events record none: a plan publish submits as the plan's owner
   * for the planner run, so routing continues that run's job. Attribution in the events is unchanged.
   */
  actorRunId?: string;
  /**
   * The router hook skips this action: a plan publish routes its documents' submits once, after the last one
   * (runReviewActionHook), so the router starts once and sees the whole plan.
   */
  deferRouting?: boolean;
  /**
   * A stage close (close-stage.ts): every open document of a set closed at once. The router hears it as "stage
   * closed" on the set, never as a choice between options.
   */
  stageClosed?: boolean;
  /** Set by runReviewHooks: this action completed its plan set's approval (the plan hook claimed it). */
  planApprovalClaimed?: boolean;
}
export type ReviewActionHook = (db: PrismaClient, action: ReviewAction) => Promise<void>;

let actionHook: ReviewActionHook | undefined;

export function setReviewActionHook(next: ReviewActionHook | undefined): void {
  actionHook = next;
}

/** The installed review action hook, if any (for wiring checks). */
export function getReviewActionHook(): ReviewActionHook | undefined {
  return actionHook;
}

/** The review action hook (the router) alone, for an action whose per-document hooks already ran. Never throws. */
export async function runReviewActionHook(db: PrismaClient, action: ReviewAction): Promise<void> {
  try {
    await actionHook?.(db, action);
  } catch {
    // The action hook logs its own failures by name.
  }
}

export async function runReviewHooks(db: PrismaClient, action: ReviewAction): Promise<void> {
  // Every review event and choice changes what the issue's documents block shows (work index spec §3). First, so no
  // later hook's failure can skip it; it never throws, and the block is rendered when it is written, not now.
  await requestBlockWritesForDocument(db, action.documentId);
  const plan = await planReviewHook()?.(db, action.documentId, action.actorId);
  try {
    await actionHook?.(db, plan?.approvalClaimed ? { ...action, planApprovalClaimed: true } : action);
  } catch {
    // The action hook logs its own failures by name; a review action is never failed by it.
  }
  // A decision on a gate document may change an agent's record (#721 §11): the router's level memory follows. Never
  // throws.
  await refreshLevelMemoryForDocument(db, action.documentId);
}
