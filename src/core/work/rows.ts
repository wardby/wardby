/**
 * The work index rows (spec §2): one row per set the viewer can read at least one document of, a document outside a
 * set its own row. Rows start from listDocumentsFor (owned, granted, plan-reachable), so a document the viewer cannot
 * read is never added. Tabs: Waiting for me, Active (with Gone quiet), Approved (paged). Queries are batched per call;
 * nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { atLeast } from "../grants.js";
import { documentAccess, type DocumentAccess } from "../documents/access.js";
import { principalNames } from "../documents/comments.js";
import { listDocumentsFor } from "../documents/list.js";
import { optionGroup } from "../documents/option-family.js";
import { isReviewState } from "../documents/review-state.js";
import { countOpenProjects } from "./projects.js";
import { setState, type DocState, type SetState, type WorkDoc } from "./state.js";
import { workingOnSets, type WorkingMark } from "./working.js";

export type WorkTab = "waiting" | "active" | "projects" | "approved";

export interface WorkRow {
  id: string;
  kind: "set" | "document";
  title: string;
  issue: { provider: string; key: string; title: string | null } | null;
  agentName: string | null;
  state: SetState;
  waitingOn: string;
  updatedAt: Date;
  approvedAt: Date | null;
  documents: {
    id: string;
    title: string;
    kind: "document" | "design";
    state: DocState;
    option: string | null;
    version: number;
    pagePath: string;
  }[];
  rejectedCount: number;
  working: WorkingMark | null;
  ask: "review" | "choose" | null;
  askedAt: Date | null;
}

export interface WorkList {
  rows: WorkRow[];
  quiet?: WorkRow[];
  next: string | null;
  counts: Record<WorkTab, number>;
}

/** How many readable documents the index reads at most (listDocumentsFor's limit); the result says when it was hit. */
export const WORK_DOCUMENT_LIMIT = 5000;
/** Gone quiet: an open row with no change for this long (spec D7). */
export const QUIET_MS = 14 * 24 * 60 * 60 * 1000;
/** Approved rows per page (spec §2). */
export const APPROVED_PAGE = 25;

/** A readable document as the loader keeps it (more than the row shows: placement, owner, reviewers' inputs). */
export interface LoadedDoc {
  id: string;
  title: string;
  kind: "document" | "design";
  state: DocState;
  option: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  ownerId: string;
  agentId: string | null;
  repository: string | null;
  finalApproverId: string | null;
  planSetId: string | null;
  planPath: string | null;
  removedFromPlan: boolean;
}

export interface LoadedIssue {
  workItemId: string;
  provider: string;
  key: string;
  title: string | null;
  parentKey: string | null;
}

/** A row with what projects and filters need besides what it shows. */
export interface LoadedRow {
  row: WorkRow;
  setId: string | null;
  issue: LoadedIssue | null;
  /** Live document-level issues of its readable documents (a story's child ticket), by document id. */
  docIssues: Map<string, LoadedIssue[]>;
  docs: LoadedDoc[];
  routerAgentId: string | null;
  /** The set's creation (a lone document's own). */
  createdAt: Date;
  /** Its first readable document's creation: work order on the issue view. */
  firstDocCreatedAt: Date;
  agentIds: string[];
  repositories: string[];
}

const toState = (s: string): DocState => (isReviewState(s) ? s : "draft");

/** A set's label: its name, a plan's number, else its first document's title. */
export function setLabel(set: { name: string | null; planNumber: number | null }, firstTitle: string): string {
  if (set.name) return set.name;
  if (set.planNumber !== null) return `Plan #${set.planNumber}`;
  return firstTitle;
}

const IN_REVIEW = new Set<DocState>(["in_review", "changes_requested"]);
// review.ts reviewView: the states can.review and can.reject (and so can.choose) allow.
const REVIEWABLE = new Set<DocState>(["in_review", "changes_requested", "approved"]);
const REJECTABLE = new Set<DocState>(["in_review", "changes_requested", "approved"]);

/**
 * review.ts reviewView's can.choose for one document, for a principal: canReject && (approved || canReview). That
 * view computes it inline from a full review read per document, so it is mirrored here for the batch (the force
 * check only matters for an approved document, and an open group has none).
 */
