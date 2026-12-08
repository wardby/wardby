import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import type { RepoAccessDecision, RepoAccessGate } from "../../core/repo-access.js";
import type { HostPermission } from "../../providers/review-host/types.js";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { buildMcpServer } from "../server.js";
import {
  DEPENDENCY_CACHE_IMAGE_WARNING,
  SESSION_RESUME_IMAGE_WARNING,
  SESSION_RESUME_NO_STORE_WARNING,
  SUBSTRATE_IMAGE_WARNING,
  registerAgentTools,
} from "./agents.js";
import type { McpRequestContext } from "../context.js";
import { fakeResourceGrants, type FakeGrantSeed } from "../../core/grants.test-support.js";
import { CatalogStore, installModelCatalog, uninstallModelCatalogForTests } from "../../providers/llm/catalog-store.js";
import { SHIPPED_CATALOG } from "../../providers/llm/catalog-shipped.js";
import { RoutingLlmProvider, type CatalogLlmAdapter } from "../../providers/llm/routing.js";

/** The control-plane log, captured: the debug-trace audit line is asserted on. */
const logged = vi.hoisted(() => [] as { level: string; payload: Record<string, unknown>; message: string }[]);
vi.mock("../../core/logger.js", () => {
  const make = (): Record<string, unknown> => {
    const at =
      (level: string) =>
      (payload: Record<string, unknown>, message?: string): void => {
        logged.push({ level, payload, message: message ?? "" });
      };
    return {
      child: () => make(),
      trace: at("trace"),
      debug: at("debug"),
      info: at("info"),
      warn: at("warn"),
      error: at("error"),
      fatal: at("fatal"),
    };
  };
  return { logger: make() };
});

const CANONICAL_URI = "https://host/mcp";
/** A gate whose linked identity (for every principal) has `level` on every repository. */
function gateAt(level: HostPermission | "unlinked") {
  const rank = ["none", "read", "triage", "write", "maintain", "admin"];
  const authorizePrincipal = vi.fn(async (input: { required: HostPermission }): Promise<RepoAccessDecision> => {
    if (level === "unlinked") return { ok: false, reason: "identity_not_linked" };
    return rank.indexOf(level) >= rank.indexOf(input.required)
      ? { ok: true, level }
      : { ok: false, reason: "insufficient_permission", level };
  });
  const gate: RepoAccessGate = { authorizePrincipal, authorizeUse: vi.fn(), authorizeHostUser: vi.fn() };
  return { gate, authorizePrincipal };
}
const fakeProviders = { repoAccess: gateAt("admin").gate } as unknown as import("../context.js").McpProviders;

interface FakeAgentRow {
  id: string;
  deletedAt?: Date | null;
  name: string;
  systemPrompt: string;
  model: string;
  budgetUsd: number;
  maxTurns: number;
  schedule: string | null;
  timezone: string;
  scheduleEnabled: boolean;
  lastScheduledAt?: Date | null;
  ownerId: string | null;
  tools: unknown[];
  kind: "native" | "coding";
  codingProfile: FakeCodingProfile | null;
  budgetGroupId: string | null;
  effort?: string | null;
  nativeExecutionMode?: string;
  /** Defaults to 0 on create, as the column does. */
  allowedOverrunPercent?: number;
}

interface FakeLink {
  agentId: string;
  repository: string;
  authorizedVia: string | null;
  authorizedById?: string | null;
  access?: string;
  triggers?: string[];
}

interface FakeCodingProfile {
  provider: "codex" | "claude-code";
  repository: string;
  baseRef: string;
  defaultTask: string | null;
  timeoutSec: number;
  protectedPaths: string[];
  toolchain?: "node" | "node-python";
  toolchainVersion?: string | null;
  workerImageRef?: string | null;
  repoSkills?: boolean;
  claudeBareMode?: boolean;
}

type FakeAgentSeed = Omit<FakeAgentRow, "kind" | "codingProfile" | "scheduleEnabled" | "budgetGroupId"> &
  Partial<Pick<FakeAgentRow, "kind" | "codingProfile" | "scheduleEnabled" | "budgetGroupId">>;

function fakeDb(
  seed: FakeAgentSeed[] = [],
  budgetGroups: { id: string; ownerId: string | null }[] = [],
  principals: string[] = [],
  links: FakeLink[] = [],
  grants: FakeGrantSeed[] = [],
  runs: { id: string; agentId: string; status: string }[] = [],
) {
  const principalIds = new Set(principals);
  // The live-agent filter (core/live-agent.ts): a where carrying deletedAt: null skips soft-deleted rows.
  const live = <R>(row: R | undefined, where: { deletedAt?: null }): R | null =>
    row && !("deletedAt" in where && (row as { deletedAt?: Date | null }).deletedAt != null) ? row : null;
  const none = async () => ({ count: 0 });
  const rows = new Map(
    seed.map((r) => [
      r.id,
      {
        kind: "native" as const,
        codingProfile: null,
        scheduleEnabled: true,
        budgetGroupId: null,
        ...r,
      },
    ]),
  );
  const groupsById = new Map(budgetGroups.map((g) => [g.id, g]));
  let counter = rows.size;
  const transactionDb = {
    // The prompt history (core/agent-prompt-versions.ts): nothing recorded in these fakes.
    agentPromptVersion: { findFirst: async () => null, create: async () => ({}) },
    // The database clock a schedule start records (core/schedule-start.ts).
    $queryRaw: async () => [{ now: new Date() }],
    // make_owner's SET LOCAL enable_seqscan = off (core/serializable-retry.ts preferIndexScans).
    $executeRawUnsafe: async () => 0,
    // The coding-run service catalog: the built-in names only.
    codingService: {
      findMany: async ({ where }: { where: { name: { in: string[] } } }) =>
        ["postgres", "redis", "mysql"].filter((name) => where.name.in.includes(name)).map((name) => ({ name })),
    },
    solutionGroupMember: { deleteMany: async () => ({ count: 0 }) },
    // delete_agent (core/agent-delete.ts): runs decide hard vs soft; the other links are absent here.
    run: {
      findFirst: async ({ where }: { where: { agentId: string; status: { in: string[] } } }) =>
        runs.find((r) => r.agentId === where.agentId && where.status.in.includes(r.status)) ?? null,
      count: async ({ where }: { where: { agentId: string } }) =>
        runs.filter((r) => r.agentId === where.agentId).length,
    },
    agentIssueProject: { deleteMany: none },
    deferredReview: { deleteMany: none },
    runHook: { deleteMany: none },
    notificationChannel: { deleteMany: none },
    document: { updateMany: none },
    planSet: { updateMany: none },
    resourceGrant: fakeResourceGrants(grants),
    // make_owner's binding cleanup; these fixtures hold no such rows.
    agentSecret: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    agentDatastore: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    agentSubAgent: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    webhook: { findMany: async () => [], deleteMany: none },
    // get_agent's mcpServers and make_owner's cleanup; these fixtures attach none.
    agentMcpServer: { findMany: async () => [], deleteMany: async () => ({ count: 0 }) },
    agentSkill: { findMany: async () => [], deleteMany: none },
    agent: {
      create: async ({
        data,
      }: {
        data: Partial<FakeAgentRow> & { name: string; codingProfile?: { create: FakeCodingProfile } };
      }) => {
        const { codingProfile, ...agentData } = data;
        const row: FakeAgentRow = {
          id: `agent_${++counter}`,
          systemPrompt: "",
          model: "",
          budgetUsd: 0,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          scheduleEnabled: true,
          ownerId: null,
          tools: [],
          kind: "native",
          codingProfile: codingProfile?.create ?? null,
          budgetGroupId: null,
          allowedOverrunPercent: 0,
          ...agentData,
        };
        rows.set(row.id, row);
        return row;
      },
      findUnique: async ({ where }: { where: { id: string; deletedAt?: null } }) => live(rows.get(where.id), where),
      // Mirrors readableAgentsWhere: own rows, or ids granted to the caller.
      findMany: async ({
        where,
      }: { where?: { deletedAt?: null; OR?: ({ ownerId: string } | { id: { in: string[] } })[] } } = {}) => {
        const all = [...rows.values()].filter((r) => live(r, where ?? {}));
        if (!where?.OR) return all;
        return all.filter((r) =>
          where.OR!.some((cond) => ("ownerId" in cond ? r.ownerId === cond.ownerId : cond.id.in.includes(r.id))),
        );
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Partial<FakeAgentRow> & {
          codingProfile?: { create?: FakeCodingProfile; update?: FakeCodingProfile; delete?: boolean };
        };
      }) => {
        const row = rows.get(where.id);
        if (!row) throw new Error("not found");
        const { codingProfile, ...agentData } = data;
        const updated = {
          ...row,
          ...agentData,
          codingProfile: codingProfile?.delete
            ? null
            : (codingProfile?.create ??
              (codingProfile?.update ? { ...row.codingProfile!, ...codingProfile.update } : row.codingProfile)),
        };
        rows.set(where.id, updated);
        return updated;
      },
      delete: async ({ where }: { where: { id: string } }) => {
        const row = rows.get(where.id);
        rows.delete(where.id);
        return row;
      },
    },
    agentTool: {
      deleteMany: none,
      count: async ({ where }: { where: { agentId: string } }) => rows.get(where.agentId)?.tools.length ?? 0,
      findMany: async ({ where }: { where: { agentId: string } }) =>
        (rows.get(where.agentId)?.tools ?? []) as { capabilitiesGrantedById?: string | null; tool: { id: string } }[],
    },
    budgetGroup: {
      findUnique: async ({ where }: { where: { id: string } }) => groupsById.get(where.id) ?? null,
    },
    principal: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        principalIds.has(where.id) ? { id: where.id, subject: where.id, createdAt: new Date() } : null,
    },
    agentRepository: {
      deleteMany: none,
      count: async ({ where }: { where: { agentId: string; access: string; triggers: { isEmpty: boolean } } }) =>
        links.filter(
          (l) =>
            l.agentId === where.agentId &&
            l.access === where.access &&
            ((l.triggers ?? []).length === 0) === where.triggers.isEmpty,
        ).length,
      findMany: async ({ where }: { where: { agentId: string; authorizedVia?: { in: string[] } } }) =>
        links.filter(
          (l) =>
            l.agentId === where.agentId &&
            (!where.authorizedVia || where.authorizedVia.in.includes(l.authorizedVia ?? "")),
        ),
      updateMany: async ({
        where,
        data,
      }: {
        where: { agentId: string; authorizedVia: { in: string[] } };
        data: Partial<FakeLink>;
      }) => {
        const hit = links.filter(
          (l) => l.agentId === where.agentId && where.authorizedVia.in.includes(l.authorizedVia ?? ""),
        );
        for (const l of hit) Object.assign(l, data);
        return { count: hit.length };
      },
    },
    codingAgentProfile: {
      updateMany: async ({
        where,
        data,
      }: {
        where: { agentId: string; repositoryAuthorizedVia: { in: string[] } };
        data: Record<string, unknown>;
      }) => {
        const row = rows.get(where.agentId);
        const profile = row?.codingProfile as Record<string, unknown> | null | undefined;
        if (!row || !profile || !where.repositoryAuthorizedVia.in.includes(String(profile.repositoryAuthorizedVia))) {
          return { count: 0 };
        }
        rows.set(where.agentId, { ...row, codingProfile: { ...profile, ...data } as never });
        return { count: 1 };
      },
    },
  };
  const db = {
    ...transactionDb,
    $transaction: async <T>(callback: (tx: typeof transactionDb) => Promise<T>) => callback(transactionDb),
  };
  return db as unknown as import("#prisma").PrismaClient;
}

