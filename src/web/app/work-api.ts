/**
 * The work index page's client for /web/api/work (spec §2). Every request is same-origin with the session cookie;
 * writes carry the bootstrap's CSRF value as `x-wardby-csrf`, as the document pages send it. A non-2xx answer throws
 * ApiError with the server's fixed code only; the page shows fixed text per code (never server text).
 *
 * The shapes mirror src/core/work (rows.ts, projects.ts, strip.ts, visits.ts) as JSON: dates are ISO strings.
 */
import type { DocState, RowState } from "../../core/work/state.js";
import type { StageMark } from "../../core/work/strip.js";
import { ApiError, errorMessage, type Viewer } from "./api.js";

export { ApiError };

export type Tab = "waiting" | "active" | "projects" | "approved" | "archived";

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
  /** From the state model: `line` is the words to show; `code` and `markers` are codes, never shown. */
  state: RowState;
  updatedAt: string;
  approvedAt: string | null;
  documents: {
    id: string;
    title: string;
    kind: "document" | "design";
    state: DocState;
    /** Its state words, from the state model (states/words.ts). */
    words: string;
    option: string | null;
    version: number;
    pagePath: string;
    /** Approve v<version> here: the viewer is an asked reviewer who may give a verdict and has not approved it. */
    canApprove: boolean;
    /** Open to review: the viewer could request changes or reject on the document's Review tab. */
    canOpenReview: boolean;
    /** An option of an open choice the viewer may make (Choose…). */
    canChoose: boolean;
  }[];
  rejectedCount: number;
  /** Where Choose… goes (an options stage's overview compare page, or the option's choose step); null: no choice. */
  chooseHref: string | null;
  /** The document chooseHref opens (core/work/lanes.ts leadOf reads it). */
  chooseDocumentId: string | null;
  /** Archive: the viewer owns every member not archived yet (a rejected option included). */
  canArchive: boolean;
  /** The documents Archive archives: every member not archived yet, rejected ones included. */
  archiveIds: string[];
  working: WorkingView | null;
  askedAt: string | null;
  /** The project the row's stage is in, while open or parked: Park…, Unpark and Stop… in ⋯ when `canAct`. */
  project?: { id: string; parked: boolean; canAct: boolean } | null;
}

export type WorkCounts = Record<Exclude<Tab, "projects">, number> & { projects: number | null };

/** An archived document on the Archived tab (core/work/rows.ts ArchivedRow). */
export interface ArchivedRowView {
  id: string;
  title: string;
  kind: "document" | "design";
  version: number;
  pagePath: string;
  archivedAt: string;
  /** The viewer owns it: Unarchive. */
  canUnarchive: boolean;
  set: { id: string; name: string; wholeSetArchived: boolean } | null;
}

export interface ArchivedListView {
  rows: ArchivedRowView[];
  next: string | null;
  counts: WorkCounts;
  filters: WorkFilters;
}

export interface WorkListView {
  rows: WorkRowView[];
  quiet?: WorkRowView[];
  next: string | null;
  /** `projects` is null: only the Projects list (projects()) computes that count, as `openCount`. */
  counts: WorkCounts;
  filters: WorkFilters;
}

export interface WorkFilters {
  agents: { id: string; name: string }[];
  repositories: string[];
}

/** The index's narrowing: search, agent (an id) and repository, as in the address. */
export interface WorkQuery {
  q: string;
  agent: string;
  repo: string;
}

/** One stage's chip on a project's strip; `label` and `chip` are null when the viewer cannot read it. */
export interface StageView {
  /** Null for a router stage list entry the project has not run (no stored stage). */
  stageId: string | null;
  setId: string | null;
  label: string | null;
  chip: string | null;
  mark: StageMark;
  code: string;
  markers: string[];
  facts: { done: boolean; holder: string[]; working: boolean };
  /** The Active pill's words on an open stage ("Active · Needs you"); null when not run or done. */
  active: string | null;
  /** Navigation only: the stage the project page opens on (never drawn as a pill). */
  here: boolean;
  /** Its router stage list entry is optional: the router may skip it. */
  optional: boolean;
  href: string | null;
}

export interface StripView {
  stages: StageView[];
  done: boolean;
  here: string | null;
}

export type ProjectStateCode = "open" | "parked" | "done" | "ended";

export interface ProjectRowView {
  id: string;
  name: string;
  state: ProjectStateCode;
  /** Open, Parked, Done, or Ended · by X. */
  line: string;
  issue: IssueView | null;
  /** Its child projects: "2 of 3 child projects done", and a hint once all are; null with none. */
  childProjects: { done: number; total: number; line: string; hint: string | null } | null;
  strip: StripView;
  holder: string[];
  working: boolean;
  /** Its pinned documents in pin order: title, state words, who pinned it and why. */
  pinned?: PinnedView[];
  updatedAt: string;
  href: string;
  /** Who owns it, by display name. */
  owner: { name: string };
  /** The router it was handed to, by name, or null. */
  router: string | null;
  /** The viewer may Park, Stop, Mark done or Reopen it (the server checks again). */
  canAct: boolean;
  /** Its parent project's id, or null: a child is nested under its parent when both are listed. */
  parentId: string | null;
  /** Until when (null: no date) and by whom, while parked. */
  parked: { until: string | null; by: string } | null;
}

