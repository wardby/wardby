import { Prisma } from "#prisma";
import type { PrismaClient } from "#prisma";
import { redactSecrets } from "../../coding/redact.js";
import { atLeast } from "../grants.js";
import { preferIndexScans, withSerializableRetry } from "../serializable-retry.js";
import type { loadAgentSecretValues } from "../secret-guard.js";
import { cutUntrustedText } from "../untrusted-content.js";
import { documentAccess, refuseAgentViewer, requireDocumentAccess } from "./access.js";
import type { Viewer } from "./access.js";
import { DOCUMENT_WRITE_ATTEMPTS, MAX_COMMENT_CHARS } from "./limits.js";
import { parseGuestMentions, parseMentionRefs } from "./mentions.js";
import { displayNameFor } from "./names.js";
import { profileNames } from "./profiles.js";
import { MANIFEST_PATH } from "./boards/format.js";
import { loadVersionFiles } from "./files.js";
import { formatFor, type Anchor } from "./formats/index.js";
import { documentSecretValues, redactForDocumentAgent } from "./redact.js";
import { redactExactSecretValues } from "../secret-spans.js";
import { logger } from "../logger.js";
import { liveAgentWhere } from "../live-agent.js";
import { notifyThreadChange } from "./dependents.js";
import { sendStatusText } from "./input-thread-words.js";

type Cipher = Parameters<typeof loadAgentSecretValues>[1];
const log = logger.child({ module: "documents-comments" });
export type CommentDb = PrismaClient;

export type ThreadFilter = "open" | "resolved" | "sent" | "mine" | "all";

export interface CommentView {
  id: string;
  author: { kind: "member" | "guest" | "agent"; name: string; viaName?: string };
  body: string;
  createdAt: Date;
  editedAt: Date | null;
  mine: boolean;
  deleted?: false;
}

/**
 * A deleted comment with a live comment after it, kept in its place so the replies keep their
 * context. Only its id and when it was written: never its body, author or edit time.
 */
export interface DeletedCommentView {
  id: string;
  deleted: true;
  createdAt: Date;
}

export type ThreadCommentView = CommentView | DeletedCommentView;

/**
 * A thread with at least one comment not deleted. A thread whose comments are all deleted is left
 * out of every read and refused like an unknown thread (its rows stay; its number is not reused).
 */
export const HAS_LIVE_COMMENT = {
  comments: { some: { deletedAt: null } },
} as const satisfies Prisma.CommentThreadWhereInput;

/**
 * A comment's author for plain-text renderings (MCP tool output, the agent's task): name, "via"
 * name, then the kind and any extra in parentheses. A guest's name already ends in "(guest)", so
 * the kind is not repeated for guests.
 */
export function authorLabel(author: CommentView["author"], extra?: string): string {
  const who = `${author.name}${author.viaName ? ` via ${author.viaName}` : ""}`;
  const parts = [...(author.kind === "guest" ? [] : [author.kind]), ...(extra ? [extra] : [])];
  return parts.length ? `${who} (${parts.join(", ")})` : who;
}

export interface ThreadView {
  id: string;
  number: number;
  status: string;
  anchor: Anchor;
  sentAt: Date | null;
  /** Whether the viewer wrote the thread's first comment, deleted or not (the starter's rights). */
  startedByMe: boolean;
  /** Live comments, and a placeholder for each deleted one that has a live comment after it. */
  comments: ThreadCommentView[];
  /**
   * A resolved thread's who and where (#721 R16 4.4): `by` the person who resolved it (null when its agent resolved it
   * while answering), `usedIn` the version its agent wrote from it (null when none). Absent while it is open.
   */
  resolution?: { by: string | null; usedIn: number | null };
  /**
   * Where this thread was sent on from (input-threads.ts): the threads brought in from it on documents built on this
   * one, each only when the viewer can read that document (never for a guest). Absent when none is shown.
   */
  broughtInto?: BroughtIntoView[];
}