// Callers default to NO roles (a member), as production does: a privileged
// field accidentally gated by scope alone then fails these tests. Tests of a
// privileged operation's scope gate pass ["admin"] explicitly.
function fakeCtx(
  db: ReturnType<typeof fakeDb>,
  principalId: string,
  scopes: string[],
  roles: string[] = [],
  providers = fakeProviders,
): McpRequestContext {
  return {
    principal: { id: principalId, subject: principalId, createdAt: new Date() },
    scopes: new Set(scopes),
    roles,
    canonicalUri: CANONICAL_URI,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
}

async function connectClient(mcp: ReturnType<typeof buildMcpServer>) {
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

describe("agent CRUD tools", () => {
  it("create_agent persists with owner = caller", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: { name: "greeter", systemPrompt: "be nice", model: "gpt-4o", budgetUsd: 5 },
    });
    expect(result.isError).toBeFalsy();
    const created = JSON.parse((result.content as { text: string }[])[0].text);
    expect(created.name).toBe("greeter");
    expect(created.ownerId).toBe("p1");
    expect(created.kind).toBe("native");
    expect(created.codingProfile).toBeNull();

    await client.close();
  });

  it("create_agent defaults memoryEnabled to false, and update_agent can turn it on", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const created = await client.callTool({
      name: "create_agent",
      arguments: { name: "rememberer", systemPrompt: "be nice", model: "gpt-4o", budgetUsd: 5 },
    });
    const agent = JSON.parse((created.content as { text: string }[])[0].text);
    expect(agent.memoryEnabled).toBe(false);

    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: agent.id, memoryEnabled: true },
    });
    expect(JSON.parse((updated.content as { text: string }[])[0].text).memoryEnabled).toBe(true);

    await client.close();
  });

  describe("runSteps", () => {
    const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
    const AGENT = { name: "stepper", systemPrompt: "x", model: "gpt-4o", budgetUsd: 5 };
    async function owner() {
      const db = fakeDb();
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
      registerAgentTools(mcp);
      return connectClient(mcp);
    }

    it("create_agent accepts runSteps and get_agent and list_agents return it", async () => {
      const client = await owner();
      const created = await client.callTool({ name: "create_agent", arguments: { ...AGENT, runSteps: "off" } });
      expect(created.isError).toBeFalsy();
      const agent = JSON.parse(text(created));
      expect(agent.runSteps).toBe("off");
      expect(JSON.parse(text(await client.callTool({ name: "get_agent", arguments: { id: agent.id } }))).runSteps).toBe(
        "off",
      );
      for (const args of [{}, { summary: true }]) {
        const rows = JSON.parse(text(await client.callTool({ name: "list_agents", arguments: args })));
        expect(rows.find((row: { id: string }) => row.id === agent.id)?.runSteps).toBe("off");
      }
      await client.close();
    });

    it("update_agent stores runSteps, warns above the instance's ceiling, and null clears it", async () => {
      vi.stubEnv("WARDBY_RUN_STEPS", "summary");
      try {
        const client = await owner();
        const agent = JSON.parse(text(await client.callTool({ name: "create_agent", arguments: AGENT })));
        const out = JSON.parse(
          text(await client.callTool({ name: "update_agent", arguments: { id: agent.id, runSteps: "detail" } })),
        );
        expect(out.runSteps).toBe("detail");
        expect(out.warnings).toContain(
          "runSteps is detail but this instance allows up to summary (WARDBY_RUN_STEPS), so its runs record summary. See the run-steps help article.",
        );
        const got = JSON.parse(text(await client.callTool({ name: "get_agent", arguments: { id: agent.id } })));
        expect(got.runSteps).toBe("detail");
        expect(got.warnings).toEqual(expect.arrayContaining([expect.stringMatching(/allows up to summary/)]));
        const cleared = JSON.parse(
          text(await client.callTool({ name: "update_agent", arguments: { id: agent.id, runSteps: null } })),
        );
        expect(cleared.runSteps).toBeNull();
        expect(cleared.warnings ?? []).toEqual([]);
        vi.stubEnv("WARDBY_RUN_STEPS", "detail");
        const allowed = JSON.parse(
          text(await client.callTool({ name: "update_agent", arguments: { id: agent.id, runSteps: "detail" } })),
        );
        expect(allowed.warnings ?? []).toEqual([]);
        await client.close();
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("rejects an unknown runSteps value, naming the allowed values", async () => {
      const client = await owner();
      const agent = JSON.parse(text(await client.callTool({ name: "create_agent", arguments: AGENT })));
      const bad = await client.callTool({ name: "update_agent", arguments: { id: agent.id, runSteps: "full" } });
      expect(bad.isError).toBe(true);
      expect(text(bad)).toMatch(/off.*summary.*detail/s);
      const badCreate = await client.callTool({ name: "create_agent", arguments: { ...AGENT, runSteps: "full" } });
      expect(badCreate.isError).toBe(true);
      await client.close();
    });
  });

  it("create_agent atomically creates a normalized coding profile", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: {
          repository: "OpenAI/Example.git",
          baseRef: "refs/heads/main",
        },
      },
    });

    expect(result.isError).toBeFalsy();
    const created = JSON.parse((result.content as { text: string }[])[0].text);
    expect(created.kind).toBe("coding");
    expect(created.codingProfile).toMatchObject({
      provider: "codex",
      repository: "openai/example",
      baseRef: "main",
      timeoutSec: 1800,
    });
    await client.close();
  });

  it.each([
    { diskMb: undefined, maxDiskMb: undefined, cap: 2048 },
    { diskMb: "4096", maxDiskMb: undefined, cap: 4096 },
    { diskMb: "4096", maxDiskMb: "8192", cap: 8192 },
  ])("create_agent and update_agent enforce the effective disk cap ($cap MiB)", async ({ diskMb, maxDiskMb, cap }) => {
    vi.stubEnv("CODING_DISK_MB", diskMb);
    vi.stubEnv("CODING_MAX_DISK_MB", maxDiskMb);
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const argumentsAt = (workspaceDiskMb: number) => ({
      name: "coder",
      systemPrompt: "Make the requested change.",
      model: "gpt-5.6-luna",
      budgetUsd: 0.25,
      kind: "coding",
      codingProfile: { repository: "openai/example", workspaceDiskMb },
    });
    try {
      const refused = await client.callTool({ name: "create_agent", arguments: argumentsAt(cap + 1) });
      expect(refused.isError).toBe(true);
      for (const text of [String(cap + 1) + " MiB", String(cap) + " MiB", "CODING_MAX_DISK_MB"]) {
        expect((refused.content as { text: string }[])[0].text).toContain(text);
      }
      expect(await db.agent.findMany({})).toHaveLength(0);
      const created = await client.callTool({ name: "create_agent", arguments: argumentsAt(cap) });
      expect(created.isError).toBeFalsy();
      const agent = JSON.parse((created.content as { text: string }[])[0].text);
      expect(agent.codingProfile.workspaceDiskMb).toBe(cap);
      const updated = await client.callTool({
        name: "update_agent",
        arguments: { id: agent.id, codingProfile: { workspaceDiskMb: cap } },
      });
      expect(updated.isError).toBeFalsy();
      expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile.workspaceDiskMb).toBe(cap);
      const rejectedUpdate = await client.callTool({
        name: "update_agent",
        arguments: { id: agent.id, codingProfile: { workspaceDiskMb: cap + 1 } },
      });
      expect(rejectedUpdate.isError).toBe(true);
      for (const text of [String(cap + 1) + " MiB", String(cap) + " MiB", "CODING_MAX_DISK_MB"]) {
        expect((rejectedUpdate.content as { text: string }[])[0].text).toContain(text);
      }
      const fetched = await client.callTool({ name: "get_agent", arguments: { id: agent.id } });
      expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.workspaceDiskMb).toBe(cap);
    } finally {
      await client.close();
      vi.unstubAllEnvs();
    }
  });

  describe("pod memory and CPUs (#326)", () => {
    const coder = (codingProfile: Record<string, unknown>) => ({
      name: "coder",
      systemPrompt: "Make the requested change.",
      model: "gpt-5.6-luna",
      budgetUsd: 0.25,
      kind: "coding",
      codingProfile: { repository: "openai/example", ...codingProfile },
    });
    const textOf = (r: { content: unknown }) => (r.content as { text: string }[])[0].text;
    const setup = async () => {
      const db = fakeDb();
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
      registerAgentTools(mcp);
      return { db, client: await connectClient(mcp) };
    };
    afterEach(() => vi.unstubAllEnvs());

    it("refuses any size above the deployment's own until the operator raises the ceilings", async () => {
      vi.stubEnv("CODING_MEMORY_MB", "2048");
      vi.stubEnv("CODING_CPUS", "1");
      const { db, client } = await setup();
      try {
        const memory = await client.callTool({ name: "create_agent", arguments: coder({ memoryMb: 4096 }) });
        expect(memory.isError).toBe(true);
        for (const text of ["4096 MiB", "2048 MiB", "CODING_MAX_MEMORY_MB"]) expect(textOf(memory)).toContain(text);
        const cpus = await client.callTool({ name: "create_agent", arguments: coder({ cpus: 2 }) });
        expect(cpus.isError).toBe(true);
        for (const text of ["cpus (2)", "(1)", "CODING_MAX_CPUS"]) expect(textOf(cpus)).toContain(text);
        expect(await db.agent.findMany({})).toHaveLength(0);
        // At the cap, and smaller, are fine.
        const atCap = await client.callTool({ name: "create_agent", arguments: coder({ memoryMb: 2048, cpus: 0.5 }) });
        expect(atCap.isError).toBeFalsy();
        expect(JSON.parse(textOf(atCap)).codingProfile).toMatchObject({ memoryMb: 2048, cpus: 0.5 });
      } finally {
        await client.close();
      }
    });

    it("sets, keeps and clears the sizes within raised ceilings", async () => {
      vi.stubEnv("CODING_MAX_MEMORY_MB", "8192");
      vi.stubEnv("CODING_MAX_CPUS", "4");
      const { client } = await setup();
      try {
        const created = await client.callTool({ name: "create_agent", arguments: coder({ memoryMb: 6144, cpus: 2 }) });
        expect(created.isError).toBeFalsy();
        const id = JSON.parse(textOf(created)).id as string;
        const renamed = await client.callTool({ name: "update_agent", arguments: { id, name: "renamed" } });
        expect(JSON.parse(textOf(renamed)).codingProfile).toMatchObject({ memoryMb: 6144, cpus: 2 });
        const over = await client.callTool({
          name: "update_agent",
          arguments: { id, codingProfile: { memoryMb: 8193 } },
        });
        expect(over.isError).toBe(true);
        expect(textOf(over)).toContain("CODING_MAX_MEMORY_MB");
        const overCpus = await client.callTool({
          name: "update_agent",
          arguments: { id, codingProfile: { cpus: 4.5 } },
        });
        expect(overCpus.isError).toBe(true);
        expect(textOf(overCpus)).toContain("CODING_MAX_CPUS");
        const cleared = await client.callTool({
          name: "update_agent",
          arguments: { id, codingProfile: { memoryMb: null, cpus: null } },
        });
        expect(JSON.parse(textOf(cleared)).codingProfile).toMatchObject({ memoryMb: null, cpus: null });
      } finally {
        await client.close();
      }
    });

    it("can still edit an agent whose saved size the operator's lowered ceiling no longer allows", async () => {
      vi.stubEnv("CODING_MAX_MEMORY_MB", "8192");
      const { client } = await setup();
      try {
        const created = await client.callTool({ name: "create_agent", arguments: coder({ memoryMb: 6144 }) });
        const id = JSON.parse(textOf(created)).id as string;
        vi.stubEnv("CODING_MAX_MEMORY_MB", "2048");
        const renamed = await client.callTool({ name: "update_agent", arguments: { id, name: "renamed" } });
        expect(renamed.isError).toBeFalsy();
        const otherSetting = await client.callTool({
          name: "update_agent",
          arguments: { id, codingProfile: { baseRef: "develop" } },
        });
        expect(otherSetting.isError).toBeFalsy();
        expect(JSON.parse(textOf(otherSetting)).codingProfile.memoryMb).toBe(6144);
      } finally {
        await client.close();
      }
    });

    it.each([
      { field: "memoryMb", value: 256 },
      { field: "memoryMb", value: 1024.5 },
      { field: "cpus", value: 0.25 },
      { field: "cpus", value: 1.005 },
      { field: "cpus", value: 33 },
    ])("refuses $field = $value as out of range", async ({ field, value }) => {
      vi.stubEnv("CODING_MAX_MEMORY_MB", "65536");
      vi.stubEnv("CODING_MAX_CPUS", "32");
      const { client } = await setup();
      try {
        const refused = await client.callTool({ name: "create_agent", arguments: coder({ [field]: value }) });
        expect(refused.isError).toBe(true);
      } finally {
        await client.close();
      }
    });
  });

  it("stores gitHistory as depth/full columns, clears it with null, and keeps it across unrelated updates (#536)", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const profileOf = (r: { content: unknown }) =>
      JSON.parse((r.content as { text: string }[])[0].text).codingProfile as Record<string, unknown>;
    try {
      const created = await client.callTool({
        name: "create_agent",
        arguments: {
          name: "coder",
          systemPrompt: "Make the requested change.",
          model: "gpt-5.6-luna",
          budgetUsd: 0.25,
          kind: "coding",
          codingProfile: { repository: "openai/example", gitHistory: { depth: 50 } },
        },
      });
      expect(created.isError).toBeFalsy();
      const id = JSON.parse((created.content as { text: string }[])[0].text).id as string;
      expect(profileOf(created)).toMatchObject({ gitHistoryDepth: 50, gitHistoryFull: false });
      expect(profileOf(created)).not.toHaveProperty("gitHistory");

      const unrelated = await client.callTool({ name: "update_agent", arguments: { id, name: "renamed" } });
      expect(profileOf(unrelated)).toMatchObject({ gitHistoryDepth: 50, gitHistoryFull: false });
      const unrelatedProfile = await client.callTool({
        name: "update_agent",
        arguments: { id, codingProfile: { baseRef: "develop" } },
      });
      expect(profileOf(unrelatedProfile)).toMatchObject({ gitHistoryDepth: 50, gitHistoryFull: false });

      const full = await client.callTool({
        name: "update_agent",
        arguments: { id, codingProfile: { gitHistory: { depth: "full" } } },
      });
      expect(profileOf(full)).toMatchObject({ gitHistoryDepth: null, gitHistoryFull: true });

      const cleared = await client.callTool({
        name: "update_agent",
        arguments: { id, codingProfile: { gitHistory: null } },
      });
      expect(profileOf(cleared)).toMatchObject({ gitHistoryDepth: null, gitHistoryFull: false });

      const bad = await client.callTool({
        name: "update_agent",
        arguments: { id, codingProfile: { gitHistory: { depth: 0 } } },
      });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  });

  it.each([
    { label: "rename", patch: { name: "renamed" }, expectedSize: 4096, refused: false },
    {
      label: "lower to the cap",
      patch: { codingProfile: { workspaceDiskMb: 2048 } },
      expectedSize: 2048,
      refused: false,
    },
    {
      label: "restore the default",
      patch: { codingProfile: { workspaceDiskMb: null } },
      expectedSize: null,
      refused: false,
    },
    {
      label: "set an over-cap number",
      patch: { codingProfile: { workspaceDiskMb: 3072 } },
      expectedSize: 4096,
      refused: true,
    },
  ])("update_agent can edit an already-over-cap agent: $label", async ({ patch, expectedSize, refused }) => {
    vi.stubEnv("CODING_DISK_MB", "2048");
    vi.stubEnv("CODING_MAX_DISK_MB", "4096");
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    try {
      const created = await client.callTool({
        name: "create_agent",
        arguments: {
          name: "coder",
          systemPrompt: "Make the requested change.",
          model: "gpt-5.6-luna",
          budgetUsd: 0.25,
          kind: "coding",
          codingProfile: { repository: "openai/example", workspaceDiskMb: 4096 },
        },
      });
      expect(created.isError).toBeFalsy();
      const agent = JSON.parse((created.content as { text: string }[])[0].text);
      vi.stubEnv("CODING_MAX_DISK_MB", "2048");
      const updated = await client.callTool({ name: "update_agent", arguments: { id: agent.id, ...patch } });
      expect(Boolean(updated.isError)).toBe(refused);
      if (refused) expect((updated.content as { text: string }[])[0].text).toContain("CODING_MAX_DISK_MB");
      const fetched = await client.callTool({ name: "get_agent", arguments: { id: agent.id } });
      const saved = JSON.parse((fetched.content as { text: string }[])[0].text);
      expect(saved.codingProfile.workspaceDiskMb).toBe(expectedSize);
      expect(saved.name).toBe(patch.name ?? "coder");
    } finally {
      await client.close();
      vi.unstubAllEnvs();
    }
  });

  it("workspaceDiskMb round-trips through create_agent, get_agent, and update_agent(null)", async () => {
    // A fixed cap above the size it sets: the deployment's own CODING_DISK_MB must not decide this.
    vi.stubEnv("CODING_DISK_MB", "1024");
    vi.stubEnv("CODING_MAX_DISK_MB", "4096");
    try {
      const db = fakeDb();
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);

      const created = await client.callTool({
        name: "create_agent",
        arguments: {
          name: "coder",
          systemPrompt: "Make the requested change.",
          model: "gpt-5.6-luna",
          budgetUsd: 0.25,
          kind: "coding",
          codingProfile: { repository: "openai/example", workspaceDiskMb: 2048 },
        },
      });
      expect(created.isError).toBeFalsy();
      const createdAgent = JSON.parse((created.content as { text: string }[])[0].text);
      expect(createdAgent.codingProfile.workspaceDiskMb).toBe(2048);

      const fetched = await client.callTool({ name: "get_agent", arguments: { id: createdAgent.id } });
      expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.workspaceDiskMb).toBe(2048);

      const updated = await client.callTool({
        name: "update_agent",
        arguments: { id: createdAgent.id, codingProfile: { workspaceDiskMb: null } },
      });
      expect(updated.isError).toBeFalsy();
      expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile.workspaceDiskMb).toBeNull();
      await client.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("codingProfile.maxTurns round-trips through create_agent, get_agent, and update_agent(null)", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "claude-coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", maxTurns: 120 },
      },
    });
    expect(created.isError).toBeFalsy();
    const createdAgent = JSON.parse((created.content as { text: string }[])[0].text);
    expect(createdAgent.codingProfile.maxTurns).toBe(120);

    const fetched = await client.callTool({ name: "get_agent", arguments: { id: createdAgent.id } });
    expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.maxTurns).toBe(120);

    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: createdAgent.id, codingProfile: { maxTurns: null } },
    });
    expect(updated.isError).toBeFalsy();
    expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile.maxTurns).toBeNull();
    await client.close();
  });

  it("codingProfile.maxOutputTokens round-trips on a Claude Code agent through create_agent, get_agent, and update_agent(null)", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "claude-coder",
        systemPrompt: "Make the requested change.",
        model: "claude-sonnet-5",
        budgetUsd: 2,
        kind: "coding",
        codingProfile: { provider: "claude-code", repository: "openai/example", maxOutputTokens: 64_000 },
      },
    });
    expect(created.isError).toBeFalsy();
    const createdAgent = JSON.parse((created.content as { text: string }[])[0].text);
    expect(createdAgent.codingProfile.maxOutputTokens).toBe(64_000);

    const fetched = await client.callTool({ name: "get_agent", arguments: { id: createdAgent.id } });
    expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.maxOutputTokens).toBe(64_000);

    const tooHigh = await client.callTool({
      name: "update_agent",
      arguments: { id: createdAgent.id, codingProfile: { maxOutputTokens: 128_001 } },
    });
    expect(tooHigh.isError).toBe(true);

    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: createdAgent.id, codingProfile: { maxOutputTokens: null } },
    });
    expect(updated.isError).toBeFalsy();
    expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile.maxOutputTokens).toBeNull();
    await client.close();
  });

  it("refuses codingProfile.maxOutputTokens on a Codex agent, at create and at update", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const refused = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "codex-coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        kind: "coding",
        codingProfile: { repository: "openai/example", maxOutputTokens: 64_000 },
      },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toMatch(/maxOutputTokens.*Claude Code/);

    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "codex-coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        kind: "coding",
        codingProfile: { repository: "openai/example" },
      },
    });
    expect(created.isError).toBeFalsy();
    const createdAgent = JSON.parse((created.content as { text: string }[])[0].text);
    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: createdAgent.id, codingProfile: { maxOutputTokens: 64_000 } },
    });
    expect(updated.isError).toBe(true);
    expect(JSON.stringify(updated)).toMatch(/maxOutputTokens.*Claude Code/);
    await client.close();
  });

  it("codingProfile.repoSkills round-trips through create_agent, get_agent, and update_agent", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example" },
      },
    });
    expect(created.isError).toBeFalsy();
    const createdAgent = JSON.parse((created.content as { text: string }[])[0].text);
    expect(createdAgent.codingProfile.repoSkills).toBe(true);

    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: createdAgent.id, codingProfile: { repoSkills: false } },
    });
    expect(updated.isError).toBeFalsy();
    expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile.repoSkills).toBe(false);

    const fetched = await client.callTool({ name: "get_agent", arguments: { id: createdAgent.id } });
    expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.repoSkills).toBe(false);
    await client.close();
  });

  it("codingProfile.claudeBareMode round-trips through create_agent, get_agent, and update_agent", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example" },
      },
    });
    expect(created.isError).toBeFalsy();
    const createdAgent = JSON.parse((created.content as { text: string }[])[0].text);
    expect(createdAgent.codingProfile.claudeBareMode).toBe(true);

    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: createdAgent.id, codingProfile: { claudeBareMode: false } },
    });
    expect(updated.isError).toBeFalsy();
    expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile.claudeBareMode).toBe(false);

    const fetched = await client.callTool({ name: "get_agent", arguments: { id: createdAgent.id } });
    expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.claudeBareMode).toBe(false);
    await client.close();
  });

  it("maxDelegationsPerRun defaults to 1, round-trips, and stays within 1..20", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const base = { systemPrompt: "Plan, then delegate.", model: "gpt-5.6-luna", budgetUsd: 5 };

    const plain = await client.callTool({ name: "create_agent", arguments: { name: "router", ...base } });
    expect(plain.isError).toBeFalsy();
    const plainAgent = JSON.parse((plain.content as { text: string }[])[0].text);
    expect(plainAgent.maxDelegationsPerRun ?? 1).toBe(1);

    const lead = await client.callTool({
      name: "create_agent",
      arguments: { name: "lead", ...base, maxDelegationsPerRun: 6 },
    });
    expect(lead.isError).toBeFalsy();
    const leadAgent = JSON.parse((lead.content as { text: string }[])[0].text);
    expect(leadAgent.maxDelegationsPerRun).toBe(6);

    const raised = await client.callTool({
      name: "update_agent",
      arguments: { id: plainAgent.id, maxDelegationsPerRun: 3 },
    });
    expect(raised.isError).toBeFalsy();
    expect(JSON.parse((raised.content as { text: string }[])[0].text).maxDelegationsPerRun).toBe(3);

    for (const bad of [0, 21, 2.5]) {
      const refused = await client.callTool({
        name: "update_agent",
        arguments: { id: plainAgent.id, maxDelegationsPerRun: bad },
      });
      expect(refused.isError, String(bad)).toBe(true);
    }
    await client.close();
  });

  it("allowedOverrunPercent defaults to 0, round-trips, and stays within 0..100", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const base = { systemPrompt: "Build it.", model: "gpt-5.6-luna", budgetUsd: 5 };

    const plain = await client.callTool({ name: "create_agent", arguments: { name: "plain", ...base } });
    expect(plain.isError).toBeFalsy();
    const plainAgent = JSON.parse((plain.content as { text: string }[])[0].text);
    expect(plainAgent.allowedOverrunPercent).toBe(0);

    const flexible = await client.callTool({
      name: "create_agent",
      arguments: { name: "flexible", ...base, allowedOverrunPercent: 15 },
    });
    expect(flexible.isError).toBeFalsy();
    const flexibleAgent = JSON.parse((flexible.content as { text: string }[])[0].text);
    expect(flexibleAgent.allowedOverrunPercent).toBe(15);
    const fetched = await client.callTool({ name: "get_agent", arguments: { id: flexibleAgent.id } });
    expect(JSON.parse((fetched.content as { text: string }[])[0].text).allowedOverrunPercent).toBe(15);

    for (const ok of [100, 0]) {
      const set = await client.callTool({
        name: "update_agent",
        arguments: { id: flexibleAgent.id, allowedOverrunPercent: ok },
      });
      expect(set.isError, String(ok)).toBeFalsy();
      expect(JSON.parse((set.content as { text: string }[])[0].text).allowedOverrunPercent).toBe(ok);
    }

    for (const bad of [-1, 101, 2.5, "10"]) {
      const refused = await client.callTool({
        name: "update_agent",
        arguments: { id: flexibleAgent.id, allowedOverrunPercent: bad },
      });
      expect(refused.isError, String(bad)).toBe(true);
    }
    await client.close();
  });

  it("parallelDelegations defaults to false, round-trips through create and update, and must be a boolean", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const base = { systemPrompt: "Plan, then delegate.", model: "gpt-5.6-luna", budgetUsd: 5 };

    const plain = await client.callTool({ name: "create_agent", arguments: { name: "router", ...base } });
    const plainAgent = JSON.parse((plain.content as { text: string }[])[0].text);
    expect(plainAgent.parallelDelegations ?? false).toBe(false);

    const lead = await client.callTool({
      name: "create_agent",
      arguments: { name: "lead", ...base, maxDelegationsPerRun: 4, parallelDelegations: true },
    });
    expect(lead.isError).toBeFalsy();
    expect(JSON.parse((lead.content as { text: string }[])[0].text).parallelDelegations).toBe(true);

    const off = await client.callTool({
      name: "update_agent",
      arguments: { id: JSON.parse((lead.content as { text: string }[])[0].text).id, parallelDelegations: false },
    });
    expect(off.isError).toBeFalsy();
    expect(JSON.parse((off.content as { text: string }[])[0].text).parallelDelegations).toBe(false);

    const bad = await client.callTool({
      name: "update_agent",
      arguments: { id: plainAgent.id, parallelDelegations: "yes" },
    });
    expect(bad.isError).toBe(true);
    await client.close();
  });

  it("collectExclude round-trips through create_agent and update_agent with agents:write", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", collectExclude: ["web/dist"] },
      },
    });
    expect(created.isError).toBeFalsy();
    const createdAgent = JSON.parse((created.content as { text: string }[])[0].text);
    expect(createdAgent.codingProfile.collectExclude).toEqual(["web/dist"]);

    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: createdAgent.id, codingProfile: { collectExclude: [] } },
    });
    expect(updated.isError).toBeFalsy();
    expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile.collectExclude).toEqual([]);
    await client.close();
  });

  it("create_agent accepts a Claude Code profile with a Claude model", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "claude-coder",
        systemPrompt: "Make the requested change.",
        model: "claude-sonnet-5",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { provider: "claude-code", repository: "OpenAI/Example.git" },
      },
    });

    expect(result.isError).toBeFalsy();
    expect(JSON.parse((result.content as { text: string }[])[0].text).codingProfile.provider).toBe("claude-code");
    await client.close();
  });

  it("create_agent rejects a model from a different coding provider", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "mismatched-coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { provider: "claude-code", repository: "openai/example" },
      },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toMatch(/not supported by coding provider/);
    await client.close();
  });

  it.each([
    {
      label: "missing profile",
      arguments: { kind: "coding" },
    },
    {
      label: "scheduled without a default task",
      arguments: { kind: "coding", schedule: "0 * * * *", codingProfile: { repository: "openai/example" } },
    },
    {
      label: "profile on a native agent",
      arguments: { codingProfile: { repository: "openai/example" } },
    },
    {
      label: "credentialed repository",
      arguments: { kind: "coding", codingProfile: { repository: "https://token@github.com/openai/example" } },
    },
  ])("create_agent rejects $label", async ({ arguments: extra }) => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const result = await client.callTool({
      name: "create_agent",
      arguments: { name: "coder", systemPrompt: "code", model: "gpt-5.6-luna", budgetUsd: 1, ...extra },
    });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it.each([
    ["coding", "native"],
    ["native", "coding"],
  ] as const)(
    "update_agent refuses changing kind from %s to %s while the agent has write links without triggers",
    async (from, to) => {
      const db = fakeDb(
        [
          {
            id: "x",
            name: "agent",
            systemPrompt: "x",
            model: "gpt-5.6-luna",
            budgetUsd: 1,
            maxTurns: 10,
            schedule: null,
            timezone: "UTC",
            ownerId: "p1",
            tools: [],
            kind: from,
            codingProfile:
              from === "coding"
                ? {
                    provider: "codex",
                    repository: "acme/default",
                    baseRef: "main",
                    defaultTask: null,
                    timeoutSec: 600,
                    protectedPaths: [],
                  }
                : null,
          },
        ],
        [],
        [],
        [{ agentId: "x", repository: "acme/service-a", authorizedVia: "owner", access: "write", triggers: [] }],
      );
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);
      const result = await client.callTool({
        name: "update_agent",
        arguments: { id: "x", kind: to, ...(to === "coding" ? { codingProfile: { repository: "acme/default" } } : {}) },
      });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toContain("unlink");
      await client.close();
    },
  );

  it("update_agent transitions native to coding and coding back to native atomically", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "agent",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "p1",
        tools: [],
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const toCoding = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", kind: "coding", codingProfile: { repository: "OpenAI/Example" } },
    });
    expect(toCoding.isError).toBeFalsy();
    expect(JSON.parse((toCoding.content as { text: string }[])[0].text)).toMatchObject({
      kind: "coding",
      codingProfile: { repository: "openai/example" },
    });

    const toNative = await client.callTool({ name: "update_agent", arguments: { id: "a1", kind: "native" } });
    expect(toNative.isError).toBeFalsy();
    expect(JSON.parse((toNative.content as { text: string }[])[0].text)).toMatchObject({
      kind: "native",
      codingProfile: null,
    });
    await client.close();
  });

  it("records when a schedule starts on create and on a change, so no past window is backfilled", async () => {
    const fired = new Date("2026-10-12T06:00:00.000Z");
    const db = fakeDb([
      {
        id: "a1",
        name: "weekly",
        systemPrompt: "x",
        model: "gpt-4o",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: "0 6 * * 1",
        timezone: "UTC",
        scheduleEnabled: true,
        lastScheduledAt: fired,
        ownerId: "p1",
        tools: [],
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const body = (result: unknown) => JSON.parse((result as { content: { text: string }[] }).content[0].text);
    const before = Date.now();

    const created = body(
      await client.callTool({
        name: "create_agent",
        arguments: { name: "new", systemPrompt: "x", model: "gpt-4o", budgetUsd: 1, schedule: "0 6 * * 1" },
      }),
    );
    expect(new Date(created.lastScheduledAt).getTime()).toBeGreaterThanOrEqual(before);
    const manual = body(
      await client.callTool({
        name: "create_agent",
        arguments: { name: "manual", systemPrompt: "x", model: "gpt-4o", budgetUsd: 1 },
      }),
    );
    expect(manual.lastScheduledAt).toBeUndefined();

    // An edit that leaves the schedule alone keeps its firing history.
    const edited = body(await client.callTool({ name: "update_agent", arguments: { id: "a1", systemPrompt: "y" } }));
    expect(new Date(edited.lastScheduledAt)).toEqual(fired);
    await client.callTool({ name: "update_agent", arguments: { id: "a1", scheduleEnabled: false } });
    const reenabled = body(
      await client.callTool({ name: "update_agent", arguments: { id: "a1", scheduleEnabled: true } }),
    );
    expect(new Date(reenabled.lastScheduledAt).getTime()).toBeGreaterThanOrEqual(before);
    await client.close();
  });

  it("update_agent validates a merged coding profile and preserves schedule invariants", async () => {
    const profile: FakeCodingProfile = {
      provider: "codex",
      repository: "openai/example",
      baseRef: "main",
      defaultTask: "Keep dependencies current.",
      timeoutSec: 1800,
      protectedPaths: ["CODEOWNERS"],
    };
    const db = fakeDb([
      {
        id: "a1",
        name: "agent",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: "0 * * * *",
        timezone: "UTC",
        scheduleEnabled: true,
        ownerId: "p1",
        tools: [],
        kind: "coding",
        codingProfile: profile,
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { repository: "OpenAI/Other.git", timeoutSec: 600 } },
    });
    expect(updated.isError).toBeFalsy();
    expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile).toMatchObject({
      repository: "openai/other",
      timeoutSec: 600,
      defaultTask: "Keep dependencies current.",
    });

    const unsafeClear = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { defaultTask: null } },
    });
    expect(unsafeClear.isError).toBe(true);
    expect(JSON.stringify(unsafeClear)).toMatch(/default task/i);
    await client.close();
  });

  it("update_agent preserves toolchain fields it was not asked to change", async () => {
    const profile: FakeCodingProfile = {
      provider: "codex",
      repository: "openai/example",
      baseRef: "main",
      defaultTask: "Keep dependencies current.",
      timeoutSec: 1800,
      protectedPaths: ["CODEOWNERS"],
      toolchain: "node-python",
      toolchainVersion: "3.12",
    };
    const db = fakeDb([
      {
        id: "a1",
        name: "agent",
        systemPrompt: "x",
        model: "m",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        scheduleEnabled: true,
        ownerId: "p1",
        tools: [],
        kind: "coding",
        codingProfile: profile,
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    // No codingProfile in this call at all — only an unrelated top-level field changes.
    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", model: "gpt-4.1-nano" },
    });
    expect(updated.isError).toBeFalsy();
    expect(JSON.parse((updated.content as { text: string }[])[0].text).codingProfile).toMatchObject({
      toolchain: "node-python",
      toolchainVersion: "3.12",
    });
    await client.close();
  });

  describe("model availability (model catalog)", () => {
    /** Installs a catalog in which an admin has since disabled these shipped models. */
    async function withDisabled(modelIds: string[], body: () => Promise<void>) {
      const rows = modelIds.map((modelId) => ({
        ...SHIPPED_CATALOG.find((e) => e.modelId === modelId)!,
        enabled: false,
        sourceUrl: "https://example.com/pricing",
        updatedBy: "admin",
        createdAt: new Date(),
        updatedAt: new Date(),
      }));
      const store = new CatalogStore(
        { modelCatalogEntry: { findMany: async () => rows } },
        {
          intervalMs: 60_000,
        },
      );
      await store.refreshNow();
      installModelCatalog(store);
      try {
        await body();
      } finally {
        uninstallModelCatalogForTests();
        store.close();
      }
    }

    it("create_agent rejects a model the catalog does not have", async () => {
      const db = fakeDb();
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);
      const result = await client.callTool({
        name: "create_agent",
        arguments: { name: "x", systemPrompt: "x", model: "gpt-9", budgetUsd: 1 },
      });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toMatch(/model_unavailable: .*reason: not_in_catalog/);
      await client.close();
    });

    it("update_agent rejects changing to a disabled model", async () => {
      await withDisabled(["gpt-4.1-nano"], async () => {
        const db = fakeDb([
          {
            id: "a1",
            name: "agent",
            systemPrompt: "x",
            model: "gpt-4o",
            budgetUsd: 1,
            maxTurns: 10,
            schedule: null,
            timezone: "UTC",
            ownerId: "p1",
            tools: [],
          },
        ]);
        const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
        mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
        registerAgentTools(mcp);
        const client = await connectClient(mcp);
        const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", model: "gpt-4.1-nano" } });
        expect(result.isError).toBe(true);
        expect((result.content as { text: string }[])[0].text).toMatch(/model_unavailable: .*reason: disabled/);
        await client.close();
      });
    });

    const codingCreate = (model: string) => ({
      name: "coder",
      systemPrompt: "Make the requested change.",
      model,
      budgetUsd: 0.25,
      kind: "coding",
      codingProfile: { provider: "claude-code", repository: "OpenAI/Example.git" },
    });

    it("create_agent for a coding agent with an unknown model reports model_unavailable", async () => {
      const db = fakeDb();
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);
      const result = await client.callTool({ name: "create_agent", arguments: codingCreate("gpt-9") });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toMatch(/model_unavailable: .*reason: not_in_catalog/);
      await client.close();
    });

    it("create_agent for a coding agent with a disabled model reports model_unavailable", async () => {
      await withDisabled(["claude-sonnet-5"], async () => {
        const db = fakeDb();
        const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
        mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
        registerAgentTools(mcp);
        const client = await connectClient(mcp);
        const result = await client.callTool({ name: "create_agent", arguments: codingCreate("claude-sonnet-5") });
        expect(result.isError).toBe(true);
        expect((result.content as { text: string }[])[0].text).toMatch(/model_unavailable: .*reason: disabled/);
        await client.close();
      });
    });

    describe("with a native router that has no Anthropic credentials", () => {
      const adapter: CatalogLlmAdapter = {
        async *stream() {},
        countTokens: async () => 1,
        priceUsd: () => 0,
        withEntry: () => adapter,
      };
      const providers = {
        ...fakeProviders,
        llm: new RoutingLlmProvider([{ provider: "openai", adapter }]),
      } as unknown as import("../context.js").McpProviders;

      it("still accepts a Claude Code agent: coding runs use the coding proxy's credentials", async () => {
        const db = fakeDb();
        const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
        mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"], [], providers));
        registerAgentTools(mcp);
        const client = await connectClient(mcp);
        const result = await client.callTool({ name: "create_agent", arguments: codingCreate("claude-sonnet-5") });
        expect(result.isError).toBeFalsy();
        await client.close();
      });

      it("refuses the same model for a native agent with provider_not_configured", async () => {
        const db = fakeDb();
        const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
        mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"], [], providers));
        registerAgentTools(mcp);
        const client = await connectClient(mcp);
        const result = await client.callTool({
          name: "create_agent",
          arguments: { name: "n", systemPrompt: "x", model: "claude-sonnet-5", budgetUsd: 1 },
        });
        expect(result.isError).toBe(true);
        expect((result.content as { text: string }[])[0].text).toMatch(
          /model_unavailable: .*reason: provider_not_configured/,
        );
        await client.close();
      });

      it("update_agent moving a coding agent to a Claude model checks the catalog only", async () => {
        const db = fakeDb([
          {
            id: "a1",
            name: "agent",
            systemPrompt: "x",
            model: "claude-haiku-4-5",
            budgetUsd: 1,
            maxTurns: 10,
            schedule: null,
            timezone: "UTC",
            ownerId: "p1",
            tools: [],
            kind: "coding",
            codingProfile: {
              provider: "claude-code",
              repository: "openai/example",
              baseRef: "main",
              defaultTask: null,
              timeoutSec: 1800,
              protectedPaths: ["CODEOWNERS"],
            },
          },
        ]);
        const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
        mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"], [], providers));
        registerAgentTools(mcp);
        const client = await connectClient(mcp);
        const result = await client.callTool({
          name: "update_agent",
          arguments: { id: "a1", model: "claude-sonnet-5" },
        });
        expect(result.isError).toBeFalsy();
        await client.close();
      });
    });

    it.each([
      { kind: "native" as const, model: "claude-sonnet-5", effort: "high", codingProfile: null },
      {
        kind: "coding" as const,
        model: "gpt-5.6-luna",
        effort: null,
        codingProfile: {
          provider: "codex" as const,
          repository: "openai/example",
          baseRef: "main",
          defaultTask: null,
          timeoutSec: 1800,
          protectedPaths: ["CODEOWNERS"],
        },
      },
    ])(
      "update_agent changing only the system prompt of a $kind agent whose model was since disabled succeeds",
      async ({ kind, model, effort, codingProfile }) => {
        await withDisabled([model], async () => {
          const db = fakeDb([
            {
              id: "a1",
              name: "agent",
              systemPrompt: "x",
              model,
              budgetUsd: 1,
              maxTurns: 10,
              schedule: null,
              timezone: "UTC",
              ownerId: "p1",
              tools: [],
              kind,
              codingProfile,
              effort,
            },
          ]);
          const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
          mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
          registerAgentTools(mcp);
          const client = await connectClient(mcp);
          const result = await client.callTool({
            name: "update_agent",
            arguments: { id: "a1", systemPrompt: "still here" },
          });
          expect(result.isError).toBeFalsy();
          await client.close();
        });
      },
    );
  });

  it("update_agent rejects changing a coding provider without a compatible model", async () => {
    const profile: FakeCodingProfile = {
      provider: "codex",
      repository: "openai/example",
      baseRef: "main",
      defaultTask: null,
      timeoutSec: 1800,
      protectedPaths: ["CODEOWNERS"],
    };
    const db = fakeDb([
      {
        id: "a1",
        name: "agent",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "p1",
        tools: [],
        kind: "coding",
        codingProfile: profile,
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { provider: "claude-code" } },
    });

    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toMatch(/not supported by coding provider/);
    await client.close();
  });

  it("create_agent without agents:write scope is rejected (insufficient_scope, not forbidden)", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: { name: "x", systemPrompt: "x", model: "x", budgetUsd: 1 },
    });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/scope/i);
    await client.close();
  });

  const VALID_WORKER_IMAGE_REF = `ghcr.io/example/coding-worker-driver@sha256:${"a".repeat(64)}`;

  it("create_agent with a workerImageRef requires agents:admin, not just agents:write", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "byo-coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", workerImageRef: VALID_WORKER_IMAGE_REF },
      },
    });

    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/Insufficient scope/);
    await client.close();
  });

  it("create_agent with a workerImageRef succeeds when the caller also holds agents:admin", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:admin"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "byo-coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", workerImageRef: VALID_WORKER_IMAGE_REF },
      },
    });

    expect(result.isError).toBeFalsy();
    const created = JSON.parse((result.content as { text: string }[])[0].text);
    expect(created.codingProfile.workerImageRef).toBe(VALID_WORKER_IMAGE_REF);
    await client.close();
  });

  it("changing packageAllowlist needs packages:approve or agents:admin", async () => {
    for (const [scopes, allowed] of [
      [["agents:write"], false],
      [["agents:write", "packages:approve"], true],
      [["agents:write", "agents:admin"], true],
    ] as const) {
      const db = fakeDb();
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", [...scopes], ["admin"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);
      const result = await client.callTool({
        name: "create_agent",
        arguments: {
          name: "coder",
          systemPrompt: "Make the requested change.",
          model: "gpt-5.6-luna",
          budgetUsd: 0.25,
          kind: "coding",
          codingProfile: { repository: "openai/example", packageAllowlist: { npm: ["react"] } },
        },
      });
      expect(Boolean(result.isError)).toBe(!allowed);
      await client.close();
    }
  });

  const codingAgentSeed = () => ({
    id: "a1",
    name: "coder",
    systemPrompt: "x",
    model: "gpt-5.6-luna",
    budgetUsd: 1,
    maxTurns: 10,
    schedule: null,
    timezone: "UTC",
    ownerId: "p1",
    tools: [],
    kind: "coding" as const,
    codingProfile: {
      provider: "codex" as const,
      repository: "openai/example",
      baseRef: "main",
      defaultTask: null,
      timeoutSec: 1800,
      protectedPaths: ["CODEOWNERS"],
    },
  });

  describe("warm rounds: an agent's retained coding sandboxes", () => {
    // The sizes below must fit the deployment caps whatever the local env files set (e.g. CODING_DISK_MB=512).
    beforeEach(() => {
      vi.stubEnv("CODING_DISK_MB", "2048");
      vi.stubEnv("CODING_MAX_DISK_MB", "2048");
      vi.stubEnv("CODING_MEMORY_MB", "2048");
      vi.stubEnv("CODING_MAX_MEMORY_MB", "4096");
      vi.stubEnv("CODING_CPUS", "1");
      vi.stubEnv("CODING_MAX_CPUS", "4");
    });
    afterEach(() => vi.unstubAllEnvs());

    async function withExecutor(fail = false) {
      const removed: string[] = [];
      const seed = codingAgentSeed();
      // Every column a stored profile has (the fake keeps only what it is seeded with).
      const codingProfile = {
        ...seed.codingProfile,
        toolchain: "node" as const,
        toolchainVersion: null,
        workerImageRef: null,
        workspaceDiskMb: null,
        memoryMb: null,
        cpus: null,
      };
      const db = fakeDb([{ ...seed, codingProfile }]);
      const providers = {
        ...fakeProviders,
        executor: {
          removeRetainedRounds: async (agentId: string) => {
            removed.push(agentId);
            if (fail) throw new Error("substrate_down");
            return 1;
          },
        },
      } as unknown as import("../context.js").McpProviders;
      const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"], [], providers));
      registerAgentTools(mcp);
      return { client: await connectClient(mcp), removed };
    }

    it.each([
      ["systemPrompt", { systemPrompt: "Something else." }],
      ["workspaceDiskMb", { codingProfile: { workspaceDiskMb: 1024 } }],
      ["toolchainVersion", { codingProfile: { toolchainVersion: "22" } }],
      ["memoryMb", { codingProfile: { memoryMb: 1024 } }],
      ["cpus", { codingProfile: { cpus: 0.5 } }],
    ])("update_agent changing %s removes them", async (_field, change) => {
      const { client, removed } = await withExecutor();
      try {
        const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", ...change } });
        expect(result.isError).toBeFalsy();
        expect(removed).toEqual(["a1"]);
      } finally {
        await client.close();
      }
    });

    it("update_agent changing nothing a fingerprint covers keeps them", async () => {
      const { client, removed } = await withExecutor();
      try {
        for (const change of [{ name: "renamed" }, { budgetUsd: 2 }, { codingProfile: { baseRef: "develop" } }]) {
          const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", ...change } });
          expect(result.isError).toBeFalsy();
        }
        expect(removed).toEqual([]);
      } finally {
        await client.close();
      }
    });

    it("delete_agent removes them, and a failed removal never fails the tool", async () => {
      for (const fail of [false, true]) {
        const { client, removed } = await withExecutor(fail);
        try {
          const result = await client.callTool({ name: "delete_agent", arguments: { id: "a1" } });
          expect(result.isError).toBeFalsy();
          expect(removed).toEqual(["a1"]);
        } finally {
          await client.close();
        }
      }
    });
  });

  it.each([
    [["agents:write"], false],
    [["agents:write", "packages:approve"], true],
    [["agents:write", "agents:admin"], true],
  ] as const)("update_agent changing packageAllowlist with %j allowed=%s", async (scopes, allowed) => {
    const db = fakeDb([codingAgentSeed()]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", [...scopes], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { packageAllowlist: { npm: ["react"] } } },
    });
    expect(Boolean(result.isError)).toBe(!allowed);
    if (!allowed) {
      const text = (result.content as { text: string }[])[0].text;
      expect(text).toMatch(/insufficient_scope|scope/i);
      expect(text).toContain("packages:approve");
    }
    await client.close();
  });

  it("packagePolicy alone needs packages:approve on create_agent", async () => {
    const db = fakeDb();
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", packagePolicy: { minReleaseAgeDays: 0 } },
      },
    });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain("packages:approve");
    await client.close();
  });

  it("packagePolicy alone needs packages:approve on update_agent", async () => {
    const db = fakeDb([codingAgentSeed()]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { packagePolicy: { minReleaseAgeDays: 0 } } },
    });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toContain("packages:approve");
    await client.close();
  });

  it("dependencyCache needs packages:approve on create_agent and update_agent, and round-trips via get_agent", async () => {
    const db = fakeDb([codingAgentSeed()]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "coder",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", dependencyCache: true },
      },
    });
    expect(created.isError).toBe(true);
    expect((created.content as { text: string }[])[0].text).toContain("packages:approve");
    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { dependencyCache: true } },
    });
    expect(updated.isError).toBe(true);
    expect((updated.content as { text: string }[])[0].text).toContain("packages:approve");
    await client.close();

    const adminMcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    adminMcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read", "packages:approve"], ["admin"]));
    registerAgentTools(adminMcp);
    const adminClient = await connectClient(adminMcp);
    const ok = await adminClient.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { dependencyCache: true } },
    });
    expect(ok.isError).toBeFalsy();
    const fetched = await adminClient.callTool({ name: "get_agent", arguments: { id: "a1" } });
    expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.dependencyCache).toBe(true);
    await adminClient.close();
  });

  it("warns (never refuses) when dependencyCache is on for an agent with its own worker image", async () => {
    const db = fakeDb([codingAgentSeed()]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:admin", "packages:approve"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const body = (result: { content: unknown }) =>
      JSON.parse((result.content as { text: string }[])[0].text) as { id: string; warnings?: string[] };

    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "byo-cache",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", workerImageRef: VALID_WORKER_IMAGE_REF, dependencyCache: true },
      },
    });
    expect(created.isError).toBeFalsy();
    expect(body(created).warnings).toEqual([DEPENDENCY_CACHE_IMAGE_WARNING]);
    expect(DEPENDENCY_CACHE_IMAGE_WARNING).toContain("worker_input_failed");

    // Either order of turning them on warns; the shipped image alone, or the cache off, does not.
    const cacheOnly = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { dependencyCache: true } },
    });
    expect(body(cacheOnly).warnings).toBeUndefined();
    const withImage = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { workerImageRef: VALID_WORKER_IMAGE_REF } },
    });
    expect(withImage.isError).toBeFalsy();
    expect(body(withImage).warnings).toEqual([DEPENDENCY_CACHE_IMAGE_WARNING]);
    const cacheOff = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { dependencyCache: false } },
    });
    expect(body(cacheOff).warnings).toBeUndefined();
    await client.close();
  });

  it("sessionResume round-trips via get_agent and warns about a custom image or a missing blob store", async () => {
    const saved = process.env.BLOB_STORE;
    delete process.env.BLOB_STORE;
    try {
      const seed = codingAgentSeed();
      const db = fakeDb([{ ...seed, codingProfile: { ...seed.codingProfile, provider: "claude-code" as const } }]);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read", "agents:admin"], ["admin"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);
      const body = (result: { content: unknown }) =>
        JSON.parse((result.content as { text: string }[])[0].text) as {
          codingProfile: { sessionResume?: boolean };
          warnings?: string[];
        };

      const on = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { sessionResume: true } },
      });
      expect(on.isError).toBeFalsy();
      expect(body(on).warnings).toEqual([SESSION_RESUME_NO_STORE_WARNING]);
      const fetched = await client.callTool({ name: "get_agent", arguments: { id: "a1" } });
      expect(body(fetched).codingProfile.sessionResume).toBe(true);

      const withImage = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { workerImageRef: VALID_WORKER_IMAGE_REF } },
      });
      expect(withImage.isError).toBeFalsy();
      expect(body(withImage).warnings).toEqual([SESSION_RESUME_IMAGE_WARNING, SESSION_RESUME_NO_STORE_WARNING]);

      const off = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { sessionResume: false } },
      });
      expect(body(off).warnings).toBeUndefined();
      await client.close();
    } finally {
      if (saved !== undefined) process.env.BLOB_STORE = saved;
    }
  });

  describe("Substrate image warning", () => {
    const agentArgs = (workerImageRef: string | null) => ({
      name: "byo-coder",
      systemPrompt: "Make the requested change.",
      model: "gpt-5.6-luna",
      budgetUsd: 0.25,
      kind: "coding",
      codingProfile: { repository: "openai/example", workerImageRef },
    });
    const setup = async (scopes: string[]) => {
      const seed = codingAgentSeed();
      const db = fakeDb([{ ...seed, codingProfile: { ...seed.codingProfile, provider: "claude-code" as const } }]);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", scopes, ["admin"]));
      registerAgentTools(mcp);
      return connectClient(mcp);
    };
    const warnings = (result: { content: unknown }) =>
      (JSON.parse((result.content as { text: string }[])[0].text) as { warnings?: string[] }).warnings;

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("names every Substrate image failure code in the warning", () => {
      for (const code of ["substrate_image_unready", "substrate_bridge_incompatible", "substrate_image_incomplete"]) {
        expect(SUBSTRATE_IMAGE_WARNING).toContain(code);
      }
    });

    it("warns on a Substrate deployment that a custom image needs the bridge", async () => {
      vi.stubEnv("JOB_LAUNCHER", "substrate");
      const client = await setup(["agents:write", "agents:read", "agents:admin"]);
      const updated = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { workerImageRef: VALID_WORKER_IMAGE_REF } },
      });
      expect(updated.isError).toBeFalsy();
      expect(warnings(updated)).toEqual([SUBSTRATE_IMAGE_WARNING]);
      expect(warnings(await client.callTool({ name: "get_agent", arguments: { id: "a1" } }))).toEqual([
        SUBSTRATE_IMAGE_WARNING,
      ]);
      const created = await client.callTool({ name: "create_agent", arguments: agentArgs(VALID_WORKER_IMAGE_REF) });
      expect(created.isError).toBeFalsy();
      expect(warnings(created)).toEqual([SUBSTRATE_IMAGE_WARNING]);
      await client.close();
    });

    it("says nothing on other launchers or without a custom image", async () => {
      const client = await setup(["agents:write", "agents:read", "agents:admin"]);
      const patch = {
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { workerImageRef: VALID_WORKER_IMAGE_REF } },
      };
      vi.stubEnv("JOB_LAUNCHER", "kubernetes");
      expect(warnings(await client.callTool(patch))).toBeUndefined();
      vi.stubEnv("JOB_LAUNCHER", "");
      delete process.env.JOB_LAUNCHER;
      expect(warnings(await client.callTool(patch))).toBeUndefined();
      vi.stubEnv("JOB_LAUNCHER", "substrate");
      const cleared = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { workerImageRef: null } },
      });
      expect(cleared.isError).toBeFalsy();
      expect(warnings(cleared)).toBeUndefined();
      await client.close();
    });

    it("does not change who may set it", async () => {
      vi.stubEnv("JOB_LAUNCHER", "substrate");
      const client = await setup(["agents:write", "agents:read"]);
      const result = await client.callTool({ name: "create_agent", arguments: agentArgs(VALID_WORKER_IMAGE_REF) });
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toMatch(/Insufficient scope/);
      await client.close();
    });

    it("keeps the warning order", async () => {
      vi.stubEnv("JOB_LAUNCHER", "substrate");
      const client = await setup(["agents:write", "agents:read", "agents:admin"]);
      const result = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { workerImageRef: VALID_WORKER_IMAGE_REF, dependencyCache: true } },
      });
      expect(warnings(result)).toEqual([DEPENDENCY_CACHE_IMAGE_WARNING, SUBSTRATE_IMAGE_WARNING]);
      await client.close();
    });
  });

  it("a half-set BLOB_STORE counts as no blob store for the warning and never breaks get_agent or update_agent", async () => {
    vi.stubEnv("BLOB_STORE", "gcs");
    vi.stubEnv("BLOB_STORE_GCS_BUCKET", "");
    try {
      const seed = codingAgentSeed();
      const db = fakeDb([{ ...seed, codingProfile: { ...seed.codingProfile, provider: "claude-code" as const } }]);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read", "agents:admin"], ["admin"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);
      const body = (result: { content: unknown }) =>
        JSON.parse((result.content as { text: string }[])[0].text) as { warnings?: string[] };
      const on = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { sessionResume: true } },
      });
      expect(on.isError).toBeFalsy();
      expect(body(on).warnings).toEqual([SESSION_RESUME_NO_STORE_WARNING]);
      const fetched = await client.callTool({ name: "get_agent", arguments: { id: "a1" } });
      expect(fetched.isError).toBeFalsy();
      expect(body(fetched).warnings).toEqual([SESSION_RESUME_NO_STORE_WARNING]);
      await client.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("describes sessionResume without promising a command this release does not ship", async () => {
    const db = fakeDb([codingAgentSeed()]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const tools = await client.listTools();
    const update = tools.tools.find((tool) => tool.name === "update_agent")!;
    const text = JSON.stringify(update.inputSchema);
    expect(text).toContain("sessionResume");
    expect(text).not.toContain("wardby resume");
    await client.close();
  });

  it("acceptedAdvisories needs packages:approve on create_agent and update_agent, and round-trips via get_agent", async () => {
    const db = fakeDb([codingAgentSeed()]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const policy = { acceptedAdvisories: ["GHSA-86w9-cpqp-85rv"] };
    const created = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "coder2",
        systemPrompt: "Make the requested change.",
        model: "gpt-5.6-luna",
        budgetUsd: 0.25,
        kind: "coding",
        codingProfile: { repository: "openai/example", packagePolicy: policy },
      },
    });
    expect(created.isError).toBe(true);
    expect((created.content as { text: string }[])[0].text).toContain("packages:approve");
    const updated = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { packagePolicy: policy } },
    });
    expect(updated.isError).toBe(true);
    expect((updated.content as { text: string }[])[0].text).toContain("packages:approve");
    await client.close();

    const adminMcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    adminMcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read", "packages:approve"], ["admin"]));
    registerAgentTools(adminMcp);
    const adminClient = await connectClient(adminMcp);
    const ok = await adminClient.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { packagePolicy: policy } },
    });
    expect(ok.isError).toBeFalsy();
    const fetched = await adminClient.callTool({ name: "get_agent", arguments: { id: "a1" } });
    expect(JSON.parse((fetched.content as { text: string }[])[0].text).codingProfile.packagePolicy).toEqual(policy);
    await adminClient.close();
  });

  it("update_agent patching workerImageRef requires agents:admin, not just agents:write", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "coder",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "p1",
        tools: [],
        kind: "coding",
        codingProfile: {
          provider: "codex",
          repository: "openai/example",
          baseRef: "main",
          defaultTask: null,
          timeoutSec: 1800,
          protectedPaths: ["CODEOWNERS"],
        },
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { workerImageRef: VALID_WORKER_IMAGE_REF } },
    });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/Insufficient scope/);
    await client.close();
  });

  describe("debugTraceMinutes", () => {
    const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
    async function as(scopes: string[], roles: string[]) {
      const db = fakeDb([codingAgentSeed()]);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", scopes, roles));
      registerAgentTools(mcp);
      return { db, client: await connectClient(mcp) };
    }
    const setTrace = (debugTraceMinutes: unknown) => ({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { debugTraceMinutes } },
    });

    it.each([30, null])("setting it to %j needs agents:admin, not just agents:write", async (minutes) => {
      const { client } = await as(["agents:write"], ["admin"]);
      const result = await client.callTool(setTrace(minutes));
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/Insufficient scope/);
      await client.close();
    });

    it("an admin sets an expiry minutes from now, keeps the rest of the profile, and it is audited", async () => {
      logged.length = 0;
      const { db, client } = await as(["agents:read", "agents:write", "agents:admin"], ["admin"]);
      const before = Date.now();
      const result = await client.callTool(setTrace(30));
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(text(result)) as { codingProfile: { debugTraceUntil: string; repository: string } };
      const until = Date.parse(body.codingProfile.debugTraceUntil);
      expect(until).toBeGreaterThanOrEqual(before + 30 * 60_000);
      expect(until).toBeLessThanOrEqual(Date.now() + 30 * 60_000);
      expect(body.codingProfile.repository).toBe("openai/example");

      const shown = await client.callTool({ name: "get_agent", arguments: { id: "a1" } });
      expect(JSON.parse(text(shown))).toMatchObject({
        codingProfile: { debugTraceUntil: body.codingProfile.debugTraceUntil },
      });
      const stored = (await db.agent.findUnique({ where: { id: "a1" } })) as unknown as {
        codingProfile: { debugTraceUntil: Date };
      };
      expect(stored.codingProfile.debugTraceUntil.getTime()).toBe(until);

      expect(logged.filter((entry) => entry.payload.event === "coding.debug_trace.set")).toEqual([
        {
          level: "info",
          payload: {
            event: "coding.debug_trace.set",
            agentId: "a1",
            until: body.codingProfile.debugTraceUntil,
            by: "p1",
          },
          message: expect.any(String),
        },
      ]);
      await client.close();
    });

    it("null clears it, audited with a null expiry", async () => {
      logged.length = 0;
      const { client } = await as(["agents:write", "agents:admin"], ["admin"]);
      await client.callTool(setTrace(30));
      const result = await client.callTool(setTrace(null));
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(text(result))).toMatchObject({ codingProfile: { debugTraceUntil: null } });
      expect(logged.at(-1)?.payload).toEqual({ event: "coding.debug_trace.set", agentId: "a1", until: null, by: "p1" });
      await client.close();
    });

    it("leaves the expiry alone when not given", async () => {
      const { client } = await as(["agents:write", "agents:admin"], ["admin"]);
      const set = JSON.parse(text(await client.callTool(setTrace(30)))) as {
        codingProfile: { debugTraceUntil: string };
      };
      const result = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { baseRef: "dev" } },
      });
      expect(JSON.parse(text(result))).toMatchObject({
        codingProfile: { baseRef: "dev", debugTraceUntil: set.codingProfile.debugTraceUntil },
      });
      await client.close();
    });

    it.each([0, 1441, 1.5, "30"])("rejects %j minutes", async (minutes) => {
      const { client } = await as(["agents:write", "agents:admin"], ["admin"]);
      const result = await client.callTool(setTrace(minutes));
      expect(result.isError).toBe(true);
      await client.close();
    });

    const setMaxMb = (debugTraceMaxMb: unknown) => ({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { debugTraceMaxMb } },
    });

    it.each([20, null])("setting the trace cap to %j needs agents:admin, not just agents:write", async (maxMb) => {
      const { client } = await as(["agents:write"], ["admin"]);
      const result = await client.callTool(setMaxMb(maxMb));
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/Insufficient scope/);
      await client.close();
    });

    it("an admin sets the trace cap, leaves the expiry alone, and it is audited; null restores the default", async () => {
      logged.length = 0;
      const { db, client } = await as(["agents:read", "agents:write", "agents:admin"], ["admin"]);
      const set = JSON.parse(text(await client.callTool(setTrace(30)))) as {
        codingProfile: { debugTraceUntil: string };
      };
      const result = await client.callTool(setMaxMb(20));
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(text(result))).toMatchObject({
        codingProfile: { debugTraceMaxMb: 20, debugTraceUntil: set.codingProfile.debugTraceUntil },
      });
      const stored = (await db.agent.findUnique({ where: { id: "a1" } })) as unknown as {
        codingProfile: { debugTraceMaxMb: number | null };
      };
      expect(stored.codingProfile.debugTraceMaxMb).toBe(20);
      expect(logged.at(-1)?.payload).toEqual({ event: "coding.debug_trace.set", agentId: "a1", maxMb: 20, by: "p1" });

      const cleared = await client.callTool(setMaxMb(null));
      expect(JSON.parse(text(cleared))).toMatchObject({ codingProfile: { debugTraceMaxMb: null } });
      expect(logged.at(-1)?.payload).toEqual({ event: "coding.debug_trace.set", agentId: "a1", maxMb: null, by: "p1" });
      await client.close();
    });

    it.each([0, 65, 1.5, "20"])("rejects a %j MiB trace cap", async (maxMb) => {
      const { client } = await as(["agents:write", "agents:admin"], ["admin"]);
      const result = await client.callTool(setMaxMb(maxMb));
      expect(result.isError).toBe(true);
      await client.close();
    });

    it("is not accepted by create_agent", async () => {
      const { client } = await as(["agents:write", "agents:admin"], ["admin"]);
      const result = await client.callTool({
        name: "create_agent",
        arguments: {
          name: "traced",
          systemPrompt: "x",
          model: "gpt-5.6-luna",
          budgetUsd: 1,
          kind: "coding",
          codingProfile: { repository: "openai/example", debugTraceMinutes: 30 },
        },
      });
      expect(result.isError).toBe(true);
      await client.close();
    });
  });

  describe("packageAuditMode", () => {
    const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
    const HOUR = 3_600_000;
    async function as(
      scopes: string[],
      options: { principal?: string; profile?: Record<string, unknown>; kind?: "coding" | "native" } = {},
    ) {
      const seed = codingAgentSeed();
      const agent =
        options.kind === "native"
          ? { ...seed, kind: "native" as const, codingProfile: undefined }
          : { ...seed, codingProfile: { ...seed.codingProfile, ...options.profile } };
      const db = fakeDb(
        [agent],
        [],
        ["p2"],
        [],
        [{ resourceType: "agent", resourceId: "a1", level: "write", principalId: "p2" }],
      );
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, options.principal ?? "p1", scopes, ["admin"]));
      registerAgentTools(mcp);
      return { db, client: await connectClient(mcp) };
    }
    const update = (codingProfile: Record<string, unknown>) => ({
      name: "update_agent",
      arguments: { id: "a1", codingProfile },
    });
    type Shown = {
      codingProfile: { packageAuditMode: string | null; packageAuditUntil: string | null; packageAuditActive: boolean };
      warnings?: string[];
    };
    const APPROVER = ["agents:read", "agents:write", "packages:approve"];

    it("turns audit on for 24 hours by default, shows it as active with a warning, and is audited", async () => {
      logged.length = 0;
      const { db, client } = await as(APPROVER);
      const before = Date.now();
      const result = await client.callTool(update({ packageAuditMode: "audit" }));
      expect(result.isError).toBeFalsy();
      const body = JSON.parse(text(result)) as Shown;
      const until = Date.parse(body.codingProfile.packageAuditUntil!);
      expect(until).toBeGreaterThanOrEqual(before + 24 * HOUR);
      expect(until).toBeLessThanOrEqual(Date.now() + 24 * HOUR);
      expect(body.codingProfile).toMatchObject({ packageAuditMode: "audit", packageAuditActive: true });
      expect(body.warnings).toEqual([
        `Package audit mode (\`audit\`) is on until ${body.codingProfile.packageAuditUntil}: this agent's coding runs install packages outside the allowlist.`,
      ]);
      const shown = JSON.parse(text(await client.callTool({ name: "get_agent", arguments: { id: "a1" } }))) as Shown;
      expect(shown.codingProfile).toMatchObject({ packageAuditMode: "audit", packageAuditActive: true });
      expect(shown.warnings).toEqual(body.warnings);
      const stored = (await db.agent.findUnique({ where: { id: "a1" } })) as unknown as {
        codingProfile: { packageAuditMode: string; packageAuditUntil: Date };
      };
      expect(stored.codingProfile.packageAuditUntil.getTime()).toBe(until);
      expect(logged.filter((entry) => entry.payload.event === "coding.package_audit.set")).toEqual([
        {
          level: "info",
          payload: {
            event: "coding.package_audit.set",
            agentId: "a1",
            mode: "audit",
            until: body.codingProfile.packageAuditUntil,
            by: "p1",
          },
          message: expect.any(String),
        },
      ]);
      await client.close();
    });

    it("full with explicit minutes; agents:admin is enough too", async () => {
      const { client } = await as(["agents:read", "agents:write", "agents:admin"]);
      const before = Date.now();
      const body = JSON.parse(
        text(await client.callTool(update({ packageAuditMode: "full", packageAuditMinutes: 90 }))),
      ) as Shown;
      expect(body.codingProfile.packageAuditMode).toBe("full");
      expect(Date.parse(body.codingProfile.packageAuditUntil!)).toBeGreaterThanOrEqual(before + 90 * 60_000);
      expect(Date.parse(body.codingProfile.packageAuditUntil!)).toBeLessThan(before + 91 * 60_000);
      await client.close();
    });

    it.each([0, 10081, 1.5, "30"])("rejects %j minutes", async (minutes) => {
      const { client } = await as(APPROVER);
      const result = await client.callTool(update({ packageAuditMode: "audit", packageAuditMinutes: minutes }));
      expect(result.isError).toBe(true);
      await client.close();
    });

    it("rejects an unknown mode", async () => {
      const { client } = await as(APPROVER);
      expect((await client.callTool(update({ packageAuditMode: "off" }))).isError).toBe(true);
      await client.close();
    });

    it.each([{ packageAuditMode: "audit" }, { packageAuditMode: null }, { packageAuditMinutes: 30 }])(
      "%j needs packages:approve or agents:admin, not just agents:write",
      async (patch) => {
        const { client } = await as(["agents:read", "agents:write"]);
        const result = await client.callTool(update(patch));
        expect(result.isError).toBe(true);
        expect(text(result)).toMatch(/Insufficient scope/);
        await client.close();
      },
    );

    it("is owner-only: a write-grantee with packages:approve is refused", async () => {
      const { client } = await as(APPROVER, { principal: "p2" });
      const result = await client.callTool(update({ packageAuditMode: "audit" }));
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/only its owner/);
      await client.close();
    });

    it("null clears the mode and window", async () => {
      logged.length = 0;
      const { client } = await as(APPROVER, {
        profile: { packageAuditMode: "full", packageAuditUntil: new Date(Date.now() + HOUR) },
      });
      const body = JSON.parse(text(await client.callTool(update({ packageAuditMode: null })))) as Shown;
      expect(body.codingProfile).toMatchObject({
        packageAuditMode: null,
        packageAuditUntil: null,
        packageAuditActive: false,
      });
      expect(body).not.toHaveProperty("warnings");
      expect(logged.at(-1)?.payload).toEqual({
        event: "coding.package_audit.set",
        agentId: "a1",
        mode: null,
        until: null,
        by: "p1",
      });
      await client.close();
    });

    it("minutes alone re-arm the stored mode, and are refused with no stored mode or alongside null", async () => {
      const stored = await as(APPROVER, {
        profile: { packageAuditMode: "audit", packageAuditUntil: new Date(Date.now() - HOUR) },
      });
      const before = Date.now();
      const body = JSON.parse(text(await stored.client.callTool(update({ packageAuditMinutes: 60 })))) as Shown;
      expect(body.codingProfile).toMatchObject({ packageAuditMode: "audit", packageAuditActive: true });
      expect(Date.parse(body.codingProfile.packageAuditUntil!)).toBeGreaterThanOrEqual(before + HOUR);
      const withNull = await stored.client.callTool(update({ packageAuditMode: null, packageAuditMinutes: 5 }));
      expect(withNull.isError).toBe(true);
      expect(text(withNull)).toMatch(/packageAuditMinutes/);
      await stored.client.close();

      const none = await as(APPROVER);
      const result = await none.client.callTool(update({ packageAuditMinutes: 60 }));
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/packageAuditMode/);
      await none.client.close();
    });

    it("shows an expired window as inactive, with no warning, keeping the stored mode", async () => {
      const { client } = await as(APPROVER, {
        profile: { packageAuditMode: "audit", packageAuditUntil: new Date(Date.now() - 1000) },
      });
      const shown = JSON.parse(text(await client.callTool({ name: "get_agent", arguments: { id: "a1" } }))) as Shown;
      expect(shown.codingProfile).toMatchObject({ packageAuditMode: "audit", packageAuditActive: false });
      expect(shown).not.toHaveProperty("warnings");
      await client.close();
    });

    it("is refused on a native agent", async () => {
      const { client } = await as(APPROVER, { kind: "native" });
      const result = await client.callTool(update({ packageAuditMode: "audit" }));
      expect(result.isError).toBe(true);
      await client.close();
    });

    it("is not accepted by create_agent", async () => {
      const { client } = await as([...APPROVER, "agents:admin"]);
      const result = await client.callTool({
        name: "create_agent",
        arguments: {
          name: "audited",
          systemPrompt: "x",
          model: "gpt-5.6-luna",
          budgetUsd: 1,
          kind: "coding",
          codingProfile: { repository: "openai/example", packageAuditMode: "audit" },
        },
      });
      expect(result.isError).toBe(true);
      await client.close();
    });
  });

  it("update_agent can patch other coding-profile fields without agents:admin", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "coder",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "p1",
        tools: [],
        kind: "coding",
        codingProfile: {
          provider: "codex",
          repository: "openai/example",
          baseRef: "main",
          defaultTask: null,
          timeoutSec: 1800,
          protectedPaths: ["CODEOWNERS"],
        },
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { toolchainVersion: "3.12" } },
    });
    expect(result.isError).toBeFalsy();
    await client.close();
  });

  it("update_agent by a non-owner is forbidden", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "shared",
        systemPrompt: "x",
        model: "m",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "owner-1",
        tools: [],
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "not-the-owner", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", systemPrompt: "hacked" } });
    expect(result.isError).toBe(true);
    // Another owner's agent is hidden, not merely forbidden.
    expect((result.content as { text: string }[])[0].text).toMatch(/not found/i);
    await client.close();
  });

  it("delete_agent by a non-owner is forbidden", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "shared",
        systemPrompt: "x",
        model: "m",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "owner-1",
        tools: [],
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "not-the-owner", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "delete_agent", arguments: { id: "a1" } });
    expect(result.isError).toBe(true);
    await client.close();
  });

  describe("delete_agent with run history (soft delete)", () => {
    const seed = (extra: Partial<FakeAgentSeed> = {}): FakeAgentSeed => ({
      id: "a1",
      name: "has-runs",
      systemPrompt: "x",
      model: "m",
      budgetUsd: 1,
      maxTurns: 10,
      schedule: null,
      timezone: "UTC",
      ownerId: "p1",
      tools: [],
      ...extra,
    });
    const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
    const connect = async (db: ReturnType<typeof fakeDb>) => {
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"]));
      registerAgentTools(mcp);
      return connectClient(mcp);
    };

    it("soft-deletes it, frees its name, and every later call answers not found", async () => {
      const db = fakeDb([seed()], [], [], [], [], [{ id: "r1", agentId: "a1", status: "succeeded" }]);
      const client = await connect(db);
      const result = await client.callTool({ name: "delete_agent", arguments: { id: "a1" } });
      expect(result.isError).toBeFalsy();
      expect(JSON.parse(text(result))).toEqual({ deleted: "a1", softDeleted: true });
      const row = await db.agent.findUnique({ where: { id: "a1" } });
      expect(row?.deletedAt).toBeInstanceOf(Date);
      expect(row?.scheduleEnabled).toBe(false);
      expect(row?.name).toBe("has-runs (deleted a1)");

      for (const [name, args] of [
        ["delete_agent", { id: "a1" }],
        ["get_agent", { id: "a1" }],
        ["update_agent", { id: "a1", budgetUsd: 2 }],
      ] as const) {
        const again = await client.callTool({ name, arguments: args });
        expect(again.isError, name).toBe(true);
        expect(text(again)).toBe('Agent "a1" not found.');
      }
      const listed = await client.callTool({ name: "list_agents", arguments: {} });
      expect(JSON.parse(text(listed))).toEqual([]);

      const created = await client.callTool({
        name: "create_agent",
        arguments: { name: "has-runs", systemPrompt: "x", model: "gpt-4o", budgetUsd: 1 },
      });
      expect(created.isError, text(created)).toBeFalsy();
      await client.close();
    });

    it("refuses while a run is in progress and changes nothing", async () => {
      const db = fakeDb([seed()], [], [], [], [], [{ id: "r9", agentId: "a1", status: "running" }]);
      const client = await connect(db);
      const result = await client.callTool({ name: "delete_agent", arguments: { id: "a1" } });
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/run in progress \(r9\).*stop_run/);
      const row = await db.agent.findUnique({ where: { id: "a1" } });
      expect(row?.deletedAt ?? null).toBeNull();
      expect(row?.name).toBe("has-runs");
      await client.close();
    });

    it("list_agents { all: true } and make_owner do not see a soft-deleted agent", async () => {
      const db = fakeDb([seed({ deletedAt: new Date() })], [], ["p2"]);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:read", "agents:admin", "admin:view"], ["admin"]));
      registerAgentTools(mcp);
      const client = await connectClient(mcp);
      const all = await client.callTool({ name: "list_agents", arguments: { all: true } });
      expect(JSON.parse(text(all))).toEqual([]);
      const moved = await client.callTool({ name: "make_owner", arguments: { agentId: "a1", ownerId: "p2" } });
      expect(moved.isError).toBe(true);
      expect(text(moved)).toBe('Agent "a1" not found.');
      await client.close();
    });
  });

  describe("privileged operations by role (the token also carries every privileged scope)", () => {
    const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
    const ALL = ["agents:write", "agents:admin", "packages:approve"];
    async function as(roles: string[], scopes = ALL) {
      const db = fakeDb([codingAgentSeed()], [], ["new-owner"]);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", scopes, roles));
      registerAgentTools(mcp);
      return connectClient(mcp);
    }
    const ops = {
      make_owner: { name: "make_owner", arguments: { agentId: "a1", ownerId: "new-owner" } },
      workerImageRef: {
        name: "create_agent",
        arguments: {
          name: "byo-coder",
          systemPrompt: "x",
          model: "gpt-5.6-luna",
          budgetUsd: 0.25,
          kind: "coding",
          codingProfile: { repository: "openai/example", workerImageRef: VALID_WORKER_IMAGE_REF },
        },
      },
      packages: {
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { packageAllowlist: { npm: ["react"] } } },
      },
      debugTrace: {
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { debugTraceMinutes: 30 } },
      },
    } as const;

    it.each([
      [[], { make_owner: false, workerImageRef: false, packages: false, debugTrace: false }],
      [["package-approver"], { make_owner: false, workerImageRef: false, packages: true, debugTrace: false }],
      [["service-manager"], { make_owner: false, workerImageRef: false, packages: false, debugTrace: false }],
      [["admin"], { make_owner: true, workerImageRef: true, packages: true, debugTrace: true }],
    ] as const)("roles %j", async (roles, allowed) => {
      for (const [op, call] of Object.entries(ops) as [keyof typeof ops, (typeof ops)[keyof typeof ops]][]) {
        const client = await as([...roles]);
        const result = await client.callTool(call);
        expect(Boolean(result.isError), `${op} for ${JSON.stringify(roles)}`).toBe(!allowed[op]);
        if (!allowed[op]) expect(text(result)).toMatch(/requires a role that grants it/);
        await client.close();
      }
    });

    it("package-approver still needs packages:approve on the token", async () => {
      const client = await as(["package-approver"], ["agents:write"]);
      const result = await client.callTool(ops.packages);
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/Insufficient scope/);
      await client.close();
    });

    it("non-privileged edits still work for a member", async () => {
      const client = await as([], ["agents:write"]);
      const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", systemPrompt: "y" } });
      expect(result.isError).toBeFalsy();
      await client.close();
    });
  });

  it("make_owner reassigns an already-owned agent to a different principal, with agents:admin", async () => {
    const db = fakeDb(
      [
        {
          id: "a1",
          name: "shared",
          systemPrompt: "x",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: "owner-1",
          tools: [],
        },
      ],
      [],
      ["new-owner"],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "admin-caller", ["agents:admin"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "make_owner", arguments: { agentId: "a1", ownerId: "new-owner" } });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse((result.content as { text: string }[])[0].text) as { ownerId: string };
    expect(body.ownerId).toBe("new-owner");
    await client.close();
  });

  it("make_owner assigns an owner to a public (null-owner) agent", async () => {
    const db = fakeDb(
      [
        {
          id: "a1",
          name: "public",
          systemPrompt: "x",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: null,
          tools: [],
        },
      ],
      [],
      ["new-owner"],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "admin-caller", ["agents:admin"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "make_owner", arguments: { agentId: "a1", ownerId: "new-owner" } });
    expect(result.isError).toBeFalsy();
    await client.close();
  });

  it("make_owner refuses ownerId: null (sharing is done with grants, not owner-less agents)", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "shared",
        systemPrompt: "x",
        model: "m",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "owner-1",
        tools: [],
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "admin-caller", ["agents:admin"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "make_owner", arguments: { agentId: "a1", ownerId: null } });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/grant_access/);
    expect((await db.agent.findUnique({ where: { id: "a1" } }))?.ownerId).toBe("owner-1");
    await client.close();
  });

  it("make_owner without agents:admin scope is rejected, even for the agent's own owner", async () => {
    const db = fakeDb(
      [
        {
          id: "a1",
          name: "mine",
          systemPrompt: "x",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: "p1",
          tools: [],
        },
      ],
      [],
      ["p1"],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "make_owner", arguments: { agentId: "a1", ownerId: "p1" } });
    expect(result.isError).toBe(true);
    expect((result.content as { text: string }[])[0].text).toMatch(/Insufficient scope/);
    await client.close();
  });

  it("make_owner 404s for a missing agent", async () => {
    const db = fakeDb([], [], ["new-owner"]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "admin-caller", ["agents:admin"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "make_owner",
      arguments: { agentId: "missing", ownerId: "new-owner" },
    });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("make_owner rejects a target principal that doesn't exist", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "shared",
        systemPrompt: "x",
        model: "m",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "owner-1",
        tools: [],
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "admin-caller", ["agents:admin"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "make_owner",
      arguments: { agentId: "a1", ownerId: "no-such-principal" },
    });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("list_agents returns the caller's own agents plus agents granted to it, with the access held", async () => {
    const db = fakeDb(
      [
        {
          id: "a1",
          name: "mine",
          systemPrompt: "x",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: "p1",
          tools: [],
        },
        {
          id: "a2",
          name: "public",
          systemPrompt: "x",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: null,
          tools: [],
        },
        {
          id: "a3",
          name: "someone-elses",
          systemPrompt: "x",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: "p2",
          tools: [],
        },
        {
          id: "a4",
          name: "shared-with-me",
          systemPrompt: "x",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: "p2",
          tools: [],
        },
      ],
      [],
      [],
      [],
      [
        // The migration's grant for a formerly public agent, and a direct share.
        { resourceType: "agent", resourceId: "a2", granteeKind: "everyone", level: "execute" },
        { resourceType: "agent", resourceId: "a4", principalId: "p1", level: "write" },
      ],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({ name: "list_agents", arguments: {} });
    expect(result.isError).toBeFalsy();
    const list = JSON.parse((result.content as { text: string }[])[0].text) as { name: string; access: string }[];
    expect(Object.fromEntries(list.map((a) => [a.name, a.access]))).toEqual({
      mine: "owner",
      public: "execute",
      "shared-with-me": "write",
    });
    await client.close();
  });

  it("an owner-less agent with no grant is invisible (no more implicit public)", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "orphan",
        systemPrompt: "x",
        model: "m",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: null,
        tools: [],
      },
    ]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:read"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const listed = await client.callTool({ name: "list_agents", arguments: {} });
    expect(JSON.parse((listed.content as { text: string }[])[0].text)).toEqual([]);
    const got = await client.callTool({ name: "get_agent", arguments: { id: "a1" } });
    expect(got.isError).toBe(true);
    await client.close();
  });

  it("create_agent accepts a budgetGroupId for a group the caller can read (public)", async () => {
    const db = fakeDb([], [{ id: "g1", ownerId: null }]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: { name: "grouped", systemPrompt: "s", model: "gpt-4o", budgetUsd: 1, budgetGroupId: "g1" },
    });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse((result.content as { text: string }[])[0].text) as { budgetGroupId: string };
    expect(body.budgetGroupId).toBe("g1");
    await client.close();
  });

  it("create_agent rejects a budgetGroupId for a group owned by someone else", async () => {
    const db = fakeDb([], [{ id: "g1", ownerId: "someone-else" }]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "create_agent",
      arguments: { name: "grouped", systemPrompt: "s", model: "m", budgetUsd: 1, budgetGroupId: "g1" },
    });
    expect(result.isError).toBe(true);
    await client.close();
  });

  it("update_agent can clear an agent's budgetGroupId back to null", async () => {
    const db = fakeDb(
      [
        {
          id: "a1",
          name: "grouped",
          systemPrompt: "s",
          model: "m",
          budgetUsd: 1,
          maxTurns: 10,
          schedule: null,
          timezone: "UTC",
          ownerId: "p1",
          tools: [],
          budgetGroupId: "g1",
        },
      ],
      [{ id: "g1", ownerId: null }],
    );
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);

    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", budgetGroupId: null },
    });
    const body = JSON.parse((result.content as { text: string }[])[0].text) as { budgetGroupId: string | null };
    expect(body.budgetGroupId).toBeNull();
    await client.close();
  });

  describe("self-defect settings", () => {
    async function setup(seed: FakeAgentSeed[] = []) {
      const db = fakeDb(seed);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
      registerAgentTools(mcp);
      return connectClient(mcp);
    }
    const body = (result: Awaited<ReturnType<Client["callTool"]>>) =>
      JSON.parse((result.content as { text: string }[])[0].text);
    const base = { name: "reviewer", systemPrompt: "s", model: "claude-sonnet-5", budgetUsd: 1 };
    const seed: FakeAgentSeed = {
      id: "a1",
      name: "reviewer",
      systemPrompt: "s",
      model: "claude-sonnet-5",
      budgetUsd: 1,
      maxTurns: 10,
      schedule: null,
      timezone: "UTC",
      ownerId: "p1",
      tools: [],
    };

    it("create_agent stores both, and neither by default", async () => {
      const client = await setup();
      const set = await client.callTool({
        name: "create_agent",
        arguments: { ...base, defectProjectKey: "OPS", defectIssueType: " Bug " },
      });
      expect(set.isError).toBeFalsy();
      expect(body(set)).toMatchObject({ defectProjectKey: "OPS", defectIssueType: "Bug" });
      const plain = await client.callTool({ name: "create_agent", arguments: { ...base, name: "other" } });
      expect(body(plain).defectProjectKey).toBeUndefined();
      await client.close();
    });

    it.each([
      ["only a project key", { defectProjectKey: "OPS" }],
      ["only an issue type", { defectIssueType: "Bug" }],
      ["a lower-case project key", { defectProjectKey: "ops", defectIssueType: "Bug" }],
      ["a blank issue type", { defectProjectKey: "OPS", defectIssueType: "  " }],
      ["an over-long issue type", { defectProjectKey: "OPS", defectIssueType: "x".repeat(101) }],
      ["null on create", { defectProjectKey: null, defectIssueType: null }],
    ])("create_agent rejects %s", async (_n, extra) => {
      const client = await setup();
      const result = await client.callTool({ name: "create_agent", arguments: { ...base, ...extra } });
      expect(result.isError).toBe(true);
      await client.close();
    });

    it("update_agent sets both, then clears both with null", async () => {
      const client = await setup([seed]);
      const set = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", defectProjectKey: "OPS", defectIssueType: "Bug" },
      });
      expect(set.isError).toBeFalsy();
      expect(body(set)).toMatchObject({ defectProjectKey: "OPS", defectIssueType: "Bug" });
      const cleared = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", defectProjectKey: null, defectIssueType: null },
      });
      expect(cleared.isError).toBeFalsy();
      expect(body(cleared)).toMatchObject({ defectProjectKey: null, defectIssueType: null });
      await client.close();
    });

    it.each([
      ["only one", { defectProjectKey: "OPS" }],
      ["a key with a null type", { defectProjectKey: "OPS", defectIssueType: null }],
      ["a bad key", { defectProjectKey: "9x", defectIssueType: "Bug" }],
    ])("update_agent rejects %s", async (_n, extra) => {
      const client = await setup([seed]);
      const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", ...extra } });
      expect(result.isError).toBe(true);
      await client.close();
    });

    it("documents the write-link requirement", async () => {
      const client = await setup();
      const { tools } = await client.listTools();
      for (const name of ["create_agent", "update_agent"]) {
        const tool = tools.find((t) => t.name === name)!;
        const d = JSON.stringify(tool.inputSchema);
        expect(d).toMatch(/creatableIssueTypes/);
      }
      await client.close();
    });
  });

  describe("effort", () => {
    async function setup(seed: FakeAgentSeed[] = []) {
      const db = fakeDb(seed);
      const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
      mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"]));
      registerAgentTools(mcp);
      return connectClient(mcp);
    }
    const nativeSeed = (effort: string | null): FakeAgentSeed => ({
      id: "a1",
      name: "reviewer",
      systemPrompt: "s",
      model: "claude-sonnet-5",
      budgetUsd: 1,
      maxTurns: 10,
      schedule: null,
      timezone: "UTC",
      ownerId: "p1",
      tools: [],
      effort,
    });
    const body = (result: Awaited<ReturnType<Client["callTool"]>>) =>
      JSON.parse((result.content as { text: string }[])[0].text);
    const base = { name: "reviewer", systemPrompt: "s", budgetUsd: 1 };

    it("create_agent stores an effort the model accepts, and defaults to unset", async () => {
      const client = await setup();
      const set = await client.callTool({
        name: "create_agent",
        arguments: { ...base, model: "claude-sonnet-5", effort: "low" },
      });
      expect(set.isError).toBeFalsy();
      expect(body(set).effort).toBe("low");
      const unset = await client.callTool({
        name: "create_agent",
        arguments: { ...base, name: "other", model: "claude-sonnet-5" },
      });
      expect(body(unset).effort).toBeUndefined();
      await client.close();
    });

    it("create_agent accepts effort on an OpenAI reasoning model", async () => {
      const client = await setup();
      const result = await client.callTool({
        name: "create_agent",
        arguments: { ...base, model: "gpt-5.6-luna", effort: "low" },
      });
      expect(result.isError).toBeFalsy();
      expect(body(result).effort).toBe("low");
      await client.close();
    });

    it.each([
      { model: "claude-haiku-4-5", effort: "low" },
      { model: "gpt-4o", effort: "low" },
      { model: "gpt-4o", effort: "high" },
    ])("create_agent rejects effort $effort on $model", async ({ model, effort }) => {
      const client = await setup();
      const result = await client.callTool({ name: "create_agent", arguments: { ...base, model, effort } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain(`Model \\"${model}\\" does not accept effort \\"${effort}\\"`);
      await client.close();
    });

    it("create_agent rejects an unknown effort level", async () => {
      const client = await setup();
      const result = await client.callTool({
        name: "create_agent",
        arguments: { ...base, model: "claude-sonnet-5", effort: "extreme" },
      });
      expect(result.isError).toBe(true);
      await client.close();
    });

    it("create_agent rejects effort on a coding agent", async () => {
      const client = await setup();
      const result = await client.callTool({
        name: "create_agent",
        arguments: {
          ...base,
          model: "claude-sonnet-5",
          effort: "low",
          kind: "coding",
          codingProfile: { provider: "claude-code", repository: "your-org/your-repo" },
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toMatch(/only valid for native agents/);
      await client.close();
    });

    it("create_agent and update_agent set, raise and clear maxOutputTokens on a native agent", async () => {
      const client = await setup([nativeSeed(null)]);
      const created = await client.callTool({
        name: "create_agent",
        arguments: { ...base, name: "designer", model: "claude-sonnet-5", maxOutputTokens: 32000 },
      });
      expect(created.isError).toBeFalsy();
      expect(body(created).maxOutputTokens).toBe(32000);
      const set = await client.callTool({ name: "update_agent", arguments: { id: "a1", maxOutputTokens: 64000 } });
      expect(body(set).maxOutputTokens).toBe(64000);
      const cleared = await client.callTool({ name: "update_agent", arguments: { id: "a1", maxOutputTokens: null } });
      expect(body(cleared).maxOutputTokens).toBeNull();
      for (const bad of [0, 1.5, 2_000_000]) {
        const r = await client.callTool({ name: "update_agent", arguments: { id: "a1", maxOutputTokens: bad } });
        expect(r.isError).toBe(true);
      }
      await client.close();
    });

    it("create_agent and update_agent set allowTaskOverride on a native agent; a coding agent refuses it", async () => {
      const client = await setup([nativeSeed(null)]);
      const set = await client.callTool({ name: "update_agent", arguments: { id: "a1", allowTaskOverride: true } });
      expect(set.isError).toBeFalsy();
      expect(body(set).allowTaskOverride).toBe(true);
      const coding = await client.callTool({
        name: "create_agent",
        arguments: {
          ...base,
          model: "claude-sonnet-5",
          allowTaskOverride: true,
          kind: "coding",
          codingProfile: { provider: "claude-code", repository: "your-org/your-repo" },
        },
      });
      expect(coding.isError).toBe(true);
      expect(JSON.stringify(coding)).toMatch(/allowTaskOverride is only valid for native agents/);
      await client.close();
    });

    it("create_agent rejects maxOutputTokens on a coding agent", async () => {
      const client = await setup();
      const result = await client.callTool({
        name: "create_agent",
        arguments: {
          ...base,
          model: "claude-sonnet-5",
          maxOutputTokens: 32000,
          kind: "coding",
          codingProfile: { provider: "claude-code", repository: "your-org/your-repo" },
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toMatch(/maxOutputTokens is only valid for native agents/);
      await client.close();
    });

    it("update_agent sets and clears effort", async () => {
      const client = await setup([nativeSeed(null)]);
      const set = await client.callTool({ name: "update_agent", arguments: { id: "a1", effort: "xhigh" } });
      expect(set.isError).toBeFalsy();
      expect(body(set).effort).toBe("xhigh");
      const cleared = await client.callTool({ name: "update_agent", arguments: { id: "a1", effort: null } });
      expect(cleared.isError).toBeFalsy();
      expect(body(cleared).effort).toBeNull();
      await client.close();
    });

    it("update_agent rejects a level the agent's model does not accept", async () => {
      const client = await setup([{ ...nativeSeed(null), model: "claude-haiku-4-5" }]);
      const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", effort: "low" } });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toContain('Model \\"claude-haiku-4-5\\" does not accept effort \\"low\\"');
      await client.close();
    });

    it("update_agent re-validates an existing effort when the model changes", async () => {
      const client = await setup([nativeSeed("medium")]);
      const rejected = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", model: "claude-haiku-4-5" },
      });
      expect(rejected.isError).toBe(true);
      expect(JSON.stringify(rejected)).toContain('does not accept effort \\"medium\\"');

      const allowed = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", model: "claude-haiku-4-5", effort: null },
      });
      expect(allowed.isError).toBeFalsy();
      expect(body(allowed)).toMatchObject({ model: "claude-haiku-4-5", effort: null });
      await client.close();
    });

    it("update_agent rejects effort on a coding agent, including a native agent becoming coding", async () => {
      const client = await setup([nativeSeed("low")]);
      const result = await client.callTool({
        name: "update_agent",
        arguments: {
          id: "a1",
          kind: "coding",
          codingProfile: { provider: "claude-code", repository: "your-org/your-repo" },
        },
      });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).toMatch(/only valid for native agents/);
      await client.close();
    });
  });
});

describe("nativeExecutionMode", () => {
  const body = (result: Awaited<ReturnType<Client["callTool"]>>) =>
    JSON.parse((result.content as { text: string }[])[0].text);
  const base = { name: "worker", systemPrompt: "s", model: "claude-sonnet-5", budgetUsd: 1 };
  const seed = (extra: Partial<FakeAgentSeed> = {}): FakeAgentSeed => ({
    id: "a1",
    name: "worker",
    systemPrompt: "s",
    model: "claude-sonnet-5",
    budgetUsd: 1,
    maxTurns: 10,
    schedule: null,
    timezone: "UTC",
    ownerId: "p1",
    tools: [],
    ...extra,
  });
  /** `sandbox` is the executor's supportsNativeSandbox(): true, false, or absent. */
  async function setup(sandbox: boolean | "absent", rows: FakeAgentSeed[] = []) {
    const db = fakeDb(rows);
    const providers = {
      ...fakeProviders,
      executor: sandbox === "absent" ? {} : { supportsNativeSandbox: () => sandbox },
    } as unknown as import("../context.js").McpProviders;
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write", "agents:read"], [], providers));
    registerAgentTools(mcp);
    return connectClient(mcp);
  }

  it("create_agent stores sandbox when the executor supports it, and get/list show the hyphenated spelling", async () => {
    const client = await setup(true);
    const created = await client.callTool({
      name: "create_agent",
      arguments: { ...base, nativeExecutionMode: "sandbox" },
    });
    expect(created.isError).toBeFalsy();
    expect(body(created).nativeExecutionMode).toBe("sandbox");
    const id = body(created).id;
    expect(body(await client.callTool({ name: "get_agent", arguments: { id } })).nativeExecutionMode).toBe("sandbox");
    const listed = body(await client.callTool({ name: "list_agents", arguments: {} }));
    expect(listed[0].nativeExecutionMode).toBe("sandbox");
    await client.close();
  });

  it("create_agent defaults to control-plane and accepts it without a sandbox", async () => {
    const client = await setup(false);
    const dflt = await client.callTool({ name: "create_agent", arguments: base });
    expect(body(dflt).nativeExecutionMode).toBe("control-plane");
    const explicit = await client.callTool({
      name: "create_agent",
      arguments: { ...base, name: "other", nativeExecutionMode: "control-plane" },
    });
    expect(explicit.isError).toBeFalsy();
    expect(body(explicit).nativeExecutionMode).toBe("control-plane");
    await client.close();
  });

  it.each([false, "absent"] as const)("create_agent refuses sandbox when supportsNativeSandbox is %s", async (flag) => {
    const client = await setup(flag);
    const result = await client.callTool({
      name: "create_agent",
      arguments: { ...base, nativeExecutionMode: "sandbox" },
    });
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result)).toContain("native_sandbox_unavailable:");
    expect(JSON.stringify(result)).toContain("NATIVE_SANDBOX_LAUNCHER");
    await client.close();
  });

  it("create_agent rejects an unknown mode and a mode on a coding agent", async () => {
    const client = await setup(true);
    const unknown = await client.callTool({
      name: "create_agent",
      arguments: { ...base, nativeExecutionMode: "vm" },
    });
    expect(unknown.isError).toBe(true);
    const coding = await client.callTool({
      name: "create_agent",
      arguments: {
        ...base,
        nativeExecutionMode: "sandbox",
        kind: "coding",
        codingProfile: { provider: "claude-code", repository: "your-org/your-repo" },
      },
    });
    expect(coding.isError).toBe(true);
    expect(JSON.stringify(coding)).toMatch(/nativeExecutionMode is only valid for native agents/);
    await client.close();
  });

  it("timeoutSec: stored for a native agent within 60-3600, refused out of range and on a coding agent", async () => {
    const client = await setup(true, [seed()]);
    const created = await client.callTool({ name: "create_agent", arguments: { ...base, timeoutSec: 600 } });
    expect(created.isError).toBeFalsy();
    expect(body(created).timeoutSec).toBe(600);
    for (const timeoutSec of [59, 3601, 1.5]) {
      const bad = await client.callTool({ name: "create_agent", arguments: { ...base, name: "bad", timeoutSec } });
      expect(bad.isError).toBe(true);
    }
    const coding = await client.callTool({
      name: "create_agent",
      arguments: {
        ...base,
        name: "coder",
        timeoutSec: 600,
        kind: "coding",
        codingProfile: { provider: "claude-code", repository: "your-org/your-repo" },
      },
    });
    expect(coding.isError).toBe(true);
    expect(JSON.stringify(coding)).toMatch(/timeoutSec is only valid for native agents/);
    const updated = await client.callTool({ name: "update_agent", arguments: { id: "a1", timeoutSec: 120 } });
    expect(updated.isError).toBeFalsy();
    expect(body(updated).timeoutSec).toBe(120);
    await client.close();
  });

  it("update_agent switches modes, and refuses sandbox without executor support", async () => {
    const supported = await setup(true, [seed()]);
    const set = await supported.callTool({
      name: "update_agent",
      arguments: { id: "a1", nativeExecutionMode: "sandbox" },
    });
    expect(set.isError).toBeFalsy();
    expect(body(set).nativeExecutionMode).toBe("sandbox");
    const back = await supported.callTool({
      name: "update_agent",
      arguments: { id: "a1", nativeExecutionMode: "control-plane" },
    });
    expect(body(back).nativeExecutionMode).toBe("control-plane");
    await supported.close();

    const unsupported = await setup(false, [seed()]);
    const refused = await unsupported.callTool({
      name: "update_agent",
      arguments: { id: "a1", nativeExecutionMode: "sandbox" },
    });
    expect(refused.isError).toBe(true);
    expect(JSON.stringify(refused)).toContain("native_sandbox_unavailable:");
    await unsupported.close();
  });

  it("update_agent leaves an existing sandbox agent editable when the executor lacks support", async () => {
    const client = await setup(false, [seed({ nativeExecutionMode: "sandbox" })]);
    const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", systemPrompt: "new" } });
    expect(result.isError).toBeFalsy();
    expect(body(result).nativeExecutionMode).toBe("sandbox");
    await client.close();
  });

  it("update_agent refuses a mode on a coding agent, and a sandbox agent becoming coding", async () => {
    const codingSeed = seed({
      kind: "coding",
      codingProfile: {
        provider: "claude-code",
        repository: "your-org/your-repo",
        baseRef: "main",
        defaultTask: null,
        timeoutSec: 600,
        protectedPaths: [],
      },
    });
    const coding = await setup(true, [codingSeed]);
    const onCoding = await coding.callTool({
      name: "update_agent",
      arguments: { id: "a1", nativeExecutionMode: "sandbox" },
    });
    expect(onCoding.isError).toBe(true);
    expect(JSON.stringify(onCoding)).toMatch(/only valid for native agents/);
    expect(body(await coding.callTool({ name: "get_agent", arguments: { id: "a1" } })).nativeExecutionMode).toBeNull();
    await coding.close();

    const native = await setup(true, [seed({ nativeExecutionMode: "sandbox" })]);
    const becoming = await native.callTool({
      name: "update_agent",
      arguments: {
        id: "a1",
        kind: "coding",
        codingProfile: { provider: "claude-code", repository: "your-org/your-repo" },
      },
    });
    expect(becoming.isError).toBe(true);
    expect(JSON.stringify(becoming)).toMatch(/nativeExecutionMode is only valid for native agents/);
    await native.close();
  });
});

