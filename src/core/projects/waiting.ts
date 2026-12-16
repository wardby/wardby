/**
 * Telling who has it (docs/states.md "Telling who has it"): when work starts waiting on a person, a `waiting_for_me`
 * event is recorded for them, and their subscriptions (by default a direct message) deliver it.
 *
 * Who it waits on is the state model's one rule (states/model.ts waitsOn, Facts.holderIds): a reviewer who owes a
 * verdict on the current version, or the owner when the owner has it (a draft nobody is writing, a failed run, a
 * choice, a router waiting on a reason, a parked project's date passing, an issue to confirm). An agent or the router
 * never matches a person. A team that owns the project (or is asked to review) tells each of its members.
 *
 * Rules:
 * - One event per person, document version and state with its markers (the dedupe key): a project change that leaves
 *   the wait as it was tells nobody again; a new version sent for review tells the reviewers who owe a verdict again.
 * - Checked after a change, never inside it: the project change bus (every write that changes what a project shows),
 *   a run ending (a writer that stopped without sending leaves the owner holding the draft), and a sweep for parked
 *   projects whose date passed (nothing writes when a date passes).
 * - Best effort: an error is logged by name only and never reaches the write that caused it.
 * - The payload carries ids, the stage's name, the document's title and the state model's words only. A router's
 *   waiting reason is part of the label and is stored redacted when the router gives it.
 */
