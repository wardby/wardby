/**
 * Slack as a personal-notification provider: a direct message from the wardby bot to one person, who connected their
 * own Slack account with Sign in with Slack (OpenID Connect).
 *
 * Sending: conversations.open (scope im:write) for the bot's DM with the person, then chat.postMessage there, through
 * the same Slack client as channel posts (providers/chat/slack.ts).
 *
 * Linking: the shared browser link flow (core/oauth-link.ts) with this adapter. The authorize URL asks only for
 * `openid profile` and carries a nonce stored with the request. At the callback the code is exchanged at
 * openid.connect.token with the client secret; the id_token comes straight from Slack over TLS (OIDC Core 3.1.3.7),
 * and its issuer, audience, nonce, expiry and workspace are checked. The access token Slack also returns is revoked at
 * once (auth.revoke, best effort) and never stored or logged: only the Slack user id and name are kept.
 */
import type { SlackConfig, SlackSignInConfig } from "../../config/providers.js";
import type { OAuthLinkAdapter } from "../../core/oauth-link.js";
import {
  personalLinkPurpose,
  PersonalNotifyError,
  type LinkedPersonalAccount,
  type PersonalLinkContext,
  type PersonalMessage,
  type PersonalNotifier,
} from "../../core/personal-notify/types.js";
import { ChatError, type ChatProvider } from "../chat/types.js";

const SLACK_ISSUER = "https://slack.com";
const TIMEOUT_MS = 10_000;
/** Clock skew allowed on the id_token's expiry. */
const SKEW_S = 60;

/** A sign-in that failed for a fixed, loggable reason (never Slack's text, never a token). */
export class SlackSignInError extends Error {
  constructor(readonly reason: string) {
    super(`slack_sign_in:${reason}`);
    this.name = "SlackSignInError";
  }
}

/** Where people sign in: the Web API base's `/api` swapped for `/openid/connect/authorize` (https://slack.com/…). */
export function slackAuthorizeEndpoint(apiBaseUrl: string): string {
  const base = apiBaseUrl.replace(/\/+$/, "");
  return `${base.endsWith("/api") ? base.slice(0, -4) : base}/openid/connect/authorize`;
}

function toPersonalError(err: unknown): PersonalNotifyError {
  if (err instanceof PersonalNotifyError) return err;
  if (err instanceof ChatError) {
    switch (err.code) {
      case "rate_limited":
        return new PersonalNotifyError("rate_limited", err.slackError, err.retryAfterMs);
      case "auth_failed":
        return new PersonalNotifyError("auth_failed", err.slackError);
      // A DM channel that is gone, or a person Slack no longer has: this person cannot be reached.
      case "recipient_unreachable":
      case "channel_unreachable":
        return new PersonalNotifyError("recipient_unreachable", err.slackError);
      default:
        return new PersonalNotifyError("transient", err.slackError);
    }
  }
  return new PersonalNotifyError("transient", "unknown_error");
}

function decodeClaims(idToken: string): Record<string, unknown> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new SlackSignInError("id_token_invalid");
  try {
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as unknown;
    if (!claims || typeof claims !== "object" || Array.isArray(claims)) throw new Error("not an object");
    return claims as Record<string, unknown>;
  } catch {
    throw new SlackSignInError("id_token_invalid");
  }
}

const SLACK_USER_ID = /^[UW][A-Z0-9]{2,30}$/;

export class SlackPersonalNotifier implements PersonalNotifier {
  readonly provider = "slack" as const;
  readonly label = "Slack";
  readonly link: OAuthLinkAdapter<PersonalLinkContext, LinkedPersonalAccount>;
  private botTeamId: Promise<string> | null = null;

  constructor(
    private readonly chat: ChatProvider,
    private readonly slack: Pick<SlackConfig, "apiBaseUrl">,
    private readonly signIn: SlackSignInConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.link = {
      purpose: personalLinkPurpose("slack"),
      authorizeUrl: ({ state, codeChallenge, redirectUri, context }) => {
        const url = new URL(slackAuthorizeEndpoint(this.slack.apiBaseUrl));
        url.search = new URLSearchParams({
          response_type: "code",
          scope: "openid profile",
          client_id: this.signIn.clientId,
          redirect_uri: redirectUri,
          state,
          nonce: context.nonce,
          code_challenge: codeChallenge,
          code_challenge_method: "S256",
        }).toString();
        return url.toString();
      },
      complete: async ({ code, codeVerifier, redirectUri, context }) => ({
        result: await this.exchange(code, codeVerifier, redirectUri, context),
      }),
      safeReason: (err) => (err instanceof SlackSignInError ? err.reason : "unknown"),
      describe: (r) => ({ signedInAs: `@${r.name}`, target: "Slack", tool: "the account menu" }),
    };
  }

