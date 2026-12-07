/**
 * Pages learn of the stage after them live (#721 R8-2) against real PostgreSQL: when a router's run starts an agent,
 * or that agent writes the first version of a document in a set, the document the router was asked about hears a
 * "review" event, so its page refetches (access-checked) instead of waiting on a poll. Events carry an id and a kind
 * only. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocumentEventBus, notifyDocumentChange, type DocumentEvent, type DocumentEventBus } from "./events.js";
import { notifyOriginOfRun } from "./origin-events.js";
import { createDocument, publishVersion } from "./service.js";
import { documentPayload } from "../../web/api.js";
import type { WebDeps } from "../../web/context.js";

const FAKE_SECRET = "s3cr3t-r8-fake";

describe.skipIf(!process.env.DATABASE_URL)("origin events (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const writer = `oe-writer-${s}`;
  const router = `oe-router-${s}`;
  const principals: string[] = [];
  let owner: string;
  let bus: DocumentEventBus;
  const seen: DocumentEvent[] = [];

  beforeAll(async () => {
    owner = (await db.principal.create({ data: { subject: `oe-owner-${s}` } })).id;
    principals.push(owner);
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
    });
    // The router's prompt holds a fake secret: no event may carry it.
    await db.agent.create({
      data: {
        id: router,
        name: router,
        systemPrompt: `token ${FAKE_SECRET}`,
        model: "t",
        budgetUsd: 1,
        ownerId: owner,
        router: true,
      },
    });
    bus = createDocumentEventBus({ connectionString: process.env.DATABASE_URL! });
    const live = new Promise<void>((resolve) => bus.onState((up) => up && resolve()));
    bus.subscribe((e) => seen.push(e));
    await live;
  });

  afterAll(async () => {
    await bus.close();
    await db.document.deleteMany({ where: { ownerId: { in: principals } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principals } } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  /** Events for `id` that arrive within a short wait. */
  const eventsFor = async (id: string, from: number) => {
    await new Promise((r) => setTimeout(r, 400));
    return seen.slice(from).filter((e) => e.documentId === id);
  };
  const brief = async (title: string) => {
    const id = (await createDocument(db, cipher, { ownerId: owner, title, markdown: "# B\n" })).id;
    await db.document.update({ where: { id }, data: { routerAgentId: router, reviewState: "finished" } });
    return id;
  };
  const routerRunFor = async (documentId: string) => {
    const run = (await db.run.create({ data: { agentId: router, status: "running" } })).id;
    await db.reviewJob.create({
      data: {
        reviewEventId: `oe-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: run,
        outcome: "started",
        documentId,
      },
    });
    return run;
  };
  const child = async (parentRunId: string) =>
    (await db.run.create({ data: { agentId: writer, status: "running", parentRunId } })).id;

  it("starting an agent from a brief's job notifies the brief", async () => {
    const b = await brief(`Brief start ${s}`);
    const run = await child(await routerRunFor(b));
    const from = seen.length;
    await notifyOriginOfRun(db, run);
    expect(await eventsFor(b, from)).toEqual([{ documentId: b, kind: "review" }]);
  });

  it("the first version in the started set notifies the brief, the second does not", async () => {
    const b = await brief(`Brief write ${s}`);
    const run = await child(await routerRunFor(b));
    const set = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name: `oe-set-${s}`, routerAgentId: router, createdByRunId: run },
      })
    ).id;
    let from = seen.length;
    const overview = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Overview",
        markdown: "# O\n",
        agentId: writer,
        runId: run,
        setId: set,
      })
    ).id;
    expect((await eventsFor(b, from)).filter((e) => e.kind === "review")).toHaveLength(1);
    from = seen.length;
    await publishVersion(db, cipher, { documentId: overview, markdown: "# O v2\n", via: "agent", runId: run });
    expect(await eventsFor(b, from)).toEqual([]);
  });

  // Critic check: the brief heard only the first write, so its Next went stale when the stage was submitted.
  it("a review-state change of a document in the started set notifies the brief, every time", async () => {
    const b = await brief(`Brief state ${s}`);
    const run = await child(await routerRunFor(b));
    const set = (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `oe-state-set-${s}`,
          routerAgentId: router,
          createdByRunId: run,
        },
      })
    ).id;
    const overview = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Overview",
        markdown: "# O\n",
        agentId: writer,
        runId: run,
        setId: set,
      })
    ).id;
    await new Promise((r) => setTimeout(r, 400)); // the first write's own event lands before counting
    for (let i = 0; i < 2; i++) {
      const from = seen.length;
      await notifyDocumentChange(db, overview, "review");
      expect(await eventsFor(b, from)).toEqual([{ documentId: b, kind: "review" }]);
    }
    // A version alone is not a state change: the brief is not told.
    const from = seen.length;
    await notifyDocumentChange(db, overview, "version");
    expect(await eventsFor(b, from)).toEqual([]);
  });

  // Critic round 10: the brief named the Directions as Next all through the Critique, live, since only the stage the
  // Critique was started from heard of it. Every stage up to the brief hears it.
  it("a document in a later stage notifies the stage it was started from and the brief above it", async () => {
    const b = await brief(`Brief chain ${s}`);
    const run = await child(await routerRunFor(b));
    const dirs = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name: `oe-dirs-${s}`, routerAgentId: router, createdByRunId: run },
      })
    ).id;
    const overview = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Overview chain",
        markdown: "# O\n",
        agentId: writer,
        runId: run,
        setId: dirs,
      })
    ).id;
    const critRouter = (await db.run.create({ data: { agentId: router, status: "running" } })).id;
    await db.reviewJob.create({
      data: {
        reviewEventId: `oe-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: critRouter,
        outcome: "started",
        setId: dirs,
      },
    });
    const critRun = await child(critRouter);
    let from = seen.length;
    await notifyOriginOfRun(db, critRun);
    expect(await eventsFor(b, from)).toEqual([{ documentId: b, kind: "review" }]);
    const crit = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name: `oe-crit-${s}`, routerAgentId: router, createdByRunId: critRun },
      })
    ).id;
    const critique = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Critique chain",
        markdown: "# C\n",
        agentId: writer,
        runId: critRun,
        setId: crit,
      })
    ).id;
    await new Promise((r) => setTimeout(r, 400));
    from = seen.length;
    await notifyDocumentChange(db, critique, "review");
    expect(await eventsFor(b, from)).toEqual([{ documentId: b, kind: "review" }]);
    expect(await eventsFor(overview, from)).toEqual([{ documentId: overview, kind: "review" }]);
  });

  it("a document in a set no run made notifies only itself", async () => {
    const set = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name: `oe-hand-${s}` } })).id;
    const d = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Hand",
        markdown: "# H\n",
        agentId: writer,
        setId: set,
      })
    ).id;
    const from = seen.length;
    await notifyDocumentChange(db, d, "review");
    await new Promise((r) => setTimeout(r, 400));
    // Other suites share the channel: only events about this suite's documents count (no brief or other origin).
    const ours = new Set(
      (await db.document.findMany({ where: { ownerId: owner }, select: { id: true } })).map((x) => x.id),
    );
    expect(seen.slice(from).filter((e) => ours.has(e.documentId))).toEqual([{ documentId: d, kind: "review" }]);
  });

  it("the event payload holds only documentId and kind", async () => {
    const b = await brief(`Brief payload ${s}`);
    const run = await child(await routerRunFor(b));
    const from = seen.length;
    await notifyOriginOfRun(db, run);
    const got = await eventsFor(b, from);
    expect(got.length).toBeGreaterThan(0);
    for (const e of got) expect(Object.keys(e).sort()).toEqual(["documentId", "kind"]);
    expect(JSON.stringify(seen)).not.toContain(FAKE_SECRET);
  });

  it("brief_event_refetch_respects_access", async () => {
    const guest = (await db.principal.create({ data: { subject: `oe-guest-${s}` } })).id;
    principals.push(guest);
    const b = await brief(`Brief guest ${s}`);
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: b,
        granteeKind: "principal",
        granteePrincipalId: guest,
        granteeKey: `principal:${guest}`,
        level: "read",
      },
    });
    const run = await child(await routerRunFor(b));
    const set = (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `oe-guest-set-${s}`,
          routerAgentId: router,
          createdByRunId: run,
        },
      })
    ).id;
    await createDocument(db, cipher, {
      ownerId: owner,
      title: "Private overview",
      markdown: "# P\n",
      agentId: writer,
      runId: run,
      setId: set,
    });
    const web = { db, cipher } as unknown as WebDeps;
    const payload = await documentPayload(web, b, { kind: "principal", principalId: guest }, false);
    expect(payload.nextStage).toBeUndefined();
  });

  it("a run with no router above it notifies nothing and never throws", async () => {
    const lone = (await db.run.create({ data: { agentId: writer, status: "running" } })).id;
    const from = seen.length;
    await expect(notifyOriginOfRun(db, lone)).resolves.toBeUndefined();
    await expect(notifyOriginOfRun(db, "no-such-run")).resolves.toBeUndefined();
    await new Promise((r) => setTimeout(r, 300));
    expect(seen.slice(from).filter((e) => e.kind === "review" && e.documentId === lone)).toEqual([]);
  });
});
