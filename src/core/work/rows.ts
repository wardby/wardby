/**
 * The work index's tabs (spec §2): Waiting for me, Active (with Gone quiet) and Approved (paged), with filters, search
 * and the issue-key redirect, over the rows loader.ts reads. Nothing here logs.
 */
import { isEndedWork } from "../documents/review-state.js";
import { DEFAULT_WAITING_SORT, sortWaiting, type WaitingSort } from "./waiting-sort.js";
import type { PrismaClient } from "#prisma";
import {
  inProgress,
  issueHref,
  loadWork,
  pageByTime,
  type LoadedIssue,
  type LoadedRow,
  type WorkRow,
  type WorkWho,
  workViewer,
} from "./loader.js";
import type { WorkingMark } from "./working.js";
import { heldWrapUps, movingFeatures, stopEndingSets } from "./projects.js";
import { ownBriefs } from "./briefs.js";
import { lateVerdictAsks } from "./late-verdicts.js";
import { heldAsks } from "./held.js";
import { documentHolds } from "../documents/hold.js";
import { usuallyNextOfSets } from "../documents/state-facts.js";
import { nextStageExpected } from "./state.js";
import {
  type HeldAsk,
  landsOnWaiting,
  type LateVerdictAsk,
  waitingCount,
  type WaitingSummary,
} from "./waiting-summary-text.js";
import type { Cipher } from "../documents/review.js";
import { readableSetName } from "./stage-title.js";

export type { WorkRow } from "./loader.js";

export type WorkTab = "waiting" | "active" | "projects" | "approved";

export interface WorkList {
  rows: WorkRow[];
  quiet?: WorkRow[];
  /** Done tab only: stopped work (#721), newest change first; it is in no other list. */
  stopped?: WorkRow[];
  next: string | null;
  /** Rows per tab. `projects` is null here: it is computed only with the Projects list (projects.ts listProjects). */
  counts: WorkCounts;
  /** What the agent and repository filters can offer: from the viewer's readable rows only, never filtered. */
  filters: WorkFilters;
  /**
   * Waiting for me only (#721 X): the top line's counts and the two quiet sections, from the same rows as the list:
   * `summary.needs` is `rows.length`, and `counts.waiting` is waitingCount(summary): the rows plus the briefs, late
   * verdict changes and documents on hold it lists (#721 E1).
   */
  summary?: WaitingSummary;
}

export type WorkCounts = Record<Exclude<WorkTab, "projects">, number> & {
  projects: number | null;
  /** Stopped work, shown under the Done tab's Stopped fold. */
  stopped: number;
};

export interface WorkFilters {
  agents: { id: string; name: string }[];
  repositories: string[];
  /** The loop labels set on any readable document (labels.ts), sorted; the label filter's options. */
  labels: string[];
}

/**
 * Every agent and repository the filters match on (rows.ts listWork: a row's `agentIds` and `repositories`, all of
 * its readable members), from these rows only, sorted by name.
 */
export function filtersOf(rows: readonly Pick<LoadedRow, "agents" | "repositories" | "docs">[]): WorkFilters {
  const agents = new Map<string, string>();
  const repositories = new Set<string>();
  const labels = new Map<string, string>();
  for (const r of rows) {
    for (const a of r.agents) agents.set(a.id, a.name);
    for (const repo of r.repositories) repositories.add(repo);
    for (const d of r.docs)
      if (d.label !== null && !labels.has(d.label.toLowerCase())) labels.set(d.label.toLowerCase(), d.label);
  }
  return {
    agents: [...agents]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    repositories: [...repositories].sort((a, b) => a.localeCompare(b)),
    labels: [...labels.values()].sort((a, b) => a.localeCompare(b)),
  };
}

/** Gone quiet: an open row with no change for this long (spec D7). */
export const QUIET_MS = 14 * 24 * 60 * 60 * 1000;
/** How long stopped work stays open on Done before it moves into the Stopped fold (#721 R6-4). */
export const JUST_ENDED_MS = 24 * 60 * 60 * 1000;
/** Approved rows per page (spec §2). */
export const APPROVED_PAGE = 25;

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

const isLive = (w: WorkingMark | null) => w !== null && w.status !== "failed";

