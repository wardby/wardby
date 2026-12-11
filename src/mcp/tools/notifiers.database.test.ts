/**
 * Notifier agent MCP tools against real PostgreSQL: create_notifier_agent from the starter template, update_notifier
 * (batching, restarting a stopped notifier, owners only), subscribe with deliverTo agent and alwaysTellMe, and
 * get_agent's notifier view. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { NOTIFIER_DEFAULT_BUDGET_USD, NOTIFIER_PREFERENCES_HEADING } from "../../core/notifier/template.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerAgentTools } from "./agents.js";
import { registerEventSubscriptionTools } from "./event-subscriptions.js";
import { registerNotifierTools } from "./notifiers.js";

describe.skipIf(!process.env.DATABASE_URL)("notifier agent MCP tools (database)", () => {
  const db = createPrismaClient();
  const s = randomUUID();
  let owner: Principal;
  let other: Principal;
  let teamPrincipal: string;
  let teamId: string;
  const watched = `ntft-watched-${s}`;
  const plain = `ntft-plain-${s}`;

  async function connect(p: Principal, actsFor: string[] = [p.id]) {
    const providers = {} as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      actsFor,
      scopes: new Set(["agents:read", "agents:write"]),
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
    registerNotifierTools(mcp);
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
    owner = await db.principal.create({ data: { subject: `ntft-owner-${s}` } });
    other = await db.principal.create({ data: { subject: `ntft-other-${s}` } });
    const tp = await db.principal.create({ data: { subject: `team:ntft-${s}` } });
    teamPrincipal = tp.id;
    teamId = (
      await db.team.create({
        data: { name: `ntft-team-${s}`, principalId: tp.id, members: { create: [{ principalId: owner.id }] } },
      })
    ).id;
    for (const id of [watched, plain]) {
      await db.agent.create({ data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id } });
    }
  });

  afterAll(async () => {
    await db.eventSubscription.deleteMany({ where: { ownerId: { in: [owner.id, other.id, teamPrincipal] } } });
    await db.agent.deleteMany({ where: { ownerId: { in: [owner.id, teamPrincipal] } } });
    await db.team.deleteMany({ where: { id: teamId } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, other.id, teamPrincipal] } } });
    await db.$disconnect();
  });

  it("creates a notifier from the starter template, subscribes it, and shows it to its owner", async () => {
    const call = await connect(owner, [owner.id, teamPrincipal]);
    const created = await call("create_notifier_agent", {
      name: `ntft-mine-${s}`,
      preferences: "- Only failures on the payments repo.",
    });
    expect(created.isError).toBe(false);
    const id = created.json.agent.id as string;
    expect(created.json.agent).toMatchObject({ model: "claude-haiku-4-5", budgetUsd: NOTIFIER_DEFAULT_BUDGET_USD });
    expect(created.json.notifier).toMatchObject({ batching: { everyMinutes: 15 }, stopped: false, waiting: 0 });
    const row = await db.agent.findUniqueOrThrow({ where: { id } });
    expect(row.systemPrompt).toContain(`${NOTIFIER_PREFERENCES_HEADING}\n- Only failures on the payments repo.`);
    expect(row.ownerId).toBe(owner.id);

    const sub = await call("subscribe", {
      event: "run_failed",
      filter: { agent: watched },
      deliverTo: { type: "agent", agent: id },
      alwaysTellMe: true,
    });
    expect(sub.isError).toBe(false);
    expect(sub.json.subscription.deliverTo).toEqual({ type: "agent", agent: id, alwaysTellMe: true });
    const listed = await call("list_subscriptions");
    expect(listed.json.subscriptions.map((x: any) => x.deliverTo.type)).toContain("agent");

    const shown = await call("get_agent", { id });
    expect(shown.json.notifier).toMatchObject({ batching: { everyMinutes: 15 } });
  });

  it("refuses a target that is not the subscriber's own notifier, and alwaysTellMe without one", async () => {
    const call = await connect(owner, [owner.id, teamPrincipal]);
    const notNotifier = await call("subscribe", {
      event: "run_failed",
      filter: { agent: watched },
      deliverTo: { type: "agent", agent: plain },
    });
    expect(notNotifier.text).toContain("subscription_target_invalid");

    const teamNotifier = await call("create_notifier_agent", {
      name: `ntft-team-${s}`,
      ownerId: teamPrincipal,
      at: ["17:00", "09:00"],
      timezone: "Europe/London",
    });
    expect(teamNotifier.json.notifier.batching).toEqual({ at: ["09:00", "17:00"] });
    const teamId_ = teamNotifier.json.agent.id as string;
    // A person's subscription can't feed the team's notifier; the team's can.
    const personal = await call("subscribe", {
      event: "run_failed",
      filter: { agent: watched },
      deliverTo: { type: "agent", agent: teamId_ },
    });
    expect(personal.text).toContain("subscription_target_invalid");
    const team = await call("subscribe", {
      event: "run_failed",
      filter: { agent: watched },
      deliverTo: { type: "agent", agent: teamId_ },
      team: teamPrincipal,
    });
    expect(team.isError).toBe(false);

    const loose = await call("subscribe", { event: "run_failed", filter: { agent: watched }, alwaysTellMe: true });
    expect(loose.text).toContain("subscription_invalid");
  });

  it("update_notifier changes batching and restarts a stopped notifier, for owners only", async () => {
    const call = await connect(owner);
    const created = await call("create_notifier_agent", { name: `ntft-upd-${s}`, everyMinutes: 60 });
    const id = created.json.agent.id as string;
    await db.agentNotifier.update({ where: { agentId: id }, data: { stoppedAt: new Date() } });
    const updated = await call("update_notifier", { agent: id, everyMinutes: 30 });
    expect(updated.json.notifier).toMatchObject({ batching: { everyMinutes: 30 }, stopped: false });

    const bad = await call("update_notifier", { agent: id, everyMinutes: 2 });
    expect(bad.isError).toBe(true);
    const both = await call("update_notifier", { agent: id, everyMinutes: 30, at: ["09:00"] });
    expect(both.text).toContain("notifier_invalid");
    const notOne = await call("update_notifier", { agent: plain });
    expect(notOne.text).toContain("notifier_invalid");

    const stranger = await connect(other);
    const refused = await stranger("update_notifier", { agent: id });
    expect(refused.text).toContain("notifier_invalid");
  });
});
