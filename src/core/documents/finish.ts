/**
 * Finish (#721): the author closes working material the next stage reads, without review. The document's own agent
 * (doc_finish) or the person who owns it (finish_document) moves a draft to `finished` with one `finished` event,
 * which the review router is told about as it is told about a submit. Refused with document_finish_refused and a
 * reason (`cause`, review.ts finishRefusal). A new version of a finished document takes it back to draft
 * (review.ts recomputeAfterPublish, `reworked`).
 *
 * The action follows review.ts: one Serializable transaction that reads the document, its placement and whether it
 * was ever submitted, checks, and records the event; live pages and the review hooks are told after the commit. A
 * finish and a submit racing on one document cannot both land: one sees the other's write and is refused.
 *
 * Secrets: the note is redacted by exact value against the document agent's secret values before the transaction
 * (storedNote); errors are codes and reasons, never text.
 */
import type { PrismaClient } from "#prisma";
import { atLeast } from "../grants.js";
import { documentAccess, requireDocumentAccess, type Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { runReviewHooks } from "./review-hooks.js";
import {
  actionTime,
  finishRefusal,
  getReviewView,
  inReviewTx,
  readReview,
  record,
  storedNote,
  type Cipher,
  type FinishRefusal,
  type ReviewView,
} from "./review.js";

export type { FinishRefusal } from "./review.js";

/** What each refusal means, for the agent tool and MCP alike (the same words on both paths). */
export const FINISH_REFUSAL_TEXT: Record<FinishRefusal, string> = {
  gate: "The document is in a gate set: a person decides it, so an agent cannot finish it.",
  submitted: "The document was submitted for review: once people were asked, only people move it.",
  state: "Only a draft can be finished.",
  author: "Only the document's own agent, or the person who owns it, can finish it.",
  plan: "A plan's documents are never finished: their approval is a person's decision.",
  status_page: "A status page reports progress and is never finished.",
};

/** The refusal reason of a document_finish_refused error, or null for any other error. */
export function finishRefusalOf(err: unknown): FinishRefusal | null {
  if (!(err instanceof Error) || err.message !== "document_finish_refused") return null;
  return typeof err.cause === "string" && err.cause in FINISH_REFUSAL_TEXT ? (err.cause as FinishRefusal) : null;
}

export async function finishDocument(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: Viewer; note?: string },
): Promise<ReviewView> {
  const { viewer } = input;
  // No access at all is document_not_found, as everywhere: a refusal never confirms a document exists.
  const doc = await requireDocumentAccess(db, input.documentId, viewer, "read");
  const note = await storedNote(db, cipher, doc.agentId, input.note);
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      const access = await documentAccess(tx, input.documentId, viewer);
      if (access === "none") throw new Error("document_not_found");
      const { doc: row, rule, lastEventAt } = await readReview(tx, input.documentId);
      // Read in this transaction, so a submit that commits first refuses this finish (and the other way round).
      const submitted =
        viewer.kind === "agent" &&
        (await tx.documentReviewEvent.findFirst({
          where: { documentId: row.id, kind: "submitted" },
          select: { id: true },
        })) !== null;
      const refusal = finishRefusal({ viewer, access, doc: row, submitted });
      if (refusal) throw new Error("document_finish_refused", { cause: refusal });
      // The document's own agent still needs write on it now.
      if (viewer.kind === "agent" && !atLeast("document", access, "write")) throw new Error("document_access_denied");
      eventIds.push(
        await record(tx, {
          documentId: row.id,
          viewer,
          kind: "finished",
          from: row.reviewState,
          to: "finished",
          versionNumber: rule.currentVersion,
          at: await actionTime(tx, lastEventAt),
          note,
        }),
      );
    },
    eventIds,
  );
  await notifyDocumentChange(db, input.documentId, "review");
  await runReviewHooks(db, {
    documentId: input.documentId,
    eventIds,
    actorId: viewer.kind === "principal" ? viewer.principalId : null,
  });
  return getReviewView(db, input.documentId, viewer, cipher);
}
