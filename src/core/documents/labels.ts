/**
 * Loop labels (#721): each loop names its own labels, and each label is tied to one super state and, once Closed,
 * one outcome. A router agent declares them (`Agent.loopLabels`); a loop that declares none uses
 * DEFAULT_LOOP_LABELS. A document's label (`Document.label`) is set by `doc_set_label` / `set_document_label`, must be
 * declared by the document's router, and must fit the document's current state (labelFits); it is cleared on any
 * state change after which it no longer fits (review.ts record). **Labels never change behaviour.**
 *
 * Who may set one: a person with write access; an agent that is the document's own writer, or a run of (or started
 * by) the router resolved for the document (set-flags.ts isRouterRunFor). Setting `label: null` needs the same access.
 *
 * Errors are codes: `loop_labels_invalid` (parse; `cause` says which rule), `label_unknown`, `label_mismatch`,
 * `document_review_forbidden`.
 *
 * Secrets: the stored label is the declared name, redacted by exact value against the document agent's secret values
 * (redactForDocumentAgent). It reaches MCP output only as lifted text (work.ts) or in reviewText; it is never logged.
 */
import type { PrismaClient } from "#prisma";
import { liveAgentWhere } from "../live-agent.js";
import { resolveRouter } from "../review-routing/lineage.js";
import { requireDocumentAccess, type DocumentDb, type Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { redactForDocumentAgent } from "./redact.js";
import { outcome, superState, type Outcome, type ReviewState, type SuperState } from "./review-state.js";
import { isRouterRunFor, runIsOrStartedBy } from "./set-flags.js";
import { inReviewTx, type Cipher } from "./review.js";

export interface LoopLabel {
  name: string;
  superState: SuperState;
  /** Required exactly when superState is "closed". */
  outcome: Outcome | null;
}

/** The most labels one router may declare, and the longest name. */
export const MAX_LOOP_LABELS = 100;
export const MAX_LABEL_CHARS = 60;

export const DEFAULT_LOOP_LABELS: LoopLabel[] = [
  { name: "Draft", superState: "working", outcome: null },
  { name: "Changes requested", superState: "working", outcome: null },
  { name: "In review", superState: "waiting", outcome: null },
  { name: "Approved", superState: "closed", outcome: "accepted" },
  { name: "Declined", superState: "closed", outcome: "declined" },
  { name: "Not chosen", superState: "closed", outcome: "declined" },
  { name: "Finished", superState: "closed", outcome: "finished" },
  { name: "Replaced", superState: "closed", outcome: "replaced" },
];

export type LoopLabelsInvalidCause = "shape" | "too_many" | "name" | "duplicate" | "super_state" | "outcome";

const SUPER_STATES: readonly string[] = ["working", "waiting", "closed"];
const OUTCOMES: readonly string[] = ["accepted", "declined", "finished", "replaced"];

const invalidLabels = (cause: LoopLabelsInvalidCause): never => {
  throw new Error("loop_labels_invalid", { cause });
};

/** Validates a router's declared labels; names are trimmed. Throws `loop_labels_invalid` with the failing rule. */
export function parseLoopLabels(raw: unknown): LoopLabel[] {
  if (!Array.isArray(raw)) return invalidLabels("shape");
  if (raw.length > MAX_LOOP_LABELS) return invalidLabels("too_many");
  const seen = new Set<string>();
  return raw.map((item: unknown): LoopLabel => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return invalidLabels("shape");
    const { name, superState: sup, outcome: out } = item as Record<string, unknown>;
    if (typeof name !== "string") return invalidLabels("name");
    const trimmed = name.trim();
    if (trimmed.length < 1 || trimmed.length > MAX_LABEL_CHARS) return invalidLabels("name");
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return invalidLabels("duplicate");
    seen.add(key);
    if (typeof sup !== "string" || !SUPER_STATES.includes(sup)) return invalidLabels("super_state");
    const closed = sup === "closed";
    if (closed) {
      if (typeof out !== "string" || !OUTCOMES.includes(out)) return invalidLabels("outcome");
    } else if (out !== undefined && out !== null) {
      return invalidLabels("outcome");
    }
    return { name: trimmed, superState: sup as SuperState, outcome: closed ? (out as Outcome) : null };
  });
}

/** The label's super state and outcome equal the document state's. */
export function labelFits(label: LoopLabel, state: ReviewState): boolean {
  return label.superState === superState(state) && label.outcome === outcome(state);
}

/** A stored `loopLabels` value as the labels in force: the declared ones, or the defaults when none (or unreadable). */
export function labelsInForce(stored: unknown): LoopLabel[] {
  if (stored === null || stored === undefined) return DEFAULT_LOOP_LABELS;
  try {
    const parsed = parseLoopLabels(stored);
    return parsed.length ? parsed : DEFAULT_LOOP_LABELS;
  } catch {
    return DEFAULT_LOOP_LABELS;
  }
}

type LabelDb = DocumentDb & Pick<PrismaClient, "document">;

