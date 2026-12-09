import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import type { McpProviders } from "../context.js";
import { buildMcpServer } from "../server.js";
import { SCOPES_SUPPORTED } from "../auth/resource-server.js";
import { registerAgentTools } from "./agents.js";
import { registerGrantTools } from "./grants.js";

const db = createPrismaClient();
const agentIds: string[] = [];
const principalIds: string[] = [];
const CANONICAL = "https://host/mcp";

type Result = { isError?: boolean; content: { text: string }[] };

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `public-write-${randomUUID()}` } });
  principalIds.push(p.id);
  return p;
}

async function agent(ownerId: string, extra: Record<string, unknown> = {}) {
  const a = await db.agent.create({
    data: {
      name: `public-write-${randomUUID()}`,
      systemPrompt: "x",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      ownerId,
      ...extra,
    },
  });
  agentIds.push(a.id);
  return a;
}

/** An MCP client acting as `who`, with every scope; `admin` adds the admin role. */
async function connect(who: Principal, admin = false) {
  const providers = {} as McpProviders;
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL } });
  mcp.setFixedContext({
    principal: who,
    scopes: new Set(SCOPES_SUPPORTED),
    roles: admin ? ["admin"] : [],
    canonicalUri: CANONICAL,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  });
  registerAgentTools(mcp);
  registerGrantTools(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  return {
    call: async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as Result,
    close: () => client.close(),
  };
}

async function codingAgent(ownerId: string, profile: Record<string, unknown> = {}) {
  return agent(ownerId, {
    kind: "coding",
    codingProfile: {
      create: { repository: "o/code", protectedPaths: [".github/**"], repositoryAuthorizedVia: "admin", ...profile },
    },
  });
}

async function grant(agentId: string, principalId: string, level: string) {
  await db.resourceGrant.create({
    data: {
      resourceType: "agent",
      resourceId: agentId,
      granteeKind: "principal",
      granteePrincipalId: principalId,
      granteeKey: `principal:${principalId}`,
      level,
    },
  });
}

