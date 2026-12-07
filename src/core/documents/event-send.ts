/**
 * Sending one document event (events.ts). Split out so origin-events.ts can send without importing events.ts, which
 * fans a "review" event out to a document's origin through it. Ids and a kind only; never throws.
 */
import { z } from "zod";
import type { PrismaClient } from "#prisma";
import { logger } from "../logger.js";

export const DOCUMENTS_CHANNEL = "wardby_documents";

export const DOCUMENT_EVENT_KINDS = ["thread", "comment", "version", "share", "review"] as const;
export type DocumentEventKind = (typeof DOCUMENT_EVENT_KINDS)[number];

export const DocumentEventSchema = z
  .object({
    documentId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    kind: z.enum(DOCUMENT_EVENT_KINDS),
  })
  .strict();
export type DocumentEvent = z.infer<typeof DocumentEventSchema>;

const log = logger.child({ module: "document-events" });

/** Tells every replica that one document changed, and nothing else. Never throws. */
export async function sendDocumentEvent(
  db: Pick<PrismaClient, "$executeRaw">,
  documentId: string,
  kind: DocumentEventKind,
): Promise<void> {
  try {
    const payload = JSON.stringify(DocumentEventSchema.parse({ documentId, kind }));
    // $executeRaw, not $queryRaw: pg_notify returns void, which Prisma cannot read as a row.
    await db.$executeRaw`SELECT pg_notify(${DOCUMENTS_CHANNEL}, ${payload})`;
  } catch (err) {
    log.warn({ kind, errorName: err instanceof Error ? err.name : typeof err }, "could not send a document event");
  }
}
