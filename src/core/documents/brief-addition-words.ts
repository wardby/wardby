/**
 * Adding to a finished brief once it is too late to take it back (#721 R6-8): what the page and get_document say.
 * There is no separate action: the brief's own new version is the way (review.ts recomputeAfterPublish puts a finished
 * document its owner edits back to a draft, "reworked", which no router is told about), and finishing that version
 * hands it to the router again, whose run is told what it already started (review-routing/earlier-starts.ts). The
 * agent already working read the earlier version: an edit never reaches or stops it. One source for the review panel
 * and MCP. The browser bundle imports this file, so it must import nothing.
 */

/** The button on a finished brief's Review tab, once Take it back is too late: it puts the cursor in the brief. */
export const ADD_TO_BRIEF_TEXT = "Add to the brief";

/**
 * What adding to a finished brief does, said beside the button and in get_document's reviewText: `version` is the
 * finished version the router's agent started from.
 */
export const addToBriefText = (o: { router: string; agent: string; version: number }): string =>
  `To add to the brief, edit it: your edit makes v${o.version + 1} and puts it back to Working. ${o.agent} started from v${o.version}; your edit does not reach it or stop it. Finish v${o.version + 1} to hand it to ${o.router} again: it is told what it already started and decides what happens next.`;

/**
 * A brief edited after its hand-off started an agent, back in draft: what finishing it again does. `version` is the
 * version that earlier finish handed on.
 */
export const handAgainAfterEditText = (o: { router: string; agent: string; version: number }): string =>
  `${o.router} already started ${o.agent} from v${o.version}. Finishing this version hands it to ${o.router} again: it is told what it already started and decides what happens next. Nothing already started is stopped.`;

/**
 * A brief version as the finish step says it: "v1"; when the stage never linked the brief, "an earlier version" only
 * when one exists (#721 R15 2.4: `current`, the brief's newest version number), else "this version".
 */
const fromText = (version: number | null, current?: number): string =>
  version !== null ? `v${version}` : current !== undefined && current <= 1 ? "this version" : "an earlier version";

/** The label of a project before its first stage is written (next-stage.ts BRIEF_WORK_LABEL). */
const BRIEF_WORK_TEXT = "the work";

/**
 * Before editing a brief whose project is still running (#721 R8-4, critic check G4): finishing the edit asks its
 * owner to stop that project and start over, or keep it running. `stage` is its first stage's label.
 */
export const briefEditHoldText = (stage: string, from: number | null = null, current?: number): string =>
  `${stage === BRIEF_WORK_TEXT ? "The work already started is still running from this brief." : `The project is at ${stage}, written from ${fromText(from, current)} of this brief.`} To add to it, edit the brief: when you finish the new version, you choose to keep going, redo from a stage, or start over from it.`;

/** A finished brief whose owner redid a stage from it (critic round 11): that stage is being built again. */
export const briefRebuildingText = (stage: string): string =>
  `${stage} is being built again from this version of the brief. To add to it, edit the brief: when you finish the new version, you choose to keep going, redo from a stage, or start over from it.`;

/**
 * A brief edited while its project is still running, back in draft (#721 critic check G4, round 10): finishing it
 * asks first. Kept, nothing goes on hold and nothing new starts. `stage` is the stage running now ("the work" before
 * any); `version` is the edit's version.
 */
export const briefHeldDraftText = (stage: string, version: number, from: number | null = null): string => {
  // An earlier version only when one exists (#721 R15 2.4): a draft reopened with no new version yet is the very
  // version the project was written from.
  const which = (from !== null ? from < version : version > 1) ? "an earlier version" : "this version";
  return `${stage === BRIEF_WORK_TEXT ? `The work already started is still running from ${which}.` : `The project is at ${stage}, written from ${which}.`} Finishing v${version} asks you first: keep going, redo from a stage, or start over from v${version}.`;
};

