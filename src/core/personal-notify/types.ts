/**
 * Personal notifications: a message to one person (a Slack direct message today), as opposed to a channel post.
 * Every provider is one PersonalNotifier: how to reach a person (`resolveAddress`, from the account the person linked
 * themselves) and how to send (`send`). The mention event, the per-person settings (PersonalNotificationSetting) and
 * the outbox (PersonalNotification) name a provider and never know which one it is, so adding a provider (email) is
 * one new notifier plus its way of proving the address, with no change to them.
 *
 * A provider is listed in the registry only when an admin has set it up fully (Slack: the bot token and the Sign in
 * with Slack client). A provider missing from the registry sends nothing and offers nothing on the page; its stored
 * links and settings stay.
 */
import type { PrismaClient } from "#prisma";
import type { OAuthLinkAdapter } from "../oauth-link.js";

export const PERSONAL_NOTIFY_PROVIDERS = ["slack"] as const;
export type PersonalNotifyProvider = (typeof PERSONAL_NOTIFY_PROVIDERS)[number];

export function isPersonalNotifyProvider(value: string): value is PersonalNotifyProvider {
  return (PERSONAL_NOTIFY_PROVIDERS as readonly string[]).includes(value);
}

/** What goes to the person: plain text (always), and the provider's richer form when it has one. */
export interface PersonalMessage {
  text: string;
  blocks?: unknown[];
}

export type PersonalNotifyErrorCode =
  /** Wait `retryAfterMs` and try again; no attempt is counted. */
  | "rate_limited"
  /** The person cannot be reached at their address any more (account gone, deactivated): the message fails. */
  | "recipient_unreachable"
  /** wardby's own credentials for the provider are refused: delivery pauses for every person. */
  | "auth_failed"
  /** Anything else: retried with back-off. */
  | "transient";

export class PersonalNotifyError extends Error {
  constructor(
    readonly code: PersonalNotifyErrorCode,
    /** The provider's own short error code (e.g. Slack's `user_not_found`), kept for the operator. Never text. */
    readonly reason: string,
    readonly retryAfterMs?: number,
  ) {
    super(`personal_notify_error:${code}:${reason}`);
    this.name = "PersonalNotifyError";
  }
}

/** The account a person linked, as the account menu shows it. */
export interface LinkedPersonalAccount {
  /** The provider's id for the person (Slack's U… user id). */
  userId: string;
  /** Shown as "<label>: @<name>". */
  name: string;
}

export interface PersonalNotifier {
  readonly provider: PersonalNotifyProvider;
  /** The provider's name for people ("Slack"). */
  readonly label: string;
  /** The person's address on this provider (their linked account's id), or null when they have linked none. */
  resolveAddress(db: Pick<PrismaClient, "hostIdentity">, principalId: string): Promise<string | null>;
  /** Sends one message. Throws PersonalNotifyError; any other error counts as transient. */
  send(address: string, message: PersonalMessage): Promise<void>;
  /** Whether wardby's own credentials still work (after an auth_failed pause). Throws PersonalNotifyError. */
  check(): Promise<void>;
  /**
   * How a person proves an address is theirs, through the shared browser link flow (oauth-link.ts): Slack's is
   * Sign in with Slack. Its context is `{ nonce, returnTo }`.
   */
  readonly link: OAuthLinkAdapter<PersonalLinkContext, LinkedPersonalAccount>;
}

/** Non-secret input stored with a pending link: the OIDC nonce, and the same-origin page to return to. */
export interface PersonalLinkContext {
  nonce: string;
  returnTo: string;
}

export type PersonalNotifierRegistry = Partial<Record<PersonalNotifyProvider, PersonalNotifier>>;

/** The shared link flow's purpose for a provider's personal account link. */
export function personalLinkPurpose(provider: PersonalNotifyProvider): string {
  return `personal-link:${provider}`;
}
