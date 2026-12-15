/**
 * A person adds documents to a document set, or takes one out, over MCP (#739): `create_document` with `set`,
 * `add_to_set` and `remove_from_set` come here. A native agent's run makes and joins sets in sets.ts
 * (ensureNamedSet, contextSetForRun), where a set name counts inside one run; a set a person names has no agent and
 * no run, and its name is unique per owner (sets.ts ensureOwnedSetIn, DocumentSet.ownedName). An existing set is
 * also joined by its id.
 *
 * Joining is one transaction under the set's and the documents' row locks: every check passes or nothing changes.
 * - The documents and the set have one owner (document_set_owner_mismatch), and the person writes every document and
 *   the set.
 * - Plan sets and plan documents never join or leave here (document_set_plan); an approved, rejected or archived
 *   document neither (document_locked); an approved set takes no new document (document_set_approved), so joining
 *   never changes what is already approved.
 * - A set routes as one piece of work: its router is the one the caller chose (routerAgentId, when the set has none
 *   yet), or none. A document with a router of its own that differs is refused (document_set_router_conflict) unless
 *   the caller passes clearRouter. A router is never dropped silently.
 * - Issue links are many-to-many: a joining document's live links move onto the set, merged with the set's own, so
 *   nothing is lost and nothing is refused.
 * Leaving (the owner only) gives the document its own copies of the set's live links and no router; an emptied set is
 * deleted.
 * Ids and codes only: nothing here logs or returns document text.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { requestBlockWrite } from "../work/block-writer.js";
import { requireWorkWrite } from "../work/issue-links.js";
import { requireDocumentAccess, type Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { ensureOwnedSetIn, SET_TX } from "./sets.js";
import { settleJoinedIssue } from "../projects/create.js";
import { notifyProjectChange } from "../projects/events.js";

/** At most this many documents join a set in one call. */
export const MAX_SET_JOIN = 50;

/** Review states a document cannot join or leave a set in: its review is decided. */
const LOCKED_STATES = new Set(["approved", "rejected", "archived"]);

type Tx = Prisma.TransactionClient;
type Person = { principalId: string; actsFor: readonly string[] };

/** The person behind the viewer: only a signed-in member or MCP caller changes a set. */
function personOf(viewer: Viewer): Person {
  if (viewer.kind !== "principal" || viewer.shareLinkId) throw new Error("document_access_denied");
  return { principalId: viewer.principalId, actsFor: viewer.actsFor ?? [viewer.principalId] };
}

/** The set `set` names: a set id, else the name of a set `ownerId` started over MCP; null for a new name. */
export async function findSet(
  db: Pick<PrismaClient, "documentSet">,
  set: string,
  ownerId: string,
): Promise<{ id: string } | null> {
  const byId = await db.documentSet.findUnique({ where: { id: set }, select: { id: true } });
  if (byId) return byId;
  return db.documentSet.findUnique({
    where: { ownerId_ownedName: { ownerId, ownedName: set } },
    select: { id: true },
  });
}

/**
 * The person may write the set: write on one of its documents (the work index's rule, requireWorkWrite), or, for a
 * set with none, they act for its owner. Anything else is document_set_not_found, so a set id says nothing about a
 * set the person cannot reach.
 */
async function requireSetWrite(db: PrismaClient, setId: string, person: Person): Promise<void> {
  try {
    await requireWorkWrite(db, { setId }, person);
    return;
  } catch (err) {
    if (!(err instanceof Error && err.message === "document_access_denied")) throw err;
  }
  const set = await db.documentSet.findUnique({
    where: { id: setId },
    select: { ownerId: true, _count: { select: { documents: true } } },
  });
  if (!set || set._count.documents > 0 || !set.ownerId || !person.actsFor.includes(set.ownerId)) {
    throw new Error("document_set_not_found");
  }
}

/**
 * create_document's check before it creates anything: the set `set` names (if it exists) is one the person can
 * write, owned by `ownerId`, not a plan set, not approved, and has no other router than `routerAgentId`. The join
 * (addToSet) checks all of it again under its locks.
 */
