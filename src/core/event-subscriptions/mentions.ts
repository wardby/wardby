/**
 * Comment mentions as a subscription: every person has a default comment_mention subscription (a direct message,
 * no filter). It is stored only when turned off: an EventSubscription with `defaultKey` and `enabled = false`.
 * No row means on. A person may also subscribe to mentions in one document (a comment_mention subscription with
 * documentId), which counts even while the default is off. This replaces PersonalNotificationSetting.mentions,
 * which the migration copied here and nothing reads any more.
 */
import type { PrismaClient } from "#prisma";
import { COMMENT_MENTION } from "./kinds.js";

type Db = Pick<PrismaClient, "eventSubscription">;

export function defaultMentionKey(principalId: string): string {
  return `${COMMENT_MENTION}:${principalId}`;
}

/** Whether the person's default mention subscription is on. */
export async function mentionsOn(db: Db, principalId: string): Promise<boolean> {
  const row = await db.eventSubscription.findUnique({
    where: { defaultKey: defaultMentionKey(principalId) },
    select: { enabled: true },
  });
  return row?.enabled ?? true;
}

/** Turns the person's default mention subscription on (no row) or off (an off row). */
export async function setMentions(db: Db, principalId: string, on: boolean): Promise<void> {
  const defaultKey = defaultMentionKey(principalId);
  if (on) {
    await db.eventSubscription.deleteMany({ where: { defaultKey } });
    return;
  }
  await db.eventSubscription.upsert({
    where: { defaultKey },
    create: {
      ownerId: principalId,
      events: [COMMENT_MENTION],
      targetType: "dm",
      enabled: false,
      defaultKey,
      createdById: principalId,
    },
    update: { enabled: false },
  });
}

/** Of these people, the ones who want a message for a mention in this document. */
export async function peopleWantingMention(
  db: Db,
  principalIds: readonly string[],
  documentId: string,
): Promise<Set<string>> {
  if (principalIds.length === 0) return new Set();
  const rows = await db.eventSubscription.findMany({
    where: {
      ownerId: { in: [...principalIds] },
      events: { has: COMMENT_MENTION },
      OR: [{ defaultKey: { not: null } }, { documentId, enabled: true }],
    },
    select: { ownerId: true, defaultKey: true, enabled: true },
  });
  const off = new Set(rows.filter((r) => r.defaultKey !== null && !r.enabled).map((r) => r.ownerId));
  const byDocument = new Set(rows.filter((r) => r.defaultKey === null).map((r) => r.ownerId));
  return new Set(principalIds.filter((id) => !off.has(id) || byDocument.has(id)));
}
