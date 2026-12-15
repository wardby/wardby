/**
 * The Claude Code plugin's Markdown sync (plugins/claude-code/hooks/doc-sync/) makes its Wardby calls through
 * `remoteOf(call)`. The plugin's own tests answer those calls with a fake server, so they only prove the plugin
 * agrees with the fake. Here the same `remoteOf` runs against the real MCP tools on real PostgreSQL, with `call`
 * built as register.tsx builds it (parseResult over the tool result). When a test here disagrees with the fake
 * `wardby()` in plugins/claude-code/tests/doc-sync.test.tsx, change the fake. Fake values only. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal, Team } from "#prisma";
import { createPrismaClient } from "../core/db.js";
import { addMember, createTeam, type TeamActor } from "../core/teams/teams.js";
import { resolveStanding } from "../core/teams/standing.js";
import type { McpProviders, McpRequestContext } from "../mcp/context.js";
import { buildMcpServer } from "../mcp/server.js";
import { registerAgentTools } from "../mcp/tools/agents.js";
import { registerDocumentTools } from "../mcp/tools/documents.js";
import { registerTransferResourceTool } from "../mcp/tools/transfer-resource.js";
import { registerTeamTools } from "../mcp/tools/teams.js";
import { registerWorkTools } from "../mcp/tools/work.js";
import { registerWhoamiTool } from "../mcp/tools/whoami.js";
import { parseResult } from "../../plugins/claude-code/hooks/doc-sync/mcp-result.js";
import { RemoteError, remoteOf, type Call } from "../../plugins/claude-code/hooks/doc-sync/remote.js";
import { lockOf } from "../../plugins/claude-code/hooks/doc-sync/state.js";

describe.skipIf(!process.env.DATABASE_URL)("the doc sync's Wardby calls against the real server (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const ORIGIN = "https://wardby.example";
  const PROMPT = `FAKE-SYSTEM-PROMPT-${s}`;
  const principalIds: string[] = [];
  const teamIds: string[] = [];
  let me: Principal;
  let outsider: Principal;
  let team: Team;
  let foreignTeam: Team;
  let writerOfTeam: string;
  let writerOfMine: string;
  let readerOfTeam: string;

  const admin = (p: Principal): TeamActor => ({ principalId: p.id, roles: new Set(["admin"]) });

  async function connect(who: Principal) {
    const standing = await resolveStanding(db, who.id);
    const providers = { secrets: cipher, executor: {} } as unknown as McpProviders;
    const canonicalUri = `${ORIGIN}/mcp`;
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: who,
      scopes: new Set(["agents:read", "documents:read", "documents:write"]),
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
    registerWhoamiTool(mcp);
    registerTeamTools(mcp);
    registerAgentTools(mcp);
    registerDocumentTools(mcp);
    registerWorkTools(mcp);
    registerTransferResourceTool(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    // What register.tsx hands the doc sync: the tool's result, parsed as it parses a $.mcp.call result.
    const call: Call = async (tool, args) =>
      parseResult(tool, (await client.callTool({ name: tool, arguments: args })) as Parameters<typeof parseResult>[1]);
    return { remote: remoteOf(call), call };
  }

  /** A native agent that may write documents (documentTools write), by default; `data` overrides the row. */
  const agent = (name: string, ownerId: string, data: Record<string, unknown> = {}) =>
    db.agent
      .create({
        data: {
          name: `${name}-${s}`,
          systemPrompt: PROMPT,
          model: "m",
          budgetUsd: 1,
          ownerId,
          documentTools: { access: "write", reviewers: [ownerId] },
          ...data,
        },
      })
      .then((a) => a.id);

  beforeAll(async () => {
    me = await db.principal.create({ data: { subject: `dsr-me-${s}` } });
    outsider = await db.principal.create({ data: { subject: `dsr-outsider-${s}` } });
    principalIds.push(me.id, outsider.id);
    team = await createTeam(db, admin(me), { name: `dsr-team-${s}` });
    foreignTeam = await createTeam(db, admin(outsider), { name: `dsr-foreign-${s}` });
    teamIds.push(team.id, foreignTeam.id);
    principalIds.push(team.principalId, foreignTeam.principalId);
    await addMember(db, admin(me), team.id, me.id);
    await addMember(db, admin(outsider), foreignTeam.id, outsider.id);
    // A person's Personal team is backed by the person's own principal.
    const personal = await db.team.create({
      data: { name: `personal:dsr-me-${s}`, principalId: me.id, personal: true },
    });
    await db.teamMember.create({ data: { teamId: personal.id, principalId: me.id } });
    teamIds.push(personal.id);
    // The team owns this writer agent and the person can run it through the team; the person owns the other.
    writerOfTeam = await agent("dsr-writer-team", team.principalId);
    writerOfMine = await agent("dsr-writer-mine", me.id);
    // Not writer agents the person can use: one that only reads, a coding agent, and a stranger's.
    readerOfTeam = await agent("dsr-reader", team.principalId, {
      documentTools: { access: "read", reviewers: [team.principalId] },
    });
    await agent("dsr-coder", team.principalId, { kind: "coding", documentTools: null });
    await agent("dsr-writer-foreign", outsider.id);
  });

  afterAll(async () => {
    const owners = [me.id, outsider.id, team.principalId, foreignTeam.principalId];
    await db.document.deleteMany({ where: { ownerId: { in: owners } } });
    await db.documentSet.deleteMany({ where: { ownerId: { in: owners } } });
    await db.agent.deleteMany({ where: { ownerId: { in: owners } } });
    await db.teamMember.deleteMany({ where: { teamId: { in: teamIds } } });
    await db.team.deleteMany({ where: { id: { in: teamIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  const start = (remote: Awaited<ReturnType<typeof connect>>["remote"], set: string, extra: object = {}) =>
    remote.createDocument({ title: `Doc ${set}`, markdown: `# ${set}`, readOnly: true, set, ...extra });

  it("whoami and listTeams keep the person and their teams", async () => {
    const { remote } = await connect(me);
    const who = await remote.whoami();
    expect(who.id).toBe(me.id);
    expect(who.name).not.toBe("");
    expect(who.teamIds).toContain(team.id);

    const teams = await remote.listTeams();
    expect(teams).toHaveLength(2);
    expect(teams).toContainEqual({ id: team.id, principalId: team.principalId, name: team.name, personal: false });
    // The Personal team's owner id is the person's own.
    expect(teams.find((t) => t.personal)).toMatchObject({ principalId: me.id });
    expect(teams.map((t) => t.id)).not.toContain(foreignTeam.id);
  });

  it("listWriterAgents keeps the native agents that write documents and that the person can run, by id, name and owner", async () => {
    const { remote, call } = await connect(me);
    // The premise: the server's own reply does carry the agent's system prompt, so keeping it out is the plugin's doing.
    expect(JSON.stringify(await call("list_agents", {}))).toContain(PROMPT);

    const agents = await remote.listWriterAgents();

    expect(agents.map((a) => a.id).sort()).toEqual([writerOfTeam, writerOfMine].sort());
    expect(agents.find((a) => a.id === writerOfTeam)).toEqual({
      id: writerOfTeam,
      name: `dsr-writer-team-${s}`,
      ownerId: team.principalId,
    });
    expect(JSON.stringify(agents)).not.toContain(PROMPT);
  });

  it("createDocument with agentId makes a document the writer agent is linked to, in the set's owner's name", async () => {
    const { remote } = await connect(me);
    const first = await start(remote, `writer-set-${s}`, { ownerId: team.principalId, agentId: writerOfTeam });
    expect(await db.document.findUniqueOrThrow({ where: { id: first.documentId } })).toMatchObject({
      ownerId: team.principalId,
      agentId: writerOfTeam,
    });
    // A document joining that set takes the writer agent the same way.
    const second = await start(remote, first.set!.id, { ownerId: team.principalId, agentId: writerOfTeam });
    expect((await db.document.findUniqueOrThrow({ where: { id: second.documentId } })).agentId).toBe(writerOfTeam);
    // The person's own writer agent on their own document.
    const mine = await start(remote, `writer-mine-${s}`, { agentId: writerOfMine });
    expect((await db.document.findUniqueOrThrow({ where: { id: mine.documentId } })).agentId).toBe(writerOfMine);
  });

  it("list_documents rows carry the writer agent a document is linked to, and none when it has none", async () => {
    const { remote } = await connect(me);
    const linked = await start(remote, `listed-writer-${s}`, { agentId: writerOfMine });
    const bare = await start(remote, `listed-bare-${s}`);
    const listed = await remote.listOwnDocuments();
    expect(listed.get(linked.documentId)?.agentId).toBe(writerOfMine);
    expect(listed.get(bare.documentId)?.agentId).toBeNull();
  });

  it("an agent that doesn't exist is refused as agent_unavailable, before anything is made", async () => {
    const { remote } = await connect(me);
    const refused = await start(remote, `writer-gone-${s}`, { agentId: `agt_gone_${s}` }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RemoteError);
    expect((refused as RemoteError).code).toBe("agent_unavailable");
    // Nothing of the server's text, the agent's id included, is kept in the error.
    expect((refused as RemoteError).message).toBe("agent_unavailable");
    expect(await db.document.count({ where: { title: `writer-gone-${s}` } })).toBe(0);
  });

  it("an agent the document's owner can't run is refused as document_agent_unavailable, before anything is made", async () => {
    const { remote } = await connect(me);
    const name = `writer-refused-${s}`;
    // The person's own agent isn't the team's to run, and a reader agent isn't a writer.
    for (const agentId of [writerOfMine, readerOfTeam]) {
      const refused = await start(remote, name, { ownerId: team.principalId, agentId }).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(RemoteError);
      expect((refused as RemoteError).code).toBe("document_agent_unavailable");
    }
    expect(await db.document.count({ where: { ownerId: team.principalId, title: `Doc ${name}` } })).toBe(0);
    // The engine then creates again without it.
    expect((await start(remote, name, { ownerId: team.principalId })).set).toMatchObject({ name, created: true });
  });

  it("linkWriterAgent links a document to a writer agent, changes it, and takes it away", async () => {
    const { remote } = await connect(me);
    const doc = await start(remote, `link-${s}`);
    const agentOf = async () => (await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).agentId;
    expect(await agentOf()).toBeNull();

    await remote.linkWriterAgent({ documentId: doc.documentId, agentId: writerOfMine });
    expect(await agentOf()).toBe(writerOfMine);
    expect((await remote.listOwnDocuments()).get(doc.documentId)?.agentId).toBe(writerOfMine);

    await remote.linkWriterAgent({ documentId: doc.documentId, agentId: null });
    expect(await agentOf()).toBeNull();
    expect((await remote.listOwnDocuments()).get(doc.documentId)?.agentId).toBeNull();
  });

  it("linkWriterAgent refuses an agent the document's owner can't run as document_agent_unavailable", async () => {
    const { remote } = await connect(me);
    const doc = await start(remote, `link-refused-${s}`, { ownerId: team.principalId });
    for (const agentId of [writerOfMine, readerOfTeam]) {
      const refused = await remote.linkWriterAgent({ documentId: doc.documentId, agentId }).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(RemoteError);
      expect((refused as RemoteError).code).toBe("document_agent_unavailable");
    }
    expect((await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).agentId).toBeNull();
    await remote.linkWriterAgent({ documentId: doc.documentId, agentId: writerOfTeam });
    expect((await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).agentId).toBe(writerOfTeam);
  });

  it("linkWriterAgent is refused as document_link_busy while a comment thread is being sent, and works after", async () => {
    const { remote } = await connect(me);
    const doc = await start(remote, `link-busy-${s}`, { agentId: writerOfMine });
    const version = await db.documentVersion.findFirstOrThrow({ where: { documentId: doc.documentId } });
    const thread = await db.commentThread.create({
      data: {
        documentId: doc.documentId,
        number: 1,
        versionId: version.id,
        anchor: {},
        sentAt: new Date(),
        sentRunId: `run-${s}`,
      },
    });
    const busy = await remote.linkWriterAgent({ documentId: doc.documentId, agentId: null }).catch((e: unknown) => e);
    expect(busy).toBeInstanceOf(RemoteError);
    expect((busy as RemoteError).code).toBe("document_link_busy");
    expect((await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).agentId).toBe(writerOfMine);

    await db.commentThread.update({ where: { id: thread.id }, data: { answeredRunId: `run-${s}` } });
    await remote.linkWriterAgent({ documentId: doc.documentId, agentId: null });
    expect((await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).agentId).toBeNull();
  });

  it("transferSet moves the whole set to a team, keeping its writer agent when the team can run it", async () => {
    const { remote } = await connect(me);
    const name = `transfer-${s}`;
    const first = await start(remote, name, { agentId: writerOfMine });
    const second = await start(remote, first.set!.id, { agentId: writerOfMine });
    // Unlink both: the person's own agent isn't the team's to run, and the move would refuse it.
    for (const doc of [first, second]) await remote.linkWriterAgent({ documentId: doc.documentId, agentId: null });
    await remote.transferSet({ documentId: first.documentId, ownerId: team.principalId });
    for (const doc of [first, second]) {
      expect((await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).ownerId).toBe(team.principalId);
    }
    await remote.linkWriterAgent({ documentId: first.documentId, agentId: writerOfTeam });
    expect((await db.document.findUniqueOrThrow({ where: { id: first.documentId } })).agentId).toBe(writerOfTeam);
  });

  it("transferSet is refused as document_transfer_agent_unavailable when the new owner can't run the writer agent", async () => {
    const { remote } = await connect(me);
    const doc = await start(remote, `transfer-agent-${s}`, { agentId: writerOfMine });
    const refused = await remote
      .transferSet({ documentId: doc.documentId, ownerId: team.principalId })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RemoteError);
    expect((refused as RemoteError).code).toBe("document_transfer_agent_unavailable");
    expect((await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).ownerId).toBe(me.id);
    // The engine unlinks and moves again.
    await remote.linkWriterAgent({ documentId: doc.documentId, agentId: null });
    await remote.transferSet({ documentId: doc.documentId, ownerId: team.principalId });
    expect((await db.document.findUniqueOrThrow({ where: { id: doc.documentId } })).ownerId).toBe(team.principalId);
  });

  it("transferSet is refused as document_transfer_set_name_taken when the team has a set of that name, and as document_owner_invalid for a team the person isn't in", async () => {
    const { remote } = await connect(me);
    const name = `transfer-taken-${s}`;
    await start(remote, name, { ownerId: team.principalId });
    const mine = await start(remote, name);
    const taken = await remote
      .transferSet({ documentId: mine.documentId, ownerId: team.principalId })
      .catch((e: unknown) => e);
    expect(taken).toBeInstanceOf(RemoteError);
    expect((taken as RemoteError).code).toBe("document_transfer_set_name_taken");
    const foreign = await remote
      .transferSet({ documentId: mine.documentId, ownerId: foreignTeam.principalId })
      .catch((e: unknown) => e);
    expect((foreign as RemoteError).code).toBe("document_owner_invalid");
    expect((await db.document.findUniqueOrThrow({ where: { id: mine.documentId } })).ownerId).toBe(me.id);
  });

  it("createDocument with ownerId starts a set the team owns", async () => {
    const { remote } = await connect(me);
    const name = `team-set-${s}`;
    const first = await start(remote, name, { ownerId: team.principalId });
    expect(first.set).toMatchObject({ name, created: true });
    expect(first.url).toBe(`${ORIGIN}/d/${first.documentId}`);
    const set = await db.documentSet.findUniqueOrThrow({
      where: { id: first.set!.id },
      include: { documents: { select: { id: true, ownerId: true } } },
    });
    expect(set).toMatchObject({ ownerId: team.principalId });
    expect(set.documents).toEqual([{ id: first.documentId, ownerId: team.principalId }]);

    // A second document joins it with only the set's owner, by name and by id.
    const byName = await start(remote, name, { ownerId: team.principalId });
    expect(byName.set).toEqual({ id: first.set!.id, name, created: false });
    const byId = await start(remote, first.set!.id, { ownerId: team.principalId });
    expect(byId.set).toMatchObject({ id: first.set!.id, created: false });
    expect(await db.document.count({ where: { setId: first.set!.id, ownerId: team.principalId } })).toBe(3);
  });

  it("createDocument with no owner starts the person's own set", async () => {
    const { remote } = await connect(me);
    const made = await start(remote, `my-set-${s}`);
    expect(made.set?.created).toBe(true);
    expect(await db.documentSet.findUniqueOrThrow({ where: { id: made.set!.id } })).toMatchObject({
      ownerId: me.id,
    });
  });

  it("an owner the person can't act for is refused as document_owner_invalid", async () => {
    const { remote } = await connect(me);
    for (const ownerId of [foreignTeam.principalId, outsider.id]) {
      const refused = await start(remote, `foreign-owner-${s}`, { ownerId }).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(RemoteError);
      expect((refused as RemoteError).code).toBe("document_owner_invalid");
    }
    expect(await db.document.count({ where: { ownerId: foreignTeam.principalId } })).toBe(0);
  });

  it("a name the team's set already holds is joined; an approved set refuses it with a code the engine retries on", async () => {
    const { remote } = await connect(me);
    const name = `approved-${s}`;
    const first = await start(remote, name, { ownerId: team.principalId });
    const joined = await start(remote, name, { ownerId: team.principalId });
    expect(joined.set).toEqual({ id: first.set!.id, name, created: false });

    await db.documentSet.update({ where: { id: first.set!.id }, data: { approvedAt: new Date() } });
    const refused = await start(remote, name, { ownerId: team.principalId }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(RemoteError);
    // One of the engine's SET_REFUSED codes: it tries "<name> (2)" next.
    expect((refused as RemoteError).code).toBe("document_set_approved");
    // The same name for the person's own documents is a different set: names are per owner.
    expect((await start(remote, name)).set).toMatchObject({ name, created: true });
  });

  it("a document made in no set keeps its owner, and joins a set of the next free name afterwards", async () => {
    const { remote } = await connect(me);
    const name = `unset-${s}`;
    const held = await start(remote, name, { ownerId: team.principalId });
    await db.documentSet.update({ where: { id: held.set!.id }, data: { approvedAt: new Date() } });
    // What the engine does when the approved set refuses: no set, the same owner, then the next name.
    const made = await remote.createDocument({
      title: "Unset",
      markdown: "# Unset",
      readOnly: true,
      ownerId: team.principalId,
    });
    expect(made.set).toBeNull();
    expect(made.url).toBe(`${ORIGIN}/d/${made.documentId}`);
    expect(await db.document.findUniqueOrThrow({ where: { id: made.documentId } })).toMatchObject({
      ownerId: team.principalId,
      setId: null,
    });
    const joined = await remote.addToSet({ documentIds: [made.documentId], set: `${name} (2)` });
    expect(joined).toMatchObject({ name: `${name} (2)`, created: true });
    expect(await db.documentSet.findUniqueOrThrow({ where: { id: joined.id } })).toMatchObject({
      ownerId: team.principalId,
    });
  });

  it("addToSet and removeFromSet answer what the engine's suffix rule reads", async () => {
    const { remote } = await connect(me);
    const lone = await start(remote, `lone-${s}`, { ownerId: team.principalId });
    // A document already in a set doesn't move to another by joining it.
    const refusedMove = await remote.addToSet({ documentIds: [lone.documentId], set: `other-${s}` }).catch((e) => e);
    expect((refusedMove as RemoteError).code).toBe("document_in_other_set");
    // Taking it out leaves the set empty, so Wardby deletes the set; the document is then free to join another.
    expect(await remote.removeFromSet(lone.documentId)).toEqual({ setId: lone.set!.id, setDeleted: true });
    const moved = await remote.addToSet({ documentIds: [lone.documentId], set: `other-${s}` });
    expect(moved).toMatchObject({ name: `other-${s}`, created: true });
    expect(await remote.removeFromSet(lone.documentId)).toEqual({ setId: moved.id, setDeleted: true });
    // An approved set refuses a document joining, by name or by id: one of the engine's SET_REFUSED codes.
    const target = await start(remote, `approved-join-${s}`, { ownerId: team.principalId });
    await db.documentSet.update({ where: { id: target.set!.id }, data: { approvedAt: new Date() } });
    for (const set of [target.set!.name, target.set!.id]) {
      const refused = await remote.addToSet({ documentIds: [lone.documentId], set }).catch((e) => e);
      expect((refused as RemoteError).code).toBe("document_set_approved");
    }
  });

  it("renaming a set is remove then add under the new name: the document keeps its owner and the emptied set goes", async () => {
    const { remote } = await connect(me);
    const first = await start(remote, `rename-${s}`, { ownerId: team.principalId });
    const second = await start(remote, `rename-${s}`, { ownerId: team.principalId });
    expect(second.set!.id).toBe(first.set!.id);
    // One of two documents moves: the old set stays for the other.
    expect(await remote.removeFromSet(first.documentId)).toEqual({ setId: first.set!.id, setDeleted: false });
    const moved = await remote.addToSet({ documentIds: [first.documentId], set: `renamed-${s}` });
    expect(moved).toMatchObject({ name: `renamed-${s}`, created: true });
    expect(await db.document.findUniqueOrThrow({ where: { id: first.documentId } })).toMatchObject({
      setId: moved.id,
      ownerId: team.principalId,
    });
    // The last one moves too: the old set is empty, so Wardby deletes it, and the document joins the new name.
    expect(await remote.removeFromSet(second.documentId)).toEqual({ setId: first.set!.id, setDeleted: true });
    expect(await db.documentSet.count({ where: { id: first.set!.id } })).toBe(0);
    const joined = await remote.addToSet({ documentIds: [second.documentId], set: `renamed-${s}` });
    expect(joined).toMatchObject({ id: moved.id, created: false });
  });

  it("attachIssue and detachIssue refuse an issue Wardby doesn't track, with the codes the engine reads", async () => {
    const { remote } = await connect(me);
    const made = await start(remote, `issue-${s}`, { ownerId: team.principalId });
    const attach = await remote.attachIssue({ setId: made.set!.id, issue: "jira:NOPE-1" }).catch((e) => e);
    expect(attach).toBeInstanceOf(RemoteError);
    expect((attach as RemoteError).code).toBe("issue_not_tracked");
    const detach = await remote.detachIssue({ setId: made.set!.id, issue: "jira:NOPE-1" }).catch((e) => e);
    expect(detach).toBeInstanceOf(RemoteError);
    expect((detach as RemoteError).code).toBe("work_not_found");
  });

  it("getDocumentState reads approved, rejected and archived documents as locked, and removeFromSet on one answers document_locked", async () => {
    const { remote } = await connect(me);
    const draft = await start(remote, `draft-${s}`, { ownerId: team.principalId });
    expect(lockOf((await remote.getDocumentState(draft.documentId)).reviewState)).toBeNull();
    for (const state of ["approved", "rejected", "archived"] as const) {
      const made = await start(remote, `locked-${state}-${s}`, { ownerId: team.principalId });
      await db.document.update({ where: { id: made.documentId }, data: { reviewState: state } });
      expect(lockOf((await remote.getDocumentState(made.documentId)).reviewState)).toBe(state);
      const refused = await remote.removeFromSet(made.documentId).catch((e) => e);
      expect(refused).toBeInstanceOf(RemoteError);
      expect((refused as RemoteError).code).toBe("document_locked");
    }
  });

  it("the id of a set that is gone names a new set, as the engine expects when a stored set was deleted", async () => {
    const { remote } = await connect(me);
    const first = await start(remote, `gone-${s}`, { ownerId: team.principalId });
    await remote.removeFromSet(first.documentId);
    expect(await db.documentSet.count({ where: { id: first.set!.id } })).toBe(0);
    const again = await start(remote, first.set!.id, { ownerId: team.principalId });
    expect(again.set).toMatchObject({ name: first.set!.id, created: true });
    expect(again.set!.id).not.toBe(first.set!.id);
  });

  it("every result's url is the viewer's /d/<id> page", async () => {
    const { remote } = await connect(me);
    const made = await start(remote, `urls-${s}`, { ownerId: team.principalId });
    const page = `${ORIGIN}/d/${made.documentId}`;
    expect(made.url).toBe(page);
    const state = await remote.getDocumentState(made.documentId);
    expect(state).toMatchObject({ currentVersion: 1, url: page });
    // list_documents with ownedOnly lists what the person owns, the team's included only when it shows them.
    const mine = await start(remote, `urls-mine-${s}`);
    const listed = await remote.listOwnDocuments();
    expect(listed.get(mine.documentId)?.url).toBe(`${ORIGIN}/d/${mine.documentId}`);
  });
});
