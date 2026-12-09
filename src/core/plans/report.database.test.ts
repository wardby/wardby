/**
 * Report mode (`planDocument.review: "none"`) against real PostgreSQL: a report publish leaves its documents
 * Finished by author with no reviewers, a rerun adds versions and they stay finished, nothing builds from it, its pin,
 * the repository store, secret redaction, the Waiting list, Finish and gates. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { finishDocument, finishRefusalOf } from "../documents/finish.js";
import { getReviewView, submitForReview } from "../documents/review.js";
import { publishVersion } from "../documents/service.js";
import { setGate } from "../documents/set-flags.js";
import { attachSecret, createSecret } from "../secrets.js";
import { listWork, type WorkList } from "../work/rows.js";
import { MAX_PINS_PER_ISSUE } from "../work/pins.js";
import { getProject } from "../work/projects.js";
import { crumbsFor } from "../work/crumbs.js";
import { resolveBuildPlan } from "./build.js";
import { PlanRefusedError } from "./refusal.js";
import { planSetIsReport } from "./report.js";
import { planReplyLines, planSummaryLines } from "./wording.js";
import { planSummaryForRun, publishPlanFromRun, type PublishedPlan } from "./publish.js";

const FAKE_SECRET = "wardby-fake-report-secret-71c2";

describe.skipIf(!process.env.DATABASE_URL)("report mode (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const deps = { cipher, origin: null };
  const s = randomUUID().slice(0, 8);
  const repo = `rep-${s}/r`;
  let owner: Principal;
  const agents: string[] = [];
  let n = 0;
  let issue = 0;

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `report-owner-${s}` } });
  });
  afterAll(async () => {
    await db.documentPin.deleteMany({ where: { document: { ownerId: owner.id } } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.planSet.deleteMany({ where: { agentId: { in: agents } } });
    await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: agents } } });
    await db.secret.deleteMany({ where: { ownerId: owner.id } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.workItem.deleteMany({ where: { provider: "github", key: { startsWith: `${repo}#` } } });
    await db.principal.deleteMany({ where: { id: owner.id } });
    await db.$disconnect();
  });

  async function makeAgent(planDocument: object, extra: { buildFromPlan?: boolean } = {}): Promise<string> {
    const agent = await db.agent.create({
      data: {
        name: `report-${s}-${++n}`,
        systemPrompt: "p",
        model: "m",
        budgetUsd: 1,
        ownerId: owner.id,
        kind: "coding",
        codingProfile: { create: { repository: repo, protectedPaths: [], planDocument, ...extra } },
      },
    });
    agents.push(agent.id);
    return agent.id;
  }
  const reporter = (extra: object = {}) => makeAgent({ store: "wardby", review: "none", ...extra });
  const planner = () => makeAgent({ store: "wardby", reviewers: [owner.id], onApproved: "notify" });

  async function makeRun(
    agentId: string,
    files: { path: string; content: string }[],
    opts: { number?: number; noIssue?: boolean; planRepositoryPath?: string } = {},
  ): Promise<string> {
    const number = opts.number ?? 7;
    const run = await db.run.create({ data: { agentId, status: "succeeded", trigger: "manual" } });
    await db.codingRun.create({
      data: {
        runId: run.id,
        task: "t",
        repository: repo,
        baseRef: "main",
        headRef: `wardby/run-${run.id}`,
        provider: "codex",
        model: "m",
        timeoutSec: 60,
        protectedPaths: [],
        budgetReservedUsd: 0.1,
        collectPlanFiles: true,
        planNumber: number,
        ...(opts.noIssue ? {} : { issueProvider: "github", issueKey: `${repo}#${number}` }),
        planFilesStatus: "stored",
        planRepositoryPath: opts.planRepositoryPath ?? null,
      },
    });
    await db.codingRunPlanFile.createMany({
      data: files.map((f) => ({ runId: run.id, direction: "output", path: f.path, content: f.content })),
    });
    return run.id;
  }

  const published = (result: Awaited<ReturnType<typeof publishPlanFromRun>>): PublishedPlan => {
    if (!result || "error" in result) throw new Error(`expected a published report, got ${JSON.stringify(result)}`);
    return result;
  };
  const states = (plan: PublishedPlan) => plan.documents.map((d) => [d.path, d.change, d.reviewState, d.versionNumber]);
  const nextNumber = () => 100 + ++issue;

  it("a report publish leaves every document Finished by author with no reviewers and nothing submitted", async () => {
    const agentId = await reporter();
    const runId = await makeRun(agentId, [
      { path: "plan.md", content: "# Findings\n" },
      { path: "map.md", content: "# Map\n" },
    ]);
    const plan = published(await publishPlanFromRun(db, deps, runId));
    expect(plan.report).toBe(true);
    expect(states(plan)).toEqual([
      ["plan.md", "created", "finished", 1],
      ["map.md", "created", "finished", 1],
    ]);
    const ids = plan.documents.map((d) => d.id);
    expect(await db.documentReviewer.count({ where: { documentId: { in: ids } } })).toBe(0);
    const events = await db.documentReviewEvent.findMany({ where: { documentId: { in: ids } } });
    expect(events.map((e) => [e.kind, e.toState, e.actorRunId])).toEqual([
      ["finished", "finished", runId],
      ["finished", "finished", runId],
    ]);
    expect(await planSetIsReport(db, plan.planSetId)).toBe(true);
    // Never approved: a report set has no approval.
    expect((await db.planSet.findUniqueOrThrow({ where: { id: plan.planSetId } })).approvedAt).toBeNull();
    // The reply and the run's summary say "Report", and "finished".
    const lines = planReplyLines(plan);
    expect(lines[0]).toBe("Report 7:");
    expect(lines[1]).toContain("plan.md (finished)");
    const summary = (await planSummaryForRun(db, runId, null)) as PublishedPlan;
    expect(summary.report).toBe(true);
    expect(planSummaryLines(summary)[0]).toBe("Report 7:");
  });

  it("a rerun adds versions and the documents stay finished; a new file is published finished", async () => {
    const agentId = await reporter();
    const number = nextNumber();
    const first = await makeRun(agentId, [{ path: "plan.md", content: "# Findings\n\nv1\n" }], { number });
    const plan1 = published(await publishPlanFromRun(db, deps, first));
    const second = await makeRun(
      agentId,
      [
        { path: "plan.md", content: "# Findings\n\nv2\n" },
        { path: "extra.md", content: "# Extra\n" },
      ],
      { number },
    );
    const plan2 = published(await publishPlanFromRun(db, deps, second));
    expect(plan2.planSetId).toBe(plan1.planSetId);
    expect(states(plan2)).toEqual([
      ["plan.md", "updated", "finished", 2],
      ["extra.md", "created", "finished", 1],
    ]);
    const planMd = plan2.documents[0].id;
    const events = await db.documentReviewEvent.findMany({
      where: { documentId: planMd },
      orderBy: { createdAt: "asc" },
    });
    // Finished at v1, then finished again at v2 in the publish's own transaction: never reworked to a draft.
    expect(events.map((e) => [e.kind, e.fromState, e.toState, e.versionNumber])).toEqual([
      ["finished", "draft", "finished", 1],
      ["finished", "finished", "finished", 2],
    ]);
    // The same files again: nothing changes.
    const third = await makeRun(
      agentId,
      [
        { path: "plan.md", content: "# Findings\n\nv2\n" },
        { path: "extra.md", content: "# Extra\n" },
      ],
      { number },
    );
    expect(states(published(await publishPlanFromRun(db, deps, third)))).toEqual([
      ["plan.md", "unchanged", "finished", 2],
      ["extra.md", "unchanged", "finished", 1],
    ]);
  });

  it("a builder with buildFromPlan cannot build from a report set (plan_not_approved)", async () => {
    const agentId = await reporter();
    const number = nextNumber();
    published(
      await publishPlanFromRun(db, deps, await makeRun(agentId, [{ path: "plan.md", content: "# R\n" }], { number })),
    );
    const builder = await makeAgent({ store: "wardby" }, { buildFromPlan: true });
    const err = await resolveBuildPlan(db, cipher, {
      builderAgentId: builder,
      builderOwnerId: owner.id,
      repository: repo,
      number,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PlanRefusedError);
    expect((err as PlanRefusedError).code).toBe("plan_not_approved");
  });

  it("pin: true pins plan.md on the run's issue; without an issue nothing is pinned; a full issue is reported, not failed", async () => {
    const agentId = await reporter({ pin: true });
    const number = nextNumber();
    const runId = await makeRun(
      agentId,
      [
        { path: "plan.md", content: "# R\n" },
        { path: "notes.md", content: "# N\n" },
      ],
      { number },
    );
    const plan = published(await publishPlanFromRun(db, deps, runId));
    expect(plan.pin).toEqual({ pinned: true });
    const planMd = plan.documents.find((d) => d.path === "plan.md")!.id;
    const pins = await db.documentPin.findMany({ where: { workItem: { key: `${repo}#${number}` } } });
    // Authorized as the owner, recorded with the run: the project page names the agent as the pinner.
    expect(pins.map((p) => [p.documentId, p.pinnedByPrincipalId, p.pinnedByRunId])).toEqual([
      [planMd, owner.id, runId],
    ]);
    expect(planReplyLines(plan)).toContain("Pinned to the issue's project page.");
    expect(((await planSummaryForRun(db, runId, null)) as PublishedPlan).pin).toEqual({ pinned: true });
    // A rerun keeps the one pin.
    published(
      await publishPlanFromRun(db, deps, await makeRun(agentId, [{ path: "plan.md", content: "# R2\n" }], { number })),
    );
    expect(await db.documentPin.count({ where: { documentId: planMd } })).toBe(1);

    // No issue: no pin, and no pin line.
    const loose = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(agentId, [{ path: "plan.md", content: "# L\n" }], { number: nextNumber(), noIssue: true }),
      ),
    );
    expect(loose.pin).toBeUndefined();
    expect(await db.documentPin.count({ where: { documentId: loose.documents[0].id } })).toBe(0);

    // The issue already holds the most pins: the report is still published, and the reply says why it is not pinned.
    const full = nextNumber();
    // A first report links the issue; then the issue is filled with pins of other documents.
    published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await reporter(), [{ path: "plan.md", content: "# F\n" }], { number: full }),
      ),
    );
    const item = await db.workItem.findFirstOrThrow({ where: { provider: "github", key: `${repo}#${full}` } });
    for (let i = 0; i < MAX_PINS_PER_ISSUE; i++) {
      const filler = await db.document.create({ data: { title: `filler ${i}`, ownerId: owner.id } });
      await db.documentPin.create({ data: { workItemId: item.id, documentId: filler.id, position: i } });
    }
    const limited = await publishPlanFromRun(
      db,
      deps,
      await makeRun(agentId, [{ path: "plan.md", content: "# Over\n" }], { number: full }),
    );
    const over = published(limited);
    expect(over.pin).toEqual({ pinned: false, error: "pin_limit" });
    expect(over.documents[0].reviewState).toBe("finished");
    expect(planReplyLines(over).join("\n")).toContain("(pin_limit)");
  });

  it("store repository: a report links its documents to the run's plan folder and publishes them finished", async () => {
    const agentId = await makeAgent({ store: "repository", path: "docs/reports/{n}/", review: "none" });
    const number = nextNumber();
    const runId = await makeRun(agentId, [{ path: "plan.md", content: "# Audit\n" }], {
      number,
      planRepositoryPath: `docs/reports/${number}/`,
    });
    const plan = published(await publishPlanFromRun(db, deps, runId));
    expect(states(plan)).toEqual([["plan.md", "created", "finished", 1]]);
    const doc = await db.document.findUniqueOrThrow({ where: { id: plan.documents[0].id } });
    expect([doc.repository, doc.path, doc.baseRef]).toEqual([
      repo,
      `docs/reports/${number}/plan.md`,
      `wardby/run-${runId}`,
    ]);
    expect((await db.planSet.findUniqueOrThrow({ where: { id: plan.planSetId } })).store).toBe("repository");
  });

  it("a fake secret in a report file never reaches a version, a title, an event, the result or the reply", async () => {
    const agentId = await reporter();
    const name = `REPORT_KEY_${s}`;
    await createSecret(name, FAKE_SECRET, owner.id, cipher, db);
    await attachSecret(agentId, name, owner.id, db);
    const runId = await makeRun(
      agentId,
      [
        { path: "plan.md", content: `# Found ${FAKE_SECRET}\n\ntoken ${FAKE_SECRET}\n` },
        { path: "notes.md", content: `# Notes\n\n${FAKE_SECRET}\n` },
      ],
      { number: nextNumber() },
    );
    const plan = published(await publishPlanFromRun(db, deps, runId));
    const ids = plan.documents.map((d) => d.id);
    const docs = await db.document.findMany({ where: { id: { in: ids } } });
    const versions = await db.documentVersion.findMany({ where: { documentId: { in: ids } } });
    const events = await db.documentReviewEvent.findMany({ where: { documentId: { in: ids } } });
    expect(JSON.stringify([docs, versions, events])).not.toContain(FAKE_SECRET);
    expect(versions.some((v) => v.markdown?.includes("[REDACTED]"))).toBe(true);
    expect(JSON.stringify(plan)).not.toContain(FAKE_SECRET);
    expect(planReplyLines(plan).join("\n")).not.toContain(FAKE_SECRET);
    expect(JSON.stringify(await planSummaryForRun(db, runId, null))).not.toContain(FAKE_SECRET);
  });

  it("a report never appears in Waiting; a reviewed plan of the same owner does", async () => {
    const number = nextNumber();
    const report = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await reporter(), [{ path: "plan.md", content: "# R\n" }], { number }),
      ),
    );
    const plan = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await planner(), [{ path: "plan.md", content: "# P\n" }], { number }),
      ),
    );
    const sets = await db.planSet.findMany({
      where: { id: { in: [report.planSetId, plan.planSetId] } },
      select: { id: true, setId: true },
    });
    const setOf = (planSetId: string) => sets.find((x) => x.id === planSetId)!.setId!;
    const waiting = (await listWork(db, owner.id, { tab: "waiting", cipher })) as WorkList;
    const ids = waiting.rows.map((r) => r.id);
    expect(ids).toContain(setOf(plan.planSetId));
    expect(ids).not.toContain(setOf(report.planSetId));
  });

  it("Finish: a normal plan's document is still refused (plan); a report's draft can be finished by its owner", async () => {
    const viewer = { kind: "principal" as const, principalId: owner.id };
    const plan = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await planner(), [{ path: "plan.md", content: "# P\n" }], { number: nextNumber() }),
      ),
    );
    // As a draft, so only the plan rule can refuse it.
    await db.document.update({ where: { id: plan.documents[0].id }, data: { reviewState: "draft" } });
    const refused = await finishDocument(db, cipher, { documentId: plan.documents[0].id, viewer }).catch((e) => e);
    expect(finishRefusalOf(refused)).toBe("plan");

    const report = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await reporter(), [{ path: "plan.md", content: "# R\n" }], { number: nextNumber() }),
      ),
    );
    const id = report.documents[0].id;
    // The owner's own edit reworks it to a draft (review.ts recomputeAfterPublish), as for any finished document.
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# R\n\nedited\n",
      via: "editor",
      createdById: owner.id,
    });
    expect((await db.document.findUniqueOrThrow({ where: { id } })).reviewState).toBe("draft");
    const view = await finishDocument(db, cipher, { documentId: id, viewer });
    expect(view.state).toBe("finished");
  });

  it("the project page counts every document of a report set (plan.md and map.md are two) and names it Report #N", async () => {
    const agentId = await reporter({ pin: true });
    const number = nextNumber();
    const runId = await makeRun(
      agentId,
      [
        { path: "plan.md", content: "# Card-on-file checkout: code audit\n\nSee [the map](map.md).\n" },
        { path: "map.md", content: "# Call map\n" },
      ],
      { number },
    );
    const plan = published(await publishPlanFromRun(db, deps, runId));
    const view = await getProject(db, owner.id, { issue: { provider: "github", key: `${repo}#${number}` } }, cipher);
    const row = view!.sets[0];
    expect(row.documents).toHaveLength(2);
    expect(row.state.progress).toEqual({ approved: 2, total: 2 });
    expect(row.state.tone).toBe("approved");
    expect(view!.strip.stages[0].mark).toBe("done");
    const agentName = (await db.agent.findUniqueOrThrow({ where: { id: agentId } })).name;
    // The review panel names the agent that finished it ("Finished v1 by <agent>"), as other events name actors.
    const review = await getReviewView(db, plan.documents[0].id, { kind: "principal", principalId: owner.id });
    expect(review.events.map((e) => [e.kind, e.actorName])).toEqual([["finished", agentName]]);
    // The run's pin names its agent, not the owner it was made as.
    expect(view!.pinned.map((p) => [p.title, p.pinnedBy, p.state])).toEqual([
      ["Card-on-file checkout: code audit", agentName, "finished"],
    ]);
    // One noun on every surface (planNoun): the row, the strip and the breadcrumb say Report, as the rail does.
    expect(row.title).toBe(`Report #${number}`);
    expect(view!.strip.stages[0].label).toBe(`Report #${number}`);
    const crumbs = await crumbsFor(db, plan.documents[0].id, { kind: "principal", principalId: owner.id }, null);
    expect(crumbs.map((c) => c.label)).toContain(`Report #${number}`);
    // A reviewed plan's set still reads Plan.
    const planned = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await planner(), [{ path: "plan.md", content: "# P\n" }], { number: nextNumber() }),
      ),
    );
    const planCrumbs = await crumbsFor(db, planned.documents[0].id, { kind: "principal", principalId: owner.id }, null);
    expect(planCrumbs.some((c) => /^Plan #\d+$/.test(c.label))).toBe(true);
  });

  it("one report document can be sent for review as it is; the set is still never built from", async () => {
    const agentId = await reporter();
    const number = nextNumber();
    const plan = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(
          agentId,
          [
            { path: "plan.md", content: "# R\n" },
            { path: "map.md", content: "# M\n" },
          ],
          { number },
        ),
      ),
    );
    const map = plan.documents.find((d) => d.path === "map.md")!.id;
    const viewer = { kind: "principal" as const, principalId: owner.id };
    const view = await submitForReview(db, cipher, { documentId: map, viewer, reviewers: [owner.id] });
    expect(view.state).toBe("in_review");
    expect(view.events[0]).toMatchObject({ kind: "submitted", fromState: "finished", versionNumber: 1 });
    expect((await db.document.findUniqueOrThrow({ where: { id: plan.documents[0].id } })).reviewState).toBe("finished");
    const builder = await makeAgent({ store: "wardby" }, { buildFromPlan: true });
    const err = await resolveBuildPlan(db, cipher, {
      builderAgentId: builder,
      builderOwnerId: owner.id,
      repository: repo,
      number,
    }).catch((e: unknown) => e);
    expect((err as PlanRefusedError).code).toBe("plan_not_approved");
  });

  it("a report's set is never made a gate", async () => {
    const report = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await reporter(), [{ path: "plan.md", content: "# R\n" }], { number: nextNumber() }),
      ),
    );
    const { setId } = await db.planSet.findUniqueOrThrow({ where: { id: report.planSetId } });
    await expect(
      setGate(db, { setId: setId!, gate: true, viewer: { kind: "principal", principalId: owner.id } }),
    ).rejects.toThrow("document_review_state_invalid");
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: setId! } })).gate).toBe(false);
    // The review payload says it is a report set and offers no gate toggle to its owner; a plan's owner gets one.
    const viewer = { kind: "principal" as const, principalId: owner.id };
    const view = await getReviewView(db, report.documents[0].id, viewer);
    expect([view.set?.report, view.can.gate]).toEqual([true, false]);
    const plan = published(
      await publishPlanFromRun(
        db,
        deps,
        await makeRun(await planner(), [{ path: "plan.md", content: "# P\n" }], { number: nextNumber() }),
      ),
    );
    const planView = await getReviewView(db, plan.documents[0].id, viewer);
    expect([planView.set?.report, planView.can.gate]).toEqual([false, true]);
  });
});
