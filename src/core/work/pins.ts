/**
 * Pinned documents and status pages on an issue's project page (#721 design §12 and §4).
 *
 * A pin is display only: a `DocumentPin` row on an issue, at most MAX_PINS_PER_ISSUE of them, in the order they were
 * made. It changes no state, records no review event and is never routed. The document must be linked to the issue
 * (through its set or itself) or to one of its child tickets (`pin_not_linked`); work with no issue cannot be pinned.
 *
 * Who pins: a person with write access to the document (their read of the document is their read of the issue's
 * work, as it is linked to it), or an agent run of the document's router (or one it started), as for a gate. Any
 * other agent gets `document_review_forbidden`. Unpinning a document that is not pinned is a no-op success. A pin or
 * an unpin sends the document's id-only `review` event (documents/events.ts), so open pages update live.
 *
 * Status pages (§4): `statusDocsFor` gives the readable status pages of a project with a 1,200-character excerpt of
 * each current version, newest update first. The tracker block never carries that text (block-render.ts).
 *
 * Secrets: a pin's note is redacted by exact value (the document agent's, and the pinning agent's own) before it is
 * stored. A note, a title, a name and an excerpt are text people or agents wrote: MCP lifts them out of its structure
 * (mcp/tools/work.ts). Errors are codes. Nothing here logs.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { requireDocumentAccess, type Viewer } from "../documents/access.js";
import { notifyDocumentChange } from "../documents/events.js";
import { routerOfDocument } from "../documents/labels.js";
import { listDocumentsFor } from "../documents/list.js";
import { agentNote } from "../documents/gate-recommendations.js";
import { isReviewState, type ReviewState } from "../documents/review-state.js";
import { acceptedByAgentMany, type Cipher, type ReviewView } from "../documents/review.js";
import { listedStateMarks } from "../documents/state-facts.js";
import { isRouterRunFor, runIsOrStartedBy } from "../documents/set-flags.js";
import { requestBlockWrite } from "./block-writer.js";
import { issuesOfDocument } from "./issue-links.js";
import { liveAgentNames, type WorkViewer } from "./loader.js";

/** At most this many pins on one issue (`pin_limit`). */
export const MAX_PINS_PER_ISSUE = 10;
/** The longest note, in characters (as a work state's reason). */
export const MAX_PIN_NOTE_CHARS = 500;
/** The excerpt of a status page shown on the project page, in characters. */
export const STATUS_EXCERPT_CHARS = 1200;
/** Status pages shown per project at most. */
const MAX_STATUS_DOCS = 50;

export interface PinnedDoc {
  documentId: string;
  title: string;
  kind: "document" | "design";
  state: ReviewState;
  /** While an agent's close decides it (#721 §11): who closed it, at which level and tier; else null. */
  acceptedByAgent: ReviewView["acceptedByAgent"];
  label: string | null;
  /** The router's or agent's name, or the person's display name: text, as written. */
  pinnedBy: string;
  note: string | null;
  pagePath: string;
  /** Rejected with changes requested and the author's turn (#721 WS): the shared "Changes requested" words. */
  changesWaiting?: true;
  /** The one state line's label (#721 proposal 2, work/state.ts documentStateLine); the loop label included. */
  stateLabel: string | null;
  /** Closed by the loop carrying it into a later stage (#721 FR1): "Carried into <stage>". */
  carried?: true;
}

export interface StatusDoc {
  documentId: string;
  title: string;
  kind: "document" | "design";
  /** The first STATUS_EXCERPT_CHARS characters of the current version (document content: readers only). */
  excerpt: string;
  truncated: boolean;
  /** The writer's, else the router's name. */
  by: string;
  version: number;
  updatedAt: string;
  pagePath: string;
}

const refuse = (code: string): never => {
  throw new Error(code);
};

/** The issues a document counts toward for pinning: its own live issues, and their parents (the tracked ones). */
async function pinnableIssues(db: PrismaClient, documentId: string): Promise<{ own: string[]; parents: string[] }> {
  const own = await issuesOfDocument(db, documentId);
  if (own.length === 0) return { own, parents: [] };
  const items = await db.workItem.findMany({
    where: { id: { in: own }, parentKey: { not: null } },
    select: { provider: true, parentKey: true },
  });
  const parents = items.length
    ? await db.workItem.findMany({
        where: { OR: items.map((i) => ({ provider: i.provider, key: i.parentKey as string })) },
        select: { id: true },
      })
    : [];
  return { own, parents: parents.map((p) => p.id) };
}

