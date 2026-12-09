/**
 * The project progress strip (spec section 2a), pure. Stages are a project's own sets: those with a stage label its
 * router still declares first, in the order of its loopStages (#721), when the viewer can read them; then the rest in the order they link (Inputs,
 * then creation time). Once the work splits into child tickets a final Children stage follows.
 */
import { BRIEF_STAGE_LABEL, coarseLabel, type CoarseChild, type SetState } from "./state.js";
import type { WorkingMark } from "./working.js";

/** A stage's mark; "parked" and "stopped" are a set a person holds (#721), whatever its documents' progress. */
export type StageMark = "done" | "progress" | "partial" | "todo" | "parked" | "stopped";

export interface StripStage {
  /** Null when the viewer cannot read the set: the stage keeps its mark but not its name. */
  label: string | null;
  mark: StageMark;
  sub: string;
  here: boolean;
  href: string | null;
  setId: string | null;
  working: WorkingMark | null;
}

export interface StripChild {
  key: string;
  title: string | null;
  coarse: CoarseChild;
  href: string | null;
  working: WorkingMark | null;
}

export interface StripInputStage {
  setId: string;
  name: string;
  readable: boolean;
  state: SetState;
  /** Parked or stopped by a person: the stage's mark says so. Null (or absent) when active. */
  workState?: "parked" | "stopped" | "completed" | null;
  createdAt: Date;
  inputs: string[];
  /**
   * Its stage label's place in its router's current loopStages; null (or absent) for none or one no longer declared.
   * Used only when the set is readable: an unreadable set orders as unstaged.
   */
  stageOrder?: number | null;
  /** Supplied by the caller (this function builds no URLs); ignored for an unreadable stage. */
  href: string | null;
}

/** The `here` value for the Children stage, which has no set. */
export const CHILDREN_STAGE_KEY = "children";

/**
 * Sets with a declared stage the viewer can read first, by its place in loopStages (ties by creation time); then the
 * rest, dependencies first (a set follows the sets it links), ties by creation time; a cycle falls back to creation
 * order. A set the viewer cannot read orders as unstaged: its place never tells them it has a stage, or which.
 */
function orderStages(stages: StripInputStage[]): StripInputStage[] {
  const byTime = [...stages].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const isStaged = (s: StripInputStage) => s.readable && s.stageOrder != null;
  const staged = byTime.filter(isStaged).sort((a, b) => (a.stageOrder as number) - (b.stageOrder as number));
  if (staged.length === 0) return byLinks(byTime);
  return [...staged, ...byLinks(byTime.filter((s) => !isStaged(s)))];
}

function byLinks(byTime: StripInputStage[]): StripInputStage[] {
  const ids = new Set(byTime.map((s) => s.setId));
  const placed = new Set<string>();
  const out: StripInputStage[] = [];
  while (out.length < byTime.length) {
    const next =
      byTime.find(
        (s) => !placed.has(s.setId) && s.inputs.every((i) => !ids.has(i) || i === s.setId || placed.has(i)),
      ) ?? byTime.find((s) => !placed.has(s.setId));
    if (!next) break;
    placed.add(next.setId);
    out.push(next);
  }
  return out;
}

function stageMark(state: SetState, workState: "parked" | "stopped" | "completed" | null | undefined): StageMark {
  // Marked done (#721 recovery 4) reads as a done stage.
  if (workState === "completed") return "done";
  if (workState) return workState;
  if (state.done) return "done";
  if (state.progress.approved > 0) return "partial";
  if (state.tone === "review" || state.tone === "changes" || state.tone === "choose") return "progress";
  return "todo";
}

function childrenMark(children: StripChild[]): StageMark {
  const merged = children.filter((c) => c.coarse === "merged").length;
  if (merged === children.length) return "done";
  if (merged > 0) return "partial";
  return children.some((c) => c.coarse !== "story") ? "progress" : "todo";
}

/** Callers pass only non-archived sets (spec 2a: archiving every set of a project removes it). */
export function buildStrip(input: { stages: StripInputStage[]; children: StripChild[] }): {
  stages: StripStage[];
  children: StripChild[];
  done: boolean;
  here: string | null;
} {
  const stages: StripStage[] = orderStages(input.stages).map((s) => ({
    label: s.readable ? s.name : null,
    mark: stageMark(s.state, s.workState),
    sub: s.readable ? s.state.summary : "",
    here: false,
    href: s.readable ? s.href : null,
    setId: s.setId,
    working: null,
  }));
  if (input.children.length > 0) {
    const merged = input.children.filter((c) => c.coarse === "merged").length;
    stages.push({
      label: "Children",
      mark: childrenMark(input.children),
      sub: `${merged} of ${input.children.length} merged`,
      here: false,
      href: null,
      setId: null,
      working: null,
    });
  }

  // Stopped work has ended (#721): like done, it is never "here", and a project whose every set is done or stopped is
  // finished. Parked work only pauses.
  const hereIdx = stages.findIndex((s) => s.mark !== "done" && s.mark !== "stopped");
  let here: string | null = null;
  if (hereIdx >= 0) {
    here = stages[hereIdx].setId ?? CHILDREN_STAGE_KEY;
    // Marked Current only when the viewer can name it (#721 R7-1): a stage they cannot read keeps the project open
    // (and `here` for the caller) but shows no nameless "Current".
    stages[hereIdx].here = stages[hereIdx].label !== null;
  }
  return {
    stages,
    children: input.children,
    done: stages.length > 0 && hereIdx < 0 && input.children.every((c) => c.coarse === "merged"),
    here,
  };
}

