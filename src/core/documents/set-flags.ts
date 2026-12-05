/**
 * Gates and status pages (#721). A gate is a set a person decides: agents never finish its documents, and the loop
 * holds until it is approved. A status page reports progress: always Working, never submitted, finished or replaced.
 *
 * Who may set them: a set's gate by the set's owner, or by an agent running as the set's router or started by it
 * (isRouterRunFor); an agent only turns it on, only a person turns it off. A status page by the document's owner,
 * or at doc_create by an agent whose run tree has a router. Refusals are `document_review_forbidden`; a status page
 * with any submitted or finished history is `document_review_state_invalid`.
 *
 * Gate kind and tier (#721 §11): a router sets a gate set's kind and tier at doc_create (never below the kind's floor,
 * which only the router's owner sets: gate_tier_below_floor), and later may only raise the tier (setGateTier). Only a
 * person (the set's owner) lowers or clears a tier; a kind, once set by the router, stays.
 *
 * Stage (#721): a router names a set's stage label at doc_create (assertMayStage), one its owner declared in the
 * router's loopStages; once set it stays.
 *
 * Secrets: no text is stored or logged; errors are codes. A gate kind is model-written: doc_create redacts it before
 * it is stored, as it does a set name. A stage is stored in the declared spelling, redacted the same way.
 */
import { planSetIsReport } from "../plans/report.js";
import type { Prisma, PrismaClient } from "#prisma";
import { resolveRouter, routerForRun } from "../review-routing/lineage.js";
import { documentAccess, type Viewer } from "./access.js";
import { inReviewTx } from "./review.js";
import { notifyDocumentChange } from "./events.js";
import { declaredStage, loadLoopRules } from "../review-routing/loop-rules.js";

const MAX_DEPTH = 32;

type Tx = Prisma.TransactionClient;

/**
 * True when the run is the set's router run, or a run the set's router started (its `parentRunId` chain reaches a
 * run of that agent). The router is the one routing resolves for the set (lineage.ts resolveRouter): the recorded
 * `routerAgentId` only while that agent is still a router the set's owner can run, else the writer's reviewRouter.
 * Used for the gate here, and for pinning, gate tiers and labels. False for a missing set or run, or a set with no
 * router.
 */
export async function isRouterRunFor(db: PrismaClient, input: { runId: string; setId: string }): Promise<boolean> {
  const router = await routerOfSet(db, input.setId);
  if (!router) return false;
  return runIsOrStartedBy(db, input.runId, router);
}

/** The router routing resolves for a set (lineage.ts resolveRouter); null for a missing set or one with none. */
export async function routerOfSet(db: Tx, setId: string): Promise<string | null> {
  const set = await db.documentSet.findUnique({
    where: { id: setId },
    select: { agentId: true, ownerId: true, routerAgentId: true, createdByRunId: true },
  });
  if (!set) return null;
  return resolveRouter(db, {
    routerAgentId: set.routerAgentId,
    writerAgentId: set.agentId,
    ownerId: set.ownerId,
    recordedByRunId: set.createdByRunId,
  });
}

/** True when the run is a run of `agentId`, or one that agent's run started (its `parentRunId` chain reaches one). */
export async function runIsOrStartedBy(db: Tx, runId: string, agentId: string): Promise<boolean> {
  let id: string | null = runId;
  for (let i = 0; id && i < MAX_DEPTH; i++) {
    const run: { agentId: string; parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { agentId: true, parentRunId: true },
    });
    if (!run) return false;
    if (run.agentId === agentId) return true;
    id = run.parentRunId;
  }
  return false;
}

const forbidden = (): never => {
  throw new Error("document_review_forbidden");
};

const actsAs = (viewer: Extract<Viewer, { kind: "principal" }>) => viewer.actsFor ?? [viewer.principalId];

/**
 * Whether an agent run may create a gate set or status page, checked before anything is stored (doc_create). A set
 * not yet made (`setId` null) has the router of the run's own tree (routerForRun), as ensureNamedSet will record.
 */
