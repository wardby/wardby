/**
 * The work index page's client for /web/api/work (spec §2). Every request is same-origin with the session cookie;
 * writes carry the bootstrap's CSRF value as `x-wardby-csrf`, as the document pages send it. A non-2xx answer throws
 * ApiError with the server's fixed code only; the page shows fixed text per code (never server text).
 *
 * The shapes mirror src/core/work (rows.ts, projects.ts, strip.ts, visits.ts) as JSON: dates are ISO strings.
 */
import type { NextStageWork } from "../../core/work/waiting-summary-text.js";
import type { NothingReason } from "../../core/work/started-nothing-words.js";
import type { Outcome, SuperState } from "../../core/documents/review-state.js";
import type { CoarseChild, DocState, HoldFacts, SetState, WaitingOn } from "../../core/work/state.js";
import type { StageMark } from "../../core/work/strip.js";
import type { InputChangesView } from "../../core/work/input-changes-view.js";
import { ApiError, errorMessage, type Viewer } from "./api.js";

export { ApiError };
export type { InputChangeGroup, InputChangeLine, InputChangesView } from "../../core/work/input-changes-view.js";

export type Tab = "waiting" | "active" | "projects" | "approved";

export interface WorkingView {
  agentName: string;
  startedAt: string;
  status: "starting" | "working" | "failed";
}

export interface IssueView {
  provider: string;
  key: string;
  title: string | null;
  /** The tracker's page, as stored: linked only when it is http(s) (work-rows.ts safeHttpUrl). */
  url: string | null;
  /** On rows: the issue's id, for Detach. */
  workItemId?: string;
}

