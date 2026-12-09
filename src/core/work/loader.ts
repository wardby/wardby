/**
 * The work index's shared loader (spec §2): every row a principal can read, one per set they can read at least one
 * document of, a document outside a set its own row. Rows start from listDocumentsFor (owned, granted,
 * plan-reachable), so a document the viewer cannot read is never added. rows.ts (tabs), projects.ts and crumbs.ts read
 * it. Queries are batched per call; nothing here logs.
 */
import { docFeatureName, docLinkText } from "./stage-title.js";
import { briefFeatureNames } from "./feature-names.js";
import { heldSets, setDecisions } from "./router-decisions.js";
import { draftPartOf, partOfTitle } from "../documents/draft-part-of.js";
import type { PrismaClient } from "#prisma";
import { actsForOwner, atLeast, grantedAccessMap, type Acting } from "../grants.js";
import { documentAccess, type DocumentAccess, type Viewer } from "../documents/access.js";
import { rebuiltCopyOf } from "../documents/next-stage.js";
import { REDO_REASON } from "../documents/brief-addition-words.js";
import { principalNames } from "../documents/comments.js";
import { inputChanged } from "../documents/input-changed.js";
import { documentHolds } from "../documents/hold.js";
import { listDocumentsFor } from "../documents/list.js";
import { memberOption, optionGroup } from "../documents/option-family.js";
import { acceptedByAgentMany, rejectablePlacement, type ReviewView } from "../documents/review.js";
import {
  asWorkHold,
  isEndedWork,
  isReviewState,
  outcome,
  superState,
  type Outcome,
  type SuperState,
  type WorkHold,
} from "../documents/review-state.js";
import { liveAgentWhere } from "../live-agent.js";
import { documentRouter } from "../review-routing/lineage.js";
import { AWAITING_VERDICTS, SETTLE_KINDS, SETTLING, SUPERSEDED } from "../review-routing/settle.js";
import { CLOSED_REVIEW_DAYS, nextStageOf, type ClosedReview, type ReviewedByMe } from "./waiting-summary-text.js";
import { runFailed, type FailedRun } from "./run-failed.js";
import {
  optionDecision,
  documentStateLine,
  handoffDetailText,
  setState,
  waitingOnText,
  WAITING_FOR_YOUR_REVIEW_TEXT,
  YOU,
  type WaitingOn,
  withWorkState,
  type DocState,
  type SetState,
  type StateFacts,
  type WorkDoc,
} from "./state.js";
import { ageTimeZone, isOverdue, waitingStarts, workingDaysBetween } from "./waiting-age.js";
import { nextStageWriter, workingOnSets, type WorkingMark } from "./working.js";
import { listedStateFacts } from "../documents/state-facts.js";
import { undecidedRounds } from "../documents/review-round.js";
import { carriedIds } from "../documents/carried.js";
import { openSpotChecks } from "../documents/spot-checks.js";
import { planNoun } from "../plans/page-payload.js";
import { PLANNER_REPORT_SELECT, plannerIsReport } from "../plans/report.js";
import type { Cipher } from "../documents/review.js";
import { agentsOfSets, redactReasons } from "./park-reason.js";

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
  /** The set's state; "Parked" or "Stopped" as its summary while a person holds it (withWorkState). */
  state: SetState;
  /** The whole "waiting on" line (waitingOnText); empty when done, archived, parked or stopped. */
  waitingOn: string;
  /**
   * What waitingOn was written from (null when it is empty), so a row can leave out its own agent, which it names
   * once at the end (waitingOnText's `author`). Names are the ones waitingOn already shows.
   */
  waitingFor: WaitingOn | null;
  updatedAt: Date;
  approvedAt: Date | null;
  documents: {
    id: string;
    title: string;
    kind: "document" | "design";
    state: DocState;
    option: string | null;
    /** The loop label set on it (labels.ts), stored redacted; null when none. */
    label: string | null;
    superState: SuperState;
    outcome: Outcome | null;
    version: number;
    pagePath: string;
    /**
     * The row actions (computed as the document page's Review tab offers them, review.ts reviewView): Approve
     * v<version> (an asked reviewer who has not approved the current version); Open to review (a current reviewer, #721
     * E2; never only for Reject); Choose… (an open choice the viewer may make: the Waiting for me rule).
     */
    canApprove: boolean;
    /**
     * The router the viewer's Approve hands this to when it would be the last verdict owed on the current version
     * (#721 LN): the row's Approve then opens the document's "You're the last reviewer" step. Null otherwise.
     */
    approveHandsTo: string | null;
    canOpenReview: boolean;
    canChoose: boolean;
    /** It asks the viewer (the Waiting for me rule): their review, their choice among its options, their spot check. */
    asksYou: boolean;
    /** Someone else waits on the viewer on this document (WorkRow.othersWaitOnYou, per document). */
    othersWaitOnYou: boolean;
    /** Whole working days this Waiting document has waited (a status page never has an age); null otherwise. */
    waitingDays: number | null;
    /** When that wait started (it last entered review); null when waitingDays is. */
    waitingSince: Date | null;
    /** Input changed (#721): a document it links to was edited since it was published (input-changed.ts). */
    inputChanged: boolean;
    /** How many of its inputs changed (the Input changed popover's lines and unreadable count together); 0 for none. */
    inputChangeCount: number;
    /** On hold (#721 hold and rerun, hold.ts): in review, an input changed after it was written; its owner decides. */
    onHold: boolean;
    /** On hold and its agent is rewriting it now (hold.ts `rewriting`): it waits on that run, not on its owner. */
    holdRewriting?: true;
    /** A status page (#721 §4): never counted, never waiting; the project page badges it "Status". */
    statusPage: boolean;
    /** While an agent's close decides it (#721 §11): who closed it, at which level and tier; else null. */
    acceptedByAgent: ReviewView["acceptedByAgent"];
    /**
     * A draft whose set has moved on (draft-part-of.ts): the document in review it is part of (its title, when the
     * viewer reads it) or its set's name, as text; it reads "Draft · part of <this>". Absent otherwise.
     */
    partOf?: string;
    /** Sent back, with nobody working on it yet: it reads "Waiting · changes requested" (#721 WS). Absent otherwise. */
    changesWaiting?: true;
    /** Closed by the loop carrying it into a later stage: it reads "Carried into <stage>" (#721 FR1, carried.ts). */
    carried?: true;
    /** The one state line's label (#721 proposal 2, work/state.ts documentStateLine): what every surface shows. */
    stateLabel: string;
    /**
     * A finished brief handed to its router (#721 E-3): its badge's detail, what the hand-off did (state.ts
     * handoffDetailText), in place of Finished's "didn't go through review". Names and a stage label only. Absent
     * otherwise.
     */
    stateDetail?: string;
    /**
     * Reopened since the viewer's approval (#721 E-5): back in their list because a person reopened it. `by` is that
     * person's name; `approvedVersion` the version the viewer's approval is on (null when they gave none). Absent
     * otherwise.
     */
    reopened?: { by: string; approvedVersion: number | null };
  }[];
  rejectedCount: number;
  /**
   * Archive on the row: the viewer owns every member not archived yet (a rejected one included; there is at least
   * one). `archiveIds` are those members, the documents Archive archives: ids only.
   */
  canArchive: boolean;
  archiveIds: string[];
  /**
   * Park, Stop, Unpark and Reopen on a set row (#721): the viewer has write on one of its documents, the rule setWorkState checks
   * (issue-links.ts requireWorkWrite). A reviewer with comment access is never offered them. False on a lone document.
   */
  canHold: boolean;
  /**
   * Mark done (#721 recovery 4): a set not parked, stopped or done, with nothing in it waiting on a person or a
   * writer (no draft, document in review or sent back) and no agent working on it now (work-state.ts
   * completionBlockers, the rule setWorkState checks). Shown with canHold.
   */
  canComplete: boolean;
  /** With canComplete: the agent still writing a next stage this set's router started (#721 I5); Mark done says so. */
  nextStageWriter?: string;
  /**
   * Stopping this set ends its project (#721 R15 1.4, D7): it is the project's one stage still open (strip.ts
   * lastOpenStage). Its Stop dialog says so. Set by the project's assembly (projects.ts withStopEnds); absent otherwise.
   */
  stopEndsProject?: true;
  working: WorkingMark | null;
  /** spot_check (#721 §11): an agent's close of one of its documents waits for the viewer's spot check. */
  ask: "review" | "choose" | "spot_check" | null;
  askedAt: Date | null;
  /**
   * Someone else waits on the viewer here (#721 E, waiting-sort.ts): the choice is theirs, or they are the last
   * reviewer who owes a verdict on a document that asks them. False when it asks nothing.
   */
  othersWaitOnYou: boolean;
  /** The viewer's open spot checks on the row's documents (ids only), oldest first; empty when parked or none. */
  spotChecks: { id: string; documentId: string }[];
  /** Parked or stopped by a person (#721): nothing in it counts as Waiting, so it asks no one. Null when active. */
  workState: WorkHold | null;
  /** The person's reason, as written (stored redacted): text, so MCP lifts it out of the structure. */
  workStateReason: string | null;
  /**
   * Who stopped it or marked it done (a name, "you" for the viewer): text, lifted on MCP. "Stopped by <name>: <reason>."
   * on its project page (#721 R15 1.8). Null while open or parked.
   */
  workStateBy: string | null;
  /**
   * Parked or stopped through its issue: the issue, and the reason as the set stored it (redacted against the set's
   * own agents when the issue was parked; null for a set linked to the issue later, or for a document outside a set,
   * whose agents the issue's reason was never redacted against). Null when parked on its own, or active.
   */
  parkedWith: { workItemId: string; provider: string; key: string; reason: string | null } | null;
  /**
   * A stage a redo stopped, once its new copy is written (critic round 13): that copy, which the row links in place
   * of Reopen (reopening is refused with work_rebuilt). Absent otherwise.
   */
  rebuiltInto?: { documentId: string; title: string; pagePath: string };
  /** A gate set (#721 §4) and its tier (1-5; null = people only). Both false/null for a lone document. */
  gate: boolean;
  gateTier: number | null;
  /**
   * The set's stage label (#721): one its router declared in loopStages, stored in that spelling and redacted as the
   * set name is; text, so MCP lifts it out of the structure. Null for a set without one and for a lone document.
   */
  stage: string | null;
  /**
   * The feature the set's work is, named after the brief it started from when the viewer reads that brief
   * (feature-names.ts; #721 proposal 1): what the row's link text and title lead with in place of the set name.
   * Text. Absent otherwise.
   */
  feature?: string | null;
  /**
   * What the newest router run on the set's work decided, in the document Routing log's words (router-decisions.ts,
   * #721 change 7 item 7): "Moved on: … (feature-router decided).", "Choosing what starts next…".
   * Names and stage labels only. Absent when no router acted on it, or it waits for reviewers the row names.
   */
  decision?: string;
  /** Whole working days the oldest Waiting document (a status page never counts) has waited; null when none. */
  waitingDays: number | null;
  /** When the oldest Waiting document's wait started (the age slot's hover); null when waitingDays is. */
  waitingSince: Date | null;
  /** The row's router's waitingThresholdDays (1-60); null when it has no router or no threshold. */
  waitingThresholdDays: number | null;
  /** waitingDays is past waitingThresholdDays (exactly at it is not yet). */
  overdue: boolean;
  /** Input changed on any live document of the row (#721). */
  inputChanged: boolean;
  /** The changed inputs of the row's live documents, summed (each document's inputChangeCount); 0 for none. */
  inputChangeCount: number;
  /** A document of the row is on hold (#721 hold and rerun). */
  onHold: boolean;
  /**
   * Review order on Waiting for me (#721 E3, rows.ts withReviewOrder): the row's document was written from another
   * waiting row's document (its input), listed first; the row reads "Do this after <input title>.". Absent otherwise.
   */
  after?: { rowId: string; documentId: string; title: string; pagePath: string } | null;
  /**
   * A finished brief whose router is still deciding (#721 K1): handed to its router, whose run has not ended with
   * nothing and whose agents have started no stage yet. Its work is in progress (Active, an open project), never
   * Finished. Absent otherwise.
   */
  handoffPending?: true;
  /** Run failed (#721): the set's latest run ended badly (ids and a status only); null for none, and for a lone document. */
  runFailed: FailedRun | null;
  /** The viewer may Resume stage (resume-stage.ts): the set's run failed, its work is active and they may execute the agent. */
  canResume: boolean;
}

