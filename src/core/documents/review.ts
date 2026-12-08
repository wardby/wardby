/**
 * Document review actions (spec "States", "Roles", "Concurrency"). Every action runs in one
 * Serializable transaction (withSerializableRetry + preferIndexScans, as publishVersion) that reads
 * the document row, the current version number, the reviewers and the latest force event,
 * checks the action, writes, recomputes the state with the pure rule (review-state.ts) and
 * appends one event. Live pages are told after the commit (`review`; a reopen, which also writes a version,
 * sends `version` too).
 *
 * Time: the events are the document's history, read in timestamp order, so one action takes its verdict
 * time and its event time from one clock, the database's, read inside the transaction after its reads, and
 * always later than the document's newest review event. An action that saw an earlier one in its snapshot is
 * therefore always stamped after it.
 *
 * Access: each action checks access once early (to fail fast and to find the agent for redaction) and again
 * inside its transaction, so a grant or share link revoked in between is seen.
 *
 * Secrets: notes are redacted by exact value against the document agent's secret values before the
 * transaction, as comment bodies are; events carry ids, states, version numbers and notes only.
 * Errors are codes; nothing here logs.
 */
import { carriedIds, isCarried, type CarriedDb } from "./carried.js";
import { optionGroup } from "./option-family.js";
import { labelFits, labelsForDocument, labelStillFits } from "./labels.js";
import { inputChanged, notifyDependents, visibleInputChanges, type VisibleInputChange } from "./input-changed.js";
import {
  assertHoldOverride,
  assertNotOnHold,
  DOCUMENT_ON_HOLD_OUTCOME,
  HOLD_OWNER_UNNAMED,
  documentHold,
  heldRoutingTexts,
  holdFacts,
} from "./hold.js";
import { runFailed, type FailedRun } from "../work/run-failed.js";
import { markSpotChecksDisagreedIn } from "./spot-checks.js";
import { Prisma, type PrismaClient } from "#prisma";
import { accessFor, atLeast, principalGranteeKey } from "../grants.js";
import type { loadAgentSecretValues } from "../secret-guard.js";
import { preferIndexScans, withSerializableRetry } from "../serializable-retry.js";
import { documentAccess, requireDocumentAccess, type DocumentAccess, type Viewer } from "./access.js";
import { mentionCandidates, principalNames } from "./comments.js";
import { resolveRouter } from "../review-routing/lineage.js";
import {
  AWAITING_VERDICTS,
  owedVerdicts,
  postponeSettling,
  SETTLE_KINDS,
  SETTLE_LEASED,
  SETTLING,
  SUPERSEDED,
  NEVER_SUPERSEDES,
} from "../review-routing/settle.js";
import {
  afterVerdictText,
  decisionEnd,
  decisionText,
  routerDecisionOf,
  documentStateLine,
  nextLoopStage,
  reopenLinesOf,
  stateBlock,
  type StateBlock,
  noteAfterStartText,
  noteQueuedText,
  reviewAsIsEventText,
  rewriteEventText,
  tooLateRouterStartedText,
  tooLateToTakeBackText,
  type HoldFacts,
  type StateFacts,
  type StateLine,
  type WrittenFrom,
  type VerdictChangeFacts,
  type StageFromFacts,
  rejectWindowText,
  supersededText,
  newestDecisionOf,
} from "../work/state.js";
import { stageFromOf } from "./stage-from.js";
import { handoffFacts, listedStateFacts } from "./state-facts.js";
import { writtenFrom } from "./late-notes.js";
import { dependentHoldOf, doAfterOf, type DependentHold, type LinkedDocument } from "./review-order.js";
import { notifyThreadDependents } from "./dependents.js";
import { earlierSetsOf } from "../work/earlier-sets.js";
import { draftPartOf, partOfTitle } from "./draft-part-of.js";
import { notifyDocumentChange } from "./events.js";
import { planSetIsReport } from "../plans/report.js";
import { groupFinishJobEventId, groupMembers, groupStillOpen } from "./alternative-group.js";
import { runReviewHooks } from "./review-hooks.js";
import { loadContent } from "./files.js";
import { formatFor } from "./formats/index.js";
import { DOCUMENT_WRITE_ATTEMPTS, MAX_REVIEW_EVENTS, MAX_REVIEW_NOTE_CHARS, MAX_REVIEWERS } from "./limits.js";
import type { FinishThen } from "./start-over.js";
import { BRIEF_EDIT_HELD_OUTCOME, briefHandoffs, type BriefHandoff } from "./brief-handoff.js";
import { briefLiveProject, briefStages, rebuiltCopyOf, rebuiltFromOf, stageAfterUnchecked } from "./next-stage.js";
import { REDO_REASON } from "./brief-addition-words.js";
import { withProjectEnd } from "./brief-project-end.js";
import { assertWorkWritable } from "../work/work-state.js";
import { briefAdditionOf } from "./brief-addition.js";
import { documentSecretValues, redactForDocumentAgent } from "./redact.js";
import { redactExactSecretValues } from "../secret-spans.js";
import { stageVersion, writeVersion } from "./version-write.js";
import {
  approvedCount,
  computeReviewState,
  countsNow,
  forceCounts,
  isEndedWork,
  asWorkHold,
  isLocked,
  isReviewState,
  overriddenReviewerIds,
  outcome,
  overrideSentence,
  reviewerCounts,
  superState,
  type Mark,
  type Outcome,
  type ReviewEventKind,
  type ReviewState,
  type RuleInput,
  type SuperState,
  type Verdict,
} from "./review-state.js";
import { liveAgentWhere } from "../live-agent.js";
import { changesWaitingDocs } from "./review-round.js";
import { agentsOfSets, redactReasons } from "../work/park-reason.js";

export type Cipher = Parameters<typeof loadAgentSecretValues>[1];
type Tx = Prisma.TransactionClient;

export class ReviewVersionConflictError extends Error {
  constructor(readonly currentVersion: number) {
    super("document_version_conflict");
    this.name = "ReviewVersionConflictError";
  }
}

export interface ReviewerView {
  id: string;
  kind: "member" | "guest";
  /** A principal id or `guest:<guestId>` (the form submit_for_review takes). */
  ref: string;
  name: string;
  verdict: Verdict;
  versionNumber: number | null;
  note: string | null;
  verdictAt: Date | null;
  /** The verdict counts now (it is on the current version). */
  current: boolean;
  me: boolean;
  /**
   * Comments this reviewer wrote (not deleted) since the current version was published: a count only, of comments
   * the Comments panel already shows the same viewer.
   */
  commentCount: number;
  /**
   * Those comments' ids, the newest REVIEWER_COMMENT_IDS of them (all of them when commentCount is no more), so the
   * Comments panel can show the comments counted (this reviewer's, on this version) without the viewer being given
   * anyone's principal id.
   */
  commentIds: string[];
  /**
   * The note (on a current verdict) was saved after the document written from this one was started (`title`, as the
   * viewer reads it) or, before one exists, after the router started (`router`): it did not reach it (#721 change 2;
   * state.ts noteAddedAfterText). Absent otherwise.
   */
  noteLate?: { title: string | null; router: string | null };
  /**
   * The verdict was changed (approve ⇄ request changes on the same version) after the document written from this one
   * was started, or before one exists after the router started (#721 recovery 2; state.ts verdictChangedAfterText):
   * that document, or the router's run, does not see the change. Absent otherwise.
   */
  /** heldFor: the change put that document on hold for its owner (#721 E7), whose name it is. */
  verdictLate?: { title: string | null; router: string | null; heldFor?: string | null };
}

export interface ReviewEventView {
  id: string;
  kind: ReviewEventKind;
  actorRef: string | null;
  /** A person's or guest's name; a run's agent's name ("Agent" for a share-link visitor, or when the run is gone). */
  actorName: string;
  fromState: ReviewState;
  toState: ReviewState;
  versionNumber: number;
  note: string | null;
  overridden: string[];
  /** On a `rejected` event: a person's Reject, or a choice of another option. Null on every other event. */
  declinedBy: "person" | "choice" | null;
  /** On an `agent_accepted` event: what the close was decided on (numbers and a gate kind). Null on every other. */
  evidence: GateEvidence | null;
  /**
   * On a `finished` event of a brief whose project still ran (#721 R16 4.3): what its owner chose, recorded with the
   * finish (keep going, redo from a stage, start over). Absent on every other event.
   */
  then?: FinishThen;
  /** On a `replaced` event: the loop carried this stage into a later one (a stage close, #721 FR1), not a replacement. */
  carried?: true;
  /**
   * On a hold's `review_as_is` or `rewrite_requested` event (#721 hold and rerun): History's words after the actor's
   * name, naming the inputs and their versions, or the agent (state.ts reviewAsIsEventText, rewriteEventText).
   */
  text?: string;
  createdAt: Date;
}

/** An agent's close of a gate (accept-gate.ts): its level, the gate's tier and the record behind the level. */
export interface GateEvidence {
  gateKind: string;
  level: number;
  tier: number;
  calls: number;
  agreement: number;
  seriousMisses: number;
  windowDays: number;
  rulesVersion: number;
}

export interface ReviewCan {
  submit: boolean;
  review: boolean;
  force: boolean;
  reopen: boolean;
  /** Reject this document (rejectDocument): only in a set, never a plan's plan.md. */
  reject: boolean;
  /** Choose this document over others in a set (chooseOption): approve it (or it is approved) and reject them. */
  choose: boolean;
  archive: boolean;
  unarchive: boolean;
  /** Finish this document without review (finish.ts): finishRefusal finds nothing to refuse. */
  finish: boolean;
  /**
   * Hand a finished brief to its router again (finish.ts handToRouterAgain, #721 proposal 1): the person who owns it
   * (Finish's own permission), once its router's run on the newest finish started nothing.
   */
  handAgain?: boolean;
  /**
   * Take a finished brief back to a draft (finish.ts takeBackFinish, #721 recovery 3): the person who owns it, while
   * its hand-off has started no agent. The core may still refuse too_late (its router's run is going and they may not
   * stop it).
   */
  takeBack?: boolean;
  /**
   * Add to the brief (#721 R6-8, brief-addition.ts): the person who owns a finished brief once its hand-off started an
   * agent. Nothing is called: the page puts the cursor in the brief, whose new version is the way (addToBrief says how).
   */
  addToBrief?: boolean;
  /**
   * Stop the work its router started (finish.ts stopHandoff): the person who owns a finished brief once an agent was
   * started from it ("Too late to take back: <agent> is already working.").
   */
  stopHandoff?: boolean;
  /** Clear the Input changed flag (input-changed.ts): a person with write access, while it is flagged. */
  clearInputChange: boolean;
  /** Mark this document replaced by a newer one (replace.ts): a person with write access, on a document that can be. */
  replace: boolean;
  /**
   * The set's gate toggle and tier (set-flags.ts): the person who owns the set. Never to make a report set a gate
   * (setGate refuses it); only to remove a gate such a set somehow has.
   */
  gate: boolean;
}

export interface ReviewView {
  documentId: string;
  state: ReviewState;
  /** Its set's work was stopped or marked done (#721 recovery 4): the state line says so. Absent otherwise. */
  workState?: "stopped" | "completed" | null;
  /**
   * Who stopped it or marked it done, and a stop's reason (redacted on read; text, never structure on MCP), for a
   * member's view (#721 R15 1.8). Absent for a visitor, a redo, and open work.
   */
  workEndedBy?: { name: string | null; reason: string | null };
  /** Stopped by a redo (start-over.ts): its stage is being built again from a new version of its brief. */
  workRebuilt?: boolean;
  /**
   * A stage built again by a redo, on its new copy (critic round 13): the stopped copy it replaced, when the viewer
   * may read it, and the brief version it was built again from. Absent otherwise.
   */
  rebuiltFrom?: { documentId: string; title: string; version: number };
  /** With workRebuilt, once written and readable by the viewer: the stage's new copy (its reviewed document). */
  rebuiltInto?: { documentId: string; title: string };
  /** Reject on an approved loop document: until when it is offered (#721 R8-3, rejectWindowText). Absent otherwise. */
  rejectWindow?: string;
  /**
   * A finished brief its owner can no longer take back (#721 X3): why, in the page's words ("Too late: <router> already
   * started <agent>.", or "Too late to take back: <agent> is already working." while it writes). Absent or null
   * otherwise. Agent names only.
   */
  takeBackTooLate?: string | null;
  /**
   * A finished brief its owner can no longer take back (#721 R6-8): how to add to it and what an edit does to the
   * running work (brief-addition-words.ts addToBriefText). Absent otherwise. Agent names and version numbers only.
   */
  addToBrief?: string | null;
  /**
   * A brief back in draft after a hand-off that started an agent (#721 R6-8): what finishing it again does
   * (handAgainAfterEditText). Absent otherwise.
   */
  handAgainAfterEdit?: string | null;
  /** On hold (#721 hold and rerun): null when not (and for a share-link visitor). */
  hold?: ReviewHoldView | null;
  currentVersion: number;
  progress: { approved: number; total: number };
  reviewers: ReviewerView[];
  finalApprover: { principalId: string; name: string; me: boolean } | null;
  forced: { byName: string; versionNumber: number; notes: string[] } | null;
  /** Newest first, at most MAX_REVIEW_EVENTS. */
  events: ReviewEventView[];
  /** Where review actions go now and where the newest went (names are stored, redacted text). */
  /** Null for a share-link guest (named or anonymous): the page shows them no Routing section. */
  routing: ReviewRoutingView | null;
  can: ReviewCan;
  /** Who declined it now: from the latest `rejected` event on the current version, only while the state is rejected; else null. */
  declinedBy: "person" | "choice" | null;
  /**
   * The newer document that replaced this one, while the state is replaced; else null. `carried`: the loop closed this
   * stage and carried its points into that document (a stage close), not a replacement of the same document.
   */
  replacedBy: { id: string; title: string; carried: boolean; stage?: string | null } | null;
  /** The loop label set on it (labels.ts), stored redacted; null when none. */
  label: string | null;
  /** The labels its router declares that fit the document's state now: what a person with write access may pick. */
  labelOptions: string[];
  /**
   * The newest document written from this one that the viewer can read (late-notes.ts writtenFrom): its title, owner
   * and agent names, for the late-note wording (state.ts noteAfterStartText). Null for a share-link visitor or none.
   */
  writtenFrom: WrittenFrom | null;
  /**
   * Review order (#721 E3, review-order.ts): for a reviewer who still owes a verdict, the input it was written from
   * that is still in review and that they can read; the panel says "Do this after <title>." above the verdict
   * buttons. Null otherwise.
   */
  doAfter: LinkedDocument | null;
  /**
   * A document written from this one that is on hold because of it (#721 E6, review-order.ts), readable by the
   * viewer: the page's banner shows its hold. Null otherwise, and for a share-link visitor.
   */
  dependentHold: DependentHold | null;
  /**
   * The viewer's own verdict change on the current version (#721 R6-5): its verdict now, given after the other one on
   * the same version, in time (before any router run on this version started) or late (the reviewer row's
   * verdictLate). Null when the viewer's verdict is not a change, or the change is neither (a change back to what the
   * run already read). The panel and review_document answer it in one sentence (state.ts verdictChangeAnswerText).
   */
  myChange?: VerdictChangeFacts | null;
  /**
   * To a reviewer of this document while it is open to verdicts (#721 R6-3, stage-from.ts): the next stage written
   * from another version of it (or from this one before its review ended), what it uses and where it stands. The panel
   * and review_document / get_document say it (state.ts stageFromText). Null otherwise.
   */
  stageFrom?: StageFromFacts | null;
  /**
   * The one state line (#721 proposal 2, work/state.ts documentStateLine): the label every surface shows and the review
   * panel's one sentence.
   */
  stateLine: StateLine;
  /** The same state in structure, for MCP (#721 change 7 item 1): no title or loop label in its label. */
  stateBlock: StateBlock;
  /** The state's super state and, once closed, its outcome (review-state.ts). */
  superState: SuperState;
  outcome: Outcome | null;
  /** Input changed and Run failed (#721): ids, versions and a status only. Empty for a share-link visitor. */
  flags: ReviewFlags;
  /** While an agent's close decides the state (#721 §11): who closed it, at which level and tier; else null. */
  acceptedByAgent: { agentName: string; level: number; tier: number } | null;
  /**
   * A draft whose set has moved on (draft-part-of.ts): the document in review it is part of (its title, when the
   * viewer can read it) or its set's name. It reads "Draft · part of <this>". Null otherwise, and for a share-link
   * visitor.
   */
  partOf: string | null;
  /**
   * partOf names a sibling whose review round is open (in review, or changes requested while its round is undecided:
   * draft-part-of.ts), not a routed group: the page offers no "Finish and hand to <router>" then (finishing would start
   * the router mid-review; Mark finished stays under Owner actions). False otherwise.
   */
  partOfRound: boolean;
  /**
   * Sent back, with its round undecided (a reviewer still owes a verdict, or its router has not acted) and no agent
   * working on it (review-round.ts changesWaitingDocs): it reads "Waiting · changes requested" (#721 WS).
   */
  changesWaiting: boolean;
  /**
   * The document's set when it is in one and the viewer is a member: its id, gate and tier, and whether it is a report
   * set (plans/report.ts: never a gate, and its run's new version keeps a finished document finished). Null outside
   * a set.
   */
  set: {
    id: string;
    gate: boolean;
    gateKind: string | null;
    gateTier: number | null;
    report: boolean;
    /** The set's stage label (#721), e.g. "Critique". */
    stage: string | null;
    /** The document is one of the set's draft options (not the document the set is reviewed by). */
    option: boolean;
    /**
     * The stage label the approval count names the document by ("0 of 3 reviewers approved this Critique"): the
     * set's, only when its work holds earlier stages (an earlier set with a stage label: earlierSetsOf), so other
     * documents' reviews are nearby. Null otherwise.
     */
    countStage: string | null;
  } | null;
}

