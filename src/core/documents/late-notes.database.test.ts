/**
 * Late verdict notes (#721 change 2) against real PostgreSQL: noteAt set and cleared with the note; a note is late
 * for a document only when it was set after that document was started (its first version's run, else its creation);
 * listed only to readers of the input; sending one makes a thread here (fromReviewerId, fromNoteAt) in one run with
 * any other item, replies nowhere, and keeps a secret value of this document's agent out of the thread, the run task
 * and MCP output; an edited note is listed again; the readers' notice lasts until a version written after the send;
 * the input's review marks the note and names the document; MCP parity. The executor is a fake. Skipped without
 * DATABASE_URL.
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
import { createThread, principalNames } from "./comments.js";
import { lateNoteBody, lateNoteNotices, listInputThreads, sendWithInputThreads } from "./input-threads.js";
import { lateNoteNoticeText, lateVerdictNoticeText, verdictChangedAfterText } from "../work/state.js";
import { listWork, type WorkList } from "../work/rows.js";
import { lateVerdictRowText, waitingSummaryText } from "../work/waiting-summary-text.js";
import { writeStartOf } from "./late-notes.js";
import { getReviewView, reopenDocument, reviewDocument, submitForReview } from "./review.js";
import { dependentsOf } from "./dependents.js";
import { createDocument, publishVersion } from "./service.js";
import { documentPayload } from "../../web/api.js";
import { replaceDocuments } from "./replace.js";
import type { WebDeps } from "../../web/context.js";

const SECRET = "s3cret-late-notes-7212";
const anchor = (quote: string) => ({ type: "text", quote, prefix: "", suffix: "" });

describe.skipIf(!process.env.DATABASE_URL)("late verdict notes (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const executor: Executor = { start: vi.fn(async () => {}), async stop() {} };
  const allow: RateLimiter = { check: async () => {} };
  const deps = { executor, cipher, rateLimiter: allow };
  let agentOwner: Principal;
  let docOwner: Principal;
  let writer: Principal;
  let priya: Principal;
  let reader: Principal;
  let stranger: Principal;
  let agentId: string;
  let priyaName: string;
  const agentName = `it-late-${s}`;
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
    agentOwner = await db.principal.create({ data: { subject: `it-ln-aowner-${s}` } });
    docOwner = await db.principal.create({ data: { subject: `it-ln-downer-${s}` } });
    writer = await db.principal.create({ data: { subject: `it-ln-writer-${s}` } });
    priya = await db.principal.create({ data: { subject: `it-ln-priya-${s}` } });
    reader = await db.principal.create({ data: { subject: `it-ln-reader-${s}` } });
    stranger = await db.principal.create({ data: { subject: `it-ln-stranger-${s}` } });
    priyaName = (await principalNames(db, [priya.id])).get(priya.id)!;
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
    await createSecret(`IT_LN_${s.slice(0, 8)}`, SECRET, agentOwner.id, cipher, db);
    await attachSecret(agentId, `IT_LN_${s.slice(0, 8)}`, agentOwner.id, db);
  });

  afterAll(async () => {
    const owners = [docOwner.id, stranger.id];
    await db.commentThread.updateMany({
      where: { document: { ownerId: { in: owners } } },
      data: { fromThreadId: null, fromReviewerId: null },
    });
    await db.document.deleteMany({ where: { ownerId: { in: owners } } });
    await db.runModelUsage.deleteMany({ where: { run: { agentId } } });
    await db.run.deleteMany({ where: { agentId } });
    const people = [agentOwner.id, docOwner.id, writer.id, priya.id, reader.id, stranger.id];
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: people } } });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.secret.deleteMany({ where: { ownerId: agentOwner.id } });
    await db.agent.delete({ where: { id: agentId } });
    await db.principal.deleteMany({ where: { id: { in: people } } });
    await db.$disconnect();
  });

  /** An input (no agent) in review with Priya as its reviewer; the writer comments, the reader reads it. */
  async function input(title: string, owner = docOwner) {
    const doc = await createDocument(db, cipher, { ownerId: owner.id, title, markdown: "Go north.\n\nThen east." });
    await grant("document", doc.id, writer, "comment");
    if (owner === docOwner) await grant("document", doc.id, reader, "read");
    await submitForReview(db, cipher, { documentId: doc.id, viewer: as(owner), reviewers: [priya.id] });
    return doc.id;
  }

  /** The document written from the inputs: linked to the agent, linking to each; writer writes, reader reads. */
  async function target(inputIds: string[]) {
    const links = inputIds.map((id, i) => `See [input ${i + 1}](/d/${id}) here.`).join("\n\n");
    const doc = await createDocument(db, cipher, {
      ownerId: docOwner.id,
      title: `Critique ${s.slice(0, 4)}`,
      markdown: `Opening line.\n\n${links}`,
      agentId,
    });
    await grant("document", doc.id, writer, "write");
    await grant("document", doc.id, reader, "read");
    return doc.id;
  }

  const verdict = (documentId: string, note?: string, v: "approve" | "request_changes" = "approve") =>
    reviewDocument(db, cipher, {
      documentId,
      viewer: as(priya),
      verdict: v,
      versionNumber: 1,
      ...(note !== undefined ? { note } : {}),
    });
  const reviewerOf = (documentId: string) =>
    db.documentReviewer.findFirstOrThrow({ where: { documentId, principalId: priya.id } });

  it("the page's pointers (#721 E6, R7-4): never my verdicts on its inputs; a closed input's next stage", async () => {
    const x = await input("Directions pointers");
    await verdict(x);
    const d = await target([x]);
    await submitForReview(db, cipher, { documentId: d, viewer: as(docOwner), reviewers: [priya.id] });
    const web = { db, cipher } as unknown as WebDeps;
    // Priya has no verdict on the new document yet: her approval of its input is not carried over (#721 R7-4).
    expect("earlierVerdicts" in (await documentPayload(web, d, as(priya), false))).toBe(false);
    // The approved input is closed: its next stage is the document written from it, for a member who reads it.
    expect((await documentPayload(web, x, as(docOwner), false)).nextStage).toEqual({
      id: d,
      title: `Critique ${s.slice(0, 4)}`,
    });
    // The open document has none.
    expect((await documentPayload(web, d, as(docOwner), false)).nextStage).toBeUndefined();
    // Replaced by a document that does not link it: its Comments on inputs would not list these, so no pointer.
    const mk = async (title: string) =>
      (await createDocument(db, cipher, { ownerId: docOwner.id, title, markdown: "x", agentId })).id;
    const y = await mk("Directions unlinked");
    const other = await mk("Unrelated");
    await replaceDocuments(db, cipher, { byDocumentId: other, replacedIds: [y], viewer: as(docOwner) });
    expect((await documentPayload(web, y, as(docOwner), false)).nextStage).toBeUndefined();
  });

  it("Next is the immediate next stage, not the newest, and stays after a Reopen (#721 R7-5)", async () => {
    const web = { db, cipher } as unknown as WebDeps;
    const owner = as(docOwner);
    const x = (await createDocument(db, cipher, { ownerId: docOwner.id, title: "Directions next", markdown: "x" })).id;
    const mk = async (title: string, inputs: string[]) =>
      (
        await createDocument(db, cipher, {
          ownerId: docOwner.id,
          title,
          markdown: inputs.map((id) => `[in](/d/${id})`).join(" "),
          agentId,
        })
      ).id;
    const critique = await mk("Critique next", [x]);
    const proposal = await mk("Proposal next", [x, critique]);
    expect(await dependentsOf(db, x)).toEqual(expect.arrayContaining([critique, proposal]));
    await submitForReview(db, cipher, { documentId: x, viewer: owner, reviewers: [docOwner.id] });
    await reviewDocument(db, cipher, { documentId: x, viewer: owner, verdict: "approve", versionNumber: 1 });
    expect((await documentPayload(web, x, owner, false)).nextStage?.id).toBe(critique);
    await reopenDocument(db, cipher, { documentId: x, viewer: owner });
    expect((await documentPayload(web, x, owner, false)).nextStage?.id).toBe(critique);
  });

  it("noteAt is set with a verdict's note, moved by Save note, and cleared with the note", async () => {
    const x = await input("Directions noteAt");
    await verdict(x);
    expect((await reviewerOf(x)).noteAt).toBeNull();
    await verdict(x, "first");
    const first = (await reviewerOf(x)).noteAt;
    expect(first).not.toBeNull();
    await verdict(x, "second");
    const second = (await reviewerOf(x)).noteAt!;
    expect(second.getTime()).toBeGreaterThanOrEqual(first!.getTime());
    await verdict(x, "");
    const cleared = await reviewerOf(x);
    expect(cleared.note).toBeNull();
    expect(cleared.noteAt).toBeNull();
  });

  it("late only when the note was set after the document was started: its first version's run, else its creation", async () => {
    const x = await input("Directions timing");
    await verdict(x, "with the verdict");
    const d = await target([x]);
    // Given before the document was made: not late.
    expect((await listInputThreads(db, { documentId: d, viewer: as(writer) })).notes).toEqual([]);
    await verdict(x, "added later");
    const listed = await listInputThreads(db, { documentId: d, viewer: as(writer) });
    expect(listed.notes.map((n) => [n.reviewer, n.verdict, n.note])).toEqual([[priyaName, "approved", "added later"]]);
    expect(listed.total).toBe(1);
    // With a writing run that started after the note was set, the same note is not late.
    const run = await db.run.create({
      data: {
        agentId,
        status: "succeeded",
        trigger: "manual",
        startedAt: new Date((await reviewerOf(x)).noteAt!.getTime() + 60_000),
      },
    });
    await db.documentVersion.updateMany({ where: { documentId: d, number: 1 }, data: { runId: run.id } });
    expect((await writeStartOf(db, d))?.getTime()).toBe(run.startedAt.getTime());
    expect((await listInputThreads(db, { documentId: d, viewer: as(writer) })).notes).toEqual([]);
  });

  it("listed only to readers of the input; never on a document whose viewer can't read it", async () => {
    const hidden = await input("Private directions", stranger);
    const d = await target([hidden]);
    await verdict(hidden, "late and private");
    expect((await listInputThreads(db, { documentId: d, viewer: as(reader) })).notes).toEqual([]);
    expect(await lateNoteNotices(db, { documentId: d, viewer: as(reader) })).toEqual([]);
    // The writer may comment on it: listed to them.
    expect((await listInputThreads(db, { documentId: d, viewer: as(writer) })).notes).toHaveLength(1);
  });

  it("send: a thread here (fromReviewerId, fromNoteAt) in one run with an own thread, no reply anywhere, secrets kept out; the notice lasts until a new version; an edit lists it again", async () => {
    const x = await input("Directions send");
    await verdict(x, "with the verdict");
    const d = await target([x]);
    await verdict(x, `Late: rotate ${SECRET} first`);
    const reviewer = await reviewerOf(x);
    // The input has no agent: its stored note keeps the value. Its readers already read it there.
    expect(reviewer.note).toContain(SECRET);
    expect(await lateNoteNotices(db, { documentId: d, viewer: as(reader) })).toEqual([
      { id: reviewer.id, inputDocumentId: x, reviewer: priyaName, sentAs: null, changedTo: null },
    ]);
    expect(lateNoteNoticeText(priyaName)).toBe(
      `${priyaName} added a note to their verdict after this was written. It isn't reflected below.`,
    );
    const own = await createThread(db, cipher, {
      documentId: d,
      viewer: as(writer),
      anchor: anchor("Opening"),
      body: "Also this",
    });
    const inputComments = await db.comment.count({ where: { thread: { documentId: x } } });

    const out = await sendWithInputThreads(db, deps, {
      documentId: d,
      viewer: as(writer),
      threadIds: [own.threadId],
      inputThreadIds: [reviewer.id],
    });
    expect(out.broughtIn).toEqual([{ inputThreadId: reviewer.id, threadId: expect.any(String), number: 2 }]);
    const made = await db.commentThread.findUniqueOrThrow({
      where: { id: out.broughtIn[0].threadId },
      include: { comments: true },
    });
    expect(made.fromReviewerId).toBe(reviewer.id);
    expect(made.fromNoteAt?.getTime()).toBe(reviewer.noteAt!.getTime());
    expect(made.anchor).toMatchObject({ quote: "input 1" });
    const body = made.comments[0].body;
    expect(body.split("\n")[0]).toBe(
      `${priyaName}'s note on their verdict on "Directions send", added after this was written:`,
    );
    expect(body.split("\n").at(-1)).toBe(`Original: [Directions send](/d/${x})`);
    expect(body).toContain("Late: rotate ");
    expect(body).not.toContain(SECRET);
    // One run for both; its task names thread ids only and never the value.
    const run = await db.run.findUniqueOrThrow({ where: { id: out.runId } });
    expect(run.taskOverride).toContain(own.threadId);
    expect(run.taskOverride).toContain(made.id);
    expect(run.taskOverride).not.toContain(SECRET);
    // No reply anywhere for a note: the input's comments are as they were.
    expect(await db.comment.count({ where: { thread: { documentId: x } } })).toBe(inputComments);
    // No longer listed; the notice stays (sent in as #2) until a version written after the send exists.
    const after = await listInputThreads(db, { documentId: d, viewer: as(writer) });
    expect(after.notes).toEqual([]);
    expect(after.notices).toEqual([
      { id: reviewer.id, inputDocumentId: x, reviewer: priyaName, sentAs: 2, changedTo: null },
    ]);
    // A second send of the same note: already sent.
    await expect(
      sendWithInputThreads(db, deps, {
        documentId: d,
        viewer: as(writer),
        threadIds: [],
        inputThreadIds: [reviewer.id],
      }),
    ).rejects.toThrow("comment_thread_already_sent");
    await publishVersion(db, cipher, {
      documentId: d,
      markdown: `Opening line, with the note.\n\nSee [input 1](/d/${x}) here.`,
      via: "editor",
      createdById: docOwner.id,
    });
    expect(await lateNoteNotices(db, { documentId: d, viewer: as(reader) })).toEqual([]);
    // Edited again: listed again, and the notice is back.
    await verdict(x, "Late, and edited");
    const again = await listInputThreads(db, { documentId: d, viewer: as(writer) });
    expect(again.notes.map((n) => n.note)).toEqual(["Late, and edited"]);
    expect(again.notices.map((n) => n.sentAs)).toEqual([null]);
  });

  it("the input's review marks a late note and names the document written from it, for its readers", async () => {
    const x = await input("Directions marked");
    await verdict(x, "on time");
    const d = await target([x]);
    const title = (await db.document.findUniqueOrThrow({ where: { id: d } })).title;
    expect((await getReviewView(db, x, as(priya))).reviewers[0].noteLate).toBeUndefined();
    await verdict(x, "too late");
    const view = await getReviewView(db, x, as(priya));
    // Priya can't read the Critique: nothing names it to her.
    expect(view.writtenFrom).toBeNull();
    await grant("document", d, priya, "read");
    const readable = await getReviewView(db, x, as(priya));
    expect(readable.writtenFrom).toEqual({ title, owner: expect.any(String), agent: agentName });
    expect(readable.reviewers[0].noteLate).toEqual({ title, router: null });
  });

  it("MCP: inputThreads lists a late_note row (note in the wrapped text), send takes its id, get_document has the notice", async () => {
    const x = await input("Directions MCP");
    await verdict(x, "on time");
    const d = await target([x]);
    await verdict(x, `MCP late ${SECRET}`, "request_changes");
    const reviewer = await reviewerOf(x);
    const call = await connect(writer);
    const listed = await call("list_comment_threads", { documentId: d });
    expect(listed.json.inputThreadsTotal).toBe(1);
    expect(listed.json.inputThreads).toEqual([
      {
        kind: "late_note",
        id: reviewer.id,
        inputDocumentId: x,
        inputKind: "document",
        verdict: "changes_requested",
        // Approved on time, then changed with the note: a late verdict change too (#721 recovery 2).
        changedTo: "changes_requested",
        noteAt: reviewer.noteAt!.toISOString(),
      },
    ]);
    expect(listed.json.inputThreadsText).toMatch(/^<untrusted/);
    expect(listed.json.inputThreadsText).toContain(
      `"${priyaName}" changed their verdict to request changes after this was written:`,
    );
    const got = await call("get_document", { documentId: d, omitContent: true });
    expect(got.json.lateNotes).toEqual([
      { id: reviewer.id, inputDocumentId: x, sentAsThreadNumber: null, changedTo: "changes_requested" },
    ]);
    expect(got.json.reviewText).toContain(lateVerdictNoticeText(JSON.stringify(priyaName), "changes_requested"));

    const sent = await call("send_threads_to_agent", { documentId: d, inputThreadIds: [reviewer.id] });
    expect(sent.isError).toBe(false);
    expect(sent.json.broughtIn).toHaveLength(1);
    expect(sent.text).not.toContain(SECRET);
    const threads = await call("list_comment_threads", { documentId: d });
    expect(threads.json.inputThreadsTotal).toBe(0);
    expect(threads.json.threadsText).toContain(`"Directions MCP" to request changes after this was written.`);
    expect(threads.json.threadsText).not.toContain(SECRET);
    const after = await call("get_document", { documentId: d, omitContent: true });
    expect(after.json.lateNotes).toEqual([
      { id: reviewer.id, inputDocumentId: x, sentAsThreadNumber: 1, changedTo: "changes_requested" },
    ]);
  });

  it("a late verdict change (#721 recovery 2): listed and noticed as a late note, marked on the input, asked on Waiting for me, sent on; secrets kept out", async () => {
    const x = await input("Directions change");
    await verdict(x);
    const d = await target([x]);
    const title = (await db.document.findUniqueOrThrow({ where: { id: d } })).title;
    // The same verdict again after the start is no change: nothing is late.
    expect((await listInputThreads(db, { documentId: d, viewer: as(writer) })).notes).toEqual([]);
    // Priya changes her mind after the Critique was started, with a note holding the agent's secret value.
    await verdict(x, `Changed: rotate ${SECRET}`, "request_changes");
    const reviewer = await reviewerOf(x);
    const listed = await listInputThreads(db, { documentId: d, viewer: as(writer) });
    expect(listed.notes).toMatchObject([
      { id: reviewer.id, changedTo: "changes_requested", verdict: "changes_requested" },
    ]);
    expect(listed.notices).toMatchObject([{ id: reviewer.id, changedTo: "changes_requested", sentAs: null }]);
    expect(lateVerdictNoticeText(priyaName, "changes_requested")).toBe(
      `${priyaName} changed their verdict to request changes after this was written. It isn't reflected below.`,
    );
    // The input's own review says the document written from it does not see the change.
    const xr = (await getReviewView(db, x, as(docOwner), cipher)).reviewers.find((r) => r.id === reviewer.id)!;
    expect(xr.verdictLate).toEqual({ title, router: null });
    expect(verdictChangedAfterText(xr.verdictLate!)).toBe(
      `changed after ${title} was started: it does not see the change`,
    );

    // Waiting for me asks the document's owner (who also owns the input): Send on and Open.
    const waiting = (await listWork(db, docOwner.id, { tab: "waiting", cipher })) as WorkList;
    const ask = waiting.summary!.lateVerdicts!.find((a) => a.id === reviewer.id)!;
    expect(ask).toMatchObject({
      documentId: d,
      title,
      reviewer: priyaName,
      changedTo: "changes_requested",
      canSend: true,
    });
    expect(lateVerdictRowText(ask)).toBe(
      `${priyaName} changed their verdict to request changes after ${title} was started`,
    );
    // Counted in the top line with what else needs them (other tests here change verdicts too).
    const n = waiting.summary!.lateVerdicts!.length;
    expect(waitingSummaryText({ ...waiting.summary!, needs: 0, newest: null, briefs: [] }, new Date())).toMatch(
      new RegExp(`^${n} things? needs? you\\.`),
    );
    // The badge is one count on every tab (#721 E1): Active counts the late verdict changes without building them.
    const active = (await listWork(db, docOwner.id, { tab: "active", cipher })) as WorkList;
    expect(active.counts.waiting).toBe(waiting.counts.waiting);
    expect(JSON.stringify(active)).not.toContain(SECRET);
    // Names, titles and ids only: the note (and the secret value in it) never reaches the row.
    expect(JSON.stringify(waiting)).not.toContain(SECRET);
    expect(JSON.stringify(waiting)).not.toContain("Changed: rotate");
    // A stranger (owns neither) is not asked.
    expect(((await listWork(db, stranger.id, { tab: "waiting", cipher })) as WorkList).summary!.lateVerdicts).toEqual(
      [],
    );

    // Sent on: a thread here that says what it was changed to, the secret value redacted; no longer asked.
    const out = await sendWithInputThreads(db, deps, {
      documentId: d,
      viewer: as(docOwner),
      threadIds: [],
      inputThreadIds: [reviewer.id],
    });
    const made = await db.commentThread.findUniqueOrThrow({
      where: { id: out.broughtIn[0].threadId },
      include: { comments: true },
    });
    const body = made.comments[0].body;
    expect(body.split("\n")[0]).toBe(
      `${priyaName} changed their verdict on "Directions change" to request changes after this was written.`,
    );
    expect(body).not.toContain(SECRET);
    expect((await db.run.findUniqueOrThrow({ where: { id: out.runId } })).taskOverride).not.toContain(SECRET);
    expect((await listInputThreads(db, { documentId: d, viewer: as(writer) })).notes).toEqual([]);
    const after = (await listWork(db, docOwner.id, { tab: "waiting", cipher })) as WorkList;
    expect(after.summary!.lateVerdicts!.some((a) => a.id === reviewer.id)).toBe(false);
  });

  it("the body helper: head, note, original; a long note is cut to fit", () => {
    const note = { reviewer: "Priya", input: { id: "x1", title: "T", kind: "document" as const }, note: "n" };
    expect(lateNoteBody(note)).toBe(
      `Priya's note on their verdict on "T", added after this was written:\nn\nOriginal: [T](/d/x1)`,
    );
    const long = lateNoteBody({ ...note, note: "y".repeat(50_000) });
    expect(long.endsWith("Original: [T](/d/x1)")).toBe(true);
    expect(long.length).toBeLessThanOrEqual(10_000);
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
