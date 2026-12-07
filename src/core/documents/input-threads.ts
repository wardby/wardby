/**
 * Comments on a document's inputs (#721, option C). A document's Comments panel (and list_comment_threads) also lists
 * the open threads on its inputs: exactly the documents its set's Inputs rail lists (set-view.ts readableSetInputs,
 * the same path the rail reads), or, for a document in no set, the documents its current version links to. Only
 * inputs the viewer can read; never for a share-link guest, whose view of a set is partial (the rail's rule too).
 *
 * The input's thread stays the one copy until a person sends it to this document's agent (sendWithInputThreads): a
 * new thread is then started on this document by the sender (createThread, so its body and anchor are redacted
 * against this document's agent's secret values), linked back by `CommentThread.fromThreadId`; the new threads and
 * any of this document's own threads go to the agent in one run (sendThreadsToAgent); and the sender replies on the
 * input's thread with fixed words naming where it went. A thread brought in once is no longer listed.
 *
 * Late verdict notes on the inputs (late-notes.ts) are listed and sent the same way: an id the send does not find as
 * a thread is an input reviewer's id, whose late note becomes a new thread here (lateNoteBody, createThread with
 * fromNote) in the same run; nothing is replied anywhere for a note.
 *
 * Output: the listing returns stored thread text of documents the viewer can read (redacted when it was stored,
 * against the input's agent); the viewer could read the same text on the input itself, so no new exposure. Nothing
 * here logs a body: a failed reply on an input thread is logged by error name only. Errors are codes.
 */
import type { PrismaClient } from "#prisma";
import type { SetInputView } from "../plans/set-view.js";
import { readableInputs } from "./input-reach.js";
import { documentAccess, requireDocumentAccess, type Viewer } from "./access.js";
import {
  assertSendable,
  assertSendAllowance,
  checkThreadsSendable,
  isTerminalRunStatus,
  MAX_THREADS_PER_SEND,
  sendThreadsToAgent,
  type DocumentAgentDeps,
} from "./agent-loop.js";
import { notifyThreadChange } from "./dependents.js";
import { parseMentionRefs } from "./mentions.js";
import { logger } from "../logger.js";
import {
  createThread,
  HAS_LIVE_COMMENT,
  listThreads,
  liveComments,
  principalNames,
  reply,
  type CommentView,
} from "./comments.js";
import type { ThreadCommentView } from "./comments.js";
import { formatFor } from "./formats/index.js";
import { outsideCode } from "./link-check.js";
import { MAX_COMMENT_CHARS, MAX_QUOTE_CHARS } from "./limits.js";
import { markdownToPlainText } from "./plain-text.js";
import { getDocument } from "./service.js";
import { linkTitle, SENT_ON_REPLY, sentCommentCredit } from "./input-thread-words.js";
import { lateNoteBodyHead, lateVerdictBodyHead, rewriteThreadBody } from "../work/state.js";
import { lateNotes, type LateNoteNotice, type LateNoteView } from "./late-notes.js";
import { documentHold, documentsOfHeldWork, type DocumentHold } from "./hold.js";
import { recordRewriteAsked } from "./input-changed.js";
import { assertWorkWritable } from "../work/work-state.js";
import { closeStage, stageCloseRefusalOf } from "./close-stage.js";
import { TERMINAL_RUN_STATUSES } from "../host-status.js";
import { stageAfterUnchecked } from "./next-stage.js";
import type { Cipher } from "./review.js";

export { broughtIntoText, SENT_ON_REPLY } from "./input-thread-words.js";
export { readableInputs } from "./input-reach.js";
export type { LateNoteNotice, LateNoteView } from "./late-notes.js";

const log = logger.child({ module: "documents-input-threads" });

/** At most this many input threads are listed (the newest); `total` says how many there are. */
export const INPUT_THREADS_MAX = 50;

/** One open thread on one of the document's inputs, as the viewer may see it. */
export interface InputThreadView {
  id: string;
  number: number;
  createdAt: Date;
  input: { id: string; title: string; kind: "document" | "design" };
  /** Where on the input: its format's anchorLabel (e.g. `the text "…"`, or a design's board and element). */
  place: string;
  /** Live comments, and a placeholder for each deleted one that has a live comment after it. */
  comments: ThreadCommentView[];
}

