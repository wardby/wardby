/**
 * The document page's stage part (spec sections 12 and 13): for a document in a set, the words, the three facts and
 * the actions it offers this viewer, read from the one state function (states/model.ts) and the one words function
 * (states/words.ts). A counted document shows its stage; an option, a document that is no longer current, a not-chosen
 * or an archived one shows its own state. A document in no set has no stage part, and keeps the review rules of
 * review.ts alone.
 *
 * review.ts narrows its `can` flags and refuses its actions by this list, so the server never allows what the page
 * does not offer. It only ever narrows: the access checks stay in review.ts.
 *
 * Output: names (people's display names; agent names for members only), states and counts, and an ended project's
 * reason in the stage line: text a person wrote, redacted by exact value before it was stored (projects/actions.ts),
 * shown to people who can read the stage. No document text, notes or run output reach it.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { loadDocumentStages, loadSetStages, readableFacts } from "../states/load.js";
import {
  actionsFor,
  documentState,
  projectActions,
  stageView,
  type Action,
  type DocumentFacts,
  type DocumentState,
  type Facts,
  type StageFacts,
  type ProjectState,
  type StageState,
  type Verdict,
  waitsOn,
} from "../states/model.js";
import type { ProjectActionKind } from "../projects/actions.js";
import { documentWords, stageWords } from "../states/words.js";
import { actsForOwner } from "../grants.js";
import { issueRef } from "../work/issue-refs.js";

type Db = PrismaClient | Prisma.TransactionClient;

export interface ReviewStageView {
  /** "stage": the document is counted, so the page shows its stage's state; "document": its own state. */
  of: "stage" | "document";
  /** The stage's label (the set's name for a loose set). */
  label: string;
  state: StageState | DocumentState;
  headline: string;
  line: string | null;
  facts: Facts;
  /**
   * Whether this document waits on this viewer now (states/model.ts waitsOn): the Review tab asks them for their next
   * step only then. A reviewer whose verdict on the current version is given sees who it waits for instead.
   */
  waitingOnMe: boolean;
  /**
   * What section 13 offers this viewer, in order. It lists actions that have no endpoint yet (Run now,
   * Retry and so on); the page shows buttons only for those it can carry out.
   */
  actions: Action[];
  /**
   * The two issues of an "issue to confirm" marker, as refs (`jira:KEY`), for the project's owner only: the project's
   * (null when it has none any more) and the set's. Keys only, never titles.
   */
  issueChoice?: { project: string | null; set: string };
  /**
   * The project's own actions (spec section 13: Park · Stop · Mark done, Unpark · Change date, Reopen), for the
   * project's owner only: its id, state, the actions offered and the park date. Ids, enums and a date only.
   */
  project?: ReviewProject;
}

export interface ReviewProject {
  id: string;
  state: ProjectState;
  actions: ProjectActionKind[];
  /** ISO date-time, or null (not parked, or parked with no date). */
  parkedUntil: string | null;
}

export interface ReviewStage {
  view: ReviewStageView;
  /** The whole stage's state, even when the page shows the document's own (an option, a not-chosen one). */
  stageState: StageState;
  /** A loose set (no project): `main`'s writer rules still apply to Reopen there. */
  loose: boolean;
  /** The viewer's verdict on the current version, when they are one of its reviewers. */
  mine: Verdict | null;
}

/**
 * The stage part for one document as `viewer` sees it, or null for a document in no set (or one that no longer
 * exists). `db` may be a transaction, so an action checks the same snapshot it writes in.
 */