/**
 * How a finished strip ended (#721 4f): "Done" only when every stage is done; "Stopped" when every stage was stopped;
 * otherwise "Ended · 1 done, 2 stopped". `ended` is true unless every stage is done (shown muted, never green).
 */
export function stripEndText(
  all: (Pick<StripStage, "mark" | "sub"> & { label?: string | null; setId?: string | null })[],
): { text: string; ended: boolean; kind: "done" | "stopped" | "ended" } {
  // Stages only: the brief leads the strip but is not a stage of the work, so it is never counted as done (R15-known-3).
  const stages = all.filter((s) => !(s.label === BRIEF_STAGE_LABEL && (s.setId ?? null) === null));
  // A stage built again reads "Built again" on its chip: counted under those words, never as "stopped" (#721 step C).
  const rebuilt = (s: Pick<StripStage, "sub">) => s.sub === REBUILT_STAGE_TEXT || s.sub === REBUILDING_STAGE_TEXT;
  const done = stages.filter((s) => s.mark === "done").length;
  const again = stages.filter((s) => s.mark === "stopped" && rebuilt(s)).length;
  const stopped = stages.filter((s) => s.mark === "stopped" && !rebuilt(s)).length;
  if (stopped === 0 && again === 0) return { text: "Done", ended: false, kind: "done" };
  if (done === 0 && again === 0) return { text: "Stopped", ended: true, kind: "stopped" };
  const parts = [
    `${done} done`,
    ...(stopped || !again ? [`${stopped} stopped`] : []),
    ...(again ? [`${again} built again`] : []),
  ];
  return { text: `Ended · ${parts.join(", ")}`, ended: true, kind: "ended" };
}

/**
 * The set whose Stop ends its project (#721 R15 1.4, D7): the one stage not yet done or stopped, when it is a set.
 * Null while another stage is open (a parked one included) or nothing is. The brief is not a stage of the work, as in
 * stripEndText; an issue's children stage has no set, so a set's Stop never ends an issue that has one open.
 */
export function lastOpenStage(
  all: readonly (Pick<StripStage, "mark" | "setId"> & { label?: string | null })[],
): string | null {
  const open = all.filter(
    (s) => !(s.label === BRIEF_STAGE_LABEL && s.setId === null) && s.mark !== "done" && s.mark !== "stopped",
  );
  return open.length === 1 ? open[0].setId : null;
}

/** A stage a redo stopped, on the strip (critic round 13): being built again, then built again once its copy is written. */
export const REBUILDING_STAGE_TEXT = "Being built again";
export const REBUILT_STAGE_TEXT = "Built again";

/**
 * After a redo (critic round 12): the work on the stage before a stage being built again (its router deciding, or the
 * agent it started before that agent writes) is for the rebuilt stage, so the mark moves there unless it has its own.
 */
export function workingOnRebuilt(
  stages: readonly StripStage[],
  rebuilt: ReadonlySet<string>,
  /** Of those, the ones whose new copy is written (next-stage.ts rebuiltCopyOf). */
  copied: ReadonlySet<string> = new Set(),
): StripStage[] {
  // Its label says what is happening to it, never a bare "Stopped" beside the router at work on it.
  const out = stages.map((s) =>
    s.setId && rebuilt.has(s.setId) && s.label !== null
      ? { ...s, sub: copied.has(s.setId) ? REBUILT_STAGE_TEXT : REBUILDING_STAGE_TEXT }
      : { ...s },
  );
  for (let i = 0; i + 1 < out.length; i++) {
    const next = out[i + 1];
    if (out[i].working && next.setId && rebuilt.has(next.setId) && !next.working) {
      next.working = out[i].working;
      out[i].working = null;
    }
  }
  return out;
}

/** The strip's mark on the stage the work is at now (never "you": the viewer may only be watching). */
export const CURRENT_STAGE_TEXT = "Current";

/** D11's coarse states in order: a child ticket's own strip when it has no set of its own. */
const COARSE_ORDER: readonly CoarseChild[] = ["story", "plan", "building", "pr_open", "merged"];

/**
 * A child ticket's strip from its coarse state alone (story, plan, building, PR open, merged): the states before it
 * done, it in progress and Current (merged: every stage done), the rest not started. `working` marks the stage
 * the ticket is at.
 */
export function coarseStrip(coarse: CoarseChild, working: WorkingMark | null): StripStage[] {
  const at = COARSE_ORDER.indexOf(coarse);
  const merged = coarse === "merged";
  return COARSE_ORDER.map((c, i) => {
    const label = coarseLabel(c);
    return {
      label: label.charAt(0).toUpperCase() + label.slice(1),
      mark: i < at || merged ? "done" : i === at ? "progress" : "todo",
      sub: "",
      here: i === at && !merged,
      href: null,
      setId: null,
      working: i === at && !merged ? working : null,
    };
  });
}
