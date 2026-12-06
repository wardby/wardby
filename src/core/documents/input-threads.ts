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
 * Output: the listing returns stored thread text of documents the viewer can read (redacted when it was stored,
 * against the input's agent); the viewer could read the same text on the input itself, so no new exposure. Nothing
 * here logs. Errors are codes.
 */
import type { PrismaClient } from "#prisma";
import { readableOptionSet, readablePlanSet, readableSetInputs, type SetInputView } from "../plans/set-view.js";
import { liveAgentWhere } from "../live-agent.js";
import { requireDocumentAccess, type Viewer } from "./access.js";
import { assertSendable, MAX_THREADS_PER_SEND, sendThreadsToAgent, type DocumentAgentDeps } from "./agent-loop.js";
import { createThread, HAS_LIVE_COMMENT, listThreads, liveComments, reply, type CommentView } from "./comments.js";
import type { ThreadCommentView } from "./comments.js";
import { formatFor } from "./formats/index.js";
import { outsideCode } from "./link-check.js";
import { MAX_COMMENT_CHARS, MAX_QUOTE_CHARS } from "./limits.js";
import { markdownToPlainText } from "./plain-text.js";
import { getDocument } from "./service.js";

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

/** The inputs of `documentId` that `viewer` can read: the Inputs rail's list for its set, else its own links. */
export async function readableInputs(db: PrismaClient, documentId: string, viewer: Viewer): Promise<SetInputView[]> {
  if (viewer.kind === "guest") return [];
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { planSetId: true, setId: true } });
  if (!doc) return [];
  // The rail's members: the set's open documents the viewer reads (web/api.ts barInputs); a lone document is its own.
  const set = doc.planSetId
    ? await readablePlanSet(db, doc.planSetId, viewer)
    : doc.setId
      ? await readableOptionSet(db, doc.setId, viewer)
      : null;
  const members = set ? set.documents.filter((d) => !d.removed).map((d) => d.id) : [documentId];
  return readableSetInputs(db, members.includes(documentId) ? members : [...members, documentId], viewer);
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
): Promise<{ threads: InputThreadView[]; total: number }> {
  await requireDocumentAccess(db, input.documentId, input.viewer, "read");
  const inputs = await readableInputs(db, input.documentId, input.viewer);
  if (inputs.length === 0) return { threads: [], total: 0 };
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
  return { threads, total: Math.max(total, threads.length) };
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

/** Context kept on each side of a brought-in thread's quote: the page's own (web/app/anchors.ts CONTEXT_CHARS). */
const CONTEXT_CHARS_FOR_ANCHORS = 32;

/** At most this many characters of the place in a brought-in thread's first line. */
const PLACE_CHARS = 200;

/** A comment's author as one name ("Agent via Sam" for an agent's reply). */
function authorName(author: CommentView["author"]): string {
  return author.viaName ? `${author.name} via ${author.viaName}` : author.name;
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * The first comment of a thread brought in from an input (the same words on the web and over MCP): who wrote the
 * input's first comment, on which input and where, then each live comment, then the input's page path. Cut to fit
 * MAX_COMMENT_CHARS, the first and last lines kept whole.
 */
export function inputThreadBody(thread: Pick<InputThreadView, "input" | "place" | "comments">): string {
  const live = liveComments(thread);
  const first = live[0];
  const head = `From ${first ? authorName(first.author) : "someone"}'s comment on ${JSON.stringify(thread.input.title)} (${cut(thread.place, PLACE_CHARS)}):`;
  const tail = `Original: /d/${thread.input.id}`;
  const lines = live.map((c) => `${authorName(c.author)}: ${c.body}`).join("\n");
  const room = MAX_COMMENT_CHARS - head.length - tail.length - 2;
  return [cut(head, MAX_COMMENT_CHARS / 2), cut(lines, Math.max(room, 1)), tail].join("\n");
}

/** The reply on the input's thread once it was sent (fixed words, the same on the web and over MCP). */
export function sentInputReply(agentName: string, title: string, number: number): string {
  return `Sent to ${agentName} on ${JSON.stringify(title)} as #${number}.`;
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
  const link = new RegExp(String.raw`\[([^\]\n]+)\]\(\s*<?(?:https?://[^\s/()<>]+)?/d/${inputId}(?=[/)?#>\s])`);
  const m = link.exec(outsideCode(markdown));
  const text = m ? markdownToPlainText(m[1]).trim() : "";
  let at = text ? plain.indexOf(text) : -1;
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
 * agent in one run. Everything is checked before anything is written: the send itself (assertSendable), a design
 * target (input_thread_target_unsupported), each input thread (on a readable input of this document, open, with a
 * live comment, not brought in before) and each own thread (here, open, with a live comment). Then one thread per
 * input thread is started on this document by the sender, linked by fromThreadId, and all are sent in one
 * sendThreadsToAgent call. A send refused after the threads exist keeps them (normal open threads the person can
 * send again) and throws its code. After the send, the sender replies on each input thread (sentInputReply) where
 * they may comment; its status is left as it is.
 */
export async function sendWithInputThreads(
  db: PrismaClient,
  deps: DocumentAgentDeps,
  input: { documentId: string; viewer: Viewer; threadIds: string[]; inputThreadIds?: string[] },
): Promise<{
  runId: string;
  status: string;
  broughtIn: { inputThreadId: string; threadId: string; number: number }[];
}> {
  const { documentId, viewer } = input;
  const fromIds = [...new Set(input.inputThreadIds ?? [])];
  const own = [...new Set(input.threadIds)];
  if (fromIds.length === 0) {
    return { ...(await sendThreadsToAgent(db, deps, { documentId, viewer, threadIds: own })), broughtIn: [] };
  }
  if (own.length + fromIds.length > MAX_THREADS_PER_SEND) throw new Error("comment_not_found");
  await assertSendable(db, documentId, viewer);
  const { document, content } = await getDocument(db, documentId);
  if (document.kind !== "document" || content.format !== "markdown") throw new Error("input_thread_target_unsupported");

  const inputs = await readableInputs(db, documentId, viewer);
  const readable = new Set(inputs.map((d) => d.id));
  const rows = await db.commentThread.findMany({
    where: { id: { in: fromIds }, ...HAS_LIVE_COMMENT },
    select: { id: true, documentId: true, status: true, broughtInto: { where: { documentId }, select: { id: true } } },
  });
  if (rows.length !== fromIds.length || rows.some((r) => !readable.has(r.documentId))) {
    throw new Error("comment_not_found");
  }
  if (rows.some((r) => r.status !== "open")) throw new Error("comment_thread_closed");
  if (rows.some((r) => r.broughtInto.length > 0)) throw new Error("comment_thread_already_sent");
  if (own.length) {
    const mine = await db.commentThread.findMany({
      where: { id: { in: own }, documentId, ...HAS_LIVE_COMMENT },
      select: { status: true },
    });
    if (mine.length !== own.length) throw new Error("comment_not_found");
    if (mine.some((r) => r.status !== "open")) throw new Error("comment_thread_closed");
  }
  const views = new Map(
    (
      await threadViews(
        db,
        inputs,
        fromIds.map((id) => ({ id, documentId: rows.find((r) => r.id === id)!.documentId })),
        viewer,
      )
    ).map((v) => [v.id, v]),
  );
  if (views.size !== fromIds.length) throw new Error("comment_not_found");

  const broughtIn: { inputThreadId: string; threadId: string; number: number }[] = [];
  for (const id of fromIds) {
    const view = views.get(id)!;
    const anchor = inputThreadAnchor(content.markdown, view.input.id);
    if (!anchor) throw new Error("comment_anchor_invalid");
    const made = await createThread(db, deps.cipher, {
      documentId,
      viewer,
      anchor,
      body: inputThreadBody(view),
      fromThreadId: id,
    });
    broughtIn.push({ inputThreadId: id, threadId: made.threadId, number: made.number });
  }

  const run = await sendThreadsToAgent(db, deps, {
    documentId,
    viewer,
    threadIds: [...own, ...broughtIn.map((b) => b.threadId)],
  });

  const agent = document.agentId
    ? await db.agent.findUnique({ where: liveAgentWhere({ id: document.agentId }), select: { name: true } })
    : null;
  for (const b of broughtIn) {
    try {
      await reply(db, deps.cipher, {
        threadId: b.inputThreadId,
        viewer,
        body: sentInputReply(agent?.name ?? "the agent", document.title, b.number),
      });
    } catch {
      // A sender who may read the input but not comment on it, or a thread resolved or deleted meanwhile: no reply.
      // The run has started, so the send stands either way.
    }
  }
  return { ...run, broughtIn };
}