/** On hold (#721 hold and rerun, hold.ts), as one viewer may see it: the state line's facts and the owner's choices. */
export interface ReviewHoldView {
  facts: HoldFacts;
  /** Who decides: the owner's name. */
  owner: string;
  /** The agent a rewrite starts; null when it has none. */
  agent: string | null;
  isOwner: boolean;
  /** Rewrite with <agent>: a writer, while it has a live agent and is a document (not a design), not already rewriting. */
  canRewrite: boolean;
  /** Review as is: a writer (clear_input_change). */
  canReviewAsIs: boolean;
  rewriting: boolean;
  /** Its agent's budget group, for the rewrite's confirm: only to a viewer who may rewrite it; else null. */
  budgetGroup: string | null;
  /** A design: its agent cannot rewrite it (the line in place of Rewrite says so). */
  design: boolean;
  inputs: { inputDocumentId: string; from: number; to: number }[];
  /** The verdict changes, each with its late item's id (what a send of it takes). */
  verdictChanges: { inputDocumentId: string; lateItemId: string }[];
}

/** The flags a document carries: the direct inputs edited since it was published, and its set's failed latest run. */
export interface ReviewFlags {
  /** The changed inputs; an input the viewer cannot read keeps its id (it is in the content) but not its versions. */
  inputChanged: VisibleInputChange[];
  runFailed: FailedRun | null;
}

export interface ReviewRoutingView {
  /** The router the next review action would reach, or null (nothing is started). */
  router: { id: string; name: string } | null;
  /**
   * Whether marking this document finished now would reach the router: false for one alternative while another of
   * its group is still Working or Waiting (the group goes to the router once, when its last member finishes; as
   * the review router hook reads it).
   */
  finishRoutes: boolean;
  /**
   * Whether Finish and hand to <router> is the draft's finish (#721 R16 4.2): finishing reaches the router now
   * (finishRoutes), or after its owner's choice in the finish step (a brief whose project still runs, finishProject).
   * False without a router, and for an alternative whose group is still open (its Mark finished waits on the group).
   * finishRoutes says only whether it routes now; this says which Finish the page offers, so v2 of a brief has the
   * same Finish as v1.
   */
  finishOffered: boolean;
  /**
   * A draft brief whose project still runs (#721 critic check G4, next-stage.ts briefLiveProject): its first stage's
   * label. Finishing asks its owner first: stop it and start over, or keep it running (finishRoutes is then false).
   */
  finishProject?: string;
  /**
   * With finishProject: the stages of that project so far, first to current (next-stage.ts briefStages), for the
   * choice of the stage to build again from the new version (finish then "redo"). Each with the brief version it
   * was written from, when it links the brief.
   */
  finishStages?: { setId: string; label: string; briefVersion: number | null }[];
  /**
   * The finishes of a brief its owner chose to redo a stage from (start-over.ts): their event ids, each with the
   * label of the stage being built again. Never also in keptFinishes.
   */
  redoneFinishes?: { eventId: string; stage: string }[];
  /** The finishes of a brief its owner kept the running project for (no router ran): their event ids. */
  keptFinishes?: string[];
  /**
   * For a finished alternative, the event whose job carried its newest finish: its own, or the later finish of
   * another member of its group that completed the group (routed once for all). Null otherwise, or before that job.
   */
  finishJobEventId: string | null;
  /** The server's clock when the view was read, so the page measures an event's age without its own clock. */
  now: Date;
  /** The document's (or its set's) newest jobs, newest first. */
  jobs: {
    at: Date;
    eventId: string;
    /** "started", or a refusal code; null while the job is being claimed. */
    outcome: string | null;
    /** The router this job ran for (its own, which may differ from the router now). */
    routerName: string;
    /** Each started agent; the task line only for the document's owner or someone who can execute the router. */
    started: { agentName: string; task: string | null }[];
    /**
     * For a verdict on this document: the reviewers who had not yet given theirs on that version when it was made
     * (names, as the reviewers list shows them). A router that started nothing then was waiting for them.
     */
    waitingFor: string[];
    /** What the run decided, in one line (work/state.ts decisionText); null while it has not run or was refused. */
    decision: string | null;
    /**
     * On a brief: a router asked on another stage because its owner redid a stage from this brief (start-over.ts
     * brief_changed, critic round 13): the stage built again and the brief version. Absent on every other job.
     */
    briefChanged?: { stage: string; version: number };
  }[];
  /**
   * The one newest decision (#721 R16 review-2 I1', core newestDecisionOf): what the newest job that is not superseded
   * decided, or its refusal; null while it has not decided. The Approved card, the state line and MCP all read it.
   */
  newestDecision: string | null;
  /** The stage after this document's own in its router's declared loop (loopStages); null when none. */
  usuallyNext: string | null;
  /**
   * This document's stage is the last of its router's declared loop (#721 R15 1.2): no stage follows, so nothing says
   * "until the next stage starts". Absent when it is not, or when the router declares no loop.
   */
  lastStage?: true;
  /**
   * A finished brief's hand-off to its router (#721 proposal 1, brief-handoff.ts): what its router's run started,
   * or that it started nothing (the owner may hand it again). Null for anything that is not a finished brief.
   */
  handoff?: BriefHandoff | null;
  /**
   * The verdict (or change of reviewers) on the current version that completed the reviewers (#721, settle.ts):
   * `settling` while its router has not started yet (a note saved now still reaches it), `mine` when the viewer gave
   * it. `pending` when it is the viewer's own verdict of the last few seconds whose job is still being recorded (it
   * settles: every reviewer has given a verdict, and the document routes verdicts). `started` once its router run
   * started (or is starting), `queued` while it waits behind the work's running router run with the task it had then.
   * Null when no verdict has completed them, or the document's verdicts do not wait (a plan, a choice).
   */
  lastVerdict: LastVerdict | null;
}

export type LastVerdict = { settling: boolean; mine: boolean; pending?: true; started?: true; queued?: true };

const MAX_ROUTING_JOBS = 20;
/** The most superseded entries the Routing log shows beside them (they do not count toward MAX_ROUTING_JOBS). */
const MAX_SUPERSEDED_JOBS = 50;
const MAX_ROUTING_CHILDREN_PER_JOB = 10;
const MAX_TASK_LINE_CHARS = 200;

/**
 * Who may submit is the same for every state here (the owner, or an agent with write). A finished document is
 * submitted as it is, its current version reviewed with no new version; once submitted it goes through review and can't be marked finished again
 * (finishRefusal: an agent by `submitted`, a person by `state`, as no submitted document returns to draft).
 */
const SUBMITTABLE = new Set<string>(["draft", "finished", "in_review", "changes_requested"]);
/** States a submit starts review from: recorded as `submitted`; from the others it changes the reviewers. */
const FIRST_SUBMIT = new Set<string>(["draft", "finished"]);
const REVIEWABLE = new Set<string>(["in_review", "changes_requested", "approved"]);
/**
 * A stage the loop carried into a later one (carried.ts) still takes its listed reviewers' verdicts (#721 recovery 2
 * and hold, P4): a late verdict change. The verdict is recorded on the current version and the document stays
 * carried; the documents written from it see it as a late verdict change (late-notes.ts) and, to request changes
 * after an approval, go on hold (hold.ts). Its router has moved on: the verdict routes nothing.
 */
async function isCarriedNow(db: CarriedDb, row: { id: string; reviewState: string }): Promise<boolean> {
  return row.reviewState === "replaced" && (await carriedIds(db, [row.id])).has(row.id);
}
const FORCEABLE = new Set<string>(["in_review", "changes_requested"]);
const REJECTABLE = new Set<string>(["in_review", "changes_requested", "approved"]);
/** Reopen takes these back to review (a rejected document also back into its plan; a replaced one loses its link). */
const REOPENABLE = new Set<string>(["approved", "rejected", "replaced"]);
/** States a person's Mark replaced by… applies to (replace.ts REPLACEABLE, with in_review: only a person replaces one). */
const PERSON_REPLACEABLE = new Set<string>([
  "draft",
  "changes_requested",
  "in_review",
  "finished",
  "approved",
  "rejected",
]);
const invalid = (): never => {
  throw new Error("document_review_state_invalid");
};