/** Names in a sentence: "A", "A and B", "A, B and C". */
const listText = (names: readonly string[]): string =>
  names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * The finish step's line for a brief whose project still runs (#721 critic check G4): the stage running now and the
 * brief version it was written from (null: it never linked the brief).
 */
export const finishProjectRunningText = (stage: string, from: number | null, current?: number): string =>
  `The project is at ${stage}, written from ${fromText(from, current)} of this brief.`;

/** The three answers (web; MCP finish_document then: "keep" | "redo" | "start_over"). Keep going is the default. */
export const KEEP_GOING_TEXT = "Keep going";
export const keepGoingText = (stage: string, from: number | null, version: number): string =>
  `Keep going: ${stage} continues as is from ${fromText(from)}; stages after it use v${version}. Reviews already given still count.`;
export const REDO_FROM_TEXT = "Redo from";
export const REDO_BUTTON_TEXT = "Redo from this stage";
/** Redo from `stages[at]` (labels, first to current): what is kept, what is written again, what is stopped. */
export const redoText = (stages: readonly string[], at: number, version: number): string => {
  const kept = stages.slice(0, at);
  const after = stages.slice(at + 1);
  const keeps = kept.length
    ? `keeps ${listText(kept)} and the reviews given on ${kept.length === 1 ? "it" : "them"}`
    : "nothing is kept, and reviews given so far no longer count";
  const rest = after.length
    ? `, and ${listText(after)} after it ${after.length === 1 ? "is" : "are"} stopped and built again`
    : "";
  return `Redo ${stages[at]} with v${version}: ${keeps}; ${stages[at]} is written and reviewed again${rest}.`;
};
export const startOverButtonText = (version: number): string => `Start over with v${version}`;
export const startOverText = (version: number): string =>
  `Start over with v${version}: stops everything, including approved stages, and runs the whole loop again. Reviews already given no longer count.`;

/** The reason each stage a redo stopped records (start-over.ts); its page reads it as being built again. */
export const REDO_REASON = "Built again from a new version of its brief";

/** A finish its owner redid a stage from: what its card says in place of a hand-off. */
export const redoneText = (stage: string): string =>
  `Building ${stage} again from this version; the stages before it were kept.`;

/** A redone finish in History, after "finished v<n>". */
export const redoneHistoryText = (stage: string): string => `and asked for ${stage} to be built again`;

/**
 * A finish's recorded choice about the brief's running project, in History after "finished v<n>" (#721 R16 4.3). A
 * redo says its stage instead (redoneHistoryText), once its stage is known.
 */
export function finishThenHistoryText(then: "keep" | "redo" | "start_over"): string {
  return then === "keep"
    ? "and kept the earlier work running"
    : then === "redo"
      ? "and asked for a stage to be built again"
      : "and started over from it";
}

/**
 * The finish action of a brief draft whose project still runs (#721 R16 I4): its step asks first, and Keep going (the
 * default) hands nothing on, so the action says neither "hand to" nor what starts.
 */
export const finishAsksFirstLabel = (version: number): string => `Finish v${version}…`;
/** What finishing that draft does, on its card when no fuller line says it (briefHeldDraftText ends the same way). */
export const finishAsksFirstText = (version: number): string =>
  `Finishing v${version} asks you first: keep going, redo from a stage, or start over from v${version}.`;

/** A finish its owner kept the running project for: what its card says in place of a hand-off. */
export const KEPT_RUNNING_TEXT = "Kept the earlier work running: nothing new started from this version.";

/** A stage a redo stopped, on its own page (critic round 12): it is being built again as a new document. */
export const REBUILT_BANNER_TEXT =
  "This stage was stopped so it can be built again from a new version of the brief. The new one will be its own document; this one can't be edited.";

/** On a stage built again (critic round 13): where it came from, then a link to the stopped copy. */
export const rebuiltFromText = (version: number): string =>
  `Built again from v${version} of its brief, in place of an earlier copy that was stopped.`;
export const openEarlierText = (title: string): string => `Open the earlier ${title}`;