export async function reviewStage(db: Db, documentId: string, viewer: Viewer): Promise<ReviewStage | null> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: {
      setId: true,
      reviewState: true,
      finalApproverId: true,
      option: true,
      planSetId: true,
      currentVersion: { select: { number: true } },
    },
  });
  if (!doc) return null;
  // A document in no set is its own stage, loaded as the Work card loads it (states/load.ts loadDocumentStages), so
  // the page and the card show the same words. Both loaders read with the client's model API only, which a
  // transaction client shares.
  const loaded = doc.setId
    ? (await loadSetStages(db, [doc.setId])).get(doc.setId)
    : (await loadDocumentStages(db, [documentId])).get(documentId);
  if (!loaded) return null;
  const owner = (await documentAccess(db, documentId, viewer)) === "owner";
  const guest = viewer.kind === "guest";
  // Only the set's documents this viewer can open feed the stage: no name, verdict or count from one they cannot.
  const others = [...loaded.facts.counted, ...loaded.facts.options].map((d) => d.id).filter((id) => id !== documentId);
  const readable = new Set([documentId]);
  for (const id of new Set(others)) if ((await documentAccess(db, id, viewer)) !== "none") readable.add(id);
  const visible = readableFacts(loaded.facts, (id) => readable.has(id));
  // A share-link guest is outside the instance: no agent names (as review.ts routingView and the lock banner), and no
  // end reason (it was written for the project's people).
  const facts = guest ? forGuest(visible) : visible;

  const full = stageView(facts);
  const loose = facts.loose === true;
  const project = loaded.projectId ? await projectFor(db, loaded.projectId, viewer) : null;
  const counted = facts.counted.find((d) => d.id === documentId);
  if (!counted) {
    const option = facts.options.find((d) => d.id === documentId);
    const own = option ?? {
      id: documentId,
      reviewState: doc.reviewState,
      version: doc.currentVersion?.number ?? 1,
      run: null,
      reviewers: [],
      ...(doc.option || doc.planSetId ? { option: true } : {}),
    };
    // An option of the stage reads Option, Chosen or Not chosen (documentState). Any other document the stage does
    // not count, that is not an option or a plan document, is Content: never reviewed (docs/states.md).
    const content = !option && !doc.option && !doc.planSetId && doc.reviewState !== "archived";
    const state = content
      ? "content"
      : documentState(own, option ? { chosenDocumentId: facts.chosenDocumentId } : undefined);
    const chosen = state === "not_chosen" ? await chosenName(db, facts.chosenDocumentId) : null;
    // `main` stored an option that lost a choice as rejected; Reopen is how it comes back until Choose this instead
    // has its own endpoint.
    const actions = actionsFor({ document: state, stage: full.state }, { isOwner: owner });
    return {
      view: {
        of: "document",
        label: loaded.label,
        state,
        ...(({ label, detail }) => ({ headline: label, line: detail }))(documentWords(state, chosen)),
        facts: { done: state === "not_chosen" || state === "chosen", holder: [], holderIds: [], working: false },
        waitingOnMe: false,
        actions,
        ...(project ? { project } : {}),
      },
      stageState: full.state,
      loose,
      mine: null,
    };
  }

  const principalId = viewer.kind === "principal" ? viewer.principalId : null;
  const reviewerId = principalId ?? (viewer.kind === "guest" ? viewer.guestId : null);
  const listed = reviewerId !== null ? counted.reviewers.find((r) => r.id === reviewerId) : undefined;
  const finalApprover = principalId !== null && principalId === doc.finalApproverId;
  // A bundle's reviewer reviews one document of it: their actions follow that document, inside the stage's outcome
  // and markers, so a draft elsewhere in the bundle never takes this document's review away.
  const mineView =
    facts.shape === "bundle" && facts.counted.length > 1 ? stageView({ ...facts, counted: [counted] }) : full;
  const actions: Action[] = [...actionsFor(full, { isOwner: owner })];
  if (listed) {
    actions.push(...actionsFor(mineView, { isOwner: false, reviewer: { verdict: listed.verdict, finalApprover } }));
  } else if (finalApprover) {
    // A final approver who was not asked to review gives no verdict, but may still approve without waiting.
    const theirs = actionsFor(mineView, { isOwner: false, reviewer: { verdict: null, finalApprover: true } });
    actions.push(...theirs.filter((a) => a === "approve_without_waiting"));
  }
  // The issue to confirm is the project owner's to settle (spec section 9), whoever owns the document.
  const issueChoice = full.markers.issueToConfirm && doc.setId ? await issueChoiceFor(db, doc.setId, viewer) : null;
  const offered: Action[] = actions.filter((a) => a !== "use_project_issue" && a !== "switch_project_issue");
  if (issueChoice) offered.push("use_project_issue", "switch_project_issue");
  const words = stageWords(loaded.label, full);
  // This document's own part of the stage (a bundle's other documents do not make this page wait on the viewer).
  const acting = viewerActing(viewer);
  const ownerActs = acting !== null && actsForOwner(acting, facts.owner.id);
  const waitingOnMe = waitsOn(mineView.facts, facts.owner.id, { id: reviewerId, actsForOwner: ownerActs });
  return {
    view: {
      of: "stage",
      label: loaded.label,
      state: full.state,
      headline: words.label,
      line: words.detail,
      facts: full.facts,
      waitingOnMe,
      actions: [...new Set(offered)],
      ...(issueChoice ? { issueChoice } : {}),
      ...(project ? { project } : {}),
    },
    stageState: full.state,
    loose,
    mine: listed?.verdict ?? null,
  };
}

