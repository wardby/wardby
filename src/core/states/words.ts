/**
 * The words every surface shows for a stage (spec section 12), written once from its view (model.ts): the document
 * page's headline and line, the Work card's line, the Projects strip chip and the MCP code. Markers add a page line,
 * a suffix on the Work card and chip, and an MCP marker code. Names are display names only.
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
  page: { headline: string; line: string | null; markers: string[] };
  /** The Work card line; finished stages start "Done: ". */
  work: string;
  /** The Projects strip chip. */
  projects: string;
  mcp: { code: McpCode; markers: McpMarker[] };
}

export type McpCode = StageState;
export type McpMarker = "run_failed" | "update" | "parked" | "issue_conflict";

/** "Lee", "Lee and Priya", "Dana, Lee and Priya". */
export function namesList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** "Mon" within the coming week, otherwise "Jan 5". */
export function shortDate(d: Date, now: Date = new Date()): string {
  const days = (d.getTime() - now.getTime()) / 86_400_000;
  return days >= 0 && days < 7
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

/** The marker line for a stage whose last run failed (also what the page's working bar shows then). */
export const RUN_FAILED_LINE = "The last run failed. Retry, or end the stage.";

/** A document taken out of its plan: listed last, struck through, with this word. */
export const REMOVED_WORD = "Removed";

/**
 * A document's own words (spec section 12), for a document read on its own (a not-chosen option, an archived one) and
 * for each document in a list (the parts list, the plan bar, a Work card's documents). `chosen` names the option a
 * choice kept, for a not-chosen one.
 */
export function documentWords(
  state: DocumentState,
  chosen: string | null = null,
): { headline: string; line: string | null } {
  switch (state) {
    case "not_chosen":
      return { headline: chosen ? `Not chosen · ${chosen} was picked` : "Not chosen", line: null };
    case "archived":
      return { headline: "Archived", line: "Unarchive to bring it back" };
    case "being_written":
      return { headline: "Being written", line: null };
    case "being_revised":
      return { headline: "Being revised", line: null };
    case "in_review":
      return { headline: "In review", line: null };
    case "changes_asked":
      return { headline: "Changes asked", line: null };
    case "approved":
      return { headline: "Approved", line: null };
  }
}

/**
 * The short words for a document in a list, from its stored state through the state model (model.ts documentState):
 * `writing` is whether a run is writing it now. A document taken out of its plan reads "Removed".
 */
export function documentListWords(d: {
  reviewState: string;
  version: number;
  writing?: boolean;
  removed?: boolean;
}): string {
  if (d.removed && d.reviewState !== "rejected" && d.reviewState !== "archived") return REMOVED_WORD;
  const state = documentState({
    id: "",
    reviewState: d.reviewState,
    version: d.version,
    run: d.writing ? { agent: "", status: "running" } : null,
    reviewers: [],
  });
  return documentWords(state).headline;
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
  const markers: string[] = [];
  const mcpMarkers: McpMarker[] = [];
  let work = base.work;
  let projects = base.projects;
  if (v.markers.runFailed) {
    markers.push(RUN_FAILED_LINE);
    work += " · run failed";
    projects += " · failed";
    mcpMarkers.push("run_failed");
  }
  if (v.markers.update) {
    markers.push(`Update incoming from ${v.markers.update.from}`);
    work += " · update incoming";
    projects += " · update";
    mcpMarkers.push("update");
  }
  if (v.markers.parked) {
    const until = v.markers.parked.until ? ` · until ${shortDate(v.markers.parked.until, now)}` : "";
    // On or after its date it is back with the owner (spec section 5).
    const due = parkDue(v.markers.parked, now) ? " · pick it up or extend" : "";
    markers.push(`Parked by ${v.markers.parked.by}${until}${due}`);
    work += v.markers.parked.until ? ` · parked until ${shortDate(v.markers.parked.until, now)}${due}` : " · parked";
    projects = "Parked";
    mcpMarkers.push("parked");
  }
  if (v.markers.issueToConfirm) {
    markers.push("Issue to confirm");
    work += " · issue to confirm";
    projects += " · confirm issue";
    mcpMarkers.push("issue_conflict");
  }
  return { page: { ...base.page, markers }, work, projects, mcp: { code: base.code, markers: mcpMarkers } };
}

function baseWords(
  label: string,
  v: StageView,
): { page: { headline: string; line: string | null }; work: string; projects: string; code: McpCode } {
  const writer = v.writer ?? "the writer";
  switch (v.state) {
    case "not_run":
      return {
        page: { headline: "Not run", line: null },
        work: `${label} · not run`,
        projects: `○ ${label}`,
        code: "not_run",
      };
    case "being_written":
      return {
        page: { headline: "Being written", line: `${writer} is writing v${v.version}` },
        work: `${label} · being written · ${writer}`,
        projects: `${label} · writing`,
        code: "being_written",
      };
    case "being_revised": {
      return {
        page: { headline: `Being revised · v${v.version}`, line: `${writer} is writing v${v.version}` },
        work: `${label} · being revised · ${writer}`,
        projects: `${label} · revising`,
        code: "being_revised",
      };
    }
    case "in_review":
      return {
        page: {
          headline: `In review · ${approvedCount(v.review.approved, v.review.total)}`,
          line: v.waitingFor.length > 0 ? `Waiting for ${namesList(v.waitingFor)}` : null,
        },
        work: `${label} · in review · waiting for ${v.waitingFor.join(", ")}`,
        projects: `${label} · in review`,
        code: "in_review",
      };
    case "changes_asked": {
      const left = v.waitingFor;
      const once = left.length > 0 ? ` once ${namesList(left)} ${left.length > 1 ? "answer" : "answers"}` : "";
      return {
        page: {
          headline: "Changes asked",
          line: `${namesList(v.askedBy) || "A reviewer"} asked for changes. Goes back for v${v.version + 1}${once}.`,
        },
        work:
          left.length > 0
            ? `${label} · changes asked · waiting for ${left.join(", ")}`
            : `${label} · changes asked · going back for v${v.version + 1}`,
        projects: `${label} · changes`,
        code: "changes_asked",
      };
    }
    case "choosing":
      return {
        page: { headline: "Choosing", line: `Pick one of ${v.optionCount} directions` },
        work: `${label} · choosing · waiting for ${v.owner}`,
        projects: `${label} · choosing`,
        code: "choosing",
      };
    case "waiting_on_children": {
      const left = v.children.total - v.children.done;
      return {
        page: { headline: "Waiting on child projects", line: `${v.children.done} of ${v.children.total} done` },
        work: `${label} · ${v.children.done} of ${v.children.total} done`,
        projects: `Waiting on ${left} ${left === 1 ? "ticket" : "tickets"}`,
        code: "waiting_on_children",
      };
    }
    case "approved":
      if (v.facts.done) {
        return {
          page: { headline: "Approved", line: null },
          work: `Done: ${label} · approved`,
          projects: `${label} ✓`,
          code: "approved",
        };
      }
      return {
        page: {
          headline: "Approved · picking next step",
          line: `${v.router ?? "The router"} is choosing what comes next`,
        },
        work: `${label} · approved · ${v.router ?? "router"} choosing`,
        projects: `${label} ✓ · next…`,
        code: "approved",
      };
    case "moved_on":
      return {
        page: { headline: `Approved · moved on to ${v.nextStageLabel ?? "the next stage"} →`, line: null },
        work: `Done: ${label} · moved on to ${v.nextStageLabel ?? "the next stage"}`,
        projects: `${label} ✓ → ${v.nextStageLabel ?? "next"}`,
        code: "moved_on",
      };
    case "last_stage_done":
      return {
        page: { headline: "Approved · project done", line: null },
        work: `Done: ${label} · project done`,
        projects: "Done",
        code: "last_stage_done",
      };
    case "ended": {
      const how = !v.ended
        ? "ended"
        : v.ended.kind === "stopped"
          ? `stopped by ${v.ended.by}`
          : `project marked done by ${v.ended.by}`;
      return {
        page: { headline: `Ended · ${how}`, line: v.ended?.reason ?? null },
        work: `Done: ${label} · ${how}`,
        projects: "Ended",
        code: "ended",
      };
    }
  }
}
