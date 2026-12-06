/**
 * A document page keeps its "who has this now" line live while it is about to change (#721 R7-8). A live event
 * arrives when this document changes, but not when its router starts, decides, or starts the next stage's agent: those
 * happen elsewhere. While the review shows one of those passing states ("starts in about a minute", "is deciding what
 * starts next…", a job still being claimed or queued), the review panel asks again every few seconds until it
 * settles (review-ui.ts watchSettle), so no reload is needed for the line to move on.
 */
import type { ReviewPayload } from "./api.js";

/** Job outcomes that are about to become something else (a router about to run, or being started). */
const PASSING_OUTCOMES = new Set(["settling", "settle_leased", "starting", "queued"]);

/** A router's run still deciding (work/state.ts routerDecidingNowText) ends in this. */
const DECIDING_TAIL = "is deciding what starts next…";

/** Whether the review shows a state that changes without an event on this document. */
export function reviewInFlux(review: Pick<ReviewPayload, "routing"> | null | undefined): boolean {
  const routing = review?.routing;
  if (!routing) return false;
  const last = routing.lastVerdict;
  if (last && (last.settling || last.pending || last.queued)) return true;
  return routing.jobs.some(
    (j) => j.outcome === null || PASSING_OUTCOMES.has(j.outcome) || (j.decision ?? "").endsWith(DECIDING_TAIL),
  );
}