/** A project's own actions, as projects/actions.ts names them. */
export type ProjectActionKind = "park" | "unpark" | "change_date" | "stop" | "mark_done" | "reopen";

/** A child project the viewer can see. */
export interface ChildView {
  id: string;
  name: string;
  state: ProjectStateCode;
  line: string;
  href: string;
}

/** How a project view is addressed: `?issue=`, `?work=<setId>` or `?project=<id>`. */
export type ProjectRef = { issue: string } | { work: string } | { project: string };

/** The issue documents block's state on the issue view; `lastError` is a code and HTTP status only. */
export interface BlockView {
  workItemId: string;
  state: "body" | "comment" | "off" | "pending";
  lastWrittenAt: string | null;
  lastError: string | null;
  canShow: boolean;
}

export interface ProjectDetailView extends ProjectRowView {
  sets: WorkRowView[];
  children: ChildView[];
  /** The documents of its sets the viewer may pin or unpin. */
  canPin?: string[];
  /** Every stage's details box you can read (projects/page.ts), in stage order; the page shows one at a time. */
  stageBoxes?: StageBoxView[];
  /** The newest review events on its documents you can read, then (once none are older) the project's start. */
  history?: ProjectHistoryView[];
  /** Every History entry you can read, the project's start included. */
  historyCount?: number;
  /** Older entries remain: `projectHistory` reads them. */
  historyMore?: boolean;
}

export interface StageBoxView {
  setId: string;
  label: string;
  documents: {
    id: string;
    title: string;
    version: number;
    by: string;
    at: string;
    pagePath: string;
    /** `verdict` and `current` are codes (a colour only): `chip` is the words. */
    reviewers: {
      name: string;
      chip: string;
      you: boolean;
      verdict: "none" | "approved" | "changes_requested";
      current: boolean;
    }[];
  }[];
}

/** One document as the Work card peek shows it (core/projects/page.ts documentBoxes, as the stage details). */
export type PeekDocumentView = StageBoxView["documents"][number];

export interface ProjectHistoryView {
  /** The review event's id (the cursor for older entries); null for the project's start. */
  id: string | null;
  at: string;
  /** A review event's kind (review-model.ts EVENT_LABEL words it), or `project_started`. */
  kind: string;
  actor: string | null;
  document: { id: string; title: string; pagePath: string } | null;
  version: number | null;
  note: string | null;
}

/** A document pinned on a project (projects/pins.ts PinnedDocument). */
export interface PinnedView {
  documentId: string;
  title: string;
  kind: "document" | "design";
  words: string;
  pinnedBy: string;
  note: string | null;
  pagePath: string;
}

/** A project's view or an issue's: the stored project (null when there is none) and the issue's loose sets. */
export interface ProjectPageView {
  issue: IssueView | null;
  project: ProjectDetailView | null;
  loose: WorkRowView[];
  block: BlockView | null;
}

export interface RecentView {
  documentId: string;
  setId: string | null;
  title: string;
  /** The set's name (the feature the document is part of), or null outside a set. */
  feature?: string | null;
  kind: string;
  issueKey: string | null;
  visitedAt: string;
}

