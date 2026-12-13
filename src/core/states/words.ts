/**
 * The words every surface shows for a stage (docs/states.md "Words per state"), written once from its view
 * (model.ts): the one label (markers add to it) and the page's detail line, the Work card's line, the Projects strip
 * chip and the MCP code. Names are display names only.
 */
import { parkDue, type DocumentState, type StageState, type StageView } from "./model.js";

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

export function stageWords(label: string, v: StageView, now: Date = new Date()): StageWords {
  const base = baseWords(label, v);
  const mcpMarkers: McpMarker[] = [];
  let shown = base.label;
  let detail = base.detail;
  let projects = `${label} · ${STATE_NAME[base.code]}`;
  if (v.markers.runFailed) {
    shown += " · run failed";
    projects += " · Run failed";
    detail = "The last run failed. Retry, or stop.";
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

/** A document read on its own (an option, an archived document): docs/states.md's Not chosen and Archived rows. */
export function documentWords(state: DocumentState, chosen: string | null): { label: string; detail: string | null } {
  switch (state) {
    case "not_chosen":
      return { label: chosen ? `Not chosen · ${chosen} was picked` : "Not chosen", detail: null };
    case "archived":
      return { label: "Archived", detail: "Unarchive to bring it back" };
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
        label:
          `In review · ${v.review.approved} of ${v.review.total} approved` +
          (v.waitingFor.length > 0 ? ` · waiting for ${namesList(v.waitingFor)}` : ""),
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
