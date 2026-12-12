/**
 * The breadcrumb trail of a document or design page (spec §2b), worked out on the server from the same project and
 * set rules as the index: Work / project / set / title, the project read from the stored Project and Stage rows (a
 * loose set sits under its own issue, if any). A share-link guest gets the plain title.
 * Each crumb shows only what the viewer may see: the project when they can read the document, the set when they can
 * read one of its documents.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "../documents/access.js";
import { issueHref, setLabel, type LoadedIssue } from "./loader.js";
import { projectHref } from "./projects.js";

/** A loose set's own view. */
const workHref = (setId: string) => `/d/?work=${encodeURIComponent(setId)}`;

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

/**
 * A set as the viewer sees it, or null when they read none of its documents: its label (name, plan number, else the
 * title of the first document the viewer can read, never one they cannot) and its live issue.
 */
async function readableSet(db: PrismaClient, setId: string, viewer: Viewer) {
  const set = await db.documentSet.findUnique({
    where: { id: setId },
    select: {
      id: true,
      name: true,
      planSet: { select: { number: true } },
      documents: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], select: { id: true, title: true } },
      workIssueLinks: {
        where: { detachedAt: null },
        orderBy: { createdAt: "asc" },
        take: 1,
        select: { workItem: { select: ISSUE_SELECT } },
      },
    },
  });
  if (!set) return null;
  let firstTitle: string | null = null;
  for (const d of set.documents) {
    if ((await documentAccess(db, d.id, viewer)) !== "none") {
      firstTitle = d.title;
      break;
    }
  }
  if (firstTitle === null) return null;
  const w = set.workIssueLinks[0]?.workItem;
  return {
    id: set.id,
    label: setLabel({ name: set.name, planNumber: set.planSet?.number ?? null }, firstTitle),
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
  let set = contextSetId && contextSetId !== doc.setId ? await readableSet(db, contextSetId, viewer) : null;
  const fromContext = set !== null;
  if (!set && doc.setId) set = await readableSet(db, doc.setId, viewer);
  // A document in no set that is a project's stage carries the project's issue (its own link was settled into it).
  const stagedIssue = !doc.setId
    ? (
        await db.stage.findUnique({
          where: { currentDocumentId: documentId },
          select: { project: { select: { workItem: { select: ISSUE_SELECT } } } },
        })
      )?.project.workItem
    : null;
  const ownIssue = stagedIssue
    ? toIssue(stagedIssue)
    : doc.workIssueLinks[0]
      ? toIssue(doc.workIssueLinks[0].workItem)
      : null;

  // The project (spec section 9): set -> stage -> stored project. A loose set is its own crumb, under its issue when it
  // has one; otherwise a document's own issue gives the trail. Nothing is inferred from links or issue parents.
  const stage = set
    ? await db.stage.findUnique({
        where: { setId: set.id },
        select: {
          project: {
            select: {
              id: true,
              workItem: { select: ISSUE_SELECT },
              stages: { orderBy: { position: "asc" }, take: 1, select: { label: true, setId: true } },
            },
          },
        },
      })
    : null;
  if (set && stage) {
    const p = stage.project;
    const first = p.stages[0];
    const issue = p.workItem ? toIssue(p.workItem) : null;
    const projectUrl = issue ? issueHref(issue) : projectHref(p.id);
    // A project with no issue is named after its first stage's set, which shows once when it is this set.
    if (issue) trail.push({ label: issueLabel(issue), href: projectUrl });
    else if (first && first.setId !== set.id) {
      // A first stage the viewer cannot read keeps its name to itself: the crumb then just says "Project".
      const firstSet = first.setId ? await readableSet(db, first.setId, viewer) : null;
      trail.push({ label: firstSet?.label ?? "Project", href: projectUrl });
    }
    trail.push({ label: set.label, href: `${projectUrl}#stage-${set.id}` });
  } else if (set && (set.issue || fromContext || !ownIssue)) {
    const base = set.issue ? issueHref(set.issue) : workHref(set.id);
    if (set.issue) trail.push({ label: issueLabel(set.issue), href: base });
    trail.push({ label: set.label, href: `${base}#stage-${set.id}` });
  } else if (ownIssue) {
    trail.push({ label: issueLabel(ownIssue), href: issueHref(ownIssue) });
  }
  trail.push(title);
  return trail;
}
