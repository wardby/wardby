/**
 * A finished brief's hand-off to its router (#721 proposal 1), the one rule every surface reads: the review panel and
 * MCP get_document (review.ts), the lists' state labels (state-facts.ts), Waiting for me and the project strip
 * (work/briefs.ts, work/projects.ts).
 *
 * A brief is a document outside any set and plan with a router to hand to. Its hand-off is the review job of its
 * newest `finished` event: the router's run, the agents that run started (Run.parentRunId), and the first set those
 * agents (or their own sub-runs) wrote a version into: that set is the brief's first stage. The same link, read the
 * other way, gives a set its brief (briefsOfSets): a set's creating run traced to its root run, whose job is on a brief.
 *
 * Ids, agent names, stage labels and times only: no run text, task text or document text is read here.
 */
import type { PrismaClient } from "#prisma";
import { liveAgentWhere } from "../live-agent.js";
import { briefLiveProject } from "./next-stage.js";
import type { NothingReason } from "../work/started-nothing-words.js";
import { briefFeatureName } from "../work/state.js";

/** How long a finish with no job yet still reads as "handed to its router" (the hook writes the job after commit). */

/** The outcome of a brief's finish its own edit held (#721 R8-4, final review I2): no router ran; nothing was handed. */
export const BRIEF_EDIT_HELD_OUTCOME = "brief_edit_held";
export const HANDOFF_FRESH_MS = 2 * 60_000;

/** Job outcomes that mean the router has not decided yet. */
const PENDING = new Set(["starting", "queued", "settling", "combined"]);
/** Run statuses that mean the router's run is still going. */
const RUNNING = new Set(["pending", "running"]);

export interface BriefHandoff {
  /** The router's name, and its agent id (for its secret values). */
  router: string;
  routerAgentId: string;
  /** The router run that took the finish (MCP names it so get_run can show what it did); null before it starts. */
  routerRunId: string | null;
  /** The first stage started from the brief: its set and stage label (null when that set has none). */
  started: { setId: string; stage: string | null } | null;
  /** An agent the router started, before it has written anything (or into a set with no stage label). */
  agent: { name: string; startedAt: Date } | null;
  /**
   * The first agent the router's run started, whatever it has written since (#721 X3): who the too-late line names
   * once the hand-off can no longer be taken back. Null while the router has started none.
   */
  firstAgent: string | null;
  /** The router's run ended having started no agent: something the brief's owner is asked about. */
  nothing: boolean;
  /** With `nothing`, why (#721 R16 4.1): enumerated from the run's status, its steps and the owner's projects. */
  nothingReason?: NothingReason;
  /**
   * The router's run, or a run it started (or one of theirs), is still going (#721 R16 P8): Stop the work… is offered
   * for as long as there is work to stop, not only until the first version is written.
   */
  going?: true;
  /** The finish event this hand-off is for. */
  finishedEventId: string;
  /**
   * The project it started has ended (#721 R7-3), as Projects reads it: set by the review view for a viewer who can
   * see that project, so the brief reads Done like every other page of it. Absent otherwise.
   */
  projectDone?: true;
  /** How it ended, in the project page's words (strip.ts stripEndText), when projectDone (#721 R15 1.3). */
  projectEnd?: string;
  /** How it ended, as a kind (stripEndText `kind`): the sentence and colour read this, never the words. */
  projectEndKind?: "done" | "stopped" | "ended";
  /** Who stopped it and why, as the project page says it (state.ts stoppedByText), when projectDone (#721 R15 1.8). */
  projectStop?: string;
  /**
   * The newest finish redid a stage (start-over.ts): its label, the brief version it is built from, and whether it is
   * still being built (no new copy of it yet). The hand-off itself stays the earlier finish's.
   */
  redone?: { stage: string; version: number; building: boolean };
}

type Brief = { id: string; reviewState: string; setId: string | null; planSetId?: string | null };

/** Whether a document is a brief (proposal 1): outside any set and plan, with a router to hand to. */
export const isBriefShape = (d: {
  setId: string | null;
  planSetId: string | null;
  routerAgentId: string | null;
  statusPage?: boolean;
}): boolean => d.setId === null && d.planSetId === null && d.routerAgentId !== null && d.statusPage !== true;

/**
 * The hand-off of each finished brief among `docs`, by document id. A brief with no job for its newest finish is
 * handed to its own router only while that finish is fresh (HANDOFF_FRESH_MS); a refused job is no hand-off.
 */