/** Open threads with a live comment on these inputs that were never brought into `documentId`. */
function inputThreadWhere(documentId: string, inputIds: string[]) {
  return {
    documentId: { in: inputIds },
    status: "open",
    ...HAS_LIVE_COMMENT,
    broughtInto: { none: { documentId } },
  };
}

/**
 * The open threads on the document's readable inputs not yet brought into it, newest first, at most
 * INPUT_THREADS_MAX, and how many there are in all.
 */
export async function listInputThreads(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer },
): Promise<{ threads: InputThreadView[]; total: number; notes: LateNoteView[]; notices: LateNoteNotice[] }> {
  await requireDocumentAccess(db, input.documentId, input.viewer, "read");
  const inputs = await readableInputs(db, input.documentId, input.viewer);
  if (inputs.length === 0) return { threads: [], total: 0, notes: [], notices: [] };
  // Late verdict notes on those inputs (late-notes.ts) are listed beside the comments and counted with them.
  const late = await lateNotes(db, input.documentId, inputs);
  const notes = late.open.slice(0, INPUT_THREADS_MAX);
  const where = inputThreadWhere(
    input.documentId,
    inputs.map((d) => d.id),
  );
  const [rows, total] = await Promise.all([
    db.commentThread.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: INPUT_THREADS_MAX,
      select: { id: true, documentId: true },
    }),
    db.commentThread.count({ where }),
  ]);
  const threads = await threadViews(db, inputs, rows, input.viewer);
  return {
    threads,
    total: Math.max(total, threads.length) + late.open.length,
    notes,
    // While it is on hold (hold.ts) the hold is its one notice: late items stay in the Comments on inputs count. Work
    // parked, stopped or marked done shows none (#721 X2).
    notices: (await lateNoticesQuiet(db, input.documentId)) ? [] : late.notices,
  };
}

/**
 * The reviewers of the document's readable inputs whose late verdict notes its readers are told of (late-notes.ts):
 * the page's top notice and get_document's lines. None for a share-link guest (no inputs are listed to them).
 */
export async function lateNoteNotices(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer },
): Promise<LateNoteNotice[]> {
  await requireDocumentAccess(db, input.documentId, input.viewer, "read");
  const inputs = await readableInputs(db, input.documentId, input.viewer);
  // While it is on hold (hold.ts) the hold is its one notice.
  if (inputs.length && (await lateNoticesQuiet(db, input.documentId))) return [];
  return (await lateNotes(db, input.documentId, inputs)).notices;
}

/** Whether a document's late notices are left out: it is on hold, or its work is parked, stopped or done (#721 X2). */
async function lateNoticesQuiet(db: PrismaClient, documentId: string): Promise<boolean> {
  return (await documentsOfHeldWork(db, [documentId])).has(documentId) || (await documentHold(db, documentId)) !== null;
}

/** The views of these input threads, in the order given (listThreads per input: names, deleted placeholders). */
async function threadViews(
  db: PrismaClient,
  inputs: SetInputView[],
  rows: { id: string; documentId: string }[],
  viewer: Viewer,
): Promise<InputThreadView[]> {
  const inputOf = new Map(inputs.map((d) => [d.id, d]));
  const byId = new Map<string, InputThreadView>();
  for (const inputId of new Set(rows.map((r) => r.documentId))) {
    const doc = inputOf.get(inputId);
    if (!doc) continue;
    const wanted = new Set(rows.filter((r) => r.documentId === inputId).map((r) => r.id));
    const fmt = formatFor(doc.kind);
    for (const t of await listThreads(db, { documentId: inputId, viewer, filter: "open" })) {
      if (!wanted.has(t.id)) continue;
      byId.set(t.id, {
        id: t.id,
        number: t.number,
        createdAt: t.comments[0]?.createdAt ?? new Date(0),
        input: { id: doc.id, title: doc.title, kind: doc.kind },
        place: fmt.anchorLabel(t.anchor),
        comments: t.comments,
      });
    }
  }
  return rows.flatMap((r) => byId.get(r.id) ?? []);
}

