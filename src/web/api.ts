/**
 * The document JSON API under /d/api/. Every handler takes an already
 * resolved viewer; the router has checked Origin and CSRF for writes.
 *
 * Output: document titles, Markdown, design files and comment bodies are
 * returned as raw strings (the page renders text with textContent, boards only
 * in sandboxed srcdoc frames). They were redacted against the document agent's
 * secret values when stored (service.ts, comments.ts), and fidelity samples
 * when they are recorded (fidelity.ts), so no new secret path opens here:
 * /frames only rewrites links in stored boards (frames.ts). Names only: no email of
 * any viewer, member or guest is ever part of a response. Review names and notes are stored redacted (review.ts).
 */
import { finishBrief, FINISH_THEN, type FinishThen } from "../core/documents/start-over.js";
import { inputsAgentCouldNotOpen } from "../core/documents/input-reach.js";
import { isBriefShape } from "../core/documents/brief-handoff.js";
import { briefCurrentStage, routedEver, stageAfter, type StageAfter } from "../core/documents/next-stage.js";
import { briefFeatureNameOf, briefOfSet } from "../core/work/feature-names.js";
import { readableSetName } from "../core/work/stage-title.js";
import { draftPartOf, partOfTitle } from "../core/documents/draft-part-of.js";
import { handoffFacts, listedStateMarks } from "../core/documents/state-facts.js";
import { briefHandoffs } from "../core/documents/brief-handoff.js";
import { withProjectEnd } from "../core/documents/brief-project-end.js";
import { documentStateLine, type StateTone } from "../core/work/state.js";
import { planSetIsReport } from "../core/plans/report.js";
import type { ServerResponse } from "node:http";
import { atLeast } from "../core/grants.js";
import { documentAccess, refuseAgentViewer, requireDocumentAccess, type Viewer } from "../core/documents/access.js";
import { getProject, projectOpen } from "../core/work/projects.js";
import {
  createThread,
  deleteComment,
  editComment,
  guestMentionCandidates,
  listThreads,
  liveComments,
  mentionCandidates,
  mentionedGuestNames,
  principalNames,
  reply,
  setThreadStatus,
} from "../core/documents/comments.js";
import { MAX_SEND_INSTRUCTION_CHARS, MAX_THREADS_PER_SEND } from "../core/documents/agent-loop.js";
import { documentLinkSendable, nativeWriterSendable } from "../core/documents/agent-link.js";
import { BOARD_ID } from "../core/documents/boards/ids.js";
import { versionFrames } from "../core/documents/boards/frames.js";
import { MANIFEST_PATH, parseManifest } from "../core/documents/boards/format.js";
import { recordFidelity, type FidelityBoard } from "../core/documents/fidelity.js";
import { loadContent } from "../core/documents/files.js";
import { createShareLink } from "../core/documents/share-links.js";
import { getDocument, publishVersion } from "../core/documents/service.js";
import {
  chooseOption,
  forceApprove,
  MAX_CHOOSE_REJECTS,
  rejectDocument,
  getReviewView,
  reopenDocument,
  reviewCandidates,
  reviewDocument,
  setArchived,
  submitForReview,
  type ReviewView,
} from "../core/documents/review.js";
import { isLocked } from "../core/documents/review-state.js";
import { handToRouterAgain, stopHandoff, takeBackFinish } from "../core/documents/finish.js";
import { replaceDocuments } from "../core/documents/replace.js";
import { clearInputChange } from "../core/documents/input-changed.js";
import { inputThreadsSendRefusal, listInputThreads } from "../core/documents/input-threads.js";
import { WRITTEN_FROM_MAX } from "../core/documents/late-notes.js";
import { dependentsOf } from "../core/documents/dependents.js";
import { MAX_LABEL_CHARS, setDocumentLabel } from "../core/documents/labels.js";
import { setGate, setGateTier } from "../core/documents/set-flags.js";
import type { VersionWarning } from "../core/documents/warnings.js";
import { getVersion, listVersions, MAX_VERSIONS_PAGE, restoreVersion } from "../core/documents/versions.js";
import { resolvePlanLinks } from "../core/plans/links.js";
import { crumbsFor } from "../core/work/crumbs.js";
import { workingOnSets } from "../core/work/working.js";
import type { PlanLinksPayload, PlanSetPayload } from "../core/plans/page-payload.js";
import {
  readableOptionSet,
  readablePlanSet,
  readableSetInputs,
  type PlanSetDocumentView,
} from "../core/plans/set-view.js";
import { sendWebJson, WebError, type WebDeps } from "./context.js";

export type { PlanLinksPayload, PlanSetPayload } from "../core/plans/page-payload.js";
import type { PageViewer } from "./page.js";
import { GUEST_RATE_LIMITS, WEB_RATE_BUCKETS, webRateLimiter } from "./rate-limits.js";
import { liveAgentWhere } from "../core/live-agent.js";

const invalid = (): never => {
  throw new WebError("invalid_request");
};

function str(body: Record<string, unknown>, key: string): string {
  const v = body[key];
  return typeof v === "string" ? v : invalid();
}

/** Counts a guest's comment (thread or reply) against the hourly limit; members are not counted. */
async function countGuestComment(deps: WebDeps, viewer: Viewer): Promise<void> {
  if (viewer.kind !== "guest") return;
  const limit = deps.guestLimits?.commentsPerGuest ?? GUEST_RATE_LIMITS.commentsPerGuest;
  await (deps.rateLimiter ?? webRateLimiter(deps.db)).check(WEB_RATE_BUCKETS.commentsPerGuest, viewer.guestId, limit);
}

/** The name and access a viewer is shown as (to themselves). */
export async function describeViewer(
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  anonymous = false,
): Promise<PageViewer> {
  refuseAgentViewer(viewer);
  const access = await documentAccess(deps.db, documentId, viewer);
  if (viewer.kind === "principal") {
    const names = await principalNames(deps.db, [viewer.principalId]);
    return { kind: "member", name: names.get(viewer.principalId) ?? null, access };
  }
  if (anonymous) return { kind: "anonymous", name: null, access };
  const guest = await deps.db.documentGuest.findUnique({ where: { id: viewer.guestId }, select: { name: true } });
  return { kind: "guest", name: guest?.name ?? null, access };
}

export async function getDocumentJson(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  anonymous: boolean,
  contextSetId: string | null = null,
): Promise<void> {
  sendWebJson(res, 200, await documentPayload(deps, documentId, viewer, anonymous, contextSetId));
}

/**
 * What GET /d/api/<id> answers: the document, its current version, the viewer, threads, review and plan. The
 * document page also carries it in its bootstrap, so the app draws its first frame without a request.
 */
/**
 * A brief's Next (#721 R15 1.9): the current stage of the project it started, while that project is open. Once it has
 * ended (done, stopped or both) there is no Next: the brief's state line says the end (state.ts projectDoneText).
 */
