/**
 * The mention event: someone saved a document comment (a new thread, a reply, or an edit) that @-mentions members.
 * comments.ts decides who was mentioned and can see the document; this module queues one PersonalNotification per
 * person and ready provider, for people who linked an account there and have mention messages on.
 *
 * Rules:
 * - Once per comment, person and provider (the dedupe key): an edit that adds a mention reaches only the new person.
 * - Never the author (no message for mentioning yourself), never someone without access (comments.ts), never someone
 *   with no linked account: nothing is posted anywhere in their place.
 * - Only providers the server has set up (installMentionNotifications). With none, nothing is read or written.
 * - The excerpt is the stored comment text (already redacted against the document agent's secret values when it was
 *   saved), redacted again by exact value and token shape through the shared redactor, then cut to
 *   MENTION_EXCERPT_CHARS. Redacting before cutting keeps a token from surviving as a cut-off prefix.
 * - Queuing never fails the comment save: an error is logged by name only (never the text).
 */
import type { Prisma, PrismaClient } from "#prisma";
import { redactSecrets } from "../../coding/redact.js";
import { logger } from "../logger.js";
import type { MentionPayload } from "../notification-templates.js";
import { cutUntrustedText } from "../untrusted-content.js";
import type { PersonalNotifierRegistry, PersonalNotifyProvider } from "./types.js";

const log = logger.child({ module: "personal-notify-mentions" });

/** Longest comment excerpt in a mention message. */
export const MENTION_EXCERPT_CHARS = 200;

export interface MentionNotice {
  documentId: string;
  documentTitle: string;
  threadNumber: number;
  commentId: string;
  /** The author as people see them ("Dana Owner", "Ann (guest)"). */
  authorName: string;
  /** The author when a member: never notified of their own mention. */
  authorPrincipalId: string | null;
  /** Mentioned members who can see the document, in order, deduped. */
  recipients: readonly string[];
  /** The stored comment text with each `@[id]` written as `@Name`. */
  text: string;
  /** Exact secret values to keep out (the document agent's). */
  secretValues: readonly string[];
}

type MentionDb = Pick<PrismaClient, "hostIdentity" | "personalNotificationSetting" | "personalNotification">;

let ready: readonly PersonalNotifyProvider[] = [];

/** Turns the mention event on for the providers an admin has set up fully (none: off). Process start-up. */
export function installMentionNotifications(providers: PersonalNotifierRegistry): void {
  ready = Object.keys(providers) as PersonalNotifyProvider[];
}

/** Whether any provider is ready, so comments.ts can skip all mention work when none is. */
export function mentionNotificationsOn(): boolean {
  return ready.length > 0;
}

/** The excerpt that goes into a message: redacted by exact value and token shape, then cut. */
export function mentionExcerpt(text: string, secretValues: readonly string[]): { excerpt: string; cut: boolean } {
  const redacted = redactSecrets(text, secretValues).replace(/\s+\n/g, "\n").trim();
  const cut = cutUntrustedText(redacted, MENTION_EXCERPT_CHARS);
  return { excerpt: cut.text, cut: cut.cut };
}

/** Queues the messages for one saved comment. Returns how many were queued (tests). Never throws. */
export async function recordMentionNotifications(db: MentionDb, notice: MentionNotice): Promise<number> {
  if (ready.length === 0) return 0;
  try {
    const recipients = [...new Set(notice.recipients)].filter((id) => id !== notice.authorPrincipalId);
    if (recipients.length === 0) return 0;
    const [links, settings] = await Promise.all([
      db.hostIdentity.findMany({
        where: { principalId: { in: recipients }, provider: { in: [...ready] } },
        select: { principalId: true, provider: true },
      }),
      db.personalNotificationSetting.findMany({
        where: { principalId: { in: recipients }, provider: { in: [...ready] } },
        select: { principalId: true, provider: true, mentions: true },
      }),
    ]);
    const off = new Set(settings.filter((s) => !s.mentions).map((s) => `${s.principalId}\u0000${s.provider}`));
    const targets = links.filter((l) => !off.has(`${l.principalId}\u0000${l.provider}`));
    if (targets.length === 0) return 0;
    const { excerpt, cut } = mentionExcerpt(notice.text, notice.secretValues);
    const payload: MentionPayload = {
      kind: "mention",
      authorName: notice.authorName,
      documentId: notice.documentId,
      documentTitle: notice.documentTitle,
      threadNumber: notice.threadNumber,
      excerpt,
      excerptCut: cut,
    };
    const { count } = await db.personalNotification.createMany({
      data: targets.map((t) => ({
        kind: "mention",
        dedupeKey: `mention:${notice.commentId}:${t.principalId}:${t.provider}`,
        principalId: t.principalId,
        provider: t.provider,
        payload: payload as unknown as Prisma.InputJsonValue,
      })),
      skipDuplicates: true,
    });
    return count;
  } catch (err) {
    log.warn(
      { errorName: err instanceof Error ? err.name : typeof err, commentId: notice.commentId },
      "could not queue mention messages; the comment is saved",
    );
    return 0;
  }
}
