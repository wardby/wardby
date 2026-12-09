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
import type { PrismaClient } from "#prisma";
import { readPlanDocument } from "../../coding/profile.js";
import { logger } from "../logger.js";
import { documentAccess } from "../documents/access.js";
import { principalNames } from "../documents/comments.js";
import type { ReviewAction, ReviewActionHook } from "../documents/review-hooks.js";
import { groupMembers, groupStillOpen } from "../documents/alternative-group.js";
import { choiceNote } from "../documents/review.js";
import { isReviewState, isWorkLevel, superState } from "../documents/review-state.js";
import { setInputIds } from "../documents/set-inputs.js";
import { claimSetApproval } from "../documents/sets.js";
import { liveAgentWhere } from "../live-agent.js";
import { ageTimeZone, isOverdue, waitingStarts, workingDaysBetween } from "../work/waiting-age.js";
import { redactExactSecretValues } from "../secret-spans.js";
import { resolveRouter } from "./lineage.js";
import { BRIEF_EDIT_HELD_OUTCOME, isBriefShape } from "../documents/brief-handoff.js";
import { briefLiveProject } from "../documents/next-stage.js";
import { claimJob, continuedJob, countJobStart, routedIssue } from "./jobs.js";
import { routerTask, type BriefChanged } from "./task.js";
import { drainQueuedReviewJobs, reserveRouterSlot } from "./queue.js";
import {
  AWAITING_VERDICTS,
  owedVerdicts,
  SETTLE_KINDS,
  SETTLE_LEASED,
  settleVerdict,
  stillSettles,
  SUPERSEDED,
  ROUTER_GONE,
  takeSettledJobs,
  type RoutingScope,
} from "./settle.js";

const log = logger.child({ module: "review-routing" });

export type StartRouter = (input: {
  routerAgentId: string;
  task: string;
  triggeredById: string | null;
  jobId: string;
  documentIds: string[];
  /** The issue the work is linked to (work index rule 4): the router run is attributed to it. */
  workItemId?: string | null;
}) => Promise<{ runId: string } | { refused: string }>;

export interface ReviewRouterDeps {
  startRouter: StartRouter;
  /**
   * An agent's secret values: a plan set's option labels and plan paths are agent-written (an older row's label
   * was copied from its raw path), so they are redacted against the planner's values before they reach the task.
   */
  secretValues: (agentId: string) => Promise<readonly string[]>;
}

/** The deps of the hook last created, for the leader's drain of settled and queued actions (settle.ts, queue.ts). */
let routeDeps: ReviewRouterDeps | null = null;

/**
 * Starts the router runs that wait on the leader: each last verdict whose settle window has passed (settle.ts), then
 * the queued review actions (one per piece of work whose router run has ended). The scheduler leader calls it on each
 * tick; a no-op until a review router hook exists. Never throws.
 */
export async function drainQueuedRouting(db: PrismaClient, scope?: RoutingScope): Promise<number> {
  if (!routeDeps) return 0;
  await drainSettledRouting(db, routeDeps, scope);
  return drainQueuedReviewJobs(db, routeDeps.startRouter, scope);
}

/** Routes each settled last verdict as it would have been routed at once, reading its notes now. */
export async function drainSettledRouting(
  db: PrismaClient,
  deps: ReviewRouterDeps,
  scope?: RoutingScope,
): Promise<void> {
  let taken: { id: string; reviewEventId: string }[];
  try {
    taken = await takeSettledJobs(db, new Date(), scope);
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "settled review routing failed");
    return;
  }
  for (const job of taken) {
    try {
      const event = await db.documentReviewEvent.findUnique({
        where: { id: job.reviewEventId },
        select: { documentId: true, actorPrincipalId: true, actorRunId: true },
      });
      if (event) {
        await route(
          db,
          deps,
          {
            documentId: event.documentId,
            eventIds: [job.reviewEventId],
            actorId: event.actorPrincipalId,
            ...(event.actorRunId ? { actorRunId: event.actorRunId } : {}),
          },
          { settledJobId: job.id },
        );
      }
      // Not routed after all (the router is gone, say): its own outcome, never "a later action took its place".
      await db.reviewJob.updateMany({
        where: { id: job.id, outcome: SETTLE_LEASED },
        data: { outcome: ROUTER_GONE, settleUntil: null },
      });
    } catch (err) {
      await db.reviewJob
        .updateMany({ where: { id: job.id, outcome: SETTLE_LEASED }, data: { outcome: "route_failed" } })
        .catch(() => undefined);
      log.warn(
        { jobId: job.id, errorName: err instanceof Error ? err.name : typeof err },
        "settled review routing failed",
      );
    }
  }
}

