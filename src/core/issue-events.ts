/**
 * Routes issue-tracker events (Jira webhooks) to the native agents linked to
 * the issue's project. Adapters normalise payloads into IssueEvent
 * (providers/issue-tracker/jira-events.ts); this module decides which agents
 * run. The actor gate is accountType (in the adapter) plus, for mention and
 * assignment, the link's trustedAccountIds — a live Jira permission check
 * for another user needs Jira admin rights, which the bot must not hold.
 * See docs/private/2026-09-30-jira-issue-tracker-design.md §5.
 */
import type { SecretCipher } from "./plans/publish.js";
import type { PrismaClient } from "#prisma";
import type { Executor } from "../providers/executor/types.js";
import type { IssueEvent, IssueEventKind, IssueTrackerRegistry } from "../providers/issue-tracker/types.js";
import { RESPONSE_PATH_SNAPSHOT_BUDGET, resolveWorkItem, type ResolvedWorkItem } from "./attribution.js";
import { dispatchRun, type DispatchDb } from "./dispatch.js";
import { issueStatusRow, postIssueWorkingStatus } from "./issue-status.js";
import { logger } from "./logger.js";
import { PlanRefusedError } from "./plans/refusal.js";
import { planRefusedReply } from "./plans/wording.js";
import { openPullRequestHints, openSiblingsForIssue, type OpenSibling } from "./related-pull-requests.js";
import { contextFollowsNote, REQUEST_COMMENT_LABEL } from "./request-text.js";
import { composeTaskOverride, cutUntrustedText, MAX_UNTRUSTED_BODY_CHARS, withCutMarker } from "./untrusted-content.js";
import { dedupeKeys, emitWorkflowEvent } from "./workflow-events.js";
import { LIVE_AGENT } from "./live-agent.js";
import { assertIssueActive } from "./work/work-state.js";

const log = logger.child({ module: "issue-events" });

export type IssueEventDb = DispatchDb &
  Pick<
    PrismaClient,
    | "codingRunRepository"
    | "registryFetch"
    | "registryAuditRecord"
    | "runBudgetEvent"
    | "agentIssueProject"
    | "runIssueStatus"
    | "issuePullRequest"
    | "workItem"
  >;

export interface RouteIssueEventDeps {
  db: IssueEventDb;
  executor: Executor;
  trackers: IssueTrackerRegistry;
  /** Reads a builder's secret values to redact its approved plan (spec §7). */
  secretCipher?: SecretCipher;
}

export interface RouteResult {
  runIds: string[];
  followUps: Array<() => Promise<void>>;
}

type LinkRow = Awaited<ReturnType<IssueEventDb["agentIssueProject"]["findMany"]>>[number] & {
  agent: { ownerId: string | null; kind: string; name: string };
};

export type OpenIssuePr = OpenSibling;

type TaskLink = { triggerLabels: string[]; trustedAccountIds: string[] };

/** Only admin-configured values (trigger labels, the target status) appear here: never free text from the actor. */
function describeKind(event: IssueEvent, kind: IssueEventKind, link: TaskLink): string {
  switch (kind) {
    case "created":
      return "issue created";
    case "transitioned":
      return `transitioned to "${event.toStatus}"`;
    case "labeled":
      return `labeled ${event.addedLabels
        .filter((l) => link.triggerLabels.includes(l))
        .map((l) => `"${l}"`)
        .join(", ")}`;
    case "assigned":
      return "assigned to wardby";
    case "mention":
      return "mentioned wardby in a comment";
  }
}

/** Jira task text cut to the shared limit, with a marker at any cut and one log line (counts only, never text). */
function jiraTaskBody(text: string, kind: "jira_comment" | "jira_description", issueUrl: string): string {
  const cut = cutUntrustedText(text);
  if (!cut.cut) return cut.text;
  log.info(
    { source: "jira", kind, total: cut.total, limit: MAX_UNTRUSTED_BODY_CHARS },
    "task text cut at the untrusted body limit",
  );
  return kind === "jira_comment"
    ? withCutMarker(cut, "the request comment", issueUrl ? `${issueUrl} (in its comments)` : null)
    : withCutMarker(cut, "this Jira issue's description", issueUrl || null);
}

