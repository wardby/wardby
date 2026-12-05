/**
 * Replace (#721): a newer document marks older ones replaced ("QA round 2" by "QA round 3"). The document's own
 * agent (doc_create and doc_publish_version `replaces`) or a person who can write the older ones (replace_document)
 * moves each to `replaced`, a locked state, with `replacedById` and one `replaced` event. Reopening a replaced
 * document takes it back (review.ts reopenDocument clears the link).
 *
 * Scope: every older document is in the same set as the newer one or was written by the same agent. Never a
 * plan's document (its approval is a person's decision). An agent replaces only what nobody is deciding: a
 * document in review is replaced only by a person. Refused with document_replace_refused and a reason (`cause`:
 * scope, state, plan or self), and then nothing changes: all of it is one Serializable transaction, and the review
 * hooks run once afterwards with every event id, so the router hears the action once.
 *
 * Secrets: no agent-written text is stored (no note); errors are codes and reasons, never text.
 */
import type { PrismaClient } from "#prisma";
import { atLeast } from "../grants.js";
import { requestBlockWritesForDocument } from "../work/block-writer.js";
import { documentAccess, requireDocumentAccess, type Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { runReviewHooks } from "./review-hooks.js";
import { actionTime, inReviewTx, readReview, record, type Cipher } from "./review.js";

export const MAX_REPLACES = 20;

export type ReplaceRefusal = "scope" | "state" | "plan" | "self" | "status_page";

/** What each refusal means, for the agent tools and MCP alike (the same words on both paths). */
export const REPLACE_REFUSAL_TEXT: Record<ReplaceRefusal, string> = {
  scope: `Only documents of the same set, or written by the same agent, can be replaced, at most ${MAX_REPLACES} at a time, and only ones you can write.`,
  state:
    "A document someone is deciding (in review) is replaced only by a person; an archived or already replaced document is not replaced again.",
  plan: "A plan's documents are never replaced: their approval is a person's decision.",
  self: "A document cannot replace itself.",
  status_page: "A status page reports progress: it is never replaced, and it replaces nothing.",
};

/** The refusal reason of a document_replace_refused error, or null for any other error. */
export function replaceRefusalOf(err: unknown): ReplaceRefusal | null {
  if (!(err instanceof Error) || err.message !== "document_replace_refused") return null;
  return typeof err.cause === "string" && err.cause in REPLACE_REFUSAL_TEXT ? (err.cause as ReplaceRefusal) : null;
}

const refuse = (cause: ReplaceRefusal): never => {
  throw new Error("document_replace_refused", { cause });
};

/** States a document can be replaced from; in_review only by a person (the agent rule is checked beside this). */
const REPLACEABLE = new Set(["draft", "changes_requested", "finished", "approved", "rejected"]);

/**
 * Marks `replacedIds` replaced by `byDocumentId`. Returns the ids that were replaced (one already replaced by this
 * document is left as it is and not returned). `cipher` is unused: no text is stored.
 */
export async function replaceDocuments(
  db: PrismaClient,
  _cipher: Cipher,
  input: { byDocumentId: string; replacedIds: string[]; viewer: Viewer },
): Promise<string[]> {
  const { viewer, byDocumentId } = input;
  if (viewer.kind === "guest") throw new Error("document_review_forbidden");
  const ids = [...new Set(input.replacedIds)];
  if (ids.length > MAX_REPLACES) refuse("scope");
  // No access at all is document_not_found, as everywhere: a refusal never confirms a document exists.
  await requireDocumentAccess(db, byDocumentId, viewer, "read");
  if (ids.length === 0) return [];
  const eventIds: string[] = [];
  const replaced: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      replaced.length = 0;
      const by = await tx.document.findUnique({
        where: { id: byDocumentId },
        select: { id: true, agentId: true, setId: true, reviewState: true, planSetId: true, statusPage: true },
      });
      if (!by) throw new Error("document_not_found");
      const byAccess = await documentAccess(tx, byDocumentId, viewer);
      if (byAccess === "none") throw new Error("document_not_found");
      // An agent replaces with its own document only, and a person needs to be able to write what is replaced.
      if (viewer.kind === "agent" && (by.agentId !== viewer.agentId || !atLeast("document", byAccess, "write"))) {
        refuse("scope");
      }
      if (ids.includes(byDocumentId)) refuse("self");
      // A status page never replaces anything, and is never replaced (below).
      if (by.statusPage) refuse("status_page");
      for (const id of ids) {
        // Unreadable or missing is a scope refusal, so a refusal never confirms a document exists.
        const access = await documentAccess(tx, id, viewer);
        if (access === "none") refuse("scope");
        const { doc, rule, lastEventAt } = await readReview(tx, id);
        // A plan's document is named before the write check: nobody replaces one, whatever they can write.
        if (doc.planSetId !== null || by.planSetId !== null) refuse("plan");
        if (!atLeast("document", access, "write")) refuse("scope");
        if (doc.statusPage) refuse("status_page");
        const row = await tx.document.findUniqueOrThrow({ where: { id }, select: { replacedById: true } });
        const sameSet = by.setId !== null && doc.setId === by.setId;
        const sameAgent = by.agentId !== null && doc.agentId === by.agentId;
        if (!sameSet && !sameAgent) refuse("scope");
        // Already replaced by this document: nothing to do.
        if (doc.reviewState === "replaced" && row.replacedById === byDocumentId) continue;
        const waiting = doc.reviewState === "in_review";
        if (!REPLACEABLE.has(doc.reviewState) && !(waiting && viewer.kind === "principal")) refuse("state");
        // A newer document that is itself replaced or archived replaces nothing.
        if (by.reviewState === "replaced" || by.reviewState === "archived") refuse("state");
        eventIds.push(
          await record(tx, {
            documentId: id,
            viewer,
            kind: "replaced",
            from: doc.reviewState,
            to: "replaced",
            versionNumber: rule.currentVersion,
            at: await actionTime(tx, lastEventAt),
            extra: { replacedBy: { connect: { id: byDocumentId } } },
          }),
        );
        replaced.push(id);
      }
    },
    eventIds,
  );
  if (replaced.length === 0) return [];
  for (const id of [...replaced, byDocumentId]) await notifyDocumentChange(db, id, "review");
  // The hooks take one document per action: the newer one, with every event. The older ones' issue blocks are
  // asked for here (runReviewHooks asks for the newer one's).
  for (const id of replaced) await requestBlockWritesForDocument(db, id);
  await runReviewHooks(db, {
    documentId: byDocumentId,
    eventIds,
    actorId: viewer.kind === "principal" ? viewer.principalId : null,
  });
  return replaced;
}