export function canChooseDocument(
  doc: Pick<LoadedDoc, "state" | "planSetId" | "planPath" | "removedFromPlan" | "finalApproverId"> & {
    setId: string | null;
  },
  principalId: string,
  listed: boolean,
  access: DocumentAccess,
): boolean {
  const rejectablePlacement = doc.removedFromPlan
    ? false
    : doc.planSetId !== null
      ? doc.planPath !== null && doc.planPath !== "plan.md"
      : doc.setId !== null;
  const comment = atLeast("document", access, "comment");
  const canReview = listed && REVIEWABLE.has(doc.state) && comment;
  const canReject =
    rejectablePlacement &&
    REJECTABLE.has(doc.state) &&
    (access === "owner" || ((listed || doc.finalApproverId === principalId) && comment));
  return canReject && (doc.state === "approved" || canReview);
}

/** Every row `principalId` can read, with its state, issue, working mark and what it asks of the viewer. */
export async function loadWork(
  db: PrismaClient,
  principalId: string,
): Promise<{ rows: LoadedRow[]; truncated: boolean }> {
  const listed = await listDocumentsFor(db, principalId, { limit: WORK_DOCUMENT_LIMIT });
  const ids = listed.rows.map((r) => r.id);
  if (ids.length === 0) return { rows: [], truncated: listed.truncated };
  const agentNameOf = new Map(listed.rows.map((r) => [r.id, r.agentName]));

  const docs = await db.document.findMany({
    where: { id: { in: ids } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      title: true,
      kind: true,
      reviewState: true,
      option: true,
      setId: true,
      planSetId: true,
      planPath: true,
      removedFromPlan: true,
      createdAt: true,
      updatedAt: true,
      ownerId: true,
      agentId: true,
      repository: true,
      finalApproverId: true,
      currentVersion: { select: { number: true } },
    },
  });
  const setIds = [...new Set(docs.map((d) => d.setId).filter((s): s is string => s !== null))];
  const docIds = docs.map((d) => d.id);

  const [sets, links, working, reviewers, events] = await Promise.all([
    setIds.length
      ? db.documentSet.findMany({
          where: { id: { in: setIds } },
          select: {
            id: true,
            name: true,
            routerAgentId: true,
            createdAt: true,
            updatedAt: true,
            agent: { select: { id: true, name: true } },
            planSet: { select: { number: true, repository: true } },
          },
        })
      : [],
    db.workIssueLink.findMany({
      where: {
        detachedAt: null,
        OR: [...(setIds.length ? [{ setId: { in: setIds } }] : []), { documentId: { in: docIds } }],
      },
      orderBy: { createdAt: "asc" },
      select: {
        setId: true,
        documentId: true,
        workItem: { select: { id: true, provider: true, key: true, title: true, parentKey: true } },
      },
    }),
    workingOnSets(db, setIds),
    db.documentReviewer.findMany({
      where: { documentId: { in: docIds }, principalId: { not: null } },
      select: { documentId: true, principalId: true, verdict: true, versionNumber: true, createdAt: true },
    }),
    db.documentReviewEvent.groupBy({
      by: ["documentId", "kind"],
      where: { documentId: { in: docIds }, kind: { in: ["submitted", "revised", "approved", "force_approved"] } },
      _max: { createdAt: true },
    }),
  ]);

  const setById = new Map(sets.map((s) => [s.id, s]));
  const toIssue = (w: (typeof links)[number]["workItem"]): LoadedIssue => ({
    workItemId: w.id,
    provider: w.provider,
    key: w.key,
    title: w.title,
    parentKey: w.parentKey,
  });
  const setIssue = new Map<string, LoadedIssue>();
  const docIssues = new Map<string, LoadedIssue[]>();
  for (const l of links) {
    if (l.setId) {
      if (!setIssue.has(l.setId)) setIssue.set(l.setId, toIssue(l.workItem));
    } else if (l.documentId) {
      docIssues.set(l.documentId, [...(docIssues.get(l.documentId) ?? []), toIssue(l.workItem)]);
    }
  }
  const lastEvent = new Map<string, Date>();
  const lastApproval = new Map<string, Date>();
  for (const e of events) {
    const at = e._max.createdAt;
    if (!at) continue;
    const map = e.kind === "submitted" || e.kind === "revised" ? lastEvent : lastApproval;
    const prev = map.get(e.documentId);
    if (!prev || at > prev) map.set(e.documentId, at);
  }
  const reviewersOf = new Map<string, typeof reviewers>();
  for (const r of reviewers) reviewersOf.set(r.documentId, [...(reviewersOf.get(r.documentId) ?? []), r]);

  const loadedDocs: (LoadedDoc & { setId: string | null })[] = docs.map((d) => ({
    id: d.id,
    title: d.title,
    kind: d.kind === "design" ? "design" : "document",
    state: toState(d.reviewState),
    option: d.option,
    version: d.currentVersion?.number ?? 0,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    ownerId: d.ownerId,
    agentId: d.agentId,
    repository: d.repository,
    finalApproverId: d.finalApproverId,
    planSetId: d.planSetId,
    planPath: d.planPath,
    removedFromPlan: d.removedFromPlan,
    setId: d.setId,
  }));

  // Group: a set's readable documents are one row; a document outside a set is its own row.
  const groups = new Map<string, typeof loadedDocs>();
  for (const d of loadedDocs) {
    const k = d.setId ? `set:${d.setId}` : `doc:${d.id}`;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }

  // The documents the viewer may choose on need their access (only candidates of open groups the viewer is listed
  // on, or final approver of): asked once each.
  const isListed = (docId: string) => (reviewersOf.get(docId) ?? []).some((r) => r.principalId === principalId);
  const chooseCandidates: string[] = [];
  const openGroups = new Map<string, (typeof loadedDocs)[]>();
  for (const [k, members] of groups) {
    const byGroup = new Map<string, typeof loadedDocs>();
    for (const d of members) {
      if (d.option === null || d.state === "archived") continue;
      const g = optionGroup(d.option);
      byGroup.set(g, [...(byGroup.get(g) ?? []), d]);
    }
    const open: (typeof loadedDocs)[] = [];
    for (const group of byGroup.values()) {
      // As setState's "Choosing": no winner yet, two or more alternatives left, one of them in review.
      if (group.some((d) => d.state === "approved")) continue;
      const candidates = group.filter((d) => d.state !== "rejected");
      if (candidates.length < 2 || !candidates.some((d) => d.state === "in_review")) continue;
      open.push(candidates);
      for (const d of candidates) {
        if (isListed(d.id) || d.finalApproverId === principalId || d.ownerId === principalId) {
          chooseCandidates.push(d.id);
        }
      }
    }
    if (open.length) openGroups.set(k, open);
  }
  const viewer = { kind: "principal" as const, principalId };
  const accessOf = new Map<string, DocumentAccess>(
    await Promise.all(chooseCandidates.map(async (id) => [id, await documentAccess(db, id, viewer)] as const)),
  );

  // Names for "waiting on": pending reviewers, and the owners of drafts and changes-requested documents.
  const nameIds = new Set<string>();
  for (const d of loadedDocs) {
    nameIds.add(d.ownerId);
    for (const r of reviewersOf.get(d.id) ?? []) if (r.principalId) nameIds.add(r.principalId);
  }
  const names = await principalNames(db, [...nameIds]);
  const nameOf = (id: string) => (id === principalId ? "you" : (names.get(id) ?? "Former member"));
  const pendingOn = (d: LoadedDoc) =>
    (reviewersOf.get(d.id) ?? [])
      .filter((r) => r.verdict === "none" || r.versionNumber !== d.version)
      .map((r) => r.principalId as string);
  const askedAtOf = (d: LoadedDoc): Date => {
    const mine = (reviewersOf.get(d.id) ?? []).find((r) => r.principalId === principalId);
    const ev = lastEvent.get(d.id);
    const at = mine?.createdAt ?? ev ?? d.updatedAt;
    return ev && ev > at ? ev : at;
  };

  const out: LoadedRow[] = [];
  for (const [k, members] of groups) {
    const setId = k.startsWith("set:") ? k.slice(4) : null;
    const set = setId ? setById.get(setId) : undefined;
    const first = members[0];
    const workDocs: WorkDoc[] = members.map((d) => ({ ...d, readable: true }));
    const state = setState(workDocs, optionGroup);
    const issue = setId ? (setIssue.get(setId) ?? null) : (docIssues.get(first.id)?.[0] ?? null);

    // What the viewer is asked.
    let ask: WorkRow["ask"] = null;
    let askedAt: Date | null = null;
    const earliest = (at: Date) => {
      if (!askedAt || at < askedAt) askedAt = at;
    };
    for (const group of openGroups.get(k) ?? []) {
      const choosable = group.filter((d) =>
        canChooseDocument(d, principalId, isListed(d.id), accessOf.get(d.id) ?? "none"),
      );
      if (choosable.length === 0) continue;
      ask = "choose";
      for (const d of choosable) earliest(askedAtOf(d));
    }
    for (const d of members) {
      if (!IN_REVIEW.has(d.state)) continue;
      const mine = (reviewersOf.get(d.id) ?? []).find((r) => r.principalId === principalId);
      if (!mine || (mine.verdict !== "none" && mine.versionNumber === d.version)) continue;
      ask ??= "review";
      earliest(askedAtOf(d));
    }

    // Who it waits on.
    let waitingOn = "";
    if (!state.done && !state.archived) {
      const who = new Set<string>();
      if (state.tone === "choose") {
        for (const group of openGroups.get(k) ?? []) {
          for (const d of group) for (const p of pendingOn(d)) who.add(p);
        }
        waitingOn = `choice · ${[...who].map(nameOf).join(", ") || "reviewers"}`;
      } else if (state.tone === "review") {
        for (const d of members) if (d.state === "in_review") for (const p of pendingOn(d)) who.add(p);
        waitingOn = `review · ${[...who].map(nameOf).join(", ") || "reviewers"}`;
      } else {
        const writer = set?.agent.name ?? agentNameOf.get(first.id) ?? nameOf(first.ownerId);
        waitingOn = `${state.tone === "changes" ? "changes" : "draft"} · ${writer}`;
      }
    }

    let updatedAt = members.reduce((a, d) => (d.updatedAt > a ? d.updatedAt : a), first.updatedAt);
    if (set && set.updatedAt > updatedAt) updatedAt = set.updatedAt;
    let approvedAt: Date | null = null;
    if (state.done) {
      for (const d of members) {
        const at = lastApproval.get(d.id);
        if (at && (!approvedAt || at > approvedAt)) approvedAt = at;
      }
      approvedAt ??= updatedAt;
    }

    const visible = members.filter((d) => d.state !== "rejected");
    const row: WorkRow = {
      id: setId ?? first.id,
      kind: setId ? "set" : "document",
      title: set ? setLabel({ name: set.name, planNumber: set.planSet?.number ?? null }, first.title) : first.title,
      issue: issue ? { provider: issue.provider, key: issue.key, title: issue.title } : null,
      agentName: set ? set.agent.name : (agentNameOf.get(first.id) ?? null),
      state,
      waitingOn,
      updatedAt,
      approvedAt,
      documents: [...visible]
        .sort((a, b) => (a.option ?? "").localeCompare(b.option ?? "") || a.createdAt.getTime() - b.createdAt.getTime())
        .map((d) => ({
          id: d.id,
          title: d.title,
          kind: d.kind,
          state: d.state,
          option: d.option,
          version: d.version,
          pagePath: `/d/${d.id}`,
        })),
      rejectedCount: members.length - visible.length,
      working: setId ? (working.get(setId) ?? null) : null,
      ask,
      askedAt,
    };
    out.push({
      row,
      setId,
      issue,
      docIssues: new Map(members.filter((d) => docIssues.has(d.id)).map((d) => [d.id, docIssues.get(d.id)!])),
      docs: members,
      routerAgentId: set?.routerAgentId ?? null,
      createdAt: set?.createdAt ?? first.createdAt,
      firstDocCreatedAt: first.createdAt,
      agentIds: [
        ...new Set([...(set ? [set.agent.id] : []), ...members.flatMap((d) => (d.agentId ? [d.agentId] : []))]),
      ],
      repositories: [
        ...new Set([
          ...(set?.planSet ? [set.planSet.repository] : []),
          ...members.flatMap((d) => (d.repository ? [d.repository] : [])),
        ]),
      ],
    });
  }
  return { rows: out, truncated: listed.truncated };
}

