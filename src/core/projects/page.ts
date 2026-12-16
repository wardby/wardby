/**
 * The project page's two read-only boxes (the design's Project board), for the web page only: MCP's get_project does
 * not carry them.
 *
 * - **Stage details**: for every stage with a set the viewer reads, each of its documents the viewer can read (title,
 *   version, who wrote it, when that version was made) and each reviewer of it with their chip
 *   (documents/reviewer-chip.ts, the same words as the Review tab's Reviewers list). The page shows one at a time: the
 *   stage clicked, else the strip's `here` stage.
 * - **History**: the newest review events on the project's documents the viewer can read, newest first, then the
 *   project's start. Each event is who, its kind (the page words it with the Review tab's history verbs), the
 *   document, the version and the note. The page gets the newest PROJECT_HISTORY_LIMIT, the count of all of them
 *   (the project's start included) and whether there are more; projectHistoryPage reads the next page before an
 *   event's id, back to the project's start.
 *
 * Visibility: only documents in the viewer's own Work rows for this project (`detail.sets`), which getProject already
 * filtered by read access. Secrets: an event's note is stored redacted (documents/review.ts), titles and names are text
 * people or agents wrote, and nothing else from an event is sent. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { principalNames } from "../documents/comments.js";
import { reviewerChip } from "../documents/reviewer-chip.js";
import { liveAgentNames } from "../work/loader.js";
import type { ProjectDetail, ProjectView } from "../work/projects.js";

/** The most history entries one page of History carries. */
export const PROJECT_HISTORY_LIMIT = 20;

export interface StageBox {
  /** The stage's set: the page's `#stage-<setId>` names it. */
  setId: string;
  label: string;
  documents: {
    id: string;
    title: string;
    version: number;
    /** The writing agent's name, else the owner's display name. */
    by: string;
    /** When the current version was made. */
    at: string;
    pagePath: string;
    /** `verdict` and `current` are codes (a colour only, never shown): the chip is the words. */
    reviewers: {
      name: string;
      chip: string;
      you: boolean;
      verdict: "none" | "approved" | "changes_requested";
      /** The verdict is on the current version. */
      current: boolean;
    }[];
  }[];
}

export interface ProjectHistoryEntry {
  /** The review event's id (the cursor for the next page); null for the project's start. */
  id: string | null;
  at: string;
  /** A review event, or the project starting. */
  kind: string;
  actor: string | null;
  document: { id: string; title: string; pagePath: string } | null;
  version: number | null;
  note: string | null;
}

export type ProjectPageDetail = ProjectDetail & {
  /** Every stage with a set the viewer reads and at least one readable document, in stage order. */
  stageBoxes: StageBox[];
  history: ProjectHistoryEntry[];
  /** Every History entry you can read, the project's start included. */
  historyCount: number;
  /** There are entries older than `history`'s last (projectHistoryPage reads them). */
  historyMore: boolean;
};

/** One page of History: its entries, newest first, and whether older ones remain. */
export interface ProjectHistoryPage {
  entries: ProjectHistoryEntry[];
  more: boolean;
}

/** The documents of the project's Work rows: getProject already filtered them by the viewer's read access. */
const readableDocuments = (detail: ProjectDetail): string[] => [
  ...new Set(detail.sets.flatMap((r) => r.documents.map((d) => d.id))),
];

/** The project view with the page's stage details and History added to its project. */
export async function withProjectPage(
  db: PrismaClient,
  view: ProjectView,
  viewerPrincipalId: string | null,
): Promise<Omit<ProjectView, "project"> & { project: ProjectPageDetail | null }> {
  if (!view.project) return { ...view, project: null };
  const detail = view.project;
  const readable = readableDocuments(detail);
  const [stageBoxes, history, events] = await Promise.all([
    stageDetails(db, detail, viewerPrincipalId),
    projectHistory(db, detail.id, readable, null),
    readable.length ? db.documentReviewEvent.count({ where: { documentId: { in: readable } } }) : Promise.resolve(0),
  ]);
  return {
    ...view,
    project: { ...detail, stageBoxes, history: history.entries, historyCount: events + 1, historyMore: history.more },
  };
}

/**
 * The History page older than the event `before`, for a project view the caller got from getProject (so the viewer's
 * read check has run). `before` must be an event on a document the viewer reads, else invalid_request: a cursor never
 * tells whether an event the viewer can't read exists.
 */
export async function projectHistoryPage(
  db: PrismaClient,
  view: ProjectView,
  before: string,
): Promise<ProjectHistoryPage> {
  if (!view.project) throw new Error("work_not_found");
  const readable = readableDocuments(view.project);
  const cursor = readable.length
    ? await db.documentReviewEvent.findFirst({
        where: { id: before, documentId: { in: readable } },
        select: { id: true, createdAt: true },
      })
    : null;
  if (!cursor) throw new Error("invalid_request");
  return projectHistory(db, view.project.id, readable, cursor);
}

/** Every readable stage's details, from one read of all their documents. */
async function stageDetails(
  db: PrismaClient,
  detail: ProjectDetail,
  viewerPrincipalId: string | null,
): Promise<StageBox[]> {
  const stages = detail.strip.stages.flatMap((s) => {
    const row = s.setId ? detail.sets.find((r) => r.id === s.setId) : undefined;
    return row && row.documents.length > 0 ? [{ setId: row.id, label: s.label ?? row.title, row }] : [];
  });
  if (stages.length === 0) return [];
  const boxes = await documentBoxes(
    db,
    stages.flatMap((s) => s.row.documents.map((d) => d.id)),
    viewerPrincipalId,
  );
  const byId = new Map(boxes.map((b) => [b.id, b]));
  return stages.flatMap((s) => {
    const documents = s.row.documents.flatMap((d) => byId.get(d.id) ?? []);
    return documents.length ? [{ setId: s.setId, label: s.label, documents }] : [];
  });
}