/** A thread brought in from this one on another document, as a reader of that document sees it. */
export interface BroughtIntoView {
  documentId: string;
  title: string;
  number: number;
  /** That document's agent's name (members only), or null. */
  agentName: string | null;
  /**
   * The send's run while it runs or once it ended without succeeding, in fixed words from its status
   * (input-thread-words.ts sendStatusText, #721): "<agent> is still working on this." or "Sending to <agent> failed:
   * <reason>.". Absent once it succeeded.
   */
  sendText?: string;
}

const FORMER_MEMBER = "Former member";

function checkBody(body: string): void {
  if (body.length > MAX_COMMENT_CHARS) throw new Error("comment_too_long");
}

/** Display names for principals; ids that no longer exist are absent from the map. */
export async function principalNames(db: CommentDb, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, string>();
  if (unique.length === 0) return out;
  const [principals, profile, hosts] = await Promise.all([
    db.principal.findMany({ where: { id: { in: unique } }, select: { id: true, subject: true } }),
    profileNames(db, unique),
    db.hostIdentity.findMany({
      where: { principalId: { in: unique }, provider: "github" },
      select: { principalId: true, login: true },
    }),
  ]);
  const login = new Map(hosts.map((h) => [h.principalId, h.login]));
  for (const p of principals) {
    out.set(p.id, displayNameFor({ profileName: profile.get(p.id), githubLogin: login.get(p.id), subject: p.subject }));
  }
  return out;
}

/** Mentions per comment checked for access; any beyond are stored but not checked or reported. */
export const MAX_MENTIONS_CHECKED = 20;

/**
 * Deduped mentioned member ids that cannot see the document, among the first
 * MAX_MENTIONS_CHECKED mentions of either kind (a long body could otherwise
 * cost hundreds of access queries per comment). Guest mentions count toward
 * the cap but need no check: a guest already holds the link. The body is not
 * changed.
 */
async function mentionsWithoutAccess(db: CommentDb, documentId: string, body: string): Promise<string[]> {
  const missing: string[] = [];
  for (const ref of parseMentionRefs(body).slice(0, MAX_MENTIONS_CHECKED)) {
    if (ref.kind !== "principal") continue;
    const id = ref.id;
    const access = await documentAccess(db, documentId, { kind: "principal", principalId: id });
    if (access === "none") missing.push(id);
  }
  return missing;
}

/** Whether `viewer` wrote this comment as itself (an agent's comment is never a person's). */
function wroteAsSelf(
  c: { authorId: string | null; guestId: string | null; runId: string | null },
  viewer: Viewer,
): boolean {
  if (viewer.kind === "agent") return false;
  return (
    c.runId === null && (viewer.kind === "principal" ? c.authorId === viewer.principalId : c.guestId === viewer.guestId)
  );
}

function authorFields(viewer: Viewer): { authorId: string | null; guestId: string | null; runId?: string } {
  if (viewer.kind === "principal") return { authorId: viewer.principalId, guestId: null };
  if (viewer.kind === "agent") return { authorId: null, guestId: null, runId: viewer.runId };
  return { authorId: null, guestId: viewer.guestId };
}

