/**
 * The event subscription MCP tools against real PostgreSQL: list_event_kinds, subscribe's checks (kinds, filters,
 * targets, teams), list_subscriptions with the default mention subscription, unsubscribe (and turning mentions off
 * and back on), mute_subscription, and get_agent's watchers for the agent's owner. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { defaultOn } from "../../core/event-subscriptions/defaults.js";
import { mentionsOn } from "../../core/event-subscriptions/mentions.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerAgentTools } from "./agents.js";
import { registerEventSubscriptionTools } from "./event-subscriptions.js";

describe.skipIf(!process.env.DATABASE_URL)("event subscription MCP tools (database)", () => {
  const db = createPrismaClient();
  const s = randomUUID();
  const tag = s.replace(/-/g, "").slice(0, 10).toUpperCase();
  const channel = `CSUBT${tag}`;
  let owner: Principal;
  let watcher: Principal;
  let stranger: Principal;
  let teamPrincipal: string;
  let teamId: string;
  const agent = `subt-agent-${s}`;
  const hidden = `subt-hidden-${s}`;

  async function connect(p: Principal, actsFor: string[] = [p.id]) {
    const providers = {} as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      actsFor,
      scopes: new Set(["agents:read"]),
      roles: [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerEventSubscriptionTools(mcp);
    registerAgentTools(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { text: string }[];
      };
      const text = result.content[0].text;
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // an error message
      }
      return { isError: Boolean(result.isError), text, json };
    };
  }

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `subt-owner-${s}` } });
    watcher = await db.principal.create({ data: { subject: `subt-watcher-${s}` } });
    stranger = await db.principal.create({ data: { subject: `subt-stranger-${s}` } });
    await db.principalProfile.create({
      data: { principalId: watcher.id, displayName: "Walt Watcher", source: "oidc" },
    });
    const tp = await db.principal.create({ data: { subject: `team:subt-${s}` } });
    teamPrincipal = tp.id;
    teamId = (
      await db.team.create({
        data: { name: `subt-team-${s}`, principalId: tp.id, members: { create: [{ principalId: watcher.id }] } },
      })
    ).id;
    for (const id of [agent, hidden]) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
      });
    }
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: agent,
        granteeKind: "principal",
        granteePrincipalId: watcher.id,
        granteeKey: `principal:${watcher.id}`,
        level: "read",
      },
    });
    await db.notificationChannel.create({
      data: { provider: "slack", channelId: channel, agentId: agent, authorizedById: owner.id },
    });
  });

  afterAll(async () => {
    await db.notificationChannel.deleteMany({ where: { channelId: channel } });
    await db.eventSubscription.deleteMany({ where: { ownerId: { in: [owner.id, watcher.id, teamPrincipal] } } });
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: [agent, hidden] } } });
    await db.agent.deleteMany({ where: { id: { in: [agent, hidden] } } });
    await db.team.deleteMany({ where: { id: teamId } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, watcher.id, stranger.id, teamPrincipal] } } });
    await db.$disconnect();
  });

  it("lists every event kind with its filters and targets", async () => {
    const call = await connect(watcher);
    const { json } = await call("list_event_kinds");
    const kinds = json.kinds.map((k: { kind: string }) => k.kind);
    expect(kinds).toEqual(expect.arrayContaining(["run_failed", "review_posted", "run_completed", "comment_mention"]));
    const mention = json.kinds.find((k: { kind: string }) => k.kind === "comment_mention");
    expect(mention).toMatchObject({ filters: ["document"], targets: ["dm"] });
  });

  it("refuses what it cannot honour, each with its code", async () => {
    const call = await connect(watcher);
    const cases: [Record<string, unknown>, string][] = [
      // The input schema lists the kinds, so a client is told before the call runs.
      [{ event: "nope" }, "must be equal to one of the allowed values"],
      [{ event: "run_failed", filter: {} }, "subscription_invalid"],
      [{ event: "pr_opened", filter: { agent, verdicts: ["APPROVE"] } }, "subscription_invalid"],
      [{ event: "run_failed", filter: { agent: hidden } }, "subscription_invalid"],
      [{ event: "run_failed", filter: { repository: "not a repo" } }, "subscription_invalid"],
      [{ event: "run_failed", filter: { agent }, team: "no-such-team" }, "subscription_invalid"],
      [{ event: "comment_mention", deliverTo: { type: "channel", channel } }, "subscription_target_invalid"],
      [
        { event: "run_failed", filter: { agent }, deliverTo: { type: "channel", channel: "CNOTLINKED1" } },
        "subscription_target_invalid",
      ],
    ];
    for (const [args, code] of cases) {
      const r = await call("subscribe", args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.text).toContain(code);
    }
    expect((await call("unsubscribe", { id: "missing" })).text).toContain("subscription_not_found");
  });

  it("subscribes, lists and unsubscribes; warns when messages cannot reach you yet", async () => {
    const call = await connect(watcher);
    const made = await call("subscribe", {
      event: ["run_failed", "review_posted"],
      filter: { agent },
      deliverTo: { type: "dm" },
    });
    expect(made.isError).toBe(false);
    expect(made.json.subscription).toMatchObject({
      events: ["run_failed", "review_posted"],
      filter: { agent },
      deliverTo: { type: "dm" },
    });
    // Read access only, and no direct messages set up on this server.
    expect(made.json.warnings.join(" ")).toContain("only hear about runs you start");
    expect(made.json.warnings.join(" ")).toContain("not set up");

    const toChannel = await call("subscribe", {
      event: "pr_closed",
      filter: { agent },
      deliverTo: { type: "channel", channel: channel.toLowerCase() },
    });
    expect(toChannel.json.subscription.deliverTo).toEqual({ type: "channel", provider: "slack", channel });

    const listed = await call("list_subscriptions");
    expect(listed.json.subscriptions[0]).toMatchObject({ id: "default:comment_mention", enabled: true });
    expect(listed.json.subscriptions.map((x: { id: string }) => x.id)).toContain(made.json.subscription.id);

    // Another person cannot remove it.
    expect((await (await connect(stranger))("unsubscribe", { id: made.json.subscription.id })).isError).toBe(true);
    expect((await call("unsubscribe", { id: made.json.subscription.id })).json).toMatchObject({ removed: true });
  });

  it("turns mention messages off and back on through the default subscription", async () => {
    const call = await connect(watcher);
    await call("unsubscribe", { id: "default:comment_mention" });
    expect(await mentionsOn(db, watcher.id)).toBe(false);
    const listed = await call("list_subscriptions");
    expect(listed.json.subscriptions[0]).toMatchObject({ id: "default:comment_mention", enabled: false });
    await call("subscribe", { event: "comment_mention" });
    expect(await mentionsOn(db, watcher.id)).toBe(true);
  });

  it("waiting_for_me: on by default, off and on again; needs no filter; never a team's", async () => {
    const call = await connect(watcher, [watcher.id, teamPrincipal]);
    const kinds = (await call("list_event_kinds")).json.kinds;
    expect(kinds.find((k: { kind: string }) => k.kind === "waiting_for_me")).toMatchObject({
      filters: ["agent", "project", "document"],
      targets: ["dm", "channel", "agent"],
    });
    const ids = (await call("list_subscriptions")).json.subscriptions.map((x: { id: string }) => x.id);
    expect(ids.slice(0, 2)).toEqual(["default:comment_mention", "default:waiting_for_me"]);

    await call("unsubscribe", { id: "default:waiting_for_me" });
    expect(await defaultOn(db, "waiting_for_me", watcher.id)).toBe(false);
    await call("subscribe", { event: "waiting_for_me" });
    expect(await defaultOn(db, "waiting_for_me", watcher.id)).toBe(true);

    // To a channel with no filter: allowed, since it is only ever about you.
    const toChannel = await call("subscribe", { event: "waiting_for_me", deliverTo: { type: "channel", channel } });
    expect(toChannel.isError).toBe(false);
    expect(toChannel.json.subscription).toMatchObject({ events: ["waiting_for_me"], filter: {} });
    await call("unsubscribe", { id: toChannel.json.subscription.id });

    for (const args of [
      { event: "waiting_for_me", team: `subt-team-${s}`, deliverTo: { type: "channel", channel } },
      { event: ["waiting_for_me", "run_failed"], filter: { agent } },
      { event: "waiting_for_me", filter: { repository: "org/repo" } },
    ]) {
      const r = await call("subscribe", args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.text).toContain("subscription_invalid");
    }
  });

  it("a team subscription is the team's; a member mutes it for themselves", async () => {
    const call = await connect(watcher, [watcher.id, teamPrincipal]);
    const made = await call("subscribe", { event: "run_failed", filter: { agent }, team: `subt-team-${s}` });
    expect(made.isError).toBe(false);
    expect(made.json.subscription.owner).toEqual({ kind: "team", name: `subt-team-${s}` });
    const muted = await call("mute_subscription", { id: made.json.subscription.id, muted: true });
    expect(muted.json).toEqual({ id: made.json.subscription.id, muted: true });
    const listed = await call("list_subscriptions");
    expect(listed.json.subscriptions.find((x: { id: string }) => x.id === made.json.subscription.id).muted).toBe(true);
    // Someone outside the team cannot use the team.
    const outside = await (
      await connect(stranger)
    )("subscribe", {
      event: "run_failed",
      filter: { mine: true },
      team: `subt-team-${s}`,
    });
    expect(outside.text).toContain("subscription_invalid");
  });

  it("shows the agent's watchers to its owner only", async () => {
    await (
      await connect(watcher)
    )("subscribe", { event: "pr_opened", filter: { agent } });
    const mine = await (await connect(owner))("get_agent", { id: agent });
    expect(mine.json.watchers).toEqual(
      expect.arrayContaining([
        { watcher: { kind: "person", name: "Walt Watcher" }, events: ["pr_opened"], deliverTo: "dm" },
      ]),
    );
    const theirs = await (await connect(watcher))("get_agent", { id: agent });
    expect(theirs.json.watchers).toBeUndefined();
  });
});