export async function checkSetForNewDocument(
  db: PrismaClient,
  input: { set: string; ownerId: string; viewer: Viewer; routerAgentId?: string },
): Promise<void> {
  const person = personOf(input.viewer);
  const found = await findSet(db, input.set, input.ownerId);
  if (!found) return;
  await requireSetWrite(db, found.id, person);
  const set = await db.documentSet.findUniqueOrThrow({
    where: { id: found.id },
    select: { ownerId: true, approvedAt: true, routerAgentId: true, planSet: { select: { id: true } } },
  });
  if (set.planSet) throw new Error("document_set_plan");
  if (set.ownerId !== input.ownerId) throw new Error("document_set_owner_mismatch");
  if (set.approvedAt) throw new Error("document_set_approved");
  if (input.routerAgentId && set.routerAgentId && set.routerAgentId !== input.routerAgentId) {
    throw new Error("document_set_router_conflict");
  }
}

export interface AddToSetResult {
  setId: string;
  name: string | null;
  /** True when this call started the set. */
  created: boolean;
  /** The documents that joined now (a document already in the set is left as it is). */
  joined: string[];
  /** The set's router after the join (null: none). */
  routerAgentId: string | null;
  /** Documents whose own router was dropped (clearRouter). */
  clearedRouters: string[];
  /** How many of the documents' issue links moved onto the set as new set links. */
  issuesMoved: number;
}

/** Locks rows in id order, so two joins over the same documents never wait on each other in a cycle. */
async function lockDocuments(tx: Tx, ids: readonly string[]) {
  const sorted = [...ids].sort();
  await tx.$queryRaw`SELECT "id" FROM "Document" WHERE "id" IN (${Prisma.join(sorted)}) ORDER BY "id" FOR UPDATE`;
  return tx.document.findMany({
    where: { id: { in: sorted } },
    select: { id: true, ownerId: true, setId: true, planSetId: true, reviewState: true, routerAgentId: true },
  });
}

/**
 * Adds the documents to the set `set` names (a set id, or the name of a set their owner started over MCP), or starts
 * a set by that name owned by the documents' owner. One transaction: every check passes or nothing changes (see the
 * file comment for the rules and their codes). `routerAgentId` (already checked as a router the caller can run) is
 * the set's router when it has none yet; `option` labels the documents in the set (create_document only).
 */