/**
 * The late notes `ids` names (input reviewer ids), each still listed for this document (late-notes.ts), by id. A note
 * already sent in (a thread here carries it at its current time) is comment_thread_already_sent; any other id, or
 * one of an input the viewer can't read, is comment_not_found.
 */
async function lateNotesToSend(
  db: PrismaClient,
  documentId: string,
  inputs: SetInputView[],
  ids: string[],
): Promise<Map<string, LateNoteView>> {
  if (ids.length === 0) return new Map();
  const listed = new Map((await lateNotes(db, documentId, inputs)).open.map((n) => [n.id, n]));
  for (const id of ids) {
    if (listed.has(id)) continue;
    const reviewer = await db.documentReviewer.findUnique({
      where: { id },
      select: { noteAt: true, verdictAt: true, documentId: true },
    });
    // Its newest time: the note's, or the verdict's for a late verdict change (#721 recovery 2).
    const times = [reviewer?.noteAt, reviewer?.verdictAt].filter((t): t is Date => t instanceof Date);
    const at = times.length ? new Date(Math.max(...times.map((t) => t.getTime()))) : null;
    const sent =
      at &&
      reviewer &&
      inputs.some((d) => d.id === reviewer.documentId) &&
      (await db.commentThread.count({
        where: { documentId, fromReviewerId: id, fromNoteAt: { gte: at } },
      })) > 0;
    throw new Error(sent ? "comment_thread_already_sent" : "comment_not_found");
  }
  return new Map(ids.map((id) => [id, listed.get(id)!]));
}

/**
 * The first comment of a thread a late note becomes on this document (the same words on the web and over MCP): who
 * added the note and on which input, then the note, then the input's page path. Cut to fit MAX_COMMENT_CHARS as
 * inputThreadBody is.
 */
export function lateNoteBody(
  note: Pick<LateNoteView, "reviewer" | "input" | "note"> & { changedTo?: LateNoteView["changedTo"] },
): string {
  // A late verdict change (#721 recovery 2) says what it was changed to; its note, if any, follows as a note's does.
  const head = cut(
    note.changedTo
      ? lateVerdictBodyHead(note.reviewer, note.input.title, note.changedTo)
      : lateNoteBodyHead(note.reviewer, note.input.title),
    MAX_COMMENT_CHARS / 2,
  );
  const tail = originalTail(note.input);
  const room = MAX_COMMENT_CHARS - head.length - tail.length - 2;
  // A note's text is plain: a mention token in it is quoted as text, never a mention here.
  return [head, ...(note.note ? [cut(mentionsAsNames(note.note, new Map()), Math.max(room, 1))] : []), tail].join("\n");
}

/**
 * The last line of a brought-in thread: a Markdown link titled by the input (#721 E10), so the agent and the page read
 * the document's title, never a bare path. The title is cut so the line stays short.
 */
function originalTail(input: { id: string; title: string }): string {
  return `Original: [${cut(linkTitle(input.title), PLACE_CHARS)}](/d/${input.id})`;
}

/** Context kept on each side of a brought-in thread's quote: the page's own (web/app/anchors.ts CONTEXT_CHARS). */
const CONTEXT_CHARS_FOR_ANCHORS = 32;

/** At most this many characters of the place in a brought-in thread's first line. */
const PLACE_CHARS = 200;

