/**
 * Input changed (#721, design §5): a document is flagged when a document its current version links to (a direct input,
 * `linkedDocumentIds`, at most SET_INPUTS_MAX) has a newer current version than the one recorded when the document
 * was last published (`DocumentVersion.inputVersions`). It is computed when read; an archived input never flags.
 * Direct inputs only (#717 covers more hops).
 *
 * The author's next publish (a run of the document's own agent; with no agent, its owner's own save, never a restore:
 * service.ts isAuthorWrite) records the current input versions and so ends the flag. Anyone else's version (another
 * person's save, the live copy's checkpoint credited to them, an MCP client's publish, a restore) keeps the input
 * versions the previous version recorded, so the flag stays until the author has written against the new input or a
 * person dismisses it; a link that is new in that version is recorded at its current version. A person's Clear stores the
 * input versions cleared against (`Document.inputVersionsCleared`), who and when; an input counts as cleared while
 * its current version equals the stored one, so the next edit of that input flags again. Clear is a person's with
 * write access (an agent or a share-link visitor is document_review_forbidden) and records `input_change_cleared`,
 * an event no router is told about.
 *
 * A new version of an input notifies its dependents (notifyDependents) with the same id-only document event a review
 * action sends, so open pages and work rows show the flag without a reload.
 *
 * Errors are codes. Only notifyDependents logs, by error name; versions and ids only.
 */
