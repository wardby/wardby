/**
 * The work index's shared loader (spec §2): every row a principal can read, one per set they can read at least one
 * document of, a document outside a set its own row. Rows start from listDocumentsFor (owned, granted,
 * plan-reachable), so a document the viewer cannot read is never added. rows.ts (tabs), projects.ts and crumbs.ts read
 * it. Queries are batched per call; nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { actsForOwner, atLeast, type Acting } from "../grants.js";
import { documentAccess, type DocumentAccess } from "../documents/access.js";
import { archiveBlocks } from "../documents/archive-guard.js";
import { listDocumentsFor } from "../documents/list.js";
import { optionGroup } from "../documents/option-family.js";
import { rejectablePlacement } from "../documents/review.js";
import { isReviewState } from "../documents/review-state.js";
import { liveAgentWhere } from "../live-agent.js";
import { loadDocumentStages, loadSetStages, placementIn, readableFacts, type LoadedStage } from "../states/load.js";
import { actionsFor, stageView, waitsOn } from "../states/model.js";
import { documentListWords, stageWords } from "../states/words.js";
import type { DocState, RowState } from "./state.js";
import { COUNTED_LINK } from "./project-issue.js";
import { workingOnSets, type WorkingMark } from "./working.js";

const ISSUE_FIELDS = { id: true, provider: true, key: true, title: true, parentKey: true, url: true } as const;

/**
 * Who reads the index, as the document page has them (web/context.ts resolveContext's viewer; MCP `ctx.actsFor`):
 * `actsFor` is every principal the person acts for (their own and their Teams', teams/standing.ts), which decides what
 * they read and own (listDocumentsFor, documentAccess); `principalId` is the person, which decides what is theirs
 * alone (an asked reviewer, a verdict, the final approver, Recently opened), as review.ts reviewView has it.
 */
export interface WorkViewer {
  principalId: string;
  actsFor: readonly string[];
}

/** A viewer, or a bare principal id: a person in no Team (and the block writer's agent owner). */
export type WorkWho = WorkViewer | string;

export type { RowState } from "./state.js";

export function workViewer(who: WorkWho): WorkViewer {
  return typeof who === "string" ? { principalId: who, actsFor: [who] } : who;
}

/** The viewer from a person's id and the principals they act for (absent: just them). */
export function workViewerOf(principalId: string, actsFor: readonly string[] | undefined): WorkViewer {
  return { principalId, actsFor: actsFor && actsFor.length > 0 ? actsFor : [principalId] };
}

/** documentAccess's viewer for this person: a member's web session or MCP caller, never a share link or operator. */
export function accessViewer(v: WorkViewer) {
  return { kind: "principal" as const, principalId: v.principalId, actsFor: v.actsFor };
}

/** The names of the live (not soft-deleted, live-agent.ts) agents among `ids`. */
export async function liveAgentNames(
  db: Pick<PrismaClient, "agent">,
  ids: readonly (string | null)[],
): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  const rows = await db.agent.findMany({
    where: liveAgentWhere({ id: { in: wanted } }),
    select: { id: true, name: true },
  });
  return new Map(rows.map((a) => [a.id, a.name]));
}