export interface WorkRowView {
  id: string;
  kind: "set" | "document";
  title: string;
  issue: IssueView | null;
  agentId: string | null;
  agentName: string | null;
  repository: string | null;
  state: SetState;
  waitingOn: string;
  /** What waitingOn was written from: the row writes it without its own agent, which it names at the end. */
  waitingFor?: WaitingOn | null;
  updatedAt: string;
  approvedAt: string | null;
  documents: {
    id: string;
    title: string;
    kind: "document" | "design";
    state: DocState;
    option: string | null;
    version: number;
    /** The loop label set on it (stored redacted): text. */
    label: string | null;
    superState: SuperState;
    outcome: Outcome | null;
    /** A status page: never counted, never waiting; badged "Status" in the project's Work list. */
    statusPage: boolean;
    /** Whole working days this Waiting document has waited; null otherwise. */
    waitingDays: number | null;
    waitingSince: string | null;
    inputChanged: boolean;
    /** How many of its inputs changed (what the Input changed popover lists); 0 for none. */
    inputChangeCount: number;
    pagePath: string;
    /** Approve v<version> here: the viewer is an asked reviewer who may give a verdict and has not approved it. */
    canApprove: boolean;
    /** Set when Approve would be the last verdict owed on a routed document: the row opens the panel's step instead. */
    approveHandsTo?: string | null;
    /** Open to review: a current reviewer, to the Review tab (#721 E2). */
    canOpenReview: boolean;
    /** An option of an open choice the viewer may make (Choose…). */
    canChoose: boolean;
    /** It asks the viewer: their review, their choice, their spot check (the Waiting for me rule). */
    asksYou?: boolean;
    /** While an agent's close decides it: who closed it, at which level and tier (shown as core's wording). */
    acceptedByAgent?: { agentName: string; level: number; tier: number } | null;
    /** A draft whose set has moved on: what it is part of ("Draft · part of <this>"), as text. */
    partOf?: string;
    /** Sent back, with nobody working on it yet: "Waiting · changes requested" (#721 WS). */
    changesWaiting?: true;
    /** Closed by the loop carrying it into a later stage: "Carried into <stage>" (#721 FR1). */
    carried?: true;
    /** The one state line's label (#721 proposal 2, core work/state.ts documentStateLine): shown as it is. */
    stateLabel?: string;
    /** A finished brief handed to its router: its badge's detail, what the hand-off did (#721 E-3). */
    stateDetail?: string;
    /** Back in the viewer's list because a person reopened it (#721 E-5). */
    reopened?: { by: string; approvedVersion: number | null };
  }[];
  /** Review order (#721 E3): written from another waiting row's document, which is listed first. */
  after?: { rowId: string; documentId: string; title: string; pagePath: string } | null;
  rejectedCount: number;
  /** Archive: the viewer owns every member not archived yet (a rejected option included). */
  canArchive: boolean;
  /** Park and Stop: the viewer has write on one of the set's documents (#721). */
  canHold: boolean;
  /** The documents Archive archives: every member not archived yet, rejected ones included. */
  archiveIds: string[];
  working: WorkingView | null;
  ask: "review" | "choose" | "spot_check" | null;
  askedAt: string | null;
  /** Someone else waits on the viewer here (core loader.ts): Waiting for me's "Others waiting on you first". */
  othersWaitOnYou?: boolean;
  /** The viewer's open spot checks on the row's documents. */
  spotChecks: { id: string; documentId: string }[];
  /** Parked or stopped by a person; the reason is their text (stored redacted). */
  workState: "parked" | "stopped" | "completed" | null;
  /** Mark done is the viewer's to use: nothing in it waits on anyone (#721 recovery 4); absent from an older server. */
  canComplete?: boolean;
  /** With canComplete: the agent still writing a next stage this set's router started (#721 I5). */
  nextStageWriter?: string;
  /** Who stopped it or marked it done (a name; "you" for the viewer); null while open or parked (#721 R15 1.8). */
  workStateBy?: string | null;
  /** Its project's last stage still open: its Stop ends the project, and the dialog says so (#721 R15 1.4, D7). */
  stopEndsProject?: true;
  workStateReason: string | null;
  /** A stage a redo stopped, once its new copy is written: that copy, linked in place of Reopen (critic round 13). */
  rebuiltInto?: { documentId: string; title: string; pagePath: string };
  /** Parked through its issue: the issue and the reason as redacted for this set (null for a set linked later). */
  parkedWith: { workItemId: string; provider: string; key: string; reason: string | null } | null;
  gate: boolean;
  gateTier: number | null;
  /** The set's stage label (#721), one its router declared; null for none and for a lone document. */
  stage: string | null;
  /** The feature named after the brief its work started from (core feature-names.ts); absent otherwise. */
  feature?: string | null;
  /** What the newest router run on it decided, in the Routing log's words (core router-decisions.ts); absent otherwise. */
  decision?: string;
  /** The oldest Waiting document's age in working days, the router's threshold and whether it is past it. */
  waitingDays: number | null;
  /** When the oldest Waiting document's wait started (ISO); null when waitingDays is. */
  waitingSince: string | null;
  waitingThresholdDays: number | null;
  overdue: boolean;
  inputChanged: boolean;
  /** The changed inputs of the row's live documents, summed. */
  inputChangeCount: number;
  runFailed: { runId: string; agentId: string; status: string } | null;
  canResume: boolean;
}

export type WorkCounts = Record<Exclude<Tab, "projects">, number> & { projects: number | null; stopped?: number };

