/**
 * The automatic fix round's task header, read back. Pure (no dispatch
 * imports), so the run-end events can tell a fix round's run apart from a
 * mention's without importing the fix-round dispatcher.
 */
import { splitTaskOverride } from "./untrusted-content.js";

/** The fix round's header block: written only by wardby (a mention's says "Requested by @<login>"). */
export function reviewFixHeader(prNumber: number, repository: string): string {
  return [`[GitHub PR #${prNumber}]`, `Repository: ${repository}`, "Requested by the wardby review"].join("\n");
}

export const FIX_REQUEST_PREFIX = "Request comment:\nAutomatic fix round ";

/**
 * Whether a run's stored task is an automatic fix round's for this pull
 * request: the continuation hint, then exactly the fix header, then the fix
 * request. Every one of those sections is written by wardby, and a mention's
 * header (the first section after the hint a person could influence) names
 * its author instead, so a comment cannot pass for a fix round.
 */
export function isReviewFixTask(taskOverride: string | null, repository: string, prNumber: number): boolean {
  return reviewFixRoundOf(taskOverride, repository, prNumber) !== null;
}

/** The round and cap of an automatic fix round's task for this pull request, else null (see isReviewFixTask). */
export function reviewFixRoundOf(
  taskOverride: string | null,
  repository: string,
  prNumber: number,
): { round: number; maxRounds: number } | null {
  if (!taskOverride) return null;
  const sections = splitTaskOverride(taskOverride).task.split("\n\n");
  if (
    sections.length < 3 ||
    !sections[0].startsWith(`[This request is a follow-up on PR #${prNumber}, `) ||
    sections[1] !== reviewFixHeader(prNumber, repository) ||
    !sections[2].startsWith(FIX_REQUEST_PREFIX)
  )
    return null;
  const m = /^(\d+) of (\d+) for PR #/.exec(sections[2].slice(FIX_REQUEST_PREFIX.length));
  return m ? { round: Number(m[1]), maxRounds: Number(m[2]) } : null;
}
