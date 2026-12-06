/**
 * Waiting for me's summary (#721 X): the top line, "Moving on without you" (features the viewer owns that need
 * nothing from them) and "Waiting on others" (documents the viewer gave a verdict on, with no outcome yet). Shapes
 * and wording only, shared by the web page and list_work, so both say the same. No database access, nothing logged.
 */
import type { StripStage } from "./strip.js";
import type { WorkingMark } from "./working.js";
import { namesText, routerStartsSoonText } from "./state.js";

/** One feature the viewer owns that is in progress and waits on nothing from them (a project, as the Projects tab). */
export interface MovingFeature {
  /** The project's id (an issue's workItemId, or the first set's id for work with no issue). */
  id: string;
  name: string;
  /** The first stage's set name, in grey under the name; null when it is the name already. */
  setName: string | null;
  /** The project view. */
  href: string;
  /** The project's stages up to the current one: done and current, never the stages still to come. */
  stages: StripStage[];
  /** Who it is with or waits on, in the project view's words. */
  waitingOn: string;
  /** The current stage's document: "Open <stage>". Null when the viewer cannot read one. */
  open: { stage: string; pagePath: string } | null;
  /** An agent working on the feature now (#721 CG): who, since when, and whether it is its router deciding. */
  nextStage?: NextStageWork | null;
  updatedAt: Date;
}

/**
 * An agent working on a stage's set now (a live WorkingMark, #721 CG), as Waiting for me says it: its router deciding
 * what starts next, its own writer revising it, or another agent (one the router started) on the next stage. Names and
 * a start time only: never what the agent will produce.
 */
export interface NextStageWork {
  agentName: string;
  startedAt: Date | string;
  kind: "deciding" | "next" | "revising";
}

/**
 * The live mark as NextStageWork (working.ts `stage`: what the run tree says, never a name match): null when no agent
 * is working now (none, or the newest run failed), and null once the agent the router started has written the next
 * document (the line is for the wait until it exists). The agent named is the top-level run's, with its start time.
 */
export function nextStageOf(mark: WorkingMark | null | undefined): NextStageWork | null {
  if (!mark || mark.status === "failed" || !mark.stage) return null;
  const { kind, agentName, startedAt, published } = mark.stage;
  if (kind === "next" && published) return null;
  return { agentName, startedAt, kind };
}

/** "started 3m ago" ("started just now"; a week or older, "started <date>"). */
export function startedAgoText(at: Date, now: Date): string {
  const age = ageText(at, now);
  return age === "just now" ? "started just now" : /^\d+[mhd]$/.test(age) ? `started ${age} ago` : `started ${age}`;
}

/**
 * "feature-router is deciding what starts next", "loop-critic is writing the next stage · started 3m ago", or, for the
 * set's own writer, "pm-writer is working · started 3m ago". Shared by the page and list_work.
 */
export function nextStageText(w: NextStageWork, now: Date): string {
  if (w.kind === "deciding") return `${w.agentName} is deciding what starts next`;
  const started = startedAgoText(new Date(w.startedAt), now);
  return w.kind === "next"
    ? `${w.agentName} is writing the next stage · ${started}`
    : `${w.agentName} is working · ${started}`;
}

/** One document the viewer gave a verdict on (current version) that has no outcome yet and asks nothing of them. */
export interface ReviewedByMe {
  documentId: string;
  title: string;
  /** The set or feature name, in grey; null outside a set. */
  setName: string | null;
  /** The link's text (stage-title.ts docLinkText): "<feature> · <title>", or the title when it holds the feature. */
  linkText?: string;
  pagePath: string;
  verdict: "approved" | "changes_requested";
  version: number;
  /** The other reviewers: who approved, who asked for changes, who still owes a verdict (names). */
  approvedBy: string[];
  requestedBy: string[];
  waitingFor: string[];
  /** The router review actions reach (named only when routing would run it); null for none. */
  router: string | null;
  /** The last verdict is in and its router waits out the settle window (review-routing/settle.ts): not started yet. */
  routerStartsSoon?: boolean;
  /** An agent working on the document's set now (#721 CG): said instead of the other reviewers' verdicts. */
  nextStage?: NextStageWork | null;
  updatedAt: Date;
}

