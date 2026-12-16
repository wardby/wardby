/**
 * A member's personal notifications, from the account menu (account-menu.ts): connect a Slack account with Sign in
 * with Slack, disconnect it, and turn mention messages on or off.
 *
 *   GET  /web/api/account/notify                         the ready providers, the linked account, the setting
 *   POST /web/api/account/notify/<provider>/connect      { returnTo } → { authorizeUrl }
 *   POST /web/api/account/notify/<provider>/disconnect
 *   POST /web/api/account/notify/<provider>/settings     { mentions: boolean }
 *   GET  /web/account/<provider>/callback                Slack sends the browser back here
 *
 * Rules:
 * - Members only: no session is 401 `web_session_required`, a share-link guest 404. A provider an admin has not set
 *   up fully is not listed and its routes answer 404, so the page shows nothing for it. Only yes/no reaches the page:
 *   never a client id, secret or token.
 * - Writes need Origin = the canonical origin and the session's CSRF value, as every web write.
 * - The link runs on the shared OAuth link flow (core/oauth-link.ts): a single-use state stored as a hash, a PKCE
 *   verifier, a nonce, 10 minutes. The callback needs the same member's web session: a request that belongs to anyone
 *   else is refused and left usable for its owner. Because the session already proves it is the person who started
 *   the link, the confirmation step runs at once in the same request, instead of a code typed into an MCP client.
 * - The person links their own account; nothing here links one for anyone else. A Slack account belongs to at most one
 *   wardby person (HostIdentity's unique provider + user id).
 * - Nothing from Slack is stored but the user id and name; the callback logs only fixed codes (oauth-link.ts).
 */
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Prisma } from "#prisma";
import {
  completeOAuthCallback,
  confirmOAuthLink,
  OAuthLinkError,
  startOAuthLink,
  type OAuthLinkAdapter,
} from "../core/oauth-link.js";
import {
  isPersonalNotifyProvider,
  type LinkedPersonalAccount,
  type PersonalLinkContext,
  type PersonalNotifier,
} from "../core/personal-notify/types.js";
import { isJsonObject, resolveContext, sendRedirect, sendWebJson, type WebContext, type WebDeps } from "./context.js";
import { isSafeReturnTo } from "./return-to.js";
import { defaultOn, setDefault } from "../core/event-subscriptions/defaults.js";
import { COMMENT_MENTION, WAITING_FOR_ME } from "../core/event-subscriptions/kinds.js";
import { assertCsrf, assertSameOrigin } from "./security.js";

const API = "/web/api/account/notify";
const API_PROVIDER = /^\/web\/api\/account\/notify\/([a-z]{1,32})\/(connect|disconnect|settings)$/;
const CALLBACK = /^\/web\/account\/([a-z]{1,32})\/callback$/;
/** Where a cancelled or finished link goes when its page is unknown: the work index. */
const HOME = "/d/";

type Member = Extract<WebContext, { kind: "member" }>;

/** The browser callback a provider's sign-in returns to (registered as the Slack app's Redirect URL). */
export function personalCallbackPath(provider: string): string {
  return `/web/account/${provider}/callback`;
}

/** Links carry no secret payload, so their cipher is never asked to work. */
const NO_PAYLOAD = () => Promise.reject(new Error("personal account links carry no payload"));

export interface AccountRoute {
  page: boolean;
  run: () => Promise<void>;
}

/** The account route for this request, or null when the path is not one of these. */
export function matchAccountRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  method: string,
  body: unknown,
  deps: WebDeps,
): AccountRoute | null {
  const path = url.pathname;
  if (method === "GET" && path === API) {
    return { page: false, run: async () => sendWebJson(res, 200, await notifyState(deps, await member(req, deps))) };
  }
  let m: RegExpExecArray | null;
  if (method === "POST" && (m = API_PROVIDER.exec(path))) {
    const [, provider, action] = m;
    return {
      page: false,
      run: async () => {
        assertSameOrigin(req, deps.canonicalUri);
        const who = await member(req, deps);
        assertCsrf(req, who.session);
        if (!isJsonObject(body)) throw new Error("expected_json_object");
        const notifier = readyNotifier(deps, provider);
        if (action === "connect") sendWebJson(res, 200, await connect(deps, who, notifier, body));
        else if (action === "disconnect") sendWebJson(res, 200, await disconnect(deps, who, notifier));
        else sendWebJson(res, 200, await settings(deps, who, body));
      },
    };
  }
  if (method === "GET" && (m = CALLBACK.exec(path))) {
    const provider = m[1];
    return { page: true, run: () => callback(req, res, url, deps, provider) };
  }
  return null;
}

/** The request's member: none is 401, a guest 404 (notifications are a member's own). */
async function member(req: IncomingMessage, deps: WebDeps): Promise<Member> {
  const ctx = await resolveContext(req, deps);
  if (ctx.kind === "none") throw new Error("web_session_required");
  if (ctx.kind !== "member") throw new Error("not_found");
  return ctx;
}

/** A provider an admin has set up fully; anything else is not found. */
function readyNotifier(deps: WebDeps, provider: string): PersonalNotifier {
  const notifier = isPersonalNotifyProvider(provider) ? deps.personal?.[provider] : undefined;
  if (!notifier) throw new Error("not_found");
  return notifier;
}