describe("agent tools under grants", () => {
  const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
  const base = (extra: Partial<FakeAgentSeed> = {}): FakeAgentSeed => ({
    id: "a1",
    name: "shared",
    systemPrompt: "x",
    model: "gpt-5.6-luna",
    budgetUsd: 1,
    maxTurns: 10,
    schedule: null,
    timezone: "UTC",
    ownerId: "owner",
    tools: [],
    ...extra,
  });
  const grant = (level: string): FakeGrantSeed => ({
    resourceType: "agent",
    resourceId: "a1",
    principalId: "g",
    level,
  });
  async function as(
    principalId: string,
    seed: FakeAgentSeed,
    grants: FakeGrantSeed[],
    scopes = ["agents:write", "agents:read"],
  ) {
    const db = fakeDb([seed], [], [], [], grants);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, principalId, scopes));
    registerAgentTools(mcp);
    return { db, client: await connectClient(mcp) };
  }

  it("update_agent: a write-grantee edits the prompt; execute and read grantees get 403", async () => {
    const writer = await as("g", base(), [grant("write")]);
    const ok = await writer.client.callTool({ name: "update_agent", arguments: { id: "a1", systemPrompt: "new" } });
    expect(ok.isError).toBeFalsy();
    expect((await writer.db.agent.findUnique({ where: { id: "a1" } }))?.systemPrompt).toBe("new");
    await writer.client.close();
    for (const level of ["execute", "read"]) {
      const other = await as("g", base(), [grant(level)]);
      const refused = await other.client.callTool({
        name: "update_agent",
        arguments: { id: "a1", systemPrompt: "no" },
      });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toMatch(/needs write access; you have/);
      await other.client.close();
    }
  });

  it("update_agent: a write-grantee can't set a repository or turn the agent into a coding one (a binding)", async () => {
    const coder = base({
      kind: "coding",
      codingProfile: {
        provider: "codex",
        repository: "o/r",
        baseRef: "main",
        defaultTask: null,
        timeoutSec: 1800,
        protectedPaths: ["CODEOWNERS"],
      },
    });
    const writer = await as("g", coder, [grant("write")]);
    const refused = await writer.client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { repository: "attacker/repo" } },
    });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/owner/);
    // I1: the whole coding profile is the owner's, not just the repository.
    for (const codingProfile of [
      { baseRef: "develop" },
      { defaultTask: "push to main" },
      { allowWebhookTaskOverride: true },
      { protectedPaths: ["nothing/**"] },
      { collectExclude: ["x"] },
      { timeoutSec: 7200 },
      { toolchain: "node-python" },
      { workspaceDiskMb: 4096 },
      { maxTurns: 50 },
    ]) {
      const refusedField = await writer.client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile },
      });
      expect(refusedField.isError, JSON.stringify(codingProfile)).toBe(true);
      expect(text(refusedField)).toMatch(/owner/);
    }
    // Leaving coding (dropping the repository binding) is owner-only too (M6).
    const toNative = await writer.client.callTool({ name: "update_agent", arguments: { id: "a1", kind: "native" } });
    expect(toNative.isError).toBe(true);
    expect((await writer.db.agent.findUnique({ where: { id: "a1" } }))?.kind).toBe("coding");
    await writer.client.close();

    const nativeWriter = await as("g", base(), [grant("write")]);
    const toCoding = await nativeWriter.client.callTool({
      name: "update_agent",
      arguments: { id: "a1", kind: "coding", codingProfile: { repository: "attacker/repo" } },
    });
    expect(toCoding.isError).toBe(true);
    expect(text(toCoding)).toMatch(/owner/);
    await nativeWriter.client.close();
  });

  it("runSteps is owner-only: write, execute and read grantees are refused, and the value is unchanged", async () => {
    for (const level of ["write", "execute", "read"]) {
      const other = await as("g", base(), [grant(level)]);
      const refused = await other.client.callTool({
        name: "update_agent",
        arguments: { id: "a1", runSteps: "detail" },
      });
      expect(refused.isError, level).toBe(true);
      expect(text(refused)).toMatch(
        level === "write" ? /only its owner can change .* run steps level/ : /write access/,
      );
      expect((await other.db.agent.findUnique({ where: { id: "a1" } }))?.runSteps).toBeUndefined();
      await other.client.close();
    }
    const owner = await as("owner", base(), []);
    const ok = await owner.client.callTool({ name: "update_agent", arguments: { id: "a1", runSteps: "detail" } });
    expect(ok.isError).toBeFalsy();
    await owner.client.close();
  });

  it("I1: budgetGroupId is owner-only; write covers name, prompt, model, budget amount, turns, effort, memory and schedule", async () => {
    const writer = await as("g", base(), [grant("write")]);
    for (const budgetGroupId of ["g-mine", null]) {
      const refused = await writer.client.callTool({ name: "update_agent", arguments: { id: "a1", budgetGroupId } });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toMatch(/owner/);
    }
    const ok = await writer.client.callTool({
      name: "update_agent",
      arguments: {
        id: "a1",
        name: "renamed",
        systemPrompt: "p",
        model: "gpt-5.6-luna",
        budgetUsd: 2,
        maxTurns: 3,
        memoryEnabled: true,
        schedule: "0 * * * *",
        timezone: "UTC",
        scheduleEnabled: true,
      },
    });
    expect(ok.isError).toBeFalsy();
    await writer.client.close();
  });

  it("M8: the stdio operator can't edit another owner's coding profile either", async () => {
    const coder = base({
      kind: "coding",
      codingProfile: {
        provider: "codex",
        repository: "o/r",
        baseRef: "main",
        defaultTask: null,
        timeoutSec: 1800,
        protectedPaths: ["CODEOWNERS"],
      },
    });
    const db = fakeDb([coder]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext({ ...fakeCtx(db, "local", ["agents:write", "agents:read"]), operator: true });
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const refused = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { protectedPaths: ["x/**"] } },
    });
    expect(refused.isError).toBe(true);
    const ok = await client.callTool({ name: "update_agent", arguments: { id: "a1", systemPrompt: "fixed" } });
    expect(ok.isError).toBeFalsy();
    await client.close();
  });

  it("A7: get_agent hides non-owned tool code", async () => {
    const attachment = (id: string, ownerId: string | null) => ({
      agentId: "a1",
      toolId: id,
      allowedSecrets: ["KEY"],
      allowedDatastorePrefixes: [],
      allowedHosts: [],
      allowedSharedDatastorePrefixes: {},
      tool: {
        id,
        name: id,
        description: `${id} description`,
        paramsZod: `${id} schema`,
        jsonSchema: {},
        code: `${id} SECRET SOURCE`,
        ownerId,
      },
    });
    const seed = base({ tools: [attachment("owner-tool", "owner"), attachment("g-tool", "g")] });
    const reader = await as("g", seed, [grant("read")]);
    const body = JSON.parse(text(await reader.client.callTool({ name: "get_agent", arguments: { id: "a1" } }))) as {
      access: string;
      tools: { allowedSecrets: string[]; tool: Record<string, unknown> }[];
    };
    expect(body.access).toBe("read");
    const [ownerTool, ownTool] = body.tools;
    expect(ownerTool.tool).toEqual({
      id: "owner-tool",
      name: "owner-tool",
      description: "owner-tool description",
      public: false,
      ownerIsCaller: false,
      health: { status: "unknown", checkedAt: null, code: null },
    });
    expect(JSON.stringify(body)).not.toContain("owner-tool SECRET SOURCE");
    expect(JSON.stringify(body)).not.toContain("owner-tool schema");
    // The caller's own tool keeps its code; attachment capabilities stay visible (config).
    expect(ownTool.tool.code).toBe("g-tool SECRET SOURCE");
    expect(ownerTool.allowedSecrets).toEqual(["KEY"]);
    await reader.client.close();

    const owner = await as("owner", seed, []);
    const ownerView = JSON.parse(text(await owner.client.callTool({ name: "get_agent", arguments: { id: "a1" } })));
    expect(ownerView.access).toBe("owner");
    expect(JSON.stringify(ownerView)).toContain("owner-tool SECRET SOURCE");
    expect(JSON.stringify(ownerView)).not.toContain("g-tool SECRET SOURCE");
    await owner.client.close();
  });

  it("get_agent shows the Zod 3 window warning on the caller's own tools only", async () => {
    const attachment = (id: string, ownerId: string, paramsZod: string) => ({
      agentId: "a1",
      toolId: id,
      allowedSecrets: [],
      allowedDatastorePrefixes: [],
      allowedHosts: [],
      allowedSharedDatastorePrefixes: {},
      tool: { id, name: id, description: "d", paramsZod, jsonSchema: {}, code: "return 1;", ownerId },
    });
    const zod3 = "z.object({ city: z.ostring() }).nonstrict()";
    const seed = base({
      tools: [
        attachment("legacy", "owner", zod3),
        attachment("modern", "owner", "z.object({ city: z.string() })"),
        attachment("theirs", "g", zod3),
      ],
    });
    const owner = await as("owner", seed, []);
    const body = JSON.parse(text(await owner.client.callTool({ name: "get_agent", arguments: { id: "a1" } }))) as {
      tools: { tool: { name: string; warnings?: string[] } }[];
    };
    const byName = Object.fromEntries(body.tools.map((t) => [t.tool.name, t.tool]));
    expect(byName.legacy.warnings).toEqual([
      expect.stringContaining(
        'Tool "legacy"\'s paramsZod uses Zod 3 API that Zod 4 removed: z.ostring(), .nonstrict().',
      ),
    ]);
    expect(byName.modern).not.toHaveProperty("warnings");
    // Not the caller's tool: no paramsZod in the projection, so no warning either.
    expect(byName.theirs).not.toHaveProperty("warnings");
    await owner.client.close();
  });

  it("delete_agent is owner-only, and removes the agent's grants with it", async () => {
    const writer = await as("g", base(), [grant("write")]);
    const refused = await writer.client.callTool({ name: "delete_agent", arguments: { id: "a1" } });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/owner/);
    await writer.client.close();

    const owner = await as("owner", base(), [grant("write")]);
    const ok = await owner.client.callTool({ name: "delete_agent", arguments: { id: "a1" } });
    expect(ok.isError).toBeFalsy();
    expect(await owner.db.resourceGrant.count({ where: { resourceId: "a1" } })).toBe(0);
    await owner.client.close();
  });
});

