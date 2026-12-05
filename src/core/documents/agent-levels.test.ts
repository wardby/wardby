/**
 * Agent levels (#721 §11), the pure parts: the loop rules parsers, the level rule and spot check selection.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { levelFor } from "./agent-levels.js";
import { spotCheckSelected } from "./spot-checks.js";
import { parseGateKinds, parseLevelRules, parseSpotCheckRates, type LevelRule } from "../review-routing/loop-rules.js";

const rule = (level: number, extra: Partial<LevelRule> = {}): LevelRule => ({
  level,
  minCalls: 10 * level,
  minAgreement: 0.8,
  maxSeriousMisses: 1,
  windowDays: 30,
  ...extra,
});

const causeOf = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (err) {
    expect((err as Error).message).toBe("level_rules_invalid");
    return (err as Error).cause;
  }
  throw new Error("expected level_rules_invalid");
};

describe("loop rules parsing", () => {
  it("parse_rejects_non_increasing_levels", () => {
    expect(causeOf(() => parseLevelRules([rule(2), rule(1)]))).toBe("order");
    expect(causeOf(() => parseLevelRules([rule(2), rule(2)]))).toBe("order");
    expect(parseLevelRules([rule(1), rule(3)]).map((r) => r.level)).toEqual([1, 3]);
    expect(causeOf(() => parseLevelRules([1, 2, 3, 4, 5, 6].map((l) => rule(l))))).toBe("too_many");
    expect(causeOf(() => parseLevelRules([rule(6)]))).toBe("level");
    expect(causeOf(() => parseLevelRules("x"))).toBe("shape");
    expect(causeOf(() => parseLevelRules([{ ...rule(1), extra: 1 }]))).toBe("shape");
  });

  it("parse_rejects_agreement_over_one", () => {
    expect(causeOf(() => parseLevelRules([rule(1, { minAgreement: 1.01 })]))).toBe("min_agreement");
    expect(causeOf(() => parseLevelRules([rule(1, { minAgreement: -0.1 })]))).toBe("min_agreement");
    expect(parseLevelRules([rule(1, { minAgreement: 1 })])[0].minAgreement).toBe(1);
    expect(causeOf(() => parseLevelRules([rule(1, { windowDays: 0 })]))).toBe("window_days");
    expect(causeOf(() => parseLevelRules([rule(1, { minCalls: 1.5 })]))).toBe("min_calls");
    expect(causeOf(() => parseLevelRules([rule(1, { maxSeriousMisses: -1 })]))).toBe("max_serious_misses");
  });

  it("gate kinds and spot check rates parse strictly", () => {
    expect(parseGateKinds({ "gate-3-design": { floor: 2, closeRequires: ["no_run_failed"] } })).toEqual({
      "gate-3-design": { floor: 2, closeRequires: ["no_run_failed"] },
    });
    expect(causeOf(() => parseGateKinds({ "bad kind!": {} }))).toBe("kind");
    expect(causeOf(() => parseGateKinds({ k: { floor: 0 } }))).toBe("floor");
    expect(causeOf(() => parseGateKinds({ k: { peopleOnly: "yes" } }))).toBe("people_only");
    expect(causeOf(() => parseGateKinds({ k: { closeRequires: ["no_such"] } }))).toBe("close_requires");
    expect(causeOf(() => parseGateKinds({ k: { other: 1 } }))).toBe("shape");
    expect(parseSpotCheckRates({ "2": 0.25, "5": 1 })).toEqual({ "2": 0.25, "5": 1 });
    expect(causeOf(() => parseSpotCheckRates({ "6": 0.5 }))).toBe("tier");
    expect(causeOf(() => parseSpotCheckRates({ "1": 1.5 }))).toBe("rate");
  });
});

describe("levelFor", () => {
  const rules = [rule(1), rule(2), rule(3, { windowDays: 90 })];

  it("level_is_highest_rule_met", () => {
    const record = (w: number) =>
      w === 90 ? { calls: 25, agreements: 24, seriousMisses: 0 } : { calls: 22, agreements: 20, seriousMisses: 0 };
    // Level 3 needs 30 calls in 90 days: not met. Level 2 needs 20 in 30 days at 80%: met.
    expect(levelFor(rules, record)).toBe(2);
    expect(levelFor(rules, () => ({ calls: 40, agreements: 40, seriousMisses: 0 }))).toBe(3);
    expect(levelFor(rules, () => ({ calls: 5, agreements: 5, seriousMisses: 0 }))).toBe(0);
    // Agreement under the minimum: no level, however many calls.
    expect(levelFor(rules, () => ({ calls: 40, agreements: 20, seriousMisses: 0 }))).toBe(0);
    expect(levelFor([], () => ({ calls: 100, agreements: 100, seriousMisses: 0 }))).toBe(0);
  });

  it("serious_misses_over_max_drop_level", () => {
    const strict = [rule(1, { maxSeriousMisses: 2 }), rule(2, { maxSeriousMisses: 0 })];
    expect(levelFor(strict, () => ({ calls: 50, agreements: 50, seriousMisses: 0 }))).toBe(2);
    expect(levelFor(strict, () => ({ calls: 50, agreements: 50, seriousMisses: 1 }))).toBe(1);
    expect(levelFor(strict, () => ({ calls: 50, agreements: 50, seriousMisses: 3 }))).toBe(0);
  });
});

describe("spotCheckSelected", () => {
  it("spot_check_selection_is_deterministic_and_near_rate", () => {
    const ids = Array.from({ length: 10_000 }, (_, i) => createHash("sha256").update(`event-${i}`).digest("hex"));
    const picked = ids.filter((id) => spotCheckSelected(id, 0.2)).length / ids.length;
    expect(picked).toBeGreaterThanOrEqual(0.18);
    expect(picked).toBeLessThanOrEqual(0.22);
    for (const id of ids.slice(0, 100)) expect(spotCheckSelected(id, 0.2)).toBe(spotCheckSelected(id, 0.2));
    expect(ids.some((id) => spotCheckSelected(id, 0))).toBe(false);
    expect(ids.every((id) => spotCheckSelected(id, 1))).toBe(true);
  });
});