/** Waiting for me's summary (#721 X; core waiting-summary-text.ts), dates as ISO strings. */
export interface WaitingSummaryView {
  needs: number;
  /** The viewer's own briefs that ask them something (#721 proposal 1); absent from an older server. */
  briefs?: {
    documentId: string;
    name: string;
    pagePath: string;
    router: string;
    briefAsk: "finish" | "nothing";
    /** Why nothing started (#721 R16 4.1); absent from an older server. */
    nothingReason?: NothingReason;
    nextStageLabel: string | null;
    routerRunId: string | null;
    updatedAt: string;
  }[];
  /** Late verdict changes that ask the viewer (#721 recovery 2); absent from an older server. */
  /** The viewer's documents on hold (#721 hold and rerun, work/held.ts). */
  held?: {
    documentId: string;
    name: string;
    pagePath: string;
    hold: HoldFacts;
    agent: string | null;
    canRewrite: boolean;
    /** `name` is a stage label; the agent's budget group beside a rewrite you may start. */
    stage?: true;
    budgetGroup?: string | null;
    version: number;
    /** Its project's Mark project done (#721 R16 4.6): the feature card gives way to this item while it is on hold. */
    canComplete?: true;
    complete?: { work: string } | { issue: string };
    projectId?: string;
    projectName?: string;
    updatedAt: string;
  }[];
  lateVerdicts?: {
    id: string;
    documentId: string;
    title: string;
    pagePath: string;
    reviewer: string;
    changedTo: "approved" | "changes_requested";
    inputDocumentId: string;
    canSend: boolean;
    updatedAt: string;
  }[];
  newest: { title: string; askedAt: string } | null;
  moving: {
    id: string;
    name: string;
    setName: string | null;
    href: string;
    stages: StageView[];
    waitingOn: string;
    open: { stage: string; pagePath: string } | null;
    /** An agent working on it now (#721 CG); absent from an older server. */
    nextStage?: NextStageWork | null;
    /** A finished brief of the viewer's before its router started an agent: Take it back (#721 recovery 3). */
    canTakeBack?: boolean;
    /** Mark project done on the card (#721 R6-1), and its target; absent when it does not apply. */
    canComplete?: boolean;
    complete?: { work: string } | { issue: string };
    updatedAt: string;
  }[];
  /** Reviews closed with their work while the viewer still owed them (#721 R6-4); absent from an older server. */
  closed?: {
    documentId: string;
    title: string;
    linkText: string;
    pagePath: string;
    workState: "stopped" | "completed";
    closedBy: string;
    closedAt: string;
  }[];
  reviewed: {
    documentId: string;
    title: string;
    setName: string | null;
    /** "<feature> · <title>" (core stage-title.ts docLinkText); absent from an older server. */
    linkText?: string;
    pagePath: string;
    verdict: "approved" | "changes_requested";
    version: number;
    approvedBy: string[];
    requestedBy: string[];
    waitingFor: string[];
    router: string | null;
    /** The last verdict is in and its router starts in about a minute (its settle window). */
    routerStartsSoon?: boolean;
    /** An agent working on its set now (#721 CG); absent from an older server. */
    nextStage?: NextStageWork | null;
    /** "Usually next in this loop" (core waiting-summary-text.ts othersNextText); absent without one. */
    usuallyNext?: string | null;
    updatedAt: string;
  }[];
}

export interface WorkListView {
  /** Waiting for me only: the top line and the two quiet sections, from the same rows as the list. */
  summary?: WaitingSummaryView;
  rows: WorkRowView[];
  quiet?: WorkRowView[];
  /** Done tab, first page: stopped work, for the Stopped fold. */
  stopped?: WorkRowView[];
  next: string | null;
  /** `projects` is null: only the Projects list (projects()) computes that count, as `openCount`. */
  counts: WorkCounts;
  filters: WorkFilters;
}

export interface WorkFilters {
  agents: { id: string; name: string }[];
  repositories: string[];
  /** The loop labels set on any readable document. */
  labels: string[];
}

/** The index's narrowing: search, agent (an id), repository and loop label, as in the address. */
export interface WorkQuery {
  q: string;
  agent: string;
  repo: string;
  label: string;
}

export interface StageView {
  label: string | null;
  mark: StageMark;
  sub: string;
  here: boolean;
  href: string | null;
  setId: string | null;
  working: WorkingView | null;
}

export interface ChildView {
  key: string;
  title: string | null;
  coarse: CoarseChild;
  href: string | null;
  working: WorkingView | null;
}

export interface StripView {
  stages: StageView[];
  children: ChildView[];
  done: boolean;
  here: string | null;
}

export interface ProjectRowView {
  id: string;
  name: string;
  issue: IssueView | null;
  strip: StripView;
  waitingOn: string;
  updatedAt: string;
  href: string;
  /** Mark project done for work with no issue (core projects.ts canComplete); absent otherwise. */
  canComplete?: true;
  /** Reopen for work with no issue that ended (core projects.ts canReopen); absent otherwise. */
  canReopen?: true;
}

/** The issue documents block's state on the issue view; `lastError` is a code and HTTP status only. */
export interface BlockView {
  workItemId: string;
  state: "body" | "comment" | "off" | "pending";
  lastWrittenAt: string | null;
  lastError: string | null;
  canShow: boolean;
}