/** Every principal a signed-in viewer acts for (its own, then its Teams'), or null for anyone else. */
const viewerActing = (viewer: Viewer): readonly string[] | null =>
  viewer.kind === "principal" ? (viewer.actsFor ?? [viewer.principalId]) : null;

/** Whether a reviewer may give `verdict` now: offered as such, or as Change my verdict (re-giving the other one). */
export function verdictOffered(stage: ReviewStage, verdict: Verdict): boolean {
  const a = stage.view.actions;
  if (a.includes(verdict === "approved" ? "approve" : "request_changes")) return true;
  return a.includes("change_my_verdict") && stage.mine !== null;
}

/** Whether any verdict is offered (Approve, Request changes or Change my verdict). */
export const reviewOffered = (stage: ReviewStage): boolean =>
  stage.view.actions.some((a) => a === "approve" || a === "request_changes" || a === "change_my_verdict");

/**
 * Whether Reopen is offered: the stage's Reopen, or, for a document `main` stored as rejected, Choose this instead
 * (Reopen is the endpoint that brings it back into its set). In a loose set `main`'s rule stands: any writer may
 * reopen an approved or rejected document there, one by one, whatever its siblings are doing.
 */
export const reopenOffered = (stage: ReviewStage, reviewState: string): boolean =>
  stage.loose ||
  stage.view.actions.includes("reopen") ||
  (reviewState === "rejected" && stage.view.actions.includes("choose_this_instead"));

/** A stage the work has left (ended, moved on, last stage done): nothing in it is rejected or chosen any more. */
const CLOSED = new Set<StageState>(["ended", "moved_on", "last_stage_done"]);

/** Whether Reject (and so a choice, which rejects the other options) is still open in the document's stage. */
export const rejectOffered = (stage: ReviewStage): boolean => !CLOSED.has(stage.stageState);

/** The issue to confirm on a stage's set, when the viewer owns the stage's project; else null. */
async function issueChoiceFor(
  db: Db,
  setId: string,
  viewer: Viewer,
): Promise<{ project: string | null; set: string } | null> {
  if (viewer.kind !== "principal") return null;
  const stage = await db.stage.findUnique({
    where: { setId },
    select: { project: { select: { ownerId: true, workItem: { select: { provider: true, key: true } } } } },
  });
  if (!stage || !actsForOwner(viewer.actsFor ?? [viewer.principalId], stage.project.ownerId)) return null;
  const pending = await db.workIssueLink.findFirst({
    where: { setId, detachedAt: null, pending: true },
    orderBy: { createdAt: "asc" },
    select: { workItem: { select: { provider: true, key: true } } },
  });
  if (!pending) return null;
  return { project: stage.project.workItem ? issueRef(stage.project.workItem) : null, set: issueRef(pending.workItem) };
}

/** What the project's owner may do to the project itself; null for anyone else. */
async function projectFor(db: Db, projectId: string, viewer: Viewer): Promise<ReviewProject | null> {
  if (viewer.kind !== "principal") return null;
  const row = await db.project.findUnique({
    where: { id: projectId },
    select: { ownerId: true, state: true, parkedUntil: true },
  });
  if (!row || !actsForOwner(viewer.actsFor ?? [viewer.principalId], row.ownerId)) return null;
  const state = row.state as ProjectState;
  const actions: ProjectActionKind[] = projectActions(state).flatMap((a): ProjectActionKind[] =>
    a === "attach_issue" ? [] : a === "unpark" ? ["unpark", "change_date"] : [a],
  );
  return { id: projectId, state, actions, parkedUntil: row.parkedUntil?.toISOString() ?? null };
}

/** The chosen option's label, else its title. */
async function chosenName(db: Db, id: string | null): Promise<string | null> {
  if (!id) return null;
  const d = await db.document.findUnique({ where: { id }, select: { option: true, title: true } });
  return d ? (d.option ?? d.title) : null;
}

/** The facts with the router, every writer's agent name and the end reason left out (the words then say "the writer"). */
function forGuest(f: StageFacts): StageFacts {
  const strip = (d: DocumentFacts): DocumentFacts => (d.run ? { ...d, run: { ...d.run, agent: "the writer" } } : d);
  const ended = f.ended ? { ...f.ended, reason: null } : f.ended;
  return { ...f, router: null, ended, counted: f.counted.map(strip), options: f.options.map(strip) };
}