export interface WaitingSummary {
  /** What needs the viewer: the Waiting for me rows (the tab's count). */
  needs: number;
  /** The newest of them: its title and when it was asked. */
  newest: { title: string; askedAt: Date } | null;
  /** Newest activity first; the page shows MOVING_SHOWN, then "Show all". */
  moving: MovingFeature[];
  /** Newest first; the page shows MOVING_SHOWN, then "Show all". */
  reviewed: ReviewedByMe[];
}

/**
 * Whether the index opens on Waiting for me: something asks the viewer, or one of the quiet sections has rows (they
 * are seen only there). Otherwise it opens on Active. The page and the server's first frame share this rule.
 */
export function landsOnWaiting(list: {
  counts: { waiting: number };
  summary?: { moving: readonly unknown[]; reviewed: readonly unknown[] } | undefined;
}): boolean {
  return list.counts.waiting > 0 || (list.summary?.moving.length ?? 0) > 0 || (list.summary?.reviewed.length ?? 0) > 0;
}

/** Rows each section shows before "Show all (n)". */
export const MOVING_SHOWN = 5;
/** The sections' headings. */
export const MOVING_HEADING = "Moving on without you";
export const REVIEWED_HEADING = "Waiting on others";
/** The muted end of a feature row: nothing is asked of the viewer (no tick: it is not done). */
export const NOTHING_FOR_YOU_TEXT = "Nothing for you to do";

/** How long ago, as the page's comments say it: "just now", "5m", "3h", "2d", then the date. */
export function ageText(at: Date, now: Date): string {
  const s = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 7 * 86400) return `${Math.round(s / 86400)}d`;
  return at.toISOString().slice(0, 10);
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The top line: "2 things need you. Newest: Proposal, 3h. 2 of your features and 1 document you reviewed are moving
 * on without you." Each part is left out when it is 0; with nothing waiting, "Nothing needs you right now." The
 * second sentence never says the features are the things that need the viewer.
 */
export function waitingSummaryText(
  s: {
    needs: number;
    newest: { title: string; askedAt: Date } | null;
    moving: readonly unknown[];
    reviewed: readonly unknown[];
  },
  now: Date,
): string {
  const head =
    s.needs === 0
      ? "Nothing needs you right now."
      : `${count(s.needs, "thing needs", "things need")} you.${s.newest ? ` Newest: ${s.newest.title}, ${ageText(s.newest.askedAt, now)}.` : ""}`;
  const parts = [
    ...(s.moving.length ? [`${s.moving.length} of your features`] : []),
    ...(s.reviewed.length ? [count(s.reviewed.length, "document you reviewed", "documents you reviewed")] : []),
  ];
  if (parts.length === 0) return head;
  // "1 of your features is …", "1 document you reviewed is …"; anything more is plural.
  const one = s.moving.length + s.reviewed.length === 1;
  return `${head} ${parts.join(" and ")} ${one ? "is" : "are"} moving on without you.`;
}

/** "You approved v3" / "You requested changes on v3". */
export const myVerdictText = (verdict: ReviewedByMe["verdict"], version: number): string =>
  verdict === "approved" ? `You approved v${version}` : `You requested changes on v${version}`;

/** The other reviewers' state, in the review panel's words: "Lee requested changes · waiting for Priya". */
type Others = Pick<ReviewedByMe, "approvedBy" | "requestedBy" | "waitingFor" | "router" | "routerStartsSoon">;

export function othersStateText(r: Others): string {
  return [
    ...r.approvedBy.map((n) => `${n} approved`),
    ...r.requestedBy.map((n) => `${n} requested changes`),
    ...(r.waitingFor.length ? [`waiting for ${namesText(r.waitingFor)}`] : []),
  ].join(" · ");
}

/**
 * Once every verdict is in on a routed document: "<router> starts in about a minute." during the last verdict's settle
 * window, then "<router> decides what comes next." (never a promised agent).
 */
export const othersNextText = (r: Others): string =>
  r.router && r.waitingFor.length === 0
    ? r.routerStartsSoon
      ? routerStartsSoonText(r.router)
      : `${r.router} decides what comes next.`
    : "";
