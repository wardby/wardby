/**
 * Resume stage against real PostgreSQL (#721, design §5): a person with execute access on the failed run's agent
 * starts that agent again with the same task and exactly the same document grants; a routed start counts against
 * its job; parked work, a set with nothing failed and callers without access are refused. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { dispatchRun } from "../dispatch.js";
import { createPlanSetFixture } from "../plans/build.test-support.js";
import { createRepoAccessGate } from "../repo-access.js";
import type { Executor } from "../../providers/executor/types.js";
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

  describe("coding runs", () => {
    const CODER = `rs-coder-${s}-`;
    const MAIN_SHA = "d".repeat(40);
    // A fake token in a request: resume carries it as the run's own request and writes it nowhere else.
    const FAKE_TOKEN = "ghs_FAKEresumeToken0123456789abcdefAB";
    let n = 0;
    const gate = createRepoAccessGate({ db: {} as never, hosts: {}, trustedAccounts: async () => new Set(["acme"]) });
    const executor: Executor = {
      start: vi.fn(async () => {}),
      async stop() {},
      authorizeCodingRepository: (input) => gate.authorizeUse(input),
      readCodingRepositoryFile: async () => null,
      resolveCodingRepositoryRef: async ({ ref }) => (ref === "main" ? MAIN_SHA : null),
    };
    const dispatch = vi.fn((options: Parameters<typeof dispatchRun>[0]) => dispatchRun(options));
    const codingDeps = { db, executor, cipher, dispatch } as unknown as StartRouterRunDeps;

    /** A coding agent of `provider` on its own repository, with one read link `upstream` (ref main) in its set. */
    const coder = async (
      provider: "codex" | "claude-code" = "codex",
      profile: object = {},
      repository = `acme/rs-${s}-${++n}`,
    ) => {
      const id = `${CODER}${++n}`;
      await db.agent.create({
        data: {
          id,
          name: id,
          systemPrompt: "Code things.",
          model: provider === "codex" ? "gpt-5.6-luna" : "claude-haiku-4-5",
          budgetUsd: 2,
          kind: "coding",
          ownerId: owner.id,
          codingProfile: {
            create: { provider, repository, defaultTask: "Default.", protectedPaths: [], ...profile },
          },
        },
      });
      await db.agentRepository.create({
        data: {
          agentId: id,
          name: "upstream",
          provider: "github",
          repository: `acme/up-${s}-${n}`,
          access: "read",
          ref: "main",
          inDefaultSet: true,
          authorizedVia: "admin",
        },
      });
      return { id, repository };
    };
    /** The failed run F: dispatched for real, then failed, as the set's creating run. */
    const failedCodingRun = async (agentId: string, options: Partial<Parameters<typeof dispatchRun>[0]> = {}) => {
      const started = await dispatchRun({ db, executor, agentId, secretCipher: cipher, ...options });
      const runId = started!.run.id;
      await db.run.update({ where: { id: runId }, data: { status: "failed", finishedAt: new Date() } });
      const setId = await nativeSet(runId);
      await doc(setId);
      return { runId, setId };
    };
    const openedPullRequest = (runId: string, repository: string) =>
      db.codingRun.update({
        where: { runId },
        data: {
          result: {
            schemaVersion: 1,
            outcome: "pull_request_opened",
            repository,
            baseRef: "main",
            headRef: `wardby/run-${runId}`,
            commitSha: "a".repeat(40),
            pullRequestUrl: `https://github.com/${repository}/pull/5`,
            pullRequestNumber: 5,
            summary: "Opened the PR",
            tests: [],
            usage: { tokensIn: 0, tokensOut: 0, costUsd: 0 },
          },
        },
      });
    const resumed = async (setId: string) => {
      const result = await resumeStage(db, codingDeps, { setId, viewer: person() });
      expect(result).toHaveProperty("runId");
      const runId = (result as { runId: string }).runId;
      return {
        run: await db.run.findUniqueOrThrow({ where: { id: runId } }),
        coding: await db.codingRun.findUniqueOrThrow({ where: { runId } }),
        rows: await db.codingRunRepository.findMany({ where: { runId }, orderBy: { position: "asc" } }),
        options: dispatch.mock.calls.at(-1)![0],
      };
    };
    const occurrences = (text: string, part: string) => text.split(part).length - 1;

    afterAll(async () => {
      await db.run.deleteMany({ where: { agentId: { startsWith: CODER } } });
      await db.document.deleteMany({ where: { planSet: { agentId: { startsWith: CODER } } } });
      await db.planSet.deleteMany({ where: { agentId: { startsWith: CODER } } });
      await db.documentSet.deleteMany({ where: { name: { startsWith: `rs-${s}-` } } });
      await db.agent.deleteMany({ where: { id: { startsWith: CODER } } });
      await db.workItem.deleteMany({ where: { provider: "jira", scopeKey: `RS${s.toUpperCase()}` } });
    });

    it("a_coding_run_that_opened_a_pull_request_is_continued_on_its_branch", async () => {
      const { id, repository } = await coder();
      const { runId, setId } = await failedCodingRun(id, { codingTask: "Fix the bug." });
      await openedPullRequest(runId, repository);
      const failed = await db.codingRun.findUniqueOrThrow({ where: { runId } });
      const next = await resumed(setId);
      expect(next.options).toMatchObject({ continuesCodingRunId: runId, codingTask: "Fix the bug." });
      expect(next.options).not.toHaveProperty("codingBaseRef");
      expect(next.options).not.toHaveProperty("codingRepositories");
      expect(next.coding).toMatchObject({ rootCodingRunId: runId, headRef: failed.headRef, request: "Fix the bug." });
      expect(next.run).toMatchObject({ agentId: id, triggeredById: owner.id, taskOverride: null });
    });

    it("a_coding_run_that_never_pushed_starts_fresh_from_its_recorded_inputs_with_plan_sections_once", async () => {
      const { id, repository } = await coder("codex", { planDocument: { store: "wardby", reviewers: [owner.id] } });
      const { runId, setId } = await failedCodingRun(id, {
        codingTask: `Write the plan. ${FAKE_TOKEN}`,
        codingBaseRef: "release",
        codingBranch: "my-feature",
        planNumber: 7,
        planTicket: 3,
      });
      const failed = await db.codingRun.findUniqueOrThrow({ where: { runId } });
      const failedRows = await db.codingRunRepository.findMany({ where: { runId } });
      expect(occurrences(failed.request!, "Write plan 7 as files")).toBe(1);
      const next = await resumed(setId);
      expect(next.options).toMatchObject({
        codingTask: `Write the plan. ${FAKE_TOKEN}`,
        codingRepository: repository,
        codingRepositories: ["upstream"],
        codingBaseRef: "release",
        codingBranch: "my-feature",
        planNumber: 7,
        planTicket: 3,
      });
      expect(next.options).not.toHaveProperty("continuesCodingRunId");
      expect(next.coding).toMatchObject({
        repository,
        baseRef: "release",
        headRef: "wardby/my-feature",
        planNumber: 7,
        planTicket: 3,
        rootCodingRunId: null,
      });
      // Plan sections exactly once: the same request as the failed run's.
      expect(next.coding.request).toBe(failed.request);
      expect(occurrences(next.coding.request!, "Write plan 7 as files")).toBe(1);
      const shape = (rows: typeof failedRows) => rows.map((r) => [r.name, r.access, r.requestedRef, r.repository]);
      expect(shape(next.rows)).toEqual(shape(failedRows));
      // The fake token stays in the run's own request: never in a refusal, error or the run row.
      expect(JSON.stringify(next.run)).not.toContain(FAKE_TOKEN);
    });

    it("a_failed_build_starts_again_from_the_same_plan_set_with_its_section_once", async () => {
      const repository = `acme/rs-build-${s}`;
      const planner = await coder("codex", { planDocument: { store: "wardby", reviewers: [owner.id] } }, repository);
      const builder = await coder("codex", { buildFromPlan: true }, repository);
      const { planSetId } = await createPlanSetFixture(db, {
        plannerId: planner.id,
        ownerId: owner.id,
        repository,
        number: 12,
        documents: [{ path: "plan.md", content: "# Plan\n\n## Tickets\n### Ticket 1: Login\n", version: 1 }],
      });
      const { runId, setId } = await failedCodingRun(builder.id, {
        codingTask: "Build ticket 1.",
        planNumber: 12,
        planTicket: 1,
      });
      const failed = await db.codingRun.findUniqueOrThrow({ where: { runId } });
      expect(failed.planSetId).toBe(planSetId);
      const next = await resumed(setId);
      expect(next.options).toMatchObject({
        codingTask: "Build ticket 1.",
        expectedPlanSetId: planSetId,
        planTicket: 1,
      });
      expect(next.coding).toMatchObject({ planSetId, planTicket: 1, planNumber: 12 });
      expect(next.coding.request).toBe(failed.request);
      expect(occurrences(next.coding.request!, "Approved plan 12.")).toBe(1);
    });

    it.each(["codex", "claude-code"] as const)("a_%s_agents_failed_run_is_resumed", async (provider) => {
      const { id } = await coder(provider);
      const { setId } = await failedCodingRun(id, { codingTask: `Resume me (${provider}).` });
      const next = await resumed(setId);
      expect(next.coding).toMatchObject({ provider, request: `Resume me (${provider}).` });
      expect(next.run.status).toBe("pending");
    });

    it("a_coding_run_with_no_coding_run_is_not_resumed", async () => {
      const { id } = await coder();
      const failed = await failedRun(id, null);
      const setId = await nativeSet(failed.id);
      await doc(setId);
      const before = await db.run.count({ where: { agentId: id } });
      await expect(resumeStage(db, codingDeps, { setId, viewer: person() })).rejects.toThrow(
        "resume_coding_unsupported",
      );
      expect(await db.run.count({ where: { agentId: id } })).toBe(before);
    });

    it("a_second_coding_resume_is_in_progress_but_another_task_of_the_agent_is_not", async () => {
      const { id } = await coder();
      const { setId } = await failedCodingRun(id, { codingTask: "Twice." });
      // A person's run of the same agent with another task, started since: not this resume.
      await dispatchRun({ db, executor, agentId: id, codingTask: "Something else.", triggeredById: owner.id });
      await resumed(setId);
      const before = await db.run.count({ where: { agentId: id } });
      await expect(resumeStage(db, codingDeps, { setId, viewer: person() })).rejects.toThrow("resume_in_progress");
      expect(await db.run.count({ where: { agentId: id } })).toBe(before);
    });

    it("a_coding_run_whose_branch_another_owner_holds_is_refused_with_a_fixed_code", async () => {
      const repository = `acme/rs-owner-${s}`;
      const other = await coder("codex", {}, repository);
      const { id } = await coder("codex", {}, repository);
      // The branch's first run was another agent's; that agent now has another owner.
      const root = await dispatchRun({ db, executor, agentId: other.id, codingTask: "First." });
      await db.run.update({ where: { id: root!.run.id }, data: { status: "succeeded" } });
      await openedPullRequest(root!.run.id, repository);
      await db.agent.update({ where: { id: other.id }, data: { ownerId: reader.id } });
      const { runId, setId } = await failedCodingRun(id, { codingTask: "Owner moved." });
      await db.codingRun.update({ where: { runId }, data: { rootCodingRunId: root!.run.id } });
      const before = await db.run.count({ where: { agentId: id } });
      const result = await resumeStage(db, codingDeps, { setId, viewer: person() });
      expect(result).toEqual({ refused: "resume_continuation_refused" });
      expect(JSON.stringify(result)).not.toContain(runId);
      expect(JSON.stringify(result)).not.toContain(repository);
      expect(await db.run.count({ where: { agentId: id } })).toBe(before);
    });

    it("a_coding_run_attributed_to_a_parked_issue_is_refused", async () => {
      const { id } = await coder();
      const item = await db.workItem.create({
        data: { provider: "jira", key: `RS${s.toUpperCase()}-1`, scopeKey: `RS${s.toUpperCase()}` },
      });
      const { runId, setId } = await failedCodingRun(id, { codingTask: "Parked issue." });
      await db.runAttribution.create({ data: { runId, workItemId: item.id, source: "issue_event" } });
      await db.workItem.update({ where: { id: item.id }, data: { workState: "parked" } });
      const before = await db.run.count({ where: { agentId: id } });
      await expect(resumeStage(db, codingDeps, { setId, viewer: person() })).rejects.toThrow("work_parked");
      expect(await db.run.count({ where: { agentId: id } })).toBe(before);
      // Active again: the new run keeps the failed run's issue.
      await db.workItem.update({ where: { id: item.id }, data: { workState: null } });
      const next = await resumed(setId);
      expect(await db.runAttribution.findUnique({ where: { runId: next.run.id } })).toMatchObject({
        workItemId: item.id,
      });
    });
  });
});
