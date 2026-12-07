/**
 * A reviewer's chip as the document page shows it beside their name (review-ui.ts): pure, so the page and the MCP
 * Apps card (mcp/apps/card-data.ts) word it the same.
 */
export interface ChipInput {
  verdict: "none" | "approved" | "changes_requested";
  versionNumber: number | null;
  /** The verdict counts now (it is on the current version). */
  current: boolean;
  /** The work is parked, stopped or done (#721 R8-3): no verdict is coming, so the chip does not say "yet". */
  ended?: boolean;
}

/** A reviewer who has not given a verdict (#721 VX): never "Waiting", which is a document's state. */
export const NO_VERDICT_TEXT = "No verdict yet";
/** The same on work that ended (#721 R8-3). */
export const NO_VERDICT_ENDED_TEXT = "No verdict";

export function reviewerChip(r: ChipInput): string {
  if (r.verdict === "none" || r.versionNumber === null) return r.ended ? NO_VERDICT_ENDED_TEXT : NO_VERDICT_TEXT;
  const label = r.verdict === "approved" ? "Approved" : "Changes requested";
  if (r.current) return `${label} v${r.versionNumber}`;
  return `${label} v${r.versionNumber} · older version`;
}
