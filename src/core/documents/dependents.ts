/**
 * The documents built on a document (its dependents): those whose current version records it as an input
 * (`DocumentVersion.inputVersions`, input-changed.ts). Kept apart from input-changed.ts so the comment code can tell
 * dependents' pages about an input's thread changes without importing the review code.
 *
 * Events carry ids and a kind only (events.ts): no title, body or name travels this path. Failures are logged by
 * error name only.
 */
import type { PrismaClient } from "#prisma";
import { notifyDocumentChange, type DocumentEventKind } from "./events.js";
import { logger } from "../logger.js";

const log = logger.child({ module: "document-dependents" });

/** The most dependents one publish (or one thread change) notifies (each is one id-only document event). */
export const DEPENDENTS_NOTIFY_MAX = 200;

/**
 * The documents whose current version records `inputId` as an input (the ones an edit of it may flag), at most
 * `limit`. Uses the GIN index on `DocumentVersion.inputVersions`.
 */
export async function dependentsOf(
  db: Pick<PrismaClient, "$queryRaw">,
  inputId: string,
  limit = DEPENDENTS_NOTIFY_MAX,
): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT d."id" FROM "DocumentVersion" v JOIN "Document" d ON d."currentVersionId" = v."id"
    WHERE v."inputVersions" ? ${inputId} AND d."id" <> ${inputId}
    LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

/**
 * The documents whose current version records any of `inputIds` as an input, at most `limit`: dependentsOf for
 * several inputs in one query (a set's members, for a router start). Uses the same GIN index.
 */
export async function dependentsOfAny(
  db: Pick<PrismaClient, "$queryRaw">,
  inputIds: readonly string[],
  limit = DEPENDENTS_NOTIFY_MAX,
): Promise<string[]> {
  if (inputIds.length === 0) return [];
  const ids = [...inputIds];
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT d."id" FROM "DocumentVersion" v JOIN "Document" d ON d."currentVersionId" = v."id"
    WHERE v."inputVersions" ?| ${ids}::text[] AND NOT (d."id" = ANY(${ids}::text[]))
    LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

/**
 * The documents whose Comments panel may list `inputId`'s threads (input-threads.ts): its dependents, and the other
 * documents of their sets (the set's Inputs rail is every member's), at most DEPENDENTS_NOTIFY_MAX, the input
 * itself left out.
 */
export async function threadDependentsOf(db: Pick<PrismaClient, "$queryRaw">, inputId: string): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    WITH direct AS (
      SELECT d."id", d."setId", d."planSetId" FROM "DocumentVersion" v JOIN "Document" d ON d."currentVersionId" = v."id"
      WHERE v."inputVersions" ? ${inputId} AND d."id" <> ${inputId}
      LIMIT ${DEPENDENTS_NOTIFY_MAX}
    )
    SELECT "id" FROM direct
    UNION
    SELECT s."id" FROM "Document" s JOIN direct ON
      (direct."setId" IS NOT NULL AND s."setId" = direct."setId")
      OR (direct."planSetId" IS NOT NULL AND s."planSetId" = direct."planSetId")
    WHERE s."id" <> ${inputId}
    LIMIT ${DEPENDENTS_NOTIFY_MAX}`;
  return rows.map((r) => r.id);
}

/**
 * After a comment or thread of `documentId` changes: its own event, then the same id-only event for each document
 * whose Comments panel lists its threads as input comments (threadDependentsOf), so their open pages refetch through
 * the access-checked page API. Never throws.
 */
export async function notifyThreadChange(
  db: Pick<PrismaClient, "$queryRaw" | "$executeRaw">,
  documentId: string,
  kind: Extract<DocumentEventKind, "thread" | "comment">,
): Promise<void> {
  await notifyDocumentChange(db, documentId, kind);
  await notifyThreadDependents(db, documentId, kind);
}

/**
 * The same id-only event for each document whose Comments panel lists `inputId`'s threads or late verdict notes
 * (threadDependentsOf), without the input's own. Never throws.
 */
export async function notifyThreadDependents(
  db: Pick<PrismaClient, "$queryRaw" | "$executeRaw">,
  inputId: string,
  kind: Extract<DocumentEventKind, "thread" | "comment">,
): Promise<void> {
  let ids: string[];
  try {
    ids = await threadDependentsOf(db, inputId);
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "could not find a document's dependents");
    return;
  }
  for (const id of ids) await notifyDocumentChange(db, id, kind);
}
