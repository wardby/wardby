/**
 * Comment mentions as a subscription: every person has a default comment_mention subscription (a direct message,
 * no filter). It is stored only when turned off: an EventSubscription with `defaultKey` and `enabled = false`.
 * No row means on. A person may also subscribe to mentions in one document (a comment_mention subscription with
 * documentId), which counts even while the default is off. This replaces PersonalNotificationSetting.mentions,
 * which the migration copied here and nothing reads any more.
 */
import type { PrismaClient } from "#prisma";
import { defaultKey, defaultOn, peopleWanting, setDefault } from "./defaults.js";
import { COMMENT_MENTION } from "./kinds.js";

type Db = Pick<PrismaClient, "eventSubscription">;

export function defaultMentionKey(principalId: string): string {
  return defaultKey(COMMENT_MENTION, principalId);
}

/** Whether the person's default mention subscription is on. */
export function mentionsOn(db: Db, principalId: string): Promise<boolean> {
  return defaultOn(db, COMMENT_MENTION, principalId);
}

/** Turns the person's default mention subscription on (no row) or off (an off row). */
export function setMentions(db: Db, principalId: string, on: boolean): Promise<void> {
  return setDefault(db, COMMENT_MENTION, principalId, on);
}

/** Of these people, the ones who want a message for a mention in this document. */
export function peopleWantingMention(
  db: Db,
  principalIds: readonly string[],
  documentId: string,
): Promise<Set<string>> {
  return peopleWanting(db, COMMENT_MENTION, principalIds, documentId);
}
