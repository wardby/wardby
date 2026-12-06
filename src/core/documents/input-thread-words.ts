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
