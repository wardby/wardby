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
    const created = await mcp.call("create_agent", {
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
      readOnly: false,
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

  it("router settings are owner-only: a write grantee gets 403 for each, the owner succeeds", async () => {
    const target = await agent(owner.id, { description: "d" });
    const router = await agent(owner.id, { router: true, description: "routes" });
    await grant(target.id, stranger.id, "write");
    const guest = await connect(stranger);
    for (const change of [{ router: false }, { reviewRouter: router.id }, { maxStartsPerDecision: 5 }]) {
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

  const STAGES = [
    { label: "Directions", shape: "options" },
    { label: "Critique", shape: "single" },
    { label: "Wait for tickets", shape: "children", optional: true },
  ];

  it("a router's stage list is stored, shown by get_agent and list_agents, and null clears it", async () => {
    const router = await agent(owner.id, { router: true, description: "routes", documentTools: { access: "read" } });
    const mcp = await connect(owner);
    const set = await mcp.call("update_agent", { id: router.id, stages: STAGES });
    expect(set.isError).toBeFalsy();
    const want = [
      { label: "Directions", shape: "options", optional: false },
      { label: "Critique", shape: "single", optional: false },
      { label: "Wait for tickets", shape: "children", optional: true },
    ];
    expect(JSON.parse(set.content[0].text).stages).toEqual(want);
    expect(JSON.parse((await mcp.call("get_agent", { id: router.id })).content[0].text).stages).toEqual(want);
    const listed = JSON.parse((await mcp.call("list_agents", {})).content[0].text) as { id: string; stages: unknown }[];
    expect(listed.find((a) => a.id === router.id)?.stages).toEqual(want);
    const cleared = await mcp.call("update_agent", { id: router.id, stages: null });
    await mcp.close();
    expect(JSON.parse(cleared.content[0].text).stages).toBeNull();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.stages).toBeNull();
  });

  it("create_agent takes a router's stage list", async () => {
    const mcp = await connect(owner);
    const made = await mcp.call("create_agent", {
      name: `staged-${randomUUID()}`,
      systemPrompt: "route",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      router: true,
      description: "routes",
      documentTools: { access: "read" },
      stages: STAGES.slice(0, 2),
    });
    await mcp.close();
    expect(made.isError).toBeFalsy();
    const id = JSON.parse(made.content[0].text).id as string;
    agentIds.push(id);
    expect((await db.agent.findUnique({ where: { id } }))?.stages).toEqual([
      { label: "Directions", shape: "options", optional: false },
      { label: "Critique", shape: "single", optional: false },
    ]);
  });

  it("a bad stage list, or one on an agent that is no router, is refused with agent_stages_invalid", async () => {
    const router = await agent(owner.id, { router: true, description: "routes", documentTools: { access: "read" } });
    const writer = await agent(owner.id, { description: "d" });
    const mcp = await connect(owner);
    for (const stages of [
      [],
      [{ label: "A", shape: "pair" }],
      [
        { label: "Plan", shape: "bundle" },
        { label: "PLAN", shape: "single" },
      ],
      [{ label: "x".repeat(61), shape: "single" }],
      [{ label: "No shape" }],
      [{ label: "A", shape: "single", match: "a-*" }],
      [
        { label: "A", shape: "single", match: "*-a" },
        { label: "B", shape: "single", match: "x-a" },
      ],
    ]) {
      const result = await mcp.call("update_agent", { id: router.id, stages });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toMatch(/^agent_stages_invalid: /);
    }
    const notRouter = await mcp.call("update_agent", { id: writer.id, stages: STAGES });
    expect(notRouter.isError).toBe(true);
    expect(notRouter.content[0].text).toMatch(/^agent_stages_invalid: .*router/);
    const created = await mcp.call("create_agent", {
      name: `staged-${randomUUID()}`,
      systemPrompt: "write",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      stages: STAGES,
    });
    await mcp.close();
    expect(created.isError).toBe(true);
    expect(created.content[0].text).toMatch(/^agent_stages_invalid: /);
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.stages).toBeNull();
  });

  it("a router's finish is implicit by default, explicit when set; explicit on no router is agent_router_finish_invalid", async () => {
    const router = await agent(owner.id, { router: true, description: "routes", documentTools: { access: "read" } });
    const writer = await agent(owner.id, { description: "d" });
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.routerFinish).toBe("implicit");
    const mcp = await connect(owner);
    const set = await mcp.call("update_agent", { id: router.id, routerFinish: "explicit" });
    expect(set.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.routerFinish).toBe("explicit");
    const notRouter = await mcp.call("update_agent", { id: writer.id, routerFinish: "explicit" });
    expect(notRouter.isError).toBe(true);
    expect(notRouter.content[0].text).toMatch(/^agent_router_finish_invalid: /);
    const off = await mcp.call("update_agent", { id: router.id, router: false });
    await mcp.close();
    expect(off.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.routerFinish).toBe("implicit");
  });

  it("a router makes a project per request by default, none when set; none on no router is agent_router_project_invalid", async () => {
    const router = await agent(owner.id, { router: true, description: "routes", documentTools: { access: "read" } });
    const writer = await agent(owner.id, { description: "d" });
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.routerProject).toBe("per_request");
    const mcp = await connect(owner);
    const set = await mcp.call("update_agent", { id: router.id, routerProject: "none" });
    expect(set.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.routerProject).toBe("none");
    const notRouter = await mcp.call("update_agent", { id: writer.id, routerProject: "none" });
    expect(notRouter.isError).toBe(true);
    expect(notRouter.content[0].text).toMatch(/^agent_router_project_invalid: /);
    const off = await mcp.call("update_agent", { id: router.id, router: false });
    await mcp.close();
    expect(off.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.routerProject).toBe("per_request");
  });

  it("turning router off keeps the stage list and turning it on again restores it (#799); the list is owner-only", async () => {
    const router = await agent(owner.id, {
      router: true,
      description: "routes",
      documentTools: { access: "read" },
      stages: [{ label: "A", shape: "single", optional: false }],
    });
    await grant(router.id, stranger.id, "write");
    const guest = await connect(stranger);
    const refused = await guest.call("update_agent", { id: router.id, stages: null });
    await guest.close();
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/only its owner can change/);
    const mcp = await connect(owner);
    const off = await mcp.call("update_agent", { id: router.id, router: false });
    expect(off.isError).toBeFalsy();
    const kept = [{ label: "A", shape: "single", optional: false }];
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.stages).toEqual(kept);
    // While router is off a new list is refused, and null still clears.
    const refusedOff = await mcp.call("update_agent", { id: router.id, stages: STAGES });
    expect(refusedOff.content[0].text).toMatch(/^agent_stages_invalid: .*router/);
    const on = await mcp.call("update_agent", { id: router.id, router: true });
    expect(on.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.stages).toEqual(kept);
    await mcp.call("update_agent", { id: router.id, router: false });
    const cleared = await mcp.call("update_agent", { id: router.id, stages: null });
    await mcp.close();
    expect(cleared.isError).toBeFalsy();
    expect((await db.agent.findUnique({ where: { id: router.id } }))?.stages).toBeNull();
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
