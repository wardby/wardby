/**
 * The work index's tabs (spec §2): Waiting for me, Active (with Gone quiet), Approved (paged) and Archived (paged:
 * docs/states.md Off the board), with filters, search and the issue-key redirect, over the rows loader.ts reads.
 * Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import {
  issueHref,
  loadWork,
  pageByTime,
  type LoadedIssue,
  type LoadedRow,
  type WorkRow,
  type WorkWho,
} from "./loader.js";

export type { WorkRow } from "./loader.js";

export type WorkTab = "waiting" | "active" | "projects" | "approved";

export interface WorkList {
  rows: WorkRow[];
  quiet?: WorkRow[];
  next: string | null;
  /** Rows per tab. `projects` is null here: it is computed only with the Projects list (projects.ts listProjects). */
  counts: WorkCounts;
  /** What the agent and repository filters can offer: from the viewer's readable rows only, never filtered. */
  filters: WorkFilters;
}

/** Rows per tab, and `archived`: the archived documents the Archived tab lists (with the same narrowing). */
export type WorkCounts = Record<Exclude<WorkTab, "projects">, number> & { projects: number | null; archived: number };

/** An archived document on the Archived tab: its set (when it is in one) and whether that whole set is archived. */
export interface ArchivedRow {
  id: string;
  title: string;
  kind: "document" | "design";
  version: number;
  pagePath: string;
  /** Its latest archive (else its last change). */
  archivedAt: Date;
  /** The viewer owns it, so may Unarchive it (review.ts setArchived). */
  canUnarchive: boolean;
  set: { id: string; name: string; wholeSetArchived: boolean } | null;
}

export interface ArchivedList {
  rows: ArchivedRow[];
  next: string | null;
  counts: WorkCounts;
  filters: WorkFilters;
}

export interface WorkFilters {
  agents: { id: string; name: string }[];
  repositories: string[];
}

/**
 * Every agent and repository the filters match on (rows.ts listWork: a row's `agentIds` and `repositories`, all of
 * its readable members), from these rows only, sorted by name.
 */
export function filtersOf(rows: readonly Pick<LoadedRow, "agents" | "repositories">[]): WorkFilters {
  const agents = new Map<string, string>();
  const repositories = new Set<string>();
  for (const r of rows) {
    for (const a of r.agents) agents.set(a.id, a.name);
    for (const repo of r.repositories) repositories.add(repo);
  }
  return {
    agents: [...agents]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    repositories: [...repositories].sort((a, b) => a.localeCompare(b)),
  };
}

/** Gone quiet: an open row with no change for this long (spec D7). */
export const QUIET_MS = 14 * 24 * 60 * 60 * 1000;
/** Approved rows per page (spec §2). */
export const APPROVED_PAGE = 25;
/** Archived documents per page. */
export const ARCHIVED_PAGE = 25;

const JIRA_KEY_QUERY = /^[A-Z][A-Z0-9_]+-\d+$/;
const GITHUB_KEY_QUERY = /^[\w.-]+\/[\w.-]+#\d+$/;

/** A search that is a bare issue key opens that issue's view instead of listing (spec §2 Filters). */
export function issueRedirectFor(q: string): string | null {
  const t = q.trim();
  // Jira keys are stored upper case (issue-links.ts trackedKey), so `proj-123` opens PROJ-123.
  if (JIRA_KEY_QUERY.test(t.toUpperCase())) return issueHref({ provider: "jira", key: t.toUpperCase() });
  if (GITHUB_KEY_QUERY.test(t)) return issueHref({ provider: "github", key: t.toLowerCase() });
  return null;
}

/** The narrowing every tab shares (spec §2 Filters): issue, agent, repository and search over a row's texts. */
type Narrowing = { issue?: { provider: string; key: string }; agentId?: string; repository?: string; q?: string };

function narrowing(opts: Narrowing): (l: LoadedRow) => boolean {
  const q = opts.q?.trim().toLowerCase() ?? "";
  return (l: LoadedRow) => {
    if (opts.issue) {
      const same = (i: LoadedIssue | null) => !!i && i.provider === opts.issue!.provider && i.key === opts.issue!.key;
      if (!same(l.issue) && ![...l.docIssues.values()].some((list) => list.some(same))) return false;
    }
    if (opts.agentId !== undefined && !l.agentIds.includes(opts.agentId)) return false;
    if (opts.repository !== undefined && !l.repositories.includes(opts.repository)) return false;
    if (q) {
      // Titles, set names, and the keys and titles of the row's set-level and document-level issues (spec §2).
      const issues = [...(l.issue ? [l.issue] : []), ...[...l.docIssues.values()].flat()];
      const texts = [
        l.row.title,
        ...l.docs.map((d) => d.title),
        ...issues.flatMap((i) => [i.key, ...(i.title ? [i.title] : [])]),
      ];
      if (!texts.some((t) => t.toLowerCase().includes(q))) return false;
    }
    return true;
  };
}