/** A comment's author as one name ("Agent via Sam" for an agent's reply). */
function authorName(author: CommentView["author"]): string {
  return author.viaName ? `${author.name} via ${author.viaName}` : author.name;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** An `@[id]` or `@[guest:id]` mention as stored in a comment body. */
const MENTION_TOKEN = /@\[(guest:)?([A-Za-z0-9_-]{1,64})\]/g;

/**
 * A body with its mention tokens as plain names (`@Ada`), so a quote on another document neither shows raw tokens
 * nor mentions anyone anew there. `names` is keyed `principal:<id>` / `guest:<id>`; an unknown one reads `@unknown`.
 */
export function mentionsAsNames(body: string, names: ReadonlyMap<string, string>): string {
  return body.replace(
    MENTION_TOKEN,
    (_, guest: string | undefined, id: string) =>
      `@${names.get(`${guest ? "guest" : "principal"}:${id}`) ?? "unknown"}`,
  );
}

/**
 * The first comment of a thread brought in from an input (the same words on the web and over MCP): who wrote the
 * input's first comment, on which input and where, then each live comment (mentions as names), then the input's page
 * path. Cut to fit MAX_COMMENT_CHARS: the first line at most half of it, the comments cut to the rest, the last line
 * always whole.
 */
export function inputThreadBody(
  thread: Pick<InputThreadView, "input" | "place" | "comments">,
  names: ReadonlyMap<string, string> = new Map(),
  sender: string | null = null,
): string {
  const live = liveComments(thread);
  const first = live[0];
  // Credited to the person who wrote it, and to the sender when that is someone else (#721 E10).
  const head = cut(
    `${sentCommentCredit(first ? authorName(first.author) : "Someone", sender)}, on ${JSON.stringify(thread.input.title)} (${cut(thread.place, PLACE_CHARS)}):`,
    MAX_COMMENT_CHARS / 2,
  );
  const tail = originalTail(thread.input);
  const lines = live.map((c) => `${authorName(c.author)}: ${mentionsAsNames(c.body, names)}`).join("\n");
  const room = MAX_COMMENT_CHARS - head.length - tail.length - 2;
  return [head, cut(lines, Math.max(room, 1)), tail].join("\n");
}

/**
 * Where a thread brought in from `inputId` is anchored on this document: the text of the first link to the input
 * in the current version (a Markdown link outside code), else the document's first non-empty line. Null when the
 * document has no text at all.
 */
export function inputThreadAnchor(
  markdown: string,
  inputId: string,
): { type: "text"; quote: string; prefix: string; suffix: string } | null {
  const plain = markdownToPlainText(markdown);
  const link = new RegExp(String.raw`\[([^\]\n]+)\]\(\s*<?(?:https?://[^\s/()<>]+)?/d/${inputId}(?=[/)?#>\s])`, "g");
  // The first link outside code; its place in the plain text is its link text's occurrence counted from the text
  // before the link (an earlier mention of the same words is not the link).
  const inCode = !link.test(outsideCode(markdown));
  link.lastIndex = 0;
  let text = "";
  let at = -1;
  for (const m of inCode ? [] : markdown.matchAll(link)) {
    text = markdownToPlainText(m[1]).trim();
    if (!text) continue;
    const before = occurrences(markdownToPlainText(markdown.slice(0, m.index)), text);
    at = nthIndex(plain, text, before);
    if (at >= 0) break;
  }
  let quote = text;
  if (at < 0) {
    quote = plain.split("\n").find((l) => l.trim() !== "") ?? "";
    at = plain.indexOf(quote);
  }
  if (!quote || at < 0) return null;
  quote = quote.slice(0, MAX_QUOTE_CHARS);
  return {
    type: "text",
    quote,
    prefix: plain.slice(Math.max(0, at - CONTEXT_CHARS_FOR_ANCHORS), at),
    suffix: plain.slice(at + quote.length, at + quote.length + CONTEXT_CHARS_FOR_ANCHORS),
  };
}

/** How many times `needle` occurs in `text` (not overlapping). */
function occurrences(text: string, needle: string): number {
  let n = 0;
  for (let i = text.indexOf(needle); i >= 0; i = text.indexOf(needle, i + needle.length)) n++;
  return n;
}

/** Where the `n`th (0-based) occurrence of `needle` in `text` starts, else the last one's, or -1 when none. */
function nthIndex(text: string, needle: string, n: number): number {
  let last = -1;
  for (let i = text.indexOf(needle), k = 0; i >= 0; i = text.indexOf(needle, i + needle.length), k++) {
    last = i;
    if (k === n) return i;
  }
  return last;
}

/**
 * Why `viewer` may not send this document's input threads to its agent now, as an error code, or null when it may:
 * the send's own check (assertSendable), and a design target, which takes no thread brought in.
 */
export async function inputThreadsSendRefusal(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
): Promise<string | null> {
  try {
    await assertSendable(db, documentId, viewer);
  } catch (err) {
    return err instanceof Error ? err.message : "document_send_failed";
  }
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { kind: true } });
  return doc?.kind === "document" ? null : "input_thread_target_unsupported";
}

