/**
 * The events a person can subscribe to (docs/event-subscriptions.md): every recorded workflow event kind, run_completed,
 * and comment_mention. A kind added to HOOK_EVENT_KINDS is subscribable with no change here beyond its description
 * (the type below fails to compile until it has one), so a new event needs no delivery work of its own.
 */
import { HOOK_EVENT_KINDS, RUN_END_STATUSES, WAITING_FOR_ME, type HookEventKind } from "../workflow-events.js";

export const COMMENT_MENTION = "comment_mention" as const;
export { WAITING_FOR_ME };

/** The kinds everyone has by default, by direct message, until they turn them off (mentions.ts, waiting.ts). */
export const DEFAULT_KINDS = [COMMENT_MENTION, WAITING_FOR_ME] as const;
export type DefaultKind = (typeof DEFAULT_KINDS)[number];
export const isDefaultKind = (kind: string): kind is DefaultKind => (DEFAULT_KINDS as readonly string[]).includes(kind);

export const EVENT_KINDS = [...HOOK_EVENT_KINDS, COMMENT_MENTION, WAITING_FOR_ME] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export function isEventKind(value: string): value is EventKind {
  return (EVENT_KINDS as readonly string[]).includes(value);
}

/** Where a subscription's messages go: a direct message, a linked channel, or a notifier agent the owner owns. */
export const TARGET_TYPES = ["dm", "channel", "agent"] as const;
export type TargetType = (typeof TARGET_TYPES)[number];

export const SCOPE_FILTERS = ["agent", "repository", "project", "document", "mine", "watching"] as const;
export type ScopeFilter = (typeof SCOPE_FILTERS)[number];
export type KindFilter = ScopeFilter | "verdicts" | "statuses";

export const REVIEW_VERDICTS = ["APPROVE", "CHANGES_REQUESTED", "COMMENT"] as const;
export const FAILED_STATUSES = RUN_END_STATUSES.filter((s) => s !== "succeeded");

export interface EventKindInfo {
  kind: EventKind;
  /** What happened, in plain words. */
  description: string;
  filters: readonly KindFilter[];
  targets: readonly TargetType[];
}

const RUN_FILTERS: readonly KindFilter[] = SCOPE_FILTERS;

const DESCRIPTIONS: Record<HookEventKind, string> = {
  issue_picked_up: "An agent started work on an issue or card.",
  run_failed: "A run (not one started by another run) failed, ran out of budget, was cancelled, lost or refused.",
  run_blocked: "A run finished without changes because packages it needed were refused.",
  pr_opened: "An agent opened a pull request.",
  review_posted: "A review agent posted its verdict on a pull request: approve, changes requested, or a comment.",
  review_fix: "A fix round started on a pull request, or the fix rounds ran out and a person is needed.",
  fix_ready:
    "A fix round or a follow-up from a comment pushed its changes to a pull request, which is ready for review again.",
  pr_closed: "A pull request an agent opened was merged or closed.",
  packages_audited: "A run installed packages under package audit mode.",
  vulnerability_found:
    "The code host (GitHub Dependabot) found a known vulnerability in the dependencies of a repository an agent is linked to.",
  vulnerability_fixed:
    "Known vulnerabilities in a linked repository's dependencies were fixed, with the pull request that most likely fixed them.",
  run_completed: "Any run ended, however it ended, including runs other runs started.",
};

const FILTERS_BY_KIND: Partial<Record<EventKind, readonly KindFilter[]>> = {
  review_posted: [...RUN_FILTERS, "verdicts"],
  run_failed: [...RUN_FILTERS, "statuses"],
  run_completed: [...RUN_FILTERS, "statuses"],
  [COMMENT_MENTION]: ["document"],
  // About a person, not a run: the project's router (agent), its issue's project (project) and the document.
  [WAITING_FOR_ME]: ["agent", "project", "document"],
  // Repository events: no run or agent behind them, so only the repository filter can match.
  vulnerability_found: ["repository"],
  vulnerability_fixed: ["repository"],
};

export function eventKindInfo(kind: EventKind): EventKindInfo {
  if (kind === COMMENT_MENTION) {
    return {
      kind,
      description:
        "Someone @-mentioned you in a document comment. Everyone has this one by default; it only reaches the " +
        "person mentioned, by direct message.",
      filters: FILTERS_BY_KIND[kind] ?? [],
      targets: ["dm"],
    };
  }
  if (kind === WAITING_FOR_ME) {
    return {
      kind,
      description:
        "Work started waiting on you: a document sent for your review (or a new version of it), an options stage of " +
        "yours reaching Choosing, a draft of yours that nobody is writing, or a parked project's date passing. " +
        "Everyone has this one by default, by direct message; it only ever tells the person the work waits on.",
      filters: FILTERS_BY_KIND[kind] ?? [],
      targets: TARGET_TYPES,
    };
  }
  return {
    kind,
    description: DESCRIPTIONS[kind],
    filters: FILTERS_BY_KIND[kind] ?? RUN_FILTERS,
    targets: TARGET_TYPES,
  };
}

export function allEventKinds(): EventKindInfo[] {
  return EVENT_KINDS.map(eventKindInfo);
}
