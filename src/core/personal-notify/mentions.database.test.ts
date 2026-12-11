/**
 * The mention event end to end against real PostgreSQL: a comment save queues one message per mentioned person who
 * linked Slack and can see the document, and the dispatcher delivers it as a Slack DM through a fake Slack. Proves the
 * excerpt never carries a secret value (the document agent's, or a token-shaped one) with fake values.
 *
 * Every dispatch here is scoped to this suite's people (personalPrincipalIds) and a channel prefix nobody uses, so it
 * never touches another suite's rows.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { FakeChatProvider } from "../../providers/chat/fake.js";
import { ChatError } from "../../providers/chat/types.js";
import { SlackPersonalNotifier } from "../../providers/personal-notify/slack.js";
import { createPrismaClient } from "../db.js";
import { createThread, editComment, reply } from "../documents/comments.js";
import { createDocument } from "../documents/service.js";
import { DISPATCH_LEASE_SCOPE, dispatchOnce, type DispatcherDeps } from "../notification-dispatcher.js";
import { attachSecret, createSecret } from "../secrets.js";
import { setMentions } from "../event-subscriptions/mentions.js";
import { installMentionNotifications, MENTION_EXCERPT_CHARS } from "./mentions.js";
import type { PersonalNotifierRegistry } from "./types.js";

const SECRET = "fake-agent-secret-751-value";
const TOKEN = "ghp_FakeTokenForMentionTest00000000000"; // gitleaks:allow -- fake token-shaped value
const anchor = { type: "text", quote: "hello", prefix: "", suffix: " world" };

describe.skipIf(!process.env.DATABASE_URL)("mention messages (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const agent = `mn-agent-${s}`;
  let author: Principal;
  let linked: Principal;
  let unlinked: Principal;
  let quiet: Principal;
  let outsider: Principal;
  let docId: string;
  let chat: FakeChatProvider;
  let personal: PersonalNotifierRegistry;
  const people = () => [author.id, linked.id, unlinked.id, quiet.id, outsider.id];
  const as = (p: Principal) => ({ kind: "principal" as const, principalId: p.id });
  const rows = () =>
    db.personalNotification.findMany({ where: { principalId: { in: people() } }, orderBy: { createdAt: "asc" } });

  const deps = (): DispatcherDeps => ({
    db,
    chat: { slack: chat },
    personal,
    origin: "https://wardby.example",
    holder: `mn-holder-${s}`,
    sleep: async () => {},
    channelIdPrefix: `NONE-${s}`,
    personalPrincipalIds: people(),
  });
  /** One pass with the lease free (other suites may hold it between their own passes). */
  async function pass(d = deps()): Promise<number> {
    await db.schedulerLease.deleteMany({ where: { scope: DISPATCH_LEASE_SCOPE } });
    return dispatchOnce(d);
  }

  beforeAll(async () => {
    const mk = async (tag: string, name: string) => {
      const p = await db.principal.create({ data: { subject: `mn-${tag}-${s}` } });
      await db.principalProfile.create({ data: { principalId: p.id, displayName: name, source: "oidc" } });
      return p;
    };
    author = await mk("author", "Ada Author");
    linked = await mk("linked", "Lin Linked");
    unlinked = await mk("unlinked", "Una Unlinked");
    quiet = await mk("quiet", "Quinn Quiet");
    outsider = await mk("out", "Oscar Outsider");
    for (const p of [author, linked, quiet, outsider]) {
      await db.hostIdentity.create({
        data: { principalId: p.id, provider: "slack", hostUserId: `U${p.id.slice(-8).toUpperCase()}`, login: "x" },
      });
    }
    await setMentions(db, quiet.id, false);
    await db.agent.create({
      data: { id: agent, name: agent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: author.id },
    });
    await createSecret(`MN_KEY_${s.slice(0, 8)}`, SECRET, author.id, cipher, db);
    await attachSecret(agent, `MN_KEY_${s.slice(0, 8)}`, author.id, db);
    docId = (
      await createDocument(db, cipher, {
        ownerId: author.id,
        title: "Plan <b>",
        markdown: "hello world",
        agentId: agent,
      })
    ).id;
    for (const p of [linked, unlinked, quiet]) {
      await db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: docId,
          granteeKind: "principal",
          granteePrincipalId: p.id,
          granteeKey: `principal:${p.id}`,
          level: "comment",
        },
      });
    }
    chat = new FakeChatProvider();
    personal = {
      slack: new SlackPersonalNotifier(
        chat,
        { apiBaseUrl: "https://slack.test/api" },
        { clientId: "1.2", clientSecret: "x" },
      ),
    };
    installMentionNotifications(personal);
  });

  afterEach(async () => {
    await db.personalNotification.deleteMany({ where: { principalId: { in: people() } } });
  });

  afterAll(async () => {
    installMentionNotifications({});
    await db.schedulerLease.deleteMany({ where: { scope: DISPATCH_LEASE_SCOPE, holder: `mn-holder-${s}` } });
    await db.document.deleteMany({ where: { ownerId: author.id } });
    await db.principal.deleteMany({ where: { id: { in: people() } } });
    await db.$disconnect();
  });

  it("queues one message for each mentioned person who linked Slack, can see the document and has it on", async () => {
    const body = `@[${linked.id}] @[${unlinked.id}] @[${quiet.id}] @[${outsider.id}] @[${author.id}] @[${linked.id}] look`;
    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body });
    const queued = await rows();
    // Not: unlinked (no account), quiet (turned off), outsider (no access), author (themselves); linked once.
    expect(queued.map((r) => r.principalId)).toEqual([linked.id]);
    expect(queued[0]).toMatchObject({ kind: "mention", provider: "slack", state: "pending" });
    expect(queued[0].payload).toMatchObject({
      kind: "mention",
      authorName: "Ada Author",
      documentId: docId,
      documentTitle: "Plan <b>",
      threadNumber: 1,
    });
    expect((queued[0].payload as { excerpt: string }).excerpt).toContain("@Lin Linked");
  });

  it("a reply mentions too, once per comment; an edit reaches only the newly mentioned", async () => {
    const t = await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: "no one" });
    expect(await rows()).toHaveLength(0);
    const r = await reply(db, cipher, { threadId: t.threadId, viewer: as(author), body: `@[${linked.id}] see` });
    expect(await rows()).toHaveLength(1);
    await editComment(db, cipher, { commentId: r.commentId, viewer: as(author), body: `@[${linked.id}] see again` });
    expect(await rows()).toHaveLength(1);
    // The linked person replying and mentioning themselves gets nothing.
    await reply(db, cipher, { threadId: t.threadId, viewer: as(linked), body: `@[${linked.id}] me` });
    expect(await rows()).toHaveLength(1);
  });

  it("keeps secret values out of the excerpt (fake values) and caps its length", async () => {
    const body = `@[${linked.id}] the key is ${SECRET} and ${TOKEN} ${"long ".repeat(100)}`;
    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body });
    const [row] = await rows();
    const json = JSON.stringify(row.payload);
    expect(json).not.toContain(SECRET);
    expect(json).not.toContain(TOKEN);
    const { excerpt, excerptCut } = row.payload as { excerpt: string; excerptCut: boolean };
    expect(excerpt.length).toBeLessThanOrEqual(MENTION_EXCERPT_CHARS);
    expect(excerptCut).toBe(true);

    expect(await pass()).toBe(1);
    const sent = JSON.stringify(chat.posts.at(-1));
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain(TOKEN);
  });

  it("delivers as a DM to the linked Slack user, with a link straight to the thread", async () => {
    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${linked.id}] hi` });
    const before = chat.posts.length;
    expect(await pass()).toBe(1);
    const slackId = `U${linked.id.slice(-8).toUpperCase()}`;
    expect(chat.openedDirectMessages.at(-1)).toBe(slackId);
    const post = chat.posts[before];
    expect(post.channelId).toBe(`D${slackId}`);
    expect(post.threadTs).toBeUndefined();
    expect(post.msg.text).toContain("*Ada Author* mentioned you in a comment on <https://wardby.example/d/");
    expect(post.msg.text).toContain("#thread-");
    expect(post.msg.text).toContain("|Plan &lt;b&gt;>");
    expect((await rows())[0]).toMatchObject({ state: "delivered", attempts: 1 });
  });

  it("sends nothing to someone who disconnected or turned it off after it was queued", async () => {
    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${linked.id}] hi` });
    await setMentions(db, linked.id, false);
    try {
      const before = chat.posts.length;
      await pass();
      expect(chat.posts.length).toBe(before);
      expect((await rows())[0]).toMatchObject({ state: "failed", lastError: "turned_off" });
    } finally {
      await setMentions(db, linked.id, true);
    }
  });

  it("sends nothing to someone who lost access to the document after it was queued", async () => {
    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${linked.id}] hi` });
    const grant = await db.resourceGrant.findFirstOrThrow({
      where: { resourceId: docId, granteePrincipalId: linked.id },
    });
    await db.resourceGrant.delete({ where: { id: grant.id } });
    try {
      const before = chat.posts.length;
      await pass();
      expect(chat.posts.length).toBe(before);
      expect((await rows())[0]).toMatchObject({ state: "failed", lastError: "no_access" });
    } finally {
      const { id: _id, createdAt: _c, updatedAt: _u, ...rest } = grant;
      await db.resourceGrant.create({ data: rest });
    }
  });

  it("a mention subscription for one document counts while the default is off", async () => {
    await db.eventSubscription.create({
      data: {
        ownerId: quiet.id,
        events: ["comment_mention"],
        documentId: docId,
        targetType: "dm",
        createdById: quiet.id,
      },
    });
    try {
      await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${quiet.id}] hi` });
      expect((await rows()).map((r) => r.principalId)).toEqual([quiet.id]);
      expect(await pass()).toBe(1);
      expect((await rows())[0]).toMatchObject({ state: "delivered" });
    } finally {
      await db.eventSubscription.deleteMany({ where: { ownerId: quiet.id, defaultKey: null } });
    }
  });

  it("fails a message for a Slack account that is gone; retries a transient error; pauses on auth failure", async () => {
    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${linked.id}] a` });
    chat.failNext("openDirectMessage", new ChatError("recipient_unreachable", "user_not_found"));
    await pass();
    expect((await rows())[0]).toMatchObject({ state: "failed", lastError: "user_not_found" });
    await db.personalNotification.deleteMany({ where: { principalId: { in: people() } } });

    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${linked.id}] b` });
    chat.failNext("postMessage", new ChatError("transient", "internal_error"));
    await pass();
    expect((await rows())[0]).toMatchObject({ state: "pending", attempts: 1, lastError: "internal_error" });
    await db.personalNotification.deleteMany({ where: { principalId: { in: people() } } });

    await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${linked.id}] c` });
    const d = deps();
    chat.failNext("openDirectMessage", new ChatError("auth_failed", "invalid_auth"));
    await pass(d);
    expect(d.state?.pausedUntil).toBeInstanceOf(Date);
    expect((await rows())[0]).toMatchObject({ state: "pending", attempts: 0 });
  });

  it("queues nothing when no provider is set up", async () => {
    installMentionNotifications({});
    try {
      await createThread(db, cipher, { documentId: docId, viewer: as(author), anchor, body: `@[${linked.id}] x` });
      expect(await rows()).toHaveLength(0);
    } finally {
      installMentionNotifications(personal);
    }
  });
});