export async function assertMayFlag(
  db: PrismaClient,
  input: {
    runId: string;
    setId: string | null;
    gate?: boolean;
    statusPage?: boolean;
    /** The gate's kind and tier (#721 §11): only with gate, a tier only with a kind. */
    gateKind?: string;
    gateTier?: number;
  },
): Promise<void> {
  const tiered = input.gateKind !== undefined || input.gateTier !== undefined;
  if (tiered && (!input.gate || input.gateKind === undefined)) throw new Error("document_review_state_invalid");
  if (input.gate) {
    const ok = input.setId
      ? await isRouterRunFor(db, { runId: input.runId, setId: input.setId })
      : (await routerForRun(db, input.runId)) !== null;
    if (!ok) forbidden();
  }
  if (input.statusPage && (await routerForRun(db, input.runId)) === null) forbidden();
  if (input.gateKind !== undefined) {
    const routerAgentId = input.setId ? await routerOfSet(db, input.setId) : await routerForRun(db, input.runId);
    if (!routerAgentId) return forbidden();
    const current = input.setId
      ? await db.documentSet.findUnique({ where: { id: input.setId }, select: { gateKind: true, gateTier: true } })
      : null;
    await assertAgentTier(db, {
      routerAgentId,
      current,
      gateKind: input.gateKind,
      gateTier: input.gateTier ?? null,
    });
  }
}

/**
 * Whether an agent run may give a set its stage label at doc_create, checked before anything is stored; returns the
 * stage to store: the declared spelling, passed through `redact` (the caller's and the router's secret values). Only with a named set (`named`), else
 * document_review_state_invalid; only from a run of the set's router or one it started (for a set not made yet, a run
 * whose tree has a router), else document_review_forbidden; only a stage that router declares (ignoring case), else
 * stage_unknown; and never a different stage from the one the set has (document_review_forbidden).
 */
export async function assertMayStage(
  db: PrismaClient,
  input: {
    runId: string;
    setId: string | null;
    named: boolean;
    stage: string;
    /** Redacts the stage by exact value; given the router, whose secret values count too (as for a loop label). */
    redact: (text: string, routerAgentId: string) => Promise<string>;
  },
): Promise<string> {
  if (!input.named) throw new Error("document_review_state_invalid");
  const routerAgentId = input.setId ? await routerOfSet(db, input.setId) : await routerForRun(db, input.runId);
  if (!routerAgentId) return forbidden();
  if (input.setId && !(await runIsOrStartedBy(db, input.runId, routerAgentId))) return forbidden();
  const declared = declaredStage((await loadLoopRules(db, routerAgentId)).loopStages, input.stage);
  if (declared === null) throw new Error("stage_unknown");
  const stored = await input.redact(declared, routerAgentId);
  if (input.setId) {
    const current = await db.documentSet.findUnique({ where: { id: input.setId }, select: { stage: true } });
    if (current?.stage != null && current.stage !== stored) forbidden();
  }
  return stored;
}

/**
 * Stores the stage assertMayStage allowed, inside the transaction that creates the document: only while the set has
 * no stage or this one. A different stage stored since the check (a concurrent doc_create naming another stage) is
 * refused with document_review_forbidden, so the document is not created either.
 */
export async function writeStage(tx: Tx, setId: string, stage: string): Promise<void> {
  const written = await tx.documentSet.updateMany({
    where: { id: setId, OR: [{ stage: null }, { stage }] },
    data: { stage },
  });
  if (written.count === 0) forbidden();
}

/**
 * The rule for a router setting a gate's kind and tier: a kind, once set, stays; a tier only goes up (and never onto
 * a kind whose tier a person cleared); and never below the kind's floor (gate_tier_below_floor).
 */
async function assertAgentTier(
  db: Tx,
  input: {
    routerAgentId: string;
    current: { gateKind: string | null; gateTier: number | null } | null;
    gateKind: string;
    gateTier: number | null;
  },
): Promise<void> {
  const { current } = input;
  if (current?.gateKind != null && current.gateKind !== input.gateKind) forbidden();
  if (input.gateTier !== null && current) {
    // A tier only goes up, whoever set it and whatever the kind; and never onto a kind whose tier a person cleared.
    if (current.gateTier !== null && input.gateTier < current.gateTier) forbidden();
    if (current.gateTier === null && current.gateKind !== null) forbidden();
  }
  if (input.gateTier === null) return;
  const floor = (await loadLoopRules(db, input.routerAgentId)).gateKinds[input.gateKind]?.floor;
  if (floor !== undefined && input.gateTier < floor) throw new Error("gate_tier_below_floor");
}

export const MIN_GATE_TIER = 1;
export const MAX_GATE_TIER = 5;

/**
 * Sets a gate set's tier (#721 §11). A person who owns the set sets any tier 1-5, or clears it (null: people only). A
 * run of the set's router (or one it started) only raises a tier it has: never sets one on an untiered set, never
 * lowers or clears one, and never goes below its kind's floor. A missing set and one the viewer may not change
 * answer alike (document_review_forbidden).
 */