/** A pinned document (core/work/pins.ts PinnedDoc): text as written. */
export interface PinnedView {
  documentId: string;
  title: string;
  kind: "document" | "design";
  state: DocState;
  /** While an agent's close decides it: who closed it, at which level and tier (shown as core's wording). */
  acceptedByAgent?: { agentName: string; level: number; tier: number } | null;
  label: string | null;
  pinnedBy: string;
  note: string | null;
  pagePath: string;
  /** Sent back, with nobody working on it yet (#721 WS). */
  changesWaiting?: true;
  /** Closed by the loop carrying it into a later stage (#721 FR1). */
  carried?: true;
  /** The one state line's label (#721 proposal 2). */
  stateLabel?: string | null;
}

/** A status page with the excerpt of its current version (core/work/pins.ts StatusDoc): document text. */
export interface StatusView {
  documentId: string;
  title: string;
  kind: "document" | "design";
  excerpt: string;
  truncated: boolean;
  by: string;
  version: number;
  updatedAt: string;
  pagePath: string;
}

export interface ProjectDetailView extends ProjectRowView {
  block: BlockView | null;
  pinned: PinnedView[];
  status: StatusView[];
  /** The issue's own Parked or Stopped mark (null for a project with no issue). */
  park: {
    workItemId: string;
    state: "parked" | "stopped" | "completed" | null;
    /** Mark project done (#721 recovery 4); absent from an older server. */
    canComplete?: boolean;
    reason: string | null;
    /** Park…, Stop… or Reopen is the viewer's to use (write on every set and document linked to the issue). */
    canChange: boolean;
  } | null;
  sets: WorkRowView[];
  children: (ChildView & { strip: StageView[] })[];
}

export interface RecentView {
  documentId: string;
  setId: string | null;
  title: string;
  kind: string;
  issueKey: string | null;
  visitedAt: string;
  /** The project its work started from (core feature-names.ts), named as the Work rows do. Older servers leave it out. */
  feature?: string | null;
}

export interface WorkBootstrap {
  csrf: string;
  viewer: Viewer;
  loginUrl: string;
  logoutUrl: string;
  view: { kind: "index" } | { kind: "project"; issue?: string; work?: string };
  initial?:
    | { tab: "waiting" | "active"; work: WorkListView | { redirect: string }; recent: { rows: RecentView[] } }
    | { project: ProjectDetailView | null };
}

/** Reads the bootstrap the page wrote; throws when it is missing or malformed. */
export function readWorkBootstrap(value: unknown): WorkBootstrap {
  const b = value as Partial<WorkBootstrap> | undefined;
  if (
    !b ||
    typeof b.csrf !== "string" ||
    !b.viewer ||
    typeof b.loginUrl !== "string" ||
    typeof b.logoutUrl !== "string" ||
    !b.view ||
    (b.view.kind !== "index" && b.view.kind !== "project")
  ) {
    throw new Error("bootstrap_missing");
  }
  return b as WorkBootstrap;
}

const CODE = /^[a-z][a-z0-9_]{0,63}$/;
const API = "/web/api/work";

export class WorkApi {
  constructor(
    private readonly boot: Pick<WorkBootstrap, "csrf" | "logoutUrl">,
    /** Called when the server says the session has ended (web_session_required), before the error is thrown. */
    private readonly onSessionEnded: () => void = () => undefined,
  ) {}