/**
 * The work index's rows for one tab (spec §2). A `q` that is a bare issue key returns `{ redirect }` to that issue's
 * view. Filters and search narrow the Waiting, Active and Approved rows and counts; `counts.projects` is null (the
 * Projects list carries that count, never filtered: every open project the viewer can see).
 */
type ListOpts = {
  tab: Exclude<WorkTab, "projects">;
  issue?: { provider: string; key: string };
  agentId?: string;
  repository?: string;
  /** A loop label name (labels.ts), matched ignoring case against the label set on any readable document of a row. */
  label?: string;
  q?: string;
  cursor?: string;
  limit?: number;
  /** Redacts each row's park reason on read (park-reason.ts); without one every reason is null. */
  cipher?: Cipher;
  /** Waiting for me's order (waiting-sort.ts); newest first when absent. The other tabs ignore it. */
  sort?: WaitingSort;
};

export async function listWork(
  db: PrismaClient,
  who: WorkWho,
  opts: ListOpts,
  now: Date = new Date(),
): Promise<WorkList | { redirect: string }> {
  if (opts.q) {
    const redirect = issueRedirectFor(opts.q);
    if (redirect) return { redirect };
  }
  // Waiting for others is read only for Waiting for me (its router lookups cost; no other tab shows it).
  const loaded = await loadWork(db, who, opts.cipher, { reviewed: opts.tab === "waiting" });
  return tabList(db, who, loaded.rows, opts, now);
}

/**
 * The index's first tab, from one load: Waiting for me when it has something to show (landsOnWaiting: a row asking
 * the viewer, or a feature or a verdict of theirs moving on), else Active. Landing on Active means the summary was
 * empty, so nothing built for it is lost.
 */
export async function indexLanding(
  db: PrismaClient,
  who: WorkWho,
  cipher?: Cipher,
  now: Date = new Date(),
): Promise<{ tab: "waiting" | "active"; list: WorkList }> {
  const loaded = await loadWork(db, who, cipher, { reviewed: true });
  // The waiting summary is built even when it decides against Waiting for me: that answer needs it, and an empty one
  // is cheap (movingFeatures walks no projects without a row of the viewer's that asks nothing of them).
  const waiting = await tabList(db, who, loaded.rows, { tab: "waiting", cipher }, now);
  if (landsOnWaiting(waiting)) return { tab: "waiting", list: waiting };
  return { tab: "active", list: await tabList(db, who, loaded.rows, { tab: "active", cipher }, now) };
}

