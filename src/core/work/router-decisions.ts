/**
 * The router-decision line on Work rows (#721 change 7 item 7): what the newest router run on a set's work did, in the
 * same words as the document's Routing log (state.ts routerDecisionOf and decisionText, one function for both). From
 * what the run did (its run status, the agents it started, what they wrote), never from its text.
 *
 * Ids, names and stage labels only. A run that has started nothing while it is still going reads
 * "Choosing what starts next…" (#721 E5), never "started nothing".
 */
import type { PrismaClient } from "#prisma";
import { liveAgentWhere } from "../live-agent.js";
import { principalNames } from "../documents/comments.js";
import type { Viewer } from "../documents/access.js";
import { DOCUMENT_ON_HOLD_OUTCOME, HELD_UNNAMED_SUBJECT, documentHolds, heldRoutingTexts } from "../documents/hold.js";
import {
  decisionText,
  decisionEnd,
  routerDecidingNowText,
  routerDecisionOf,
  routerHeldText,
  routerStartsSoonText,
} from "./state.js";
import { routerPendingOnSets } from "./working.js";

const GOING = new Set(["pending", "running"]);
const DECIDED = ["started", "combined", DOCUMENT_ON_HOLD_OUTCOME];

/** A set as the line needs it: its writer and its documents' agents (who "revises" it), and whether it waits on reviewers. */
export interface DecisionSet {
  id: string;
  agentIds: readonly string[];
  /** Someone is being asked for a verdict on it now: a run that started nothing was waiting for them (the row says so). */
  inReview: boolean;
}

