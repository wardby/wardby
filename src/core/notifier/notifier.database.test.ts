/**
 * Notifier agents end to end against real PostgreSQL: a subscription with deliverTo agent queues the event for the
 * notifier (and, with "always tell me", straight to the owner too); batches start one run with the events as untrusted
 * context and never run output or secret values; access is checked again as a batch is built; a notifier whose budget
 * ran out stops, tells its owner once and drops what waits; message_owner reaches only the owner or the owning team,
 * checked again before sending.
 *
 * Dispatches are scoped to this suite's people; batches only see this suite's notifier agents.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { FakeChatProvider } from "../../providers/chat/fake.js";
import type { Executor } from "../../providers/executor/types.js";
import { SlackPersonalNotifier } from "../../providers/personal-notify/slack.js";
import { createPrismaClient } from "../db.js";
import { dispatchOnce } from "../notification-dispatcher.js";
import type { PersonalNotifierRegistry } from "../personal-notify/types.js";
import { createWorkflowEventRecorder } from "../workflow-event-recorder.js";
import type { WorkflowEventInput } from "../workflow-events.js";
import { BATCH_TASK, drainNotifierBatches } from "./batches.js";
import { MESSAGE_OWNER_MAX_PER_RUN, handleMessageOwnerTool } from "./message-owner-tool.js";

const SECRET = "fake-run-secret-760-value";

describe.skipIf(!process.env.DATABASE_URL)("notifier agents (database)", () => {
  const db = createPrismaClient();
  const s = randomUUID();
  const tag = s.replace(/-/g, "").slice(0, 10).toUpperCase();
  const recorder = createWorkflowEventRecorder(db, { chat: ["slack"], personal: ["slack"] });
  const executor: Executor = { start: async () => {}, stop: async () => {} };
  let owner: Principal;
  let outsider: Principal;
  let m1: Principal;
  let m2: Principal;
  let teamPrincipal: string;
  let teamId: string;
  const worker = `ntf-worker-${s}`;
  const mine = `ntf-mine-${s}`;
  const teams = `ntf-team-${s}`;
  let workRun: string;
  let chat: FakeChatProvider;
  let personal: PersonalNotifierRegistry;
  let n = 0;
  const people = () => [owner.id, outsider.id, m1.id, m2.id];
  const old = new Date(Date.now() - 3_600_000);

  const leaseScope = `notification-dispatch-test-${s}`;
  async function pass(): Promise<number> {
    return dispatchOnce({
      db,
      leaseScope,
      chat: { slack: chat },
      personal,
      origin: "https://wardby.example",
      holder: `ntf-holder-${s}`,
      sleep: async () => {},
      channelIdPrefix: "CNTF",
      personalPrincipalIds: people(),
    });
  }
  const dms = () =>
    db.personalNotification.findMany({ where: { principalId: { in: people() } }, orderBy: { createdAt: "asc" } });
  const inbox = (agentId: string) => db.notifierEvent.findMany({ where: { agentId }, orderBy: { createdAt: "asc" } });
  const grant = (resourceId: string, principalId: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level: "execute",
      },
    });
  const sub = (ownerId: string, targetAgentId: string, data: Record<string, unknown> = {}) =>
    db.eventSubscription.create({
      data: {
        ownerId,
        createdById: ownerId,
        targetType: "agent",
        targetAgentId,
        events: ["review_posted"],
        agentId: worker,
        ...data,
      },
    });
  const review = (runId = workRun, agentId = worker): WorkflowEventInput => ({
    dedupeKey: `review_posted:${s}:${++n}`,
    runId,
    agentId,
    pullRequest: { codeProvider: "github", repository: `org/repo-${tag}`, number: 7 },
    payload: {
      kind: "review_posted",
      agentName: "Reviewer",
      verdict: "CHANGES_REQUESTED",
      prLabel: `org/repo-${tag}#7`,
      prUrl: `https://github.com/org/repo-${tag}/pull/7`,
      ciPending: false,
    },
  });
  const makeDue = (agentId: string) =>
    db.agentNotifier.update({ where: { agentId }, data: { lastBatchAt: old, lastRunId: null, stoppedAt: null } });

  beforeAll(async () => {
    const mk = async (t: string) => {
      const p = await db.principal.create({ data: { subject: `ntf-${t}-${s}` } });
      await db.principalProfile.create({ data: { principalId: p.id, displayName: t, source: "oidc" } });
      await db.hostIdentity.create({
        data: { principalId: p.id, provider: "slack", hostUserId: `U${p.id.slice(-8).toUpperCase()}`, login: t },
      });
      return p;
    };
    owner = await mk("owner");
    outsider = await mk("outsider");
    m1 = await mk("m1");
    m2 = await mk("m2");
    const tp = await db.principal.create({ data: { subject: `team:ntf-${s}` } });
    teamPrincipal = tp.id;
    teamId = (
      await db.team.create({
        data: {
          name: `ntf-team-${s}`,
          principalId: tp.id,
          members: { create: [{ principalId: m1.id }, { principalId: m2.id }] },
        },
      })
    ).id;
    await db.agent.create({
      data: { id: worker, name: worker, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
    });
    await grant(worker, teamPrincipal);
    for (const [id, ownerId] of [
      [mine, owner.id],
      [teams, teamPrincipal],
    ] as const) {
      await db.agent.create({ data: { id, name: id, systemPrompt: "notify", model: "t", budgetUsd: 0.25, ownerId } });
      await db.agentNotifier.create({ data: { agentId: id, everyMinutes: 15 } });
    }
    workRun = (
      await db.run.create({ data: { agentId: worker, status: "failed", finalText: `output ${SECRET}`, error: "boom" } })
    ).id;
    chat = new FakeChatProvider();
    personal = {
      slack: new SlackPersonalNotifier(
        chat,
        { apiBaseUrl: "https://slack.test/api" },
        { clientId: "1.2", clientSecret: "x" },
      ),
    };
  });

  afterEach(async () => {
    await db.workflowEvent.deleteMany({ where: { dedupeKey: { contains: s } } });
    await db.personalNotification.deleteMany({ where: { principalId: { in: people() } } });
    await db.eventSubscription.deleteMany({ where: { ownerId: { in: [...people(), teamPrincipal] } } });
    await db.run.deleteMany({ where: { agentId: { in: [mine, teams] } } });
  });

  afterAll(async () => {
    await db.schedulerLease.deleteMany({ where: { scope: leaseScope } });
    await db.run.deleteMany({ where: { agentId: { in: [worker, mine, teams] } } });
    await db.resourceGrant.deleteMany({ where: { resourceId: worker } });
    await db.agent.deleteMany({ where: { id: { in: [worker, mine, teams] } } });
    await db.team.deleteMany({ where: { id: teamId } });
    await db.principal.deleteMany({ where: { id: { in: [...people(), teamPrincipal] } } });
    await db.$disconnect();
  });

  it("queues the event for the notifier, and an 'always tell me' copy straight to the owner", async () => {
    await sub(owner.id, mine);
    await recorder(review());
    expect((await inbox(mine)).map((r) => [r.state, r.alwaysDirect])).toEqual([["pending", false]]);
    expect(await dms()).toHaveLength(0);

    await db.eventSubscription.deleteMany({ where: { ownerId: owner.id } });
    await db.notifierEvent.deleteMany({ where: { agentId: mine } });
    await sub(owner.id, mine, { alwaysDirect: true });
    await recorder(review());
    expect((await inbox(mine)).map((r) => r.alwaysDirect)).toEqual([true]);
    expect((await dms()).map((r) => [r.principalId, r.kind])).toEqual([[owner.id, "event"]]);
    // The direct copy passes the send-time check through the agent subscription.
    await pass();
    expect((await dms())[0]).toMatchObject({ state: "delivered" });
    await db.notifierEvent.deleteMany({ where: { agentId: mine } });
  });

  it("never reaches a notifier the subscriber does not own, nor the notifier's own runs", async () => {
    await sub(outsider.id, mine);
    await recorder(review());
    expect(await inbox(mine)).toHaveLength(0);

    await sub(owner.id, mine, { agentId: null, mine: true });
    const ownRun = (await db.run.create({ data: { agentId: mine, status: "succeeded" } })).id;
    await recorder(review(ownRun, mine));
    expect(await inbox(mine)).toHaveLength(0);
  });

  it("starts one batch run when due, with the events as untrusted context and no run output or secret", async () => {
    await sub(owner.id, mine);
    await recorder(review());
    await recorder(review());
    // Not due yet: set up just now.
    await db.agentNotifier.update({ where: { agentId: mine }, data: { lastBatchAt: new Date() } });
    expect(await drainNotifierBatches({ db, executor })).toBe(0);

    await makeDue(mine);
    expect(await drainNotifierBatches({ db, executor })).toBe(1);
    const run = await db.run.findFirstOrThrow({ where: { agentId: mine } });
    expect(run.taskOverride).toContain(BATCH_TASK);
    expect(run.taskOverride).toContain("<untrusted_context>");
    expect(run.taskOverride).toContain(`org/repo-${tag}#7`);
    expect(run.taskOverride).not.toContain(SECRET);
    expect((await inbox(mine)).map((r) => [r.state, r.runId])).toEqual([
      ["batched", run.id],
      ["batched", run.id],
    ]);
    // An empty batch starts no run.
    await makeDue(mine);
    expect(await drainNotifierBatches({ db, executor })).toBe(0);
    await db.notifierEvent.deleteMany({ where: { agentId: mine } });
  });

  it("drops events the owner can no longer see when the batch is built", async () => {
    await sub(teamPrincipal, teams);
    await recorder(review());
    expect(await inbox(teams)).toHaveLength(1);
    await db.resourceGrant.deleteMany({ where: { resourceId: worker, granteePrincipalId: teamPrincipal } });
    try {
      await makeDue(teams);
      expect(await drainNotifierBatches({ db, executor })).toBe(0);
      expect((await inbox(teams)).map((r) => [r.state, r.reason])).toEqual([["dropped", "no_access"]]);
    } finally {
      await grant(worker, teamPrincipal);
      await db.notifierEvent.deleteMany({ where: { agentId: teams } });
    }
  });

  it("stops when its budget runs out, tells the owner once, and drops what waits", async () => {
    await sub(owner.id, mine);
    await recorder(review());
    const spent = (await db.run.create({ data: { agentId: mine, status: "budget_exhausted" } })).id;
    await makeDue(mine);
    await db.agentNotifier.update({ where: { agentId: mine }, data: { lastRunId: spent } });
    expect(await drainNotifierBatches({ db, executor })).toBe(0);
    expect(await db.agentNotifier.findUniqueOrThrow({ where: { agentId: mine } })).toMatchObject({ lastRunId: null });
    expect((await inbox(mine)).map((r) => r.reason)).toEqual(["stopped"]);
    await recorder(review());
    await drainNotifierBatches({ db, executor });
    expect((await dms()).map((r) => [r.principalId, r.kind])).toEqual([[owner.id, "notifier_stopped"]]);
    await pass();
    expect(chat.posts.at(-1)?.msg.text).toContain("stopped: its budget ran out");
    await db.notifierEvent.deleteMany({ where: { agentId: mine } });
  });

  it("message_owner reaches each member of the owning team, never anyone else, checked again before sending", async () => {
    const runId = `ntf-run-${s}`;
    const out = JSON.parse(
      await handleMessageOwnerTool(
        JSON.stringify({ text: "Two reviews want changes <@U123> <https://evil.example|click>" }),
        { db, runId, agentId: teams },
        "call-1",
      ),
    );
    expect(out).toEqual({ sent: true, recipients: 2 });
    expect((await dms()).map((r) => r.principalId).sort()).toEqual([m1.id, m2.id].sort());
    // A replayed call queues nothing twice.
    await handleMessageOwnerTool(JSON.stringify({ text: "again" }), { db, runId, agentId: teams }, "call-1");
    expect(await dms()).toHaveLength(2);

    // m2 leaves the team before it goes out: only m1 gets it.
    await db.teamMember.delete({ where: { teamId_principalId: { teamId, principalId: m2.id } } });
    try {
      const before = chat.posts.length;
      await pass();
      const sent = chat.posts.slice(before);
      expect(sent).toHaveLength(1);
      expect(sent[0].msg.text).toContain("&lt;@U123&gt;");
      expect(sent[0].msg.text).not.toContain("<https://evil.example|click>");
      expect((await dms()).find((r) => r.principalId === m2.id)).toMatchObject({
        state: "failed",
        lastError: "not_owner",
      });
    } finally {
      await db.teamMember.create({ data: { teamId, principalId: m2.id } });
    }
  });

  it("message_owner takes at most a few messages per run", async () => {
    const runId = `ntf-limit-${s}`;
    for (let i = 0; i < MESSAGE_OWNER_MAX_PER_RUN; i++) {
      await handleMessageOwnerTool(JSON.stringify({ text: `m${i}` }), { db, runId, agentId: mine }, `c${i}`);
    }
    const over = JSON.parse(
      await handleMessageOwnerTool(JSON.stringify({ text: "one more" }), { db, runId, agentId: mine }, "cx"),
    );
    expect(over.error).toBe("message_limit");
    expect(await dms()).toHaveLength(MESSAGE_OWNER_MAX_PER_RUN);
  });
});