import type { PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { loadSetStages, type LoadedStage, type StateDb } from "../states/load.js";
import { stageView } from "../states/model.js";
import { stageWords } from "../states/words.js";
import { setLabel } from "../work/loader.js";
import {
  dedupeKeys,
  emitWorkflowEvent,
  workflowEventsOn,
  type WaitingAction,
  type WaitingForMePayload,
} from "../workflow-events.js";

const log = logger.child({ module: "waiting-for-me" });

const errorName = (err: unknown) => (err instanceof Error ? err.name : typeof err);

export type WaitingDb = StateDb & Pick<PrismaClient, "project" | "team" | "document">;

/** One person a stage waits on, and what to tell them. */
export interface WaitingNotice {
  principalId: string;
  documentId: string;
  version: number;
  /** The state's code and its markers, for the dedupe key ("in_review", "being_written+run_failed"). */
  stateKey: string;
  stageLabel: string;
  label: string;
  action: WaitingAction;
  path: string;
}

/**
 * Who a loaded stage waits on, by id, and what each is asked (no reads: tests drive it directly). Holder ids that are
 * not people (an agent or router by name, a guest) are passed through; the caller keeps only principals.
 */
export function waitingNotices(loaded: LoadedStage, now: Date = new Date()): WaitingNotice[] {
  const view = stageView(loaded.facts, now);
  if (view.facts.done || view.facts.holderIds.length === 0) return [];
  const words = stageWords(loaded.label, view, now);
  const counted = loaded.facts.counted;
  const about = counted[0];
  if (!about) return [];
  const parked = loaded.facts.markers.parked;
  const stateKey = [
    words.mcp.code,
    ...words.mcp.markers,
    // A new park date is a new wait for the owner.
    ...(parked?.until ? [`until-${parked.until.toISOString()}`] : []),
  ].join("+");
  const ownerId = loaded.facts.owner.id;
  const out: WaitingNotice[] = [];
  for (const id of view.facts.holderIds) {
    // In review, a reviewer is told about the first counted document they owe a verdict on. The owner holding it for
    // a marker (a parked date that passed, an issue to confirm) is asked to open the work, even if they also review.
    const forMarker = id === ownerId && (parked !== null || loaded.facts.markers.issueToConfirm !== null);
    const owed =
      view.state === "in_review" && !forMarker
        ? counted.find((d) => d.reviewState === "in_review" && d.reviewers.some((r) => r.id === id && !r.verdict))
        : undefined;
    const doc = owed ?? about;
    const base = { principalId: id, documentId: doc.id, version: doc.version, stateKey, stageLabel: loaded.label };
    if (owed) {
      out.push({ ...base, label: words.label, action: "Open to review", path: `/d/${doc.id}?tab=review` });
    } else if (view.state === "choosing") {
      out.push({ ...base, label: words.label, action: "Choose…", path: `/d/${doc.id}?step=choose` });
    } else {
      out.push({ ...base, label: words.label, action: "Open", path: `/d/${doc.id}` });
    }
  }
  return out;
}

/** The people a holder id stands for: a person, or a shared team's members; anything else (an agent's name) none. */
export async function peopleOf(db: WaitingDb, ids: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const [principals, teams] = await Promise.all([
    db.principal.findMany({ where: { id: { in: [...ids] } }, select: { id: true } }),
    db.team.findMany({
      where: { principalId: { in: [...ids] } },
      select: { principalId: true, personal: true, members: { select: { principalId: true } } },
    }),
  ]);
  const teamOf = new Map(teams.map((t) => [t.principalId, t]));
  for (const p of principals) {
    const team = teamOf.get(p.id);
    out.set(p.id, team && !team.personal ? team.members.map((m) => m.principalId) : [p.id]);
  }
  return out;
}

/**
 * Records a waiting_for_me event for each person the project's open stages wait on. Never throws. Returns how many
 * events it asked the recorder for: one already sent (same dedupe key) is counted too, and recorded once.
 */
export async function notifyWaiting(db: WaitingDb, projectId: string, now: Date = new Date()): Promise<number> {
  if (!workflowEventsOn()) return 0;
  try {
    const project = await db.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        state: true,
        routerAgentId: true,
        workItem: { select: { provider: true, key: true, title: true } },
        stages: { orderBy: { position: "asc" }, select: { setId: true, label: true } },
      },
    });
    // A done or ended project waits on nobody.
    if (!project || project.state === "done" || project.state === "ended") return 0;
    const setIds = project.stages.flatMap((s) => (s.setId ? [s.setId] : []));
    const loaded = await loadSetStages(db, setIds);
    const notices = setIds.flatMap((id) => {
      const stage = loaded.get(id);
      return stage ? waitingNotices(stage, now) : [];
    });
    if (notices.length === 0) return 0;
    const people = await peopleOf(db, [...new Set(notices.map((n) => n.principalId))]);
    const docs = await db.document.findMany({
      where: { id: { in: [...new Set(notices.map((n) => n.documentId))] } },
      select: { id: true, title: true },
    });
    const titleOf = new Map(docs.map((d) => [d.id, d.title]));
    const projectName = await projectNameOf(db, project, setIds[0]);
    let sent = 0;
    for (const n of notices) {
      for (const principalId of people.get(n.principalId) ?? []) {
        const payload: WaitingForMePayload = {
          kind: "waiting_for_me",
          principalId,
          documentId: n.documentId,
          projectId: project.id,
          projectName,
          routerAgentId: project.routerAgentId,
          stageLabel: n.stageLabel,
          documentTitle: titleOf.get(n.documentId) ?? n.stageLabel,
          label: n.label,
          action: n.action,
          path: n.path,
        };
        await emitWorkflowEvent({
          dedupeKey: dedupeKeys.waitingForMe(principalId, n.documentId, n.version, n.stateKey),
          payload,
          ...(project.workItem ? { workItem: { provider: project.workItem.provider, key: project.workItem.key } } : {}),
        });
        sent++;
      }
    }
    return sent;
  } catch (err) {
    log.warn({ errorName: errorName(err), projectId }, "could not check who the project waits on");
    return 0;
  }
}

/** The project's name as its page shows it: its issue's title, else its first stage's set's name (work/projects.ts). */
async function projectNameOf(
  db: WaitingDb,
  project: { workItem: { key: string; title: string | null } | null; stages: { label: string }[] },
  firstSetId: string | undefined,
): Promise<string> {
  if (project.workItem) return project.workItem.title ?? project.workItem.key;
  if (firstSetId) {
    const set = await db.documentSet.findUnique({
      where: { id: firstSetId },
      select: {
        name: true,
        planSet: { select: { number: true } },
        documents: { orderBy: { createdAt: "asc" }, take: 1, select: { title: true } },
      },
    });
    const first = set?.documents[0]?.title;
    if (set && first !== undefined) return setLabel({ name: set.name, planNumber: set.planSet?.number ?? null }, first);
  }
  return project.stages[0]?.label ?? "Project";
}

/** How many parked projects one sweep reads at a time. */
export const SWEEP_BATCH = 500;

