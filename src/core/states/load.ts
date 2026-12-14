/**
 * Loads a set's stage facts from the database for the state model (model.ts). A set in a stage reads its project's
 * stored facts; a set in no project, or a document in no set, reads as a loose stage, done once approved. Only names,
 * titles, states and counts leave here, and an ended project's reason (redacted by exact value before it was
 * stored, projects/actions.ts): no document text, notes or run output.
 */
import type { PrismaClient } from "#prisma";
import { principalNames } from "../documents/comments.js";
import { LIVE_AGENT } from "../live-agent.js";
import { stageView, type DocumentFacts, type ProjectState, type StageFacts, type StageShape } from "./model.js";

export interface LoadedStage {
  /** The set's id; for a document in no set (loadDocumentStages), the document's id. */
  setId: string;
  stageId: string | null;
  projectId: string | null;
  label: string;
  facts: StageFacts;
}

type RunStatus = NonNullable<DocumentFacts["run"]>["status"];
interface RunRow {
  id: string;
  status: string;
  startedAt: Date;
  agentId: string;
  agent: { name: string };
}

/** What the loader reads: a client or a transaction (projects/parent.ts reads a stage's state inside one). */
export type StateDb = Pick<
  PrismaClient,
  | "documentSet"
  | "document"
  | "documentVersion"
  | "reviewJob"
  | "documentReviewEvent"
  | "commentThread"
  | "run"
  | "principal"
  | "principalProfile"
  | "hostIdentity"
>;

const LIVE_STATUSES = ["pending", "running"] as const;
const LIVE = new Set<string>(LIVE_STATUSES);
const asStatus = (s: string): RunStatus => (s === "pending" || s === "running" || s === "failed" ? s : "succeeded");
const newest = (rows: RunRow[]) =>
  rows.reduce<RunRow | undefined>((a, r) => (!a || r.startedAt > a.startedAt ? r : a), undefined);

