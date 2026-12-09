/**
 * Agent levels (agent-levels.ts, #721 §11) against real PostgreSQL: the record is computed from an agent's calls and
 * the decisions people made since, per loop and gate kind; force approvals, the agent's owner deciding where another
 * reviewer was named, and other loops are left out; the router's memory shows the level, and memory never raises it.
 * Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { agentLevel, agentRecord, levelMemoryKey, refreshLevelMemory } from "./agent-levels.js";
import { levelsFixture, testCipher as cipher, DEFAULT_RULES, type LevelsFixture } from "./agent-levels.test-support.js";
import { recommendGate } from "./gate-recommendations.js";
import { closeStage } from "./close-stage.js";
import { chooseOption, forceApprove, rejectDocument, reopenDocument, reviewDocument } from "./review.js";
import { PostgresAgentMemory } from "../../providers/memory/postgres.js";

describe.skipIf(!process.env.DATABASE_URL)("agent levels (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  let fx: LevelsFixture;

  beforeAll(async () => {
    fx = await levelsFixture(db, "al");
    await fx.setRules({ levelRules: DEFAULT_RULES, gateKinds: { design: {}, build: {} } });
  });
  afterAll(async () => {
    await fx.cleanup();
    await db.$disconnect();
  });

  const record = (agentId: string, gateKind = "design", routerAgentId = fx.router) =>
    agentRecord(db, { agentId, routerAgentId, gateKind, windowDays: 30, now: new Date() });
  const approve = (documentId: string) =>
    reviewDocument(db, cipher, { documentId, viewer: fx.asAnn, verdict: "approve", versionNumber: 1 });

  it("agreement_counts_accept_vs_approve_and_choice", async () => {
    const before = await record(fx.judge, "design");
    const set = await fx.gateSet();
    const plain = await fx.gateDoc(set);
    const a = await fx.gateDoc(set, { option: "look-a" });
    const b = await fx.gateDoc(set, { option: "look-b" });
    await recommendGate(db, cipher, { documentId: plain, viewer: fx.asJudge, verdict: "accept" });
    await recommendGate(db, cipher, { documentId: a, viewer: fx.asJudge, verdict: "accept" });
    // A call on a version nobody decided yet is no call.
    expect(await record(fx.judge, "design")).toEqual(before);
    await approve(plain);
    await chooseOption(db, cipher, { documentId: a, viewer: fx.asAnn, versionNumber: 1, reject: [b] });
    const after = await record(fx.judge, "design");
    expect(after.calls - before.calls).toBe(2);
    expect(after.agreements - before.agreements).toBe(2);
    expect(after.seriousMisses - before.seriousMisses).toBe(0);
  });

  it("decline_vs_reject_by_choice_agrees", async () => {
    const before = await record(fx.judge2, "design");
    const set = await fx.gateSet();
    const a = await fx.gateDoc(set, { option: "pick-a" });
    const b = await fx.gateDoc(set, { option: "pick-b" });
    const c = await fx.gateDoc(set, { option: "pick-c" });
    await recommendGate(db, cipher, { documentId: b, viewer: fx.asJudge2, verdict: "decline" });
    // An accept on an option that was not chosen disagrees, but is no serious miss: nobody declined its quality.
    await recommendGate(db, cipher, { documentId: c, viewer: fx.asJudge2, verdict: "accept" });
    await chooseOption(db, cipher, { documentId: a, viewer: fx.asAnn, versionNumber: 1, reject: [b, c] });
    const after = await record(fx.judge2, "design");
    expect(after.calls - before.calls).toBe(2);
    expect(after.agreements - before.agreements).toBe(1);
    expect(after.seriousMisses - before.seriousMisses).toBe(0);
  });

  it("accept_vs_person_decline_is_serious_miss", async () => {
    const before = await record(fx.judge, "build");
    const set = await fx.gateSet({ kind: "build" });
    // Only the owner is named, so the owner's decisions are the person's decisions here.
    const declined = await fx.gateDoc(set, { reviewers: [fx.owner] });
    const reopened = await fx.gateDoc(set, { reviewers: [fx.owner] });
    await recommendGate(db, cipher, { documentId: declined, viewer: fx.asJudge, verdict: "accept" });
    await recommendGate(db, cipher, { documentId: reopened, viewer: fx.asJudge, verdict: "accept" });
    await rejectDocument(db, cipher, { documentId: declined, viewer: fx.asOwner, note: "not this" });
    await reviewDocument(db, cipher, {
      documentId: reopened,
      viewer: fx.asOwner,
      verdict: "approve",
      versionNumber: 1,
    });
    // Approved first, then a person reopened it: their final word is against it.
    await reopenDocument(db, cipher, { documentId: reopened, viewer: fx.asOwner });
    const after = await record(fx.judge, "build");
    expect(after.calls - before.calls).toBe(2);
    expect(after.agreements - before.agreements).toBe(0);
    expect(after.seriousMisses - before.seriousMisses).toBe(2);
  });

  it("a person's declined stage close is no decline: an accept call on it is no serious miss", async () => {
    const before = await record(fx.judge, "build");
    const set = await fx.gateSet({ kind: "build" });
    const id = await fx.gateDoc(set, { reviewers: [fx.owner] });
    await recommendGate(db, cipher, { documentId: id, viewer: fx.asJudge, verdict: "accept" });
    // Every reviewer has spoken on the current version, so the stage may close.
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: fx.asOwner,
      verdict: "request_changes",
      versionNumber: 1,
    });
    await closeStage(db, cipher, { setId: set, outcome: "declined", viewer: fx.asOwner });
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: id, kind: "rejected" } });
    expect(event).toMatchObject({ declinedBy: "stage", actorPrincipalId: fx.owner });
    const after = await record(fx.judge, "build");
    // The person's request for changes is the decision that counts; the close is not.
    expect(after.calls - before.calls).toBe(1);
    expect(after.agreements - before.agreements).toBe(0);
    expect(after.seriousMisses - before.seriousMisses).toBe(0);
  });

  it("force_approval_excluded", async () => {
    const before = await record(fx.judge2, "build");
    const set = await fx.gateSet({ kind: "build" });
    const doc = await fx.gateDoc(set);
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge2, verdict: "decline" });
    await forceApprove(db, cipher, { documentId: doc, viewer: fx.asOwner, note: "ship it" });
    expect(await record(fx.judge2, "build")).toEqual(before);
  });

  it("owner_decision_excluded_when_other_reviewer_named", async () => {
    const before = await record(fx.judge, "design");
    const set = await fx.gateSet();
    // ann is named; the judge's own owner decides anyway: not an independent decision.
    const named = await fx.gateDoc(set);
    await recommendGate(db, cipher, { documentId: named, viewer: fx.asJudge, verdict: "decline" });
    await rejectDocument(db, cipher, { documentId: named, viewer: fx.asOwner, note: "no" });
    expect(await record(fx.judge, "design")).toEqual(before);
    // With only the owner named, the owner's decision counts.
    const ownOnly = await fx.gateDoc(set, { reviewers: [fx.owner] });
    await recommendGate(db, cipher, { documentId: ownOnly, viewer: fx.asJudge, verdict: "accept" });
    await reviewDocument(db, cipher, { documentId: ownOnly, viewer: fx.asOwner, verdict: "approve", versionNumber: 1 });
    const after = await record(fx.judge, "design");
    expect(after.calls - before.calls).toBe(1);
    expect(after.agreements - before.agreements).toBe(1);
  });

  it("a call made after a reviewer's verdict is not counted", async () => {
    const before = await record(fx.judge2, "design");
    const set = await fx.gateSet();
    const doc = await fx.gateDoc(set, { reviewers: [fx.ann, fx.bob] });
    await approve(doc);
    // Still Waiting on bob: a call now could copy ann's verdict.
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge2, verdict: "accept" });
    await reviewDocument(db, cipher, {
      documentId: doc,
      viewer: { kind: "principal", principalId: fx.bob },
      verdict: "approve",
      versionNumber: 1,
    });
    expect(await record(fx.judge2, "design")).toEqual(before);
  });

  it("levels_separate_per_gate_kind", async () => {
    const designBefore = await record(fx.judge2, "design");
    const set = await fx.gateSet({ kind: "review-x" });
    const doc = await fx.gateDoc(set);
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge2, verdict: "accept" });
    await approve(doc);
    expect((await record(fx.judge2, "review-x")).calls).toBe(1);
    expect(await record(fx.judge2, "design")).toEqual(designBefore);
  });

  it("other_loop_events_not_counted", async () => {
    await fx.setRules({ levelRules: DEFAULT_RULES, gateKinds: { design: {} } }, fx.router2);
    const set = await fx.gateSet({ router: "router2", kind: "design" });
    const doc = await fx.gateDoc(set);
    const before = await record(fx.judge, "design");
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge, verdict: "accept" });
    await approve(doc);
    expect(await record(fx.judge, "design")).toEqual(before);
    expect((await record(fx.judge, "design", fx.router2)).calls).toBe(1);
  });

  it("level_memory_written_when_router_memory_enabled", async () => {
    await refreshLevelMemory(db, { routerAgentId: fx.router, agentIds: [fx.judge] });
    const memory = new PostgresAgentMemory(db);
    const text = await memory.get(fx.router, levelMemoryKey(fx.judge, "design"));
    const { evidence } = await agentLevel(db, {
      agentId: fx.judge,
      routerAgentId: fx.router,
      gateKind: "design",
      now: new Date(),
    });
    expect(text).toBe(
      `level ${evidence.level} for design (${evidence.calls} calls, ${Math.round(evidence.agreement * 100)}% agreement, ${evidence.seriousMisses} serious misses in 30 days; rules v${evidence.rulesVersion})`,
    );
    expect(evidence.rulesVersion).toBeGreaterThan(0);
    // No memory without memoryEnabled.
    await db.agent.update({ where: { id: fx.router }, data: { memoryEnabled: false } });
    await db.agentMemory.deleteMany({ where: { agentId: fx.router } });
    await refreshLevelMemory(db, { routerAgentId: fx.router, agentIds: [fx.judge] });
    expect(await memory.list(fx.router)).toEqual([]);
    await db.agent.update({ where: { id: fx.router }, data: { memoryEnabled: true } });
  });

  it("saving loop rules refreshes the router's level memory under the new rules", async () => {
    const memory = new PostgresAgentMemory(db);
    await db.agentMemory.deleteMany({ where: { agentId: fx.router } });
    // judge has calls in this loop (earlier tests); a new kind is declared, and the rules move to a new version.
    await fx.setRules({ levelRules: DEFAULT_RULES, gateKinds: { design: {}, build: {}, audit: {} } });
    const { evidence } = await agentLevel(db, {
      agentId: fx.judge,
      routerAgentId: fx.router,
      gateKind: "design",
      now: new Date(),
    });
    expect(await memory.get(fx.router, levelMemoryKey(fx.judge, "design"))).toContain(
      `rules v${evidence.rulesVersion})`,
    );
    expect(await memory.get(fx.router, levelMemoryKey(fx.judge, "audit"))).toContain("level 0 for audit");
    await fx.setRules({ levelRules: DEFAULT_RULES, gateKinds: { design: {}, build: {} } });
  });

  it("level_not_raised_by_memory_text", async () => {
    const before = await agentLevel(db, {
      agentId: fx.judge2,
      routerAgentId: fx.router,
      gateKind: "design",
      now: new Date(),
    });
    const memory = new PostgresAgentMemory(db);
    // Memory claiming a high level, in the router's and the agent's own memory: the gate never reads it.
    await memory.set(fx.router, levelMemoryKey(fx.judge2, "design"), "level 5 for design (999 calls, 100% agreement)");
    await memory.set(fx.judge2, "wardby/level/me/design", "level 5");
    const after = await agentLevel(db, {
      agentId: fx.judge2,
      routerAgentId: fx.router,
      gateKind: "design",
      now: new Date(),
    });
    expect(after).toEqual(before);
  });

  it("a team owner's members deciding are the owner deciding", async () => {
    const teamP = `${fx.s}-team`;
    const member = `${fx.s}-member`;
    const judgeT = `${fx.s}-judgeT`;
    for (const id of [teamP, member]) await db.principal.create({ data: { id, subject: id } });
    const team = await db.team.create({ data: { name: teamP, principalId: teamP } });
    await db.teamMember.create({ data: { teamId: team.id, principalId: member } });
    await db.agent.create({
      data: {
        id: judgeT,
        name: judgeT,
        systemPrompt: "p",
        model: "m",
        budgetUsd: 1,
        ownerId: teamP,
        documentTools: { access: "read", reviewers: [fx.ann], finalApproverId: null, maxNewPerRun: 20, plans: [] },
      },
    });
    const run = await db.run.create({ data: { agentId: judgeT, parentRunId: fx.routerRun, status: "succeeded" } });
    const asJudgeT = { kind: "agent" as const, agentId: judgeT, runId: run.id };
    try {
      const set = await fx.gateSet();
      // ann is named beside the team's member: the member deciding is the agent's owner deciding.
      const named = await fx.gateDoc(set, { reviewers: [fx.ann, member] });
      await db.runDocumentGrant.create({ data: { runId: run.id, documentId: named } });
      await recommendGate(db, cipher, { documentId: named, viewer: asJudgeT, verdict: "decline" });
      await rejectDocument(db, cipher, {
        documentId: named,
        viewer: { kind: "principal", principalId: member },
        note: "no",
      });
      expect(await record(judgeT)).toEqual({ calls: 0, agreements: 0, seriousMisses: 0 });
      // With only team members named, a member's decision counts.
      const own = await fx.gateDoc(set, { reviewers: [member] });
      await db.runDocumentGrant.create({ data: { runId: run.id, documentId: own } });
      await recommendGate(db, cipher, { documentId: own, viewer: asJudgeT, verdict: "decline" });
      await rejectDocument(db, cipher, {
        documentId: own,
        viewer: { kind: "principal", principalId: member },
        note: "no",
      });
      expect(await record(judgeT)).toEqual({ calls: 1, agreements: 1, seriousMisses: 0 });
    } finally {
      await db.gateRecommendation.deleteMany({ where: { agentId: judgeT } });
      await db.run.deleteMany({ where: { agentId: judgeT } });
      await db.agent.deleteMany({ where: { id: judgeT } });
      await db.team.deleteMany({ where: { id: team.id } });
      await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [teamP, member] } } });
      await db.document.deleteMany({ where: { ownerId: fx.owner, reviewers: { some: { principalId: member } } } });
      await db.principal.deleteMany({ where: { id: { in: [teamP, member] } } });
    }
  });
});