export interface WorkRow {
  id: string;
  kind: "set" | "document";
  title: string;
  /**
   * The row's set-level (or, for a document row, document-level) issue; `workItemId` is what Detach names, `url` the
   * tracker's own page (as the tracker gave it; the page links it only when it is http(s)). `title` and `url` are
   * tracker text, not redacted by exact value (a written-down exception: see projects.ts ProjectRow).
   */
  issue: { workItemId: string; provider: string; key: string; title: string | null; url: string | null } | null;
  /** The owning agent (the set's, else the document's); null when it has none or it was deleted. */
  agentId: string | null;
  agentName: string | null;
  /** The repository the work is for, where known (a plan set's, else the first readable document's). */
  repository: string | null;
  state: RowState;
  updatedAt: Date;
  approvedAt: Date | null;
  documents: {
    id: string;
    title: string;
    kind: "document" | "design";
    state: DocState;
    /** Its state words (states/words.ts documentListWords), display text for the page; MCP strips it. */
    words: string;
    option: string | null;
    version: number;
    pagePath: string;
    /**
     * The row actions (computed as the document page's Review tab offers them, review.ts reviewView): Approve
     * v<version> (an asked reviewer who has not approved the current version); Open to review (they could request
     * changes or reject there); Choose… (an option of a stage that offers the viewer Choose an option: the state
     * model's action list, model.ts actionsFor).
     */
    canApprove: boolean;
    canOpenReview: boolean;
    canChoose: boolean;
  }[];
  rejectedCount: number;
  /**
   * Where the row's Choose… goes, or null when the viewer has no open choice: on an options stage the overview's
   * compare page (`/d/<overview>?step=choose`), which lists every option; in a loose option set the first choosable
   * option's choose step. Every Choose… on Work (board card, list row, project page, peek) uses it. MCP strips it.
   */
  chooseHref: string | null;
  /** The document chooseHref opens (the overview, or the option itself), for surfaces that open documents by id. */
  chooseDocumentId: string | null;
  /**
   * Archive on the row: the viewer owns every member not archived yet (a rejected one included; there is at least
   * one), and none of them is one a project's stage keeps (archive-guard.ts: the stage's current document, its chosen
   * option, an option while choosing), so Archive takes the whole row out of the index. `archiveIds` are those
   * members, the documents Archive archives, never a kept one: ids only.
   */
  canArchive: boolean;
  archiveIds: string[];
  /** The live run behind the working mark: only while the state model says someone is working (`state.working`). */
  working: WorkingMark | null;
  /** When the work came to the viewer: set on the Waiting for me tab only, which sorts by it. */
  askedAt: Date | null;
  /**
   * The project the row's stage is in, while it is open or parked (null otherwise): its id, whether it is parked, and
   * whether the viewer may park, unpark or stop it (one of the principals they act for owns it, as
   * projects/actions.ts requires; the action checks again). For the page's card menu only; MCP strips it.
   */
  project: { id: string; parked: boolean; canAct: boolean } | null;
}

/** The stage states that wait on people's verdicts or choice (Waiting for me's "Others wait on you"). */
const WAITS_ON_PEOPLE = new Set(["in_review", "changes_asked", "choosing"]);

/**
 * The row's state for a viewer from its loaded stage. Waiting for me is matched by id (Facts.holderIds): the person
 * themself among the holders, or one of the principals they act for being the owner while the owner holds it.
 */
export function rowState(
  loaded: LoadedStage,
  viewer: WorkViewer,
  archived: boolean,
  now: Date = new Date(),
): { state: RowState; canChooseOption: boolean } {
  const view = stageView(loaded.facts, now);
  const words = stageWords(loaded.label, view, now);
  const { done, holder, holderIds, working } = view.facts;
  const ownerId = loaded.facts.owner.id;
  const isOwner = ownerId !== "" && actsForOwner(viewer.actsFor, ownerId);
  const mine = waitsOn(view.facts, ownerId, { id: viewer.principalId, actsForOwner: isOwner });
  const tab = archived ? null : done ? "approved" : mine ? "waiting" : "active";
  const blocking = mine && holderIds.length === 1 && WAITS_ON_PEOPLE.has(view.state);
  const writing = view.state === "being_written" || view.state === "being_revised";
  const comingToYou =
    !mine && writing && loaded.facts.counted.some((d) => d.reviewers.some((r) => r.id === viewer.principalId));
  return {
    state: {
      code: words.mcp.code,
      markers: words.mcp.markers,
      line: words.label,
      done,
      holder,
      working,
      archived,
      tab,
      words: {
        stage: loaded.label,
        headline: words.label,
        sentence: words.detail,
      },
      blocking,
      comingToYou,
    },
    canChooseOption: actionsFor(view, { isOwner }).includes("choose_option"),
  };
}

/** How many readable documents the index reads at most (listDocumentsFor's limit); the result says when it was hit. */
export const WORK_DOCUMENT_LIMIT = 5000;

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
  /** The tracker's page for the issue; set where the loader reads it (index rows). */
  url?: string | null;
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
  /** The agents of `agentIds` with their names (the set's agent, and each readable document's own). */
  agents: { id: string; name: string }[];
  repositories: string[];
  /**
   * Its archived readable documents (docs/states.md Off the board: Archived), for the Archived tab: when each was
   * archived (its latest archive event, else its last change) and whether the viewer owns it (Unarchive, as
   * review.ts setArchived requires). A live row's documents leave them out.
   */
  archived: { doc: LoadedDoc; archivedAt: Date; canUnarchive: boolean }[];
}