async function briefNext(db: WebDeps["db"], briefId: string, viewer: Viewer): Promise<StageAfter | null> {
  const current = await briefCurrentStage(db, briefId, viewer);
  if (!current || viewer.kind !== "principal") return current;
  const project = await getProject(db, viewer.principalId, { work: current.setId });
  return project && !projectOpen(project) ? null : current;
}

export async function documentPayload(
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  anonymous: boolean,
  /** The set this page was opened from as an input (`?set=`): its rail is shown when inputContext allows it. */
  contextSetId: string | null = null,
) {
  await requireDocumentAccess(deps.db, documentId, viewer, "read");
  const { document, version, content } = await getDocument(deps.db, documentId);
  const me = await describeViewer(deps, documentId, viewer, anonymous);
  const threads = await listThreads(deps.db, { documentId, viewer, filter: "all" });
  // Names for @[guest:id] mentions, only for this document's own guests.
  const mentionedGuests = await mentionedGuestNames(
    deps.db,
    documentId,
    threads.flatMap((t) => liveComments(t).map((c) => c.body)),
  );
  const member = viewer.kind === "principal";
  const design = document.kind === "design";
  const review = await getReviewView(deps.db, documentId, viewer, deps.cipher);
  const planSet = document.planSetId
    ? await deps.db.planSet.findUnique({ where: { id: document.planSetId }, select: { store: true, agentId: true } })
    : null;
  // A repository or plan link, or a native writer (Send to agent starts its native run, agent-loop.ts).
  const linked = documentLinkSendable(document, planSet) || (await nativeWriterSendable(deps.db, document));
  // The linked agent's name as stored, for members only: the lock banner says what the lock keeps it from
  // (Send to agent). Never to a guest or an anonymous visitor.
  const agentName =
    member && linked && document.agentId
      ? ((await deps.db.agent.findUnique({ where: liveAgentWhere({ id: document.agentId }), select: { name: true } }))
          ?.name ?? null)
      : null;
  const plan = document.planSetId
    ? await planPayload(
        deps,
        document.planSetId,
        documentId,
        viewer,
        content.format === "markdown" ? content.markdown : null,
      )
    : document.setId
      ? await optionSetPayload(deps, document.setId, documentId, viewer)
      : contextSetId
        ? await inputContext(deps, contextSetId, documentId, viewer)
        : null;
  // The breadcrumb trail (crumbsFor gives a guest the plain title), and the agent working on the document's set:
  // members only, as the lock banner withholds agent names from guests.
  const crumbs = await crumbsFor(deps.db, documentId, viewer, contextSetId);
  // Open comments on the document's inputs (input-threads.ts): the Comments panel's "Comments on inputs" section, with why
  // they can't be sent from here when they can't (the send's own check). None for a guest.
  const fromInputs = viewer.kind === "guest" ? null : await listInputThreads(deps.db, { documentId, viewer });
  const inputThreads =
    fromInputs && fromInputs.total > 0
      ? {
          threads: fromInputs.threads,
          notes: fromInputs.notes,
          total: fromInputs.total,
          sendRefused: await inputThreadsSendRefusal(deps.db, documentId, viewer),
        }
      : null;
  // Late verdict notes on its inputs (#721 change 2): one line per reviewer at the top for every reader who reads the
  // inputs (names only), until a version written after the note was sent in exists.
  const lateNotices = fromInputs?.notices ?? [];
  // Inputs the document's agent could not open in its newest run on it (#721 R6-7): the viewer's readable ones only.
  const inputsNotOpened = member ? await inputsAgentCouldNotOpen(deps.db, documentId, viewer) : null;
  const mark =
    member && document.setId ? ((await workingOnSets(deps.db, [document.setId])).get(document.setId) ?? null) : null;
  // Once the agent its router started has written the next stage, no one works on this set any more (#721 R7-4): the
  // bar would say "<agent> is working on this set" while that stage already waits on a person. Next: links to it.
  const working = mark?.stage?.kind === "next" && mark.stage.published ? null : mark;
  // The brief the document's work started from (#721 E2): "Based on: <brief>" beside the title, and the brief under
  // Inputs in the rail (E11). A brief the viewer reads only; never on the brief itself.
  const brief = member && document.setId ? await briefOfSet(deps.db, document.setId, viewer) : null;
  const basedOn = brief && brief.id !== documentId ? brief : null;
  if (basedOn && plan?.planSet && !plan.planSet.asInput)
    plan.planSet = await withBriefInput(deps, plan.planSet, basedOn, viewer);
  // A document's next stage (#721 E6, R7-5), closed or reopened: the stage it was carried into, else the first stage
  // written from it that the viewer reads.
  // Read from what its router started (#721 R8-1); a chain people built with no router keeps the link rule.
  const nextStage = member
    ? (await routedEver(deps.db, documentId))
      ? await (isBriefShape(document) ? briefNext : stageAfter)(deps.db, documentId, viewer).then((n) =>
          n ? { id: n.documentId, title: n.title } : null,
        )
      : await nextStageOf(deps, documentId, document.setId, viewer, review)
    : null;
  return {
    document: {
      id: document.id,
      kind: design ? "design" : "document",
      title: document.title,
      updatedAt: document.updatedAt,
      // Where a linked document lives is for members only.
      ...(member ? { repository: document.repository, path: document.path } : {}),
      canSend: atLeast("document", me.access, "write") && linked && !isLocked(review.state),
      ...(agentName ? { agentName } : {}),
      // Whether PNG/PDF export is available (a renderer is configured).
      canRender: deps.exports?.renderer != null,
    },
    version: {
      number: version.number,
      format: content.format,
      ...(content.format === "markdown" ? { markdown: content.markdown } : { files: content.files }),
      warnings: storedWarnings(version.warnings),
      createdAt: version.createdAt,
    },
    me,
    threads,
    ...(inputThreads ? { inputThreads } : {}),
    ...(lateNotices.length ? { lateNotes: lateNotices } : {}),
    ...(inputsNotOpened ? { inputsNotOpened } : {}),
    mentionedGuests,
    review: reviewJson(review),
    crumbs,
    working,
    ...(basedOn ? { basedOn } : {}),
    ...(nextStage ? { nextStage } : {}),
    ...(plan ? plan : {}),
  };
}

/**
 * The stage a closed document's points went on to (#721 E6), as the viewer reads it: id and title, or null. Only one
 * that links this document as an input, so its Comments on inputs really lists these comments.
 */