describe.skipIf(!process.env.DATABASE_URL)("plan settings (PostgreSQL)", () => {
  let owner: Principal;
  let writer: Principal;
  let stranger: Principal;

  beforeAll(async () => {
    owner = await principal();
    writer = await principal();
    stranger = await principal();
  });

  afterAll(async () => {
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: agentIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("refuses a reviewer with no access to the agent", async () => {
    const target = await codingAgent(owner.id);
    const mcp = await connect(owner);
    const result = await mcp.call("update_agent", {
      id: target.id,
      codingProfile: { planDocument: { store: "wardby", reviewers: [stranger.id] } },
    });
    await mcp.close();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/plan_reviewer_invalid/);
  });

  it("saves reviewers who can read, defaulting to the owner", async () => {
    const target = await codingAgent(owner.id);
    await grant(target.id, writer.id, "read");
    const mcp = await connect(owner);
    const saved = await mcp.call("update_agent", {
      id: target.id,
      codingProfile: { planDocument: { store: "wardby", reviewers: [writer.id] } },
    });
    expect(saved.isError).toBeFalsy();
    const defaulted = await mcp.call("update_agent", {
      id: target.id,
      codingProfile: { planDocument: { store: "wardby" } },
    });
    await mcp.close();
    expect(defaulted.isError).toBeFalsy();
    const row = await db.codingAgentProfile.findUnique({ where: { agentId: target.id } });
    expect(row?.planDocument).toMatchObject({ reviewers: [owner.id] });
  });

  it("refuses a builder without buildFromPlan, and accepts one with it", async () => {
    const planner = await codingAgent(owner.id);
    const plain = await codingAgent(owner.id);
    const builder = await codingAgent(owner.id, { buildFromPlan: true });
    const mcp = await connect(owner);
    const refused = await mcp.call("update_agent", {
      id: planner.id,
      codingProfile: { planDocument: { store: "wardby", onApproved: "build", builderAgentId: plain.id } },
    });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/plan_builder_invalid/);
    const accepted = await mcp.call("update_agent", {
      id: planner.id,
      codingProfile: { planDocument: { store: "wardby", onApproved: "build", builderAgentId: builder.id } },
    });
    await mcp.close();
    expect(accepted.isError).toBeFalsy();
  });

  it("report mode (review none): saved and returned without reviewers; reviewers, an approver, a build or pin on a plan refused", async () => {
    const target = await codingAgent(owner.id);
    const builder = await codingAgent(owner.id, { buildFromPlan: true });
    const mcp = await connect(owner);
    const refusals: [Record<string, unknown>, RegExp][] = [
      [{ store: "wardby", review: "none", reviewers: [owner.id] }, /plan_settings_invalid: .*no reviewers/],
      [{ store: "wardby", review: "none", finalApproverId: owner.id }, /plan_settings_invalid: .*no finalApproverId/],
      [
        { store: "wardby", review: "none", onApproved: "build", builderAgentId: builder.id },
        /plan_settings_invalid: .*builder/,
      ],
      [{ store: "wardby", pin: true }, /plan_settings_invalid: pin applies only/],
    ];
    for (const [planDocument, message] of refusals) {
      const refused = await mcp.call("update_agent", { id: target.id, codingProfile: { planDocument } });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toMatch(message);
    }
    const saved = await mcp.call("update_agent", {
      id: target.id,
      codingProfile: { planDocument: { store: "wardby", review: "none", pin: true } },
    });
    expect(saved.isError).toBeFalsy();
    const row = await db.codingAgentProfile.findUnique({ where: { agentId: target.id } });
    expect(row?.planDocument).toMatchObject({ store: "wardby", review: "none", pin: true });
    expect(row?.planDocument).not.toHaveProperty("reviewers");
    const got = await mcp.call("get_agent", { id: target.id });
    expect(got.content[0].text).toContain('"review":"none"');
    const admin = await connect(owner, true);
    const created = await admin.call("create_agent", {
      name: `plan-settings-${randomUUID()}`,
      systemPrompt: "x",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      kind: "coding",
      codingProfile: { repository: "o/r", planDocument: { store: "wardby", review: "none" } },
      repositoryAdminOverride: true,
    });
    await admin.close();
    expect(created.isError, created.content[0].text).toBeFalsy();
    // The default is unchanged: a planner without review is reviewed, its reviewers defaulting to the owner.
    const plain = await mcp.call("update_agent", {
      id: target.id,
      codingProfile: { planDocument: { store: "wardby" } },
    });
    await mcp.close();
    expect(plain.isError).toBeFalsy();
    const after = await db.codingAgentProfile.findUnique({ where: { agentId: target.id } });
    expect(after?.planDocument).toMatchObject({ review: "required", reviewers: [owner.id] });
    const createdId = /"id":\s*"([^"]+)"/.exec(created.content[0].text)?.[1];
    if (createdId) agentIds.push(createdId);
  });

  it("checks reviewers on create_agent: only the creator passes", async () => {
    const mcp = await connect(owner);
    const refused = await mcp.call("create_agent", {
      name: `plan-settings-${randomUUID()}`,
      systemPrompt: "x",
      model: "claude-sonnet-4-6",
      budgetUsd: 1,
      kind: "coding",
      codingProfile: { repository: "o/r", planDocument: { store: "wardby", reviewers: [stranger.id] } },
      repositoryAdminOverride: true,
    });
    await mcp.close();
    expect(refused.isError).toBe(true);
  });

  it("keeps the whole codingProfile owner-only", async () => {
    const target = await codingAgent(owner.id);
    await grant(target.id, writer.id, "write");
    const mcp = await connect(writer);
    const result = await mcp.call("update_agent", {
      id: target.id,
      codingProfile: { planDocument: { store: "wardby" } },
    });
    await mcp.close();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/only its owner/);
  });

  it("does not re-check reviewers on edits that leave planDocument out (R20)", async () => {
    const target = await codingAgent(owner.id);
    await grant(target.id, writer.id, "read");
    const mcp = await connect(owner);
    const saved = await mcp.call("update_agent", {
      id: target.id,
      codingProfile: { planDocument: { store: "wardby", reviewers: [writer.id] } },
    });
    expect(saved.isError).toBeFalsy();
    await db.resourceGrant.deleteMany({ where: { resourceId: target.id } });
    const renamed = await mcp.call("update_agent", { id: target.id, name: `plan-settings-${randomUUID()}` });
    const patched = await mcp.call("update_agent", { id: target.id, codingProfile: { timeoutSec: 600 } });
    await mcp.close();
    expect(renamed.isError).toBeFalsy();
    expect(patched.isError).toBeFalsy();
  });
});