const toState = (s: string): DocState => (isReviewState(s) ? s : "draft");
/** A live run's mark; a failed run is the state model's Run failed marker (in the line), never a working mark. */
const live = (w: WorkingMark | undefined) => (w && w.status !== "failed" ? w : null);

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

/** What review.ts reviewView's `can` says of review, reject and choose, for one document and one principal. */
export interface DocumentCan {
  review: boolean;
  reject: boolean;
  choose: boolean;
}

/**
 * review.ts reviewView's can.review, can.reject and can.choose for one document, for a principal (a member's web
 * session: no share link, no operator). That view computes them inline from a full review read per document, so they
 * are mirrored here for the batch: `listed` is whether the principal is one of the reviewers, `forced` whether a force
 * approval counts on the current version (it ends every verdict on an approved document).
 */
export function documentCan(
  doc: Pick<LoadedDoc, "state" | "planSetId" | "planPath" | "removedFromPlan" | "finalApproverId"> & {
    setId: string | null;
  },
  principalId: string,
  listed: boolean,
  access: DocumentAccess,
  forced = false,
): DocumentCan {
  const comment = atLeast("document", access, "comment");
  const review = listed && REVIEWABLE.has(doc.state) && !(doc.state === "approved" && forced) && comment;
  const reject =
    rejectablePlacement(doc) &&
    REJECTABLE.has(doc.state) &&
    (access === "owner" || ((listed || doc.finalApproverId === principalId) && comment));
  return { review, reject, choose: reject && (doc.state === "approved" || review) };
}

/**
 * Archive on a row: the viewer owns every member that is not archived yet (rejected ones too), and there is one (review.ts
 * reviewView's can.archive is owner-only, owner meaning the owner is one of the principals the viewer acts for; a
 * member's web session is never an operator).
 */
export function canArchiveAll(docs: readonly Pick<LoadedDoc, "ownerId" | "state">[], actsFor: Acting): boolean {
  const open = docs.filter((d) => d.state !== "archived");
  return open.length > 0 && open.every((d) => actsForOwner(actsFor, d.ownerId));
}

/**
 * Every row the viewer can read (what any principal they act for owns or was granted, as the document page reads it),
 * with its state, issue, working mark and what it asks of the person. A soft-deleted agent is no row's agent.
 */
