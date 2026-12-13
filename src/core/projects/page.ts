/**
 * The project page's two read-only boxes (the design's Project board), for the web page only: MCP's get_project does
 * not carry them.
 *
 * - **Current stage**: the stage the project is at, each of its documents the viewer can read (title, version, who
 *   wrote it, when that version was made) and each reviewer of it with their chip (documents/reviewer-chip.ts, the
 *   same words as the Review tab's Reviewers list).
 * - **History**: the newest review events on the project's documents the viewer can read, newest first, then the
 *   project's start. Each event is who, its kind (the page words it with the Review tab's history verbs), the
 *   document, the version and the note.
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

/** The most history entries the page shows. */
export const PROJECT_HISTORY_LIMIT = 20;

export interface CurrentStageBox {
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
  at: string;
  /** A review event, or the project starting. */
  kind: string;
  actor: string | null;
  document: { id: string; title: string; pagePath: string } | null;
  version: number | null;
  note: string | null;
}

export type ProjectPageDetail = ProjectDetail & { current: CurrentStageBox | null; history: ProjectHistoryEntry[] };

/** The project view with the page's Current stage box and History added to its project. */
export async function withProjectPage(
  db: PrismaClient,
  view: ProjectView,
  viewerPrincipalId: string | null,
): Promise<Omit<ProjectView, "project"> & { project: ProjectPageDetail | null }> {
  if (!view.project) return { ...view, project: null };
  const detail = view.project;
  const readable = [...new Set(detail.sets.flatMap((r) => r.documents.map((d) => d.id)))];
  const [current, history] = await Promise.all([
    currentStage(db, detail, viewerPrincipalId),
    projectHistory(db, detail.id, readable),
  ]);
  return { ...view, project: { ...detail, current, history } };
}

async function currentStage(
  db: PrismaClient,
  detail: ProjectDetail,
  viewerPrincipalId: string | null,
): Promise<CurrentStageBox | null> {
  const here = detail.strip.stages.find((s) => s.here);
  if (!here?.setId) return null;
  const row = detail.sets.find((r) => r.id === here.setId);
  if (!row || row.documents.length === 0) return null;
  return {
    label: here.label ?? row.title,
    documents: await documentBoxes(
      db,
      row.documents.map((d) => d.id),
      viewerPrincipalId,
    ),
  };
}

/** One document as the Current stage box and the Work card peek show it. */
export type DocumentBox = CurrentStageBox["documents"][number];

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

async function projectHistory(
  db: PrismaClient,
  projectId: string,
  readable: readonly string[],
): Promise<ProjectHistoryEntry[]> {
  const [events, project] = await Promise.all([
    readable.length
      ? db.documentReviewEvent.findMany({
          where: { documentId: { in: [...readable] } },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: PROJECT_HISTORY_LIMIT,
          select: {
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
  // The project's start, last, once the newest events no longer fill the list.
  if (project && out.length < PROJECT_HISTORY_LIMIT) {
    out.push({
      at: project.createdAt.toISOString(),
      kind: "project_started",
      actor: null,
      document: null,
      version: null,
      note: null,
    });
  }
  return out;
}

async function guestNames(db: PrismaClient, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db.documentGuest.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, name: true },
  });
  return new Map(rows.map((g) => [g.id, `${g.name} (guest)`]));
}