/** The stage facts for each set, keyed by set id. Sets that do not exist are absent. */
export async function loadSetStages(
  db: StateDb,
  setIds: string[],
  options: { approvals?: boolean } = {},
): Promise<Map<string, LoadedStage>> {
  const out = new Map<string, LoadedStage>();
  if (setIds.length === 0) return out;
  const sets = await db.documentSet.findMany({
    where: { id: { in: setIds } },
    select: {
      id: true,
      name: true,
      ownedName: true,
      ownerId: true,
      routerAgent: { select: { name: true } },
      workIssueLinks: {
        where: { detachedAt: null, pending: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, workItem: { select: { key: true } } },
      },
      stage: {
        select: {
          id: true,
          label: true,
          shape: true,
          outcome: true,
          currentDocumentId: true,
          chosenDocumentId: true,
          nextStage: { select: { label: true } },
          updateAt: true,
          waitAt: true,
          waitReason: true,
          updateFrom: {
            select: {
              label: true,
              setId: true,
              // Its counted document's version, as loadSetStages counts it: the stage's current document (an options
              // stage's overview, never its chosen option), else the newest live top-level document of its set.
              currentDocument: { select: { currentVersion: { select: { number: true } } } },
              set: {
                select: {
                  documents: {
                    where: { partOfId: null, reviewState: { not: "archived" } },
                    orderBy: { createdAt: "desc" },
                    take: 1,
                    select: { currentVersion: { select: { number: true } } },
                  },
                },
              },
            },
          },
          project: {
            select: {
              id: true,
              ownerId: true,
              state: true,
              parkedUntil: true,
              parkedById: true,
              endedById: true,
              endKind: true,
              endReason: true,
              workItem: { select: { key: true } },
              routerAgent: { select: { name: true } },
              children: { select: { state: true } },
            },
          },
        },
      },
      documents: {
        select: {
          id: true,
          title: true,
          reviewState: true,
          agentId: true,
          updatedAt: true,
          partOfId: true,
          removedFromPlan: true,
          option: true,
          planSetId: true,
          currentVersion: { select: { id: true, number: true } },
          reviewers: {
            select: { id: true, principalId: true, guestId: true, verdict: true, versionNumber: true },
            // In the order they were asked (docs/states.md's names lists).
            orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  const docIds = sets.flatMap((s) => s.documents.map((d) => d.id));
  const versionIds = sets.flatMap((s) => s.documents.flatMap((d) => (d.currentVersion ? [d.currentVersion.id] : [])));
  // A stage with the Update marker: the earlier stage's set, whose router runs may start an agent on this one.
  const earlierOf = new Map<string, { setId: string; since: Date }>();
  for (const s of sets) {
    const from = s.stage?.updateFrom;
    if (from?.setId && s.stage?.updateAt) earlierOf.set(s.id, { setId: from.setId, since: s.stage.updateAt });
  }
  // An earlier stage read only for its own counted documents (earlierApprovals) needs no approvals of its own.
  const approvedOf = options.approvals === false ? new Map<string, Date>() : await earlierApprovals(db, earlierOf);
  // Only a run started under the earlier stage's router after its new version was approved may update this stage
  // (docs/states.md step 3): before that, a run there (its own revision, by the same agent) is the earlier stage's.
  const updatersOf = new Map<string, { setId: string; since: Date }>();
  for (const [setId, e] of earlierOf) {
    const at = approvedOf.get(setId);
    if (at) updatersOf.set(setId, { setId: e.setId, since: at });
  }
  const [runsOfDoc, forcedOf, threadsOf] = await Promise.all([
    writerRuns(db, docIds, setIds, updatersOf),
    forcedApprovals(db, docIds),
    openThreads(db, versionIds),
  ]);
  const people = new Set<string>();
  for (const f of forcedOf.values()) if (f.byId) people.add(f.byId);
  for (const s of sets) {
    const ownerId = s.stage?.project.ownerId ?? s.ownerId;
    if (ownerId) people.add(ownerId);
    if (s.stage?.project.parkedById) people.add(s.stage.project.parkedById);
    if (s.stage?.project.endedById) people.add(s.stage.project.endedById);
    for (const d of s.documents) for (const r of d.reviewers) if (r.principalId) people.add(r.principalId);
  }
  const names = await principalNames(db, [...people]);
  const nameOf = (id: string | null | undefined) => (id ? (names.get(id) ?? "someone") : "someone");

  for (const s of sets) {
    const docs = s.documents.map((d) => ({
      ...documentFacts(d, runsOfDoc, nameOf, forcedOf, threadsOf),
      partOfId: d.partOfId,
      removedFromPlan: d.removedFromPlan,
    }));
    const stage = s.stage;
    const shape: StageShape = (stage?.shape as StageShape | undefined) ?? "bundle";
    const live = docs.filter((d) => d.reviewState !== "archived");
    let counted: DocumentFacts[];
    let options: DocumentFacts[] = [];
    if (shape === "single") {
      const current =
        docs.find((d) => d.id === stage?.currentDocumentId) ?? [...live].reverse().find((d) => d.partOfId === null);
      counted = current ? [current] : [];
    } else if (shape === "options") {
      const overview =
        docs.find((d) => d.id === stage?.currentDocumentId) ??
        live.find((d) => live.some((o) => o.partOfId === d.id)) ??
        live.find((d) => d.partOfId === null);
      counted = overview ? [overview] : [];
      options = overview ? live.filter((d) => d.partOfId === overview.id) : [];
    } else if (shape === "bundle") {
      // A rejected document that is not an option or a plan document goes back for a redo and still counts
      // (docs/states.md "a document is rejected"); an option that lost a choice, or a plan document out of the
      // plan, does not.
      counted = live.filter((d) => !d.removedFromPlan || (d.reviewState === "rejected" && !d.option));
    } else {
      counted = [];
    }
    const project = stage?.project;
    const ownerId = project?.ownerId ?? s.ownerId;
    const facts: StageFacts = {
      shape,
      started: true,
      outcome: (stage?.outcome as StageFacts["outcome"]) ?? null,
      nextStageLabel: stage?.nextStage?.label ?? null,
      chosenDocumentId: stage?.chosenDocumentId ?? null,
      counted,
      options,
      children: (project?.children ?? []).map((c) => c.state as ProjectState),
      owner: { id: ownerId ?? "", name: nameOf(ownerId) },
      router: project ? (project.routerAgent?.name ?? null) : (s.routerAgent?.name ?? null),
      markers: {
        // An earlier stage changed after this one started (projects/updates.ts), until its owner says Not needed.
        update: stage?.updateFrom
          ? {
              from: stage.updateFrom.label,
              approvedAt: approvedOf.get(s.id) ?? null,
              version:
                (stage.updateFrom.currentDocument ?? stage.updateFrom.set?.documents[0])?.currentVersion?.number ??
                null,
            }
          : null,
        parked:
          project?.state === "parked" ? { until: project.parkedUntil ?? null, by: nameOf(project.parkedById) } : null,
        // The set's pending issue and the project's (docs/states.md: "Issue to confirm: JIRA-9 or JIRA-123").
        issueToConfirm: s.workIssueLinks[0]
          ? { set: s.workIssueLinks[0].workItem.key, project: stage?.project.workItem?.key ?? null }
          : null,
      },
      loose: !stage,
      // An explicit router waiting after the approval (projects/finish.ts): its reason, stored redacted, or none.
      waiting: stage?.waitAt ? { reason: stage.waitReason ?? null } : null,
      ...(project ? { projectState: project.state as ProjectState } : {}),
      ended:
        stage?.outcome === "ended" && project
          ? {
              by: nameOf(project.endedById),
              kind: project.endKind === "marked_done" ? "marked_done" : "stopped",
              // Text a person wrote: redacted by exact value before it was stored (projects/actions.ts), and shown
              // only where the stage is (people who can read it).
              reason: project.endReason,
            }
          : null,
    };
    out.set(s.id, {
      setId: s.id,
      stageId: stage?.id ?? null,
      projectId: project?.id ?? null,
      label: stage?.label ?? s.name ?? s.ownedName ?? "Untitled",
      facts,
    });
  }
  return out;
}

interface DocumentRow {
  id: string;
  reviewState: string;
  option?: string | null;
  planSetId?: string | null;
  currentVersion: { id?: string; number: number } | null;
  reviewers: {
    id?: string;
    principalId: string | null;
    guestId: string | null;
    verdict: string;
    versionNumber: number | null;
  }[];
}

interface ForcedApproval {
  kind: "force_approved" | "rejected";
  version: number;
  byId: string | null;
  /** force_approved: the DocumentReviewer ids that had not approved when it was approved without waiting. */
  skipped: string[];
}

/**
 * For each stage with the Update marker (by its set id): when the earlier stage's new version was approved, the
 * newest approval on its set's documents since the marker was set, once every document the earlier stage counts is
 * approved (an approval of another document in its set, or of one of several, is not the stage's). Ids and times only.
 */
async function earlierApprovals(
  db: StateDb,
  earlierOf: Map<string, { setId: string; since: Date }>,
): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (earlierOf.size === 0) return out;
  const earlier = await loadSetStages(db, [...new Set([...earlierOf.values()].map((e) => e.setId))], {
    approvals: false,
  });
  for (const [setId, e] of earlierOf) {
    const counted = earlier.get(e.setId)?.facts.counted ?? [];
    if (counted.length === 0 || counted.some((d) => d.reviewState !== "approved")) continue;
    const ev = await db.documentReviewEvent.findFirst({
      where: { document: { setId: e.setId }, toState: "approved", createdAt: { gt: e.since } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (ev) out.set(setId, ev.createdAt);
  }
  return out;
}

/** The open comment threads on each version, by version id (counts only; no comment text is read). */
async function openThreads(db: StateDb, versionIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (versionIds.length === 0) return out;
  const threads = await db.commentThread.findMany({
    where: { versionId: { in: versionIds }, status: "open" },
    select: { versionId: true },
  });
  for (const t of threads) out.set(t.versionId, (out.get(t.versionId) ?? 0) + 1);
  return out;
}

/**
 * Each document's newest approval without waiting or rejection (its `force_approved` or `rejected` review event):
 * who did it, on which version. The event's note is never read.
 */
async function forcedApprovals(db: StateDb, docIds: string[]): Promise<Map<string, ForcedApproval>> {
  const out = new Map<string, ForcedApproval>();
  if (docIds.length === 0) return out;
  const events = await db.documentReviewEvent.findMany({
    where: { documentId: { in: docIds }, kind: { in: ["force_approved", "rejected"] } },
    orderBy: { createdAt: "desc" },
    select: { documentId: true, kind: true, versionNumber: true, actorPrincipalId: true, overridden: true },
  });
  for (const e of events) {
    if (out.has(e.documentId)) continue;
    const skipped = Array.isArray(e.overridden) ? e.overridden.filter((x): x is string => typeof x === "string") : [];
    const kind = e.kind === "rejected" ? "rejected" : "force_approved";
    out.set(e.documentId, { kind, version: e.versionNumber, byId: e.actorPrincipalId, skipped });
  }
  return out;
}

/**
 * A document's facts: its state, version, newest writing run, its reviewers' verdicts on the current version, and
 * whether that version was approved without waiting.
 */
function documentFacts(
  d: DocumentRow,
  runsOfDoc: Map<string, NonNullable<DocumentFacts["run"]>>,
  nameOf: (id: string | null | undefined) => string,
  forcedOf: Map<string, ForcedApproval> = new Map(),
  threadsOf: Map<string, number> = new Map(),
): DocumentFacts {
  const version = d.currentVersion?.number ?? 1;
  const threads = d.currentVersion?.id ? (threadsOf.get(d.currentVersion.id) ?? 0) : 0;
  const forced = forcedOf.get(d.id);
  const reviewerName = (r: DocumentRow["reviewers"][number]) => (r.principalId ? nameOf(r.principalId) : "a guest");
  return {
    ...(forced && forced.kind === "rejected" && forced.version === version && d.reviewState === "rejected"
      ? { rejectedBy: nameOf(forced.byId) }
      : {}),
    ...(forced && forced.kind === "force_approved" && forced.version === version && d.reviewState === "approved"
      ? {
          forced: {
            by: nameOf(forced.byId),
            skipped: d.reviewers.filter((r) => r.id && forced.skipped.includes(r.id)).map(reviewerName),
          },
        }
      : {}),
    id: d.id,
    reviewState: d.reviewState,
    version,
    run: runsOfDoc.get(d.id) ?? null,
    ...(threads > 0 ? { openThreads: threads } : {}),
    ...(d.option || d.planSetId ? { option: true } : {}),
    reviewers: d.reviewers.map((r) => ({
      id: r.principalId ?? r.guestId ?? "",
      name: r.principalId ? nameOf(r.principalId) : "a guest",
      verdict:
        r.versionNumber === version && (r.verdict === "approved" || r.verdict === "changes_requested")
          ? r.verdict
          : null,
    })),
  };
}

/**
 * The stage facts for each document in no set, keyed by document id: a loose single stage counting just that document,
 * done once approved. Documents that do not exist, or that are in a set (loadSetStages reads those), are absent.
 */
export async function loadDocumentStages(db: StateDb, documentIds: string[]): Promise<Map<string, LoadedStage>> {
  const out = new Map<string, LoadedStage>();
  if (documentIds.length === 0) return out;
  const docs = await db.document.findMany({
    where: { id: { in: documentIds }, setId: null },
    select: {
      id: true,
      title: true,
      ownerId: true,
      reviewState: true,
      currentVersion: { select: { id: true, number: true } },
      reviewers: {
        select: { id: true, principalId: true, guestId: true, verdict: true, versionNumber: true },
        // In the order they were asked (docs/states.md's names lists).
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      },
      workIssueLinks: {
        where: { detachedAt: null, pending: true },
        orderBy: { createdAt: "asc" },
        select: { id: true, workItem: { select: { key: true } } },
      },
    },
  });
  const ids = docs.map((d) => d.id);
  const versionIds = docs.flatMap((d) => (d.currentVersion ? [d.currentVersion.id] : []));
  const [runsOfDoc, forcedOf, threadsOf] = await Promise.all([
    writerRuns(db, ids, []),
    forcedApprovals(db, ids),
    openThreads(db, versionIds),
  ]);
  const people = new Set<string>();
  for (const f of forcedOf.values()) if (f.byId) people.add(f.byId);
  for (const d of docs) {
    people.add(d.ownerId);
    for (const r of d.reviewers) if (r.principalId) people.add(r.principalId);
  }
  const names = await principalNames(db, [...people]);
  const nameOf = (id: string | null | undefined) => (id ? (names.get(id) ?? "someone") : "someone");
  for (const d of docs) {
    const facts: StageFacts = {
      shape: "single",
      started: true,
      outcome: null,
      nextStageLabel: null,
      chosenDocumentId: null,
      counted: [documentFacts(d, runsOfDoc, nameOf, forcedOf, threadsOf)],
      options: [],
      children: [],
      owner: { id: d.ownerId, name: nameOf(d.ownerId) },
      router: null,
      markers: {
        update: null,
        parked: null,
        issueToConfirm: d.workIssueLinks[0] ? { set: d.workIssueLinks[0].workItem.key, project: null } : null,
      },
      loose: true,
      ended: null,
    };
    out.set(d.id, { setId: d.id, stageId: null, projectId: null, label: d.title, facts });
  }
  return out;
}

/**
 * The newest run writing each document: the runs that wrote its versions, and a live run of the document's own agent
 * started under one of its set's router runs after the document last changed (a revision that has not published its
 * next version yet). Runs of soft-deleted agents count for nothing.
 */
async function writerRuns(
  db: StateDb,
  docIds: string[],
  setIds: string[],
  earlierOf: Map<string, { setId: string; since: Date }> = new Map(),
): Promise<Map<string, NonNullable<DocumentFacts["run"]>>> {
  const out = new Map<string, NonNullable<DocumentFacts["run"]>>();
  if (docIds.length === 0) return out;
  const [versions, docs, jobs] = await Promise.all([
    db.documentVersion.findMany({
      where: { documentId: { in: docIds }, runId: { not: null } },
      select: { documentId: true, runId: true },
    }),
    db.document.findMany({
      where: { id: { in: docIds } },
      select: {
        id: true,
        setId: true,
        agentId: true,
        updatedAt: true,
        currentVersion: { select: { createdAt: true } },
      },
    }),
    db.reviewJob.findMany({
      where: {
        setId: { in: [...new Set([...setIds, ...[...earlierOf.values()].map((e) => e.setId)])] },
        routerRunId: { not: null },
      },
      select: { setId: true, routerRunId: true },
    }),
  ]);
  const routerRuns = [...new Set(jobs.map((j) => j.routerRunId as string))];
  const runSelect = {
    id: true,
    status: true,
    startedAt: true,
    agentId: true,
    parentRunId: true,
    agent: { select: { name: true } },
  } as const;
  const [wrote, revising] = await Promise.all([
    db.run.findMany({
      where: { id: { in: [...new Set(versions.map((v) => v.runId as string))] }, agent: LIVE_AGENT },
      select: runSelect,
    }),
    routerRuns.length
      ? db.run.findMany({
          where: { parentRunId: { in: routerRuns }, agent: LIVE_AGENT },
          select: runSelect,
        })
      : [],
  ]);
  const runById = new Map(wrote.map((r) => [r.id, r]));
  // A run that wrote a document of its own (the next stage's, say) is that document's writer, never a revision here.
  const wroteOther = new Map<string, Set<string>>();
  if (revising.length) {
    for (const w of await db.documentVersion.findMany({
      where: { runId: { in: revising.map((r) => r.id) } },
      select: { documentId: true, runId: true },
      distinct: ["documentId", "runId"],
    })) {
      const ids = wroteOther.get(w.runId as string) ?? new Set<string>();
      ids.add(w.documentId);
      wroteOther.set(w.runId as string, ids);
    }
  }
  const versionsOf = new Map<string, string[]>();
  for (const v of versions) versionsOf.set(v.documentId, [...(versionsOf.get(v.documentId) ?? []), v.runId as string]);
  const routerRunsOfSet = new Map<string, Set<string>>();
  for (const j of jobs) {
    if (!j.setId) continue;
    const set = routerRunsOfSet.get(j.setId) ?? new Set<string>();
    set.add(j.routerRunId as string);
    routerRunsOfSet.set(j.setId, set);
  }
  for (const d of docs) {
    const candidates: RunRow[] = (versionsOf.get(d.id) ?? []).flatMap((id) =>
      runById.has(id) ? [runById.get(id) as RunRow] : [],
    );
    const ofSet = d.setId ? routerRunsOfSet.get(d.setId) : undefined;
    // With the Update marker: the earlier stage's router runs, started after its new version was approved, may
    // update this stage.
    const earlier = d.setId ? earlierOf.get(d.setId) : undefined;
    const ofEarlier = earlier ? routerRunsOfSet.get(earlier.setId) : undefined;
    for (const r of revising) {
      // Started after the current version was written (not after any edit of the document's settings): a revision,
      // live or failed, of this document by its own agent under one of its set's router runs.
      const since = d.currentVersion?.createdAt ?? d.updatedAt;
      const other = [...(wroteOther.get(r.id) ?? [])].some((id) => id !== d.id);
      const underRouter =
        ofSet?.has(r.parentRunId as string) ||
        (!!earlier && !!ofEarlier?.has(r.parentRunId as string) && r.startedAt > earlier.since);
      if (underRouter && r.agentId === d.agentId && r.startedAt > since && !other) {
        candidates.push(r);
      }
    }
    const pick = newest(candidates.filter((r) => LIVE.has(r.status))) ?? newest(candidates);
    if (pick) out.set(d.id, { agent: pick.agent.name, status: asStatus(pick.status), startedAt: pick.startedAt });
  }
  return out;
}

/**
 * Whether a stage's Update has been applied (docs/states.md "The Update marker, step by step", step 4): an agent
 * started on it after the earlier stage's new version was approved finished successfully, and the stage has a version
 * written since. Ids and times only.
 */
export async function updateApplied(db: Pick<PrismaClient, "documentVersion">, facts: StageFacts): Promise<boolean> {
  const approvedAt = facts.markers.update?.approvedAt;
  if (!approvedAt) return false;
  const done = facts.counted.some(
    (d) => d.run?.status === "succeeded" && !!d.run.startedAt && d.run.startedAt > approvedAt,
  );
  if (!done) return false;
  const written = await db.documentVersion.count({
    where: { documentId: { in: facts.counted.map((d) => d.id) }, createdAt: { gt: approvedAt } },
  });
  return written > 0;
}

/**
 * The later stages of a project whose Update is ready (docs/states.md "The Update marker, step by step", step 3):
 * the earlier stage's new version was approved since the marker was set, and no agent has started on it or applied it. The
 * router is told to update each (review-routing/task.ts). Labels and version numbers only.
 */
export async function readyUpdates(
  db: StateDb & Pick<PrismaClient, "stage">,
  projectId: string,
): Promise<{ stage: string; from: string; version: number | null }[]> {
  const marked = await db.stage.findMany({
    where: { projectId, updateFromStageId: { not: null }, setId: { not: null }, outcome: null },
    orderBy: { position: "asc" },
    select: { setId: true },
  });
  const setIds = marked.flatMap((s) => (s.setId ? [s.setId] : []));
  const loaded = await loadSetStages(db, setIds);
  const out: { stage: string; from: string; version: number | null }[] = [];
  for (const setId of setIds) {
    const l = loaded.get(setId);
    if (!l) continue;
    const update = stageView(l.facts).markers.update;
    // Applied but not yet cleared (the leader's sweep clears it): not ready again.
    if (update?.approvedAt && !update.applying && !(await updateApplied(db, l.facts)))
      out.push({ stage: l.label, from: update.from, version: update.version });
  }
  return out;
}

/**
 * The stage facts as one viewer may know them: only the documents they can read are counted or offered, so no name,
 * verdict or count comes from a document they cannot open. The stage's stored facts (outcome, choice, markers) stay.
 */
export function readableFacts(facts: StageFacts, readable: (documentId: string) => boolean): StageFacts {
  return {
    ...facts,
    counted: facts.counted.filter((d) => readable(d.id)),
    options: facts.options.filter((d) => readable(d.id)),
  };
}

/**
 * Where a document sits in its stage, as every list words it (words.ts documentListWords): an option of an options
 * stage carries its id and the stage's choice (Option, then Chosen or Not chosen); a document the stage neither counts
 * nor offers as an option, that is not itself an option or a plan document, is Content; anything else, nothing.
 */
export interface Placement {
  id?: string;
  chosenDocumentId?: string | null;
  content?: boolean;
}

/** A document's placement in its stage's loaded facts (docs/states.md "Shapes and what counts"). */
export function placementIn(
  facts: StageFacts,
  d: { id: string; option: string | null; planSetId: string | null; reviewState: string },
): Placement {
  if (facts.options.some((o) => o.id === d.id)) return { id: d.id, chosenDocumentId: facts.chosenDocumentId };
  if (facts.counted.some((c) => c.id === d.id)) return {};
  if (d.option !== null || d.planSetId !== null || d.reviewState === "archived") return {};
  return { content: true };
}

/** Each document's placement, by id: a document in no set is its own stage and has none. */
export async function documentPlacements(db: StateDb, documentIds: string[]): Promise<Map<string, Placement>> {
  const out = new Map<string, Placement>();
  if (documentIds.length === 0) return out;
  const docs = await db.document.findMany({
    where: { id: { in: [...new Set(documentIds)] } },
    select: { id: true, setId: true, option: true, planSetId: true, reviewState: true },
  });
  const stages = await loadSetStages(db, [...new Set(docs.flatMap((d) => (d.setId ? [d.setId] : [])))]);
  for (const d of docs) {
    const loaded = d.setId ? stages.get(d.setId) : undefined;
    out.set(d.id, loaded ? placementIn(loaded.facts, d) : {});
  }
  return out;
}