/**
 * The trusted task part carries only what the gate vouched for: key, kinds
 * (with admin-configured labels), the actor's accountId, and, when the actor
 * is in the link's trustedAccountIds, their display name. An unchecked actor's
 * display name goes into the untrusted context with the summary/description.
 */
export function issueTaskText(
  event: IssueEvent,
  matched: IssueEventKind[],
  issueUrl: string,
  link: TaskLink,
  openPrs: OpenIssuePr[] = [],
): string {
  const trusted = link.trustedAccountIds.includes(event.actor.accountId);
  const actor =
    trusted && event.actor.displayName ? `${event.actor.accountId}, ${event.actor.displayName}` : event.actor.accountId;
  const sections = [
    [
      `[Jira issue ${event.issueKey}]`,
      `Triggered by: ${matched.map((k) => describeKind(event, k, link)).join("; ")} (by ${actor})`,
      `Issue: ${issueUrl}`,
    ].join("\n"),
    "Use jira_get_issue to read the issue. Your final answer is posted on this issue for you when you finish, so " +
      "do not also post it with jira_comment; use jira_comment only for other issues or progress notes on long work.",
  ];
  // Control-plane data from stored rows (validated here), never issue text.
  const hints = openPullRequestHints(openPrs);
  if (hints) sections.push(hints);
  if (matched.includes("mention") && event.comment) {
    sections.push(`${REQUEST_COMMENT_LABEL}${jiraTaskBody(event.comment.body, "jira_comment", issueUrl)}`);
  }
  const context: string[] = [];
  if (!trusted && event.actor.displayName) {
    context.push(`Triggered by display name: ${event.actor.displayName.slice(0, 200)}`);
  }
  if (event.subject) {
    sections.push(contextFollowsNote("issue's summary and description"));
    context.push(
      `${event.issueKey} summary: ${event.subject.summary}\n\n${event.issueKey} description:\n${jiraTaskBody(event.subject.description, "jira_description", issueUrl)}`,
    );
  }
  return composeTaskOverride(sections.join("\n\n"), context.length ? context.join("\n\n") : undefined);
}

function matchedKinds(event: IssueEvent, link: LinkRow, bot: string): IssueEventKind[] {
  const trusted = link.trustedAccountIds.includes(event.actor.accountId);
  return event.kinds.filter((kind) => {
    if (!link.triggers.includes(kind)) return false;
    switch (kind) {
      case "created":
        return true;
      case "transitioned":
        return link.triggerStatuses.some((s) => s.toLowerCase() === event.toStatus?.toLowerCase());
      case "labeled":
        return event.addedLabels.some((l) => link.triggerLabels.includes(l));
      case "assigned":
        return event.assigneeAccountId === bot && trusted;
      case "mention":
        return trusted;
    }
  });
}

export type IssueLinkBlocker = "read_access" | "no_owner" | "coding_agent";

/** Why an issue-project link never starts a run, or null when it can: the one rule routeIssueEvent applies. */
export function issueLinkBlocker(
  link: { access: string },
  agent: { ownerId: string | null; kind: string },
): IssueLinkBlocker | null {
  if (link.access !== "write") return "read_access";
  if (!agent.ownerId) return "no_owner";
  if (agent.kind !== "native") return "coding_agent";
  return null;
}

const JQL_FILTER_BUDGET = { timeoutMs: 5000, retryOn429: false } as const;