export async function briefHandoffs(
  db: PrismaClient,
  docs: readonly Brief[],
  now: Date = new Date(),
): Promise<Map<string, BriefHandoff>> {
  const out = new Map<string, BriefHandoff>();
  const finished = docs.filter((d) => d.reviewState === "finished" && d.setId === null && !d.planSetId);
  if (finished.length === 0) return out;
  const ids = finished.map((d) => d.id);
  const [rows, events] = await Promise.all([
    db.document.findMany({
      where: { id: { in: ids }, setId: null, planSetId: null },
      select: { id: true, routerAgentId: true },
    }),
    db.documentReviewEvent.findMany({
      where: { documentId: { in: ids }, kind: "finished" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true, documentId: true, createdAt: true, versionNumber: true },
    }),
  ]);
  const routerOfDoc = new Map(rows.map((r) => [r.id, r.routerAgentId]));
  const lastFinish = new Map<string, { id: string; createdAt: Date; versionNumber: number }>();
  for (const e of events) if (!lastFinish.has(e.documentId)) lastFinish.set(e.documentId, e);
  // Every finish's job: a finish that handed nothing on (an edit that landed on a running project, #721 R8-4) leaves
  // the brief with the hand-off of the finish before it.
  const eventIds = events.map((e) => e.id);
  const jobs = eventIds.length
    ? await db.reviewJob.findMany({
        where: { reviewEventId: { in: eventIds } },
        select: { reviewEventId: true, outcome: true, routerRunId: true, routerAgentId: true, combinedIntoId: true },
      })
    : [];
  const combined = [...new Set(jobs.flatMap((j) => (j.combinedIntoId ? [j.combinedIntoId] : [])))];
  const intoRun = new Map(
    combined.length
      ? (await db.reviewJob.findMany({ where: { id: { in: combined } }, select: { id: true, routerRunId: true } })).map(
          (j) => [j.id, j.routerRunId],
        )
      : [],
  );
  const jobOf = new Map(
    jobs.map((j) => [
      j.reviewEventId,
      { ...j, runId: j.routerRunId ?? (j.combinedIntoId ? (intoRun.get(j.combinedIntoId) ?? null) : null) },
    ]),
  );
  const runIds = [...new Set([...jobOf.values()].flatMap((j) => (j.runId ? [j.runId] : [])))];
  const routerIds = [
    ...new Set([
      ...jobs.map((j) => j.routerAgentId),
      ...[...routerOfDoc.values()].filter((x): x is string => x !== null),
    ]),
  ];
  const [routerRuns, children, routers] = await Promise.all([
    runIds.length
      ? db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, status: true } })
      : Promise.resolve([]),
    runIds.length
      ? db.run.findMany({
          where: { parentRunId: { in: runIds } },
          orderBy: [{ startedAt: "asc" }, { id: "asc" }],
          select: { id: true, parentRunId: true, startedAt: true, status: true, agent: { select: { name: true } } },
        })
      : Promise.resolve([]),
    routerIds.length
      ? db.agent.findMany({ where: liveAgentWhere({ id: { in: routerIds } }), select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);
  const statusOf = new Map(routerRuns.map((r) => [r.id, r.status]));
  const routerName = new Map(routers.map((a) => [a.id, a.name]));
  // What the started agents (and their own sub-runs) wrote: the first set is the brief's first stage.
  const childIds = children.map((c) => c.id);
  const grandchildren = childIds.length
    ? await db.run.findMany({
        where: { parentRunId: { in: childIds } },
        select: { id: true, parentRunId: true, status: true },
      })
    : [];
  const routerRunOf = new Map<string, string>([
    ...children.map((c) => [c.id, c.parentRunId!] as const),
    ...grandchildren.map((g) => [g.id, children.find((c) => c.id === g.parentRunId)!.parentRunId!] as const),
  ]);
  const versions = routerRunOf.size
    ? await db.documentVersion.findMany({
        where: { runId: { in: [...routerRunOf.keys()] }, document: { setId: { not: null } } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { runId: true, document: { select: { setId: true, set: { select: { stage: true } } } } },
      })
    : [];
  const firstSetOf = new Map<string, { setId: string; stage: string | null }>();
  for (const v of versions) {
    const run = v.runId ? routerRunOf.get(v.runId) : undefined;
    if (!run || firstSetOf.has(run) || !v.document.setId) continue;
    firstSetOf.set(run, { setId: v.document.setId, stage: v.document.set?.stage ?? null });
  }

  for (const d of finished) {
    if (!routerOfDoc.has(d.id)) continue; // in a set or plan after all
    let finish = lastFinish.get(d.id);
    if (!finish) continue;
    // A finish held by its own edit (final review I2, BRIEF_EDIT_HELD_OUTCOME) handed nothing on: the brief's
    // hand-off is the newest finish that was handed. An unrecorded finish whose edit lands now reads the same.
    const handed = (id: string) => jobOf.has(id) && jobOf.get(id)!.outcome !== BRIEF_EDIT_HELD_OUTCOME;
    // Kept beside a running project (critic check G4): the hook will record it held; until then it reads the same.
    if (
      !handed(finish.id) &&
      (jobOf.has(finish.id) ||
        (events.some((e) => e.documentId === d.id && handed(e.id)) && (await briefLiveProject(db, d.id)) !== null))
    ) {
      const earlier = events.find((e) => e.documentId === d.id && handed(e.id));
      if (earlier) finish = earlier;
    }
    const job = jobOf.get(finish.id);
    if (!job) {
      const own = routerOfDoc.get(d.id);
      const name = own ? routerName.get(own) : undefined;
      if (own && name && now.getTime() - finish.createdAt.getTime() < HANDOFF_FRESH_MS) {
        out.set(d.id, base(name, own, null, finish.id));
      }
      continue;
    }
    const name = routerName.get(job.routerAgentId);
    if (!name) continue;
    const pending = job.outcome === null || PENDING.has(job.outcome);
    // A refusal before any run (#721 R16 4.1): nothing started, said with its reason, never a brief that just reads
    // Finished. Other outcomes (a hold, parked work) are said by their own lines.
    const refusal = pending ? undefined : REFUSED_HANDOFF[job.outcome ?? ""];
    if (refusal) {
      out.set(d.id, { ...base(name, job.routerAgentId, job.runId, finish.id), nothing: true, nothingReason: refusal });
      continue;
    }
    if (!pending && job.outcome !== "started") continue; // nothing was handed
    const h = base(name, job.routerAgentId, job.runId, finish.id);
    const kids = job.runId ? children.filter((c) => c.parentRunId === job.runId) : [];
    if (job.runId) {
      const kidIds = new Set(kids.map((k) => k.id));
      if (
        RUNNING.has(statusOf.get(job.runId) ?? "") ||
        kids.some((k) => RUNNING.has(k.status)) ||
        grandchildren.some((g) => g.parentRunId !== null && kidIds.has(g.parentRunId) && RUNNING.has(g.status))
      )
        h.going = true;
    }
    if (job.runId && kids.length > 0) {
      h.firstAgent = kids[0].agent.name;
      h.started = firstSetOf.get(job.runId) ?? null;
      if (!h.started || h.started.stage === null) h.agent = { name: kids[0].agent.name, startedAt: kids[0].startedAt };
    } else if (!pending && job.runId && !RUNNING.has(statusOf.get(job.runId) ?? "")) {
      h.nothing = true;
      h.nothingReason = await nothingReasonOf(db, { briefId: d.id, runId: job.runId, status: statusOf.get(job.runId) });
    }
    out.set(d.id, h);
  }
  await addRedone(db, out, lastFinish, jobOf);
  return out;
}

/** Job outcomes of a hand-off refused before its router's run started, and how each reads (#721 R16 4.1). */
const REFUSED_HANDOFF: Record<string, NothingReason> = {
  run_refused: { kind: "refused" },
  run_failed: { kind: "run_failed" },
  route_failed: { kind: "run_failed" },
  review_router_invalid: { kind: "not_a_router" },
};

/** Run statuses of a router run that ended without finishing its work. */
const FAILED = new Set(["failed", "refused", "lost"]);

/**
 * Why a router run on a brief started nothing (#721 R16 4.1), from facts only, never its text: the run's status; a
 * start of another agent it tried that was refused (a run step's tool name and status, never its input or output);
 * another brief of the same owner and feature name whose work started (the router saw the project already exists);
 * else it chose to start nothing.
 */
export async function nothingReasonOf(
  db: PrismaClient,
  input: { briefId: string; runId: string; status: string | undefined },
): Promise<NothingReason> {
  if (input.status === "budget_exhausted") return { kind: "budget" };
  if (input.status === "cancelled") return { kind: "stopped" };
  if (input.status && FAILED.has(input.status)) return { kind: "run_failed" };
  const refused = await db.runStep.findFirst({
    where: {
      runId: input.runId,
      kind: "tool",
      status: "error",
      OR: [{ tool: { startsWith: "delegate_to_" } }, { tool: { endsWith: "trigger_agent" } }],
    },
    select: { id: true },
  });
  if (refused) return { kind: "start_refused" };
  const brief = await db.document.findUnique({ where: { id: input.briefId }, select: { title: true, ownerId: true } });
  if (brief?.ownerId) {
    const name = briefFeatureName(brief.title).trim().toLowerCase();
    const others = (
      await db.document.findMany({
        where: {
          ownerId: brief.ownerId,
          id: { not: input.briefId },
          setId: null,
          planSetId: null,
          routerAgentId: { not: null },
          reviewState: { not: "archived" },
        },
        select: { id: true, title: true },
      })
    ).filter((o) => briefFeatureName(o.title).trim().toLowerCase() === name);
    if (others.length) {
      const jobs = await db.reviewJob.findMany({
        where: { documentId: { in: others.map((o) => o.id) }, routerRunId: { not: null } },
        select: { documentId: true, routerRunId: true },
      });
      const started = jobs.length
        ? await db.run.findFirst({
            where: { parentRunId: { in: jobs.map((j) => j.routerRunId as string) } },
            select: { parentRunId: true },
          })
        : null;
      const twin = started
        ? others.find((o) => jobs.some((j) => j.documentId === o.id && j.routerRunId === started.parentRunId))
        : null;
      if (twin) return { kind: "name_taken", name: briefFeatureName(twin.title) };
    }
  }
  return { kind: "chose_nothing" };
}

/**
 * Marks each hand-off whose brief's newest finish redid a stage (a held finish with a brief_changed event at its
 * version, start-over.ts): the state line names that stage rather than only the first one.
 */
async function addRedone(
  db: PrismaClient,
  out: Map<string, BriefHandoff>,
  lastFinish: ReadonlyMap<string, { id: string; createdAt: Date; versionNumber: number }>,
  jobOf: ReadonlyMap<string, { outcome: string | null }>,
): Promise<void> {
  const held = [...out.keys()].flatMap((id) => {
    const f = lastFinish.get(id);
    return f && jobOf.get(f.id)?.outcome === BRIEF_EDIT_HELD_OUTCOME ? [{ ...f, briefId: id }] : [];
  });
  if (held.length === 0) return;
  const since = new Date(Math.min(...held.map((f) => f.createdAt.getTime())));
  const asked = await db.documentReviewEvent.findMany({
    where: { kind: "brief_changed", createdAt: { gte: since } },
    select: { evidence: true },
  });
  for (const f of held) {
    const e = asked
      .map((a) => a.evidence as Record<string, unknown> | null)
      .find((x) => x?.briefId === f.briefId && x.version === f.versionNumber && typeof x.stage === "string");
    if (!e) continue;
    const live = await briefLiveProject(db, f.briefId);
    out.get(f.briefId)!.redone = {
      stage: e.stage as string,
      version: f.versionNumber,
      building: live?.rebuilding ?? false,
    };
  }
}

const base = (router: string, routerAgentId: string, routerRunId: string | null, finishedEventId: string) =>
  ({
    router,
    routerAgentId,
    routerRunId,
    started: null,
    agent: null,
    firstAgent: null,
    nothing: false,
    finishedEventId,
  }) as BriefHandoff;

/**
 * The brief each set was started from (the reverse of briefHandoffs' link): the set's root run (earlier-sets.ts
 * rootRunsOfSets, passed in as `rootOf`) is the run of a job on a brief. Sets with none are left out.
 */
export async function briefsOfRootRuns(
  db: PrismaClient,
  rootOf: ReadonlyMap<string, string>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const roots = [...new Set(rootOf.values())];
  if (roots.length === 0) return out;
  const jobs = await db.reviewJob.findMany({
    where: { routerRunId: { in: roots }, setId: null, documentId: { not: null } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { routerRunId: true, documentId: true },
  });
  const docIds = [...new Set(jobs.map((j) => j.documentId as string))];
  const briefs = new Set(
    docIds.length
      ? (
          await db.document.findMany({
            where: { id: { in: docIds }, setId: null, planSetId: null, routerAgentId: { not: null } },
            select: { id: true },
          })
        ).map((d) => d.id)
      : [],
  );
  const briefOfRun = new Map<string, string>();
  for (const j of jobs) {
    if (j.routerRunId && j.documentId && briefs.has(j.documentId) && !briefOfRun.has(j.routerRunId))
      briefOfRun.set(j.routerRunId, j.documentId);
  }
  for (const [setId, root] of rootOf) {
    const brief = briefOfRun.get(root);
    if (brief) out.set(setId, brief);
  }
  return out;
}
