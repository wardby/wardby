/**
 * Stop is not Park (#721) against real PostgreSQL: a stop cancels the work's runs still going (attributed to the
 * issue, the sets' router runs, runs with a document grant) through the core stop stop_run uses, only those the person
 * could stop with stop_run, with fixed reason text; stopped work leaves Waiting for me and Active for the Done tab's
 * Stopped fold, parked work stays in Active, and a reopen brings it back without restarting a run. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal, RunStatus } from "#prisma";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import { submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import type { McpProviders } from "../../mcp/context.js";
import { buildMcpServer } from "../../mcp/server.js";
import { registerWorkTools } from "../../mcp/tools/work.js";
import { linkWork } from "./issue-links.js";
import { listWork, type WorkList } from "./rows.js";
import { stopWorkResultText } from "./state.js";
import { STOPPED_WITH_WORK_REASON, type RunStopper } from "./stop-runs.js";
import { setWorkState } from "./work-state.js";
import { WORK_STATE_CONTROL_LINES } from "./work-state-wording.js";

describe.skipIf(!process.env.DATABASE_URL)("stopping work stops its runs (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const FAKE_SECRET = `sk-fake-stop-reason-${s}`;
  let owner: Principal;
  let stranger: Principal;
  let writer: string;
  let router: string;
  let foreign: string;
  let shared: string;
  const workItems: string[] = [];
  const stopCalls: { runId: string; reason: string }[] = [];
  /** As every executor: the stop makes the run's terminal write itself, conditional on it still being in flight. */
  const executor: RunStopper = {
    async stop(runId: string, reason = "") {
      stopCalls.push({ runId, reason });
      await db.run.updateMany({
        where: { id: runId, status: { in: ["pending", "running"] } },
        data: { status: "cancelled", error: reason, finishedAt: new Date() },
      });
    },
  };
  const person = (): Viewer => ({ kind: "principal", principalId: owner.id });

  const set = async (name: string) =>
    (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, routerAgentId: router, name } })).id;
  const doc = async (setId: string, title = "Doc") =>
    (await createDocument(db, cipher, { ownerId: owner.id, title, markdown: `# ${title}\n`, agentId: writer, setId }))
      .id;
  const run = async (agentId: string, status: RunStatus = "running") =>
    (await db.run.create({ data: { agentId, status, trigger: "manual" } })).id;
  const issue = async (n: number) => {
    const item = await db.workItem.create({
      data: { provider: "jira", key: `SR${s.toUpperCase()}-${n}`, scopeKey: `SR${s.toUpperCase()}` },
    });
    workItems.push(item.id);
    return item.id;
  };
  const statusOf = async (id: string) => (await db.run.findUniqueOrThrow({ where: { id } })).status;
  const list = async (tab: "waiting" | "active" | "approved", who = owner.id) =>
    (await listWork(db, who, { tab, cipher })) as WorkList;

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `sr-owner-${s}` } });
    stranger = await db.principal.create({ data: { subject: `sr-stranger-${s}` } });
    writer = `sr-writer-${s}`;
    router = `sr-router-${s}`;
    foreign = `sr-foreign-${s}`;
    shared = `sr-shared-${s}`;
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
    });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id, router: true },
    });
    // An agent the person stopping the work has no access to.
    await db.agent.create({
      data: { id: foreign, name: foreign, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: stranger.id },
    });
    // Someone else's agent shared with everyone at execute: the person stopping the work holds execute only that way.
    await db.agent.create({
      data: { id: shared, name: shared, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: stranger.id },
    });
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: shared,
        granteeKind: "everyone",
        granteeKey: "everyone",
        level: "execute",
      },
    });
  });

  afterAll(async () => {
    const agents = [writer, router, foreign, shared];
    await db.resourceGrant.deleteMany({ where: { resourceType: "agent", resourceId: shared } });
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    const docs = await db.document.findMany({ where: { ownerId: owner.id }, select: { id: true } });
    await db.runDocumentGrant.deleteMany({ where: { documentId: { in: docs.map((d) => d.id) } } });
    await db.workIssueLink.deleteMany({ where: { workItemId: { in: workItems } } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.workItem.deleteMany({ where: { id: { in: workItems } } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, stranger.id] } } });
    await db.$disconnect();
  });

  it("an issue stop cancels an attributed run, a router run and a run with a grant across its sets; a run the person can't stop is counted and left running", async () => {
    const itemId = await issue(1);
    const a = await set(`sr-a-${s}`);
    const b = await set(`sr-b-${s}`);
    await doc(a);
    const docB = await doc(b);
    await linkWork(db, { setId: a }, itemId, "person");
    await linkWork(db, { setId: b }, itemId, "person");
    const attributed = await run(writer);
    await db.runAttribution.create({ data: { runId: attributed, workItemId: itemId, source: "issue_event" } });
    const routerRun = await run(router, "pending");
    await db.reviewJob.create({
      data: { reviewEventId: `sr-${s}-1`, setId: a, routerAgentId: router, routerRunId: routerRun },
    });
    const granted = await run(writer);
    await db.runDocumentGrant.create({ data: { runId: granted, documentId: docB } });
    const theirs = await run(foreign);
    await db.runAttribution.create({ data: { runId: theirs, workItemId: itemId, source: "issue_event" } });
    const finished = await run(writer, "succeeded");
    await db.runAttribution.create({ data: { runId: finished, workItemId: itemId, source: "issue_event" } });

    const result = await setWorkState(
      db,
      cipher,
      { target: { workItemId: itemId }, state: "stopped", reason: `stop: ${FAKE_SECRET}`, viewer: person() },
      { runStopper: executor },
    );
    expect(result).toEqual({ runsStopped: 3, runsNotStopped: 1 });
    for (const id of [attributed, routerRun, granted]) expect(await statusOf(id)).toBe("cancelled");
    expect(await statusOf(theirs)).toBe("running");
    expect(await statusOf(finished)).toBe("succeeded");

    // The fixed reason, never the person's words: nothing written on a run carries them.
    const rows = await db.run.findMany({ where: { id: { in: [attributed, routerRun, granted] } } });
    for (const r of rows) {
      expect(r.error).toBe(`Stopped by ${owner.id} with stop_work: ${STOPPED_WITH_WORK_REASON}`);
      expect(JSON.stringify(r)).not.toContain(FAKE_SECRET);
    }
    expect(JSON.stringify(stopCalls)).not.toContain(FAKE_SECRET);
    const steps = await db.runStep.findMany({ where: { runId: { in: [attributed, routerRun, granted] } } });
    expect(JSON.stringify(steps)).not.toContain(FAKE_SECRET);
  });

  it("stop_run's rule: an everyone-only execute grantee stops their own run of the agent, never someone else's", async () => {
    const setId = await set(`sr-everyone-${s}`);
    const documentId = await doc(setId);
    // Started by the agent's owner: stop_run answers the person 404 (an everyone grant never shows it), so the stop of
    // the work leaves it running and counts it.
    const theirs = (
      await db.run.create({
        data: { agentId: shared, status: "running", trigger: "manual", triggeredById: stranger.id },
      })
    ).id;
    // Started by the person stopping the work: the triggerer, with execute through the everyone grant, may stop it.
    const mine = (
      await db.run.create({ data: { agentId: shared, status: "running", trigger: "manual", triggeredById: owner.id } })
    ).id;
    for (const runId of [theirs, mine]) await db.runDocumentGrant.create({ data: { runId, documentId } });

    const result = await setWorkState(
      db,
      cipher,
      { target: { setId }, state: "stopped", reason: "done", viewer: person() },
      { runStopper: executor },
    );
    expect(result).toEqual({ runsStopped: 1, runsNotStopped: 1 });
    expect(await statusOf(theirs)).toBe("running");
    expect(await statusOf(mine)).toBe("cancelled");
  });

  it("a set stop cancels its router and granted runs; a park leaves runs going; a failed cancel never undoes the stop", async () => {
    const parkedSet = await set(`sr-park-${s}`);
    const parkedDoc = await doc(parkedSet);
    const keepsRunning = await run(writer);
    await db.runDocumentGrant.create({ data: { runId: keepsRunning, documentId: parkedDoc } });
    expect(
      await setWorkState(
        db,
        cipher,
        { target: { setId: parkedSet }, state: "parked", reason: "hold", viewer: person() },
        { runStopper: executor },
      ),
    ).toEqual({ runsStopped: 0, runsNotStopped: 0 });
    expect(await statusOf(keepsRunning)).toBe("running");

    const stoppedSet = await set(`sr-stop-${s}`);
    const stoppedDoc = await doc(stoppedSet);
    const granted = await run(writer);
    await db.runDocumentGrant.create({ data: { runId: granted, documentId: stoppedDoc } });
    const failing: RunStopper = {
      async stop() {
        throw new Error("executor down");
      },
    };
    // The executor fails: the stop of the work still commits. As with stop_run, the request is recorded (the core
    // stop swallows the executor's failure so a repeat can retry), so the run counts as one a stop was asked of.
    const result = await setWorkState(
      db,
      cipher,
      { target: { setId: stoppedSet }, state: "stopped", reason: "done", viewer: person() },
      { runStopper: failing },
    );
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: stoppedSet } })).workState).toBe("stopped");
    expect(result).toEqual({ runsStopped: 1, runsNotStopped: 0 });
    expect(await statusOf(granted)).toBe("running");
  });

  it("stopped work leaves Waiting for me and Active for the Stopped fold; parked work stays in Active; reopen brings it back", async () => {
    const stopped = await set(`sr-list-stop-${s}`);
    const parked = await set(`sr-list-park-${s}`);
    for (const setId of [stopped, parked]) {
      const id = await doc(setId, "Waiting doc");
      await submitForReview(db, cipher, { documentId: id, viewer: person(), reviewers: [owner.id] });
    }
    const ids = (l: WorkList) => l.rows.map((r) => r.id);
    expect(ids(await list("waiting"))).toEqual(expect.arrayContaining([stopped, parked]));

    const cancelled = await run(writer);
    await db.reviewJob.create({
      data: { reviewEventId: `sr-${s}-list`, setId: stopped, routerAgentId: router, routerRunId: cancelled },
    });
    await setWorkState(
      db,
      cipher,
      { target: { setId: stopped }, state: "stopped", reason: "ended", viewer: person() },
      { runStopper: executor },
    );
    await setWorkState(db, cipher, { target: { setId: parked }, state: "parked", reason: "hold", viewer: person() });

    const waiting = await list("waiting");
    const active = await list("active");
    const done = await list("approved");
    expect(ids(waiting)).not.toContain(stopped);
    expect(ids(active)).not.toContain(stopped);
    expect((active.quiet ?? []).map((r) => r.id)).not.toContain(stopped);
    expect(ids(active)).toContain(parked);
    // Just stopped: open on Done for a day (#721 R6-4), then in its Stopped fold.
    expect((done.stopped ?? []).map((r) => r.id)).not.toContain(stopped);
    const fold = (await listWork(
      db,
      owner.id,
      { tab: "approved", cipher },
      new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
    )) as WorkList;
    expect(ids(done)).toContain(stopped);
    expect((fold.stopped ?? []).map((r) => r.id)).toContain(stopped);
    expect((fold.stopped ?? []).find((r) => r.id === stopped)).toMatchObject({
      workState: "stopped",
      waitingDays: null,
      overdue: false,
    });
    expect(fold.counts.stopped).toBeGreaterThanOrEqual(1);
    expect(ids(fold)).not.toContain(stopped);

    await setWorkState(db, cipher, { target: { setId: stopped }, state: null, viewer: person() });
    expect(ids(await list("waiting"))).toContain(stopped);
    const reopened = await list("approved");
    expect([...ids(reopened), ...(reopened.stopped ?? []).map((r) => r.id)]).not.toContain(stopped);
    // A reopen restarts nothing.
    expect(await statusOf(cancelled)).toBe("cancelled");
  });

  it("stop_work returns runsStopped and runsNotStopped", async () => {
    const setId = await set(`sr-mcp-${s}`);
    const documentId = await doc(setId);
    const granted = await run(writer);
    await db.runDocumentGrant.create({ data: { runId: granted, documentId } });
    const providers = { executor, secrets: cipher } as unknown as McpProviders;
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri: "https://host/mcp" } });
    mcp.setFixedContext({
      principal: owner,
      scopes: new Set(["documents:write", "documents:read"]),
      roles: [],
      canonicalUri: "https://host/mcp",
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    });
    registerWorkTools(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(st);
    await client.connect(ct);
    const result = (await client.callTool({ name: "stop_work", arguments: { setId, reason: "over" } })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    const listed = (await client.callTool({ name: "list_work", arguments: { tab: "approved" } })) as {
      content: { text: string }[];
    };
    await client.close();
    // Just stopped: in Done's rows for a day (#721 R6-4), not yet its Stopped fold.
    const done = JSON.parse(listed.content[0].text) as { rows: { id: string; title?: string }[] };
    const row = done.rows.find((r) => r.id === setId);
    expect(row).toMatchObject({ workState: "stopped" });
    // Its title is text: lifted into the wrapped titlesText like every other row's.
    expect(row?.title).toBeUndefined();
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      setId,
      workState: "stopped",
      workStateText: WORK_STATE_CONTROL_LINES.stopped,
      runsStopped: 1,
      runsNotStopped: 0,
      // The app's words for what the stop did (#721 E9).
      stoppedText: "Stopped: no one is asked any more and nothing new starts. 1 run stopped.",
    });
    expect(await statusOf(granted)).toBe("cancelled");
  });

  it("stop_result_says_what_it_stopped (E9): one wording for the web dialog and stop_work", () => {
    const lead = "Stopped: no one is asked any more and nothing new starts.";
    expect(stopWorkResultText(0, 0)).toBe(`${lead} No agent was working on it.`);
    expect(stopWorkResultText(2, 0)).toBe(`${lead} 2 runs stopped.`);
    expect(stopWorkResultText(1, 1)).toBe(
      `${lead} 1 run stopped; 1 you can't stop is still running, and it can no longer write into this work.`,
    );
    expect(stopWorkResultText(0, 2)).toBe(
      `${lead} No run stopped; 2 you can't stop are still running, and they can no longer write into this work.`,
    );
  });
});
