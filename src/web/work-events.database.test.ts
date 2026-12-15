/**
 * GET /web/api/work/events against real PostgreSQL: document events (documents bus), project events (projects bus)
 * and run events (Viewer bus) become a content-free `changed` only when they concern something the viewer can read, at most one per 2 s, with
 * the session re-checked on every heartbeat and the per-session cap shared with document streams. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../core/db.js";
import { createDocumentEventBus, notifyDocumentChange, type DocumentEventBus } from "../core/documents/events.js";
import { createDocument } from "../core/documents/service.js";
import { createProjectEventBus, notifyProjectChange, type ProjectEventBus } from "../core/projects/events.js";
import { createShareLink, registerGuest } from "../core/documents/share-links.js";
import type { HttpServerHandle } from "../mcp/transport/streamable-http.js";
import { createViewerEventBus, type ViewerEventBus } from "../viewer/event-bus.js";
import { createDocumentStreams } from "./events.js";
import { createWebSession } from "./session.js";
import { freePort, startWebHttpServer } from "./test-server.test-support.js";
import { createWorkStreams, WORK_CHANGED_MIN_MS } from "./work-events.js";

const DEV = { secure: false };
const TITLE = "Private work title";

interface Stream {
  status: number;
  text(): string;
  changed(): number;
  waitFor(pattern: RegExp, ms?: number): Promise<void>;
  ended(ms?: number): Promise<boolean>;
  abort(): void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!process.env.DATABASE_URL)("work event stream (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const agentId = `we-agent-${s}`;
  let owner: string;
  let member: string;
  let readableDoc: string;
  let hiddenDoc: string;
  let readableRun: string;
  let hiddenRun: string;
  let readableProject: string;
  let hiddenProject: string;
  let routerRun: string;
  let laterDoc: string;
  let docsBus: DocumentEventBus;
  let projectsBus: ProjectEventBus;
  let runsBus: ViewerEventBus;
  let handle: HttpServerHandle;
  let base: string;
  const open: Stream[] = [];
  const keepAlive: (() => void)[] = [];

  async function stream(cookie: string | null, path = "/web/api/work/events"): Promise<Stream> {
    const controller = new AbortController();
    const res = await fetch(`${base}${path}`, {
      headers: { accept: "text/event-stream", ...(cookie ? { cookie } : {}) },
      signal: controller.signal,
    });
    let buf = "";
    let done = false;
    const waiters = new Set<() => void>();
    const wake = () => {
      for (const w of [...waiters]) w();
    };
    if (res.body) {
      void (async () => {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        try {
          for (;;) {
            const { value, done: d } = await reader.read();
            if (d) break;
            buf += dec.decode(value, { stream: true });
            wake();
          }
        } catch {
          /* aborted */
        }
        done = true;
        wake();
      })();
    } else done = true;
    const until = (ok: () => boolean, ms: number) =>
      new Promise<boolean>((resolve) => {
        if (ok()) return resolve(true);
        const timer = setTimeout(() => {
          waiters.delete(check);
          resolve(false);
        }, ms);
        const check = () => {
          if (!ok()) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve(true);
        };
        waiters.add(check);
      });
    const st: Stream = {
      status: res.status,
      text: () => buf,
      changed: () => (buf.match(/event: changed\n/g) ?? []).length,
      async waitFor(pattern, ms = 5000) {
        if (!(await until(() => pattern.test(buf), ms))) throw new Error(`timed out waiting for ${pattern}: ${buf}`);
      },
      ended: (ms = 5000) => until(() => done, ms),
      abort: () => controller.abort(),
    };
    open.push(st);
    return st;
  }

  const memberCookie = async (principalId: string) =>
    `wardby-dev-web=${(await createWebSession(db, { principalId }, DEV)).token}`;

  async function liveStream(cookie: string) {
    const st = await stream(cookie);
    expect(st.status).toBe(200);
    await st.waitFor(/event: hello\ndata: \{"connected":true\}/);
    return st;
  }

  /** A change to the run that the Viewer NOTIFY trigger reports (a `run` event). */
  const touchRun = (id: string) => db.run.update({ where: { id }, data: { turns: { increment: 1 } } });

  beforeAll(async () => {
    owner = (await db.principal.create({ data: { subject: `we-owner-${s}` } })).id;
    member = (await db.principal.create({ data: { subject: `we-member-${s}` } })).id;
    await db.agent.create({
      data: { id: agentId, name: agentId, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
    });
    const readableSet = (await db.documentSet.create({ data: { agentId, ownerId: owner } })).id;
    const hiddenSet = (await db.documentSet.create({ data: { agentId, ownerId: owner } })).id;
    readableRun = (await db.run.create({ data: { agentId, status: "running", trigger: "manual" } })).id;
    hiddenRun = (await db.run.create({ data: { agentId, status: "running", trigger: "manual" } })).id;
    const make = (setId: string, runId: string) =>
      createDocument(db, cipher, { ownerId: owner, title: TITLE, markdown: "# x\n", agentId, setId, runId });
    readableDoc = (await make(readableSet, readableRun)).id;
    hiddenDoc = (await make(hiddenSet, hiddenRun)).id;
    // A project per set: the member sees the first (they read a document in its stage), not the second.
    const project = async (setId: string) => {
      const id = (await db.project.create({ data: { ownerId: owner, triggerKind: "document" } })).id;
      await db.stage.create({ data: { projectId: id, position: 0, label: "Plan", setId } });
      return id;
    };
    readableProject = await project(readableSet);
    hiddenProject = await project(hiddenSet);
    // A router run for the readable project that has written nothing yet.
    routerRun = (
      await db.run.create({ data: { agentId, status: "running", trigger: "manual", projectId: readableProject } })
    ).id;
    // The readable project's second stage, with a document the member cannot read.
    const laterSet = (await db.documentSet.create({ data: { agentId, ownerId: owner } })).id;
    await db.stage.create({ data: { projectId: readableProject, position: 1, label: "Build", setId: laterSet } });
    laterDoc = (await createDocument(db, cipher, { ownerId: owner, title: TITLE, markdown: "# y\n", setId: laterSet }))
      .id;
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: readableDoc,
        granteeKind: "principal",
        granteePrincipalId: member,
        granteeKey: `principal:${member}`,
        level: "read",
      },
    });
    docsBus = createDocumentEventBus({ connectionString: process.env.DATABASE_URL! });
    runsBus = createViewerEventBus({ connectionString: process.env.DATABASE_URL! });
    projectsBus = createProjectEventBus({ connectionString: process.env.DATABASE_URL! });
    // Keep the buses LISTENing for the whole suite, so every stream's hello says connected and no reconnect
    // `changed` lands inside a test's window.
    keepAlive.push(
      docsBus.subscribe(() => undefined),
      runsBus.subscribe(() => undefined),
      projectsBus.subscribe(() => undefined),
    );
    const up = () => docsBus.connected() && runsBus.connected() && projectsBus.connected();
    for (let i = 0; i < 100 && !up(); i++) await sleep(50);
    const documents = createDocumentStreams({
      bus: docsBus,
      runs: runsBus,
      projects: projectsBus,
      heartbeatMs: 150,
      maxPerSession: 2,
    });
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    handle = await startWebHttpServer(db, port, {
      cipher,
      events: documents,
      workEvents: createWorkStreams({ documents }),
    });
  });

  afterAll(async () => {
    for (const st of open) st.abort();
    for (const stop of keepAlive) stop();
    await handle?.close();
    await docsBus?.close();
    await runsBus?.close();
    await projectsBus?.close();
    await db.webSession.deleteMany({ where: { principalId: { in: [owner, member] } } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.run.deleteMany({ where: { agentId } });
    await db.project.deleteMany({ where: { ownerId: owner } });
    await db.agent.deleteMany({ where: { id: agentId } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: member } });
    await db.principal.deleteMany({ where: { id: { in: [owner, member] } } });
    await db.$disconnect();
  });

  it("refuses a visitor without a session (401) and a share-link guest (404)", async () => {
    const none = await stream(null);
    expect(none.status).toBe(401);
    expect(await none.ended()).toBe(true);
    expect(none.text()).toContain("web_session_required");
    const link = await createShareLink(db, {
      documentId: readableDoc,
      viewer: { kind: "principal", principalId: owner },
      permission: "view",
    });
    const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gus" });
    const guest = await createWebSession(db, { guestId, shareLinkId: link.id }, DEV);
    const asGuest = await stream(`wardby-dev-web=${guest.token}`);
    expect(asGuest.status).toBe(404);
  });

  it("a review on a readable document sends changed with {}; one on an unreadable document sends nothing", async () => {
    const quiet = await liveStream(await memberCookie(member));
    await notifyDocumentChange(db, hiddenDoc, "review");
    await sleep(800);
    expect(quiet.changed()).toBe(0);
    await notifyDocumentChange(db, readableDoc, "review");
    await quiet.waitFor(/event: changed\ndata: \{\}\n\n/);
    expect(quiet.text()).not.toContain(readableDoc);
    // Comments and threads do not change the index.
    const other = await liveStream(await memberCookie(member));
    await notifyDocumentChange(db, readableDoc, "thread");
    await sleep(600);
    expect(other.changed()).toBe(0);
  });

  it("a run event for a run working on a readable set sends changed; one for an unreadable set nothing", async () => {
    const st = await liveStream(await memberCookie(member));
    await touchRun(hiddenRun);
    await sleep(800);
    expect(st.changed()).toBe(0);
    await touchRun(readableRun);
    await st.waitFor(/event: changed\ndata: \{\}\n\n/);
    // The owner reads both, so the hidden run is theirs.
    const own = await liveStream(await memberCookie(owner));
    await touchRun(hiddenRun);
    await own.waitFor(/event: changed\n/);
  });

  it("a project event about a project the viewer sees sends changed; one about a project they do not, nothing", async () => {
    const st = await liveStream(await memberCookie(member));
    await notifyProjectChange(db, hiddenProject);
    await sleep(800);
    expect(st.changed()).toBe(0);
    await notifyProjectChange(db, readableProject);
    await st.waitFor(/event: changed\ndata: \{\}\n\n/);
    expect(st.text()).not.toContain(readableProject);
    // The owner sees a project by owning it.
    const own = await liveStream(await memberCookie(owner));
    await notifyProjectChange(db, hiddenProject);
    await own.waitFor(/event: changed\n/);
  });

  it("a run event for a router run of a project the viewer sees sends changed before it has written anything", async () => {
    const st = await liveStream(await memberCookie(member));
    await touchRun(routerRun);
    await st.waitFor(/event: changed\ndata: \{\}\n\n/);
  });

  it("two events within 2 s send one, and the second is delivered when the window ends", async () => {
    expect(WORK_CHANGED_MIN_MS).toBe(2000);
    const st = await liveStream(await memberCookie(member));
    await notifyDocumentChange(db, readableDoc, "version");
    await st.waitFor(/event: changed\n/);
    const first = Date.now();
    await touchRun(readableRun);
    await notifyDocumentChange(db, readableDoc, "review");
    await sleep(1200);
    expect(st.changed()).toBe(1);
    await st.waitFor(/event: changed\n[\s\S]*event: changed\n/, 3000);
    expect(Date.now() - first).toBeGreaterThanOrEqual(WORK_CHANGED_MIN_MS - 50);
    await sleep(2300);
    expect(st.changed()).toBe(2);
  });

  it("every frame is content-free: hello carries only connected, changed only {}", async () => {
    const st = await liveStream(await memberCookie(owner));
    await notifyDocumentChange(db, readableDoc, "share");
    await st.waitFor(/event: changed\n/);
    const frames = [...st.text().matchAll(/event: (\w+)\ndata: (.*)\n/g)];
    for (const [, kind, data] of frames) {
      if (kind === "hello") expect(JSON.parse(data)).toEqual({ connected: true });
      else expect([kind, data]).toEqual(["changed", "{}"]);
    }
    expect(st.text()).not.toContain(TITLE);
    expect(st.text()).not.toContain(agentId);
    expect(st.text()).toMatch(/^retry: 3000\n\n/);
  });

  describe("a stage document's stream: parts", () => {
    const parts = (st: Stream) => (st.text().match(/event: parts\n/g) ?? []).length;
    async function docStream(cookie: string, documentId = readableDoc) {
      const st = await stream(cookie, `/d/api/${documentId}/events`);
      expect(st.status).toBe(200);
      await st.waitFor(/event: hello\n/);
      return st;
    }

    it("sends parts with {} when the document's project changes, and nothing for another project", async () => {
      const st = await docStream(await memberCookie(member));
      await notifyProjectChange(db, hiddenProject);
      await sleep(800);
      expect(parts(st)).toBe(0);
      await notifyProjectChange(db, readableProject);
      await st.waitFor(/event: parts\ndata: \{\}\n\n/);
      expect(st.text()).not.toContain(readableProject);
    });

    it("sends parts for a version on another stage's document, even one the viewer cannot read", async () => {
      const st = await docStream(await memberCookie(member));
      await notifyDocumentChange(db, laterDoc, "version");
      await st.waitFor(/event: parts\ndata: \{\}\n\n/);
      // The document event itself is not forwarded: it is in another set.
      expect(st.text()).not.toContain(laterDoc);
    });

    it("sends parts for a run of the project, and nothing for a run of another", async () => {
      const st = await docStream(await memberCookie(member));
      await touchRun(hiddenRun);
      await sleep(800);
      expect(parts(st)).toBe(0);
      await touchRun(routerRun);
      await st.waitFor(/event: parts\ndata: \{\}\n\n/);
    });

    it("sends a share-link guest no parts", async () => {
      const link = await createShareLink(db, {
        documentId: readableDoc,
        viewer: { kind: "principal", principalId: owner },
        permission: "view",
      });
      const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gwen" });
      const guest = await createWebSession(db, { guestId, shareLinkId: link.id }, DEV);
      const st = await docStream(`wardby-dev-web=${guest.token}`);
      await notifyProjectChange(db, readableProject);
      await touchRun(routerRun);
      await sleep(800);
      expect(parts(st)).toBe(0);
    });
  });

  it("shares the per-session cap with document streams, and a heartbeat ends the stream when the session goes", async () => {
    const created = await createWebSession(db, { principalId: member }, DEV);
    const cookie = `wardby-dev-web=${created.token}`;
    const doc = await stream(cookie, `/d/api/${readableDoc}/events`);
    expect(doc.status).toBe(200);
    const work = await liveStream(cookie);
    const third = await stream(cookie);
    expect(third.status).toBe(429);
    expect(await third.ended()).toBe(true);
    expect(third.text()).toContain("web_rate_limited");
    await db.webSession.deleteMany({ where: { principalId: member } });
    expect(await work.ended()).toBe(true);
  });
});