export interface SweepOptions {
  now?: Date;
  /** Only dates after this one: the last sweep's time, so a project whose date passed long ago is not read again. */
  since: Date;
  batch?: number;
  /** For tests: what checking one project does. */
  notify?: (db: WaitingDb, projectId: string, now: Date) => Promise<number>;
}

/**
 * Parked projects whose date passed since the last sweep, oldest date first, read in batches until none are left: each
 * is checked again (the dedupe key keeps it to one message per date). A project stays parked after its date, so the
 * window is what keeps each sweep small.
 */
export async function sweepParkedDue(db: WaitingDb, o: SweepOptions): Promise<number> {
  if (!workflowEventsOn()) return 0;
  const now = o.now ?? new Date();
  const batch = o.batch ?? SWEEP_BATCH;
  const notify = o.notify ?? notifyWaiting;
  let sent = 0;
  let cursor: string | undefined;
  try {
    for (;;) {
      const due = await db.project.findMany({
        where: { state: "parked", parkedUntil: { gt: o.since, lte: now } },
        orderBy: [{ parkedUntil: "asc" }, { id: "asc" }],
        select: { id: true },
        take: batch,
        ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      });
      for (const p of due) sent += await notify(db, p.id, now);
      if (due.length < batch) return sent;
      cursor = due[due.length - 1].id;
    }
  } catch (err) {
    log.warn({ errorName: errorName(err) }, "could not sweep parked projects");
    return sent;
  }
}

export interface WaitingNotifierDeps {
  db: WaitingDb;
  /** The project change bus: a project to check. */
  projects?: { subscribe(listener: (event: { projectId: string }) => void): () => void };
  /** The run bus: a run that ended may leave its stage waiting on its owner. */
  runs?: {
    subscribe(listener: (event: { kind: string; runId: string; finishedAt?: string | null }) => void): () => void;
  };
  /** The projects a run works for (web/project-follow.ts projectsOfRun). */
  projectsOfRun?: (runId: string) => Promise<string[]>;
  /** How long to gather changes to one project before checking it. */
  settleMs?: number;
  /** How often to sweep parked projects. */
  sweepMs?: number;
  /** How far back the first sweep looks for passed dates (a server that was down meanwhile). */
  firstSweepBackMs?: number;
  /** For tests: what the settle step and the sweep call. */
  notify?: (db: WaitingDb, projectId: string) => Promise<number>;
  sweep?: (db: WaitingDb, o: SweepOptions) => Promise<number>;
  now?: () => Date;
}

/** Starts checking projects after their changes; returns a stop function (process shutdown). */
export function startWaitingNotifier(deps: WaitingNotifierDeps): () => void {
  const settleMs = deps.settleMs ?? 2_000;
  const notify = deps.notify ?? ((db: WaitingDb, id: string) => notifyWaiting(db, id));
  const sweepOnce = deps.sweep ?? sweepParkedDue;
  const now = deps.now ?? (() => new Date());
  const pending = new Map<string, NodeJS.Timeout>();
  const check = (projectId: string) => {
    if (pending.has(projectId)) return;
    const t = setTimeout(() => {
      pending.delete(projectId);
      void notify(deps.db, projectId);
    }, settleMs);
    t.unref?.();
    pending.set(projectId, t);
  };
  const stops: (() => void)[] = [];
  if (deps.projects) stops.push(deps.projects.subscribe((e) => check(e.projectId)));
  if (deps.runs && deps.projectsOfRun) {
    const of = deps.projectsOfRun;
    stops.push(
      deps.runs.subscribe((e) => {
        if (e.kind !== "run" || !e.finishedAt) return;
        of(e.runId).then(
          (ids) => ids.forEach(check),
          (err: unknown) => log.warn({ errorName: errorName(err) }, "could not find a finished run's projects"),
        );
      }),
    );
  }
  let since = new Date(now().getTime() - (deps.firstSweepBackMs ?? 24 * 60 * 60_000));
  const sweep = setInterval(
    () => {
      const at = now();
      const from = since;
      since = at;
      void sweepOnce(deps.db, { now: at, since: from });
    },
    deps.sweepMs ?? 5 * 60_000,
  );
  sweep.unref?.();
  return () => {
    for (const stop of stops) stop();
    clearInterval(sweep);
    for (const t of pending.values()) clearTimeout(t);
    pending.clear();
  };
}
