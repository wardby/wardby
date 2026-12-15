/**
 * Deterministic Slack text for workflow notifications. Pure functions: no
 * I/O, no model output. Every string that came from a person or a model
 * (titles, agent names, reasons) is escaped so it cannot become a link or a
 * mention; only canonical tracker/host URLs are formatted as links.
 */
import { packageAuditStatusText } from "../coding/registry/audit-mode.js";
import { packageRefusalWording } from "../coding/registry/refusal-wording.js";
import type { AdvisoryRef, RecordedPayload, ThreadSubject, WaitingForMePayload } from "./workflow-events.js";

export type ThreadStatus =
  | "picked up"
  | "PR open"
  | "changes requested"
  | "fixing"
  | "fix rounds exhausted"
  | "fix ready"
  | "vulnerable ⚠️"
  | "vulnerability fixed"
  | "approved"
  | "merged ✅"
  | "closed"
  | "failed ❌"
  | "blocked ⛔"
  /** A project's own thread (waiting_for_me on a project with no issue): the project state's word. */
  | "open";

const TERMINAL: ReadonlySet<ThreadStatus> = new Set(["merged ✅", "closed"]);
/** Events that start a new attempt (a new pickup, a new PR) and so reopen a merged/closed thread. */
const REOPENS: ReadonlySet<RecordedPayload["kind"]> = new Set(["issue_picked_up", "pr_opened"]);

export function escapeMrkdwn(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A URL is only linked when it is https; the label is escaped. */
function link(url: string | null, label: string): string {
  const safe = escapeMrkdwn(label);
  return url && url.startsWith("https://") && !/[<>|\s]/.test(url) ? `<${url}|${safe}>` : safe;
}

export function nextStatus(prev: ThreadStatus | null, p: RecordedPayload): ThreadStatus {
  const terminal = prev !== null && TERMINAL.has(prev);
  if (terminal && !REOPENS.has(p.kind)) return prev;
  switch (p.kind) {
    case "issue_picked_up":
      return terminal ? "picked up" : (prev ?? "picked up");
    case "pr_opened":
      return "PR open";
    case "review_posted":
      if (p.verdict === "APPROVE") return "approved";
      if (p.verdict === "CHANGES_REQUESTED") return "changes requested";
      return prev ?? "PR open";
    case "review_fix":
      return p.state === "started" ? "fixing" : "fix rounds exhausted";
    case "fix_ready":
      return "fix ready";
    case "vulnerability_found":
      return "vulnerable ⚠️";
    case "vulnerability_fixed":
      return "vulnerability fixed";
    case "pr_closed":
      return p.merged ? "merged ✅" : "closed";
    case "run_blocked":
      return "blocked ⛔";
    case "run_failed":
      return "failed ❌";
    case "packages_audited":
    case "run_completed":
      // A report about the run, not a step in its workflow.
      return prev ?? "picked up";
    case "waiting_for_me":
      // About a person, not a step in the thread's workflow: the thread keeps its status.
      return prev ?? "open";
  }
}

const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });

export function renderParent(subject: ThreadSubject, status: ThreadStatus): { text: string; blocks: unknown[] } {
  const head = link(subject.url, subject.label) + (subject.title ? ` · ${escapeMrkdwn(subject.title)}` : "");
  const text = `${head} — *${status}*`;
  return { text, blocks: [section(text)] };
}

/** Refusal lists can exceed Slack's 3,000-character section limit. Keep each line intact. */
function refusalSections(text: string): ReturnType<typeof section>[] {
  const parts = [""];
  for (const line of text.split("\n")) {
    const last = parts.length - 1;
    const joined = parts[last] ? parts[last] + "\n" + line : line;
    if (joined.length > 3000) parts.push(line);
    else parts[last] = joined;
  }
  return parts.map(section);
}

/** Advisories listed in one message; the rest are counted. */
const MAX_LISTED_ADVISORIES = 10;

/** One line per advisory: id (CVE, severity) — ecosystem `package` range, fixed in version. All escaped. */
function advisoryLines(advisories: readonly AdvisoryRef[]): string {
  const lines = advisories.slice(0, MAX_LISTED_ADVISORIES).map((a) => {
    const meta = [a.cveId, a.severity]
      .filter((x): x is string => !!x)
      .map(escapeMrkdwn)
      .join(", ");
    const range = a.vulnerableVersions ? ` ${escapeMrkdwn(a.vulnerableVersions)}` : "";
    const patched = a.patchedVersion ? `, fixed in ${escapeMrkdwn(a.patchedVersion)}` : "";
    return `• ${escapeMrkdwn(a.id)} (${meta}) — ${escapeMrkdwn(a.ecosystem)} \`${escapeMrkdwn(a.packageName)}\`${range}${patched}`;
  });
  const more = advisories.length - MAX_LISTED_ADVISORIES;
  return lines.join("\n") + (more > 0 ? `\n…and ${more} more` : "");
}

