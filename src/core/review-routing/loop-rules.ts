/**
 * A router's loop rules (#721 §11): its level rules, its gate kinds (floor, people-only, the checks a close needs), its
 * spot check rates and its stage labels (the display names of the sets its loops make, in order). Only the router's owner sets them (an agent never does, by any path), and every change is
 * versioned with its author in LoopRulesVersion, in the same transaction as the change, as prompt versions are.
 *
 * Parsing is strict and total: anything not in the shape is `level_rules_invalid` with a fixed cause naming the rule;
 * stage labels have their own code, `loop_stages_invalid`, as loop labels do. The rules hold names (gate kinds and
 * stage labels a person chose) and numbers only. Nothing here logs.
 */
import { Prisma, type PrismaClient } from "#prisma";
import type { Viewer } from "../documents/access.js";
import { liveAgentWhere } from "../live-agent.js";

export interface LevelRule {
  level: number;
  minCalls: number;
  minAgreement: number;
  maxSeriousMisses: number;
  windowDays: number;
}

/** The checks a gate kind may require before an agent closes it. All five apply when a kind lists none. */
export const CLOSE_CHECKS = [
  "no_self_accept",
  "no_input_changed",
  "no_run_failed",
  "no_changes_requested",
  "no_open_threads",
] as const;
export type CloseCheck = (typeof CLOSE_CHECKS)[number];

export interface GateKindRule {
  floor?: number;
  peopleOnly?: boolean;
  closeRequires?: CloseCheck[];
}

export type LevelRulesInvalidCause =
  | "shape"
  | "too_many"
  | "level"
  | "min_calls"
  | "min_agreement"
  | "max_serious_misses"
  | "window_days"
  | "order"
  | "kind"
  | "floor"
  | "people_only"
  | "close_requires"
  | "tier"
  | "rate"
  | "not_router";

export const MAX_LEVEL_RULES = 5;
export const MAX_GATE_KINDS = 50;
export const MAX_LEVEL = 5;
export const MAX_WINDOW_DAYS = 365;
/** A gate kind's name: a short identifier (gate-3-design). */
export const GATE_KIND_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const invalid = (cause: LevelRulesInvalidCause): never => {
  throw new Error("level_rules_invalid", { cause });
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const onlyKeys = (o: Record<string, unknown>, keys: readonly string[]) => Object.keys(o).every((k) => keys.includes(k));

const RULE_KEYS = ["level", "minCalls", "minAgreement", "maxSeriousMisses", "windowDays"] as const;

/** Up to 5 rules, levels 1-5 strictly increasing. Null or an empty list: no rules. */
export function parseLevelRules(raw: unknown): LevelRule[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) return invalid("shape");
  if (raw.length > MAX_LEVEL_RULES) invalid("too_many");
  const out: LevelRule[] = [];
  for (const r of raw) {
    if (!isObject(r) || !onlyKeys(r, RULE_KEYS)) return invalid("shape");
    if (!isInt(r.level, 1, MAX_LEVEL)) invalid("level");
    if (!isInt(r.minCalls, 0, 1_000_000)) invalid("min_calls");
    if (typeof r.minAgreement !== "number" || !(r.minAgreement >= 0 && r.minAgreement <= 1)) invalid("min_agreement");
    if (!isInt(r.maxSeriousMisses, 0, 1_000_000)) invalid("max_serious_misses");
    if (!isInt(r.windowDays, 1, MAX_WINDOW_DAYS)) invalid("window_days");
    const rule: LevelRule = {
      level: r.level as number,
      minCalls: r.minCalls as number,
      minAgreement: r.minAgreement as number,
      maxSeriousMisses: r.maxSeriousMisses as number,
      windowDays: r.windowDays as number,
    };
    if (out.length && rule.level <= out[out.length - 1].level) invalid("order");
    out.push(rule);
  }
  return out;
}

/** `{ [kind]: { floor?: 1-5, peopleOnly?: boolean, closeRequires?: CloseCheck[] } }`; null: none. */
export function parseGateKinds(raw: unknown): Record<string, GateKindRule> {
  if (raw === null || raw === undefined) return {};
  if (!isObject(raw)) return invalid("shape");
  const entries = Object.entries(raw);
  if (entries.length > MAX_GATE_KINDS) invalid("too_many");
  const out: Record<string, GateKindRule> = {};
  for (const [kind, v] of entries) {
    if (!GATE_KIND_PATTERN.test(kind)) invalid("kind");
    if (!isObject(v) || !onlyKeys(v, ["floor", "peopleOnly", "closeRequires"])) return invalid("shape");
    const rule: GateKindRule = {};
    if (v.floor !== undefined) {
      if (!isInt(v.floor, 1, MAX_LEVEL)) invalid("floor");
      rule.floor = v.floor as number;
    }
    if (v.peopleOnly !== undefined) {
      if (typeof v.peopleOnly !== "boolean") invalid("people_only");
      rule.peopleOnly = v.peopleOnly as boolean;
    }
    if (v.closeRequires !== undefined) {
      const list = v.closeRequires;
      if (
        !Array.isArray(list) ||
        list.some((c) => !(CLOSE_CHECKS as readonly unknown[]).includes(c)) ||
        new Set(list).size !== list.length
      ) {
        invalid("close_requires");
      }
      rule.closeRequires = list as CloseCheck[];
    }
    out[kind] = rule;
  }
  return out;
}

