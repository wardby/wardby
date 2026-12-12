/**
 * Document sets over MCP (#739) against real PostgreSQL: create_document with set, add_to_set and remove_from_set.
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { getReviewView } from "../../core/documents/review.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerDocumentTools } from "./documents.js";

describe.skipIf(!process.env.DATABASE_URL)("document set MCP tools (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let owner: Principal;
  let other: Principal;
  let routerA: string;
  let routerB: string;
  let writerAgent: string;
  const items: string[] = [];

  async function connect(p: Principal) {
    const providers = { secrets: cipher, executor: {} } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      scopes: new Set(["documents:read", "documents:write"]),
      roles: [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerDocumentTools(mcp);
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

  const agent = (name: string, data: Record<string, unknown> = {}) =>
    db.agent
      .create({
        data: { name: `${name}-${s}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner.id, ...data },
      })
      .then((a) => a.id);
  const issue = async (key: string) => {
    const w = await db.workItem.create({ data: { provider: "jira", key: `${key}-${s}`, scopeKey: "SET" } });
    items.push(w.id);
    return w.id;
  };
  const link = (workItemId: string, target: { setId: string } | { documentId: string }) =>
    db.workIssueLink.create({ data: { workItemId, ...target, source: "person" } });
  const liveLinks = (target: { setId: string } | { documentId: string }) =>
    db.workIssueLink
      .findMany({ where: { ...target, detachedAt: null }, select: { workItemId: true } })
      .then((rows) => rows.map((r) => r.workItemId).sort());

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `docset-owner-${s}` } });
    other = await db.principal.create({ data: { subject: `docset-other-${s}` } });
    routerA = await agent("docset-router-a", { router: true });
    routerB = await agent("docset-router-b", { router: true });
    writerAgent = await agent("docset-writer", { kind: "native" });
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: { in: [owner.id, other.id] } } });
    await db.documentSet.deleteMany({ where: { ownerId: { in: [owner.id, other.id] } } });
    await db.workItem.deleteMany({ where: { id: { in: items } } });
    await db.agent.deleteMany({ where: { ownerId: owner.id } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, other.id] } } });
    await db.$disconnect();
  });

  const create = async (call: Awaited<ReturnType<typeof connect>>, title: string, extra: object = {}) => {
    const r = await call("create_document", { title, markdown: `# ${title}`, ...extra });
    expect(r.isError, r.text).toBe(false);
    return r.json as { documentId: string; set?: { id: string; name: string; created: boolean } | null };
  };

  it("create_document with a new name starts an owner's set; the same name joins it, as does its id", async () => {
    const call = await connect(owner);
    const name = `ticket-${s}`;
    const a = await create(call, "Problem", { set: name });
    expect(a.set).toMatchObject({ name, created: true });
    const b = await create(call, "Research", { set: name, option: "research-a" });
    expect(b.set).toEqual({ id: a.set!.id, name, created: false });
    const c = await create(call, "Design", { set: a.set!.id });
    expect(c.set?.id).toBe(a.set!.id);
    const set = await db.documentSet.findUniqueOrThrow({
      where: { id: a.set!.id },
      include: { documents: { select: { id: true, option: true } } },
    });
    expect(set).toMatchObject({ agentId: null, ownerId: owner.id, ownedName: name, createdByRunId: null });
    expect(set.documents.map((d) => d.id).sort()).toEqual([a.documentId, b.documentId, c.documentId].sort());
    expect(set.documents.find((d) => d.id === b.documentId)?.option).toBe("research-a");
    // The set shows in list_documents like an agent's.
    const listed = await call("list_documents", { ownedOnly: true });
    expect(JSON.stringify(listed.json)).toContain(a.set!.id);
  });

  it("create_document partOf makes the new document an option of an overview in the same set", async () => {
    const call = await connect(owner);
    const name = `directions-${s}`;
    const overview = await create(call, "Directions", { set: name });
    const option = await create(call, "Direction A", { set: name, option: "direction-a", partOf: overview.documentId });
    expect(option).toMatchObject({ partOf: overview.documentId });
    expect((await db.document.findUniqueOrThrow({ where: { id: option.documentId } })).partOfId).toBe(
      overview.documentId,
    );

    const refused = async (extra: object) => {
      const before = await db.document.count({ where: { ownerId: owner.id } });
      const r = await call("create_document", { title: "Nope", markdown: "# Nope", ...extra });
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/^document_part_of_invalid/);
      // Nothing was created.
      expect(await db.document.count({ where: { ownerId: owner.id } })).toBe(before);
    };
    // The overview is in another set, is itself an option, is archived, does not exist, or no set is given.
    const elsewhere = await create(call, "Elsewhere", { set: `other-${s}` });
    await refused({ set: name, partOf: elsewhere.documentId });
    await refused({ set: name, partOf: option.documentId });
    await refused({ set: name, partOf: "no-such-document" });
    await refused({ partOf: overview.documentId });
    await db.document.update({ where: { id: overview.documentId }, data: { reviewState: "archived" } });
    await refused({ set: name, partOf: overview.documentId });
  });

  it("names are per owner: another owner's same name starts their own set", async () => {
    const name = `shared-name-${s}`;
    const mine = await create(await connect(owner), "Mine", { set: name });
    const theirs = await create(await connect(other), "Theirs", { set: name });
    expect(theirs.set?.id).not.toBe(mine.set?.id);
    expect(theirs.set?.created).toBe(true);
  });

  it("create_document refuses another owner's set by id, and option without set", async () => {
    const mine = await create(await connect(owner), "Owner's", { set: `private-${s}` });
    const theirCall = await connect(other);
    const refused = await theirCall("create_document", { title: "x", markdown: "x", set: mine.set!.id });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/document_set_not_found/);
    const lone = await theirCall("create_document", { title: "x", markdown: "x", option: "a" });
    expect(lone.text).toMatch(/document_set_invalid/);
  });

  it("add_to_set starts a set from existing documents and moves their issue links onto it, merged", async () => {
    const call = await connect(owner);
    const one = await create(call, "One");
    const two = await create(call, "Two");
    const [i1, i2, i3] = [await issue("A1"), await issue("A2"), await issue("A3")];
    await link(i1, { documentId: one.documentId });
    await link(i2, { documentId: one.documentId });
    await link(i2, { documentId: two.documentId });
    await link(i3, { documentId: two.documentId });
    const r = await call("add_to_set", { documentIds: [one.documentId, two.documentId], set: `from-docs-${s}` });
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toMatchObject({ set: { created: true }, issuesMoved: 3, routerAgentId: null });
    expect(r.json.joined.sort()).toEqual([one.documentId, two.documentId].sort());
    const setId = r.json.set.id;
    expect(await liveLinks({ setId })).toEqual([i1, i2, i3].sort());
    expect(await liveLinks({ documentId: one.documentId })).toEqual([]);
    expect(await liveLinks({ documentId: two.documentId })).toEqual([]);
    // Adding again changes nothing.
    const again = await call("add_to_set", { documentIds: [one.documentId], set: setId });
    expect(again.json).toMatchObject({ joined: [], issuesMoved: 0 });
  });

  it("add_to_set refuses documents of different owners, and is all or nothing", async () => {
    const mine = await create(await connect(owner), "Mine");
    const theirs = await create(await connect(other), "Theirs");
    // The other owner shares write with the owner, so access is not what refuses it.
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: theirs.documentId,
        granteeKind: "principal",
        granteePrincipalId: owner.id,
        granteeKey: `principal:${owner.id}`,
        level: "write",
      },
    });
    const r = await (
      await connect(owner)
    )("add_to_set", { documentIds: [mine.documentId, theirs.documentId], set: `mixed-${s}` });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/document_set_owner_mismatch/);
    const rows = await db.document.findMany({
      where: { id: { in: [mine.documentId, theirs.documentId] } },
      select: { setId: true },
    });
    expect(rows.every((d) => d.setId === null)).toBe(true);
    expect(await db.documentSet.count({ where: { ownedName: `mixed-${s}` } })).toBe(0);
  });

  it("add_to_set refuses a document whose own router differs unless clearRouter, and never drops it silently", async () => {
    const call = await connect(owner);
    const routed = await create(call, "Routed");
    await db.document.update({ where: { id: routed.documentId }, data: { routerAgentId: routerB } });
    const set = await create(call, "Lead", { set: `routed-${s}`, routerAgentId: routerA });
    expect(await db.documentSet.findUnique({ where: { id: set.set!.id } })).toMatchObject({ routerAgentId: routerA });
    const refused = await call("add_to_set", { documentIds: [routed.documentId], set: set.set!.id });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/document_set_router_conflict/);
    expect(await db.document.findUnique({ where: { id: routed.documentId } })).toMatchObject({
      setId: null,
      routerAgentId: routerB,
    });
    const cleared = await call("add_to_set", { documentIds: [routed.documentId], set: set.set!.id, clearRouter: true });
    expect(cleared.isError, cleared.text).toBe(false);
    expect(cleared.json).toMatchObject({ routerAgentId: routerA, clearedRouters: [routed.documentId] });
    expect(await db.document.findUnique({ where: { id: routed.documentId } })).toMatchObject({
      setId: set.set!.id,
      routerAgentId: null,
    });
    // A different router for a set that has one is refused too.
    const other = await call("add_to_set", {
      documentIds: [routed.documentId],
      set: set.set!.id,
      routerAgentId: routerB,
    });
    expect(other.text).toMatch(/document_set_router_conflict/);
  });

  it("a set with no router routes through the acting document's writer (the per-document fallback)", async () => {
    await db.agent.update({ where: { id: writerAgent }, data: { reviewRouterId: routerA } });
    const call = await connect(owner);
    const made = await create(call, "Written", { set: `fallback-${s}` });
    await db.document.update({ where: { id: made.documentId }, data: { agentId: writerAgent } });
    const view = await getReviewView(db, made.documentId, { kind: "principal", principalId: owner.id }, cipher);
    expect(view.routing?.router?.id).toBe(routerA);
  });

  it("refuses plan sets, decided documents, approved sets and documents in another set", async () => {
    const call = await connect(owner);
    const planner = await agent("docset-planner", { kind: "native" });
    const planDocSet = await db.documentSet.create({ data: { agentId: planner, ownerId: owner.id } });
    await db.planSet.create({
      data: {
        agentId: planner,
        repository: "acme/plans",
        number: 1,
        store: "repo",
        createdByRunId: `run-${s}`,
        setId: planDocSet.id,
      },
    });
    // A plan document of that set, so the person can write the set (and the refusal is the plan rule, not access).
    const planDoc = await create(call, "plan.md");
    await db.document.update({ where: { id: planDoc.documentId }, data: { setId: planDocSet.id } });
    const lone = await create(call, "Lone");
    const r1 = await call("add_to_set", { documentIds: [lone.documentId], set: planDocSet.id });
    expect(r1.text).toMatch(/document_set_plan/);

    const approved = await create(call, "Approved");
    await db.document.update({ where: { id: approved.documentId }, data: { reviewState: "approved" } });
    const r2 = await call("add_to_set", { documentIds: [approved.documentId], set: `decided-${s}` });
    expect(r2.text).toMatch(/document_locked/);

    const target = await create(call, "In approved set", { set: `approved-set-${s}` });
    await db.documentSet.update({ where: { id: target.set!.id }, data: { approvedAt: new Date() } });
    const r3 = await call("add_to_set", { documentIds: [lone.documentId], set: target.set!.id });
    expect(r3.text).toMatch(/document_set_approved/);

    const elsewhere = await create(call, "Elsewhere", { set: `first-${s}` });
    const r4 = await call("add_to_set", { documentIds: [elsewhere.documentId], set: `second-${s}` });
    expect(r4.text).toMatch(/document_in_other_set/);
  });

  it("remove_from_set: the document gets copies of the set's issue links, no router; an emptied set is deleted", async () => {
    const call = await connect(owner);
    const name = `leave-${s}`;
    const a = await create(call, "Stays", { set: name, routerAgentId: routerA });
    const b = await create(call, "Leaves", { set: name, option: "b" });
    const [i1, i2] = [await issue("L1"), await issue("L2")];
    await link(i1, { setId: a.set!.id });
    await link(i2, { setId: a.set!.id });
    const r = await call("remove_from_set", { documentId: b.documentId });
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toMatchObject({ setId: a.set!.id, setDeleted: false, issuesCopied: 2 });
    expect(await db.document.findUnique({ where: { id: b.documentId } })).toMatchObject({
      setId: null,
      option: null,
      routerAgentId: null,
    });
    expect(await liveLinks({ documentId: b.documentId })).toEqual([i1, i2].sort());
    expect(await liveLinks({ setId: a.set!.id })).toEqual([i1, i2].sort());

    const notIn = await call("remove_from_set", { documentId: b.documentId });
    expect(notIn.text).toMatch(/document_not_in_set/);
    // Only the owner takes a document out.
    const outsider = await (await connect(other))("remove_from_set", { documentId: a.documentId });
    expect(outsider.isError).toBe(true);

    const last = await call("remove_from_set", { documentId: a.documentId });
    expect(last.json).toMatchObject({ setDeleted: true });
    expect(await db.documentSet.findUnique({ where: { id: a.set!.id } })).toBeNull();
    expect(await liveLinks({ documentId: a.documentId })).toEqual([i1, i2].sort());
  });

  it("a set with no agent gives no agent access to its documents", async () => {
    const call = await connect(owner);
    const made = await create(call, "Quiet", { set: `no-agent-${s}` });
    const { documentAccess } = await import("../../core/documents/access.js");
    const access = await documentAccess(db, made.documentId, { kind: "agent", agentId: writerAgent, runId: "none" });
    expect(access).toBe("none");
  });
});
