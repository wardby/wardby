/**
 * Pure state types for the work index: a row's state (RowState, filled from the state model by loader.ts rowState) and
 * one coarse state for a child ticket. No I/O.
 */
import type { StageState } from "../states/model.js";
import type { McpMarker } from "../states/words.js";

/**
 * The row's state, all from the state model (states/model.ts stageView, states/words.ts stageWords): its MCP code and
 * marker codes, the Work card line, and the three facts. `line` is display words; `code` and `markers` are codes and
 * are never shown beside them.
 */
export interface RowState {
  code: StageState;
  markers: McpMarker[];
  /** The state's one label (stageWords().label), as the Work card and MCP show it: names are display names. */
  line: string;
  done: boolean;
  /** Who has the work, by display name; empty for nobody. */
  holder: string[];
  working: boolean;
  /** Every readable document is archived: the row is on no tab. */
  archived: boolean;
  /**
   * Its tab: approved once done; waiting when the viewer is one of the holders (or acts for the owner while the owner
   * holds it); active otherwise; null when archived.
   */
  tab: "waiting" | "active" | "approved" | null;
  /**
   * The web page's words for the stage, all from states/words.ts stageWords (never page-written): the stage's label,
   * the document page's headline (the state chip) and line (the sentence), and one line per marker. Display text with
   * display names; web only (MCP's rows leave it out, mcp/tools/work.ts mcpRow).
   */
  words: { stage: string; headline: string; sentence: string | null };
  /**
   * Web only, for Waiting for me's groups: the stage waits on the viewer alone and on nothing else (review, changes
   * or a choice), so its next step starts when they act.
   */
  blocking: boolean;
  /**
   * Web only, Waiting for me's uncounted Coming to you: a counted document is being written or revised and the viewer
   * is one of its reviewers, so it comes to them once it is sent.
   */
  comingToYou: boolean;
}

export type DocState = "draft" | "in_review" | "changes_requested" | "approved" | "rejected" | "archived";

export type CoarseChild = "story" | "plan" | "building" | "pr_open" | "merged";

/** Story, plan, building, PR open, merged: the furthest signal wins; "building" only when the input says a build is running. */
export function coarseChild(input: {
  storyDone: boolean;
  plan: "none" | "review" | "approved";
  building: boolean;
  pr: "none" | "open" | "merged";
}): CoarseChild {
  if (input.pr === "merged") return "merged";
  if (input.pr === "open") return "pr_open";
  if (input.building) return "building";
  if (input.storyDone) return "plan";
  return "story";
}

export function coarseLabel(c: CoarseChild): string {
  switch (c) {
    case "story":
      return "story";
    case "plan":
      return "plan";
    case "building":
      return "building";
    case "pr_open":
      return "PR open";
    case "merged":
      return "merged";
  }
}