/** Who may pin or unpin this document: write for a person, the document's router (a run of it) for an agent. */
async function authorize(db: PrismaClient, documentId: string, viewer: Viewer): Promise<void> {
  if (viewer.kind === "guest") return refuse("document_review_forbidden");
  // Read first: no access at all is document_not_found, as everywhere.
  await requireDocumentAccess(db, documentId, viewer, "read");
  if (viewer.kind === "principal") {
    await requireDocumentAccess(db, documentId, viewer, "write");
    return;
  }
  const { routerAgentId, setId } = await routerOfDocument(db, documentId);
  const routerRun = setId
    ? await isRouterRunFor(db, { runId: viewer.runId, setId })
    : routerAgentId !== null && (await runIsOrStartedBy(db, viewer.runId, routerAgentId));
  if (!routerRun) refuse("document_review_forbidden");
}

/**
 * Pins (`pinned: true`) or unpins a document. `workItemId` null: the issue the document's set (or the document) is
 * linked to. Returns the issue and whether the document is pinned now. `byRunId` (server code only, never a tool
 * argument): a pin a run's own publish makes as the agent's owner (report mode's `pin: true`) records that run too,
 * so the page names the agent as the pinner; the owner's access is what authorizes it.
 */
export async function pinDocument(
  db: PrismaClient,
  cipher: Cipher,
  input: {
    documentId: string;
    workItemId: string | null;
    pinned: boolean;
    note?: string;
    viewer: Viewer;
    byRunId?: string;
  },
): Promise<{ pinned: boolean; workItemId: string | null }> {
  const { documentId, viewer } = input;
  await authorize(db, documentId, viewer);

  if (!input.pinned) {
    const target = input.workItemId ?? (await issuesOfDocument(db, documentId))[0] ?? null;
    // Nothing to unpin from: a no-op success.
    if (!target) return { pinned: false, workItemId: null };
    const { count } = await db.documentPin.deleteMany({ where: { workItemId: target, documentId } });
    if (count > 0) {
      await requestBlockWrite(db, target);
      // As park and stop do: open project pages and index tabs of people who can read it refetch (ids only).
      await notifyDocumentChange(db, documentId, "review");
    }
    return { pinned: false, workItemId: target };
  }

  const { own, parents } = await pinnableIssues(db, documentId);
  const workItemId = input.workItemId ?? own[0] ?? null;
  if (!workItemId || (!own.includes(workItemId) && !parents.includes(workItemId))) return refuse("pin_not_linked");

  const doc = await db.document.findUniqueOrThrow({ where: { id: documentId }, select: { agentId: true } });
  let note: string | null = null;
  if (input.note !== undefined && input.note.trim() !== "") {
    // Against the document agent's secret values and, for an agent caller, its own (a router run's).
    note = await agentNote(
      db,
      cipher,
      doc.agentId,
      viewer.kind === "agent" ? viewer.agentId : null,
      input.note.trim().slice(0, MAX_PIN_NOTE_CHARS),
    );
  }

  await db.$transaction(async (tx) => {
    // One pin at a time per issue: the count and the position below cannot race.
    await tx.$queryRaw`SELECT "id" FROM "WorkItem" WHERE "id" = ${workItemId} FOR UPDATE`;
    const existing = await tx.documentPin.findUnique({ where: { workItemId_documentId: { workItemId, documentId } } });
    if (existing) {
      if (note !== null && note !== existing.note) {
        await tx.documentPin.update({ where: { id: existing.id }, data: { note } });
      }
      return;
    }
    const pins = await tx.documentPin.aggregate({
      where: { workItemId },
      _count: { _all: true },
      _max: { position: true },
    });
    if (pins._count._all >= MAX_PINS_PER_ISSUE) refuse("pin_limit");
    await tx.documentPin.create({
      data: {
        workItemId,
        documentId,
        position: (pins._max.position ?? -1) + 1,
        note,
        ...(viewer.kind === "principal" ? { pinnedByPrincipalId: viewer.principalId } : {}),
        ...(viewer.kind === "agent" ? { pinnedByRunId: viewer.runId } : {}),
        ...(viewer.kind === "principal" && input.byRunId ? { pinnedByRunId: input.byRunId } : {}),
      },
    });
  });
  await requestBlockWrite(db, workItemId);
  // As park and stop do: open project pages and index tabs of people who can read it refetch (ids only).
  await notifyDocumentChange(db, documentId, "review");
  return { pinned: true, workItemId };
}

/** The ids among `ids` this viewer can read, in one query (listDocumentsFor's rule). */
async function readableAmong(db: PrismaClient, viewer: WorkViewer, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const listed = await listDocumentsFor(db, viewer.actsFor, { ids, limit: ids.length });
  return new Set(listed.rows.map((r) => r.id));
}