describe("coding repository authorization (H5-1/C3-2)", () => {
  const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
  const createCoding = (extra: Record<string, unknown> = {}) => ({
    name: "create_agent",
    arguments: {
      name: "coder",
      systemPrompt: "x",
      model: "gpt-5.6-luna",
      budgetUsd: 0.25,
      kind: "coding",
      codingProfile: { repository: "OpenAI/Example" },
      ...extra,
    },
  });
  const seeded = (ownerId: string | null = "p1") =>
    fakeDb([
      {
        id: "a1",
        name: "coder",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId,
        tools: [],
        kind: "coding",
        codingProfile: {
          provider: "codex",
          repository: "openai/example",
          baseRef: "main",
          defaultTask: null,
          timeoutSec: 1800,
          protectedPaths: [".github/workflows/**"],
          repositoryAuthorizedVia: "grandfathered",
          repositoryAuthorizedById: null,
        } as never,
      },
    ]);
  async function connect(
    db: ReturnType<typeof fakeDb>,
    gate: RepoAccessGate,
    opts: { roles?: string[]; scopes?: string[] } = {},
  ) {
    const providers = { repoAccess: gate } as unknown as import("../context.js").McpProviders;
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", opts.scopes ?? ["agents:write"], opts.roles ?? [], providers));
    registerAgentTools(mcp);
    return connectClient(mcp);
  }

  it("create_agent checks the caller's GitHub access at write and stamps the profile", async () => {
    const { gate, authorizePrincipal } = gateAt("write");
    const client = await connect(fakeDb(), gate);
    const result = await client.callTool(createCoding());
    expect(result.isError).toBeFalsy();
    expect(authorizePrincipal).toHaveBeenCalledWith({
      principalId: "p1",
      provider: "github",
      repository: "openai/example",
      required: "write",
      fresh: true,
    });
    expect(JSON.parse(text(result)).codingProfile).toMatchObject({
      repository: "openai/example",
      repositoryAuthorizedVia: "host_permission",
      repositoryAuthorizedById: "p1",
    });
    await client.close();
  });

  it("update_agent checks a hosted repository against its own provider, never GitHub", async () => {
    const db = fakeDb([
      {
        ...(await seeded().agent.findUnique({ where: { id: "a1" } }))!,
        kind: "native",
        codingProfile: {
          provider: "codex",
          repository: "bitbucket:acme/api",
          baseRef: "main",
          defaultTask: null,
          timeoutSec: 1800,
          protectedPaths: [".github/workflows/**"],
        },
      } as never,
    ]);
    const { gate, authorizePrincipal } = gateAt("unlinked");
    const client = await connect(db, gate);
    const result = await client.callTool({ name: "update_agent", arguments: { id: "a1", kind: "coding" } });
    expect(result.isError).toBe(true);
    expect(authorizePrincipal).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "bitbucket", repository: "bitbucket:acme/api" }),
    );
    await client.close();
  });

  it("create_agent refuses a hosted repository before any access check", async () => {
    const { gate, authorizePrincipal } = gateAt("write");
    const db = fakeDb();
    const client = await connect(db, gate);
    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "hosted-coder",
        systemPrompt: "Make the change.",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        kind: "coding",
        codingProfile: { repository: "bitbucket:acme/api" },
      },
    });
    expect(result.isError).toBe(true);
    expect(authorizePrincipal).not.toHaveBeenCalled();
    expect((await db.agent.findMany({})).length).toBe(0);
    await client.close();
  });

  it("create_agent refuses a caller without a linked account or with only read or triage", async () => {
    for (const level of ["unlinked", "read", "triage"] as const) {
      const db = fakeDb();
      const client = await connect(db, gateAt(level).gate);
      const result = await client.callTool(createCoding());
      expect(result.isError, level).toBe(true);
      expect(text(result)).toMatch(level === "unlinked" ? /link_host_account/ : /needs write/);
      expect((await db.agent.findMany({})).length).toBe(0);
      await client.close();
    }
  });

  it("repositoryAdminOverride records an admin approval, and is refused for a member", async () => {
    const admin = gateAt("none");
    const asAdmin = await connect(fakeDb(), admin.gate, {
      roles: ["admin"],
      scopes: ["agents:write", "agents:admin"],
    });
    const approved = await asAdmin.callTool(createCoding({ repositoryAdminOverride: true }));
    expect(approved.isError).toBeFalsy();
    expect(JSON.parse(text(approved)).codingProfile).toMatchObject({
      repositoryAuthorizedVia: "admin",
      repositoryAuthorizedById: "p1",
    });
    expect(admin.authorizePrincipal).not.toHaveBeenCalled();
    await asAdmin.close();

    const member = await connect(fakeDb(), gateAt("admin").gate, { scopes: ["agents:write", "agents:admin"] });
    const refused = await member.callTool(createCoding({ repositoryAdminOverride: true }));
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/requires a role/);
    await member.close();
  });

  it("update_agent without a repository change makes no GitHub call and keeps the stamp", async () => {
    const { gate, authorizePrincipal } = gateAt("none");
    const client = await connect(seeded(), gate);
    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", systemPrompt: "y", codingProfile: { timeoutSec: 900, repository: "OpenAI/Example" } },
    });
    expect(result.isError).toBeFalsy();
    expect(authorizePrincipal).not.toHaveBeenCalled();
    expect(JSON.parse(text(result)).codingProfile).toMatchObject({
      timeoutSec: 900,
      repositoryAuthorizedVia: "grandfathered",
    });
    await client.close();
  });

  it("update_agent re-authorizes a changed repository, and refuses it without access", async () => {
    const denied = gateAt("read");
    const db = seeded();
    const refusedClient = await connect(db, denied.gate);
    const refused = await refusedClient.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { repository: "openai/other" } },
    });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/needs write/);
    expect(
      ((await db.agent.findUnique({ where: { id: "a1" } })) as { codingProfile?: unknown } | null)?.codingProfile,
    ).toMatchObject({
      repository: "openai/example",
    });
    await refusedClient.close();

    const allowed = gateAt("write");
    const client = await connect(db, allowed.gate);
    const changed = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { repository: "openai/other" } },
    });
    expect(changed.isError).toBeFalsy();
    expect(allowed.authorizePrincipal).toHaveBeenCalledWith(expect.objectContaining({ repository: "openai/other" }));
    expect(JSON.parse(text(changed)).codingProfile).toMatchObject({
      repository: "openai/other",
      repositoryAuthorizedVia: "host_permission",
      repositoryAuthorizedById: "p1",
    });
    await client.close();
  });

  it("update_agent refuses to give a public (owner-less) agent a repository", async () => {
    const { gate, authorizePrincipal } = gateAt("admin");
    const client = await connect(seeded(null), gate, { roles: ["admin"], scopes: ["agents:write", "agents:admin"] });
    for (const extra of [{}, { repositoryAdminOverride: true }]) {
      const result = await client.callTool({
        name: "update_agent",
        arguments: { id: "a1", codingProfile: { repository: "openai/other" }, ...extra },
      });
      expect(result.isError).toBe(true);
      // No access without a grant (an admin sees it through admin:view); with the admin override,
      // refused for having no owner.
      expect(text(result)).toMatch(/without an owner|no access to this agent/);
    }
    expect(authorizePrincipal).not.toHaveBeenCalled();
    await client.close();
  });

  it("update_agent turning a native agent into a coding one checks its repository", async () => {
    const db = fakeDb([
      {
        id: "a1",
        name: "agent",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "p1",
        tools: [],
      },
    ]);
    const client = await connect(db, gateAt("unlinked").gate);
    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", kind: "coding", codingProfile: { repository: "openai/example" } },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/link_host_account/);
    await client.close();
  });
});

