/**
 * A reviewer's chip as the document page shows it beside their name (review-ui.ts): pure, so the page and the MCP
 * Apps card (mcp/apps/card-data.ts) word it the same.
 */
export interface ChipInput {
  verdict: "none" | "approved" | "changes_requested";
  versionNumber: number | null;
  /** The verdict counts now (it is on the current version). */
  current: boolean;
}

export function reviewerChip(r: ChipInput): string {
  if (r.verdict === "none" || r.versionNumber === null) return "Waiting";
  const label = r.verdict === "approved" ? "Approved" : "Changes requested";
  if (r.current) return `${label} v${r.versionNumber}`;
  return `${label} v${r.versionNumber} · older version`;
}