/** The names pins are shown with: an agent run's agent, else a person's display name. */
async function pinnerNames(
  db: PrismaClient,
  pins: readonly { pinnedByPrincipalId: string | null; pinnedByRunId: string | null }[],
): Promise<{ ofRun: Map<string, string>; ofPrincipal: Map<string, string> }> {
  const runIds = [...new Set(pins.flatMap((p) => (p.pinnedByRunId ? [p.pinnedByRunId] : [])))];
  const principalIds = [...new Set(pins.flatMap((p) => (p.pinnedByPrincipalId ? [p.pinnedByPrincipalId] : [])))];
  const runs = runIds.length
    ? await db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, agentId: true } })
    : [];
  const agentNames = await liveAgentNames(
    db,
    runs.map((r) => r.agentId),
  );
  const profiles = principalIds.length
    ? await db.principalProfile.findMany({
        where: { principalId: { in: principalIds } },
        select: { principalId: true, displayName: true, email: true },
      })
    : [];
  const ofRun = new Map<string, string>();
  for (const r of runs) {
    const name = agentNames.get(r.agentId);
    if (name) ofRun.set(r.id, name);
  }
  const ofPrincipal = new Map<string, string>();
  for (const p of profiles) {
    const name = p.displayName ?? p.email;
    if (name) ofPrincipal.set(p.principalId, name);
  }
  return { ofRun, ofPrincipal };
}

/**
 * The documents among `ids` still linked (not detached) to the issue or one of its child tickets, through their set
 * or themselves. A pin whose link was detached keeps its row but is not shown.
 */
async function stillLinked(db: PrismaClient, workItemId: string, ids: readonly string[]): Promise<Set<string>> {
  const item = await db.workItem.findUnique({ where: { id: workItemId }, select: { provider: true, key: true } });
  if (!item) return new Set();
  const children = await db.workItem.findMany({
    where: { provider: item.provider, parentKey: item.key },
    select: { id: true },
  });
  const docs = await db.document.findMany({ where: { id: { in: [...ids] } }, select: { id: true, setId: true } });
  const setIds = [...new Set(docs.flatMap((d) => (d.setId ? [d.setId] : [])))];
  const links = await db.workIssueLink.findMany({
    where: {
      detachedAt: null,
      workItemId: { in: [workItemId, ...children.map((c) => c.id)] },
      OR: [{ documentId: { in: [...ids] } }, ...(setIds.length ? [{ setId: { in: setIds } }] : [])],
    },
    select: { documentId: true, setId: true },
  });
  const linkedSets = new Set(links.flatMap((l) => (l.setId ? [l.setId] : [])));
  const linkedDocs = new Set(links.flatMap((l) => (l.documentId ? [l.documentId] : [])));
  return new Set(
    docs.filter((d) => linkedDocs.has(d.id) || (d.setId !== null && linkedSets.has(d.setId))).map((d) => d.id),
  );
}