describe("make_owner and repository approvals (I-1)", () => {
  const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
  const agent = (ownerId: string | null, via: string) => ({
    id: "a1",
    name: "coder",
    systemPrompt: "x",
    model: "gpt-5.6-luna",
    budgetUsd: 1,
    maxTurns: 10,
    schedule: null,
    timezone: "UTC",
    ownerId,
    tools: [],
    kind: "coding" as const,
    codingProfile: {
      provider: "codex",
      repository: "openai/example",
      baseRef: "main",
      defaultTask: null,
      timeoutSec: 1800,
      protectedPaths: ["CODEOWNERS"],
      repositoryAuthorizedVia: via,
      repositoryAuthorizedById: "approver",
    } as never,
  });
  async function makeOwner(ownerId: string | null, newOwner: string | null, links: FakeLink[]) {
    const db = fakeDb([agent(ownerId, "admin")], [], ["new-owner", "owner-1"], links);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "admin-caller", ["agents:admin"], ["admin"]));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const result = await client.callTool({ name: "make_owner", arguments: { agentId: "a1", ownerId: newOwner } });
    await client.close();
    const row = (await db.agent.findUnique({ where: { id: "a1" } })) as unknown as {
      codingProfile: Record<string, unknown>;
    };
    return { result, profile: row.codingProfile };
  }

  it("moving an agent to a different owner turns admin/grandfathered approvals into checks of the new owner's access", async () => {
    const links: FakeLink[] = [
      { agentId: "a1", repository: "bot/repo", authorizedVia: "admin", authorizedById: "approver" },
      { agentId: "a1", repository: "old/repo", authorizedVia: "grandfathered" },
      { agentId: "a1", repository: "mine/repo", authorizedVia: "host_permission", authorizedById: "owner-1" },
    ];
    const { result, profile } = await makeOwner("owner-1", "new-owner", links);
    expect(result.isError).toBeFalsy();
    expect(links.map((l) => l.authorizedVia)).toEqual(["host_permission", "host_permission", "host_permission"]);
    expect(links[0].authorizedById).toBeNull();
    expect(links[2].authorizedById).toBe("owner-1");
    expect(profile).toMatchObject({ repositoryAuthorizedVia: "host_permission", repositoryAuthorizedById: null });
    expect(JSON.parse(text(result)).repositoryApprovalsRevoked).toEqual(["bot/repo", "old/repo", "openai/example"]);
  });

  it("can't release an owned agent to owner-less at all, so approvals can't be laundered through one", async () => {
    const links: FakeLink[] = [{ agentId: "a1", repository: "bot/repo", authorizedVia: "admin" }];
    const { result } = await makeOwner("owner-1", null, links);
    expect(result.isError).toBe(true);
    expect(links[0].authorizedVia).toBe("admin");
  });

  it("keeps approvals when a public agent gets its first owner, and when the owner is unchanged", async () => {
    for (const [from, to] of [
      [null, "new-owner"],
      ["owner-1", "owner-1"],
    ] as const) {
      const links: FakeLink[] = [{ agentId: "a1", repository: "bot/repo", authorizedVia: "admin" }];
      const { result, profile } = await makeOwner(from, to, links);
      expect(result.isError).toBeFalsy();
      expect(links[0].authorizedVia).toBe("admin");
      expect(profile.repositoryAuthorizedVia).toBe("admin");
      expect(JSON.parse(text(result)).repositoryApprovalsRevoked).toEqual([]);
    }
  });
});