async function nextStageOf(
  deps: WebDeps,
  documentId: string,
  setId: string | null,
  viewer: Viewer,
  review: { replacedBy: { id: string; title: string } | null },
): Promise<{ id: string; title: string } | null> {
  if (review.replacedBy) {
    // Only a stage whose Comments on inputs lists this document's comments: it has this document among its inputs.
    const inputs = await readableSetInputs(deps.db, [review.replacedBy.id], viewer);
    return inputs.some((d) => d.id === documentId)
      ? { id: review.replacedBy.id, title: review.replacedBy.title }
      : null;
  }
  if (viewer.kind !== "principal" || viewer.shareLinkId !== undefined) return null;
  // The immediate next stage (#721 R7-5), not the newest document written from it: every later stage reads the earlier
  // ones too, so the newest would skip a stage. The first live document of another set whose current version was
  // written from this one, oldest first.
  const ids = await dependentsOf(deps.db, documentId, WRITTEN_FROM_MAX);
  if (ids.length === 0) return null;
  const docs = await deps.db.document.findMany({
    where: {
      id: { in: ids },
      reviewState: { notIn: ["archived", "replaced"] },
      ...(setId ? { NOT: { setId } } : {}),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, title: true },
  });
  for (const d of docs) if ((await documentAccess(deps.db, d.id, viewer)) !== "none") return d;
  return null;
}

/**
 * A finished brief among a rail's inputs whose project has ended reads the project page's end, as the brief's own page
 * does (#721 R15 2.3), never "Handed off · <stage> started". The list words know no viewer, so it is read here and
 * set into `labels`.
 */
async function endedBriefLabels(
  deps: WebDeps,
  rows: readonly { id: string; setId: string | null; reviewState: string; planSetId: string | null }[],
  viewer: Viewer,
  labels: Map<string, string>,
  tones: Map<string, StateTone>,
): Promise<void> {
  const finished = rows.filter((d) => d.reviewState === "finished" && d.setId === null && d.planSetId === null);
  if (!finished.length) return;
  const handoffs = await briefHandoffs(
    deps.db,
    finished.map((d) => ({ id: d.id, reviewState: "finished", setId: null, planSetId: null })),
  );
  for (const [id, handoff] of handoffs)
    if ((await withProjectEnd(deps.db, handoff, viewer, deps.cipher)).projectDone) {
      const line = documentStateLine({ state: "finished", handoff: handoffFacts(handoff) });
      labels.set(id, line.label);
      tones.set(id, line.tone);
    }
}

/**
 * The rail's inputs with the brief the work started from (#721 E11), first, on every stage of its chain: the stages
 * after the first link to the stage before, not to the brief. Kept as it is when the brief is already listed.
 */
async function withBriefInput(
  deps: WebDeps,
  planSet: PlanSetPayload,
  brief: { id: string; title: string },
  viewer: Viewer,
): Promise<PlanSetPayload> {
  const inputs = planSet.inputs ?? [];
  if (inputs.some((d) => d.id === brief.id) || planSet.documents.some((d) => d.id === brief.id)) return planSet;
  const row = await deps.db.document.findUnique({
    where: { id: brief.id },
    select: { setId: true, reviewState: true, planSetId: true },
  });
  if (!row) return planSet;
  const marks = await listedStateMarks(deps.db, [{ id: brief.id, setId: row.setId, state: row.reviewState }]);
  await endedBriefLabels(deps, [{ id: brief.id, ...row }], viewer, marks.labels, marks.tones);
  return {
    ...planSet,
    inputs: [
      {
        id: brief.id,
        title: brief.title,
        kind: "document",
        reviewState: row.reviewState,
        pagePath: `/d/${brief.id}`,
        ...(marks.changesWaiting.has(brief.id) ? { changesWaiting: true as const } : {}),
        ...(marks.carried.has(brief.id) ? { carried: true as const } : {}),
        ...(marks.labels.has(brief.id) ? { stateLabel: marks.labels.get(brief.id)! } : {}),
        ...(marks.tones.has(brief.id) ? { stateTone: marks.tones.get(brief.id)! } : {}),
      },
      ...inputs,
    ],
  };
}

/**
 * A plan document's bar and links. The bar lists the set's documents this viewer can read (a share-link
 * guest sees only theirs), and counts only those. Links resolve against every document still in the
 * set, but a link to one the viewer cannot read is left out of both lists: no id of it reaches the page,
 * and it shows as plain text without a warning.
 */
async function planPayload(
  deps: WebDeps,
  planSetId: string,
  documentId: string,
  viewer: Viewer,
  markdown: string | null,
): Promise<{ planSet: PlanSetPayload; planLinks?: PlanLinksPayload } | null> {
  const set = await readablePlanSet(deps.db, planSetId, viewer);
  if (!set) return null;
  const guest = viewer.kind === "guest";
  const planSet: PlanSetPayload = {
    setId: planSetId,
    number: set.number,
    // Report mode (plans/report.ts): the bar says "Report N" and counts finished documents.
    ...((await planSetIsReport(deps.db, planSetId)) ? { report: true } : {}),
    ...setBar(set.documents, documentId, viewer),
    ...(await barInputs(deps, set.documents, viewer)),
  };
  planSet.documents = await markChangesWaiting(deps, planSet.documents, null);
  if (markdown === null) return { planSet };
  // A guest always sees a partial set; warned versus plain links would tell them which files are in it.
  if (guest) return { planSet, planLinks: { links: [], unresolved: [] } };
  const inSet = await deps.db.document.findMany({
    where: { planSetId, removedFromPlan: false, planPath: { not: null } },
    select: { id: true, kind: true, planPath: true },
  });
  const self = inSet.find((d) => d.id === documentId);
  const { links, unresolved } = resolvePlanLinks(
    markdown,
    self?.planPath ?? "plan.md",
    inSet.map((d) => ({ id: d.id, path: d.planPath ?? "", kind: d.kind === "design" ? "design" : "document" })),
  );
  const readable = new Set(set.documents.map((d) => d.id));
  return { planSet, planLinks: { links: links.filter((l) => readable.has(l.documentId)), unresolved } };
}

/**
 * The rail header's name for a native set: work started from a brief the viewer reads is named after it, with the
 * set's stage ("gift messages · Critique", #721 proposal 1), never the set's slug; else the set's name.
 */
async function railSetName(
  db: WebDeps["db"],
  setId: string,
  name: string | null,
  viewer: Viewer,
): Promise<string | null> {
  const feature = await briefFeatureNameOf(db, setId, viewer);
  // Without a brief, the set's name, a slug read as words (#721 D1).
  if (!feature) return name === null ? null : readableSetName(name);
  const stage = (await db.documentSet.findUnique({ where: { id: setId }, select: { stage: true } }))?.stage ?? null;
  return stage ? `${feature} · ${stage}` : feature;
}

/**
 * A native option set's bar (doc_create `set` + `option`): the plan bar's payload with `kind: "options"`,
 * its members' option labels as their paths, and no links (an option set has no plan.md to resolve).
 */
