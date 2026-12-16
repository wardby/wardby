/**
 * The words every surface shows for a stage (docs/states.md "Words per state"), written once from its view
 * (model.ts): the one label (markers add to it) and the page's detail line, the Work card's line, the Projects strip
 * chip and the MCP code. Names are display names only.
 */
import {
  documentState,
  parkDue,
  type DocumentState,
  type ProjectState,
  type StageState,
  type StageView,
} from "./model.js";

export interface StageWords {
  code: McpCode;
  /** The one label (docs/states.md "Words per state"): the document page, the Work card and MCP show it. */
  label: string;
  /** The document page's detail line under the label; it adds information and never renames the state. */
  detail: string | null;
  /** The Projects strip chip: the stage's name and the state's name, with each marker's strip word. */
  projects: string;
  mcp: { code: McpCode; markers: McpMarker[] };
}

export type McpCode = StageState;

/** The state names the Projects strip shows (docs/states.md "Words per state", Projects strip column). */
const STATE_NAME: Record<StageState, string> = {
  not_run: "Not run",
  being_written: "Being written",
  being_revised: "Being revised",
  in_review: "In review",
  changes_asked: "Changes asked",
  choosing: "Choosing",
  waiting_on_children: "Waiting on children",
  approved: "Approved",
  moved_on: "Moved on",
  last_stage_done: "Last stage done",
  ended: "Ended",
};
export type McpMarker = "run_failed" | "update" | "parked" | "issue_conflict";

