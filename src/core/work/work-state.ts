/**
 * Work-level Parked and Stopped (#721, design §6). A person parks or stops a set, or an issue (and with it every set
 * linked to it), with a reason; only a person reopens it. New work is refused wherever it enters (`work_parked`):
 * routed router starts (review-routing/start.ts), `doc_*` writes into the set (document-tools.ts) and, later, Resume
 * stage. Park pauses: the work stays in the active lists. Stop ends it: the runs still going for it are stopped too
 * (stop-runs.ts, through the core stop stop_run uses), and it leaves Waiting for me and Active for Done (rows.ts). The
 * reason is stored redacted against the set's agent's secret values; it is never written on a stopped run.
 *
 * Each affected set records one event (`parked`, `stopped` or `work_reopened`) on every live document, in one
 * transaction, and the review hooks run once per set with that set's event ids, so the router hears once.
 * Errors are codes. Nothing here logs.
 */
import { WRAP_UP_STOP_REASON } from "./state.js";
import type { Prisma, PrismaClient } from "#prisma";
import { requireWorkWrite, type WorkTarget } from "./issue-links.js";
import { agentsOfSets, issueAgentIds } from "./park-reason.js";
import { loadWork, workViewerOf, type WorkWho } from "./loader.js";
import { walkChains } from "./chains.js";
import { rootRunsOfSets } from "./earlier-sets.js";
import { briefsOfRootRuns } from "../documents/brief-handoff.js";
import { documentAccess, requireDocumentAccess, type Viewer } from "../documents/access.js";
import { notifyDocumentChange } from "../documents/events.js";
import { redactForDocumentAgent } from "../documents/redact.js";
import { actionTime, inReviewTx, readReview, record, storedNote, type Cipher } from "../documents/review.js";
import { asWorkHold, isReviewState, type WorkHold } from "../documents/review-state.js";
import { workingOnSets } from "./working.js";
import { runReviewHooks } from "../documents/review-hooks.js";
import { REDO_REASON } from "../documents/brief-addition-words.js";
import { rebuiltCopyOf } from "../documents/next-stage.js";
import { stopRunsOfWork, type RunStopper, type StopRunsResult } from "./stop-runs.js";
import { jobForRun, routedIssue } from "../review-routing/jobs.js";

/** What a person parks or stops: a set, or an issue (a WorkItem) and every set linked to it. */
/**
 * A set, an issue (and the sets linked to it), or issue-less work by its first set's id (`work`, #721 Mark project
 * done for work started from a brief: every set of its chain, chainScope, with the brief counted for done).
 */
export type WorkStateTarget = { setId: string } | { workItemId: string } | { work: string };
export type WorkState = WorkHold;

/** The longest reason, in characters. */
export const MAX_WORK_STATE_REASON_CHARS = 500;

type StateDb = Pick<Prisma.TransactionClient, "documentSet" | "workItem" | "document">;

const asState = asWorkHold;

/** The state of a set or an issue: the set's own, else the issue's; null when active. */
export async function workStateOf(
  db: StateDb,
  input: { setId?: string | null; workItemId?: string | null },
): Promise<WorkState | null> {
  if (input.setId) {
    const set = await db.documentSet.findUnique({ where: { id: input.setId }, select: { workState: true } });
    const state = asState(set?.workState);
    if (state) return state;
  }
  if (input.workItemId) {
    const item = await db.workItem.findUnique({ where: { id: input.workItemId }, select: { workState: true } });
    return asState(item?.workState);
  }
  return null;
}

/** Refuses with work_parked (cause: the state) when the set or issue is parked or stopped. */
export async function assertWorkActive(
  db: StateDb,
  input: { setId?: string | null; workItemId?: string | null },
): Promise<void> {
  const state = await workStateOf(db, input);
  if (state) throw new Error("work_parked", { cause: state });
}

/** The set a document belongs to: its own, or its plan's shared set; null outside a set. */
export async function setIdOfDocument(db: StateDb, documentId: string): Promise<string | null> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { setId: true, planSet: { select: { setId: true } } },
  });
  return doc?.setId ?? doc?.planSet?.setId ?? null;
}