describe("update_agent admin override on someone else's agent (M-3) and override: false (M-6)", () => {
  const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
  const seed = () =>
    fakeDb([
      {
        id: "a1",
        name: "coder",
        systemPrompt: "x",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        maxTurns: 10,
        schedule: null,
        timezone: "UTC",
        ownerId: "someone-else",
        tools: [],
        kind: "coding",
        codingProfile: {
          provider: "codex",
          repository: "openai/example",
          baseRef: "main",
          defaultTask: null,
          timeoutSec: 1800,
          protectedPaths: ["CODEOWNERS"],
          repositoryAuthorizedVia: "host_permission",
        } as never,
      },
    ]);
  async function as(principal: string, roles: string[], db = seed()) {
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, principal, ["agents:write", "agents:admin"], roles));
    registerAgentTools(mcp);
    return connectClient(mcp);
  }

  it("lets an admin change only the repository of an agent they don't own, recorded as their approval", async () => {
    const client = await as("admin-1", ["admin"]);
    const ok = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { repository: "bot/repo" }, repositoryAdminOverride: true },
    });
    expect(ok.isError).toBeFalsy();
    expect(JSON.parse(text(ok)).codingProfile).toMatchObject({
      repository: "bot/repo",
      repositoryAuthorizedVia: "admin",
      repositoryAuthorizedById: "admin-1",
    });
    const more = await client.callTool({
      name: "update_agent",
      arguments: {
        id: "a1",
        systemPrompt: "y",
        codingProfile: { repository: "bot/other" },
        repositoryAdminOverride: true,
      },
    });
    expect(more.isError).toBe(true);
    expect(text(more)).toMatch(/only codingProfile.repository/);
    await client.close();
  });

  it("refuses a member using the override on someone else's agent", async () => {
    const client = await as("p1", []);
    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", codingProfile: { repository: "bot/repo" }, repositoryAdminOverride: true },
    });
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/requires a role/);
    await client.close();
  });

  it("treats repositoryAdminOverride: false as absent (no 400) on update and create", async () => {
    const client = await as("someone-else", []);
    const result = await client.callTool({
      name: "update_agent",
      arguments: { id: "a1", systemPrompt: "y", repositoryAdminOverride: false },
    });
    expect(result.isError).toBeFalsy();
    const created = await client.callTool({
      name: "create_agent",
      arguments: { name: "n", systemPrompt: "x", model: "gpt-4o", budgetUsd: 1, repositoryAdminOverride: false },
    });
    expect(created.isError).toBeFalsy();
    await client.close();
  });
});