async function optionSetPayload(
  deps: WebDeps,
  setId: string,
  documentId: string,
  viewer: Viewer,
): Promise<{ planSet: PlanSetPayload } | null> {
  const set = await readableOptionSet(deps.db, setId, viewer);
  if (!set) return null;
  const bar = setBar(set.documents, documentId, viewer);
  // A draft whose set has moved on reads "Draft · part of …" (draft-part-of.ts): the document named is one of the
  // bar's (readable) members, else the set. None for a guest, whose view of the set is partial.
  if (viewer.kind !== "guest") {
    const partOf = await draftPartOf(
      deps.db,
      bar.documents.map((d) => d.id),
    );
    const readable = new Set(bar.documents.map((d) => d.id));
    bar.documents = bar.documents.map((d) => {
      const p = partOf.get(d.id);
      return p ? { ...d, partOf: partOfTitle(p, (id) => readable.has(id)) } : d;
    });
  }
  // After partOf: the one state line's label reads it (#721 proposal 2).
  bar.documents = await markChangesWaiting(deps, bar.documents, setId);
  // A person's hold on the set's work, for its count line (Impeccable b3).
  const hold = (await deps.db.documentSet.findUnique({ where: { id: setId }, select: { workState: true } }))?.workState;
  return {
    planSet: {
      kind: "options",
      setId,
      ...(hold === "parked" || hold === "stopped" || hold === "completed" ? { workState: hold } : {}),
      name: await railSetName(deps.db, setId, set.name, viewer),
      number: 0,
      ...bar,
      ...(await barInputs(deps, set.documents, viewer)),
    },
  };
}

/**
 * The rail of the set an input was opened from (`?set=<id>`, a plan set's or a native set's id), for a document in
 * no set of its own: shown only when the viewer is no guest, can read the set's documents, and those really link
 * this document (it is one of the inputs they read). Marked as this page's, read-only (asInput). Anything else
 * gives no rail, as if the parameter were not there.
 */
async function inputContext(
  deps: WebDeps,
  setId: string,
  documentId: string,
  viewer: Viewer,
): Promise<{ planSet: PlanSetPayload } | null> {
  if (viewer.kind === "guest") return null;
  const plan = await deps.db.planSet.findUnique({ where: { id: setId }, select: { id: true } });
  // A native set by its own id; a plan's shared set is reached by its plan set's id only.
  const native = plan
    ? null
    : await deps.db.documentSet.findUnique({ where: { id: setId }, select: { planSet: { select: { id: true } } } });
  const bar = plan
    ? await planPayload(deps, plan.id, documentId, viewer, null)
    : native && native.planSet === null
      ? await optionSetPayload(deps, setId, documentId, viewer)
      : null;
  const inputs = bar?.planSet.inputs;
  if (!bar || !inputs?.some((d) => d.id === documentId)) return null;
  return {
    planSet: {
      ...bar.planSet,
      asInput: true,
      inputs: inputs.map((d) => (d.id === documentId ? { ...d, current: true } : d)),
    },
  };
}

/**
 * The bar's inputs (set-inputs.ts): what the set's open documents this viewer reads link to, kept to those the
 * viewer reads too. None for a guest, whose view of the set is partial.
 */
async function barInputs(
  deps: WebDeps,
  members: PlanSetDocumentView[],
  viewer: Viewer,
): Promise<Pick<PlanSetPayload, "inputs">> {
  if (viewer.kind === "guest") return {};
  const open = members.filter((d) => !d.removed).map((d) => d.id);
  const inputs = await readableSetInputs(deps.db, open, viewer);
  if (!inputs.length) return {};
  // The list words every rail uses (#721 WS, FR1): each input with its own set.
  const rows = await deps.db.document.findMany({
    where: { id: { in: inputs.map((d) => d.id) } },
    select: { id: true, setId: true, reviewState: true, planSetId: true },
  });
  const marks = await listedStateMarks(
    deps.db,
    rows.map((d) => ({ id: d.id, setId: d.setId, state: d.reviewState })),
  );
  await endedBriefLabels(deps, rows, viewer, marks.labels, marks.tones);
  return {
    inputs: inputs.map((d) => ({
      ...d,
      pagePath: `/d/${d.id}`,
      ...(marks.changesWaiting.has(d.id) ? { changesWaiting: true as const } : {}),
      ...(marks.carried.has(d.id) ? { carried: true as const } : {}),
      ...(marks.labels.has(d.id) ? { stateLabel: marks.labels.get(d.id)! } : {}),
      ...(marks.tones.has(d.id) ? { stateTone: marks.tones.get(d.id)! } : {}),
    })),
  };
}

/**
 * The bar's sent-back documents that nobody works on yet read "Waiting · changes requested" (#721 WS), and replaced
 * ones the loop carried on "Carried forward" (#721 CI): review-round.ts listedStateMarks. `setId` is the set
 * whose working agent counts (null for a plan's bar).
 */
async function markChangesWaiting(
  deps: WebDeps,
  documents: PlanSetPayload["documents"],
  setId: string | null,
): Promise<PlanSetPayload["documents"]> {
  const marks = await listedStateMarks(
    deps.db,
    documents.map((d) => ({
      id: d.id,
      setId,
      state: d.removed ? "removed" : d.reviewState,
      partOf: d.partOf ?? null,
    })),
  );
  return documents.map((d) => ({
    ...d,
    ...(marks.changesWaiting.has(d.id) ? { changesWaiting: true as const } : {}),
    ...(marks.carried.has(d.id) ? { carried: true as const } : {}),
    ...(marks.labels.has(d.id) ? { stateLabel: marks.labels.get(d.id)! } : {}),
    ...(marks.tones.has(d.id) ? { stateTone: marks.tones.get(d.id)! } : {}),
  }));
}

/** The bar's documents and count, shared by plans and option sets: removed last; a guest's bar is partial. */
function setBar(
  members: PlanSetDocumentView[],
  documentId: string,
  viewer: Viewer,
): Omit<PlanSetPayload, "number" | "kind" | "name"> {
  const guest = viewer.kind === "guest";
  const counted = members.filter((d) => !d.removed);
  const documents = [...members]
    .sort((a, b) => Number(a.removed) - Number(b.removed))
    .map((d) => ({
      id: d.id,
      title: d.title,
      kind: d.kind,
      reviewState: d.reviewState,
      path: d.path,
      removed: d.removed,
      current: d.id === documentId,
      versionNumber: d.versionNumber,
      ...(d.option ? { option: d.option } : {}),
      pagePath: guest ? "" : `/d/${d.id}`,
    }));
  return {
    approved: counted.filter((d) => d.reviewState === "approved").length,
    counted: counted.length,
    documents,
    ...(guest ? { partial: true } : {}),
  };
}

/** The `review` payload of the page API. */
export type WebReview = ReturnType<typeof reviewJson>;

