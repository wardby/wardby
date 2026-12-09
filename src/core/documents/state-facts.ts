/**
 * The facts a list words its documents' states from (#721 proposal 2: work/state.ts documentStateLine), in one batch
 * for every list: the set rail, the Inputs rail, the MCP App cards, the project's pins, Work rows and MCP lists. Ids,
 * counts, agent names and stage labels only: no note, comment or run text leaves here.
 *
 * - changesWaiting / carried: review-round.ts changesWaitingDocs and carried.ts (carriedInto adds the stage).
 * - review: a routed document open to verdicts (in review, or sent back while its round is undecided) and how many
 *   of its reviewers have given a verdict on the current version (review-state.ts reviewerCounts).
 * - withAgent: a live run writing or revising its set (working.ts, kind "revising" or a writer run with no router
 *   above it), only on a draft or a send-back: never on a reviewed document whose router started the next stage.
 * - nextAgent: the live run the router started for the next stage, on the reviewed document's set.
 */
import type { PrismaClient } from "#prisma";
import { documentHolds, holdFacts } from "./hold.js";
import { documentSecretValues } from "./redact.js";

type Cipher = Parameters<typeof documentSecretValues>[1];
import { redactExactSecretValues } from "../secret-spans.js";
import { briefHandoffs, type BriefHandoff } from "./brief-handoff.js";
import { carriedInto } from "./carried.js";
import { draftPartOf, partOfTitle } from "./draft-part-of.js";
import { changesWaitingDocs } from "./review-round.js";
import { isEndedWork, isReviewState, reviewerCounts } from "./review-state.js";
import { SETTLING } from "../review-routing/settle.js";
import { documentRouter } from "../review-routing/lineage.js";
import { liveAgentWhere } from "../live-agent.js";
import { workingOnSets, type WorkingMark } from "../work/working.js";
import {
  documentStateLine,
  nextLoopStage,
  stateBlock,
  type StateBlock,
  type StateFacts,
  type StateTone,
} from "../work/state.js";

export type ListedFacts = Omit<StateFacts, "state" | "label" | "partOf" | "acceptedByAgent" | "declinedBy">;

type Doc = { id: string; setId: string | null; state: string };

/** The facts of `docs` (by id); a document with nothing beyond its stored state has an empty entry. */
export async function listedStateFacts(
  db: PrismaClient,
  docs: readonly Doc[],
  opts: { changesWaiting?: Set<string>; working?: Map<string, WorkingMark> } = {},
): Promise<Map<string, ListedFacts>> {
  const out = new Map<string, ListedFacts>(docs.map((d) => [d.id, {}]));
  if (docs.length === 0) return out;
  const open = docs.filter((d) => d.state === "in_review" || d.state === "changes_requested");
  const [changesWaiting, carried, reviewFacts, working, handoffs] = await Promise.all([
    opts.changesWaiting ?? changesWaitingDocs(db, docs),
    carriedInto(
      db,
      docs.filter((d) => d.state === "replaced").map((d) => d.id),
    ),
    routedReviews(db, open),
    opts.working ??
      workingOnSets(db, [
        ...new Set(
          docs.flatMap((d) =>
            d.setId &&
            (d.state === "draft" ||
              d.state === "changes_requested" ||
              d.state === "in_review" ||
              d.state === "approved")
              ? [d.setId]
              : [],
          ),
        ),
      ]),
    briefHandoffs(
      db,
      docs.map((d) => ({ id: d.id, reviewState: d.state, setId: d.setId })),
    ),
  ]);
  // Work a person ended (#721 recovery 4): every document of a stopped or done set says so.
  const setIds = [...new Set(docs.flatMap((d) => (d.setId ? [d.setId] : [])))];
  const ended = new Map(
    setIds.length
      ? (await db.documentSet.findMany({ where: { id: { in: setIds } }, select: { id: true, workState: true } }))
          .filter((x) => isEndedWork(x.workState))
          .map((x) => [x.id, x.workState as "stopped" | "completed"])
      : [],
  );
  // The change window (#721 R15 2.2): an approved document whose last verdict's router waits out its settle minute
  // reads Approved on every list, as on its page (review.ts reviewStateFacts).
  const windowOf = await changeWindows(
    db,
    docs.filter((d) => d.state === "approved"),
  );
  // On hold (#721 hold and rerun, hold.ts): lists know no viewer, so the facts carry no titles or names.
  const holds = await documentHolds(
    db,
    docs.filter((d) => d.state === "in_review").map((d) => d.id),
  );
  for (const d of docs) {
    const f = out.get(d.id)!;
    const hold = holds.get(d.id);
    if (hold) f.hold = await holdFacts(db, hold, null);
    const window = windowOf.get(d.id);
    if (window) f.changeWindow = window;
    if (changesWaiting.has(d.id)) f.changesWaiting = true;
    if (carried.has(d.id)) {
      f.carried = true;
      f.carriedInto = carried.get(d.id) ?? null;
    }
    const review = reviewFacts.get(d.id);
    if (review) f.review = review;
    const handoff = handoffs.get(d.id);
    if (handoff) f.handoff = handoffFacts(handoff);
    const end = d.setId ? ended.get(d.setId) : undefined;
    if (end) f.workState = end;
    const mark = d.setId ? working.get(d.setId) : undefined;
    if (mark && mark.status !== "failed") {
      const kind = mark.stage?.kind;
      const named = {
        name: mark.stage?.agentName ?? mark.agentName,
        startedAt: mark.stage?.startedAt ?? mark.startedAt,
      };
      if ((kind === "revising" || kind === undefined) && (d.state === "draft" || d.state === "changes_requested"))
        f.withAgent = named;
      if (kind === "next") f.nextAgent = { ...named, stage: null };
    }
  }
  return out;
}