export async function addToSet(
  db: PrismaClient,
  input: {
    documentIds: readonly string[];
    set: string;
    viewer: Viewer;
    clearRouter?: boolean;
    routerAgentId?: string;
    option?: string;
  },
): Promise<AddToSetResult> {
  const person = personOf(input.viewer);
  const documentIds = [...new Set(input.documentIds)];
  if (documentIds.length === 0 || documentIds.length > MAX_SET_JOIN) throw new Error("document_set_invalid");
  // Write on every document, as its page decides it (document_not_found / document_access_denied).
  const docs = [];
  for (const id of documentIds) docs.push(await requireDocumentAccess(db, id, input.viewer, "write"));
  if (new Set(docs.map((d) => d.ownerId)).size > 1) throw new Error("document_set_owner_mismatch");
  const ownerId = docs[0].ownerId;
  const existing = await findSet(db, input.set, ownerId);
  if (existing) await requireSetWrite(db, existing.id, person);

  // Two joins can claim one issue for their projects at once (Project.workItemId is unique): the loser's transaction
  // fails with P2002 and runs again, and then sees the issue held elsewhere (settleJoinedIssue), as createProject does.
  const join = () =>
    db.$transaction(async (tx) => {
      const ensured = existing
        ? { id: existing.id, created: false }
        : await ensureOwnedSetIn(tx, { ownerId, name: input.set, routerAgentId: input.routerAgentId ?? null });
      await tx.$queryRaw`SELECT "id" FROM "DocumentSet" WHERE "id" = ${ensured.id} FOR UPDATE`;
      const set = await tx.documentSet.findUnique({
        where: { id: ensured.id },
        select: { id: true, name: true, ownerId: true, routerAgentId: true, approvedAt: true, planSet: true },
      });
      if (!set) throw new Error("document_set_not_found");
      if (set.planSet) throw new Error("document_set_plan");
      if (set.ownerId !== ownerId) throw new Error("document_set_owner_mismatch");
      const locked = await lockDocuments(tx, documentIds);
      if (locked.length !== documentIds.length) throw new Error("document_not_found");
      for (const d of locked) {
        if (d.planSetId) throw new Error("document_set_plan");
        if (d.setId !== null && d.setId !== set.id) throw new Error("document_in_other_set");
        if (d.ownerId !== set.ownerId) throw new Error("document_set_owner_mismatch");
      }
      const joining = locked.filter((d) => d.setId !== set.id);
      const joiningIds = joining.map((d) => d.id);
      for (const d of joining) if (LOCKED_STATES.has(d.reviewState)) throw new Error("document_locked");
      if (joining.length > 0 && set.approvedAt) throw new Error("document_set_approved");

      // The set's router: its own, else the one the caller chose now. A different router on a document is never
      // dropped silently.
      if (input.routerAgentId && set.routerAgentId && set.routerAgentId !== input.routerAgentId) {
        throw new Error("document_set_router_conflict");
      }
      const setRouter = set.routerAgentId ?? input.routerAgentId ?? null;
      const conflicting = joining.filter((d) => d.routerAgentId && d.routerAgentId !== setRouter);
      if (conflicting.length > 0 && !input.clearRouter) throw new Error("document_set_router_conflict");
      if (setRouter !== set.routerAgentId) {
        await tx.documentSet.update({ where: { id: set.id }, data: { routerAgentId: setRouter } });
      }

      // Issue links: each joining document's live links move onto the set, merged by issue. A link a person detached
      // from the set comes back with the document that brings it.
      const docLinks = await tx.workIssueLink.findMany({
        where: { documentId: { in: joiningIds }, detachedAt: null },
        orderBy: { createdAt: "asc" },
      });
      const setLinks = await tx.workIssueLink.findMany({ where: { setId: set.id } });
      const liveOnSet = new Set(setLinks.filter((l) => !l.detachedAt).map((l) => l.workItemId));
      const moved: string[] = [];
      for (const link of docLinks) {
        if (liveOnSet.has(link.workItemId)) continue;
        liveOnSet.add(link.workItemId);
        moved.push(link.workItemId);
        await tx.workIssueLink.upsert({
          where: { workItemId_setId: { workItemId: link.workItemId, setId: set.id } },
          create: {
            workItemId: link.workItemId,
            setId: set.id,
            source: link.source,
            createdByRunId: link.createdByRunId,
            createdById: person.principalId,
          },
          update: { detachedAt: null, pending: false, source: link.source, createdById: person.principalId },
        });
      }
      // A set that is a project's stage carries the project's one issue (spec section 9): the links the documents
      // brought settle against it as a joining set's do (same: dropped; none: moved up; different: the owner confirms).
      if (moved.length > 0) {
        const stage = await tx.stage.findUnique({ where: { setId: set.id }, select: { projectId: true } });
        if (stage) await settleJoinedIssue(tx, stage.projectId, { setId: set.id });
      }
      // The set carries them now; a document in a set shows its set's issues (issuesOfDocument).
      if (docLinks.length > 0) {
        await tx.workIssueLink.deleteMany({ where: { id: { in: docLinks.map((l) => l.id) } } });
      }

      if (joining.length > 0) {
        await tx.document.updateMany({
          where: { id: { in: joiningIds } },
          // The set's router applies to its documents: a document keeps none of its own.
          data: { setId: set.id, routerAgentId: null, ...(input.option !== undefined ? { option: input.option } : {}) },
        });
      }
      return {
        result: {
          setId: set.id,
          name: set.name,
          created: ensured.created,
          joined: joiningIds,
          routerAgentId: setRouter,
          clearedRouters: conflicting.map((d) => d.id),
          issuesMoved: moved.length,
        } satisfies AddToSetResult,
        moved,
        issues: [...liveOnSet],
      };
    }, SET_TX);
  const outcome = await retryOnUniqueRace(join);

  // After the commit: open pages and each issue's documents block.
  const { result } = outcome;
  for (const id of result.joined) await notifyDocumentChange(db, id, "review");
  if (result.joined.length > 0) {
    for (const workItemId of outcome.issues) await requestBlockWrite(db, workItemId);
  }
  return result;
}