/** "Lee", "Lee and Priya", "Dana, Lee and Priya". */
export function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Mon" within the coming week, otherwise "Jan 5". */
export function shortDate(d: Date, now: Date = new Date()): string {
  const days = (d.getTime() - now.getTime()) / 86_400_000;
  return days > -7 && days < 7
    ? d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** "2 of 3 approved": a stage's or a set's count of approved documents, the one wording every surface uses. */
export function approvedCount(approved: number, total: number): string {
  return `${approved} of ${total} approved`;
}

/** A project's own state line: Open, Parked, Done, or Ended (by whom, when known). */
export function projectWords(state: ProjectState, endedBy: string | null): string {
  switch (state) {
    case "open":
      return "Open";
    case "parked":
      return "Parked";
    case "done":
      return "Done";
    case "ended":
      return endedBy ? `Ended · by ${endedBy}` : "Ended";
  }
}

/** "1 of 3 child projects done". */
export function childProjectsDone(done: number, total: number): string {
  return `${done} of ${total} child ${total === 1 ? "project" : "projects"} done`;
}

/** "stage 2 of 4": where the current stage sits in its project. */
export function stagePosition(at: number, total: number): string {
  return `stage ${at} of ${total}`;
}

/** A stage's detail line once its last run failed (docs/states.md's Run failed marker); the working bar shows it too. */
export const RUN_FAILED_DETAIL = "The last run failed. Retry, or stop.";

/**
 * docs/states.md's In review label: "In review · 1 of 3 approved · waiting for Lee and Priya". A stage's label, and
 * the side bar's document card for one document in review (its own reviewers on its current version).
 */
export function inReviewLabel(approved: number, total: number, waitingFor: readonly string[]): string {
  return (
    `In review · ${approved} of ${total} approved` +
    (waitingFor.length > 0 ? ` · waiting for ${namesList(waitingFor)}` : "")
  );
}

/** A document taken out of its plan: listed last, struck through, with this word. */
export const REMOVED_WORD = "Removed";

/**
 * The short words for a document in a list, from its stored state through the state model (model.ts documentState):
 * `writing` is whether a run is writing it now; `option` whether it is an option or a plan document (model.ts
 * DocumentFacts.option: stored rejected, it reads Not chosen; any other rejected document goes back for a redo). A
 * document taken out of its plan reads "Removed".
 */
export function documentListWords(d: {
  reviewState: string;
  version: number;
  writing?: boolean;
  removed?: boolean;
  option?: boolean;
  /** An option of an options stage: its id and the stage's choice (null before it chooses). */
  id?: string;
  chosenDocumentId?: string | null;
  /** In a set whose stage does not count it (docs/states.md "Content, not in review"). */
  content?: boolean;
}): string {
  if (d.removed && d.reviewState !== "rejected" && d.reviewState !== "archived") return REMOVED_WORD;
  if (d.content && d.reviewState !== "archived") return documentWords("content", null).label;
  const optionsStage =
    d.option && d.chosenDocumentId !== undefined ? { chosenDocumentId: d.chosenDocumentId } : undefined;
  const state = documentState(
    {
      id: d.id ?? "",
      reviewState: d.reviewState,
      version: d.version,
      run: d.writing ? { agent: "", status: "running" } : null,
      reviewers: [],
      ...(d.option ? { option: true } : {}),
    },
    optionsStage,
  );
  return documentWords(state, null).label;
}

/**
 * The headline of a document in no set (its own review, no stage): its words, the version, and the count once it is
 * in review (kept when approved). A forced approval says who forced it, over what (the notes are the server's).
 */
export function ownReviewHeadline(r: {
  reviewState: string;
  version: number;
  approved: number;
  total: number;
  forced?: { byName: string; notes: readonly string[] } | null;
}): string {
  if (r.reviewState === "approved" && r.forced) {
    return [`Approved (forced by ${r.forced.byName})`, ...r.forced.notes].join(" · ");
  }
  const head = `${documentListWords(r)} · v${r.version}`;
  const counting = ["in_review", "changes_requested", "approved"].includes(r.reviewState);
  return counting && r.total > 0 ? `${head} · ${approvedCount(r.approved, r.total)}` : head;
}

/** A document in no set, waiting on reviewers: its headline, then who it waits for (none named: the headline alone). */
export function waitingForLine(headline: string, names: readonly string[]): string {
  return names.length ? `${headline}. Waiting for ${names.join(", ")}.` : headline;
}

const ASK_TO_REOPEN_TAIL = "To change it, ask someone who can edit it to reopen it.";
/** The tail of a locked page's banner for a viewer who may not reopen it. */
export const ASK_TO_REOPEN = `It's locked. ${ASK_TO_REOPEN_TAIL}`;

/**
 * A locked page's banner (approved, rejected or archived): its state words and version, that it is locked, and what
 * the viewer may do. `after` follows the way-out button when the viewer may reopen or unarchive it.
 */
export function lockedLine(i: {
  stateWords: string;
  version: number;
  archived: boolean;
  canAct: boolean;
  inStage: boolean;
  agentName: string | null;
}): { text: string; after: string | null } {
  const head = `${i.stateWords} (v${i.version})`;
  if (!i.canAct) {
    const tail = i.archived
      ? " To change it, ask its owner to unarchive it."
      : i.inStage
        ? ""
        : ` ${ASK_TO_REOPEN_TAIL}`;
    return { text: `${head} and locked.${tail}`, after: null };
  }
  return {
    text: `${head}. It's locked, so it can't be edited${i.agentName ? ` or sent to ${i.agentName}` : ""}.`,
    after: " to make changes.",
  };
}

export function stageWords(label: string, v: StageView, now: Date = new Date()): StageWords {
  const base = baseWords(label, v);
  const mcpMarkers: McpMarker[] = [];
  let shown = base.label;
  let detail = base.detail;
  let projects = `${label} · ${STATE_NAME[base.code]}`;
  // An explicit router waiting on a requirement: the chip says so (docs/states.md "Approved, waiting on a reason").
  if (v.waiting) projects += " · Waiting on";
  if (v.markers.runFailed) {
    shown += " · run failed";
    projects += " · Run failed";
    detail = RUN_FAILED_DETAIL;
    mcpMarkers.push("run_failed");
  }
  if (v.markers.update) {
    const { from, version } = v.markers.update;
    const what = v.markers.update.applying ? "Being updated" : "Update incoming";
    shown += ` · ${what} from ${from}${version === null ? "" : ` v${version}`}`;
    projects += " · Update";
    mcpMarkers.push("update");
  }
  if (v.markers.parked) {
    const at = v.markers.parked.until;
    // On or after its date it is back with the owner (docs/states.md "Parked, date passed").
    const until = at ? (parkDue(v.markers.parked, now) ? " · was due " : " until ") + shortDate(at, now) : "";
    shown += ` · Parked by ${v.markers.parked.by}${until}`;
    projects += " · Parked";
    mcpMarkers.push("parked");
  }
  if (v.markers.issueToConfirm) {
    const { set, project } = v.markers.issueToConfirm;
    shown += ` · Issue to confirm: ${project ? `${set} or ${project}` : set}`;
    projects += " · Issue to confirm";
    mcpMarkers.push("issue_conflict");
  }
  return {
    code: base.code,
    label: shown,
    detail,
    projects,
    mcp: { code: base.code, markers: mcpMarkers },
  };
}

/**
 * The Active pill on an open stage's project page card and strip chip (docs/states.md "The Active pill"), by who has
 * it: the viewer, a working agent, the working router, someone else, or nobody. Null when the stage is not open (not
 * run, or done). `mine` is the viewer being one of who has it (model.ts waitsOn); `readable` false names nobody.
 */
export function activeWords(v: StageView, mine: boolean, readable = true): string | null {
  if (v.facts.done || v.state === "not_run") return null;
  const { holder, working } = v.facts;
  if (!readable || holder.length === 0) return "Active";
  if (mine) return "Active · Needs you";
  if (working)
    return v.router !== null && holder[0] === v.router
      ? `Active · ${v.router} choosing`
      : `Active · ${holder[0]} writing`;
  return `Active · waiting for ${namesList(holder)}`;
}

/** A document read on its own (an option, an archived document): docs/states.md's Not chosen and Archived rows. */
export function documentWords(state: DocumentState, chosen: string | null): { label: string; detail: string | null } {
  switch (state) {
    case "not_chosen":
      return { label: chosen ? `Not chosen · ${chosen} was picked` : "Not chosen", detail: null };
    case "archived":
      return { label: "Archived", detail: "Unarchive to bring it back" };
    case "option":
      return { label: "Option · not chosen yet", detail: null };
    case "chosen":
      return { label: "Chosen", detail: null };
    case "content":
      return { label: "Content · not in review", detail: null };
    case "being_written":
      return { label: "Being written", detail: null };
    case "being_revised":
      return { label: "Being revised", detail: null };
    case "in_review":
      return { label: "In review", detail: null };
    case "changes_asked":
      return { label: "Changes asked", detail: null };
    case "approved":
      return { label: "Approved", detail: null };
  }
}

/** " for Priya's changes and 3 comments" (docs/states.md's Being revised label table); empty when nobody asked. */
function revisedFor(v: StageView): string {
  if (v.askedBy.length === 0) return "";
  const own = v.askedBy.map((n) => `${n}'s`);
  const who = own.length === 1 ? own[0] : `${own.slice(0, -1).join(", ")} and ${own[own.length - 1]}`;
  const comments = v.openThreads === 0 ? "" : ` and ${v.openThreads} ${v.openThreads === 1 ? "comment" : "comments"}`;
  return ` for ${who} changes${comments}`;
}

function baseWords(label: string, v: StageView): { label: string; detail: string | null; code: McpCode } {
  switch (v.state) {
    case "not_run":
      return {
        label: "Not run",
        detail: null,
        code: "not_run",
      };
    case "being_written":
      return {
        label: v.writer ? `Being written · ${v.writer} is writing v${v.version}` : "Being written · nobody is writing",
        detail: v.writer ? null : "Send it for review, or start a run.",
        code: "being_written",
      };
    case "being_revised": {
      return {
        label: v.writer
          ? `Being revised · ${v.writer} is writing v${v.version}${revisedFor(v)}`
          : `Being revised · v${v.version} · nobody is writing`,
        detail: v.writer ? null : "Send it for review, or start a run.",
        code: "being_revised",
      };
    }
    case "in_review":
      return {
        label: inReviewLabel(v.review.approved, v.review.total, v.waitingFor),
        detail: null,
        code: "in_review",
      };
    case "changes_asked": {
      return {
        label: `Changes asked · going back for v${v.version + 1}`,
        detail: `${namesList(v.askedBy) || "A reviewer"} asked for changes. Goes back for v${v.version + 1}.`,
        code: "changes_asked",
      };
    }
    case "choosing":
      return {
        label: `Choosing · pick one of ${v.optionCount} directions · waiting for ${v.owner}`,
        detail: null,
        code: "choosing",
      };
    case "waiting_on_children": {
      return {
        label: `Waiting on children · ${v.children.done} of ${v.children.total} done`,
        detail: null,
        code: "waiting_on_children",
      };
    }
    case "approved": {
      const approved = v.forced
        ? `Approved without waiting by ${v.forced.by}` +
          (v.forced.skipped.length > 0 ? ` (${v.forced.skipped.join(", ")} skipped)` : "")
        : "Approved";
      // Not in a project: no router comes next (docs/states.md "Approved, not in a project").
      if (v.facts.done) {
        return {
          label: `${approved} · no next step`,
          detail: null,
          code: "approved",
        };
      }
      // An explicit router waiting on a requirement (docs/states.md "Approved, waiting on a reason"): its reason, stored
      // redacted, or the router named with no reason given.
      if (v.waiting) {
        return {
          label: v.waiting.reason
            ? `${approved} · waiting on: ${v.waiting.reason}`
            : `${approved} · waiting on ${v.router ?? "the router"} · no reason given`,
          detail: null,
          code: "approved",
        };
      }
      return {
        label: `${approved} · ${v.router ?? "the router"} is choosing what comes next`,
        detail: null,
        code: "approved",
      };
    }
    case "moved_on":
      return {
        label: `Moved on · to ${v.nextStageLabel ?? "the next stage"}`,
        detail: null,
        code: "moved_on",
      };
    case "last_stage_done":
      return {
        label: "Last stage done · project done",
        detail: null,
        code: "last_stage_done",
      };
    case "ended": {
      const how = !v.ended
        ? "ended"
        : v.ended.kind === "stopped"
          ? `stopped by ${v.ended.by}`
          : `project marked done by ${v.ended.by}`;
      return {
        label: `Ended · ${how}`,
        detail: v.ended?.reason ?? null,
        code: "ended",
      };
    }
  }
}
