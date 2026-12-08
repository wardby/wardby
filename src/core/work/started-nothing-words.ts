/**
 * A hand-off that started nothing (#721 R16 4.1): one label, and one sentence with a reason and a way forward, for the
 * brief's page, its Work row, Waiting for me and MCP. The reason is enumerated from facts the router run left behind
 * (brief-handoff.ts nothingReasonOf), never the router's own words. Describes the step (D8): no agent name here; the
 * router's name stays in the Routing details. Pure strings: the browser bundle imports them too.
 */

/** Why a router's run on a finished brief started nothing. */
export type NothingReason =
  /** Its run ran out of budget. */
  | { kind: "budget" }
  /** Its run failed (an error, refused at start, or lost). */
  | { kind: "run_failed" }
  /** Someone stopped its run. */
  | { kind: "stopped" }
  /** It tried to start the next stage's agent and the start was refused. */
  | { kind: "start_refused" }
  /** The owner already has a project of the same name (another brief of theirs, with work started from it). */
  | { kind: "name_taken"; name: string }
  /** The hand-off was refused before a run started: the run refused (a budget or a limit), or the router gone. */
  | { kind: "refused" }
  /** The agent it was handed to is no longer a router. */
  | { kind: "not_a_router" }
  /** It ran to the end and chose not to start anything. */
  | { kind: "chose_nothing" };

/** The pill and the card heading. Amber: nothing failed for the reader, but it waits on them. */
export const NOTHING_STARTED_LABEL = "Nothing started";

/** The link that opens the Routing details, where the router's run is listed (its name is said there). */
export const SEE_WHAT_HAPPENED_TEXT = "See what happened";

/** The help article that explains it (help/errors/handoff-started-nothing.md). */
export const NOTHING_STARTED_HELP = "errors/handoff-started-nothing";

/** "Nothing started: <reason>. <way forward>." */
export function nothingStartedText(r: NothingReason | null | undefined): string {
  switch (r?.kind) {
    case "budget":
      return "Nothing started: the budget for choosing the next stage ran out. Raise the router's budget, then hand it again.";
    case "run_failed":
      return "Nothing started: choosing the next stage failed. Hand it again; if it fails again, see the run in Routing details.";
    case "stopped":
      return "Nothing started: choosing the next stage was stopped. Hand it again when you are ready.";
    case "start_refused":
      return "Nothing started: starting the next stage was refused. See the run in Routing details, then hand it again.";
    case "refused":
      return "Nothing started: the run that chooses the next stage was refused, often for its budget or a limit. Check the router's budget, then hand it again.";
    case "not_a_router":
      return "Nothing started: the agent it was handed to no longer routes work. Turn routing back on for it, or choose another router, then hand it again.";
    case "name_taken":
      return `Nothing started: a project named "${r.name}" already exists. Reopen it, or rename this brief and hand it again.`;
    default:
      return "Nothing started: it chose not to start anything. See the run in Routing details, add what it needs to the brief, then hand it again.";
  }
}
