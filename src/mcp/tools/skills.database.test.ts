import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerAgentTools } from "./agents.js";
import { registerSkillTools } from "./skills.js";

const CANONICAL = "https://wardby.example/mcp";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SOURCE = "https://github.com/acme/skills";
const OKF_BODY = "# okf\nSECRET-LOOKING-BODY-123";

/** The GitHub tree API and raw content for a repo with two skills. */
const github = (async (input: Parameters<typeof fetch>[0]) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://api.github.com/repos/acme/skills/git/trees/")) {
    return Response.json({
      truncated: false,
      tree: [
        { path: "skills/okf/SKILL.md", type: "blob", mode: "100644", size: OKF_BODY.length },
        { path: "skills/validate/SKILL.md", type: "blob", mode: "100644", size: 10 },
      ],
    });
  }
  if (url.startsWith("https://api.github.com/")) return new Response("nope", { status: 404 });
  if (url.endsWith("skills/okf/SKILL.md")) return new Response(OKF_BODY);
  if (url.endsWith("skills/validate/SKILL.md")) return new Response("# validate");
  return new Response("missing", { status: 404 });
}) as typeof fetch;

const db = createPrismaClient();
const principalIds: string[] = [];
const agentIds: string[] = [];

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `skills-${randomUUID()}` } });
  principalIds.push(p.id);
  return p;
}

async function agent(
  p: Principal,
  kind: "native" | "coding" = "coding",
  provider: "codex" | "claude-code" = "claude-code",
  profile: { claudeBareMode?: boolean; workflowName?: string; gitHistoryDepth?: number } = { claudeBareMode: false },
) {
  const row = await db.agent.create({
    data: {
      name: `skill-agent-${randomUUID()}`,
      systemPrompt: "x",
      model: "gpt-5.6-luna",
      budgetUsd: 1,
      ownerId: p.id,
      kind,
      ...(kind === "coding"
        ? {
            codingProfile: {
              create: { provider, repository: "your-org/your-repo", protectedPaths: [], ...profile },
            },
          }
        : {}),
    },
  });
  agentIds.push(row.id);
  return row;
}

type Call = (name: string, a?: Record<string, unknown>) => Promise<{ isError: boolean; text: string }>;

