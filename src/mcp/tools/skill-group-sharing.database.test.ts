/**
 * Skills and solution groups are shareable like MCP servers: read/use/write (skills) and read/write
 * (solution groups) to a person or a Team, everyone capped at use / read, revoking detaches a skill from
 * an agent whose owner lost use. Against real PostgreSQL. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal, Team } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { addMember, createTeam, type TeamActor } from "../../core/teams/teams.js";
import { resolveStanding } from "../../core/teams/standing.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerGrantTools } from "./grants.js";
import { registerSkillTools } from "./skills.js";
import { registerSolutionGroupTools } from "./solution-groups.js";

const db = createPrismaClient();
const s = randomUUID().slice(0, 8);
const principalIds: string[] = [];
const teamIds: string[] = [];

async function principal(label: string): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `sg-${label}-${s}` } });
  principalIds.push(p.id);
  return p;
}

async function team(label: string, member: Principal): Promise<Team> {
  const admin: TeamActor = { principalId: member.id, roles: new Set(["admin"]) };
  const created = await createTeam(db, admin, { name: `sg-${label}-${s}` });
  teamIds.push(created.id);
  principalIds.push(created.principalId);
  await addMember(db, admin, created.id, member.id).catch(() => undefined);
  return created;
}

async function connect(who: Principal) {
  const standing = await resolveStanding(db, who.id);
  const providers = {} as McpProviders;
  const canonicalUri = "https://host/mcp";
  const ctx: McpRequestContext = {
    principal: who,
    scopes: new Set(["wardby:write", "agents:read", "agents:write", "tools:write"]),
    roles: [...standing.roles],
    actsFor: standing.actsFor,
    teamIds: standing.teamIds,
    canonicalUri,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  };
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
  mcp.setFixedContext(ctx);
  registerGrantTools(mcp);
  registerSkillTools(mcp);
  registerSolutionGroupTools(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  return async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: Boolean(r.isError), text: r.content[0].text };
  };
}

const skill = (ownerId: string, name: string) =>
  db.skill.create({
    data: { ownerId, name: `${name}-${s}`, sourceUrl: "https://github.com/o/r", commitSha: "a".repeat(40), files: [] },
  });

describe.skipIf(!process.env.DATABASE_URL)("sharing skills and solution groups (database)", () => {
  afterAll(async () => {
    await db.resourceGrant.deleteMany({ where: { granteeKey: { in: principalIds.map((id) => `principal:${id}`) } } });
    await db.resourceGrant.deleteMany({ where: { grantedById: { in: principalIds } } });
    await db.agent.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.skill.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.solutionGroup.deleteMany({ where: { ownerId: { in: principalIds } } });
    await db.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
    await db.team.deleteMany({ where: { id: { in: teamIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("a skill is invisible until granted; a team grant lets its members read it; everyone is capped at use", async () => {
    const owner = await principal("owner");
    const member = await principal("member");
    const stranger = await principal("stranger");
    const t = await team("b", member);
    const row = await skill(owner.id, "sk");
    const asOwner = await connect(owner);
    const asMember = await connect(member);
    const asStranger = await connect(stranger);

    expect((await asMember("get_skill", { id: row.id })).text).toMatch(/not found/);
    const granted = await asOwner("grant_access", {
      resourceType: "skill",
      resourceId: row.id,
      grantee: { principalId: t.principalId },
      level: "read",
    });
    expect(granted.isError).toBe(false);
    expect((await asMember("get_skill", { id: row.id })).isError).toBe(false);
    expect((await asMember("list_skills", {})).text).toContain(row.id);
    expect((await asStranger("get_skill", { id: row.id })).text).toMatch(/not found/);
    // read does not let a grantee delete or re-grant
    expect((await asMember("delete_skill", { id: row.id })).text).toMatch(/needs its owner/);
    expect(
      (await asMember("grant_access", { resourceType: "skill", resourceId: row.id, grantee: "everyone", level: "use" }))
        .isError,
    ).toBe(true);

    const tooHigh = await asOwner("grant_access", {
      resourceType: "skill",
      resourceId: row.id,
      grantee: "everyone",
      level: "write",
    });
    expect(tooHigh.text).toMatch(/at most use/);
    expect(
      (await asOwner("grant_access", { resourceType: "skill", resourceId: row.id, grantee: "everyone", level: "use" }))
        .isError,
    ).toBe(false);
    expect((await asStranger("get_skill", { id: row.id })).isError).toBe(false);
    expect((await asOwner("list_access", { resourceType: "skill", resourceId: row.id })).text).toContain("everyone");
  });

  it("revoking use detaches the skill from an agent whose owner lost it; deleting removes the grants", async () => {
    const owner = await principal("o2");
    const other = await principal("other2");
    const row = await skill(owner.id, "sk2");
    const agent = await db.agent.create({
      data: { name: `sg-a-${s}`, systemPrompt: "p", model: "gpt-5.6-luna", budgetUsd: 1, ownerId: other.id },
    });
    await db.agentSkill.create({
      data: { agentId: agent.id, skillId: row.id, skillNames: ["x"], attachedById: other.id },
    });
    const asOwner = await connect(owner);
    const grant = { resourceType: "skill", resourceId: row.id, grantee: { principalId: other.id } };
    await asOwner("grant_access", { ...grant, level: "use" });
    expect(await db.agentSkill.count({ where: { skillId: row.id } })).toBe(1);
    // lowering to read removes it
    const lowered = await asOwner("grant_access", { ...grant, level: "read" });
    expect(lowered.text).toContain("attachmentsRemoved");
    expect(await db.agentSkill.count({ where: { skillId: row.id } })).toBe(0);
    expect((await asOwner("delete_skill", { id: row.id })).isError).toBe(false);
    expect(await db.resourceGrant.count({ where: { resourceType: "skill", resourceId: row.id } })).toBe(0);
  });

  it("a solution group shared read cannot be edited; write can edit but not give it away", async () => {
    const owner = await principal("o3");
    const reader = await principal("reader");
    const writer = await principal("writer");
    const asOwner = await connect(owner);
    const asReader = await connect(reader);
    const asWriter = await connect(writer);
    const group = JSON.parse((await asOwner("create_solution_group", { name: `grp-${s}` })).text) as { id: string };
    const share = (who: Principal, level: string) =>
      asOwner("grant_access", {
        resourceType: "solution_group",
        resourceId: group.id,
        grantee: { principalId: who.id },
        level,
      });

    expect((await asReader("get_solution_group", { id: group.id })).text).toMatch(/not found/);
    await share(reader, "read");
    await share(writer, "write");
    expect((await asReader("get_solution_group", { id: group.id })).isError).toBe(false);
    expect((await asReader("update_solution_group", { id: group.id, name: `x-${s}` })).text).toMatch(/needs write/);
    expect((await asWriter("update_solution_group", { id: group.id, name: `y-${s}` })).isError).toBe(false);
    expect((await asWriter("update_solution_group", { id: group.id, ownerId: writer.id })).text).toMatch(
      /needs its owner/,
    );
    expect((await asWriter("delete_solution_group", { id: group.id })).text).toMatch(/needs its owner/);
    expect(
      (
        await asOwner("grant_access", {
          resourceType: "solution_group",
          resourceId: group.id,
          grantee: "everyone",
          level: "write",
        })
      ).text,
    ).toMatch(/at most read/);
    expect((await asOwner("delete_solution_group", { id: group.id })).isError).toBe(false);
    expect(await db.resourceGrant.count({ where: { resourceType: "solution_group", resourceId: group.id } })).toBe(0);
  });

  it("an owner-less solution group is no longer readable by everyone", async () => {
    const member = await principal("ol-member");
    const asMember = await connect(member);
    const group = await db.solutionGroup.create({ data: { name: `ol-${s}` } });
    expect((await asMember("get_solution_group", { id: group.id })).text).toMatch(/not found/);
    expect((await asMember("list_solution_groups", {})).text).not.toContain(group.id);
    await db.solutionGroup.delete({ where: { id: group.id } });
  });
});