/**
 * Sends this document's own threads (`threadIds`) and threads brought in from its inputs (`inputThreadIds`) to its
 * agent in one run. Every refusal knowable beforehand is checked before anything is written: the send itself
 * (assertSendable), a design target (input_thread_target_unsupported), each input thread (on a readable input of
 * this document, open, with a live comment, not brought in before), the own threads as a send checks them
 * (checkThreadsSendable: none still with a running agent), and the hourly limit (assertSendAllowance, counting
 * nothing). Then one thread per input thread is started on this document by the sender, linked by fromThreadId
 * (unique per document: a concurrent send of the same input thread is comment_thread_already_sent), and all are sent
 * in one sendThreadsToAgent call. When the send throws before a run is recorded (a refusal only the send itself can
 * make, such as a task too large for the agent, or a race), the threads this call made are removed again and the code
 * is thrown. A run recorded but refused or failed at once (dispatch) keeps its threads here, marked sent, with the
 * failure reply: they are normal open threads the person can send again. After a run started, the sender replies SENT_ON_REPLY on each input thread where they may comment
 * (not when the run was over at once: it never reached the agent); its status is left as it is.
 */
export async function sendWithInputThreads(
  db: PrismaClient,
  deps: DocumentAgentDeps,
  input: {
    documentId: string;
    viewer: Viewer;
    threadIds: string[];
    inputThreadIds?: string[];
    rewrite?: boolean;
    /** The sender's note (#721 E1): in the run's task after the threads, redacted (agent-loop.ts). */
    instruction?: string;
  },
): Promise<SendResult> {
  // On hold (#721 hold and rerun, hold.ts): any send is the rewrite, one run carrying what was selected.
  const hold = await documentHold(db, input.documentId);
  if (hold) return claimRewrite(db, deps, input);
  // Parked, stopped or done work is never on hold and starts no run: work_parked says why, not "not on hold" (#721).
  if (input.rewrite) {
    await assertWorkWritable(db, { documentId: input.documentId }, input.viewer);
    throw new Error("document_not_on_hold");
  }
  return sendNow(db, deps, input);
}

/** How long a second rewrite ask waits for the first one's send before it gives up (lock_timeout). */
const REWRITE_LOCK_TIMEOUT_MS = 60_000;

/**
 * The rewrite, claimed: a transaction-scoped advisory lock on the document is held across the hold read and the send,
 * so two asks at the same moment (two people, or MCP beside the web) start one run. The second waits for the first's
 * send to be recorded, then reads the hold again and finds it rewriting (that run, nothing new). The lock's
 * transaction writes nothing: the send itself uses its own connection and transactions, as any send does.
 */