export async function loadWork(db: PrismaClient, who: WorkWho): Promise<{ rows: LoadedRow[]; truncated: boolean }> {
  const viewer = workViewer(who);
  const { principalId } = viewer;
  const listed = await listDocumentsFor(db, viewer.actsFor, { limit: WORK_DOCUMENT_LIMIT });
  const ids = listed.rows.map((r) => r.id);
  if (ids.length === 0) return { rows: [], truncated: listed.truncated };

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

  const [sets, links, projectIssues, working, setStages, docStages, reviewers, events] = await Promise.all([
    setIds.length
      ? db.documentSet.findMany({
          where: { id: { in: setIds } },
          select: {
            id: true,
            name: true,
            routerAgentId: true,
            createdAt: true,
            updatedAt: true,
            agentId: true,
            planSet: { select: { number: true, repository: true } },
          },
        })
      : [],
    db.workIssueLink.findMany({
      where: {
        ...COUNTED_LINK,
        OR: [...(setIds.length ? [{ setId: { in: setIds } }] : []), { documentId: { in: docIds } }],
      },
      orderBy: { createdAt: "asc" },
      select: {
        setId: true,
        documentId: true,
        workItem: { select: ISSUE_FIELDS },
      },
    }),
    // A project's stage (always a set, projects/create.ts) is on the project's issue (spec section 9).
    setIds.length
      ? db.stage.findMany({
          where: { project: { workItemId: { not: null } }, setId: { in: setIds } },
          select: { setId: true, project: { select: { workItem: { select: ISSUE_FIELDS } } } },
        })
      : [],
    workingOnSets(db, setIds),
    loadSetStages(db, setIds),
    loadDocumentStages(
      db,
      docs.filter((d) => d.setId === null).map((d) => d.id),
    ),
    db.documentReviewer.findMany({
      where: { documentId: { in: docIds }, principalId: { not: null } },
      select: {
        documentId: true,
        principalId: true,
        verdict: true,
        versionNumber: true,
        verdictAt: true,
        createdAt: true,
      },
    }),
    db.documentReviewEvent.groupBy({
      by: ["documentId", "kind"],
      where: {
        documentId: { in: docIds },
        kind: { in: ["submitted", "revised", "approved", "force_approved", "archived"] },
      },
      _max: { createdAt: true },
    }),
  ]);

  // In a project, the stage's current document, its chosen option and an option while choosing are not archived
  // (archive-guard.ts, as the page's can.archive and setArchived).
  const blocked = await archiveBlocks(
    db,
    docs.filter((d) => d.reviewState !== "archived").map((d) => d.id),
    setStages,
  );
  const setById = new Map(sets.map((s) => [s.id, s]));
  // Agent names only for live agents (as the document page's agentName): a soft-deleted one is no row's agent.
  const agentNames = await liveAgentNames(db, [...sets.map((s) => s.agentId), ...docs.map((d) => d.agentId)]);
  const liveAgent = (id: string | null) =>
    id !== null && agentNames.has(id) ? { id, name: agentNames.get(id)! } : null;
  const toIssue = (w: (typeof links)[number]["workItem"]): LoadedIssue => ({
    workItemId: w.id,
    provider: w.provider,
    key: w.key,
    title: w.title,
    parentKey: w.parentKey,
    url: w.url,
  });
  const setIssue = new Map<string, LoadedIssue>();
  const docIssues = new Map<string, LoadedIssue[]>();
  for (const st of projectIssues) {
    const w = st.project.workItem;
    if (!w) continue;
    if (st.setId) setIssue.set(st.setId, toIssue(w));
  }
  for (const l of links) {
    if (l.setId) {
      if (!setIssue.has(l.setId)) setIssue.set(l.setId, toIssue(l.workItem));
    } else if (l.documentId) {
      const had = docIssues.get(l.documentId) ?? [];
      if (!had.some((i) => i.workItemId === l.workItem.id)) docIssues.set(l.documentId, [...had, toIssue(l.workItem)]);
    }
  }
  const lastEvent = new Map<string, Date>();
  const lastApproval = new Map<string, Date>();
  const lastArchive = new Map<string, Date>();
  for (const e of events) {
    const at = e._max.createdAt;
    if (!at) continue;
    const map =
      e.kind === "archived" ? lastArchive : e.kind === "submitted" || e.kind === "revised" ? lastEvent : lastApproval;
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

  // What the viewer may do on each document (documentCan). Only the documents they are a reviewer or final approver
  // of, in a state review or reject takes, need their access asked (once each); an owner's (one they act for) is
  // "owner"; the rest can do nothing review-wise, so they are never asked. Reviewer and final approver are the person.
  const owned = (d: LoadedDoc) => actsForOwner(viewer.actsFor, d.ownerId);
  const mineOf = (d: LoadedDoc) => (reviewersOf.get(d.id) ?? []).find((r) => r.principalId === principalId);
  const isListed = (docId: string) => (reviewersOf.get(docId) ?? []).some((r) => r.principalId === principalId);
  const actionable = loadedDocs.filter(
    (d) =>
      (REVIEWABLE.has(d.state) || REJECTABLE.has(d.state)) &&
      (owned(d) || isListed(d.id) || d.finalApproverId === principalId),
  );
  const accessOf = new Map<string, DocumentAccess>(
    await Promise.all(
      actionable.map(
        async (d) => [d.id, owned(d) ? "owner" : await documentAccess(db, d.id, accessViewer(viewer))] as const,
      ),
    ),
  );
  // A force approval ends the verdicts on an approved document while it is on the current version (review-state.ts
  // forceCounts): the latest force per approved document the viewer reviews.
  const forcedIds = new Set<string>();
  const approvedListed = actionable.filter((d) => d.state === "approved" && isListed(d.id)).map((d) => d.id);
  if (approvedListed.length) {
    const forces = await db.documentReviewEvent.findMany({
      where: { documentId: { in: approvedListed }, kind: "force_approved" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      distinct: ["documentId"],
      select: { documentId: true, versionNumber: true },
    });
    const version = new Map(loadedDocs.map((d) => [d.id, d.version]));
    for (const f of forces) if (f.versionNumber === version.get(f.documentId)) forcedIds.add(f.documentId);
  }
  const canOf = new Map<string, DocumentCan>(
    actionable.map((d) => [
      d.id,
      documentCan(d, principalId, isListed(d.id), accessOf.get(d.id) ?? "none", forcedIds.has(d.id)),
    ]),
  );
  const NONE: DocumentCan = { review: false, reject: false, choose: false };
  const canFor = (d: LoadedDoc) => canOf.get(d.id) ?? NONE;
  /** The viewer's verdict while it counts (on the current version), as the page's myCurrentVerdict. */
  const myVerdict = (d: LoadedDoc) => {
    const mine = mineOf(d);
    return mine && mine.verdict !== "none" && mine.verdictAt !== null && mine.versionNumber === d.version
      ? mine.verdict
      : "none";
  };
  const actionsOf = (d: LoadedDoc, canChooseOption: boolean, looseChoice: Set<string>) => {
    const can = canFor(d);
    const mine = myVerdict(d);
    return {
      // review-model.ts verdictControls: Approve while not approved and the viewer's current verdict is not approve.
      canApprove: can.review && d.state !== "approved" && mine !== "approved",
      // Request changes (unless that is the viewer's current verdict), or Reject.
      canOpenReview: (can.review && mine !== "changes_requested") || can.reject,
      canChoose:
        (canChooseOption || (looseChoice.has(d.id) && can.choose)) && d.option !== null && d.state !== "archived",
    };
  };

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
    const loaded = setId ? setStages.get(setId) : docStages.get(first.id);
    if (!loaded) continue;
    const archived = members.every((d) => d.state === "archived");
    // Only the documents the viewer can read feed the row (no name or count from one they cannot open).
    const readableIds = new Set(members.map((d) => d.id));
    const seen = { ...loaded, facts: readableFacts(loaded.facts, (id) => readableIds.has(id)) };
    const { state, canChooseOption } = rowState(seen, viewer, archived);
    // Until a set's options are an options stage, main's open-choice rule offers Choose... (loose or bundle alike).
    const looseChoice = loaded.facts.shape !== "options" ? openLooseChoice(members) : new Set<string>();
    const issue = setId ? (setIssue.get(setId) ?? null) : (docIssues.get(first.id)?.[0] ?? null);

    let updatedAt = members.reduce((a, d) => (d.updatedAt > a ? d.updatedAt : a), first.updatedAt);
    if (set && set.updatedAt > updatedAt) updatedAt = set.updatedAt;
    // When it came to the viewer: the earliest ask among the documents they still owe a verdict on, else its last
    // change (the owner's turn).
    let askedAt: Date | null = null;
    if (state.tab === "waiting") {
      for (const d of members) {
        const owed = (reviewersOf.get(d.id) ?? []).find((r) => r.principalId === principalId);
        if (!owed || !IN_REVIEW.has(d.state) || (owed.verdict !== "none" && owed.versionNumber === d.version)) continue;
        const at = askedAtOf(d);
        if (!askedAt || at < askedAt) askedAt = at;
      }
      askedAt ??= updatedAt;
    }
    let approvedAt: Date | null = null;
    if (state.done) {
      for (const d of members) {
        const at = lastApproval.get(d.id);
        if (at && (!approvedAt || at > approvedAt)) approvedAt = at;
      }
      approvedAt ??= updatedAt;
    }

    // An option that lost a choice, or a plan document turned down, leaves the row; any other rejected document goes
    // back for a redo and stays
    // (docs/states.md "a document is rejected").
    // An archived document is off the board (docs/states.md Off the board): a live row leaves it out; the Archived tab
    // lists it. A row whose every document is archived is on no tab and keeps them.
    const onBoard = archived ? members : members.filter((d) => d.state !== "archived");
    const visible = onBoard.filter((d) => d.state !== "rejected" || (d.option === null && d.planSetId === null));
    const rowAgent = set ? liveAgent(set.agentId) : liveAgent(first.agentId);
    // An options stage's choice is made from its overview's compare page; a loose set's from the option itself.
    const chooseIdOf = (): string | null => {
      const overview = canChooseOption && setId !== null ? loaded.facts.counted[0] : undefined;
      if (overview) return overview.id;
      return visible.find((d) => actionsOf(d, canChooseOption, looseChoice).canChoose)?.id ?? null;
    };
    const chooseId = chooseIdOf();
    const row: WorkRow = {
      id: setId ?? first.id,
      kind: setId ? "set" : "document",
      title: set ? setLabel({ name: set.name, planNumber: set.planSet?.number ?? null }, first.title) : first.title,
      issue: issue
        ? {
            workItemId: issue.workItemId,
            provider: issue.provider,
            key: issue.key,
            title: issue.title,
            url: issue.url ?? null,
          }
        : null,
      agentId: rowAgent?.id ?? null,
      agentName: rowAgent?.name ?? null,
      repository: set?.planSet?.repository ?? members.find((d) => d.repository)?.repository ?? null,
      state,
      updatedAt,
      approvedAt,
      documents: [...visible]
        .sort((a, b) => (a.option ?? "").localeCompare(b.option ?? "") || a.createdAt.getTime() - b.createdAt.getTime())
        .map((d) => ({
          id: d.id,
          title: d.title,
          kind: d.kind,
          state: d.state,
          words: documentListWords({
            reviewState: d.state,
            version: d.version,
            option: d.option !== null || d.planSetId !== null,
            // An option reads Option, Chosen or Not chosen; a document its stage does not count, Content.
            ...(setId !== null ? placementIn(loaded.facts, { ...d, reviewState: d.state }) : {}),
          }),
          option: d.option,
          version: d.version,
          pagePath: `/d/${d.id}`,
          ...actionsOf(d, canChooseOption, looseChoice),
        })),
      rejectedCount: onBoard.length - visible.length,
      chooseHref: chooseId ? `/d/${chooseId}?step=choose` : null,
      chooseDocumentId: chooseId,
      canArchive: canArchiveAll(members, viewer.actsFor) && !members.some((d) => blocked.has(d.id)),
      archiveIds: members.filter((d) => d.state !== "archived" && !blocked.has(d.id)).map((d) => d.id),
      working: state.working && setId ? live(working.get(setId)) : null,
      askedAt,
      project:
        loaded.projectId && !state.done && !loaded.facts.ended
          ? {
              id: loaded.projectId,
              parked: loaded.facts.markers.parked != null,
              canAct: loaded.facts.owner.id !== "" && actsForOwner(viewer.actsFor, loaded.facts.owner.id),
            }
          : null,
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
        ...new Set(
          [...(set ? [set.agentId] : []), ...members.map((d) => d.agentId)].flatMap((id) =>
            liveAgent(id) ? [id!] : [],
          ),
        ),
      ],
      agents: [
        ...new Map(
          [...(set ? [set.agentId] : []), ...members.map((d) => d.agentId)].flatMap((id) => {
            const a = liveAgent(id);
            return a ? [[a.id, a.name] as const] : [];
          }),
        ),
      ].map(([id, name]) => ({ id, name })),
      archived: members
        .filter((d) => d.state === "archived")
        .map((d) => ({ doc: d, archivedAt: lastArchive.get(d.id) ?? d.updatedAt, canUnarchive: owned(d) })),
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

/** The issue view's address for an issue (spec §2): `/d/?issue=jira:PROJ-123`, a GitHub key's `/` and `#` encoded. */
export function issueHref(issue: { provider: string; key: string }): string {
  return `/d/?issue=${issue.provider}:${encodeURIComponent(issue.key)}`;
}

export function encodeCursor(at: Date, id: string): string {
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
 * The options of a loose set (no project, so no options stage yet) still in an open choice, as `main` offered them.
 * Per option group: with none approved, every live alternative not rejected; with one approved and another back in
 * review or changes, the approved one and those reopened. A choice is open with two or more candidates. An options
 * stage in a project offers its choice through the state model instead.
 */
function openLooseChoice(members: LoadedDoc[]): Set<string> {
  const groups = new Map<string, LoadedDoc[]>();
  for (const d of members) {
    if (d.option === null || d.state === "archived") continue;
    const g = optionGroup(d.option);
    groups.set(g, [...(groups.get(g) ?? []), d]);
  }
  const out = new Set<string>();
  for (const group of groups.values()) {
    const winner = group.find((d) => d.state === "approved");
    const reopened = group.filter((d) => d.state === "in_review" || d.state === "changes_requested");
    const candidates = winner
      ? reopened.length > 0
        ? [winner, ...reopened]
        : []
      : group.filter((d) => d.state !== "rejected");
    if (candidates.length >= 2) for (const d of candidates) out.add(d.id);
  }
  return out;
}