/**
 * The one parked check for agent writes into work (#721): refuses with work_parked when any set written into, or the
 * set of any document written, is parked or stopped. A document in a set is governed by the set's own state (a
 * person's reopen of the set stands whatever its issue); a document outside a set is parked with the issues it is
 * linked to (its own live links).
 *
 * With a viewer, `documentId` (the document written) needs read access first, so a refusal never confirms a document
 * the viewer cannot see, and `replaces` (documents the write would replace) count only when readable. Without one,
 * the caller has already checked access to every id it passes.
 */
export async function assertWorkWritable(
  db: PrismaClient | Prisma.TransactionClient,
  target: { setId?: string | null; documentId?: string; replaces?: readonly string[] },
  viewer?: Viewer,
): Promise<void> {
  const setIds = new Set<string>();
  if (target.setId) setIds.add(target.setId);
  const written: string[] = [];
  if (target.documentId) {
    if (viewer) await requireDocumentAccess(db, target.documentId, viewer, "read");
    written.push(target.documentId);
  }
  for (const id of target.replaces ?? []) {
    if (!viewer || (await documentAccess(db, id, viewer)) !== "none") written.push(id);
  }
  for (const id of written) {
    const setId = await setIdOfDocument(db, id);
    if (setId) {
      setIds.add(setId);
      continue;
    }
    const links = await db.workIssueLink.findMany({
      where: { documentId: id, detachedAt: null },
      select: { workItemId: true },
    });
    for (const link of links) await assertWorkActive(db, { workItemId: link.workItemId });
  }
  for (const setId of setIds) await assertWorkActive(db, { setId });
  // An agent's run routed for held work writes nothing, a new set included (#721 X1): a writer a router started
  // before the stop, or the router told of the stop itself, never creates or submits the next stage.
  if (viewer?.kind === "agent") await assertRoutedRunWritable(db, viewer.runId);
}

/**
 * Refuses (work_parked) an agent run's output when the work it was routed for is parked or stopped (#721 X1): native
 * doc_* writes (assertWorkWritable), a coding planner's plan publish (plans/publish.ts) and a send run's edit
 * (agent-loop.ts onDocumentRunFinished). Work marked done (completed) blocks writes into its own set and router
 * starts from it (routedDelegation), but not a next stage's writer already running in another set (#721 I5 ruling).
 */
export async function assertRoutedRunWritable(
  db: RoutedDb & Pick<Prisma.TransactionClient, "reviewJob" | "run">,
  runId: string,
): Promise<void> {
  const routed = await routedWorkState(db, runId);
  if (routed && routed !== "completed") throw new Error("work_parked", { cause: routed });
}

/**
 * Whether a routed start for this review job is refused: its work is parked or stopped, except for the job of the
 * `parked` or `stopped` action itself (the router is told that work stopped; the router's own run is then held to
 * the same rule when it writes into the set).
 */
export async function routedStartRefused(
  db: Pick<Prisma.TransactionClient, "documentSet" | "workItem" | "document" | "reviewJob" | "documentReviewEvent">,
  input: { jobId: string; workItemId?: string | null },
): Promise<boolean> {
  const job = await db.reviewJob.findUnique({
    where: { id: input.jobId },
    select: { reviewEventId: true, setId: true, documentId: true },
  });
  const setId = job?.setId ?? (job?.documentId ? await setIdOfDocument(db, job.documentId) : null);
  if (!(await workStateOf(db, { setId, workItemId: input.workItemId ?? null }))) return false;
  const event = job
    ? await db.documentReviewEvent.findUnique({ where: { id: job.reviewEventId }, select: { kind: true } })
    : null;
  return event?.kind !== "parked" && event?.kind !== "stopped" && event?.kind !== "completed";
}

type RoutedDb = Pick<Prisma.TransactionClient, "documentSet" | "workItem" | "document" | "workIssueLink">;

/**
 * The state of the work a review job routes (#721): its set's, else its document's set's, else the issue the router
 * run carries (routedIssue); null when that work is active, or the job has neither (request_work).
 */
