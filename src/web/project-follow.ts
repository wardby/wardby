/**
 * Which projects a live event concerns, for the pages that show projects: the project page's work stream
 * (work-events.ts) and a stage document's side bar, "Parts of this feature" (events.ts). Ids only; every answer is read
 * from the database when asked, never cached here.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "../core/documents/access.js";
import { projectForRun } from "../core/projects/create.js";
import { setsWorkedOnByRun } from "../core/work/working.js";

/**
 * The projects a run works for: the one it (or the nearest run above it) runs for, and the projects whose stages hold
 * the sets it is a working candidate for (working.ts setsWorkedOnByRun), so a router run that has written nothing yet
 * and a writer started on a stage both count.
 */
export async function projectsOfRun(
  db: PrismaClient,
  runId: string,
  sets?: readonly string[], // setsWorkedOnByRun(db, runId), when the caller has it
): Promise<string[]> {
  const out = new Set<string>();
  const own = await projectForRun(db, runId);
  if (own) out.add(own);
  if (!sets) sets = await setsWorkedOnByRun(db, runId);
  if (sets.length > 0) {
    const stages = await db.stage.findMany({ where: { setId: { in: [...sets] } }, select: { projectId: true } });
    for (const s of stages) out.add(s.projectId);
  }
  return [...out];
}

/**
 * Whether the viewer sees the project, by the project view's rule (work/projects.ts visibleProjects): they act for its
 * owner, or read at least one document in its stages' sets.
 */
export async function readsProject(db: PrismaClient, projectId: string, viewer: Viewer): Promise<boolean> {
  if (viewer.kind !== "principal") return false;
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, stages: { select: { setId: true } } },
  });
  if (!project) return false;
  const actsFor = viewer.actsFor ?? [viewer.principalId];
  if (actsFor.includes(project.ownerId)) return true;
  const setIds = project.stages.flatMap((s) => (s.setId ? [s.setId] : []));
  if (setIds.length === 0) return false;
  const docs = await db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true } });
  for (const d of docs) if ((await documentAccess(db, d.id, viewer)) !== "none") return true;
  return false;
}

/**
 * The project a document's side bar shows: the one whose stage holds the document's set; null for a document in no
 * stage. (A child project's change also notifies its parent, projects/events.ts, so following this one is enough.)
 */
export async function projectOfDocument(db: PrismaClient, documentId: string): Promise<string | null> {
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { setId: true } });
  if (!doc?.setId) return null;
  const stage = await db.stage.findUnique({ where: { setId: doc.setId }, select: { projectId: true } });
  return stage?.projectId ?? null;
}