export async function createThread(
  db: CommentDb,
  cipher: Cipher,
  input: {
    documentId: string;
    viewer: Viewer;
    anchor: unknown;
    body: string;
    /** The input document's thread this one brings in (input-threads.ts); absent for a new comment. */
    fromThreadId?: string;
    /** The input reviewer whose late verdict note this thread brings in, and that note's time (late-notes.ts). */
    fromNote?: { reviewerId: string; noteAt: Date };
  },
): Promise<{ threadId: string; number: number; mentionsWithoutAccess: string[] }> {
  const doc = await requireDocumentAccess(db, input.documentId, input.viewer, "comment");
  // Agents reply to threads, they never open them. Checked after access, so an agent without access sees not found.
  if (input.viewer.kind === "agent") throw new Error("document_access_denied");
  const fmt = formatFor(doc.kind);
  const parsed = fmt.parseAnchor(input.anchor);
  checkBody(input.body);
  if (!doc.currentVersionId) throw new Error("document_not_found");
  if (fmt.kind === "design") {
    // A pin goes on a board of the current version: one the manifest does not list is refused. The
    // manifest alone says which boards there are.
    const manifest = await loadVersionFiles(db, doc.currentVersionId, [MANIFEST_PATH]);
    if (!Object.hasOwn(manifest, MANIFEST_PATH) || !fmt.anchorFits({ format: "boards-v1", files: manifest }, parsed)) {
      throw new Error("comment_anchor_invalid");
    }
  }
  // The anchor's text (quote, context, element words and path) is caller-written and stored: redacted like the body.
  const secrets = await documentSecretValues(db, cipher, doc.agentId);
  const anchor = fmt.redactAnchor(parsed, secrets);
  const body = redactExactSecretValues(input.body, secrets);
  let created: { threadId: string; number: number };
  try {
    created = await withSerializableRetry(
      () =>
        db.$transaction(
          async (tx) => {
            await preferIndexScans(tx);
            const last = await tx.commentThread.aggregate({ where: { documentId: doc.id }, _max: { number: true } });
            const number = (last._max.number ?? 0) + 1;
            const thread = await tx.commentThread.create({
              data: {
                documentId: doc.id,
                number,
                versionId: doc.currentVersionId!,
                anchor,
                ...(input.fromThreadId ? { fromThreadId: input.fromThreadId } : {}),
                ...(input.fromNote
                  ? { fromReviewerId: input.fromNote.reviewerId, fromNoteAt: input.fromNote.noteAt }
                  : {}),
              },
            });
            await tx.comment.create({ data: { threadId: thread.id, body, ...authorFields(input.viewer) } });
            return { threadId: thread.id, number };
          },
          { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
        ),
      { attempts: DOCUMENT_WRITE_ATTEMPTS },
    );
  } catch (err) {
    // A thread brought in from an input exists once per document (unique documentId, fromThreadId): when another
    // send brought it in first, this one fails on that key (P2002) or, under serializable isolation, as a conflict
    // that outlasted its retries. Either way the first one's thread is there now.
    // A late note is brought in once per document at its time (unique documentId, fromReviewerId, fromNoteAt): the
    // same race, the same answer.
    if (input.fromNote) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new Error("comment_thread_already_sent", { cause: err });
      }
      const first = await db.commentThread.findFirst({
        where: { documentId: doc.id, fromReviewerId: input.fromNote.reviewerId, fromNoteAt: input.fromNote.noteAt },
        select: { id: true },
      });
      if (first) throw new Error("comment_thread_already_sent", { cause: err });
    }
    if (input.fromThreadId) {
      // P2002 can only be that key here (the per-document number is assigned under serializable isolation): even
      // when the first one's thread was removed again since, this send lost the race.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new Error("comment_thread_already_sent", { cause: err });
      }
      const first = await db.commentThread.findFirst({
        where: { documentId: doc.id, fromThreadId: input.fromThreadId },
        select: { id: true },
      });
      if (first) throw new Error("comment_thread_already_sent", { cause: err });
    }
    throw err;
  }
  await notifyThreadChange(db, doc.id, "thread");
  return { ...created, mentionsWithoutAccess: await mentionsWithoutAccess(db, doc.id, input.body) };
}

