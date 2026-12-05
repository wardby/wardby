/**
 * Loop rules (loop-rules.ts, #721 §11) against real PostgreSQL: only the router's owner sets level rules, gate kinds
 * and spot check rates; every change is a new LoopRulesVersion with its author; an agent never sets them by any path.
 * Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { levelsFixture, rejection, DEFAULT_RULES, type LevelsFixture } from "../documents/agent-levels.test-support.js";
import { loadLoopRules, saveLoopRules } from "./loop-rules.js";

describe.skipIf(!process.env.DATABASE_URL)("loop rules (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  let fx: LevelsFixture;

  beforeAll(async () => {
    fx = await levelsFixture(db, "lr");
  });
  afterAll(async () => {
    await fx.cleanup();
    await db.$disconnect();
  });

  it("loop_rules_change_versioned_with_author", async () => {
    const first = await saveLoopRules(db, {
      routerAgentId: fx.router,
      viewer: fx.asOwner,
      levelRules: DEFAULT_RULES,
      gateKinds: { design: { floor: 2 } },
      via: "update",
    });
    const second = await saveLoopRules(db, {
      routerAgentId: fx.router,
      viewer: fx.asOwner,
      spotCheckRates: { "2": 0.5 },
      via: "update",
    });
    expect(second.version).toBe(first.version + 1);
    const versions = await db.loopRulesVersion.findMany({
      where: { routerAgentId: fx.router },
      orderBy: { number: "asc" },
    });
    expect(versions.map((v) => v.number)).toEqual([first.version, second.version]);
    // Each version holds the whole rule set as it then stood, and who changed it.
    expect(versions[1]).toMatchObject({
      createdById: fx.owner,
      via: "update",
      levelRules: DEFAULT_RULES,
      gateKinds: { design: { floor: 2 } },
      spotCheckRates: { "2": 0.5 },
    });
    const rules = await loadLoopRules(db, fx.router);
    expect(rules).toEqual({
      levelRules: DEFAULT_RULES,
      gateKinds: { design: { floor: 2 } },
      spotCheckRates: { "2": 0.5 },
      loopStages: [],
      version: second.version,
    });
    // An invalid change stores nothing and writes no version.
    const err = await rejection(
      saveLoopRules(db, {
        routerAgentId: fx.router,
        viewer: fx.asOwner,
        levelRules: [{ ...DEFAULT_RULES[0], minAgreement: 2 }],
        via: "update",
      }),
    );
    expect(err.message).toBe("level_rules_invalid");
    expect(err.cause).toBe("min_agreement");
    expect((await loadLoopRules(db, fx.router)).version).toBe(second.version);
    // Clearing is a change too.
    const cleared = await saveLoopRules(db, {
      routerAgentId: fx.router,
      viewer: fx.asOwner,
      gateKinds: null,
      via: "update",
    });
    expect(cleared.version).toBe(second.version + 1);
    expect((await loadLoopRules(db, fx.router)).gateKinds).toEqual({});
  });

  it("loop_stages_declared_by_the_owner_versioned_and_validated", async () => {
    const saved = await saveLoopRules(db, {
      routerAgentId: fx.router,
      viewer: fx.asOwner,
      loopStages: [" Epic ", "Brief", "Design"],
      via: "update",
    });
    expect((await loadLoopRules(db, fx.router)).loopStages).toEqual(["Epic", "Brief", "Design"]);
    const version = await db.loopRulesVersion.findUniqueOrThrow({
      where: { routerAgentId_number: { routerAgentId: fx.router, number: saved.version } },
    });
    expect(version).toMatchObject({ createdById: fx.owner, loopStages: ["Epic", "Brief", "Design"] });
    // Each rule is refused with its cause; nothing is stored and no version is written.
    for (const [value, cause] of [
      ["Epic", "shape"],
      [[1], "shape"],
      [Array.from({ length: 21 }, (_, i) => `S${i}`), "too_many"],
      [["  "], "name"],
      [["x".repeat(41)], "name"],
      [["Bad\nline"], "name"],
      [["QA", "qa"], "duplicate"],
    ] as const) {
      const err = await rejection(
        saveLoopRules(db, { routerAgentId: fx.router, viewer: fx.asOwner, loopStages: value, via: "update" }),
      );
      expect(err.message).toBe("loop_stages_invalid");
      expect(err.cause).toBe(cause);
    }
    expect((await loadLoopRules(db, fx.router)).version).toBe(saved.version);
    // An agent never declares them; only a router has them; null clears them.
    expect(
      (
        await rejection(
          saveLoopRules(db, { routerAgentId: fx.router, viewer: fx.asRouter, loopStages: ["X"], via: "update" }),
        )
      ).message,
    ).toBe("document_review_forbidden");
    expect(
      (
        await rejection(
          saveLoopRules(db, { routerAgentId: fx.writer, viewer: fx.asOwner, loopStages: ["X"], via: "update" }),
        )
      ).cause,
    ).toBe("not_router");
    await saveLoopRules(db, { routerAgentId: fx.router, viewer: fx.asOwner, loopStages: null, via: "update" });
    expect((await loadLoopRules(db, fx.router)).loopStages).toEqual([]);
  });

  it("agent_cannot_set_level_rules_or_floors", async () => {
    const before = await loadLoopRules(db, fx.router);
    for (const viewer of [fx.asRouter, fx.asJudge, fx.asAnn]) {
      const err = await rejection(
        saveLoopRules(db, {
          routerAgentId: fx.router,
          viewer,
          levelRules: [{ level: 5, minCalls: 0, minAgreement: 0, maxSeriousMisses: 99, windowDays: 1 }],
          gateKinds: { design: { floor: 1 } },
          via: "update",
        }),
      );
      expect(err.message).toBe("document_review_forbidden");
    }
    // A missing router answers the same.
    expect(
      (await rejection(saveLoopRules(db, { routerAgentId: "nope", viewer: fx.asOwner, via: "update" }))).message,
    ).toBe("document_review_forbidden");
    expect(await loadLoopRules(db, fx.router)).toEqual(before);
    // Rules belong to a router.
    const err = await rejection(
      saveLoopRules(db, { routerAgentId: fx.writer, viewer: fx.asOwner, levelRules: DEFAULT_RULES, via: "update" }),
    );
    expect(err.message).toBe("level_rules_invalid");
    expect(err.cause).toBe("not_router");
  });
});