  private async request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (method !== "GET") headers["x-wardby-csrf"] = this.boot.csrf;
    if (body !== undefined) headers["content-type"] = "application/json";
    let res: Response;
    try {
      res = await fetch(path, {
        method,
        headers,
        credentials: "same-origin",
        cache: "no-store",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new ApiError("network_error", 0);
    }
    if (!res.ok) {
      const data: unknown = await res.json().catch(() => null);
      const raw = (data as { error?: unknown } | null)?.error;
      const code = typeof raw === "string" && CODE.test(raw) ? raw : "internal_error";
      if (code === "web_session_required") this.onSessionEnded();
      throw new ApiError(code, res.status);
    }
    return (await res.json()) as T;
  }

  list(
    tab: Exclude<Tab, "projects">,
    opts: Partial<WorkQuery> & { cursor?: string } = {},
  ): Promise<WorkListView | { redirect: string }> {
    const p = new URLSearchParams({ tab });
    if (opts.q) p.set("q", opts.q);
    if (opts.agent) p.set("agent", opts.agent);
    if (opts.repo) p.set("repo", opts.repo);
    if (opts.label) p.set("label", opts.label);
    if (opts.cursor) p.set("cursor", opts.cursor);
    return this.request("GET", `${API}?${p.toString()}`);
  }

  recent(): Promise<{ rows: RecentView[] }> {
    return this.request("GET", `${API}/recent`);
  }

  /**
   * A page of projects, `openCount` (the Projects tab's count: open projects the viewer can see) and `doneCount`
   * (the Done projects fold's).
   */
  projects(
    done: boolean,
    cursor?: string,
  ): Promise<{ rows: ProjectRowView[]; next: string | null; openCount: number; doneCount?: number }> {
    const p = new URLSearchParams({ done: String(done) });
    if (cursor) p.set("cursor", cursor);
    return this.request("GET", `${API}/projects?${p.toString()}`);
  }

  /** The Projects tab's count alone (open projects the viewer can see), for the badge on other tabs. */
  projectCount(): Promise<{ projects: number }> {
    return this.request("GET", `${API}/counts?projects=1`);
  }

  project(ref: { issue: string } | { work: string }): Promise<ProjectDetailView> {
    const p = new URLSearchParams("issue" in ref ? { issue: ref.issue } : { work: ref.work });
    return this.request("GET", `${API}/project?${p.toString()}`);
  }

  attach(target: { setId: string } | { documentId: string }, issue: string): Promise<{ workItemId: string }> {
    return this.request("POST", `${API}/attach`, { ...target, issue });
  }

  detach(target: { setId: string } | { documentId: string }, workItemId: string): Promise<{ ok: true }> {
    return this.request("POST", `${API}/detach`, { ...target, workItemId });
  }

  /** Show on issue: turns the issue documents block back on after a person deleted it. */
  showOnIssue(workItemId: string): Promise<{ ok: true }> {
    return this.request("POST", `${API}/show-on-issue`, { workItemId });
  }

  /**
   * Approve one document's version `versionNumber` (the document API's review action, as the document page sends
   * it). A newer version published first answers document_version_conflict.
   */
  approve(documentId: string, versionNumber: number): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, {
      action: "verdict",
      verdict: "approve",
      versionNumber,
    });
  }

  /** Hand a finished brief to its router again (#721 proposal 1; the document API's review action). */
  handAgain(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, { action: "hand_again" });
  }

  /**
   * Send a late verdict change on to the agent of the document written from its input (#721 recovery 2): the
   * document API's send, with the input's reviewer id as an input item, as its Comments on inputs does.
   */
  sendOn(documentId: string, reviewerId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/send`, { inputThreadIds: [reviewerId] });
  }

  /** Rewrite a document on hold with its agent (#721 hold and rerun): the document API's send, as a rewrite. */
  rewrite(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/send`, { rewrite: true });
  }

  /** Take a finished brief back to a draft (#721 recovery 3; the document API's review action). */
  takeBack(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, { action: "take_back" });
  }

  /** Archive one document (the document API's review action), for a row's Archive. */
  archive(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, {
      action: "archive",
      archived: true,
    });
  }

  /** Park or Stop (with a reason) or Reopen ("open") a set, or an issue and the sets linked to it. */
  workState(
    target: { setId: string } | { workItemId: string } | { work: string },
    state: "parked" | "stopped" | "completed" | "open",
    reason?: string,
  ): Promise<{ ok: true; runsStopped?: number; runsNotStopped?: number }> {
    return this.request("POST", `${API}/work-state`, { ...target, state, ...(reason !== undefined ? { reason } : {}) });
  }

  /** Resume stage: starts the set's failed stage again. */
  resume(setId: string): Promise<{ runId: string }> {
    return this.request("POST", `${API}/resume`, { setId });
  }

  /** Spot check: OK (the document stays closed). Reopen it from the document's own action instead. */
  spotCheckOk(spotCheckId: string): Promise<{ ok: true }> {
    return this.request("POST", `${API}/spot-check`, { spotCheckId, agreed: true });
  }

  /** The Input changed popover's lines for a document or a set: asked for when the popover opens. */
  inputChanges(target: { documentId: string } | { setId: string }): Promise<InputChangesView> {
    const p = new URLSearchParams("documentId" in target ? { documentId: target.documentId } : { setId: target.setId });
    return this.request("GET", `${API}/input-changes?${p.toString()}`);
  }

  /** Clears a document's Input changed flag (the document API's review action). */
  clearInputChange(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, { action: "clear_input" });
  }

  /** Reopens a closed document for review (the document API's review action): a spot check's "disagree". */
  reopen(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, { action: "reopen" });
  }

  /** Pins or unpins a document on an issue. */
  pin(documentId: string, workItemId: string, pinned: boolean): Promise<unknown> {
    return this.request("POST", `${API}/pin`, { documentId, workItemId, pinned });
  }

  logout(): Promise<unknown> {
    return this.request("POST", this.boot.logoutUrl, {});
  }
}

