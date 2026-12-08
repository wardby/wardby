/**
 * The words for comments on a document's inputs (#721, option C), one source for the page, MCP and the core: pure
 * strings and functions, so the browser bundle imports them too.
 */

/** The Comments panel's section of open comments on the document's inputs. */
export const INPUT_THREADS_HEADING = "Comments on inputs";

/** Under the heading: what the section holds. */
export const INPUT_THREADS_LEAD = "Open comments on the documents this one is built on.";

/** The Comments panel's empty state while the document has none of its own but its inputs have some. */
export const NO_OWN_COMMENTS = "This document has no open comments of its own.";

/** Past the cap (only the newest reach the page or the caller): says so rather than seem complete. */
export const inputThreadsCapText = (shown: number, total: number): string => `The newest ${shown} of ${total}.`;

/**
 * What Send does (review.ts: only verdicts on the current version count, so a new version published in review
 * leaves earlier verdicts on the version they were given on).
 */
export const inputSendText = (agent: string, notes = false): string =>
  `Send starts ${agent} on this document with that comment${notes ? " or note" : ""}. If ${agent} publishes a new version while this ` +
  "document is in review, verdicts given so far stay on the version they were given on, and the new one needs review again.";

/** Who can send, for a reader who can't (the send's document_access_denied). */
export const inputSendWhoText = (agent: string): string => `Only the owner or a writer can send these to ${agent}.`;

/**
 * The reply left on an input's thread once it was sent on. It names no document and no agent: readers of the input
 * may not read the document it went to. Where it went is shown per viewer from the stored link instead
 * (comments.ts ThreadView.broughtInto, readers of that document only), as broughtIntoText.
 */
export const SENT_ON_REPLY = "Sent on to another document's agent.";

/**
 * Where an input's thread was sent on, for a reader of that document: `Sent to <agent> on <title> as #<n>.`
 * (`title` as the caller shows it: a link, or quoted text).
 */
export function broughtIntoText(b: { agentName: string | null; number: number }, title: string): string {
  return `Sent to ${b.agentName ?? "its agent"} on ${title} as #${b.number}.`;
}

/**
 * An agent's comment or version as its author line says it (#721 E4), one wording for the thread, History and the
 * version list: "Agent · via <person>" (the sender, else who started its run), or plain "Agent" when nobody known
 * sent it. Never "via Former member".
 */
export const agentAuthorText = (viaName: string | null | undefined): string =>
  viaName ? `Agent · via ${viaName}` : "Agent";

/**
 * Who a thread brought in from an input credits (#721 E10): the person who wrote its first comment, and the person who
 * sent it on when that is someone else. "Riley Reviewer's comment, sent by Marla Owner".
 */
export function sentCommentCredit(author: string, sender: string | null): string {
  return sender && sender !== author ? `${author}'s comment, sent by ${sender}` : `${author}'s comment`;
}

