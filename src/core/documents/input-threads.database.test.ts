/**
 * Comments on a document's inputs (#721, option C) against real PostgreSQL: the listing (readable inputs only, open
 * threads with a live comment, not yet brought in; a set's Inputs rail), the send (a new thread here linked by
 * fromThreadId, one run, a reply on the input's thread), refusals that leave nothing behind, secret values kept out,
 * and MCP parity. The executor is a fake. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import type { Executor } from "../../providers/executor/types.js";
import type { RateLimiter } from "../../mcp/auth/self-hosted/rate-limit.js";
import type { McpProviders, McpRequestContext } from "../../mcp/context.js";
import { buildMcpServer } from "../../mcp/server.js";
import { registerDocumentTools } from "../../mcp/tools/documents.js";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import type { Viewer } from "./access.js";
import { createThread, deleteComment, setThreadStatus } from "./comments.js";
import {
  inputThreadAnchor,
  inputThreadBody,
  inputThreadsSendRefusal,
  listInputThreads,
  sendWithInputThreads,
  sentInputReply,
} from "./input-threads.js";
import { createDocument } from "./service.js";
import { threadDependentsOf } from "./dependents.js";

const SECRET = "s3cret-input-threads-7171";
const anchor = (quote: string) => ({ type: "text", quote, prefix: "", suffix: "" });

describe.skipIf(!process.env.DATABASE_URL)("comments on a document's inputs (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const executor: Executor = { start: vi.fn(async () => {}), async stop() {} };
  const allow: RateLimiter = { check: async () => {} };
  const deps = { executor, cipher, rateLimiter: allow };
  let agentOwner: Principal;
  let docOwner: Principal;
  let writer: Principal;
  let reader: Principal;
  let stranger: Principal;
  let agentId: string;
  const agentName = `it-native-${s}`;
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });

  const grant = (resourceType: string, resourceId: string, p: Principal, level: string) =>
    db.resourceGrant.create({
      data: {
        resourceType,
        resourceId,
        granteeKind: "principal",
        granteePrincipalId: p.id,
        granteeKey: `principal:${p.id}`,
        level,
      },
    });

  beforeAll(async () => {
    agentOwner = await db.principal.create({ data: { subject: `it-aowner-${s}` } });
    docOwner = await db.principal.create({ data: { subject: `it-downer-${s}` } });
    writer = await db.principal.create({ data: { subject: `it-writer-${s}` } });
    reader = await db.principal.create({ data: { subject: `it-reader-${s}` } });
    stranger = await db.principal.create({ data: { subject: `it-stranger-${s}` } });
    agentId = (
      await db.agent.create({
        data: {
          name: agentName,
          systemPrompt: "Edit documents.",
          model: "claude-haiku-4-5",
          budgetUsd: 1,
          ownerId: agentOwner.id,
          documentTools: { access: "write", reviewers: [agentOwner.id] },
        },
      })
    ).id;
    await grant("agent", agentId, docOwner, "execute");
    await createSecret(`IT_KEY_${s.slice(0, 8)}`, SECRET, agentOwner.id, cipher, db);
    await attachSecret(agentId, `IT_KEY_${s.slice(0, 8)}`, agentOwner.id, db);
  });

  afterAll(async () => {
    const owners = [docOwner.id, stranger.id];
    await db.commentThread.updateMany({
      where: { document: { ownerId: { in: owners } } },
      data: { fromThreadId: null },
    });
    await db.document.deleteMany({ where: { ownerId: { in: owners } } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.runModelUsage.deleteMany({ where: { run: { agentId } } });
    await db.run.deleteMany({ where: { agentId } });
    await db.resourceGrant.deleteMany({
      where: { granteePrincipalId: { in: [docOwner.id, writer.id, reader.id, stranger.id] } },
    });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.secret.deleteMany({ where: { ownerId: agentOwner.id } });
    await db.agent.delete({ where: { id: agentId } });
    await db.principal.deleteMany({
      where: { id: { in: [agentOwner.id, docOwner.id, writer.id, reader.id, stranger.id] } },
    });
    await db.$disconnect();
  });

  /** An input (no agent) the writer may comment on and the reader may read, with an open thread by the writer. */
  async function input(title: string, body: string) {
    const doc = await createDocument(db, cipher, { ownerId: docOwner.id, title, markdown: "Go north.\n\nThen east." });
    await grant("document", doc.id, writer, "comment");
    await grant("document", doc.id, reader, "read");
    const t = await createThread(db, cipher, { documentId: doc.id, viewer: as(writer), anchor: anchor("north"), body });
    return { id: doc.id, thread: t };
  }

  /** The target: linked to the native writer, linking to `inputIds`; the writer may write it, the reader read it. */
  async function target(inputIds: string[], opts: { agent?: boolean } = {}) {
    const links = inputIds.map((id, i) => `See [input ${i + 1}](/d/${id}) here.`).join("\n\n");
    const doc = await createDocument(db, cipher, {
      ownerId: docOwner.id,
      title: "Critique",
      markdown: `Opening line.\n\n${links}`,
      ...(opts.agent === false ? {} : { agentId }),
    });
    await grant("document", doc.id, writer, "write");
    await grant("document", doc.id, reader, "read");
    return doc.id;
  }

  it("lists open threads with a live comment on readable inputs only, with their place, newest first", async () => {
    const a = await input("Directions", "Go further north");
    const b = await input("Overview", "Too long");
    // Resolved, and all comments deleted: neither is listed.
    const resolved = await createThread(db, cipher, {
      documentId: a.id,
      viewer: as(writer),
      anchor: anchor("east"),
      body: "Done already",
    });
    await setThreadStatus(db, { threadId: resolved.threadId, viewer: as(writer), status: "resolved" });
    const gone = await createThread(db, cipher, {
      documentId: a.id,
      viewer: as(writer),
      anchor: anchor("east"),
      body: "Never mind",
    });
    const goneComment = await db.comment.findFirstOrThrow({ where: { threadId: gone.threadId } });
    await deleteComment(db, { commentId: goneComment.id, viewer: as(writer) });
    // An input the reader cannot read.
    const hidden = await createDocument(db, cipher, { ownerId: stranger.id, title: "Private", markdown: "x" });
    await createThread(db, cipher, {
      documentId: hidden.id,
      viewer: as(stranger),
      anchor: anchor("x"),
      body: "secret plans",
    });
    const docId = await target([a.id, b.id, hidden.id]);

    const listed = await listInputThreads(db, { documentId: docId, viewer: as(reader) });
    expect(listed.total).toBe(2);
    expect(listed.threads.map((t) => t.id)).toEqual([b.thread.threadId, a.thread.threadId]);
    const first = listed.threads[1];
    expect(first.input).toEqual({ id: a.id, title: "Directions", kind: "document" });
    expect(first.place).toBe('the text "north"');
    expect(first.comments.map((c) => (c.deleted ? null : c.body))).toEqual(["Go further north"]);
    // The stranger cannot read the target at all.
    await expect(listInputThreads(db, { documentId: docId, viewer: as(stranger) })).rejects.toThrow(
      "document_not_found",
    );
  });

  it("a set's documents share its Inputs rail: an input a sibling links is listed on every member", async () => {
    const a = await input("Directions", "Sibling's input comment");
    const set = await db.documentSet.create({ data: { agentId, ownerId: docOwner.id, name: `set-${s}` } });
    const docId = await target([]);
    const sibling = await target([a.id]);
    await db.document.updateMany({ where: { id: { in: [docId, sibling] } }, data: { setId: set.id } });
    const listed = await listInputThreads(db, { documentId: docId, viewer: as(writer) });
    expect(listed.threads.map((t) => t.id)).toEqual([a.thread.threadId]);
    // A thread change on the input reaches both members' pages (id-only events): the sibling links it, the target
    // shares its set.
    expect((await threadDependentsOf(db, a.id)).sort()).toEqual([docId, sibling].sort());
  });

  it("send: a new thread here (fromThreadId, anchored on the link), one run, a reply on the input; secrets kept out", async () => {
    const a = await input("Directions", `Use key ${SECRET} please`);
    const docId = await target([a.id]);
    expect(await inputThreadsSendRefusal(db, docId, as(writer))).toBeNull();
    const own = await createThread(db, cipher, {
      documentId: docId,
      viewer: as(writer),
      anchor: anchor("Opening"),
      body: "Also this",
    });

    const out = await sendWithInputThreads(db, deps, {
      documentId: docId,
      viewer: as(writer),
      threadIds: [own.threadId],
      inputThreadIds: [a.thread.threadId],
    });
    expect(out.broughtIn).toHaveLength(1);
    const made = await db.commentThread.findUniqueOrThrow({
      where: { id: out.broughtIn[0].threadId },
      include: { comments: true },
    });
    expect(made.documentId).toBe(docId);
    expect(made.fromThreadId).toBe(a.thread.threadId);
    expect(made.number).toBe(2);
    expect(made.anchor).toEqual({ type: "text", quote: "input 1", prefix: "Opening line.\nSee ", suffix: " here." });
    expect(made.comments).toHaveLength(1);
    expect(made.comments[0].authorId).toBe(writer.id);
    const body = made.comments[0].body;
    expect(body).not.toContain(SECRET);
    expect(body.split("\n")[0]).toMatch(/^From .+'s comment on "Directions" \(the text "north"\):$/);
    expect(body).toContain(": Use key ");
    expect(body.split("\n").at(-1)).toBe(`Original: /d/${a.id}`);

    // One run for both threads; its task names thread ids only and never the secret.
    const runs = await db.run.findMany({ where: { agentId, trigger: "comment", triggeredById: writer.id } });
    const run = runs.find((r) => r.id === out.runId)!;
    expect(run.taskOverride).toContain(own.threadId);
    expect(run.taskOverride).toContain(made.id);
    expect(run.taskOverride).not.toContain(SECRET);
    for (const r of await db.commentThread.findMany({ where: { id: { in: [own.threadId, made.id] } } })) {
      expect(r.sentRunId).toBe(out.runId);
    }

    // The input's thread: still open, a reply naming where it went, never the secret beyond what it held.
    const original = await db.commentThread.findUniqueOrThrow({
      where: { id: a.thread.threadId },
      include: { comments: { orderBy: { createdAt: "asc" } } },
    });
    expect(original.status).toBe("open");
    // The input has no agent, so its own comment kept the value: only this document's copy is redacted.
    expect(original.comments[0].body).toContain(SECRET);
    expect(original.comments.at(-1)!.body).not.toContain(SECRET);
    expect(original.comments.map((c) => c.body).at(-1)).toBe(sentInputReply(agentName, "Critique", 2));
    expect(sentInputReply(agentName, "Critique", 2)).toBe(`Sent to ${agentName} on "Critique" as #2.`);
    expect(original.comments.at(-1)!.authorId).toBe(writer.id);

    // Brought in once: no longer listed, and a second send is refused.
    expect((await listInputThreads(db, { documentId: docId, viewer: as(writer) })).total).toBe(0);
    await expect(
      sendWithInputThreads(db, deps, {
        documentId: docId,
        viewer: as(writer),
        threadIds: [],
        inputThreadIds: [a.thread.threadId],
      }),
    ).rejects.toThrow("comment_thread_already_sent");
  });

  it("a refused send leaves nothing behind: locked, no agent, read-only, a design target, an unreadable input", async () => {
    const a = await input("Directions", "Please change");
    const countHere = (id: string) => db.commentThread.count({ where: { documentId: id } });
    const replies = () => db.comment.count({ where: { threadId: a.thread.threadId } });
    const send = (documentId: string, viewer: Viewer, ids = [a.thread.threadId]) =>
      sendWithInputThreads(db, deps, { documentId, viewer, threadIds: [], inputThreadIds: ids });

    const locked = await target([a.id]);
    await db.document.update({ where: { id: locked }, data: { reviewState: "approved" } });
    await expect(send(locked, as(writer))).rejects.toThrow("document_locked");
    expect(await inputThreadsSendRefusal(db, locked, as(writer))).toBe("document_locked");

    const lone = await target([a.id], { agent: false });
    await expect(send(lone, as(writer))).rejects.toThrow("document_not_agent_linked");
    expect(await inputThreadsSendRefusal(db, lone, as(writer))).toBe("document_not_agent_linked");

    const readOnly = await target([a.id]);
    await expect(send(readOnly, as(reader))).rejects.toThrow("document_access_denied");

    const design = await target([a.id]);
    await db.document.update({ where: { id: design }, data: { kind: "design" } });
    await expect(send(design, as(writer))).rejects.toThrow("input_thread_target_unsupported");
    expect(await inputThreadsSendRefusal(db, design, as(writer))).toBe("input_thread_target_unsupported");

    // A thread on a document that is not one of this document's inputs.
    const notInput = await target([]);
    await expect(send(notInput, as(writer))).rejects.toThrow("comment_not_found");

    for (const id of [locked, lone, readOnly, design, notInput]) expect(await countHere(id)).toBe(0);
    expect(await replies()).toBe(1);
    expect(await db.commentThread.count({ where: { fromThreadId: a.thread.threadId } })).toBe(0);
  });

  it("the body and anchor helpers: the link's text, else the first line; a long thread is cut to fit", () => {
    expect(
      inputThreadAnchor(
        "# Title\n\nRead [the brief](https://w.example/d/cabc12345678901234567890).",
        "cabc12345678901234567890",
      ),
    ).toEqual({
      type: "text",
      quote: "the brief",
      prefix: "Title\nRead ",
      suffix: ".",
    });
    expect(inputThreadAnchor("\n\nFirst line\n\nmore", "cnone12345678901234567890")?.quote).toBe("First line");
    expect(inputThreadAnchor("", "cnone12345678901234567890")).toBeNull();
    const long = inputThreadBody({
      input: { id: "cin", title: "T", kind: "design" },
      place: "board",
      comments: [
        {
          id: "c1",
          author: { kind: "member", name: "Ann" },
          body: "x".repeat(20_000),
          createdAt: new Date(),
          editedAt: null,
          mine: false,
        },
        { id: "c2", deleted: true, createdAt: new Date() },
      ],
    });
    expect(long.length).toBeLessThanOrEqual(10_000);
    expect(long.startsWith(`From Ann's comment on "T" (board):`)).toBe(true);
    expect(long.endsWith("Original: /d/cin")).toBe(true);
  });

  it("MCP: list_comment_threads lists inputThreads (text wrapped), send_threads_to_agent takes inputThreadIds", async () => {
    const a = await input("Directions", `MCP comment ${SECRET}`);
    const b = await input("Overview", "Second one");
    const docId = await target([a.id, b.id]);
    const call = await connect(writer);
    const listed = await call("list_comment_threads", { documentId: docId });
    expect(listed.isError).toBe(false);
    expect(listed.json.inputThreadsTotal).toBe(2);
    expect(listed.json.inputThreads.map((t: { id: string }) => t.id).sort()).toEqual(
      [a.thread.threadId, b.thread.threadId].sort(),
    );
    expect(listed.json.inputThreads[0]).not.toHaveProperty("title");
    expect(listed.json.inputThreadsText).toMatch(/^<untrusted/);
    expect(listed.json.inputThreadsText).toContain('"Directions"');

    const sent = await call("send_threads_to_agent", {
      documentId: docId,
      inputThreadIds: [a.thread.threadId, b.thread.threadId],
    });
    expect(sent.isError).toBe(false);
    expect(sent.json.broughtIn).toHaveLength(2);
    const made = await db.commentThread.findMany({
      where: { documentId: docId },
      include: { comments: true },
    });
    expect(made).toHaveLength(2);
    expect(new Set(made.map((t) => t.sentRunId))).toEqual(new Set([sent.json.runId]));
    for (const t of made) expect(t.comments[0].body).not.toContain(SECRET);
    expect((await call("list_comment_threads", { documentId: docId })).json.inputThreadsTotal).toBe(0);

    const refused = await call("send_threads_to_agent", { documentId: docId });
    expect(refused.isError).toBe(true);
  });

  async function connect(p: Principal) {
    const providers = { secrets: cipher, executor } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      scopes: new Set(["documents:read", "documents:write", "runs:trigger"]),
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
});