/** One review action's Serializable transaction (exported for the other review actions, finish.ts). */
export async function inReviewTx<T>(db: PrismaClient, fn: (tx: Tx) => Promise<T>, eventIds?: string[]): Promise<T> {
  return withSerializableRetry(
    () =>
      db.$transaction(
        async (tx) => {
          // A retry re-runs fn: the ids of an aborted attempt's events (rolled back) must not survive it.
          if (eventIds) eventIds.length = 0;
          await preferIndexScans(tx);
          return fn(tx);
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    { attempts: DOCUMENT_WRITE_ATTEMPTS },
  );
}

/** Run statuses that mean a run is still going. */
const RUN_GOING = new Set(["pending", "running"]);

export type Placement = {
  planSetId: string | null;
  setId: string | null;
  planPath: string | null;
  removedFromPlan: boolean;
};

/**
 * The set a document belongs to for choose and reject (documents/sets.ts): a plan document by its plan set,
 * else a native option by its document set; null outside a set.
 */
export function memberOf(doc: Placement): string | null {
  if (doc.planSetId !== null) return `plan:${doc.planSetId}`;
  return doc.setId !== null ? `set:${doc.setId}` : null;
}

/** A document Reject applies to: one of a set, still in it, and never a plan's plan.md. */
export function rejectablePlacement(doc: Placement) {
  if (doc.removedFromPlan) return false;
  if (doc.planSetId !== null) return doc.planPath !== null && doc.planPath !== "plan.md";
  return doc.setId !== null;
}

/** Why Finish is refused (finish.ts), as the `cause` of document_finish_refused. */
export type FinishRefusal =
  | "gate"
  | "submitted"
  | "state"
  | "author"
  | "plan"
  | "status_page"
  | "not_needed"
  | "too_late"
  | "project_running"
  | "stage";

/**
 * The Finish rule (#721): only the document's own agent, or the person who owns it, closes a draft as finished
 * without review. Never a plan document (its approval starts the coding chain), unless its set is a report set
 * (`review: "none"`, plans/report.ts), and never a status page. An agent is also
 * refused once the document was ever submitted (a person was asked, so only people move it) and in a gate set.
 */
export function finishRefusal(input: {
  viewer: Viewer;
  access: DocumentAccess;
  doc: {
    agentId: string | null;
    reviewState: string;
    planSetId: string | null;
    /** A plan document whose set is a report set (plans/report.ts): published finished, so Finish applies. */
    planReport?: boolean;
    statusPage: boolean;
    set: { gate: boolean } | null;
  };
  /** Any `submitted` event on the document (read only for an agent). */
  submitted: boolean;
}): FinishRefusal | null {
  const { viewer, doc } = input;
  const agent = viewer.kind === "agent";
  const author = agent ? doc.agentId !== null && viewer.agentId === doc.agentId : input.access === "owner";
  if (!author) return "author";
  if (doc.planSetId !== null && doc.planReport !== true) return "plan";
  if (doc.statusPage) return "status_page";
  if (agent && input.submitted) return "submitted";
  if (agent && doc.set?.gate) return "gate";
  if (doc.reviewState !== "draft") return "state";
  return null;
}

/** Everything the state rule reads, inside the caller's transaction. */
export async function readReview(tx: Tx, documentId: string) {
  const doc = await tx.document.findUnique({
    where: { id: documentId },
    select: {
      id: true,
      ownerId: true,
      agentId: true,
      reviewState: true,
      reviewStateBeforeArchive: true,
      finalApproverId: true,
      // Set placement, for Reject (rejectDocument and the view's can.reject read it in the same snapshot).
      planSetId: true,
      planPath: true,
      setId: true,
      option: true,
      removedFromPlan: true,
      // For Finish (finish.ts and the view's can.finish), in the same snapshot.
      statusPage: true,
      label: true,
      set: { select: { id: true, gate: true, gateKind: true, gateTier: true, ownerId: true, stage: true } },
    },
  });
  if (!doc) throw new Error("document_not_found");
  // A plan document of a report set may be finished (finishRefusal): read in the same snapshot.
  const planReport = doc.planSetId !== null && (await planSetIsReport(tx, doc.planSetId));
  const last = await tx.documentVersion.aggregate({ where: { documentId }, _max: { number: true } });
  const reviewers = await tx.documentReviewer.findMany({
    where: { documentId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const latest = async (kinds?: ReviewEventKind[]): Promise<Mark | null> => {
    const e = await tx.documentReviewEvent.findFirst({
      where: { documentId, ...(kinds ? { kind: { in: kinds } } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { versionNumber: true, createdAt: true },
    });
    return e ? { versionNumber: e.versionNumber, at: e.createdAt } : null;
  };
  const rule: RuleInput = {
    currentVersion: last._max.number ?? 0,
    reviewers: reviewers.map((r) => ({
      id: r.id,
      verdict: r.verdict as Verdict,
      versionNumber: r.versionNumber,
      verdictAt: r.verdictAt,
    })),
    // An agent's close of a gate (agent_accepted) decides the state as a force does: no verdict changes it.
    force: await latest(["force_approved", "agent_accepted"]),
  };
  return { doc: { ...doc, planReport }, reviewers, rule, lastEventAt: (await latest())?.at ?? null };
}

/**
 * The time of one action: the database clock, read after the action's reads, and at least a millisecond
 * after the document's newest review event (the columns keep milliseconds), so ordering by timestamp
 * matches the order the transactions saw each other in.
 */
export async function actionTime(tx: Tx, lastEventAt: Date | null): Promise<Date> {
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  return lastEventAt && now.getTime() <= lastEventAt.getTime() ? new Date(lastEventAt.getTime() + 1) : now;
}

/** Whether the document holds a label that no longer fits `to` (labels.ts): the caller clears it in its state write. */
async function labelUnfit(tx: Tx, documentId: string, to: ReviewState): Promise<boolean> {
  const held = await tx.document.findUnique({ where: { id: documentId }, select: { label: true } });
  return held?.label != null && !(await labelStillFits(tx, documentId, held.label, to));
}

/** Writes the new state (when it changed) and one event stamped `at`. */
export async function record(
  tx: Tx,
  input: {
    documentId: string;
    /** null: a publish with no known author (recomputeAfterPublish). */
    viewer: Viewer | null;
    kind: ReviewEventKind;
    from: string;
    to: ReviewState;
    versionNumber: number;
    at: Date;
    note?: string | null;
    overridden?: string[];
    /** "stage": a stage close (close-stage.ts), never a judgement of the document. */
    declinedBy?: "person" | "choice" | "stage";
    /** agent_accepted only (accept-gate.ts). */
    evidence?: GateEvidence;
    /** finished only (#721 R16 4.3): the owner's choice about the brief's running project, stored in evidence. */
    then?: FinishThen;
    extra?: Prisma.DocumentUpdateInput;
  },
): Promise<string> {
  if (input.from !== input.to || input.extra) {
    const clearLabel = input.from !== input.to && (await labelUnfit(tx, input.documentId, input.to));
    await tx.document.update({
      where: { id: input.documentId },
      data: { reviewState: input.to, ...input.extra, ...(clearLabel ? { label: null } : {}) },
    });
  }
  const event = await tx.documentReviewEvent.create({
    select: { id: true },
    data: {
      documentId: input.documentId,
      actorPrincipalId: input.viewer?.kind === "principal" ? input.viewer.principalId : null,
      actorGuestId: input.viewer?.kind === "guest" ? input.viewer.guestId : null,
      actorRunId: input.viewer?.kind === "agent" ? input.viewer.runId : null,
      kind: input.kind,
      fromState: input.from,
      toState: input.to,
      versionNumber: input.versionNumber,
      note: input.note ?? null,
      createdAt: input.at,
      ...(input.overridden ? { overridden: input.overridden } : {}),
      ...(input.declinedBy ? { declinedBy: input.declinedBy } : {}),
      ...(input.evidence ? { evidence: { ...input.evidence } } : input.then ? { evidence: { then: input.then } } : {}),
    },
  });
  return event.id;
}

/** A note as it will be stored: length-checked, then redacted against the document agent's secret values. */
export async function storedNote(
  db: PrismaClient,
  cipher: Cipher,
  agentId: string | null,
  note: string | undefined,
): Promise<string | null> {
  if (note === undefined || note.trim() === "") return null;
  if (note.length > MAX_REVIEW_NOTE_CHARS) throw new Error("comment_too_long");
  return redactForDocumentAgent(db, cipher, agentId, note);
}

/** A comment share link on this document that is still live (not revoked, not expired). */
const liveCommentLink = (documentId: string) => ({
  documentId,
  permission: "comment",
  revokedAt: null,
  expiresAt: { gt: new Date() },
});

type Ref = { principalId: string } | { guestId: string };
const parseRef = (ref: string): Ref => (ref.startsWith("guest:") ? { guestId: ref.slice(6) } : { principalId: ref });

/** Raises a principal to comment access on the document when they hold less; never lowers a grant. */
async function ensureCommentAccess(tx: Tx, doc: { id: string; ownerId: string }, principalId: string, by: string) {
  // Through the shared rule, so access that comes live from a plan's access agent is not copied into a grant.
  const held = await documentAccess(tx, doc.id, { kind: "principal", principalId });
  if (atLeast("document", held, "comment")) return;
  const granteeKey = principalGranteeKey(principalId);
  await tx.resourceGrant.upsert({
    where: { resourceType_resourceId_granteeKey: { resourceType: "document", resourceId: doc.id, granteeKey } },
    create: {
      resourceType: "document",
      resourceId: doc.id,
      granteeKind: "principal",
      granteePrincipalId: principalId,
      granteeKey,
      level: "comment",
      source: "document_review",
      grantedById: by,
    },
    update: { level: "comment", source: "document_review", grantedById: by },
  });
}

/**
 * An agent never approves, force-approves, reopens or archives. The document check runs first, so an agent
 * with no access to the document sees document_not_found, not a refusal that confirms it exists.
 */
async function denyAgent(db: PrismaClient, documentId: string, viewer: Viewer): Promise<never> {
  await requireDocumentAccess(db, documentId, viewer, "read");
  throw new Error("document_access_denied");
}

export async function submitForReview(
  db: PrismaClient,
  cipher: Cipher,
  input: {
    documentId: string;
    viewer: Viewer;
    reviewers: string[];
    finalApproverId?: string | null;
    note?: string;
    /**
     * Plan publish: the router hook skips this submit (ReviewAction.deferRouting) and its event ids are added
     * here, so the publish routes all its submits once at the end.
     */
    deferRouting?: { eventIds: string[] };
  },
): Promise<ReviewView> {
  // An agent needs write on the document; a person needs to own it.
  const need = input.viewer.kind === "agent" ? "write" : "owner";
  await requireDocumentAccess(db, input.documentId, input.viewer, need);
  if (input.viewer.kind === "guest") throw new Error("document_access_denied");
  // Parked, stopped or done work asks no one (#721 R8-3): no submit and no change of reviewers. A plan publish's own
  // submits (deferRouting) are the publish's, checked where the run writes.
  if (!input.deferRouting) await assertWorkWritable(db, { documentId: input.documentId });
  const by = input.viewer.kind === "principal" ? input.viewer.principalId : null;
  const refs = [...new Set(input.reviewers)];
  if (refs.length === 0 || refs.length > MAX_REVIEWERS) invalid();
  const parsed = refs.map(parseRef);
  const principalIds = parsed.flatMap((r) => ("principalId" in r ? [r.principalId] : []));
  const guestIds = parsed.flatMap((r) => ("guestId" in r ? [r.guestId] : []));
  const approver = input.finalApproverId;
  const docRow = await db.document.findUnique({ where: { id: input.documentId }, select: { agentId: true } });
  if (!docRow) throw new Error("document_not_found");
  const note = await storedNote(db, cipher, docRow.agentId, input.note);
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      await requireDocumentAccess(tx, input.documentId, input.viewer, need);
      const { doc, reviewers, rule, lastEventAt } = await readReview(tx, input.documentId);
      // Grants made for the reviewers are attributed to the owner when an agent submits.
      const grantedBy = by ?? doc.ownerId;
      // An agent submits only its own owner's documents: the reviewer grants it makes act on the owner's behalf,
      // so a document someone else owns (one they linked to the agent) is never shared by it.
      if (input.viewer.kind === "agent") {
        const agent = await tx.agent.findUnique({
          where: liveAgentWhere({ id: input.viewer.agentId }),
          select: { ownerId: true },
        });
        if (!agent?.ownerId || agent.ownerId !== doc.ownerId) throw new Error("document_review_forbidden");
      }
      // A status page reports progress: nobody is asked to decide it.
      if (doc.statusPage) invalid();
      if (!SUBMITTABLE.has(doc.reviewState)) invalid();
      const known = await tx.principal.findMany({
        where: { id: { in: [...principalIds, ...(approver ? [approver] : [])] } },
        select: { id: true },
      });
      const knownIds = new Set(known.map((p) => p.id));
      if (principalIds.some((id) => !knownIds.has(id)) || (approver && !knownIds.has(approver))) invalid();
      const guests = await tx.documentGuest.findMany({
        where: { id: { in: guestIds }, shareLink: liveCommentLink(doc.id) },
        select: { id: true },
      });
      if (guests.length !== guestIds.length) invalid();
      // Replace the list: rows no longer named go (their events stay), new names start with no verdict.
      const keep = reviewers.filter((r) =>
        r.principalId ? principalIds.includes(r.principalId) : r.guestId ? guestIds.includes(r.guestId) : false,
      );
      const drop = reviewers.filter((r) => !keep.includes(r)).map((r) => r.id);
      if (drop.length) await tx.documentReviewer.deleteMany({ where: { id: { in: drop } } });
      for (const principalId of principalIds) {
        if (!keep.some((r) => r.principalId === principalId)) {
          await tx.documentReviewer.create({ data: { documentId: doc.id, principalId } });
        }
        await ensureCommentAccess(tx, doc, principalId, grantedBy);
      }
      for (const guestId of guestIds) {
        if (!keep.some((r) => r.guestId === guestId)) {
          await tx.documentReviewer.create({ data: { documentId: doc.id, guestId } });
        }
      }
      if (approver) await ensureCommentAccess(tx, doc, approver, grantedBy);
      // A resubmit that changes nothing (same reviewers and final approver, no note) is no review action: a
      // revision is recorded when its version is published (recomputeAfterPublish), so it routes once.
      const added = principalIds.length + guestIds.length - keep.length;
      const approverChanged = approver !== undefined && approver !== doc.finalApproverId;
      if (!FIRST_SUBMIT.has(doc.reviewState) && drop.length === 0 && added === 0 && !approverChanged && !note) return;
      const next = await readReview(tx, doc.id);
      const id = await record(tx, {
        documentId: doc.id,
        viewer: input.viewer,
        kind: FIRST_SUBMIT.has(doc.reviewState) ? "submitted" : "reviewers_changed",
        from: doc.reviewState,
        to: computeReviewState(next.rule),
        versionNumber: rule.currentVersion,
        at: await actionTime(tx, lastEventAt),
        note,
        ...(approver !== undefined ? { extra: { finalApproverId: approver } } : {}),
      });
      eventIds.push(id);
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  // A resubmit that changed nothing recorded no event: no hook runs.
  if (eventIds.length) {
    await runReviewHooks(db, {
      documentId: input.documentId,
      eventIds,
      actorId: input.viewer.kind === "principal" ? input.viewer.principalId : null,
      ...(input.deferRouting ? { deferRouting: true } : {}),
    });
  }
  input.deferRouting?.eventIds.push(...eventIds);
  return getReviewView(db, input.documentId, input.viewer, cipher);
}

/**
 * One reviewer's verdict, inside the caller's transaction (reviewDocument, chooseOption). Returns the new event's
 * id; `noted` when it only set the note on the viewer's verdict that already counts (`replaceNote`); null when it
 * changes nothing.
 */
async function applyVerdict(
  tx: Tx,
  input: {
    documentId: string;
    viewer: Viewer;
    verdict: Verdict;
    versionNumber: number;
    note: string | null;
    /** A repeat of the verdict that counts now sets its note to `note` (a note added after the verdict). */
    replaceNote?: boolean;
  },
): Promise<{ eventId: string; carried?: true } | "noted" | null> {
  // Live access decides inside the transaction: a grant or link revoked since the early check is seen here.
  await requireDocumentAccess(tx, input.documentId, input.viewer, "comment");
  const { doc: row, reviewers, rule, lastEventAt } = await readReview(tx, input.documentId);
  const { viewer, verdict } = input;
  let note = input.note;
  if (viewer.kind === "agent") throw new Error("document_access_denied");
  const mine = reviewers.find((r) =>
    viewer.kind === "principal" ? r.principalId === viewer.principalId : r.guestId === viewer.guestId,
  );
  if (!mine) throw new Error("document_review_forbidden");
  const carried = await isCarriedNow(tx, row);
  if (!REVIEWABLE.has(row.reviewState) && !carried) invalid();
  // A force approval is final: only a writer's reopen takes the document back to review.
  if (row.reviewState === "approved" && forceCounts(rule)) invalid();
  if (input.versionNumber !== rule.currentVersion) throw new ReviewVersionConflictError(rule.currentVersion);
  // On hold (#721 hold and rerun, hold.ts): no verdict, from review_document or a choice (choose_plan_option), until
  // its owner rewrites it or sends it to review as is. Read in this transaction's snapshot.
  await assertNotOnHold(tx as unknown as PrismaClient, row.id);
  // A repeat of the verdict that counts now adds no event and routes nothing. With `replaceNote` it sets the note on
  // that verdict, on the reviewer and on the verdict's own event (same clock: verdictAt), so Reviewers and History
  // show it as the verdict's note; otherwise it changes nothing (a new note is dropped).
  const counted = rule.reviewers.find((r) => r.id === mine.id);
  if (counted && counted.verdict === verdict && reviewerCounts(counted, rule)) {
    if (!input.replaceNote) return null;
    const stored = await tx.documentReviewer.findUniqueOrThrow({
      where: { id: mine.id },
      select: { note: true, verdictAt: true },
    });
    // An approval a choice made (choose_plan_option) keeps its "Chose <option>" prefix: the note is added after it.
    const choice = await tx.document.findUniqueOrThrow({
      where: { id: row.id },
      select: { option: true, planPath: true },
    });
    const prefix = choiceNote(choice.option ?? choice.planPath ?? "", null);
    const chose = verdict === "approved" && stored.note !== null && (choice.option ?? choice.planPath) !== null;
    if (chose && (stored.note === prefix || stored.note!.startsWith(`${prefix}: `)) && !note?.startsWith(prefix)) {
      note = note ? `${prefix}: ${note}` : prefix;
    }
    if (stored.note === note) return null;
    // When the note was set (#721 late notes): a note added after a document was written from this one is listed
    // there; a cleared note has no time.
    const noteAt = note === null ? null : await actionTime(tx, null);
    await tx.documentReviewer.update({ where: { id: mine.id }, data: { note, noteAt } });
    if (stored.verdictAt) {
      await tx.documentReviewEvent.updateMany({
        where: {
          documentId: row.id,
          kind: verdict === "approved" ? "approved" : "changes_requested",
          createdAt: stored.verdictAt,
          ...(viewer.kind === "principal"
            ? { actorPrincipalId: viewer.principalId }
            : { actorGuestId: viewer.guestId }),
        },
        data: { note },
      });
    }
    return "noted";
  }
  // One clock for the verdict and its event (see the file header).
  const at = await actionTime(tx, lastEventAt);
  await tx.documentReviewer.update({
    where: { id: mine.id },
    data: { verdict, versionNumber: rule.currentVersion, note, verdictAt: at, noteAt: note === null ? null : at },
  });
  const next = await readReview(tx, row.id);
  return {
    eventId: await record(tx, {
      documentId: row.id,
      viewer,
      kind: verdict === "approved" ? "approved" : "changes_requested",
      from: row.reviewState,
      // A carried stage stays carried: the verdict is a late change on it, not a new outcome.
      to: carried ? "replaced" : computeReviewState(next.rule),
      versionNumber: rule.currentVersion,
      at,
      note,
    }),
    ...(carried ? { carried: true as const } : {}),
  };
}

/**
 * Rejects one document of a set inside the caller's transaction (rejectDocument, chooseOption, acceptGate): live
 * access and the reject rights (owner, or a named member reviewer or the final approver with comment access), its
 * placement in a set (`memberOf`, when given, must match: the chosen document's set) and its state are checked here.
 * An agent rejects only by choice, as part of closing a gate it may close (`gateClose`, accept-gate.ts, which checked
 * its rights); it needs read access to the document.
 */
export async function applyReject(
  tx: Tx,
  input: {
    documentId: string;
    viewer: (Viewer & { kind: "principal" }) | (Viewer & { kind: "agent" });
    note: string | null;
    declinedBy: "person" | "choice";
    memberOf?: string;
    gateClose?: true;
  },
): Promise<string> {
  const { viewer } = input;
  const accessNow = await documentAccess(tx, input.documentId, viewer);
  if (accessNow === "none") throw new Error("document_not_found");
  const { doc, reviewers, rule, lastEventAt } = await readReview(tx, input.documentId);
  if (viewer.kind === "agent") {
    if (!input.gateClose || input.declinedBy !== "choice" || input.memberOf === undefined) {
      throw new Error("document_access_denied");
    }
  } else {
    const principalId = viewer.principalId;
    const named = reviewers.some((r) => r.principalId === principalId);
    const isApprover = doc.finalApproverId === principalId;
    const allowed = accessNow === "owner" || ((named || isApprover) && atLeast("document", accessNow, "comment"));
    if (!allowed) throw new Error("document_review_forbidden");
  }
  if (!rejectablePlacement(doc) || (input.memberOf !== undefined && memberOf(doc) !== input.memberOf)) {
    throw new Error("document_reject_not_plan_document");
  }
  if (!REJECTABLE.has(doc.reviewState)) invalid();
  // An agent's gate close declines only options still under review: a person's decision on a sibling stands.
  if (viewer.kind === "agent" && doc.reviewState !== "in_review") invalid();
  return record(tx, {
    documentId: doc.id,
    viewer,
    kind: "rejected",
    from: doc.reviewState,
    to: "rejected",
    versionNumber: rule.currentVersion,
    at: await actionTime(tx, lastEventAt),
    note: input.note,
    declinedBy: input.declinedBy,
    extra: { removedFromPlan: true },
  });
}

export async function reviewDocument(
  db: PrismaClient,
  cipher: Cipher,
  input: {
    documentId: string;
    viewer: Viewer;
    verdict: "approve" | "request_changes";
    versionNumber: number;
    note?: string;
  },
): Promise<ReviewView & { noted?: true }> {
  const viewer = input.viewer;
  if (viewer.kind === "agent") return denyAgent(db, input.documentId, viewer);
  const doc = await requireDocumentAccess(db, input.documentId, viewer, "comment");
  const note = await storedNote(db, cipher, doc.agentId, input.note);
  const verdict: Verdict = input.verdict === "approve" ? "approved" : "changes_requested";
  const eventIds: string[] = [];
  let carried = false;
  const changed = await inReviewTx(
    db,
    async (tx) => {
      const out = await applyVerdict(tx, {
        documentId: input.documentId,
        viewer: input.viewer,
        verdict,
        versionNumber: input.versionNumber,
        note,
        replaceNote: input.note !== undefined,
      });
      if (out === null) return false;
      if (out === "noted") return "noted";
      eventIds.push(out.eventId);
      carried = out.carried === true;
      return true;
    },
    eventIds,
  );
  // A note added to a verdict that already counts is not a new review action: open pages refresh, and no hook runs
  // (no routing job; a router run that already read this verdict does not run again for its note). A last verdict
  // still in its settle window waits a full window again from now, so the router reads the note (settle.ts).
  if (changed === "noted") {
    await postponeSettling(db, input.documentId);
    await notifyDocumentChange(db, input.documentId, "review");
  }
  // A note set or changed may be a late note on the documents written from this one (late-notes.ts): their open
  // pages refetch (id-only events).
  if (changed !== false && changed !== null) await notifyThreadDependents(db, input.documentId, "thread");
  if (changed === true) {
    await notifyDocumentChange(db, input.documentId, "review");
    // Spec §7b: the verdict that approves a plan set's last document notifies or starts a build.
    await runReviewHooks(db, {
      documentId: input.documentId,
      eventIds,
      actorId: input.viewer.kind === "principal" ? input.viewer.principalId : null,
      // A late verdict on a carried stage: its router moved on (the documents written from it hold or list it).
      ...(carried ? { deferRouting: true } : {}),
    });
  }
  const view = await getReviewView(db, input.documentId, input.viewer, cipher);
  // A note saved on the verdict already given: the caller says whether the router had already read it.
  return changed === "noted" ? { ...view, noted: true } : view;
}

/**
 * What the viewer's verdict means for a routed document's router now (#721, settle.ts), in the page's words, for
 * review_document and get_document: the Review tab's after-verdict lead (afterVerdictText), or a note saved after
 * the router started. Null when there is nothing to say (no router, the viewer gave no verdict on this version, or the
 * document no longer takes verdicts: an outcome or a forced approval).
 */
export function routerStatusText(view: ReviewView, opts: { noted?: boolean } = {}): string | null {
  const router = view.routing?.router?.name;
  if (!router) return null;
  const last = view.routing?.lastVerdict ?? null;
  if (opts.noted && last?.started) return noteAfterStartText(view.writtenFrom);
  if (opts.noted && last?.queued) return noteQueuedText(view.writtenFrom);
  // Never on a forced approval: it is final, and nobody's verdict is waited for.
  if (view.forced) return null;
  const mine = view.reviewers.find((r) => r.me && r.current && r.verdict !== "none")?.verdict;
  if (mine !== "approved" && mine !== "changes_requested") return null;
  // What happens next, in the Review tab's own words after a verdict (#721 MC4, core work/state.ts afterVerdictText).
  const others = view.reviewers.filter((r) => !r.me);
  const pending = others.filter((r) => !(r.current && r.verdict !== "none")).map((r) => r.name);
  // Once it has an outcome (the last approval made it Accepted, say), only the router's own news: never "Waiting
  // for…" a reviewer, and nothing once the router has nothing pending.
  const open = view.state === "in_review" || view.state === "changes_requested";
  if (!open && (pending.length > 0 || !(last?.settling || last?.started || last?.queued))) return null;
  return afterVerdictText({
    mine,
    pending,
    changes: others.filter((r) => r.current && r.verdict === "changes_requested").map((r) => r.name),
    router,
    settling: pending.length === 0 && last?.settling === true,
    lastMine: last?.mine === true,
  });
}

/** The viewer's "part of" for a draft whose set has moved on (draft-part-of.ts), and whether it is a sibling's round. */
async function partOfFor(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
): Promise<{ partOf: string | null; partOfRound: boolean }> {
  const p = (await draftPartOf(db, [documentId])).get(documentId);
  if (!p) return { partOf: null, partOfRound: false };
  const readable = p.documentId !== null && (await documentAccess(db, p.documentId, viewer)) !== "none";
  return { partOf: partOfTitle(p, () => readable), partOfRound: p.documentId !== null && p.roundOpen };
}

/** How recent the viewer's own verdict may be to read as still being recorded (lastVerdict.pending). */
const VERDICT_PENDING_MS = 15_000;

/**
 * routingView's lastVerdict (#721): the newest job of a verdict or change of reviewers on the current version that
 * waits for no one, read directly (never capped by the Routing log's MAX_ROUTING_JOBS); else the viewer's own verdict
 * of the last VERDICT_PENDING_MS with no job yet, when the document routes verdicts and no reviewer owes one.
 */
async function completingVerdict(
  db: PrismaClient,
  doc: {
    reviewState: string;
    option: string | null;
    planSet: unknown;
    set: { id: string } | null;
    currentVersion: { number: number } | null;
  },
  documentId: string,
  viewer: Viewer,
): Promise<LastVerdict | null> {
  const version = doc.currentVersion?.number;
  if (version === undefined || doc.planSet) return null;
  const events = await db.documentReviewEvent.findMany({
    where: { documentId, versionNumber: version, kind: { in: [...SETTLE_KINDS] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_ROUTING_JOBS,
    select: { id: true, kind: true, createdAt: true, actorPrincipalId: true },
  });
  if (events.length === 0) return null;
  const jobs = await db.reviewJob.findMany({
    where: { reviewEventId: { in: events.map((e) => e.id) } },
    select: { reviewEventId: true, outcome: true },
  });
  const outcomeOf = new Map(jobs.map((j) => [j.reviewEventId, j.outcome]));
  const principalId = viewer.kind === "principal" ? viewer.principalId : null;
  const isMine = (e: (typeof events)[number]) =>
    e.kind !== "reviewers_changed" && principalId !== null && e.actorPrincipalId === principalId;
  const completing = events.find((e) => {
    const outcome = outcomeOf.get(e.id);
    return outcome !== undefined && outcome !== AWAITING_VERDICTS && outcome !== SUPERSEDED;
  });
  // The newest action on the version is the viewer's own verdict of the last few seconds, still being recorded: it
  // comes before an older completing one.
  const newest = events[0];
  const mineNow =
    isMine(newest) && Date.now() - newest.createdAt.getTime() < VERDICT_PENDING_MS && !outcomeOf.has(newest.id)
      ? newest
      : undefined;
  const newer = mineNow !== undefined;
  if (newer && ["in_review", "changes_requested", "approved"].includes(doc.reviewState)) {
    // A choice (choose_plan_option) declines the other options at the same moment and routes at once.
    const chose =
      doc.set !== null &&
      (await db.documentReviewEvent.count({
        where: {
          kind: "rejected",
          actorPrincipalId: principalId,
          document: { setId: doc.set.id },
          documentId: { not: documentId },
          createdAt: {
            gte: new Date(mineNow.createdAt.getTime() - 5_000),
            lte: new Date(mineNow.createdAt.getTime() + 5_000),
          },
        },
      })) > 0;
    if (!chose && (await owedVerdicts(db, documentId)) === 0) return { settling: true, mine: true, pending: true };
  }
  if (!completing) return null;
  const outcome = outcomeOf.get(completing.id);
  return {
    settling: outcome === SETTLING,
    mine: isMine(completing),
    // A combined job's action went into the router run it was combined into.
    ...(outcome === "started" || outcome === "starting" || outcome === "combined" || outcome === SETTLE_LEASED
      ? { started: true as const }
      : {}),
    ...(outcome === "queued" ? { queued: true as const } : {}),
  };
}

/**
 * The force approval itself, inside the caller's review transaction (forceApprove, and a forced stage close,
 * close-stage.ts): rights follow live access, the current owner and the current final approver, read here; only an
 * in-review or changes-requested document; the reviewers without a counting approval are stored as overridden. `note`
 * is already stored-form (storedNote). Returns the event id and the overridden reviewer ids.
 */
export async function applyForceApprove(
  tx: Tx,
  input: { documentId: string; viewer: Viewer & { kind: "principal" }; note: string | null },
): Promise<{ eventId: string; overridden: string[] }> {
  const { viewer } = input;
  const accessNow = await documentAccess(tx, input.documentId, viewer);
  if (accessNow === "none") throw new Error("document_not_found");
  const { doc, rule, lastEventAt } = await readReview(tx, input.documentId);
  const approverNow = doc.finalApproverId === viewer.principalId && atLeast("document", accessNow, "comment");
  if (accessNow !== "owner" && !approverNow) throw new Error("document_review_forbidden");
  if (!FORCEABLE.has(doc.reviewState)) invalid();
  const overridden = overriddenReviewerIds(rule);
  const eventId = await record(tx, {
    documentId: doc.id,
    viewer,
    kind: "force_approved",
    from: doc.reviewState,
    to: "approved",
    versionNumber: rule.currentVersion,
    at: await actionTime(tx, lastEventAt),
    note: input.note,
    overridden,
  });
  return { eventId, overridden };
}

export async function forceApprove(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; note: string },
): Promise<{ view: ReviewView; overridden: string[] }> {
  const viewer = input.viewer;
  if (viewer.kind === "agent") return denyAgent(db, input.documentId, viewer);
  if (viewer.kind !== "principal") throw new Error("document_review_forbidden");
  const principalId = viewer.principalId;
  const access = await documentAccess(db, input.documentId, input.viewer);
  if (access === "none") throw new Error("document_not_found");
  const docRow = await db.document.findUnique({
    where: { id: input.documentId },
    select: { agentId: true, finalApproverId: true },
  });
  // Deleted since the access check.
  if (!docRow) throw new Error("document_not_found");
  const isApprover = docRow.finalApproverId === principalId && atLeast("document", access, "comment");
  if (access !== "owner" && !isApprover) throw new Error("document_review_forbidden");
  // Parked, stopped or done work is decided by no one (#721 R8-3).
  await assertWorkWritable(db, { documentId: input.documentId });
  await assertHoldOverride(db, input.documentId, access === "owner");
  if (input.note.trim() === "") invalid();
  const note = await storedNote(db, cipher, docRow.agentId, input.note);
  const eventIds: string[] = [];
  const overridden = await inReviewTx(
    db,
    async (tx) => {
      const forced = await applyForceApprove(tx, { documentId: input.documentId, viewer, note });
      eventIds.push(forced.eventId);
      return forced.overridden;
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  await runReviewHooks(db, {
    documentId: input.documentId,
    eventIds,
    actorId: input.viewer.kind === "principal" ? input.viewer.principalId : null,
  });
  return { view: await getReviewView(db, input.documentId, input.viewer, cipher), overridden };
}

/**
 * Rejects a document of a set: a design option nobody chose, a part the plan no longer needs. The document
 * becomes `rejected` (locked like an approved one, comments still open) and leaves its set (`removedFromPlan`),
 * so it no longer counts toward the set's approval and is never given to a builder. A plan set's own plan.md
 * cannot be rejected. Who may: the owner, the final approver, or a named member reviewer; a note is required.
 * Reopen undoes it. Rejecting the last waiting document completes the plan's approval exactly as an approval
 * does (the plan review hook).
 */
export async function rejectDocument(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; note: string },
): Promise<ReviewView> {
  const viewer = input.viewer;
  // An agent never rejects (as it never approves): document_not_found without access, else access denied.
  if (viewer.kind === "agent") return denyAgent(db, input.documentId, viewer);
  if (viewer.kind !== "principal") throw new Error("document_review_forbidden");
  const principalId = viewer.principalId;
  const access = await documentAccess(db, input.documentId, viewer);
  if (access === "none") throw new Error("document_not_found");
  const docRow = await db.document.findUnique({ where: { id: input.documentId }, select: { agentId: true } });
  if (!docRow) throw new Error("document_not_found");
  // Parked, stopped or done work is decided by no one (#721 R8-3).
  await assertWorkWritable(db, { documentId: input.documentId });
  // An approved document whose next stage started is built on (#721 R8-3): the view offers no Reject, and the server
  // agrees, so a stale page or an MCP client cannot take it out from under that stage. Reopen it instead.
  const current = await db.document.findUnique({ where: { id: input.documentId }, select: { reviewState: true } });
  if (current?.reviewState === "approved" && (await stageAfterUnchecked(db, input.documentId)) !== null)
    throw new Error("document_review_state_invalid");
  await assertHoldOverride(db, input.documentId, access === "owner");
  if (input.note.trim() === "") invalid();
  const note = await storedNote(db, cipher, docRow.agentId, input.note);
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      eventIds.push(await applyReject(tx, { documentId: input.documentId, viewer, note, declinedBy: "person" }));
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  await runReviewHooks(db, { documentId: input.documentId, eventIds, actorId: principalId });
  return getReviewView(db, input.documentId, viewer, cipher);
}

/** The most documents one choice may reject. */
export const MAX_CHOOSE_REJECTS = 50;

/**
 * In a native set a choice is within one group of alternatives (option-family.ts): the chosen document and every
 * rejected one carry option labels of the same group, so nothing else in the set (an epic beside them) is rejected.
 * (A document outside the set is refused by applyReject's set check.)
 */
export function assertAlternatives(
  chosen: { setId: string | null; planSetId: string | null; option: string | null },
  rows: { setId: string | null; option: string | null }[],
): void {
  if (chosen.setId === null || chosen.planSetId !== null) return;
  const group = chosen.option === null ? null : optionGroup(chosen.option);
  const sameSet = rows.filter((r) => r.setId === chosen.setId);
  if (group === null || sameSet.some((r) => r.option === null || optionGroup(r.option) !== group)) {
    throw new Error("document_choice_not_alternative");
  }
}

/** The note a choice stores on each document it rejects. */
export const choiceNote = (chosenPath: string, note: string | null) =>
  note ? `Chose ${chosenPath}: ${note}` : `Chose ${chosenPath}`;

/**
 * Chooses one option of a set (a plan set, or a native writer's option set): the viewer's approval of
 * `documentId` (as Approve, so only a named reviewer, on `versionNumber`; skipped when it is already approved)
 * and a reject of each document in `reject` (as Reject: the same rights, the same set, never a plan's plan.md),
 * all in ONE transaction, so either every change lands or none does. The chosen document's approval and each
 * rejected document get the note "Chose <option>" (its option label, a plan document's path; plus the viewer's
 * note, when given), so the note reaches whoever reads the chosen option and the router alike. The plan
 * review hook runs once, after the commit, so a choice that decides the plan's last waiting documents completes
 * its approval the way the last single action would.
 */
export async function chooseOption(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; versionNumber: number; reject: string[]; note?: string },
): Promise<{ view: ReviewView; rejected: string[] }> {
  const viewer = input.viewer;
  // An agent never chooses (it would approve): denied as approve denies it.
  if (viewer.kind === "agent") return denyAgent(db, input.documentId, viewer);
  if (viewer.kind !== "principal") throw new Error("document_review_forbidden");
  const rejectIds = [...new Set(input.reject)];
  if (rejectIds.length === 0 || rejectIds.length > MAX_CHOOSE_REJECTS || rejectIds.includes(input.documentId)) {
    invalid();
  }
  await requireDocumentAccess(db, input.documentId, viewer, "comment");
  // Parked, stopped or done work is decided by no one (#721 R8-3): no choice, as no Reject.
  await assertWorkWritable(db, { documentId: input.documentId });
  const rows = await db.document.findMany({
    where: { id: { in: [input.documentId, ...rejectIds] } },
    select: { id: true, agentId: true, planPath: true, option: true, setId: true, planSetId: true },
  });
  const chosenRow = rows.find((r) => r.id === input.documentId);
  if (!chosenRow) throw new Error("document_not_found");
  if (rows.length !== rejectIds.length + 1) throw new Error("document_not_found");
  assertAlternatives(chosenRow, rows);
  const userNote = input.note === undefined || input.note.trim() === "" ? null : input.note.trim();
  const text = choiceNote(chosenRow.option ?? chosenRow.planPath ?? "", userNote);
  // Each rejected document's note is redacted against its own agent's secret values, before the transaction.
  const notes = new Map<string, string | null>();
  for (const r of rows) notes.set(r.id, await storedNote(db, cipher, r.agentId, text));
  // A held option is rejected by a choice only as Reject would allow it (its owner, not while it is rewritten).
  for (const id of rejectIds) await assertHoldOverride(db, id, (await documentAccess(db, id, viewer)) === "owner");
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      const { doc: chosen } = await readReview(tx, input.documentId);
      const set = memberOf(chosen);
      if (!rejectablePlacement(chosen) || set === null) throw new Error("document_reject_not_plan_document");
      if (chosen.reviewState !== "approved") {
        const approved = await applyVerdict(tx, {
          documentId: chosen.id,
          viewer,
          verdict: "approved",
          versionNumber: input.versionNumber,
          note: notes.get(chosen.id) ?? null,
        });
        if (approved !== null && approved !== "noted") eventIds.push(approved.eventId);
      }
      for (const id of rejectIds) {
        eventIds.push(
          await applyReject(tx, {
            documentId: id,
            viewer,
            note: notes.get(id) ?? null,
            declinedBy: "choice",
            memberOf: set,
          }),
        );
      }
    },
    eventIds,
  );
  for (const id of [input.documentId, ...rejectIds]) await notifyDocumentChange(db, id, "review");
  await runReviewHooks(db, { documentId: input.documentId, eventIds, actorId: viewer.principalId });
  return { view: await getReviewView(db, input.documentId, viewer, cipher), rejected: rejectIds };
}

/**
 * Reopens an approved (or rejected) document for review by starting its next version: a copy of version N, written
 * as N+1 (via "review") in the same transaction as the state change and the `reopened` event, which names N+1.
 * N stays the approved record; nothing given on N counts on N+1, so every review after a reopen is on a new number.
 * The copy goes through the shared version writer but not publishVersion, whose lock check refuses every other
 * route while the document is approved. N's stored content is prepared again against the agent's current secret
 * values, as a restore is, so a value that became a secret after N was published is redacted from the copy (N
 * itself is never rewritten).
 */
export async function reopenDocument(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer },
): Promise<ReviewView> {
  if (input.viewer.kind === "agent") return denyAgent(db, input.documentId, input.viewer);
  // Anyone who can open the document but not write it (a guest included) is refused as a review action, so
  // they are told to ask someone who can edit it to reopen it.
  const access = await documentAccess(db, input.documentId, input.viewer);
  if (access === "none") throw new Error("document_not_found");
  if (input.viewer.kind !== "principal" || !atLeast("document", access, "write")) {
    throw new Error("document_review_forbidden");
  }
  const principalId = input.viewer.principalId;
  const eventIds: string[] = [];
  for (let attempt = 1; ; attempt++) {
    // Staged before the transaction, as a publish is (re-anchoring a design parses it).
    const row = await db.document.findUnique({
      where: { id: input.documentId },
      select: {
        kind: true,
        agentId: true,
        reviewState: true,
        currentVersion: { select: { id: true, number: true, format: true, markdown: true, inputVersions: true } },
      },
    });
    if (!row?.currentVersion) throw new Error("document_not_found");
    // Early refusal (the transaction decides): nothing is staged for a document that is not approved or rejected.
    if (!REOPENABLE.has(row.reviewState)) invalid();
    const approved = row.currentVersion;
    const fmt = formatFor(row.kind);
    const secrets = await documentSecretValues(db, cipher, row.agentId);
    const prepared = fmt.prepare(await loadContent(db, approved), secrets);
    const staged = await stageVersion(db, input.documentId, fmt, prepared);
    try {
      await inReviewTx(db, async (tx) => {
        await requireDocumentAccess(tx, input.documentId, input.viewer, "write");
        const { doc, lastEventAt } = await readReview(tx, input.documentId);
        if (!REOPENABLE.has(doc.reviewState)) invalid();
        // A conflict means another reopen, publish and approval happened since the copy was staged.
        const written = await writeVersion(tx, doc.id, staged, {
          via: "review",
          createdById: principalId,
          summary: reopenedSummary(approved.number),
          expectedNumber: approved.number,
          // The copy is the same content: it keeps the inputs it was written against (an edit since still flags).
          ...(approved.inputVersions &&
          typeof approved.inputVersions === "object" &&
          !Array.isArray(approved.inputVersions)
            ? { inputVersions: approved.inputVersions as Record<string, number> }
            : {}),
        });
        const at = await actionTime(tx, lastEventAt);
        // A person reopening a document an agent closed disagrees with the close: its open spot check is done, and
        // the reopen is a serious miss against that agent (agent-levels.ts).
        if (doc.reviewState === "approved")
          await markSpotChecksDisagreedIn(tx, { documentId: doc.id, byId: principalId, at });
        const eventId = await record(tx, {
          documentId: doc.id,
          viewer: input.viewer,
          kind: "reopened",
          from: doc.reviewState,
          to: "in_review",
          versionNumber: written.number,
          at,
          // A rejected document goes back into its plan (rejectDocument took it out).
          ...(doc.reviewState === "rejected" ? { extra: { removedFromPlan: false } } : {}),
          // A replaced document is no longer replaced by anything.
          ...(doc.reviewState === "replaced" ? { extra: { replacedBy: { disconnect: true } } } : {}),
        });
        eventIds.length = 0;
        eventIds.push(eventId);
      });
      break;
    } catch (err) {
      if (attempt < DOCUMENT_WRITE_ATTEMPTS && err instanceof Error && err.message === "document_version_conflict") {
        continue;
      }
      throw err;
    }
  }
  // As a publish does (open pages load the new version), and as a review action does.
  await notifyDocumentChange(db, input.documentId, "version");
  await notifyDocumentChange(db, input.documentId, "review");
  // The copy is a new version number: the documents built on this one may now be flagged Input changed.
  await notifyDependents(db, input.documentId);
  await runReviewHooks(db, {
    documentId: input.documentId,
    eventIds,
    actorId: input.viewer.kind === "principal" ? input.viewer.principalId : null,
  });
  return getReviewView(db, input.documentId, input.viewer, cipher);
}

/**
 * Reopen for review's preview (#721 recovery 1): what reopenDocument would do, as lines (work/state.ts
 * reopenPreviewLines), refused exactly as the reopen would be and doing nothing. Names and a title the viewer reads.
 */
export async function reopenPreview(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer },
): Promise<{ view: ReviewView; lines: string[] }> {
  if (input.viewer.kind === "agent") return denyAgent(db, input.documentId, input.viewer);
  const access = await documentAccess(db, input.documentId, input.viewer);
  if (access === "none") throw new Error("document_not_found");
  if (input.viewer.kind !== "principal" || !atLeast("document", access, "write")) {
    throw new Error("document_review_forbidden");
  }
  const view = await getReviewView(db, input.documentId, input.viewer, cipher);
  if (!REOPENABLE.has(view.state)) invalid();
  return { view, lines: reopenLinesOf(view) };
}

/** The summary of the version a reopen starts. */
export const reopenedSummary = (number: number) => `Reopened for review from v${number}`;

export async function setArchived(
  db: PrismaClient,
  /** `cipher` only for the returned view's routed task lines (getReviewView). */
  input: { documentId: string; viewer: Viewer; archived: boolean; cipher?: Cipher },
): Promise<ReviewView> {
  if (input.viewer.kind === "agent") return denyAgent(db, input.documentId, input.viewer);
  await requireDocumentAccess(db, input.documentId, input.viewer, "owner");
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      await requireDocumentAccess(tx, input.documentId, input.viewer, "owner");
      const { doc, rule, lastEventAt } = await readReview(tx, input.documentId);
      if (input.archived === (doc.reviewState === "archived")) invalid();
      const back = doc.reviewStateBeforeArchive;
      const to: ReviewState = input.archived
        ? "archived"
        : back && isReviewState(back) && back !== "archived"
          ? back
          : "draft";
      const eventId = await record(tx, {
        documentId: doc.id,
        viewer: input.viewer,
        kind: input.archived ? "archived" : "unarchived",
        from: doc.reviewState,
        to,
        versionNumber: rule.currentVersion,
        at: await actionTime(tx, lastEventAt),
        extra: { reviewStateBeforeArchive: input.archived ? doc.reviewState : null },
      });
      eventIds.push(eventId);
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  await runReviewHooks(db, {
    documentId: input.documentId,
    eventIds,
    actorId: input.viewer.kind === "principal" ? input.viewer.principalId : null,
  });
  return getReviewView(db, input.documentId, input.viewer, input.cipher);
}

/**
 * In publishVersion's transaction, before the version is written: refuses a locked document (isLocked: approved,
 * rejected, replaced, archived). A finished one is not locked: its new version takes it back to draft.
 */
export async function assertNotLocked(tx: Tx, documentId: string): Promise<void> {
  const row = await tx.document.findUnique({ where: { id: documentId }, select: { reviewState: true } });
  if (!row) throw new Error("document_not_found");
  if (isLocked(row.reviewState)) throw new Error("document_locked");
}

/**
 * In publishVersion's transaction, after the new version is current: while in review, the state is
 * recomputed (older verdicts stop counting). A publish onto a document with changes requested answers them: it is
 * the review action "revised" (#646), recorded once per round of requested changes. An agent's publish onto a
 * document still in review is the review action "updated", so a fix round routes the next step; a person's edit
 * in review (the editor checkpoints often) records nothing. A publish onto a finished document takes it back to
 * draft ("reworked"). The event id is returned for the caller's review hooks; any other publish records no event.
 */
/** Whether a publish is by the document's author (a run of its own agent) or its owner (a person with owner access). */
async function authorOrOwner(
  tx: Tx,
  doc: { id: string; ownerId: string; agentId: string | null },
  author: { principalId?: string; runId?: string },
): Promise<boolean> {
  if (author.runId) {
    const run = await tx.run.findUnique({ where: { id: author.runId }, select: { agentId: true } });
    return doc.agentId !== null && run?.agentId === doc.agentId;
  }
  if (!author.principalId) return false;
  if (author.principalId === doc.ownerId) return true;
  return (await documentAccess(tx, doc.id, { kind: "principal", principalId: author.principalId })) === "owner";
}

export async function recomputeAfterPublish(
  tx: Tx,
  documentId: string,
  author: { principalId?: string; runId?: string; agentId?: string | null } = {},
): Promise<string | null> {
  const { doc, rule, lastEventAt } = await readReview(tx, documentId);
  const viewer: Viewer | null = author.runId
    ? { kind: "agent", agentId: author.agentId ?? doc.agentId ?? "", runId: author.runId }
    : author.principalId
      ? { kind: "principal", principalId: author.principalId }
      : null;
  // A new version of finished working material reopens it as a draft (#721): "reworked", which the router ignores
  // (whoever asked for the rework already knows) and which does not enter review. Only its author (a run of the
  // document's own agent) or its owner reopens it so; anyone else's publish leaves it finished.
  if (doc.reviewState === "finished") {
    if (!(await authorOrOwner(tx, { id: documentId, ownerId: doc.ownerId, agentId: doc.agentId }, author))) {
      return null;
    }
    return record(tx, {
      documentId,
      viewer,
      kind: "reworked",
      from: doc.reviewState,
      to: "draft",
      versionNumber: rule.currentVersion,
      at: await actionTime(tx, lastEventAt),
    });
  }
  if (doc.reviewState !== "in_review" && doc.reviewState !== "changes_requested") return null;
  const to = computeReviewState(rule);
  if (doc.reviewState === "in_review") {
    if (to !== doc.reviewState) {
      const clearLabel = await labelUnfit(tx, documentId, to);
      await tx.document.update({
        where: { id: documentId },
        data: { reviewState: to, ...(clearLabel ? { label: null } : {}) },
      });
    }
    if (!author.runId) return null;
    return record(tx, {
      documentId,
      viewer,
      kind: "updated",
      from: doc.reviewState,
      to,
      versionNumber: rule.currentVersion,
      at: await actionTime(tx, lastEventAt),
    });
  }
  return record(tx, {
    documentId,
    viewer,
    kind: "revised",
    from: doc.reviewState,
    to,
    versionNumber: rule.currentVersion,
    at: await actionTime(tx, lastEventAt),
  });
}

/** The stored state, or null when the document does not exist. */
export async function documentReviewState(
  db: Pick<PrismaClient, "document">,
  documentId: string,
): Promise<ReviewState | null> {
  const row = await db.document.findUnique({ where: { id: documentId }, select: { reviewState: true } });
  return row && isReviewState(row.reviewState) ? row.reviewState : null;
}

/** Whether the work before this set holds an earlier stage: one of its earlier sets (earlierSetsOf) has a stage label. */
async function holdsEarlierStages(db: PrismaClient, setId: string): Promise<boolean> {
  const earlier = (await earlierSetsOf(db, [setId])).get(setId) ?? [];
  if (earlier.length === 0) return false;
  return (await db.documentSet.count({ where: { id: { in: earlier }, stage: { not: null } } })) > 0;
}

/** The routing block: the router that applies now (as the hook resolves it) and the newest jobs with their children. */
/** The most comment ids a reviewer's view carries (the newest); their count is always exact. */
export const REVIEWER_COMMENT_IDS = 200;

/**
 * Each reviewer's comments on this document since its current version was published (not deleted, not an agent's
 * reply), keyed by principal id or `guest:<id>`: their exact count and the ids of the newest REVIEWER_COMMENT_IDS.
 */
async function reviewerComments(
  db: PrismaClient,
  documentId: string,
  currentVersion: number,
  reviewers: readonly { principalId: string | null; guestId: string | null }[],
): Promise<Map<string, { count: number; ids: string[] }>> {
  const out = new Map<string, { count: number; ids: string[] }>();
  if (reviewers.length === 0) return out;
  const version = await db.documentVersion.findFirst({
    where: { documentId, number: currentVersion },
    select: { createdAt: true },
  });
  if (!version) return out;
  const since = { thread: { documentId }, deletedAt: null, runId: null, createdAt: { gte: version.createdAt } };
  // One reviewer per query, each capped: a prolific reviewer never crowds out another's ids. Reviewers are few.
  await Promise.all(
    reviewers.map(async (r) => {
      const by = r.principalId ? { authorId: r.principalId } : r.guestId ? { guestId: r.guestId } : null;
      if (!by) return;
      const where = { ...since, ...by };
      const [count, rows] = await Promise.all([
        db.comment.count({ where }),
        db.comment.findMany({
          where,
          select: { id: true },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: REVIEWER_COMMENT_IDS,
        }),
      ]);
      if (count > 0) out.set(r.principalId ?? `guest:${r.guestId}`, { count, ids: rows.map((c) => c.id) });
    }),
  );
  return out;
}

/** The review events that open or complete a round: a router run that starts nothing after one was waiting (#721 RL). */
const ROUND_KINDS = [...SETTLE_KINDS, "submitted", "revised", "updated", "reopened"];

/**
 * For each superseded job, the action that took its place (its kind and who did it), or nothing (#721 R16 review-2
 * I2'): the first event on the same document after the job's own, of a kind that supersedes (settle.ts
 * NEVER_SUPERSEDES, the list stillSettles uses), and no later than the job was superseded (its updatedAt). An action
 * after that is unrelated, so an older entry never changes. Nothing in that window: the generic line.
 */
async function laterActions(
  db: PrismaClient,
  superseded: readonly { eventId: string; until: Date }[],
): Promise<Map<string, { kind: string; actor: string | null }>> {
  const out = new Map<string, { kind: string; actor: string | null }>();
  if (superseded.length === 0) return out;
  const untilOf = new Map(superseded.map((j) => [j.eventId, j.until]));
  const own = await db.documentReviewEvent.findMany({
    where: { id: { in: [...untilOf.keys()] } },
    select: { id: true, documentId: true, createdAt: true },
  });
  if (own.length === 0) return out;
  const since = new Date(Math.min(...own.map((e) => e.createdAt.getTime())));
  const until = new Date(Math.max(...superseded.map((j) => j.until.getTime())));
  const later = await db.documentReviewEvent.findMany({
    where: {
      documentId: { in: [...new Set(own.map((e) => e.documentId))] },
      createdAt: { gte: since, lte: until },
      kind: { notIn: [...NEVER_SUPERSEDES] },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, documentId: true, kind: true, createdAt: true, actorPrincipalId: true },
  });
  const names = await principalNames(db, [
    ...new Set(later.flatMap((e) => (e.actorPrincipalId ? [e.actorPrincipalId] : []))),
  ]);
  for (const e of own) {
    const next = later.find(
      (x) =>
        x.documentId === e.documentId &&
        x.id !== e.id &&
        x.createdAt <= untilOf.get(e.id)! &&
        (x.createdAt > e.createdAt || (x.createdAt.getTime() === e.createdAt.getTime() && x.id > e.id)),
    );
    if (next)
      out.set(e.id, {
        kind: next.kind,
        actor: next.actorPrincipalId ? (names.get(next.actorPrincipalId) ?? null) : null,
      });
  }
  return out;
}

async function routingView(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
  owner: boolean,
  cipher: Cipher | undefined,
  reviewers: readonly { principalId: string | null; guestId: string | null; name: string; createdAt: Date }[] = [],
): Promise<ReviewRoutingView | null> {
  // A share-link guest (named or anonymous) is outside the instance: no router or agent names, as the lock banner.
  if (viewer.kind === "guest") return null;
  const setSelect = {
    select: {
      id: true,
      agentId: true,
      ownerId: true,
      routerAgentId: true,
      createdByRunId: true,
      workState: true,
      workStateById: true,
    },
  } as const;
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: {
      agentId: true,
      ownerId: true,
      routerAgentId: true,
      option: true,
      reviewState: true,
      currentVersion: { select: { number: true } },
      versions: { where: { number: 1 }, select: { runId: true } },
      set: setSelect,
      planSet: { select: { set: setSelect } },
    },
  });
  if (!doc)
    return {
      router: null,
      finishRoutes: false,
      finishOffered: false,
      finishJobEventId: null,
      now: new Date(),
      jobs: [],
      lastVerdict: null,
      newestDecision: null,
      usuallyNext: null,
      handoff: null,
    };
  // A plan set's shared set carries its router; a native option set is its own home (as the hook reads it).
  const set = doc.planSet ? doc.planSet.set : doc.set;
  const routerId = await resolveRouter(
    db,
    set
      ? {
          routerAgentId: set.routerAgentId,
          writerAgentId: set.agentId,
          ownerId: set.ownerId,
          recordedByRunId: set.createdByRunId,
        }
      : {
          routerAgentId: doc.routerAgentId,
          writerAgentId: doc.agentId,
          ownerId: doc.ownerId,
          recordedByRunId: doc.versions[0]?.runId ?? null,
        },
  );
  const router = routerId
    ? await db.agent.findUnique({ where: liveAgentWhere({ id: routerId }), select: { id: true, name: true } })
    : null;
  // A superseded verdict's job never started anything (a later action on the document took its place), but it stays
  // in the log (#721 E8): the log only grows, so an entry that read "starts in about a minute" never vanishes. Only
  // the other jobs count toward MAX_ROUTING_JOBS (#721 I3): verdict flips never push an older start out of the log.
  const jobSelect = {
    id: true,
    createdAt: true,
    reviewEventId: true,
    outcome: true,
    routerRunId: true,
    routerAgentId: true,
    queuedDocumentIds: true,
    updatedAt: true,
  } as const;
  // A brief's redo asks the router of the stage before the one built again (critic round 13): its job is on that
  // stage's document, and shows in the brief's log too, for a viewer who may read that document.
  const redoAsks = set
    ? new Map<string, { stage: string; version: number }>()
    : await briefChangedAsks(db, documentId, viewer);
  // A brief's finish its own edit held ran no router (final review I2): its line is the hold's, not a routing row.
  const jobScope = {
    AND: [
      set
        ? { OR: [{ documentId }, { setId: set.id }] }
        : redoAsks.size
          ? { OR: [{ documentId }, { reviewEventId: { in: [...redoAsks.keys()] } }] }
          : { documentId },
      { OR: [{ outcome: null }, { outcome: { not: BRIEF_EDIT_HELD_OUTCOME } }] },
    ],
  };
  const counted = await db.reviewJob.findMany({
    where: { AND: [jobScope, { OR: [{ outcome: null }, { outcome: { not: SUPERSEDED } }] }] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_ROUTING_JOBS,
    select: jobSelect,
  });
  const oldest = counted.length === MAX_ROUTING_JOBS ? counted[counted.length - 1].createdAt : null;
  const superseded = await db.reviewJob.findMany({
    where: { AND: [jobScope, { outcome: SUPERSEDED }, ...(oldest ? [{ createdAt: { gte: oldest } }] : [])] },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_SUPERSEDED_JOBS,
    select: jobSelect,
  });
  const jobs = [...counted, ...superseded].sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.reviewEventId.localeCompare(a.reviewEventId),
  );
  // Who each verdict (or submit) on this document was still waiting for: the reviewers already on the document then, with no
  // verdict event on its version at or before it (a router acts once every verdict is in; until then it starts
  // nothing). A reviewer added later was not waited for by that verdict.
  const VERDICT_KINDS = ["approved", "changes_requested"];
  // A submit (or a new version in review, a reopen) waits for every reviewer the same way (#721 RL): its router run
  // that starts nothing reads "<router> is waiting for <names>.", not "started nothing".
  const jobEvents = await db.documentReviewEvent.findMany({
    where: { id: { in: jobs.map((j) => j.reviewEventId) }, documentId, kind: { in: ROUND_KINDS } },
    select: { id: true, versionNumber: true, createdAt: true, actorPrincipalId: true, actorGuestId: true },
  });
  const verdicts = jobEvents.length
    ? await db.documentReviewEvent.findMany({
        where: {
          documentId,
          kind: { in: VERDICT_KINDS },
          versionNumber: { in: jobEvents.map((e) => e.versionNumber) },
        },
        select: { actorPrincipalId: true, actorGuestId: true, versionNumber: true, createdAt: true },
      })
    : [];
  const waitingAt = new Map(
    jobEvents.map((e) => [
      e.id,
      reviewers
        .filter(
          (r) =>
            r.createdAt <= e.createdAt &&
            !verdicts.some(
              (v) =>
                v.versionNumber === e.versionNumber &&
                v.createdAt <= e.createdAt &&
                (r.principalId !== null ? v.actorPrincipalId === r.principalId : v.actorGuestId === r.guestId),
            ),
        )
        .map((r) => r.name),
    ]),
  );
  // A set's job on another document of the set whose round still waited for its reviewers (#721 RL): its router run
  // that started nothing was waiting on that document, not on this one; this document's log leaves it out.
  const siblingWaiting = await siblingRoundsWaiting(
    db,
    documentId,
    jobs.map((j) => j.reviewEventId),
  );
  const runIds = [...new Set(jobs.flatMap((j) => (j.routerRunId ? [j.routerRunId] : [])))];
  // Each job's newest started agents, capped per job, so a busy older job never hides a newer one's. One query for
  // every job: a router run starts at most maxDelegationsPerRun (at most 20) agents, over at most MAX_ROUTING_JOBS.
  const childrenOf = new Map<
    string,
    { id: string; agentId: string; taskOverride: string | null; status: string; agent: { name: string } }[]
  >();
  if (runIds.length > 0) {
    const children = await db.run.findMany({
      where: { parentRunId: { in: runIds } },
      orderBy: [{ startedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        parentRunId: true,
        agentId: true,
        taskOverride: true,
        status: true,
        agent: { select: { name: true } },
      },
    });
    for (const { parentRunId, ...child } of children) {
      if (!parentRunId) continue;
      const list = childrenOf.get(parentRunId) ?? [];
      if (list.length < MAX_ROUTING_CHILDREN_PER_JOB) list.push(child);
      childrenOf.set(parentRunId, list);
    }
  }
  // Whether each router run is still going: a run that has started nothing yet is deciding, not "started nothing".
  const runStatus = new Map(
    runIds.length
      ? (await db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, status: true } })).map((r) => [
          r.id,
          r.status,
        ])
      : [],
  );
  const routerIds = [...new Set(jobs.map((j) => j.routerAgentId))];
  const routers = new Map(
    (
      await db.agent.findMany({
        where: liveAgentWhere({ id: { in: routerIds } }),
        select: { id: true, name: true, ownerId: true },
      })
    ).map((a) => [a.id, a]),
  );
  // Task text: the document's owner, or a person who can execute that job's router.
  const principalId = viewer.kind === "principal" ? viewer.principalId : null;
  const seeTask = new Map<string, boolean>();
  for (const a of routers.values()) {
    seeTask.set(
      a.id,
      owner || (principalId !== null && atLeast("agent", await accessFor(db, "agent", a, principalId), "execute")),
    );
  }
  // Task text is model-written and stored raw: redacted by exact value against the router's and the started
  // agent's secret values. No cipher, or values that cannot be read, shows no task text (fail closed).
  const secretsOf = new Map<string, Promise<readonly string[] | null>>();
  const secrets = (agentId: string) => {
    let got = secretsOf.get(agentId);
    if (!got) {
      got = cipher ? documentSecretValues(db, cipher, agentId).catch(() => null) : Promise.resolve(null);
      secretsOf.set(agentId, got);
    }
    return got;
  };
  const taskLine = async (routerAgentId: string, child: { agentId: string; taskOverride: string | null }) => {
    if (!seeTask.get(routerAgentId) || !child.taskOverride) return null;
    const [a, b] = await Promise.all([secrets(routerAgentId), secrets(child.agentId)]);
    if (a === null || b === null) return null;
    const first = child.taskOverride.split("\n", 1)[0] ?? "";
    return (
      redactExactSecretValues(first, [...a, ...b])
        .trim()
        .slice(0, MAX_TASK_LINE_CHARS) || null
    );
  };
  // A native set's alternative: its group's members, looked up once for both questions below.
  const group =
    !doc.planSet && doc.set && doc.option
      ? { setId: doc.set.id, option: doc.option, members: await groupMembers(db, doc.set.id, doc.option) }
      : null;
  const finishProject =
    router !== null && !doc.planSet && !doc.set && doc.reviewState === "draft"
      ? ((await briefLiveProject(db, documentId))?.label ?? null)
      : null;
  const finishStages =
    finishProject !== null
      ? (await briefStages(db, documentId)).map((s) => ({
          setId: s.setId,
          label: s.label,
          briefVersion: s.briefVersion,
        }))
      : null;
  // The finishes that kept the running project: recorded on the finish when its owner chose (#721 R16 4.3: keep, or a
  // redo, which keeps the stages before it), and the hook's held job (an agent's finish, and finishes from before).
  const keptFinishes =
    router !== null && !doc.planSet && !doc.set
      ? [
          ...new Set([
            ...(
              await db.documentReviewEvent.findMany({
                where: { documentId, kind: "finished" },
                select: { id: true, kind: true, evidence: true },
              })
            ).flatMap((e) => (["keep", "redo"].includes(finishThenOf(e) ?? "") ? [e.id] : [])),
            ...(
              await db.reviewJob.findMany({
                where: { documentId, outcome: BRIEF_EDIT_HELD_OUTCOME },
                select: { reviewEventId: true },
              })
            ).map((j) => j.reviewEventId),
          ]),
        ]
      : [];
  const redoneFinishes = keptFinishes.length ? await redoneFinishesOf(db, documentId, keptFinishes) : [];
  const keptOnly = keptFinishes.filter((id) => !redoneFinishes.some((r) => r.eventId === id));
  const groupOpen = !!group && (await groupStillOpen(db, { ...group, exceptId: documentId }));
  const finishOffered = router !== null && !groupOpen;
  const finishRoutes = finishOffered && finishProject === null;
  const finishJobEventId =
    group && doc.reviewState === "finished"
      ? await groupFinishJobEventId(db, {
          ...group,
          documentId,
          jobEventIds: new Set(jobs.map((j) => j.reviewEventId)),
        })
      : null;
  const lastVerdict = router ? await completingVerdict(db, doc, documentId, viewer) : null;
  // What each run decided (#721 change 7 item 6), from what its started agents wrote (ids and stages only).
  const childIds = [...childrenOf.values()].flat().map((c) => c.id);
  const grandchildren = childIds.length
    ? await db.run.findMany({ where: { parentRunId: { in: childIds } }, select: { id: true, parentRunId: true } })
    : [];
  const topOf = new Map<string, string>([
    ...childIds.map((id) => [id, id] as const),
    ...grandchildren.map((g) => [g.id, g.parentRunId!] as const),
  ]);
  const wrote = topOf.size
    ? await db.documentVersion.findMany({
        where: { runId: { in: [...topOf.keys()] } },
        select: { runId: true, document: { select: { id: true, setId: true, set: { select: { stage: true } } } } },
      })
    : [];
  const loop = router
    ? await db.agent.findUnique({ where: liveAgentWhere({ id: router.id }), select: { loopStages: true } })
    : null;
  const loopStages = Array.isArray(loop?.loopStages)
    ? (loop.loopStages as unknown[]).filter((x): x is string => typeof x === "string")
    : [];
  const ownStage = set
    ? ((await db.documentSet.findUnique({ where: { id: set.id }, select: { stage: true } }))?.stage ?? null)
    : null;
  // The declared next stage is the router's configured text, not a stored (already redacted) stage: redacted by exact
  // value against the router's secret values, and none without them (fail closed).
  const declaredNext = loopStages.length ? nextLoopStage(loopStages, ownStage) : null;
  const routerSecrets = declaredNext && router ? await secrets(router.id) : null;
  const usuallyNext = declaredNext && routerSecrets ? redactExactSecretValues(declaredNext, [...routerSecrets]) : null;
  // A start skipped because a document written from this one is on hold: one line for the Routing log and the Work row
  // (hold.ts heldRoutingTexts), naming the held document when readable.
  const heldLines = await heldRoutingTexts(db, viewer, jobs, { documentId });
  // Who stopped or marked done this stage's work, named on its decision line ("Stopped by Frank Owner.", #721 R15 1.1).
  const endedBy =
    (set?.workState === "stopped" || set?.workState === "completed") && set.workStateById
      ? ((await principalNames(db, [set.workStateById])).get(set.workStateById) ?? null)
      : null;
  // A superseded verdict's entry says which later action took its place (#721 R15 3.8, P6): the next action on the
  // same document after its own, from the review events (nothing new is stored).
  const replacedBy = await laterActions(
    db,
    jobs.filter((j) => j.outcome === SUPERSEDED).map((j) => ({ eventId: j.reviewEventId, until: j.updatedAt })),
  );
  const decide = (j: (typeof jobs)[number], waitingFor: string[]): string | null => {
    const name = routers.get(j.routerAgentId)?.name ?? "The router";
    if (j.outcome === DOCUMENT_ON_HOLD_OUTCOME) return heldLines.get(j.id) ?? null;
    if (j.outcome === SUPERSEDED) return supersededText(replacedBy.get(j.reviewEventId) ?? null);
    if (j.outcome !== "started" && j.outcome !== "combined") return null;
    const kids = j.routerRunId ? (childrenOf.get(j.routerRunId) ?? []) : [];
    const k = kids[0];
    const own = k ? wrote.filter((w) => w.runId && topOf.get(w.runId) === k.id) : [];
    const elsewhere = own.find((w) => w.document.setId !== (set?.id ?? null));
    const decision = routerDecisionOf({
      running: j.routerRunId !== null && RUN_GOING.has(runStatus.get(j.routerRunId) ?? ""),
      // Stopped or finished work (#721 R6-2): its run still ending is never "deciding".
      ended: set?.workState === "stopped" || set?.workState === "completed",
      started: k
        ? {
            agent: k.agent.name,
            writesThis: k.agentId === doc.agentId || (set !== null && k.agentId === set.agentId),
            wroteHere: own.some((w) => w.document.id === documentId || (set !== null && w.document.setId === set.id)),
            wroteStage: elsewhere ? (elsewhere.document.set?.stage ?? null) : undefined,
            finished: !RUN_GOING.has(k.status),
          }
        : null,
      waitingFor,
    });
    // The tense follows what has happened (#721 R15 1.1, 1.2): written once the started agent has finished; a stop is
    // said as the person's, and the loop's last stage as the end of the project.
    if (decision.kind === "nothing") {
      const end = decisionEnd({ workState: set?.workState, by: endedBy, loopStages, stage: ownStage });
      if (end) decision.end = end;
    }
    return decisionText(name, decision);
  };
  // A finished brief (outside any set and plan): what its hand-off did, by the one rule (brief-handoff.ts).
  const handoff =
    !set && !doc.planSet && doc.reviewState === "finished"
      ? ((await briefHandoffs(db, [{ id: documentId, reviewState: "finished", setId: null, planSetId: null }])).get(
          documentId,
        ) ?? null)
      : null;
  // The project it started has ended: the project page's own end, on the brief as on its Inputs chips (#721 R15 1.3).
  if (handoff) await withProjectEnd(db, handoff, viewer, cipher);
  const routedJobs = await Promise.all(
    jobs
      .filter((j) => {
        if (!siblingWaiting.has(j.reviewEventId)) return true;
        const startedAny = j.routerRunId !== null && (childrenOf.get(j.routerRunId)?.length ?? 0) > 0;
        return startedAny || (j.outcome !== "started" && j.outcome !== "awaiting_verdicts");
      })
      .map(async (j) => ({
        at: j.createdAt,
        eventId: j.reviewEventId,
        outcome: j.outcome,
        routerName: routers.get(j.routerAgentId)?.name ?? "The router",
        started: await Promise.all(
          (j.routerRunId ? (childrenOf.get(j.routerRunId) ?? []) : []).map(async (c) => ({
            agentName: c.agent.name,
            task: await taskLine(j.routerAgentId, c),
          })),
        ),
        waitingFor: waitingAt.get(j.reviewEventId) ?? [],
        decision: decide(j, waitingAt.get(j.reviewEventId) ?? []),
        ...(redoAsks.has(j.reviewEventId) ? { briefChanged: redoAsks.get(j.reviewEventId)! } : {}),
      })),
  );
  return {
    router,
    usuallyNext,
    ...(loopStages.length > 0 && ownStage !== null && declaredNext === null ? { lastStage: true as const } : {}),
    handoff,
    finishRoutes,
    finishOffered,
    ...(finishProject !== null ? { finishProject } : {}),
    ...(finishStages?.length ? { finishStages } : {}),
    ...(keptOnly.length ? { keptFinishes: keptOnly } : {}),
    ...(redoneFinishes.length ? { redoneFinishes } : {}),
    finishJobEventId,
    lastVerdict,
    now: new Date(),
    jobs: routedJobs,
    newestDecision: newestDecisionOf(routedJobs),
  };
}

