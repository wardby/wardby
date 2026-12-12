/**
 * The words every surface shows for a stage (spec section 12), written once from its view (model.ts): the document
 * page's headline and line, the Work card's line, the Projects strip chip and the MCP code. Markers add a page line,
 * a suffix on the Work card and chip, and an MCP marker code. Names are display names only.
 */
import { parkDue, type StageState, type StageView } from "./model.js";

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

export function stageWords(label: string, v: StageView, now: Date = new Date()): StageWords {
  const base = baseWords(label, v);
  const markers: string[] = [];
  const mcpMarkers: McpMarker[] = [];
  let work = base.work;
  let projects = base.projects;
  if (v.markers.runFailed) {
    markers.push("The last run failed. Retry, or end the stage.");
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
          headline: `In review · ${v.review.approved} of ${v.review.total} approved`,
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
