/**
 * The account menu's personal-notification routes over real HTTP and PostgreSQL, with a fake Slack: who may see and
 * change them, the Sign in with Slack round trip (start → callback → linked), the callback refusing anyone but the
 * member who started it, one Slack account per person, the mention setting, and disconnecting. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../core/db.js";
import { createDocument } from "../core/documents/service.js";
import { createShareLink, registerGuest } from "../core/documents/share-links.js";
import type { PersonalNotifierRegistry } from "../core/personal-notify/types.js";
import type { HttpServerHandle } from "../mcp/transport/streamable-http.js";
import { FakeChatProvider } from "../providers/chat/fake.js";
import { SlackPersonalNotifier } from "../providers/personal-notify/slack.js";
import { createWebSession } from "./session.js";
import { freePort, Jar, startWebHttpServer } from "./test-server.test-support.js";

const DEV = { secure: false };
const CLIENT = { clientId: "751.751", clientSecret: "fake-route-client-secret" };
const ACCESS = "xoxp-fake-route-access";

describe.skipIf(!process.env.DATABASE_URL)("account notification routes (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let alice: string;
  let bob: string;
  let docId: string;
  let origin: string;
  let handle: HttpServerHandle;
  let bare: HttpServerHandle;
  let bareOrigin: string;
  /** What the fake Slack signs the next person in as. */
  let slackUser = "UALICE751";
  let lastNonce = "";

  const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (u.endsWith("/openid.connect.token")) {
      const body = new URLSearchParams(init?.body as string);
      if (body.get("client_secret") !== CLIENT.clientSecret)
        return Response.json({ ok: false, error: "invalid_client" });
      const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
      const claims = {
        iss: "https://slack.com",
        aud: CLIENT.clientId,
        nonce: lastNonce,
        exp: Math.floor(Date.now() / 1000) + 300,
        "https://slack.com/user_id": slackUser,
        "https://slack.com/team_id": "TFAKE",
        name: slackUser === "UALICE751" ? "Alice A" : "Bob B",
      };
      return Response.json({ ok: true, access_token: ACCESS, id_token: `${part({})}.${part(claims)}.sig` });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;

  const session = async (principalId: string) => {
    const created = await createWebSession(db, { principalId }, DEV);
    return { jar: new Jar({ "wardby-dev-web": created.token }), csrf: created.csrf };
  };
  type Who = Awaited<ReturnType<typeof session>>;
  const call = (base: string, path: string, init: { method?: string; who?: Who; body?: unknown } = {}) =>
    fetch(base + path, {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: {
        ...(init.who ? { cookie: init.who.jar.header(), "x-wardby-csrf": init.who.csrf } : {}),
        ...(init.body !== undefined ? { "content-type": "application/json", origin: base } : {}),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
  /** Starts a link and returns the state the authorize URL carries (and remembers its nonce for the fake Slack). */
  async function start(who: Who): Promise<string> {
    const res = await call(origin, "/web/api/account/notify/slack/connect", {
      method: "POST",
      who,
      body: { returnTo: `/d/${docId}` },
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(CLIENT.clientSecret);
    const url = new URL((JSON.parse(text) as { authorizeUrl: string }).authorizeUrl);
    expect(url.origin + url.pathname).toBe("https://slack.com/openid/connect/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(`${origin}/web/account/slack/callback`);
    lastNonce = url.searchParams.get("nonce")!;
    return url.searchParams.get("state")!;
  }

  beforeAll(async () => {
    alice = (await db.principal.create({ data: { subject: `ar-alice-${s}` } })).id;
    bob = (await db.principal.create({ data: { subject: `ar-bob-${s}` } })).id;
    docId = (await createDocument(db, cipher, { ownerId: alice, title: "D", markdown: "x" })).id;
    const personal: PersonalNotifierRegistry = {
      slack: new SlackPersonalNotifier(
        new FakeChatProvider(),
        { apiBaseUrl: "https://slack.com/api" },
        CLIENT,
        fakeFetch,
      ),
    };
    const port = await freePort();
    origin = `http://127.0.0.1:${port}`;
    handle = await startWebHttpServer(db, port, { cipher, personal });
    const barePort = await freePort();
    bareOrigin = `http://127.0.0.1:${barePort}`;
    bare = await startWebHttpServer(db, barePort, { cipher });
  });

  afterAll(async () => {
    await handle?.close();
    await bare?.close();
    await db.document.deleteMany({ where: { ownerId: alice } });
    await db.principal.deleteMany({ where: { id: { in: [alice, bob] } } });
    await db.$disconnect();
  });

  it("lists Slack only when it is set up; members only", async () => {
    const a = await session(alice);
    expect(await (await call(bareOrigin, "/web/api/account/notify", { who: a })).json()).toEqual({ providers: [] });
    expect(
      (await call(bareOrigin, "/web/api/account/notify/slack/connect", { method: "POST", who: a, body: {} })).status,
    ).toBe(404);
    expect(await (await call(origin, "/web/api/account/notify", { who: a })).json()).toEqual({
      providers: [{ provider: "slack", label: "Slack", account: null, mentions: true, waiting: true }],
    });
    expect((await call(origin, "/web/api/account/notify")).status).toBe(401);
    const link = await createShareLink(db, {
      documentId: docId,
      viewer: { kind: "principal", principalId: alice },
      permission: "comment",
    });
    const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gail" });
    const guest = await createWebSession(db, { guestId, shareLinkId: link.id }, DEV);
    const g = { jar: new Jar({ "wardby-dev-web": guest.token }), csrf: guest.csrf };
    expect((await call(origin, "/web/api/account/notify", { who: g })).status).toBe(404);
  });

  it("writes need the session's CSRF value", async () => {
    const a = await session(alice);
    const res = await call(origin, "/web/api/account/notify/slack/settings", {
      method: "POST",
      who: { ...a, csrf: "wrong" },
      body: { mentions: false },
    });
    expect(res.status).toBe(403);
  });

  it("links the member's own Slack account; another member's browser cannot finish it", async () => {
    const a = await session(alice);
    const b = await session(bob);
    slackUser = "UALICE751";
    const state = await start(a);
    const stolen = await call(origin, `/web/account/slack/callback?code=c1&state=${state}`, { who: b });
    expect(stolen.status).toBe(400);
    expect(await stolen.text()).toContain("account_link_invalid");
    const noSession = await call(origin, `/web/account/slack/callback?code=c1&state=${state}`);
    expect(noSession.status).toBe(401);

    const ok = await call(origin, `/web/account/slack/callback?code=c1&state=${state}`, { who: a });
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe(`/d/${docId}`);
    expect(
      await db.hostIdentity.findUnique({ where: { principalId_provider: { principalId: alice, provider: "slack" } } }),
    ).toMatchObject({ hostUserId: "UALICE751", login: "Alice A" });
    // Used once.
    expect((await call(origin, `/web/account/slack/callback?code=c1&state=${state}`, { who: a })).status).toBe(400);
    expect(await (await call(origin, "/web/api/account/notify", { who: a })).json()).toEqual({
      providers: [{ provider: "slack", label: "Slack", account: { name: "Alice A" }, mentions: true, waiting: true }],
    });
    // Nothing of Slack's tokens or the client secret was stored.
    const leftovers = JSON.stringify(await db.oAuthLinkRequest.findMany({ where: { principalId: alice } }));
    expect(leftovers).not.toContain(ACCESS);
  });

  it("refuses a Slack account already linked to someone else", async () => {
    const b = await session(bob);
    slackUser = "UALICE751";
    const state = await start(b);
    const res = await call(origin, `/web/account/slack/callback?code=c2&state=${state}`, { who: b });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("account_link_taken");
  });

  it("turns mention and waiting messages off and on, then disconnects", async () => {
    const a = await session(alice);
    const off = await call(origin, "/web/api/account/notify/slack/settings", {
      method: "POST",
      who: a,
      body: { mentions: false },
    });
    expect(await off.json()).toEqual({ mentions: false });
    expect(await (await call(origin, "/web/api/account/notify", { who: a })).json()).toMatchObject({
      providers: [{ mentions: false }],
    });
    expect(
      (
        await call(origin, "/web/api/account/notify/slack/settings", {
          method: "POST",
          who: a,
          body: { mentions: "no" },
        })
      ).status,
    ).toBe(400);
    // The waiting switch (the default waiting_for_me subscription) is its own; a body with neither is refused.
    const waiting = await call(origin, "/web/api/account/notify/slack/settings", {
      method: "POST",
      who: a,
      body: { waiting: false },
    });
    expect(await waiting.json()).toEqual({ waiting: false });
    expect(await (await call(origin, "/web/api/account/notify", { who: a })).json()).toMatchObject({
      providers: [{ mentions: false, waiting: false }],
    });
    for (const body of [{}, { waiting: "no" }]) {
      const res = await call(origin, "/web/api/account/notify/slack/settings", { method: "POST", who: a, body });
      expect(res.status).toBe(400);
    }
    const gone = await call(origin, "/web/api/account/notify/slack/disconnect", { method: "POST", who: a, body: {} });
    expect(await gone.json()).toEqual({ disconnected: true });
    expect(
      await db.hostIdentity.findUnique({ where: { principalId_provider: { principalId: alice, provider: "slack" } } }),
    ).toBeNull();
  });

  it("a cancelled sign-in goes back to the pages", async () => {
    const a = await session(alice);
    const res = await call(origin, "/web/account/slack/callback?error=access_denied", { who: a });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/d/");
  });
});