describe("codingProfile.services", () => {
  const seed = () => ({
    id: "a1",
    name: "coder",
    systemPrompt: "x",
    model: "gpt-5.6-luna",
    budgetUsd: 1,
    maxTurns: 10,
    schedule: null,
    timezone: "UTC",
    ownerId: "p1",
    tools: [],
    kind: "coding" as const,
    codingProfile: {
      provider: "codex" as const,
      repository: "openai/example",
      baseRef: "main",
      defaultTask: null,
      timeoutSec: 1800,
      protectedPaths: ["CODEOWNERS"],
    },
  });
  const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
  async function as(principalId: string) {
    const db = fakeDb([seed()]);
    const mcp = buildMcpServer({ providers: fakeProviders, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, principalId, ["agents:read", "agents:write"]));
    registerAgentTools(mcp);
    return { client: await connectClient(mcp) };
  }
  const allow = (services: unknown) => ({ name: "update_agent", arguments: { id: "a1", codingProfile: { services } } });

  it("lets the owner allow catalog services by name, deduplicated, and shows them on get_agent", async () => {
    const { client } = await as("p1");
    const result = await client.callTool(allow(["postgres", "redis", "postgres"]));
    expect(result.isError).toBeFalsy();
    const shown = JSON.parse(text(await client.callTool({ name: "get_agent", arguments: { id: "a1" } })));
    expect(shown.codingProfile.services).toEqual(["postgres", "redis"]);
    await client.close();
  });

  it("refuses a name the catalog doesn't have", async () => {
    const { client } = await as("p1");
    const result = await client.callTool(allow(["postgress"]));
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/no service named "postgress"/);
    await client.close();
  });

  it("refuses a malformed name", async () => {
    const { client } = await as("p1");
    const result = await client.callTool(allow(["Postgres"]));
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/services/);
    await client.close();
  });

  it("is not something another principal can set", async () => {
    const { client } = await as("p2");
    const result = await client.callTool(allow(["postgres"]));
    expect(result.isError).toBe(true);
    await client.close();
  });
});