/** Each set's newest router decision line, for the sets among `sets` with one. */
export async function setDecisions(
  db: PrismaClient,
  sets: readonly DecisionSet[],
  /** Filled with the sets whose router has already acted for good (moved on, or started nothing after it). */
  decided?: Set<string>,
  /** Who reads the rows: a held line names the held document only to someone who may read it (hold.ts). */
  viewer?: Viewer,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (sets.length === 0) return out;
  const setIds = sets.map((x) => x.id);
  // Stopped or finished work starts nothing more (#721 R6-2): its router run, cancelled or told of the stop, is never
  // "deciding" while that run is still ending. A set whose router is about to decide reads so (working.ts).
  const [endedRows, pending] = await Promise.all([
    db.documentSet.findMany({
      where: { id: { in: setIds }, workState: { in: ["stopped", "completed"] } },
      select: { id: true, workState: true, workStateById: true },
    }),
    routerPendingOnSets(db, setIds),
  ]);
  const ended = new Set(endedRows.map((x) => x.id));
  const docs = await db.document.findMany({ where: { setId: { in: setIds } }, select: { id: true, setId: true } });
  const setOfDoc = new Map(docs.map((d) => [d.id, d.setId as string]));
  // A set with a document on hold waits on that document's owner (#721 R7, Work vs Active): a router job queued on it
  // is held when it runs, never a decision, so its row never says the router is deciding.
  const held = heldSets(
    await documentHolds(
      db,
      docs.map((d) => d.id),
    ),
    setOfDoc,
  );
  // The settle minute reads as the Review panel says it (#721 R15 1.7): the router starts in about a minute.
  for (const [setId, mark] of pending)
    if (!held.has(setId)) out.set(setId, mark.settling ? routerStartsSoonText() : routerDecidingNowText());
  const jobs = await db.reviewJob.findMany({
    where: {
      outcome: { in: DECIDED },
      OR: [{ setId: { in: setIds } }, { documentId: { in: docs.map((d) => d.id) } }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      setId: true,
      documentId: true,
      outcome: true,
      queuedDocumentIds: true,
      routerRunId: true,
      routerAgentId: true,
      combinedIntoId: true,
    },
  });
  const newest = new Map<string, (typeof jobs)[number]>();
  for (const j of jobs) {
    const setId = j.setId ?? (j.documentId ? setOfDoc.get(j.documentId) : undefined);
    if (setId && !newest.has(setId)) newest.set(setId, j);
  }
  if (newest.size === 0) return out;
  const combined = [...new Set([...newest.values()].flatMap((j) => (j.combinedIntoId ? [j.combinedIntoId] : [])))];
  const intoRun = new Map(
    combined.length
      ? (await db.reviewJob.findMany({ where: { id: { in: combined } }, select: { id: true, routerRunId: true } })).map(
          (j) => [j.id, j.routerRunId],
        )
      : [],
  );
  const runOf = (j: (typeof jobs)[number]) =>
    j.routerRunId ?? (j.combinedIntoId ? (intoRun.get(j.combinedIntoId) ?? null) : null);
  const runIds = [...new Set([...newest.values()].flatMap((j) => (runOf(j) ? [runOf(j)!] : [])))];
  const [runs, children, routers] = await Promise.all([
    runIds.length ? db.run.findMany({ where: { id: { in: runIds } }, select: { id: true, status: true } }) : [],
    runIds.length
      ? db.run.findMany({
          where: { parentRunId: { in: runIds } },
          orderBy: [{ startedAt: "desc" }, { id: "desc" }],
          select: { id: true, parentRunId: true, agentId: true, status: true, agent: { select: { name: true } } },
        })
      : [],
    db.agent.findMany({
      where: liveAgentWhere({ id: { in: [...new Set([...newest.values()].map((j) => j.routerAgentId))] } }),
      select: { id: true, name: true, loopStages: true },
    }),
  ]);
  const status = new Map(runs.map((r) => [r.id, r.status]));
  const routerName = new Map(routers.map((a) => [a.id, a.name]));
  // The loop's last stage (#721 R15 1.7): a run that started nothing after it ended the project, in the Routing log's
  // words (review.ts), never a bare "Nothing started after this".
  const loopOf = new Map(
    routers.map((a) => [
      a.id,
      Array.isArray(a.loopStages) ? (a.loopStages as unknown[]).filter((x): x is string => typeof x === "string") : [],
    ]),
  );
  const stageOf = new Map(
    (await db.documentSet.findMany({ where: { id: { in: setIds } }, select: { id: true, stage: true } })).map((x) => [
      x.id,
      x.stage,
    ]),
  );
  // Who stopped or marked done each ended set, named on its line as on the Routing log (decisionEnd).
  const enders = [...new Set(endedRows.flatMap((x) => (x.workStateById ? [x.workStateById] : [])))];
  const enderName = enders.length ? await principalNames(db, enders) : new Map<string, string>();
  const endOf = new Map(endedRows.map((x) => [x.id, x]));
  const firstChild = new Map<string, (typeof children)[number]>();
  for (const c of children) if (c.parentRunId && !firstChild.has(c.parentRunId)) firstChild.set(c.parentRunId, c);
  const kids = [...firstChild.values()];
  const grandchildren = kids.length
    ? await db.run.findMany({
        where: { parentRunId: { in: kids.map((k) => k.id) } },
        select: { id: true, parentRunId: true },
      })
    : [];
  const topOf = new Map<string, string>([
    ...kids.map((k) => [k.id, k.id] as const),
    ...grandchildren.map((g) => [g.id, g.parentRunId!] as const),
  ]);
  const wrote = topOf.size
    ? await db.documentVersion.findMany({
        where: { runId: { in: [...topOf.keys()] } },
        select: { runId: true, document: { select: { setId: true, set: { select: { stage: true } } } } },
      })
    : [];
  for (const x of sets) {
    const j = newest.get(x.id);
    if (!j || out.has(x.id)) continue;
    const router = routerName.get(j.routerAgentId) ?? "The router";
    if (j.outcome === DOCUMENT_ON_HOLD_OUTCOME) {
      // The Routing log's own line (hold.ts heldRoutingTexts): titled when the viewer may read the held document.
      const line = viewer
        ? (await heldRoutingTexts(db, viewer, [j], { documentId: j.documentId, setId: j.setId })).get(j.id)
        : undefined;
      out.set(x.id, line ?? routerHeldText(HELD_UNNAMED_SUBJECT));
      continue;
    }
    const run = runOf(j);
    const k = run ? firstChild.get(run) : undefined;
    const own = k ? wrote.filter((w) => w.runId && topOf.get(w.runId) === k.id) : [];
    const elsewhere = own.find((w) => w.document.setId !== x.id);
    const decision = routerDecisionOf({
      running: run !== null && GOING.has(status.get(run) ?? ""),
      ended: ended.has(x.id),
      started: k
        ? {
            agent: k.agent.name,
            writesThis: x.agentIds.includes(k.agentId),
            wroteHere: own.some((w) => w.document.setId === x.id),
            wroteStage: elsewhere ? (elsewhere.document.set?.stage ?? null) : undefined,
            // The same tense as the document's Routing log (#721 R15 1.7): written once its agent has finished.
            finished: !GOING.has(k.status),
          }
        : null,
      waitingFor: [],
    });
    if (decision.kind === "nothing") {
      // The one end rule (#721 R15 SC1), the Routing log's own: a person's stop or Mark done, else the last stage.
      const e = endOf.get(x.id);
      const end = decisionEnd({
        workState: e?.workState,
        by: e?.workStateById ? (enderName.get(e.workStateById) ?? null) : null,
        loopStages: loopOf.get(j.routerAgentId) ?? [],
        stage: stageOf.get(x.id) ?? null,
      });
      if (end) decision.end = end;
    }
    if (decision.kind === "moved_on" || decision.kind === "nothing") decided?.add(x.id);
    // A run that started nothing while reviewers are asked was waiting for them: the row's own line says who. Never
    // for ended work: its end ("Stopped by …", "Marked done by …") is the line, as in the Routing log.
    if (decision.kind === "nothing" && !decision.end && x.inReview) continue;
    out.set(x.id, decisionText(router, decision));
  }
  return out;
}

/** The sets among `setOfDoc`'s values with a document in `holds` (documentHolds' result). */
export function heldSets(
  holds: ReadonlyMap<string, unknown>,
  setOfDoc: ReadonlyMap<string, string | null>,
): Set<string> {
  return new Set([...holds.keys()].flatMap((id) => (setOfDoc.get(id) ? [setOfDoc.get(id)!] : [])));
}