export async function workStateOfJob(
  db: RoutedDb & Pick<Prisma.TransactionClient, "reviewJob" | "run">,
  jobId: string,
): Promise<WorkState | null> {
  const job = await db.reviewJob.findUnique({
    where: { id: jobId },
    select: { setId: true, documentId: true, routerRunId: true },
  });
  if (!job) return null;
  const setId = job.setId ?? (job.documentId ? await setIdOfDocument(db, job.documentId) : null);
  const own = await workStateOf(db, {
    setId,
    workItemId: await routedIssue(db, { setId, documentId: job.documentId }),
  });
  if (own || setId || !job.routerRunId) return own;
  // A brief's hand-off (no set of its own, #721 I2): the work is the chain its router run started. A set made by
  // that run or a run below it that was parked or stopped holds the whole chain; one marked done holds only itself.
  return chainHold(db, job.routerRunId);
}

/** How deep chainHold looks below a brief's router run (a run's parentRunId chain is short in practice). */
const CHAIN_DEPTH = 8;

/** Parked or stopped, when a set created by `rootRunId` or a run below it is; else null. */
async function chainHold(db: RoutedDb & Pick<Prisma.TransactionClient, "run">, rootRunId: string) {
  let level = [rootRunId];
  const runs = [rootRunId];
  for (let i = 0; level.length > 0 && i < CHAIN_DEPTH; i++) {
    level = (await db.run.findMany({ where: { parentRunId: { in: level } }, select: { id: true } })).map((r) => r.id);
    runs.push(...level);
  }
  const held = await db.documentSet.findFirst({
    where: { createdByRunId: { in: runs }, workState: { in: ["parked", "stopped"] } },
    orderBy: { workState: "desc" },
    select: { workState: true },
  });
  return asState(held?.workState);
}

/**
 * The state of the work a run was routed for (#721 X1: stopped work never restarts itself): the work of the review
 * job whose router run is this run or the nearest run above it (jobForRun). A router run told that its work was
 * parked, stopped or marked done, and a run already going below a router run of that work, start nothing and write
 * nothing anywhere, a new set included; null when the run belongs to no job or its work is active.
 */
export async function routedWorkState(
  db: RoutedDb & Pick<Prisma.TransactionClient, "reviewJob" | "run">,
  runId: string,
): Promise<WorkState | null> {
  const job = await jobForRun(db, runId);
  return job ? workStateOfJob(db, job.id) : null;
}

const ACCESS_REFUSALS = new Set(["document_not_found", "document_access_denied"]);