describe("coding agents on local repositories", () => {
  let root: string;
  let repo: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "local-agents-")));
    repo = join(root, "app");
    mkdirSync(repo);
    execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
    vi.stubEnv("LOCAL_REPO_ROOTS", root);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  });

  async function createWith(repository: string) {
    const db = fakeDb();
    const gate = gateAt("unlinked");
    const providers = { repoAccess: gate.gate } as unknown as import("../context.js").McpProviders;
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", ["agents:write"], [], providers));
    registerAgentTools(mcp);
    const client = await connectClient(mcp);
    const result = await client.callTool({
      name: "create_agent",
      arguments: {
        name: "local-coder",
        systemPrompt: "Make the change.",
        model: "gpt-5.6-luna",
        budgetUsd: 1,
        kind: "coding",
        codingProfile: { repository },
      },
    });
    await client.close();
    return { result, gate };
  }

  it("refuses a repository outside the trusted roots with local_repo_not_allowed", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
    try {
      const { result } = await createWith(`local:${outside}`);
      expect(result.isError).toBe(true);
      expect((result.content as { text: string }[])[0].text).toContain("local_repo_not_allowed");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("accepts one inside the roots, stamps local_root, and needs no GitHub identity", async () => {
    const { result, gate } = await createWith(`local:${repo}`);
    expect(result.isError).toBeFalsy();
    const created = JSON.parse((result.content as { text: string }[])[0].text);
    expect(created.codingProfile.repository).toBe(`local:${repo}`);
    expect(created.codingProfile.repositoryAuthorizedVia).toBe("local_root");
    expect(gate.authorizePrincipal).not.toHaveBeenCalled();
  });

  it("stores the canonical real path, not a symlinked spelling", async () => {
    const link = join(root, "link");
    symlinkSync(repo, link);
    const { result } = await createWith(`local:${link}`);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse((result.content as { text: string }[])[0].text).codingProfile.repository).toBe(`local:${repo}`);
  });
});

describe("codingProfile.workflow JSON schema (#582)", () => {
  it("lists exactly the fields the profile schema accepts", async () => {
    const { profileJsonSchema } = await import("./agents.js");
    const { WorkflowSchema } = await import("../../coding/profile.js");
    const json = (profileJsonSchema.properties.workflow as { properties: Record<string, unknown> }).properties;
    const zod = WorkflowSchema.unwrap().shape;
    expect(Object.keys(json).sort()).toEqual(Object.keys(zod).sort());
  });
});

describe("codingProfile.tunnelHosts (#627)", () => {
  const text = (result: { content: unknown }) => (result.content as { text: string }[])[0].text;
  const createCoding = (tunnelHosts: unknown, provider = "claude-code") => ({
    name: "create_agent",
    arguments: {
      name: "recon",
      systemPrompt: "x",
      model: provider === "codex" ? "gpt-5.6-luna" : "claude-haiku-4-5",
      budgetUsd: 0.25,
      kind: "coding",
      codingProfile: { provider, repository: "openai/example", tunnelHosts },
    },
  });
  async function connect(db: ReturnType<typeof fakeDb>, opts: { roles?: string[]; scopes?: string[] } = {}) {
    const providers = { repoAccess: gateAt("admin").gate } as unknown as import("../context.js").McpProviders;
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL_URI } });
    mcp.setFixedContext(fakeCtx(db, "p1", opts.scopes ?? ["agents:write"], opts.roles ?? [], providers));
    registerAgentTools(mcp);
    return connectClient(mcp);
  }
  const ceiling = (level: string | undefined) => {
    vi.stubEnv("CODING_TUNNEL_PORT", level === undefined ? "" : "8789");
    vi.stubEnv("CODING_TUNNEL_AGENT_HOSTS", level ?? "");
  };
  const adminOpts = { roles: ["admin"], scopes: ["agents:write", "agents:admin"] };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("stores normalised, de-duplicated patterns that the ceiling allows, for Claude Code and Codex alike", async () => {
    ceiling("pattern");
    for (const provider of ["claude-code", "codex"]) {
      const client = await connect(fakeDb());
      const result = await client.callTool(
        createCoding(["API.Example.com.", "*.Example.org", "*.example.org", "api.example.com"], provider),
      );
      expect(result.isError, text(result)).toBeFalsy();
      expect(JSON.parse(text(result)).codingProfile.tunnelHosts).toEqual(["api.example.com", "*.example.org"]);
      await client.close();
    }
  });

  it.each([
    ["an IP address", "10.0.0.1"],
    ["a port", "example.com:8443"],
    ["a scheme", "https://example.com"],
    ["a path", "example.com/x"],
    ["* inside a label", "ex*.com"],
    ["a bare TLD", "*.com"],
    ["a public suffix", "*.co.uk"],
  ])("refuses %s with tunnel_hosts_invalid", async (_name, entry) => {
    ceiling("any");
    const db = fakeDb();
    const client = await connect(db, adminOpts);
    const result = await client.callTool(createCoding(["ok.example.com", entry]));
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/tunnel_hosts_invalid: entry 1 /);
    expect((await db.agent.findMany({})).length).toBe(0);
    await client.close();
  });

  it("refuses more than 50 entries", async () => {
    ceiling("exact");
    const client = await connect(fakeDb());
    const result = await client.callTool(createCoding(Array.from({ length: 51 }, (_, i) => `h${i}.example.com`)));
    expect(result.isError).toBe(true);
    expect(text(result)).toMatch(/tunnel_hosts_invalid: at most 50 entries/);
    await client.close();
  });

  it("refuses any entry while the ceiling is off, and when the tunnel itself is off", async () => {
    for (const level of ["off", undefined]) {
      ceiling(level);
      const client = await connect(fakeDb(), adminOpts);
      const result = await client.callTool(createCoding(["api.example.com"]));
      expect(result.isError).toBe(true);
      expect(text(result)).toMatch(/tunnel_hosts_invalid: per-agent tunnel hosts are off on this server/);
      // An empty list is always accepted.
      const empty = await client.callTool(createCoding([]));
      expect(empty.isError, text(empty)).toBeFalsy();
      await client.close();
    }
  });

  it("holds each kind to its ceiling level", async () => {
    const cases: Array<[string, string, boolean]> = [
      ["exact", "api.example.com", true],
      ["exact", "*.example.com", false],
      ["pattern", "*.example.com", true],
      ["pattern", "*", false],
      ["any", "*", true],
    ];
    for (const [level, entry, ok] of cases) {
      ceiling(level);
      const client = await connect(fakeDb(), adminOpts);
      const result = await client.callTool(createCoding([entry]));
      expect(Boolean(result.isError), `${level} ${entry}: ${text(result)}`).toBe(!ok);
      if (!ok) expect(text(result)).toMatch(/tunnel_hosts_invalid: entry 0 .* needs CODING_TUNNEL_AGENT_HOSTS=/);
      await client.close();
    }
  });

  it("needs an admin for *, records who approved it, and refuses a member", async () => {
    ceiling("any");
    const member = await connect(fakeDb(), { scopes: ["agents:write"] });
    const refusedScope = await member.callTool(createCoding(["*"]));
    expect(refusedScope.isError).toBe(true);
    expect(text(refusedScope)).toMatch(/agents:admin/);
    await member.close();

    const scopeWithoutRole = await connect(fakeDb(), { scopes: ["agents:write", "agents:admin"] });
    const refusedRole = await scopeWithoutRole.callTool(createCoding(["*"]));
    expect(refusedRole.isError).toBe(true);
    expect(text(refusedRole)).toMatch(/requires a role/);
    await scopeWithoutRole.close();

    const admin = await connect(fakeDb(), adminOpts);
    const approved = await admin.callTool(createCoding(["*"]));
    expect(approved.isError, text(approved)).toBeFalsy();
    const profile = JSON.parse(text(approved)).codingProfile;
    expect(profile).toMatchObject({ tunnelHosts: ["*"], tunnelAnyHostAuthorizedById: "p1" });
    expect(Number.isNaN(Date.parse(profile.tunnelAnyHostAuthorizedAt))).toBe(false);
    await admin.close();

    // Patterns at or below the ceiling need only ownership.
    const owner = await connect(fakeDb(), { scopes: ["agents:write"] });
    const plain = await owner.callTool(createCoding(["*.example.com", "api.example.org"]));
    expect(plain.isError, text(plain)).toBeFalsy();
    expect(JSON.parse(text(plain)).codingProfile.tunnelAnyHostAuthorizedById ?? null).toBeNull();
    await owner.close();
  });

  it("update_agent keeps the * approval while * stays, clears it when * goes, and needs an admin to add it", async () => {
    ceiling("any");
    const db = fakeDb();
    const admin = await connect(db, adminOpts);
    const created = JSON.parse(text(await admin.callTool(createCoding(["*"]))));
    await admin.close();

    const owner = await connect(db, { scopes: ["agents:write"] });
    const kept = await owner.callTool({
      name: "update_agent",
      arguments: { id: created.id, codingProfile: { tunnelHosts: ["*", "api.example.com"] } },
    });
    expect(kept.isError, text(kept)).toBeFalsy();
    expect(JSON.parse(text(kept)).codingProfile).toMatchObject({
      tunnelHosts: ["*", "api.example.com"],
      tunnelAnyHostAuthorizedById: "p1",
    });
    const dropped = await owner.callTool({
      name: "update_agent",
      arguments: { id: created.id, codingProfile: { tunnelHosts: ["api.example.com"] } },
    });
    expect(JSON.parse(text(dropped)).codingProfile).toMatchObject({
      tunnelHosts: ["api.example.com"],
      tunnelAnyHostAuthorizedById: null,
      tunnelAnyHostAuthorizedAt: null,
    });
    const readded = await owner.callTool({
      name: "update_agent",
      arguments: { id: created.id, codingProfile: { tunnelHosts: ["*"] } },
    });
    expect(readded.isError).toBe(true);
    expect(text(readded)).toMatch(/agents:admin/);
    await owner.close();
  });

  it("update_agent leaves stored hosts above a lowered ceiling alone on unrelated edits, with a warning", async () => {
    ceiling("pattern");
    const db = fakeDb();
    const client = await connect(db);
    const created = JSON.parse(text(await client.callTool(createCoding(["*.example.com", "api.example.org"]))));
    ceiling("exact");
    const edited = await client.callTool({ name: "update_agent", arguments: { id: created.id, systemPrompt: "y" } });
    expect(edited.isError, text(edited)).toBeFalsy();
    const body = JSON.parse(text(edited));
    expect(body.codingProfile.tunnelHosts).toEqual(["*.example.com", "api.example.org"]);
    expect(body.warnings.join(" ")).toMatch(/1 of codingProfile.tunnelHosts is above this server's ceiling/);
    // A change to the list is held to the ceiling now.
    const changed = await client.callTool({
      name: "update_agent",
      arguments: { id: created.id, codingProfile: { tunnelHosts: ["*.example.com"] } },
    });
    expect(changed.isError).toBe(true);
    expect(text(changed)).toMatch(/tunnel_hosts_invalid/);
    await client.close();
  });

  it("describes tunnelHosts in the tool schema", async () => {
    const { profileJsonSchema } = await import("./agents.js");
    const property = (profileJsonSchema.properties as Record<string, { description?: string; maxItems?: number }>)
      .tunnelHosts;
    expect(property.description).toMatch(/^Up to 50 hosts/);
    expect(property.description).toMatch(/CODING_TUNNEL_AGENT_HOSTS/);
    expect(property.description).toMatch(/tunnel_hosts_invalid/);
  });
});
