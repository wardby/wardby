/**
 * Spot checks (#721 §11): a share of agent acceptances, per tier (the router's spotCheckRates, set only by its owner),
 * goes to the router's owner to look at again. Selection is a fixed fraction of a sha256 of the event id, so the same
 * acceptance is always selected or never. The check shows in that person's "Waiting for me" as a spot check, without
 * reopening anything; they mark it OK, or reopen the document, which marks it disagreed and counts as a serious miss
 * against the agent (agent-levels.ts).
 *
 * Ids, numbers and booleans only. Errors are codes; nothing here logs.
 */
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "#prisma";
import type { Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";

/** Whether the acceptance `eventId` is selected at `rate` (0-1): the first 8 hex digits of sha256(id) as a fraction. */
export function spotCheckSelected(eventId: string, rate: number): boolean {
  if (!(rate > 0)) return false;
  if (rate >= 1) return true;
  const n = parseInt(createHash("sha256").update(eventId).digest("hex").slice(0, 8), 16);
  return n / 0x1_0000_0000 < rate;
}

type Tx = Prisma.TransactionClient;

/** In the acceptance's transaction: a spot check for the event when its tier's rate selects it. */
export async function createSpotCheckIn(
  tx: Pick<Tx, "spotCheck">,
  input: {
    eventId: string;
    documentId: string;
    routerAgentId: string;
    agentId: string;
    tier: number;
    assigneeId: string | null;
    rates: Record<string, number>;
  },
): Promise<boolean> {
  const rate = input.rates[String(input.tier)] ?? 0;
  if (!input.assigneeId || !spotCheckSelected(input.eventId, rate)) return false;
  await tx.spotCheck.create({
    data: {
      eventId: input.eventId,
      documentId: input.documentId,
      routerAgentId: input.routerAgentId,
      agentId: input.agentId,
      tier: input.tier,
      assigneeId: input.assigneeId,
    },
  });
  return true;
}

/** In a person's reopen transaction: the document's open spot checks are done, disagreed, by that person. */
export async function markSpotChecksDisagreedIn(
  tx: Pick<Tx, "spotCheck">,
  input: { documentId: string; byId: string; at: Date },
): Promise<void> {
  await tx.spotCheck.updateMany({
    where: { documentId: input.documentId, doneAt: null },
    data: { doneAt: input.at, doneById: input.byId, agreed: false },
  });
}

/**
 * The assignee marks a spot check. `agreed: true` marks it OK. `agreed: false` changes nothing here: the person is
 * sent to reopen the document (reopen_document), which marks it disagreed. Anyone but the assignee, or a missing
 * check, is spot_check_not_found; one already done is document_review_state_invalid.
 */
export async function completeSpotCheck(
  db: PrismaClient,
  input: { spotCheckId: string; viewer: Viewer; agreed: boolean },
): Promise<void> {
  const { viewer } = input;
  if (viewer.kind !== "principal" || viewer.shareLinkId !== undefined) throw new Error("spot_check_not_found");
  const actsFor = viewer.actsFor ?? [viewer.principalId];
  const check = await db.spotCheck.findUnique({
    where: { id: input.spotCheckId },
    select: { assigneeId: true, doneAt: true, documentId: true },
  });
  if (!check || !actsFor.includes(check.assigneeId)) throw new Error("spot_check_not_found");
  if (check.doneAt) throw new Error("document_review_state_invalid");
  if (!input.agreed) return;
  const done = await db.spotCheck.updateMany({
    where: { id: input.spotCheckId, doneAt: null },
    data: { doneAt: new Date(), doneById: viewer.principalId, agreed: true },
  });
  if (done.count === 0) throw new Error("document_review_state_invalid");
  await notifyDocumentChange(db, check.documentId, "review");
}

/** The open spot checks assigned to any of `assigneeIds` on `documentIds`, in one query (the work loader). */
export async function openSpotChecks(
  db: Pick<PrismaClient, "spotCheck">,
  assigneeIds: readonly string[],
  documentIds: string[],
): Promise<{ id: string; documentId: string; createdAt: Date }[]> {
  if (assigneeIds.length === 0 || documentIds.length === 0) return [];
  return db.spotCheck.findMany({
    where: { assigneeId: { in: [...assigneeIds] }, documentId: { in: documentIds }, doneAt: null },
    orderBy: { createdAt: "asc" },
    select: { id: true, documentId: true, createdAt: true },
  });
}