import type { Prisma, PrismaClient } from "#prisma";
import type { VersionContent } from "./content.js";
import { documentAccess, requireDocumentAccess, type Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { logger } from "../logger.js";
import { actionTime, inReviewTx, readReview, record } from "./review.js";
import { isReviewState } from "./review-state.js";
import { linkedDocumentIds, SET_INPUTS_MAX } from "./set-inputs.js";
import { dependentsOf } from "./dependents.js";
import { documentHold } from "./hold.js";
import { routerOfSet } from "./set-flags.js";

export { DEPENDENTS_NOTIFY_MAX, dependentsOf } from "./dependents.js";

type Db = Pick<PrismaClient, "document">;

const log = logger.child({ module: "input-changed" });

/** One input whose current version is newer than the one the document was last published against. */
export interface InputChange {
  inputId: string;
  recorded: number;
  current: number;
}

/**
 * The direct inputs of `content` as `{ documentId: currentVersionNumber }`: existing documents only, in first-linked
 * order, at most SET_INPUTS_MAX. `exceptId` leaves the document itself out (a link to itself is no input).
 */
export async function inputVersionsFor(
  db: Db,
  content: VersionContent,
  exceptId?: string,
): Promise<Record<string, number>> {
  const ids = linkedDocumentIds(content).filter((id) => id !== exceptId);
  if (ids.length === 0) return {};
  const rows = await db.document.findMany({
    where: { id: { in: ids } },
    select: { id: true, currentVersion: { select: { number: true } } },
  });
  const current = new Map(rows.flatMap((r) => (r.currentVersion ? [[r.id, r.currentVersion.number] as const] : [])));
  const out: Record<string, number> = {};
  for (const id of ids) {
    const n = current.get(id);
    if (n !== undefined && Object.keys(out).length < SET_INPUTS_MAX) out[id] = n;
  }
  return out;
}

/**
 * A request for changes sends the document back (#721 R8-5): a run writes no next stage from a loop's reviewed document
 * (option null, in a set with a router, other than the stage being written) that has a current request for changes.
 * input_changes_requested. Only a document of a set built on it counts as a next stage: a lone document, a status page
 * and the input set's own router run (its summary) may link it. The sent-back document's own versions, and a person's
 * writes, are never refused; a force-approved document is approved, so it is an input again. The router is the one
 * routing resolves (set-flags.ts routerOfSet), recorded on the set or not.
 */
export async function assertInputsNotSentBack(
  db: Prisma.TransactionClient,
  input: {
    inputIds: readonly string[];
    /** The document goes into a set: `setId` when the set exists already (a named set may be made after this check). */
    inSet: boolean;
    setId: string | null;
    runId: string | null | undefined;
    statusPage?: boolean;
  },
): Promise<void> {
  if (!input.runId || !input.inSet || input.statusPage || input.inputIds.length === 0) return;
  const sentBack = await db.document.findMany({
    where: {
      id: { in: [...input.inputIds] },
      option: null,
      reviewState: "changes_requested",
      setId: input.setId === null ? { not: null } : { not: null, notIn: [input.setId] },
    },
    select: { id: true, setId: true },
  });
  if (sentBack.length === 0) return;
  const run = await db.run.findUnique({ where: { id: input.runId }, select: { agentId: true } });
  const began = await lineageStart(db, input.runId);
  for (const { id, setId } of sentBack) {
    const router = await routerOfSet(db, setId!);
    if (router === null || router === run?.agentId) continue;
    // Work that had already moved on when the verdict changed is held for its owner (hold.ts), never refused (owner
    // decision 2026-12-07, final review I1): only a run started after the request for changes is sent back.
    const verdict = await db.documentReviewEvent.findFirst({
      where: { documentId: id, kind: "changes_requested" },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    if (began && verdict && began < verdict.createdAt) continue;
    throw new Error("input_changes_requested");
  }
}

/** How many runs up a run's tree are read for when its work began: the agent a router started and its sub-runs. */
const LINEAGE_MAX = 3;

/** When a run's work began: the earliest start of the run and the runs above it (bounded); null if unknown. */
async function lineageStart(db: Prisma.TransactionClient, runId: string): Promise<Date | null> {
  let earliest: Date | null = null;
  let id: string | null = runId;
  for (let i = 0; id && i <= LINEAGE_MAX; i++) {
    const r: { startedAt: Date; parentRunId: string | null } | null = await db.run.findUnique({
      where: { id },
      select: { startedAt: true, parentRunId: true },
    });
    if (!r) break;
    if (!earliest || r.startedAt < earliest) earliest = r.startedAt;
    id = r.parentRunId;
  }
  return earliest;
}

/**
 * The same refusal for a new version (#721 R8-5): a run's version of a document in a set may not newly link a
 * sent-back document (one its previous version did not already link).
 */
export async function assertNewInputsNotSentBack(
  db: Prisma.TransactionClient,
  input: { documentId: string; inputIds: readonly string[]; runId: string | null | undefined },
): Promise<void> {
  if (!input.runId || input.inputIds.length === 0) return;
  const doc = await db.document.findUnique({
    where: { id: input.documentId },
    select: { setId: true, statusPage: true, currentVersion: { select: { inputVersions: true } } },
  });
  if (!doc?.setId) return;
  const before = snapshot(doc.currentVersion?.inputVersions);
  const added = input.inputIds.filter((id) => before[id] === undefined && id !== input.documentId);
  await assertInputsNotSentBack(db, {
    inputIds: added,
    inSet: true,
    setId: doc.setId,
    runId: input.runId,
    statusPage: doc.statusPage,
  });
}

/**
 * The input versions a new version of `documentId` records: the current ones when the document's author writes it
 * (`byAuthor`), else, for each input still linked, the version the current version recorded for it (an input new in
 * this version: its current one). Read before the new version becomes current.
 */
export async function inputVersionsAfterWrite(
  db: Db,
  content: VersionContent,
  documentId: string,
  opts: { byAuthor: boolean },
): Promise<Record<string, number>> {
  const current = await inputVersionsFor(db, content, documentId);
  if (opts.byAuthor || Object.keys(current).length === 0) return current;
  const row = await db.document.findUnique({
    where: { id: documentId },
    select: { currentVersion: { select: { inputVersions: true } } },
  });
  const kept = snapshot(row?.currentVersion?.inputVersions);
  return Object.fromEntries(Object.entries(current).map(([id, n]) => [id, kept[id] ?? n]));
}

/**
 * After a new version of `inputId` commits: a `review` event (ids and a kind only, events.ts) for each document built
 * on it, so its open page and the work streams of people who can read it refetch the flag through the access-checked
 * APIs. Never throws: a failure is logged by error name only.
 */
export async function notifyDependents(
  db: Pick<PrismaClient, "$queryRaw" | "$executeRaw">,
  inputId: string,
): Promise<void> {
  let ids: string[];
  try {
    ids = await dependentsOf(db, inputId);
  } catch (err) {
    log.warn({ errorName: err instanceof Error ? err.name : typeof err }, "could not find a document's dependents");
    return;
  }
  for (const id of ids) await notifyDocumentChange(db, id, "review");
}

/** A stored `{ documentId: number }` snapshot; anything else (null, an old shape) reads as none. */
function snapshot(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, number] => typeof e[1] === "number"));
}

/**
 * The inputs that changed since each document was last published, for the documents of `documentIds` that have any
 * (the others are absent). Two batched reads, whatever the number of documents.
 */
export async function inputChanged(db: Db, documentIds: string[]): Promise<Map<string, InputChange[]>> {
  const out = new Map<string, InputChange[]>();
  if (documentIds.length === 0) return out;
  const docs = await db.document.findMany({
    where: { id: { in: documentIds } },
    select: { id: true, inputVersionsCleared: true, currentVersion: { select: { inputVersions: true } } },
  });
  const recordedOf = new Map(docs.map((d) => [d.id, snapshot(d.currentVersion?.inputVersions)]));
  const inputIds = [...new Set([...recordedOf.values()].flatMap((r) => Object.keys(r)))];
  if (inputIds.length === 0) return out;
  const inputs = await db.document.findMany({
    where: { id: { in: inputIds }, reviewState: { not: "archived" } },
    select: { id: true, currentVersion: { select: { number: true } } },
  });
  const currentOf = new Map(
    inputs.flatMap((i) => (i.currentVersion ? [[i.id, i.currentVersion.number] as const] : [])),
  );
  for (const d of docs) {
    const cleared = snapshot(d.inputVersionsCleared);
    const changes: InputChange[] = [];
    for (const [inputId, recorded] of Object.entries(recordedOf.get(d.id) ?? {})) {
      const current = currentOf.get(inputId);
      if (current === undefined || current <= recorded || cleared[inputId] === current) continue;
      changes.push({ inputId, recorded, current });
    }
    if (changes.length) out.set(d.id, changes);
  }
  return out;
}