/** The review as the page shows it: names and notes as text; refs (principal ids, guest:<id>) for the owner only. */
export function reviewJson(view: ReviewView) {
  const owner = view.can.submit || view.can.archive || view.can.unarchive;
  return {
    state: view.state,
    currentVersion: view.currentVersion,
    progress: view.progress,
    reviewers: view.reviewers.map((r) => ({
      id: r.id,
      kind: r.kind,
      ...(owner ? { ref: r.ref } : {}),
      name: r.name,
      verdict: r.verdict,
      versionNumber: r.versionNumber,
      note: r.note,
      current: r.current,
      me: r.me,
      // The comments counted under the reviewer's verdict (ids only: the Comments panel holds their text).
      commentIds: r.commentIds,
      // Their exact count: commentIds holds only the newest REVIEWER_COMMENT_IDS of them.
      commentCount: r.commentCount,
      // A note saved after the document written from this one was started (#721 change 2): "added after …".
      ...(r.noteLate ? { noteLate: r.noteLate } : {}),
      // A verdict changed after it was started (#721 recovery 2): "changed after …".
      ...(r.verdictLate ? { verdictLate: r.verdictLate } : {}),
      // Stopped or done work (#721 R8-3): no verdict is coming, so the chip says "No verdict", not "yet".
      ...(view.workState ? { ended: true } : {}),
    })),
    // The document written from this one (late-note wording): title, owner and agent names, readers of it only.
    writtenFrom: view.writtenFrom,
    // Review order (#721 E3) and a document written from this one on hold (#721 E6): titles the viewer reads, names.
    doAfter: view.doAfter,
    dependentHold: view.dependentHold,
    // The viewer's own verdict change (#721 R6-5): its verdict, in time or late, and for whom a late one holds (a name).
    myChange: view.myChange ?? null,
    // The next stage written from another version (#721 R6-3): titles the viewer reads, names and versions.
    stageFrom: view.stageFrom ?? null,
    // The one state line (#721 proposal 2): the label every surface shows and the review panel's sentence.
    stateLine: view.stateLine,
    // Reject on an approved loop document: until when it is offered (#721 R8-3). Absent otherwise.
    ...(view.rejectWindow ? { rejectWindow: view.rejectWindow } : {}),
    // Its work was stopped or marked done (#721 critic check G5): the page locks its editor and says how to resume.
    ...(view.workState ? { workEnded: view.workState } : {}),
    ...(view.workRebuilt ? { workRebuilt: true } : {}),
    ...(view.rebuiltInto
      ? { rebuiltInto: { ...view.rebuiltInto, pagePath: `/d/${view.rebuiltInto.documentId}` } }
      : {}),
    // A stage built again, on its new copy (critic round 13): the stopped copy it replaced and the brief version.
    ...(view.rebuiltFrom
      ? { rebuiltFrom: { ...view.rebuiltFrom, pagePath: `/d/${view.rebuiltFrom.documentId}` } }
      : {}),
    // Why a finished brief can no longer be taken back (#721 X3): the owner's, agent names only.
    ...(view.takeBackTooLate ? { takeBackTooLate: view.takeBackTooLate } : {}),
    // Adding to a finished brief once too late to take back, and what finishing its edit does (#721 R6-8): the owner's.
    ...(view.addToBrief ? { addToBrief: view.addToBrief } : {}),
    ...(view.handAgainAfterEdit ? { handAgainAfterEdit: view.handAgainAfterEdit } : {}),
    finalApprover: view.finalApprover
      ? {
          name: view.finalApprover.name,
          me: view.finalApprover.me,
          ...(owner ? { ref: view.finalApprover.principalId } : {}),
        }
      : null,
    forced: view.forced,
    events: view.events.map((e) => ({
      id: e.id,
      kind: e.kind,
      actorName: e.actorName,
      fromState: e.fromState,
      toState: e.toState,
      versionNumber: e.versionNumber,
      note: e.note,
      declinedBy: e.declinedBy,
      evidence: e.evidence,
      ...(e.carried ? { carried: e.carried } : {}),
      ...(e.text ? { text: e.text } : {}),
      ...(e.then ? { then: e.then } : {}),
      createdAt: e.createdAt.toISOString(),
    })),
    declinedBy: view.declinedBy,
    replacedBy: view.replacedBy,
    acceptedByAgent: view.acceptedByAgent,
    // A draft whose set has moved on (draft-part-of.ts): what it is part of, as text.
    partOf: view.partOf,
    // While a sibling's review round is open the page offers no Finish and hand (review-ui.ts finishLeadsCard).
    partOfRound: view.partOfRound,
    changesWaiting: view.changesWaiting,
    label: view.label,
    labelOptions: view.labelOptions,
    flags: view.flags,
    // On hold (#721 hold and rerun): the state line's facts (titles of inputs this viewer reads, names), versions,
    // ids and what the viewer may do.
    hold: view.hold ?? null,
    set: view.set,
    routing: view.routing
      ? {
          router: view.routing.router,
          // Every field the page reads (review-ui.ts): whether a finish reaches the router, which job carried a
          // group's finish, the server's clock, who each verdict waited for, and the last verdict's settle window.
          finishRoutes: view.routing.finishRoutes,
          finishOffered: view.routing.finishOffered,
          // A brief's finish while its project runs (#721 R8-4, critic check G4): stage labels and event ids only.
          ...(view.routing.finishProject ? { finishProject: view.routing.finishProject } : {}),
          ...(view.routing.finishStages ? { finishStages: view.routing.finishStages } : {}),
          ...(view.routing.keptFinishes ? { keptFinishes: view.routing.keptFinishes } : {}),
          ...(view.routing.redoneFinishes ? { redoneFinishes: view.routing.redoneFinishes } : {}),
          // What usually follows in its router's loop (redacted against the router's secret values; null without).
          usuallyNext: view.routing.usuallyNext,
          // The loop's last stage (#721 R15 1.2): no unlock, no "until the next stage starts".
          ...(view.routing.lastStage ? { lastStage: true as const } : {}),
          finishJobEventId: view.routing.finishJobEventId,
          now: view.routing.now.toISOString(),
          lastVerdict: view.routing.lastVerdict,
          // The one newest decision (#721 R16 review-2 I1'): the Approved card reads it, as the state line and MCP do.
          newestDecision: view.routing.newestDecision,
          // A finished brief's hand-off (#721 proposal 1): names, ids and a stage label only.
          handoff: view.routing.handoff
            ? {
                router: view.routing.handoff.router,
                routerRunId: view.routing.handoff.routerRunId,
                started: view.routing.handoff.started,
                nothing: view.routing.handoff.nothing,
                // The agent its router started, before it wrote a stage: the too-late line names it.
                agent: view.routing.handoff.agent ? { name: view.routing.handoff.agent.name } : null,
                // How the project it started ended (#721 R16 D-R16-7): the status row says the end, not a next stage.
                ...(view.routing.handoff.projectEndKind ? { projectEndKind: view.routing.handoff.projectEndKind } : {}),
              }
            : null,
          jobs: view.routing.jobs.map((j) => ({
            at: j.at.toISOString(),
            eventId: j.eventId,
            outcome: j.outcome,
            routerName: j.routerName,
            started: j.started.map((c) => ({ agentName: c.agentName, task: c.task })),
            waitingFor: j.waitingFor,
            decision: j.decision,
            // A redo's ask on a brief (critic round 13): a stage label and a version only.
            ...(j.briefChanged ? { briefChanged: j.briefChanged } : {}),
          })),
        }
      : null,
    can: view.can,
  };
}

