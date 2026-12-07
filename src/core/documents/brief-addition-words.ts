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
 * Before editing a brief whose project is going (#721 R8-4): the edit puts its first stage on hold, and its owner
 * chooses there. `stage` is that stage's label.
 */
export const briefEditHoldText = (stage: string): string =>
  `Editing the brief now puts ${stage} on hold: you then choose to redo it from the new version or keep it.`;

/**
 * A brief edited while its project is going, back in draft (#721 R8-4): its first stage is on hold for the edit, and
 * finishing it hands nothing on. `version` is the edit's version.
 */
export const briefHeldDraftText = (stage: string, version: number): string =>
  `${stage} is on hold for this edit: on ${stage}, choose to redo it from v${version} or keep it.`;

/**
 * A brief edited while the agent its router started is still writing, before any stage is in review (#721 R8-4):
 * finishing it hands nothing on, and that work goes on hold for the edit once it is in review. `version` is the edit's.
 */
export const briefWorkHeldDraftText = (version: number): string =>
  `Finishing v${version} hands nothing on: the work already started goes on hold for it once it is in review, and you choose there to redo it or keep it.`;
