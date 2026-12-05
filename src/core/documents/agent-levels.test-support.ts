/**
 * Shared fixture for the agent levels and gate tiers database tests (#721 §11): a router with level rules and gate
 * kinds, a writer and two judging agents in its run tree, and gate sets of the router's loop whose documents are in
 * review with a named reviewer. Every id carries a random suffix; `cleanup` removes what it made.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "#prisma";
import type { Viewer } from "./access.js";
import { submitForReview } from "./review.js";
import { createDocument } from "./service.js";
import { saveLoopRules, type GateKindRule, type LevelRule } from "../review-routing/loop-rules.js";

export const testCipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

export const DEFAULT_RULES: LevelRule[] = [
  { level: 1, minCalls: 2, minAgreement: 0.5, maxSeriousMisses: 1, windowDays: 30 },
  { level: 2, minCalls: 3, minAgreement: 0.9, maxSeriousMisses: 0, windowDays: 30 },
];

export interface LevelsFixture {
  s: string;
  owner: string;
  ann: string;
  bob: string;
  router: string;
  router2: string;
  writer: string;
  judge: string;
  judge2: string;
  routerRun: string;
  router2Run: string;
  writerRun: string;
  judgeRun: string;
  judge2Run: string;
  asOwner: Viewer & { kind: "principal" };
  asAnn: Viewer & { kind: "principal" };
  asJudge: Viewer & { kind: "agent" };
  asJudge2: Viewer & { kind: "agent" };
  asRouter: Viewer & { kind: "agent" };
  asWriter: Viewer & { kind: "agent" };
  /** A gate set of the router's loop (made by the writer's run under the router). */
  gateSet(data?: { kind?: string | null; tier?: number | null; router?: "router" | "router2" }): Promise<string>;
  /** A document of the set by the writer, submitted to ann (and the owner, unless only ann), readable by both judges. */
  gateDoc(setId: string, data?: { option?: string; reviewers?: string[] }): Promise<string>;
  setRules(
    data: { levelRules?: unknown; gateKinds?: Record<string, GateKindRule> | null; spotCheckRates?: unknown },
    router?: string,
  ): Promise<void>;
  cleanup(): Promise<void>;
}

export async function levelsFixture(db: PrismaClient, prefix: string): Promise<LevelsFixture> {
  const s = `${prefix}-${randomUUID().slice(0, 8)}`;
  const owner = `${s}-owner`;
  const ann = `${s}-ann`;
  const bob = `${s}-bob`;
  for (const id of [owner, ann, bob]) await db.principal.create({ data: { id, subject: id } });
  const setting = { access: "write", reviewers: [ann], finalApproverId: null, maxNewPerRun: 20, plans: [] };
  const agentIds = {
    router: `${s}-router`,
    router2: `${s}-router2`,
    writer: `${s}-writer`,
    judge: `${s}-judge`,
    judge2: `${s}-judge2`,
  };
  for (const [role, id] of Object.entries(agentIds)) {
    const router = role === "router" || role === "router2";
    await db.agent.create({
      data: {
        id,
        name: id,
        systemPrompt: "p",
        model: "m",
        budgetUsd: 1,
        ownerId: owner,
        router,
        ...(router ? { description: "routes work", memoryEnabled: true } : {}),
        documentTools: setting,
      },
    });
  }
  const routerRun = (await db.run.create({ data: { agentId: agentIds.router, status: "succeeded" } })).id;
  const router2Run = (await db.run.create({ data: { agentId: agentIds.router2, status: "succeeded" } })).id;
  const writerRun = (
    await db.run.create({ data: { agentId: agentIds.writer, parentRunId: routerRun, status: "succeeded" } })
  ).id;
  const judgeRun = (
    await db.run.create({ data: { agentId: agentIds.judge, parentRunId: routerRun, status: "succeeded" } })
  ).id;
  const judge2Run = (
    await db.run.create({ data: { agentId: agentIds.judge2, parentRunId: routerRun, status: "succeeded" } })
  ).id;
  const asOwner = { kind: "principal" as const, principalId: owner };
  const fx: LevelsFixture = {
    s,
    owner,
    ann,
    bob,
    ...agentIds,
    routerRun,
    router2Run,
    writerRun,
    judgeRun,
    judge2Run,
    asOwner,
    asAnn: { kind: "principal", principalId: ann },
    asJudge: { kind: "agent", agentId: agentIds.judge, runId: judgeRun },
    asJudge2: { kind: "agent", agentId: agentIds.judge2, runId: judge2Run },
    asRouter: { kind: "agent", agentId: agentIds.router, runId: routerRun },
    asWriter: { kind: "agent", agentId: agentIds.writer, runId: writerRun },
    async gateSet(data = {}) {
      const routerId = data.router === "router2" ? agentIds.router2 : agentIds.router;
      const set = await db.documentSet.create({
        data: {
          agentId: agentIds.writer,
          ownerId: owner,
          name: `set-${randomUUID().slice(0, 8)}`,
          createdByRunId: writerRun,
          routerAgentId: routerId,
          gate: true,
          gateKind: data.kind === undefined ? "design" : data.kind,
          gateTier: data.tier === undefined ? 1 : data.tier,
        },
      });
      return set.id;
    },
    async gateDoc(setId, data = {}) {
      const { id } = await createDocument(db, testCipher, {
        ownerId: owner,
        title: "Design",
        markdown: "# Design\n\nThe plan.",
        agentId: agentIds.writer,
        via: "agent",
        runId: writerRun,
        setId,
        ...(data.option ? { option: data.option } : {}),
      });
      await submitForReview(db, testCipher, { documentId: id, viewer: asOwner, reviewers: data.reviewers ?? [ann] });
      for (const runId of [judgeRun, judge2Run]) await db.runDocumentGrant.create({ data: { runId, documentId: id } });
      return id;
    },
    async setRules(data, router = agentIds.router) {
      await saveLoopRules(db, { routerAgentId: router, viewer: asOwner, via: "update", ...data });
    },
    async cleanup() {
      const ids = Object.values(agentIds);
      await db.document.deleteMany({ where: { ownerId: owner } });
      await db.documentSet.deleteMany({ where: { agentId: { in: ids } } });
      await db.reviewJob.deleteMany({ where: { routerAgentId: { in: ids } } });
      await db.gateRecommendation.deleteMany({ where: { agentId: { in: ids } } });
      await db.agentMemory.deleteMany({ where: { agentId: { in: ids } } });
      await db.run.deleteMany({ where: { agentId: { in: ids }, parentRunId: { not: null } } });
      await db.run.deleteMany({ where: { agentId: { in: ids } } });
      await db.agent.deleteMany({ where: { id: { in: ids } } });
      await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [owner, ann, bob] } } });
      await db.principal.deleteMany({ where: { id: { in: [owner, ann, bob] } } });
    },
  };
  return fx;
}

/** The error a promise rejects with (fails the test when it resolves). */
export async function rejection(p: Promise<unknown>): Promise<Error> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(err instanceof Error)) throw new Error("expected a rejection");
  return err;
}
