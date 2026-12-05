/**
 * Gates and status pages (#721). A gate is a set a person decides: agents never finish its documents, and the loop
 * holds until it is approved. A status page reports progress: always Working, never submitted, finished or replaced.
 *
 * Who may set them: a set's gate by the set's owner, or by an agent running as the set's router or started by it
 * (isRouterRunFor); an agent only turns it on, only a person turns it off. A status page by the document's owner,
 * or at doc_create by an agent whose run tree has a router. Refusals are `document_review_forbidden`; a status page
 * with any submitted or finished history is `document_review_state_invalid`.
 *
 * Secrets: no text is stored or logged; errors are codes.
 */
import type { PrismaClient } from "#prisma";
import { resolveRouter, routerForRun } from "../review-routing/lineage.js";
import { documentAccess, type Viewer } from "./access.js";
import { inReviewTx } from "./review.js";
import { notifyDocumentChange } from "./events.js";

const MAX_DEPTH = 32;

/**
 * True when the run is the set's router run, or a run the set's router started (its `parentRunId` chain reaches a
 * run of that agent). The router is the one routing resolves for the set (lineage.ts resolveRouter): the recorded
 * `routerAgentId` only while that agent is still a router the set's owner can run, else the writer's reviewRouter.
 * Used for the gate here, and for pinning, gate tiers and labels. False for a missing set or run, or a set with no
 * router.
 */
export async function isRouterRunFor(db: PrismaClient, input: { runId: string; setId: string }): Promise<boolean> {
  const set = await db.documentSet.findUnique({
    where: { id: input.setId },
    select: { agentId: true, ownerId: true, routerAgentId: true, createdByRunId: true },
  });
  if (!set) return false;
  const router = await resolveRouter(db, {
    routerAgentId: set.routerAgentId,
    writerAgentId: set.agentId,
    ownerId: set.ownerId,
    recordedByRunId: set.createdByRunId,
  });
  if (!router) return false;
  return runIsOrStartedBy(db, input.runId, router);
}

/** True when the run is a run of `agentId`, or one that agent's run started (its `parentRunId` chain reaches one). */
export async function runIsOrStartedBy(db: PrismaClient, runId: string, agentId: string): Promise<boolean> {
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
  input: { runId: string; setId: string | null; gate?: boolean; statusPage?: boolean },
): Promise<void> {
  if (input.gate) {
    const ok = input.setId
      ? await isRouterRunFor(db, { runId: input.runId, setId: input.setId })
      : (await routerForRun(db, input.runId)) !== null;
    if (!ok) forbidden();
  }
  if (input.statusPage && (await routerForRun(db, input.runId)) === null) forbidden();
}

export async function setGate(
  db: PrismaClient,
  input: { setId: string; gate: boolean; viewer: Viewer },
): Promise<void> {
  const { viewer } = input;
  if (viewer.kind === "guest") return forbidden();
  const set = await db.documentSet.findUnique({ where: { id: input.setId }, select: { ownerId: true, gate: true } });
  // A missing set and one the viewer does not own answer alike: a refusal never confirms a set exists.
  if (!set) return forbidden();
  if (viewer.kind === "principal") {
    if (set.ownerId === null || !actsAs(viewer).includes(set.ownerId)) return forbidden();
  } else {
    if (!input.gate) return forbidden();
    if (!(await isRouterRunFor(db, { runId: viewer.runId, setId: input.setId }))) return forbidden();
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