/** One tab's list from loaded rows (listWork after its load). */
async function tabList(
  db: PrismaClient,
  who: WorkWho,
  loadedRows: LoadedRow[],
  opts: ListOpts,
  now: Date,
): Promise<WorkList> {
  const loaded = { rows: loadedRows };
  const q = opts.q?.trim().toLowerCase() ?? "";
  const matches = (l: LoadedRow) => {
    if (opts.issue) {
      const same = (i: LoadedIssue | null) => !!i && i.provider === opts.issue!.provider && i.key === opts.issue!.key;
      if (!same(l.issue) && ![...l.docIssues.values()].some((list) => list.some(same))) return false;
    }
    if (opts.agentId !== undefined && !l.agentIds.includes(opts.agentId)) return false;
    if (opts.repository !== undefined && !l.repositories.includes(opts.repository)) return false;
    if (opts.label !== undefined) {
      const wanted = opts.label.trim().toLowerCase();
      if (!l.docs.some((d) => d.label !== null && d.label.toLowerCase() === wanted)) return false;
    }
    if (q) {
      // Titles, set names, and the keys and titles of the row's set-level and document-level issues (spec §2).
      const issues = [...(l.issue ? [l.issue] : []), ...[...l.docIssues.values()].flat()];
      const texts = [
        l.row.title,
        // The feature it is part of, named after its brief (#721 R6-4): what the row's link leads with.
        ...(l.row.feature ? [l.row.feature] : []),
        ...l.docs.map((d) => d.title),
        ...issues.flatMap((i) => [i.key, ...(i.title ? [i.title] : [])]),
      ];
      // A set's name shows as words on the page (#721 D1): a search typed as the shown words matches its slug too.
      if (!texts.some((t) => t.toLowerCase().includes(q) || readableSetName(t).toLowerCase().includes(q))) return false;
    }
    return true;
  };
  const rows = loaded.rows.filter(matches).map((l) => l.row);

  // Stopped work has ended (#721): it leaves Waiting for me and Active for the Done tab's Stopped fold. Parked work
  // only pauses, and stays where it is.
  // Marked done (#721 recovery 4) has ended too: Done, in the same fold.
  const isStopped = (r: WorkRow) => isEndedWork(r.workState);
  // Just stopped or finished (#721 R6-4): open on Done for a day, never folded away the moment it ends; marked done
  // (Finished) work is open on Done always, as finished work is. The Stopped fold keeps older stopped work.
  const justEnded = (r: WorkRow) =>
    isStopped(r) &&
    !r.state.archived &&
    !r.state.done &&
    (r.workState === "completed" || now.getTime() - r.updatedAt.getTime() < JUST_ENDED_MS);
  // Done work with an agent at work on it now (its router deciding what starts next, or the agent it started), or a
  // finished brief still with its router, is in progress (#721 K1): Active, never Done, until that run ends.
  const done = (r: WorkRow) => r.state.done && !inProgress(r);
  const open = rows.filter((r) => !done(r) && !r.state.archived && !isStopped(r));
  const stopped = rows.filter((r) => isStopped(r) && !r.state.archived && !r.state.done && !justEnded(r));
  const fresh = (r: WorkRow) => now.getTime() - r.updatedAt.getTime() < QUIET_MS;
  const byNewest = (a: WorkRow, b: WorkRow) =>
    b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id);
  const active = open
    .filter(fresh)
    .sort((a, b) => Number(isLive(b.working)) - Number(isLive(a.working)) || byNewest(a, b));
  const quiet = open.filter((r) => !fresh(r)).sort(byNewest);
  // Review order is shown on Waiting for me only: the other tabs count these rows, they do not list them.
  const asking = rows.filter((r) => r.ask !== null && !r.state.archived && !isStopped(r));
  const waiting = sortWaiting(
    opts.tab === "waiting" ? await withReviewOrder(db, asking) : asking,
    opts.sort ?? DEFAULT_WAITING_SORT,
  );
  // Done's list pages on approvedAt: ended work not closed by its reviewers is filed at its last change.
  const approved = [
    ...rows.filter(done),
    ...rows.filter(justEnded).map((r) => (r.approvedAt ? r : { ...r, approvedAt: r.updatedAt })),
  ];

  // What else asks the viewer (their briefs, late verdict changes, their documents on hold): counted with the rows in
  // the Waiting for me badge on every tab, as the top line counts them (#721 E1: one count, waitingCount). Waiting for
  // me builds each ask; the other tabs only count them (waitingAskCounts: no secrets read, no per-item checks).
  const shown = loaded.rows.filter(matches);
  const principalId = workViewer(who).principalId;
  const asks = opts.tab === "waiting" ? await waitingAsks(db, principalId, shown, opts.cipher, now) : null;
  const askCounts = asks
    ? { briefs: asks.briefs.asks, lateVerdicts: asks.lateVerdicts, held: asks.held }
    : await waitingAskCounts(db, principalId, shown, now);
  // The Projects count needs every project's chains walked: it comes with the Projects list only (listProjects).
  const counts: WorkCounts = {
    waiting: waitingCount({ needs: waiting.length, ...askCounts }),
    active: active.length,
    projects: null,
    approved: approved.length,
    stopped: stopped.length,
  };
  const filters = filtersOf(loaded.rows);
  // A Stop that ends its project says so (#721 R15 1.4, D7): only rows that offer Stop need the projects walked.
  const stoppable = (r: WorkRow) => r.kind === "set" && r.canHold && !r.workState && !r.state.done && !r.state.archived;
  const listed = asks ? waiting : opts.tab === "active" ? [...active, ...quiet] : [];
  const ending = listed.some(stoppable) ? await stopEndingSets(db, loadedRows) : new Set<string>();
  const marked = (list: WorkRow[]) =>
    ending.size
      ? list.map((r) => (ending.has(r.id) && stoppable(r) ? { ...r, stopEndsProject: true as const } : r))
      : list;
  if (asks) {
    return {
      rows: marked(waiting),
      next: null,
      counts,
      filters,
      summary: await waitingSummary(db, principalId, waiting, shown, asks, opts.cipher),
    };
  }
  if (opts.tab === "active") return { rows: marked(active), quiet: marked(quiet), next: null, counts, filters };
  const { page, next } = pageByTime(
    approved,
    (r) => r.approvedAt as Date,
    (r) => r.id,
    opts.cursor,
    opts.limit ?? APPROVED_PAGE,
  );
  // The Stopped fold comes whole with the first page: stopped work is rare, and it is never paged with the done rows.
  return { rows: page, next, counts, filters, ...(opts.cursor ? {} : { stopped: stopped.sort(byNewest) }) };
}