/** The work page's own error wording; every other code falls back to the document pages' fixed text. */
const WORK_MESSAGES: Record<string, string> = {
  issue_not_tracked: "That issue isn't in a project or repository Wardby tracks.",
  invalid_request: "That isn't an issue key. Use a Jira key such as PROJ-123, or owner/repo#12 for GitHub.",
  document_access_denied: "You need edit access to this work's documents to do that.",
  work_not_found: "That work isn't there any more, or you can't see it.",
  not_found: "That work isn't there any more, or you can't see it.",
  work_reason_required: "Say why: a reason is required.",
  work_rebuilt:
    "This stage was built again from a new version of its brief, so it stays stopped. Open the new copy instead.",
  work_not_done:
    "It can't be marked done yet: something in it still waits on a person or a writer, or an agent is working on it. Reload to see what.",
  work_reason_too_long: "That reason is too long (500 characters at most).",
  resume_nothing_failed: "Nothing failed here any more.",
  resume_in_progress: "This stage was already started again.",
  resume_coding_unsupported:
    "This coding run stopped before Wardby recorded what it was started with, so it can't be resumed. Start the agent again from its own page.",
  resume_continuation_refused:
    "This coding run's branch can't be continued by this agent any more, so nothing was started. Start the agent again from its own page.",
  resume_not_available: "Resuming isn't available on this server.",
  run_refused: "The run was refused (for example, the agent's budget is used up).",
  run_failed: "The run started and failed straight away. Look at the agent's run, then try again.",
  review_route_limit: "Stopped: this decision already started the most agents its router allows.",
  review_router_invalid: "The router for this work is no longer a router, so nothing was started.",
  spot_check_not_found: "That spot check is no longer there.",
  pin_limit: "An issue can have at most 10 pinned documents.",
  pin_not_linked: "That document isn't linked to this issue.",
  document_review_forbidden: "Only a person with the right access can do that.",
};

export function workErrorMessage(err: unknown): string {
  const code = err instanceof ApiError ? err.code : "internal_error";
  return WORK_MESSAGES[code] ?? errorMessage(err);
}

const JIRA_KEY = /^[A-Za-z][A-Za-z0-9_]+-\d+$/;
const GITHUB_KEY = /^[\w.-]+\/[\w.-]+#\d+$/;

/**
 * The API's `provider:key` for what a person typed: `PROJ-123` is Jira, `owner/repo#12` GitHub, and an explicit
 * `jira:`/`github:` prefix is kept. Null when it is neither.
 */
export function issueRefOf(input: string): string | null {
  const t = input.trim();
  const m = /^(jira|github):(.+)$/i.exec(t);
  const raw = m ? m[2].trim() : t;
  if (m) {
    const provider = m[1].toLowerCase();
    if (provider === "jira" && JIRA_KEY.test(raw)) return `jira:${raw.toUpperCase()}`;
    if (provider === "github" && GITHUB_KEY.test(raw)) return `github:${raw.toLowerCase()}`;
    return null;
  }
  if (GITHUB_KEY.test(raw)) return `github:${raw.toLowerCase()}`;
  if (JIRA_KEY.test(raw)) return `jira:${raw.toUpperCase()}`;
  return null;
}
