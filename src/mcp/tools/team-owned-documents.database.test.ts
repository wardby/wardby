/**
 * Team-owned documents over MCP (#746), against real PostgreSQL: create_document with ownerId, transfer_resource
 * with kind document, and the live team rules a team owner relies on (members act as owner, a removed member loses
 * it at once, routers and writers are checked for the team). Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal, Team } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { principalGranteeKey } from "../../core/grants.js";
import { mentionCandidates } from "../../core/documents/comments.js";
import { resolveRouter } from "../../core/review-routing/lineage.js";
import { createPlanSetFixture } from "../../core/plans/build.test-support.js";
import { addMember, createTeam, deleteTeam, removeMember, type TeamActor } from "../../core/teams/teams.js";
import { resolveStanding } from "../../core/teams/standing.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerDocumentTools } from "./documents.js";
import { registerTransferResourceTool } from "./transfer-resource.js";

describe.skipIf(!process.env.DATABASE_URL)("team-owned documents over MCP (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const principalIds: string[] = [];
  const teamIds: string[] = [];
  const agentIds: string[] = [];
  const admin: TeamActor = { principalId: "", roles: new Set(["admin"]) };
  let alice: Principal; // team member, creates
  let bob: Principal; // team member
  let carol: Principal; // not a member
  let team: Team;
  let otherTeam: Team; // alice is not in it

  async function principal(label: string) {
    const p = await db.principal.create({ data: { subject: `tdoc-${label}-${s}` } });
    principalIds.push(p.id);
    return p;
  }
  async function makeTeam(label: string) {
    const t = await createTeam(db, admin, { name: `tdoc-${label}-${s}` });
    teamIds.push(t.id);
    principalIds.push(t.principalId);
    return t;
  }
  async function agent(ownerId: string, data: Record<string, unknown> = {}) {
    const a = await db.agent.create({
      data: { name: `tdoc-${randomUUID()}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId, ...data },
    });
    agentIds.push(a.id);
    return a.id;
  }
  async function grantAgent(agentId: string, granteePrincipalId: string, level: string) {
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: agentId,
        granteeKind: "principal",
        granteePrincipalId,
        granteeKey: principalGranteeKey(granteePrincipalId),
        level,
      },
    });
  }

  /** A client for `who`, with its standing resolved now, the way each request resolves it. */
  async function connect(who: Principal) {
    const standing = await resolveStanding(db, who.id);
    const providers = { secrets: cipher, executor: {} } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: who,
      scopes: new Set(["documents:read", "documents:write"]),
      roles: [...standing.roles],
      actsFor: standing.actsFor,
      teamIds: standing.teamIds,
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerDocumentTools(mcp);
    registerTransferResourceTool(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { type: string; text: string }[];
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
  type Call = Awaited<ReturnType<typeof connect>>;

  const create = async (call: Call, title: string, extra: object = {}) => {
    const r = await call("create_document", { title, markdown: `# ${title}`, ...extra });
    expect(r.isError, r.text).toBe(false);
    return r.json as { documentId: string; ownerId: string; set?: { id: string; name: string } | null };
  };
  const ownerOf = async (id: string) => (await db.document.findUniqueOrThrow({ where: { id } })).ownerId;

  beforeAll(async () => {
    admin.principalId = (await principal("admin")).id;
    alice = await principal("alice");
    bob = await principal("bob");
    carol = await principal("carol");
    team = await makeTeam("team");
    otherTeam = await makeTeam("other");
    await addMember(db, admin, team.id, alice.id);
    await addMember(db, admin, team.id, bob.id);
    await addMember(db, admin, otherTeam.id, carol.id);
  });
  afterAll(async () => {
    const owners = principalIds;
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: agentIds } } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principalIds } } });
    await db.document.deleteMany({ where: { ownerId: { in: owners } } });
    await db.documentSet.deleteMany({ where: { ownerId: { in: owners } } });
    await db.planSet.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
    await db.team.deleteMany({ where: { id: { in: teamIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("creates a document for a team; another member reads and manages it as owner", async () => {
    const doc = await create(await connect(alice), "Team plan", { ownerId: team.principalId });
    expect(doc.ownerId).toBe(team.principalId);
    expect(await ownerOf(doc.documentId)).toBe(team.principalId);
    // Version 1 is credited to the person who made it.
    const v1 = await db.documentVersion.findFirstOrThrow({ where: { documentId: doc.documentId, number: 1 } });
    expect(v1.createdById).toBe(alice.id);

    const asBob = await connect(bob);
    expect((await asBob("get_document", { documentId: doc.documentId })).isError).toBe(false);
    const ro = await asBob("set_document_read_only", { documentId: doc.documentId, readOnly: true });
    expect(ro.isError, ro.text).toBe(false);
    const listed = await asBob("list_documents", { ownedOnly: true });
    expect(listed.text).toContain(doc.documentId);
  });

  it("refuses an owner the caller does not act for", async () => {
    const asAlice = await connect(alice);
    for (const ownerId of [otherTeam.principalId, carol.id]) {
      const r = await asAlice("create_document", { title: "x", markdown: "x", ownerId });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/document_owner_invalid/);
    }
  });

  it("a non-member is refused, and a removed member loses access at once", async () => {
    const doc = await create(await connect(alice), "Members only", { ownerId: team.principalId });
    const asCarol = await connect(carol);
    expect((await asCarol("get_document", { documentId: doc.documentId })).text).toMatch(/document_not_found/);

    const dave = await principal("dave");
    await addMember(db, admin, team.id, dave.id);
    expect((await (await connect(dave))("get_document", { documentId: doc.documentId })).isError).toBe(false);
    await removeMember(db, admin, team.id, dave.id);
    expect((await (await connect(dave))("get_document", { documentId: doc.documentId })).text).toMatch(
      /document_not_found/,
    );
  });

  it("offers the owning team's members as people to mention", async () => {
    const doc = await create(await connect(alice), "Mentions", { ownerId: team.principalId });
    const ids = (await mentionCandidates(db, doc.documentId)).map((m) => m.principalId);
    expect(ids).toEqual(expect.arrayContaining([alice.id, bob.id]));
    expect(ids).not.toContain(team.principalId);
    expect(ids).not.toContain(carol.id);
  });

  it("moves a single document to a team, keeping its grants and versions", async () => {
    const asAlice = await connect(alice);
    const doc = await create(asAlice, "Mine first");
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: doc.documentId,
        granteeKind: "principal",
        granteePrincipalId: carol.id,
        granteeKey: principalGranteeKey(carol.id),
        level: "comment",
      },
    });
    const grantsBefore = await db.resourceGrant.count({
      where: { resourceType: "document", resourceId: doc.documentId },
    });
    const moved = await asAlice("transfer_resource", {
      kind: "document",
      id: doc.documentId,
      ownerId: team.principalId,
    });
    expect(moved.isError, moved.text).toBe(false);
    expect(moved.json).toMatchObject({ ownerId: team.principalId, previousOwnerId: alice.id, moved: [doc.documentId] });
    expect(await ownerOf(doc.documentId)).toBe(team.principalId);
    expect(await db.resourceGrant.count({ where: { resourceType: "document", resourceId: doc.documentId } })).toBe(
      grantsBefore,
    );
    // Bob now manages it, and may move it only to himself or a team of his, never to another person.
    const asBob = await connect(bob);
    expect((await asBob("set_document_read_only", { documentId: doc.documentId, readOnly: true })).isError).toBe(false);
    const toAlice = await asBob("transfer_resource", { kind: "document", id: doc.documentId, ownerId: alice.id });
    expect(toAlice.text).toMatch(/document_owner_invalid/);
  });

  it("moves a document in a set with its whole set", async () => {
    const asAlice = await connect(alice);
    const name = `set-${s}`;
    const a = await create(asAlice, "A", { set: name });
    const b = await create(asAlice, "B", { set: name });
    const moved = await asAlice("transfer_resource", { kind: "document", id: a.documentId, ownerId: team.principalId });
    expect(moved.isError, moved.text).toBe(false);
    expect([...moved.json.moved].sort()).toEqual([a.documentId, b.documentId].sort());
    expect(moved.json.setId).toBe(a.set!.id);
    expect(await ownerOf(a.documentId)).toBe(team.principalId);
    expect(await ownerOf(b.documentId)).toBe(team.principalId);
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: a.set!.id } })).ownerId).toBe(team.principalId);
    // The set's name now counts for the team: a member joins it by name.
    const c = await create(await connect(bob), "C", { set: name, ownerId: team.principalId });
    expect(c.set?.id).toBe(a.set!.id);
  });

  it("refuses a move to a set name the new owner already uses", async () => {
    const name = `taken-${s}`;
    await create(await connect(bob), "Team's", { set: name, ownerId: team.principalId });
    const mine = await create(await connect(alice), "Alice's", { set: name });
    const r = await (
      await connect(alice)
    )("transfer_resource", {
      kind: "document",
      id: mine.documentId,
      ownerId: team.principalId,
    });
    expect(r.text).toMatch(/document_transfer_set_name_taken/);
    expect(await ownerOf(mine.documentId)).toBe(alice.id);
  });

  it("refuses a move by a non-member, to a team the caller is not in, and of a plan set", async () => {
    const doc = await create(await connect(alice), "Team doc", { ownerId: team.principalId });
    const byCarol = await (
      await connect(carol)
    )("transfer_resource", {
      kind: "document",
      id: doc.documentId,
      ownerId: otherTeam.principalId,
    });
    expect(byCarol.text).toMatch(/document_not_found/);
    const elsewhere = await (
      await connect(alice)
    )("transfer_resource", {
      kind: "document",
      id: doc.documentId,
      ownerId: otherTeam.principalId,
    });
    expect(elsewhere.text).toMatch(/document_owner_invalid/);

    const planner = await agent(alice.id);
    const plan = await createPlanSetFixture(db, {
      plannerId: planner,
      ownerId: alice.id,
      repository: `acme/plan-${s}`,
      number: 1,
      documents: [{ path: "plan.md", content: "# Plan", version: 1 }],
    });
    const planDoc = plan.documentIds["plan.md"];
    const refused = await (
      await connect(alice)
    )("transfer_resource", {
      kind: "document",
      id: planDoc,
      ownerId: team.principalId,
    });
    expect(refused.text).toMatch(/document_transfer_plan/);
    expect(await ownerOf(planDoc)).toBe(alice.id);
  });

  it("refuses a move that would cut the document off from its writer agent", async () => {
    const asAlice = await connect(alice);
    const writer = await agent(alice.id, {
      kind: "native",
      documentTools: { access: "write", reviewers: [alice.id] },
    });
    const doc = await create(asAlice, "Written", { agentId: writer });
    const r = await asAlice("transfer_resource", { kind: "document", id: doc.documentId, ownerId: team.principalId });
    expect(r.text).toMatch(/document_transfer_agent_unavailable/);
    expect(await ownerOf(doc.documentId)).toBe(alice.id);
    // Once the team may run the writer, the move goes through.
    await grantAgent(writer, team.principalId, "execute");
    const ok = await asAlice("transfer_resource", { kind: "document", id: doc.documentId, ownerId: team.principalId });
    expect(ok.isError, ok.text).toBe(false);
  });

  it("a team's document routes to a team router; a member's own router is refused for it", async () => {
    const asAlice = await connect(alice);
    const teamRouter = await agent(team.principalId, { router: true });
    const alicesRouter = await agent(alice.id, { router: true });
    const doc = await create(asAlice, "Routed", { ownerId: team.principalId });

    const own = await asAlice("link_document", { documentId: doc.documentId, routerAgentId: alicesRouter });
    expect(own.text).toMatch(/review_router_invalid/);
    const linked = await asAlice("link_document", { documentId: doc.documentId, routerAgentId: teamRouter });
    expect(linked.isError, linked.text).toBe(false);

    const target = { routerAgentId: teamRouter, writerAgentId: null, ownerId: team.principalId, recordedByRunId: null };
    expect(await resolveRouter(db, target)).toBe(teamRouter);
    // Alice's own router would not route for the team, so it is refused rather than quietly dropped.
    expect(await resolveRouter(db, { ...target, routerAgentId: alicesRouter })).toBeNull();
  });

  it("a team that owns documents is not deleted, and says why", async () => {
    const t = await makeTeam("del");
    await addMember(db, admin, t.id, alice.id);
    const doc = await create(await connect(alice), "Keeps the team", { ownerId: t.principalId });
    await expect(deleteTeam(db, admin, t.id)).rejects.toThrow(/1 documents/);
    await (
      await connect(alice)
    )("transfer_resource", { kind: "document", id: doc.documentId, ownerId: alice.id });
    await removeMember(db, admin, t.id, alice.id);
    await deleteTeam(db, admin, t.id);
    teamIds.splice(teamIds.indexOf(t.id), 1);
    principalIds.splice(principalIds.indexOf(t.principalId), 1);
  });
});