/** Runs `fn` again (up to three tries in all) when it loses a unique-key race (P2002). */
async function retryOnUniqueRace<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt < 3 && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") continue;
      throw err;
    }
  }
}

export interface RemoveFromSetResult {
  documentId: string;
  /** The set it left. */
  setId: string;
  /** True when it was the set's last document, so the set was deleted. */
  setDeleted: boolean;
  /** How many of the set's issue links the document got its own copy of. */
  issuesCopied: number;
}

/**
 * Takes a document out of its set (its owner only). It gets its own copies of the set's live issue links and has no
 * router; its option label goes. An emptied set is deleted. Plan documents (document_set_plan) and decided documents
 * (document_locked) stay where they are.
 */
export async function removeFromSet(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer },
): Promise<RemoveFromSetResult> {
  const person = personOf(input.viewer);
  await requireDocumentAccess(db, input.documentId, input.viewer, "owner");
  const outcome = await db.$transaction(async (tx) => {
    const before = await tx.document.findUnique({ where: { id: input.documentId }, select: { setId: true } });
    if (!before?.setId) throw new Error("document_not_in_set");
    // The set first, then the document: the same order as a join.
    await tx.$queryRaw`SELECT "id" FROM "DocumentSet" WHERE "id" = ${before.setId} FOR UPDATE`;
    const [doc] = await lockDocuments(tx, [input.documentId]);
    if (!doc) throw new Error("document_not_found");
    if (!doc.setId || doc.setId !== before.setId) throw new Error("document_not_in_set");
    const set = await tx.documentSet.findUnique({ where: { id: doc.setId }, select: { planSet: true } });
    if (doc.planSetId || set?.planSet) throw new Error("document_set_plan");
    if (LOCKED_STATES.has(doc.reviewState)) throw new Error("document_locked");
    const setLinks = await tx.workIssueLink.findMany({
      where: { setId: doc.setId, detachedAt: null },
      orderBy: { createdAt: "asc" },
    });
    // The document's own row for an issue (a detach a person made on it) is kept as it is.
    const own = new Set(
      (
        await tx.workIssueLink.findMany({
          where: { documentId: doc.id, workItemId: { in: setLinks.map((l) => l.workItemId) } },
          select: { workItemId: true },
        })
      ).map((l) => l.workItemId),
    );
    const copies = setLinks.filter((l) => !own.has(l.workItemId));
    for (const link of copies) {
      await tx.workIssueLink.create({
        data: {
          workItemId: link.workItemId,
          documentId: doc.id,
          source: link.source,
          createdByRunId: link.createdByRunId,
          createdById: person.principalId,
        },
      });
    }
    // The project whose stage it leaves, read before an emptied set goes (and its stage loses the set).
    const stage = await tx.stage.findUnique({ where: { setId: doc.setId }, select: { projectId: true } });
    await tx.document.update({ where: { id: doc.id }, data: { setId: null, option: null, routerAgentId: null } });
    const left = await tx.document.count({ where: { setId: doc.setId } });
    // An emptied set goes (its issue links with it: the document holds its copies).
    if (left === 0) await tx.documentSet.delete({ where: { id: doc.setId } });
    return {
      result: {
        documentId: doc.id,
        setId: doc.setId,
        setDeleted: left === 0,
        issuesCopied: copies.length,
      } satisfies RemoveFromSetResult,
      issues: setLinks.map((l) => l.workItemId),
      projectId: stage?.projectId ?? null,
    };
  }, SET_TX);
  await notifyDocumentChange(db, input.documentId, "review");
  await notifyProjectChange(db, outcome.projectId);
  for (const workItemId of outcome.issues) await requestBlockWrite(db, workItemId);
  return outcome.result;
}
