import { describe, expect, it, vi } from "vitest";
import { FakeChatProvider } from "../chat/fake.js";
import { ChatError } from "../chat/types.js";
import { PersonalNotifyError } from "../../core/personal-notify/types.js";
import { SlackPersonalNotifier, slackAuthorizeEndpoint } from "./slack.js";

const CLIENT = { clientId: "111.222", clientSecret: "fake-client-secret-751" };
const ACCESS = "xoxp-fake-access-token-751";
const NOW = new Date("2026-12-10T12:00:00Z");
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function idToken(claims: Record<string, unknown>): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  return `${part({ alg: "RS256" })}.${part(claims)}.sig`;
}

const good = {
  iss: "https://slack.com",
  aud: CLIENT.clientId,
  nonce: "n-1",
  exp: NOW.getTime() / 1000 + 300,
  "https://slack.com/user_id": "U123ABC",
  "https://slack.com/team_id": "TFAKE",
  name: "Dana  Owner",
};

function setup(claims: Record<string, unknown> = good, token: Record<string, unknown> = {}) {
  const fetchImpl = vi.fn(async (url: string | URL | Request) => {
    const u = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (u.endsWith("/openid.connect.token")) {
      return json({ ok: true, access_token: ACCESS, id_token: idToken(claims), ...token });
    }
    if (u.endsWith("/auth.revoke")) return json({ ok: true, revoked: true });
    return json({ ok: false, error: "unknown_method" });
  });
  const chat = new FakeChatProvider();
  const notifier = new SlackPersonalNotifier(
    chat,
    { apiBaseUrl: "https://slack.test/api" },
    CLIENT,
    fetchImpl,
    () => NOW,
  );
  const complete = () =>
    notifier.link.complete({
      code: "c-1",
      codeVerifier: "v-1",
      redirectUri: "https://wardby.example/web/account/slack/callback",
      context: { nonce: "n-1", returnTo: "/d/" },
    });
  return { fetchImpl, chat, notifier, complete };
}

describe("Sign in with Slack", () => {
  it("authorize URL: openid profile, the client id, state, nonce and PKCE; never the secret", () => {
    const { notifier } = setup();
    const url = new URL(
      notifier.link.authorizeUrl({
        state: "st",
        codeChallenge: "ch",
        redirectUri: "https://wardby.example/web/account/slack/callback",
        context: { nonce: "n-1", returnTo: "/d/" },
      }),
    );
    expect(url.origin + url.pathname).toBe("https://slack.test/openid/connect/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      scope: "openid profile",
      client_id: CLIENT.clientId,
      redirect_uri: "https://wardby.example/web/account/slack/callback",
      state: "st",
      nonce: "n-1",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
    expect(url.toString()).not.toContain(CLIENT.clientSecret);
    expect(slackAuthorizeEndpoint("https://slack.com/api")).toBe("https://slack.com/openid/connect/authorize");
  });

  it("exchanges the code, revokes the person's token at once, and keeps only the user id and name", async () => {
    const { fetchImpl, complete } = setup();
    const done = await complete();
    expect(done).toEqual({ result: { userId: "U123ABC", name: "Dana Owner" } });
    expect(JSON.stringify(done)).not.toContain(ACCESS);
    const [tokenUrl, tokenInit] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(tokenUrl).toBe("https://slack.test/api/openid.connect.token");
    expect(Object.fromEntries(new URLSearchParams(tokenInit.body as string))).toMatchObject({
      client_id: CLIENT.clientId,
      client_secret: CLIENT.clientSecret,
      code: "c-1",
      code_verifier: "v-1",
    });
    const [revokeUrl, revokeInit] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(revokeUrl).toBe("https://slack.test/api/auth.revoke");
    expect((revokeInit.headers as Record<string, string>).authorization).toBe(`Bearer ${ACCESS}`);
  });

  it.each([
    ["another issuer", { iss: "https://evil.example" }, "id_token_issuer"],
    ["another app", { aud: "999.999" }, "id_token_audience"],
    ["a replayed sign-in", { nonce: "other" }, "id_token_nonce"],
    ["an expired token", { exp: NOW.getTime() / 1000 - 3600 }, "id_token_expired"],
    ["another workspace", { "https://slack.com/team_id": "TOTHER" }, "wrong_workspace"],
    ["no user id", { "https://slack.com/user_id": undefined }, "id_token_claims"],
  ])("refuses %s", async (_name, change, reason) => {
    const { complete, notifier } = setup({ ...good, ...change });
    const err = await complete().catch((e: unknown) => e);
    expect(notifier.link.safeReason?.(err)).toBe(reason);
    // Neither the person's token nor the client secret is in what a failure carries.
    expect(String(err)).not.toContain(ACCESS);
    expect(String(err)).not.toContain(CLIENT.clientSecret);
  });

  it("a refused exchange keeps only Slack's short code", async () => {
    const { complete, notifier } = setup(good, { ok: false, error: "invalid_code" });
    const err = await complete().catch((e: unknown) => e);
    expect(notifier.link.safeReason?.(err)).toBe("token_invalid_code");
  });
});

describe("Slack direct messages", () => {
  it("opens the DM with the person and posts there", async () => {
    const { chat, notifier } = setup();
    await notifier.send("U9", { text: "hi" });
    expect(chat.openedDirectMessages).toEqual(["U9"]);
    expect(chat.posts[0]).toMatchObject({ channelId: "DU9", msg: { text: "hi" } });
  });

  it.each([
    [new ChatError("recipient_unreachable", "user_not_found"), "recipient_unreachable"],
    [new ChatError("rate_limited", "ratelimited", 3000), "rate_limited"],
    [new ChatError("auth_failed", "token_revoked"), "auth_failed"],
    [new ChatError("transient", "http_500"), "transient"],
  ])("maps %s to a provider-neutral error", async (chatErr, code) => {
    const { chat, notifier } = setup();
    chat.failNext("openDirectMessage", chatErr);
    const err = await notifier.send("U9", { text: "hi" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PersonalNotifyError);
    expect(err).toMatchObject({ code, reason: chatErr.slackError });
  });
});