/**
 * Waiting for me's summary (#721 X) from the tab's own rows: what needs the viewer (the list itself), the newest of it,
 * the viewer's features moving on without them, and their verdicts waiting for others (stopped and archived work left
 * out). Newest first in both sections.
 */
async function waitingSummary(
  db: PrismaClient,
  principalId: string,
  waiting: WorkRow[],
  shown: LoadedRow[],
  asks: WaitingAsks,
  cipher: Cipher | undefined,
): Promise<WaitingSummary> {
  const newestRow = waiting.reduce<WorkRow | null>(
    (a, r) => (r.askedAt && (!a || (a.askedAt as Date) < r.askedAt) ? r : a),
    null,
  );
  const briefs = asks.briefs;
  const reviewedRows = shown.filter(
    (l) => !l.row.state.archived && !isEndedWork(l.row.workState) && l.reviewedByMe.length > 0,
  );
  // "Usually next in this loop: X." on each, as the review panel and review_document say it (#721 change 7 item 7):
  // redacted against the router's secret values, none without a cipher (state-facts.ts usuallyNextOfSets).
  const usuallyNext = await usuallyNextOfSets(
    db,
    reviewedRows.flatMap((l) => (l.setId ? [l.setId] : [])),
    cipher,
  );
  const reviewed = reviewedRows
    .flatMap((l) => {
      const next = l.setId ? (usuallyNext.get(l.setId) ?? null) : null;
      // Only while a next stage can follow (SC7): never on a row that was sent back (P2).
      return l.reviewedByMe.map((r) =>
        next && nextStageExpected({ changesRequested: r.requestedBy.length > 0 || r.verdict === "changes_requested" })
          ? { ...r, usuallyNext: next }
          : r,
      );
    })
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.documentId.localeCompare(b.documentId));
  return {
    needs: waiting.length,
    newest:
      newestRow && newestRow.askedAt
        ? {
            // The document that asks, as the row leads with it; the row's title when it names none.
            title: newestRow.documents.find((d) => d.asksYou)?.title ?? newestRow.title,
            askedAt: newestRow.askedAt,
          }
        : null,
    briefs: briefs.asks,
    // Late verdict changes on inputs of documents the viewer owns, or of inputs they own (#721 recovery 2). A change
    // to request changes that put its document on hold is that hold's cause: one notice, not two.
    lateVerdicts: asks.lateVerdicts,
    // The viewer's documents on hold (#721 hold and rerun): its owner decides. Each carries its project's Mark project
    // done (#721 R16 4.6): the feature card gives way to it while it is on hold.
    held: await withWrapUps(db, shown, principalId, asks.held),
    // A finished brief still with its router is a feature already, before its first stage's set exists.
    moving: [...briefs.moving, ...(await movingFeatures(db, shown, principalId))].sort(
      (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id),
    ),
    reviewed,
    // Reviews the viewer still owed when someone else stopped or finished their work (#721 R6-4): told, not counted.
    closed: shown
      .flatMap((l) => l.closedForMe)
      .sort((a, b) => b.closedAt.getTime() - a.closedAt.getTime() || a.documentId.localeCompare(b.documentId)),
  };
}

/** The held asks, each with its project's wrap-up when the viewer may mark that project done (projects.ts). */
async function withWrapUps(
  db: PrismaClient,
  shown: LoadedRow[],
  principalId: string,
  held: HeldAsk[],
): Promise<HeldAsk[]> {
  const wraps = await heldWrapUps(db, shown, principalId, held);
  return held.map((a) => {
    const w = wraps.get(a.documentId);
    return w && w.complete ? { ...a, ...w, complete: w.complete } : a;
  });
}