export async function setGateTier(
  db: PrismaClient,
  input: { setId: string; tier: number | null; viewer: Viewer },
): Promise<void> {
  const { viewer } = input;
  if (viewer.kind === "guest") return forbidden();
  if (
    input.tier !== null &&
    (!Number.isInteger(input.tier) || input.tier < MIN_GATE_TIER || input.tier > MAX_GATE_TIER)
  ) {
    throw new Error("document_review_state_invalid");
  }
  // Read, check and write in one serializable transaction: a racing change is retried against the tier it left.
  const changed = await inReviewTx(db, async (tx) => {
    const set = await tx.documentSet.findUnique({
      where: { id: input.setId },
      select: { ownerId: true, gate: true, gateKind: true, gateTier: true },
    });
    if (!set) return forbidden();
    if (viewer.kind === "principal") {
      if (viewer.shareLinkId !== undefined || set.ownerId === null || !actsAs(viewer).includes(set.ownerId)) {
        return forbidden();
      }
    } else {
      if (input.tier === null || !set.gate || set.gateKind === null || set.gateTier === null) return forbidden();
      const routerAgentId = await routerOfSet(tx, input.setId);
      if (!routerAgentId || !(await runIsOrStartedBy(tx, viewer.runId, routerAgentId))) return forbidden();
      await assertAgentTier(tx, { routerAgentId, current: set, gateKind: set.gateKind, gateTier: input.tier });
    }
    if (set.gateTier === input.tier) return false;
    await tx.documentSet.update({ where: { id: input.setId }, data: { gateTier: input.tier } });
    return true;
  });
  if (!changed) return;
  const docs = await db.document.findMany({ where: { setId: input.setId }, select: { id: true } });
  for (const d of docs) await notifyDocumentChange(db, d.id, "review");
}

export async function setGate(
  db: PrismaClient,
  input: { setId: string; gate: boolean; viewer: Viewer },
): Promise<void> {
  const { viewer } = input;
  if (viewer.kind === "guest") return forbidden();
  const set = await db.documentSet.findUnique({
    where: { id: input.setId },
    select: { ownerId: true, gate: true, planSet: { select: { id: true } } },
  });
  // A missing set and one the viewer does not own answer alike: a refusal never confirms a set exists.
  if (!set) return forbidden();
  if (viewer.kind === "principal") {
    if (set.ownerId === null || !actsAs(viewer).includes(set.ownerId)) return forbidden();
  } else {
    if (!input.gate) return forbidden();
    if (!(await isRouterRunFor(db, { runId: viewer.runId, setId: input.setId }))) return forbidden();
  }
  // A report (plans/report.ts) is read, never decided: it is never a gate.
  if (input.gate && set.planSet && (await planSetIsReport(db, set.planSet.id))) {
    throw new Error("document_review_state_invalid");
  }
  if (set.gate === input.gate) return;
  await db.documentSet.update({ where: { id: input.setId }, data: { gate: input.gate } });
  const docs = await db.document.findMany({ where: { setId: input.setId }, select: { id: true } });
  for (const d of docs) await notifyDocumentChange(db, d.id, "review");
}

export async function setStatusPage(
  db: PrismaClient,
  input: { documentId: string; statusPage: boolean; viewer: Viewer },
): Promise<void> {
  const { viewer } = input;
  if (viewer.kind === "guest") return forbidden();
  const access = await documentAccess(db, input.documentId, viewer);
  if (access === "none") throw new Error("document_not_found");
  const doc = await db.document.findUnique({
    where: { id: input.documentId },
    select: { statusPage: true, agentId: true, planSetId: true },
  });
  if (!doc) throw new Error("document_not_found");
  if (viewer.kind === "principal") {
    if (access !== "owner") return forbidden();
  } else {
    // An agent marks only its own new document, as a router's run does at doc_create.
    if (!input.statusPage || doc.agentId !== viewer.agentId || (await routerForRun(db, viewer.runId)) === null) {
      return forbidden();
    }
  }
  if (doc.statusPage === input.statusPage) return;
  if (input.statusPage && doc.planSetId !== null) throw new Error("document_review_state_invalid");
  // History, state and write in one Serializable transaction: a submit racing this one cannot slip between them.
  await inReviewTx(db, async (tx) => {
    if (input.statusPage) {
      const history = await tx.documentReviewEvent.findFirst({
        where: { documentId: input.documentId, kind: { in: ["submitted", "finished"] } },
        select: { id: true },
      });
      const row = await tx.document.findUniqueOrThrow({
        where: { id: input.documentId },
        select: { reviewState: true },
      });
      // A document people were asked about, or that was finished, is no status page.
      if (history || row.reviewState !== "draft") throw new Error("document_review_state_invalid");
    }
    await tx.document.update({ where: { id: input.documentId }, data: { statusPage: input.statusPage } });
  });
  await notifyDocumentChange(db, input.documentId, "review");
}