const VERDICTS = new Set(["approve", "request_changes"]);

/** POST /d/api/<id>/review: one review action, answered with the updated review. */
export async function postReview(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  let view: ReviewView;
  // "Stop the work…" on a brief answers with its counts too (finish.ts stopHandoff).
  let stopped: { runsStopped: number; runsNotStopped: number } | null = null;
  switch (body.action) {
    case "submit": {
      const reviewers = body.reviewers;
      if (!Array.isArray(reviewers) || !reviewers.every((r) => typeof r === "string")) return invalid();
      const fa = body.finalApproverId;
      if (fa !== undefined && fa !== null && typeof fa !== "string") return invalid();
      if (body.note !== undefined && typeof body.note !== "string") return invalid();
      view = await submitForReview(deps.db, deps.cipher, {
        documentId,
        viewer,
        reviewers: reviewers,
        ...(body.note !== undefined ? { note: body.note } : {}),
        ...(fa !== undefined ? { finalApproverId: fa } : {}),
      });
      break;
    }
    case "verdict": {
      const n = body.versionNumber;
      if (typeof body.verdict !== "string" || !VERDICTS.has(body.verdict)) return invalid();
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1) return invalid();
      if (body.note !== undefined && typeof body.note !== "string") return invalid();
      view = await reviewDocument(deps.db, deps.cipher, {
        documentId,
        viewer,
        verdict: body.verdict as "approve" | "request_changes",
        versionNumber: n,
        ...(typeof body.note === "string" ? { note: body.note } : {}),
      });
      break;
    }
    case "force": {
      const note = str(body, "note");
      if (note.trim() === "") return invalid();
      view = (await forceApprove(deps.db, deps.cipher, { documentId, viewer, note })).view;
      break;
    }
    case "reject": {
      const note = str(body, "note");
      if (note.trim() === "") return invalid();
      view = await rejectDocument(deps.db, deps.cipher, { documentId, viewer, note });
      break;
    }
    case "choose": {
      // Approve this option and reject the listed documents of its plan, in one transaction (chooseOption).
      const n = body.versionNumber;
      const reject = body.reject;
      if (typeof n !== "number" || !Number.isInteger(n) || n < 1) return invalid();
      if (!Array.isArray(reject) || reject.length > MAX_CHOOSE_REJECTS) return invalid();
      if (!reject.every((r): r is string => typeof r === "string" && r !== "")) return invalid();
      if (body.note !== undefined && typeof body.note !== "string") return invalid();
      view = (
        await chooseOption(deps.db, deps.cipher, {
          documentId,
          viewer,
          versionNumber: n,
          reject,
          ...(typeof body.note === "string" ? { note: body.note } : {}),
        })
      ).view;
      break;
    }
    case "reopen":
      view = await reopenDocument(deps.db, deps.cipher, { documentId, viewer });
      break;
    case "finish": {
      if (body.note !== undefined && typeof body.note !== "string") return invalid();
      // A brief whose project still runs: its owner's answer (start-over.ts), else refused with project_running.
      if (body.then !== undefined && !FINISH_THEN.includes(body.then as FinishThen)) return invalid();
      // Redo names the stage to build again (a set id from routing.finishStages); nothing else takes one.
      if ((body.then === "redo") !== (typeof body.redoFrom === "string")) return invalid();
      const r = await finishBrief(
        deps.db,
        deps.cipher,
        {
          documentId,
          viewer,
          ...(typeof body.note === "string" && body.note.trim() ? { note: body.note } : {}),
          ...(body.then !== undefined ? { then: body.then as FinishThen } : {}),
          ...(typeof body.redoFrom === "string" ? { redoFrom: body.redoFrom } : {}),
        },
        { runStopper: deps.runStopper },
      );
      view = r.view;
      if (body.then === "start_over" || body.then === "redo")
        stopped = { runsStopped: r.runsStopped, runsNotStopped: r.runsNotStopped };
      break;
    }
    case "hand_again":
      view = await handToRouterAgain(deps.db, deps.cipher, { documentId, viewer });
      break;
    case "take_back":
      view = await takeBackFinish(deps.db, deps.cipher, { documentId, viewer, executor: deps.runStopper });
      break;
    case "stop_handoff": {
      const r = await stopHandoff(deps.db, deps.cipher, { documentId, viewer, executor: deps.runStopper });
      view = r.view;
      stopped = { runsStopped: r.runsStopped, runsNotStopped: r.runsNotStopped };
      break;
    }
    case "replace": {
      // This document is the one replaced; `byDocumentId` is the newer document that replaces it.
      const by = body.byDocumentId;
      if (typeof by !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(by)) return invalid();
      await replaceDocuments(deps.db, deps.cipher, { byDocumentId: by, replacedIds: [documentId], viewer });
      view = await getReviewView(deps.db, documentId, viewer, deps.cipher);
      break;
    }
    case "clear_input": {
      await clearInputChange(deps.db, { documentId, viewer });
      view = await getReviewView(deps.db, documentId, viewer, deps.cipher);
      break;
    }
    case "label": {
      if (body.label !== null && (typeof body.label !== "string" || body.label.length > MAX_LABEL_CHARS)) {
        return invalid();
      }
      await setDocumentLabel(deps.db, deps.cipher, { documentId, label: body.label, viewer });
      view = await getReviewView(deps.db, documentId, viewer, deps.cipher);
      break;
    }
    case "gate":
    case "gate_tier": {
      const set = await deps.db.document.findUnique({ where: { id: documentId }, select: { setId: true } });
      // Reads first: no access at all is not found, and a document outside a set has no gate.
      await getReviewView(deps.db, documentId, viewer, deps.cipher);
      if (!set?.setId) return invalid();
      if (body.action === "gate") {
        if (typeof body.gate !== "boolean") return invalid();
        await setGate(deps.db, { setId: set.setId, gate: body.gate, viewer });
      } else {
        const tier = body.tier;
        if (tier !== null && (typeof tier !== "number" || !Number.isInteger(tier))) return invalid();
        await setGateTier(deps.db, { setId: set.setId, tier, viewer });
      }
      view = await getReviewView(deps.db, documentId, viewer, deps.cipher);
      break;
    }
    case "archive":
      if (typeof body.archived !== "boolean") return invalid();
      view = await setArchived(deps.db, { documentId, viewer, archived: body.archived, cipher: deps.cipher });
      break;
    default:
      return invalid();
  }
  sendWebJson(res, 200, { review: reviewJson(view), ...(stopped ?? {}) });
}

