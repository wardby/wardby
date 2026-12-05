/**
 * Agent levels (#721 §11). A level measures judgment: how well an agent's calls on gate documents match the decisions
 * people made, per agent, per loop (router) and per gate kind. Wardby computes it from stored facts every time it is
 * needed; it is never stored as truth, never read from memory, and nothing an agent writes raises it.
 *
 * The record, inside a window of days:
 *   - calls: the agent's recommendations (GateRecommendation) on versions a person has since decided;
 *   - agreements: the call matched that decision (accept ↔ approve or choose; decline ↔ reject, by a person or by a
 *     choice; changes ↔ changes requested). A person's reopen of an approved version is their final word against it:
 *     a decline or changes call agrees with it;
 *   - serious misses: an accept call on a version a person declined (by a person, not by a choice) or reopened, and a
 *     person's reopen of a version the agent accepted itself (agent_accepted);
 *   - excluded: versions that were force approved or agent accepted (no independent decision), plan documents,
 *     decisions by the agent's own owner when another reviewer was named, and calls made (or last replaced) after a
 *     person's first decision on that version.
 * Level = the highest rule whose calls, agreement and serious misses are met; 0 otherwise, and 0 with no rules.
 *
 * Ids and numbers only. refreshLevelMemory logs ids and error names only.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { liveAgentWhere } from "../live-agent.js";
import { PostgresAgentMemory } from "../../providers/memory/postgres.js";
import { MEMORY_KEY_MAX_BYTES } from "../../providers/memory/types.js";
import { loadLoopRules, type LevelRule } from "../review-routing/loop-rules.js";
import { gateOfDocument, wroteInSet } from "./gate-recommendations.js";

const log = logger.child({ module: "agent-levels" });

export interface AgentRecord {
  calls: number;
  agreements: number;
  seriousMisses: number;
}

/** What a level was decided on: numbers and a gate kind (a name the router's owner declared), never text. */
export interface LevelEvidence {
  gateKind: string;
  level: number;
  calls: number;
  /** agreements ÷ calls, 0-1, to 4 places; 0 with no calls. */
  agreement: number;
  seriousMisses: number;
  windowDays: number;
  /** The router's LoopRulesVersion the rules came from; 0 when never saved. */
  rulesVersion: number;
}

const DAY_MS = 86_400_000;

export const agreementOf = (r: AgentRecord): number =>
  r.calls === 0 ? 0 : Math.round((r.agreements / r.calls) * 10_000) / 10_000;

const meets = (rule: LevelRule, r: AgentRecord) =>
  r.calls >= rule.minCalls && agreementOf(r) >= rule.minAgreement && r.seriousMisses <= rule.maxSeriousMisses;

/** The highest rule met (rules are parsed: strictly increasing levels); 0 when none is. Pure. */
export function levelFor(rules: LevelRule[], recordFor: (windowDays: number) => AgentRecord): number {
  return highestRule(rules, recordFor)?.level ?? 0;
}

function highestRule(rules: LevelRule[], recordFor: (windowDays: number) => AgentRecord): LevelRule | null {
  let best: LevelRule | null = null;
  for (const rule of rules)
    if (meets(rule, recordFor(rule.windowDays)) && (!best || rule.level > best.level)) best = rule;
  return best;
}

type LevelDb = Pick<
  Prisma.TransactionClient,
  "gateRecommendation" | "document" | "documentReviewEvent" | "agent" | "run" | "documentVersion" | "teamMember"
>;

type Decision = "accept" | "decline" | "changes" | "reopened";

