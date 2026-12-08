/**
 * Comments on a document's inputs (#721, option C) against real PostgreSQL: the listing (readable inputs only, open
 * threads with a live comment, not yet brought in; a set's Inputs rail), the send (a new thread here linked by
 * fromThreadId, one run, a reply on the input's thread), refusals that leave nothing behind, secret values kept out,
 * and MCP parity. The executor is a fake. Skipped without DATABASE_URL.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import type { Executor } from "../../providers/executor/types.js";
import { RateLimitError, type RateLimiter } from "../../mcp/auth/self-hosted/rate-limit.js";
import type { McpProviders, McpRequestContext } from "../../mcp/context.js";
import { buildMcpServer } from "../../mcp/server.js";
import { registerDocumentTools } from "../../mcp/tools/documents.js";
import { sentAgainText } from "./input-thread-words.js";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import type { Viewer } from "./access.js";
import { createThread, deleteComment, listThreads, setThreadStatus } from "./comments.js";
import {
  inputThreadAnchor,
  inputThreadBody,
  inputThreadsSendRefusal,
  listInputThreads,
  sendWithInputThreads,
  SENT_ON_REPLY,
} from "./input-threads.js";
import { createDocument } from "./service.js";
import { threadDependentsOf } from "./dependents.js";
import { originalLine } from "./input-thread-words.js";
import { ANSWER_BY_NAME_NOTE } from "./agent-formats.js";
import { nativeSendTask } from "./agent-loop.js";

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
  const extraPrincipals: string[] = [];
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
      where: { granteePrincipalId: { in: [docOwner.id, writer.id, reader.id, stranger.id, ...extraPrincipals] } },
    });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.secret.deleteMany({ where: { ownerId: agentOwner.id } });
    await db.agent.delete({ where: { id: agentId } });
    await db.principal.deleteMany({
      where: { id: { in: [agentOwner.id, docOwner.id, writer.id, reader.id, stranger.id, ...extraPrincipals] } },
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
  async function target(inputIds: string[], opts: { agent?: boolean; extra?: string } = {}) {
    const links = inputIds.map((id, i) => `See [input ${i + 1}](/d/${id}) here.`).join("\n\n");
    const doc = await createDocument(db, cipher, {
      ownerId: docOwner.id,
      title: "Critique",
      markdown: `Opening line.\n\n${links}${opts.extra ? `\n\n${opts.extra}` : ""}`,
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
    // The sender wrote it too: credited once, no "sent by" (#721 E10).
    expect(body.split("\n")[0]).toMatch(/^.+'s comment, on "Directions" \(the text "north"\):$/);
    expect(body.split("\n")[0]).not.toContain("sent by");
    expect(body).toContain(": Use key ");
    expect(body.split("\n").at(-1)).toBe(`Original: [Directions](/d/${a.id})`);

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
    // The stored reply names no document or agent (readers of the input may not read the target).
    expect(original.comments.map((c) => c.body).at(-1)).toBe(SENT_ON_REPLY);
    expect(SENT_ON_REPLY).toBe("Sent on to another document's agent.");
    // A reader of the target sees where it went on the input's thread; nobody else does.
    const seen = async (viewer: Viewer) =>
      (await listThreads(db, { documentId: a.id, viewer, filter: "all" })).find((t) => t.id === a.thread.threadId)
        ?.broughtInto;
    // send_status_on_origin_thread (#721): the send's run, by status only, on the thread it was sent from.
    const statusOf = async (status: "running" | "failed" | "succeeded", error: string | null = null) => {
      await db.run.update({ where: { id: out.runId }, data: { status, error } });
      return seen(as(writer));
    };
    expect(await statusOf("running")).toEqual([
      {
        documentId: docId,
        title: "Critique",
        number: 2,
        agentName,
        sendText: `${agentName} is still working on this.`,
      },
    ]);
    // A failure reads fixed words; the run's error text (here a fake secret value) never reaches it.
    const failed = await statusOf("failed", `boom ${SECRET}`);
    expect(failed?.[0]?.sendText).toBe(`Sending to ${agentName} failed: the run failed.`);
    expect(JSON.stringify(failed)).not.toContain(SECRET);
    const failedMcp = await (await connect(writer))("list_comment_threads", { documentId: a.id, filter: "all" });
    expect(failedMcp.json.threadsText).toContain(`Sending to ${agentName} failed: the run failed.`);
    expect(failedMcp.json.threadsText).not.toContain(`boom`);
    expect(await statusOf("succeeded")).toEqual([{ documentId: docId, title: "Critique", number: 2, agentName }]);
    const inputOnly = await db.principal.create({ data: { subject: `it-inputonly-${s}` } });
    extraPrincipals.push(inputOnly.id);
    await grant("document", a.id, inputOnly, "read");
    expect(await seen(as(inputOnly))).toBeUndefined();
    const link = await db.documentShareLink.create({
      data: {
        documentId: a.id,
        tokenHash: createHash("sha256").update(randomUUID()).digest("hex"),
        permission: "view",
        expiresAt: new Date(Date.now() + 86_400_000),
        createdById: docOwner.id,
      },
    });
    const guest = await db.documentGuest.create({ data: { shareLinkId: link.id, name: "Gus" } });
    const guestViewer: Viewer = { kind: "guest", guestId: guest.id, shareLinkId: link.id, permission: "view" };
    expect(await seen(guestViewer)).toBeUndefined();
    // MCP says the same per viewer: the input's threadsText names the target only for its readers.
    const mine = await (await connect(writer))("list_comment_threads", { documentId: a.id, filter: "all" });
    expect(mine.json.threadsText).toContain(`Sent to ${agentName} on "Critique" as #2.`);
    const theirs = await (await connect(inputOnly))("list_comment_threads", { documentId: a.id, filter: "all" });
    expect(theirs.json.threadsText).not.toContain("Critique");
    expect(theirs.json.threadsText).not.toContain(agentName);
    expect(theirs.json.threads.every((t: object) => !("broughtInto" in t))).toBe(true);
    expect(original.comments.at(-1)!.authorId).toBe(writer.id);

    // #721 R16 4.4: resolved on the input after its send, it says the version its send wrote, in the document it was
    // brought into; only for a reader of that document.
    const written = await db.documentVersion.findFirstOrThrow({
      where: { documentId: docId },
      orderBy: { number: "desc" },
    });
    await db.documentVersion.update({ where: { id: written.id }, data: { runId: out.runId } });
    await db.commentThread.update({
      where: { id: a.thread.threadId },
      data: { status: "resolved", resolvedById: writer.id },
    });
    const resolutionFor = async (viewer: Viewer) =>
      (await listThreads(db, { documentId: a.id, viewer, filter: "all" })).find((t) => t.id === a.thread.threadId)
        ?.resolution;
    expect((await resolutionFor(as(writer)))?.usedIn).toBe(written.number);
    expect((await resolutionFor(as(inputOnly)))?.usedIn).toBeNull();
    await db.commentThread.update({ where: { id: a.thread.threadId }, data: { status: "open", resolvedById: null } });
    await db.documentVersion.update({ where: { id: written.id }, data: { runId: written.runId } });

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

  it("two sends of the same input thread at once: one brings it in, the other is comment_thread_already_sent", async () => {
    const a = await input("Directions", "Race me");
    const docId = await target([a.id]);
    const send = () =>
      sendWithInputThreads(db, deps, {
        documentId: docId,
        viewer: as(writer),
        threadIds: [],
        inputThreadIds: [a.thread.threadId],
      });
    const before = new Date();
    const results = await Promise.allSettled([send(), send()]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((refused.reason as Error).message).toBe("comment_thread_already_sent");
    expect(await db.commentThread.count({ where: { fromThreadId: a.thread.threadId } })).toBe(1);
    expect(await db.commentThread.count({ where: { documentId: docId } })).toBe(1);
    const sent = await db.commentThread.findFirstOrThrow({ where: { documentId: docId } });
    expect(sent.sentRunId).not.toBeNull();
    // One run in all: the losing send started none (the file's tests run one at a time).
    expect(await db.run.count({ where: { agentId, trigger: "comment", startedAt: { gte: before } } })).toBe(1);
    expect(await db.comment.count({ where: { threadId: a.thread.threadId, body: SENT_ON_REPLY } })).toBe(1);
    // The database backs it whatever the timing: a second thread from the same input thread is refused by the key.
    await expect(
      createThread(db, cipher, {
        documentId: docId,
        viewer: as(writer),
        anchor: anchor("Opening"),
        body: "again",
        fromThreadId: a.thread.threadId,
      }),
    ).rejects.toThrow("comment_thread_already_sent");
  });

  it("refusals known before writing leave nothing: the hourly limit (counting nothing), an own thread still with the agent", async () => {
    const a = await input("Directions", "Please change");
    const docId = await target([a.id]);
    const counted = vi.fn(async () => {});
    const limited = {
      check: counted,
      peek: async () => {
        throw new RateLimitError("Rate limited.");
      },
    };
    await expect(
      sendWithInputThreads(
        db,
        { ...deps, rateLimiter: limited },
        { documentId: docId, viewer: as(writer), threadIds: [], inputThreadIds: [a.thread.threadId] },
      ),
    ).rejects.toThrow("comment_send_rate_limited");
    expect(counted).not.toHaveBeenCalled();

    // An own thread already sent, its run still going.
    const own = await createThread(db, cipher, {
      documentId: docId,
      viewer: as(writer),
      anchor: anchor("Opening"),
      body: "First",
    });
    await sendWithInputThreads(db, deps, { documentId: docId, viewer: as(writer), threadIds: [own.threadId] });
    await expect(
      sendWithInputThreads(db, deps, {
        documentId: docId,
        viewer: as(writer),
        threadIds: [own.threadId],
        inputThreadIds: [a.thread.threadId],
      }),
    ).rejects.toThrow("comment_thread_already_sent");

    expect(await db.commentThread.count({ where: { fromThreadId: a.thread.threadId } })).toBe(0);
    expect(await db.comment.count({ where: { threadId: a.thread.threadId } })).toBe(1);
    expect((await listInputThreads(db, { documentId: docId, viewer: as(writer) })).total).toBe(1);
  });

  it("a send that starts no run after the threads were made removes them again (the limit counted at the send)", async () => {
    const a = await input("Directions", "Please change");
    const docId = await target([a.id]);
    // No peek: only the send's own count refuses, after the thread exists.
    const late = {
      check: async () => {
        throw new RateLimitError("Rate limited.");
      },
    };
    await expect(
      sendWithInputThreads(
        db,
        { ...deps, rateLimiter: late },
        { documentId: docId, viewer: as(writer), threadIds: [], inputThreadIds: [a.thread.threadId] },
      ),
    ).rejects.toThrow("comment_send_rate_limited");
    expect(await db.commentThread.count({ where: { documentId: docId } })).toBe(0);
    expect(await db.comment.count({ where: { threadId: a.thread.threadId } })).toBe(1);
    expect((await listInputThreads(db, { documentId: docId, viewer: as(writer) })).total).toBe(1);
  });

  it("mentions in an input's comments are quoted as names, never as tokens", async () => {
    const a = await input("Directions", `Ask @[${reader.id}] about it`);
    const docId = await target([a.id]);
    const out = await sendWithInputThreads(db, deps, {
      documentId: docId,
      viewer: as(writer),
      threadIds: [],
      inputThreadIds: [a.thread.threadId],
    });
    const c = await db.comment.findFirstOrThrow({ where: { threadId: out.broughtIn[0].threadId } });
    expect(c.body).not.toContain("@[");
    expect(c.body).toMatch(/Ask @\S.* about it/);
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
    // An earlier mention of the same words is not the link.
    expect(
      inputThreadAnchor(
        "the brief was late.\n\nRead [the brief](/d/cabc12345678901234567890).",
        "cabc12345678901234567890",
      ),
    ).toEqual({ type: "text", quote: "the brief", prefix: "the brief was late.\nRead ", suffix: "." });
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
    expect(long.startsWith(`Ann's comment, on "T" (board):`)).toBe(true);
    expect(long.endsWith("Original: [T](/d/cin)")).toBe(true);
  });

  it("sent_comment_keeps_its_author: credited to who wrote it, sent by the sender, linked by title", () => {
    const thread = {
      input: { id: "cin", title: "Plan [draft]\nTwo", kind: "document" as const },
      place: "board",
      comments: [
        {
          id: "c1",
          author: { kind: "member" as const, name: "Riley Reviewer" },
          body: "Tighten the intro",
          createdAt: new Date(),
          editedAt: null,
          mine: false,
        },
      ],
    };
    const body = inputThreadBody(thread, new Map(), "Marla Owner");
    const lines = body.split("\n");
    expect(lines[0]).toBe(`Riley Reviewer's comment, sent by Marla Owner, on "Plan [draft]\\nTwo" (board):`);
    expect(lines.at(-1)).toBe("Original: [Plan draft Two](/d/cin)");
    expect(originalLine(body)).toEqual({
      rest: lines.slice(0, -1).join("\n"),
      documentId: "cin",
      title: "Plan draft Two",
    });
    // The older form still splits, with no title: the page never shows the raw path.
    expect(originalLine("x\nOriginal: /d/cin")).toEqual({ rest: "x", documentId: "cin", title: null });
    // Every writer's task asks the reply to name the person it answers.
    expect(nativeSendTask("d", 1, ["t"])).toContain(ANSWER_BY_NAME_NOTE);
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

  it("MCP: an input comment this document already quotes is alreadyIn, and a send of it says it went again (#721 E13)", async () => {
    const a = await input("Directions", "Please make the second part much shorter.");
    const b = await input("Overview", "Not quoted anywhere at all, this one.");
    const docId = await target([a.id, b.id], { extra: "> Please make the **second part** much shorter." });
    const call = await connect(writer);
    const listed = await call("list_comment_threads", { documentId: docId });
    const row = (id: string) => listed.json.inputThreads.find((t: { id: string }) => t.id === id);
    expect(row(a.thread.threadId).alreadyIn).toBe(true);
    expect(row(b.thread.threadId)).not.toHaveProperty("alreadyIn");
    const sent = await call("send_threads_to_agent", {
      documentId: docId,
      inputThreadIds: [a.thread.threadId, b.thread.threadId],
    });
    expect(sent.isError).toBe(false);
    expect(sent.json.alreadyIn).toEqual([a.thread.threadId]);
    expect(sent.json.warnings).toEqual([sentAgainText(1)]);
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
