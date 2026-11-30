/**
 * The breadcrumb trail of a document or design page (spec §2b), worked out on the server from the same project and
 * set rules as the index: Work / project / set (or child ticket) / title. A share-link guest gets the plain title.
 * Each crumb shows only what the viewer may see: the project when they can read the document, the set when they can
 * read one of its documents.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "../documents/access.js";
import { rootPaths, walkChains, workHref } from "./projects.js";
import { issueHref, setLabel, type LoadedIssue } from "./rows.js";

export interface Crumb {
  label: string;
  href: string | null;
}

const ISSUE_SELECT = { id: true, provider: true, key: true, title: true, parentKey: true } as const;
const toIssue = (w: { id: string; provider: string; key: string; title: string | null; parentKey: string | null }) => ({
  workItemId: w.id,
  provider: w.provider,
  key: w.key,
  title: w.title,
  parentKey: w.parentKey,
});
const issueLabel = (i: LoadedIssue) => (i.title ? `${i.key} ${i.title}` : i.key);

/** The viewer reads at least one of the set's documents. */
async function readsSet(db: PrismaClient, setId: string, viewer: Viewer): Promise<boolean> {
  const docs = await db.document.findMany({ where: { setId }, select: { id: true }, orderBy: { createdAt: "asc" } });
  for (const d of docs) if ((await documentAccess(db, d.id, viewer)) !== "none") return true;
  return false;
}

/** A set's label and live issue. */
async function setOf(db: PrismaClient, setId: string) {
  const set = await db.documentSet.findUnique({
    where: { id: setId },
    select: {
      id: true,
      name: true,
      planSet: { select: { number: true } },
      documents: { orderBy: { createdAt: "asc" }, take: 1, select: { title: true } },
      workIssueLinks: {
        where: { detachedAt: null },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { workItem: { select: ISSUE_SELECT } },
      },
    },
  });
  if (!set) return null;
  const w = set.workIssueLinks[0]?.workItem;
  return {
    id: set.id,
    label: setLabel({ name: set.name, planNumber: set.planSet?.number ?? null }, set.documents[0]?.title ?? ""),
    issue: w ? toIssue(w) : null,
  };
}

export async function crumbsFor(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
  contextSetId: string | null,
): Promise<Crumb[]> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: {
      title: true,
      setId: true,
      currentVersion: { select: { number: true } },
      workIssueLinks: {
        where: { detachedAt: null },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { workItem: { select: ISSUE_SELECT } },
      },
    },
  });
  if (!doc) return [];
  const title: Crumb = { label: `${doc.title} v${doc.currentVersion?.number ?? 0}`, href: null };
  // Share-link guests (and agents) cannot reach the index.
  if (viewer.kind !== "principal" || (await documentAccess(db, documentId, viewer)) === "none") return [title];
  const trail: Crumb[] = [{ label: "Work", href: "/d/" }];

  // The set whose trail this is: the rail's set when the viewer reads it, else the document's own.
  let set = null;
  if (contextSetId && contextSetId !== doc.setId && (await readsSet(db, contextSetId, viewer))) {
    set = await setOf(db, contextSetId);
  }
  const fromContext = set !== null;
  if (!set && doc.setId) set = await setOf(db, doc.setId);
  const ownIssue = doc.workIssueLinks[0] ? toIssue(doc.workIssueLinks[0].workItem) : null;

  // The project: the set's issue, or its chain's (the chain's issue once it has one), or the document's own issue.
  let issue: LoadedIssue | null = set ? set.issue : ownIssue;
  let firstSetId: string | null = null;
  if (set && !issue) {
    const chain = (await walkChains(db, [set.id])).get(set.id);
    issue = chain?.issue ?? null;
    if (!issue) firstSetId = chain?.firstSetId ?? set.id;
  }

  if (issue) {
    const path = (await rootPaths(db, [issue])).get(issue.workItemId) ?? [issue];
    const root = path[path.length - 1];
    trail.push({ label: issueLabel(root), href: issueHref(root) });
    // The child ticket: the document's own when it has one (and the trail is its own set's), else the set's issue
    // when that is not the root.
    const child =
      !fromContext && ownIssue && ownIssue.workItemId !== root.workItemId
        ? ownIssue
        : issue.workItemId !== root.workItemId
          ? issue
          : null;
    if (child) trail.push({ label: issueLabel(child), href: issueHref(child) });
    else if (set) trail.push({ label: set.label, href: `${issueHref(root)}#stage-${set.id}` });
  } else if (set && firstSetId) {
    const projectHref = workHref(firstSetId);
    if (firstSetId !== set.id) {
      const first = await setOf(db, firstSetId);
      if (first && (await readsSet(db, firstSetId, viewer))) trail.push({ label: first.label, href: projectHref });
    }
    trail.push({ label: set.label, href: `${projectHref}#stage-${set.id}` });
  }
  trail.push(title);
  return trail;
}