/** GET /d/api/<id>/review-candidates: whom the owner may name (owner only). */
export async function getReviewCandidates(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
): Promise<void> {
  sendWebJson(res, 200, await reviewCandidates(deps.db, documentId, viewer));
}

/**
 * POST /d/api/<id>/share-links: a member with write access (the owner included) makes a comment link, from
 * the Share button or the reviewer picker, for a reader with no account. Answers the link's path (the page adds its own origin) once; it is never shown again
 * and never logged. Comment permission and the default expiry; the MCP tool create_share_link has the options.
 */
export async function postShareLink(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
): Promise<void> {
  const link = await createShareLink(deps.db, { documentId, viewer, permission: "comment" });
  sendWebJson(res, 200, { id: link.id, path: link.url, expiresAt: link.expiresAt.toISOString() });
}

/** A version's stored warnings (always an array). */
function storedWarnings(value: unknown): VersionWarning[] {
  return Array.isArray(value) ? (value as VersionWarning[]) : [];
}

/** A design save names at most this many files (a design has at most 50 boards plus manifest and brand). */
const MAX_SAVE_FILES = 60;
const MAX_PATH_LENGTH = 200;

/** `files` of a design save: path → new text, or null to delete. Anything else is invalid_request. */
function changedFiles(value: unknown): Map<string, string | null> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_SAVE_FILES) invalid();
  const out = new Map<string, string | null>();
  for (const [path, text] of entries) {
    if (path.length === 0 || path.length > MAX_PATH_LENGTH) invalid();
    if (text !== null && typeof text !== "string") invalid();
    out.set(path, text as string | null);
  }
  return out;
}

/**
 * Saves the editor's content. A document sends its whole Markdown; a design sends only changed files
 * (`null` deletes one, omitted ones stay as in `baseNumber`), merged here over `baseNumber`'s files.
 * Either way `baseNumber` must still be the latest (document_version_conflict otherwise).
 */
export async function putContent(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  const baseNumber = body.baseNumber;
  if (typeof baseNumber !== "number" || !Number.isInteger(baseNumber) || baseNumber < 1) invalid();
  const expectedNumber = baseNumber as number;
  await requireDocumentAccess(deps.db, documentId, viewer, "write");
  if (viewer.kind !== "principal") throw new Error("document_access_denied");
  const doc = await deps.db.document.findUnique({ where: { id: documentId }, select: { kind: true } });
  if (!doc) throw new Error("document_not_found");
  let content: { markdown: string } | { files: Record<string, string> };
  if (doc.kind === "design") {
    if (body.markdown !== undefined) throw new Error("document_format_mismatch");
    const changed = changedFiles(body.files);
    const current = await getDocument(deps.db, documentId);
    if (current.version.number !== expectedNumber) throw new Error("document_version_conflict");
    if (current.content.format !== "boards-v1") throw new Error("document_format_mismatch");
    // A Map, then Object.fromEntries: own data properties only, so no path can reach a prototype.
    const merged = new Map(Object.entries(current.content.files));
    for (const [path, text] of changed) {
      if (text === null) merged.delete(path);
      else merged.set(path, text);
    }
    content = { files: Object.fromEntries(merged) };
  } else {
    if (body.files !== undefined) throw new Error("document_format_mismatch");
    content = { markdown: str(body, "markdown") };
  }
  const v = await publishVersion(deps.db, deps.cipher, {
    documentId,
    ...content,
    via: "editor",
    createdById: viewer.principalId,
    expectedNumber,
  });
  // The review state after it (#721 R16 4.2): a save can move it (a finished brief edited is a draft again), and the
  // page re-reads its review when it no longer matches what it shows. A state name only.
  const after = await deps.db.document.findUnique({ where: { id: documentId }, select: { reviewState: true } });
  sendWebJson(res, 200, {
    version: { number: v.number },
    reanchored: v.reanchored,
    warnings: v.warnings,
    ...(after ? { reviewState: after.reviewState } : {}),
  });
}

const MAX_FIDELITY_SAMPLES = 6;
const MAX_SAMPLE_LENGTH = 160;
const MAX_MISMATCHES = 10_000;
const MAX_FIDELITY_BOARDS = 50;

/** The fidelity report's boards, checked field by field; anything else is invalid_request. */
function fidelityBoards(value: unknown): FidelityBoard[] {
  if (!Array.isArray(value) || value.length > MAX_FIDELITY_BOARDS) invalid();
  const seen = new Set<string>();
  return (value as unknown[]).map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) invalid();
    const { board, mismatches, samples } = item as Record<string, unknown>;
    if (typeof board !== "string" || !BOARD_ID.test(board) || seen.has(board)) invalid();
    seen.add(board as string);
    if (typeof mismatches !== "number" || !Number.isInteger(mismatches) || mismatches < 0) invalid();
    if ((mismatches as number) > MAX_MISMATCHES) invalid();
    if (!Array.isArray(samples) || samples.length > MAX_FIDELITY_SAMPLES) invalid();
    for (const s of samples as unknown[]) if (typeof s !== "string" || s.length > MAX_SAMPLE_LENGTH) invalid();
    return { board: board as string, mismatches: mismatches as number, samples: [...(samples as string[])] };
  });
}

/** The page's fidelity check for one design version: stored once (fidelity.ts); 204. Needs write. */
export async function postFidelity(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  const number = body.versionNumber;
  if (typeof number !== "number" || !Number.isInteger(number) || number < 1) invalid();
  const boards = fidelityBoards(body.boards);
  await requireDocumentAccess(deps.db, documentId, viewer, "write");
  await recordFidelity(deps.db, deps.cipher, { documentId, number: number as number, boards });
  res.writeHead(204, { "cache-control": "no-store", "referrer-policy": "no-referrer" }).end();
}

/**
 * A design version's boards as sandboxed-frame HTML (frames.ts): `mode` play (board links go to the
 * parent page's fragment) or overview (no links); `version` defaults to the current one. Read access.
 */
export async function getFrames(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  params: URLSearchParams,
): Promise<void> {
  const mode = params.get("mode");
  if (mode !== "play" && mode !== "overview") invalid();
  const number = intParam(params, "version", Number.MAX_SAFE_INTEGER);
  await requireDocumentAccess(deps.db, documentId, viewer, "read");
  const doc = await deps.db.document.findUnique({ where: { id: documentId }, select: { kind: true } });
  if (!doc) throw new Error("document_not_found");
  if (doc.kind !== "design") throw new Error("document_format_mismatch");
  let content;
  let versionId: string;
  if (number === undefined) {
    const current = await getDocument(deps.db, documentId);
    content = current.content;
    versionId = current.version.id;
  } else {
    const v = await deps.db.documentVersion.findUnique({
      where: { documentId_number: { documentId, number } },
      select: { id: true, format: true, markdown: true },
    });
    if (!v) throw new Error("document_version_not_found");
    content = await loadContent(deps.db, v);
    versionId = v.id;
  }
  if (content.format !== "boards-v1") throw new Error("document_format_mismatch");
  const files = content.files;
  const manifest = parseManifest(files[MANIFEST_PATH] ?? "");
  const boards = versionFrames(versionId, mode as "play" | "overview", manifest.boards, files);
  sendWebJson(res, 200, { boards });
}

