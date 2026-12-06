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
import { carriedInto } from "./carried.js";
import { draftPartOf, partOfTitle } from "./draft-part-of.js";
import { changesWaitingDocs } from "./review-round.js";
import { isReviewState, reviewerCounts } from "./review-state.js";
import { documentRouter } from "../review-routing/lineage.js";
import { liveAgentWhere } from "../live-agent.js";
import { workingOnSets, type WorkingMark } from "../work/working.js";
import { documentStateLine, type StateFacts } from "../work/state.js";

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
  const [changesWaiting, carried, reviewFacts, working] = await Promise.all([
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
  ]);
  for (const d of docs) {
    const f = out.get(d.id)!;
    if (changesWaiting.has(d.id)) f.changesWaiting = true;
    if (carried.has(d.id)) {
      f.carried = true;
      f.carriedInto = carried.get(d.id) ?? null;
    }
    const review = reviewFacts.get(d.id);
    if (review) f.review = review;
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
    out.set(
      d.id,
      documentStateLine({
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
      }).label,
    );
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
): Promise<{ changesWaiting: Set<string>; carried: Set<string>; labels: Map<string, string> }> {
  const changesWaiting = await changesWaitingDocs(db, docs);
  const [carried, labels] = await Promise.all([
    carriedInto(
      db,
      docs.filter((d) => d.state === "replaced").map((d) => d.id),
    ),
    listedStateLabels(db, docs, { changesWaiting }),
  ]);
  return { changesWaiting, carried: new Set(carried.keys()), labels };
}
