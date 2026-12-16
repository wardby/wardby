/**
 * The router review hook (#646, spec §3): after a review action commits, finds the router for the document or its
 * set, claims a job for the action (once), and starts the router run with a fixed task and read access to the
 * action's documents. Runs in the background; never throws; logs ids and error names only.
 *
 * A plan routes as one piece of work (spec §3.1): an action made only of approvals routes only when it completed the
 * plan's approval (claimed by the plan hook, which runs first), a submit routes only when the plan enters review
 * (once per round), and every other action routes once as that action on the plan. A native set is a piece of work
 * whose documents are reviewed one at a time: each action routes on its own document, except that a group of
 * alternatives (option labels of one family, option-family.ts) enters review once per round and a choice between
 * them (chooseOption) routes once. The router also reads the work's inputs (set-inputs.ts) that its owner can read.
 * An action that continues a job (an agent's own, or a plan publish's submits for the planner run) is one more start
 * of that job, counted against the router's limit.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { readPlanDocument } from "../../coding/profile.js";
import { logger } from "../logger.js";
import { documentAccess } from "../documents/access.js";
import { principalNames } from "../documents/comments.js";
import { runReviewActionHook, type ReviewAction, type ReviewActionHook } from "../documents/review-hooks.js";
import { choiceNote } from "../documents/review.js";
import { READ_ONLY_EVENT_KINDS } from "../documents/review-state.js";
import { optionGroup } from "../documents/option-family.js";
import { setInputIds } from "../documents/set-inputs.js";
import { claimSetApproval } from "../documents/sets.js";
import { redactExactSecretValues } from "../secret-spans.js";
import { resolveRouter } from "./lineage.js";
import { claimJob, continuedJob, countJobStart, routedIssue } from "./jobs.js";
import { routerTask } from "./task.js";
import { drainQueuedReviewJobs, reserveRouterSlot } from "./queue.js";
import { createProject, owningProjectOfWork } from "../projects/create.js";
import { routerMakesNoProject } from "../router-project.js";
import { addChildrenStageIfNext } from "../projects/parent.js";
import { projectStageLines } from "../projects/stage-brief.js";
import { readyUpdates } from "../states/load.js";
import { notifyProjectChange, notifyProjectOfSet } from "../projects/events.js";

const log = logger.child({ module: "review-routing" });

export type StartRouter = (input: {
  routerAgentId: string;
  task: string;
  triggeredById: string | null;
  jobId: string;
  documentIds: string[];
  /** The issue the work is linked to (work index rule 4): the router run is attributed to it. */
  workItemId?: string | null;
  /** The project the work belongs to (projects/create.ts): the router run works for it. */
  projectId?: string | null;
}) => Promise<{ runId: string } | { refused: string }>;

export interface ReviewRouterDeps {
  startRouter: StartRouter;
  /**
   * An agent's secret values: a plan set's option labels and plan paths are agent-written (an older row's label
   * was copied from its raw path), so they are redacted against the planner's values before they reach the task.
   */
  secretValues: (agentId: string) => Promise<readonly string[]>;
}

/** The starter of the hook last created, for the leader's drain of queued actions (queue.ts). */
let queuedStarter: StartRouter | null = null;

/**
 * Starts the router runs that queued review actions wait for (one per piece of work whose router run has ended).
 * The scheduler leader calls it on each tick; a no-op until a review router hook exists.
 */
export async function drainQueuedRouting(db: PrismaClient): Promise<number> {
  return queuedStarter ? drainQueuedReviewJobs(db, queuedStarter) : 0;
}

/**
 * Routes the review actions held while the project was parked, done or ended, oldest first, now that it is open
 * (projects/actions.ts on Unpark and Reopen). Each held row is deleted before its action runs, so a concurrent replay
 * routes it once. Returns how many it routed.
 */
export async function replayHeldActions(db: PrismaClient, projectId: string): Promise<number> {
  const held = await db.reviewJob.findMany({
    where: { heldProjectId: projectId, outcome: "held" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, heldAction: true },
  });
  let routed = 0;
  for (const job of held) {
    const taken = await db.reviewJob.deleteMany({ where: { id: job.id, outcome: "held" } });
    const action = job.heldAction as HeldAction | null;
    if (taken.count === 0 || !action || !Array.isArray(action.eventIds) || action.eventIds.length === 0) continue;
    await runReviewActionHook(db, action);
    routed += 1;
  }
  await drainQueuedRouting(db);
  return routed;
}