async function connect(p: Principal, fetchImpl: typeof fetch = github): Promise<Call> {
  const providers = {} as unknown as McpProviders;
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL } });
  const ctx: McpRequestContext = {
    principal: p,
    scopes: new Set(["tools:write", "agents:read", "agents:write"]),
    roles: [],
    canonicalUri: CANONICAL,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
  mcp.setFixedContext(ctx);
  registerSkillTools(mcp, { fetchImpl });
  registerAgentTools(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return async (name, a = {}) => {
    const result = (await client.callTool({ name, arguments: a })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    return { isError: Boolean(result.isError), text: result.content[0].text };
  };
}

const ok = (r: { isError: boolean; text: string }) => {
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text);
};

async function register(call: Call, name = "okf") {
  return ok(await call("register_skill", { name, url: SOURCE, commitSha: SHA })) as {
    id: string;
    skillNames: string[];
  };
}

afterAll(async () => {
  await db.agent.deleteMany({ where: { id: { in: agentIds } } });
  await db.skill.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.principal.deleteMany({ where: { id: { in: principalIds } } });
  await db.$disconnect();
});

describe.skipIf(!process.env.DATABASE_URL)("skill tools (PostgreSQL)", () => {
  it("register_skill saves the snapshot and list_skills shows names without content", async () => {
    const call = await connect(await principal());
    const skill = await register(call);
    expect(skill.skillNames).toEqual(["okf", "validate"]);
    const listed = ok(await call("list_skills"));
    expect(listed.skills).toHaveLength(1);
    expect(listed.skills[0]).toMatchObject({
      id: skill.id,
      name: "okf",
      commitSha: SHA,
      skillNames: ["okf", "validate"],
    });
    expect(JSON.stringify(listed)).not.toContain("SECRET-LOOKING-BODY");
    const row = await db.skill.findUniqueOrThrow({ where: { id: skill.id } });
    expect(row.files).toEqual([
      { name: "okf", content: OKF_BODY },
      { name: "validate", content: "# validate" },
    ]);
  });

  it("get_skill returns the content to the owner", async () => {
    const call = await connect(await principal());
    const { id } = await register(call);
    expect(JSON.stringify(ok(await call("get_skill", { id })))).toContain("SECRET-LOOKING-BODY-123");
  });

  it("register_skill refuses a name the owner already has with 409", async () => {
    const call = await connect(await principal());
    await register(call);
    const again = await call("register_skill", { name: "okf", url: SOURCE, commitSha: SHA });
    expect(again.isError).toBe(true);
    expect(again.text).toContain("already have a skill named");
  });

  it("register_skill refuses a bad source and saves nothing", async () => {
    const p = await principal();
    const call = await connect(p);
    for (const args of [
      { name: "x", url: "https://gitlab.com/acme/skills", commitSha: SHA },
      { name: "x", url: SOURCE, commitSha: "main" },
      { name: "Bad Name", url: SOURCE, commitSha: SHA },
    ]) {
      expect((await call("register_skill", args)).isError).toBe(true);
    }
    const unreachable = await connect(p, async () => new Response("no", { status: 404 }));
    const result = await unreachable("register_skill", { name: "x", url: SOURCE, commitSha: SHA });
    expect(result.isError).toBe(true);
    expect(await db.skill.count({ where: { ownerId: p.id } })).toBe(0);
  });

  it("attach_skill defaults to every skill, and get_agent shows names but not content", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    ok(await call("attach_skill", { agentId: a.id, skillId: id }));
    const got = await call("get_agent", { id: a.id });
    const text = got.text;
    expect(JSON.parse(text).skills).toEqual([{ skillId: id, name: "okf", skillNames: ["okf", "validate"] }]);
    expect(text).not.toContain("SECRET-LOOKING-BODY");
  });

  it("attach_skill with skillNames limits the set and re-attaching replaces it", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    ok(await call("attach_skill", { agentId: a.id, skillId: id, skillNames: ["okf"] }));
    ok(await call("attach_skill", { agentId: a.id, skillId: id, skillNames: ["validate"] }));
    const row = await db.agentSkill.findUniqueOrThrow({ where: { agentId_skillId: { agentId: a.id, skillId: id } } });
    expect(row.skillNames).toEqual(["validate"]);
  });

  it("attach_skill refuses an unknown skill name", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    const result = await call("attach_skill", { agentId: a.id, skillId: id, skillNames: ["nope"] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("nope");
  });

  it("attach_skill refuses a Codex agent and a native agent", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const codex = await call("attach_skill", { agentId: (await agent(p, "coding", "codex")).id, skillId: id });
    expect(codex.isError).toBe(true);
    expect(codex.text).toContain("Claude Code");
    const native = await call("attach_skill", { agentId: (await agent(p, "native")).id, skillId: id });
    expect(native.isError).toBe(true);
    expect(native.text).toContain("Claude Code");
  });

  it("attach_skill refuses a bare-mode agent, where a skill's body would never reach the model", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const bare = await agent(p, "coding", "claude-code", { claudeBareMode: true });
    const result = await call("attach_skill", { agentId: bare.id, skillId: id });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("claudeBareMode");
    expect(await db.agentSkill.count({ where: { agentId: bare.id } })).toBe(0);
  });

  it("attach_skill accepts a bare-mode agent that runs a workflow, which is always native", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const workflow = await agent(p, "coding", "claude-code", {
      claudeBareMode: true,
      workflowName: "fix-bug",
      gitHistoryDepth: 1,
    });
    ok(await call("attach_skill", { agentId: workflow.id, skillId: id }));
  });

  it("another owner can neither see, get, attach nor delete a skill", async () => {
    const owner = await principal();
    const { id } = await register(await connect(owner));
    const other = await principal();
    const call = await connect(other);
    expect(ok(await call("list_skills")).skills).toEqual([]);
    expect((await call("get_skill", { id })).isError).toBe(true);
    expect((await call("delete_skill", { id })).isError).toBe(true);
    const theirs = await agent(other);
    expect((await call("attach_skill", { agentId: theirs.id, skillId: id })).isError).toBe(true);
  });

  it("detach_skill removes the attachment and delete_skill removes the skill and its attachments", async () => {
    const p = await principal();
    const call = await connect(p);
    const { id } = await register(call);
    const a = await agent(p);
    ok(await call("attach_skill", { agentId: a.id, skillId: id }));
    expect(ok(await call("detach_skill", { agentId: a.id, skillId: id }))).toEqual({ detached: true });
    expect(ok(await call("detach_skill", { agentId: a.id, skillId: id }))).toEqual({ detached: false });
    ok(await call("attach_skill", { agentId: a.id, skillId: id }));
    ok(await call("delete_skill", { id }));
    expect(await db.skill.count({ where: { id } })).toBe(0);
    expect(await db.agentSkill.count({ where: { agentId: a.id } })).toBe(0);
  });
});