/**
 * A brief's hand-off still with its router (#721 K1): no stage started yet, and its run has not ended with nothing.
 * That includes an agent the router started that has written no stage yet (#721 R6-2): Your projects in progress
 * lists the feature then (briefs.ts), so Active does too, never Done.
 */
const handoffDeciding = (h: StateFacts["handoff"] | undefined): boolean =>
  !!h && h.started === null && !h.stageStarted && !h.nothing;

/** Work moving now without a person (#721 K1): an agent at work on it, or a finished brief its router is deciding. */
export const inProgress = (r: Pick<WorkRow, "working" | "handoffPending">): boolean =>
  (r.working !== null && r.working.status !== "failed") || r.handoffPending === true;

/** How many readable documents the index reads at most (listDocumentsFor's limit); the result says when it was hit. */
export const WORK_DOCUMENT_LIMIT = 5000;

/** A readable document as the loader keeps it (more than the row shows: placement, owner, reviewers' inputs). */
export interface LoadedDoc {
  id: string;
  title: string;
  kind: "document" | "design";
  state: DocState;
  option: string | null;
  label: string | null;
  statusPage: boolean;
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
  /** Each document sent back that reviewers still owe a verdict on: its own verdicts line (only when the row has one). */
  verdictsOf: Map<string, WaitingOn>;
  /** The viewer's verdicts on its documents with no outcome yet, that ask nothing of them (Waiting for others). */
  reviewedByMe: ReviewedByMe[];
  /**
   * Reviews the viewer still owed when someone else stopped or finished the set, in the last CLOSED_REVIEW_DAYS days
   * (#721 R6-4, Waiting for me's "No longer needed"). Only with `reviewed`; empty otherwise.
   */
  closedForMe: ClosedReview[];
  routerAgentId: string | null;
  /** The set's creation (a lone document's own). */
  createdAt: Date;
  /** Its first readable document's creation: work order on the issue view. */
  firstDocCreatedAt: Date;
  agentIds: string[];
  /** The agents of `agentIds` with their names (the set's agent, and each readable document's own). */
  agents: { id: string; name: string }[];
  repositories: string[];
}