/** One set's change, in one transaction; the documents it recorded events on, or null when nothing changed. */
async function applyToSet(
  db: PrismaClient,
  cipher: Cipher,
  input: {
    setId: string;
    state: WorkState | null;
    reason: string | null;
    viewer: Extract<Viewer, { kind: "principal" }>;
    /** The issue whose change this is; null for a person's own change to the set. */
    byIssueId: string | null;
  },
): Promise<{ documentIds: string[]; eventIds: string[] } | null> {
  const eventIds: string[] = [];
  const documentIds: string[] = [];
  // Each event's note is redacted against that document's own agent too (storedNote, as every review note is).
  const notes = new Map<string | null, Promise<string | null>>();
  const noteFor = (agentId: string | null) => {
    let note = notes.get(agentId);
    if (!note) notes.set(agentId, (note = storedNote(db, cipher, agentId, input.reason ?? undefined)));
    return note;
  };
  const changed = await inReviewTx(
    db,
    async (tx) => {
      documentIds.length = 0;
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT "id" FROM "DocumentSet" WHERE "id" = ${input.setId} FOR UPDATE`;
      if (rows.length === 0) throw new Error("document_not_found");
      const set = await tx.documentSet.findUnique({
        where: { id: input.setId },
        select: { workState: true, parkedByIssueId: true },
      });
      const held = asState(set?.workState);
      // An issue never takes over a set a person parked on its own; reopening what is not parked changes nothing.
      if (input.byIssueId && held && set?.parkedByIssueId === null) return false;
      if (input.byIssueId && input.state === null && set?.parkedByIssueId !== input.byIssueId) return false;
      if (!held && input.state === null) return false;
      const at = new Date();
      // Already in this state, through the same owner: nothing happens again (no events, no routing); only a changed
      // reason or owner is kept.
      if (input.state && held === input.state) {
        const same = set?.parkedByIssueId === input.byIssueId;
        const current = await tx.documentSet.findUniqueOrThrow({
          where: { id: input.setId },
          select: { workStateReason: true },
        });
        if (!same || current.workStateReason !== input.reason) {
          await tx.documentSet.update({
            where: { id: input.setId },
            data: {
              workStateById: input.viewer.principalId,
              workStateAt: at,
              workStateReason: input.reason,
              parkedByIssueId: input.byIssueId,
            },
          });
        }
        return false;
      }
      await tx.documentSet.update({
        where: { id: input.setId },
        data: input.state
          ? {
              workState: input.state,
              workStateById: input.viewer.principalId,
              workStateAt: at,
              workStateReason: input.reason,
              parkedByIssueId: input.byIssueId,
            }
          : {
              workState: null,
              workStateById: null,
              workStateAt: null,
              workStateReason: null,
              parkedByIssueId: null,
            },
      });
      const docs = await tx.document.findMany({
        where: {
          reviewState: { not: "archived" },
          removedFromPlan: false,
          OR: [{ setId: input.setId }, { planSet: { is: { setId: input.setId } } }],
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, agentId: true },
      });
      for (const d of docs) {
        const { doc, rule, lastEventAt } = await readReview(tx, d.id);
        if (!isReviewState(doc.reviewState)) continue;
        // The state does not change, so record() leaves the document row (and its label) alone.
        eventIds.push(
          await record(tx, {
            documentId: d.id,
            viewer: input.viewer,
            kind: input.state ?? "work_reopened",
            from: doc.reviewState,
            to: doc.reviewState,
            versionNumber: rule.currentVersion,
            at: await actionTime(tx, lastEventAt),
            note: input.state ? await noteFor(d.agentId) : null,
          }),
        );
        documentIds.push(d.id);
      }
      return true;
    },
    eventIds,
  );
  return changed ? { documentIds, eventIds } : null;
}

/**
 * A person parks, stops or reopens (`state: null`) a set, or an issue and the sets linked to it. People only: an
 * agent or a share-link visitor is document_review_forbidden, and the person needs write on the set (for an issue,
 * on everything linked to it: requireIssueWrite). `reason` is required to park or stop (work_reason_required), at most 500
 * characters (work_reason_too_long), and stored redacted.
 *
 * An issue changes every live-linked set that no person parked on its own, and marks them with the issue
 * (`parkedByIssueId`); reopening the issue reopens only those. A person reopening a set clears it, whoever parked it.
 */
export async function setWorkState(
  db: PrismaClient,
  cipher: Cipher,
  input: { target: WorkStateTarget; state: WorkState | null; reason?: string; viewer: Viewer },
  deps: { runStopper?: RunStopper } = {},
): Promise<StopRunsResult> {
  const { viewer, state, target } = input;
  if (viewer.kind !== "principal" || viewer.shareLinkId) throw new Error("document_review_forbidden");
  const who = workViewerOf(viewer.principalId, viewer.actsFor);

  let setIds: string[];
  let issueId: string | null = null;
  let loneIds: string[] = [];
  if ("setId" in target) {
    await requireWorkWrite(db, { setId: target.setId }, who);
    setIds = [target.setId];
  } else if ("work" in target) {
    const scope = await chainScope(db, who, target.work);
    setIds = await requireChainWrite(db, scope.setIds, who);
    loneIds = scope.briefId ? [scope.briefId] : [];
  } else {
    issueId = target.workItemId;
    setIds = await requireIssueWrite(db, issueId, who, state === null);
  }

  // A stage a redo stopped, once its new copy is written, stays stopped (critic round 13): reopening it would put a
  // second copy of the stage in review beside the new one. A set's Reopen is refused; a project's leaves it stopped.
  if (state === null) {
    const rebuilt = await rebuiltSetIds(db, setIds);
    if ("setId" in target && rebuilt.size > 0) throw new Error("work_rebuilt");
    setIds = setIds.filter((id) => !rebuilt.has(id));
  }

  let raw: string | null = null;
  if (state) {
    raw = input.reason?.trim() ?? "";
    // A reason is optional to mark work done (#721 recovery 4); park and stop need one.
    if (raw === "" && state !== "completed") throw new Error("work_reason_required");
    if (raw.length > MAX_WORK_STATE_REASON_CHARS) throw new Error("work_reason_too_long");
    if (raw === "") raw = null;
  }
  // A whole project (an issue, or issue-less work) is wrapped up whatever is still open in it (#721 R6-1): its runs
  // still going are stopped, as a stop's are, and no one is asked any more. A single set is done only when nothing in
  // it is waiting on a person or being worked on (completionBlockers).
  const wrapUp = state === "completed" && !("setId" in target);
  if (
    state === "completed" &&
    !wrapUp &&
    (await completionBlockers(db, setIds, { workItemId: issueId, documentIds: loneIds })) > 0
  )
    throw new Error("work_not_done");

  // A reason is redacted against the secret values of the set's agent and of its documents' agents.
  const agentsOf = async (ids: string[]): Promise<string[]> => [
    ...new Set([...(await agentsOfSets(db, ids)).values()].flat()),
  ];
  const redact = async (agentIds: string[]): Promise<string | null> => {
    if (raw === null) return null;
    let out = raw;
    for (const agentId of agentIds) out = await redactForDocumentAgent(db, cipher, agentId, out);
    return out;
  };

  // An issue's reason, and each linked set's copy of it, are redacted against everything live-linked to the issue,
  // lone documents too: the project page shows them together. Every read of the issue's reason redacts again
  // (projects.ts), and a later link clears the sets' copies (issue-links.ts).
  const issueAgents = issueId ? await issueAgentIds(db, issueId) : [];
  if (issueId) {
    // The issue first, then its links read again: a set linked meanwhile is parked by its link (issue-links.ts).
    const reason = await redact(issueAgents);
    await db.workItem.update({
      where: { id: issueId },
      data: state
        ? { workState: state, workStateById: viewer.principalId, workStateAt: new Date(), workStateReason: reason }
        : { workState: null, workStateById: null, workStateAt: null, workStateReason: null },
    });
    // A set linked between the check and this write was never checked: it changes only when the person can write it,
    // and is marked done only when nothing in it is open either (the issue is already done; the set stays as it is).
    for (const setId of await issueSetIds(db, issueId, state === null)) {
      if (setIds.includes(setId) || !(await canWrite(db, { setId }, who))) continue;
      if (state === null && (await rebuiltSetIds(db, [setId])).size > 0) continue;
      if (state === "completed" && !wrapUp && (await completionBlockers(db, [setId])) > 0) continue;
      setIds.push(setId);
    }
  }
  // A wrap-up leaves a stage a person already stopped as Stopped (#721 R7-5): it ended for a reason, not as done.
  const keptStopped = wrapUp
    ? new Set(
        (
          await db.documentSet.findMany({
            where: { id: { in: setIds }, workState: "stopped" },
            select: { id: true },
          })
        ).map((s) => s.id),
      )
    : new Set<string>();
  for (const setId of setIds) {
    if (keptStopped.has(setId)) continue;
    const reason = await redact([...new Set([...issueAgents, ...(await agentsOf([setId]))])]);
    // A wrap-up marks Done only a stage nothing in it waits on (critic round 10): one still in review, sent back, a
    // draft or being written is stopped, so it never reads as accepted. Its reason is the person's, else a fixed one.
    const unfinished = wrapUp && (await stageUnfinished(db, setId));
    const applied = await applyToSet(db, cipher, {
      setId,
      state: unfinished ? "stopped" : state,
      reason: unfinished ? (reason ?? WRAP_UP_STOP_REASON) : reason,
      viewer,
      byIssueId: issueId,
    });
    if (!applied || applied.documentIds.length === 0) continue;
    for (const documentId of applied.documentIds) await notifyDocumentChange(db, documentId, "review");
    await runReviewHooks(db, {
      documentId: applied.documentIds[0],
      eventIds: applied.eventIds,
      actorId: viewer.principalId,
    });
  }
  // A stop, or a project's wrap-up, ends the work's runs still going, after the change committed: those the person
  // could stop with stop_run. Never throws, so a failed cancel never undoes it. Cancelled runs are not restarted by a
  // reopen.
  if (state !== "stopped" && !wrapUp) return { runsStopped: 0, runsNotStopped: 0 };
  return stopRunsOfWork(db, deps.runStopper, {
    setIds,
    workItemId: issueId,
    documentIds: loneIds,
    who: { principalId: viewer.principalId, actsFor: viewer.actsFor, operator: viewer.operator },
  });
}

/** Of these sets, those a redo stopped whose new copy is written (next-stage.ts rebuiltCopyOf). */
export async function rebuiltSetIds(db: PrismaClient, setIds: string[]): Promise<Set<string>> {
  if (setIds.length === 0) return new Set();
  const redone = await db.documentSet.findMany({
    where: { id: { in: setIds }, workState: "stopped", workStateReason: REDO_REASON },
    select: { id: true },
  });
  const out = new Set<string>();
  for (const { id } of redone) if (await rebuiltCopyOf(db, id)) out.add(id);
  return out;
}

/** The reason a stage stopped by its project's wrap-up records when the person gave none (critic round 10). */
export { WRAP_UP_STOP_REASON };

/** Document states that still wait on someone: a person's verdict, or a writer (a person or an agent). */
const OPEN_STATES = ["draft", "in_review", "changes_requested"];

/**
 * How many things keep the sets (and an issue's lone documents) from being marked done (#721 recovery 4): their live
 * documents still open (a draft, one in review, or one sent back: waiting on a person or a writer), and the sets an
 * agent works on now (a live working mark, failed ones aside). An issue's lone documents count because the issue's
 * state reaches them too (a lone document on a done issue reads Completed and its reviewers stop being asked). Zero
 * means "Mark project done" applies. Counts only.
 */
export async function completionBlockers(
  db: PrismaClient,
  setIds: readonly string[],
  /** `documentIds`: other documents of the work counted the same way (the brief of work started from one). */
  opts: { workItemId?: string | null; documentIds?: readonly string[] } = {},
): Promise<number> {
  const lone = [
    ...new Set([
      ...(opts.documentIds ?? []),
      ...(opts.workItemId
        ? (
            await db.workIssueLink.findMany({
              where: { workItemId: opts.workItemId, detachedAt: null, documentId: { not: null } },
              select: { documentId: true },
            })
          ).map((l) => l.documentId as string)
        : []),
    ]),
  ];
  if (setIds.length === 0 && lone.length === 0) return 0;
  const [open, openLone, working] = await Promise.all([
    setIds.length
      ? db.document.count({
          where: {
            reviewState: { in: OPEN_STATES },
            removedFromPlan: false,
            OR: [{ setId: { in: [...setIds] } }, { planSet: { is: { setId: { in: [...setIds] } } } }],
          },
        })
      : 0,
    lone.length ? db.document.count({ where: { id: { in: lone }, reviewState: { in: OPEN_STATES } } }) : 0,
    setIds.length ? workingOnSets(db, [...setIds]) : new Map<string, { status: string }>(),
  ]);
  return open + openLone + [...working.values()].filter((m) => m.status !== "failed").length;
}

/**
 * Whether a stage is unfinished when its project is marked done (critic round 10, happy path round 13): a document in
 * it is still open (a draft, in review, sent back), or an agent is at work on it and nothing in it was closed yet
 * (approved, finished or carried on). A run still ending on a stage whose document was approved (its writer not yet
 * exited, or its router deciding after the verdict) leaves it Done: the wrap-up stops that run anyway.
 */
export async function stageUnfinished(db: PrismaClient, setId: string): Promise<boolean> {
  const where = { removedFromPlan: false, OR: [{ setId }, { planSet: { is: { setId } } }] };
  if ((await db.document.count({ where: { ...where, reviewState: { in: OPEN_STATES } } })) > 0) return true;
  const closed = await db.document.count({ where: { ...where, reviewState: { in: CLOSED_DONE_STATES } } });
  if (closed > 0) return false;
  const working = await workingOnSets(db, [setId]);
  return [...working.values()].some((m) => m.status !== "failed");
}

/**
 * A stage's documents that mean it was done: approved (by people, or an agent's accept), finished by its author, or
 * replaced (carried into a later stage).
 */
const CLOSED_DONE_STATES = ["approved", "finished", "replaced"];

/**
 * Issue-less work by its first set (#721 Mark project done for work started from a brief): every set the viewer's
 * work reaches whose chain (chains.ts walkChains, no issue) starts at `firstSetId`, as the project view groups them,
 * and the brief it started from (brief-handoff.ts), if any. Ids only.
 */
export async function chainScope(
  db: PrismaClient,
  who: WorkWho,
  firstSetId: string,
): Promise<{ setIds: string[]; briefId: string | null }> {
  const { rows } = await loadWork(db, who);
  const ids = [...new Set(rows.flatMap((r) => (r.setId ? [r.setId] : [])))];
  const chains = await walkChains(db, ids);
  const setIds = ids.filter((id) => {
    const c = chains.get(id);
    return c !== undefined && c.issue === null && c.firstSetId === firstSetId;
  });
  const briefId = (await briefsOfRootRuns(db, await rootRunsOfSets(db, [firstSetId]))).get(firstSetId) ?? null;
  return { setIds, briefId };
}

/** Write on every set of a chain: none is work_not_found, some but not all document_access_denied (as an issue). */
async function requireChainWrite(db: PrismaClient, setIds: readonly string[], who: WorkWho): Promise<string[]> {
  let writable = 0;
  for (const setId of setIds) if (await canWrite(db, { setId }, who)) writable++;
  if (writable === 0) throw new Error("work_not_found");
  if (writable < setIds.length) throw new Error("document_access_denied");
  return [...setIds];
}

/** Whether `who` has write on the set or document: requireWorkWrite's rule, with its access refusals as false. */
async function canWrite(db: PrismaClient, target: WorkTarget, who: WorkWho): Promise<boolean> {
  try {
    await requireWorkWrite(db, target, who);
    return true;
  } catch (err) {
    if (err instanceof Error && ACCESS_REFUSALS.has(err.message)) return false;
    throw err;
  }
}

/**
 * The one check for an issue's park, stop or reopen (#721), whatever surface asks: the issue's state refuses runs
 * attributed to it and agent writes into everything linked to it, so the person needs write on every set and every
 * document live-linked to the issue, and on every set the issue's mark is on that a reopen reaches. Write on none of
 * them (or nothing linked) is work_not_found, as an issue Wardby never recorded; write on some but not all is
 * document_access_denied, and nothing changes. Returns the sets the change applies to.
 */
async function requireIssueWrite(
  db: PrismaClient,
  issueId: string,
  who: WorkWho,
  reopening: boolean,
): Promise<string[]> {
  const setIds = await issueSetIds(db, issueId, reopening);
  const docs = await db.workIssueLink.findMany({
    where: { workItemId: issueId, detachedAt: null, documentId: { not: null } },
    select: { documentId: true },
  });
  const targets: WorkTarget[] = [
    ...setIds.map((setId) => ({ setId })),
    ...docs.map((d) => ({ documentId: d.documentId as string })),
  ];
  let writable = 0;
  for (const t of targets) if (await canWrite(db, t, who)) writable++;
  if (writable === 0) throw new Error("work_not_found");
  if (writable < targets.length) throw new Error("document_access_denied");
  return setIds;
}

/**
 * Whether `who` may park, stop or reopen the issue: requireIssueWrite's own rule, so the project page shows the
 * issue's Park…, Stop… and Reopen only to someone the server lets use them (#721; a set row's canHold is the same
 * rule on one set). `reopening` while the issue is parked or stopped.
 */
export async function canChangeIssueWork(
  db: PrismaClient,
  issueId: string,
  who: WorkWho,
  reopening: boolean,
  /** The caller as setWorkState sees them: an agent or a share link is refused there, so never offered here. */
  viewer?: Viewer,
): Promise<boolean> {
  if (viewer && (viewer.kind !== "principal" || viewer.shareLinkId)) return false;
  try {
    await requireIssueWrite(db, issueId, who, reopening);
    return true;
  } catch (err) {
    if (err instanceof Error && (ACCESS_REFUSALS.has(err.message) || err.message === "work_not_found")) return false;
    throw err;
  }
}

/** The sets live-linked to the issue; a reopen also reaches a set the issue parked and that was detached since. */
async function issueSetIds(db: PrismaClient, issueId: string, reopening: boolean): Promise<string[]> {
  const links = await db.workIssueLink.findMany({
    where: { workItemId: issueId, detachedAt: null, setId: { not: null } },
    select: { setId: true },
  });
  const marked = reopening
    ? await db.documentSet.findMany({ where: { parkedByIssueId: issueId }, select: { id: true } })
    : [];
  return [...new Set([...links.map((l) => l.setId as string), ...marked.map((m) => m.id)])];
}
