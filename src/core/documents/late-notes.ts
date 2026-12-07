/**
 * Late verdict notes (#721 change 2). A reviewer may add a note to a verdict after the verdict's router started, so
 * the document the router had written from that input (say, a Critique from the Directions) never saw it. Such a
 * note is listed on that document, beside its input comments (input-threads.ts), where its owner or a writer can send
 * it on to its agent; every reader of the document sees a one-line notice naming the reviewer.
 *
 * A **late note** of input X for document D: a reviewer of X whose verdict on X's current version has a note set
 * (`DocumentReviewer.noteAt`) after D was started: the start of the run that wrote D's first version, else D's
 * creation. Only inputs the viewer can read (the caller passes input-threads.ts readableInputs). A note is no longer
 * listed once a thread on D carries it (`CommentThread.fromReviewerId`, with `fromNoteAt` at least its noteAt): a
 * newer edit of the note is listed again.
 *
 * A **late verdict change** (#721 recovery 2) is the same kind of late item: a reviewer of X whose verdict on X's
 * current version was given after D was started (`verdictAt`), having given the other verdict on that version before
 * D was started (a review event by them). It is listed, sent on and noticed exactly as a late note, with or without a
 * note; its time (what a send records as `fromNoteAt`) is the later of the change and a late note.
 *
 * Output: names, verdicts and the stored note of inputs the viewer can read. The note was redacted against the
 * input's agent when stored, and the same viewer reads it on the input's Review tab, so listing it here adds no
 * exposure. Nothing here logs.
 */
import { setInputIds } from "./set-inputs.js";
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { principalNames } from "./comments.js";
import { routedEver, stageAfter } from "./next-stage.js";
import { dependentsOf } from "./dependents.js";
import { liveAgentWhere } from "../live-agent.js";
import type { SetInputView } from "../plans/set-view.js";
import type { WrittenFrom } from "../work/state.js";

/** One late note (or late verdict change), as the viewer may see it. `id` is the input's reviewer id: what a send takes. */
export interface LateNoteView {
  id: string;
  input: { id: string; title: string; kind: "document" | "design" };
  reviewer: string;
  verdict: "approved" | "changes_requested";
  /** The verdict's note; null for a verdict change with no note. */
  note: string | null;
  /** When it became late: the late note's time, or the verdict change's when later. */
  noteAt: Date;
  /** The verdict it was changed to after the document was started (#721 recovery 2); null for a late note only. */
  changedTo: "approved" | "changes_requested" | null;
}

/**
 * A reviewer whose late note the document's readers are told of: until it is sent in (`sentAs` null), and after,
 * until a version of the document written after the send exists (`sentAs`: the thread's number here).
 */
export interface LateNoteNotice {
  id: string;
  inputDocumentId: string;
  reviewer: string;
  sentAs: number | null;
  /** A late verdict change: the verdict it was changed to (#721 recovery 2); null for a late note. */
  changedTo: "approved" | "changes_requested" | null;
}

/** When `documentId` was started: its first version's run's start, else its creation. */
export async function writeStartOf(db: PrismaClient, documentId: string): Promise<Date | null> {
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { createdAt: true } });
  if (!doc) return null;
  const first = await db.documentVersion.findFirst({
    where: { documentId },
    orderBy: { number: "asc" },
    select: { runId: true },
  });
  const run = first?.runId
    ? await db.run.findUnique({ where: { id: first.runId }, select: { startedAt: true } })
    : null;
  return run?.startedAt ?? doc.createdAt;
}

/**
 * The late notes of these inputs for `documentId`: those not yet sent in (newest first), and the notices its readers
 * see (one per reviewer: a note not sent in, or sent in with no version of the document written since).
 */