const toState = (s: string): DocState => (isReviewState(s) ? s : "draft");

/**
 * A set's label: its name, a plan's number ("Plan #7", or "Report #7" for a report set: planNoun, the one word every
 * surface uses), else its first document's title. A plan set's stored name is empty; the noun is read from its
 * planner's setting now (plans/report.ts), as the rail and the run's reply read it.
 */
export function setLabel(
  set: { name: string | null; planNumber: number | null; report?: boolean },
  firstTitle: string,
): string {
  if (set.name) return set.name;
  if (set.planNumber !== null) return `${planNoun(set.report)} #${set.planNumber}`;
  return firstTitle;
}

/** What setLabelOf reads of a set's plan set (a prisma select): its number and whether its planner reports. */
export const SET_LABEL_PLAN_SELECT = { number: true, agent: { select: PLANNER_REPORT_SELECT } } as const;

/** setLabel for a set read with `planSet: { select: SET_LABEL_PLAN_SELECT }` (or a superset). */
export function setLabelOf(
  set: {
    name: string | null;
    planSet: { number: number; agent: Parameters<typeof plannerIsReport>[0] } | null;
  },
  firstTitle: string,
): string {
  const plan = set.planSet;
  return setLabel(
    { name: set.name, planNumber: plan?.number ?? null, report: plan ? plannerIsReport(plan.agent) : false },
    firstTitle,
  );
}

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
/** The new copy of a stage a redo stopped, as its row links it (critic round 13); nothing before it is written. */
async function rebuiltRow(
  db: PrismaClient,
  setId: string,
  viewer: Viewer,
): Promise<{ rebuiltInto?: { documentId: string; title: string; pagePath: string } }> {
  const copy = await rebuiltCopyOf(db, setId);
  // Linked only when the viewer may read it, as the stopped document's own banner (review.ts rebuiltInto).
  return copy && (await documentAccess(db, copy.documentId, viewer)) !== "none"
    ? { rebuiltInto: { documentId: copy.documentId, title: copy.title, pagePath: `/d/${copy.documentId}` } }
    : {};
}

