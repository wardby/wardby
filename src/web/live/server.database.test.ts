/**
 * The live co-editing server end to end against real PostgreSQL: real WebSockets, real Hocuspocus clients,
 * signed in with real web sessions. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import type { DocumentEvent, DocumentEventBus } from "../../core/documents/events.js";
import { LIVE_FIELD, liveDocToMarkdown, liveSchema } from "../../core/documents/live/markdown.js";
import { LIVE_ANCHORS } from "../../core/documents/live/anchors.js";
import { createLiveState, issueLiveTicket, loadLiveState, saveLiveState } from "../../core/documents/live/store.js";
import { createThread } from "../../core/documents/comments.js";
import { createDocument, publishVersion } from "../../core/documents/service.js";
import { attachSecret, createSecret } from "../../core/secrets.js";
import { createWebSession } from "../session.js";
import { createLiveServer, LIVE_META, type LiveServer } from "./server.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!process.env.DATABASE_URL)("live co-editing server (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const docs: string[] = [];
  const listeners = new Set<(e: DocumentEvent) => void>();
  const bus = {
    subscribe: (l: (e: DocumentEvent) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    connected: () => true,
    onState: () => () => undefined,
    close: async () => undefined,
  } as unknown as DocumentEventBus;
  const emit = (e: DocumentEvent) => listeners.forEach((l) => l(e));
  let ann: Principal;
  let bo: Principal;
  let cy: Principal;
  let http: Server;
  let live: LiveServer;
  let port = 0;

  async function start(): Promise<void> {
    live = createLiveServer({
      db,
      cipher,
      canonicalUri: "http://localhost/mcp",
      authMode: "self-hosted",
      bus,
      replica: "127.0.0.1:1",
      timings: { storeDebounceMs: 100, storeMaxDebounceMs: 300 },
    });
    http = createServer((_req, res) => res.writeHead(404).end());
    http.on("upgrade", (req, socket, head) => {
      if (!live.handleUpgrade(req, socket, head)) socket.destroy();
    });
    await new Promise<void>((r) => http.listen(port, "127.0.0.1", () => r()));
    port = (http.address() as AddressInfo).port;
  }
  async function stop(): Promise<void> {
    await live.close();
    http.closeAllConnections();
    await new Promise<void>((r) => http.close(() => r()));
  }

  const cookieFor = async (p: Principal) =>
    (await createWebSession(db, { principalId: p.id }, { secure: false })).cookie.split(";")[0];

  async function client(p: Principal, documentId: string, opts: { ticket?: string; initial?: Uint8Array } = {}) {
    const cookie = await cookieFor(p);
    class Socket extends WebSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(url, protocols, { headers: { cookie } });
      }
    }
    const ydoc = new Y.Doc();
    if (opts.initial) Y.applyUpdate(ydoc, opts.initial);
    let synced = false;
    let failed = false;
    let reason = "";
    const stateless: string[] = [];
    const socket = new HocuspocusProviderWebsocket({
      url: `ws://127.0.0.1:${port}/d/live/${documentId}`,
      WebSocketPolyfill: Socket,
      maxAttempts: 1,
    });
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: documentId,
      document: ydoc,
      token: () => JSON.stringify({ epoch: ydoc.getMap(LIVE_META).get("epoch"), ticket: opts.ticket }),
      onSynced: ({ state }) => {
        synced ||= state;
      },
      onAuthenticationFailed: (e) => {
        failed = true;
        reason = e.reason;
      },
      onStateless: ({ payload }) => {
        stateless.push(payload);
      },
    });
    provider.attach();
    for (let i = 0; i < 40 && !synced && !failed; i++) await sleep(50);
    const paragraph = (needle: string) => {
      for (const n of ydoc.getXmlFragment(LIVE_FIELD).toArray()) {
        if (!(n instanceof Y.XmlElement)) continue;
        for (const c of n.toArray()) if (c instanceof Y.XmlText && c.toString().includes(needle)) return c;
      }
      throw new Error(`no paragraph with ${needle}`);
    };
    return {
      ydoc,
      synced: () => synced,
      failed: () => failed,
      reason: () => reason,
      stateless,
      markdown: () => liveDocToMarkdown(ydoc),
      append: (needle: string, text: string) => {
        const t = paragraph(needle);
        ydoc.transact(() => t.insert(t.length, text));
      },
      insertAt: (needle: string, offset: number, text: string) => {
        const t = paragraph(needle);
        ydoc.transact(() => t.insert(t.toString().indexOf(needle) + offset, text));
      },
      remove: (needle: string) => {
        const t = paragraph(needle);
        ydoc.transact(() => t.delete(t.toString().indexOf(needle), needle.length));
      },
      /** What the page does for a comment: its range as positions in the shared document. */
      anchor: (threadId: string, needle: string) => {
        const t = paragraph(needle);
        const at = t.toString().indexOf(needle);
        ydoc.getMap(LIVE_ANCHORS).set(threadId, {
          from: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, at)),
          to: Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(t, at + needle.length)),
        });
      },
      close: () => {
        provider.destroy();
        socket.destroy();
      },
    };
  }

  const storedMarkdown = async (documentId: string) => {
    const stored = await loadLiveState(db, documentId);
    if (!stored) return null;
    const d = new Y.Doc();
    Y.applyUpdate(d, stored.state);
    return liveDocToMarkdown(d);
  };
  const newDoc = async (extra: { agentId?: string } = {}) => {
    const doc = await createDocument(db, cipher, {
      ownerId: ann.id,
      title: "Plan",
      markdown: "# Plan\n\nAnn writes here.\n\nBo writes here.\n",
      ...extra,
    });
    docs.push(doc.id);
    return doc.id;
  };
  const grant = (documentId: string, who: Principal, level: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: who.id,
        granteeKey: `principal:${who.id}`,
        level,
      },
    });

  beforeAll(async () => {
    [ann, bo, cy] = await Promise.all(
      ["ann", "bo", "cy"].map((n) => db.principal.create({ data: { subject: `live-${n}-${s}` } })),
    );
    await start();
  });
  afterAll(async () => {
    await stop();
    await db.document.deleteMany({ where: { id: { in: docs } } });
    await db.$disconnect();
  });

  it("a writer joins from the latest version, edits, and the edit is saved", async () => {
    const id = await newDoc();
    const a = await client(ann, id);
    expect(a.synced()).toBe(true);
    expect(a.markdown()).toContain("Ann writes here.");
    expect(await db.documentLiveVersionState.count({ where: { documentId: id, versionNumber: 1 } })).toBe(1);
    a.append("Ann writes", " Edited.");
    await sleep(600);
    expect(await storedMarkdown(id)).toContain("Ann writes here. Edited.");
    a.close();
  });

  it("two people see each other's edits", async () => {
    const id = await newDoc();
    await grant(id, bo, "write");
    const a = await client(ann, id);
    const b = await client(bo, id);
    a.append("Ann writes", " A1.");
    b.append("Bo writes", " B1.");
    await sleep(300);
    expect(a.markdown()).toContain("Bo writes here. B1.");
    expect(b.markdown()).toContain("Ann writes here. A1.");
    a.close();
    b.close();
  });

  it("comment access joins read-only; no access is refused", async () => {
    const id = await newDoc();
    await grant(id, bo, "comment");
    const a = await client(ann, id);
    const b = await client(bo, id);
    expect(b.synced()).toBe(true);
    b.append("Bo writes", " READ-ONLY-EDIT");
    await sleep(600);
    expect(a.markdown()).not.toContain("READ-ONLY-EDIT");
    expect(await storedMarkdown(id)).not.toContain("READ-ONLY-EDIT");
    const c = await client(cy, id);
    expect(c.synced()).toBe(false);
    a.close();
    b.close();
    c.close();
  });

  it("an approved document is read-only for everyone, switched live; reopening restores editing", async () => {
    const id = await newDoc();
    await grant(id, bo, "write");
    const a = await client(ann, id);
    const b = await client(bo, id);
    await db.document.update({ where: { id }, data: { reviewState: "approved" } });
    emit({ documentId: id, kind: "review" });
    await sleep(300);
    a.append("Ann writes", " LOCKED-EDIT");
    await sleep(300);
    expect(b.markdown()).not.toContain("LOCKED-EDIT");
    const late = await client(bo, id);
    late.append("Bo writes", " LATE-EDIT");
    await sleep(300);
    expect(b.markdown()).not.toContain("LATE-EDIT");
    late.close();
    await db.document.update({ where: { id }, data: { reviewState: "draft" } });
    emit({ documentId: id, kind: "review" });
    await sleep(300);
    b.append("Bo writes", " REOPENED-EDIT");
    await sleep(300);
    a.close();
    const check = await client(ann, id);
    expect(check.markdown()).toContain("REOPENED-EDIT");
    expect(check.markdown()).not.toContain("LOCKED-EDIT");
    b.close();
    check.close();
  });

  it("a member with only a share link joins with a single-use ticket", async () => {
    const id = await newDoc();
    const without = await client(cy, id);
    expect(without.synced()).toBe(false);
    without.close();
    const ticket = await issueLiveTicket(db, { documentId: id, principalId: cy.id, readOnly: true });
    const a = await client(ann, id);
    const c = await client(cy, id, { ticket });
    expect(c.synced()).toBe(true);
    c.append("Bo writes", " CY-EDIT");
    await sleep(300);
    expect(a.markdown()).not.toContain("CY-EDIT");
    c.close();
    const again = await client(cy, id, { ticket });
    expect(again.synced()).toBe(false);
    expect(again.reason()).toBe("document_not_found");
    again.close();
    a.close();
  });

  it("an edit that would show a secret value is refused before anyone else gets it", async () => {
    const FAKE = `sk-fake-${randomUUID()}`;
    const agent = await db.agent.create({
      data: { name: `live-agent-${s}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: ann.id },
    });
    await createSecret(`live-secret-${s}`, FAKE, ann.id, cipher, db);
    await attachSecret(agent.id, `live-secret-${s}`, ann.id, db);
    const id = await newDoc({ agentId: agent.id });
    await grant(id, bo, "write");
    const a = await client(ann, id);
    const b = await client(bo, id);
    b.append("Bo writes", ` ${FAKE}`);
    await sleep(600);
    expect(a.markdown()).not.toContain(FAKE);
    expect(await storedMarkdown(id)).not.toContain(FAKE);
    expect(b.stateless.some((p) => p.includes("edit_refused"))).toBe(true);
    a.close();
    b.close();
    await db.document.deleteMany({ where: { agentId: agent.id } });
    await db.agentSecret.deleteMany({ where: { agentId: agent.id } });
    await db.secret.deleteMany({ where: { name: `live-secret-${s}`, ownerId: ann.id } });
    await db.agent.delete({ where: { id: agent.id } });
  });

  it("a browser that changes the server's record (history epoch, editor) is refused before anyone gets it", async () => {
    const id = await newDoc();
    await grant(id, bo, "write");
    const a = await client(ann, id);
    const b = await client(bo, id);
    const epoch = a.ydoc.getMap(LIVE_META).get("epoch");
    b.ydoc.transact(() => b.ydoc.getMap(LIVE_META).set("epoch", "forged"));
    b.ydoc.transact(() => b.ydoc.getMap(LIVE_META).set("editor", ann.id));
    await sleep(400);
    expect(a.ydoc.getMap(LIVE_META).get("epoch")).toBe(epoch);
    expect(b.stateless.some((p) => p.includes("edit_refused"))).toBe(true);
    a.close();
    b.close();
  });

  it("a document with formatting the editor cannot keep never goes live (nothing would be dropped)", async () => {
    const doc = await createDocument(db, cipher, {
      ownerId: ann.id,
      title: "Lossy",
      markdown: "# Plan\n\n![diagram](https://example.com/d.png)\n\n- [ ] a checklist item\n",
    });
    docs.push(doc.id);
    const a = await client(ann, doc.id);
    expect(a.synced()).toBe(false);
    expect(await loadLiveState(db, doc.id)).toBeNull();
    a.close();
  });

  const versions = (documentId: string) =>
    db.documentVersion.findMany({
      where: { documentId },
      orderBy: { number: "asc" },
      select: { number: true, via: true, createdById: true, baseNumber: true, markdown: true },
    });

  it("saves edits as a version after a pause, credited to the editor; opening alone saves nothing", async () => {
    const id = await newDoc();
    const a = await client(ann, id);
    await sleep(600);
    expect((await versions(id)).length).toBe(1);
    a.append("Ann writes", " Checkpointed.");
    await sleep(800);
    const vs = await versions(id);
    expect(vs.length).toBe(2);
    expect(vs[1]).toMatchObject({ via: "editor", createdById: ann.id, baseNumber: 1 });
    expect(vs[1].markdown).toContain("Ann writes here. Checkpointed.");
    a.close();
  });

  it("merges a publish based on an older version: everyone's edits kept, nothing applied twice", async () => {
    const id = await newDoc();
    const a = await client(ann, id);
    a.append("Ann writes", " A-EDIT.");
    await sleep(800); // checkpoint: v2
    expect((await versions(id)).length).toBe(2);
    // An agent read v1 and adds a line; the live document has moved on (v2).
    const v1 = (await versions(id))[0].markdown!;
    const out = await publishVersion(db, cipher, {
      documentId: id,
      markdown: v1.replace("Bo writes here.", "Bo writes here. AGENT-LINE."),
      via: "agent",
      expectedNumber: 1,
    });
    emit({ documentId: id, kind: "version" }); // what the real documents bus delivers
    expect(out.number).toBe(3);
    // The saved version is the whole document: the agent's line merged with Ann's edit, based on v2.
    const v3 = (await versions(id))[2];
    expect(v3).toMatchObject({ via: "agent", baseNumber: 2 });
    expect(v3.markdown).toContain("Ann writes here. A-EDIT.");
    expect(v3.markdown).toContain("Bo writes here. AGENT-LINE.");
    await sleep(600);
    expect(a.markdown()).toContain("Ann writes here. A-EDIT.");
    expect(a.markdown()).toContain("Bo writes here. AGENT-LINE.");
    expect(a.markdown().split("AGENT-LINE").length - 1).toBe(1);
    expect(a.markdown().split("A-EDIT").length - 1).toBe(1);
    // The next checkpoint saves both (v4, based on the agent's v3).
    a.append("Bo writes", " MORE.");
    await sleep(800);
    const last = (await versions(id)).at(-1)!;
    expect(last).toMatchObject({ via: "editor", baseNumber: 3 });
    expect(last.markdown).toContain("A-EDIT.");
    expect(last.markdown).toContain("AGENT-LINE.");
    a.close();
  });

  it("merges versions published while no one had it open on the next open", async () => {
    const id = await newDoc();
    const a = await client(ann, id);
    a.append("Ann writes", " FIRST.");
    await sleep(800);
    a.close();
    await sleep(300);
    const latest = (await versions(id)).at(-1)!;
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: latest.markdown!.replace("Bo writes here.", "Bo writes here. WHILE-CLOSED."),
      via: "mcp",
      expectedNumber: latest.number,
    });
    emit({ documentId: id, kind: "version" }); // what the real documents bus delivers
    const b = await client(ann, id);
    expect(b.markdown()).toContain("FIRST.");
    expect(b.markdown()).toContain("WHILE-CLOSED.");
    b.close();
  });

  it("a version the editor cannot keep ends live editing for that document instead of losing content", async () => {
    const id = await newDoc();
    const a = await client(ann, id);
    await sleep(300);
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Plan\n\n![diagram](https://example.com/d.png)\n",
      via: "mcp",
      expectedNumber: 1,
    });
    emit({ documentId: id, kind: "version" }); // what the real documents bus delivers
    await sleep(600);
    expect(await loadLiveState(db, id)).toBeNull();
    a.close();
    const again = await client(ann, id);
    expect(again.synced()).toBe(false);
    again.close();
  });

  it("refuses a publish based on a version whose state is no longer kept", async () => {
    const id = await newDoc();
    const a = await client(ann, id);
    a.append("Ann writes", " V2.");
    await sleep(800);
    await db.documentLiveVersionState.deleteMany({ where: { documentId: id, versionNumber: 1 } });
    await expect(
      publishVersion(db, cipher, { documentId: id, markdown: "# Plan\n\nx\n", via: "mcp", expectedNumber: 1 }),
    ).rejects.toThrow("document_base_unavailable");
    a.close();
  });

  it("a comment's quote follows edits inside its words; it goes outdated only when they are deleted", async () => {
    const id = await newDoc();
    await grant(id, bo, "write");
    const t = await createThread(db, cipher, {
      documentId: id,
      viewer: { kind: "principal", principalId: ann.id },
      anchor: { type: "text", quote: "Ann writes", prefix: "", suffix: " here." },
      body: "Who?",
    });
    const a = await client(ann, id);
    a.anchor(t.threadId, "Ann writes");
    a.insertAt("Ann writes", "Ann ".length, "really ");
    await sleep(800);
    let row = await db.commentThread.findUniqueOrThrow({ where: { id: t.threadId } });
    expect(row.status).toBe("open");
    expect((row.anchor as { quote: string }).quote).toBe("Ann really writes");
    // An agent's publish that changes the quoted words does not mark it outdated either.
    const latest = (await versions(id)).at(-1)!;
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: latest.markdown!.replace("Ann really writes", "Ann really truly writes"),
      via: "agent",
      expectedNumber: latest.number,
    });
    emit({ documentId: id, kind: "version" }); // what the real documents bus delivers
    await sleep(800);
    row = await db.commentThread.findUniqueOrThrow({ where: { id: t.threadId } });
    expect(row.status).toBe("open");
    expect((row.anchor as { quote: string }).quote).toBe("Ann really truly writes");
    // Its words deleted: outdated.
    a.remove("Ann really truly writes here.");
    a.append("Bo writes", " (Ann left.)");
    await sleep(800);
    row = await db.commentThread.findUniqueOrThrow({ where: { id: t.threadId } });
    expect(row.status).toBe("outdated");
    a.close();
  });

  it("a diagram thread keeps its block, shape and line breaks through a live edit elsewhere", async () => {
    const source = "flowchart LR\n  A[Write] --> B{Reviewed?}";
    const doc = await createDocument(db, cipher, {
      ownerId: ann.id,
      title: "Plan",
      markdown: `# Plan\n\nAnn writes here.\n\n\`\`\`mermaid\n${source}\n\`\`\`\n`,
    });
    docs.push(doc.id);
    const viewer = { kind: "principal" as const, principalId: ann.id };
    const whole = await createThread(db, cipher, {
      documentId: doc.id,
      viewer,
      anchor: { type: "text", quote: source, prefix: "", suffix: "", block: "diagram" },
      body: "The flow?",
    });
    const shape = await createThread(db, cipher, {
      documentId: doc.id,
      viewer,
      anchor: { type: "text", quote: "B{Reviewed?}", prefix: "A[Write] --> ", suffix: "", block: "diagram", node: "B" },
      body: "Who reviews?",
    });
    const a = await client(ann, doc.id);
    a.anchor(whole.threadId, source);
    a.anchor(shape.threadId, "B{Reviewed?}");
    // An edit elsewhere, then one inside the diagram before the shape: both threads move and stay what they were.
    a.append("Ann writes", " More.");
    a.insertAt("A[Write]", "A[Write".length, " it");
    await sleep(800);
    const [w, s] = await Promise.all(
      [whole.threadId, shape.threadId].map((id) => db.commentThread.findUniqueOrThrow({ where: { id } })),
    );
    expect(w.status).toBe("open");
    expect(w.anchor).toMatchObject({ block: "diagram", quote: "flowchart LR\nA[Write it] --> B{Reviewed?}" });
    expect(w.anchor).not.toHaveProperty("node");
    expect(s.status).toBe("open");
    expect(s.anchor).toMatchObject({ block: "diagram", node: "B", quote: "B{Reviewed?}" });
    a.close();
  });

  it("a comment stays open when its paragraph's text is written back the same (its words never went)", async () => {
    const id = await newDoc();
    const t = await createThread(db, cipher, {
      documentId: id,
      viewer: { kind: "principal", principalId: ann.id },
      anchor: { type: "text", quote: "Ann writes", prefix: "", suffix: " here." },
      body: "Who?",
    });
    const a = await client(ann, id);
    a.anchor(t.threadId, "Ann writes");
    await sleep(500);
    // One change deletes the paragraph's text and writes the same text back: the positions are on deleted text.
    const texts: Y.XmlText[] = [];
    const walk = (n: Y.XmlFragment | Y.XmlElement) =>
      n.toArray().forEach((c) => (c instanceof Y.XmlText ? texts.push(c) : c instanceof Y.XmlElement && walk(c)));
    walk(a.ydoc.getXmlFragment("default"));
    const p = texts.find((x) => x.toString().includes("Ann writes here."))!;
    a.ydoc.transact(() => {
      const s = p.toString();
      p.delete(0, s.length);
      p.insert(0, s);
    });
    a.append("Bo writes", " (a change to checkpoint.)");
    await sleep(800);
    const row = await db.commentThread.findUniqueOrThrow({ where: { id: t.threadId } });
    expect(row.status).toBe("open");
    expect((row.anchor as { quote: string }).quote).toBe("Ann writes");
    a.close();
  });

  it("after a restart the saved history resumes; a browser holding a reset history is refused", async () => {
    const id = await newDoc();
    const a = await client(ann, id);
    a.append("Ann writes", " BEFORE-RESTART");
    await sleep(600);
    const held = Y.encodeStateAsUpdate(a.ydoc);
    a.close();
    await stop();
    await start();
    // The browser reconnects with the history it holds: nothing is duplicated.
    const back = await client(ann, id, { initial: held });
    expect(back.synced()).toBe(true);
    await sleep(300);
    expect(back.markdown().split("Ann writes here.").length - 1).toBe(1);
    expect(back.markdown()).toContain("BEFORE-RESTART");
    back.close();
    // The history is reset (state lost): a browser holding the old one is refused instead of merged in.
    await stop();
    await db.documentLiveState.delete({ where: { documentId: id } });
    await start();
    const stale = await client(ann, id, { initial: held });
    expect(stale.failed()).toBe(true);
    expect(stale.reason()).toBe("live_state_stale");
    expect(stale.synced()).toBe(false);
    stale.close();
    // A fresh browser starts the new history from the latest version (which the checkpoint saved before the
    // reset): one copy, nothing merged in from the old history.
    const fresh = await client(ann, id);
    expect(fresh.synced()).toBe(true);
    expect(fresh.markdown().split("Ann writes here.").length - 1).toBe(1);
    expect(fresh.markdown().split("BEFORE-RESTART").length - 1).toBe(1);
    fresh.close();
  });

  describe("a live state saved under an older editor schema", () => {
    const source = "---\ntype: plan\nticket: PAY-1\n---\n\n# Plan\n\nAnn writes here.\n";
    /** What the editor made of that Markdown before frontmatter was its own node: a rule, a paragraph, a rule. */
    const oldShape = () => {
      const doc = prosemirrorJSONToYDoc(
        liveSchema,
        {
          type: "doc",
          content: [
            { type: "horizontalRule" },
            { type: "paragraph", content: [{ type: "text", text: "type: plan ticket: PAY-1" }] },
            { type: "horizontalRule" },
            { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Plan" }] },
            { type: "paragraph", content: [{ type: "text", text: "Ann writes here." }] },
          ],
        },
        LIVE_FIELD,
      );
      doc.getMap(LIVE_META).set("epoch", randomUUID()); // no "schema": saved before the field existed
      return doc;
    };
    const firstNode = (d: Y.Doc) => (d.getXmlFragment(LIVE_FIELD).get(0) as Y.XmlElement).nodeName;
    const storeOld = async () => {
      const doc = await createDocument(db, cipher, { ownerId: ann.id, title: "Plan", markdown: source });
      docs.push(doc.id);
      const old = oldShape();
      const epoch = old.getMap(LIVE_META).get("epoch") as string;
      await createLiveState(db, { documentId: doc.id, epoch, state: Y.encodeStateAsUpdate(old), versionNumber: 1 });
      return { id: doc.id, old, epoch };
    };

    it("is built again from its version when nothing was edited since: the frontmatter comes back", async () => {
      const { id, old, epoch } = await storeOld();
      const a = await client(ann, id);
      expect(a.synced()).toBe(true);
      expect(firstNode(a.ydoc)).toBe("frontmatter");
      expect(a.markdown()).toMatch(/^---\ntype: plan\nticket: PAY-1\n---/);
      expect(a.ydoc.getMap(LIVE_META).get("epoch")).not.toBe(epoch);
      a.close();
      const stored = await loadLiveState(db, id);
      const d = new Y.Doc();
      Y.applyUpdate(d, stored!.state);
      expect(d.getMap(LIVE_META).get("schema")).toBe(2);
      // A browser still holding the old history is refused and reloads into the new one.
      const stale = await client(ann, id, { initial: Y.encodeStateAsUpdate(old) });
      expect(stale.reason()).toBe("live_state_stale");
      stale.close();
      // Opening it again keeps the rebuilt history.
      const b = await client(ann, id);
      expect(b.ydoc.getMap(LIVE_META).get("epoch")).toBe(stored!.epoch);
      b.close();
    });

    it("is kept when it has edits since its version: nothing typed is lost", async () => {
      const { id, old, epoch } = await storeOld();
      const para = (old.getXmlFragment(LIVE_FIELD).get(4) as Y.XmlElement).get(0) as Y.XmlText;
      old.transact(() => para.insert(para.length, " UNSAVED"));
      await saveLiveState(db, { documentId: id, epoch, state: Y.encodeStateAsUpdate(old) });
      const a = await client(ann, id, { initial: Y.encodeStateAsUpdate(old) });
      expect(a.synced()).toBe(true);
      expect(a.ydoc.getMap(LIVE_META).get("epoch")).toBe(epoch);
      expect(firstNode(a.ydoc)).toBe("horizontalRule");
      expect(a.markdown()).toContain("UNSAVED");
      a.close();
    });
  });
});
