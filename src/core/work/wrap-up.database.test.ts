/**
 * One wrap-up for a whole project (#721 R6-1): Mark project done (complete_work with an issue or `work`) is offered to
 * the owner while the project still has open stages, and ends it whatever is open: its runs still going stop, as a
 * stop's do, no one is asked any more, and the work reads Done; a stage already stopped stays Stopped. A single stage's Mark done still needs nothing
 * open (work_not_done). Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import { getReviewView, submitForReview } from "../documents/review.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { linkWork } from "./issue-links.js";
import { getProject, listProjects } from "./projects.js";
import { listWork, type WorkList } from "./rows.js";
import { completionBlockers, setWorkState, stageUnfinished, WRAP_UP_STOP_REASON } from "./work-state.js";
import { runFailed } from "./run-failed.js";
import { closedReviewText } from "./waiting-summary-text.js";
import { WORK_ENDED_REVIEW_SENTENCE } from "./state.js";
import { stripEndText } from "./strip.js";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { McpProviders, McpRequestContext } from "../../mcp/context.js";
import { buildMcpServer } from "../../mcp/server.js";
import { registerWorkTools } from "../../mcp/tools/work.js";

describe.skipIf(!process.env.DATABASE_URL)("Mark project done wraps up (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const owner = `wu-owner-${s}`;
  const riley = `wu-riley-${s}`;
  const router = `wu-router-${s}`;
  const writer = `wu-writer-${s}`;
  const items: string[] = [];
  const person = (id = owner): Viewer => ({ kind: "principal", principalId: id });
  const stopped: string[] = [];
  const runStopper = {
    stop: async (runId: string) => {
      stopped.push(runId);
    },
    removeRetainedRounds: async () => 0,
  };

  beforeAll(async () => {
    for (const id of [owner, riley]) await db.principal.create({ data: { id, subject: id } });
    for (const id of [router, writer])
      await db.agent.create({
        data: { id, name: id, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner, router: id === router },
      });
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.workIssueLink.deleteMany({ where: { workItemId: { in: items } } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.workItem.deleteMany({ where: { id: { in: items } } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer] } } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, riley] } } });
    await db.$disconnect();
  });

  const newSet = async (name: string) =>
    (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name: `${name}-${s}`, routerAgentId: router },
        select: { id: true },
      })
    ).id;
  const doc = async (setId: string, title: string) =>
    (await createDocument(db, cipher, { ownerId: owner, title, markdown: `# ${title}\n`, agentId: writer, setId })).id;
  /** A work tool called over MCP as `who` (a person): the tool's parsed JSON body. */
  const mcpCall = async (who: string, name: string, args: Record<string, unknown>) => {
    const providers = { secrets: cipher, executor: runStopper } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const principal = await db.principal.findUniqueOrThrow({ where: { id: who } });
    const ctx: McpRequestContext = {
      principal,
      scopes: new Set(["documents:read", "documents:write"]),
      roles: [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerWorkTools(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const result = await client.callTool({ name, arguments: args });
      if (result.isError) throw new Error(JSON.stringify(result.content));
      return JSON.parse((result.content as { text: string }[])[0].text) as Record<string, unknown>;
    } finally {
      await client.close();
    }
  };
  const workState = (id: string) =>
    db.documentSet.findUniqueOrThrow({ where: { id }, select: { workState: true } }).then((x) => x.workState);

  it("an issue's project with a review open and its router running: offered; the done stage reads Done, the open one Stopped (critic round 10)", async () => {
    const item = await db.workItem.create({
      data: { provider: "jira", key: `WU${s.toUpperCase()}-1`, scopeKey: `WU${s.toUpperCase()}` },
    });
    items.push(item.id);
    const done = await newSet("directions");
    const doneDoc = await doc(done, "Directions");
    await db.document.update({ where: { id: doneDoc }, data: { reviewState: "approved" } });
    const open = await newSet("critique");
    const critique = await doc(open, "Critique");
    await submitForReview(db, cipher, { documentId: critique, viewer: person(), reviewers: [riley] });
    // Its router's run, still going on the Critique's review.
    const run = await db.run.create({ data: { agentId: router, status: "running" } });
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: critique } });
    await db.reviewJob.create({
      data: { reviewEventId: event.id, setId: open, routerAgentId: router, routerRunId: run.id, outcome: "started" },
    });
    for (const setId of [done, open]) await linkWork(db, { setId }, item.id, "person");
    // The approved stage's writer still running after its document was approved (the happy path's Proposal, whose
    // agent had not exited yet): nothing in it waits on anyone, so it stays Done.
    const writing = await db.run.create({ data: { agentId: writer, status: "running" } });
    await db.documentSet.update({ where: { id: done }, data: { createdByRunId: writing.id } });
    // And its approval's router job still waiting to start (marked done right after the last verdict).
    const approval = await db.documentReviewEvent.create({
      data: { documentId: doneDoc, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
    });
    await db.reviewJob.create({
      data: {
        reviewEventId: approval.id,
        setId: done,
        routerAgentId: router,
        outcome: "settling",
        settleUntil: new Date(Date.now() + 60_000),
      },
    });

    // Offered to the owner while a stage is open (not only once every stage is done).
    const key = { issue: { provider: "jira", key: item.key } };
    expect((await getProject(db, owner, key, cipher, person()))?.park?.canComplete).toBe(true);
    // Riley is asked for a verdict now.
    const before = (await listWork(db, riley, { tab: "waiting", cipher })) as WorkList;
    expect(before.rows.some((r) => r.id === open)).toBe(true);

    // Runs still going on it (they end a moment after the wrap-up's stop, as a real executor's do): it is still done.
    expect(await completionBlockers(db, [done])).toBeGreaterThan(0);
    expect(await stageUnfinished(db, done)).toBe(false);
    expect(await stageUnfinished(db, open)).toBe(true);
    const runs = await setWorkState(
      db,
      cipher,
      { target: { workItemId: item.id }, state: "completed", viewer: person() },
      { runStopper },
    );
    expect(runs.runsStopped).toBe(1);
    expect(stopped).toContain(run.id);
    // A stage that was done is Done; one still in review was stopped, never shown as accepted (critic round 10).
    expect(await workState(done)).toBe("completed");
    expect(await workState(open)).toBe("stopped");
    const view = await getReviewView(db, critique, person(), cipher);
    // A document still in review says who ended it (#721 R15 1.8) and that its open reviews are no longer needed (R6-4).
    expect(view.stateLine?.label).toBe("Stopped");
    expect(view.stateLine?.sentence).toMatch(/^Stopped when the project was marked done by .+\. /u);
    expect(view.stateLine?.sentence?.endsWith(WORK_ENDED_REVIEW_SENTENCE)).toBe(true);
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: open } })).workStateReason).toBe(WRAP_UP_STOP_REASON);
    const after = (await listWork(db, riley, { tab: "waiting", cipher })) as WorkList;
    expect(after.rows.some((r) => r.id === open)).toBe(false);
    expect((await getProject(db, owner, key, cipher, person()))?.park?.state).toBe("completed");
  });

  it("a project that has ended (every stage done, nothing at work) is never offered Mark project done (#721 R7-1)", async () => {
    const item = await db.workItem.create({
      data: { provider: "jira", key: `WU${s.toUpperCase()}-7`, scopeKey: `WU${s.toUpperCase()}` },
    });
    items.push(item.id);
    const only = await newSet("ended");
    await db.document.update({ where: { id: await doc(only, "Proposal") }, data: { reviewState: "approved" } });
    await linkWork(db, { setId: only }, item.id, "person");
    const project = await getProject(db, owner, { issue: { provider: "jira", key: item.key } }, cipher, person());
    expect(project?.park?.canComplete).toBe(false);
  });

  it("wrap-up keeps a stopped stage Stopped, and a run it stopped is no Run failed (#721 R7-5)", async () => {
    const item = await db.workItem.create({
      data: { provider: "jira", key: `WU${s.toUpperCase()}-8`, scopeKey: `WU${s.toUpperCase()}` },
    });
    items.push(item.id);
    const halted = await newSet("halted");
    await doc(halted, "Proposal");
    await setWorkState(db, cipher, {
      target: { setId: halted },
      state: "stopped",
      reason: "not needed",
      viewer: person(),
    });
    const open = await newSet("open");
    const critique = await doc(open, "Critique");
    await submitForReview(db, cipher, { documentId: critique, viewer: person(), reviewers: [riley] });
    const run = await db.run.create({ data: { agentId: router, status: "running" } });
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: critique } });
    await db.reviewJob.create({
      data: { reviewEventId: event.id, setId: open, routerAgentId: router, routerRunId: run.id, outcome: "started" },
    });
    for (const setId of [halted, open]) await linkWork(db, { setId }, item.id, "person");

    await setWorkState(
      db,
      cipher,
      { target: { workItemId: item.id }, state: "completed", viewer: person() },
      { runStopper },
    );
    expect(await workState(halted)).toBe("stopped");
    // Still in review when it was wrapped up: stopped too (critic round 10), keeping its own reason apart from halted's.
    expect(await workState(open)).toBe("stopped");
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: halted } })).workStateReason).toBe("not needed");
    // The run the wrap-up stopped ends as a person's stop does; ended work never reads Run failed.
    await db.run.update({ where: { id: run.id }, data: { status: "cancelled" } });
    expect((await runFailed(db, [open, halted])).get(open)).toBeNull();
  });

  /** A routed set made by a writer run under a router run that a review action on `fromSet` started: its next stage. */
  const nextStage = async (fromSet: string, name: string) => {
    const routerRun = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
    await db.reviewJob.create({
      data: {
        reviewEventId: `wu-origin-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: routerRun,
        outcome: "started",
        setId: fromSet,
      },
    });
    const child = (await db.run.create({ data: { agentId: writer, status: "succeeded", parentRunId: routerRun } })).id;
    return (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name: `${name}-${s}`, routerAgentId: router, createdByRunId: child },
        select: { id: true },
      })
    ).id;
  };

  it("stopping the last stage still open ends the project, says so first, and Reopen project brings it back (#721 R15 1.4, D7)", async () => {
    const first = await newSet("directions");
    const accepted = await doc(first, "Directions");
    await db.document.update({ where: { id: accepted }, data: { reviewState: "approved" } });
    const second = await nextStage(first, "critique");
    await doc(second, "Critique draft");
    const viewer = { principalId: owner, actsFor: [owner] };

    // Before: the open stage's Stop says it ends the project, on the Work index and the project page; the done one has no Stop.
    const active = (await listWork(db, owner, { tab: "active", cipher })) as WorkList;
    const listed = [...active.rows, ...(active.quiet ?? [])];
    expect(listed.find((r) => r.id === second)?.stopEndsProject).toBe(true);
    expect(listed.find((r) => r.id === first)?.stopEndsProject).toBeUndefined();
    const page = await getProject(db, owner, { work: first }, cipher, person());
    expect(page?.sets.find((r) => r.id === second)?.stopEndsProject).toBe(true);

    await setWorkState(db, cipher, {
      target: { setId: second },
      state: "stopped",
      reason: "not needed",
      viewer: person(),
    });

    // After: the project has ended, its end says how, and Reopen project is offered on its page and its Done card.
    const ended = await getProject(db, owner, { work: first }, cipher, person());
    expect(ended && stripEndText(ended.strip.stages).text).toBe("Ended · 1 done, 1 stopped");
    expect(ended?.canReopen).toBe(true);
    expect((await listProjects(db, viewer, { done: true })).rows.find((p) => p.id === first)?.canReopen).toBe(true);

    // Reopen project reopens the stopped stage; the done one stays done.
    await setWorkState(db, cipher, { target: { work: first }, state: null, viewer: person() });
    expect(await workState(second)).toBeNull();
    const reopened = await getProject(db, owner, { work: first }, cipher, person());
    expect(reopened?.canReopen).toBeUndefined();
    expect(reopened?.sets.find((r) => r.id === second)?.stopEndsProject).toBe(true);
  });

  it("a stage with another still open: its Stop does not end the project (#721 R15 1.4)", async () => {
    const first = await newSet("open-a");
    await doc(first, "A draft");
    const second = await nextStage(first, "open-b");
    await doc(second, "B draft");
    const page = await getProject(db, owner, { work: first }, cipher, person());
    expect(page?.sets.every((r) => r.stopEndsProject === undefined)).toBe(true);
  });

  it("issue-less work: offered on the Projects row, the project page and the owner's feature card while open", async () => {
    const first = await newSet("feature");
    await doc(first, "Draft still open");
    const viewer = { principalId: owner, actsFor: [owner] };
    expect((await listProjects(db, viewer, { done: false })).rows.find((p) => p.id === first)?.canComplete).toBe(true);
    expect((await getProject(db, owner, { work: first }, cipher, person()))?.canComplete).toBe(true);
    const card = ((await listWork(db, owner, { tab: "waiting", cipher })) as WorkList).summary!.moving.find(
      (m) => m.id === first,
    );
    expect(card).toMatchObject({ canComplete: true, complete: { work: first } });
    // A share link or an agent is never offered it.
    expect(
      (await listProjects(db, viewer, { done: false, viewerMayAct: false })).rows.find((p) => p.id === first)
        ?.canComplete,
    ).toBeUndefined();

    // list_work's card carries the same, and complete_work takes its target as is.
    const listed = await mcpCall(owner, "list_work", {});
    const mcpCard = (
      listed.summary as { moving: { id: string; canComplete?: boolean; complete?: unknown }[] }
    ).moving.find((m) => m.id === first);
    expect(mcpCard).toMatchObject({ canComplete: true, complete: { work: first } });
    // A single stage's Mark done still needs nothing open.
    await expect(
      setWorkState(db, cipher, { target: { setId: first }, state: "completed", viewer: person() }),
    ).rejects.toThrow("work_not_done");
    // The project's wrap-up ends it, and says Done.
    const result = await mcpCall(owner, "complete_work", { work: first });
    expect(result).toMatchObject({
      workState: "completed",
      runsStopped: 0,
      finishedText: "Done: no one is asked any more and nothing new starts. No agent was working on it.",
    });
    // Its one stage still had a draft open: stopped, not shown as done (critic round 10).
    expect(await workState(first)).toBe("stopped");
    expect((await listProjects(db, viewer, { done: true })).rows.map((p) => p.id)).toContain(first);
    // Reopen is on its Done projects row too.
    expect((await listProjects(db, viewer, { done: true })).rows.find((p) => p.id === first)?.canReopen).toBe(true);
    // Nothing left open: no longer offered.
    expect((await getProject(db, owner, { work: first }, cipher, person()))?.canComplete).toBeUndefined();
  });

  it("a stage on hold keeps Mark project done on Work: the hold item carries it, here and in list_work (#721 R16 4.6)", async () => {
    const input = await doc(await newSet("held-input"), "Held input");
    const set = await newSet("held-feature");
    const critique = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Critique",
        markdown: `# Critique\n\nFrom [the input](/d/${input}).`,
        agentId: writer,
        setId: set,
      })
    ).id;
    await submitForReview(db, cipher, { documentId: critique, viewer: person(), reviewers: [riley] });
    await publishVersion(db, cipher, {
      documentId: input,
      markdown: "# Held input v2",
      via: "editor",
      createdById: owner,
    });
    const summary = ((await listWork(db, owner, { tab: "waiting", cipher })) as WorkList).summary!;
    // The feature card gives way to the hold item, which keeps the project's wrap-up.
    expect(summary.moving.some((m) => m.id === set)).toBe(false);
    const held = summary.held!.find((a) => a.documentId === critique);
    // The project is its chain's (its input's set comes first): the target complete_work takes for it.
    const project = held?.projectId as string;
    expect(held).toMatchObject({ canComplete: true, complete: { work: project } });
    const listed = await mcpCall(owner, "list_work", {});
    const mcpHeld = (
      listed.summary as { held: { documentId: string; complete?: unknown; canComplete?: boolean }[] }
    ).held.find((a) => a.documentId === critique);
    expect(mcpHeld).toMatchObject({ canComplete: true, complete: { work: project } });
    // One step later: marked done from it, the hold item and its offer are gone.
    await mcpCall(owner, "complete_work", { work: project });
    const after = ((await listWork(db, owner, { tab: "waiting", cipher })) as WorkList).summary!;
    expect((after.held ?? []).some((a) => a.documentId === critique)).toBe(false);
  });

  it("closed while reviews were open: every waiting reviewer is told, the stopped stage stays reachable and findable (#721 R6-4)", async () => {
    const brief = await createDocument(db, cipher, {
      ownerId: owner,
      title: `Brief: gift receipts ${s}`,
      markdown: "# Brief\n",
    });
    const critiqueSet = await newSet("critique-closed");
    const critique = await doc(critiqueSet, `Critique ${s}`);
    await submitForReview(db, cipher, { documentId: critique, viewer: person(), reviewers: [riley] });
    // The set is named after the brief it started from (feature-names.ts): the feature's name.
    const run = await db.run.create({ data: { agentId: router, status: "succeeded", finishedAt: new Date() } });
    await db.document.update({ where: { id: brief.id }, data: { routerAgentId: router, reviewState: "finished" } });
    const finish = await db.documentReviewEvent.create({
      data: { documentId: brief.id, kind: "finished", fromState: "draft", toState: "finished", versionNumber: 1 },
    });
    await db.reviewJob.create({
      data: {
        reviewEventId: finish.id,
        documentId: brief.id,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "started",
      },
    });
    const child = await db.run.create({ data: { agentId: writer, status: "succeeded", parentRunId: run.id } });
    await db.documentSet.update({ where: { id: critiqueSet }, data: { createdByRunId: child.id } });
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: brief.id,
        granteeKind: "principal",
        granteePrincipalId: riley,
        granteeKey: `principal:${riley}`,
        level: "read",
      },
    });

    await setWorkState(
      db,
      cipher,
      { target: { setId: critiqueSet }, state: "stopped", reason: "wrapping up", viewer: person() },
      { runStopper },
    );

    // Riley, still asked when it closed, is told on Waiting for me (web and list_work share the summary).
    const summary = ((await listWork(db, riley, { tab: "waiting", cipher })) as WorkList).summary!;
    const closed = summary.closed?.find((c) => c.documentId === critique);
    expect(closed).toMatchObject({ pagePath: `/d/${critique}`, workState: "stopped" });
    expect(closedReviewText(closed!)).toMatch(/closed by .+; your review is no longer needed\.$/u);
    // list_work says it in the same words (the line lifted as text).
    const listed = await mcpCall(riley, "list_work", {});
    expect(JSON.stringify(listed.titlesText)).toContain("your review is no longer needed.");
    expect(JSON.stringify(listed.summary)).toContain(critique);
    // The owner, who closed it, is not told their own news.
    const own = ((await listWork(db, owner, { tab: "waiting", cipher })) as WorkList).summary!;
    expect(own.closed?.some((c) => c.documentId === critique) ?? false).toBe(false);

    // Just stopped: open on Done, not folded away under Stopped.
    const doneTab = (await listWork(db, riley, { tab: "approved", cipher })) as WorkList;
    expect(doneTab.rows.some((r) => r.id === critiqueSet)).toBe(true);
    expect(doneTab.stopped?.some((r) => r.id === critiqueSet) ?? false).toBe(false);
    // Found by its feature's name.
    const found = (await listWork(db, riley, { tab: "approved", cipher, q: `gift receipts ${s}` })) as WorkList;
    expect(found.rows.some((r) => r.id === critiqueSet)).toBe(true);

    // A day later it is in the Stopped fold, as before.
    const later = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const afterDay = (await listWork(db, riley, { tab: "approved", cipher }, later)) as WorkList;
    expect(afterDay.stopped?.some((r) => r.id === critiqueSet)).toBe(true);
  });
});
