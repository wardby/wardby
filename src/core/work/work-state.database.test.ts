/**
 * Work-level Parked and Stopped against real PostgreSQL (#721, design §6): only people set them, an issue carries its
 * sets and a newly linked set, reopening an issue leaves a set parked on its own, the router hears once per set, and
 * new work is refused wherever it enters (a routed start, a queued job, an agent's write). Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { handleDocumentTool } from "../document-tools.js";
import type { Viewer } from "../documents/access.js";
import { setReviewActionHook } from "../documents/review-hooks.js";
import { getReviewView, submitForReview } from "../documents/review.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { createShareLink, registerGuest } from "../documents/share-links.js";
import { finishDocument } from "../documents/finish.js";
import { listedStateLabels } from "../documents/state-facts.js";
import { createDocument } from "../documents/service.js";
import { createReviewRouterHook, type StartRouter } from "../review-routing/hook.js";
import { drainQueuedReviewJobs } from "../review-routing/queue.js";
import { reviewRouterStarter } from "../../providers/executor/composition.js";
import { attachSecret, createSecret } from "../secrets.js";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { McpProviders, McpRequestContext } from "../../mcp/context.js";
import { buildMcpServer } from "../../mcp/server.js";
import { liftText, registerWorkTools } from "../../mcp/tools/work.js";
import { createThread } from "../documents/comments.js";
import { linkWork } from "./issue-links.js";
import { getProject } from "./projects.js";
import { listWork } from "./rows.js";
import { assertIssueActive } from "./issue-state.js";
import { assertWorkActive, completionBlockers, setWorkState, workStateOf } from "./work-state.js";
import { nextStageWriter } from "./working.js";
import { nextStageStillWritingText } from "./state.js";

describe.skipIf(!process.env.DATABASE_URL)("work state (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const SECRET = `sk-fake-work-state-${s}`;
  let owner: Principal;
  let writer: string;
  let router: string;
  let runId: string;
  const principals: string[] = [];
  const workItems: string[] = [];
  const sets: string[] = [];
  const person = (): Viewer => ({ kind: "principal", principalId: owner.id });

  const nativeSet = async (extra: { name?: string; createdByRunId?: string } = {}) => {
    const set = await db.documentSet.create({
      data: {
        agentId: writer,
        ownerId: owner.id,
        routerAgentId: router,
        name: extra.name ?? `ws-${s}-${sets.length}`,
        ...extra,
      },
    });
    sets.push(set.id);
    return set.id;
  };
  const doc = async (setId: string, title = "Doc") =>
    (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title,
        markdown: `# ${title}\n`,
        agentId: writer,
        setId,
      })
    ).id;
  const rowsOf = async (who: string, tab: "waiting" | "active") => {
    const result = await listWork(db, who, { tab, cipher });
    if (!("rows" in result)) throw new Error("expected rows");
    return result.rows;
  };
  const issue = async (n: number) => {
    const item = await db.workItem.create({
      data: { provider: "jira", key: `WS${s.toUpperCase()}-${n}`, scopeKey: `WS${s.toUpperCase()}` },
    });
    workItems.push(item.id);
    return item.id;
  };
  const state = (setId: string) =>
    db.documentSet.findUniqueOrThrow({
      where: { id: setId },
      select: { workState: true, parkedByIssueId: true, workStateReason: true, workStateById: true },
    });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `ws-owner-${s}` } });
    principals.push(owner.id);
    writer = `ws-writer-${s}`;
    router = `ws-router-${s}`;
    await db.agent.create({
      data: {
        id: writer,
        name: writer,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: owner.id,
        documentTools: { access: "write", reviewers: [owner.id], finalApproverId: null, maxNewPerRun: 9, plans: [] },
      },
    });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id, router: true },
    });
    await createSecret(`WS_KEY_${s}`, SECRET, owner.id, cipher, db);
    await attachSecret(writer, `WS_KEY_${s}`, owner.id, db);
    runId = (await db.run.create({ data: { agentId: writer, status: "running" } })).id;
  });

  afterEach(() => setReviewActionHook(undefined));
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.workIssueLink.deleteMany({ where: { workItemId: { in: workItems } } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.workItem.deleteMany({ where: { id: { in: workItems } } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agentSecret.deleteMany({ where: { agentId: writer } });
    await db.secret.deleteMany({ where: { ownerId: owner.id } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  it("park_issue_parks_linked_sets_and_new_links", async () => {
    const itemId = await issue(1);
    const a = await nativeSet();
    const b = await nativeSet();
    await doc(a);
    await doc(b);
    await linkWork(db, { setId: a }, itemId, "person");
    await linkWork(db, { setId: b }, itemId, "person");
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: "waiting on legal",
      viewer: person(),
    });
    expect(await state(a)).toMatchObject({ workState: "parked", parkedByIssueId: itemId, workStateById: owner.id });
    expect(await state(b)).toMatchObject({ workState: "parked", parkedByIssueId: itemId });
    expect(await workStateOf(db, { workItemId: itemId })).toBe("parked");
    // One `parked` event on every live document, each carrying the reason.
    const events = await db.documentReviewEvent.findMany({ where: { kind: "parked", document: { setId: a } } });
    expect(events.map((e) => e.note)).toEqual(["waiting on legal"]);
    // A set linked later starts parked.
    const c = await nativeSet();
    await doc(c);
    expect(await linkWork(db, { setId: c }, itemId, "run")).toBe("linked");
    expect(await state(c)).toMatchObject({
      workState: "parked",
      parkedByIssueId: itemId,
      workStateReason: null,
    });
    await expect(assertWorkActive(db, { setId: c })).rejects.toThrow("work_parked");
  });

  it("stopped_work_in_flight_run_submits_nothing (X1): stop, then a run already going finishes: nothing submitted, nobody asked", async () => {
    // The Directions set and its router's run (for an approval of it), which started a writer for the next stage.
    const directions = await nativeSet();
    await doc(directions, "Directions overview");
    const routerRun = await db.run.create({ data: { agentId: router, status: "running", triggeredById: owner.id } });
    await db.reviewJob.create({
      data: {
        reviewEventId: `ws-x1-${randomUUID()}`,
        setId: directions,
        routerAgentId: router,
        routerRunId: routerRun.id,
        outcome: "started",
      },
    });
    const critic = await db.run.create({ data: { agentId: writer, parentRunId: routerRun.id, status: "running" } });
    const call = (name: string, args: unknown, run = critic.id) =>
      handleDocumentTool(name, JSON.stringify(args), { db, cipher, agentId: writer, runId: run }).then((r) =>
        JSON.parse(r),
      );
    // Before the stop, the writer drafts the next stage in a new set of its own.
    const draft = await call("doc_create", { title: "Critique", markdown: "# c\n", set: `ws-x1-critique-${s}` });
    expect(draft.id).toEqual(expect.any(String));

    // The person stops the Directions; nothing here may stop runs, so the router's run and the writer keep going.
    const stopped = await setWorkState(db, cipher, {
      target: { setId: directions },
      state: "stopped",
      reason: "wrapping up",
      viewer: person(),
    });
    expect(stopped.runsStopped).toBe(0);

    // The run already going finishes its work: every write is refused, a new set included.
    expect(await call("doc_submit_for_review", { documentId: draft.id })).toMatchObject({ error: "work_parked" });
    expect(
      await call("doc_publish_version", { documentId: draft.id, markdown: "# c2\n", baseNumber: 1 }),
    ).toMatchObject({ error: "work_parked" });
    expect(
      await call("doc_create", { title: "Critique again", markdown: "# c\n", set: `ws-x1-again-${s}` }),
    ).toMatchObject({ error: "work_parked" });
    expect(await db.documentSet.count({ where: { name: `ws-x1-again-${s}` } })).toBe(0);
    // Nothing submitted, nobody asked.
    expect((await db.document.findUniqueOrThrow({ where: { id: draft.id } })).reviewState).toBe("draft");
    expect(await db.documentReviewer.count({ where: { documentId: draft.id } })).toBe(0);
    expect((await rowsOf(owner.id, "waiting")).some((r) => r.documents.some((d) => d.id === draft.id))).toBe(false);
    // A run outside the stopped work's routing is not held by it.
    expect(
      await call("doc_publish_version", { documentId: draft.id, markdown: "# c2\n", baseNumber: 1 }, runId),
    ).toMatchObject({ number: 2 });

    // A person reopens the Directions: its routed runs may write again.
    await setWorkState(db, cipher, { target: { setId: directions }, state: null, viewer: person() });
    expect(await call("doc_submit_for_review", { documentId: draft.id })).not.toHaveProperty("error");
  });

  it("stopped_brief_chain_starts_nothing (I2): a brief's router chain writes no new set once a stage it made is stopped", async () => {
    // A finished brief (no set of its own) handed to the router: its job names the brief only.
    const brief = (
      await createDocument(db, cipher, { ownerId: owner.id, title: "Brief", markdown: "# b\n", agentId: writer })
    ).id;
    const routerRun = await db.run.create({ data: { agentId: router, status: "running", triggeredById: owner.id } });
    await db.reviewJob.create({
      data: {
        reviewEventId: `ws-i2-${randomUUID()}`,
        documentId: brief,
        routerAgentId: router,
        routerRunId: routerRun.id,
      },
    });
    const w = await db.run.create({ data: { agentId: writer, parentRunId: routerRun.id, status: "running" } });
    const call = (name: string, args: unknown) =>
      handleDocumentTool(name, JSON.stringify(args), { db, cipher, agentId: writer, runId: w.id }).then((r) =>
        JSON.parse(r),
      );
    // The writer drafts the first stage (Directions) in a set it creates.
    const first = await call("doc_create", { title: "Directions", markdown: "# d\n", set: `ws-i2-dir-${s}` });
    const dirSet = (await db.document.findUniqueOrThrow({ where: { id: first.id } })).setId!;
    sets.push(dirSet);
    await setWorkState(db, cipher, {
      target: { setId: dirSet },
      state: "stopped",
      reason: "done here",
      viewer: person(),
    });
    // The run that cannot be stopped writes no second stage.
    expect(await call("doc_create", { title: "Critique", markdown: "# c\n", set: `ws-i2-crit-${s}` })).toMatchObject({
      error: "work_parked",
    });
    expect(await db.documentSet.count({ where: { name: `ws-i2-crit-${s}` } })).toBe(0);
    await setWorkState(db, cipher, { target: { setId: dirSet }, state: null, viewer: person() });
    const again = await call("doc_create", { title: "Critique", markdown: "# c\n", set: `ws-i2-crit-${s}` });
    expect(again.id).toEqual(expect.any(String));
    sets.push((await db.document.findUniqueOrThrow({ where: { id: again.id } })).setId!);
  });

  it("completed_stage_keeps_next_writer (I5): Mark done blocks its own set, not a next stage already being written", async () => {
    const directions = await nativeSet();
    const dirDoc = await doc(directions, "Directions");
    const routerRun = await db.run.create({ data: { agentId: router, status: "running", triggeredById: owner.id } });
    await db.reviewJob.create({
      data: {
        reviewEventId: `ws-i5-${randomUUID()}`,
        setId: directions,
        routerAgentId: router,
        routerRunId: routerRun.id,
      },
    });
    const w = await db.run.create({ data: { agentId: writer, parentRunId: routerRun.id, status: "running" } });
    const call = (name: string, args: unknown) =>
      handleDocumentTool(name, JSON.stringify(args), { db, cipher, agentId: writer, runId: w.id }).then((r) =>
        JSON.parse(r),
      );
    const draft = await call("doc_create", { title: "Critique", markdown: "# c\n", set: `ws-i5-crit-${s}` });
    sets.push((await db.document.findUniqueOrThrow({ where: { id: draft.id } })).setId!);
    // The Mark done dialog names the next stage's writer still going (it is not stopped by Mark done).
    const writerName = (await db.agent.findUniqueOrThrow({ where: { id: writer } })).name;
    expect(await nextStageWriter(db, directions)).toBe(writerName);
    // The dialog's line names no agent (#721 D8): the writer's name is only in its details.
    expect(nextStageStillWritingText()).not.toContain(writerName);
    await db.documentSet.update({ where: { id: directions }, data: { workState: "completed" } });
    expect(
      await call("doc_publish_version", { documentId: draft.id, markdown: "# c2\n", baseNumber: 1 }),
    ).toMatchObject({ number: 2 });
    expect(await call("doc_publish_version", { documentId: dirDoc, markdown: "# d2\n", baseNumber: 1 })).toMatchObject({
      error: "work_parked",
    });
    expect(await db.document.count({ where: { setId: directions } })).toBe(1);
    // Once the writer ends, the dialog says nothing more.
    await db.run.update({ where: { id: w.id }, data: { status: "succeeded" } });
    expect(await nextStageWriter(db, directions)).toBeNull();
  });

  it("reopen_issue_leaves_set_parked_on_its_own", async () => {
    const itemId = await issue(2);
    const own = await nativeSet();
    const byIssue = await nativeSet();
    await doc(own);
    await doc(byIssue);
    await linkWork(db, { setId: own }, itemId, "person");
    await linkWork(db, { setId: byIssue }, itemId, "person");
    await setWorkState(db, cipher, { target: { setId: own }, state: "stopped", reason: "mine", viewer: person() });
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: "issue",
      viewer: person(),
    });
    expect(await state(own)).toMatchObject({ workState: "stopped", parkedByIssueId: null, workStateReason: "mine" });
    expect(await state(byIssue)).toMatchObject({ workState: "parked", parkedByIssueId: itemId });
    await setWorkState(db, cipher, { target: { workItemId: itemId }, state: null, viewer: person() });
    expect(await state(own)).toMatchObject({ workState: "stopped" });
    expect(await state(byIssue)).toMatchObject({ workState: null, parkedByIssueId: null });
    expect(await workStateOf(db, { workItemId: itemId })).toBeNull();
    expect(await db.documentReviewEvent.count({ where: { kind: "work_reopened", document: { setId: byIssue } } })).toBe(
      1,
    );
    // A person reopening the set itself clears it, and the issue's mark with it.
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: "again",
      viewer: person(),
    });
    await setWorkState(db, cipher, { target: { setId: byIssue }, state: null, viewer: person() });
    expect(await state(byIssue)).toMatchObject({ workState: null, parkedByIssueId: null });
  });

  it("routed_start_refused_work_parked", async () => {
    const executor = { async start() {}, async stop() {} };
    const startRouter = reviewRouterStarter({ db, executor: () => executor, cipher });
    const setId = await nativeSet();
    const id = await doc(setId);
    await setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "hold", viewer: person() });
    const job = await db.reviewJob.create({ data: { reviewEventId: `ws-${s}-a`, setId, routerAgentId: router } });
    expect(
      await startRouter({
        routerAgentId: router,
        task: "t",
        triggeredById: owner.id,
        jobId: job.id,
        documentIds: [id],
      }),
    ).toEqual({ refused: "work_parked" });
    expect(await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      outcome: "work_parked",
      routerRunId: null,
    });
    expect(await db.runDocumentGrant.count({ where: { documentId: id } })).toBe(0);
    // The router is still told that the work was parked.
    const parked = await db.documentReviewEvent.findFirstOrThrow({ where: { kind: "parked", documentId: id } });
    const own = await db.reviewJob.create({ data: { reviewEventId: parked.id, setId, routerAgentId: router } });
    const started = await startRouter({
      routerAgentId: router,
      task: "t",
      triggeredById: owner.id,
      jobId: own.id,
      documentIds: [id],
    });
    expect(started).toHaveProperty("runId");
    // Reopened: starts again.
    await setWorkState(db, cipher, { target: { setId }, state: null, viewer: person() });
    const again = await db.reviewJob.create({ data: { reviewEventId: `ws-${s}-b`, setId, routerAgentId: router } });
    expect(
      await startRouter({
        routerAgentId: router,
        task: "t",
        triggeredById: owner.id,
        jobId: again.id,
        documentIds: [id],
      }),
    ).toHaveProperty("runId");
  });

  it("queued_jobs_refused_after_park", async () => {
    const executor = { async start() {}, async stop() {} };
    const startRouter = reviewRouterStarter({ db, executor: () => executor, cipher });
    const setId = await nativeSet();
    const id = await doc(setId);
    const job = await db.reviewJob.create({
      data: {
        reviewEventId: `ws-${s}-q`,
        setId,
        routerAgentId: router,
        outcome: "queued",
        queuedTask: "Review action: submitted",
        queuedDocumentIds: [id],
        startedById: owner.id,
      },
    });
    await setWorkState(db, cipher, { target: { setId }, state: "stopped", reason: "cancelled", viewer: person() });
    // Only this set's job is looked at: other tests' queued jobs are not part of it.
    await drainQueuedReviewJobs(db, startRouter, { routerAgentIds: [router] });
    expect(await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      outcome: "work_parked",
      routerRunId: null,
    });
  });

  describe("agent writes", () => {
    const call = async (name: string, args: unknown) =>
      JSON.parse(await handleDocumentTool(name, JSON.stringify(args), { db, cipher, agentId: writer, runId }));

    it("agent_publish_into_parked_set_refused", async () => {
      const setId = await nativeSet();
      const id = await doc(setId);
      const outside = await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Free",
        markdown: "# x\n",
        agentId: writer,
      });
      await setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "hold", viewer: person() });
      const refused = { error: "work_parked" };
      expect(await call("doc_publish_version", { documentId: id, markdown: "# new\n", baseNumber: 1 })).toMatchObject(
        refused,
      );
      expect(await call("doc_finish", { documentId: id })).toMatchObject(refused);
      expect(await call("doc_set_label", { documentId: id, label: null })).toMatchObject(refused);
      expect(await call("doc_submit_for_review", { documentId: id })).toMatchObject(refused);
      // Creating into the parked set, and replacing one of its documents from outside it.
      const named = await db.documentSet.create({
        data: { agentId: writer, ownerId: owner.id, name: `ws-run-${s}`, createdByRunId: runId },
      });
      sets.push(named.id);
      await doc(named.id, "Named member");
      await setWorkState(db, cipher, {
        target: { setId: named.id },
        state: "parked",
        reason: "hold",
        viewer: person(),
      });
      expect(await call("doc_create", { title: "N", markdown: "# n\n", set: `ws-run-${s}` })).toMatchObject(refused);
      expect(await call("doc_create", { title: "R", markdown: "# r\n", replaces: [id] })).toMatchObject(refused);
      expect(await db.document.count({ where: { title: { in: ["N", "R"] }, ownerId: owner.id } })).toBe(0);
      // Documents outside the parked work are unaffected, and so is a reopened set.
      expect(
        await call("doc_publish_version", { documentId: outside.id, markdown: "# y\n", baseNumber: 1 }),
      ).toMatchObject({ number: 2 });
      await setWorkState(db, cipher, { target: { setId }, state: null, viewer: person() });
      expect(await call("doc_publish_version", { documentId: id, markdown: "# new\n", baseNumber: 1 })).toMatchObject({
        number: 2,
      });
    });
  });

  it("parked_not_in_waiting_for_me", async () => {
    const reviewer = await db.principal.create({ data: { subject: `ws-rev-${s}` } });
    principals.push(reviewer.id);
    const setId = await nativeSet({ name: `ws-wait-${s}` });
    const id = await doc(setId, "Waiting doc");
    await submitForReview(db, cipher, { documentId: id, viewer: person(), reviewers: [reviewer.id] });
    const waiting = async () => (await rowsOf(reviewer.id, "waiting")).map((r) => r.id);
    expect(await waiting()).toContain(setId);
    await setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "hold", viewer: person() });
    expect(await waiting()).not.toContain(setId);
    const active = (await rowsOf(reviewer.id, "active")).find((r) => r.id === setId);
    expect(active).toMatchObject({
      ask: null,
      workState: "parked",
      workStateReason: "hold",
      waitingDays: null,
      overdue: false,
    });
    await setWorkState(db, cipher, { target: { setId }, state: null, viewer: person() });
    expect(await waiting()).toContain(setId);
  });

  it("park_routes_once_per_set", async () => {
    const calls: Parameters<StartRouter>[0][] = [];
    const pending: Promise<void>[] = [];
    const startRouter: StartRouter = async (input) => {
      calls.push(input);
      const run = await db.run.create({ data: { agentId: input.routerAgentId, status: "succeeded" } });
      return { runId: run.id };
    };
    setReviewActionHook(
      createReviewRouterHook({ secretValues: async () => [], startRouter, track: (w) => void pending.push(w) }),
    );
    const itemId = await issue(3);
    const a = await nativeSet();
    const b = await nativeSet();
    const docsA = [await doc(a, "A1"), await doc(a, "A2"), await doc(a, "A3")];
    await doc(b, "B1");
    await linkWork(db, { setId: a }, itemId, "person");
    await linkWork(db, { setId: b }, itemId, "person");
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: "freeze",
      viewer: person(),
    });
    await Promise.all(pending.splice(0));
    // One router start per set, though the first set has three documents (three events).
    expect(calls).toHaveLength(2);
    const forA = calls.find((c) => c.documentIds.includes(docsA[0]))!;
    expect(forA.documentIds).toEqual(expect.arrayContaining(docsA));
    expect(forA.task).toContain("Review action: parked on");
    expect(forA.task).toContain("freeze");
    await setWorkState(db, cipher, { target: { workItemId: itemId }, state: null, viewer: person() });
    await Promise.all(pending.splice(0));
    expect(calls).toHaveLength(4);
    expect(calls[2].task).toContain("work reopened");
  });

  it("agent_cannot_park", async () => {
    const setId = await nativeSet();
    await doc(setId);
    const agent: Viewer = { kind: "agent", agentId: writer, runId };
    const guest: Viewer = { kind: "guest", guestId: "g", shareLinkId: "l", permission: "comment" };
    for (const viewer of [agent, guest]) {
      await expect(
        setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "x", viewer }),
      ).rejects.toThrow("document_review_forbidden");
    }
    const stranger = await db.principal.create({ data: { subject: `ws-str-${s}` } });
    principals.push(stranger.id);
    await expect(
      setWorkState(db, cipher, {
        target: { setId },
        state: "parked",
        reason: "x",
        viewer: { kind: "principal", principalId: stranger.id },
      }),
    ).rejects.toThrow(/document_(access_denied|not_found)/);
    expect((await state(setId)).workState).toBeNull();
    // A reason is required and bounded.
    await expect(
      setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "  ", viewer: person() }),
    ).rejects.toThrow("work_reason_required");
    await expect(
      setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "x".repeat(501), viewer: person() }),
    ).rejects.toThrow("work_reason_too_long");
  });

  it("reason_redacted_and_lifted", async () => {
    const setId = await nativeSet({ name: `ws-reason-${s}` });
    await doc(setId);
    await setWorkState(db, cipher, {
      target: { setId },
      state: "parked",
      reason: `blocked: key ${SECRET} leaked`,
      viewer: person(),
    });
    const stored = await state(setId);
    expect(stored.workStateReason).not.toContain(SECRET);
    const events = await db.documentReviewEvent.findMany({ where: { kind: "parked", document: { setId } } });
    expect(events.every((e) => !(e.note ?? "").includes(SECRET))).toBe(true);
    const row = (await rowsOf(owner.id, "active")).find((r) => r.id === setId)!;
    const lines = new Map<string, string>();
    const lifted = (liftText({ rows: [row] }, lines) as { rows: Record<string, unknown>[] }).rows[0];
    // The structure keeps the enum; the reason is only in the lifted text.
    expect(lifted.workState).toBe("parked");
    expect(lifted).not.toHaveProperty("workStateReason");
    expect([...lines.keys()]).toContain(`${setId}.workStateReason`);
    expect(JSON.stringify(lifted)).not.toContain("blocked");
    expect([...lines.values()].join("\n")).not.toContain(SECRET);
  });

  /** An agent of its own holding a secret, for the redaction tests. */
  const agentWithSecret = async (label: string) => {
    const id = `ws-${label}-${s}`;
    const value = `sk-fake-${label}-${s}`;
    await db.agent.create({
      data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
    });
    await createSecret(`WS_${label.toUpperCase()}_${s}`, value, owner.id, cipher, db);
    await attachSecret(id, `WS_${label.toUpperCase()}_${s}`, owner.id, db);
    extraAgents.push(id);
    return { id, value };
  };
  const extraAgents: string[] = [];
  afterAll(async () => {
    await db.agentSecret.deleteMany({ where: { agentId: { in: extraAgents } } });
    await db.secret.deleteMany({
      where: {
        name: {
          in: extraAgents.map((a) => a.replace(/^ws-(\w+)-.*/, (_m, l) => `WS_${String(l).toUpperCase()}_${s}`)),
        },
      },
    });
    await db.run.deleteMany({ where: { agentId: { in: extraAgents } } });
    await db.agent.deleteMany({ where: { id: { in: extraAgents } } });
  });

  it("a stop's reason on its documents is redacted again on read, and never reaches a share link (#721 R15 1.8)", async () => {
    const holder = await agentWithSecret("stopreason");
    const setId = await nativeSet();
    const id = await doc(setId);
    // A document of an agent holding a secret joins the set after the stop was written: the stored reason was never
    // redacted against it, so the read must redact it.
    await db.document.update({ where: { id }, data: { agentId: holder.id } });
    await db.documentSet.update({
      where: { id: setId },
      data: { workState: "stopped", workStateById: owner.id, workStateReason: `wrong key ${holder.value} used` },
    });
    const view = await getReviewView(db, id, person(), cipher);
    expect(view.stateLine.sentence).toMatch(/^Stopped by .+: wrong key .+ used\. No one is asked any more\.$/u);
    expect(JSON.stringify(view)).not.toContain(holder.value);
    expect(String(reviewPayload(view).reviewText)).not.toContain(holder.value);
    // A share-link visitor reads that it was stopped, never who stopped it or why.
    const link = await createShareLink(db, { documentId: id, viewer: person(), permission: "view" });
    const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gwen" });
    const guest: Viewer = { kind: "guest", guestId, shareLinkId: link.id, permission: "view" };
    const asGuest = await getReviewView(db, id, guest, cipher);
    expect(asGuest.stateLine.sentence).toBe("No one is asked any more.");
  });

  it("combined queue jobs: park and stop are never combined with other actions", async () => {
    const started: Parameters<StartRouter>[0][] = [];
    const startRouter: StartRouter = async (input) => {
      started.push(input);
      return { runId: (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id };
    };
    for (const order of ["submitted-first", "parked-first"] as const) {
      started.length = 0;
      const setId = await nativeSet();
      const id = await doc(setId);
      const make = async (eventId: string, outcome = "queued") =>
        db.reviewJob.create({
          data: {
            reviewEventId: eventId,
            setId,
            routerAgentId: router,
            outcome,
            queuedTask: "t",
            queuedDocumentIds: [id],
            startedById: owner.id,
          },
        });
      // A router run still running: everything queues behind it.
      const live = await db.run.create({ data: { agentId: router, status: "running" } });
      await db.reviewJob.create({
        data: {
          reviewEventId: `ws-${s}-${order}-live`,
          setId,
          routerAgentId: router,
          outcome: "started",
          routerRunId: live.id,
        },
      });
      const submitted = await db.documentReviewEvent.create({
        data: {
          documentId: id,
          kind: "submitted",
          fromState: "draft",
          toState: "in_review",
          versionNumber: 1,
          createdAt: new Date(Date.now() - 5000),
        },
      });
      let early: { id: string } | null = null;
      if (order === "submitted-first") early = await make(submitted.id);
      await setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "hold", viewer: person() });
      const parkedEvent = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: id, kind: "parked" } });
      const parkedJob = await make(parkedEvent.id);
      let late: { id: string } | null = null;
      if (order === "parked-first") late = await make(submitted.id);
      expect(await drainQueuedReviewJobs(db, startRouter, { routerAgentIds: [router] })).toBe(0);
      await db.run.update({ where: { id: live.id }, data: { status: "succeeded" } });
      await drainQueuedReviewJobs(db, startRouter, { routerAgentIds: [router] });
      const mine = started.filter((c) => c.documentIds.includes(id));
      // One run, for the park alone; the other action is refused, never combined into it.
      expect(mine).toHaveLength(1);
      expect(mine[0].jobId).toBe(parkedJob.id);
      const other = early ?? late!;
      expect(await db.reviewJob.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({
        outcome: "work_parked",
      });
      expect(await db.reviewJob.findUniqueOrThrow({ where: { id: parkedJob.id } })).toMatchObject({
        outcome: "started",
      });
    }
  });

  it("reason is redacted against each document's own agent, and an issue's reason is not copied to a new set", async () => {
    const other = await agentWithSecret("other");
    const setId = await nativeSet();
    const mine = await doc(setId);
    const theirs = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Theirs",
        markdown: "# t\n",
        agentId: other.id,
        setId,
      })
    ).id;
    await setWorkState(db, cipher, {
      target: { setId },
      state: "stopped",
      reason: `key ${other.value} and ${SECRET}`,
      viewer: person(),
    });
    const notes = await db.documentReviewEvent.findMany({
      where: { kind: "stopped", documentId: { in: [mine, theirs] } },
    });
    expect(notes).toHaveLength(2);
    for (const e of notes) {
      expect(e.note).not.toContain(other.value);
      expect(e.note).not.toContain(SECRET);
    }
    expect((await state(setId)).workStateReason).not.toContain(other.value);
    // An issue parked for a reason that names the secret of an agent whose set links later.
    const itemId = await issue(7);
    const first = await nativeSet();
    await doc(first);
    await linkWork(db, { setId: first }, itemId, "person");
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: `because ${other.value}`,
      viewer: person(),
    });
    const later = (
      await db.documentSet.create({ data: { agentId: other.id, ownerId: owner.id, name: `ws-late-${s}` } })
    ).id;
    sets.push(later);
    await doc(later);
    await linkWork(db, { setId: later }, itemId, "run");
    expect(await state(later)).toMatchObject({ workState: "parked", workStateReason: null });
    // The later set's rows carry the issue, never the issue's reason (not redacted against this set's agent).
    const row = (await rowsOf(owner.id, "active")).find((r) => r.id === later);
    expect(row).toMatchObject({ workState: "parked", workStateReason: null, parkedWith: { workItemId: itemId } });
    expect(row?.parkedWith?.reason).toBeNull();
    expect(JSON.stringify(row)).not.toContain(other.value);
  });

  it("the project header's park reason is redacted against work linked after the park (#721)", async () => {
    const late = await agentWithSecret("late");
    const lone = await agentWithSecret("lone");
    const itemId = await issue(13);
    const key = `WS${s.toUpperCase()}-13`;
    const first = await nativeSet();
    await doc(first);
    await linkWork(db, { setId: first }, itemId, "person");
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: `because ${late.value} and ${lone.value}`,
      viewer: person(),
    });
    // Stored redacted only against the agents linked at park time: neither secret's agent was.
    const stored = await db.workItem.findUniqueOrThrow({ where: { id: itemId }, select: { workStateReason: true } });
    expect(stored.workStateReason).toContain(late.value);
    // A set whose agent holds one secret, and a lone document whose agent holds the other, link later.
    const laterSet = (
      await db.documentSet.create({ data: { agentId: late.id, ownerId: owner.id, name: `ws-late-hdr-${s}` } })
    ).id;
    sets.push(laterSet);
    await doc(laterSet);
    await linkWork(db, { setId: laterSet }, itemId, "run");
    const loneDoc = await createDocument(db, cipher, {
      ownerId: owner.id,
      title: "Lone late",
      markdown: "# l\n",
      agentId: lone.id,
    });
    await linkWork(db, { documentId: loneDoc.id }, itemId, "person");
    const project = await getProject(db, owner.id, { issue: { provider: "jira", key } }, cipher);
    expect(project?.park).toMatchObject({ workItemId: itemId, state: "parked" });
    expect(project?.park?.reason).toMatch(/^because /);
    expect(project?.park?.reason).not.toContain(late.value);
    expect(project?.park?.reason).not.toContain(lone.value);
    // The rows' copies of the reason (the first set's) were cleared by the later links.
    expect(JSON.stringify(project)).not.toContain(late.value);
    expect(JSON.stringify(project)).not.toContain(lone.value);
    expect(await state(first)).toMatchObject({ workState: "parked", workStateReason: null });
    // Without a cipher to redact with, the reason is left out.
    const bare = await getProject(db, owner.id, { issue: { provider: "jira", key } });
    expect(bare?.park).toMatchObject({ state: "parked", reason: null });
    // A park now redacts against the lone document's agent too.
    await setWorkState(db, cipher, { target: { workItemId: itemId }, state: null, viewer: person() });
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "stopped",
      reason: `again ${lone.value}`,
      viewer: person(),
    });
    const again = await db.workItem.findUniqueOrThrow({ where: { id: itemId }, select: { workStateReason: true } });
    expect(again.workStateReason).not.toContain(lone.value);
  });

  /** Calls a work tool over MCP as the owner; the whole result (text, structure and _meta) as one string. */
  const handleWorkTool = async (name: string, args: Record<string, unknown>): Promise<string> => {
    const providers = { secrets: cipher, executor: {} } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: owner,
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
      return JSON.stringify(result);
    } finally {
      await client.close();
    }
  };

  it("a set's park reason is redacted on read against a document's agent that joined after the park (#721)", async () => {
    const joiner = await agentWithSecret("joiner");
    const itemId = await issue(17);
    const key = `WS${s.toUpperCase()}-17`;
    const setId = await nativeSet();
    await doc(setId);
    await linkWork(db, { setId }, itemId, "person");
    await setWorkState(db, cipher, {
      target: { setId },
      state: "parked",
      reason: `waiting on ${joiner.value}`,
      viewer: person(),
    });
    // Stored redacted only against the set's agents at park time: the joiner was not one of them.
    expect((await state(setId)).workStateReason).toContain(joiner.value);
    await createDocument(db, cipher, {
      ownerId: owner.id,
      title: "Joined later",
      markdown: "# j\n",
      agentId: joiner.id,
      setId,
    });
    // Rows (list_work and the web read listWork with the cipher).
    const row = (await rowsOf(owner.id, "active")).find((r) => r.id === setId);
    expect(row).toMatchObject({ workState: "parked", waitingOn: "" });
    // Its state reads Parked, not its documents' Working.
    expect(row?.state.summary).toBe("Parked");
    expect(row?.workStateReason).toMatch(/^waiting on /);
    expect(JSON.stringify(row)).not.toContain(joiner.value);
    // list_work over MCP.
    const listed = await handleWorkTool("list_work", { tab: "active" });
    expect(listed).toContain(setId);
    expect(listed).not.toContain(joiner.value);
    // get_project, core and over MCP.
    const project = await getProject(db, owner.id, { issue: { provider: "jira", key } }, cipher);
    expect(project?.sets.find((r) => r.id === setId)?.workStateReason).toMatch(/^waiting on /);
    // The project strip's stage for it is marked parked and reads Parked.
    expect(project?.strip.stages.find((st) => st.setId === setId)).toMatchObject({ mark: "parked", sub: "Parked" });
    expect(JSON.stringify(project)).not.toContain(joiner.value);
    const viaMcp = await handleWorkTool("get_project", { issue: `jira:${key}` });
    expect(viaMcp).toContain(setId);
    expect(viaMcp).not.toContain(joiner.value);
    // No cipher, no reason.
    const bare = await listWork(db, owner.id, { tab: "active" });
    expect("rows" in bare && bare.rows.find((r) => r.id === setId)?.workStateReason).toBeNull();
  });

  it("a lone document on a parked issue reads as parked: no Waiting, no waiting age", async () => {
    const reviewer = await db.principal.create({ data: { subject: `ws-lone-rev-${s}` } });
    principals.push(reviewer.id);
    const itemId = await issue(11);
    const setId = await nativeSet();
    await doc(setId);
    await linkWork(db, { setId }, itemId, "person");
    const lone = await createDocument(db, cipher, {
      ownerId: owner.id,
      title: "Lone waiting",
      markdown: "# l\n",
      agentId: writer,
    });
    await linkWork(db, { documentId: lone.id }, itemId, "person");
    await submitForReview(db, cipher, { documentId: lone.id, viewer: person(), reviewers: [reviewer.id] });
    const waiting = async () => (await rowsOf(reviewer.id, "waiting")).map((r) => r.id);
    expect(await waiting()).toContain(lone.id);
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: `hold ${SECRET}`,
      viewer: person(),
    });
    expect(await waiting()).not.toContain(lone.id);
    const row = (await rowsOf(reviewer.id, "active")).find((r) => r.id === lone.id);
    expect(row).toMatchObject({
      kind: "document",
      ask: null,
      workState: "parked",
      workStateReason: null,
      parkedWith: { workItemId: itemId, reason: null },
      waitingDays: null,
      overdue: false,
    });
    expect(row?.documents[0]?.waitingDays).toBeNull();
    expect(JSON.stringify(row)).not.toContain(SECRET);
    await setWorkState(db, cipher, { target: { workItemId: itemId }, state: null, viewer: person() });
    expect(await waiting()).toContain(lone.id);
  });

  it("a document outside a set on a parked issue is parked; thread tools are guarded", async () => {
    const itemId = await issue(8);
    const setId = await nativeSet();
    const inSet = await doc(setId);
    await linkWork(db, { setId }, itemId, "person");
    const lone = await createDocument(db, cipher, {
      ownerId: owner.id,
      title: "Lone",
      markdown: "# l\n",
      agentId: writer,
    });
    await linkWork(db, { documentId: lone.id }, itemId, "person");
    const thread = await createThread(db, cipher, {
      documentId: inSet,
      viewer: person(),
      anchor: { type: "text", quote: "Doc", prefix: "", suffix: "" },
      body: "hi",
    });
    const call = (name: string, args: unknown) =>
      handleDocumentTool(name, JSON.stringify(args), { db, cipher, agentId: writer, runId }).then((r) => JSON.parse(r));
    expect(await call("doc_publish_version", { documentId: lone.id, markdown: "# 2\n", baseNumber: 1 })).toMatchObject({
      number: 2,
    });
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: "hold",
      viewer: person(),
    });
    expect(await call("doc_publish_version", { documentId: lone.id, markdown: "# 3\n", baseNumber: 2 })).toMatchObject({
      error: "work_parked",
    });
    expect(await call("doc_reply_to_thread", { threadId: thread.threadId, body: "x" })).toMatchObject({
      error: "work_parked",
    });
    expect(await call("doc_resolve_thread", { threadId: thread.threadId })).toMatchObject({ error: "work_parked" });
    // A refusal before ensureNamedSet leaves no orphan named set.
    expect(
      await call("doc_create", { title: "Z", markdown: "# z\n", set: `ws-fresh-${s}`, replaces: [inSet] }),
    ).toMatchObject({ error: "work_parked" });
    expect(await db.documentSet.count({ where: { createdByRunId: runId, name: `ws-fresh-${s}` } })).toBe(0);
  });

  it("parking again is a no-op, and an issue without work you can write is work_not_found", async () => {
    const setId = await nativeSet();
    const id = await doc(setId);
    await setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "hold", viewer: person() });
    await setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "hold", viewer: person() });
    expect(await db.documentReviewEvent.count({ where: { documentId: id, kind: "parked" } })).toBe(1);
    const itemId = await issue(9);
    await expect(
      setWorkState(db, cipher, { target: { workItemId: itemId }, state: "parked", reason: "x", viewer: person() }),
    ).rejects.toThrow("work_not_found");
    await linkWork(db, { setId: await nativeSet().then(async (x) => (await doc(x), x)) }, itemId, "person");
    const stranger = await db.principal.create({ data: { subject: `ws-s2-${s}` } });
    principals.push(stranger.id);
    await expect(
      setWorkState(db, cipher, {
        target: { workItemId: itemId },
        state: "parked",
        reason: "x",
        viewer: { kind: "principal", principalId: stranger.id },
      }),
    ).rejects.toThrow("work_not_found");
  });

  it("an issue's park, stop or reopen needs write on every set and document linked to it (#721)", async () => {
    // Owner A has set 1; owner B has set 2 and, later, a lone document; all are linked to the one issue.
    const b = await db.principal.create({ data: { subject: `ws-b-${s}` } });
    principals.push(b.id);
    const itemId = await issue(21);
    const key = `WS${s.toUpperCase()}-21`;
    const setA = await nativeSet();
    await doc(setA);
    const setB = (await db.documentSet.create({ data: { agentId: writer, ownerId: b.id, name: `ws-b-${s}` } })).id;
    sets.push(setB);
    const docB = (
      await createDocument(db, cipher, { ownerId: b.id, title: "B", markdown: "# b\n", agentId: writer, setId: setB })
    ).id;
    await linkWork(db, { setId: setA }, itemId, "person");
    await linkWork(db, { setId: setB }, itemId, "person");
    const grantWrite = (documentId: string) =>
      db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: documentId,
          granteeKind: "principal",
          granteePrincipalId: owner.id,
          granteeKey: `principal:${owner.id}`,
          level: "write",
        },
      });
    const issueAs = (state: "parked" | "stopped" | null) =>
      setWorkState(db, cipher, {
        target: { workItemId: itemId },
        state,
        ...(state ? { reason: "hold" } : {}),
        viewer: person(),
      });
    const unchanged = async () => {
      expect(await workStateOf(db, { workItemId: itemId })).toBeNull();
      expect((await state(setA)).workState).toBeNull();
      expect((await state(setB)).workState).toBeNull();
      expect(await db.documentReviewEvent.count({ where: { documentId: docB } })).toBe(0);
      // B's runs on the issue are not refused.
      await expect(assertIssueActive(db, { provider: "jira", key })).resolves.toBeUndefined();
    };
    // The project page shows the issue's Park…, Stop… and Reopen by the same rule (canChange).
    const canChange = async () =>
      (await getProject(db, owner.id, { issue: { provider: "jira", key } }, cipher))?.park?.canChange;
    try {
      // A writes set 1 only: parking or stopping the issue is refused, and nothing changes.
      expect(await canChange()).toBe(false);
      for (const st of ["parked", "stopped"] as const) {
        await expect(issueAs(st)).rejects.toThrow("document_access_denied");
        await unchanged();
      }
      // With write on set 2 as well, A parks the issue and both sets with it.
      await grantWrite(docB);
      expect(await canChange()).toBe(true);
      await issueAs("parked");
      expect(await workStateOf(db, { workItemId: itemId })).toBe("parked");
      expect(await state(setB)).toMatchObject({ workState: "parked", parkedByIssueId: itemId });
      // A lone document of B's linked since: the reopen needs write on it too.
      const lone = (await createDocument(db, cipher, { ownerId: b.id, title: "L", markdown: "# l\n", agentId: writer }))
        .id;
      await linkWork(db, { documentId: lone }, itemId, "person");
      await expect(issueAs(null)).rejects.toThrow("document_access_denied");
      expect(await canChange()).toBe(false);
      expect(await workStateOf(db, { workItemId: itemId })).toBe("parked");
      await grantWrite(lone);
      expect(await canChange()).toBe(true);
      // An agent or a share link is refused by setWorkState, so never offered the buttons.
      for (const actor of [
        { kind: "agent" as const, agentId: writer, runId: "r-none" },
        { kind: "principal" as const, principalId: owner.id, shareLinkId: "link-none" },
      ]) {
        expect(
          (await getProject(db, owner.id, { issue: { provider: "jira", key } }, cipher, actor))?.park?.canChange,
        ).toBe(false);
      }
      await issueAs(null);
      expect(await workStateOf(db, { workItemId: itemId })).toBeNull();
      expect((await state(setB)).workState).toBeNull();
    } finally {
      await db.resourceGrant.deleteMany({ where: { resourceType: "document", granteePrincipalId: owner.id } });
      await db.workIssueLink.deleteMany({ where: { workItemId: itemId } });
      await db.document.deleteMany({ where: { ownerId: b.id } });
    }
  });

  it("a set a person reopened directly takes agent writes while its issue stays parked", async () => {
    const itemId = await issue(10);
    const setId = await nativeSet();
    const id = await doc(setId);
    await linkWork(db, { setId }, itemId, "person");
    await setWorkState(db, cipher, {
      target: { workItemId: itemId },
      state: "parked",
      reason: "hold",
      viewer: person(),
    });
    const call = (name: string, args: unknown) =>
      handleDocumentTool(name, JSON.stringify(args), { db, cipher, agentId: writer, runId }).then((r) => JSON.parse(r));
    expect(await call("doc_publish_version", { documentId: id, markdown: "# a\n", baseNumber: 1 })).toMatchObject({
      error: "work_parked",
    });
    await setWorkState(db, cipher, { target: { setId }, state: null, viewer: person() });
    expect(await workStateOf(db, { workItemId: itemId })).toBe("parked");
    expect(await call("doc_publish_version", { documentId: id, markdown: "# a\n", baseNumber: 1 })).toMatchObject({
      number: 2,
    });
  });

  it("Mark done (#721 recovery 4): only when nothing waits; Finished, not Stopped; reason optional and redacted; its documents say no one is asked; reopen", async () => {
    const setId = await nativeSet();
    const id = await doc(setId, "Notes");
    const rowOf = async (tab: "active" | "approved") => {
      const result = await listWork(db, owner.id, { tab, cipher });
      return "rows" in result ? result.rows.find((r) => r.id === setId) : undefined;
    };
    // A draft still waits on its writer: not done yet (no Mark done), and nothing changes.
    expect((await rowOf("active"))?.canComplete).toBe(false);
    await expect(setWorkState(db, cipher, { target: { setId }, state: "completed", viewer: person() })).rejects.toThrow(
      "work_not_done",
    );
    expect((await state(setId)).workState).toBeNull();
    // Finished: nothing waits. Marked done without a reason.
    await finishDocument(db, cipher, { documentId: id, viewer: person() });
    expect((await rowOf("approved"))?.canComplete).toBe(true);
    const runs = await setWorkState(db, cipher, { target: { setId }, state: "completed", viewer: person() });
    expect(runs).toEqual({ runsStopped: 0, runsNotStopped: 0 });
    expect(await state(setId)).toMatchObject({ workState: "completed", workStateReason: null });
    const view = await getReviewView(db, id, person(), cipher);
    expect(view.events[0]).toMatchObject({ kind: "completed" });
    // Who wrapped it up (#721 R7-1), then that no one is asked.
    expect(view.stateLine).toMatchObject({
      label: "Done",
      sentence: expect.stringMatching(/^Wrapped up by .+\. No one is asked any more\.$/u),
    });
    expect((await listedStateLabels(db, [{ id, setId, state: "finished" }])).get(id)).toBe("Done");
    // Out of Active and Waiting for me.
    expect((await rowsOf(owner.id, "active")).some((r) => r.id === setId)).toBe(false);
    // Reopen, then done again with a reason holding the agent's secret value: stored redacted.
    await setWorkState(db, cipher, { target: { setId }, state: null, viewer: person() });
    expect((await state(setId)).workState).toBeNull();
    await setWorkState(db, cipher, {
      target: { setId },
      state: "completed",
      reason: `shipped ${SECRET}`,
      viewer: person(),
    });
    expect((await state(setId)).workStateReason).not.toContain(SECRET);
    // MCP complete_work, refused the same way with something open; reopen_work reopens it.
    await setWorkState(db, cipher, { target: { setId }, state: null, viewer: person() });
    expect(await handleWorkTool("complete_work", { setId })).toContain('\\"workState\\":\\"completed\\"');
    expect(await handleWorkTool("reopen_work", { setId })).not.toContain(SECRET);
    const open = await nativeSet();
    await doc(open, "Draft");
    await expect(handleWorkTool("complete_work", { setId: open })).rejects.toThrow("work_not_done");
  });

  it("Mark project done on an issue wraps up its lone documents too, one still in review included (C-4, #721 R6-1)", async () => {
    const itemId = await issue(40);
    const setId = await nativeSet();
    await finishDocument(db, cipher, { documentId: await doc(setId, "Done part"), viewer: person() });
    await linkWork(db, { setId }, itemId, "person");
    const lone = await createDocument(db, cipher, { ownerId: owner.id, title: "Lone in review", markdown: "# l\n" });
    await submitForReview(db, cipher, { documentId: lone.id, viewer: person(), reviewers: [owner.id] });
    await linkWork(db, { documentId: lone.id }, itemId, "person");
    expect(await completionBlockers(db, [setId], { workItemId: itemId })).toBe(1);
    // The project's wrap-up is offered and ends it whatever is still open (#721 R6-1).
    const key = `WS${s.toUpperCase()}-40`;
    expect((await getProject(db, owner.id, { issue: { provider: "jira", key } }, cipher))?.park?.canComplete).toBe(
      true,
    );
    await setWorkState(db, cipher, { target: { workItemId: itemId }, state: "completed", viewer: person() });
    expect(await workStateOf(db, { workItemId: itemId })).toBe("completed");
    // No one is asked for the lone document any more.
    expect((await rowsOf(owner.id, "waiting")).some((r) => r.documents.some((d) => d.id === lone.id))).toBe(false);
  });

  it("a set linked to the issue between the check and the write is wrapped up with it (C-8, #721 R6-1)", async () => {
    const itemId = await issue(41);
    const setId = await nativeSet();
    await finishDocument(db, cipher, { documentId: await doc(setId, "Done part"), viewer: person() });
    await linkWork(db, { setId }, itemId, "person");
    const late = await nativeSet();
    await doc(late, "Still a draft");
    // The issue's own write is where a set linked meanwhile shows up: link one with an open draft just before it.
    let linked = false;
    const racing = new Proxy(db, {
      get(target, key) {
        if (key === "workItem")
          return new Proxy(target.workItem, {
            get(t, k) {
              if (k === "update")
                return async (...args: unknown[]) => {
                  if (!linked) {
                    linked = true;
                    await linkWork(target, { setId: late }, itemId, "person");
                  }
                  return (t.update as (...a: unknown[]) => unknown)(...args);
                };
              const v = Reflect.get(t, k) as unknown;
              return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
            },
          });
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    await setWorkState(racing, cipher, { target: { workItemId: itemId }, state: "completed", viewer: person() });
    expect(linked).toBe(true);
    expect((await state(setId)).workState).toBe("completed");
    // The whole project's wrap-up reaches a set linked meanwhile, open or not: its open draft makes it stopped, not done
    // (critic round 10).
    expect((await state(late)).workState).toBe("stopped");
  });

  it("documents of a stopped stage say Stopped and that no one is asked any more (#721 recovery 4)", async () => {
    const setId = await nativeSet();
    const id = await doc(setId, "Critique");
    await submitForReview(db, cipher, { documentId: id, viewer: person(), reviewers: [owner.id] });
    await setWorkState(db, cipher, { target: { setId }, state: "stopped", reason: "wrong brief", viewer: person() });
    const view = await getReviewView(db, id, person(), cipher);
    // Its review was open: its reviewers read that their review is no longer needed (#721 R6-4).
    expect(view.stateLine).toMatchObject({
      label: "Stopped",
      // Stopped, not done (#721 R8-3): who stopped it and why, on every page of the project (#721 R15 1.8).
      sentence: expect.stringMatching(
        /^Stopped by .+: wrong brief\. No one is asked any more: open reviews are no longer needed\.$/u,
      ),
    });
    expect((await listedStateLabels(db, [{ id, setId, state: "in_review" }])).get(id)).toBe("Stopped");
  });
});