  async resolveAddress(
    db: Parameters<PersonalNotifier["resolveAddress"]>[0],
    principalId: string,
  ): Promise<string | null> {
    const row = await db.hostIdentity.findUnique({
      where: { principalId_provider: { principalId, provider: "slack" } },
      select: { hostUserId: true },
    });
    return row?.hostUserId ?? null;
  }

  async send(address: string, message: PersonalMessage): Promise<void> {
    try {
      const { channelId } = await this.chat.openDirectMessage(address);
      await this.chat.postMessage(channelId, {
        text: message.text,
        ...(message.blocks ? { blocks: message.blocks } : {}),
      });
    } catch (err) {
      throw toPersonalError(err);
    }
  }

  async check(): Promise<void> {
    try {
      await this.chat.authTest();
    } catch (err) {
      throw toPersonalError(err);
    }
  }

  /** The bot's workspace: a person must sign in to the same one, or the bot could not message them. */
  private teamId(): Promise<string> {
    this.botTeamId ??= this.chat.authTest().then(
      (who) => who.teamId,
      (err: unknown) => {
        this.botTeamId = null;
        throw err instanceof ChatError ? new SlackSignInError(`bot_${err.code}`) : new SlackSignInError("bot_unknown");
      },
    );
    return this.botTeamId;
  }

  private async exchange(
    code: string,
    codeVerifier: string,
    redirectUri: string,
    context: PersonalLinkContext,
  ): Promise<LinkedPersonalAccount> {
    let json: Record<string, unknown>;
    try {
      const res = await this.fetchImpl(`${this.slack.apiBaseUrl}/openid.connect.token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: this.signIn.clientId,
          client_secret: this.signIn.clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
          grant_type: "authorization_code",
        }).toString(),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) throw new SlackSignInError(`token_http_${res.status}`);
      json = (await res.json()) as Record<string, unknown>;
    } catch (err) {
      if (err instanceof SlackSignInError) throw err;
      throw new SlackSignInError("token_request_failed");
    }
    if (json.ok !== true) {
      // Slack's error is a short code (invalid_code, bad_redirect_uri): safe to keep, never echoed with the token.
      const slackError = typeof json.error === "string" && /^[a-z_]{1,64}$/.test(json.error) ? json.error : "unknown";
      throw new SlackSignInError(`token_${slackError}`);
    }
    // The person's own token is of no use to wardby: revoke it at once, before anything else can fail.
    if (typeof json.access_token === "string") await this.revoke(json.access_token);
    if (typeof json.id_token !== "string") throw new SlackSignInError("id_token_missing");
    const claims = decodeClaims(json.id_token);
    if (claims.iss !== SLACK_ISSUER) throw new SlackSignInError("id_token_issuer");
    const aud = claims.aud;
    if (!(aud === this.signIn.clientId || (Array.isArray(aud) && aud.includes(this.signIn.clientId)))) {
      throw new SlackSignInError("id_token_audience");
    }
    if (typeof context?.nonce !== "string" || claims.nonce !== context.nonce) {
      throw new SlackSignInError("id_token_nonce");
    }
    if (typeof claims.exp !== "number" || claims.exp + SKEW_S < this.now().getTime() / 1000) {
      throw new SlackSignInError("id_token_expired");
    }
    const userId = claims["https://slack.com/user_id"];
    const teamId = claims["https://slack.com/team_id"];
    if (typeof userId !== "string" || !SLACK_USER_ID.test(userId) || typeof teamId !== "string") {
      throw new SlackSignInError("id_token_claims");
    }
    if (teamId !== (await this.teamId())) throw new SlackSignInError("wrong_workspace");
    const rawName = [claims.name, claims.given_name].find((v): v is string => typeof v === "string" && v.trim() !== "");
    // A display name only: one line, bounded.
    const name = (rawName ?? userId).replace(/\s+/g, " ").trim().slice(0, 80);
    return { userId, name };
  }

  private async revoke(accessToken: string): Promise<void> {
    try {
      await this.fetchImpl(`${this.slack.apiBaseUrl}/auth.revoke`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/x-www-form-urlencoded" },
        body: "",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // Best effort: the token is never stored, and Slack's sign-in tokens carry only openid and profile.
    }
  }
}
