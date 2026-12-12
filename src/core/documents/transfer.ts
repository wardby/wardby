/**
 * Moving a document to another owner (#746): transfer_resource with kind "document" comes here.
 *
 * - Who: a person who acts for the document's owner (the owner, or a member of its owning team), never an admin's
 *   operator override. Where to: the person themselves or a team they belong to (their actsFor); anything else is
 *   document_owner_invalid.
 * - A document in a set moves with its whole set, in one transaction under the set's and the documents' row locks:
 *   a set and its documents never have different owners. A plan set or plan document never moves
 *   (document_transfer_plan): its owner follows the planner agent.
 * - Nothing quietly stops working: a writer agent or a router the document reaches now must stay reachable for the
 *   new owner, since both are re-checked against the owner when they are used (agent-link.ts, lineage.ts). If not,
 *   the move is refused (document_transfer_agent_unavailable). A person-started set's name must be free for the new
 *   owner (document_transfer_set_name_taken).
 * - Kept as they are: grants, review state and reviewers, comments, versions, share links, issue links, the writer
 *   link and the router. Only Document.ownerId and DocumentSet.ownerId change.
 * Ids and codes only: nothing here logs or returns document text.
 */
import { Prisma, type PrismaClient } from "#prisma";
import { accessFor, actsForOwner, atLeast } from "../grants.js";
import { codingOverrideAllowed } from "../coding-override.js";
import { liveAgentWhere } from "../live-agent.js";
import { resolveRouter } from "../review-routing/lineage.js";
import { actsForPrincipal } from "../teams/standing.js";
import { assertNativeWriter } from "./agent-link.js";
import { requireDocumentAccess } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { SET_TX } from "./sets.js";

type Tx = Prisma.TransactionClient;

/** The person moving the document: their own principal and every principal they act for (their teams'). */
export type Mover = { principalId: string; actsFor: readonly string[] };

export interface TransferDocumentResult {
  /** The documents whose owner changed (the whole set for a document in one); empty when it already had that owner. */
  documentIds: string[];
  /** The set that moved with them, or null. */
  setId: string | null;
  fromOwnerId: string;
  toOwnerId: string;
}

/**
 * Whether the new owner may name `ownerId`: the person themselves or a team they belong to. A team's principal is
 * only in actsFor while the person is a member, so this is the membership check too.
 */
export function assertOwnerTarget(mover: Mover, ownerId: string): void {
  if (!mover.actsFor.includes(ownerId)) throw new Error("document_owner_invalid");
}

/**
 * Whether the document's writer link works for `ownerId`, by the rules used when it is used: a native writer needs
 * the owner (and their teams) to hold execute and documentTools write; a coding agent needs execute and the
 * coding-task override rule. No writer: true.
 */
export async function writerUsableBy(
  db: Pick<PrismaClient, "agent" | "resourceGrant" | "teamMember">,
  agentId: string | null,
  ownerId: string,
): Promise<boolean> {
  if (!agentId) return true;
  const agent = await db.agent.findUnique({
    where: liveAgentWhere({ id: agentId }),
    select: { id: true, kind: true, ownerId: true, codingProfile: { select: { allowWebhookTaskOverride: true } } },
  });
  if (!agent) return true;
  const acting = await actsForPrincipal(db, ownerId);
  if (agent.kind === "native") {
    try {
      await assertNativeWriter(db, acting, agentId);
      return true;
    } catch {
      return false;
    }
  }
  return (
    atLeast("agent", await accessFor(db, "agent", agent, acting), "execute") && codingOverrideAllowed(ownerId, agent)
  );
}

/**
 * Moves the document (and its set, if it is in one) to `toOwnerId`. See the file comment for the rules and codes.
 */