/**
 * The scheduler leader's sweep: held actions whose project is open again but were never replayed (a hold that raced
 * an Unpark and found the project closed both times it looked) are routed now. A no-op when nothing is held.
 */
export async function replayHeldOnOpenProjects(db: PrismaClient): Promise<number> {
  // One query, joined in the database: held rows on projects that stay parked, done or ended are never fetched.
  const open = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT p."id" FROM "Project" p
    JOIN "ReviewJob" j ON j."heldProjectId" = p."id"
    WHERE j."outcome" = 'held' AND p."state" = 'open'`;
  const ids = open.map((p) => p.id);
  for (const id of ids) await replayHeldActions(db, id);
  return ids.length;
}

export function createReviewRouterHook(deps: {
  startRouter: StartRouter;
  secretValues: ReviewRouterDeps["secretValues"];
  track?: (work: Promise<void>) => void;
}): ReviewActionHook {
  queuedStarter = deps.startRouter;
  return async (db, action) => {
    if (action.eventIds.length === 0 || action.deferRouting) return;
    const work = route(db, deps, action).catch((err: unknown) => {
      log.warn(
        { documentId: action.documentId, errorName: err instanceof Error ? err.name : typeof err },
        "review routing failed",
      );
    });
    deps.track?.(work);
  };
}

const setSelect = {
  select: { id: true, name: true, agentId: true, ownerId: true, routerAgentId: true, createdByRunId: true },
} as const;

/** The user's own words in a choice's stored note ("Chose <option>: <note>"), or the whole note if it differs. */
function choiceWords(note: string | null, option: string): string | null {
  if (!note || note === choiceNote(option, null)) return null;
  const prefix = `${choiceNote(option, null)}: `;
  return note.startsWith(prefix) ? note.slice(prefix.length) : note;
}

async function route(db: PrismaClient, deps: ReviewRouterDeps, action: ReviewAction): Promise<void> {
  const events = await db.documentReviewEvent.findMany({
    where: { id: { in: action.eventIds } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      kind: true,
      versionNumber: true,
      note: true,
      documentId: true,
      actorGuestId: true,
      createdAt: true,
    },
  });
  const doc = await db.document.findUnique({
    where: { id: action.documentId },
    select: {
      id: true,
      title: true,
      agentId: true,
      ownerId: true,
      routerAgentId: true,
      option: true,
      versions: { where: { number: 1 }, select: { runId: true } },
      planPath: true,
      set: setSelect,
      planSet: {
        select: {
          id: true,
          number: true,
          agentId: true,
          set: setSelect,
          agent: { select: { ownerId: true, codingProfile: { select: { planDocument: true } } } },
        },
      },
    },
  });
  if (!doc || events.length === 0) return;
  const firstEventId = events[0].id;
  const kinds = events.map((e) => e.kind);
  // chooseOption rejects other documents of the set (rejectDocument rejects only its own), or, on an options stage,
  // records one `chosen` event on the overview.
  const chose = events.some((e) => (e.kind === "rejected" && e.documentId !== doc.id) || e.kind === "chosen");
  const approvalsOnly = !chose && kinds.every((k) => k === "approved");
  const planSet = doc.planSet;
  // A plan set's shared set carries its router; a native option set is its own home.
  const set = planSet ? planSet.set : doc.set;

  let builderStarted = false;
  if (planSet) {
    // The plan hook (run first) claims a plan set's approval: only the action it claimed it for routes an approval,
    // and that action's approval starts the builder when the planner builds on approval.
    const claimed = action.planApprovalClaimed === true;
    if (approvalsOnly && !claimed) return;
    builderStarted = claimed && onApproved(planSet.agent) === "build";
  } else if (set) {
    // Every action keeps the native set's approval current (a reopen ends it); each approval routes on its own.
    await claimSetApproval(db, { kind: "documents", setId: set.id }, action.actorId);
  }
  // A plan, or a native set's group of alternatives, enters review once per round (spec §3.1): a submit after another
  // member's in the same round routes nothing. A native set's other documents route every submit.
  if (kinds.every(entersReview)) {
    const round = planSet
      ? await planMembers(db, planSet.id)
      : set && doc.option
        ? await groupMembers(db, set.id, doc.option)
        : null;
    if (round && (await setAlreadySubmitted(db, doc.id, round, events[0]))) return;
  }

  // Archiving a set's documents routes once for the set (archiving an old set's five documents is one decision):
  // nothing more until another kind of action happens in the set.
  if (
    set &&
    kinds.every((k) => k === "archived") &&
    (await setArchiveRouted(db, set.id, planSet?.id ?? null, events[0]))
  ) {
    return;
  }

  // Checked before any job is claimed: a router its person can no longer run is no router.
  const routerAgentId = await resolveRouter(
    db,
    set
      ? {
          routerAgentId: set.routerAgentId,
          // A set a person started over MCP has no writer of its own: the acting document's writer's router applies.
          writerAgentId: set.agentId ?? doc.agentId,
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
  if (!routerAgentId) return;

  // The project the work belongs to: its stage's, else (a set or document a project's run made that is no stage,
  // e.g. a second set for a list entry already started) the project of the run that made it. Such work routes in
  // that project and never starts a second one.
  const owningId = await owningProjectOfWork(db, { setId: set?.id ?? null, documentId: set ? null : doc.id });
  const owning = owningId
    ? await db.project.findUnique({ where: { id: owningId }, select: { id: true, state: true } })
    : null;
  // No router starts on a parked, done or ended project (spec section 5): the action is held, as it was, and routed
  // when the project is open again (projects/actions.ts). Ids only.
  if (owning && owning.state !== "open") {
    await holdAction(db, {
      reviewEventId: firstEventId,
      documentId: set ? null : doc.id,
      setId: set?.id ?? null,
      routerAgentId,
      projectId: owning.id,
      action,
    });
    log.info(
      { documentId: doc.id, setId: set?.id ?? null, projectId: owning.id, routerAgentId },
      "review routing held: the project is not open",
    );
    // An Unpark or Reopen that committed after the read above has already replayed what was held then, not this row:
    // read the project again and replay now if it is open (the replay takes each held row once).
    if ((await db.project.findUnique({ where: { id: owning.id }, select: { state: true } }))?.state === "open") {
      await replayHeldActions(db, owning.id);
    }
    return;
  }

  const continued = await continuedJob(db, firstEventId, action.actorRunId);
  const rootJobId = continued ? (continued.rootJobId ?? continued.id) : null;
  // An action that continues a job is attributed to that job's person (spec §3.5), even when made as the owner.
  const startedById = rootJobId
    ? await agentActionStarter(db, firstEventId, rootJobId)
    : (action.actorId ?? (await agentActionStarter(db, firstEventId, null)));
  const job = await claimJob(db, {
    reviewEventId: firstEventId,
    documentId: set ? null : doc.id,
    setId: set?.id ?? null,
    routerAgentId,
    startedById,
    rootJobId,
  });
  if (!job) return;
  // A review action on a waiting stage's set ends the wait: the router is told of it and decides again (docs/states.md
  // "How a router finishes", leaving the wait).
  if (set) {
    const cleared = await db.stage.updateMany({
      where: { setId: set.id, OR: [{ waitAt: { not: null } }, { waitRunId: { not: null } }] },
      data: { waitAt: null, waitRunId: null, waitReason: null },
    });
    if (cleared.count > 0) await notifyProjectOfSet(db, set.id);
  }
  try {
    // A router run that continues a job is a start of that job (spec §4): counted on the root, refused past it.
    if (rootJobId) {
      const counted = await countJobStart(db, { id: job.id, routerAgentId, rootJobId, routerRunId: null });
      if (counted) {
        await db.reviewJob.update({ where: { id: job.id }, data: { outcome: "review_route_limit" } });
        log.info({ jobId: job.id, routerAgentId, code: "review_route_limit" }, "router not started");
        return;
      }
    }
    const eventDocumentIds = [...new Set(events.map((e) => e.documentId))];
    const members = planSet
      ? await db.document.findMany({ where: { planSetId: planSet.id, removedFromPlan: false }, select: { id: true } })
      : set
        ? await db.document.findMany({ where: { setId: set.id, removedFromPlan: false }, select: { id: true } })
        : [];
    const documentIds = [...new Set([doc.id, ...members.map((d) => d.id), ...eventDocumentIds])];
    // What the work was based on (set-inputs.ts): documents these link to, read by the router only when the set's
    // owner can read them, so a link alone never passes a document on.
    const inputIds = await ownerReadable(db, await setInputIds(db, documentIds), set?.ownerId ?? doc.ownerId);

    const byName = action.actorId
      ? ((await principalNames(db, [action.actorId])).get(action.actorId) ?? null)
      : events[0].actorGuestId
        ? "a guest"
        : null;
    // A plan's labels are redacted here, at the point of use; loading the planner's values failing fails closed
    // (the catch below records route_failed and nothing starts).
    const planSecrets = planSet ? await deps.secretValues(planSet.agentId) : [];
    const label = (value: string | null) => (value && planSet ? redactExactSecretValues(value, planSecrets) : value);
    // The granted documents, in grant order, each with its label when it is a set's member.
    const rows = await db.document.findMany({
      where: { id: { in: [...documentIds, ...inputIds] } },
      select: { id: true, option: true, planPath: true, planSetId: true, setId: true, title: true, reviewState: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Each with its label when it is a set's member, and its title and review state, so the router sees what is
    // still open (a design beside an approved epic, say).
    const documents = documentIds.map((id) => {
      const row = byId.get(id);
      const member = row && (row.planSetId !== null || row.setId !== null);
      return {
        id,
        label: member ? label(row.option ?? row.planPath) : null,
        ...(row ? { title: label(row.title) ?? row.title, state: row.reviewState } : {}),
      };
    });
    const inputs = inputIds.map((id) => {
      const row = byId.get(id);
      return { id, ...(row ? { title: label(row.title) ?? row.title, state: row.reviewState } : {}) };
    });
    // An option on an options stage may have no label of its own: its title names it.
    const chosenOption = chose ? label(doc.option ?? doc.planPath ?? doc.title) : null;
    const rejectedEvents = events.filter((e) => e.kind === "rejected" && e.documentId !== doc.id);
    const rejected = chose
      ? (
          await db.document.findMany({
            where: { id: { in: rejectedEvents.map((e) => e.documentId) } },
            select: { option: true, planPath: true },
          })
        )
          .map((d) => label(d.option ?? d.planPath))
          .filter((o): o is string => !!o)
          .sort()
      : [];
    // Only stored (redacted) notes: a choice's note is stored on the chosen document's approval and on each rejected
    // document as "Chose <option>: <note>" (the approval first; it is absent when the option was already approved).
    const chosenNote =
      events.find((e) => e.kind === "approved" && e.documentId === doc.id && e.note)?.note ??
      rejectedEvents.find((e) => e.note)?.note ??
      events.find((e) => e.kind === "chosen" && e.note)?.note ??
      null;
    const note = chose ? choiceWords(chosenNote, chosenOption ?? "") : (events.find((e) => e.note)?.note ?? null);
    // The hand-off makes the project (spec section 6) in the step that queues the router's first job, before any
    // run starts: the set is its first stage (a document in no set is put in a set of its own first). Work already in
    // a project keeps it.
    // A router that makes no project (routerProject none, #846) still gets the action, and the work stays loose.
    const projectId =
      owning?.id ??
      ((await routerMakesNoProject(db, routerAgentId))
        ? null
        : (
            await createProject(db, {
              ownerId: set?.ownerId ?? doc.ownerId,
              routerAgentId,
              triggerKind: "document",
              triggerRef: doc.id,
              ...(set ? { setId: set.id } : { documentId: doc.id }),
            })
          ).projectId);
    // The piece of work from here on: a document that became a stage is now in its own set, and its job, queue slot
    // and issue go by that set, as every later action on it will.
    const workSetId =
      set?.id ?? (await db.document.findUnique({ where: { id: doc.id }, select: { setId: true } }))?.setId ?? null;
    if (!set && workSetId) {
      await db.reviewJob.update({ where: { id: job.id }, data: { setId: workSetId, documentId: null } });
    }
    // A router stage list's children entry that is now due becomes the next stage before the router is told the list
    // (projects/parent.ts). Never fails the routing; ids only.
    const childrenStage = !projectId
      ? null
      : await addChildrenStageIfNext(db, projectId).catch((err: unknown) => {
          log.warn(
            { projectId, jobId: job.id, errorName: err instanceof Error ? err.name : typeof err },
            "children stage not added",
          );
          return null;
        });
    if (childrenStage && projectId) await notifyProjectChange(db, projectId);
    // Later stages whose Update is ready: the router is told to bring them up to date (docs/states.md step 3). Never
    // fails the routing: a failed read routes without them; ids and the error name only.
    const updates = !projectId
      ? []
      : await readyUpdates(db, projectId).catch((err: unknown) => {
          log.warn(
            { projectId, jobId: job.id, errorName: err instanceof Error ? err.name : typeof err },
            "ready updates not read",
          );
          return [];
        });
    const task = routerTask({
      action: chose ? "option_chosen" : events[events.length - 1].kind,
      // A plan, and a native set's group of alternatives, act as the set; a native set's other documents act on their
      // own, named with their set.
      subject:
        planSet || (set && (chose || doc.option))
          ? { kind: "set", title: planSet ? `Plan ${planSet.number}` : (set?.name ?? doc.title) }
          : { kind: "document", title: doc.title },
      ...(set && !planSet && !chose && !doc.option && set.name ? { setName: set.name } : {}),
      versions: [...new Set(events.map((e) => e.versionNumber))],
      documents,
      ...(inputs.length ? { inputs } : {}),
      ...(chosenOption ? { chosen: { option: chosenOption, rejected } } : {}),
      byName,
      note,
      builderStarted,
      ...(updates.length ? { updates } : {}),
      // With a stage list on the router, the task carries it (spec section 2).
      stages: await projectStageLines(db, projectId),
    });
    // One router decision at a time per piece of work (queue.ts): while its router run is running, this action
    // waits, and the next router run takes every action that waited.
    const slot = await reserveRouterSlot(db, {
      jobId: job.id,
      key: workSetId ?? doc.id,
      task,
      documentIds: [...documentIds, ...inputIds],
    });
    if (slot === "queued") {
      log.info({ jobId: job.id, routerAgentId }, "router run queued behind the work's running router run");
      return;
    }
    const started = await deps.startRouter({
      routerAgentId,
      task,
      triggeredById: startedById,
      jobId: job.id,
      documentIds: [...documentIds, ...inputIds],
      workItemId: await routedIssue(db, { setId: workSetId, documentId: doc.id }),
      projectId,
    });
    await db.reviewJob.update({
      where: { id: job.id },
      data: "runId" in started ? { routerRunId: started.runId, outcome: "started" } : { outcome: started.refused },
    });
    // A refused start keeps the project: other actions on the same work may already be queued in it.
    if ("refused" in started) log.info({ jobId: job.id, routerAgentId, code: started.refused }, "router not started");
  } catch (err) {
    // A claimed job never stays without an outcome.
    await db.reviewJob.update({ where: { id: job.id }, data: { outcome: "route_failed" } }).catch(() => undefined);
    log.warn(
      { jobId: job.id, documentId: action.documentId, errorName: err instanceof Error ? err.name : typeof err },
      "review routing failed",
    );
  }
}

/**
 * Whether an archive of one of the set's documents already routed since the set's last other review action: the
 * archives that follow one another are one decision, routed once.
 */
async function setArchiveRouted(
  db: PrismaClient,
  setId: string,
  planSetId: string | null,
  event: { id: string; createdAt: Date },
): Promise<boolean> {
  const inSet = {
    document: { OR: [{ setId }, ...(planSetId ? [{ planSetId }] : [])] },
    id: { not: event.id },
    createdAt: { lte: event.createdAt },
  };
  const lastOther = await db.documentReviewEvent.findFirst({
    // Read only switched on or off is not an action of the set: it ends no run of archives.
    where: { ...inSet, kind: { notIn: ["archived", ...READ_ONLY_EVENT_KINDS] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { createdAt: true },
  });
  const archives = await db.documentReviewEvent.findMany({
    where: {
      ...inSet,
      kind: "archived",
      ...(lastOther ? { createdAt: { gte: lastOther.createdAt, lte: event.createdAt } } : {}),
    },
    select: { id: true },
  });
  if (archives.length === 0) return false;
  return (await db.reviewJob.count({ where: { setId, reviewEventId: { in: archives.map((a) => a.id) } } })) > 0;
}

/** The documents of `ids` that `ownerId` can read, in order. */
async function ownerReadable(db: PrismaClient, ids: string[], ownerId: string): Promise<string[]> {
  const out: string[] = [];
  for (const id of ids) {
    if ((await documentAccess(db, id, { kind: "principal", principalId: ownerId })) !== "none") out.push(id);
  }
  return out;
}

/** A submit, or a revision answering requested changes: the set (re-)enters review. */
const entersReview = (kind: string) => kind === "submitted" || kind === "revised";

/**
 * A decision that sends a set member back for work: the set's next submit or revision starts a new review round.
 * Approvals do not: an approval while the set is still being submitted ends no round.
 */
const ROUND_ENDING_KINDS = ["changes_requested", "rejected", "reopened", "archived", "unarchived"];

/**
 * Whether another of `memberIds` (a plan's documents, or a native set's group of alternatives) was submitted or
 * revised earlier in this review round (by time, then id): they entered review then. A round starts after the last
 * decision on any of them (ROUND_ENDING_KINDS), so a revision after changes were requested routes again, once.
 */
async function setAlreadySubmitted(
  db: PrismaClient,
  documentId: string,
  memberIds: string[],
  first: { id: string; createdAt: Date },
): Promise<boolean> {
  const members = memberIds.map((id) => ({ id }));
  const others = memberIds.filter((id) => id !== documentId);
  if (others.length === 0) return false;
  const before = (at: { id: string; createdAt: Date }) => [
    { createdAt: { lt: at.createdAt } },
    { createdAt: at.createdAt, id: { lt: at.id } },
  ];
  const decision = await db.documentReviewEvent.findFirst({
    where: { documentId: { in: members.map((m) => m.id) }, kind: { in: ROUND_ENDING_KINDS }, OR: before(first) },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, createdAt: true },
  });
  const earlier = await db.documentReviewEvent.findFirst({
    where: {
      documentId: { in: others },
      kind: { in: ["submitted", "revised"] },
      AND: [
        { OR: before(first) },
        ...(decision
          ? [
              {
                OR: [
                  { createdAt: { gt: decision.createdAt } },
                  { createdAt: decision.createdAt, id: { gt: decision.id } },
                ],
              },
            ]
          : []),
      ],
    },
    select: { id: true },
  });
  return earlier !== null;
}

/** A plan's documents, for its review round. */
async function planMembers(db: PrismaClient, planSetId: string): Promise<string[]> {
  return (await db.document.findMany({ where: { planSetId }, select: { id: true } })).map((d) => d.id);
}

/** A native set's group of alternatives that `option` belongs to (optionGroup), for its review round. */
async function groupMembers(db: PrismaClient, setId: string, option: string): Promise<string[]> {
  const group = optionGroup(option);
  const rows = await db.document.findMany({
    where: { setId, option: { not: null } },
    select: { id: true, option: true },
  });
  return rows.filter((r) => optionGroup(r.option!) === group).map((r) => r.id);
}

/** The planner's onApproved, read as plans/approval.ts reads it; an unreadable setting is none. */
function onApproved(planner: { ownerId: string | null; codingProfile: { planDocument: unknown } | null }) {
  try {
    return readPlanDocument(planner.codingProfile?.planDocument, planner.ownerId)?.onApproved ?? null;
  } catch {
    return null;
  }
}

/**
 * Who an agent's own action is attributed to (spec §3.5): the person whose job it continues, else the person
 * who started the agent's run tree; null for a guest's action or a tree nobody started.
 */
async function agentActionStarter(db: PrismaClient, eventId: string, rootJobId: string | null): Promise<string | null> {
  if (rootJobId) {
    const root = await db.reviewJob.findUnique({ where: { id: rootJobId }, select: { startedById: true } });
    return root?.startedById ?? null;
  }
  const event = await db.documentReviewEvent.findUnique({ where: { id: eventId }, select: { actorRunId: true } });
  if (!event?.actorRunId) return null;
  const run = await db.run.findUnique({ where: { id: event.actorRunId }, select: { triggeredById: true } });
  return run?.triggeredById ?? null;
}

/** The action as a held job keeps it: ids and the plan approval claim only (no text, so no secret value). */
export interface HeldAction {
  documentId: string;
  eventIds: string[];
  actorId: string | null;
  actorRunId?: string;
  planApprovalClaimed?: boolean;
}

/** Keeps an action for a closed project as a "held" job on its first event; a retry of the same action keeps one. */
async function holdAction(
  db: PrismaClient,
  input: {
    reviewEventId: string;
    documentId: string | null;
    setId: string | null;
    routerAgentId: string;
    projectId: string;
    action: ReviewAction;
  },
): Promise<void> {
  const held: HeldAction = {
    documentId: input.action.documentId,
    eventIds: input.action.eventIds,
    actorId: input.action.actorId,
    ...(input.action.actorRunId ? { actorRunId: input.action.actorRunId } : {}),
    ...(input.action.planApprovalClaimed ? { planApprovalClaimed: true } : {}),
  };
  try {
    await db.reviewJob.create({
      data: {
        reviewEventId: input.reviewEventId,
        documentId: input.documentId,
        setId: input.setId,
        routerAgentId: input.routerAgentId,
        outcome: "held",
        heldProjectId: input.projectId,
        heldAction: held as unknown as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return;
    throw err;
  }
}