export async function reply(
  db: CommentDb,
  cipher: Cipher,
  input: { threadId: string; viewer: Viewer; body: string },
): Promise<{ commentId: string; mentionsWithoutAccess: string[] }> {
  const thread = await db.commentThread.findFirst({ where: { id: input.threadId, ...HAS_LIVE_COMMENT } });
  if (!thread) throw new Error("comment_not_found");
  const doc = await requireDocumentAccess(db, thread.documentId, input.viewer, "comment");
  checkBody(input.body);
  // Open and outdated threads take replies (an outdated one lost its anchor, not its discussion).
  if (thread.status !== "open" && thread.status !== "outdated") throw new Error("comment_thread_closed");
  let body = await redactForDocumentAgent(db, cipher, doc.agentId, input.body);
  // An agent viewer's own secret values stay out too, whichever agent the document is linked to.
  if (input.viewer.kind === "agent" && input.viewer.agentId !== doc.agentId) {
    body = await redactForDocumentAgent(db, cipher, input.viewer.agentId, body);
  }
  const c = await db.comment.create({ data: { threadId: thread.id, body, ...authorFields(input.viewer) } });
  await notifyThreadChange(db, doc.id, "comment");
  return { commentId: c.id, mentionsWithoutAccess: await mentionsWithoutAccess(db, doc.id, input.body) };
}

/** When the document's newest comment (thread or reply, any author) was written; the epoch when it has none. */
export async function newestCommentAt(db: CommentDb, documentId: string): Promise<Date> {
  const last = await db.comment.aggregate({ where: { thread: { documentId } }, _max: { createdAt: true } });
  return last._max.createdAt ?? new Date(0);
}

/**
 * Whether someone other than `viewer` commented on the document (a new thread or a reply) after `since`.
 * An agent's reply counts as someone else's, whoever sent the thread.
 */
export async function commentByOthersSince(
  db: CommentDb,
  documentId: string,
  viewer: Viewer,
  since: Date,
): Promise<boolean> {
  refuseAgentViewer(viewer);
  const others: Prisma.CommentWhereInput =
    viewer.kind === "principal"
      ? { OR: [{ authorId: null }, { authorId: { not: viewer.principalId } }, { runId: { not: null } }] }
      : { OR: [{ guestId: null }, { guestId: { not: viewer.guestId } }] };
  const found = await db.comment.findFirst({
    where: { thread: { documentId }, deletedAt: null, createdAt: { gt: since }, ...others },
    select: { id: true },
  });
  return found !== null;
}

export async function setThreadStatus(
  db: CommentDb,
  input: { threadId: string; viewer: Viewer; status: "open" | "resolved" },
): Promise<void> {
  // The starter is whoever wrote the first comment, deleted or not; a thread with no live comment is not found.
  const thread = await db.commentThread.findFirst({
    where: { id: input.threadId, ...HAS_LIVE_COMMENT },
    include: {
      comments: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        take: 1,
        select: { authorId: true, guestId: true, runId: true },
      },
    },
  });
  if (!thread) throw new Error("comment_not_found");
  await requireDocumentAccess(db, thread.documentId, input.viewer, "read");
  const first = thread.comments[0];
  const isAuthor = !!first && wroteAsSelf(first, input.viewer);
  if (!isAuthor) {
    const access = await documentAccess(db, thread.documentId, input.viewer);
    if (!atLeast("document", access, "write")) throw new Error("document_access_denied");
  }
  await db.commentThread.update({
    where: { id: thread.id },
    data: {
      status: input.status,
      resolvedById: input.status === "resolved" && input.viewer.kind === "principal" ? input.viewer.principalId : null,
    },
  });
  await notifyThreadChange(db, thread.documentId, "thread");
}

async function ownComment(db: CommentDb, commentId: string, viewer: Viewer) {
  const c = await db.comment.findUnique({ where: { id: commentId }, include: { thread: true } });
  if (!c || c.deletedAt) throw new Error("comment_not_found");
  const doc = await requireDocumentAccess(db, c.thread.documentId, viewer, "comment");
  // An agent never edits or deletes a comment (its own included).
  if (viewer.kind === "agent") throw new Error("comment_edit_forbidden");
  if (!wroteAsSelf(c, viewer)) throw new Error("comment_edit_forbidden");
  return { c, doc };
}

