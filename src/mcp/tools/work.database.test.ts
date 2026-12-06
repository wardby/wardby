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
    const mk = async (title: string, extra: { setId?: string } = {}) =>
      (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title,
          markdown: `# ${title}\n`,
          agentId: writer,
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

  it("pin_document and unpin_document: write access, redacted note and excerpt lifted into the wrapped text", async () => {
    const asOwner = await connect(owner);
    const pinSet = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name: "Wm pin set" } }))
      .id;
    const mk = async (title: string, markdown: string) =>
      (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title,
          markdown,
          agentId: writer,
          setId: pinSet,
        })
      ).id;
    const decision = await mk("Wm decision", "# Decision\n");
    const status = await mk("Wm status", "# Status\n\nExcerpt text here.");
    await db.document.update({ where: { id: status }, data: { statusPage: true } });
    expect((await asOwner("attach_issue", { setId: pinSet, issue: ref(7) })).isError).toBe(false);
    // The structure keeps ids and enums; the note, title and excerpt are in the wrapped text.
    const pinned = await asOwner("pin_document", { documentId: decision, note: `because ${SECRET}` });
    expect(pinned.isError).toBe(false);
    expect(pinned.text).not.toContain(SECRET);
    expect(pinned.json).toMatchObject({ id: decision, pinned: true });
    const view = await asOwner("get_project", { issue: ref(7) });
    expect(view.text).not.toContain(SECRET);
    expect(view.json.pinned).toEqual([
      expect.objectContaining({ documentId: decision, reviewState: "draft", pagePath: `/d/${decision}` }),
    ]);
    expect(view.json.pinned[0].note).toBeUndefined();
    expect(view.json.status[0].excerpt).toBeUndefined();
    expectWrapped(view.json.titlesText);
    expect(view.json.titlesText).toContain("because ");
    expect(view.json.titlesText).toContain("Excerpt text here.");
    // Write access to the document is needed; the read-only caller is refused, and the stranger sees nothing.
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: decision,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: `principal:${reader.id}`,
        level: "read",
      },
    });
    const denied = await (await connect(reader))("pin_document", { documentId: decision });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("document_access_denied");
    // An issue the document is not on is pin_not_linked; unpinning twice succeeds both times.
    expect((await asOwner("pin_document", { documentId: decision, issue: ref(1) })).text).toContain("pin_not_linked");
    expect((await asOwner("unpin_document", { documentId: decision })).json).toMatchObject({ pinned: false });
    expect((await asOwner("unpin_document", { documentId: decision })).json).toMatchObject({ pinned: false });
    expect((await asOwner("get_project", { issue: ref(7) })).json.pinned).toEqual([]);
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

  it("label_redacted_and_lifted: set_document_label stores it redacted; list_work filters on it and lifts the text", async () => {
    const router = `wm-router-${s}`;
    const doc = (
      await createDocument(db, cipher, { ownerId: owner.id, title: "Wm labelled", markdown: "# L", agentId: writer })
    ).id;
    await db.agent.create({
      data: {
        id: router,
        name: router,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: owner.id,
        router: true,
        description: "routes",
        loopLabels: [{ name: `Draft ${SECRET}`, superState: "working" }],
      },
    });
    try {
      await db.document.update({ where: { id: doc }, data: { routerAgentId: router } });
      const asOwner = await connect(owner);
      const set = await asOwner("set_document_label", { documentId: doc, label: `draft ${SECRET}` });
      expect(set.isError).toBe(false);
      expect(set.text).not.toContain(SECRET);
      expect(set.json).toMatchObject({ reviewState: "draft", superState: "working", outcome: null });
      expect(set.json.reviewText).toContain("Label:");
      expect(set.json).not.toHaveProperty("label");
      const stored = (await db.document.findUniqueOrThrow({ where: { id: doc } })).label;
      expect(stored).not.toBeNull();
      expect(stored).not.toContain(SECRET);

      const listed = await asOwner("list_work", { tab: "active", detail: true, label: stored!.toUpperCase() });
      expect(listed.text).not.toContain(SECRET);
      const row = listed.json.rows.find((r: any) => r.documents.some((d: any) => d.id === doc));
      expect(row).toBeDefined();
      const found = row.documents.find((d: any) => d.id === doc);
      // The label is text: not in the structure, only in titlesText; superState and outcome are enums and stay.
      expect(found).not.toHaveProperty("label");
      expect(found).toMatchObject({ superState: "working", outcome: null });
      expect(listed.json.titlesText).toContain(`${doc}.label`);
      expect(listed.json.titlesText).toContain(stored);
      expectWrapped(listed.json.titlesText);
      // Another label filters the row out; a refused label names its code.
      expect((await asOwner("list_work", { tab: "active", label: "nothing" })).json.rows).toEqual([]);
      const mismatch = await asOwner("set_document_label", { documentId: doc, label: "Nope" });
      expect(mismatch.isError).toBe(true);
      expect(mismatch.text).toContain("label_unknown");
      expect((await asOwner("set_document_label", { documentId: doc, label: null })).isError).toBe(false);
      expect((await (await connect(reader))("set_document_label", { documentId: doc, label: null })).isError).toBe(
        true,
      );
    } finally {
      await db.document.delete({ where: { id: doc } });
      await db.agent.delete({ where: { id: router } });
    }
  });

  /** The web index's row-action fields (can*, archiveIds) never reach MCP: list_work and get_project are unchanged. */
  const expectNoRowActions = (rows: any[]) => {
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r).not.toHaveProperty("canArchive");
      expect(r).not.toHaveProperty("archiveIds");
      expect(r).not.toHaveProperty("waitingFor");
      for (const d of r.documents) {
        expect(d).not.toHaveProperty("canApprove");
        expect(d).not.toHaveProperty("canOpenReview");
        expect(d).not.toHaveProperty("canChoose");
        expect(d).not.toHaveProperty("asksYou");
      }
    }
  };

  it("list_work card data: only for a client that declared MCP Apps, same rows as the text", async () => {
    const apps = { extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME] } } };
    const plain = await (await connect(owner))("list_work", { tab: "active", detail: true });
    expect(plain.meta?.["wardby/list"]).toBeUndefined();
    const withApps = await (
      await connect(owner, undefined, undefined, apps)
    )("list_work", { tab: "active", detail: true });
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
      rows: [],
      quiet: [],
    });
  });

  it("list_work's waiting tab carries the page's summary: counts structured, every name and the top line lifted", async () => {
    const asOwner = await connect(owner);
    const waiting = await asOwner("list_work", { tab: "waiting" });
    expect(waiting.isError).toBe(false);
    const summary = waiting.json.summary;
    expect(summary.needs).toBe(waiting.json.counts.waiting);
    expect(summary.needs).toBe(waiting.json.rows.length);
    expect(Array.isArray(summary.moving)).toBe(true);
    expect(Array.isArray(summary.reviewed)).toBe(true);
    // The top line is text (it names the newest item): wrapped as untrusted tool output, and first in the result so a
    // reader meets it before the rows (#721 MC4), with or without q.
    expect(Object.keys(waiting.json)[0]).toBe("summaryText");
    expect(waiting.json.summaryText).toMatch(
      /^<untrusted_tool_output>\n(Nothing needs you right now\.|\d+ things? needs? you\.)/,
    );
    expect(waiting.json.titlesText ?? "").not.toContain("summaryText");
    expect((await asOwner("list_work", { tab: "active" })).json).not.toHaveProperty("summary");
    // tab is optional (#721 MC): left out, it lists Waiting for me.
    const bare = await asOwner("list_work", {});
    expect(bare.isError).toBe(false);
    expect(bare.json.counts).toEqual(waiting.json.counts);
    expect(bare.json.rows.map((r: any) => r.id)).toEqual(waiting.json.rows.map((r: any) => r.id));
    expect(bare.json.summary.needs).toBe(summary.needs);
    expect(Object.keys(bare.json)[0]).toBe("summaryText");
    // sort (#721 E): the shared order (waiting-sort.ts), the same rows and counts in any order; unknown is refused.
    for (const sort of ["newest", "oldest", "others_waiting"]) {
      const sorted = await asOwner("list_work", { sort });
      expect(sorted.isError, sort).toBe(false);
      expect(sorted.json.counts).toEqual(waiting.json.counts);
      expect(sorted.json.rows.map((r: any) => r.id).sort()).toEqual(waiting.json.rows.map((r: any) => r.id).sort());
      for (const r of sorted.json.rows) expect(typeof r.othersWaitOnYou).toBe("boolean");
      // The page's line when "Others waiting on you first" puts nothing first (#721); never for the other orders.
      const noneFirst = !sorted.json.rows.some((r: any) => r.othersWaitOnYou);
      expect(sorted.json.sortNote).toBe(
        sort === "others_waiting" && noneFirst ? "Nothing is waiting on you from others" : undefined,
      );
    }
    expect((await asOwner("list_work", { sort: "random" })).isError).toBe(true);
  });

  it("get_document gives a writer's set and the documents of it the caller can read, names and titles as text (#721 MC)", async () => {
    const sibSet = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner.id, name: "Wm sib set", stage: "Directions" },
      })
    ).id;
    const mk = async (title: string) =>
      (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title,
          markdown: `# ${title}\n`,
          agentId: writer,
          setId: sibSet,
        })
      ).id;
    const overview = await mk("Wm sib overview");
    const direction = await mk("Wm sib direction");
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: overview,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: `principal:${reader.id}`,
        level: "read",
      },
    });
    const mine = await (await connect(owner))("get_document", { documentId: overview, omitContent: true });
    expect(mine.isError).toBe(false);
    expect(mine.json.set.setId).toBe(sibSet);
    expect(mine.json.set.documents.map((d: any) => d.id).sort()).toEqual([overview, direction].sort());
    expect(mine.json.set.documents.find((d: any) => d.id === overview)).toMatchObject({
      reviewState: "draft",
      thisDocument: true,
    });
    expect(mine.json.set.documents.find((d: any) => d.id === direction)).not.toHaveProperty("thisDocument");
    expect(mine.json.reviewText).toContain('Set "Wm sib set" · stage "Directions"');
    expect(mine.json.reviewText).toContain(`Set document ${direction} "Wm sib direction": draft`);
    expect(mine.json.reviewText).toContain(`Set document ${overview} "Wm sib overview": draft (this one)`);
    // Each sibling's title by id (#721 MC4), wrapped as untrusted tool output.
    expect(mine.json.set.titlesText).toMatch(/^<untrusted/);
    expect(mine.json.set.titlesText).toContain(`${direction}: "Wm sib direction"`);
    expect(mine.json.set.titlesText).toContain(`${overview}: "Wm sib overview"`);
    // Names and titles are text: only inside the wrapped blocks (the outline holds its own heading, wrapped).
    expect(
      JSON.stringify({ ...mine.json, reviewText: "", outlineText: "", set: { ...mine.json.set, titlesText: "" } }),
    ).not.toMatch(/Wm sib|Directions/);
    // A reader of the overview only sees the overview.
    const theirs = await (await connect(reader))("get_document", { documentId: overview, omitContent: true });
    expect(theirs.isError).toBe(false);
    expect(theirs.json.set.documents.map((d: any) => d.id)).toEqual([overview]);
    expect(theirs.json.reviewText).not.toContain("Wm sib direction");
    expect(theirs.json.reviewText).not.toContain(direction);
    expect(theirs.json.set.titlesText).not.toContain(direction);
    // A document outside any set gets none.
    expect(
      (await (await connect(owner))("get_document", { documentId: lone, omitContent: true })).json,
    ).not.toHaveProperty("set");
  });

  it("list_work returns only what the caller can read, with titles inside the untrusted block", async () => {
    const asOwner = await connect(owner);
    const mine = await asOwner("list_work", { tab: "active", detail: true });
    expect(mine.isError).toBe(false);
    const row = mine.json.rows.find((r: any) => r.id === setId);
    expect(row).toMatchObject({ kind: "set", agentId: writer, issue: { provider: "jira", key: `${project}-1` } });
    // Free text is lifted into the wrapped block and referenced by marker.
    expect(row).not.toHaveProperty("title");
    expect(mine.json.titlesText).toContain(`${setId}.title: "Wm set"`);
    // Each document's link text as the work index shows it (#721 FN), lifted as text.
    expect(mine.json.titlesText).toContain(`${docId}.linkText: "Wm set · Wm in set"`);
    expectWrapped(mine.json.titlesText);
    expect(JSON.stringify({ ...mine.json, titlesText: "" })).not.toContain("Wm set");
    // Enum and id strings stay structured.
    expect(row.state.tone).toBeDefined();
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
    expect(theirs.json.rows.find((r: any) => r.id === setId).documents.map((d: any) => d.documentId)).toEqual([docId]);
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

  it("list_projects and get_project show the readable projects, and work_not_found otherwise", async () => {
    const asOwner = await connect(owner);
    const projects = await asOwner("list_projects", {});
    expect(projects.isError).toBe(false);
    const p = projects.json.rows.find((r: any) => r.issue?.key === `${project}-1`);
    expect(p).toBeDefined();
    expect(projects.json.openCount).toBeGreaterThanOrEqual(1);
    expectWrapped(projects.json.titlesText);
    expect((await asOwner("list_projects", { done: true })).json.rows.some((r: any) => r.id === p.id)).toBe(false);

    const got = await asOwner("get_project", { issue: ref(1) });
    expect(got.isError).toBe(false);
    expect(got.json.sets.map((r: any) => r.id)).toEqual([setId]);
    const byWork = await asOwner("get_project", { work: setId });
    expect(byWork.isError).toBe(false);
    expectNoRowActions(got.json.sets);
    expectNoRowActions(byWork.json.sets);

    const theirs = await (await connect(reader))("get_project", { issue: ref(1) });
    expect(theirs.json.sets[0].documents.map((d: any) => d.id)).toEqual([docId]);
    const denied = await (await connect(stranger))("get_project", { issue: ref(1) });
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain("work_not_found");
    expect((await (await connect(stranger))("list_projects", {})).json.rows).toEqual([]);

    expect((await asOwner("get_project", {})).text).toContain("invalid_request");
    expect((await asOwner("get_project", { issue: ref(1), work: setId })).text).toContain("invalid_request");
    expect((await asOwner("get_project", { issue: ref(77) })).text).toContain("work_not_found");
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

      const ids = (await asMate("list_work", { tab: "active" })).json.rows.map((r: any) => r.id);
      expect(ids).toEqual(expect.arrayContaining([teamSet, shared]));
      const theirs = (await asStranger("list_work", { tab: "active" })).json.rows.map((r: any) => r.id);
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
      expect(got.json.sets.map((r: any) => r.id)).toEqual([teamSet]);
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
      ["list_work", { tab: "active", detail: true }],
      ["detach_issue", { setId: secretSet, issue: ref(3) }],
      ["list_documents", { issue: ref(1) }],
      ["list_documents", {}],
      // The set name and option are text a writer chose: get_document's Set lines carry them redacted (#721 MC).
      ["get_document", { documentId: created.id, omitContent: true }],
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
    const active = await asOwner("list_work", { tab: "active", detail: true });
    expect(active.json.titlesText).toContain("Wm secret set");
    expect(active.json.titlesText).toContain("Wm issue title");
    const read = await asOwner("get_document", { documentId: created.id, omitContent: true });
    expect(read.json.reviewText).toContain('Set "Wm secret set');
  });
});
