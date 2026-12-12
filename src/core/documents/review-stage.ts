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
 * Output: names (people's display names; agent names for members only), states and counts. No document text, notes
 * or run output reach it, so no secret value can.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { loadSetStages } from "../states/load.js";
import {
  actionsFor,
  documentState,
  stageView,
  type Action,
  type DocumentFacts,
  type DocumentState,
  type Facts,
  type StageFacts,
  type StageState,
  type StageView,
  type Verdict,
} from "../states/model.js";
import { stageWords } from "../states/words.js";

type Db = PrismaClient | Prisma.TransactionClient;

export interface ReviewStageView {
  /** "stage": the document is counted, so the page shows its stage's state; "document": its own state. */
  of: "stage" | "document";
  /** The stage's label (the set's name for a loose set). */
  label: string;
  state: StageState | DocumentState;
  headline: string;
  line: string | null;
  /** One line per marker (run failed, update incoming, parked, issue to confirm). */
  markers: string[];
  facts: Facts;
  /**
   * What section 13 offers this viewer, in order. It lists actions that have no endpoint yet (End stage, Run now,
   * Retry and so on); the page shows buttons only for those it can carry out.
   */
  actions: Action[];
}

export interface ReviewStage {
  view: ReviewStageView;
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
      currentVersion: { select: { number: true } },
    },
  });
  if (!doc?.setId) return null;
  // loadSetStages reads with the client's model API only, which a transaction client shares.
  const loaded = (await loadSetStages(db as PrismaClient, [doc.setId])).get(doc.setId);
  if (!loaded) return null;
  const owner = (await documentAccess(db, documentId, viewer)) === "owner";
  const guest = viewer.kind === "guest";
  // A share-link guest is outside the instance: no agent names (as review.ts routingView and the lock banner).
  const facts = guest ? withoutAgentNames(loaded.facts) : loaded.facts;

  const counted = facts.counted.find((d) => d.id === documentId);
  if (!counted) {
    const own = facts.options.find((d) => d.id === documentId) ?? {
      id: documentId,
      reviewState: doc.reviewState,
      version: doc.currentVersion?.number ?? 1,
      run: null,
      reviewers: [],
    };
    const state = documentState(own, { chosenDocumentId: facts.chosenDocumentId });
    const chosen = state === "not_chosen" ? await chosenName(db, facts.chosenDocumentId) : null;
    // `main` stored an option that lost a choice as rejected; Reopen is how it comes back until Choose this instead
    // has its own endpoint.
    const actions = actionsFor({ document: state }, { isOwner: owner });
    return {
      view: {
        of: "document",
        label: loaded.label,
        state,
        ...documentWords(state, chosen),
        markers: [],
        facts: { done: state === "not_chosen", holder: [], working: false },
        actions,
      },
      mine: null,
    };
  }

  const principalId = viewer.kind === "principal" ? viewer.principalId : null;
  const reviewerId = principalId ?? (viewer.kind === "guest" ? viewer.guestId : null);
  const listed = reviewerId !== null ? counted.reviewers.find((r) => r.id === reviewerId) : undefined;
  const finalApprover = principalId !== null && principalId === doc.finalApproverId;
  const full = stageView(facts);
  // A bundle's reviewer reviews one document of it: their actions follow that document, inside the stage's outcome
  // and markers, so a draft elsewhere in the bundle never takes this document's review away.
  const mineView =
    facts.shape === "bundle" && facts.counted.length > 1 ? stageView({ ...facts, counted: [counted] }) : full;
  // A loose set ends at Approved (no router comes next): its owner may reopen it, as at the last stage of a project.
  const ownerView: StageView = facts.loose && full.state === "approved" ? { ...full, state: "last_stage_done" } : full;
  const actions: Action[] = [...actionsFor(ownerView, { isOwner: owner })];
  if (listed) {
    actions.push(...actionsFor(mineView, { isOwner: false, reviewer: { verdict: listed.verdict, finalApprover } }));
  } else if (finalApprover) {
    // A final approver who was not asked to review gives no verdict, but may still approve without waiting.
    const theirs = actionsFor(mineView, { isOwner: false, reviewer: { verdict: null, finalApprover: true } });
    actions.push(...theirs.filter((a) => a === "approve_without_waiting"));
  }
  const words = stageWords(loaded.label, full).page;
  return {
    view: {
      of: "stage",
      label: loaded.label,
      state: full.state,
      headline: words.headline,
      line: words.line,
      markers: words.markers,
      facts: full.facts,
      actions: [...new Set(actions)],
    },
    mine: listed?.verdict ?? null,
  };
}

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
 * (Reopen is the endpoint that brings it back into its set).
 */
export const reopenOffered = (stage: ReviewStage, reviewState: string): boolean =>
  stage.view.actions.includes("reopen") ||
  (reviewState === "rejected" && stage.view.actions.includes("choose_this_instead"));

/** A document read on its own (spec section 12's Not chosen and Archived rows; the others by their state name). */
function documentWords(state: DocumentState, chosen: string | null): { headline: string; line: string | null } {
  switch (state) {
    case "not_chosen":
      return { headline: chosen ? `Not chosen · ${chosen} was picked` : "Not chosen", line: null };
    case "archived":
      return { headline: "Archived", line: "Unarchive to bring it back" };
    case "being_written":
      return { headline: "Being written", line: null };
    case "being_revised":
      return { headline: "Being revised", line: null };
    case "in_review":
      return { headline: "In review", line: null };
    case "changes_asked":
      return { headline: "Changes asked", line: null };
    case "approved":
      return { headline: "Approved", line: null };
  }
}

/** The chosen option's label, else its title. */
async function chosenName(db: Db, id: string | null): Promise<string | null> {
  if (!id) return null;
  const d = await db.document.findUnique({ where: { id }, select: { option: true, title: true } });
  return d ? (d.option ?? d.title) : null;
}

/** The facts with the router and every writer's agent name left out (the words then say "the writer"). */
function withoutAgentNames(f: StageFacts): StageFacts {
  const strip = (d: DocumentFacts): DocumentFacts => (d.run ? { ...d, run: { ...d.run, agent: "the writer" } } : d);
  return { ...f, router: null, counted: f.counted.map(strip), options: f.options.map(strip) };
}
