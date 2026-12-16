/**
 * Telling who has it end to end against real PostgreSQL (docs/states.md "Telling who has it"): a project's stage
 * waits on its reviewers, each gets one waiting_for_me direct message per version, a reviewer who gave their verdict
 * is not told again, the off switch and a document subscription behave as the table says, and only the person the
 * work waits on is ever matched (another person's subscription, a team's, an admin's channel link: never).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { setDefault } from "../event-subscriptions/defaults.js";
import { factsOfEvent, matchSubscriptions, personStillSubscribed } from "../event-subscriptions/match.js";
import { WAITING_FOR_ME } from "../event-subscriptions/kinds.js";
import { World, type Stage } from "../states/world.test-support.js";
import { createWorkflowEventRecorder } from "../workflow-event-recorder.js";
import { setWorkflowEventSink } from "../workflow-events.js";
import { notifyWaiting, peopleOf, sweepParkedDue } from "./waiting.js";

describe.skipIf(!process.env.DATABASE_URL)("waiting_for_me (database)", () => {
  const db = createPrismaClient();
  const world = new World(db);
  let stage: Stage;
  let projectId: string;
  const channel = `CWAIT${world.suffix.toUpperCase()}`;

  const people = () => [world.owner.id, world.lee.id, world.priya.id];
  const waitingEvents = async () =>
    (await db.workflowEvent.findMany({ where: { kind: WAITING_FOR_ME }, orderBy: { createdAt: "asc" } })).filter((e) =>
      people().includes((e.payload as { principalId: string }).principalId),
    );
  const dmsTo = (principalId: string) =>
    db.personalNotification.findMany({ where: { principalId, kind: "event" }, orderBy: { createdAt: "asc" } });

  beforeAll(async () => {
    await world.setUp({ routing: true });
    setWorkflowEventSink(createWorkflowEventRecorder(db, { chat: ["slack"], personal: ["slack"] }));
    for (const p of [world.owner, world.lee, world.priya]) {
      await db.hostIdentity.create({
        data: { principalId: p.id, provider: "slack", hostUserId: `U${p.id.slice(0, 10)}`, login: p.name },
      });
    }
    await db.notificationChannel.create({
      data: {
        provider: "slack",
        channelId: channel,
        events: [],
        agentId: world.router,
        authorizedById: world.owner.id,
      },
    });
    stage = await world.startFirstStage("Directions");
    await world.submit(stage, [world.lee, world.priya]);
    projectId = world.projectId as string;
    expect(projectId).toBeTruthy();
  });

  afterAll(async () => {
    setWorkflowEventSink(null);
    await db.notificationChannel.deleteMany({ where: { channelId: channel } });
    await world.tearDown();
    await db.$disconnect();
  });

  it("tells each reviewer who owes a verdict once, with the stage, document, label and Open to review", async () => {
    expect(await notifyWaiting(db, projectId)).toBe(2);
    const first = await waitingEvents();
    expect(first.map((e) => (e.payload as { principalId: string }).principalId).sort()).toEqual(
      [world.lee.id, world.priya.id].sort(),
    );
    const payload = first[0].payload as Record<string, unknown>;
    expect(payload).toMatchObject({
      kind: "waiting_for_me",
      documentId: stage.documentId,
      projectId,
      stageLabel: "Directions",
      action: "Open to review",
      path: `/d/${stage.documentId}?tab=review`,
    });
    expect(payload.label).toMatch(/^In review · 0 of 2 approved · waiting for (Lee and Priya|Priya and Lee)$/);
    expect(await dmsTo(world.lee.id)).toHaveLength(1);
    expect(await dmsTo(world.priya.id)).toHaveLength(1);
    // Nothing for the owner: the reviewers have it. Nothing posted to the router's linked channel: it is about a person.
    expect(await dmsTo(world.owner.id)).toHaveLength(0);
    expect(await db.notificationDelivery.count({ where: { channelId: channel } })).toBe(0);

    // The same wait again tells nobody.
    await notifyWaiting(db, projectId);
    expect(await waitingEvents()).toHaveLength(2);
    expect(await dmsTo(world.lee.id)).toHaveLength(1);
  });

  it("a reviewer who gave their verdict leaves Has it and is not told again", async () => {
    await world.approve(stage, world.lee);
    await notifyWaiting(db, projectId);
    expect(await dmsTo(world.lee.id)).toHaveLength(1);
    expect(await dmsTo(world.priya.id)).toHaveLength(1);
  });

  it("only the person it waits on is matched, and their default can be turned off", async () => {
    const [event] = (await waitingEvents()).filter(
      (e) => (e.payload as { principalId: string }).principalId === world.priya.id,
    );
    const facts = factsOfEvent(event);
    expect(await personStillSubscribed(db, facts, world.priya.id)).toBe(true);
    expect(await personStillSubscribed(db, facts, world.lee.id)).toBe(false);

    // Lee subscribes to waiting_for_me on this document, to a DM: still never Priya's.
    await db.eventSubscription.create({
      data: {
        ownerId: world.lee.id,
        createdById: world.lee.id,
        events: [WAITING_FOR_ME],
        targetType: "dm",
        documentId: stage.documentId,
      },
    });
    expect((await matchSubscriptions(db, facts)).people).toEqual(new Set([world.priya.id]));

    await setDefault(db, WAITING_FOR_ME, world.priya.id, false);
    expect(await personStillSubscribed(db, facts, world.priya.id)).toBe(false);
    expect((await matchSubscriptions(db, facts)).people.size).toBe(0);

    // A subscription to this document still counts while the default is off.
    await db.eventSubscription.create({
      data: {
        ownerId: world.priya.id,
        createdById: world.priya.id,
        events: [WAITING_FOR_ME],
        targetType: "dm",
        documentId: stage.documentId,
      },
    });
    expect(await personStillSubscribed(db, facts, world.priya.id)).toBe(true);
    await setDefault(db, WAITING_FOR_ME, world.priya.id, true);
  });

  it("a parked project's date passing tells the owner, once for that date", async () => {
    await world.park(new Date(Date.now() + 86_400_000));
    await notifyWaiting(db, projectId);
    expect(await dmsTo(world.owner.id)).toHaveLength(0);
    await world.parkDatePasses(2);
    const day = 24 * 60 * 60_000;
    // A sweep whose window starts after the date leaves it alone: a project stays parked, and is not read again.
    expect(await sweepParkedDue(db, { since: new Date(Date.now() - day) })).toBe(0);
    expect(await dmsTo(world.owner.id)).toHaveLength(0);
    // The sweep whose window holds the date finds it (nothing writes when a date passes); checking again tells nobody twice.
    expect(await sweepParkedDue(db, { since: new Date(Date.now() - 3 * day) })).toBeGreaterThanOrEqual(1);
    await notifyWaiting(db, projectId);
    const owner = await dmsTo(world.owner.id);
    expect(owner).toHaveLength(1);
    const [event] = (await waitingEvents()).filter(
      (e) => (e.payload as { principalId: string }).principalId === world.owner.id,
    );
    expect(event.payload).toMatchObject({ action: "Open", path: `/d/${stage.documentId}` });
    expect((event.payload as { label: string }).label).toMatch(/Parked by Dana · was due /);
  });

  it("a shared team that has it stands for each of its members; a person stands for themself; an agent for nobody", async () => {
    const teamPrincipal = await db.principal.create({ data: { subject: `team:wait-${world.suffix}` } });
    try {
      await db.team.create({
        data: {
          name: `wait-${world.suffix}`,
          principalId: teamPrincipal.id,
          members: { create: [{ principalId: world.lee.id }, { principalId: world.priya.id }] },
        },
      });
      const people = await peopleOf(db, [teamPrincipal.id, world.owner.id, "kickoff-writer"]);
      expect(people.get(teamPrincipal.id)?.sort()).toEqual([world.lee.id, world.priya.id].sort());
      expect(people.get(world.owner.id)).toEqual([world.owner.id]);
      expect(people.has("kickoff-writer")).toBe(false);
    } finally {
      await db.principal.delete({ where: { id: teamPrincipal.id } });
    }
  });
});
