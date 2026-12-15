/**
 * Default subscriptions (comment_mention, waiting_for_me): every person has each one as a direct message with no
 * filter. It is stored only when turned off: an EventSubscription with `defaultKey` ("<kind>:<principalId>") and
 * `enabled = false`. No row means on. A person may also subscribe to the kind for one document (a subscription with
 * documentId), which counts even while the default is off.
 */
import type { PrismaClient } from "#prisma";
import type { DefaultKind } from "./kinds.js";

type Db = Pick<PrismaClient, "eventSubscription">;

export function defaultKey(kind: DefaultKind, principalId: string): string {
  return `${kind}:${principalId}`;
}

/** Whether the person's default subscription to this kind is on. */
export async function defaultOn(db: Db, kind: DefaultKind, principalId: string): Promise<boolean> {
  const row = await db.eventSubscription.findUnique({
    where: { defaultKey: defaultKey(kind, principalId) },
    select: { enabled: true },
  });
  return row?.enabled ?? true;
}

/** Turns the person's default subscription to this kind on (no row) or off (an off row). */
export async function setDefault(db: Db, kind: DefaultKind, principalId: string, on: boolean): Promise<void> {
  const key = defaultKey(kind, principalId);
  if (on) {
    await db.eventSubscription.deleteMany({ where: { defaultKey: key } });
    return;
  }
  await db.eventSubscription.upsert({
    where: { defaultKey: key },
    create: {
      ownerId: principalId,
      events: [kind],
      targetType: "dm",
      enabled: false,
      defaultKey: key,
      createdById: principalId,
    },
    update: { enabled: false },
  });
}

/** Of these people, the ones who want a direct message of this kind about this document. */
export async function peopleWanting(
  db: Db,
  kind: DefaultKind,
  principalIds: readonly string[],
  documentId: string,
): Promise<Set<string>> {
  if (principalIds.length === 0) return new Set();
  const rows = await db.eventSubscription.findMany({
    where: {
      ownerId: { in: [...principalIds] },
      events: { has: kind },
      OR: [{ defaultKey: { not: null } }, { documentId, enabled: true, targetType: "dm" }],
    },
    select: { ownerId: true, defaultKey: true, enabled: true },
  });
  const off = new Set(rows.filter((r) => r.defaultKey !== null && !r.enabled).map((r) => r.ownerId));
  const byDocument = new Set(rows.filter((r) => r.defaultKey === null).map((r) => r.ownerId));
  return new Set(principalIds.filter((id) => !off.has(id) || byDocument.has(id)));
}
