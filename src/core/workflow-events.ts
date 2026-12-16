import type { PackageAuditDigest, PackageAuditMode } from "../coding/registry/audit-mode.js";
import type { RegistryRefusalSummary } from "../coding/registry/report.js";
import { logger } from "./logger.js";

export const WORKFLOW_EVENT_KINDS = [
  "issue_picked_up",
  "run_failed",
  "run_blocked",
  "pr_opened",
  "review_posted",
  "review_fix",
  "fix_ready",
  "pr_closed",
  "packages_audited",
  "vulnerability_found",
  "vulnerability_fixed",
] as const;
export type WorkflowEventKind = (typeof WORKFLOW_EVENT_KINDS)[number];

/**
 * What a run hook can subscribe to: every Slack workflow event kind plus
 * run_completed, which only hooks receive (Slack links never match it).
 */
export const HOOK_EVENT_KINDS = [...WORKFLOW_EVENT_KINDS, "run_completed"] as const;
export type HookEventKind = (typeof HOOK_EVENT_KINDS)[number];

/** The statuses a finished run can end in. */
export const RUN_END_STATUSES = ["succeeded", "failed", "budget_exhausted", "cancelled", "lost", "refused"] as const;
export type RunEndStatus = (typeof RUN_END_STATUSES)[number];

/**
 * run_completed's payload: metadata only, never run output (the run's final
 * text is read from the run at delivery time, for hooks allowed to see it).
 */
export type RunCompletedPayload = {
  kind: "run_completed";
  agentName: string;
  status: RunEndStatus;
  trigger: string;
  parentRunId: string | null;
  startedAt: string;
  finishedAt: string | null;
  costUsd: string;
  /** shortReason of the run's (already masked) error. */
  reason: string | null;
  pullRequests: { repository: string; number: number; url: string | null; outcome: string }[];
};

/**
 * Every payload the recorder stores: the Slack kinds, hook-only kinds, and waiting_for_me (subscriptions only: it has
 * no agent, so no agent link or run hook ever takes it).
 */
export type RecordedPayload = WorkflowPayload | RunCompletedPayload | WaitingForMePayload;

export const WAITING_FOR_ME = "waiting_for_me" as const;

/**
 * One known vulnerability (advisory) in a repository's dependencies, as an event names it: ids, names and versions,
 * never the advisory's summary or description. Every string is checked against its own shape at the source.
 */
export type AdvisoryRef = {
  /** The advisory id (GHSA-…). */
  id: string;
  cveId: string | null;
  severity: "low" | "medium" | "high" | "critical";
  ecosystem: string;
  packageName: string;
  vulnerableVersions: string | null;
  patchedVersion: string | null;
};

/** Template inputs per kind. Every string here may be shown in Slack (escaped). */
export type WorkflowPayload =
  | { kind: "run_blocked"; agentName: string; packageRefusals: RegistryRefusalSummary[] }
  | { kind: "issue_picked_up"; agentName: string; trigger: string }
  | {
      kind: "run_failed";
      agentName: string;
      status: "failed" | "budget_exhausted" | "cancelled" | "lost" | "refused";
      reason: string | null;
    }
  | { kind: "pr_opened"; prLabel: string; prUrl: string; movedTo: string | null }
  | {
      kind: "review_posted";
      agentName: string;
      verdict: "APPROVE" | "CHANGES_REQUESTED" | "COMMENT";
      prLabel: string;
      prUrl: string | null;
      ciPending: boolean;
    }
  | { kind: "review_fix"; prLabel: string; round: number; maxRounds: number; state: "started" | "capped" }
  | {
      kind: "fix_ready";
      agentName: string;
      prLabel: string;
      prUrl: string | null;
      /** What the pushed changes answer: the wardby review (an automatic fix round) or a comment mentioning the App. */
      answers: "review" | "comment";
      /** The automatic fix round's number and cap; null when the changes answer a comment. */
      round: number | null;
      maxRounds: number | null;
    }
  | { kind: "pr_closed"; prLabel: string; prUrl: string; merged: boolean; movedTo: string | null }
  | ({ kind: "packages_audited"; agentName: string; mode: PackageAuditMode } & PackageAuditDigest)
  | {
      kind: "vulnerability_found";
      /** Who raised it, as shown: "Dependabot" (the code host's alerts). */
      source: string;
      repositoryLabel: string;
      repositoryUrl: string | null;
      advisories: AdvisoryRef[];
    }
  | {
      kind: "vulnerability_fixed";
      source: string;
      repositoryLabel: string;
      repositoryUrl: string | null;
      advisories: AdvisoryRef[];
      /** The pull request that best matches the fix (the last one merged before it); null when none was found. */
      prLabel: string | null;
      prUrl: string | null;
    };

/**
 * Work started waiting on a person (docs/states.md "Telling who has it"). The ids are for matching and the access
 * check only, never shown; the words are the state model's (stage name, document title, label, lead button).
 */
