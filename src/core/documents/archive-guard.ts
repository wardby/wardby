/**
 * Archive in a project (spec section 8): blocked for the stage's current document, its chosen option, and any option
 * while the stage is Choosing. Everything else can be archived, and unarchive is always allowed. A document in no
 * project (a loose set, a document in no set) keeps `main`'s rules: this file never blocks it.
 *
 * "Current" follows the stage's shape, as the state model counts it (states/load.ts): the stored `currentDocumentId`,
 * else, for a single or options stage, the document the loader counts (the newest live document, or the overview);
 * for a bundle stage every counted document (live, still in the plan), because archiving one would drop it from
 * the stage's approval. To take a document out of a bundle, reject it first (it leaves the plan), then archive it.
 *
 * Output: a rule name and fixed words only. No document text, title or name reaches it, so no secret value can.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { loadSetStages, type LoadedStage } from "../states/load.js";
import { stageView } from "../states/model.js";

type Db = PrismaClient | Prisma.TransactionClient;

/** Why archive is blocked: the stage's current document, its chosen option, an option while choosing. */
export type ArchiveBlock = "current" | "chosen" | "choosing";

/** The words for each rule, as the page and the refusal show them. */
export const ARCHIVE_BLOCK_REASONS: Record<ArchiveBlock, string> = {
  current: "Archive is blocked for the stage's current document.",
  chosen: "Archive is blocked for the chosen option.",
  choosing: "Archive is blocked for an option while choosing.",
};

/** The refusal of a blocked archive: code document_archive_blocked, plus the rule. */
export class DocumentArchiveBlockedError extends Error {
  constructor(readonly rule: ArchiveBlock) {
    super("document_archive_blocked");
    this.name = "DocumentArchiveBlockedError";
  }
}

interface StageRow {
  setId: string | null;
  shape: string;
  currentDocumentId: string | null;
  chosenDocumentId: string | null;
}

/**
 * The rule that blocks archiving each document, for those that one blocks. Documents in no project, and documents
 * that do not exist, are absent. `loaded` may carry the sets' stages already read (the work index has them).
 */
export async function archiveBlocks(
  db: Db,
  documentIds: readonly string[],
  loaded?: ReadonlyMap<string, LoadedStage>,
): Promise<Map<string, ArchiveBlock>> {
  const out = new Map<string, ArchiveBlock>();
  if (documentIds.length === 0) return out;
  const ids = [...new Set(documentIds)];
  const docs = await db.document.findMany({ where: { id: { in: ids } }, select: { id: true, setId: true } });
  const setIds = [...new Set(docs.map((d) => d.setId).filter((s): s is string => s !== null))];
  const stages: StageRow[] = await db.stage.findMany({
    where: {
      OR: [
        ...(setIds.length ? [{ setId: { in: setIds } }] : []),
        { currentDocumentId: { in: ids } },
        { chosenDocumentId: { in: ids } },
      ],
    },
    select: { setId: true, shape: true, currentDocumentId: true, chosenDocumentId: true },
  });
  if (stages.length === 0) return out;
  const bySet = new Map<string, StageRow>();
  const byDoc = new Map<string, StageRow>();
  for (const s of stages) {
    if (s.setId) bySet.set(s.setId, s);
    if (s.currentDocumentId) byDoc.set(s.currentDocumentId, s);
    if (s.chosenDocumentId) byDoc.set(s.chosenDocumentId, s);
  }
  const missing = [...bySet.keys()].filter((id) => !loaded?.has(id));
  const fresh = missing.length ? await loadSetStages(db as PrismaClient, missing) : new Map<string, LoadedStage>();
  const factsOf = (setId: string) => (loaded?.get(setId) ?? fresh.get(setId))?.facts;

  for (const d of docs) {
    const stage = (d.setId ? bySet.get(d.setId) : undefined) ?? byDoc.get(d.id);
    if (!stage) continue;
    if (stage.currentDocumentId === d.id) {
      out.set(d.id, "current");
      continue;
    }
    if (stage.chosenDocumentId === d.id) {
      out.set(d.id, "chosen");
      continue;
    }
    const facts = stage.setId ? factsOf(stage.setId) : undefined;
    if (!facts) continue;
    const counted = facts.counted.some((c) => c.id === d.id);
    // With a stored current document, that one is current (above); else the loader's pick, or a bundle's every one.
    if (counted && (facts.shape === "bundle" || stage.currentDocumentId === null)) {
      out.set(d.id, "current");
      continue;
    }
    if (facts.options.some((o) => o.id === d.id) && stageView(facts).state === "choosing") out.set(d.id, "choosing");
  }
  return out;
}

/** The rule that blocks archiving one document, or null when it may be archived. */
export async function archiveBlock(db: Db, documentId: string): Promise<ArchiveBlock | null> {
  return (await archiveBlocks(db, [documentId])).get(documentId) ?? null;
}