async function claimRewrite(
  db: PrismaClient,
  deps: DocumentAgentDeps,
  input: {
    documentId: string;
    viewer: Viewer;
    threadIds: string[];
    inputThreadIds?: string[];
    instruction?: string;
    rewrite?: boolean;
  },
): Promise<SendResult> {
  const { redo, ...out } = await db.$transaction(
    async (tx): Promise<SendResult & { redo?: true }> => {
      await tx.$executeRaw`SELECT set_config('lock_timeout', ${`${REWRITE_LOCK_TIMEOUT_MS}ms`}, true)`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`wardby-rewrite:${input.documentId}`}))`;
      const hold = await documentHold(db, input.documentId);
      // Cleared while this ask waited (a Review as is, or the rewrite already wrote its version): a plain send.
      if (!hold) return sendNow(db, deps, input);
      const sent = await rewriteHeldDocument(db, deps, input, hold);
      // The owner's explicit Redo of a stage held by its brief's edit (#721 R8-4), with its run going (a retry finds
      // that run and closes what is still open): the later stages built on it close, after the lock is released.
      const redo =
        input.rewrite === true &&
        hold.brief !== null &&
        input.viewer.kind === "principal" &&
        // The same test the page uses to offer it (hold.ts holdFacts): the owner, or someone acting for them.
        (await documentAccess(db, input.documentId, input.viewer)) === "owner" &&
        !(TERMINAL_RUN_STATUSES as readonly string[]).includes(sent.status);
      return redo ? { ...sent, redo: true } : sent;
    },
    { maxWait: REWRITE_LOCK_TIMEOUT_MS, timeout: REWRITE_LOCK_TIMEOUT_MS * 3 },
  );
  if (redo) await replaceLaterStages(db, deps.cipher, input.documentId, input.viewer);
  return out;
}

type SendResult = {
  runId: string;
  status: string;
  broughtIn: { inputThreadId: string; threadId: string; number: number }[];
  /** On hold: the rewrite asked for already runs; this is that run (nothing new was started). */
  alreadyRewriting?: true;
};

/**
 * The rewrite of a document on hold (#721 hold and rerun): its agent is sent one fixed thread naming what changed
 * (rewriteThreadBody: fixed words, titles of inputs the sender reads, version numbers and links), the hold's verdict
 * changes as their late items (their notes go the late-note path: lateNoteBody, redacted by createThread), and
 * whatever the sender selected, in one run through the send path (sendNow: the same checks, permissions and budget as
 * send_threads_to_agent). While that run is going the document reads "With <agent> · rewriting", and a second ask is
 * that run (idempotent). The fixed thread is removed again when the send is refused before a run exists. History
 * records the ask (rewrite_requested). Nothing is logged.
 */
async function rewriteHeldDocument(
  db: PrismaClient,
  deps: DocumentAgentDeps,
  input: { documentId: string; viewer: Viewer; threadIds: string[]; inputThreadIds?: string[]; instruction?: string },
  hold: DocumentHold,
): Promise<SendResult> {
  const { documentId, viewer } = input;
  await assertSendable(db, documentId, viewer);
  if (hold.rewriting) return { runId: hold.rewriting.runId, status: "running", broughtIn: [], alreadyRewriting: true };
  const { content } = await getDocument(db, documentId);
  const document = await db.document.findUniqueOrThrow({ where: { id: documentId }, select: { kind: true } });
  if (document.kind !== "document" || content.format !== "markdown") throw new Error("input_thread_target_unsupported");
  const inputs = await readableInputs(db, documentId, viewer);
  const readable = new Set(inputs.map((d) => d.id));
  const open = new Set((await lateNotes(db, documentId, inputs)).open.map((n) => n.id));
  const lateIds = hold.verdicts.filter((v) => open.has(v.reviewerId)).map((v) => v.reviewerId);
  const body = rewriteThreadBody({
    inputs: hold.inputs
      .filter((i) => readable.has(i.id))
      .map((i) => ({ id: i.id, title: i.title, from: i.from, to: i.to })),
    verdicts: hold.verdicts
      .filter((v) => readable.has(v.inputId))
      .map((v) => ({ reviewer: v.reviewer, inputId: v.inputId, input: v.inputTitle })),
  });
  // The anchor quotes the link to one changed input: one the sender reads when there is one (C-11).
  const causes = [...hold.inputs.map((i) => i.id), ...hold.verdicts.map((v) => v.inputId)];
  const anchor = inputThreadAnchor(content.markdown, causes.find((id) => readable.has(id)) ?? causes[0] ?? "");
  if (!anchor) throw new Error("comment_anchor_invalid");
  const made = await createThread(db, deps.cipher, { documentId, viewer, anchor, body });
  let out: SendResult;
  try {
    out = await sendNow(db, deps, {
      documentId,
      viewer,
      threadIds: [...new Set([...input.threadIds, made.threadId])],
      inputThreadIds: [...new Set([...(input.inputThreadIds ?? []), ...lateIds])],
      ...(input.instruction ? { instruction: input.instruction } : {}),
    });
  } catch (err) {
    await removeUnsent(db, documentId, [made.threadId]);
    throw err;
  }
  await recordRewriteAsked(db, { documentId, viewer });
  return out;
}

/** How many stages after a redone one are followed (a loop that ran long). */
const LATER_STAGES_MAX = 20;

/**
 * Redo of a stage held by its brief's edit (#721 R8-4): every later stage built on it (the stage-after chain from the
 * held document) closes as replaced by it, reviews and all, so nothing reviewed is left standing on the old version.
 * Its router is not started: the redo writes the stage again and the loop carries on from there. A stage the viewer
 * may not close is left as it is (logged by error name only).
 */
async function replaceLaterStages(db: PrismaClient, cipher: Cipher, heldId: string, viewer: Viewer): Promise<void> {
  // The whole chain first: once a stage closes as replaced by the held document, the stage after it reads that
  // replacement (the held document's own set), so the walk is done before anything closes.
  const own = (await db.document.findUnique({ where: { id: heldId }, select: { setId: true } }))?.setId ?? null;
  const seen = new Set<string>(own ? [own] : []);
  const chain: string[] = [];
  let from = heldId;
  for (let i = 0; i < LATER_STAGES_MAX; i++) {
    const next = await stageAfterUnchecked(db, from);
    if (!next || seen.has(next.setId)) break;
    seen.add(next.setId);
    chain.push(next.setId);
    from = next.documentId;
  }
  for (const setId of chain) {
    try {
      await closeStage(db, cipher, { setId, outcome: "replaced", byDocumentId: heldId, redo: true, viewer });
    } catch (err) {
      // The refusal's fixed reason and the set id only: never an error message.
      log.warn(
        { setId, reason: stageCloseRefusalOf(err), errorName: err instanceof Error ? err.name : typeof err },
        "redo could not replace a later stage",
      );
    }
  }
}

/** The send itself (see sendWithInputThreads). */
async function sendNow(
  db: PrismaClient,
  deps: DocumentAgentDeps,
  input: { documentId: string; viewer: Viewer; threadIds: string[]; inputThreadIds?: string[]; instruction?: string },
): Promise<SendResult> {
  const { documentId, viewer } = input;
  const fromIds = [...new Set(input.inputThreadIds ?? [])];
  const own = [...new Set(input.threadIds)];
  if (fromIds.length === 0) {
    return {
      ...(await sendThreadsToAgent(db, deps, {
        documentId,
        viewer,
        threadIds: own,
        ...(input.instruction ? { instruction: input.instruction } : {}),
      })),
      broughtIn: [],
    };
  }
  if (own.length + fromIds.length > MAX_THREADS_PER_SEND) throw new Error("comment_not_found");
  await assertSendable(db, documentId, viewer);
  const { content } = await getDocument(db, documentId);
  const document = await db.document.findUniqueOrThrow({ where: { id: documentId }, select: { kind: true } });
  if (document.kind !== "document" || content.format !== "markdown") throw new Error("input_thread_target_unsupported");

  const inputs = await readableInputs(db, documentId, viewer);
  const readable = new Set(inputs.map((d) => d.id));
  const rows = await db.commentThread.findMany({
    where: { id: { in: fromIds }, ...HAS_LIVE_COMMENT },
    select: { id: true, documentId: true, status: true, broughtInto: { where: { documentId }, select: { id: true } } },
  });
  if (rows.some((r) => !readable.has(r.documentId))) throw new Error("comment_not_found");
  // The other ids are late verdict notes (late-notes.ts: an input reviewer's id), listed beside the comments.
  const threadIds = fromIds.filter((id) => rows.some((r) => r.id === id));
  const notes = await lateNotesToSend(
    db,
    documentId,
    inputs,
    fromIds.filter((id) => !threadIds.includes(id)),
  );
  if (rows.some((r) => r.status !== "open")) throw new Error("comment_thread_closed");
  if (rows.some((r) => r.broughtInto.length > 0)) throw new Error("comment_thread_already_sent");
  if (own.length) await checkThreadsSendable(db, deps, documentId, own);
  await assertSendAllowance(db, deps, documentId);
  const views = new Map(
    (
      await threadViews(
        db,
        inputs,
        threadIds.map((id) => ({ id, documentId: rows.find((r) => r.id === id)!.documentId })),
        viewer,
      )
    ).map((v) => [v.id, v]),
  );
  if (views.size !== threadIds.length) throw new Error("comment_not_found");
  const names = await mentionNames(db, [...views.values()]);
  // The sender's own name, credited beside the comment's author when they differ (#721 E10).
  const sender =
    viewer.kind === "principal"
      ? ((await principalNames(db, [viewer.principalId])).get(viewer.principalId) ?? null)
      : null;

  const broughtIn: { inputThreadId: string; threadId: string; number: number }[] = [];
  let run: { runId: string; status: string };
  try {
    for (const id of fromIds) {
      const view = views.get(id);
      const note = notes.get(id);
      const inputId = view?.input.id ?? note!.input.id;
      const anchor = inputThreadAnchor(content.markdown, inputId);
      if (!anchor) throw new Error("comment_anchor_invalid");
      const made = await createThread(db, deps.cipher, {
        documentId,
        viewer,
        anchor,
        ...(view
          ? { body: inputThreadBody(view, names, sender), fromThreadId: id }
          : { body: lateNoteBody(note!), fromNote: { reviewerId: id, noteAt: note!.noteAt } }),
      });
      broughtIn.push({ inputThreadId: id, threadId: made.threadId, number: made.number });
    }
    run = await sendThreadsToAgent(db, deps, {
      documentId,
      viewer,
      threadIds: [...own, ...broughtIn.map((b) => b.threadId)],
      ...(input.instruction ? { instruction: input.instruction } : {}),
    });
  } catch (err) {
    await removeUnsent(
      db,
      documentId,
      broughtIn.map((b) => b.threadId),
    );
    throw err;
  }

  // A run refused or failed at dispatch is over already: its threads got the failure reply; the input is not told
  // its comment went on to an agent that never saw it.
  if (!isTerminalRunStatus(run.status)) {
    // No reply anywhere for a late note: it is a verdict's note, not a thread.
    for (const b of broughtIn.filter((x) => views.has(x.inputThreadId))) {
      try {
        await reply(db, deps.cipher, { threadId: b.inputThreadId, viewer, body: SENT_ON_REPLY });
      } catch (err) {
        // A sender who may read the input but not comment on it, or a thread resolved or deleted meanwhile: no reply.
        // The run has started, so the send stands either way. Anything else is logged by error name only.
        const code = err instanceof Error ? err.message : "";
        if (!QUIET_REPLY_CODES.has(code)) {
          log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "could not reply on an input thread");
        }
      }
    }
  }
  return { ...run, broughtIn };
}

/** Why a reply on the input thread may be refused in the normal course of things (no log). */
const QUIET_REPLY_CODES = new Set([
  "document_access_denied",
  "document_not_found",
  "comment_thread_closed",
  "comment_not_found",
]);

/**
 * Removes threads this send made that no run took (sentRunId still null) and nobody else wrote on since (still one
 * comment), then tells open pages. Leaves nothing behind for a send that did not start.
 */
async function removeUnsent(db: PrismaClient, documentId: string, threadIds: string[]): Promise<void> {
  if (threadIds.length === 0) return;
  // Each thread's own first comment (this send's); the delete itself requires it to be the only one, so a reply
  // posted meanwhile keeps the thread.
  const rows = await db.commentThread.findMany({
    where: { id: { in: threadIds }, documentId, sentRunId: null },
    select: { id: true, comments: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 1, select: { id: true } } },
  });
  let removed = 0;
  for (const r of rows) {
    const first = r.comments[0]?.id;
    if (!first) continue;
    const out = await db.commentThread.deleteMany({
      where: { id: r.id, sentRunId: null, comments: { none: { id: { not: first } } } },
    });
    removed += out.count;
  }
  if (removed > 0) await notifyThreadChange(db, documentId, "thread");
}

/**
 * Display names for the mention tokens in these threads' comments, keyed as mentionsAsNames reads them: members by
 * principal id; guests only of each thread's own input's share links (a guest id of another document stays unknown).
 */
async function mentionNames(db: PrismaClient, views: InputThreadView[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const bodies = views.flatMap((v) => liveComments(v).map((c) => ({ inputId: v.input.id, body: c.body })));
  const refs = bodies.flatMap((b) => parseMentionRefs(b.body).map((r) => ({ ...r, inputId: b.inputId })));
  const principals = await principalNames(
    db,
    refs.flatMap((r) => (r.kind === "principal" ? [r.id] : [])),
  );
  for (const [id, name] of principals) out.set(`principal:${id}`, name);
  for (const r of refs) {
    if (r.kind !== "guest" || out.has(`guest:${r.id}`)) continue;
    const guest = await db.documentGuest.findFirst({
      where: { id: r.id, shareLink: { documentId: r.inputId } },
      select: { name: true },
    });
    if (guest) out.set(`guest:${r.id}`, `${guest.name} (guest)`);
  }
  return out;
}