export type WaitingForMePayload = {
  kind: "waiting_for_me";
  /** The person it waits on. */
  principalId: string;
  /** The document the stage's state is about. */
  documentId: string;
  projectId: string;
  /** The project's name, as its page shows it: a channel thread's subject when the project has no issue. */
  projectName: string;
  /** The project's router agent, for the agent filter; null with none. */
  routerAgentId: string | null;
  stageLabel: string;
  documentTitle: string;
  /** The stage's label, as the Work card shows it. */
  label: string;
  /** The Work card's lead button. */
  action: WaitingAction;
  /** The page the button opens: a path on this server. */
  path: string;
};

export const WAITING_ACTIONS = ["Open to review", "Choose…", "Open"] as const;
export type WaitingAction = (typeof WAITING_ACTIONS)[number];

/** What a thread's parent message shows about its subject. */
export interface ThreadSubject {
  /** "PAY-241" or "org/repo#212" or "run abc123". */
  label: string;
  title: string | null;
  url: string | null;
}

export const dedupeKeys = {
  issuePickedUp: (runId: string) => `issue_picked_up:${runId}`,
  runBlocked: (runId: string) => `run_blocked:${runId}`,
  runFailed: (runId: string) => `run_failed:${runId}`,
  prOpened: (codeProvider: string, repository: string, n: number) => `pr_opened:${codeProvider}:${repository}#${n}`,
  reviewPosted: (runId: string) => `review_posted:${runId}`,
  reviewFix: (repository: string, n: number, round: number, state: "started" | "capped") =>
    `review_fix:${repository}#${n}:${round}:${state}`,
  fixReady: (runId: string) => `fix_ready:${runId}`,
  prClosed: (codeProvider: string, repository: string, n: number) => `pr_closed:${codeProvider}:${repository}#${n}`,
  packagesAudited: (runId: string) => `packages_audited:${runId}`,
  runCompleted: (runId: string) => `run_completed:${runId}`,
  /** One per advisory per repository each time it becomes open (openedAt: when it last opened). */
  vulnerabilityFound: (codeProvider: string, repository: string, advisoryId: string, openedAt: string) =>
    `vulnerability_found:${codeProvider}:${repository}:${advisoryId}:${openedAt}`,
  /** One per pull request that fixed them; without a matched pull request, one per advisory and fix time. */
  vulnerabilityFixed: (codeProvider: string, repository: string, fix: number | string) =>
    `vulnerability_fixed:${codeProvider}:${repository}${typeof fix === "number" ? `#${fix}` : `:${fix}`}`,
  /** One per person, document version and state (with its markers): docs/states.md "Telling who has it". */
  waitingForMe: (principalId: string, documentId: string, version: number, state: string) =>
    `waiting_for_me:${principalId}:${documentId}:v${version}:${state}`,
};

export const threadKeys = {
  issue: (provider: string, key: string) => `issue:${provider}:${key}`,
  pr: (codeProvider: string, repository: string, n: number) => `pr:${codeProvider}:${repository}#${n}`,
  run: (runId: string) => `run:${runId}`,
  repository: (codeProvider: string, repository: string) => `repo:${codeProvider}:${repository}`,
  project: (projectId: string) => `project:${projectId}`,
};

/** First line of an error, at most 200 characters; null for empty. */
export function shortReason(error: string | null | undefined): string | null {
  const first = (error ?? "").split("\n", 1)[0].trim();
  return first ? first.slice(0, 200) : null;
}

export interface WorkflowEventInput {
  dedupeKey: string;
  payload: RecordedPayload;
  /** The run the event is about (its attribution names the work item). */
  runId?: string;
  /** The agent the event is about (agent links match on it). */
  agentId?: string;
  /** Known work item; otherwise resolved from runId's RunAttribution, then the PR's IssuePullRequest. */
  workItem?: { provider: string; key: string };
  pullRequest?: { codeProvider: string; repository: string; number: number };
  /**
   * A repository-level event (no run, agent or pull request: a vulnerability alert). Its readers, channel links and
   * run hooks are those of the live agents linked to the repository; its channel thread is the repository's.
   */
  repository?: { codeProvider: string; repository: string };
}

export type WorkflowEventSink = (input: WorkflowEventInput) => Promise<void>;

const log = logger.child({ module: "workflow-events" });
let sink: WorkflowEventSink | null = null;

/** Whether a sink is installed: an emitter may skip the reads an event needs when nothing would record it. */
export function workflowEventsOn(): boolean {
  return sink !== null;
}

/** Installed once per process by startNotifications; null uninstalls (tests). */
export function setWorkflowEventSink(next: WorkflowEventSink | null): void {
  sink = next;
}

/** Never throws; a no-op until a sink is installed. */
export async function emitWorkflowEvent(input: WorkflowEventInput): Promise<void> {
  if (!sink) return;
  try {
    await sink(input);
  } catch (err) {
    log.warn({ err, dedupeKey: input.dedupeKey }, "workflow event record failed");
  }
}