export interface WorkBootstrap {
  csrf: string;
  viewer: Viewer;
  loginUrl: string;
  logoutUrl: string;
  view: { kind: "index" } | { kind: "project"; issue?: string; work?: string; project?: string };
  initial?:
    | { tab: "waiting" | "active"; work: WorkListView | { redirect: string }; recent: { rows: RecentView[] } }
    | { project: ProjectPageView | null };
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
    tab: Exclude<Tab, "projects" | "archived">,
    opts: Partial<WorkQuery> & { cursor?: string } = {},
  ): Promise<WorkListView | { redirect: string }> {
    return this.request("GET", `${API}?${listParams(tab, opts)}`);
  }

  /** The Archived tab: archived documents, newest archived first, paged, with the same narrowing and counts. */
  archived(opts: Partial<WorkQuery> & { cursor?: string } = {}): Promise<ArchivedListView | { redirect: string }> {
    return this.request("GET", `${API}?${listParams("archived", opts)}`);
  }

  recent(): Promise<{ rows: RecentView[] }> {
    return this.request("GET", `${API}/recent`);
  }

  /** A page of projects, and `openCount`: the Projects tab's count (open projects the viewer can see). */
  projects(
    done: boolean,
    cursor?: string,
  ): Promise<{ rows: ProjectRowView[]; next: string | null; openCount: number }> {
    const p = new URLSearchParams({ done: String(done) });
    if (cursor) p.set("cursor", cursor);
    return this.request("GET", `${API}/projects?${p.toString()}`);
  }

  /** The Projects tab's count alone (open projects the viewer can see), for the badge on other tabs. */
  projectCount(): Promise<{ projects: number }> {
    return this.request("GET", `${API}/counts?projects=1`);
  }

  project(ref: ProjectRef): Promise<ProjectPageView> {
    const p = new URLSearchParams(
      "issue" in ref ? { issue: ref.issue } : "work" in ref ? { work: ref.work } : { project: ref.project },
    );
    return this.request("GET", `${API}/project?${p.toString()}`);
  }

  /** The project's History older than the event `before`, newest first, and whether older entries still remain. */
  projectHistory(projectId: string, before: string): Promise<{ entries: ProjectHistoryView[]; more: boolean }> {
    return this.request(
      "GET",
      `${API}/project-history?${new URLSearchParams({ project: projectId, before }).toString()}`,
    );
  }

  attach(target: { setId: string } | { documentId: string }, issue: string): Promise<{ workItemId: string }> {
    return this.request("POST", `${API}/attach`, { ...target, issue });
  }

  detach(target: { setId: string } | { documentId: string }, workItemId: string): Promise<{ ok: true }> {
    return this.request("POST", `${API}/detach`, { ...target, workItemId });
  }

  /** Show on issue: turns the issue documents block back on after a person deleted it. */
  /** After issue_not_tracked: the issue's project, whether this person may link it here, and agents to link it to. */
  /** The peek's details for a row's documents: only those this person can read come back. */
  peek(ids: readonly string[]): Promise<{ documents: PeekDocumentView[] }> {
    return this.request("GET", `${API}/peek?${new URLSearchParams({ ids: ids.join(",") }).toString()}`);
  }

  linkOptions(issue: string): Promise<TrackerLinkOptionsView> {
    return this.request("GET", `${API}/link-options?${new URLSearchParams({ issue }).toString()}`);
  }

  /** Links the issue's Jira project or GitHub repository to one of this person's agents (a read link). */
  linkProject(issue: string, agentId: string): Promise<{ provider: string; project: string; linked: boolean }> {
    return this.request("POST", `${API}/link-project`, { issue, agentId });
  }

  /**
   * A project's own action, by its owner: refused with project_owner_only, work_not_found, project_action_invalid, or
   * invalid_request for arguments that do not fit (no argument is echoed back).
   */
  projectAction(
    projectId: string,
    action: ProjectActionKind,
    args: { reason?: string; until?: string } = {},
  ): Promise<{ projectId: string; state: ProjectStateCode; parkedUntil: string | null }> {
    return this.request("POST", `${API}/project-action`, { projectId, action, ...args });
  }

  /** Pins (or unpins) a document on a project. */
  pin(projectId: string, documentId: string, pinned: boolean): Promise<{ pinned: boolean }> {
    return this.request("POST", `${API}/pin`, { projectId, documentId, pinned });
  }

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

  /** Archive one document (the document API's review action), for a row's Archive. */
  archive(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, {
      action: "archive",
      archived: true,
    });
  }

  /** Unarchive one document: it goes back to the state it was in (the document API's review action). */
  unarchive(documentId: string): Promise<unknown> {
    return this.request("POST", `/d/api/${encodeURIComponent(documentId)}/review`, {
      action: "archive",
      archived: false,
    });
  }

  logout(): Promise<unknown> {
    return this.request("POST", this.boot.logoutUrl, {});
  }
}

/** A list request's query: the tab and the narrowing (search, agent, repository) and page cursor. */
function listParams(tab: string, opts: Partial<WorkQuery> & { cursor?: string }): string {
  const p = new URLSearchParams({ tab });
  if (opts.q) p.set("q", opts.q);
  if (opts.agent) p.set("agent", opts.agent);
  if (opts.repo) p.set("repo", opts.repo);
  if (opts.cursor) p.set("cursor", opts.cursor);
  return p.toString();
}

/** What the Attach dialog offers after issue_not_tracked (core/work/tracker-links.ts TrackerLinkOptions). */
export interface TrackerLinkOptionsView {
  provider: "jira" | "github";
  /** The Jira project key or GitHub owner/repo. */
  project: string;
  /** The agents this person may link it to (empty: none). */
  agents: { id: string; name: string }[];
}

/** The work page's own error wording; every other code falls back to the document pages' fixed text. */
const WORK_MESSAGES: Record<string, string> = {
  project_pin_limit: "This project already has 10 pinned documents. Unpin one first.",
  project_pin_not_linked: "Only documents in this project's stages, or a child project's, can be pinned.",
  issue_not_tracked: "That issue isn't in a project or repository Wardby tracks.",
  issue_link_forbidden: "You can't link that agent here. Pick another, or reload the page.",
  issue_link_repo_access_denied:
    "The agent owner's linked GitHub account can't read that repository, or they haven't linked one. Ask them, or a Wardby admin.",
  issue_link_unavailable:
    "Wardby can't link that right now: its issue tracker isn't set up, or the check failed. Try again later.",
  github_account_not_allowed: "Wardby's GitHub App doesn't serve that repository's account, so it can't be linked.",
  invalid_request: "That isn't an issue key. Use a Jira key such as PROJ-123, or owner/repo#12 for GitHub.",
  document_access_denied: "You need edit access to this work's documents to change its issue.",
  work_not_found: "That work isn't there any more, or you can't see it.",
  not_found: "That work isn't there any more, or you can't see it.",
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
