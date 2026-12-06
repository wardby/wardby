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
 * Late verdict notes (#721 change 2): a note a reviewer of an input added to their verdict after this document was
 * started from it (late-notes.ts). The words are shared by the page, MCP and the core.
 */
export const verdictWord = (verdict: "approved" | "changes_requested"): string =>
  verdict === "approved" ? "Approved" : "Requested changes";

/** A late note's entry under Comments on inputs, before the note itself. */
export const lateNoteEntryText = (reviewer: string, verdict: "approved" | "changes_requested"): string =>
  `${reviewer} added a note to their verdict (${verdictWord(verdict)}) after this was written:`;

/** The first line of the thread a late note becomes on this document when it is sent (then the note, then Original). */
export const lateNoteBodyHead = (reviewer: string, inputTitle: string): string =>
  `${reviewer}'s note on their verdict on ${JSON.stringify(inputTitle)}, added after this was written:`;

/**
 * The notice every reader of a document with a late note sees at the top (names only), until a version written after
 * the note was sent in exists: so the document's own "no note" is never left standing unexplained.
 */
export const lateNoteNoticeText = (reviewer: string): string =>
  `${reviewer} added a note to their verdict after this was written. It isn't reflected below.`;

/** The notice's link to the note (under Comments on inputs, or the thread it was sent in as). */
export const LATE_NOTE_READ = "Read it →";
