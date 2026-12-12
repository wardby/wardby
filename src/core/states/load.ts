/**
 * Loads a set's stage facts from the database for the state model (model.ts). A set in a stage reads its project's
 * stored facts; a set in no project reads as a loose stage, done once approved. Only names, states and counts leave
 * here: no document text, notes or run output.
 */
import type { PrismaClient } from "#prisma";
import { principalNames } from "../documents/comments.js";
import { LIVE_AGENT } from "../live-agent.js";
import type { DocumentFacts, ProjectState, StageFacts, StageShape } from "./model.js";

export interface LoadedStage {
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

const LIVE_STATUSES = ["pending", "running"] as const;
const LIVE = new Set<string>(LIVE_STATUSES);
const asStatus = (s: string): RunStatus => (s === "pending" || s === "running" || s === "failed" ? s : "succeeded");
const newest = (rows: RunRow[]) =>
  rows.reduce<RunRow | undefined>((a, r) => (!a || r.startedAt > a.startedAt ? r : a), undefined);

/** The stage facts for each set, keyed by set id. Sets that do not exist are absent. */
export async function loadSetStages(db: PrismaClient, setIds: string[]): Promise<Map<string, LoadedStage>> {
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
      workIssueLinks: { where: { detachedAt: null, pending: true }, select: { id: true } },
      stage: {
        select: {
          id: true,
          label: true,
          shape: true,
          outcome: true,
          currentDocumentId: true,
          chosenDocumentId: true,
          nextStage: { select: { label: true } },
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
          currentVersion: { select: { number: true } },
          reviewers: { select: { principalId: true, guestId: true, verdict: true, versionNumber: true } },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  const docIds = sets.flatMap((s) => s.documents.map((d) => d.id));
  const runsOfDoc = await writerRuns(db, docIds, setIds);
  const people = new Set<string>();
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
    const docs: (DocumentFacts & { partOfId: string | null; removedFromPlan: boolean })[] = s.documents.map((d) => {
      const version = d.currentVersion?.number ?? 1;
      const run = runsOfDoc.get(d.id) ?? null;
      return {
        id: d.id,
        reviewState: d.reviewState,
        version,
        run,
        partOfId: d.partOfId,
        removedFromPlan: d.removedFromPlan,
        reviewers: d.reviewers.map((r) => ({
          id: r.principalId ?? r.guestId ?? "",
          name: r.principalId ? nameOf(r.principalId) : "a guest",
          verdict:
            r.versionNumber === version && (r.verdict === "approved" || r.verdict === "changes_requested")
              ? r.verdict
              : null,
        })),
      };
    });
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
      counted = live.filter((d) => !d.removedFromPlan);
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
        update: null,
        parked:
          project?.state === "parked" ? { until: project.parkedUntil ?? null, by: nameOf(project.parkedById) } : null,
        issueToConfirm: s.workIssueLinks.length > 0,
      },
      loose: !stage,
      ended:
        stage?.outcome === "ended" && project
          ? {
              by: nameOf(project.endedById),
              kind: project.endKind === "marked_done" ? "marked_done" : "stopped",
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

/**
 * The newest run writing each document: the runs that wrote its versions, and a live run of the document's own agent
 * started under one of its set's router runs after the document last changed (a revision that has not published its
 * next version yet). Runs of soft-deleted agents count for nothing.
 */
async function writerRuns(
  db: PrismaClient,
  docIds: string[],
  setIds: string[],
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
      select: { id: true, setId: true, agentId: true, updatedAt: true },
    }),
    db.reviewJob.findMany({
      where: { setId: { in: setIds }, routerRunId: { not: null } },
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
          where: { parentRunId: { in: routerRuns }, status: { in: [...LIVE_STATUSES] }, agent: LIVE_AGENT },
          select: runSelect,
        })
      : [],
  ]);
  const runById = new Map(wrote.map((r) => [r.id, r]));
  const routerRunsOfSet = new Map<string, Set<string>>();
  for (const j of jobs) {
    if (!j.setId) continue;
    const set = routerRunsOfSet.get(j.setId) ?? new Set<string>();
    set.add(j.routerRunId as string);
    routerRunsOfSet.set(j.setId, set);
  }
  for (const d of docs) {
    const candidates: RunRow[] = versions
      .filter((v) => v.documentId === d.id)
      .flatMap((v) => (runById.has(v.runId as string) ? [runById.get(v.runId as string) as RunRow] : []));
    const ofSet = d.setId ? routerRunsOfSet.get(d.setId) : undefined;
    for (const r of revising) {
      if (ofSet?.has(r.parentRunId as string) && r.agentId === d.agentId && r.startedAt > d.updatedAt) {
        candidates.push(r);
      }
    }
    const pick = newest(candidates.filter((r) => LIVE.has(r.status))) ?? newest(candidates);
    if (pick) out.set(d.id, { agent: pick.agent.name, status: asStatus(pick.status) });
  }
  return out;
}