export async function loadWork(
  db: PrismaClient,
  who: WorkWho,
  /** Redacts each set's park reason on read (park-reason.ts); without one every reason is null. */
  cipher?: Cipher,
  /** `reviewed`: also each row's reviewedByMe (Waiting for me's "Waiting for others"); other callers leave it empty. */
  opts: { reviewed?: boolean } = {},
): Promise<{ rows: LoadedRow[]; truncated: boolean }> {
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
      statusPage: true,
      option: true,
      label: true,
      setId: true,
      planSetId: true,
      planPath: true,
      removedFromPlan: true,
      createdAt: true,
      updatedAt: true,
      ownerId: true,
      agentId: true,
      routerAgentId: true,
      repository: true,
      finalApproverId: true,
      currentVersion: { select: { number: true } },
      // The plan's set, which carries a plan document's router (lineage.ts documentRouter): routerKey.
      planSet: { select: { setId: true } },
    },
  });
  const setIds = [...new Set(docs.map((d) => d.setId).filter((s): s is string => s !== null))];
  const docIds = docs.map((d) => d.id);
  // Each set's feature, named after the brief its work started from (feature-names.ts): one name for everyone.
  const featureOf = await briefFeatureNames(db, setIds, {
    kind: "principal",
    principalId,
    actsFor: viewer.actsFor,
  });
  // Each set's newest router decision (router-decisions.ts): the Work row's line in the Routing log's words. `decided`:
  // the sets whose router already moved on or started nothing after them, which Mark done no longer applies to.
  const decided = new Set<string>();
  const decisionOf = await setDecisions(
    db,
    setIds.map((id) => {
      const own = docs.filter((d) => d.setId === id);
      return {
        id,
        agentIds: [...new Set(own.flatMap((d) => (d.agentId ? [d.agentId] : [])))],
        inReview: own.some((d) => d.reviewState === "in_review" || d.reviewState === "changes_requested"),
      };
    }),
    decided,
    accessViewer(viewer),
  );

  const [sets, links, working, reviewers, events, spotChecks] = await Promise.all([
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
            workState: true,
            workStateReason: true,
            workStateAt: true,
            workStateById: true,
            parkedByIssueId: true,
            gate: true,
            gateTier: true,
            stage: true,
            planSet: { select: { ...SET_LABEL_PLAN_SELECT, repository: true } },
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
        workItem: {
          select: {
            id: true,
            provider: true,
            key: true,
            title: true,
            parentKey: true,
            url: true,
            workState: true,
          },
        },
      },
    }),
    workingOnSets(db, setIds),
    // People and share-link guests: a guest's verdict is waited on like anyone's (the review panel names them too).
    db.documentReviewer.findMany({
      where: { documentId: { in: docIds } },
      select: {
        documentId: true,
        principalId: true,
        guestId: true,
        verdict: true,
        versionNumber: true,
        verdictAt: true,
        createdAt: true,
      },
    }),
    db.documentReviewEvent.groupBy({
      by: ["documentId", "kind"],
      where: { documentId: { in: docIds }, kind: { in: ["submitted", "revised", "approved", "force_approved"] } },
      _max: { createdAt: true },
    }),
    // The viewer's open spot checks (#721 §11), in one query.
    openSpotChecks(db, viewer.actsFor, docIds),
  ]);
  const spotChecksOf = new Map<string, { id: string; documentId: string; createdAt: Date }[]>();
  for (const c of spotChecks) spotChecksOf.set(c.documentId, [...(spotChecksOf.get(c.documentId) ?? []), c]);

  const setById = new Map(sets.map((s) => [s.id, s]));
  // Each parked or stopped set's reason, redacted again against the agents the set has now (a document from another
  // agent may have joined it since the park): one batch for every set, each agent's secret values loaded once.
  const reasoned = sets.filter((s) => s.workState && s.workStateReason !== null);
  const agentsBySet = await agentsOfSets(
    db,
    reasoned.map((s) => s.id),
  );
  const redacted = await redactReasons(
    db,
    cipher,
    reasoned.map((s) => ({ text: s.workStateReason, agentIds: agentsBySet.get(s.id) ?? [s.agentId] })),
  );
  const reasonOf = new Map(reasoned.map((s, i) => [s.id, redacted[i]]));
  const setReason = (setId: string | undefined): string | null => (setId ? (reasonOf.get(setId) ?? null) : null);
  // Sets parked through their issue: the issue's key (read from the issue); the reason is the set's own copy.
  const parkingIssueIds = [
    ...new Set(sets.flatMap((s) => (s.workState && s.parkedByIssueId ? [s.parkedByIssueId] : []))),
  ];
  // Only an issue still linked to the set: a detached one no longer holds it (a person reopens it).
  const stillLinked = new Set(
    parkingIssueIds.length
      ? (
          await db.workIssueLink.findMany({
            where: { workItemId: { in: parkingIssueIds }, setId: { in: setIds }, detachedAt: null },
            select: { workItemId: true, setId: true },
          })
        ).map((l) => `${l.setId}:${l.workItemId}`)
      : [],
  );
  const parkingIssues = new Map(
    (parkingIssueIds.length
      ? await db.workItem.findMany({
          where: { id: { in: parkingIssueIds } },
          select: { id: true, provider: true, key: true },
        })
      : []
    ).map((i) => [i.id, i]),
  );
  // The flags (#721), each in one batch: documents whose inputs changed, sets whose latest run failed, and which of
  // those runs' agents the viewer may execute (Resume stage), asked once per agent.
  const changedBy = await inputChanged(db, docIds);
  // On hold (#721 hold and rerun, hold.ts): its reviewers are not asked; it shows On hold instead of Input changed.
  const holds = await documentHolds(db, docIds);
  // A set on hold waits on its owner, not its router (#721 R7, Work vs Active): a router job queued on it is held when
  // it runs, so the set has no "deciding" mark, as its decision line has none (router-decisions.ts).
  for (const setId of heldSets(holds, new Map(docs.map((d) => [d.id, d.setId])))) {
    const mark = working.get(setId);
    if (mark?.status === "starting" && mark.stage?.kind === "deciding") working.delete(setId);
  }
  const failedBy = await runFailed(db, setIds);
  const failedAgents = [...new Set([...failedBy.values()].flatMap((f) => (f ? [f.agentId] : [])))];
  const executable = new Set<string>();
  if (failedAgents.length) {
    const agents = await db.agent.findMany({
      where: liveAgentWhere({ id: { in: failedAgents } }),
      select: { id: true, ownerId: true },
    });
    const granted = await grantedAccessMap(db, "agent", viewer.actsFor);
    for (const a of agents) {
      if (actsForOwner(viewer.actsFor, a.ownerId) || atLeast("agent", granted.get(a.id) ?? "none", "execute")) {
        executable.add(a.id);
      }
    }
  }
  // Waiting age (waiting-age.ts): when each Waiting document last moved into review, and the agents whose time zone
  // and threshold count: the row's router (the set's, else a lone document's), then its writer.
  // A document sent back still waits on the reviewers who owe a verdict (the row's asks): its age counts too.
  const waitingIds = docs
    .filter(
      (d) =>
        !d.statusPage &&
        (superState(toState(d.reviewState)) === "waiting" || toState(d.reviewState) === "changes_requested"),
    )
    .map((d) => d.id);
  const waitingStart = await waitingStarts(db, waitingIds);
  const ageAgentIds = [
    ...new Set(
      [
        ...sets.flatMap((s) => [s.routerAgentId, s.agentId]),
        ...docs.flatMap((d) => [d.routerAgentId, d.agentId]),
      ].filter((a): a is string => a !== null),
    ),
  ];
  const ageAgents = new Map(
    (ageAgentIds.length
      ? await db.agent.findMany({
          where: liveAgentWhere({ id: { in: ageAgentIds } }),
          select: {
            id: true,
            name: true,
            timezone: true,
            waitingThresholdDays: true,
          },
        })
      : []
    ).map((a) => [a.id, a]),
  );
  const now = new Date();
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
  // A document outside any set is parked with the issue it is linked to (#721): stopped outranks parked.
  const docParkedBy = new Map<string, (typeof links)[number]["workItem"] & { workState: WorkHold }>();
  for (const l of links) {
    if (l.setId) {
      if (!setIssue.has(l.setId)) setIssue.set(l.setId, toIssue(l.workItem));
    } else if (l.documentId) {
      docIssues.set(l.documentId, [...(docIssues.get(l.documentId) ?? []), toIssue(l.workItem)]);
      const ws = asWorkHold(l.workItem.workState);
      if (ws && !isEndedWork(docParkedBy.get(l.documentId)?.workState)) {
        docParkedBy.set(l.documentId, { ...l.workItem, workState: ws });
      }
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

  const routerOfDoc = new Map(docs.map((d) => [d.id, d.routerAgentId]));
  const loadedDocs: (LoadedDoc & { setId: string | null })[] = docs.map((d) => ({
    id: d.id,
    title: d.title,
    kind: d.kind === "design" ? "design" : "document",
    state: toState(d.reviewState),
    option: d.option,
    label: d.label,
    statusPage: d.statusPage,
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

  const acceptedBy = await acceptedByAgentMany(db, loadedDocs);
  // Drafts whose set has moved on: named by a document this viewer reads (one of the loaded ones), else the set.
  const partOfRaw = await draftPartOf(
    db,
    loadedDocs.filter((d) => d.state === "draft" && d.setId !== null).map((d) => d.id),
  );
  const loadedIds = new Set(loadedDocs.map((d) => d.id));
  const partOf = new Map([...partOfRaw].map(([id, p]) => [id, partOfTitle(p, (x) => loadedIds.has(x))]));

  // Group: a set's readable documents are one row; a document outside a set is its own row.
  const groups = new Map<string, typeof loadedDocs>();
  for (const d of loadedDocs) {
    const k = d.setId ? `set:${d.setId}` : `doc:${d.id}`;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }

  // The open choices: as setState's "Choosing" (optionDecision): undecided, two or more candidates, one in review.
  const openGroups = new Map<string, (typeof loadedDocs)[]>();
  for (const [k, members] of groups) {
    const byGroup = new Map<string, typeof loadedDocs>();
    for (const d of members) {
      const option = memberOption(d);
      if (option === null || d.state === "archived") continue;
      const g = optionGroup(option);
      byGroup.set(g, [...(byGroup.get(g) ?? []), d]);
    }
    const open: (typeof loadedDocs)[] = [];
    for (const group of byGroup.values()) {
      const { winner, candidates } = optionDecision(group);
      if (winner || candidates.length < 2 || !candidates.some((d) => d.state === "in_review")) continue;
      open.push(candidates);
    }
    if (open.length) openGroups.set(k, open);
  }
  const inOpenChoice = new Set([...openGroups.values()].flat(2).map((d) => d.id));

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
      // An agent's close of a gate decides the state as a force does (review-state.ts forceCounts).
      where: { documentId: { in: approvedListed }, kind: { in: ["force_approved", "agent_accepted"] } },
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
  /** A reviewer's verdict counts now: given (verdictAt) on the current version. One rule for every line below. */
  const countsNow = (
    r: { verdict: string; verdictAt: Date | null; versionNumber: number | null },
    d: LoadedDoc,
  ): boolean => r.verdict !== "none" && r.verdictAt !== null && r.versionNumber === d.version;
  const myVerdict = (d: LoadedDoc) => {
    const mine = mineOf(d);
    return mine && countsNow(mine, d) ? mine.verdict : "none";
  };
  const actionsOf = (d: LoadedDoc) => {
    const can = canFor(d);
    const mine = myVerdict(d);
    return {
      // review-model.ts verdictControls: Approve while not approved and the viewer's current verdict is not approve.
      canApprove: can.review && d.state !== "approved" && mine !== "approved",
      // Open to review: a current reviewer only (#721 E2). It lands on the Review tab, which the title link does not;
      // everyone else opens the document by its title (an owner's or a final approver's Reject included).
      canOpenReview: can.review,
      canChoose: inOpenChoice.has(d.id) && can.choose,
    };
  };

  // Names for "waiting on": pending reviewers, and the owners of drafts and changes-requested documents.
  const nameIds = new Set<string>();
  for (const d of loadedDocs) {
    nameIds.add(d.ownerId);
    for (const r of reviewersOf.get(d.id) ?? []) if (r.principalId) nameIds.add(r.principalId);
  }
  // Who stopped or finished a set (#721 R6-4: its reviewers still asked are told who closed it).
  for (const s of sets) if (s.workStateById && isEndedWork(s.workState)) nameIds.add(s.workStateById);
  const names = await principalNames(db, [...nameIds]);
  const nameOf = (id: string) => (id === principalId ? YOU : (names.get(id) ?? "Former member"));
  // Every "waiting for" line (review, choice, verdicts) names guests too, as the review panel does: each reviewer by
  // key, a principal id or `guest:<id>`.
  const guestIds = [...new Set(reviewers.flatMap((r) => (r.guestId ? [r.guestId] : [])))];
  const guestNames = new Map(
    (guestIds.length
      ? await db.documentGuest.findMany({ where: { id: { in: guestIds } }, select: { id: true, name: true } })
      : []
    ).map((g) => [`guest:${g.id}`, `${g.name} (guest)`]),
  );
  const keyOf = (r: { principalId: string | null; guestId: string | null }) =>
    r.principalId ?? (r.guestId ? `guest:${r.guestId}` : null);
  const nameOfKey = (k: string) => (k.startsWith("guest:") ? (guestNames.get(k) ?? "Guest") : nameOf(k));
  // Reopened (#721 E-5): a document in review whose current version the viewer still owes a verdict on, whose current
  // round a person's reopen started. Only the current version's round events are read (the reopen that matters made
  // it), so a long review history is never loaded; the row shows it only while it asks the viewer (asksYou).
  const reopenCandidates = loadedDocs.filter((d) => {
    const mine = d.state === "in_review" ? mineOf(d) : undefined;
    return !!mine && !countsNow(mine, d);
  });
  const reopenedOf = new Map<string, { by: string; approvedVersion: number | null }>();
  if (reopenCandidates.length) {
    const rounds = await db.documentReviewEvent.findMany({
      where: {
        OR: reopenCandidates.map((d) => ({ documentId: d.id, versionNumber: d.version })),
        kind: { in: ["submitted", "revised", "updated", "reopened"] },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      distinct: ["documentId"],
      select: { documentId: true, kind: true, versionNumber: true, actorPrincipalId: true },
    });
    const reopeners = rounds.filter((e) => e.kind === "reopened" && e.actorPrincipalId !== null);
    const reopenerNames = await principalNames(db, [
      ...new Set(reopeners.map((e) => e.actorPrincipalId!).filter((id) => id !== principalId && !names.has(id))),
    ]);
    const version = new Map(loadedDocs.map((d) => [d.id, d.version]));
    for (const e of reopeners) {
      if (e.versionNumber !== version.get(e.documentId)) continue;
      const id = e.actorPrincipalId!;
      const mine = (reviewersOf.get(e.documentId) ?? []).find((r) => r.principalId === principalId);
      reopenedOf.set(e.documentId, {
        by: id === principalId ? YOU : (names.get(id) ?? reopenerNames.get(id) ?? "Former member"),
        approvedVersion:
          mine && mine.verdict === "approved" && mine.versionNumber !== null && mine.versionNumber < e.versionNumber
            ? mine.versionNumber
            : null,
      });
    }
  }
  const keysOn = (d: LoadedDoc, verdict: "none" | "approved" | "changes_requested") =>
    (reviewersOf.get(d.id) ?? []).flatMap((r) => {
      const current = countsNow(r, d);
      const k = keyOf(r);
      return k && (verdict === "none" ? !current : current && r.verdict === verdict) ? [k] : [];
    });
  /** The reviewers (people and guests) who still owe a verdict on the current version. */
  const owedOn = (d: LoadedDoc) => keysOn(d, "none");
  /** The reviewers whose current verdict (on the current version) approves. */
  const approvedOn = (d: LoadedDoc) => keysOn(d, "approved");
  /** The reviewers whose current verdict (on the current version) asks for changes. */
  const requestedChangesOn = (d: LoadedDoc) => keysOn(d, "changes_requested");
  const askedAtOf = (d: LoadedDoc): Date => {
    const mine = (reviewersOf.get(d.id) ?? []).find((r) => r.principalId === principalId);
    const ev = lastEvent.get(d.id);
    const at = mine?.createdAt ?? ev ?? d.updatedAt;
    return ev && ev > at ? ev : at;
  };

  const parkedWith = (
    set: { id: string; parkedByIssueId: string | null; workStateReason: string | null } | undefined,
  ): WorkRow["parkedWith"] => {
    const issue =
      set?.parkedByIssueId && stillLinked.has(`${set.id}:${set.parkedByIssueId}`)
        ? parkingIssues.get(set.parkedByIssueId)
        : undefined;
    return issue
      ? { workItemId: issue.id, provider: issue.provider, key: issue.key, reason: setReason(set?.id) }
      : null;
  };

  /**
   * The router review actions on a document reach now, by name (review-routing/lineage.ts documentRouter: recorded
   * router, else the writer's reviewRouter, each only while its person can run it). Resolved up front, once per set
   * (a lone document's own), in one batch, and only for the documents that name one: sent back with a verdict still
   * owed, and (Waiting for me only) those the viewer gave a verdict on that wait on no one else.
   */
  // documentRouter's own precedence: a plan document reads its plan's set (its own fields when the plan has none),
  // any other document its set, a lone one itself. Documents with the same key resolve to the same router.
  const planSetOf = new Map(docs.map((d) => [d.id, d.planSet?.setId ?? null]));
  const routerKey = (d: LoadedDoc & { setId: string | null }) => {
    if (d.planSetId) {
      const planSet = planSetOf.get(d.id) ?? null;
      return planSet ? `set:${planSet}` : `doc:${d.id}`;
    }
    return d.setId ? `set:${d.setId}` : `doc:${d.id}`;
  };
  const reviewedCandidate = (d: LoadedDoc) =>
    !d.statusPage &&
    (d.state === "in_review" || d.state === "changes_requested") &&
    myVerdict(d) !== "none" &&
    owedOn(d).every((k) => k === principalId);
  /** The viewer's Approve would be the last verdict owed on its current version (#721 LN). */
  const lastToApprove = (d: LoadedDoc) => {
    const owed = owedOn(d);
    return actionsOf(d).canApprove && myVerdict(d) === "none" && owed.length === 1 && owed[0] === principalId;
  };
  const needRouter = new Map<string, string>();
  for (const d of loadedDocs) {
    const owed = d.state === "changes_requested" && owedOn(d).length > 0;
    if ((owed || lastToApprove(d) || (opts.reviewed && reviewedCandidate(d))) && !needRouter.has(routerKey(d)))
      needRouter.set(routerKey(d), d.id);
  }
  const routerIdOf = new Map(
    await Promise.all([...needRouter].map(async ([key, docId]) => [key, await documentRouter(db, docId)] as const)),
  );
  const missingNames = [...new Set([...routerIdOf.values()])].filter(
    (id): id is string => id !== null && !ageAgents.has(id),
  );
  const routerName = new Map<string, string>([
    ...[...ageAgents.values()].map((a) => [a.id, a.name] as const),
    ...(missingNames.length
      ? await db.agent.findMany({
          where: liveAgentWhere({ id: { in: missingNames } }),
          select: { id: true, name: true },
        })
      : []
    ).map((a) => [a.id, a.name] as const),
  ]);
  // Sent back with the round undecided on a routed document and no agent working on its set: "Waiting · changes
  // requested" (#721 WS, review-round.ts changesWaitingDocs: the same rule, with the routers resolved above).
  const undecided = await undecidedRounds(
    db,
    loadedDocs.filter((d) => d.state === "changes_requested").map((d) => d.id),
  );
  const liveOn = (setId: string | null) => {
    const m = setId ? working.get(setId) : undefined;
    return m !== undefined && m.status !== "failed";
  };
  const changesWaiting = new Set(
    loadedDocs
      .filter((d) => {
        const why = undecided.get(d.id);
        if (!why || liveOn(d.setId)) return false;
        return why === "router" || (routerIdOf.get(routerKey(d)) ?? null) !== null;
      })
      .map((d) => d.id),
  );
  const docRouterName = (d: LoadedDoc & { setId: string | null }): string | null => {
    const id = routerIdOf.get(routerKey(d)) ?? null;
    return id ? (routerName.get(id) ?? null) : null;
  };
  // A routed verdict already handled: the newest verdict on each candidate has a routing job (its router has acted,
  // so "decides what comes next" no longer applies).
  const routedVerdict = new Set<string>();
  const settlingVerdict = new Set<string>();
  const candidates = opts.reviewed ? loadedDocs.filter(reviewedCandidate).map((d) => d.id) : [];
  if (candidates.length) {
    const newest = await db.documentReviewEvent.findMany({
      // A change of reviewers waits and settles as a verdict does (settle.ts).
      where: { documentId: { in: candidates }, kind: { in: [...SETTLE_KINDS] } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      distinct: ["documentId"],
      select: { id: true, documentId: true },
    });
    const jobs = newest.length
      ? await db.reviewJob.findMany({
          where: { reviewEventId: { in: newest.map((e) => e.id) } },
          select: { reviewEventId: true, outcome: true },
        })
      : [];
    // A job waiting for verdicts started nothing yet; one in its settle window starts soon (settle.ts).
    const outcomeOf = new Map(jobs.map((j) => [j.reviewEventId, j.outcome]));
    for (const e of newest) {
      if (!outcomeOf.has(e.id)) continue;
      const outcome = outcomeOf.get(e.id);
      if (outcome === SETTLING) settlingVerdict.add(e.documentId);
      // A superseded job gave way to another that settles the same verdicts (two at once): it says nothing itself.
      else if (outcome !== AWAITING_VERDICTS && outcome !== SUPERSEDED) routedVerdict.add(e.documentId);
    }
  }
  /**
   * The verdicts line for documents sent back (changes requested) that reviewers still owe a verdict on: who it
   * waits for, who approved and who asked for changes, on those documents only, and the router that acts once every
   * verdict is in. Null when no verdict is owed, or when there is no router and the viewer owes none (the writer may
   * start on the changes at once).
   */
  const verdictsLine = (sentBack: readonly (LoadedDoc & { setId: string | null })[]): WaitingOn | null => {
    const owing = sentBack.filter((d) => d.state === "changes_requested" && owedOn(d).length > 0);
    if (owing.length === 0) return null;
    const owed = new Set(owing.flatMap(owedOn));
    const router = docRouterName(owing[0]);
    if (router === null && !owed.has(principalId)) return null;
    return {
      on: "verdicts",
      who: [...owed].map(nameOfKey),
      requestedBy: [...new Set(owing.flatMap(requestedChangesOn))].map(nameOfKey),
      approvedBy: [...new Set(owing.flatMap(approvedOn))].map(nameOfKey),
      router,
    };
  };

  /** Whether the viewer may park or stop a set of these members: write on one of them (requireWorkWrite's rule). */
  const canHoldSet = async (members: readonly LoadedDoc[]): Promise<boolean> => {
    if (members.some(owned)) return true;
    for (const d of members) {
      const access = accessOf.get(d.id) ?? (await documentAccess(db, d.id, accessViewer(viewer)));
      if (atLeast("document", access, "write")) return true;
    }
    return false;
  };

  // Closed by the loop carrying it into a later stage, as against a real replacement (#721 FR1, carried.ts).
  const carried = await carriedIds(
    db,
    loadedDocs.filter((d) => d.state === "replaced").map((d) => d.id),
  );
  // The one state line's label for every listed document (#721 proposal 2, work/state.ts documentStateLine).
  const facts = await listedStateFacts(
    db,
    loadedDocs.map((d) => ({ id: d.id, setId: d.setId, state: d.state })),
    { changesWaiting, working },
  );
  const stateLineOf = (d: LoadedDoc) =>
    documentStateLine({
      ...facts.get(d.id),
      state: d.state,
      label: d.label,
      partOf: partOf.get(d.id) ?? null,
      acceptedByAgent: acceptedBy.get(d.id) ?? null,
    });
  const stateLabelOf = (d: LoadedDoc) => stateLineOf(d).label;
  const out: LoadedRow[] = [];
  for (const [k, members] of groups) {
    const setId = k.startsWith("set:") ? k.slice(4) : null;
    const set = setId ? setById.get(setId) : undefined;
    const first = members[0];
    const workDocs: WorkDoc[] = members.map((d) => {
      // Each document's own line (one state function, #721 S-15): the row's count agrees with its badges.
      const own = stateLineOf(d);
      return {
        ...d,
        option: memberOption(d),
        readable: true,
        changesWaiting: changesWaiting.has(d.id),
        label: own.label,
        countsVerdicts: own.countsVerdicts === true,
      };
    });
    const state = setState(workDocs, optionGroup);
    const issue = setId ? (setIssue.get(setId) ?? null) : (docIssues.get(first.id)?.[0] ?? null);

    // Parked or stopped work asks no one and waits on no one (#721): it is left out of Waiting, with its ages. A
    // document outside any set takes the state of the issue it is linked to.
    const parkingIssue = setId ? undefined : docParkedBy.get(first.id);
    const workState = asWorkHold(set?.workState) ?? parkingIssue?.workState ?? null;
    // Stopped by a redo (its stage is being built again): its new copy is the one to work on, so no Input changed.
    const redone = !!set && workState === "stopped" && set.workStateReason === REDO_REASON;
    // What the viewer is asked.
    let ask: WorkRow["ask"] = null;
    let askedAt: Date | null = null;
    const earliest = (at: Date) => {
      if (!askedAt || at < askedAt) askedAt = at;
    };
    /** The documents that ask the viewer (asksYou): their choice, their review, their spot check. */
    const asking = new Set<string>();
    /** The asking documents where someone else waits on the viewer (#721 E): their choice, or their last verdict. */
    const othersWait = new Set<string>();
    for (const group of workState ? [] : (openGroups.get(k) ?? [])) {
      const choosable = group.filter((d) => canFor(d).choose);
      if (choosable.length === 0) continue;
      ask = "choose";
      for (const d of choosable) othersWait.add(d.id);
      for (const d of choosable) {
        asking.add(d.id);
        earliest(askedAtOf(d));
      }
    }
    for (const d of members) {
      // A reviewer who owes a verdict on the current version is still asked once another reviewer requested changes
      // (the document reads Working · changes requested, but their verdict is still waited on).
      const asks = superState(d.state) === "waiting" || d.state === "changes_requested";
      if (workState || d.statusPage || !asks || holds.has(d.id)) continue;
      const mine = (reviewersOf.get(d.id) ?? []).find((r) => r.principalId === principalId);
      if (!mine || (mine.verdict !== "none" && mine.versionNumber === d.version)) continue;
      ask ??= "review";
      asking.add(d.id);
      earliest(askedAtOf(d));
      // The last verdict owed is the viewer's: the author, the router or the other reviewers wait on them.
      if (owedOn(d).every((key) => key === principalId)) othersWait.add(d.id);
    }
    // A spot check asks without reopening anything; parked work asks no one.
    const rowSpotChecks = workState ? [] : members.flatMap((d) => spotChecksOf.get(d.id) ?? []);
    if (rowSpotChecks.length) {
      ask ??= "spot_check";
      for (const c of rowSpotChecks) {
        asking.add(c.documentId);
        earliest(c.createdAt);
      }
    }

    // Who it waits on: no one while it is parked or stopped. People first: the reviewers, or the author and the
    // reviewers whose current verdict asked for changes (they are the send-back; their names are the reviewers' own).
    let waitingFor: WaitingOn | null = null;
    if (!state.done && !state.archived && !workState) {
      const who = new Set<string>();
      if (state.tone === "choose") {
        for (const group of openGroups.get(k) ?? []) {
          for (const d of group) for (const p of owedOn(d)) who.add(p);
        }
        waitingFor = { on: "choice", who: [...who].map(nameOfKey) };
      } else if (
        state.tone === "review" &&
        members.some((d) => d.state === "changes_requested" && changesWaiting.has(d.id)) &&
        verdictsLine(members) !== null
      ) {
        // A routed send-back counted as in review (its label, #721 S-15): it still waits on the verdicts still owed.
        waitingFor = verdictsLine(members);
      } else if (state.tone === "review") {
        for (const d of members)
          if (!d.statusPage && superState(d.state) === "waiting" && !holds.has(d.id))
            for (const p of owedOn(d)) who.add(p);
        // Only held documents wait (#721 E6): on their owner, said with the hold, never "Waiting for reviewers". A hold
        // whose agent is rewriting it waits on that agent, as its state line says, not on the owner.
        const heldOn = members.filter((d) => holds.has(d.id) && !d.statusPage);
        const held = heldOn.find((d) => !holds.get(d.id)!.rewriting);
        const rewriting = heldOn.map((d) => holds.get(d.id)!.rewriting).find((rw) => rw !== null);
        waitingFor =
          who.size === 0 && held
            ? { on: "hold", owner: nameOf(held.ownerId) }
            : who.size === 0 && rewriting
              ? { on: "rewriting", agent: rewriting.name }
              : { on: "review", who: [...who].map(nameOfKey) };
      } else {
        // The agent working on it now (a live WorkingMark) has it, not the set's first writer (#721 MC4).
        const mark = setId ? working.get(setId) : undefined;
        const writer =
          (mark && mark.status !== "failed" ? mark.agentName : undefined) ??
          (set ? liveAgent(set.agentId)?.name : undefined) ??
          liveAgent(first.agentId)?.name ??
          nameOf(first.ownerId);
        const requestedBy = new Set<string>();
        if (state.tone === "changes")
          for (const d of members)
            if (d.state === "changes_requested") for (const p of requestedChangesOn(d)) requestedBy.add(p);
        // While reviewers still owe a verdict it waits on them, not on its writer, when a router acts once every
        // verdict is in, and always for a viewer who owes one. Without a router the writer may start on the changes at
        // once: everyone else sees it with the writer (as before). The line covers only the documents still owed one.
        // An agent's drafts left unsent, with no agent at work on the set now (#721 R7-14): its owner's turn.
        const live = mark && mark.status !== "failed";
        const unsent =
          !live &&
          state.tone !== "changes" &&
          members.some((d) => d.state === "draft" && d.agentId !== null && !partOf.has(d.id) && !d.statusPage);
        waitingFor = (state.tone === "changes" ? verdictsLine(members) : null) ??
          (unsent ? { on: "unsent", owner: nameOf(first.ownerId) } : null) ?? {
            on: "author",
            who: writer,
            changesRequested: state.tone === "changes",
            requestedBy: [...requestedBy].map(nameOfKey),
          };
      }
    }
    const waitingOn = waitingFor ? waitingOnText(waitingFor) : "";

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

    // The oldest Waiting document's age, in the router's time zone (the writer's, then UTC), against its threshold.
    const routerAgent = ageAgents.get((set ? set.routerAgentId : routerOfDoc.get(first.id)) ?? "");
    const writerAgent = ageAgents.get((set ? set.agentId : first.agentId) ?? "");
    const zone = ageTimeZone(routerAgent, writerAgent);
    const daysOf = new Map<string, number>();
    for (const d of members) {
      const since = waitingStart.get(d.id);
      // Waiting, or sent back while reviewers still owe a verdict (as the ask above).
      const waiting = superState(d.state) === "waiting" || (d.state === "changes_requested" && owedOn(d).length > 0);
      if (workState || d.statusPage || !waiting || !since) continue;
      daysOf.set(d.id, workingDaysBetween(since, now, zone));
    }
    const waitingDays = daysOf.size ? Math.max(...daysOf.values()) : null;
    const sinceOf = (id: string) => (daysOf.has(id) ? (waitingStart.get(id) ?? null) : null);
    const waitingSince = [...daysOf.keys()].reduce<Date | null>((a, id) => {
      const at = sinceOf(id);
      return at && (!a || at < a) ? at : a;
    }, null);
    const waitingThresholdDays = routerAgent?.waitingThresholdDays ?? null;

    const failed = setId ? (failedBy.get(setId) ?? null) : null;
    const visible = members.filter((d) => d.state !== "rejected");
    const rowAgent = set ? liveAgent(set.agentId) : liveAgent(first.agentId);
    const completable =
      setId !== null &&
      workState === null &&
      // A stage its router already moved on from, or ended (#721 R7-3): it reads Done, and there is nothing to mark.
      !decided.has(setId) &&
      members.every((d) => d.state !== "draft" && d.state !== "in_review" && d.state !== "changes_requested") &&
      !(working.get(setId) && working.get(setId)!.status !== "failed");
    const nextWriterOf = async (id: string) => {
      const name = await nextStageWriter(db, id);
      return name ? { nextStageWriter: name } : {};
    };
    const row: WorkRow = {
      id: setId ?? first.id,
      kind: setId ? "set" : "document",
      title: set ? setLabelOf(set, first.title) : first.title,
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
      // Sent back, but the viewer still owes a verdict: to them it waits for their review, never "Working".
      state: withWorkState(
        waitingFor?.on === "verdicts" && waitingFor.who.includes(YOU)
          ? { ...state, summary: WAITING_FOR_YOUR_REVIEW_TEXT, tone: "review" }
          : state,
        workState,
      ),
      waitingOn,
      waitingFor,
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
          label: d.label,
          superState: superState(d.state),
          outcome: outcome(d.state),
          version: d.version,
          pagePath: `/d/${d.id}`,
          ...actionsOf(d),
          approveHandsTo: lastToApprove(d) ? docRouterName(d) : null,
          asksYou: asking.has(d.id),
          othersWaitOnYou: othersWait.has(d.id),
          waitingDays: daysOf.get(d.id) ?? null,
          waitingSince: sinceOf(d.id),
          inputChanged: !redone && changedBy.has(d.id) && !holds.has(d.id),
          inputChangeCount: redone || holds.has(d.id) ? 0 : (changedBy.get(d.id)?.length ?? 0),
          onHold: holds.has(d.id),
          ...(holds.get(d.id)?.rewriting ? { holdRewriting: true as const } : {}),
          statusPage: d.statusPage,
          acceptedByAgent: acceptedBy.get(d.id) ?? null,
          ...(partOf.has(d.id) ? { partOf: partOf.get(d.id)! } : {}),
          ...(changesWaiting.has(d.id) ? { changesWaiting: true } : {}),
          ...(carried.has(d.id) ? { carried: true } : {}),
          stateLabel: stateLabelOf(d),
          ...(d.state === "finished" && facts.get(d.id)?.handoff
            ? { stateDetail: handoffDetailText(facts.get(d.id)!.handoff!) }
            : {}),
          ...(reopenedOf.has(d.id) && asking.has(d.id) ? { reopened: reopenedOf.get(d.id)! } : {}),
        })),
      rejectedCount: members.length - visible.length,
      canArchive: canArchiveAll(members, viewer.actsFor),
      archiveIds: members.filter((d) => d.state !== "archived").map((d) => d.id),
      canHold: setId !== null && (await canHoldSet(members)),
      canComplete: completable,
      ...(completable && setId ? await nextWriterOf(setId) : {}),
      working: setId ? (working.get(setId) ?? null) : null,
      ask,
      askedAt,
      othersWaitOnYou: othersWait.size > 0,
      spotChecks: rowSpotChecks.map((c) => ({ id: c.id, documentId: c.documentId })),
      workState,
      workStateReason: workState ? setReason(set?.id) : null,
      workStateBy: isEndedWork(workState) && set?.workStateById ? nameOf(set.workStateById) : null,
      ...(redone ? await rebuiltRow(db, set.id, accessViewer(viewer)) : {}),
      parkedWith: parkingIssue
        ? {
            workItemId: parkingIssue.id,
            provider: parkingIssue.provider,
            key: parkingIssue.key,
            // Never the issue's reason: it was redacted against the linked sets' agents, not this document's.
            reason: null,
          }
        : parkedWith(workState ? set : undefined),
      gate: set?.gate ?? false,
      gateTier: set?.gateTier ?? null,
      stage: set?.stage ?? null,
      ...(set && featureOf.has(set.id) ? { feature: featureOf.get(set.id)! } : {}),
      ...(set && decisionOf.has(set.id) ? { decision: decisionOf.get(set.id)! } : {}),
      waitingDays,
      waitingSince,
      waitingThresholdDays,
      overdue: isOverdue(waitingDays, waitingThresholdDays),
      inputChanged: !redone && members.some((d) => d.state !== "archived" && changedBy.has(d.id) && !holds.has(d.id)),
      inputChangeCount: members.reduce(
        (n, d) => n + (!redone && d.state !== "archived" && !holds.has(d.id) ? (changedBy.get(d.id)?.length ?? 0) : 0),
        0,
      ),
      onHold: members.some((d) => holds.has(d.id)),
      ...(setId === null && handoffDeciding(facts.get(first.id)?.handoff) ? { handoffPending: true as const } : {}),
      runFailed: failed,
      canResume: failed !== null && !workState && executable.has(failed.agentId),
    };
    // The viewer's verdicts with no outcome yet (Waiting for me's "Waiting for others", #721 X): a document in review
    // or sent back, the viewer's verdict on its current version, and nothing on it asking them.
    const reviewedByMe: ReviewedByMe[] = [];
    for (const d of workState || !opts.reviewed ? [] : members) {
      const mine = myVerdict(d);
      if (d.statusPage || asking.has(d.id) || (mine !== "approved" && mine !== "changes_requested")) continue;
      if (d.state !== "in_review" && d.state !== "changes_requested") continue;
      const me = (k: string) => k === principalId;
      const others = (keys: string[]) => keys.filter((k) => !me(k)).map(nameOfKey);
      const waitingFor = others(owedOn(d));
      reviewedByMe.push({
        documentId: d.id,
        title: d.title,
        setName: set ? row.title : null,
        linkText: docLinkText(docFeatureName(row), d.title),
        pagePath: `/d/${d.id}`,
        verdict: mine,
        version: d.version,
        approvedBy: others(approvedOn(d)),
        requestedBy: others(requestedChangesOn(d)),
        waitingFor,
        // Named only once every verdict is in: what the router does then (waiting-summary-text.ts othersNextText).
        // Not once its router has acted on the last verdict (a routing job exists for it).
        router: waitingFor.length === 0 && !routedVerdict.has(d.id) ? docRouterName(d) : null,
        routerStartsSoon: settlingVerdict.has(d.id),
        // An agent at work on its set now (#721 CG): its router deciding, or the agent it started.
        nextStage: nextStageOf(row.working),
        updatedAt: d.updatedAt,
      });
    }
    // Reviews the viewer still owed when someone else stopped or finished the set (#721 R6-4): told, not asked.
    const closedForMe: ClosedReview[] = [];
    const endedAt = set?.workStateAt ?? null;
    if (
      opts.reviewed &&
      set &&
      isEndedWork(set.workState) &&
      endedAt &&
      set.workStateById !== principalId &&
      now.getTime() - endedAt.getTime() < CLOSED_REVIEW_DAYS * 24 * 60 * 60 * 1000
    )
      for (const d of members) {
        if (d.statusPage || (d.state !== "in_review" && d.state !== "changes_requested")) continue;
        if (!owedOn(d).includes(principalId)) continue;
        closedForMe.push({
          documentId: d.id,
          title: d.title,
          linkText: docLinkText(docFeatureName(row), d.title),
          pagePath: `/d/${d.id}`,
          workState: set.workState,
          closedBy: set.workStateById ? nameOf(set.workStateById) : "Former member",
          closedAt: endedAt,
        });
      }
    // Each document sent back's own verdicts line (a project's document row reads its own, never its set's).
    const verdictsOf = new Map<string, WaitingOn>();
    if (waitingFor?.on === "verdicts")
      for (const d of members) {
        const line = d.state === "changes_requested" ? verdictsLine([d]) : null;
        if (line) verdictsOf.set(d.id, line);
      }
    out.push({
      row,
      setId,
      issue,
      verdictsOf,
      reviewedByMe,
      closedForMe,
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
