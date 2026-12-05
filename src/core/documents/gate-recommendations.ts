/**
 * Shadow calls (#721 §11): `doc_recommend_gate` records an agent's call (accept, decline or changes) on a Waiting
 * document of a gate set while a person still decides. It changes nothing on the document; it is evidence for the
 * agent's level (agent-levels.ts). One call per agent per document version: a later call replaces it. An agent that
 * wrote the document or any document of its set may not call it (gate_self_call), and such calls never count.
 *
 * Secrets: the note is agent-written, so it is length-checked and redacted by exact value against the document
 * agent's and the calling agent's secret values before it is stored. Errors are codes; nothing here logs.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { requireDocumentAccess, type DocumentDb, type Viewer } from "./access.js";
import { redactForDocumentAgent } from "./redact.js";
import { inReviewTx, storedNote, type Cipher } from "./review.js";
import { resolveRouter } from "../review-routing/lineage.js";

export type GateVerdict = "accept" | "decline" | "changes";
export const GATE_VERDICTS: readonly GateVerdict[] = ["accept", "decline", "changes"];

/**
 * An agent's note as it is stored: storedNote (the document agent's values), then the acting agent's values too.
 * `actingAgentId` null (a person acting): the document agent's values only.
 */
export async function agentNote(
  db: PrismaClient,
  cipher: Cipher,
  documentAgentId: string | null,
  actingAgentId: string | null,
  note: string | undefined,
): Promise<string | null> {
  const stored = await storedNote(db, cipher, documentAgentId, note);
  if (stored === null || actingAgentId === null || actingAgentId === documentAgentId) return stored;
  return redactForDocumentAgent(db, cipher, actingAgentId, stored);
}

const setSelect = {
  select: {
    id: true,
    gate: true,
    gateKind: true,
    gateTier: true,
    agentId: true,
    ownerId: true,
    routerAgentId: true,
    createdByRunId: true,
  },
} as const;

/** The gate set of a document and its loop's router: null when it is in no gate set with a kind, or has no router. */
export async function gateOfDocument(db: DocumentDb, documentId: string) {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: { agentId: true, planSetId: true, set: setSelect },
  });
  if (!doc) throw new Error("document_not_found");
  const set = doc.planSetId === null ? doc.set : null;
  if (!set?.gate || !set.gateKind) return null;
  const routerAgentId = await resolveRouter(db, {
    routerAgentId: set.routerAgentId,
    writerAgentId: set.agentId,
    ownerId: set.ownerId,
    recordedByRunId: set.createdByRunId,
  });
  if (!routerAgentId) return null;
  return { documentAgentId: doc.agentId, set, gateKind: set.gateKind, routerAgentId };
}

/** Whether the agent wrote the document or any document of the set (as its own agent, or in a run of it). */
export async function wroteInSet(
  tx: Pick<Prisma.TransactionClient, "document" | "documentVersion" | "run">,
  agentId: string,
  setId: string,
): Promise<boolean> {
  if (await tx.document.findFirst({ where: { setId, agentId }, select: { id: true } })) return true;
  const versions = await tx.documentVersion.findMany({
    where: { document: { setId }, runId: { not: null } },
    distinct: ["runId"],
    select: { runId: true },
  });
  const runIds = versions.flatMap((v) => (v.runId ? [v.runId] : []));
  if (runIds.length === 0) return false;
  return (await tx.run.count({ where: { id: { in: runIds }, agentId } })) > 0;
}

export async function recommendGate(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer & { kind: "agent" }; verdict: GateVerdict; note?: string },
): Promise<void> {
  const { viewer } = input;
  if (!GATE_VERDICTS.includes(input.verdict)) throw new Error("document_review_state_invalid");
  await requireDocumentAccess(db, input.documentId, viewer, "read");
  const gate = await gateOfDocument(db, input.documentId);
  if (!gate) throw new Error("document_review_state_invalid");
  // No call on a set the agent wrote in: a writer grading its own work would earn a level from it (gate_self_call).
  if (await wroteInSet(db, viewer.agentId, gate.set.id)) throw new Error("gate_self_call");
  const note = await agentNote(db, cipher, gate.documentAgentId, viewer.agentId, input.note);
  await inReviewTx(db, async (tx) => {
    await requireDocumentAccess(tx, input.documentId, viewer, "read");
    const doc = await tx.document.findUniqueOrThrow({
      where: { id: input.documentId },
      select: { reviewState: true, statusPage: true, setId: true, currentVersion: { select: { number: true } } },
    });
    // A call is on a Waiting document, in the same gate set and kind as read above.
    const set = doc.setId
      ? await tx.documentSet.findUnique({ where: { id: doc.setId }, select: { gate: true, gateKind: true } })
      : null;
    if (
      doc.reviewState !== "in_review" ||
      doc.statusPage ||
      !doc.currentVersion ||
      doc.setId !== gate.set.id ||
      !set?.gate ||
      set.gateKind !== gate.gateKind
    ) {
      throw new Error("document_review_state_invalid");
    }
    if (await wroteInSet(tx, viewer.agentId, gate.set.id)) throw new Error("gate_self_call");
    const versionNumber = doc.currentVersion.number;
    const now = new Date();
    await tx.gateRecommendation.upsert({
      where: {
        documentId_versionNumber_agentId: { documentId: input.documentId, versionNumber, agentId: viewer.agentId },
      },
      create: {
        documentId: input.documentId,
        versionNumber,
        agentId: viewer.agentId,
        runId: viewer.runId,
        routerAgentId: gate.routerAgentId,
        gateKind: gate.gateKind,
        verdict: input.verdict,
        note,
        createdAt: now,
      },
      // A later call replaces the earlier one, and its time.
      update: {
        runId: viewer.runId,
        routerAgentId: gate.routerAgentId,
        gateKind: gate.gateKind,
        verdict: input.verdict,
        note,
        createdAt: now,
      },
    });
  });
}
