/**
 * Resume stage against real PostgreSQL (#721, design §5): a person with execute access on the failed run's agent
 * starts that agent again with the same task and exactly the same document grants; a routed start counts against
 * its job; parked work, a set with nothing failed and callers without access are refused. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import { createDocument } from "../documents/service.js";
import { principalGranteeKey } from "../grants.js";
import type { StartRouterRunDeps } from "../review-routing/start.js";
import { resumeStage } from "./resume-stage.js";
import { setWorkState } from "./work-state.js";

describe.skipIf(!process.env.DATABASE_URL)("resume stage (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const executor = { async start() {}, async stop() {} };
  const deps = { db, executor, cipher } as unknown as StartRouterRunDeps;
  const s = randomUUID().slice(0, 8);
  let owner: Principal;
  let reader: Principal;
  let stranger: Principal;
  let writer: string;
  let router: string;
  let clock = Date.now() - 3_600_000;
  const sets: string[] = [];
  const person = (id = owner.id): Viewer => ({ kind: "principal", principalId: id });

  const nativeSet = async (createdByRunId?: string) => {
    const set = await db.documentSet.create({
      data: {
        agentId: writer,
        ownerId: owner.id,
        routerAgentId: router,
        name: `rs-${s}-${sets.length}`,
        createdByRunId,
      },
    });
    sets.push(set.id);
    return set.id;
  };
  const doc = async (setId: string, title = "D") =>
    (await createDocument(db, cipher, { ownerId: owner.id, title, markdown: `# ${title}\n`, agentId: writer, setId }))
      .id;
  const failedRun = (agentId: string, taskOverride: string | null) =>
    db.run.create({
      data: { agentId, status: "failed", taskOverride, trigger: "review_action", startedAt: new Date((clock += 1000)) },
    });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `rs-owner-${s}` } });
    reader = await db.principal.create({ data: { subject: `rs-reader-${s}` } });
    stranger = await db.principal.create({ data: { subject: `rs-stranger-${s}` } });
    writer = `rs-writer-${s}`;
    router = `rs-router-${s}`;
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
    await db.resourceGrant.deleteMany({
      where: { granteeKind: "principal", granteePrincipalId: reader.id, granteeKey: principalGranteeKey(reader.id) },
    });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, reader.id, stranger.id] } } });
    await db.$disconnect();
  });

  it("resume_starts_same_agent_task_grants", async () => {
    const failed = await failedRun(writer, "Draft the spec");
    const setId = await nativeSet(failed.id);
    const a = await doc(setId, "A");
    const b = await doc(setId, "B");
    const unrelated = await doc(setId, "C");
    await db.runDocumentGrant.createMany({ data: [a, b].map((documentId) => ({ runId: failed.id, documentId })) });
    const result = await resumeStage(db, deps, { setId, viewer: person() });
    expect(result).toHaveProperty("runId");
    const started = await db.run.findUniqueOrThrow({ where: { id: (result as { runId: string }).runId } });
    expect(started).toMatchObject({ agentId: writer, taskOverride: "Draft the spec", triggeredById: owner.id });
    const grants = await db.runDocumentGrant.findMany({ where: { runId: started.id } });
    expect(grants.map((g) => g.documentId).sort()).toEqual([a, b].sort());
    expect(grants.map((g) => g.documentId)).not.toContain(unrelated);
    // The new run is the latest: nothing is failed any more.
    // A second click while the first run is still going.
    await expect(resumeStage(db, deps, { setId, viewer: person() })).rejects.toThrow("resume_in_progress");
  });

  it("a_routed_run_is_counted_against_its_job", async () => {
    const failed = await failedRun(router, "Review action: submitted");
    const setId = await nativeSet();
    const a = await doc(setId);
    await db.runDocumentGrant.create({ data: { runId: failed.id, documentId: a } });
    const job = await db.reviewJob.create({
      data: { reviewEventId: `rs-${s}-j`, setId, routerAgentId: router, routerRunId: failed.id, outcome: "started" },
    });
    const result = await resumeStage(db, deps, { setId, viewer: person() });
    expect(result).toHaveProperty("runId");
    const after = await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(after.startsUsed).toBe(1);
    expect(after.routerRunId).toBe((result as { runId: string }).runId);
    const grants = await db.runDocumentGrant.findMany({ where: { runId: (result as { runId: string }).runId } });
    expect(grants.map((g) => g.documentId)).toEqual([a]);
  });

  it("a_routed_resume_past_the_limit_is_refused", async () => {
    const failed = await failedRun(router, "Review action: limit");
    const setId = await nativeSet();
    await doc(setId);
    const agent = await db.agent.findUniqueOrThrow({ where: { id: router }, select: { maxStartsPerDecision: true } });
    const job = await db.reviewJob.create({
      data: {
        reviewEventId: `rs-${s}-k`,
        setId,
        routerAgentId: router,
        routerRunId: failed.id,
        startsUsed: agent.maxStartsPerDecision,
      },
    });
    const before = await db.run.count({ where: { agentId: router } });
    expect(await resumeStage(db, deps, { setId, viewer: person() })).toEqual({ refused: "review_route_limit" });
    expect(await db.run.count({ where: { agentId: router } })).toBe(before);
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).routerRunId).toBe(failed.id);
  });

  it("resume_refused_when_parked", async () => {
    const failed = await failedRun(writer, "t-parked");
    const setId = await nativeSet(failed.id);
    await doc(setId);
    await setWorkState(db, cipher, { target: { setId }, state: "parked", reason: "hold", viewer: person() });
    const before = await db.run.count({ where: { agentId: writer } });
    await expect(resumeStage(db, deps, { setId, viewer: person() })).rejects.toThrow("work_parked");
    expect(await db.run.count({ where: { agentId: writer } })).toBe(before);
    expect(failed.id).toBeTruthy();
  });

  it("refused_when_nothing_failed", async () => {
    const setId = await nativeSet();
    await doc(setId);
    await expect(resumeStage(db, deps, { setId, viewer: person() })).rejects.toThrow("resume_nothing_failed");
  });

  it("needs_execute_on_the_agent_and_never_an_agent", async () => {
    const failed = await failedRun(writer, "t-access");
    const setId = await nativeSet(failed.id);
    const a = await doc(setId);
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: a,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: principalGranteeKey(reader.id),
        level: "write",
      },
    });
    // Reads the work, cannot run the agent.
    await expect(resumeStage(db, deps, { setId, viewer: person(reader.id) })).rejects.toThrow(
      "document_review_forbidden",
    );
    // Cannot read the work at all.
    await expect(resumeStage(db, deps, { setId, viewer: person(stranger.id) })).rejects.toThrow("document_not_found");
    await expect(
      resumeStage(db, deps, { setId, viewer: { kind: "agent", agentId: writer, runId: failed.id } }),
    ).rejects.toThrow("document_review_forbidden");
    // With execute on the agent, the same person may.
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: writer,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: principalGranteeKey(reader.id),
        level: "execute",
      },
    });
    expect(await resumeStage(db, deps, { setId, viewer: person(reader.id) })).toHaveProperty("runId");
  });

  it("a_resumer_who_cannot_read_a_granted_input_is_refused", async () => {
    const failed = await failedRun(writer, "t-input");
    const setId = await nativeSet(failed.id);
    const a = await doc(setId);
    const secretInput = (await createDocument(db, cipher, { ownerId: owner.id, title: "Private", markdown: "# P\n" }))
      .id;
    await db.runDocumentGrant.createMany({
      data: [a, secretInput].map((documentId) => ({ runId: failed.id, documentId })),
    });
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: a,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: principalGranteeKey(reader.id),
        level: "read",
      },
    });
    await db.resourceGrant.deleteMany({
      where: { resourceType: "agent", resourceId: writer, granteeKey: principalGranteeKey(reader.id) },
    });
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: writer,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: principalGranteeKey(reader.id),
        level: "execute",
      },
    });
    const before = await db.run.count({ where: { agentId: writer } });
    await expect(resumeStage(db, deps, { setId, viewer: person(reader.id) })).rejects.toThrow("document_access_denied");
    expect(await db.run.count({ where: { agentId: writer } })).toBe(before);
  });

  it("two_resumes_on_a_routed_set_leave_the_first_jobs_outcome", async () => {
    const failed = await failedRun(router, "Review action: routed twice");
    const setId = await nativeSet();
    const a = await doc(setId);
    await db.runDocumentGrant.create({ data: { runId: failed.id, documentId: a } });
    const job = await db.reviewJob.create({
      data: { reviewEventId: `rs-${s}-d`, setId, routerAgentId: router, routerRunId: failed.id, outcome: "started" },
    });
    const first = await resumeStage(db, deps, { setId, viewer: person() });
    expect(first).toHaveProperty("runId");
    await expect(resumeStage(db, deps, { setId, viewer: person() })).rejects.toThrow(
      /resume_(in_progress|nothing_failed)/,
    );
    expect(await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      outcome: "started",
      routerRunId: (first as { runId: string }).runId,
      startsUsed: 1,
    });
  });

  it("a_coding_agents_run_is_not_resumed", async () => {
    const coder = `rs-coder-${s}`;
    await db.agent.create({
      data: { id: coder, name: coder, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id, kind: "coding" },
    });
    try {
      const failed = await failedRun(coder, null);
      const setId = await nativeSet(failed.id);
      await doc(setId);
      await expect(resumeStage(db, deps, { setId, viewer: person() })).rejects.toThrow("resume_coding_unsupported");
    } finally {
      await db.run.deleteMany({ where: { agentId: coder } });
      await db.documentSet.deleteMany({ where: { name: { startsWith: `rs-${s}-` } } });
      await db.agent.deleteMany({ where: { id: coder } });
    }
  });
});