export function createReviewRouterHook(deps: {
  startRouter: StartRouter;
  secretValues: ReviewRouterDeps["secretValues"];
  track?: (work: Promise<void>) => void;
}): ReviewActionHook {
  routeDeps = { startRouter: deps.startRouter, secretValues: deps.secretValues };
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

async function route(
  db: PrismaClient,
  deps: ReviewRouterDeps,
  action: ReviewAction,
  /** A last verdict whose settle window passed (drainSettledRouting): route it on its own job, as it is now. */
  opts: { settledJobId?: string } = {},
): Promise<void> {
  const settled = opts.settledJobId ?? null;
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
      actorRunId: true,
      evidence: true,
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
  // chooseOption rejects other documents of the set; rejectDocument rejects only its own.
  // A stage close (close-stage.ts) declines several documents of a set at once, but chooses nothing.
  const chose = !action.stageClosed && events.some((e) => e.kind === "rejected" && e.documentId !== doc.id);
  // An agent's close of a gate (agent_accepted) is approval-like (#721 §11).
  const approvalsOnly = !chose && kinds.every((k) => k === "approved" || k === "agent_accepted");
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
  } else if (set && !settled) {
    // Every action keeps the native set's approval current (a reopen ends it); each approval routes on its own.
    await claimSetApproval(db, { kind: "documents", setId: set.id }, action.actorId);
  }
  // A finished document's new version (reworked) is never routed: whoever asked for the rework already knows. (The
  // native set's approval above is still kept current: the document left Closed.)
  if (kinds.every((k) => k === "reworked")) return;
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
  // A group of alternatives is finished as one (#721): only the finish after which no member is Working or Waiting
  // routes, so the router hears once, with the whole group. A rework and a finish that complete it again route again.
  // A finished document that is not an option routes every time.
  // The Review tab's routing view reads the same rule (review.ts finishRoutes).
  if (!planSet && set && doc.option && kinds.every((k) => k === "finished")) {
    if (await groupStillOpen(db, { setId: set.id, option: doc.option })) return;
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
  if (!routerAgentId) return;
  // A brief finished again while the project it started still runs (#721 critic check G4): nothing is handed on, so
  // no second project forks from it, and the project runs on as it is (no stage goes on hold for the new version).
  // Its owner chose Keep, or an agent finished it; Start over stopped the project first (start-over.ts), so the
  // finish routes as a first one. Once the project ended, the finish routes as before.
  if (
    !set &&
    !planSet &&
    kinds.every((k) => k === "finished") &&
    isBriefShape({ setId: null, planSetId: null, routerAgentId: doc.routerAgentId }) &&
    (await briefLiveProject(db, doc.id)) !== null
  ) {
    // Recorded when decided (final review I2): the brief's page reads its hand-off from the earlier finish, never as
    // a finish handed to nobody, and keeps reading it after the landing is gone. No router run: nothing starts.
    await db.reviewJob.upsert({
      where: { reviewEventId: firstEventId },
      create: {
        reviewEventId: firstEventId,
        routerAgentId,
        documentId: doc.id,
        outcome: BRIEF_EDIT_HELD_OUTCOME,
      },
      update: {},
    });
    return;
  }

  const continued = await continuedJob(db, firstEventId, action.actorRunId);
  const rootJobId = continued ? (continued.rootJobId ?? continued.id) : null;
  // An action that continues a job is attributed to that job's person (spec §3.5), even when made as the owner.
  const startedById = rootJobId
    ? await agentActionStarter(db, firstEventId, rootJobId)
    : (action.actorId ?? (await agentActionStarter(db, firstEventId, null)));
  // A person's verdict on a routed document (#721): nothing starts while a reviewer still owes one on the current
  // version, and the verdict that completes them starts the router after a settle window (settle.ts), so a note
  // added right after it is read. A change of reviewers waits the same way (removing the last reviewer who owed a
  // verdict completes the others). A plan's verdicts (its approval is claimed by the plan hook) and choices route as
  // before.
  const verdictOnly =
    !planSet &&
    !chose &&
    !action.stageClosed &&
    events.every((e) => SETTLE_KINDS.includes(e.kind) && e.documentId === doc.id);
  const key = set?.id ?? doc.id;
  let job: { id: string } | null;
  if (settled) {
    // Still the decision it was: nothing but verdicts happened since on the version it was given on, and no
    // reviewer owes one again (one added meanwhile waits on its own job).
    const last = events[events.length - 1];
    if (!verdictOnly || !(await stillSettles(db, doc.id, last))) {
      await db.reviewJob.updateMany({
        where: { id: settled, outcome: SETTLE_LEASED },
        data: { outcome: SUPERSEDED, settleUntil: null },
      });
      return;
    }
    if ((await owedVerdicts(db, doc.id)) > 0) {
      await db.reviewJob.updateMany({
        where: { id: settled, outcome: SETTLE_LEASED },
        data: { outcome: AWAITING_VERDICTS, settleUntil: null },
      });
      return;
    }
    job = { id: settled };
  } else {
    job = await claimJob(db, {
      reviewEventId: firstEventId,
      documentId: set ? null : doc.id,
      setId: set?.id ?? null,
      routerAgentId,
      startedById,
      rootJobId,
    });
    if (!job) return;
    if (verdictOnly) {
      const settles = await settleVerdict(db, { jobId: job.id, documentId: doc.id, key });
      log.info(
        { jobId: job.id, routerAgentId },
        settles === "awaiting"
          ? "router waits for the reviewers who still owe a verdict"
          : "router starts after the last verdict's settle window",
      );
      return;
    }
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
      select: {
        id: true,
        option: true,
        planPath: true,
        planSetId: true,
        setId: true,
        title: true,
        reviewState: true,
        label: true,
        statusPage: true,
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    // Each with its label when it is a set's member, and its title and review state, so the router sees what is
    // still open (a design beside an approved epic, say).
    // How long each Waiting document has waited, in the router's time zone, and whether that is past its threshold.
    const waiting = rows.filter(
      (r) => !r.statusPage && isReviewState(r.reviewState) && superState(r.reviewState) === "waiting",
    );
    const starts = await waitingStarts(
      db,
      waiting.map((r) => r.id),
    );
    const ageAgents = await db.agent.findMany({
      where: liveAgentWhere({
        id: { in: [routerAgentId, set?.agentId ?? doc.agentId].filter((a): a is string => !!a) },
      }),
      select: { id: true, timezone: true, waitingThresholdDays: true },
    });
    const agentById = new Map(ageAgents.map((a) => [a.id, a]));
    const routerAgent = agentById.get(routerAgentId);
    const writerAgent = agentById.get(set?.agentId ?? doc.agentId ?? "");
    const zone = ageTimeZone(routerAgent, writerAgent);
    const now = new Date();
    const documents = documentIds.map((id) => {
      const row = byId.get(id);
      const member = row && (row.planSetId !== null || row.setId !== null);
      const since = starts.get(id);
      const days = since ? workingDaysBetween(since, now, zone) : undefined;
      return {
        id,
        label: member ? label(row.option ?? row.planPath) : null,
        ...(row ? { title: label(row.title) ?? row.title, state: row.reviewState, loopLabel: row.label } : {}),
        ...(days === undefined
          ? {}
          : { waitingDays: days, overdue: isOverdue(days, routerAgent?.waitingThresholdDays ?? null) }),
      };
    });
    const inputs = inputIds.map((id) => {
      const row = byId.get(id);
      return { id, ...(row ? { title: label(row.title) ?? row.title, state: row.reviewState } : {}) };
    });
    const chosenOption = chose ? label(doc.option ?? doc.planPath ?? null) : null;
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
      events.find((e) => (e.kind === "approved" || e.kind === "agent_accepted") && e.documentId === doc.id && e.note)
        ?.note ??
      rejectedEvents.find((e) => e.note)?.note ??
      null;
    const note = chose ? choiceWords(chosenNote, chosenOption ?? "") : (events.find((e) => e.note)?.note ?? null);
    // An agent's close names the agent (its run's agent), its level and the gate's tier (numbers from the evidence).
    const closeEvent = events.find((e) => e.kind === "agent_accepted");
    const closeEvidence =
      closeEvent &&
      typeof closeEvent.evidence === "object" &&
      closeEvent.evidence &&
      !Array.isArray(closeEvent.evidence)
        ? (closeEvent.evidence as Record<string, unknown>)
        : null;
    const closer = closeEvent?.actorRunId
      ? await db.run.findUnique({ where: { id: closeEvent.actorRunId }, select: { agent: { select: { name: true } } } })
      : null;
    const agentAccepted =
      closeEvidence && typeof closeEvidence.level === "number" && typeof closeEvidence.tier === "number"
        ? { agentName: closer?.agent.name ?? "an agent", level: closeEvidence.level, tier: closeEvidence.tier }
        : null;
    // A settled last verdict (#721): every reviewer's verdict on this version, each with its stored (redacted) note
    // as it is now, so a note added in the settle window, or another reviewer's, reaches the router. A guest is "a
    // guest", as in By.
    const verdicts = verdictOnly ? await currentVerdicts(db, doc.id, events[0].versionNumber) : undefined;
    const briefChanged = kinds.every((k) => k === "brief_changed") ? await briefChangedOf(db, events) : null;
    const task = routerTask({
      action: action.stageClosed ? "stage_closed" : chose ? "option_chosen" : events[events.length - 1].kind,
      // A plan, and a native set's group of alternatives, act as the set; a native set's other documents act on their
      // own, named with their set.
      subject:
        planSet || (set && (chose || action.stageClosed || doc.option || kinds.every(isWorkLevel)))
          ? { kind: "set", title: planSet ? `Plan ${planSet.number}` : (set?.name ?? doc.title) }
          : { kind: "document", title: doc.title },
      ...(set && !planSet && !chose && !action.stageClosed && !doc.option && !kinds.every(isWorkLevel) && set.name
        ? { setName: set.name }
        : {}),
      versions: [...new Set(events.map((e) => e.versionNumber))],
      documents,
      ...(inputs.length ? { inputs } : {}),
      ...(chosenOption ? { chosen: { option: chosenOption, rejected } } : {}),
      byName: byName ?? agentAccepted?.agentName ?? null,
      // With every verdict listed, a verdict's note is in the list; a change of reviewers keeps its own note.
      note: verdicts?.length ? (events.find((e) => e.kind === "reviewers_changed" && e.note)?.note ?? null) : note,
      builderStarted,
      ...(briefChanged ? { briefChanged } : {}),
      ...(agentAccepted ? { agentAccepted } : {}),
      ...(verdicts?.length ? { verdicts, verdictsAsOf: now } : {}),
    });
    // One router decision at a time per piece of work (queue.ts): while its router run is running, this action
    // waits, and the next router run takes every action that waited.
    const slot = await reserveRouterSlot(db, {
      jobId: job.id,
      key,
      task,
      documentIds: [...documentIds, ...inputIds],
    });
    if (slot === "queued") {
      log.info({ jobId: job.id, routerAgentId }, "router run queued behind the work's running router run");
      return;
    }
    if (slot === "gone") {
      log.info({ jobId: job.id, routerAgentId }, "router not started: its action was already decided");
      return;
    }
    const started = await deps.startRouter({
      routerAgentId,
      task,
      triggeredById: startedById,
      jobId: job.id,
      documentIds: [...documentIds, ...inputIds],
      workItemId: await routedIssue(db, { setId: set?.id ?? null, documentId: doc.id }),
    });
    await db.reviewJob.update({
      where: { id: job.id },
      data: "runId" in started ? { routerRunId: started.runId, outcome: "started" } : { outcome: started.refused },
    });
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

/** The redo facts a brief_changed event carries (documents/start-over.ts), with the brief's title and the stage's agent. */
async function briefChangedOf(
  db: PrismaClient,
  events: readonly { evidence: unknown }[],
): Promise<BriefChanged | null> {
  const e = events[events.length - 1]?.evidence;
  if (!e || typeof e !== "object" || Array.isArray(e)) return null;
  const { briefId, version, stage, stageSetId } = e as Record<string, unknown>;
  if (typeof briefId !== "string" || typeof version !== "number") return null;
  const brief = await db.document.findUnique({ where: { id: briefId }, select: { title: true } });
  if (!brief) return null;
  const set =
    typeof stageSetId === "string"
      ? await db.documentSet.findUnique({ where: { id: stageSetId }, select: { agent: { select: { name: true } } } })
      : null;
  return {
    id: briefId,
    title: brief.title,
    version,
    stage:
      typeof stage === "string" && typeof stageSetId === "string"
        ? { label: stage, setId: stageSetId, agentName: set?.agent?.name ?? null }
        : null,
  };
}

/** Every reviewer's verdict on `version` of the document, oldest first, with its stored note. */
async function currentVerdicts(
  db: PrismaClient,
  documentId: string,
  version: number,
): Promise<{ name: string; verdict: "approved" | "changes_requested"; note: string | null }[]> {
  const rows = await db.documentReviewer.findMany({
    where: {
      documentId,
      versionNumber: version,
      verdict: { in: ["approved", "changes_requested"] },
      verdictAt: { not: null },
    },
    orderBy: [{ verdictAt: "asc" }, { id: "asc" }],
    select: { principalId: true, verdict: true, note: true },
  });
  const names = await principalNames(
    db,
    rows.flatMap((r) => (r.principalId ? [r.principalId] : [])),
  );
  return rows.map((r) => ({
    name: r.principalId ? (names.get(r.principalId) ?? "a reviewer") : "a guest",
    verdict: r.verdict === "approved" ? "approved" : "changes_requested",
    note: r.note,
  }));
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
    where: { ...inSet, kind: { not: "archived" } },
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