export async function lateNotes(
  db: PrismaClient,
  documentId: string,
  inputs: SetInputView[],
): Promise<{ open: LateNoteView[]; notices: LateNoteNotice[] }> {
  if (inputs.length === 0) return { open: [], notices: [] };
  const start = await writeStartOf(db, documentId);
  if (!start) return { open: [], notices: [] };
  const current = new Map(
    (
      await db.document.findMany({
        where: { id: { in: inputs.map((d) => d.id) } },
        select: { id: true, currentVersion: { select: { number: true } } },
      })
    ).map((d) => [d.id, d.currentVersion?.number ?? null]),
  );
  const candidates = (
    await db.documentReviewer.findMany({
      where: {
        documentId: { in: inputs.map((d) => d.id) },
        verdict: { in: ["approved", "changes_requested"] },
        OR: [{ note: { not: null }, noteAt: { gt: start } }, { verdictAt: { gt: start } }],
      },
      orderBy: [{ noteAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        documentId: true,
        principalId: true,
        guestId: true,
        verdict: true,
        versionNumber: true,
        note: true,
        noteAt: true,
        verdictAt: true,
      },
    })
  ).filter((r) => r.versionNumber !== null && r.versionNumber === current.get(r.documentId));
  // A verdict given after the start is a change when the same reviewer gave the other verdict on that version before.
  const before = candidates.some((r) => r.verdictAt && r.verdictAt > start)
    ? await db.documentReviewEvent.findMany({
        where: {
          documentId: { in: [...new Set(candidates.map((r) => r.documentId))] },
          kind: { in: ["approved", "changes_requested"] },
          createdAt: { lte: start },
        },
        select: { documentId: true, kind: true, versionNumber: true, actorPrincipalId: true, actorGuestId: true },
      })
    : [];
  const changedOf = (r: (typeof candidates)[number]): boolean =>
    !!r.verdictAt &&
    r.verdictAt > start &&
    before.some(
      (e) =>
        e.documentId === r.documentId &&
        e.versionNumber === r.versionNumber &&
        e.kind !== r.verdict &&
        ((r.principalId !== null && e.actorPrincipalId === r.principalId) ||
          (r.guestId !== null && e.actorGuestId === r.guestId)),
    );
  const rows = candidates.flatMap((r) => {
    const noteLate = r.note !== null && r.noteAt !== null && r.noteAt > start;
    const changed = changedOf(r);
    if (!noteLate && !changed) return [];
    const times = [...(noteLate ? [r.noteAt!] : []), ...(changed ? [r.verdictAt!] : [])];
    const lateAt = new Date(Math.max(...times.map((t) => t.getTime())));
    return [{ ...r, lateAt, changed }];
  });
  rows.sort((a, b) => b.lateAt.getTime() - a.lateAt.getTime() || (a.id < b.id ? 1 : -1));
  if (rows.length === 0) return { open: [], notices: [] };
  const sent = await db.commentThread.findMany({
    where: { documentId, fromReviewerId: { in: rows.map((r) => r.id) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { fromReviewerId: true, fromNoteAt: true, number: true, createdAt: true },
  });
  const latestVersion = await db.document.findUnique({
    where: { id: documentId },
    select: { currentVersion: { select: { createdAt: true } } },
  });
  const versionAt = latestVersion?.currentVersion?.createdAt ?? null;
  const names = await principalNames(
    db,
    rows.flatMap((r) => (r.principalId ? [r.principalId] : [])),
  );
  const guestIds = rows.flatMap((r) => (r.guestId ? [r.guestId] : []));
  const guests = new Map(
    guestIds.length
      ? (await db.documentGuest.findMany({ where: { id: { in: guestIds } }, select: { id: true, name: true } })).map(
          (g) => [g.id, `${g.name} (guest)`],
        )
      : [],
  );
  const inputOf = new Map(inputs.map((d) => [d.id, d]));
  const open: LateNoteView[] = [];
  const notices: LateNoteNotice[] = [];
  for (const r of rows) {
    const reviewer = r.principalId
      ? (names.get(r.principalId) ?? "Former member")
      : r.guestId
        ? (guests.get(r.guestId) ?? "Guest")
        : "Someone";
    const thread = sent.find((t) => t.fromReviewerId === r.id && t.fromNoteAt !== null && t.fromNoteAt >= r.lateAt);
    const input = inputOf.get(r.documentId)!;
    const verdict = r.verdict === "approved" ? "approved" : "changes_requested";
    const changedTo = r.changed ? verdict : null;
    if (!thread) {
      open.push({
        id: r.id,
        input: { id: input.id, title: input.title, kind: input.kind },
        reviewer,
        verdict,
        note: r.note,
        noteAt: r.lateAt,
        changedTo,
      });
      notices.push({ id: r.id, inputDocumentId: input.id, reviewer, sentAs: null, changedTo });
    } else if (!versionAt || versionAt <= thread.createdAt) {
      // Sent in, and not yet answered by a new version: the text below still lacks it.
      notices.push({ id: r.id, inputDocumentId: input.id, reviewer, sentAs: thread.number, changedTo });
    }
  }
  return { open, notices };
}

/** The most dependents writtenFrom reads to find the newest one the viewer can read. */
export const WRITTEN_FROM_MAX = 20;

/**
 * The newest document written from `inputId` (a dependent: its current version records the input) that `viewer` can
 * read, with when it was started, its owner's and its agent's names. Null for a share-link guest (no dependents are
 * named to them) or when there is none.
 */
export async function writtenFrom(
  db: PrismaClient,
  inputId: string,
  viewer: Viewer,
): Promise<(WrittenFrom & { id: string; startedAt: Date }) | null> {
  if (viewer.kind !== "principal" || viewer.shareLinkId !== undefined) return null;
  // What its router started (#721 R8-1), the same stage the page's Next names; a chain people built keeps links.
  const routed = await routedEver(db, inputId);
  const ids = routed
    ? await stageAfter(db, inputId, viewer).then((n) => (n ? [n.documentId] : []))
    : await dependentsOf(db, inputId, WRITTEN_FROM_MAX);
  if (ids.length === 0) return null;
  const docs = await db.document.findMany({
    where: { id: { in: ids } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, title: true, ownerId: true, agentId: true, setId: true },
  });
  for (const d of docs) {
    if ((await documentAccess(db, d.id, viewer)) === "none") continue;
    const startedAt = await writeStartOf(db, d.id);
    if (!startedAt) continue;
    const owner = (await principalNames(db, [d.ownerId])).get(d.ownerId) ?? "Its owner";
    const agent = d.agentId
      ? ((await db.agent.findUnique({ where: liveAgentWhere({ id: d.agentId }), select: { name: true } }))?.name ??
        null)
      : null;
    // The stage its router started, when not written from this document (final review I7): the hold and late notes read
    // its set's inputs (hold.ts), so neither reaches it, and the words say so.
    const members = d.setId
      ? (await db.document.findMany({ where: { setId: d.setId, removedFromPlan: false }, select: { id: true } })).map(
          (m) => m.id,
        )
      : [d.id];
    const fromThis = !routed || (await setInputIds(db, members)).includes(inputId);
    return { id: d.id, title: d.title, owner, agent, startedAt, ...(fromThis ? {} : { notFromThis: true }) };
  }
  return null;
}
