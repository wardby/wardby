/**
 * A document's page hears when the stage after it moves (#721 R8-2). A router asked about a document (a review job
 * on it, or on its set) starts agents; when one starts, writes the first version of a document in a set, or a document
 * in a set it made changes review state (submitted, approved, sent back, stopped), the documents the router was asked
 * about get a "review" event, so their pages refetch the review (Next, the hand-off lines) at once instead of polling.
 *
 * Secrets (CLAUDE.md "Secrets never leave their boundary"): this path sends only `notifyDocumentChange` events, whose
 * schema is a document id and a kind; nothing read here (ids only) reaches an event or a log. A failure is logged by
 * error name alone and never fails the caller's write.
 */
import type { PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { sendDocumentEvent } from "./event-send.js";

export type OriginEventsDb = Pick<PrismaClient, "run" | "reviewJob" | "document" | "documentSet" | "$executeRaw">;
type Db = OriginEventsDb;

/**
 * Whether `db` can send origin events. A caller typed narrower (dispatch's DispatchDb, faked in unit tests) is the full
 * client in production; a fake without these models sends none.
 */
export function canNotifyOrigin(db: object): db is OriginEventsDb {
  const d = db as Partial<Record<keyof OriginEventsDb, unknown>>;
  return (
    d.reviewJob !== undefined &&
    d.document !== undefined &&
    d.documentSet !== undefined &&
    d.run !== undefined &&
    d.$executeRaw !== undefined
  );
}

/** How far up the run tree a router run is looked for: the run itself, the agent the router started, its sub-run. */
const LEVELS = 3;
/** At most this many documents hear one start or write (a router asked about a large set). */
const DOCUMENTS_MAX = 20;
const JOBS_MAX = 50;

const log = logger.child({ module: "origin-events" });

/** The documents whose review jobs' router runs are `runId` or one of its ancestors. */
async function originDocuments(db: Db, runId: string): Promise<string[]> {
  const chain: string[] = [];
  let at: string | null = runId;
  for (let i = 0; i < LEVELS && at; i++) {
    chain.push(at);
    const run: { parentRunId: string | null } | null = await db.run.findUnique({
      where: { id: at },
      select: { parentRunId: true },
    });
    at = run?.parentRunId ?? null;
  }
  const jobs = await db.reviewJob.findMany({
    where: { routerRunId: { in: chain } },
    select: { id: true, documentId: true, setId: true },
    take: JOBS_MAX,
  });
  if (jobs.length === 0) return [];
  // Jobs combined into these ride on their run: their documents are the router's too.
  const combined = await db.reviewJob.findMany({
    where: { combinedIntoId: { in: jobs.map((j) => j.id) } },
    select: { documentId: true, setId: true },
    take: JOBS_MAX,
  });
  const all = [...jobs, ...combined];
  const docs = new Set(all.flatMap((j) => (j.documentId ? [j.documentId] : [])));
  const setIds = [...new Set(all.flatMap((j) => (j.setId ? [j.setId] : [])))];
  if (setIds.length > 0) {
    const inSets = await db.document.findMany({
      where: { setId: { in: setIds }, reviewState: { not: "archived" } },
      select: { id: true },
      take: DOCUMENTS_MAX,
    });
    for (const d of inSets) docs.add(d.id);
  }
  return [...docs].slice(0, DOCUMENTS_MAX);
}

/** How many stages up a chain of origins is followed (a project's brief above its later stages). */
const STAGES_UP = 10;

/**
 * The origins of `runId` and, stage by stage, theirs (critic round 10): a Critique started from the Directions
 * overview reaches the brief the Directions were started from too, so every page up the project hears it. Documents
 * in `exclude` (the changed document's own set) are left out. At most DOCUMENTS_MAX in all.
 */
async function originsUp(db: Db, runId: string, exclude: ReadonlySet<string> = new Set()): Promise<string[]> {
  const out = new Set<string>();
  const seenSets = new Set<string>();
  let runs = [runId];
  for (let level = 0; level < STAGES_UP && runs.length > 0 && out.size < DOCUMENTS_MAX; level++) {
    const found: string[] = [];
    for (const r of runs)
      for (const id of await originDocuments(db, r)) if (!exclude.has(id) && !out.has(id)) found.push(id);
    for (const id of found.slice(0, DOCUMENTS_MAX - out.size)) out.add(id);
    // The sets those origins sit in, made by a run: one stage further up.
    const sets = found.length
      ? await db.documentSet.findMany({
          where: { documents: { some: { id: { in: found } } }, createdByRunId: { not: null } },
          select: { id: true, createdByRunId: true },
        })
      : [];
    runs = sets.filter((x) => !seenSets.has(x.id)).map((x) => (seenSets.add(x.id), x.createdByRunId!));
  }
  return [...out];
}

/** Tells the documents a router was asked about that `runId` (an agent it started, or below one) moved. Never throws. */
export async function notifyOriginOfRun(db: Db, runId: string): Promise<void> {
  try {
    for (const id of await originsUp(db, runId)) await sendDocumentEvent(db, id, "review");
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "could not notify a run's origin");
  }
}

/**
 * Tells the documents a router was asked about that `documentId`, a document in a set an agent it started made, changed
 * review state. Its origins up the project hear it (sent directly, never fanned out again), never its own set.
 * Never throws.
 */
export async function notifyOriginOfDocument(db: Db, documentId: string): Promise<void> {
  try {
    const doc = await db.document.findUnique({
      where: { id: documentId },
      select: { setId: true, set: { select: { createdByRunId: true } } },
    });
    const runId = doc?.set?.createdByRunId;
    if (!doc?.setId || !runId) return;
    const own = new Set(
      (await db.document.findMany({ where: { setId: doc.setId }, select: { id: true } })).map((d) => d.id),
    );
    for (const id of await originsUp(db, runId, own)) await sendDocumentEvent(db, id, "review");
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "could not notify a document's origin");
  }
}
