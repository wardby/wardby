/**
 * The work index MCP tools against real PostgreSQL: each returns only what the caller can read, attach and detach
 * follow the index buttons' rules, list_documents filters by issue, and no result carries a secret value or an
 * unwrapped title. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { createDocument } from "../../core/documents/service.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { handleDocumentTool } from "../../core/document-tools.js";
import { attachSecret, createSecret } from "../../core/secrets.js";
import { registerDocumentTools } from "./documents.js";
import { registerWorkTools } from "./work.js";
import { MCP_APP_MIME, MCP_APPS_EXTENSION_ID } from "../capabilities.js";
import type { WorkListCard } from "../apps/card-data.js";
import { resolveStanding } from "../../core/teams/standing.js";

describe.skipIf(!process.env.DATABASE_URL)("work index MCP tools (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const SECRET = `sk-fake-work-mcp-${s}`;
  const project = `WM${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const untracked = `WU${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const writer = `wm-writer-${s}`;
  let owner: Principal;
  let reader: Principal;
  let stranger: Principal;
  let setId: string;
  let docId: string;
  let lone: string;
  /** The writer's live run: the drafts it is writing are on Active (a draft with no live run is its owner's). */
  let liveRun: string;
  const principals: string[] = [];

  async function connect(
    p: Principal,
    scopes = ["documents:read", "documents:write"],
    actsFor?: readonly string[],
    capabilities: Record<string, unknown> = {},
  ) {
    const providers = { secrets: cipher, executor: {} } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      ...(actsFor ? { actsFor } : {}),
      scopes: new Set(scopes),
      roles: [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerDocumentTools(mcp);
    registerWorkTools(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" }, capabilities });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { type: string; text: string }[];
        structuredContent?: unknown;
        _meta?: Record<string, unknown>;
      };
      const text = result.content[0].text;
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // an error message
      }
      return { isError: Boolean(result.isError), text, json, meta: result._meta, structured: result.structuredContent };
    };
  }

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `wm-owner-${s}` } });
    reader = await db.principal.create({ data: { subject: `wm-reader-${s}` } });
    stranger = await db.principal.create({ data: { subject: `wm-stranger-${s}` } });
    principals.push(owner.id, reader.id, stranger.id);
    await db.agent.create({
      data: {
        id: writer,
        name: writer,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: owner.id,
        documentTools: { access: "write", reviewers: [owner.id], finalApproverId: null, maxNewPerRun: 5, plans: [] },
      },
    });
    await createSecret(`WM_KEY_${s.slice(0, 8)}`, SECRET, owner.id, cipher, db);
    await attachSecret(writer, `WM_KEY_${s.slice(0, 8)}`, owner.id, db);
    await db.agentIssueProject.create({
      data: { agentId: writer, provider: "jira", projectKey: project, access: "read", authorizedById: owner.id },
    });
    setId = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name: "Wm set" } })).id;
    liveRun = (await db.run.create({ data: { agentId: writer, status: "running", trigger: "manual" } })).id;
    const mk = async (title: string, extra: { setId?: string } = {}) =>
      (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title,
          markdown: `# ${title}\n`,
          agentId: writer,
          runId: liveRun,
          ...extra,
        })
      ).id;
    docId = await mk("Wm in set", { setId });
    lone = await mk("Wm lone");
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: docId,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: `principal:${reader.id}`,
        level: "read",
      },
    });
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principals } } });
    await db.agentSecret.deleteMany({ where: { agentId: writer } });
    await db.secret.deleteMany({ where: { ownerId: owner.id } });
    await db.run.deleteMany({ where: { agentId: writer } });
    await db.agent.deleteMany({ where: { id: writer } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  const ref = (n: number) => `jira:${project}-${n}`;
  const expectWrapped = (text: string) => {
    expect(text).toMatch(/^<untrusted_tool_output>\n/);
    expect(text.match(/<\/untrusted_tool_output>/g)).toHaveLength(1);
    expect(text.trimEnd().endsWith("</untrusted_tool_output>")).toBe(true);
  };

  it("attach_issue and detach_issue follow the index rules", async () => {
    const asOwner = await connect(owner);
    const attached = await asOwner("attach_issue", { setId, issue: ref(1) });
    expect(attached.isError).toBe(false);
    expect(attached.json).toMatchObject({ attached: true, issue: ref(1) });

    // Lower-case keys normalize; a loner document attaches by documentId.
    expect((await asOwner("attach_issue", { documentId: lone, issue: ref(2).toLowerCase() })).json).toMatchObject({
      issue: ref(2),
    });

    // Exactly one target, a valid ref, a tracked project, write access.
    expect((await asOwner("attach_issue", { issue: ref(1) })).text).toContain("invalid_request");
    expect((await asOwner("attach_issue", { setId, documentId: lone, issue: ref(1) })).text).toContain(
      "invalid_request",
    );
    expect((await asOwner("attach_issue", { setId, issue: "nonsense" })).text).toContain("invalid_request");
    const notTracked = await asOwner("attach_issue", { setId, issue: `jira:${untracked}-1` });
    expect(notTracked.isError).toBe(true);
    expect(notTracked.text).toContain("issue_not_tracked");
    const asReader = await connect(reader);
    const denied = await asReader("attach_issue", { documentId: docId, issue: ref(1) });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("document_access_denied");
    const readScope = await connect(owner, ["documents:read"]);
    expect((await readScope("attach_issue", { setId, issue: ref(1) })).isError).toBe(true);

    // Detach: write needed, unknown issue is work_not_found.
    expect((await asReader("detach_issue", { documentId: docId, issue: ref(1) })).text).toContain(
      "document_access_denied",
    );
    expect((await asOwner("detach_issue", { setId, issue: `jira:${untracked}-9` })).text).toContain("work_not_found");
    // A caller who cannot write the target gets the same answer whether or not the issue is recorded.
    const known = await asReader("detach_issue", { documentId: docId, issue: ref(1) });
    const unknown = await asReader("detach_issue", { documentId: docId, issue: `jira:${untracked}-9` });
    const hidden = await (await connect(stranger))("detach_issue", { documentId: docId, issue: ref(1) });
    const hiddenUnknown = await (
      await connect(stranger)
    )("detach_issue", {
      documentId: docId,
      issue: `jira:${untracked}-9`,
    });
    expect(unknown.text).toBe(known.text);
    expect(hiddenUnknown.text).toBe(hidden.text);
    expect(hidden.text).not.toContain("work_not_found");
    expect((await asOwner("detach_issue", { documentId: lone, issue: ref(2) })).json).toMatchObject({ detached: true });
    expect((await asOwner("list_documents", { issue: ref(2) })).json.documents).toEqual([]);
  });

  it("resolve_project_issue settles an issue to confirm for the project's owner, with ids and refs only", async () => {
    const item = async (n: number) =>
      (
        await db.workItem.create({
          data: { provider: "jira", key: `${project}-${n}`, scopeKey: project, title: SECRET },
        })
      ).id;
    const x = await item(50);
    const y = await item(51);
    const stageSet = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name: SECRET } })).id;
    const inStage = (
      await createDocument(db, cipher, { ownerId: owner.id, title: SECRET, markdown: `# ${SECRET}\n`, setId: stageSet })
    ).id;
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: inStage,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: `principal:${reader.id}`,
        level: "read",
      },
    });
    const proj = await db.project.create({ data: { ownerId: owner.id, triggerKind: "request", workItemId: x } });
    const stageId = (
      await db.stage.create({
        data: { projectId: proj.id, position: 0, label: SECRET, shape: "bundle", setId: stageSet },
      })
    ).id;
    await db.workIssueLink.create({ data: { workItemId: y, setId: stageSet, source: "run", pending: true } });
    try {
      const asOwner = await connect(owner);
      expect((await asOwner("resolve_project_issue", { use: "set" })).text).toContain("invalid_request");
      expect((await asOwner("resolve_project_issue", { stageId, setId: stageSet, use: "set" })).text).toContain(
        "invalid_request",
      );
      const notOwner = await (await connect(reader))("resolve_project_issue", { setId: stageSet, use: "set" });
      expect(notOwner.isError).toBe(true);
      expect(notOwner.text).toContain("project_owner_only");
      expect(notOwner.text).not.toContain(SECRET);
      const hidden = await (await connect(stranger))("resolve_project_issue", { stageId, use: "set" });
      expect(hidden.text).toContain("work_not_found");

      const ok = await asOwner("resolve_project_issue", { stageId, use: "set" });
      expect(ok.isError).toBe(false);
      expect(ok.json).toEqual({
        resolved: true,
        use: "set",
        projectId: proj.id,
        stageId,
        issue: `jira:${project}-51`,
      });
      expect(ok.text).not.toContain(SECRET);
      const again = await asOwner("resolve_project_issue", { documentId: inStage, use: "project" });
      expect(again.text).toContain("project_issue_not_pending");
      expect(again.text).not.toContain(SECRET);
    } finally {
      // Its titles hold the secret value: the later tests' checks read every row.
      await db.project.deleteMany({ where: { id: proj.id } });
      await db.document.deleteMany({ where: { id: inStage } });
      await db.documentSet.deleteMany({ where: { id: stageSet } });
      await db.workItem.deleteMany({ where: { id: { in: [x, y] } } });
    }
  });

  it("update_project: the owner stops, parks and reopens; get_project shows who, when, until and the redacted reason", async () => {
    const stageSet = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name: "Wm up" } })).id;
    const inStage = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Wm up doc",
        markdown: "# Up\n",
        setId: stageSet,
        agentId: writer,
      })
    ).id;
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: inStage,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: `principal:${reader.id}`,
        level: "write",
      },
    });
    const proj = await db.project.create({ data: { ownerId: owner.id, triggerKind: "request" } });
    const stageId = (
      await db.stage.create({
        data: {
          projectId: proj.id,
          position: 0,
          label: "Up",
          shape: "single",
          setId: stageSet,
          currentDocumentId: inStage,
        },
      })
    ).id;
    try {
      const asOwner = await connect(owner);
      // Arguments that do not fit: fixed words, never a value.
      const bad = await asOwner("update_project", { projectId: proj.id, action: "mark_done", reason: SECRET });
      expect(bad.text).toContain("invalid_request: reason is only for stop");
      expect(bad.text).not.toContain(SECRET);
      expect((await asOwner("update_project", { projectId: proj.id, action: "change_date" })).text).toContain(
        "invalid_request: change_date needs until",
      );
      expect(
        (await asOwner("update_project", { projectId: proj.id, action: "park", until: "2000-01-01T00:00:00Z" })).text,
      ).toContain("invalid_request: until must be in the future");
      expect((await asOwner("update_project", { projectId: proj.id, action: "park", until: "soon" })).text).toContain(
        "invalid_request",
      );
      expect((await asOwner("update_project", { projectId: proj.id, action: "unpark" })).text).toContain(
        "project_action_invalid",
      );
      const notOwner = await (await connect(reader))("update_project", { projectId: proj.id, action: "stop" });
      expect(notOwner.text).toContain("project_owner_only");
      const hidden = await (await connect(stranger))("update_project", { projectId: proj.id, action: "stop" });
      expect(hidden.text).toContain("work_not_found");

      const until = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString();
      const parked = await asOwner("update_project", { projectId: proj.id, action: "park", until });
      expect(parked.json).toEqual({
        updated: true,
        action: "park",
        projectId: proj.id,
        state: "parked",
        parkedUntil: until,
        endKind: null,
        endedAt: null,
      });
      const seenParked = await asOwner("get_project", { project: proj.id });
      expect(seenParked.json.project.state).toBe("parked");
      expect(seenParked.json.project.parked.until).toBe(until);

      const stopped = await asOwner("update_project", {
        projectId: proj.id,
        action: "stop",
        reason: `Out of scope ${SECRET}`,
      });
      expect(stopped.json).toMatchObject({ updated: true, state: "ended", endKind: "stopped", parkedUntil: null });
      expect(stopped.text).not.toContain(SECRET);
      // The reason is text a person wrote: in titlesText (wrapped untrusted), redacted, never in the structure.
      const seen = await asOwner("get_project", { project: proj.id });
      expect(seen.json.project.state).toBe("ended");
      expect(seen.json.project.ended.kind).toBe("stopped");
      expect(typeof seen.json.project.ended.at).toBe("string");
      expect(seen.json.project.ended.reason).toBeUndefined();
      expect(seen.json.titlesText).toContain("Out of scope");
      expect(seen.text).not.toContain(SECRET);
      const listed = await asOwner("list_projects", { done: true });
      expect(listed.json.rows.map((r: { id: string }) => r.id)).toContain(proj.id);
      expect(listed.text).not.toContain(SECRET);
      // A reader of the project sees the same, redacted.
      const asReader = await (await connect(reader))("get_project", { project: proj.id });
      expect(asReader.json.project.ended.kind).toBe("stopped");
      expect(asReader.text).not.toContain(SECRET);

      const reopened = await asOwner("update_project", { projectId: proj.id, action: "reopen" });
      expect(reopened.json).toMatchObject({ state: "open", endKind: null });
      expect((await db.stage.findUniqueOrThrow({ where: { id: stageId } })).outcome).toBeNull();
    } finally {
      await db.project.deleteMany({ where: { id: proj.id } });
      await db.resourceGrant.deleteMany({ where: { resourceId: inStage } });
      await db.document.deleteMany({ where: { id: inStage } });
      await db.documentSet.deleteMany({ where: { id: stageSet } });
    }
  });

  it("update_project parent: the owner sets and clears a parent; get_project counts the child projects", async () => {
    const parent = await db.project.create({ data: { ownerId: owner.id, triggerKind: "request" } });
    const child = await db.project.create({ data: { ownerId: owner.id, triggerKind: "request" } });
    const theirs = await db.project.create({ data: { ownerId: stranger.id, triggerKind: "request" } });
    const stageSet = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name: "Wm par" } })).id;
    await db.stage.create({
      data: { projectId: parent.id, position: 0, label: "Par", shape: "bundle", setId: stageSet },
    });
    try {
      const asOwner = await connect(owner);
      const set = await asOwner("update_project", { projectId: child.id, parent: parent.id });
      expect(set.json).toEqual({ updated: true, projectId: child.id, parentProjectId: parent.id });
      const seen = await asOwner("get_project", { project: parent.id });
      expect(seen.json.project.childProjects).toMatchObject({ done: 0, total: 1 });
      expect(seen.json.titlesText).toContain("0 of 1 child project done");
      // Refused: itself, a project below it, one not yours (as one not found), and an action with a parent.
      expect((await asOwner("update_project", { projectId: parent.id, parent: parent.id })).text).toContain(
        "project_parent_cycle",
      );
      expect((await asOwner("update_project", { projectId: parent.id, parent: child.id })).text).toContain(
        "project_parent_cycle",
      );
      expect((await asOwner("update_project", { projectId: child.id, parent: theirs.id })).text).toContain(
        "project_parent_not_found",
      );
      expect((await asOwner("update_project", { projectId: child.id, action: "stop", parent: null })).text).toContain(
        "invalid_request: give exactly one of action and parent",
      );
      expect((await asOwner("update_project", { projectId: child.id })).text).toContain(
        "invalid_request: give exactly one of action and parent",
      );
      const cleared = await asOwner("update_project", { projectId: child.id, parent: null });
      expect(cleared.json).toEqual({ updated: true, projectId: child.id, parentProjectId: null });
      expect((await db.project.findUniqueOrThrow({ where: { id: child.id } })).parentProjectId).toBeNull();
    } finally {
      await db.project.deleteMany({ where: { id: { in: [child.id, parent.id, theirs.id] } } });
      await db.documentSet.deleteMany({ where: { id: stageSet } });
    }
  });

  it("list_documents filters by issue and rows carry set and issues", async () => {
    const asOwner = await connect(owner);
    const listed = await asOwner("list_documents", { issue: ref(1) });
    expect(listed.json.documents.map((d: any) => d.documentId)).toEqual([docId]);
    expect(listed.json.documents[0]).toMatchObject({ set: { id: setId }, issues: [ref(1)] });
    expect(listed.json.titlesText).toContain("Wm set");
    expectWrapped(listed.json.titlesText);
    const all = (await asOwner("list_documents", { ownedOnly: true })).json.documents;
    expect(all.find((d: any) => d.documentId === lone)).toMatchObject({ set: null, issues: [] });
    expect((await asOwner("list_documents", { issue: "bogus" })).text).toContain("invalid_request");
    // A reader sees the document and its issue, a stranger neither.
    expect((await (await connect(reader))("list_documents", { issue: ref(1) })).json.documents).toHaveLength(1);
    expect((await (await connect(stranger))("list_documents", { issue: ref(1) })).json.documents).toEqual([]);
  });

  /** The web index's row-action fields (can*, archiveIds) never reach MCP: list_work and get_project are unchanged. */
  const expectNoRowActions = (rows: any[]) => {
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r).not.toHaveProperty("canArchive");
      expect(r).not.toHaveProperty("archiveIds");
      // The web page's words and grouping facts stay on the page.
      expect(r.state).not.toHaveProperty("words");
      expect(r.state).not.toHaveProperty("blocking");
      expect(r.state).not.toHaveProperty("comingToYou");
      for (const d of r.documents) {
        expect(d).not.toHaveProperty("canApprove");
        expect(d).not.toHaveProperty("canOpenReview");
        expect(d).not.toHaveProperty("canChoose");
        expect(d).not.toHaveProperty("words");
      }
    }
  };

  it("list_work card data: only for a client that declared MCP Apps, same rows as the text", async () => {
    const apps = { extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME] } } };
    const plain = await (await connect(owner))("list_work", { tab: "active" });
    expect(plain.meta?.["wardby/list"]).toBeUndefined();
    const withApps = await (await connect(owner, undefined, undefined, apps))("list_work", { tab: "active" });
    expect(withApps.text).toBe(plain.text);
    expect(withApps.structured).toBeUndefined();
    const card = withApps.meta?.["wardby/list"] as WorkListCard;
    expect(card.tab).toBe("active");
    expect(card.q).toBe("");
    // The same rows in the same order as the text result (rows and quiet), by each row's document ids.
    const docIds = (rows: any[]) => rows.map((r) => r.documents.map((d: any) => d.id));
    expect(card.rows.length).toBeGreaterThan(0);
    expect(docIds(card.rows)).toEqual(docIds(withApps.json.rows));
    expect(docIds(card.quiet)).toEqual(docIds(withApps.json.quiet ?? []));
    const row = card.rows.find((r) => r.title === "Wm set")!;
    expect(row.issue).toBe(`${project}-1`);
    expect(row.agent).toBe(writer);
    expect(card.counts.active).toBe(withApps.json.counts.active);
    expect(card.counts).not.toHaveProperty("projects");
    expect(card.quiet.length).toBe((withApps.json.quiet ?? []).length);
    expect(row.documents.map((d) => d.id)).toEqual(
      withApps.json.rows.find((r: any) => r.id === setId).documents.map((d: any) => d.id),
    );
    expect(JSON.stringify(card)).not.toContain(SECRET);
    // An issue-key search names the ref to ask for, as the text does.
    const byKey = await (
      await connect(owner, undefined, undefined, apps)
    )("list_work", {
      tab: "active",
      q: `${project}-1`,
    });
    expect(byKey.json.issue).toBeTruthy();
    expect(byKey.meta?.["wardby/list"]).toEqual({
      tab: "active",
      q: `${project}-1`,
      issue: byKey.json.issue,
      counts: {},
      tabs: [
        { key: "waiting", name: "Waiting for me", count: null },
        { key: "active", name: "Active", count: null },
        { key: "approved", name: "Done", count: null },
      ],
      groups: [],
      rows: [],
      quiet: [],
    });
  });

  it("list_work returns only what the caller can read, with titles inside the untrusted block", async () => {
    const asOwner = await connect(owner);
    const mine = await asOwner("list_work", { tab: "active" });
    expect(mine.isError).toBe(false);
    const row = mine.json.rows.find((r: any) => r.id === setId);
    expect(row).toMatchObject({ kind: "set", agentId: writer, issue: { provider: "jira", key: `${project}-1` } });
    // Free text is lifted into the wrapped block and referenced by marker.
    expect(row).not.toHaveProperty("title");
    expect(mine.json.titlesText).toContain(`${setId}.title: "Wm set"`);
    expectWrapped(mine.json.titlesText);
    expect(JSON.stringify({ ...mine.json, titlesText: "" })).not.toContain("Wm set");
    // Enum and id strings stay structured.
    expect(row.state).toMatchObject({ done: expect.any(Boolean), working: expect.any(Boolean), tab: "active" });
    expect(typeof row.state.code).toBe("string");
    expect(Array.isArray(row.state.markers)).toBe(true);
    // The Work card line is display words: in the wrapped block, never beside the code in the structure.
    expect(row.state).not.toHaveProperty("line");
    expect(mine.json.titlesText).toMatch(new RegExp(`${setId}\\.state\\.line: "(Being written|In review) · `));
    expect(mine.json.counts).toBeDefined();
    // The Projects count is not computed for list_work: list_projects carries it (openCount).
    expect(mine.json.counts.projects).toBeNull();
    // The web page's row-action fields are not part of list_work.
    expectNoRowActions(mine.json.rows);

    expect((await asOwner("list_work", { tab: "active", issue: ref(1) })).json.rows.map((r: any) => r.id)).toEqual([
      setId,
    ]);
    expect((await asOwner("list_work", { tab: "active", agentId: "nobody" })).json.rows).toEqual([]);

    // The reader reads one document of the set; the stranger reads nothing.
    const theirs = await (await connect(reader))("list_work", { tab: "active" });
    expect(theirs.json.rows.find((r: any) => r.id === setId).documents.map((d: any) => d.id)).toEqual([docId]);
    expect(theirs.text).not.toContain("Wm lone");
    expect(theirs.json.titlesText).not.toContain("Wm lone");
    const none = await (await connect(stranger))("list_work", { tab: "active" });
    expect(none.json.rows).toEqual([]);
    expect(none.json.counts.active).toBe(0);

    expect((await asOwner("list_work", { tab: "nope" })).isError).toBe(true);
    expect((await asOwner("list_work", { tab: "active", issue: "bogus" })).text).toContain("invalid_request");
    // Scope tiers nest (write covers read): only a token below the read tier is refused list_work.
    expect((await (await connect(owner, ["documents:write"]))("list_work", { tab: "active" })).isError).toBe(false);
    const narrow = await (await connect(owner, ["wardby:viewer"]))("list_work", { tab: "active" });
    expect(narrow.isError).toBe(true);
    expect(narrow.text).toContain("documents:read");
  });

  it("list_work with an issue key as q returns { issue } instead of rows", async () => {
    const asOwner = await connect(owner);
    expect((await asOwner("list_work", { tab: "active", q: `${project.toLowerCase()}-1` })).json).toEqual({
      issue: ref(1),
    });
    expect((await asOwner("list_work", { tab: "active", q: "plain words" })).json.issue).toBeUndefined();
    expect((await asOwner("list_work", { tab: "active", q: "Owner/Repo#7" })).json).toEqual({
      issue: "github:owner/repo#7",
    });
  });

  it("list_projects and get_project show the readable stored projects with their codes, and work_not_found otherwise", async () => {
    const asOwner = await connect(owner);
    const item = await db.workItem.findUniqueOrThrow({
      where: { provider_key: { provider: "jira", key: `${project}-1` } },
      select: { id: true },
    });
    const projSet = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name: "Wm stage" } }))
      .id;
    const projDoc = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Wm stage doc",
        markdown: "# x\n",
        agentId: writer,
        setId: projSet,
      })
    ).id;
    await db.document.update({ where: { id: projDoc }, data: { reviewState: "in_review" } });
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: projDoc,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: `principal:${reader.id}`,
        level: "read",
      },
    });
    const stored = await db.project.create({
      data: { ownerId: owner.id, triggerKind: "request", workItemId: item.id },
      select: { id: true },
    });
    await db.stage.create({
      data: { projectId: stored.id, position: 0, label: "Directions", setId: projSet, currentDocumentId: projDoc },
    });
    try {
      const projects = await asOwner("list_projects", {});
      expect(projects.isError).toBe(false);
      const p = projects.json.rows.find((r: any) => r.id === stored.id);
      expect(p).toMatchObject({ state: "open", issue: { key: `${project}-1` } });
      // Codes stay in the structure; words and names people or agents wrote go to titlesText.
      expect(p.strip.stages[0]).toMatchObject({ code: "in_review", markers: [], here: true, setId: projSet });
      expect(p.strip.stages[0].facts).toMatchObject({ done: false, working: false });
      expect(p.strip.stages[0].chip).toBeUndefined();
      expect(projects.json.titlesText).toContain(`${stored.id}.line: "Open"`);
      expect(projects.json.titlesText).toContain("Directions · In review");
      expect(projects.json.openCount).toBeGreaterThanOrEqual(1);
      // Owner, router, canAct and parentId: ids and flags in the structure, names in titlesText.
      expect(p).toMatchObject({ canAct: true, parentId: null, router: null });
      expect(p.strip.stages[0].optional).toBe(false);
      expect(p.owner).not.toHaveProperty("name");
      expect(projects.json.titlesText).toContain(`${stored.id}.owner.name:`);
      expectWrapped(projects.json.titlesText);
      expect((await asOwner("list_projects", { done: true })).json.rows.some((r: any) => r.id === p.id)).toBe(false);

      // pin_document: the owner pins the stage's document; list_projects and get_project carry it, its title in
      // titlesText; a reader may not pin; unpin clears it.
      expect(
        await asOwner("pin_document", { projectId: stored.id, documentId: projDoc, note: "The pick" }),
      ).toMatchObject({
        json: { projectId: stored.id, documentId: projDoc, pinned: true },
      });
      const withPin = await asOwner("list_projects", {});
      const pinnedRow = withPin.json.rows.find((r: any) => r.id === stored.id);
      expect(pinnedRow.pinned).toEqual([
        expect.objectContaining({ documentId: projDoc, kind: "document", pagePath: `/d/${projDoc}` }),
      ]);
      expect(pinnedRow.pinned[0]).not.toHaveProperty("title");
      expect(withPin.json.titlesText).toContain('"Wm stage doc"');
      expect(withPin.json.titlesText).toContain('"The pick"');
      const pinView = await asOwner("get_project", { project: stored.id });
      expect(pinView.json.project.canPin).toEqual([projDoc]);
      const readerPin = await (await connect(reader))("pin_document", { projectId: stored.id, documentId: projDoc });
      expect(readerPin.isError).toBe(true);
      expect(readerPin.text).toContain("document_access_denied");
      await asOwner("pin_document", { projectId: stored.id, documentId: projDoc, pinned: false });
      expect((await asOwner("get_project", { project: stored.id })).json.project.pinned).toEqual([]);

      const got = await asOwner("get_project", { issue: ref(1) });
      expect(got.isError).toBe(false);
      expect(got.json.project.sets.map((r: any) => r.id)).toEqual([projSet]);
      // The issue's loose set comes with it.
      expect(got.json.loose.map((r: any) => r.id)).toEqual([setId]);
      const byWork = await asOwner("get_project", { work: projSet });
      expect(byWork.json.project.id).toBe(stored.id);
      const byId = await asOwner("get_project", { project: stored.id });
      expect(byId.json.project.id).toBe(stored.id);
      expect(byId.json.project).toMatchObject({ canAct: true, parentId: null, router: null });
      expect(byId.json.titlesText).toContain(`${stored.id}.owner.name:`);
      const looseByWork = await asOwner("get_project", { work: setId });
      expect(looseByWork.json.project).toBeNull();
      expectNoRowActions(got.json.project.sets);
      expectNoRowActions(got.json.loose);
      expectNoRowActions(byWork.json.project.sets);

      const theirs = await (await connect(reader))("get_project", { issue: ref(1) });
      expect(theirs.json.project.sets[0].documents.map((d: any) => d.id)).toEqual([projDoc]);
      // A reader who owns nothing in it may not act on the project.
      expect(theirs.json.project.canAct).toBe(false);
      expectNoRowActions(theirs.json.project.sets);
      expect(theirs.json.loose[0].documents.map((d: any) => d.id)).toEqual([docId]);
      const denied = await (await connect(stranger))("get_project", { issue: ref(1) });
      expect(denied.isError).toBe(true);
      expect(denied.text).toContain("work_not_found");
      expect((await (await connect(stranger))("get_project", { project: stored.id })).text).toContain("work_not_found");
      expect((await (await connect(stranger))("list_projects", {})).json.rows).toEqual([]);

      expect((await asOwner("get_project", {})).text).toContain("invalid_request");
      expect((await asOwner("get_project", { issue: ref(1), work: setId })).text).toContain("invalid_request");
      expect((await asOwner("get_project", { work: setId, project: stored.id })).text).toContain("invalid_request");
      expect((await asOwner("get_project", { issue: ref(77) })).text).toContain("work_not_found");
    } finally {
      await db.project.delete({ where: { id: stored.id } });
      await db.document.delete({ where: { id: projDoc } });
      await db.documentSet.delete({ where: { id: projSet } });
    }
  });

  it("a Team member reads, attaches and sees the project of the Team's documents as their own; a non-member does not", async () => {
    // A Team (main #639): its backing principal owns one set and holds a grant on a document the owner keeps.
    const backing = await db.principal.create({ data: { subject: `wm-team-${s}` } });
    const mate = await db.principal.create({ data: { subject: `wm-mate-${s}` } });
    principals.push(backing.id, mate.id);
    const team = await db.team.create({
      data: { name: `wm-team-${s}`, principalId: backing.id, members: { create: [{ principalId: mate.id }] } },
    });
    try {
      const teamSet = (
        await db.documentSet.create({ data: { agentId: writer, ownerId: backing.id, name: "Wm team set" } })
      ).id;
      await createDocument(db, cipher, {
        ownerId: backing.id,
        title: "Wm team doc",
        markdown: "# Wm team doc\n",
        agentId: writer,
        setId: teamSet,
      });
      const shared = (
        await createDocument(db, cipher, { ownerId: owner.id, title: "Wm team shared", markdown: "# S\n" })
      ).id;
      await db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: shared,
          granteeKind: "principal",
          granteePrincipalId: backing.id,
          granteeKey: `principal:${backing.id}`,
          level: "read",
        },
      });
      // As the MCP server resolves the caller (ctx.actsFor from resolveStanding).
      const asMate = await connect(mate, undefined, (await resolveStanding(db, mate.id)).actsFor);
      const asStranger = await connect(stranger, undefined, (await resolveStanding(db, stranger.id)).actsFor);

      // Each row is on one tab: the team's own draft waits on the team (its owner), the shared one is on Active.
      const rowIds = async (call: typeof asMate) =>
        (
          await Promise.all(
            (["waiting", "active"] as const).map(async (tab) => (await call("list_work", { tab })).json.rows),
          )
        )
          .flat()
          .map((r: any) => r.id);
      const ids = await rowIds(asMate);
      expect(ids).toEqual(expect.arrayContaining([teamSet, shared]));
      const theirs = await rowIds(asStranger);
      expect(theirs).not.toContain(teamSet);
      expect(theirs).not.toContain(shared);

      // Attaching needs the project linked by an agent the caller can read: not yet for the Team.
      const refused = await asMate("attach_issue", { setId: teamSet, issue: ref(5) });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("issue_not_tracked");
      // A read grant on the linking agent to the Team counts for its members.
      await db.resourceGrant.create({
        data: {
          resourceType: "agent",
          resourceId: writer,
          granteeKind: "principal",
          granteePrincipalId: backing.id,
          granteeKey: `principal:${backing.id}`,
          level: "read",
        },
      });
      // Write through the Team's ownership: attach as the document page would allow, then the project shows it.
      expect((await asMate("attach_issue", { setId: teamSet, issue: ref(5) })).isError).toBe(false);
      const got = await asMate("get_project", { issue: ref(5) });
      expect(got.isError).toBe(false);
      expect(got.json.project).toBeNull();
      expect(got.json.loose.map((r: any) => r.id)).toEqual([teamSet]);
      expect((await asStranger("get_project", { issue: ref(5) })).text).toContain("work_not_found");
      expect((await asStranger("attach_issue", { setId: teamSet, issue: ref(6) })).isError).toBe(true);
    } finally {
      await db.document.deleteMany({ where: { ownerId: backing.id } });
      await db.documentSet.deleteMany({ where: { ownerId: backing.id } });
      await db.resourceGrant.deleteMany({ where: { granteePrincipalId: backing.id } });
      await db.team.delete({ where: { id: team.id } });
    }
  });

  it("no tool result carries a secret value, and the text people wrote is only in the wrapped block", async () => {
    // Written through the normal paths, which redact on write: a document title and option, a set name.
    const made = await handleDocumentTool(
      "doc_create",
      JSON.stringify({
        title: `Wm secret title ${SECRET}`,
        markdown: "# x",
        set: `Wm secret set ${SECRET}`,
        option: `opt-${SECRET}`,
      }),
      { db, cipher, agentId: writer, runId: `wm-run-${s}` },
    );
    const created = JSON.parse(made);
    expect(created.error).toBeUndefined();
    await db.document.update({ where: { id: created.id }, data: { ownerId: owner.id } });
    const secretSet = (await db.document.findUniqueOrThrow({ where: { id: created.id } })).setId!;
    await db.workItem.updateMany({ where: { scopeKey: project }, data: { title: "Wm issue title" } });
    const asOwner = await connect(owner);
    const calls: [string, Record<string, unknown>][] = [
      ["list_work", { tab: "active" }],
      ["list_work", { tab: "waiting" }],
      ["list_work", { tab: "approved" }],
      ["list_projects", {}],
      ["get_project", { issue: ref(1) }],
      ["get_project", { work: secretSet }],
      ["attach_issue", { setId: secretSet, issue: ref(3) }],
      ["list_work", { tab: "active" }],
      ["detach_issue", { setId: secretSet, issue: ref(3) }],
      ["list_documents", { issue: ref(1) }],
      ["list_documents", {}],
    ];
    let sawBlock = false;
    for (const [name, args] of calls) {
      const r = await asOwner(name, args);
      expect(r.isError, `${name} ${r.text.slice(0, 200)}`).toBe(false);
      // The whole serialized result, wrapper included.
      expect(r.text).not.toContain(SECRET);
      if (r.json.titlesText) {
        expectWrapped(r.json.titlesText);
        sawBlock = true;
      }
    }
    expect(sawBlock).toBe(true);
    // The new draft's writer run is not live, so it waits on its owner; the issue's set is still being written.
    const waiting = await asOwner("list_work", { tab: "waiting" });
    expect(waiting.json.titlesText).toContain("Wm secret set");
    const active = await asOwner("list_work", { tab: "active" });
    expect(active.json.titlesText).toContain("Wm issue title");
  });

  it("update_project not_needed: only the project's owner clears a stage's Update marker; arguments and stages that do not fit are refused", async () => {
    const stageDoc = async (name: string) => {
      const set = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name } })).id;
      const doc = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: name,
          markdown: "# x\n",
          setId: set,
          agentId: writer,
        })
      ).id;
      return { set, doc };
    };
    const first = await stageDoc("Wm nn first");
    const second = await stageDoc("Wm nn second");
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: second.doc,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: `principal:${reader.id}`,
        level: "write",
      },
    });
    const proj = await db.project.create({ data: { ownerId: owner.id, triggerKind: "request" } });
    const other = await db.project.create({ data: { ownerId: owner.id, triggerKind: "request" } });
    const stage = (position: number, label: string, set: string, doc: string) =>
      db.stage.create({
        data: { projectId: proj.id, position, label, shape: "single", setId: set, currentDocumentId: doc },
      });
    const earlier = await stage(0, "First", first.set, first.doc);
    const later = await stage(1, "Second", second.set, second.doc);
    await db.stage.update({ where: { id: later.id }, data: { updateFromStageId: earlier.id, updateAt: new Date() } });
    try {
      const asOwner = await connect(owner);
      // Arguments that do not fit: fixed words, never a value.
      for (const args of [
        { projectId: proj.id, action: "not_needed" },
        { projectId: proj.id, action: "stop", stageId: later.id },
        { projectId: proj.id, action: "not_needed", stageId: later.id, reason: SECRET },
        {
          projectId: proj.id,
          action: "not_needed",
          stageId: later.id,
          until: new Date(Date.now() + 86_400_000).toISOString(),
        },
      ]) {
        const out = await asOwner("update_project", args);
        expect(out.text).toContain("invalid_request");
        expect(out.text).not.toContain(SECRET);
      }
      // A stage of another project, named with this one: not reachable this way.
      expect(
        (await asOwner("update_project", { projectId: other.id, action: "not_needed", stageId: later.id })).text,
      ).toContain("work_not_found");
      expect(
        (await asOwner("update_project", { projectId: proj.id, action: "not_needed", stageId: randomUUID() })).text,
      ).toContain("work_not_found");
      // A reader of the stage is not its owner; someone who cannot read it does not learn it exists.
      const args = { projectId: proj.id, action: "not_needed", stageId: later.id };
      expect((await (await connect(reader))("update_project", args)).text).toContain("project_owner_only");
      expect((await (await connect(stranger))("update_project", args)).text).toContain("work_not_found");
      expect((await db.stage.findUniqueOrThrow({ where: { id: later.id } })).updateFromStageId).toBe(earlier.id);

      const cleared = await asOwner("update_project", args);
      expect(cleared.json).toEqual({ updated: true, action: "not_needed", projectId: proj.id, stageId: later.id });
      expect(await db.stage.findUniqueOrThrow({ where: { id: later.id } })).toMatchObject({
        updateFromStageId: null,
        updateAt: null,
      });
      // Nothing left to clear.
      expect((await asOwner("update_project", args)).text).toContain("project_action_invalid");
    } finally {
      await db.project.deleteMany({ where: { id: { in: [proj.id, other.id] } } });
    }
  });
});
