/**
 * Document change events: after a write commits, the service code sends
 * `pg_notify('wardby_documents', '{"documentId":…,"kind":…}')`; every server
 * replica's documents bus (the shared LISTEN bus) hears it and the web layer
 * forwards it to the browsers streaming that document.
 *
 * Events carry ids and a kind only — never titles, Markdown, comment bodies
 * or names — so no content (and no secret value) can travel this path. A
 * browser that hears one refetches through the access-checked page API.
 *
 * Sent after the write commits, best effort: a failed notify is logged by
 * error name and never fails the write. A lost event is covered by the
 * client's refetch on every reconnect and the bus's resync.
 *
 * A "review" event (a review-state change) also reaches the documents the work came from (origin-events.ts): a brief's
 * page follows its next stage being submitted, approved or stopped, not only its first write (#721 critic check).
 */
import type { PrismaClient } from "#prisma";
import { createListenBus, type ListenBus, type ListenBusOptions } from "../listen-bus.js";
import { type DocumentEvent, DocumentEventSchema, DOCUMENTS_CHANNEL, sendDocumentEvent } from "./event-send.js";
import type { DocumentEventKind } from "./event-send.js";
import { canNotifyOrigin, notifyOriginOfDocument } from "./origin-events.js";

export {
  DOCUMENT_EVENT_KINDS,
  DOCUMENTS_CHANNEL,
  DocumentEventSchema,
  type DocumentEvent,
  type DocumentEventKind,
} from "./event-send.js";

export type DocumentEventBus = ListenBus<DocumentEvent>;

export function createDocumentEventBus(options: ListenBusOptions): DocumentEventBus {
  return createListenBus(
    { channel: DOCUMENTS_CHANNEL, name: "documents event bus", schema: DocumentEventSchema },
    options,
  );
}

/**
 * Tells every replica that a document changed; a review-state change also tells the documents its work came from.
 * Never throws.
 */
export async function notifyDocumentChange(
  db: Pick<PrismaClient, "$executeRaw">,
  documentId: string,
  kind: DocumentEventKind,
): Promise<void> {
  await sendDocumentEvent(db, documentId, kind);
  if (kind === "review" && canNotifyOrigin(db)) await notifyOriginOfDocument(db, documentId);
}