describe.skipIf(!process.env.DATABASE_URL)("codingProfile.tunnelHosts (PostgreSQL)", () => {
  const saved = { port: process.env.CODING_TUNNEL_PORT, level: process.env.CODING_TUNNEL_AGENT_HOSTS };
  beforeAll(() => {
    process.env.CODING_TUNNEL_PORT = "8789";
    process.env.CODING_TUNNEL_AGENT_HOSTS = "any";
  });
  afterAll(async () => {
    for (const [name, value] of [
      ["CODING_TUNNEL_PORT", saved.port],
      ["CODING_TUNNEL_AGENT_HOSTS", saved.level],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
  });

  it("stores the patterns and the * approval in the profile columns", async () => {
    const owner = await principal();
    const created = await codingAgent(owner.id);
    const admin = await connect(owner, true);
    const result = await admin.call("update_agent", {
      id: created.id,
      codingProfile: { tunnelHosts: ["*", "*.Example.com", "api.example.org"] },
    });
    await admin.close();
    expect(result.isError, result.content[0].text).toBeFalsy();
    const row = await db.codingAgentProfile.findUniqueOrThrow({ where: { agentId: created.id } });
    expect(row.tunnelHosts).toEqual(["*", "*.example.com", "api.example.org"]);
    expect(row.tunnelAnyHostAuthorizedById).toBe(owner.id);
    expect(row.tunnelAnyHostAuthorizedAt).toBeInstanceOf(Date);

    const plain = await connect(owner);
    const cleared = await plain.call("update_agent", { id: created.id, codingProfile: { tunnelHosts: [] } });
    await plain.close();
    expect(cleared.isError, cleared.content[0].text).toBeFalsy();
    const after = await db.codingAgentProfile.findUniqueOrThrow({ where: { agentId: created.id } });
    expect(after).toMatchObject({
      tunnelHosts: [],
      tunnelAnyHostAuthorizedById: null,
      tunnelAnyHostAuthorizedAt: null,
    });
  });
});

describe.skipIf(!process.env.DATABASE_URL)("documentTools setting (PostgreSQL)", () => {
  let owner: Principal;
  let stranger: Principal;

  beforeAll(async () => {
    owner = await principal();
    stranger = await principal();
  });

  afterAll(async () => {
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: agentIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("create_agent on a native agent stores the defaults and get_agent shows them", async () => {
    const mcp = await connect(owner);
    const admin = await connect(owner, true);
    const created = await admin.call("create_agent", {
      name: `dt-${randomUUID()}`,
      systemPrompt: "x",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      documentTools: { access: "write" },
    });
    expect(created.isError).toBeFalsy();
    const made = JSON.parse(created.content[0].text);
    agentIds.push(made.id);
    expect(made.documentTools).toEqual({
      access: "write",
      reviewers: [owner.id],
      finalApproverId: null,
      maxNewPerRun: 5,
      plans: [],
    });
    const got = JSON.parse((await mcp.call("get_agent", { id: made.id })).content[0].text);
    await mcp.close();
    expect(got.documentTools.access).toBe("write");
  });

  it("refuses documentTools on a coding agent with a 400 naming the setting", async () => {
    const target = await codingAgent(owner.id);
    const mcp = await connect(owner);
    const result = await mcp.call("update_agent", { id: target.id, documentTools: { access: "read" } });
    await mcp.close();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/document_tools_invalid: only native agents/);
  });

  it("refuses a reviewer who cannot read the agent", async () => {
    const target = await agent(owner.id);
    const mcp = await connect(owner);
    const result = await mcp.call("update_agent", {
      id: target.id,
      documentTools: { access: "write", reviewers: [stranger.id] },
    });
    await mcp.close();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/document_tools_invalid: every reviewer/);
  });

  it("update_agent with null clears the setting", async () => {
    const target = await agent(owner.id);
    const mcp = await connect(owner);
    const set = await mcp.call("update_agent", { id: target.id, documentTools: { access: "read" } });
    expect(JSON.parse(set.content[0].text).documentTools.access).toBe("read");
    const cleared = await mcp.call("update_agent", { id: target.id, documentTools: null });
    await mcp.close();
    expect(cleared.isError).toBeFalsy();
    expect(JSON.parse(cleared.content[0].text).documentTools).toBeNull();
    expect((await db.agent.findUnique({ where: { id: target.id } }))?.documentTools).toBeNull();
  });

  it("a router needs a description", async () => {
    const target = await agent(owner.id);
    const mcp = await connect(owner);
    const result = await mcp.call("update_agent", {
      id: target.id,
      router: true,
      documentTools: { access: "read" },
    });
    await mcp.close();
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^review_router_invalid: a router needs a description/);
  });

  it("a router with a description and documentTools is saved and shown with the default start limit", async () => {
    const target = await agent(owner.id);
    const mcp = await connect(owner);
    const result = await mcp.call("update_agent", {
      id: target.id,
      router: true,
      description: "mobile app work",
      documentTools: { access: "read" },
    });
    expect(result.isError).toBeFalsy();
    const got = JSON.parse((await mcp.call("get_agent", { id: target.id })).content[0].text);
    await mcp.close();
    expect(got.router).toBe(true);
    expect(got.description).toBe("mobile app work");
    expect(got.maxStartsPerDecision).toBe(20);
    expect(got.reviewRouter).toBeNull();
  });

  it("reviewRouter must name a router; a router is accepted and null clears it", async () => {
    const writer = await agent(owner.id);
    const notRouter = await agent(owner.id);
    const router = await agent(owner.id, { router: true, description: "routes" });
    const mcp = await connect(owner);
    const refused = await mcp.call("update_agent", { id: writer.id, reviewRouter: notRouter.id });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/review_router_invalid/);
    const set = await mcp.call("update_agent", { id: writer.id, reviewRouter: router.id });
    expect(set.isError).toBeFalsy();
    expect(JSON.parse(set.content[0].text).reviewRouter).toBe(router.id);
    const cleared = await mcp.call("update_agent", { id: writer.id, reviewRouter: null });
    await mcp.close();
    expect(JSON.parse(cleared.content[0].text).reviewRouter).toBeNull();
    expect((await db.agent.findUnique({ where: { id: writer.id } }))?.reviewRouterId).toBeNull();
  });

  it("waitingThresholdDays is set from 1 to 60, shown, and cleared with null", async () => {
    const router = await agent(owner.id, { description: "routes" });
    const mcp = await connect(owner);
    const set = await mcp.call("update_agent", {
      id: router.id,
      router: true,
      documentTools: { access: "read" },
      waitingThresholdDays: 3,
    });
    expect(set.isError).toBeFalsy();
    expect(JSON.parse((await mcp.call("get_agent", { id: router.id })).content[0].text).waitingThresholdDays).toBe(3);
    for (const bad of [0, 61, 1.5]) {
      const refused = await mcp.call("update_agent", { id: router.id, waitingThresholdDays: bad });
      expect(refused.isError).toBe(true);
    }
    const cleared = await mcp.call("update_agent", { id: router.id, waitingThresholdDays: null });
    await mcp.close();
    expect(cleared.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.waitingThresholdDays).toBeNull();
  });

  it("loopLabels are set, shown, trimmed, refused with a rule, and cleared with null", async () => {
    const router = await agent(owner.id, { description: "routes" });
    const mcp = await connect(owner);
    const labels = [
      { name: " QA: Fail ", superState: "closed", outcome: "finished" },
      { name: "Working", superState: "working" },
    ];
    const set = await mcp.call("update_agent", {
      id: router.id,
      router: true,
      documentTools: { access: "read" },
      loopLabels: labels,
    });
    expect(set.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.loopLabels).toEqual([
      { name: "QA: Fail", superState: "closed", outcome: "finished" },
      { name: "Working", superState: "working", outcome: null },
    ]);
    expect(JSON.parse((await mcp.call("get_agent", { id: router.id })).content[0].text).loopLabels).toHaveLength(2);
    const bad: [unknown[], string][] = [
      [[{ name: "A", superState: "closed" }], "outcome is required"],
      [[{ name: "A", superState: "archived" }], "superState"],
      [
        [
          { name: "A", superState: "working" },
          { name: "a", superState: "waiting" },
        ],
        "unique",
      ],
      [[{ name: "x".repeat(61), superState: "working" }], "1 to 60"],
      [Array.from({ length: 101 }, (_, i) => ({ name: `L${i}`, superState: "working" })), "at most 100"],
    ];
    for (const [value, rule] of bad) {
      const refused = await mcp.call("update_agent", { id: router.id, loopLabels: value });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toContain("loop_labels_invalid");
      expect(refused.content[0].text).toContain(rule);
    }
    const admin = await connect(owner, true);
    const created = await admin.call("create_agent", {
      name: `lbl-${randomUUID()}`,
      systemPrompt: "p",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      loopLabels: [{ name: "A", superState: "waiting" }],
    });
    const cleared = await mcp.call("update_agent", { id: router.id, loopLabels: null });
    await mcp.close();
    expect(created.isError).toBeFalsy();
    const made = JSON.parse(created.content[0].text);
    agentIds.push(made.id);
    expect(made.loopLabels).toEqual([{ name: "A", superState: "waiting", outcome: null }]);
    expect(cleared.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.loopLabels).toBeNull();
  });

  it("router settings are owner-only: a write grantee gets 403 for each, the owner succeeds", async () => {
    const target = await agent(owner.id, { description: "d" });
    const router = await agent(owner.id, { router: true, description: "routes" });
    await grant(target.id, stranger.id, "write");
    const guest = await connect(stranger);
    for (const change of [
      { router: false },
      { reviewRouter: router.id },
      { maxStartsPerDecision: 5 },
      { waitingThresholdDays: 3 },
    ]) {
      const result = await guest.call("update_agent", { id: target.id, ...change });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/only its owner can change/);
    }
    const edited = await guest.call("update_agent", { id: target.id, description: "new" });
    await guest.close();
    expect(edited.isError).toBeFalsy();
    const mcp = await connect(owner);
    const ok = await mcp.call("update_agent", { id: target.id, maxStartsPerDecision: 5, reviewRouter: router.id });
    await mcp.close();
    expect(ok.isError).toBeFalsy();
  });

  it("loop rules (#721 §11): owner only, versioned with the author, refused with a rule", async () => {
    const router = await agent(owner.id, { router: true, description: "routes" });
    const rules = [{ level: 1, minCalls: 5, minAgreement: 0.8, maxSeriousMisses: 0, windowDays: 30 }];
    await grant(router.id, stranger.id, "write");
    const guest = await connect(stranger);
    for (const change of [
      { levelRules: rules },
      { gateKinds: { design: { floor: 1 } } },
      { spotCheckRates: { "1": 1 } },
    ]) {
      const result = await guest.call("update_agent", { id: router.id, ...change });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/only its owner can change/);
    }
    await guest.close();
    const mcp = await connect(owner);
    const ok = await mcp.call("update_agent", {
      id: router.id,
      documentTools: { access: "read" },
      levelRules: rules,
      gateKinds: { design: { floor: 2, closeRequires: ["no_run_failed"] } },
      spotCheckRates: { "2": 0.5 },
    });
    expect(ok.isError).toBeFalsy();
    const refused = await mcp.call("update_agent", { id: router.id, levelRules: [{ ...rules[0], minAgreement: 1.5 }] });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("level_rules_invalid: minAgreement must be from 0 to 1");
    const cleared = await mcp.call("update_agent", { id: router.id, spotCheckRates: null });
    await mcp.close();
    expect(cleared.isError).toBeFalsy();
    const stored = await db.agent.findUniqueOrThrow({ where: { id: router.id } });
    expect(stored.levelRules).toEqual(rules);
    expect(stored.gateKinds).toEqual({ design: { floor: 2, closeRequires: ["no_run_failed"] } });
    expect(stored.spotCheckRates).toBeNull();
    const versions = await db.loopRulesVersion.findMany({
      where: { routerAgentId: router.id },
      orderBy: { number: "asc" },
    });
    expect(versions.map((v) => [v.number, v.createdById, v.via])).toEqual([
      [1, owner.id, "update"],
      [2, owner.id, "update"],
    ]);
    expect(versions[0].spotCheckRates).toEqual({ "2": 0.5 });
  });

  it("loopStages (#721): owner only, versioned, shown by get_agent, refused with a rule, cleared with null", async () => {
    const router = await agent(owner.id, { router: true, description: "routes" });
    await grant(router.id, stranger.id, "write");
    const guest = await connect(stranger);
    const denied = await guest.call("update_agent", { id: router.id, loopStages: ["Epic"] });
    await guest.close();
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toMatch(/only its owner can change/);
    const mcp = await connect(owner);
    try {
      const ok = await mcp.call("update_agent", {
        id: router.id,
        documentTools: { access: "read" },
        loopStages: ["Epic", " Design ", "QA"],
      });
      expect(ok.isError).toBeFalsy();
      const got = JSON.parse((await mcp.call("get_agent", { id: router.id })).content[0].text);
      expect(got.loopStages).toEqual(["Epic", "Design", "QA"]);
      const refused = await mcp.call("update_agent", { id: router.id, loopStages: ["QA", "qa"] });
      expect(refused.isError).toBe(true);
      expect(refused.content[0].text).toContain("loop_stages_invalid: stage labels must be unique, ignoring case");
      const long = await mcp.call("update_agent", { id: router.id, loopStages: ["x".repeat(41)] });
      expect(long.content[0].text).toContain("loop_stages_invalid: each stage label must be 1 to 40 printable");
      const cleared = await mcp.call("update_agent", { id: router.id, loopStages: null });
      expect(cleared.isError).toBeFalsy();
      expect((await db.agent.findUniqueOrThrow({ where: { id: router.id } })).loopStages).toBeNull();
      const versions = await db.loopRulesVersion.findMany({
        where: { routerAgentId: router.id },
        orderBy: { number: "asc" },
      });
      expect(versions.map((v) => [v.createdById, v.loopStages])).toEqual([
        [owner.id, ["Epic", "Design", "QA"]],
        [owner.id, null],
      ]);
    } finally {
      await mcp.close();
      await db.loopRulesVersion.deleteMany({ where: { routerAgentId: router.id } });
    }
  });

  it("loop rules saved through update_agent refresh the router's level memory", async () => {
    const router = await agent(owner.id, {
      router: true,
      description: "routes",
      memoryEnabled: true,
      documentTools: { access: "read" },
    });
    const judge = await agent(owner.id);
    const doc = await db.document.create({ data: { ownerId: owner.id, title: "Gate doc" } });
    try {
      await db.gateRecommendation.create({
        data: {
          documentId: doc.id,
          versionNumber: 1,
          agentId: judge.id,
          runId: `run-${randomUUID()}`,
          routerAgentId: router.id,
          gateKind: "design",
          verdict: "accept",
        },
      });
      const mcp = await connect(owner);
      const ok = await mcp.call("update_agent", {
        id: router.id,
        levelRules: [{ level: 1, minCalls: 1, minAgreement: 0.5, maxSeriousMisses: 0, windowDays: 30 }],
        gateKinds: { design: {} },
      });
      await mcp.close();
      expect(ok.isError).toBeFalsy();
      const entry = await db.agentMemory.findFirst({
        where: { agentId: router.id, key: `wardby/level/${judge.name}/design` },
      });
      expect(entry).not.toBeNull();
    } finally {
      await db.agentMemory.deleteMany({ where: { agentId: router.id } });
      await db.loopRulesVersion.deleteMany({ where: { routerAgentId: router.id } });
      await db.document.deleteMany({ where: { id: doc.id } });
    }
  });

  it("router: true is refused on a coding agent and on a native agent without documentTools", async () => {
    const coding = await codingAgent(owner.id);
    const native = await agent(owner.id, { description: "d" });
    const mcp = await connect(owner);
    const a = await mcp.call("update_agent", { id: coding.id, router: true, description: "d" });
    const b = await mcp.call("update_agent", { id: native.id, router: true });
    await mcp.close();
    expect(a.isError).toBe(true);
    expect(a.content[0].text).toMatch(/^review_router_invalid: only native agents/);
    expect(b.isError).toBe(true);
    expect(b.content[0].text).toMatch(/^review_router_invalid: a router needs documentTools/);
  });

  it("an existing router cannot lose its description or documentTools", async () => {
    const router = await agent(owner.id, {
      router: true,
      description: "routes",
      documentTools: { access: "read", reviewers: [owner.id], finalApproverId: null, maxNewPerRun: 5, plans: [] },
    });
    const mcp = await connect(owner);
    const a = await mcp.call("update_agent", { id: router.id, description: null });
    const b = await mcp.call("update_agent", { id: router.id, documentTools: null });
    await mcp.close();
    expect(a.isError).toBe(true);
    expect(a.content[0].text).toMatch(/^review_router_invalid: a router needs a description/);
    expect(b.isError).toBe(true);
    expect(b.content[0].text).toMatch(/^review_router_invalid: a router needs documentTools/);
  });
});