/** `{ "<tier 1-5>": 0-1 }`; null: none. */
export function parseSpotCheckRates(raw: unknown): Record<string, number> {
  if (raw === null || raw === undefined) return {};
  if (!isObject(raw)) return invalid("shape");
  const out: Record<string, number> = {};
  for (const [tier, rate] of Object.entries(raw)) {
    if (!/^[1-5]$/.test(tier)) invalid("tier");
    if (typeof rate !== "number" || !(rate >= 0 && rate <= 1)) invalid("rate");
    out[tier] = rate as number;
  }
  return out;
}

/** The most stage labels one router may declare, and the longest label. */
export const MAX_LOOP_STAGES = 20;
export const MAX_STAGE_CHARS = 40;

export type LoopStagesInvalidCause = "shape" | "too_many" | "name" | "duplicate";

const invalidStages = (cause: LoopStagesInvalidCause): never => {
  throw new Error("loop_stages_invalid", { cause });
};

/** Printable text: no control characters (a tab, a newline, or any other C0/C1 code). */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/**
 * A router's stage labels: an ordered list of 1-20 display labels, each 1-40 characters after trimming, printable,
 * unique ignoring case. Null or an empty list: none. Labels are trimmed. Throws `loop_stages_invalid` with the rule.
 */
export function parseLoopStages(raw: unknown): string[] {
  if (raw === null || raw === undefined) return [];
  if (!Array.isArray(raw)) return invalidStages("shape");
  if (raw.length > MAX_LOOP_STAGES) invalidStages("too_many");
  const seen = new Set<string>();
  return raw.map((item: unknown) => {
    if (typeof item !== "string") return invalidStages("shape");
    const label = item.trim();
    if (label.length < 1 || label.length > MAX_STAGE_CHARS || CONTROL.test(label)) return invalidStages("name");
    const key = label.toLowerCase();
    if (seen.has(key)) invalidStages("duplicate");
    seen.add(key);
    return label;
  });
}

/** The declared stage matching `wanted` ignoring case (and surrounding spaces), in its declared spelling; else null. */
export function declaredStage(stages: readonly string[], wanted: string): string | null {
  const key = wanted.trim().toLowerCase();
  return stages.find((s) => s.toLowerCase() === key) ?? null;
}

/** The checks a close of this kind needs: its list, or all five when it lists none. */
export function closeChecksOf(rule: GateKindRule | undefined): ReadonlySet<CloseCheck> {
  return new Set(rule?.closeRequires ?? CLOSE_CHECKS);
}

/** A router's loop rules as stored, parsed (a stored value that no longer parses reads as none), and their version. */
export interface LoopRules {
  levelRules: LevelRule[];
  gateKinds: Record<string, GateKindRule>;
  spotCheckRates: Record<string, number>;
  /** The router's stage labels, in order; empty when none. */
  loopStages: string[];
  /** The latest LoopRulesVersion number; 0 when the rules were never saved. */
  version: number;
}

type RulesDb = Pick<Prisma.TransactionClient, "agent" | "loopRulesVersion">;

const lenient = <T>(parse: (raw: unknown) => T, raw: unknown, none: T): T => {
  try {
    return parse(raw);
  } catch {
    return none;
  }
};

export async function loadLoopRules(db: RulesDb, routerAgentId: string): Promise<LoopRules> {
  const [agent, last] = await Promise.all([
    db.agent.findUnique({
      where: liveAgentWhere({ id: routerAgentId }),
      select: { levelRules: true, gateKinds: true, spotCheckRates: true, loopStages: true },
    }),
    db.loopRulesVersion.findFirst({
      where: { routerAgentId },
      orderBy: { number: "desc" },
      select: { number: true },
    }),
  ]);
  return {
    levelRules: lenient(parseLevelRules, agent?.levelRules, []),
    gateKinds: lenient(parseGateKinds, agent?.gateKinds, {}),
    spotCheckRates: lenient(parseSpotCheckRates, agent?.spotCheckRates, {}),
    loopStages: lenient(parseLoopStages, agent?.loopStages, []),
    version: last?.number ?? 0,
  };
}

export interface SaveLoopRulesInput {
  routerAgentId: string;
  viewer: Viewer;
  /** Each field: undefined leaves it, null (or empty) clears it, anything else is parsed and stored. */
  levelRules?: unknown;
  gateKinds?: unknown;
  spotCheckRates?: unknown;
  loopStages?: unknown;
  /** "create" | "update" */
  via: string;
}

