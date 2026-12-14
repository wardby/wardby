/**
 * The words a review shows at its head, from the state model (states/words.ts): the one source for the web document
 * page (web/api.ts reviewJson) and the MCP card (mcp/apps/card-data.ts), so both read the same.
 */
import type { DocumentState } from "../states/model.js";
import { documentListWords, documentWords, ownReviewHeadline, waitingForLine } from "../states/words.js";
import type { ReviewView } from "./review.js";

/** Document states that come from the document's place in its stage, not its own stored state. */
const PLACED = new Set<string>(["option", "chosen", "not_chosen", "content"]);

export function reviewWords(view: ReviewView): { headline: string; stateWords: string; waitingLine: string | null } {
  return {
    // The words for the review's headline and the document's own state, from the state model (states/words.ts): the
    // stage's headline in a set, the document's own in none.
    headline: view.stage
      ? view.stage.headline
      : ownReviewHeadline({
          reviewState: view.state,
          version: view.currentVersion,
          approved: view.progress.approved,
          total: view.progress.total,
          forced: view.forced,
        }),
    // A stored rejection of an option or a plan document reads Not chosen; of any other, Changes asked (model.ts).
    // An option, the chosen one, or a document its stage does not count reads its place in the stage (model.ts).
    stateWords:
      view.stage?.of === "document" && PLACED.has(view.stage.state)
        ? documentWords(view.stage.state as DocumentState, null).label
        : documentListWords({
            reviewState: view.state,
            version: view.currentVersion,
            option: view.option,
          }),
    // In no set: the headline and who it still waits for (reviewers without a current approval), states/words.ts.
    waitingLine: view.stage
      ? null
      : waitingForLine(
          ownReviewHeadline({
            reviewState: view.state,
            version: view.currentVersion,
            approved: view.progress.approved,
            total: view.progress.total,
            forced: view.forced,
          }),
          view.reviewers.filter((x) => !(x.verdict === "approved" && x.current)).map((x) => x.name),
        ),
  };
}
