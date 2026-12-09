/**
 * Team-owned agents for the checks made outside a request (#741): a person's execute counts every team they belong
 * to, read live, so a team-owned router (or native writer, or planner) works for its members, not for anyone else,
 * and not for a member once removed.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal, Team } from "#prisma";
import { createPrismaClient } from "../db.js";
import { addMember, createTeam, removeMember, type TeamActor } from "../teams/teams.js";
import { agentDocumentAccess, personCanExecute } from "../documents/access.js";
import { nativeWriterSendable } from "../documents/agent-link.js";
import { checkDocumentToolsSetting } from "../documents/tools-setting.js";
import { createDocument } from "../documents/service.js";
import { actsForPrincipal } from "../teams/standing.js";
import { resolveRouter } from "./lineage.js";
import { checkRouterSettings } from "./settings.js";

describe.skipIf(!process.env.DATABASE_URL)("team-owned routers and writers (database)", () => {
  const db = createPrismaClient();
  const s = randomUUID().slice(0, 8);
  const principalIds: string[] = [];
  const agentIds: string[] = [];
  const documentIds: string[] = [];
  let team: Team;
  let member: Principal;
  let stranger: Principal;
  let admin: TeamActor;

  const principal = async (label: string) => {
    const p = await db.principal.create({ data: { subject: `tr-${label}-${s}` } });
    principalIds.push(p.id);
    return p;
  };
  const agent = async (ownerId: string | null, data: Record<string, unknown> = {}) => {
    const row = await db.agent.create({
      data: { name: `tr-${randomUUID()}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId, ...data },
    });
    agentIds.push(row.id);
    return row;
  };
  const router = (ownerId: string) => agent(ownerId, { router: true, description: "routes" });
  const writeTools = { access: "write", reviewers: ["x"], finalApproverId: null, maxNewPerRun: 5, plans: [] };
  const cipher = { keyId: () => "test", encrypt: async (v: string) => v, decrypt: async (v: string) => v };
  /** A document, its link (agentId, planSetId) written straight to the row: the checks under test are the read side. */
  const doc = async (ownerId: string, data: { agentId?: string; planSetId?: string } = {}) => {
    const { id } = await createDocument(db, cipher, { ownerId, title: "T", markdown: "# T" });
    documentIds.push(id);
    return db.document.update({ where: { id }, data });
  };

  beforeAll(async () => {
    admin = { principalId: (await principal("admin")).id, roles: new Set(["admin"]) };
    team = await createTeam(db, admin, { name: `tr-team-${s}` });
    principalIds.push(team.principalId);
    member = await principal("member");
    stranger = await principal("stranger");
    await addMember(db, admin, team.id, member.id);
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { id: { in: documentIds } } });
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: agentIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.teamMember.deleteMany({ where: { teamId: team.id } });
    await db.team.deleteMany({ where: { id: team.id } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("personCanExecute counts the person's teams, not a stranger's; a team principal counts as itself", async () => {
    const r = await router(team.principalId);
    expect(await personCanExecute(db, r, member.id)).toBe(true);
    expect(await personCanExecute(db, r, stranger.id)).toBe(false);
    expect(await personCanExecute(db, r, team.principalId)).toBe(true);
    expect(await personCanExecute(db, r, null)).toBe(false);
    expect(await actsForPrincipal(db, member.id)).toEqual([member.id, team.principalId]);
  });

  it("routing reaches a team-owned router for a member's document and a member's writer; never a stranger's", async () => {
    const r = await router(team.principalId);
    const recorded = { routerAgentId: r.id, writerAgentId: null, recordedByRunId: null };
    expect(await resolveRouter(db, { ...recorded, ownerId: member.id })).toBe(r.id);
    expect(await resolveRouter(db, { ...recorded, ownerId: stranger.id })).toBeNull();
    const memberWriter = await agent(member.id, { reviewRouterId: r.id });
    const strangerWriter = await agent(stranger.id, { reviewRouterId: r.id });
    const viaWriter = { routerAgentId: null, ownerId: stranger.id, recordedByRunId: null };
    expect(await resolveRouter(db, { ...viaWriter, writerAgentId: memberWriter.id })).toBe(r.id);
    expect(await resolveRouter(db, { ...viaWriter, writerAgentId: strangerWriter.id })).toBeNull();
  });

  it("a reviewRouter setting accepts a team-owned router for a member owner, and refuses a stranger", async () => {
    const r = await router(team.principalId);
    const base = {
      agentId: null,
      kind: "native" as const,
      description: null,
      documentTools: null,
      router: false,
      reviewRouterId: r.id,
    };
    await expect(checkRouterSettings(db, { ...base, ownerId: member.id })).resolves.toBeUndefined();
    // A writer the team owns itself names its team's router too.
    await expect(checkRouterSettings(db, { ...base, ownerId: team.principalId })).resolves.toBeUndefined();
    await expect(checkRouterSettings(db, { ...base, ownerId: stranger.id })).rejects.toMatchObject({
      message: "review_router_invalid",
      cause: "review_router",
    });
  });

  it("a team-owned native writer linked to a member's document writes it and is sendable; a stranger's is not", async () => {
    const writer = await agent(team.principalId, { documentTools: writeTools });
    const mine = await doc(member.id, { agentId: writer.id });
    const theirs = await doc(stranger.id, { agentId: writer.id });
    expect(await agentDocumentAccess(db, mine, writer.id)).toBe("write");
    expect(await agentDocumentAccess(db, theirs, writer.id)).toBe("none");
    expect(await nativeWriterSendable(db, { agentId: writer.id, ownerId: member.id, planSetId: null })).toBe(true);
    expect(await nativeWriterSendable(db, { agentId: writer.id, ownerId: stranger.id, planSetId: null })).toBe(false);
  });

  it("a team-owned planner is accepted for a saver acting for the team, refused for one who is not", async () => {
    const planner = await agent(team.principalId, {
      kind: "coding",
      codingProfile: {
        create: {
          repository: "o/r",
          protectedPaths: [],
          planDocument: { store: "wardby", onApproved: "none", reviewers: [member.id] },
        },
      },
    });
    const native = { id: (await agent(member.id)).id, ownerId: member.id, kind: "native" as const };
    const input = { access: "read" as const, plans: [planner.id] };
    await expect(checkDocumentToolsSetting(db, native, [member.id, team.principalId], input)).resolves.toMatchObject({
      plans: [planner.id],
    });
    await expect(checkDocumentToolsSetting(db, native, [member.id], input)).rejects.toMatchObject({ cause: "plans" });
    // The agent's planner rule at read time: its owner's teams count too.
    const planRun = await db.run.create({ data: { agentId: planner.id } });
    const plan = await db.planSet.create({
      data: { agentId: planner.id, number: 1, store: "wardby", repository: "o/r", createdByRunId: planRun.id },
    });
    try {
      await db.agent.update({
        where: { id: native.id },
        data: { documentTools: { ...writeTools, plans: [planner.id] } },
      });
      const planDoc = await doc(member.id, { planSetId: plan.id });
      expect(await agentDocumentAccess(db, planDoc, native.id)).toBe("comment");
      await db.agent.update({ where: { id: native.id }, data: { ownerId: stranger.id } });
      expect(await agentDocumentAccess(db, planDoc, native.id)).toBe("none");
    } finally {
      await db.document.deleteMany({ where: { planSetId: plan.id } });
      await db.planSet.delete({ where: { id: plan.id } });
      await db.run.delete({ where: { id: planRun.id } });
    }
  });

  it("removing the member takes every one of these away at once", async () => {
    const r = await router(team.principalId);
    const writer = await agent(team.principalId, { documentTools: writeTools });
    const mine = await doc(member.id, { agentId: writer.id });
    const target = { routerAgentId: r.id, writerAgentId: null, ownerId: member.id, recordedByRunId: null };
    expect(await resolveRouter(db, target)).toBe(r.id);
    await removeMember(db, admin, team.id, member.id);
    try {
      expect(await resolveRouter(db, target)).toBeNull();
      expect(await agentDocumentAccess(db, mine, writer.id)).toBe("none");
      expect(await nativeWriterSendable(db, { agentId: writer.id, ownerId: member.id, planSetId: null })).toBe(false);
      await expect(
        checkRouterSettings(db, {
          agentId: null,
          kind: "native",
          description: null,
          documentTools: null,
          router: false,
          reviewRouterId: r.id,
          ownerId: member.id,
        }),
      ).rejects.toMatchObject({ cause: "review_router" });
    } finally {
      await addMember(db, admin, team.id, member.id);
    }
  });
});