/** The agent's record for one loop and gate kind inside the window ending `now`. */
export async function agentRecord(
  db: LevelDb,
  input: { agentId: string; routerAgentId: string; gateKind: string; windowDays: number; now: Date },
): Promise<AgentRecord> {
  const since = new Date(input.now.getTime() - input.windowDays * DAY_MS);
  const recs = await db.gateRecommendation.findMany({
    where: {
      agentId: input.agentId,
      routerAgentId: input.routerAgentId,
      gateKind: input.gateKind,
      createdAt: { gte: since, lte: input.now },
    },
    select: { documentId: true, versionNumber: true, verdict: true, createdAt: true },
  });
  const out: AgentRecord = { calls: 0, agreements: 0, seriousMisses: 0 };
  if (recs.length === 0) return out;
  const docIds = [...new Set(recs.map((r) => r.documentId))];
  const [agent, docs, events] = await Promise.all([
    db.agent.findFirst({ where: liveAgentWhere({ id: input.agentId }), select: { ownerId: true } }),
    db.document.findMany({
      where: { id: { in: docIds } },
      select: {
        id: true,
        setId: true,
        planSetId: true,
        reviewers: { select: { principalId: true, guestId: true } },
      },
    }),
    db.documentReviewEvent.findMany({
      where: {
        documentId: { in: docIds },
        kind: { in: ["approved", "changes_requested", "rejected", "reopened", "force_approved", "agent_accepted"] },
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        documentId: true,
        kind: true,
        versionNumber: true,
        fromState: true,
        actorPrincipalId: true,
        actorGuestId: true,
        actorRunId: true,
        declinedBy: true,
        createdAt: true,
      },
    }),
  ]);
  // Which agent_accepted events this agent made: their runs, read once.
  const acceptRunIds = [
    ...new Set(events.flatMap((e) => (e.kind === "agent_accepted" && e.actorRunId ? [e.actorRunId] : []))),
  ];
  const mineRuns = new Set(
    acceptRunIds.length
      ? (
          await db.run.findMany({
            where: { id: { in: acceptRunIds }, agentId: input.agentId },
            select: { id: true },
          })
        ).map((r) => r.id)
      : [],
  );
  const docById = new Map(docs.map((d) => [d.id, d]));
  const eventsOf = new Map<string, typeof events>();
  for (const e of events) eventsOf.set(e.documentId, [...(eventsOf.get(e.documentId) ?? []), e]);
  // The agent's owner, and every member of it when the owner is a team: any of them deciding is the owner deciding.
  const ownerId = agent?.ownerId ?? null;
  const owners = new Set<string>(ownerId ? [ownerId] : []);
  if (ownerId) {
    const members = await db.teamMember.findMany({
      where: { team: { principalId: ownerId } },
      select: { principalId: true },
    });
    for (const m of members) owners.add(m.principalId);
  }
  // Sets the agent wrote in: a call there is never counted (doc_recommend_gate refuses one; this holds for any older).
  const ownWork = new Set<string>();
  for (const setId of new Set(docs.flatMap((d) => (d.setId ? [d.setId] : [])))) {
    if (await wroteInSet(db, input.agentId, setId)) ownWork.add(setId);
  }

  for (const rec of recs) {
    const doc = docById.get(rec.documentId);
    if (!doc || doc.planSetId !== null || (doc.setId !== null && ownWork.has(doc.setId))) continue;
    const evs = eventsOf.get(rec.documentId) ?? [];
    const v = rec.versionNumber;
    const person = (e: (typeof evs)[number]) =>
      e.actorRunId === null && (e.actorPrincipalId !== null || e.actorGuestId !== null);
    // A person's reopen of version v writes v+1: the reopened event names the new version.
    const reopenedFromApproved = evs.filter(
      (e) => e.kind === "reopened" && e.versionNumber === v + 1 && e.fromState === "approved" && person(e),
    );
    const accepted = evs.find((e) => e.kind === "agent_accepted" && e.versionNumber === v);
    if (accepted) {
      // A version an agent closed is no person's decision; only a person's reopen of it counts, against the agent
      // that closed it.
      if (accepted.actorRunId && mineRuns.has(accepted.actorRunId) && reopenedFromApproved.length > 0) {
        out.seriousMisses += 1;
      }
      continue;
    }
    if (evs.some((e) => e.kind === "force_approved" && e.versionNumber === v)) continue;
    const decisions = evs.filter(
      (e) =>
        person(e) &&
        // A stage close (declinedBy "stage") closes work the loop moved past: no judgement of the document.
        !(e.kind === "rejected" && e.declinedBy === "stage") &&
        ((["approved", "changes_requested", "rejected"].includes(e.kind) && e.versionNumber === v) ||
          reopenedFromApproved.includes(e)),
    );
    const last = decisions[decisions.length - 1];
    if (!last) continue;
    // A call counts only when it came before any person's decision on that version: a call made after a reviewer's
    // verdict (another reviewer still to decide) could copy it.
    if (decisions[0].createdAt.getTime() <= rec.createdAt.getTime()) continue;
    // The agent's own owner deciding where someone else was asked is no independent judgment.
    const othersNamed = doc.reviewers.some(
      (r) => r.guestId !== null || (r.principalId !== null && !owners.has(r.principalId)),
    );
    if (last.actorPrincipalId !== null && owners.has(last.actorPrincipalId) && othersNamed) continue;
    const decision: Decision =
      last.kind === "approved"
        ? "accept"
        : last.kind === "rejected"
          ? "decline"
          : last.kind === "changes_requested"
            ? "changes"
            : "reopened";
    out.calls += 1;
    const agrees =
      decision === "reopened" ? rec.verdict === "decline" || rec.verdict === "changes" : rec.verdict === decision;
    if (agrees) out.agreements += 1;
    // §11 names a person's decline: a decline by choice (another option of the group was chosen) says nothing about
    // this one's quality, so it counts toward agreement but is never a serious miss.
    const personDecline = decision === "decline" && last.declinedBy !== "choice";
    if (rec.verdict === "accept" && (personDecline || decision === "reopened")) out.seriousMisses += 1;
  }
  return out;
}

