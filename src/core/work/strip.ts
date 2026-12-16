/**
 * The project progress strip (spec sections 6 and 12), pure: one chip per stored stage (and per router stage list
 * entry not run, from the caller), in position order, with its
 * words from the state model (states/words.ts stageWords().projects), its MCP code and marker codes, and its three
 * facts. The project-level line comes from the project's stored state. Nothing here is inferred from set links.
 */
import { shownFacts, type ProjectState, type ShownFacts, type StageView } from "../states/model.js";
import { activeWords, stageWords, type McpCode, type McpMarker } from "../states/words.js";

/** The strip symbol: ✓ done, ● open, ○ not run. `partial` is kept for older block text and is not produced here. */
export type StageMark = "done" | "progress" | "partial" | "todo";

export interface StripStage {
  /** Null for a router stage list entry the project has not run (no stored stage). */
  stageId: string | null;
  /** The stage's set, when it has one. */
  setId: string | null;
  /** Null when the viewer cannot read the stage: it keeps its mark and codes, not its name or words. */
  label: string | null;
  /** The Projects chip (spec section 12), e.g. "Directions · in review"; null when the viewer cannot read the stage. */
  chip: string | null;
  mark: StageMark;
  code: McpCode;
  markers: McpMarker[];
  /** Done, who has it, is someone working. `holder` is empty when the viewer cannot read the stage. */
  facts: ShownFacts;
  /**
   * The Active pill (docs/states.md "The Active pill"): on every open stage, e.g. "Active · Needs you"; null when the
   * stage is not run or done. An unreadable open stage reads "Active" alone.
   */
  active: string | null;
  /**
   * Navigation only, never drawn as a pill: the stage the page opens on, the earliest open stage that waits on the
   * viewer, else the earliest open stage.
   */
  here: boolean;
  /** Its router stage list entry is optional: the router may skip it. */
  optional: boolean;
  href: string | null;
}

export interface StripInputStage {
  /** Null for a router stage list entry the project has not run (no stored stage). */
  stageId: string | null;
  setId: string | null;
  position: number;
  label: string;
  readable: boolean;
  view: StageView;
  /** Supplied by the caller (this module builds no URLs); ignored for an unreadable stage. */
  href: string | null;
  /** Its router stage list entry is optional (from the caller's stage list); false when unknown. */
  optional?: boolean;
  /** The stage waits on the viewer (model.ts waitsOn); false when unknown or unreadable. */
  mine?: boolean;
}

export interface Strip {
  stages: StripStage[];
  /** The project is done or ended. */
  done: boolean;
  /** The `here` stage's id, or null. */
  here: string | null;
}

const CLOSED = new Set<StageView["state"]>(["moved_on", "last_stage_done", "ended"]);

function markOf(view: StageView): StageMark {
  if (view.facts.done) return "done";
  if (view.state === "not_run") return "todo";
  return "progress";
}

export function buildStrip(input: { state: ProjectState; stages: StripInputStage[] }, now: Date = new Date()): Strip {
  const ordered = [...input.stages].sort((a, b) => a.position - b.position);
  const finished = input.state === "done" || input.state === "ended";
  const open = (s: StripInputStage) => !CLOSED.has(s.view.state) && s.view.state !== "not_run" && !s.view.facts.done;
  const mine = (s: StripInputStage) => open(s) && s.readable && (s.mine ?? false);
  const firstMine = ordered.findIndex(mine);
  const hereIdx = finished ? -1 : firstMine >= 0 ? firstMine : ordered.findIndex(open);
  const stages = ordered.map((s, i): StripStage => {
    const words = stageWords(s.label, s.view, now);
    return {
      stageId: s.stageId,
      setId: s.setId,
      label: s.readable ? s.label : null,
      chip: s.readable ? words.projects : null,
      mark: markOf(s.view),
      code: words.mcp.code,
      markers: words.mcp.markers,
      facts: s.readable ? shownFacts(s.view.facts) : { ...shownFacts(s.view.facts), holder: [] },
      active: finished || !open(s) ? null : activeWords(s.view, mine(s), s.readable),
      here: i === hereIdx,
      optional: s.optional ?? false,
      href: s.readable ? s.href : null,
    };
  });
  return { stages, done: finished, here: hereIdx >= 0 ? stages[hereIdx].stageId : null };
}

/** A project's own state line (states/words.ts projectWords; re-exported for its callers). */
export { projectWords as projectLine } from "../states/words.js";