const json = (v: object | null) =>
  v === null || (Array.isArray(v) ? v.length === 0 : Object.keys(v).length === 0)
    ? Prisma.DbNull
    : (v as Prisma.InputJsonValue);

/**
 * saveLoopRules inside the caller's transaction (update_agent saves them with the rest of its changes). Owner only:
 * a person acting for the router's owner (or an operator); an agent, a guest or anyone else is
 * document_review_forbidden, and a missing router answers the same. No change at all writes no version.
 */
export async function saveLoopRulesIn(tx: RulesDb, input: SaveLoopRulesInput): Promise<{ version: number }> {
  const { viewer } = input;
  if (viewer.kind !== "principal" || viewer.shareLinkId !== undefined) throw new Error("document_review_forbidden");
  const agent = await tx.agent.findUnique({
    where: liveAgentWhere({ id: input.routerAgentId }),
    select: { ownerId: true, router: true },
  });
  const actsFor = viewer.actsFor ?? [viewer.principalId];
  const owner = agent?.ownerId != null && actsFor.includes(agent.ownerId);
  if (!agent || !(owner || viewer.operator === true)) throw new Error("document_review_forbidden");
  const given = (v: unknown) => v !== undefined;
  if (!given(input.levelRules) && !given(input.gateKinds) && !given(input.spotCheckRates) && !given(input.loopStages)) {
    const last = await tx.loopRulesVersion.findFirst({
      where: { routerAgentId: input.routerAgentId },
      orderBy: { number: "desc" },
      select: { number: true },
    });
    return { version: last?.number ?? 0 };
  }
  const levelRules = given(input.levelRules) ? parseLevelRules(input.levelRules) : undefined;
  const gateKinds = given(input.gateKinds) ? parseGateKinds(input.gateKinds) : undefined;
  const spotCheckRates = given(input.spotCheckRates) ? parseSpotCheckRates(input.spotCheckRates) : undefined;
  const loopStages = given(input.loopStages) ? parseLoopStages(input.loopStages) : undefined;
  // Rules belong to a router: an agent that routes nothing has no loop to rule (clearing them is always allowed).
  const setsSomething =
    (levelRules?.length ?? 0) > 0 ||
    Object.keys(gateKinds ?? {}).length > 0 ||
    Object.keys(spotCheckRates ?? {}).length > 0 ||
    (loopStages?.length ?? 0) > 0;
  if (setsSomething && !agent.router) invalid("not_router");
  const data = {
    ...(levelRules !== undefined ? { levelRules: json(levelRules) } : {}),
    ...(gateKinds !== undefined ? { gateKinds: json(gateKinds) } : {}),
    ...(spotCheckRates !== undefined ? { spotCheckRates: json(spotCheckRates) } : {}),
    ...(loopStages !== undefined ? { loopStages: json(loopStages) } : {}),
  };
  const updated = await tx.agent.update({
    where: liveAgentWhere({ id: input.routerAgentId }),
    data,
    select: { levelRules: true, gateKinds: true, spotCheckRates: true, loopStages: true },
  });
  const last = await tx.loopRulesVersion.findFirst({
    where: { routerAgentId: input.routerAgentId },
    orderBy: { number: "desc" },
    select: { number: true },
  });
  const number = (last?.number ?? 0) + 1;
  // The whole rule set as it now stands, so each version reads on its own.
  await tx.loopRulesVersion.create({
    data: {
      routerAgentId: input.routerAgentId,
      number,
      levelRules: (updated.levelRules ?? Prisma.DbNull) as Prisma.InputJsonValue,
      gateKinds: (updated.gateKinds ?? Prisma.DbNull) as Prisma.InputJsonValue,
      spotCheckRates: (updated.spotCheckRates ?? Prisma.DbNull) as Prisma.InputJsonValue,
      loopStages: (updated.loopStages ?? Prisma.DbNull) as Prisma.InputJsonValue,
      via: input.via,
      createdById: viewer.principalId,
    },
  });
  return { version: number };
}

/**
 * Saves a router's loop rules and their version in one Serializable transaction (see saveLoopRulesIn), then refreshes
 * the router's level memory under the new rules (agent-levels.ts refreshLevelMemoryForRouter; best effort). A caller
 * of saveLoopRulesIn inside its own transaction refreshes after it commits.
 */
export async function saveLoopRules(db: PrismaClient, input: SaveLoopRulesInput): Promise<{ version: number }> {
  const saved = await db.$transaction((tx) => saveLoopRulesIn(tx, input), {
    isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
  });
  // Loaded here: agent-levels reads the rules through this module.
  const { refreshLevelMemoryForRouter } = await import("../documents/agent-levels.js");
  await refreshLevelMemoryForRouter(db, input.routerAgentId);
  return saved;
}