/** One document as the stage details and the Work card peek show it. */
export type DocumentBox = StageBox["documents"][number];

/**
 * The documents among `ids` (not archived), in that order: version, who wrote it, when, and each reviewer with their
 * chip. The caller has already checked the viewer may read every one of `ids`.
 */
export async function documentBoxes(
  db: PrismaClient,
  ids: readonly string[],
  viewerPrincipalId: string | null,
): Promise<DocumentBox[]> {
  const docs = await db.document.findMany({
    where: { id: { in: [...ids] }, reviewState: { not: "archived" } },
    select: {
      id: true,
      title: true,
      ownerId: true,
      agentId: true,
      currentVersion: { select: { number: true, createdAt: true } },
      reviewers: {
        select: { principalId: true, guestId: true, verdict: true, versionNumber: true, createdAt: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
    },
  });
  const guestIds = docs.flatMap((d) => d.reviewers.flatMap((r) => (r.guestId ? [r.guestId] : [])));
  const [people, agents, guests] = await Promise.all([
    principalNames(db, [
      ...docs.map((d) => d.ownerId),
      ...docs.flatMap((d) => d.reviewers.flatMap((r) => (r.principalId ? [r.principalId] : []))),
    ]),
    liveAgentNames(
      db,
      docs.flatMap((d) => (d.agentId ? [d.agentId] : [])),
    ),
    guestNames(db, guestIds),
  ]);
  const order = new Map(ids.map((id, i) => [id, i]));
  return docs
    .sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    .map((d) => {
      const version = d.currentVersion?.number ?? 1;
      return {
        id: d.id,
        title: d.title,
        version,
        by: (d.agentId ? agents.get(d.agentId) : null) ?? people.get(d.ownerId) ?? "someone",
        at: (d.currentVersion?.createdAt ?? new Date(0)).toISOString(),
        pagePath: `/d/${d.id}`,
        reviewers: d.reviewers.map((r) => {
          const verdict = r.verdict === "approved" || r.verdict === "changes_requested" ? r.verdict : "none";
          const current = verdict !== "none" && r.versionNumber === version;
          return {
            name: (r.principalId ? people.get(r.principalId) : r.guestId ? guests.get(r.guestId) : null) ?? "someone",
            chip: reviewerChip({ verdict, versionNumber: r.versionNumber, current: r.versionNumber === version }),
            you: viewerPrincipalId !== null && r.principalId === viewerPrincipalId,
            verdict,
            current,
          };
        }),
      };
    });
}

/** Newest first, the events older than `before` (all, without one); the project's start once none remain. */
async function projectHistory(
  db: PrismaClient,
  projectId: string,
  readable: readonly string[],
  before: { id: string; createdAt: Date } | null,
): Promise<ProjectHistoryPage> {
  const older = before
    ? {
        OR: [{ createdAt: { lt: before.createdAt } }, { createdAt: before.createdAt, id: { lt: before.id } }],
      }
    : {};
  const [found, project] = await Promise.all([
    readable.length
      ? db.documentReviewEvent.findMany({
          where: { documentId: { in: [...readable] }, ...older },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: PROJECT_HISTORY_LIMIT + 1,
          select: {
            id: true,
            kind: true,
            createdAt: true,
            versionNumber: true,
            note: true,
            actorPrincipalId: true,
            actorGuestId: true,
            actorRunId: true,
            document: { select: { id: true, title: true } },
          },
        })
      : Promise.resolve([]),
    db.project.findUnique({ where: { id: projectId }, select: { createdAt: true } }),
  ]);
  // One more than a page was read: whether older events remain.
  const events = found.slice(0, PROJECT_HISTORY_LIMIT);
  const moreEvents = found.length > PROJECT_HISTORY_LIMIT;
  const runIds = [...new Set(events.flatMap((e) => (e.actorRunId ? [e.actorRunId] : [])))];
  const runs = runIds.length
    ? await db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, agentId: true } })
    : [];
  const [people, agents, guests] = await Promise.all([
    principalNames(
      db,
      events.flatMap((e) => (e.actorPrincipalId ? [e.actorPrincipalId] : [])),
    ),
    liveAgentNames(
      db,
      runs.map((r) => r.agentId),
    ),
    guestNames(
      db,
      events.flatMap((e) => (e.actorGuestId ? [e.actorGuestId] : [])),
    ),
  ]);
  const agentOfRun = new Map(runs.map((r) => [r.id, agents.get(r.agentId) ?? null]));
  const out: ProjectHistoryEntry[] = events.map((e) => ({
    id: e.id,
    at: e.createdAt.toISOString(),
    kind: e.kind,
    actor:
      (e.actorRunId ? agentOfRun.get(e.actorRunId) : null) ??
      (e.actorPrincipalId ? people.get(e.actorPrincipalId) : null) ??
      (e.actorGuestId ? guests.get(e.actorGuestId) : null) ??
      null,
    document: { id: e.document.id, title: e.document.title, pagePath: `/d/${e.document.id}` },
    version: e.versionNumber,
    note: e.note,
  }));
  // The project's start, last, once no older event remains. A page full of events with none older still has room
  // for it: it then makes the page one longer rather than a page of its own.
  if (project && !moreEvents) {
    out.push({
      id: null,
      at: project.createdAt.toISOString(),
      kind: "project_started",
      actor: null,
      document: null,
      version: null,
      note: null,
    });
  }
  return { entries: out, more: moreEvents };
}

async function guestNames(db: PrismaClient, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.documentGuest.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((g) => [g.id, `${g.name} (guest)`]));
}