const JIRA_KEY_QUERY = /^[A-Z][A-Z0-9_]+-\d+$/;
const GITHUB_KEY_QUERY = /^[\w.-]+\/[\w.-]+#\d+$/;

/** The issue view's address for an issue (spec §2): `/d/?issue=jira:PROJ-123`, a GitHub key's `/` and `#` encoded. */
export function issueHref(issue: { provider: string; key: string }): string {
  return `/d/?issue=${issue.provider}:${encodeURIComponent(issue.key)}`;
}

/** A search that is a bare issue key opens that issue's view instead of listing (spec §2 Filters). */
export function issueRedirectFor(q: string): string | null {
  const t = q.trim();
  if (JIRA_KEY_QUERY.test(t)) return issueHref({ provider: "jira", key: t });
  if (GITHUB_KEY_QUERY.test(t)) return issueHref({ provider: "github", key: t.toLowerCase() });
  return null;
}

const isLive = (w: WorkingMark | null) => w !== null && w.status !== "failed";

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString("base64url");
}

/** A cursor's time and id, or null when it is not one this module made. */
export function decodeCursor(cursor: string): { at: Date; id: string } | null {
  const raw = Buffer.from(cursor, "base64url").toString("utf8");
  const bar = raw.indexOf("|");
  if (bar < 0) return null;
  const at = new Date(raw.slice(0, bar));
  const id = raw.slice(bar + 1);
  return Number.isNaN(at.getTime()) || !id ? null : { at, id };
}

