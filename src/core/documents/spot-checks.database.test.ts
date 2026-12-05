/**
 * Spot checks (spot-checks.ts, #721 §11) against real PostgreSQL: an agent acceptance at a tier whose rate selects it
 * gets a spot check for the router's owner, listed in their Waiting for me as a spot check; marking it OK ends it; a
 * reopen marks it disagreed. Also: the router's level memory follows a person's decision. Skipped without
 * DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { acceptGate } from "./accept-gate.js";
import { levelMemoryKey } from "./agent-levels.js";
import {
  levelsFixture,
  rejection,
  testCipher as cipher,
  DEFAULT_RULES,
  type LevelsFixture,
} from "./agent-levels.test-support.js";
import { recommendGate } from "./gate-recommendations.js";
import { reopenDocument, reviewDocument } from "./review.js";
import { completeSpotCheck } from "./spot-checks.js";
import { loadWork } from "../work/loader.js";

describe.skipIf(!process.env.DATABASE_URL)("spot checks (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  let fx: LevelsFixture;

  beforeAll(async () => {
    fx = await levelsFixture(db, "sc");
    await fx.setRules({ levelRules: DEFAULT_RULES, gateKinds: { design: {} }, spotCheckRates: { "1": 1, "2": 0 } });
    const set = await fx.gateSet();
    for (let i = 0; i < 3; i++) {
      const doc = await fx.gateDoc(set);
      await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge, verdict: "accept" });
      await reviewDocument(db, cipher, { documentId: doc, viewer: fx.asAnn, verdict: "approve", versionNumber: 1 });
    }
  });
  afterAll(async () => {
    await fx.cleanup();
    await db.$disconnect();
  });

  const accept = (documentId: string) => acceptGate(db, cipher, { documentId, viewer: fx.asJudge, note: "fine" });
  const rowOf = async (setId: string) => (await loadWork(db, fx.owner)).rows.find((r) => r.row.id === setId)?.row;

  it("spot_check_created_at_rate_and_listed_waiting_for_me", async () => {
    const setId = await fx.gateSet({ tier: 1 });
    const doc = await fx.gateDoc(setId);
    await accept(doc);
    const check = await db.spotCheck.findFirstOrThrow({ where: { documentId: doc } });
    expect(check).toMatchObject({
      assigneeId: fx.owner,
      agentId: fx.judge,
      routerAgentId: fx.router,
      tier: 1,
      doneAt: null,
    });
    const row = await rowOf(setId);
    expect(row?.ask).toBe("spot_check");
    expect(row?.spotChecks).toEqual([{ id: check.id, documentId: doc }]);
    // Only the assignee marks it.
    expect(
      (await rejection(completeSpotCheck(db, { spotCheckId: check.id, viewer: fx.asAnn, agreed: true }))).message,
    ).toBe("spot_check_not_found");
    // Disagreeing sends the person to reopen: nothing changes here.
    await completeSpotCheck(db, { spotCheckId: check.id, viewer: fx.asOwner, agreed: false });
    expect((await db.spotCheck.findUniqueOrThrow({ where: { id: check.id } })).doneAt).toBeNull();
    await completeSpotCheck(db, { spotCheckId: check.id, viewer: fx.asOwner, agreed: true });
    expect(await db.spotCheck.findUniqueOrThrow({ where: { id: check.id } })).toMatchObject({
      agreed: true,
      doneById: fx.owner,
    });
    expect((await rowOf(setId))?.ask ?? null).toBeNull();
    expect(
      (await rejection(completeSpotCheck(db, { spotCheckId: check.id, viewer: fx.asOwner, agreed: true }))).message,
    ).toBe("document_review_state_invalid");
    // At a rate of 0, no spot check.
    const tier2 = await fx.gateDoc(await fx.gateSet({ tier: 2 }));
    await accept(tier2);
    expect(await db.spotCheck.count({ where: { documentId: tier2 } })).toBe(0);
  });

  it("reopen marks the spot check disagreed", async () => {
    const doc = await fx.gateDoc(await fx.gateSet({ tier: 1 }));
    await accept(doc);
    await reopenDocument(db, cipher, { documentId: doc, viewer: fx.asOwner });
    expect(await db.spotCheck.findFirstOrThrow({ where: { documentId: doc } })).toMatchObject({
      agreed: false,
      doneById: fx.owner,
    });
  });

  it("level memory follows a person's decision", async () => {
    await db.agentMemory.deleteMany({ where: { agentId: fx.router } });
    const doc = await fx.gateDoc(await fx.gateSet());
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge2, verdict: "accept" });
    await reviewDocument(db, cipher, { documentId: doc, viewer: fx.asAnn, verdict: "approve", versionNumber: 1 });
    const row = await db.agentMemory.findUnique({
      where: { agentId_key: { agentId: fx.router, key: levelMemoryKey(fx.judge2, "design") } },
    });
    expect(row?.content).toMatch(
      /^level 0 for design \(1 calls, 100% agreement, 0 serious misses in 30 days; rules v\d+\)$/,
    );
  });
});