export async function editComment(
  db: CommentDb,
  cipher: Cipher,
  input: { commentId: string; viewer: Viewer; body: string },
): Promise<void> {
  checkBody(input.body);
  const { c, doc } = await ownComment(db, input.commentId, input.viewer);
  const body = await redactForDocumentAgent(db, cipher, doc.agentId, input.body);
  await db.comment.update({ where: { id: c.id }, data: { body, editedAt: new Date() } });
  await notifyThreadChange(db, doc.id, "comment");
}

export async function deleteComment(db: CommentDb, input: { commentId: string; viewer: Viewer }): Promise<void> {
  const { c, doc } = await ownComment(db, input.commentId, input.viewer);
  await db.comment.update({ where: { id: c.id }, data: { deletedAt: new Date() } });
  await notifyThreadChange(db, doc.id, "comment");
}

export async function listThreads(
  db: CommentDb,
  input: { documentId: string; viewer: Viewer; filter: ThreadFilter },
): Promise<ThreadView[]> {
  const viewer = input.viewer;
  const doc = await requireDocumentAccess(db, input.documentId, viewer, "read");
  // Comments without their bodies: a body is read below only for comments not deleted, so a deleted
  // comment's text is never loaded, let alone returned.
  const threads = await db.commentThread.findMany({
    where: {
      documentId: input.documentId,
      ...HAS_LIVE_COMMENT,
      ...(input.filter === "open" || input.filter === "resolved" ? { status: input.filter } : {}),
      ...(input.filter === "sent" ? { sentAt: { not: null } } : {}),
    },
    orderBy: { number: "asc" },
    select: {
      id: true,
      number: true,
      status: true,
      anchor: true,
      sentAt: true,
      sentRunId: true,
      resolvedById: true,
      broughtInto: { select: { documentId: true, number: true, sentRunId: true } },
      comments: {
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: {
          id: true,
          createdAt: true,
          editedAt: true,
          deletedAt: true,
          authorId: true,
          guestId: true,
          runId: true,
          viaId: true,
        },
      },
    },
  });
  const liveIds = threads.flatMap((t) => t.comments.flatMap((c) => (c.deletedAt === null ? [c.id] : [])));
  const bodies = liveIds.length
    ? await db.comment.findMany({ where: { id: { in: liveIds }, deletedAt: null }, select: { id: true, body: true } })
    : [];
  // A comment deleted between the two reads has no body here and counts as deleted.
  const bodyOf = new Map(bodies.map((b) => [b.id, b.body]));
  const guestIds = new Set<string>();
  const principalIds: string[] = [];
  // An agent's comment with no sender on record (its automatic path) is credited to the person who started its run
  // (#721 E4): never "via Former member" for someone unknown.
  const unsent = [
    ...new Set(
      threads.flatMap((t) => t.comments.flatMap((c) => (bodyOf.has(c.id) && c.runId && !c.viaId ? [c.runId] : []))),
    ),
  ];
  const startedBy = new Map(
    unsent.length
      ? (await db.run.findMany({ where: { id: { in: unsent } }, select: { id: true, triggeredById: true } })).flatMap(
          (r) => (r.triggeredById ? [[r.id, r.triggeredById] as const] : []),
        )
      : [],
  );
  const viaOf = (c: { runId: string | null; viaId: string | null }) =>
    c.viaId ?? (c.runId ? (startedBy.get(c.runId) ?? null) : null);
  for (const t of threads) {
    for (const c of t.comments) {
      if (!bodyOf.has(c.id)) continue;
      if (c.guestId) guestIds.add(c.guestId);
      if (c.runId) {
        const via = viaOf(c);
        if (via) principalIds.push(via);
      } else if (c.authorId) principalIds.push(c.authorId);
    }
  }
  // Who resolved each resolved thread, and the version its agent wrote from it (#721 R16 4.4): names and numbers only.
  for (const t of threads) if (t.status === "resolved" && t.resolvedById) principalIds.push(t.resolvedById);
  const sentOn = await broughtIntoViews(
    db,
    threads.flatMap((t) => t.broughtInto),
    viewer,
  );
  // The run that used it, and the document that run wrote: the send's (this document), else the run of its newest
  // agent reply (an agent resolving it with its own tool), else the newest send of it into another document this
  // viewer can read (#721 R16 4.4: an input thread is used where it was brought, so its version is that document's).
  const usedRunOf = (t: (typeof threads)[number]): { runId: string; documentId: string } | null => {
    const own = t.sentRunId ?? [...t.comments].reverse().find((c) => c.runId !== null)?.runId ?? null;
    if (own) return { runId: own, documentId: input.documentId };
    const sent = [...t.broughtInto].reverse().find((b) => b.sentRunId !== null && sentOn.has(b.documentId));
    return sent?.sentRunId ? { runId: sent.sentRunId, documentId: sent.documentId } : null;
  };
  const used = threads.flatMap((t) => {
    const u = t.status === "resolved" ? usedRunOf(t) : null;
    return u ? [u] : [];
  });
  const usedIn = new Map<string, number>();
  const usedKey = (u: { runId: string; documentId: string }) => `${u.documentId}:${u.runId}`;
  if (used.length)
    for (const v of await db.documentVersion.findMany({
      where: { OR: used.map((u) => ({ documentId: u.documentId, runId: u.runId })) },
      select: { documentId: true, runId: true, number: true },
    }))
      if (v.runId) {
        const k = usedKey({ runId: v.runId, documentId: v.documentId });
        if (v.number > (usedIn.get(k) ?? 0)) usedIn.set(k, v.number);
      }
  const [names, guests] = await Promise.all([
    principalNames(db, principalIds),
    guestIds.size
      ? db.documentGuest.findMany({ where: { id: { in: [...guestIds] } }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);
  const guestName = new Map(guests.map((g) => [g.id, g.name]));
  const isMine = (c: { authorId: string | null; guestId: string | null; runId: string | null }) =>
    viewer.kind === "agent" ? c.runId === viewer.runId : wroteAsSelf(c, viewer);

  // Each send's run status (status only, never its error text): shown where the thread was sent from (#721).
  const sendRunIds = [
    ...new Set(threads.flatMap((t) => t.broughtInto.flatMap((b) => (b.sentRunId ? [b.sentRunId] : [])))),
  ];
  const sendStatus = new Map(
    sendRunIds.length && sentOn.size
      ? (await db.run.findMany({ where: { id: { in: sendRunIds } }, select: { id: true, status: true } })).map(
          (r) => [r.id, r.status as string] as const,
        )
      : [],
  );
  const fmt = formatFor(doc.kind);
  const views: ThreadView[] = threads.flatMap((t) => {
    // Deleted comments after the last live one are left out; a thread with none live is left out whole.
    let lastLive = t.comments.length - 1;
    while (lastLive >= 0 && !bodyOf.has(t.comments[lastLive].id)) lastLive--;
    if (lastLive < 0) return [];
    let anchor: Anchor;
    try {
      anchor = fmt.parseAnchor(t.anchor);
    } catch {
      // Stored anchors were parsed on write; one that no longer parses is left out, never shown raw.
      log.warn({ threadId: t.id, code: "comment_anchor_invalid" }, "skipped a comment thread with an invalid anchor");
      return [];
    }
    return [
      {
        id: t.id,
        number: t.number,
        status: t.status,
        anchor,
        sentAt: t.sentAt,
        ...(t.status === "resolved"
          ? {
              resolution: {
                by: t.resolvedById ? (names.get(t.resolvedById) ?? FORMER_MEMBER) : null,
                usedIn: ((u) => (u ? (usedIn.get(usedKey(u)) ?? null) : null))(usedRunOf(t)),
              },
            }
          : {}),
        ...broughtIntoOf(t.broughtInto, sentOn, sendStatus),
        startedByMe: wroteAsSelf(t.comments[0], viewer),
        comments: t.comments.slice(0, lastLive + 1).map((c): ThreadCommentView => {
          const body = bodyOf.get(c.id);
          if (body === undefined) return { id: c.id, deleted: true, createdAt: c.createdAt };
          let author: CommentView["author"];
          if (c.runId) {
            author = { kind: "agent", name: "Agent" };
            // The sender, else the run's starter; a person no longer known is left out, never "Former member".
            const via = viaOf(c);
            const viaName = via ? names.get(via) : undefined;
            if (viaName) author.viaName = viaName;
          } else if (c.guestId) {
            author = { kind: "guest", name: `${guestName.get(c.guestId) ?? "Guest"} (guest)` };
          } else {
            author = { kind: "member", name: (c.authorId && names.get(c.authorId)) || FORMER_MEMBER };
          }
          return { id: c.id, author, body, createdAt: c.createdAt, editedAt: c.editedAt, mine: isMine(c) };
        }),
      },
    ];
  });
  // "Mine": threads I started (even if I deleted that comment since) or have a live comment on.
  return input.filter === "mine"
    ? views.filter((t) => t.startedByMe || t.comments.some((c) => !c.deleted && c.mine))
    : views;
}

/**
 * The documents threads were brought into that `viewer` may see named: documents it can read, never for a guest;
 * their titles and, for a member, their agents' names. Keyed by document id.
 */
async function broughtIntoViews(
  db: CommentDb,
  links: { documentId: string }[],
  viewer: Viewer,
): Promise<Map<string, { title: string; agentName: string | null }>> {
  const out = new Map<string, { title: string; agentName: string | null }>();
  if (viewer.kind === "guest" || links.length === 0) return out;
  const ids = [...new Set(links.map((l) => l.documentId))];
  const docs = await db.document.findMany({
    where: { id: { in: ids } },
    select: { id: true, title: true, agentId: true },
  });
  const agentIds = viewer.kind === "principal" ? docs.flatMap((d) => (d.agentId ? [d.agentId] : [])) : [];
  const agents = agentIds.length
    ? await db.agent.findMany({ where: liveAgentWhere({ id: { in: agentIds } }), select: { id: true, name: true } })
    : [];
  const agentName = new Map(agents.map((a) => [a.id, a.name]));
  for (const d of docs) {
    if ((await documentAccess(db, d.id, viewer)) === "none") continue;
    out.set(d.id, { title: d.title, agentName: (d.agentId && agentName.get(d.agentId)) || null });
  }
  return out;
}

function broughtIntoOf(
  links: { documentId: string; number: number; sentRunId: string | null }[],
  shown: Map<string, { title: string; agentName: string | null }>,
  sendStatus: ReadonlyMap<string, string> = new Map(),
): { broughtInto?: BroughtIntoView[] } {
  const views = links.flatMap((l) => {
    const d = shown.get(l.documentId);
    if (!d) return [];
    const sendText = sendStatusText(d.agentName, l.sentRunId ? (sendStatus.get(l.sentRunId) ?? null) : null);
    return [
      {
        documentId: l.documentId,
        title: d.title,
        number: l.number,
        agentName: d.agentName,
        ...(sendText ? { sendText } : {}),
      },
    ];
  });
  return views.length ? { broughtInto: views } : {};
}

/** The live comments of a thread view (placeholders for deleted ones left out). */
export function liveComments(t: Pick<ThreadView, "comments">): CommentView[] {
  return t.comments.filter((c): c is CommentView => !c.deleted);
}

export async function mentionCandidates(
  db: CommentDb,
  documentId: string,
): Promise<{ principalId: string; name: string }[]> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { ownerId: true, planSet: { select: { accessAgent: { select: { id: true, ownerId: true } } } } },
  });
  if (!doc) throw new Error("document_not_found");
  const grants = await db.resourceGrant.findMany({
    where: { resourceType: "document", resourceId: documentId },
    select: { granteeKind: true, granteePrincipalId: true },
  });
  const ids = new Set<string>([doc.ownerId]);
  for (const g of grants) if (g.granteeKind === "principal" && g.granteePrincipalId) ids.add(g.granteePrincipalId);
  let everyone = grants.some((g) => g.granteeKind === "everyone");
  // A plan document: the triggered agent's owner and grantees can comment too (spec §6, R24), so offer them.
  const agent = doc.planSet?.accessAgent;
  if (agent) {
    if (agent.ownerId) ids.add(agent.ownerId);
    const agentGrants = await db.resourceGrant.findMany({
      where: { resourceType: "agent", resourceId: agent.id },
      select: { granteeKind: true, granteePrincipalId: true },
    });
    for (const g of agentGrants)
      if (g.granteeKind === "principal" && g.granteePrincipalId) ids.add(g.granteePrincipalId);
    everyone ||= agentGrants.some((g) => g.granteeKind === "everyone");
  }
  if (everyone) {
    for (const p of await db.principalProfile.findMany({ select: { principalId: true } })) ids.add(p.principalId);
  }
  const names = await principalNames(db, [...ids]);
  return [...ids].filter((id) => names.has(id)).map((principalId) => ({ principalId, name: names.get(principalId)! }));
}

