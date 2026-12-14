/**
 * The review buttons' labels: the one source for the web document page (web/app/review-model.ts) and the MCP card
 * (mcp/apps/card-data.ts), so the same action reads the same on both.
 */

/** The verdict buttons name the version they judge. Request changes opens a step that asks why, so it ends with "…". */
export const verdictLabels = (read: number) => ({
  approve: `Approve v${read}`,
  changes: `Request changes on v${read}…`,
});

/** Force approve's name: in a set it is the final approver's "Approve without waiting" (spec section 7). */
export const forceLabel = (inSet: boolean): string => (inSet ? "Approve without waiting" : "Force approve");

/** The reviewer picker's buttons: Start review on a draft, Edit reviewers once it is in review. */
export const START_REVIEW = "Start review";
export const EDIT_REVIEWERS = "Edit reviewers";

/** An option's own Choose, on its page while its stage is Choosing. */
export const CHOOSE_THIS_OPTION = "Choose this option";

/** A Work row's main button (core/work/lanes.ts leadOf): open the document to review, or go and choose. */
export const OPEN_TO_REVIEW = "Open to review";
export const CHOOSE_FROM_ROW = "Choose…";