/**
 * Review order (#721 E3): a waiting row whose asking document was written from another waiting row's asking document
 * (that document is one of its current version's inputs) carries `after`, the input, so it is listed after it with
 * "Do this after <input title>.". Display only: who is asked, and the verdict rules, are unchanged.
 */
async function withReviewOrder(db: PrismaClient, waiting: WorkRow[]): Promise<WorkRow[]> {
  if (waiting.length < 2) return waiting;
  const rowOfDoc = new Map<string, WorkRow>();
  for (const r of waiting) for (const d of r.documents) if (d.asksYou) rowOfDoc.set(d.id, r);
  if (rowOfDoc.size < 2) return waiting;
  const docs = await db.document.findMany({
    where: { id: { in: [...rowOfDoc.keys()] } },
    select: { id: true, currentVersion: { select: { inputVersions: true } } },
  });
  const afterOf = new Map<string, NonNullable<WorkRow["after"]>>();
  for (const d of docs) {
    const row = rowOfDoc.get(d.id)!;
    if (afterOf.has(row.id)) continue;
    const iv = d.currentVersion?.inputVersions;
    const inputs = iv && typeof iv === "object" && !Array.isArray(iv) ? Object.keys(iv) : [];
    for (const inputId of inputs) {
      const inputRow = rowOfDoc.get(inputId);
      if (!inputRow || inputRow.id === row.id) continue;
      const input = inputRow.documents.find((x) => x.id === inputId)!;
      afterOf.set(row.id, { rowId: inputRow.id, documentId: input.id, title: input.title, pagePath: input.pagePath });
      break;
    }
  }
  return afterOf.size ? waiting.map((r) => (afterOf.has(r.id) ? { ...r, after: afterOf.get(r.id)! } : r)) : waiting;
}

/** What asks the viewer besides the waiting rows: their own briefs, late verdict changes and documents on hold. */
interface WaitingAsks {
  briefs: Awaited<ReturnType<typeof ownBriefs>>;
  lateVerdicts: LateVerdictAsk[];
  held: HeldAsk[];
}

async function waitingAsks(
  db: PrismaClient,
  principalId: string,
  shown: LoadedRow[],
  cipher: Cipher | undefined,
  now: Date,
): Promise<WaitingAsks> {
  const [briefs, lateVerdicts, held] = await Promise.all([
    ownBriefs(db, shown, principalId, cipher, now),
    // A change to request changes that put its document on hold is that hold's cause: one notice, not two.
    lateVerdictAsks(db, principalId, now).then((asks) => withoutHeld(db, asks)),
    heldAsks(db, shown, principalId),
  ]);
  return { briefs, lateVerdicts, held };
}

/**
 * What waitingAsks would list, for the Waiting for me count on the other tabs (#721 E1): the same asks, each built only
 * as far as deciding it counts. The briefs without a cipher (their next stage, read from the router's secrets, is
 * display only), the late verdict changes without their send checks, and the viewer's documents on hold from the
 * loaded rows (on hold, not being rewritten: the documents heldAsks lists).
 */
async function waitingAskCounts(
  db: PrismaClient,
  principalId: string,
  shown: LoadedRow[],
  now: Date,
): Promise<{ briefs: readonly unknown[]; lateVerdicts: readonly unknown[]; held: readonly unknown[] }> {
  const [briefs, lateVerdicts] = await Promise.all([
    ownBriefs(db, shown, principalId, undefined, now),
    lateVerdictAsks(db, principalId, now, { sendChecks: false }).then((asks) => withoutHeld(db, asks)),
  ]);
  const held = shown.flatMap((l) =>
    l.row.documents.filter(
      (d) => d.onHold && !d.holdRewriting && l.docs.some((x) => x.id === d.id && x.ownerId === principalId),
    ),
  );
  return { briefs: briefs.asks, lateVerdicts, held };
}

/** Late verdict changes, less those to request changes whose document is on hold (the hold says it). */
async function withoutHeld(db: PrismaClient, asks: LateVerdictAsk[]): Promise<LateVerdictAsk[]> {
  const toChanges = asks.filter((a) => a.changedTo === "changes_requested");
  if (toChanges.length === 0) return asks;
  const held = await documentHolds(db, [...new Set(toChanges.map((a) => a.documentId))]);
  return asks.filter((a) => !(a.changedTo === "changes_requested" && held.has(a.documentId)));
}