/** The archived documents of these rows, newest archived first (then by id). */
function archivedRowsOf(rows: readonly LoadedRow[]): ArchivedRow[] {
  return rows
    .flatMap((l) =>
      l.archived.map((a): ArchivedRow => ({
        id: a.doc.id,
        title: a.doc.title,
        kind: a.doc.kind,
        version: a.doc.version,
        pagePath: `/d/${a.doc.id}`,
        archivedAt: a.archivedAt,
        canUnarchive: a.canUnarchive,
        set: l.setId ? { id: l.setId, name: l.row.title, wholeSetArchived: l.row.state.archived } : null,
      })),
    )
    .sort((a, b) => b.archivedAt.getTime() - a.archivedAt.getTime() || a.id.localeCompare(b.id));
}

/**
 * The work index's rows for one tab (spec §2). A `q` that is a bare issue key returns `{ redirect }` to that issue's
 * view. Filters and search narrow the Waiting, Active and Approved rows and counts; `counts.projects` is null (the
 * Projects list carries that count, never filtered: every open project the viewer can see).
 */
export async function listWork(
  db: PrismaClient,
  who: WorkWho,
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
  const t = tabLists(await loadWork(db, who), opts, now);
  const { counts, filters } = t;
  if (opts.tab === "waiting") return { rows: t.waiting, next: null, counts, filters };
  if (opts.tab === "active") return { rows: t.active, quiet: t.quiet, next: null, counts, filters };
  const { page, next } = pageByTime(
    t.approved,
    (r) => r.approvedAt as Date,
    (r) => r.id,
    opts.cursor,
    opts.limit ?? APPROVED_PAGE,
  );
  return { rows: page, next, counts, filters };
}

/**
 * The Archived tab: every archived document the viewer can read, newest archived first, paged; the same narrowing
 * and counts as the other tabs. A bare issue key redirects to its view, as on the other tabs.
 */
export async function listArchived(
  db: PrismaClient,
  who: WorkWho,
  opts: Narrowing & { cursor?: string; limit?: number },
  now: Date = new Date(),
): Promise<ArchivedList | { redirect: string }> {
  if (opts.q) {
    const redirect = issueRedirectFor(opts.q);
    if (redirect) return { redirect };
  }
  const t = tabLists(await loadWork(db, who), opts, now);
  const { page, next } = pageByTime(
    t.archived,
    (r) => r.archivedAt,
    (r) => r.id,
    opts.cursor,
    opts.limit ?? ARCHIVED_PAGE,
  );
  return { rows: page, next, counts: t.counts, filters: t.filters };
}

/** Every tab's rows from one load, narrowed, with the counts (Projects' is null: listProjects computes it). */
function tabLists(loaded: { rows: LoadedRow[] }, opts: Narrowing, now: Date) {
  const narrowedRows = loaded.rows.filter(narrowing(opts));
  const rows = narrowedRows.map((l) => l.row);

  // The tab is the state model's (loader.ts rowState): approved once done, waiting while the viewer has it.
  const open = rows.filter((r) => r.state.tab === "active");
  const fresh = (r: WorkRow) => now.getTime() - r.updatedAt.getTime() < QUIET_MS;
  const byNewest = (a: WorkRow, b: WorkRow) =>
    b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id);
  const active = open.filter(fresh).sort((a, b) => Number(b.state.working) - Number(a.state.working) || byNewest(a, b));
  const quiet = open.filter((r) => !fresh(r)).sort(byNewest);
  const waiting = rows
    .filter((r) => r.state.tab === "waiting")
    .sort((a, b) => (a.askedAt as Date).getTime() - (b.askedAt as Date).getTime() || a.id.localeCompare(b.id));
  const approved = rows.filter((r) => r.state.tab === "approved");
  const archived = archivedRowsOf(narrowedRows);

  // The Projects count needs every project's chains walked: it comes with the Projects list only (listProjects).
  const counts: WorkCounts = {
    waiting: waiting.length,
    active: active.length,
    projects: null,
    approved: approved.length,
    archived: archived.length,
  };
  return { waiting, active, quiet, approved, archived, counts, filters: filtersOf(loaded.rows) };
}
