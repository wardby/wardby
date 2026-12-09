/**
 * The breadcrumb trail of a document or design page (spec §2b), worked out on the server from the same project and
 * set rules as the index: Work / project / set (or child ticket) / title. A share-link guest gets the plain title.
 * Each crumb shows only what the viewer may see: the project when they can read the document, the set when they can
 * read one of its documents.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "../documents/access.js";
import { rootPaths, walkChains, workHref } from "./chains.js";
import { briefFeatureNameOf } from "./feature-names.js";
import { readableSetName } from "./stage-title.js";
import { issueHref, SET_LABEL_PLAN_SELECT, setLabelOf, type LoadedIssue } from "./loader.js";

export interface Crumb {
  label: string;
  href: string | null;
  /** The project page the document is a stage of, ended work's Reopen project (#721 R15 1.4): on one crumb at most. */
  projectHref?: string;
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
      stage: true,
      planSet: { select: SET_LABEL_PLAN_SELECT },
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
    // The breadcrumb is for people: a set slug reads as words (#721 D1).
    label: readableSetName(setLabelOf(set, firstTitle)),
    stage: set.stage,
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

  // The set whose trail this is: the document's own, as its rail is (#721 R16 P10: an overview reached back from a
  // later stage names its own stage, not the one the reader came from); for a document in no set (a brief, a plain
  // input), the rail's set when the viewer reads it.
  let set = contextSetId && !doc.setId ? await readableSet(db, contextSetId, viewer) : null;
  const fromContext = set !== null;
  if (!set && doc.setId) set = await readableSet(db, doc.setId, viewer);
  const ownIssue = doc.workIssueLinks[0] ? toIssue(doc.workIssueLinks[0].workItem) : null;

  // The project: the set's issue, or its chain's (the chain's issue once it has one), or the document's own issue.
  let issue: LoadedIssue | null = set ? set.issue : ownIssue;
  let firstSetId: string | null = null;
  if (set && !issue) {
    const chain = (await walkChains(db, [set.id])).get(set.id);
    issue = chain?.issue ?? null;
    if (!issue) firstSetId = chain?.firstSetId ?? set.id;
  }
  // A document with its own issue in a set that has none (nor its chain): its own issue's trail.
  const ownTrail = !issue && !fromContext && ownIssue !== null;
  if (ownTrail) {
    issue = ownIssue;
    firstSetId = null;
  }

  if (issue) {
    const path = (await rootPaths(db, [issue])).get(issue.workItemId) ?? [issue];
    const root = path[path.length - 1];
    // The project the set is a stage of: its own issue (a child ticket's page for a child's set). Not the document's
    // own issue, nor the rail's set's.
    trail.push({
      label: issueLabel(root),
      href: issueHref(root),
      ...(set && !ownTrail && !fromContext ? { projectHref: issueHref(issue) } : {}),
    });
    // The child ticket: the document's own when it has one (and the trail is its own set's), else the set's issue
    // when that is not the root.
    const child =
      !fromContext && ownIssue && ownIssue.workItemId !== root.workItemId
        ? ownIssue
        : issue.workItemId !== root.workItemId
          ? issue
          : null;
    if (child) trail.push({ label: issueLabel(child), href: issueHref(child) });
    // The set is a stage of the project only when the project is the set's (not the document's own issue).
    else if (set && !ownTrail) trail.push({ label: set.label, href: `${issueHref(root)}#stage-${set.id}` });
  } else if (set && firstSetId) {
    const projectHref = workHref(firstSetId);
    // Work started from a brief the viewer reads is named after it (#721 proposal 1), and its sets by their stage:
    // never the set's slug.
    const feature = await briefFeatureNameOf(db, set.id, viewer);
    let named = feature !== null;
    if (feature) trail.push({ label: feature, href: projectHref });
    else if (firstSetId !== set.id) {
      const first = await readableSet(db, firstSetId, viewer);
      if (first) trail.push({ label: first.label, href: projectHref });
      named = first !== null;
    }
    // With the work named by a crumb before it, the stage crumb is the stage's name ("Critique"): two set names that
    // share their words would be cut to "…" and "…critique" (#721 D-R16-6).
    trail.push({
      label: named && set.stage ? set.stage : set.label,
      href: `${projectHref}#stage-${set.id}`,
      ...(fromContext ? {} : { projectHref }),
    });
  }
  trail.push(title);
  return trail;
}