async function notifyState(deps: WebDeps, who: Member) {
  const ready = Object.values(deps.personal ?? {}).filter((n): n is PersonalNotifier => !!n);
  if (ready.length === 0) return { providers: [] };
  const names = ready.map((n) => n.provider);
  const [links, mentions, waiting] = await Promise.all([
    deps.db.hostIdentity.findMany({
      where: { principalId: who.principalId, provider: { in: names } },
      select: { provider: true, login: true },
    }),
    defaultOn(deps.db, COMMENT_MENTION, who.principalId),
    defaultOn(deps.db, WAITING_FOR_ME, who.principalId),
  ]);
  return {
    providers: ready.map((n) => {
      const link = links.find((l) => l.provider === n.provider);
      return {
        provider: n.provider,
        label: n.label,
        account: link ? { name: link.login } : null,
        // One switch each for every provider: the person's default comment_mention and waiting_for_me subscriptions.
        mentions,
        waiting,
      };
    }),
  };
}

const redirectUri = (deps: WebDeps, provider: string) =>
  `${new URL(deps.canonicalUri).origin}${personalCallbackPath(provider)}`;

async function connect(deps: WebDeps, who: Member, notifier: PersonalNotifier, body: Record<string, unknown>) {
  const returnTo = typeof body.returnTo === "string" && isSafeReturnTo(body.returnTo) ? body.returnTo : HOME;
  const context: PersonalLinkContext = { nonce: randomBytes(24).toString("base64url"), returnTo };
  try {
    const started = await startOAuthLink({
      db: deps.db,
      adapter: notifier.link,
      principalId: who.principalId,
      context,
      redirectUri: redirectUri(deps, notifier.provider),
    });
    return { authorizeUrl: started.authorizeUrl };
  } catch (err) {
    if (err instanceof OAuthLinkError && err.status === 429) throw new Error("web_rate_limited", { cause: err });
    throw err;
  }
}

async function disconnect(deps: WebDeps, who: Member, notifier: PersonalNotifier) {
  const { count } = await deps.db.hostIdentity.deleteMany({
    where: { principalId: who.principalId, provider: notifier.provider },
  });
  await deps.db.oAuthLinkRequest.deleteMany({
    where: { principalId: who.principalId, purpose: notifier.link.purpose },
  });
  return { disconnected: count > 0 };
}

/**
 * The switches, one each for every provider: `mentions` (the default comment_mention subscription) and `waiting`
 * (the default waiting_for_me one). A body sets either or both; anything else is refused.
 */
async function settings(deps: WebDeps, who: Member, body: Record<string, unknown>) {
  const { mentions, waiting } = body;
  if (mentions === undefined && waiting === undefined) throw new Error("invalid_request");
  if (
    (mentions !== undefined && typeof mentions !== "boolean") ||
    (waiting !== undefined && typeof waiting !== "boolean")
  )
    throw new Error("invalid_request");
  if (typeof mentions === "boolean") await setDefault(deps.db, COMMENT_MENTION, who.principalId, mentions);
  if (typeof waiting === "boolean") await setDefault(deps.db, WAITING_FOR_ME, who.principalId, waiting);
  return {
    ...(typeof mentions === "boolean" ? { mentions } : {}),
    ...(typeof waiting === "boolean" ? { waiting } : {}),
  };
}

/** Raised inside the confirm transaction when the account is another person's. */
class AccountTaken extends Error {}

async function callback(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  deps: WebDeps,
  provider: string,
): Promise<void> {
  const notifier = readyNotifier(deps, provider);
  const who = await member(req, deps);
  const error = url.searchParams.get("error");
  // Cancelled on Slack (or any refusal there): nothing was linked; back to the pages.
  if (error !== null) return sendRedirect(res, HOME);
  const adapter = notifier.link as OAuthLinkAdapter<unknown, unknown>;
  const outcome = await completeOAuthCallback({
    db: deps.db,
    adapters: new Map([[adapter.purpose, adapter]]),
    cipher: { encrypt: NO_PAYLOAD },
    state: url.searchParams.get("state"),
    code: url.searchParams.get("code"),
    redirectUri: redirectUri(deps, notifier.provider),
    // Only the member who started this link may finish it, in their own browser.
    accept: (request) => request.principalId === who.principalId,
    withReason: true,
  });
  if (outcome.kind === "invalid") throw new Error("account_link_invalid");
  if (outcome.kind === "failed") {
    throw new Error(outcome.reason === "wrong_workspace" ? "slack_wrong_workspace" : "account_link_failed");
  }
  let returnTo: string;
  try {
    returnTo = await confirmOAuthLink<LinkedPersonalAccount, undefined, string>({
      db: deps.db,
      purpose: adapter.purpose,
      principalId: who.principalId,
      confirmationCode: outcome.code,
      cipher: { decrypt: NO_PAYLOAD },
      messages: { noPending: "account_link_invalid", usedUp: "account_link_invalid" },
      finish: async (tx, { result: { userId, name }, context }) => {
        const holder = await tx.hostIdentity.findUnique({
          where: { provider_hostUserId: { provider: notifier.provider, hostUserId: userId } },
          select: { principalId: true },
        });
        if (holder && holder.principalId !== who.principalId) throw new AccountTaken();
        await tx.hostIdentity.upsert({
          where: { principalId_provider: { principalId: who.principalId, provider: notifier.provider } },
          create: { principalId: who.principalId, provider: notifier.provider, hostUserId: userId, login: name },
          update: { hostUserId: userId, login: name, linkedAt: new Date() },
        });
        const back = (context as Partial<PersonalLinkContext> | null)?.returnTo;
        return typeof back === "string" && isSafeReturnTo(back) ? back : HOME;
      },
    });
  } catch (err) {
    if (err instanceof AccountTaken) throw new Error("account_link_taken", { cause: err });
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new Error("account_link_taken", { cause: err });
    }
    if (err instanceof OAuthLinkError) throw new Error("account_link_invalid", { cause: err });
    throw err;
  }
  sendRedirect(res, returnTo);
}
