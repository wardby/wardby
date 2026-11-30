/**
 * Rule 2 against real PostgreSQL (work index spec §1): a ticket a run created attaches the run's work. A run with no
 * issue takes the new ticket (attribution, sets, the Inputs chain); a run with an issue keeps it, and the documents
 * the ticket links get their own link. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { attributeRun } from "../attribution.js";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { ensureNamedSet } from "../documents/sets.js";
import { recordCreatedTicket, setsOfRun } from "./created-tickets.js";
import { issueOfRun, issueOfSet, linkWork } from "./issue-links.js";

describe.skipIf(!process.env.DATABASE_URL)("created tickets (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const project = `WC${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const key = (n: number) => `${project}-${n}`;
  let ownerId: string;
  let strangerId: string;
  const writer = `wc-writer-${s}`;
  const router = `wc-router-${s}`;

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `wc-owner-${s}` } })).id;
    strangerId = (await db.principal.create({ data: { subject: `wc-stranger-${s}` } })).id;
    await db.agent.create({
      data: {
        id: writer,
        name: writer,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId,
        documentTools: { access: "write", reviewers: [ownerId] },
      },
    });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
  });

  afterAll(async () => {
    const agents = [writer, router];
    await db.document.deleteMany({ where: { ownerId: { in: [ownerId, strangerId] } } });
    await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
    for (let i = 0; i < 4; i++) {
      await db.run.deleteMany({ where: { agentId: { in: agents }, childRuns: { none: {} } } });
    }
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, strangerId] } } });
    await db.$disconnect();
  });

  const item = async (n: number): Promise<string> =>
    (await db.workItem.create({ data: { provider: "jira", key: key(n), scopeKey: project } })).id;
  const workItemOf = async (n: number) =>
    (await db.workItem.findUniqueOrThrow({ where: { provider_key: { provider: "jira", key: key(n) } } })).id;

  const run = async (opts: { workItemId?: string; parentRunId?: string } = {}): Promise<string> => {
    const r = await db.run.create({
      data: { agentId: writer, status: "running", trigger: "manual", parentRunId: opts.parentRunId ?? null },
    });
    if (opts.workItemId) {
      await db.runAttribution.create({ data: { runId: r.id, workItemId: opts.workItemId, source: "issue_event" } });
    }
    return r.id;
  };

  /** A document the writer agent made in a run (it can write it). */
  const agentDoc = async (runId: string, setId: string | null, markdown = "# Doc\n") =>
    (
      await createDocument(db, cipher, {
        ownerId,
        title: "Doc",
        markdown,
        agentId: writer,
        runId,
        ...(setId ? { setId } : {}),
      })
    ).id;

  const links = (where: { setId?: string; documentId?: string }) =>
    db.workIssueLink.findMany({ where, orderBy: { createdAt: "asc" } });

  const record = (runId: string, n: number, text = "") =>
    recordCreatedTicket(db, undefined, { runId, agentId: writer, provider: "jira", key: key(n), text });

  it("a run with no issue takes the ticket it created: attribution, its sets, and the Inputs chain", async () => {
    // The concepts set was made earlier in the same router's work; the stories set takes it as Inputs.
    const conceptsRun = await run();
    const concepts = await db.documentSet.create({
      data: { agentId: writer, ownerId, routerAgentId: router, name: "concepts" },
      select: { id: true },
    });
    const conceptDoc = await agentDoc(conceptsRun, concepts.id);

    const runId = await run();
    const stories = await ensureNamedSet(db, { agentId: writer, ownerId, runId, name: "stories" });
    await db.documentSet.update({ where: { id: stories }, data: { routerAgentId: router } });
    await agentDoc(runId, stories, `# Story\n\nBuilds on [concept](/d/${conceptDoc}).\n`);
    // A set this run did not create, but whose first document it wrote.
    const other = await db.documentSet.create({ data: { agentId: writer, ownerId }, select: { id: true } });
    await agentDoc(runId, other.id);
    expect(await setsOfRun(db, runId)).toEqual([stories, other.id]);

    await record(runId, 9);
    const workItemId = await workItemOf(9);
    const attribution = await db.runAttribution.findUniqueOrThrow({ where: { runId } });
    expect([attribution.workItemId, attribution.source]).toEqual([workItemId, "created_ticket"]);
    for (const setId of [stories, other.id]) {
      expect((await links({ setId })).map((r) => [r.workItemId, r.source, r.createdByRunId])).toEqual([
        [workItemId, "created_ticket", runId],
      ]);
    }
    expect((await links({ setId: concepts.id })).map((r) => [r.workItemId, r.source])).toEqual([
      [workItemId, "inputs_chain"],
    ]);

    // A child run dispatched afterwards inherits the ticket.
    const child = await run({ parentRunId: runId });
    await db.$transaction((tx) => attributeRun(tx, child, { parentRunId: runId }));
    expect(await issueOfRun(db, child)).toBe(workItemId);
    expect((await db.runAttribution.findUniqueOrThrow({ where: { runId: child } })).source).toBe("inherited");
  });

  it("a run with an issue keeps it; a story document the ticket links gets its own link", async () => {
    const epic = await item(1);
    const runId = await run({ workItemId: epic });
    const stories = await ensureNamedSet(db, { agentId: writer, ownerId, runId, name: "stories" });
    const story = await agentDoc(runId, stories, "# Story\n");
    expect(await issueOfSet(db, stories)).toBe(epic);

    await record(runId, 2, `As a user...\n\nStory: /d/${story}\n`);
    const ticket = await workItemOf(2);
    expect(await issueOfRun(db, runId)).toBe(epic);
    expect((await db.runAttribution.findUniqueOrThrow({ where: { runId } })).source).toBe("issue_event");
    expect(await issueOfSet(db, stories)).toBe(epic);
    expect((await links({ setId: stories })).map((r) => r.workItemId)).toEqual([epic]);
    expect((await links({ documentId: story })).map((r) => [r.workItemId, r.source, r.createdByRunId])).toEqual([
      [ticket, "created_ticket", runId],
    ]);

    // A second story ticket in the same set links its own story document too (no one-per-set limit on documents).
    const story2 = await agentDoc(runId, stories, "# Story 2\n");
    await record(runId, 3, `See https://wardby.example/d/${story2}`);
    expect((await links({ documentId: story2 })).map((r) => r.workItemId)).toEqual([await workItemOf(3)]);
  });

  it("a run whose parent has an issue is treated as having it, and gets no attribution of its own", async () => {
    const epic = await item(4);
    const parent = await run({ workItemId: epic });
    const runId = await run({ parentRunId: parent });
    const setId = await ensureNamedSet(db, { agentId: writer, ownerId, runId, name: "stories" });
    const story = await agentDoc(runId, setId);
    await record(runId, 5, `/d/${story}`);
    expect(await db.runAttribution.findUnique({ where: { runId } })).toBeNull();
    expect(await links({ setId })).toEqual([]);
    expect((await links({ documentId: story })).map((r) => r.workItemId)).toEqual([await workItemOf(5)]);
  });

  it("does not link a document the run cannot read, nor one already on the ticket through its set", async () => {
    const epic = await item(6);
    const runId = await run({ workItemId: epic });
    const hidden = (await createDocument(db, cipher, { ownerId: strangerId, title: "Private", markdown: "# P\n" })).id;
    const setId = await ensureNamedSet(db, { agentId: writer, ownerId, runId, name: "stories" });
    const story = await agentDoc(runId, setId);
    const ticket = await item(7);
    await linkWork(db, { setId }, ticket, "person");
    // The set's live issue is the person's link now; the story is on ticket 7 through it.
    expect(await issueOfSet(db, setId)).toBe(ticket);
    await record(runId, 7, `/d/${hidden} and /d/${story}`);
    expect(await links({ documentId: hidden })).toEqual([]);
    expect(await links({ documentId: story })).toEqual([]);
  });

  it("a run with no issue and no sets still gets the attribution", async () => {
    const runId = await run();
    await record(runId, 8);
    expect((await db.runAttribution.findUniqueOrThrow({ where: { runId } })).workItemId).toBe(await workItemOf(8));
  });
});