/** The issue's pins in pin order, without those the viewer cannot read. Archived documents stay, as Archived. */
export async function pinsFor(
  db: PrismaClient,
  input: { workItemId: string; viewer: WorkViewer },
): Promise<PinnedDoc[]> {
  const pins = await db.documentPin.findMany({
    where: { workItemId: input.workItemId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    select: {
      documentId: true,
      note: true,
      pinnedByPrincipalId: true,
      pinnedByRunId: true,
      document: {
        select: {
          title: true,
          kind: true,
          reviewState: true,
          setId: true,
          label: true,
          currentVersion: { select: { number: true } },
        },
      },
    },
  });
  if (pins.length === 0) return [];
  const readable = await readableAmong(
    db,
    input.viewer,
    pins.map((p) => p.documentId),
  );
  const current = await stillLinked(
    db,
    input.workItemId,
    pins.map((p) => p.documentId),
  );
  const shown = pins.filter((p) => readable.has(p.documentId) && current.has(p.documentId));
  const names = await pinnerNames(db, shown);
  const acceptedBy = await acceptedByAgentMany(
    db,
    shown.map((p) => ({
      id: p.documentId,
      state: p.document.reviewState,
      version: p.document.currentVersion?.number ?? 0,
    })),
  );
  const marks = await listedStateMarks(
    db,
    shown.map((p) => ({
      id: p.documentId,
      setId: p.document.setId,
      state: p.document.reviewState,
      label: p.document.label,
      acceptedByAgent: acceptedBy.get(p.documentId) ?? null,
    })),
  );
  return shown.map((p) => ({
    documentId: p.documentId,
    title: p.document.title,
    kind: p.document.kind === "design" ? "design" : "document",
    state: isReviewState(p.document.reviewState) ? p.document.reviewState : "draft",
    acceptedByAgent: acceptedBy.get(p.documentId) ?? null,
    label: p.document.label,
    pinnedBy:
      (p.pinnedByRunId ? names.ofRun.get(p.pinnedByRunId) : undefined) ??
      (p.pinnedByPrincipalId ? names.ofPrincipal.get(p.pinnedByPrincipalId) : undefined) ??
      (p.pinnedByRunId ? "an agent" : "a person"),
    note: p.note,
    pagePath: `/d/${p.documentId}`,
    ...(marks.changesWaiting.has(p.documentId) ? { changesWaiting: true as const } : {}),
    ...(marks.carried.has(p.documentId) ? { carried: true as const } : {}),
    stateLabel: marks.labels.get(p.documentId) ?? null,
  }));
}

/**
 * The readable status pages of a project, newest update first: those linked to the issue (through a set or
 * themselves), plus those in `setIds` (the project's sets; with no issue, all there is). Archived ones are left out.
 */
export async function statusDocsFor(
  db: PrismaClient,
  input: { workItemId: string | null; setIds: string[]; viewer: WorkViewer },
): Promise<StatusDoc[]> {
  const linked = input.workItemId
    ? await db.workIssueLink.findMany({
        where: { workItemId: input.workItemId, detachedAt: null, setId: { not: null } },
        select: { setId: true },
      })
    : [];
  const setIds = [...new Set([...input.setIds, ...linked.flatMap((l) => (l.setId ? [l.setId] : []))])];
  if (setIds.length === 0 && !input.workItemId) return [];
  const where = {
    statusPage: true,
    reviewState: { not: "archived" },
    OR: [
      ...(setIds.length ? [{ setId: { in: setIds } }] : []),
      ...(input.workItemId ? [{ workIssueLinks: { some: { workItemId: input.workItemId, detachedAt: null } } }] : []),
    ],
  } satisfies Prisma.DocumentWhereInput;
  const select = {
    id: true,
    title: true,
    kind: true,
    updatedAt: true,
    agentId: true,
    routerAgentId: true,
    set: { select: { routerAgentId: true } },
    currentVersion: { select: { number: true } },
  } satisfies Prisma.DocumentSelect;
  // Readability is applied before the limit: page through the newest first until enough are readable.
  const shown: Prisma.DocumentGetPayload<{ select: typeof select }>[] = [];
  const PAGE = 100;
  for (let skip = 0; shown.length < MAX_STATUS_DOCS; skip += PAGE) {
    const page = await db.document.findMany({
      where,
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
      skip,
      take: PAGE,
      select,
    });
    const readable = await readableAmong(
      db,
      input.viewer,
      page.map((d) => d.id),
    );
    for (const d of page) if (readable.has(d.id) && shown.length < MAX_STATUS_DOCS) shown.push(d);
    if (page.length < PAGE) break;
  }
  if (shown.length === 0) return [];
  const names = await liveAgentNames(
    db,
    shown.flatMap((d) => [d.agentId, d.routerAgentId, d.set?.routerAgentId ?? null]),
  );
  // Only the head of each current version leaves the database.
  const heads = await db.$queryRaw<{ id: string; head: string | null }[]>(Prisma.sql`
    SELECT d."id", LEFT(v."markdown", ${STATUS_EXCERPT_CHARS + 1}) AS "head"
    FROM "Document" d JOIN "DocumentVersion" v ON v."id" = d."currentVersionId"
    WHERE d."id" IN (${Prisma.join(shown.map((d) => d.id))})`);
  const headOf = new Map(heads.map((h) => [h.id, h.head ?? ""]));
  return shown.map((d) => {
    const chars = [...(headOf.get(d.id) ?? "")];
    const by = [d.agentId, d.routerAgentId, d.set?.routerAgentId ?? null]
      .map((id) => (id ? names.get(id) : undefined))
      .find((n) => n !== undefined);
    return {
      documentId: d.id,
      title: d.title,
      kind: d.kind === "design" ? "design" : "document",
      excerpt: chars.slice(0, STATUS_EXCERPT_CHARS).join(""),
      truncated: chars.length > STATUS_EXCERPT_CHARS,
      by: by ?? "a person",
      version: d.currentVersion?.number ?? 0,
      updatedAt: d.updatedAt.toISOString(),
      pagePath: `/d/${d.id}`,
    };
  });
}