/** An InputChange as a viewer may see it: the versions of an input it cannot read are left out (null). */
export interface VisibleInputChange {
  inputId: string;
  recorded: number | null;
  current: number | null;
}

/**
 * The changes as `viewer` may see them: each input's id stays (it is in the document's own content), but the version
 * numbers of an input the viewer cannot read are not shown, so the flag says nothing about a document it cannot see.
 */
export async function visibleInputChanges(
  db: Parameters<typeof documentAccess>[0],
  changes: readonly InputChange[],
  viewer: Viewer,
): Promise<VisibleInputChange[]> {
  const out: VisibleInputChange[] = [];
  for (const c of changes) {
    const readable = (await documentAccess(db, c.inputId, viewer)) !== "none";
    out.push(readable ? c : { inputId: c.inputId, recorded: null, current: null });
  }
  return out;
}

const forbidden = (): never => {
  throw new Error("document_review_forbidden");
};

/** Write access, as the clear needs it: read-only is the review action's refusal, no access at all is not found. */
async function requireWrite(db: Parameters<typeof requireDocumentAccess>[0], documentId: string, viewer: Viewer) {
  try {
    await requireDocumentAccess(db, documentId, viewer, "write");
  } catch (err) {
    if (err instanceof Error && err.message === "document_access_denied") forbidden();
    throw err;
  }
}

/**
 * A person ends the Input changed flag on a document without republishing it: the input versions it is cleared
 * against, the time and the person are stored, and one `input_change_cleared` event is recorded (never routed).
 * Nothing changes (and no event is made) when nothing is flagged.
 */
export async function clearInputChange(db: PrismaClient, input: { documentId: string; viewer: Viewer }): Promise<void> {
  const { viewer, documentId } = input;
  if (viewer.kind !== "principal" || viewer.shareLinkId) return forbidden();
  // Read first: no access at all is document_not_found, as everywhere.
  await requireDocumentAccess(db, documentId, viewer, "read");
  await requireWrite(db, documentId, viewer);
  // On hold (#721 hold and rerun, hold.ts): this is Review as is. It clears the hold's inputs at their current
  // versions and every verdict change before now (inputChangeClearedAt); reviewers are asked again.
  const hold = await documentHold(db, documentId);
  const cleared = await inReviewTx(db, async (tx) => {
    await requireWrite(tx, documentId, viewer);
    const flagged = (await inputChanged(tx, [documentId])).get(documentId) ?? [];
    if (flagged.length === 0 && !hold) return false;
    const { doc, rule, lastEventAt } = await readReview(tx, documentId);
    if (!isReviewState(doc.reviewState)) return false;
    const at = await actionTime(tx, lastEventAt);
    // Every recorded input at its current version: a later edit of any of them is a new change.
    const row = await tx.document.findUniqueOrThrow({
      where: { id: documentId },
      select: { currentVersion: { select: { inputVersions: true } } },
    });
    const recorded = snapshot(row.currentVersion?.inputVersions);
    const current: Record<string, number> = {};
    for (const c of flagged) current[c.inputId] = c.current;
    for (const i of hold?.inputs ?? []) current[i.id] = i.to;
    for (const [id, n] of Object.entries(recorded)) current[id] ??= n;
    await record(tx, {
      documentId,
      viewer,
      kind: hold ? "review_as_is" : "input_change_cleared",
      from: doc.reviewState,
      to: doc.reviewState,
      versionNumber: rule.currentVersion,
      at,
      extra: {
        inputVersionsCleared: current as Prisma.InputJsonObject,
        inputChangeClearedAt: at,
        inputChangeClearedById: viewer.principalId,
      },
    });
    return true;
  });
  if (cleared) await notifyDocumentChange(db, documentId, "review");
}

/**
 * On hold (#721 hold and rerun): records that a person asked the document's agent to rewrite it (History). One
 * `rewrite_requested` event, never routed; the run itself is the send's.
 */
export async function recordRewriteAsked(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer },
): Promise<void> {
  await inReviewTx(db, async (tx) => {
    const { doc, rule, lastEventAt } = await readReview(tx, input.documentId);
    if (!isReviewState(doc.reviewState)) return;
    await record(tx, {
      documentId: input.documentId,
      viewer: input.viewer,
      kind: "rewrite_requested",
      from: doc.reviewState,
      to: doc.reviewState,
      versionNumber: rule.currentVersion,
      at: await actionTime(tx, lastEventAt),
    });
  });
  await notifyDocumentChange(db, input.documentId, "review");
}