/** Newest first, then by id: the order Approved (approvedAt) and Projects (updatedAt) page in. */
export function pageByTime<T>(
  items: T[],
  timeOf: (t: T) => Date,
  idOf: (t: T) => string,
  cursor: string | undefined,
  limit: number,
): { page: T[]; next: string | null } {
  const sorted = [...items].sort((a, b) => timeOf(b).getTime() - timeOf(a).getTime() || idOf(a).localeCompare(idOf(b)));
  const c = cursor ? decodeCursor(cursor) : null;
  const after = c
    ? sorted.filter((t) => {
        const ms = timeOf(t).getTime();
        return ms < c.at.getTime() || (ms === c.at.getTime() && idOf(t) > c.id);
      })
    : sorted;
  const page = after.slice(0, limit);
  const last = page[page.length - 1];
  return { page, next: after.length > limit && last ? encodeCursor(timeOf(last), idOf(last)) : null };
}

/**
 * The work index's rows for one tab (spec §2). A `q` that is a bare issue key returns `{ redirect }` to that issue's
 * view. Filters and search narrow every tab's rows and counts; the Projects count is the open projects'.
 */
export async function listWork(
  db: PrismaClient,
  principalId: string,
  opts: {
    tab: Exclude<WorkTab, "projects">;
    issue?: { provider: string; key: string };
    agentId?: string;
    repository?: string;
    q?: string;
    cursor?: string;
    limit?: number;
  },
  now: Date = new Date(),
): Promise<WorkList | { redirect: string }> {
  if (opts.q) {
    const redirect = issueRedirectFor(opts.q);
    if (redirect) return { redirect };
  }
  const loaded = await loadWork(db, principalId);
  const q = opts.q?.trim().toLowerCase() ?? "";
  const matches = (l: LoadedRow) => {
    if (opts.issue) {
      const same = (i: LoadedIssue | null) => !!i && i.provider === opts.issue!.provider && i.key === opts.issue!.key;
      if (!same(l.issue) && ![...l.docIssues.values()].some((list) => list.some(same))) return false;
    }
    if (opts.agentId !== undefined && !l.agentIds.includes(opts.agentId)) return false;
    if (opts.repository !== undefined && !l.repositories.includes(opts.repository)) return false;
    if (q) {
      const texts = [l.row.title, ...l.docs.map((d) => d.title), ...(l.issue ? [l.issue.key] : [])];
      if (!texts.some((t) => t.toLowerCase().includes(q))) return false;
    }
    return true;
  };
  const rows = loaded.rows.filter(matches).map((l) => l.row);

  const open = rows.filter((r) => !r.state.done && !r.state.archived);
  const fresh = (r: WorkRow) => now.getTime() - r.updatedAt.getTime() < QUIET_MS;
  const byNewest = (a: WorkRow, b: WorkRow) =>
    b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id);
  const active = open
    .filter(fresh)
    .sort((a, b) => Number(isLive(b.working)) - Number(isLive(a.working)) || byNewest(a, b));
  const quiet = open.filter((r) => !fresh(r)).sort(byNewest);
  const waiting = rows
    .filter((r) => r.ask !== null && !r.state.archived)
    .sort((a, b) => (a.askedAt as Date).getTime() - (b.askedAt as Date).getTime() || a.id.localeCompare(b.id));
  const approved = rows.filter((r) => r.state.done);

  const counts: Record<WorkTab, number> = {
    waiting: waiting.length,
    active: active.length,
    projects: await countOpenProjects(db, loaded.rows),
    approved: approved.length,
  };
  if (opts.tab === "waiting") return { rows: waiting, next: null, counts };
  if (opts.tab === "active") return { rows: active, quiet, next: null, counts };
  const { page, next } = pageByTime(
    approved,
    (r) => r.approvedAt as Date,
    (r) => r.id,
    opts.cursor,
    opts.limit ?? APPROVED_PAGE,
  );
  return { rows: page, next, counts };
}
