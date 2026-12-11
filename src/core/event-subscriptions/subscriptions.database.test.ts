/**
 * Event subscriptions end to end against real PostgreSQL: the recorder queues one message per event, person and
 * destination; a router watch covers the runs it starts; access, team membership and mutes are checked when queuing
 * and again when sending; channel posts reach only linked channels; and nothing but template inputs reaches a message
 * (a fake secret value in the run's output never appears; Run.error is masked when written).
 *
 * Dispatches are scoped to this suite's people and channel prefix, so other suites' rows are never touched.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { FakeChatProvider } from "../../providers/chat/fake.js";
import { SlackPersonalNotifier } from "../../providers/personal-notify/slack.js";
import { createPrismaClient } from "../db.js";
import {
  DISPATCH_LEASE_SCOPE,
  dispatchOnce,
  pruneWorkflowEvents,
  type DispatcherDeps,
} from "../notification-dispatcher.js";
import type { PersonalNotifierRegistry } from "../personal-notify/types.js";
import { createWorkflowEventRecorder } from "../workflow-event-recorder.js";
import { emitRunCompletedEvent } from "../workflow-run-events.js";
import { setWorkflowEventSink, type WorkflowEventInput } from "../workflow-events.js";

const SECRET = "fake-run-secret-758-value";

describe.skipIf(!process.env.DATABASE_URL)("event subscriptions (database)", () => {
  const db = createPrismaClient();
  const s = randomUUID();
  const tag = s.replace(/-/g, "").slice(0, 10).toUpperCase();
  const channel = `CSUB${tag}`;
  const unlinkedChannel = `CSUBX${tag}`;
  const recorder = createWorkflowEventRecorder(db, { chat: ["slack"], personal: ["slack"] });
  let owner: Principal;
  let watcher: Principal;
  let outsider: Principal;
  let m1: Principal;
  let m2: Principal;
  let teamPrincipal: string;
  let teamId: string;
  const router = `sub-router-${s}`;
  const child = `sub-child-${s}`;
  let rootRun: string;
  let childRun: string;
  let chat: FakeChatProvider;
  let personal: PersonalNotifierRegistry;
  let n = 0;
  const people = () => [owner.id, watcher.id, outsider.id, m1.id, m2.id];

  const deps = (): DispatcherDeps => ({
    db,
    chat: { slack: chat },
    personal,
    origin: "https://wardby.example",
    holder: `sub-holder-${s}`,
    sleep: async () => {},
    channelIdPrefix: `CSUB`,
    personalPrincipalIds: people(),
  });
  async function pass(): Promise<number> {
    await db.schedulerLease.deleteMany({ where: { scope: DISPATCH_LEASE_SCOPE } });
    return dispatchOnce(deps());
  }
  const dms = () =>
    db.personalNotification.findMany({ where: { principalId: { in: people() } }, orderBy: { createdAt: "asc" } });
  const grant = (resourceId: string, principalId: string, level: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level,
      },
    });
  const sub = (ownerId: string, data: Record<string, unknown>) =>
    db.eventSubscription.create({
      data: { ownerId, createdById: ownerId, targetType: "dm", events: ["review_posted"], ...data },
    });
  const review = (verdict: "APPROVE" | "CHANGES_REQUESTED", runId = childRun): WorkflowEventInput => ({
    dedupeKey: `review_posted:${s}:${++n}`,
    runId,
    agentId: child,
    pullRequest: { codeProvider: "github", repository: `org/repo-${tag}`, number: 7 },
    payload: {
      kind: "review_posted",
      agentName: "Reviewer <b>",
      verdict,
      prLabel: `org/repo-${tag}#7`,
      prUrl: `https://github.com/org/repo-${tag}/pull/7`,
      ciPending: false,
    },
  });

  beforeAll(async () => {
    const mk = async (t: string, name: string) => {
      const p = await db.principal.create({ data: { subject: `sub-${t}-${s}` } });
      await db.principalProfile.create({ data: { principalId: p.id, displayName: name, source: "oidc" } });
      await db.hostIdentity.create({
        data: { principalId: p.id, provider: "slack", hostUserId: `U${p.id.slice(-8).toUpperCase()}`, login: t },
      });
      return p;
    };
    owner = await mk("owner", "Olive Owner");
    watcher = await mk("watcher", "Walt Watcher");
    outsider = await mk("outsider", "Otto Outsider");
    m1 = await mk("m1", "Mia Member");
    m2 = await mk("m2", "Max Member");
    const tp = await db.principal.create({ data: { subject: `team:sub-${s}` } });
    teamPrincipal = tp.id;
    teamId = (
      await db.team.create({
        data: {
          name: `sub-team-${s}`,
          principalId: tp.id,
          members: { create: [{ principalId: m1.id }, { principalId: m2.id }] },
        },
      })
    ).id;
    for (const id of [router, child]) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id, router: id === router },
      });
      await grant(id, watcher.id, "execute");
      await grant(id, teamPrincipal, "execute");
    }
    // The outsider can see the router, but not run it or its child.
    await grant(router, outsider.id, "read");
    rootRun = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
    childRun = (
      await db.run.create({
        data: { agentId: child, status: "failed", parentRunId: rootRun, finalText: `output ${SECRET}`, error: "boom" },
      })
    ).id;
    await db.notificationChannel.create({
      data: {
        provider: "slack",
        channelId: channel,
        agentId: null,
        projectKey: `SUB${tag}`.slice(0, 10),
        issueProvider: "jira",
        authorizedById: owner.id,
      },
    });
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
  });

  afterAll(async () => {
    setWorkflowEventSink(null);
    await db.schedulerLease.deleteMany({ where: { scope: DISPATCH_LEASE_SCOPE, holder: `sub-holder-${s}` } });
    await db.workflowEvent.deleteMany({ where: { runId: { in: [rootRun, childRun] } } });
    await db.notificationChannel.deleteMany({ where: { channelId: channel } });
    await db.run.deleteMany({ where: { id: { in: [childRun, rootRun] } } });
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: [router, child] } } });
    await db.agent.deleteMany({ where: { id: { in: [child, router] } } });
    await db.team.deleteMany({ where: { id: teamId } });
    await db.principal.deleteMany({ where: { id: { in: [...people(), teamPrincipal] } } });
    await db.$disconnect();
  });

  it("a router watch hears about the runs it starts, once per person however many subscriptions match", async () => {
    await sub(watcher.id, { agentId: router, verdicts: ["CHANGES_REQUESTED"] });
    await sub(watcher.id, { watching: true });
    await sub(watcher.id, { repository: `org/repo-${tag}` });
    await recorder(review("CHANGES_REQUESTED"));
    const queued = await dms();
    expect(queued.map((r) => r.principalId)).toEqual([watcher.id]);
    expect(queued[0]).toMatchObject({ kind: "event", provider: "slack", state: "pending" });
    expect(queued[0].payload).toEqual({ kind: "event" });
  });

  it("filters by verdict", async () => {
    await sub(watcher.id, { agentId: router, verdicts: ["CHANGES_REQUESTED"] });
    await recorder(review("APPROVE"));
    expect(await dms()).toHaveLength(0);
  });

  it("never tells someone who cannot open the run", async () => {
    await sub(outsider.id, { agentId: router });
    await recorder(review("CHANGES_REQUESTED"));
    expect(await dms()).toHaveLength(0);
  });

  it("a team watch reaches every member who has not muted it, read live", async () => {
    const teamSub = await sub(teamPrincipal, { agentId: router });
    await db.eventSubscriptionMute.create({ data: { subscriptionId: teamSub.id, principalId: m2.id } });
    await recorder(review("CHANGES_REQUESTED"));
    expect((await dms()).map((r) => r.principalId)).toEqual([m1.id]);

    // m1 leaves the team before the message goes out: nothing is sent.
    await db.teamMember.delete({ where: { teamId_principalId: { teamId, principalId: m1.id } } });
    try {
      const before = chat.posts.length;
      await pass();
      expect(chat.posts.length).toBe(before);
      expect((await dms())[0]).toMatchObject({ state: "failed", lastError: "not_subscribed" });
    } finally {
      await db.teamMember.create({ data: { teamId, principalId: m1.id } });
    }
  });

  it("'mine' matches agents the person owns", async () => {
    await sub(owner.id, { mine: true });
    await recorder(review("APPROVE"));
    expect((await dms()).map((r) => r.principalId)).toEqual([owner.id]);
  });

  it("posts to a linked channel only, once, marked as a subscription post", async () => {
    await sub(watcher.id, {
      agentId: router,
      targetType: "channel",
      target: { provider: "slack", channelId: channel },
    });
    await sub(owner.id, { mine: true, targetType: "channel", target: { provider: "slack", channelId: channel } });
    await sub(watcher.id, {
      agentId: router,
      targetType: "channel",
      target: { provider: "slack", channelId: unlinkedChannel },
    });
    const input = review("CHANGES_REQUESTED");
    await recorder(input);
    const rows = await db.notificationDelivery.findMany({ where: { event: { dedupeKey: input.dedupeKey } } });
    expect(rows.map((r) => [r.channelId, r.viaSubscription])).toEqual([[channel, true]]);
  });

  it("delivers the event with the channel wording and no run output or secret values", async () => {
    await sub(watcher.id, { agentId: router });
    await recorder(review("CHANGES_REQUESTED"));
    const before = chat.posts.length;
    expect(await pass()).toBe(1);
    const post = chat.posts[before];
    expect(post.channelId).toBe(`DU${watcher.id.slice(-8).toUpperCase()}`);
    expect(post.msg.text).toContain(`org/repo-${tag}#7`);
    expect(post.msg.text).toContain("*Reviewer &lt;b&gt;* requested changes on");
    const sent = JSON.stringify(post);
    expect(sent).not.toContain(SECRET);
    expect((await dms())[0]).toMatchObject({ state: "delivered", attempts: 1 });
  });

  it("re-checks access and the subscription before sending", async () => {
    const one = await sub(watcher.id, { agentId: router });
    await recorder(review("CHANGES_REQUESTED"));
    await db.eventSubscription.delete({ where: { id: one.id } });
    const before = chat.posts.length;
    await pass();
    expect(chat.posts.length).toBe(before);
    expect((await dms())[0]).toMatchObject({ state: "failed", lastError: "not_subscribed" });

    await db.personalNotification.deleteMany({ where: { principalId: { in: people() } } });
    await sub(watcher.id, { agentId: router });
    await recorder(review("CHANGES_REQUESTED"));
    await db.resourceGrant.deleteMany({ where: { resourceId: child, granteePrincipalId: watcher.id } });
    try {
      await pass();
      expect(chat.posts.length).toBe(before);
      expect((await dms())[0]).toMatchObject({ state: "failed", lastError: "not_subscribed" });
    } finally {
      await grant(child, watcher.id, "execute");
    }
  });

  it("records run_completed for a child run when a subscription wants it, with no hook", async () => {
    setWorkflowEventSink(recorder);
    try {
      await sub(watcher.id, { agentId: router, events: ["run_completed"], statuses: ["failed"] });
      await db.workflowEvent.deleteMany({ where: { dedupeKey: `run_completed:${childRun}` } });
      await emitRunCompletedEvent(db, childRun);
      const queued = await dms();
      expect(queued.map((r) => r.principalId)).toEqual([watcher.id]);
      await pass();
      const sent = JSON.stringify(chat.posts.at(-1));
      expect(sent).toContain("ended: failed");
      expect(sent).not.toContain(SECRET);
    } finally {
      setWorkflowEventSink(null);
      await db.workflowEvent.deleteMany({ where: { dedupeKey: `run_completed:${childRun}` } });
    }
  });

  it("tells a repository's vulnerability event only to readers who can run an agent linked to it", async () => {
    const repository = `org/vuln-${tag}`;
    await db.agentRepository.create({
      data: { agentId: child, provider: "github", repository, access: "read", name: "vuln" },
    });
    try {
      const events = ["vulnerability_found"];
      await sub(watcher.id, { repository, events });
      await sub(outsider.id, { repository, events });
      await recorder({
        dedupeKey: `vulnerability_found:${s}`,
        repository: { codeProvider: "github", repository },
        payload: {
          kind: "vulnerability_found",
          source: "Dependabot",
          repositoryLabel: repository,
          repositoryUrl: `https://github.com/${repository}`,
          advisories: [
            {
              id: "GHSA-jf85-cpcp-j695",
              cveId: null,
              severity: "high",
              ecosystem: "npm",
              packageName: "lodash",
              vulnerableVersions: "< 4.17.12",
              patchedVersion: null,
            },
          ],
        },
      });
      // The outsider can read the router but not run the linked agent.
      expect((await dms()).map((r) => r.principalId)).toEqual([watcher.id]);
      const before = chat.posts.length;
      await pass();
      const text = chat.posts[before]?.msg.text ?? "";
      expect(text.split("\n")[0]).toBe(`<https://github.com/${repository}|${repository}>`);
      expect(text).toContain("Dependabot found a known vulnerability");
      expect(text).toContain("GHSA-jf85-cpcp-j695");
    } finally {
      await db.agentRepository.deleteMany({ where: { repository } });
    }
  });

  it("keeps an event while a message about it is pending", async () => {
    await sub(watcher.id, { agentId: router });
    const input = review("CHANGES_REQUESTED");
    await recorder(input);
    const event = await db.workflowEvent.findUniqueOrThrow({ where: { dedupeKey: input.dedupeKey } });
    const pruned = await pruneWorkflowEvents(db, new Date(Date.now() + 40 * 86_400_000), 30, { id: event.id });
    expect(pruned).toBe(0);
  });
});
