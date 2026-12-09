/**
 * Run failed against real PostgreSQL (#721, design §5): the latest run that worked on a set (wrote one of its
 * versions, created it, or was a router run for a job on it) decides; a router run on another set does not count;
 * a refusal for parked work never raises the flag. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal, RunStatus } from "#prisma";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { runFailed } from "./run-failed.js";

describe.skipIf(!process.env.DATABASE_URL)("run failed (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  let owner: Principal;
  let writer: string;
  let router: string;
  let clock = Date.now() - 3_600_000;
  const sets: string[] = [];

  const run = async (agentId: string, status: RunStatus, error?: string) =>
    (
      await db.run.create({
        data: { agentId, status, ...(error ? { error } : {}), startedAt: new Date((clock += 1000)) },
      })
    ).id;
  const nativeSet = async (createdByRunId?: string) => {
    const set = await db.documentSet.create({
      data: {
        agentId: writer,
        ownerId: owner.id,
        routerAgentId: router,
        name: `rf-${s}-${sets.length}`,
        createdByRunId,
      },
    });
    sets.push(set.id);
    return set.id;
  };
  const docWrittenBy = async (setId: string, runId: string) =>
    (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "D",
        markdown: "# D\n",
        agentId: writer,
        setId,
        runId,
      })
    ).id;
  const flag = async (setId: string) => (await runFailed(db, [setId])).get(setId);

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `rf-owner-${s}` } });
    writer = `rf-writer-${s}`;
    router = `rf-router-${s}`;
    for (const id of [writer, router]) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id, router: id === router },
      });
    }
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.principal.deleteMany({ where: { id: owner.id } });
    await db.$disconnect();
  });

  it("latest_candidate_decides_and_a_later_success_clears", async () => {
    const failed = await run(writer, "failed");
    const setId = await nativeSet(failed);
    expect(await flag(setId)).toEqual({ runId: failed, agentId: writer, status: "failed" });
    const fixed = await run(writer, "succeeded");
    await docWrittenBy(setId, fixed);
    expect(await flag(setId)).toBeNull();
    const running = await run(router, "running");
    await db.reviewJob.create({
      data: { reviewEventId: `rf-${s}-r`, setId, routerAgentId: router, routerRunId: running },
    });
    expect(await flag(setId)).toBeNull();
  });

  it("later_router_run_elsewhere_does_not_hide_failure", async () => {
    const failed = await run(writer, "budget_exhausted");
    const setId = await nativeSet();
    await docWrittenBy(setId, failed);
    const other = await nativeSet();
    const ok = await run(router, "succeeded");
    await db.reviewJob.create({
      data: { reviewEventId: `rf-${s}-o`, setId: other, routerAgentId: router, routerRunId: ok },
    });
    expect(await flag(setId)).toMatchObject({ runId: failed, status: "budget_exhausted" });
    expect(await flag(other)).toBeNull();
  });

  it("a_failed_router_run_for_a_job_on_the_set_flags", async () => {
    const setId = await nativeSet();
    const ok = await run(writer, "succeeded");
    await docWrittenBy(setId, ok);
    const lost = await run(router, "lost");
    await db.reviewJob.create({
      data: { reviewEventId: `rf-${s}-l`, setId, routerAgentId: router, routerRunId: lost },
    });
    expect(await flag(setId)).toEqual({ runId: lost, agentId: router, status: "lost" });
  });

  it("cancelled_run_flags", async () => {
    const cancelled = await run(writer, "cancelled");
    const setId = await nativeSet(cancelled);
    expect(await flag(setId)).toMatchObject({ runId: cancelled, status: "cancelled" });
  });

  it("work_parked_refusal_does_not_flag", async () => {
    const refused = await run(writer, "refused", "work_parked");
    const setId = await nativeSet(refused);
    expect(await flag(setId)).toBeNull();
    // Any other refusal does.
    const other = await run(writer, "refused", "budget_exceeded");
    const second = await nativeSet(other);
    expect(await flag(second)).toMatchObject({ runId: other, status: "refused" });
  });

  it("sets_without_candidates_are_null", async () => {
    const setId = await nativeSet();
    const result = await runFailed(db, [setId]);
    expect(result.get(setId)).toBeNull();
    expect((await runFailed(db, [])).size).toBe(0);
  });
});