/**
 * A waiting_for_me line (docs/states.md "Telling who has it"): the stage's name, the document's full name, its label,
 * and the Work card's lead button as the link. Every word is escaped; the link is the page on this server.
 */
function waitingLine(p: WaitingForMePayload, origin: string | null): string {
  const path = p.path.startsWith("/") ? p.path : null;
  const url = origin && path ? `${origin}${path}` : null;
  const words = [p.stageLabel, p.documentTitle, p.label].map(escapeMrkdwn).join(" · ");
  // Without the server's address (a notifier agent's batch), the page's path stands in for the link.
  const button = url ? link(url, p.action) : `${escapeMrkdwn(p.action)}${path ? ` (${escapeMrkdwn(path)})` : ""}`;
  return `👋 ${words} — ${button}`;
}

export function renderEvent(
  p: RecordedPayload,
  spend: string | null,
  origin: string | null = null,
): { text: string; blocks: unknown[] } {
  let line: string;
  switch (p.kind) {
    case "waiting_for_me":
      line = waitingLine(p, origin);
      break;
    case "issue_picked_up":
      line = `🟢 Picked up by *${escapeMrkdwn(p.agentName)}* (${escapeMrkdwn(p.trigger)})`;
      break;
    case "pr_opened":
      line = `🔀 PR ${link(p.prUrl, p.prLabel)} is ready${p.movedTo ? ` — moved to ${escapeMrkdwn(p.movedTo)}` : ""}`;
      break;
    case "review_posted": {
      const who = `*${escapeMrkdwn(p.agentName)}*`;
      const target = link(p.prUrl, p.prLabel);
      line =
        p.verdict === "APPROVE"
          ? `✅ ${who} approved ${target}`
          : p.verdict === "CHANGES_REQUESTED"
            ? `📝 ${who} requested changes on ${target}`
            : `💬 ${who} commented on ${target}${p.ciPending ? " (CI still running)" : ""}`;
      break;
    }
    case "review_fix":
      line =
        p.state === "started"
          ? `🔁 Fix round ${p.round} of ${p.maxRounds} started on ${escapeMrkdwn(p.prLabel)}`
          : `🛑 Still changes requested after ${p.maxRounds} fix rounds on ${escapeMrkdwn(p.prLabel)} — needs a person`;
      break;
    case "fix_ready": {
      const what =
        p.answers === "review"
          ? p.round !== null && p.maxRounds !== null
            ? `fix round ${p.round} of ${p.maxRounds}`
            : "a fix round"
          : "a fix for a comment";
      line = `🛠️ *${escapeMrkdwn(p.agentName)}* pushed ${what} to ${link(p.prUrl, p.prLabel)} — ready for review`;
      break;
    }
    case "vulnerability_found": {
      const what = p.advisories.length === 1 ? "a known vulnerability" : `${p.advisories.length} known vulnerabilities`;
      line =
        `⚠️ ${escapeMrkdwn(p.source)} found ${what} in ${link(p.repositoryUrl, p.repositoryLabel)}'s dependencies\n` +
        advisoryLines(p.advisories);
      break;
    }
    case "vulnerability_fixed": {
      const what = p.advisories.length === 1 ? "A known vulnerability" : `${p.advisories.length} known vulnerabilities`;
      const by = p.prLabel ? `, most likely by ${link(p.prUrl, p.prLabel)}` : "";
      line =
        `🩹 ${what} in ${link(p.repositoryUrl, p.repositoryLabel)} fixed${by} (${escapeMrkdwn(p.source)})\n` +
        advisoryLines(p.advisories);
      break;
    }
    case "pr_closed":
      line = p.merged
        ? `🎉 ${link(p.prUrl, p.prLabel)} merged${p.movedTo ? ` — moved to ${escapeMrkdwn(p.movedTo)}` : ""}`
        : `⚪ ${link(p.prUrl, p.prLabel)} closed without merging`;
      break;
    case "run_blocked":
      line = packageRefusalWording(p.packageRefusals, { slack: true });
      break;
    case "packages_audited":
      line = packageAuditStatusText(p.mode, p, true);
      break;
    case "run_completed": {
      const who = `*${escapeMrkdwn(p.agentName)}*`;
      line =
        p.status === "succeeded"
          ? `🏁 ${who} finished`
          : `🏁 ${who} ended: ${escapeMrkdwn(p.status.replace(/_/g, " "))}${p.reason ? ` (${escapeMrkdwn(p.reason)})` : ""}`;
      break;
    }
    case "run_failed": {
      const who = `*${escapeMrkdwn(p.agentName)}*`;
      line =
        p.status === "budget_exhausted"
          ? `❌ ${who} stopped: budget exhausted`
          : p.status === "lost"
            ? `❌ ${who} was lost (no heartbeat)`
            : p.status === "cancelled"
              ? `❌ ${who} was cancelled`
              : `❌ ${who} ${p.status === "refused" ? "was refused" : "failed"}${p.reason ? `: ${escapeMrkdwn(p.reason)}` : ""}`;
      break;
    }
  }
  const text = spend ? `${line}\n_${escapeMrkdwn(spend)}_` : line;
  return { text, blocks: p.kind === "run_blocked" ? refusalSections(text) : [section(text)] };
}