/** A document title as Markdown link text: no brackets or line breaks, never empty. */
export function linkTitle(title: string): string {
  const t = title
    .replace(/[[\]\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    // A trailing backslash would escape the link's closing bracket (#721 M3).
    .replace(/\\+$/, "")
    .trim();
  return t || "Untitled";
}

/**
 * The last line of a brought-in thread's first comment (input-threads.ts): `Original: [<title>](/d/<id>)`, or the
 * older `Original: /d/<id>`. Split off so a page shows it as a link titled by the document, never a raw path; null
 * when the body has no such line. An older line has no title (title null).
 */
export function originalLine(body: string): { rest: string; documentId: string; title: string | null } | null {
  const m = /\nOriginal: (?:\[([^\]\n]*)\]\(\/d\/([A-Za-z0-9_-]+)\)|\/d\/([A-Za-z0-9_-]+))$/.exec(body);
  if (!m) return null;
  return { rest: body.slice(0, m.index), documentId: m[2] ?? m[3], title: m[1] ?? null };
}

/**
 * A send's run, on the input thread it was sent from (#721 P3-frank-5), in fixed words from its run status only (never
 * the run's error text): "<agent> is still working on this." while it runs, "Sending to <agent> failed: <reason>."
 * when it ended without succeeding, else null.
 */
export function sendStatusText(agentName: string | null, status: string | null): string | null {
  const agent = agentName ?? "its agent";
  if (status === "pending" || status === "running") return `${agent} is still working on this.`;
  const reason = status ? SEND_FAILED_REASON[status] : undefined;
  return reason ? `Sending to ${agent} failed: ${reason}.` : null;
}

/** A run status that ended without succeeding, in plain words (the run's help article titles). */
const SEND_FAILED_REASON: Record<string, string> = {
  failed: "the run failed",
  refused: "the run was refused",
  budget_exhausted: "the run used up its budget",
  lost: "the run was lost",
  cancelled: "the run was stopped",
};

/**
 * A closed document with open comments (#721 E6): they go to no agent from it. Where the next stage exists, the way to
 * send one is from that document's Comments on inputs: `SEND_FROM_NEXT_LEAD`, its title (a link), `SEND_FROM_NEXT_TAIL`.
 */
export const CLOSED_OPEN_COMMENTS_TEXT = "This document is closed: its open comments go to no agent from here.";
export const SEND_FROM_NEXT_LEAD = "Send it from ";
export const SEND_FROM_NEXT_TAIL = "'s Comments on inputs.";
export const sendFromNextText = (title: string): string => `${SEND_FROM_NEXT_LEAD}${title}${SEND_FROM_NEXT_TAIL}`;

/**
 * An input's comment that this document already quotes (#721 E13): marked as carried, and sending it again asks first.
 * `title` is this document's title.
 */
export const alreadyInText = (title: string): string => `Already in ${title}`;
export const sendAgainConfirmText = (title: string, agent: string): string =>
  `${title} already quotes this comment. Send it to ${agent} again?`;
export const SEND_AGAIN_TEXT = "Send again";

/** What Resolve does and who sees it (#721 D6): the line on the Resolve control. */
export const RESOLVE_HELP_TEXT =
  "Resolving closes this thread for everyone who can read the document. It moves to Resolved, and can be reopened.";

/**
 * Send selected's confirm (#721 E1): what goes, an optional note for the agent (redacted like comment text, in the
 * run's task after the threads), Send / Cancel; then a plain confirmation.
 */
export const sendSelectedTitleText = (n: number, agent: string): string =>
  `Send ${n} ${n === 1 ? "comment" : "comments"} to ${agent}`;
export const SEND_INSTRUCTION_LABEL = "Anything else it should know? (optional)";
export const sentToAgentText = (n: number, agent: string): string =>
  `Sent ${n} ${n === 1 ? "comment" : "comments"} to ${agent}. It will reply here.`;

const normQuoteText = (t: string): string =>
  t
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[*_`>#~[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Whether a comment's text already appears in a document's text (#721 E13): a sentence of it, or all of it. The
 * document is normalised once, here: keep the returned test for as long as the document text does not change.
 */
export function quoteMatcher(documentText: string): (comment: string) => boolean {
  const doc = normQuoteText(documentText);
  return (comment) => {
    const body = normQuoteText(comment.replace(/@\[[^\]]*\]/g, " "));
    if (body.length < 12) return false;
    if (doc.includes(body)) return true;
    // A sentence of 24 characters or more, quoted on its own.
    return body
      .split(/(?<=[.!?])\s+/)
      .map((x) => x.replace(/^["']+|["'.!?]+$/g, "").trim())
      .some((x) => x.length >= 24 && doc.includes(x));
  };
}

/** quoteMatcher for one comment. */
export const quotesComment = (documentText: string, comment: string): boolean => quoteMatcher(documentText)(comment);

/**
 * send_threads_to_agent's result when some of the input comments it brought in were already quoted in the document
 * (#721 E13): MCP has no confirm step, so it says what happened.
 */
export const sentAgainText = (n: number): string =>
  `${n} of the input comments sent ${n === 1 ? "was" : "were"} already quoted in this document; ${
    n === 1 ? "it was" : "they were"
  } sent again.`;

/**
 * A resolved thread's line (#721 R16 4.4): who resolved it and where it was used, never "Sent to agent 0". A person:
 * "Resolved by Frank Owner · used in v2"; its agent while answering: "Used in v2: resolved when v2 was written" (the
 * agent's name stays in the thread itself); neither known (an older thread): "Resolved".
 */
export function resolvedThreadText(r: { by: string | null; usedIn: number | null }): string {
  if (r.by) return `Resolved by ${r.by}${r.usedIn !== null ? ` · used in v${r.usedIn}` : ""}`;
  if (r.usedIn !== null) return `Used in v${r.usedIn}: resolved when v${r.usedIn} was written`;
  return "Resolved";
}

/**
 * The Comments tab with nothing open but resolved threads (#721 R16 4.5): one line in place of the empty list, with
 * a Show link to them. "Nothing open · 1 resolved".
 */
export const nothingOpenText = (resolved: number): string => `Nothing open · ${resolved} resolved`;