const setPick = { agentId: true, ownerId: true, routerAgentId: true, createdByRunId: true } as const;

/**
 * The router that routes this document's review actions (as review-routing/hook.ts resolves it: the plan's or set's
 * shared set, else the document itself), and the set that holds it, if any.
 */
export async function routerOfDocument(
  db: LabelDb,
  documentId: string,
): Promise<{ routerAgentId: string | null; setId: string | null }> {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    select: {
      agentId: true,
      ownerId: true,
      routerAgentId: true,
      versions: { where: { number: 1 }, select: { runId: true } },
      set: { select: { id: true, ...setPick } },
      planSet: { select: { set: { select: { id: true, ...setPick } } } },
    },
  });
  if (!doc) throw new Error("document_not_found");
  const set = doc.planSet ? doc.planSet.set : doc.set;
  const routerAgentId = await resolveRouter(
    db,
    set
      ? {
          routerAgentId: set.routerAgentId,
          writerAgentId: set.agentId,
          ownerId: set.ownerId,
          recordedByRunId: set.createdByRunId,
        }
      : {
          routerAgentId: doc.routerAgentId,
          writerAgentId: doc.agentId,
          ownerId: doc.ownerId,
          recordedByRunId: doc.versions[0]?.runId ?? null,
        },
  );
  return { routerAgentId, setId: set?.id ?? null };
}

/** The labels this document's router declares (or the defaults), and the router's id. */
export async function labelsForDocument(
  db: LabelDb,
  documentId: string,
): Promise<{ labels: LoopLabel[]; routerAgentId: string | null; setId: string | null }> {
  const { routerAgentId, setId } = await routerOfDocument(db, documentId);
  const router = routerAgentId
    ? await db.agent.findUnique({ where: liveAgentWhere({ id: routerAgentId }), select: { loopLabels: true } })
    : null;
  return { labels: labelsInForce(router?.loopLabels), routerAgentId, setId };
}

/**
 * After a state change: whether the document's stored label still names a label its router declares that fits
 * `state`. Used by review.ts record to clear it (a label naming nothing declared, or the wrong state, is cleared).
 */
export async function labelStillFits(db: LabelDb, documentId: string, label: string, state: ReviewState) {
  const { labels } = await labelsForDocument(db, documentId);
  const found = labels.find((l) => l.name.toLowerCase() === label.toLowerCase());
  return found !== undefined && labelFits(found, state);
}

const forbidden = (): never => {
  throw new Error("document_review_forbidden");
};

/** Sets (or, with null, clears) a document's label; returns what is stored. */
export async function setDocumentLabel(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; label: string | null; viewer: Viewer },
): Promise<{ label: string | null }> {
  const { viewer } = input;
  if (viewer.kind === "guest") return forbidden();
  // Read first: no access at all is document_not_found, as everywhere.
  const doc = await requireDocumentAccess(db, input.documentId, viewer, "read");
  if (viewer.kind === "principal") {
    await requireDocumentAccess(db, input.documentId, viewer, "write");
  } else {
    const found = await labelsForDocument(db, input.documentId);
    const own = doc.agentId === viewer.agentId;
    const routerRun = found.setId
      ? await isRouterRunFor(db, { runId: viewer.runId, setId: found.setId })
      : found.routerAgentId !== null && (await runIsOrStartedBy(db, viewer.runId, found.routerAgentId));
    if (!own && !routerRun) return forbidden();
    // The writer needs write on its document; the router runs on the read access its task grants.
    if (own && !routerRun) await requireDocumentAccess(db, input.documentId, viewer, "write");
  }

  if (input.label === null) {
    if (doc.label !== null) {
      await db.document.update({ where: { id: input.documentId }, data: { label: null } });
      await notifyDocumentChange(db, input.documentId, "review");
    }
    return { label: null };
  }

  const { labels } = await labelsForDocument(db, input.documentId);
  const wanted = input.label.trim().toLowerCase();
  const declared = labels.find((l) => l.name.toLowerCase() === wanted);
  if (!declared) throw new Error("label_unknown");
  // Redacted against the document agent's secret values and, for an agent caller, its own (a router run's).
  let name = await redactForDocumentAgent(db, cipher, doc.agentId, declared.name);
  if (viewer.kind === "agent" && viewer.agentId !== doc.agentId) {
    name = await redactForDocumentAgent(db, cipher, viewer.agentId, name);
  }
  // The state, the fit check and the write are one transaction: a state change cannot slip between them.
  const stored = await inReviewTx(db, async (tx) => {
    const row = await tx.document.findUniqueOrThrow({
      where: { id: input.documentId },
      select: { reviewState: true, label: true },
    });
    if (!labelFits(declared, row.reviewState as ReviewState)) throw new Error("label_mismatch");
    if (row.label !== name) await tx.document.update({ where: { id: input.documentId }, data: { label: name } });
    return row.label !== name;
  });
  if (stored) await notifyDocumentChange(db, input.documentId, "review");
  return { label: name };
}