/**
 * The review events among `eventIds` on another document than `documentId` (a set's job on a sibling) whose round
 * still waited for one of that document's reviewers then: a reviewer on it by then, with no verdict on that version at
 * or before the event. Ids only come out.
 */
async function siblingRoundsWaiting(
  db: PrismaClient,
  documentId: string,
  eventIds: readonly string[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (eventIds.length === 0) return out;
  const events = await db.documentReviewEvent.findMany({
    where: {
      id: { in: [...eventIds] },
      documentId: { not: documentId },
      kind: { in: ROUND_KINDS },
    },
    select: { id: true, documentId: true, versionNumber: true, createdAt: true },
  });
  if (events.length === 0) return out;
  const docIds = [...new Set(events.map((e) => e.documentId))];
  const [reviewers, verdicts] = await Promise.all([
    db.documentReviewer.findMany({
      where: { documentId: { in: docIds } },
      select: { documentId: true, principalId: true, guestId: true, createdAt: true },
    }),
    db.documentReviewEvent.findMany({
      where: { documentId: { in: docIds }, kind: { in: ["approved", "changes_requested"] } },
      select: { documentId: true, versionNumber: true, createdAt: true, actorPrincipalId: true, actorGuestId: true },
    }),
  ]);
  for (const e of events) {
    const owed = reviewers.some(
      (r) =>
        r.documentId === e.documentId &&
        r.createdAt <= e.createdAt &&
        !verdicts.some(
          (v) =>
            v.documentId === e.documentId &&
            v.versionNumber === e.versionNumber &&
            v.createdAt <= e.createdAt &&
            (r.principalId !== null ? v.actorPrincipalId === r.principalId : v.actorGuestId === r.guestId),
        ),
    );
    if (owed) out.add(e.id);
  }
  return out;
}

/**
 * The stored marker of a `rejected` event; null for any other event (or one recorded before the marker), and for a
 * stage close ("stage"), which reads as a plain decline: "Done · Declined", by whoever closed the stage.
 */
function eventDeclinedBy(e: { kind: string; declinedBy: string | null } | null): "person" | "choice" | null {
  return e?.kind === "rejected" && (e.declinedBy === "person" || e.declinedBy === "choice") ? e.declinedBy : null;
}

/** A `finished` event's recorded choice about its brief's running project (#721 R16 4.3); null when none. */
function finishThenOf(e: { kind: string; evidence: Prisma.JsonValue | null }): FinishThen | null {
  if (e.kind !== "finished" || typeof e.evidence !== "object" || e.evidence === null || Array.isArray(e.evidence))
    return null;
  const then = (e.evidence as Record<string, unknown>).then;
  return then === "keep" || then === "redo" || then === "start_over" ? then : null;
}

/** The stored evidence of an `agent_accepted` event (numbers and a gate kind); null for any other event. */
function eventEvidence(e: { kind: string; evidence: Prisma.JsonValue | null }): GateEvidence | null {
  if (
    e.kind !== "agent_accepted" ||
    typeof e.evidence !== "object" ||
    e.evidence === null ||
    Array.isArray(e.evidence)
  ) {
    return null;
  }
  const v = e.evidence as Record<string, unknown>;
  const num = (k: string) => {
    const n = v[k];
    return typeof n === "number" ? n : 0;
  };
  return {
    gateKind: typeof v.gateKind === "string" ? v.gateKind : "",
    level: num("level"),
    tier: num("tier"),
    calls: num("calls"),
    agreement: num("agreement"),
    seriousMisses: num("seriousMisses"),
    windowDays: num("windowDays"),
    rulesVersion: num("rulesVersion"),
  };
}

/** While an agent's close decides an approved document: the agent's name (its run's agent), level and tier. */
async function acceptedByAgentOf(
  db: PrismaClient,
  state: ReviewState,
  rule: RuleInput,
  events: { kind: string; versionNumber: number; actorRunId: string | null; evidence: Prisma.JsonValue | null }[],
  /** A share-link visitor is outside the instance: no agent names (as the routing block). */
  visitor: boolean,
): Promise<ReviewView["acceptedByAgent"]> {
  if (state !== "approved") return null;
  const last = events.find((e) => e.kind === "force_approved" || e.kind === "agent_accepted");
  if (!last || last.kind !== "agent_accepted" || last.versionNumber !== rule.currentVersion) return null;
  const evidence = eventEvidence(last);
  if (!evidence) return null;
  const run =
    last.actorRunId && !visitor
      ? await db.run.findUnique({ where: { id: last.actorRunId }, select: { agent: { select: { name: true } } } })
      : null;
  return { agentName: run?.agent.name ?? "an agent", level: evidence.level, tier: evidence.tier };
}

/**
 * acceptedByAgentOf for many documents at once (work rows, pins): for each approved document whose latest decision
 * (force or agent close) is an agent's close on its current version, who closed it, at which level and tier.
 */
export async function acceptedByAgentMany(
  db: Pick<PrismaClient, "documentReviewEvent" | "run">,
  docs: readonly { id: string; state: string; version: number }[],
): Promise<Map<string, NonNullable<ReviewView["acceptedByAgent"]>>> {
  const out = new Map<string, NonNullable<ReviewView["acceptedByAgent"]>>();
  const approved = docs.filter((d) => d.state === "approved");
  if (approved.length === 0) return out;
  const latest = await db.documentReviewEvent.findMany({
    where: { documentId: { in: approved.map((d) => d.id) }, kind: { in: ["force_approved", "agent_accepted"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    distinct: ["documentId"],
    select: { documentId: true, kind: true, versionNumber: true, actorRunId: true, evidence: true },
  });
  const version = new Map(approved.map((d) => [d.id, d.version]));
  const closes = latest.filter((e) => e.kind === "agent_accepted" && e.versionNumber === version.get(e.documentId));
  const runIds = [...new Set(closes.flatMap((e) => (e.actorRunId ? [e.actorRunId] : [])))];
  const runs = runIds.length
    ? await db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, agent: { select: { name: true } } } })
    : [];
  const nameOf = new Map(runs.map((r) => [r.id, r.agent.name]));
  for (const e of closes) {
    const evidence = eventEvidence(e);
    if (!evidence) continue;
    out.set(e.documentId, {
      agentName: (e.actorRunId ? nameOf.get(e.actorRunId) : undefined) ?? "an agent",
      level: evidence.level,
      tier: evidence.tier,
    });
  }
  return out;
}

/**
 * History's words for a hold's events (#721 hold and rerun, critique §3): Review as is names the inputs the version
 * it was on was written from, each at its version when it was sent (titles the viewer reads only); a rewrite ask
 * names the document's agent. Titles, names and numbers only.
 */
async function holdEventTexts(
  db: PrismaClient,
  documentId: string,
  events: readonly { id: string; kind: string; versionNumber: number; createdAt: Date }[],
  viewer: Viewer,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const asIs = events.filter((e) => e.kind === "review_as_is");
  const rewrites = events.filter((e) => e.kind === "rewrite_requested");
  if (asIs.length === 0 && rewrites.length === 0) return out;
  if (rewrites.length) {
    const doc = await db.document.findUnique({ where: { id: documentId }, select: { agentId: true } });
    const agent = doc?.agentId
      ? ((await db.agent.findFirst({ where: liveAgentWhere({ id: doc.agentId }), select: { name: true } }))?.name ??
        null)
      : null;
    for (const e of rewrites) out.set(e.id, rewriteEventText(agent));
  }
  if (asIs.length) {
    const versions = await db.documentVersion.findMany({
      where: { documentId, number: { in: [...new Set(asIs.map((e) => e.versionNumber))] } },
      select: { number: true, inputVersions: true },
    });
    const inputsOf = new Map(
      versions.map((v) => [
        v.number,
        v.inputVersions && typeof v.inputVersions === "object" && !Array.isArray(v.inputVersions)
          ? Object.keys(v.inputVersions)
          : [],
      ]),
    );
    const inputIds = [...new Set([...inputsOf.values()].flat())];
    const readable = new Map<string, string>();
    if (inputIds.length)
      for (const d of await db.document.findMany({
        where: { id: { in: inputIds } },
        select: { id: true, title: true },
      }))
        if ((await documentAccess(db, d.id, viewer)) !== "none") readable.set(d.id, d.title);
    const inputVersions = readable.size
      ? await db.documentVersion.findMany({
          where: { documentId: { in: [...readable.keys()] } },
          select: { documentId: true, number: true, createdAt: true },
        })
      : [];
    for (const e of asIs) {
      const named = (inputsOf.get(e.versionNumber) ?? []).flatMap((id) => {
        const title = readable.get(id);
        const at = inputVersions
          .filter((v) => v.documentId === id && v.createdAt <= e.createdAt)
          .reduce((n, v) => Math.max(n, v.number), 0);
        return title && at > 0 ? [{ title, version: at }] : [];
      });
      out.set(e.id, reviewAsIsEventText(named));
    }
  }
  return out;
}

/**
 * The document that replaced this one, when the viewer can read it (its title is redacted when written); else null.
 * `carried` (#721 CI): a stage close carried this stage's points into it (its `replaced` event is marked "stage"), or,
 * for a close recorded before that mark, it is in another set and by another agent, which Mark replaced by never
 * allows (replace.ts: same set or same agent). A real replacement (Mark replaced by, a new document in the same set)
 * reads "Replaced by".
 */
export async function replacedByOf(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
): Promise<{ id: string; title: string; carried: boolean; stage: string | null } | null> {
  const row = await db.document.findUnique({
    where: { id: documentId },
    select: {
      setId: true,
      agentId: true,
      replacedBy: { select: { id: true, title: true, setId: true, agentId: true, set: { select: { stage: true } } } },
    },
  });
  const by = row?.replacedBy;
  if (!row || !by || (await documentAccess(db, by.id, viewer)) === "none") return null;
  const event = await db.documentReviewEvent.findFirst({
    where: { documentId, kind: "replaced" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { declinedBy: true },
  });
  return {
    id: by.id,
    title: by.title,
    carried: isCarried(row, by, event?.declinedBy),
    stage: by.set?.stage ?? null,
  };
}

/**
 * `cipher` reads the secret values a routed agent's task line is redacted against; without it the routing block
 * shows no task text.
 */
export async function getReviewView(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
  cipher?: Cipher,
): Promise<ReviewView> {
  await requireDocumentAccess(db, documentId, viewer, "read");
  const access = await documentAccess(db, documentId, viewer);
  // One snapshot: state, reviewers, the force banner and the events agree with each other.
  const { doc, reviewers, rule, events } = await db.$transaction(
    async (tx) => ({
      ...(await readReview(tx, documentId)),
      events: await tx.documentReviewEvent.findMany({
        where: { documentId },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: MAX_REVIEW_EVENTS,
      }),
    }),
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
  const guestIds = [
    ...new Set([
      ...reviewers.flatMap((r) => (r.guestId ? [r.guestId] : [])),
      ...events.flatMap((e) => (e.actorGuestId ? [e.actorGuestId] : [])),
    ]),
  ];
  const guests = new Map(
    (await db.documentGuest.findMany({ where: { id: { in: guestIds } }, select: { id: true, name: true } })).map(
      (g) => [g.id, `${g.name} (guest)`],
    ),
  );
  const names = await principalNames(db, [
    ...reviewers.flatMap((r) => (r.principalId ? [r.principalId] : [])),
    ...events.flatMap((e) => (e.actorPrincipalId ? [e.actorPrincipalId] : [])),
    ...(doc.finalApproverId ? [doc.finalApproverId] : []),
  ]);
  const nameOf = (p: string | null, g: string | null) =>
    p ? (names.get(p) ?? "Former member") : g ? (guests.get(g) ?? "Guest") : "Someone";
  const isMe = (p: string | null, g: string | null) =>
    viewer.kind === "principal"
      ? p !== null && p === viewer.principalId
      : viewer.kind === "guest" && g !== null && g === viewer.guestId;
  const state = isReviewState(doc.reviewState) ? doc.reviewState : "draft";
  // Whether each reviewer's verdict counts now: the view and the force banner use the same answer.
  const counts = new Map(rule.reviewers.map((r) => [r.id, reviewerCounts(r, rule)]));
  const commentsBy = await reviewerComments(db, documentId, rule.currentVersion, reviewers);
  const reviewerViews: ReviewerView[] = reviewers.map((r) => ({
    id: r.id,
    kind: r.principalId ? "member" : "guest",
    ref: r.principalId ?? `guest:${r.guestId}`,
    name: nameOf(r.principalId, r.guestId),
    verdict: r.verdict as Verdict,
    versionNumber: r.versionNumber,
    note: r.note,
    verdictAt: r.verdictAt,
    current: counts.get(r.id) ?? false,
    me: isMe(r.principalId, r.guestId),
    commentCount: commentsBy.get(r.principalId ?? `guest:${r.guestId}`)?.count ?? 0,
    commentIds: commentsBy.get(r.principalId ?? `guest:${r.guestId}`)?.ids ?? [],
  }));
  // The force that decides the state now: the latest force event, while it counts on the current version.
  const forceEvent = events.find((e) => e.kind === "force_approved");
  const forced =
    state === "approved" &&
    forceEvent &&
    countsNow({ versionNumber: forceEvent.versionNumber, at: forceEvent.createdAt }, rule)
      ? {
          byName: nameOf(forceEvent.actorPrincipalId, forceEvent.actorGuestId),
          versionNumber: forceEvent.versionNumber,
          notes: ((forceEvent.overridden as string[] | null) ?? []).map((id) => {
            const row = reviewers.find((r) => r.id === id);
            if (!row) return overrideSentence(null, null, forceEvent.versionNumber);
            // A verdict that no longer counts (given on an older version) is reported as no review.
            const verdict: Verdict = counts.get(row.id) ? (row.verdict as Verdict) : "none";
            return overrideSentence(
              nameOf(row.principalId, row.guestId),
              { verdict, versionNumber: row.versionNumber },
              forceEvent.versionNumber,
            );
          }),
        }
      : null;
  const principalId = viewer.kind === "principal" ? viewer.principalId : null;
  const owner = access === "owner";
  const listed = reviewerViews.some((r) => r.me);
  const rejectablePlanDocument = rejectablePlacement(doc);
  // An agent's Finish needs to know whether the document was ever submitted: the events read are all of them unless
  // the list was cut at MAX_REVIEW_EVENTS.
  const submitted =
    viewer.kind === "agent" &&
    (events.some((e) => e.kind === "submitted") ||
      (events.length >= MAX_REVIEW_EVENTS &&
        (await db.documentReviewEvent.count({ where: { documentId, kind: "submitted" } })) > 0));
  const canFinish =
    finishRefusal({ viewer, access, doc, submitted }) === null &&
    (viewer.kind !== "agent" || atLeast("document", access, "write"));
  // On hold (#721 hold and rerun, hold.ts): why, who decides, and what this viewer may do. In review, or a routed
  // send-back whose round is still open (hold.ts computes which). A share-link visitor is told it is on hold and that
  // there is nothing to do yet, with no titles or names (it is outside the instance).
  const visitorNow = viewer.kind === "guest" || (viewer.kind === "principal" && viewer.shareLinkId !== undefined);
  const held = state === "in_review" || state === "changes_requested" ? await documentHold(db, documentId) : null;
  const writer = viewer.kind === "principal" && !visitorNow && atLeast("document", access, "write");
  const holdView: ReviewHoldView | null = held
    ? {
        facts: await holdFacts(db, held, visitorNow ? null : viewer),
        owner: visitorNow
          ? HOLD_OWNER_UNNAMED
          : ((await principalNames(db, [held.ownerId])).get(held.ownerId) ?? HOLD_OWNER_UNNAMED),
        agent: held.agentName,
        isOwner: owner,
        // A send to its agent is possible now (the send's own checks; read lazily: input-threads.ts imports this module).
        canRewrite:
          writer &&
          held.agentName !== null &&
          held.rewriting === null &&
          (await (await import("./input-threads.js")).inputThreadsSendRefusal(db, documentId, viewer)) === null,
        canReviewAsIs: writer && held.rewriting === null,
        rewriting: held.rewriting !== null,
        budgetGroup: null,
        design:
          (await db.document.findUnique({ where: { id: documentId }, select: { kind: true } }))?.kind === "design",
        inputs: held.inputs.map((i) => ({ inputDocumentId: i.id, from: i.from, to: i.to })),
        verdictChanges: held.verdicts.map((v) => ({ inputDocumentId: v.inputId, lateItemId: v.reviewerId })),
      }
    : null;
  if (holdView?.canRewrite) holdView.budgetGroup = held!.agentBudgetGroup;
  const canReview =
    !held &&
    listed &&
    (REVIEWABLE.has(state) || (await isCarriedNow(db, { id: documentId, reviewState: state }))) &&
    !(state === "approved" && forceCounts(rule)) &&
    atLeast("document", access, "comment");
  // On hold: Reject and Force approve are the owner's deliberate override only, and nobody's while it is rewritten.
  const holdBars = (isOwner: boolean) => held !== null && (held.rewriting !== null || !isOwner);
  const canReject =
    principalId !== null &&
    rejectablePlanDocument &&
    REJECTABLE.has(state) &&
    !holdBars(owner) &&
    (owner ||
      (((listed && viewer.kind === "principal") || doc.finalApproverId === principalId) &&
        atLeast("document", access, "comment")));
  // The flags (#721): a share-link visitor sees none; the set's failed run is the set-level one its documents share.
  const visitor = viewer.kind === "guest" || (viewer.kind === "principal" && viewer.shareLinkId !== undefined);
  const inputsChanged = visitor
    ? []
    : await visibleInputChanges(db, (await inputChanged(db, [documentId])).get(documentId) ?? [], viewer);
  const setIdOf = visitor
    ? null
    : ((await db.document.findUnique({
        where: { id: documentId },
        select: { setId: true, planSet: { select: { setId: true } } },
      })) ?? null);
  const flagSetId = setIdOf ? (setIdOf.setId ?? setIdOf.planSet?.setId ?? null) : null;
  const failedRun = flagSetId ? ((await runFailed(db, [flagSetId])).get(flagSetId) ?? null) : null;
  // A run's event names the run's agent, as an agent's close does (acceptedByAgentOf); a share-link visitor is outside
  // the instance and sees "Agent", as does an event whose run is gone. Names only.
  const runIds = visitor ? [] : [...new Set(events.flatMap((e) => (e.actorRunId ? [e.actorRunId] : [])))];
  const runAgent = new Map(
    runIds.length
      ? (
          await db.run.findMany({
            where: { id: { in: runIds } },
            select: { id: true, agent: { select: { name: true } } },
          })
        ).map((r) => [r.id, r.agent.name] as const)
      : [],
  );
  const holdEventText = await holdEventTexts(db, documentId, events, viewer);
  const routing = await routingView(
    db,
    documentId,
    viewer,
    owner,
    cipher,
    reviewers.map((r) => ({
      principalId: r.principalId,
      guestId: r.guestId,
      name: nameOf(r.principalId, r.guestId),
      createdAt: r.createdAt,
    })),
  );
  // Late notes (#721 change 2): the document written from this one, and each current verdict's note saved after it
  // was started (or, before one exists, after the router started) is marked so.
  const written = await writtenFrom(db, documentId, viewer);
  // Its set's work, when a person ended it (#721 recovery 4).
  const setWork = doc.set
    ? await db.documentSet.findUnique({
        where: { id: doc.set.id },
        select: { workState: true, workStateReason: true, workStateById: true },
      })
    : null;
  const endedWork = isEndedWork(setWork?.workState) ? setWork.workState : null;
  const workRebuilt = endedWork === "stopped" && setWork?.workStateReason === REDO_REASON;
  // Ended work asks no verdict of anyone (#721 R16 D-R16-1): the reviewer reads the same ended fact as the pill.
  const reviewOpen = canReview && endedWork === null;
  // Who stopped it and why, on every page of the project (#721 R15 1.8, D7): a member's view only. The reason is
  // redacted again on read against the set's agents now (park-reason.ts); without a cipher there is none.
  const workEndedBy =
    endedWork && !workRebuilt && doc.set && !visitor
      ? {
          name: setWork?.workStateById
            ? ((await principalNames(db, [setWork.workStateById])).get(setWork.workStateById) ?? null)
            : null,
          reason:
            endedWork === "stopped"
              ? ((
                  await redactReasons(db, cipher, [
                    {
                      text: setWork?.workStateReason ?? null,
                      agentIds: (await agentsOfSets(db, [doc.set.id])).get(doc.set.id) ?? [],
                    },
                  ])
                )[0] ?? null)
              : null,
        }
      : null;
  const copy = workRebuilt && doc.set ? await rebuiltCopyOf(db, doc.set.id) : null;
  const rebuiltInto =
    copy && (await documentAccess(db, copy.documentId, viewer)) !== "none"
      ? { documentId: copy.documentId, title: copy.title }
      : null;
  const earlier = !workRebuilt && doc.set ? await rebuiltFromOf(db, doc.set.id) : null;
  const rebuiltFrom =
    earlier && (await documentAccess(db, earlier.documentId, viewer)) !== "none"
      ? { documentId: earlier.documentId, title: earlier.title, version: earlier.version }
      : null;
  // Parked, stopped or done work (#721 R8-3): no Force approve, Submit (or reviewer edit) or Reject is offered; the
  // server refuses them with work_parked.
  const workBlocked = asWorkHold(setWork?.workState ?? null) !== null;
  // Reject on an approved loop document only until the stage after it starts (#721 R8-3), and said so.
  const approvedInLoop = state === "approved" && !!routing?.router;
  const rejectOffered =
    canReject && !workBlocked && !(approvedInLoop && (await stageAfterUnchecked(db, documentId)) !== null);
  const rejectWindow =
    rejectOffered && approvedInLoop && !routing?.lastStage
      ? rejectWindowText(routing?.usuallyNext ?? "the next stage")
      : null;
  const routerStart = routing?.router && !written ? await routerStartedAt(db, documentId, rule.currentVersion) : null;
  for (const r of reviewerViews) {
    const row = reviewers.find((x) => x.id === r.id);
    const at = row?.noteAt ?? null;
    if (!r.note || !at || !r.current) continue;
    if (written && at > written.startedAt) r.noteLate = { title: written.title, router: null };
    else if (routerStart && at > routerStart) r.noteLate = { title: null, router: routing!.router!.name };
  }
  // A verdict changed after that point (#721 recovery 2, late-notes.ts's rule): the other verdict on the same version
  // by the same reviewer before it, and this one after.
  const lateFrom = written?.startedAt ?? routerStart ?? null;
  if (lateFrom) {
    const verdictEvents = await db.documentReviewEvent.findMany({
      where: {
        documentId,
        kind: { in: ["approved", "changes_requested"] },
        versionNumber: rule.currentVersion,
        createdAt: { lte: lateFrom },
      },
      select: { kind: true, actorPrincipalId: true, actorGuestId: true },
    });
    for (const r of reviewerViews) {
      const row = reviewers.find((x) => x.id === r.id);
      if (!row?.verdictAt || row.verdictAt <= lateFrom || !r.current) continue;
      if (r.verdict !== "approved" && r.verdict !== "changes_requested") continue;
      const changed = verdictEvents.some(
        (e) =>
          e.kind !== r.verdict &&
          ((row.principalId !== null && e.actorPrincipalId === row.principalId) ||
            (row.guestId !== null && e.actorGuestId === row.guestId)),
      );
      if (changed)
        r.verdictLate = written
          ? { title: written.title, router: null }
          : { title: null, router: routing!.router!.name };
    }
    // A change that put the document written from this one on hold says so (#721 E7): one stable line.
    const changedHere = reviewerViews.filter((r) => r.verdictLate?.title && r.verdict === "changes_requested");
    if (written && changedHere.length > 0) {
      const hold = await documentHold(db, written.id);
      for (const r of changedHere)
        if (hold?.verdicts.some((v) => v.inputId === documentId && v.reviewerId === r.id))
          r.verdictLate = { ...r.verdictLate!, heldFor: written.owner };
    }
  }
  const myChange = await myVerdictChange(db, documentId, rule.currentVersion, reviewerViews, reviewers);
  // Adding to a finished brief once Take it back is too late (#721 R6-8): to the person who owns it.
  const addition = await briefAdditionOf(db, {
    documentId,
    state,
    owner: viewer.kind === "principal" && access === "owner",
    brief: doc.setId === null && doc.planSetId === null && !!routing?.router,
    handoff: routing?.handoff ?? null,
  });
  const view: Omit<ReviewView, "stateLine" | "stateBlock"> = {
    documentId,
    state,
    // Nothing to add to once its project has ended (#721 R7-3).
    ...(addition.addToBrief && !routing?.handoff?.projectDone ? { addToBrief: addition.addToBrief } : {}),
    ...(addition.handAgainAfterEdit ? { handAgainAfterEdit: addition.handAgainAfterEdit } : {}),
    currentVersion: rule.currentVersion,
    progress: { approved: approvedCount(rule), total: reviewers.length },
    reviewers: reviewerViews,
    finalApprover: doc.finalApproverId
      ? {
          principalId: doc.finalApproverId,
          name: nameOf(doc.finalApproverId, null),
          me: doc.finalApproverId === principalId,
        }
      : null,
    forced,
    events: events.map((e) => ({
      id: e.id,
      kind: e.kind as ReviewEventKind,
      actorRef: e.actorPrincipalId ?? (e.actorGuestId ? `guest:${e.actorGuestId}` : null),
      actorName: e.actorRunId ? (runAgent.get(e.actorRunId) ?? "Agent") : nameOf(e.actorPrincipalId, e.actorGuestId),
      fromState: e.fromState as ReviewState,
      toState: e.toState as ReviewState,
      versionNumber: e.versionNumber,
      note: e.note,
      overridden: (e.overridden as string[] | null) ?? [],
      declinedBy: eventDeclinedBy(e),
      evidence: eventEvidence(e),
      ...(finishThenOf(e) ? { then: finishThenOf(e)! } : {}),
      ...(e.kind === "replaced" && e.declinedBy === "stage" ? { carried: true as const } : {}),
      ...(holdEventText.has(e.id) ? { text: holdEventText.get(e.id)! } : {}),
      createdAt: e.createdAt,
    })),
    declinedBy:
      state === "rejected"
        ? eventDeclinedBy(events.find((e) => e.kind === "rejected" && e.versionNumber === rule.currentVersion) ?? null)
        : null,
    replacedBy: state === "replaced" ? await replacedByOf(db, documentId, viewer) : null,
    acceptedByAgent: await acceptedByAgentOf(db, state, rule, events, visitor),
    ...(visitor || state !== "draft" ? { partOf: null, partOfRound: false } : await partOfFor(db, documentId, viewer)),
    changesWaiting:
      state === "changes_requested" &&
      (await changesWaitingDocs(db, [{ id: documentId, setId: doc.set?.id ?? null, state }])).has(documentId),
    set:
      visitor || !doc.set
        ? null
        : {
            id: doc.set.id,
            gate: doc.set.gate,
            gateKind: doc.set.gateKind,
            gateTier: doc.set.gateTier,
            report: doc.planReport,
            stage: doc.set.stage,
            option: doc.option !== null,
            countStage: doc.set.stage && (await holdsEarlierStages(db, doc.set.id)) ? doc.set.stage : null,
          },
    label: doc.label,
    labelOptions:
      viewer.kind === "principal" && !visitor && atLeast("document", access, "write")
        ? await labelOptionsOf(db, documentId, state)
        : [],
    superState: superState(state),
    outcome: outcome(state),
    // A stage a redo stopped: its new copy is the one to work on, so its changed inputs are not flagged (round 14).
    flags: { inputChanged: workRebuilt ? [] : inputsChanged, runFailed: failedRun },
    hold: holdView,
    routing,
    writtenFrom: written ? { title: written.title, owner: written.owner, agent: written.agent } : null,
    doAfter:
      reviewOpen && !reviewerViews.some((r) => r.me && r.current && r.verdict !== "none")
        ? await doAfterOf(db, documentId, viewer)
        : null,
    dependentHold: visitor ? null : await dependentHoldOf(db, documentId, viewer),
    myChange,
    stageFrom: !visitor && reviewerViews.some((r) => r.me) ? await stageFromOf(db, documentId, viewer) : null,
    workState: endedWork,
    ...(workEndedBy ? { workEndedBy } : {}),
    ...(workRebuilt ? { workRebuilt } : {}),
    ...(rebuiltFrom ? { rebuiltFrom } : {}),
    ...(rebuiltInto ? { rebuiltInto } : {}),
    ...(rejectWindow ? { rejectWindow } : {}),
    can: {
      submit:
        !workBlocked &&
        (owner || (viewer.kind === "agent" && atLeast("document", access, "write"))) &&
        SUBMITTABLE.has(state),
      review: reviewOpen,
      force:
        !workBlocked &&
        FORCEABLE.has(state) &&
        !holdBars(owner) &&
        (owner ||
          (principalId !== null && principalId === doc.finalApproverId && atLeast("document", access, "comment"))),
      reopen: principalId !== null && REOPENABLE.has(state) && atLeast("document", access, "write"),
      reject: rejectOffered,
      choose: rejectOffered && (state === "approved" || reviewOpen),
      archive: owner && state !== "archived",
      unarchive: owner && state === "archived",
      finish: canFinish,
      handAgain: viewer.kind === "principal" && access === "owner" && routing?.handoff?.nothing === true,
      takeBack:
        viewer.kind === "principal" &&
        access === "owner" &&
        state === "finished" &&
        doc.setId === null &&
        doc.planSetId === null &&
        !!routing?.router &&
        !routing.handoff?.started &&
        !routing.handoff?.agent,
      // Add to the brief (#721 R6-8): once Take it back is too late; the edit is the brief's own new version.
      addToBrief: addition.addToBrief !== null && !routing?.handoff?.projectDone,
      stopHandoff:
        viewer.kind === "principal" &&
        access === "owner" &&
        state === "finished" &&
        // While the agent the router started has written nothing yet, and after, for as long as that work still goes
        // on (#721 R16 P8: never a flash of a few seconds).
        (!!routing?.handoff?.agent || (!!routing?.handoff?.started && routing.handoff.going === true)) &&
        routing.handoff.routerRunId !== null,
      clearInputChange:
        (inputsChanged.length > 0 || holdView?.canReviewAsIs === true) &&
        viewer.kind === "principal" &&
        atLeast("document", access, "write"),
      replace:
        viewer.kind === "principal" &&
        !visitor &&
        atLeast("document", access, "write") &&
        doc.planSetId === null &&
        !doc.statusPage &&
        // Done or stopped work offers only what still works there (#721 critic check G5): reopen it first.
        endedWork === null &&
        PERSON_REPLACEABLE.has(state),
      gate:
        viewer.kind === "principal" &&
        !visitor &&
        doc.set !== null &&
        doc.set.ownerId !== null &&
        endedWork === null &&
        (viewer.actsFor ?? [viewer.principalId]).includes(doc.set.ownerId) &&
        // A report set is never made a gate (setGate: document_review_state_invalid).
        (!doc.planReport || doc.set.gate),
    },
    // Why Take it back is no longer offered (#721 X3): to the person who could have taken it back, never a silent
    // disappearance. While the agent is still writing, the recovery 3 line beside Stop the work…; once it has written
    // the first stage, who started what.
    takeBackTooLate:
      viewer.kind === "principal" &&
      access === "owner" &&
      state === "finished" &&
      doc.setId === null &&
      doc.planSetId === null &&
      routing?.handoff &&
      !routing.handoff.projectDone
        ? routing.handoff.agent
          ? tooLateToTakeBackText()
          : routing.handoff.started && routing.handoff.firstAgent
            ? tooLateRouterStartedText()
            : null
        : null,
  };
  // The one state line (#721 proposal 2): live work on the set (agent names and times only), never for a visitor.
  const live =
    visitor || !doc.set
      ? undefined
      : (
          await listedStateFacts(db, [{ id: documentId, setId: doc.set.id, state }], {
            changesWaiting: new Set(view.changesWaiting ? [documentId] : []),
          })
        ).get(documentId);
  const facts = reviewStateFacts(view, live);
  const carriedBy =
    view.replacedBy?.carried === true
      ? await db.document.findUnique({ where: { id: view.replacedBy.id }, select: { setId: true } })
      : null;
  return {
    ...view,
    stateLine: documentStateLine(facts),
    stateBlock: stateBlock(
      facts,
      view.replacedBy?.carried
        ? { documentId: view.replacedBy.id, setId: carriedBy?.setId ?? null, stageLabel: view.replacedBy.stage ?? null }
        : null,
    ),
  };
}

/**
 * The state line's facts from a review view (#721 proposal 2), plus the live work `live` found on its set. The
 * review panel, the banner and MCP get_document/review_document read the line this makes.
 */
export function reviewStateFacts(
  view: Omit<ReviewView, "stateLine" | "stateBlock">,
  live?: Pick<StateFacts, "withAgent" | "nextAgent"> & Partial<StateFacts>,
): StateFacts {
  const router = view.routing?.router?.name ?? null;
  const open = view.state === "in_review" || view.state === "changes_requested";
  const counting = view.reviewers.filter((r) => r.current && r.verdict !== "none");
  return {
    state: view.state,
    declinedBy: view.declinedBy,
    acceptedByAgent: view.acceptedByAgent,
    label: view.label,
    partOf: view.partOf,
    changesWaiting: view.changesWaiting,
    carried: view.replacedBy?.carried === true,
    // The stage it continues in; a later document outside a staged loop is named by its title.
    carriedInto: view.replacedBy?.carried ? (view.replacedBy.stage ?? view.replacedBy.title) : null,
    replacedByTitle: view.replacedBy && !view.replacedBy.carried ? view.replacedBy.title : null,
    review:
      router && open && !view.forced
        ? {
            router,
            given: counting.length,
            total: view.reviewers.length,
            owed: view.reviewers.filter((r) => !(r.current && r.verdict !== "none")).map((r) => r.name),
            changesBy: counting.filter((r) => r.verdict === "changes_requested").map((r) => r.name),
            settling: view.routing?.lastVerdict?.settling === true,
          }
        : null,
    withAgent: live?.withAgent ?? null,
    nextAgent: live?.nextAgent ? { ...live.nextAgent, stage: live.nextAgent.stage ?? null } : null,
    // The one newest decision (#721 R16 review-2 I1'); a superseded entry's line is about the log, never the state.
    decision: live?.decision ?? view.routing?.newestDecision ?? null,
    usuallyNext: live?.usuallyNext ?? view.routing?.usuallyNext ?? null,
    changeWindow:
      view.state === "approved" && !view.forced && !view.acceptedByAgent && view.routing?.lastVerdict?.settling === true
        ? view.routing.lastStage
          ? "last_stage"
          : "next_stage"
        : null,
    handoff: live?.handoff ?? (view.routing?.handoff ? handoffFacts(view.routing.handoff) : null),
    workState: view.workState ?? null,
    workStateBy:
      view.workEndedBy?.name ??
      (view.workState === "completed" ? (view.events.find((e) => e.kind === "completed")?.actorName ?? null) : null),
    workStateReason: view.workEndedBy?.reason ?? null,
    rebuilt: view.workRebuilt && view.set?.stage ? { stage: view.set.stage } : null,
    hold: view.hold?.facts ?? null,
    now: view.routing?.now,
  };
}

/** The labels the document's router declares that fit `state`; none without a router (nothing declares them). */
async function labelOptionsOf(db: PrismaClient, documentId: string, state: ReviewState): Promise<string[]> {
  const found = await labelsForDocument(db, documentId);
  if (found.routerAgentId === null) return [];
  return found.labels.filter((l) => labelFits(l, state)).map((l) => l.name);
}

/**
 * Who the owner may name: people with access (owner and principal grantees, as @-mentions list them) and this
 * document's comment-link guests who gave a name. Owner only.
 */
export async function reviewCandidates(
  db: PrismaClient,
  documentId: string,
  viewer: Viewer,
): Promise<{ members: { principalId: string; name: string }[]; guests: { guestId: string; name: string }[] }> {
  await requireDocumentAccess(db, documentId, viewer, "owner");
  const members = await mentionCandidates(db, documentId);
  const guests = await db.documentGuest.findMany({
    where: { shareLink: liveCommentLink(documentId) },
    orderBy: { createdAt: "asc" },
    select: { id: true, name: true },
  });
  return { members, guests: guests.map((g) => ({ guestId: g.id, name: g.name })) };
}

/**
 * The viewer's verdict change on `version` (#721 R6-5): their current verdict there, with the other verdict given by
 * them on the same version before it. Late when the reviewer row says so (verdictLate: changed after the document
 * written from this one, or the router run, started); in time when no router run on this version had started when it
 * was given. Neither (a change back to what a run already read): null. Ids and times only; nothing here logs.
 */
async function myVerdictChange(
  db: PrismaClient,
  documentId: string,
  version: number,
  views: readonly ReviewerView[],
  rows: readonly { id: string; principalId: string | null; guestId: string | null; verdictAt: Date | null }[],
): Promise<VerdictChangeFacts | null> {
  const mine = views.find((r) => r.me && r.current);
  if (!mine || (mine.verdict !== "approved" && mine.verdict !== "changes_requested")) return null;
  const row = rows.find((x) => x.id === mine.id);
  if (!row?.verdictAt) return null;
  const other = mine.verdict === "approved" ? "changes_requested" : "approved";
  const before = await db.documentReviewEvent.count({
    where: {
      documentId,
      versionNumber: version,
      kind: other,
      createdAt: { lt: row.verdictAt },
      ...(row.principalId !== null ? { actorPrincipalId: row.principalId } : { actorGuestId: row.guestId }),
    },
  });
  if (before === 0) return null;
  if (mine.verdictLate) return { to: mine.verdict, late: true, heldFor: mine.verdictLate.heldFor ?? null };
  const firstStart = await firstRouterStartAt(db, documentId, version);
  return firstStart && row.verdictAt > firstStart ? null : { to: mine.verdict, late: false, heldFor: null };
}

/** When the first router run of a routed action on `version` started, or null when none has. */
async function firstRouterStartAt(db: PrismaClient, documentId: string, version: number): Promise<Date | null> {
  const events = await db.documentReviewEvent.findMany({
    where: { documentId, versionNumber: version, kind: { in: [...SETTLE_KINDS] } },
    select: { id: true },
  });
  if (events.length === 0) return null;
  const jobs = await db.reviewJob.findMany({
    where: { routerRunId: { not: null }, reviewEventId: { in: events.map((e) => e.id) } },
    select: { routerRunId: true },
  });
  if (jobs.length === 0) return null;
  const run = await db.run.findFirst({
    where: { id: { in: jobs.map((j) => j.routerRunId!) } },
    orderBy: { startedAt: "asc" },
    select: { startedAt: true },
  });
  return run?.startedAt ?? null;
}

/**
 * When the router run of the newest routed verdict (or change of reviewers) on `version` started, or null when none
 * started: a note saved after it did not reach that run.
 */
async function routerStartedAt(db: PrismaClient, documentId: string, version: number): Promise<Date | null> {
  const events = await db.documentReviewEvent.findMany({
    where: { documentId, versionNumber: version, kind: { in: [...SETTLE_KINDS] } },
    select: { id: true },
  });
  if (events.length === 0) return null;
  const job = await db.reviewJob.findFirst({
    where: { routerRunId: { not: null }, reviewEventId: { in: events.map((e) => e.id) } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { routerRunId: true },
  });
  if (!job?.routerRunId) return null;
  return (await db.run.findUnique({ where: { id: job.routerRunId }, select: { startedAt: true } }))?.startedAt ?? null;
}

/**
 * The brief_changed events a redo from this brief recorded (start-over.ts), on documents the viewer may read: each
 * event's id, with the stage built again and the brief version.
 */
async function briefChangedAsks(
  db: PrismaClient,
  briefId: string,
  viewer: Viewer,
): Promise<Map<string, { stage: string; version: number }>> {
  const asked = await db.documentReviewEvent.findMany({
    where: { kind: "brief_changed", evidence: { path: ["briefId"], equals: briefId } },
    select: { id: true, documentId: true, evidence: true },
  });
  const out = new Map<string, { stage: string; version: number }>();
  for (const a of asked) {
    const e = a.evidence as Record<string, unknown> | null;
    if (!e || typeof e.version !== "number" || typeof e.stage !== "string") continue;
    if ((await documentAccess(db, a.documentId, viewer)) === "none") continue;
    out.set(a.id, { stage: e.stage, version: e.version });
  }
  return out;
}

/**
 * Of a brief's held finishes, those its owner redid a stage from (start-over.ts): a brief_changed event recorded for
 * the brief at that finish's version, with the label of the stage it built again.
 */
async function redoneFinishesOf(
  db: PrismaClient,
  briefId: string,
  heldEventIds: readonly string[],
): Promise<{ eventId: string; stage: string }[]> {
  const asked = await db.documentReviewEvent.findMany({
    where: { kind: "brief_changed", evidence: { path: ["briefId"], equals: briefId } },
    select: { evidence: true },
  });
  const stageAt = new Map<number, string>();
  for (const a of asked) {
    const e = a.evidence as Record<string, unknown> | null;
    if (e && typeof e.version === "number" && typeof e.stage === "string") stageAt.set(e.version, e.stage);
  }
  if (stageAt.size === 0) return [];
  const held = await db.documentReviewEvent.findMany({
    where: { id: { in: [...heldEventIds] } },
    select: { id: true, versionNumber: true },
  });
  return held.flatMap((h) => {
    const stage = stageAt.get(h.versionNumber);
    return stage === undefined ? [] : [{ eventId: h.id, stage }];
  });
}
