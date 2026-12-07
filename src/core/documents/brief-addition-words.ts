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
 * Before editing a brief whose project is still running (#721 R8-4, critic check G4): finishing the edit asks its
 * owner to stop that project and start over, or keep it running. `stage` is its first stage's label.
 */
export const briefEditHoldText = (stage: string): string =>
  `${stage} is still running from this brief. To add to it, edit the brief: when you finish the new version, you choose to stop ${stage} and start over from it, or keep ${stage} running.`;

/**
 * A brief edited while its project is still running, back in draft (#721 R8-4, critic check G4): finishing it asks
 * first. `version` is the edit's version; `holds` when keeping puts that first stage on hold for the edit.
 */
export const briefHeldDraftText = (stage: string, version: number, holds = true): string =>
  `${stage} is still running from an earlier version. Finishing v${version} asks you first: stop it and start over from v${version}, or keep it running${holds ? `, and ${stage} goes on hold for this edit so you can redo it or keep it` : ", and nothing new starts"}.`;

/**
 * A brief edited while the agent its router started is still writing, before any stage is in review (#721 R8-4):
 * finishing it asks first; kept, that work goes on hold for the edit once it is in review. `version` is the edit's.
 */
export const briefWorkHeldDraftText = (version: number): string =>
  `The work already started is still running. Finishing v${version} asks you first: stop it and start over from v${version}, or keep it running, and it goes on hold for this edit once it is in review.`;

/** The finish step's heading and line for a brief whose project still runs (#721 critic check G4). */
export const finishProjectRunningText = (stage: string, version: number): string =>
  `${stage} is still running from an earlier version of this brief. Stop it and start over from v${version}, or keep it running and start nothing new?`;

/** The two answers (web buttons; MCP finish_document then: "start_over" | "keep"). */
export const startOverText = (version: number): string => `Stop it and start over from v${version}`;
export const KEEP_RUNNING_TEXT = "Keep it running";

/** A finish its owner kept the running project for: what its card says in place of a hand-off. */
export const KEPT_RUNNING_TEXT = "Kept the earlier work running: nothing new started from this version.";