/** The agent's level for one loop and gate kind now, with the evidence it was decided on. */
export async function agentLevel(
  db: LevelDb & Pick<Prisma.TransactionClient, "loopRulesVersion">,
  input: { agentId: string; routerAgentId: string; gateKind: string; now: Date },
): Promise<{ level: number; evidence: LevelEvidence }> {
  const rules = await loadLoopRules(db, input.routerAgentId);
  const records = new Map<number, AgentRecord>();
  for (const w of new Set(rules.levelRules.map((r) => r.windowDays))) {
    records.set(w, await agentRecord(db, { ...input, windowDays: w }));
  }
  const recordFor = (w: number) => records.get(w) ?? { calls: 0, agreements: 0, seriousMisses: 0 };
  const best = highestRule(rules.levelRules, recordFor);
  // The evidence of the rule that gave the level; with none met, of the first rule's window.
  const windowDays = best?.windowDays ?? rules.levelRules[0]?.windowDays ?? 0;
  const record = recordFor(windowDays);
  return {
    level: best?.level ?? 0,
    evidence: {
      gateKind: input.gateKind,
      level: best?.level ?? 0,
      calls: record.calls,
      agreement: agreementOf(record),
      seriousMisses: record.seriousMisses,
      windowDays,
      rulesVersion: rules.version,
    },
  };
}

/** The memory entry's key for one agent and gate kind, under the reserved `wardby/` prefix. */
export const levelMemoryKey = (agentName: string, gateKind: string) => `wardby/level/${agentName}/${gateKind}`;

/** The memory entry's text: numbers, the gate kind and the rules version only. */
export function levelMemoryText(e: LevelEvidence): string {
  const pct = Math.round(e.agreement * 100);
  return `level ${e.level} for ${e.gateKind} (${e.calls} calls, ${pct}% agreement, ${e.seriousMisses} serious misses in ${e.windowDays} days; rules v${e.rulesVersion})`;
}

/**
 * After an event that changes a record, writes the router's memory entries `wardby/level/<agent name>/<gate kind>`
 * for each agent and each gate kind the router's owner declared, when the router has memory enabled. Best effort:
 * never throws; a failure logs ids and the error name only. The gate never reads these entries.
 */
export async function refreshLevelMemory(
  db: PrismaClient,
  input: { routerAgentId: string; agentIds: string[]; gateKinds?: string[] },
): Promise<void> {
  try {
    if (input.agentIds.length === 0) return;
    const router = await db.agent.findUnique({
      where: liveAgentWhere({ id: input.routerAgentId }),
      select: { memoryEnabled: true },
    });
    if (!router?.memoryEnabled) return;
    const rules = await loadLoopRules(db, input.routerAgentId);
    // Only declared kinds; of those, only the ones asked for when the caller names them.
    const kinds = Object.keys(rules.gateKinds).filter((k) => !input.gateKinds || input.gateKinds.includes(k));
    if (kinds.length === 0) return;
    const agents = await db.agent.findMany({
      where: liveAgentWhere({ id: { in: [...new Set(input.agentIds)] } }),
      select: { id: true, name: true },
    });
    const memory = new PostgresAgentMemory(db);
    const now = new Date();
    for (const agent of agents) {
      for (const gateKind of kinds) {
        const key = levelMemoryKey(agent.name, gateKind);
        if (Buffer.byteLength(key, "utf8") > MEMORY_KEY_MAX_BYTES) continue;
        const { evidence } = await agentLevel(db, {
          agentId: agent.id,
          routerAgentId: input.routerAgentId,
          gateKind,
          now,
        });
        await memory.set(input.routerAgentId, key, levelMemoryText(evidence));
      }
    }
  } catch (err) {
    log.warn(
      { routerAgentId: input.routerAgentId, errorName: err instanceof Error ? err.name : typeof err },
      "level memory refresh failed",
    );
  }
}

/**
 * After a router's owner saves its loop rules (levels, gate kinds or rates changed): refreshes the router's level
 * memory for every agent with a call in its loop and every gate kind it now declares, as a review action refreshes it
 * per kind. Best effort, like refreshLevelMemory.
 */
export async function refreshLevelMemoryForRouter(db: PrismaClient, routerAgentId: string): Promise<void> {
  try {
    const calls = await db.gateRecommendation.findMany({
      where: { routerAgentId },
      distinct: ["agentId"],
      select: { agentId: true },
    });
    await refreshLevelMemory(db, { routerAgentId, agentIds: calls.map((c) => c.agentId) });
  } catch (err) {
    log.warn({ routerAgentId, errorName: err instanceof Error ? err.name : typeof err }, "level memory refresh failed");
  }
}

/**
 * After a review action on a document of a gate set (a person's decision may have changed a record): refreshes the
 * router's level memory, for the document's gate kind only, for every agent with a call on the document. Best effort, like refreshLevelMemory; a
 * document outside a gate set with a kind costs one read.
 */
export async function refreshLevelMemoryForDocument(db: PrismaClient, documentId: string): Promise<void> {
  try {
    const gate = await gateOfDocument(db, documentId);
    if (!gate) return;
    const calls = await db.gateRecommendation.findMany({
      where: { documentId },
      distinct: ["agentId"],
      select: { agentId: true },
    });
    await refreshLevelMemory(db, {
      routerAgentId: gate.routerAgentId,
      agentIds: calls.map((c) => c.agentId),
      gateKinds: [gate.gateKind],
    });
  } catch (err) {
    log.warn({ documentId, errorName: err instanceof Error ? err.name : typeof err }, "level memory refresh failed");
  }
}