export async function postThread(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  const text = str(body, "body");
  if (body.sendToAgent !== undefined && typeof body.sendToAgent !== "boolean") invalid();
  const send = body.sendToAgent === true;
  // Sending needs write, exactly as POST /send does. Checked before anything is stored: a request that
  // cannot be carried out in full is refused in full (no thread is created).
  if (send) {
    await requireDocumentAccess(deps.db, documentId, viewer, "write");
    if (!deps.sendThreads) throw new Error("document_send_not_available");
  }
  await countGuestComment(deps, viewer);
  const t = await createThread(deps.db, deps.cipher, { documentId, viewer, anchor: body.anchor, body: text });
  let sent: unknown;
  if (send && deps.sendThreads) {
    sent = await deps.sendThreads({ documentId, threadIds: [t.threadId], viewer });
  }
  sendWebJson(res, 201, {
    threadId: t.threadId,
    number: t.number,
    mentionsWithoutAccess: t.mentionsWithoutAccess,
    ...(sent !== undefined ? { sent } : {}),
  });
}

export async function postReply(
  res: ServerResponse,
  deps: WebDeps,
  threadId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  const text = str(body, "body");
  await countGuestComment(deps, viewer);
  const r = await reply(deps.db, deps.cipher, { threadId, viewer, body: text });
  sendWebJson(res, 201, { commentId: r.commentId, mentionsWithoutAccess: r.mentionsWithoutAccess });
}

export async function postStatus(
  res: ServerResponse,
  deps: WebDeps,
  threadId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  const status = body.status;
  if (status !== "open" && status !== "resolved") invalid();
  await setThreadStatus(deps.db, { threadId, viewer, status: status as "open" | "resolved" });
  sendWebJson(res, 200, { ok: true });
}

export async function patchComment(
  res: ServerResponse,
  deps: WebDeps,
  commentId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  await editComment(deps.db, deps.cipher, { commentId, viewer, body: str(body, "body") });
  sendWebJson(res, 200, { ok: true });
}

export async function removeComment(
  res: ServerResponse,
  deps: WebDeps,
  commentId: string,
  viewer: Viewer,
): Promise<void> {
  await deleteComment(deps.db, { commentId, viewer });
  sendWebJson(res, 200, { ok: true });
}

export async function getMentions(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
): Promise<void> {
  // mentionCandidates has no access check of its own: only commenters may list members.
  await requireDocumentAccess(deps.db, documentId, viewer, "comment");
  // A share-link guest never sees the member directory, and gets no list at all (R19). Members may
  // mention members and the guests who commented on this document (R22).
  if (viewer.kind === "guest") return sendWebJson(res, 200, { candidates: [] });
  const [members, guests] = await Promise.all([
    mentionCandidates(deps.db, documentId),
    guestMentionCandidates(deps.db, documentId),
  ]);
  sendWebJson(res, 200, {
    candidates: [
      ...members.map((c) => ({ principalId: c.principalId, name: c.name })),
      ...guests.map((g) => ({ guestId: g.guestId, name: g.name })),
    ],
  });
}

export async function postSend(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  body: Record<string, unknown>,
): Promise<void> {
  const ids = idList(body.threadIds ?? []);
  // Open threads on the document's inputs, brought in and sent in the same run (input-threads.ts).
  const inputIds = idList(body.inputThreadIds ?? []);
  // Rewrite a document on hold (#721 hold and rerun): its own thread goes with it, so none is needed.
  if (body.rewrite !== undefined && body.rewrite !== true) invalid();
  const rewrite = body.rewrite === true;
  // The sender's note (#721 E1): optional text, redacted in the run's task like the threads (agent-loop.ts).
  if (
    body.instruction !== undefined &&
    (typeof body.instruction !== "string" || body.instruction.length > MAX_SEND_INSTRUCTION_CHARS)
  )
    invalid();
  const instruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
  if (ids.length + inputIds.length > MAX_THREADS_PER_SEND) invalid();
  await requireDocumentAccess(deps.db, documentId, viewer, "write");
  if (!deps.sendThreads) throw new Error("document_send_not_available");
  const result = await deps.sendThreads({
    documentId,
    threadIds: ids,
    ...(inputIds.length ? { inputThreadIds: inputIds } : {}),
    ...(rewrite ? { rewrite: true } : {}),
    ...(instruction ? { instruction } : {}),
    viewer,
  });
  sendWebJson(res, 200, result ?? { ok: true });
}

/** A JSON array of ids (strings), at most MAX_THREADS_PER_SEND; anything else is invalid_request. */
function idList(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_THREADS_PER_SEND || !value.every((id) => typeof id === "string")) {
    return invalid();
  }
  return value;
}

/** A positive integer query parameter, or undefined when absent; anything else is invalid_request. */
function intParam(params: URLSearchParams, key: string, max: number): number | undefined {
  const raw = params.get(key);
  if (raw === null) return undefined;
  if (!/^[1-9][0-9]{0,8}$/.test(raw)) invalid();
  return Math.min(Number(raw), max);
}

/** The version history, newest first. Items carry no content (no Markdown). */
export async function listVersionsJson(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  params: URLSearchParams,
): Promise<void> {
  const before = intParam(params, "before", Number.MAX_SAFE_INTEGER);
  const limit = intParam(params, "limit", MAX_VERSIONS_PAGE);
  const list = await listVersions(deps.db, {
    documentId,
    viewer,
    ...(before !== undefined ? { before } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
  sendWebJson(res, 200, list);
}

/** One version's Markdown, or a design version's files (redacted when it was published). */
export async function getVersionJson(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  number: number,
): Promise<void> {
  const v = await getVersion(deps.db, { documentId, viewer, number });
  const content = v.content.format === "markdown" ? { markdown: v.content.markdown } : { files: v.content.files };
  sendWebJson(res, 200, { version: { number: v.number, format: v.format, ...content, createdAt: v.createdAt } });
}

/** Publishes version <n>'s Markdown as a new version; baseNumber must still be the latest. */
export async function restoreVersionJson(
  res: ServerResponse,
  deps: WebDeps,
  documentId: string,
  viewer: Viewer,
  number: number,
  body: Record<string, unknown>,
): Promise<void> {
  const baseNumber = body.baseNumber;
  if (typeof baseNumber !== "number" || !Number.isInteger(baseNumber) || baseNumber < 1) invalid();
  const out = await restoreVersion(deps.db, deps.cipher, {
    documentId,
    viewer,
    number,
    baseNumber: baseNumber as number,
    via: "editor",
  });
  sendWebJson(res, 200, { version: { number: out.number }, reanchored: out.reanchored });
}
