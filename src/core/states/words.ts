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

export function stageWords(label: string, v: StageView, now: Date = new Date()): StageWords {
  const base = baseWords(label, v);
  const mcpMarkers: McpMarker[] = [];
  let shown = base.label;
  let detail = base.detail;
  let work = base.work;
  let projects = base.projects;
  if (v.markers.runFailed) {
    shown += " · run failed";
    detail = "The last run failed. Retry, or stop.";
    work += " · run failed";
    projects += " · failed";
    mcpMarkers.push("run_failed");
  }
  if (v.markers.update) {
    shown += ` · Update incoming from ${v.markers.update.from}`;
    work += " · update incoming";
    projects += " · update";
    mcpMarkers.push("update");
  }
  if (v.markers.parked) {
    const until = v.markers.parked.until ? ` until ${shortDate(v.markers.parked.until, now)}` : "";
    shown += ` · Parked by ${v.markers.parked.by}${until}`;
    // On or after its date it is back with the owner (spec section 5).
    const due = parkDue(v.markers.parked, now) ? " · pick it up or extend" : "";
    work += v.markers.parked.until ? ` · parked until ${shortDate(v.markers.parked.until, now)}${due}` : " · parked";
    projects = "Parked";
    mcpMarkers.push("parked");
  }
  if (v.markers.issueToConfirm) {
    shown += " · Issue to confirm";
    work += " · issue to confirm";
    projects += " · confirm issue";
    mcpMarkers.push("issue_conflict");
  }
  return {
    code: base.code,
    label: shown,
    detail,
    work,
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

function baseWords(
  label: string,
  v: StageView,
): { label: string; detail: string | null; work: string; projects: string; code: McpCode } {
  const writer = v.writer ?? "the writer";
  switch (v.state) {
    case "not_run":
      return {
        label: "Not run",
        detail: null,
        work: `${label} · not run`,
        projects: `○ ${label}`,
        code: "not_run",
      };
    case "being_written":
      return {
        label: `Being written · ${writer} is writing v${v.version}`,
        detail: null,
        work: `${label} · being written · ${writer}`,
        projects: `${label} · writing`,
        code: "being_written",
      };
    case "being_revised": {
      return {
        label: `Being revised · ${writer} is writing v${v.version}`,
        detail: null,
        work: `${label} · being revised · ${writer}`,
        projects: `${label} · revising`,
        code: "being_revised",
      };
    }
    case "in_review":
      return {
        label:
          `In review · ${v.review.approved} of ${v.review.total} approved` +
          (v.waitingFor.length > 0 ? ` · waiting for ${namesList(v.waitingFor)}` : ""),
        detail: null,
        work: `${label} · in review · waiting for ${v.waitingFor.join(", ")}`,
        projects: `${label} · in review`,
        code: "in_review",
      };
    case "changes_asked": {
      const left = v.waitingFor;
      const once = left.length > 0 ? ` once ${namesList(left)} ${left.length > 1 ? "answer" : "answers"}` : "";
      return {
        label: `Changes asked · going back for v${v.version + 1}`,
        detail: `${namesList(v.askedBy) || "A reviewer"} asked for changes. Goes back for v${v.version + 1}${once}.`,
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
        label: `Choosing · pick one of ${v.optionCount} directions · waiting for ${v.owner}`,
        detail: null,
        work: `${label} · choosing · waiting for ${v.owner}`,
        projects: `${label} · choosing`,
        code: "choosing",
      };
    case "waiting_on_children": {
      const left = v.children.total - v.children.done;
      return {
        label: `Waiting on children · ${v.children.done} of ${v.children.total} done`,
        detail: null,
        work: `${label} · ${v.children.done} of ${v.children.total} done`,
        projects: `Waiting on ${left} ${left === 1 ? "ticket" : "tickets"}`,
        code: "waiting_on_children",
      };
    }
    case "approved":
      if (v.facts.done) {
        return {
          label: "Approved",
          detail: null,
          work: `Done: ${label} · approved`,
          projects: `${label} ✓`,
          code: "approved",
        };
      }
      return {
        label: `Approved · ${v.router ?? "the router"} is choosing what comes next`,
        detail: null,
        work: `${label} · approved · ${v.router ?? "router"} choosing`,
        projects: `${label} ✓ · next…`,
        code: "approved",
      };
    case "moved_on":
      return {
        label: `Moved on · to ${v.nextStageLabel ?? "the next stage"}`,
        detail: null,
        work: `Done: ${label} · moved on to ${v.nextStageLabel ?? "the next stage"}`,
        projects: `${label} ✓ → ${v.nextStageLabel ?? "next"}`,
        code: "moved_on",
      };
    case "last_stage_done":
      return {
        label: "Last stage done · project done",
        detail: null,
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
        label: `Ended · ${how}`,
        detail: v.ended?.reason ?? null,
        work: `Done: ${label} · ${how}`,
        projects: "Ended",
        code: "ended",
      };
    }
  }
}