/**
 * The approved documents among `docs` in their change window (#721 R15 2.2): a settling job whose verdict is on that
 * document (a set's job is keyed by the set, its event names the document, as settle.ts settlingOn reads it: never a
 * sibling's, #721 R16 review-2 I3'), not force- or agent-approved. "last_stage" when the set's stage is its router's declared last.
 */
async function changeWindows(
  db: PrismaClient,
  docs: readonly Doc[],
): Promise<Map<string, "next_stage" | "last_stage">> {
  const out = new Map<string, "next_stage" | "last_stage">();
  if (docs.length === 0) return out;
  const setIds = [...new Set(docs.flatMap((d) => (d.setId ? [d.setId] : [])))];
  const jobs = await db.reviewJob.findMany({
    where: {
      outcome: SETTLING,
      OR: [{ documentId: { in: docs.map((d) => d.id) } }, ...(setIds.length ? [{ setId: { in: setIds } }] : [])],
    },
    select: { reviewEventId: true },
  });
  if (jobs.length === 0) return out;
  const settlingOn = new Set(
    (
      await db.documentReviewEvent.findMany({
        where: { id: { in: jobs.map((j) => j.reviewEventId) }, documentId: { in: docs.map((d) => d.id) } },
        select: { documentId: true },
      })
    ).map((e) => e.documentId),
  );
  // Force- or agent-approved: its newest closing event is not a reviewers' approval, so nothing can change it.
  const closes = await db.documentReviewEvent.findMany({
    where: {
      documentId: { in: docs.map((d) => d.id) },
      kind: { in: ["approved", "force_approved", "agent_accepted"] },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { documentId: true, kind: true },
  });
  const newestClose = new Map<string, string>();
  for (const e of closes) if (!newestClose.has(e.documentId)) newestClose.set(e.documentId, e.kind);
  const forced = new Set([...newestClose].filter(([, k]) => k !== "approved").map(([id]) => id));
  const sets = setIds.length
    ? await db.documentSet.findMany({
        where: { id: { in: setIds } },
        select: { id: true, stage: true, routerAgent: { select: { loopStages: true } } },
      })
    : [];
  const last = new Set(
    sets
      .filter((x) => {
        const loop = Array.isArray(x.routerAgent?.loopStages)
          ? (x.routerAgent.loopStages as unknown[]).filter((y): y is string => typeof y === "string")
          : [];
        return loop.length > 0 && x.stage !== null && nextLoopStage(loop, x.stage) === null;
      })
      .map((x) => x.id),
  );
  for (const d of docs) {
    if (forced.has(d.id)) continue;
    if (!settlingOn.has(d.id)) continue;
    out.set(d.id, d.setId && last.has(d.setId) ? "last_stage" : "next_stage");
  }
  return out;
}

/** A brief's hand-off as the state line reads it (names and a stage label only). */
export const handoffFacts = (h: BriefHandoff): NonNullable<StateFacts["handoff"]> => ({
  router: h.router,
  started: h.started?.stage ?? null,
  nothing: h.nothing,
  ...(h.nothingReason ? { nothingReason: h.nothingReason } : {}),
  agent: h.agent,
  stageStarted: h.started !== null,
  ...(h.projectDone ? { projectDone: true } : {}),
  ...(h.projectDone && h.projectEnd ? { projectEnd: h.projectEnd } : {}),
  ...(h.projectDone && h.projectEndKind ? { projectEndKind: h.projectEndKind } : {}),
  ...(h.projectDone && h.projectStop ? { projectStop: h.projectStop } : {}),
  ...(h.redone ? { redone: h.redone } : {}),
});

/**
 * The routed reviews among `docs` (in review or sent back): the router's name and the verdicts on the current
 * version. Routers resolve once per set (a lone document its own).
 */
export async function routedReviews(
  db: PrismaClient,
  docs: readonly Doc[],
): Promise<Map<string, NonNullable<StateFacts["review"]>>> {
  const out = new Map<string, NonNullable<StateFacts["review"]>>();
  if (docs.length === 0) return out;
  const routerOfKey = new Map<string, string | null>();
  const routerOf = new Map<string, string | null>();
  for (const d of docs) {
    const key = d.setId ? `set:${d.setId}` : `doc:${d.id}`;
    if (!routerOfKey.has(key)) routerOfKey.set(key, await documentRouter(db, d.id));
    routerOf.set(d.id, routerOfKey.get(key) ?? null);
  }
  const routed = docs.filter((d) => routerOf.get(d.id));
  if (routed.length === 0) return out;
  const routerIds = [...new Set([...routerOf.values()].filter((x): x is string => x !== null))];
  const [agents, rows, versions] = await Promise.all([
    db.agent.findMany({ where: liveAgentWhere({ id: { in: routerIds } }), select: { id: true, name: true } }),
    db.documentReviewer.findMany({
      where: { documentId: { in: routed.map((d) => d.id) } },
      select: { id: true, documentId: true, verdict: true, versionNumber: true, verdictAt: true },
    }),
    db.document.findMany({
      where: { id: { in: routed.map((d) => d.id) } },
      select: { id: true, currentVersion: { select: { number: true } } },
    }),
  ]);
  const name = new Map(agents.map((a) => [a.id, a.name]));
  const current = new Map(versions.map((v) => [v.id, v.currentVersion?.number ?? 0]));
  for (const d of routed) {
    const router = name.get(routerOf.get(d.id)!);
    if (!router) continue;
    const mine = rows.filter((r) => r.documentId === d.id);
    const input = { currentVersion: current.get(d.id) ?? 0, reviewers: [], force: null };
    const given = mine.filter((r) =>
      reviewerCounts(
        {
          id: r.id,
          verdict: r.verdict as "none" | "approved" | "changes_requested",
          versionNumber: r.versionNumber,
          verdictAt: r.verdictAt,
        },
        input,
      ),
    ).length;
    out.set(d.id, { router, given, total: mine.length });
  }
  return out;
}

/**
 * Each listed document's label (documentStateLine), with what the list itself knows of it (its loop label, what a
 * draft is part of, an agent's close, who declined it). The label is the one every surface shows.
 */
export async function listedStateLabels(
  db: PrismaClient,
  docs: readonly (Doc & Pick<StateFacts, "label" | "partOf" | "acceptedByAgent" | "declinedBy">)[],
  opts: Parameters<typeof listedStateFacts>[2] = {},
  /** Filled with each label's colour (StateLine.tone), for a list that colours its labels. */
  tones?: Map<string, StateTone>,
): Promise<Map<string, string>> {
  const facts = await listedStateFacts(
    db,
    docs.filter((d) => isReviewState(d.state)),
    opts,
  );
  // A draft whose set moved on, where the caller did not say (partOf undefined): named by a listed document, else
  // by its set (draft-part-of.ts partOfTitle), so a list never names a document its reader may not see.
  const listed = new Set(docs.map((d) => d.id));
  const partOf = await draftPartOf(
    db,
    docs.filter((d) => d.state === "draft" && d.partOf === undefined).map((d) => d.id),
  );
  const out = new Map<string, string>();
  for (const d of docs) {
    if (!isReviewState(d.state)) continue;
    const line = documentStateLine({
      ...facts.get(d.id),
      state: d.state,
      label: d.label ?? null,
      partOf:
        d.partOf !== undefined
          ? d.partOf
          : partOf.has(d.id)
            ? partOfTitle(partOf.get(d.id)!, (x) => listed.has(x))
            : null,
      acceptedByAgent: d.acceptedByAgent ?? null,
      declinedBy: d.declinedBy ?? null,
    });
    out.set(d.id, line.label);
    tones?.set(d.id, line.tone);
  }
  return out;
}

/**
 * What a list of documents needs beyond the stored state to word it: which send-backs wait (changesWaitingDocs),
 * which replaced documents were carried into a later stage (carried.ts), and each one's label from the one state line
 * (listedStateLabels). One call for the set bar, the Inputs rail, the MCP App card and the project's pins.
 */
export async function listedStateMarks(
  db: PrismaClient,
  docs: readonly (Doc & Pick<StateFacts, "label" | "partOf" | "acceptedByAgent" | "declinedBy">)[],
): Promise<{
  changesWaiting: Set<string>;
  carried: Set<string>;
  labels: Map<string, string>;
  tones: Map<string, StateTone>;
}> {
  const changesWaiting = await changesWaitingDocs(db, docs);
  const tones = new Map<string, StateTone>();
  const [carried, labels] = await Promise.all([
    carriedInto(
      db,
      docs.filter((d) => d.state === "replaced").map((d) => d.id),
    ),
    listedStateLabels(db, docs, { changesWaiting }, tones),
  ]);
  return { changesWaiting, carried: new Set(carried.keys()), labels, tones };
}

/**
 * Each listed document's state in structure (#721 change 7 item 1, work/state.ts stateBlock): label, super state,
 * outcome, and for a carried stage the document, set and stage it continues in. Ids, enums, agent names and stage
 * labels only.
 */
export async function listedStateBlocks(
  db: PrismaClient,
  docs: readonly (Doc & Pick<StateFacts, "partOf" | "acceptedByAgent" | "declinedBy">)[],
  opts: Parameters<typeof listedStateFacts>[2] = {},
): Promise<Map<string, StateBlock>> {
  const open = docs.filter((d) => isReviewState(d.state));
  const facts = await listedStateFacts(db, open, opts);
  const carried = open.filter((d) => facts.get(d.id)?.carried);
  const targets = carried.length
    ? await db.document.findMany({
        where: { id: { in: carried.map((d) => d.id) } },
        select: { id: true, replacedBy: { select: { id: true, setId: true, set: { select: { stage: true } } } } },
      })
    : [];
  const target = new Map(targets.map((t) => [t.id, t.replacedBy]));
  const partOf = await draftPartOf(
    db,
    open.filter((d) => d.state === "draft" && d.partOf === undefined).map((d) => d.id),
  );
  const out = new Map<string, StateBlock>();
  for (const d of open) {
    const by = target.get(d.id);
    out.set(
      d.id,
      stateBlock(
        {
          ...facts.get(d.id),
          state: d.state as StateFacts["state"],
          partOf: d.partOf !== undefined ? d.partOf : partOf.has(d.id) ? "x" : null,
          acceptedByAgent: d.acceptedByAgent ?? null,
          declinedBy: d.declinedBy ?? null,
        },
        by ? { documentId: by.id, setId: by.setId, stageLabel: by.set?.stage ?? null } : null,
      ),
    );
  }
  return out;
}

/**
 * The stage after each set's own in its router's declared loop (#721 change 7 item 7: "Usually next in this loop"),
 * by set id; null when the router declares none or this is the last stage. Stage labels only. A declared stage is the
 * router's configured text, so it is redacted by exact value against the router's secret values; without a cipher, or
 * when those values cannot be read, every entry is null (fail closed).
 */
export async function usuallyNextOfSets(
  db: PrismaClient,
  setIds: readonly string[],
  cipher: Cipher | undefined,
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (setIds.length === 0 || !cipher) return out;
  const sets = await db.documentSet.findMany({
    where: { id: { in: [...setIds] } },
    select: { id: true, stage: true, routerAgentId: true },
  });
  const routerIds = [...new Set(sets.flatMap((s) => (s.routerAgentId ? [s.routerAgentId] : [])))];
  const routers = new Map(
    (routerIds.length
      ? await db.agent.findMany({
          where: liveAgentWhere({ id: { in: routerIds } }),
          select: { id: true, loopStages: true },
        })
      : []
    ).map((a) => [
      a.id,
      Array.isArray(a.loopStages) ? (a.loopStages as unknown[]).filter((x): x is string => typeof x === "string") : [],
    ]),
  );
  const values = new Map<string, readonly string[] | null>(
    await Promise.all(
      [...routers.keys()].map(
        async (id) => [id, await documentSecretValues(db, cipher, id).catch(() => null)] as const,
      ),
    ),
  );
  for (const s of sets) {
    const stages = s.routerAgentId ? (routers.get(s.routerAgentId) ?? []) : [];
    const next = s.stage && stages.length ? nextLoopStage(stages, s.stage) : null;
    const secret = s.routerAgentId ? values.get(s.routerAgentId) : null;
    out.set(s.id, next && secret ? redactExactSecretValues(next, [...secret]) : null);
  }
  return out;
}
