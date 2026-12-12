/**
 * "Recently opened by you" (spec §2, D7): one DocumentVisit per person and document, written on page load at most
 * once a minute, 200 kept per person. Private to that person: only their own principal id reads them, and only
 * documents they can still read come back.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess } from "../documents/access.js";
import { accessViewer, workViewer, type WorkWho } from "./loader.js";
import { COUNTED_LINK, projectIssuesOf } from "./project-issue.js";

/** A visit newer than this is not written again. */
export const VISIT_THROTTLE_MS = 60_000;
/** Visits kept per person. */
export const VISITS_KEPT = 200;
/** Visits the strip shows. */
export const RECENT_SHOWN = 5;

export async function recordVisit(
  db: PrismaClient,
  principalId: string,
  documentId: string,
  now: Date = new Date(),
): Promise<void> {
  const where = { principalId_documentId: { principalId, documentId } };
  const prev = await db.documentVisit.findUnique({ where, select: { visitedAt: true } });
  if (prev && now.getTime() - prev.visitedAt.getTime() < VISIT_THROTTLE_MS) return;
  await db.documentVisit.upsert({
    where,
    create: { principalId, documentId, visitedAt: now },
    update: { visitedAt: now },
  });
  if (prev) return;
  // A new row: drop this person's visits beyond the newest VISITS_KEPT.
  const extra = await db.documentVisit.findMany({
    where: { principalId },
    orderBy: [{ visitedAt: "desc" }, { documentId: "asc" }],
    skip: VISITS_KEPT,
    select: { documentId: true },
  });
  if (extra.length > 0) {
    await db.documentVisit.deleteMany({ where: { principalId, documentId: { in: extra.map((e) => e.documentId) } } });
  }
}

/**
 * The newest RECENT_SHOWN documents the person opened (their own visits: DocumentVisit is per person) and can still
 * read (through any principal they act for, as the document page reads), with their set and issue key.
 */
export async function recentFor(
  db: PrismaClient,
  who: WorkWho,
): Promise<
  {
    documentId: string;
    setId: string | null;
    title: string;
    /** The feature the document is part of: its set's name (a stored title, as `title`), or null outside a set. */
    feature: string | null;
    kind: string;
    issueKey: string | null;
    visitedAt: Date;
  }[]
> {
  const person = workViewer(who);
  const viewer = accessViewer(person);
  const visits = await db.documentVisit.findMany({
    where: { principalId: person.principalId },
    orderBy: [{ visitedAt: "desc" }, { documentId: "asc" }],
    take: VISITS_KEPT,
    select: {
      visitedAt: true,
      document: { select: { id: true, title: true, kind: true, setId: true, set: { select: { name: true } } } },
    },
  });
  const shown: (typeof visits)[number][] = [];
  for (const v of visits) {
    if (shown.length >= RECENT_SHOWN) break;
    if ((await documentAccess(db, v.document.id, viewer)) !== "none") shown.push(v);
  }
  if (shown.length === 0) return [];
  const setIds = shown.flatMap((v) => (v.document.setId ? [v.document.setId] : []));
  const links = await db.workIssueLink.findMany({
    where: {
      ...COUNTED_LINK,
      OR: [
        { documentId: { in: shown.map((v) => v.document.id) } },
        ...(setIds.length ? [{ setId: { in: setIds } }] : []),
      ],
    },
    orderBy: { createdAt: "asc" },
    select: { setId: true, documentId: true, workItem: { select: { key: true } } },
  });
  // A project's stage is on the project's issue (spec section 9).
  const fromProject = await projectIssuesOf(db, {
    setIds,
    documentIds: shown.filter((v) => !v.document.setId).map((v) => v.document.id),
  });
  const projectItemIds = [...new Set([...fromProject.bySet.values(), ...fromProject.byDocument.values()])];
  const projectKeys = new Map(
    (projectItemIds.length
      ? await db.workItem.findMany({ where: { id: { in: projectItemIds } }, select: { id: true, key: true } })
      : []
    ).map((w) => [w.id, w.key]),
  );
  // The project's issue, else the set's, then the document's own (as issuesOfDocument).
  const keyOf = (doc: { id: string; setId: string | null }) =>
    projectKeys.get((doc.setId ? fromProject.bySet.get(doc.setId) : fromProject.byDocument.get(doc.id)) ?? "") ??
    (doc.setId ? links.find((l) => l.setId === doc.setId) : undefined)?.workItem.key ??
    links.find((l) => l.documentId === doc.id)?.workItem.key ??
    null;
  return shown.map((v) => ({
    documentId: v.document.id,
    setId: v.document.setId,
    title: v.document.title,
    feature: v.document.set?.name ?? null,
    kind: v.document.kind === "design" ? "design" : "document",
    issueKey: keyOf(v.document),
    visitedAt: v.visitedAt,
  }));
}