/**
 * Guests a member may @mention on this document: guests of its share links
 * who have a (not deleted) comment on it. Never members; no access check of
 * its own (the caller requires comment access and a member viewer).
 */
export async function guestMentionCandidates(
  db: CommentDb,
  documentId: string,
): Promise<{ guestId: string; name: string }[]> {
  const guests = await db.documentGuest.findMany({
    where: { shareLink: { documentId }, comments: { some: { deletedAt: null, thread: { documentId } } } },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });
  return guests.map((g) => ({ guestId: g.id, name: g.name }));
}

/**
 * Names for the `@[guest:id]` mentions in these bodies, only for guests of
 * this document's own share links: a guest id from another document stays
 * unresolved (the page shows "@unknown"). Guest names are already shown to
 * every reader as comment authors.
 */
export async function mentionedGuestNames(
  db: CommentDb,
  documentId: string,
  bodies: readonly string[],
): Promise<{ guestId: string; name: string }[]> {
  const ids = [...new Set(bodies.flatMap(parseGuestMentions))];
  if (ids.length === 0) return [];
  const guests = await db.documentGuest.findMany({
    where: { id: { in: ids }, shareLink: { documentId } },
    select: { id: true, name: true },
  });
  return guests.map((g) => ({ guestId: g.id, name: g.name }));
}