/**
 * The Slack display name for a message about this event: the agent's name
 * when the event names one, otherwise "wardby". Only takes effect when
 * WARDBY_SLACK_CUSTOMIZE is on (chat:write.customize); no icon is set.
 */
export function senderName(p: RecordedPayload): string {
  switch (p.kind) {
    case "issue_picked_up":
    case "run_blocked":
    case "run_failed":
    case "review_posted":
    case "packages_audited":
    case "run_completed":
    case "fix_ready":
      return p.agentName;
    default:
      return "wardby";
  }
}

export function broadcasts(p: RecordedPayload): boolean {
  return (p.kind === "pr_closed" && p.merged) || p.kind === "run_failed" || p.kind === "run_blocked";
}

/** Template inputs of a mention message (PersonalNotification.payload). Never secrets: the excerpt is redacted. */
export interface MentionPayload {
  kind: "mention";
  authorName: string;
  documentId: string;
  documentTitle: string;
  threadNumber: number;
  /** The comment's text, redacted and cut (personal-notify/mentions.ts). */
  excerpt: string;
  /** True when the excerpt is shorter than the comment. */
  excerptCut: boolean;
}

/**
 * A direct message to someone @-mentioned in a document comment: who, where (a link straight to the thread), and the
 * comment's opening as a quote. Names, title and excerpt are escaped like every other person-written text here, so the
 * excerpt cannot become a link or a mention.
 */
export function renderMention(p: MentionPayload, origin: string | null): { text: string; blocks: unknown[] } {
  const url = origin ? `${origin}/d/${encodeURIComponent(p.documentId)}#thread-${p.threadNumber}` : null;
  const line = `💬 *${escapeMrkdwn(p.authorName)}* mentioned you in a comment on ${link(url, p.documentTitle)}`;
  const quoted = p.excerpt
    .split("\n")
    .map((l) => `>${escapeMrkdwn(l)}`)
    .join("\n");
  const text = `${line}\n${quoted}${p.excerptCut ? "…" : ""}`;
  return { text, blocks: [section(text)] };
}

/**
 * A notifier agent's message_owner text (already redacted). Escaped, so the model's text cannot hide a link's target
 * behind a label or mention anyone; a bare link still shows as itself.
 */
export function renderAgentMessage(agentName: string, text: string): { text: string; blocks: unknown[] } {
  const out = `🔔 *${escapeMrkdwn(agentName)}*\n${escapeMrkdwn(text)}`;
  return { text: out, blocks: [section(out)] };
}

/** Sent once when a notifier agent's budget runs out. */
export function renderNotifierStopped(agentName: string): { text: string; blocks: unknown[] } {
  const out =
    `⏸ Your notifier agent *${escapeMrkdwn(agentName)}* stopped: its budget ran out. ` +
    "Events you marked “always tell me” still come straight to you; the rest are not sent until it starts again. " +
    "Raise its budget, then run update_notifier to start it.";
  return { text: out, blocks: [section(out)] };
}

/**
 * A direct message about a subscribed event: the subject line a channel thread's parent shows, then the same line the
 * channel post shows, so a DM and a channel post word an event the same way. Template inputs only.
 */
export function renderEventMessage(
  subject: ThreadSubject,
  p: RecordedPayload,
  origin: string | null = null,
): { text: string; blocks: unknown[] } {
  const head = link(subject.url, subject.label) + (subject.title ? ` · ${escapeMrkdwn(subject.title)}` : "");
  const text = `${head}\n${renderEvent(p, null, origin).text}`;
  return { text, blocks: p.kind === "run_blocked" ? refusalSections(text) : [section(text)] };
}
