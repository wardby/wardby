/**
 * Waiting for me's late verdict changes (#721 recovery 2): a reviewer of an input changed their verdict (approve ⇄
 * request changes) after the document written from it was started. That document does not see the change, so the
 * people who can act on it are asked: the owner of the document written from it (who can send it on to its agent)
 * and the owner of the input. "<Reviewer> changed their verdict to request changes after <document> was started",
 * with Send on and Open.
 *
 * One rule decides what is late: late-notes.ts lateNotes, on the written document's readable inputs (the same list
 * the document's Comments on inputs shows and a send takes). This module only finds the candidates: verdicts given
 * in the last LATE_VERDICT_DAYS on an input of a document's current version, where the viewer owns the input or that
 * document, at most LATE_VERDICT_CANDIDATES of them.
 *
 * Output: names, titles, ids, a verdict word and times, as the document's own Comments panel shows them to the same
 * viewer. No note text is read into a row.
 */
import type { PrismaClient } from "#prisma";
import type { Viewer } from "../documents/access.js";
import { inputThreadsSendRefusal, readableInputs } from "../documents/input-threads.js";
import { lateNotes } from "../documents/late-notes.js";
import { documentsOfHeldWork } from "../documents/hold.js";
import type { LateVerdictAsk } from "./waiting-summary-text.js";

export type { LateVerdictAsk } from "./waiting-summary-text.js";

/** How far back a verdict is looked at. */
export const LATE_VERDICT_DAYS = 30;
/** The most candidate (reviewer, document) pairs one read checks. */
const LATE_VERDICT_CANDIDATES = 50;

/** The late verdict changes that ask `principalId`, newest first. */
export async function lateVerdictAsks(
  db: PrismaClient,
  principalId: string,
  now: Date = new Date(),
  /** `sendChecks: false`: for a count only (the other tabs' badge), so canSend is false and no send check runs. */
  opts: { sendChecks?: boolean } = {},
): Promise<LateVerdictAsk[]> {
  const since = new Date(now.getTime() - LATE_VERDICT_DAYS * 24 * 3600_000);
  const candidates = await db.$queryRaw<{ documentId: string; reviewerId: string }[]>`
    SELECT DISTINCT d."id" AS "documentId", r."id" AS "reviewerId", r."verdictAt"
    FROM "DocumentReviewer" r
    JOIN "Document" x ON x."id" = r."documentId"
    JOIN "DocumentVersion" v ON v."inputVersions" ? r."documentId"
    JOIN "Document" d ON d."currentVersionId" = v."id" AND d."id" <> r."documentId"
    WHERE r."verdictAt" > ${since}
      AND r."verdict" IN ('approved', 'changes_requested')
      AND (d."ownerId" = ${principalId} OR x."ownerId" = ${principalId})
      AND d."reviewState" <> 'archived'
    ORDER BY r."verdictAt" DESC
    LIMIT ${LATE_VERDICT_CANDIDATES}`;
  if (candidates.length === 0) return [];
  const viewer: Viewer = { kind: "principal", principalId };
  const byDoc = new Map<string, Set<string>>();
  for (const c of candidates) byDoc.set(c.documentId, (byDoc.get(c.documentId) ?? new Set()).add(c.reviewerId));
  const docs = new Map(
    (
      await db.document.findMany({
        where: { id: { in: [...byDoc.keys()] } },
        select: { id: true, title: true, ownerId: true },
      })
    ).map((d) => [d.id, d]),
  );
  // A document whose work is parked, stopped or marked done asks nobody (#721 X2): no late verdict item for it.
  const ended = await documentsOfHeldWork(db, [...byDoc.keys()]);
  const out: LateVerdictAsk[] = [];
  for (const [documentId, reviewerIds] of byDoc) {
    if (ended.has(documentId)) continue;
    const doc = docs.get(documentId);
    if (!doc) continue;
    // Only inputs this viewer reads (none for a document they cannot read): the panel's own list.
    const inputs = await readableInputs(db, documentId, viewer).catch(() => []);
    if (inputs.length === 0) continue;
    const late = await lateNotes(db, documentId, inputs);
    const items = late.open.filter((n) => n.changedTo !== null && reviewerIds.has(n.id));
    if (items.length === 0) continue;
    const canSend =
      opts.sendChecks !== false &&
      doc.ownerId === principalId &&
      (await inputThreadsSendRefusal(db, documentId, viewer)) === null;
    for (const n of items) {
      out.push({
        id: n.id,
        documentId,
        title: doc.title,
        pagePath: `/d/${documentId}`,
        reviewer: n.reviewer,
        changedTo: n.changedTo!,
        inputDocumentId: n.input.id,
        canSend,
        updatedAt: n.noteAt,
      });
    }
  }
  return out.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.id.localeCompare(b.id));
}