export async function routeIssueEvent(event: IssueEvent, deps: RouteIssueEventDeps): Promise<RouteResult> {
  const result: RouteResult = { runIds: [], followUps: [] };
  const tracker = deps.trackers[event.provider];
  if (!tracker) return result;
  const links = (await deps.db.agentIssueProject.findMany({
    where: { provider: event.provider, projectKey: event.projectKey, agent: LIVE_AGENT },
    include: { agent: { select: { ownerId: true, kind: true, name: true } } },
  })) as LinkRow[];
  const bot = await tracker.botAccountId();
  // One snapshot per event, taken lazily on the first dispatch so an event no link matches costs nothing.
  let item: Promise<ResolvedWorkItem> | undefined;
  const workItem = () =>
    (item ??= resolveWorkItem(deps.db, deps.trackers, event.provider, event.issueKey, RESPONSE_PATH_SNAPSHOT_BUDGET));
  // Likewise the card's open siblings: one lookup per event (every matched
  // link gets the same whole-card hints), not one per link.
  let siblings: Promise<OpenSibling[]> | undefined;
  const openPrs = () => (siblings ??= openSiblingsForIssue(deps.db, { provider: event.provider, key: event.issueKey }));
  for (const link of links) {
    if (issueLinkBlocker(link, link.agent) !== null) continue;
    const matched = matchedKinds(event, link, bot);
    if (matched.length === 0) continue;
    if (link.jqlFilter) {
      let ok = false;
      try {
        // Off the slow path: a slow Jira must not hold the webhook response past Jira's own timeout.
        ok = await tracker.matchesJql(event.issueKey, link.jqlFilter, JQL_FILTER_BUDGET);
      } catch (err) {
        log.warn({ err, issueKey: event.issueKey, agentId: link.agentId }, "jqlFilter could not be checked; skipping");
      }
      if (!ok) continue;
    }
    try {
      const dispatched = await dispatchRun({
        db: deps.db,
        executor: deps.executor,
        secretCipher: deps.secretCipher,
        selfDefects: { db: deps.db, issueTrackers: deps.trackers },
        agentId: link.agentId,
        trigger: "host_event",
        attribution: { source: "issue_event", item: await workItem() },
        taskOverride: issueTaskText(event, matched, tracker.issueUrl(event.issueKey), link, await openPrs()),
        // A parked or stopped issue starts nothing (#721), read in the run's own transaction: a park that commits first wins.
        beforePersist: async (tx) => {
          await assertIssueActive(tx, { provider: event.provider, key: event.issueKey });
          return true;
        },
        afterPersist: async (tx, run) => {
          await tx.runIssueStatus.create({ data: issueStatusRow(event, run.id, link.commentVisibilityRole) });
        },
      });
      if (!dispatched) continue;
      const runId = dispatched.run.id;
      result.runIds.push(runId);
      result.followUps.push(() => postIssueWorkingStatus(deps.db, deps.trackers, runId));
      // describeKind shows only admin-configured values, so the trigger is safe to show in chat.
      const trigger = matched.map((k) => describeKind(event, k, link)).join("; ");
      const agentName = link.agent.name;
      result.followUps.push(() =>
        emitWorkflowEvent({
          dedupeKey: dedupeKeys.issuePickedUp(runId),
          runId,
          agentId: link.agentId,
          workItem: { provider: event.provider, key: event.issueKey },
          payload: { kind: "issue_picked_up", agentName, trigger },
        }),
      );
      log.info({ issueKey: event.issueKey, agentId: link.agentId, runId, kinds: matched }, "issue run dispatched");
    } catch (err) {
      if (err instanceof PlanRefusedError) {
        // A buildFromPlan builder refused before anything was written (spec §7): say why on the issue,
        // with the same wording a GitHub mention gets (paths and the refusal code only).
        log.info(
          { issueKey: event.issueKey, agentId: link.agentId, code: err.code },
          "issue run refused: the builder's plan refused the run",
        );
        const visibilityRole = link.commentVisibilityRole;
        result.followUps.push(async () => {
          await tracker
            .comment(event.issueKey, {
              markdown: planRefusedReply(err),
              ...(visibilityRole ? { visibilityRole } : {}),
            })
            .catch((postErr: unknown) => {
              log.warn({ err: postErr, issueKey: event.issueKey }, "could not post the refusal");
            });
        });
        continue;
      }
      if (err instanceof Error && err.message === "work_parked") {
        // A person parked or stopped the issue: nothing new starts on it until a person reopens it.
        log.info(
          { issueKey: event.issueKey, agentId: link.agentId, code: "work_parked" },
          "issue run refused: work_parked",
        );
        continue;
      }
      log.warn({ err, issueKey: event.issueKey, agentId: link.agentId }, "issue run could not be dispatched");
    }
  }
  return result;
}