/**
 * A reply by an agent run on a thread it was sent, shown as "Agent · via
 * <sender>". The body is the agent's own text: it is redacted here by exact
 * value against `secretValues` (the agent's secrets) and token shape, then
 * cut to MAX_COMMENT_CHARS. No access check: only the agent loop calls this,
 * for threads whose sentRunId is this run. A thread whose comments were all
 * deleted gets no reply (commentId null).
 */
export async function postAgentReply(
  db: CommentDb,
  input: { threadId: string; runId: string; viaId: string | null; body: string; secretValues: readonly string[] },
): Promise<{ commentId: string | null }> {
  // A thread whose comments were all deleted is gone for everyone: the agent's reply is not posted.
  const live = await db.commentThread.findFirst({
    where: { id: input.threadId, ...HAS_LIVE_COMMENT },
    select: { id: true },
  });
  if (!live) return { commentId: null };
  const body = cutUntrustedText(redactSecrets(input.body, input.secretValues), MAX_COMMENT_CHARS).text;
  const c = await db.comment.create({
    data: { threadId: input.threadId, runId: input.runId, viaId: input.viaId, body },
    select: { id: true, thread: { select: { documentId: true } } },
  });
  await notifyThreadChange(db, c.thread.documentId, "comment");
  return { commentId: c.id };
}