export async function transferDocument(
  db: PrismaClient,
  input: { documentId: string; toOwnerId: string; mover: Mover },
): Promise<TransferDocumentResult> {
  const { mover, toOwnerId } = input;
  // Missing and unreadable look the same; readable but not owned is denied. No operator override: a move needs
  // the person to act for the owner.
  const doc = await requireDocumentAccess(
    db,
    input.documentId,
    { kind: "principal", principalId: mover.principalId, actsFor: mover.actsFor },
    "read",
  );
  if (!actsForOwner(mover.actsFor, doc.ownerId)) throw new Error("document_access_denied");
  assertOwnerTarget(mover, toOwnerId);
  if (doc.planSetId) throw new Error("document_transfer_plan");
  const set = doc.setId
    ? await db.documentSet.findUnique({
        where: { id: doc.setId },
        select: {
          id: true,
          ownerId: true,
          ownedName: true,
          routerAgentId: true,
          createdByRunId: true,
          planSet: { select: { id: true } },
        },
      })
    : null;
  if (set?.planSet) throw new Error("document_transfer_plan");
  const fromOwnerId = doc.ownerId;
  if (fromOwnerId === toOwnerId) return { documentIds: [], setId: set?.id ?? null, fromOwnerId, toOwnerId };

  const members = set
    ? await db.document.findMany({
        where: { setId: set.id },
        select: { id: true, ownerId: true, agentId: true, planSetId: true },
        orderBy: { id: "asc" },
      })
    : [{ id: doc.id, ownerId: doc.ownerId, agentId: doc.agentId, planSetId: doc.planSetId }];
  if (set && set.ownerId !== fromOwnerId) throw new Error("document_set_owner_mismatch");
  for (const m of members) {
    if (m.planSetId) throw new Error("document_transfer_plan");
    if (m.ownerId !== fromOwnerId) throw new Error("document_set_owner_mismatch");
  }

  // Nothing that works now may stop working: each writer link, and the router the owner recorded (a writer's own
  // reviewRouter follows the writer's owner, so a move never changes it).
  for (const m of members) {
    if ((await writerUsableBy(db, m.agentId, fromOwnerId)) && !(await writerUsableBy(db, m.agentId, toOwnerId))) {
      throw new Error("document_transfer_agent_unavailable");
    }
  }
  const recorded = set
    ? { routerAgentId: set.routerAgentId, recordedByRunId: set.createdByRunId }
    : {
        routerAgentId: doc.routerAgentId,
        recordedByRunId:
          (
            await db.documentVersion.findFirst({
              where: { documentId: doc.id, number: 1 },
              select: { runId: true },
            })
          )?.runId ?? null,
      };
  if (recorded.routerAgentId) {
    const before = await resolveRouter(db, { ...recorded, writerAgentId: null, ownerId: fromOwnerId });
    const after = await resolveRouter(db, { ...recorded, writerAgentId: null, ownerId: toOwnerId });
    if (before !== null && after !== before) throw new Error("document_transfer_agent_unavailable");
  }
  if (set?.ownedName) {
    const taken = await db.documentSet.findUnique({
      where: { ownerId_ownedName: { ownerId: toOwnerId, ownedName: set.ownedName } },
      select: { id: true },
    });
    if (taken) throw new Error("document_transfer_set_name_taken");
  }

  const moved = await db
    .$transaction(
      async (tx) => moveIn(tx, { documentId: doc.id, setId: set?.id ?? null, fromOwnerId, toOwnerId }),
      SET_TX,
    )
    .catch((err: unknown) => {
      // Another set of the new owner took the name since the check above.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw new Error("document_transfer_set_name_taken");
      }
      throw err;
    });
  for (const id of moved) await notifyDocumentChange(db, id, "share");
  return { documentIds: moved, setId: set?.id ?? null, fromOwnerId, toOwnerId };
}

/**
 * The move itself, under the set's row lock and then the documents' (the order a set join takes): the set's members
 * are read again under the lock, and every one must still have the old owner, so a document that joined the set
 * meanwhile moves too and a changed owner refuses the move.
 */
async function moveIn(
  tx: Tx,
  input: { documentId: string; setId: string | null; fromOwnerId: string; toOwnerId: string },
): Promise<string[]> {
  if (input.setId) {
    const locked = await tx.$queryRaw<{ ownerId: string | null }[]>`
      SELECT "ownerId" FROM "DocumentSet" WHERE "id" = ${input.setId} FOR UPDATE`;
    if (locked.length === 0) throw new Error("document_not_found");
    if (locked[0].ownerId !== input.fromOwnerId) throw new Error("document_set_owner_mismatch");
  }
  const ids = input.setId
    ? (await tx.document.findMany({ where: { setId: input.setId }, select: { id: true } })).map((d) => d.id).sort()
    : [input.documentId];
  if (ids.length === 0) throw new Error("document_not_found");
  const rows = await tx.$queryRaw<{ id: string; ownerId: string; setId: string | null; planSetId: string | null }[]>`
    SELECT "id", "ownerId", "setId", "planSetId" FROM "Document" WHERE "id" IN (${Prisma.join(ids)})
    ORDER BY "id" FOR UPDATE`;
  if (rows.length !== ids.length) throw new Error("document_not_found");
  for (const r of rows) {
    if (r.planSetId) throw new Error("document_transfer_plan");
    if (r.ownerId !== input.fromOwnerId || r.setId !== input.setId) throw new Error("document_set_owner_mismatch");
  }
  await tx.document.updateMany({ where: { id: { in: ids } }, data: { ownerId: input.toOwnerId } });
  if (input.setId) await tx.documentSet.update({ where: { id: input.setId }, data: { ownerId: input.toOwnerId } });
  return ids;
}
