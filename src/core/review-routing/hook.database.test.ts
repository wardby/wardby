/**
 * The router review hook (#646, spec §3) against real PostgreSQL: which router a review action reaches (the
 * document's, the writer's reviewRouter, a set's), once per action (the job claim), a set routing as one piece
 * of work (its completed approval, a choice), an agent's own action continuing the person's job, the task text
 * (with the stored, redacted note) and a refused start. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import type { Viewer } from "../documents/access.js";
import { runReviewHooks, setReviewActionHook } from "../documents/review-hooks.js";
import {
  chooseOption,
  forceApprove,
  getReviewView,
  rejectDocument,
  reopenDocument,
  reviewDocument,
  setArchived,
  submitForReview,
} from "../documents/review.js";
import { documentSecretValues } from "../documents/redact.js";
import { finishDocument } from "../documents/finish.js";
import { briefStages, finishBrief } from "../documents/start-over.js";
import { briefCurrentStage } from "../documents/next-stage.js";
import { setWorkState } from "../work/work-state.js";
import { loadWork, workViewerOf } from "../work/loader.js";
import { listProjects } from "../work/projects.js";
import { REBUILDING_STAGE_TEXT, REBUILT_STAGE_TEXT } from "../work/strip.js";
import { ROUTING_SUPERSEDED } from "../work/state.js";
import { reviewJson } from "../../web/api.js";
import { briefRebuildingText } from "../documents/brief-addition-words.js";
import { groupFinishJobEventId } from "../documents/alternative-group.js";
import { replaceDocuments } from "../documents/replace.js";
import { closeStage } from "../documents/close-stage.js";
import { documentHold } from "../documents/hold.js";
import { BRIEF_EDIT_HELD_OUTCOME } from "../documents/brief-handoff.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { createShareLink, registerGuest } from "../documents/share-links.js";
import { createPlanReviewHook, setPlanReviewHook } from "../plans/approval.js";
import { createPlanSetFixture } from "../plans/build.test-support.js";
import { publishPlanFromRun } from "../plans/publish.js";
import { reviewRouterStarter } from "../../providers/executor/composition.js";
import { createReviewRouterHook, drainQueuedRouting, drainSettledRouting, type StartRouter } from "./hook.js";

const SECRET = "s3cret-router-789";

describe.skipIf(!process.env.DATABASE_URL)("review router hook (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  let owner: Principal;
  let ann: Principal;
  let bob: Principal;
  const agents: string[] = [];
  const workItems: string[] = [];
  let router: string;
  let router2: string;
  let writer: string;
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });
  const writeSetting = { access: "write", reviewers: ["x"], finalApproverId: null, maxNewPerRun: 5, plans: [] };

  const agent = async (data: Record<string, unknown> = {}) => {
    const row = await db.agent.create({
      data: {
        name: `rr-${s}-${agents.length}`,
        systemPrompt: "p",
        model: "m",
        budgetUsd: 1,
        ownerId: owner.id,
        ...data,
      },
    });
    agents.push(row.id);
    return row.id;
  };

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `rr-owner-${s}` } });
    ann = await db.principal.create({ data: { subject: `rr-ann-${s}` } });
    bob = await db.principal.create({ data: { subject: `rr-bob-${s}` } });
    await db.principalProfile.create({ data: { principalId: owner.id, displayName: "Olive Owner", source: "oidc" } });
    await db.principalProfile.create({ data: { principalId: ann.id, displayName: "Ann Lead", source: "oidc" } });
    router = await agent({ router: true, description: "routes work" });
    router2 = await agent({ router: true, description: "routes other work" });
    writer = await agent({ documentTools: writeSetting });
    await createSecret(`RR_KEY_${s}`, SECRET, owner.id, cipher, db);
    await attachSecret(writer, `RR_KEY_${s}`, owner.id, db);
  });

  // The fake start: records every call and starts a run of the router (no executor).
  let calls: Parameters<StartRouter>[0][] = [];
  let pending: Promise<void>[] = [];
  let refuse: string | null = null;
  const startRouter: StartRouter = async (input) => {
    calls.push(input);
    if (refuse) return { refused: refuse };
    // A finished run unless a test keeps router runs live (the queue: one router run at a time per piece of work).
    const run = await db.run.create({
      data: { agentId: input.routerAgentId, status: liveRuns ? "running" : "succeeded" },
    });
    return { runId: run.id };
  };
  let liveRuns = false;
  /** The router hook's secret values: the stored ones, through the test cipher (documentSecretValues). */
  let secretValues = (agentId: string): Promise<readonly string[]> => documentSecretValues(db, cipher, agentId);
  const install = () =>
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter,
        track: (work) => void pending.push(work),
      }),
    );
  /** Awaits the background routing of every action so far. */
  const routed_ = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };
  /**
   * Awaits the background routing, then lets each last verdict's settle window pass at once (settle.ts) and starts
   * its router as the leader's tick would: most tests here are about what the router hears, not when.
   */
  const settle = async () => {
    await routed_();
    await db.reviewJob.updateMany({
      where: { outcome: "settling", routerAgentId: { in: agents } },
      data: { settleUntil: new Date(Date.now() - 1000) },
    });
    await drainSettledRouting(
      db,
      { startRouter, secretValues: (agentId) => secretValues(agentId) },
      { routerAgentIds: agents },
    );
    await routed_();
  };

  afterEach(() => {
    setReviewActionHook(undefined);
    setPlanReviewHook(undefined);
    calls = [];
    pending = [];
    refuse = null;
    liveRuns = false;
    secretValues = (agentId) => documentSecretValues(db, cipher, agentId);
  });
  afterAll(async () => {
    const ids = [owner.id, ann.id, bob.id];
    await db.reviewJob.deleteMany({ where: { routerAgentId: { in: agents } } });
    await db.runAttribution.deleteMany({ where: { workItemId: { in: workItems } } });
    const agentRuns = (await db.run.findMany({ where: { agentId: { in: agents } }, select: { id: true } })).map(
      (r) => r.id,
    );
    await db.codingRunPlanFile.deleteMany({ where: { runId: { in: agentRuns } } });
    await db.codingRun.deleteMany({ where: { runId: { in: agentRuns } } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.planSet.deleteMany({ where: { agentId: { in: agents } } });
    await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
    await db.workItem.deleteMany({ where: { id: { in: workItems } } });
    await db.run.deleteMany({ where: { agentId: { in: agents }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: ids } } });
    await db.runDocumentGrant.deleteMany({ where: { runId: { in: agentRuns } } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: agents } } });
    await db.secret.deleteMany({ where: { ownerId: owner.id } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.principalProfile.deleteMany({ where: { principalId: { in: ids } } });
    await db.principal.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  const doc = async (input: { title?: string; agentId?: string; setId?: string; option?: string | null } = {}) =>
    (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: input.title ?? "Spec",
        markdown: "# Spec\n\nhello",
        agentId: input.agentId ?? writer,
        ...(input.setId ? { setId: input.setId } : {}),
        // A set's document is an alternative ("x") unless given option null: then it is one of the set's own.
        ...(input.setId && input.option !== null ? { option: input.option ?? "x" } : {}),
      })
    ).id;
  const routed = async (id: string) => db.document.update({ where: { id }, data: { routerAgentId: router } });
  const submit = (id: string, note?: string) =>
    submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id], ...(note ? { note } : {}) });
  const approve = (id: string, versionNumber = 1) =>
    reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber });
  const nativeSet = async (name: string) =>
    (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name, routerAgentId: router } })).id;
  const eventsOf = (id: string) =>
    db.documentReviewEvent.findMany({ where: { documentId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

  it("no router anywhere: nothing starts and no job is claimed", async () => {
    install();
    const id = await doc();
    await submit(id);
    await settle();
    expect(calls).toEqual([]);
    expect(await db.reviewJob.count({ where: { documentId: id } })).toBe(0);
  });

  it("the document's router starts once per action, with the action in its task and read access to it", async () => {
    install();
    const id = await doc({ title: "Checkout spec" });
    await routed(id);
    await submit(id);
    await approve(id);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([router, router]);
    expect(calls[1].task).toContain("Review action: approved on Checkout spec (version 1).");
    expect(calls[1].task).toContain("By: Ann Lead.");
    expect(calls[1].documentIds).toEqual([id]);
    // Each granted document with its title and review state.
    expect(calls[1].task.split("\n")[1]).toBe(`Documents: ${id} (Checkout spec, closed · accepted).`);
    expect(calls[1].triggeredById).toBe(ann.id);
    const approvedEvent = (await eventsOf(id)).find((e) => e.kind === "approved")!;
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: approvedEvent.id } });
    expect(job).toMatchObject({ id: calls[1].jobId, documentId: id, setId: null, routerAgentId: router });
    expect(job.outcome).toBe("started");
    expect(job.routerRunId).not.toBeNull();
    // The same action's hooks again (a retry): the event already has its job, so nothing starts.
    await runReviewHooks(db, { documentId: id, eventIds: [approvedEvent.id], actorId: ann.id });
    await settle();
    expect(calls).toHaveLength(2);
  });

  it("a note added to a verdict that already counts starts nothing and claims no job", async () => {
    install();
    const id = await doc({ title: "Noted spec" });
    await routed(id);
    await submit(id);
    await approve(id);
    await settle();
    expect(calls).toHaveLength(2);
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "approve",
      versionNumber: 1,
      note: "Looks right",
    });
    await settle();
    expect(calls).toHaveLength(2);
    expect(await db.reviewJob.count({ where: { documentId: id } })).toBe(2);
    expect((await eventsOf(id)).find((e) => e.kind === "approved")!.note).toBe("Looks right");
  });

  describe("the last verdict's settle window (#721)", () => {
    const jobOf = async (id: string, kind: string, nth = 0) => {
      const e = (await eventsOf(id)).filter((x) => x.kind === kind)[nth];
      return db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: e.id } });
    };
    const due = (jobId: string, ms: number) =>
      db.reviewJob.update({ where: { id: jobId }, data: { settleUntil: new Date(Date.now() + ms) } });
    const tick = () =>
      drainSettledRouting(
        db,
        { startRouter, secretValues: (agentId) => secretValues(agentId) },
        { routerAgentIds: agents },
      );
    // A settling job a test leaves behind never starts in a later test's settle().
    afterEach(async () => {
      await db.reviewJob.updateMany({
        where: { outcome: { in: ["settling", "settle_leased"] }, routerAgentId: { in: agents } },
        data: { outcome: "superseded", settleUntil: null },
      });
    });

    it("no router run while a reviewer, a guest included, still owes a verdict; the last one waits out the window", async () => {
      install();
      const id = await doc({ title: "Settled spec" });
      await routed(id);
      const link = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "comment" });
      const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gwen" });
      const guest: Viewer = { kind: "guest", guestId, shareLinkId: link.id, permission: "comment" };
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, `guest:${guestId}`] });
      await routed_();
      expect(calls).toHaveLength(1); // the submit
      await approve(id);
      await routed_();
      expect(calls).toHaveLength(1);
      expect((await jobOf(id, "approved")).outcome).toBe("awaiting_verdicts");
      // The page's Routing log says who it waits for, and runs nothing.
      const view = await getReviewView(db, id, as(owner));
      expect(view.routing?.jobs[0]).toMatchObject({ outcome: "awaiting_verdicts", waitingFor: ["Gwen (guest)"] });
      expect(view.routing?.lastVerdict).toBeNull();

      // The guest's verdict completes the reviewers: settling, started by no one yet.
      await reviewDocument(db, cipher, { documentId: id, viewer: guest, verdict: "approve", versionNumber: 1 });
      await routed_();
      const last = await jobOf(id, "approved", 1);
      expect(last.outcome).toBe("settling");
      expect(last.settleUntil!.getTime()).toBeGreaterThan(Date.now() + 50_000);
      await tick();
      expect(calls).toHaveLength(1);
      expect((await getReviewView(db, id, as(ann))).routing?.lastVerdict).toEqual({ settling: true, mine: false });

      // Ann saves a note inside the window: it starts a full window from now again.
      await due(last.id, 5_000);
      await reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(ann),
        verdict: "approve",
        versionNumber: 1,
        note: "Keep the totals line",
      });
      const moved = await db.reviewJob.findUniqueOrThrow({ where: { id: last.id } });
      expect(moved.settleUntil!.getTime()).toBeGreaterThan(Date.now() + 50_000);

      // Past the window, the leader's tick starts it once, reading the verdicts as they are now.
      await due(last.id, -1_000);
      await tick();
      await tick();
      expect(calls).toHaveLength(2);
      expect(calls[1].jobId).toBe(last.id);
      expect((await db.reviewJob.findUniqueOrThrow({ where: { id: last.id } })).outcome).toBe("started");
      const after = await getReviewView(db, id, as(ann));
      expect(after.routing?.lastVerdict).toEqual({ settling: false, mine: false, started: true });
      expect(after.routing?.jobs.map((j) => j.outcome)).toEqual(["started", "awaiting_verdicts", "started"]);

      // A note saved after it started is still recorded, and review_document's caller is told so.
      const noted = await reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(ann),
        verdict: "approve",
        versionNumber: 1,
        note: "One more thing",
      });
      expect(noted.noted).toBe(true);
      expect(
        (await db.documentReviewer.findFirstOrThrow({ where: { documentId: id, principalId: ann.id } })).note,
      ).toBe("One more thing");
      await tick();
      expect(calls).toHaveLength(2);
    });

    it("the router's task carries the last reviewer's note saved inside the window", async () => {
      install();
      const id = await doc({ title: "Noted later" });
      await routed(id);
      await submit(id);
      await approve(id);
      await routed_();
      const job = await jobOf(id, "approved");
      expect(job.outcome).toBe("settling");
      expect((await getReviewView(db, id, as(ann))).routing?.lastVerdict).toEqual({ settling: true, mine: true });
      await reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(ann),
        verdict: "approve",
        versionNumber: 1,
        note: "Priya's point: keep the totals line",
      });
      await due(job.id, -1_000);
      await tick();
      expect(calls.at(-1)!.jobId).toBe(job.id);
      expect(calls.at(-1)!.task).toContain("Priya's point: keep the totals line");
    });

    it("a verdict changed inside the window replaces the settling one; a new version before it starts drops it", async () => {
      install();
      const id = await doc({ title: "Changed mind" });
      await routed(id);
      await submit(id);
      await approve(id);
      await routed_();
      const first = await jobOf(id, "approved");
      await reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(ann),
        verdict: "request_changes",
        versionNumber: 1,
      });
      await routed_();
      expect((await db.reviewJob.findUniqueOrThrow({ where: { id: first.id } })).outcome).toBe("superseded");
      const second = await jobOf(id, "changes_requested");
      expect(second.outcome).toBe("settling");
      // routing_log_only_grows (#721 E8): a superseded verdict's job stays in the Routing log, settled. It says which
      // later action took its place (#721 R15 3.8, P6), derived from the document's next action.
      const log = async () =>
        (await getReviewView(db, id, as(owner))).routing?.jobs.map((j) => [j.outcome, j.decision ?? null]);
      const firstRead = await log();
      expect(firstRead?.map((j) => j[0])).toEqual(["settling", "superseded", "started"]);
      expect(firstRead?.[1]?.[1]).toMatch(/^Not started: .+'s request for changes took its place\.$/u);
      expect(await log()).toEqual(firstRead);
      // Superseded entries do not count toward the log's 20 (#721 I3): many verdict flips keep the start in view.
      for (let i = 0; i < 25; i++) {
        await db.reviewJob.create({
          data: {
            reviewEventId: `flip-${first.id}-${i}`,
            documentId: id,
            routerAgentId: first.routerAgentId,
            outcome: "superseded",
          },
        });
      }
      const flipped = (await log())!;
      expect(flipped.filter((j) => j[0] === "superseded")).toHaveLength(26);
      expect(flipped.map((j) => j[0])).toContain("started");
      await db.reviewJob.deleteMany({ where: { reviewEventId: { startsWith: `flip-${first.id}-` } } });
      // A new version before the window ends: the verdict no longer decides anything, and nothing starts.
      await publishVersion(db, cipher, { documentId: id, markdown: "# Spec\n\nv2", via: "mcp" });
      await routed_();
      const before = calls.length;
      await db.reviewJob.update({ where: { id: second.id }, data: { settleUntil: new Date(Date.now() - 1_000) } });
      await tick();
      expect(calls.length).toBe(before);
      expect((await db.reviewJob.findUniqueOrThrow({ where: { id: second.id } })).outcome).toBe("superseded");
      const after = (await log())!;
      expect(after.filter((j) => j[0] === "superseded")[0]?.[1]).toBe("Not started: a new version took its place.");
    });

    it("a superseded entry names only an action from its own window, never a later unrelated approval (#721 R16 review-2 I2')", async () => {
      install();
      const id = await doc({ title: "Replaced meanwhile" });
      await routed(id);
      await submit(id);
      await approve(id);
      await routed_();
      const job = await jobOf(id, "approved");
      // Inside the window a stage close replaced it (hook.ts writes superseded: stillSettles saw the replaced event).
      const at = new Date();
      await db.documentReviewEvent.create({
        data: {
          documentId: id,
          kind: "replaced",
          fromState: "approved",
          toState: "approved",
          versionNumber: 1,
          createdAt: at,
        },
      });
      await db.reviewJob.update({ where: { id: job.id }, data: { outcome: "superseded", settleUntil: null } });
      // A week later someone approves again: an unrelated action, never the one that took its place.
      await db.documentReviewEvent.create({
        data: {
          documentId: id,
          kind: "approved",
          fromState: "approved",
          toState: "approved",
          versionNumber: 1,
          actorPrincipalId: owner.id,
          createdAt: new Date(at.getTime() + 7 * 86_400_000),
        },
      });
      const entry = (await getReviewView(db, id, as(owner))).routing?.jobs.find((j) => j.outcome === "superseded");
      expect(entry?.decision).toBe(ROUTING_SUPERSEDED);
      // The page reads the one newest decision from its JSON (#721 R16 review-2 I1'): never the superseded entry's.
      const json = reviewJson(await getReviewView(db, id, as(owner)));
      expect("newestDecision" in (json.routing ?? {})).toBe(true);
      expect(json.routing?.newestDecision ?? null).not.toBe(ROUTING_SUPERSEDED);
    });

    it("survives a restart: the settling job is a row the next leader's tick starts; a taken one is leased", async () => {
      install();
      const id = await doc({ title: "Restarted" });
      await routed(id);
      await submit(id);
      await approve(id);
      await routed_();
      const job = await jobOf(id, "approved");
      // A new process: a new hook (nothing kept in memory), and the window has passed.
      install();
      await due(job.id, -1_000);
      // A leader that took it and died: its lease holds it until it runs out, then the next tick starts it.
      await db.reviewJob.update({
        where: { id: job.id },
        data: { outcome: "settle_leased", settleUntil: new Date(Date.now() + 60_000 * 4) },
      });
      await tick();
      expect(calls.filter((c) => c.jobId === job.id)).toHaveLength(0);
      // A note saved while it is leased does not move it, and is told the router had already started.
      const noted = await reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(ann),
        verdict: "approve",
        versionNumber: 1,
        note: "while leased",
      });
      expect(noted.routing?.lastVerdict).toMatchObject({ settling: false, started: true });
      await due(job.id, -1_000);
      await drainQueuedRouting(db, { routerAgentIds: agents });
      expect(calls.filter((c) => c.jobId === job.id)).toHaveLength(1);
      expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).outcome).toBe("started");
    });

    it("a settled verdict whose router is gone gets its own outcome, never 'a later action took its place' (#721 R15 P6)", async () => {
      install();
      const id = await doc({ title: "Router gone" });
      await routed(id);
      await submit(id);
      await approve(id);
      await routed_();
      const job = await jobOf(id, "approved");
      expect(job.outcome).toBe("settling");
      await db.document.update({ where: { id }, data: { routerAgentId: null } });
      await due(job.id, -1_000);
      await tick();
      expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).outcome).toBe("router_gone");
    });

    it("a leased job another path already decided is never reserved or started (a conditional reserve)", async () => {
      install();
      const id = await doc({ title: "Decided meanwhile" });
      await routed(id);
      await submit(id);
      await approve(id);
      await routed_();
      const job = await jobOf(id, "approved");
      // A newer settling verdict superseded it after the leader took it: the reserve finds it decided.
      await db.reviewJob.update({ where: { id: job.id }, data: { outcome: "superseded", settleUntil: null } });
      const { reserveRouterSlot } = await import("./queue.js");
      expect(await reserveRouterSlot(db, { jobId: job.id, key: id, task: "t", documentIds: [id] })).toBe("gone");
      expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).outcome).toBe("superseded");
    });

    it("a reject, force approval or archive inside the window ends the settling verdict: its router never starts", async () => {
      install();
      const setId = await nativeSet(`Ended ${s}`);
      const rejected = await doc({ title: "Rejected meanwhile", setId, option: null });
      const forced = await doc({ title: "Forced meanwhile" });
      const archived = await doc({ title: "Archived meanwhile" });
      await routed(forced);
      await routed(archived);
      for (const id of [rejected, forced, archived]) await submit(id);
      await approve(rejected);
      await reviewDocument(db, cipher, {
        documentId: forced,
        viewer: as(ann),
        verdict: "request_changes",
        versionNumber: 1,
      });
      await approve(archived);
      await routed_();
      const jobs = {
        rejected: await jobOf(rejected, "approved"),
        forced: await jobOf(forced, "changes_requested"),
        archived: await jobOf(archived, "approved"),
      };
      for (const j of Object.values(jobs)) expect(j.outcome).toBe("settling");
      await rejectDocument(db, cipher, { documentId: rejected, viewer: as(owner), note: "not this one" });
      await forceApprove(db, cipher, { documentId: forced, viewer: as(owner), note: "shipping it" });
      await setArchived(db, { documentId: archived, viewer: as(owner), archived: true });
      await routed_();
      const before = calls.map((c) => c.jobId);
      for (const j of Object.values(jobs)) await due(j.id, -1_000);
      await tick();
      // Each action routed on its own; the settled verdicts start nothing more.
      expect(calls.map((c) => c.jobId)).toEqual(before);
      for (const j of Object.values(jobs)) {
        expect((await db.reviewJob.findUniqueOrThrow({ where: { id: j.id } })).outcome).toBe("superseded");
      }
    });

    it("removing the last reviewer who owed a verdict settles the others' verdicts", async () => {
      install();
      const id = await doc({ title: "Reviewer removed" });
      await routed(id);
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, bob.id] });
      await approve(id);
      await routed_();
      expect((await jobOf(id, "approved")).outcome).toBe("awaiting_verdicts");
      const before = calls.length;
      // Edit reviewers (web or MCP: submit_for_review with the new list): Bob is no longer asked.
      await submitForReview(db, cipher, {
        documentId: id,
        viewer: as(owner),
        reviewers: [ann.id],
        note: "Bob is away this week",
      });
      await routed_();
      const changed = await jobOf(id, "reviewers_changed");
      expect(changed.outcome).toBe("settling");
      expect(calls.length).toBe(before);
      // Ann's panel: every verdict is in and the router starts soon (her verdict was not the completing one).
      expect((await getReviewView(db, id, as(ann))).routing?.lastVerdict).toEqual({ settling: true, mine: false });
      await due(changed.id, -1_000);
      await tick();
      expect(calls.at(-1)!.jobId).toBe(changed.id);
      expect(calls.at(-1)!.task).toMatch(
        /Every reviewer has given a verdict \(as of \d\d:\d\d UTC; a note added after that is not here\): Ann Lead approved \(no note at that time\)\./,
      );
      // The owner's own note on the change of reviewers reaches the router beside the verdicts.
      expect(calls.at(-1)!.task).toContain('Note from Olive Owner: "Bob is away this week"');
    });

    it("a cleared input-change flag inside the window ends nothing", async () => {
      install();
      const id = await doc({ title: "Flag cleared" });
      await routed(id);
      await submit(id);
      await approve(id);
      await routed_();
      const job = await jobOf(id, "approved");
      expect(job.outcome).toBe("settling");
      // What clearInputChange records (input-changed.ts): no review decision, never routed.
      await db.documentReviewEvent.create({
        data: {
          documentId: id,
          actorPrincipalId: owner.id,
          kind: "input_change_cleared",
          fromState: "approved",
          toState: "approved",
          versionNumber: 1,
          createdAt: new Date(Date.now() + 1_000),
        },
      });
      await due(job.id, -1_000);
      await tick();
      expect(calls.at(-1)!.jobId).toBe(job.id);
      expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).outcome).toBe("started");
    });

    it("the router's task lists every reviewer's verdict with its stored note", async () => {
      install();
      const id = await doc({ title: "Three reviewers" });
      await routed(id);
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, bob.id, owner.id] });
      const verdict = (p: Principal, v: "approve" | "request_changes", note: string) =>
        reviewDocument(db, cipher, { documentId: id, viewer: as(p), verdict: v, versionNumber: 1, note });
      await verdict(ann, "approve", "fine by me");
      await verdict(bob, "request_changes", `tighten the intro ${SECRET}`);
      await verdict(owner, "approve", "ship after the intro");
      await settle();
      const task = calls.at(-1)!.task;
      expect(task).toContain('Ann Lead approved — note: "fine by me"');
      expect(task).toMatch(/requested changes — note: "tighten the intro \S+"/);
      expect(task).toContain('Olive Owner approved — note: "ship after the intro"');
      // Notes are stored redacted: a secret value never reaches the router's task.
      expect(task).not.toContain(SECRET);
    });

    it("two completing verdicts routed at once leave one settling job", async () => {
      const id = await doc({ title: "At once" });
      await routed(id);
      install();
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, bob.id] });
      await routed_();
      // Both verdicts recorded before either routes (no hook), then both route at the same moment.
      setReviewActionHook(undefined);
      await approve(id);
      await reviewDocument(db, cipher, { documentId: id, viewer: as(bob), verdict: "approve", versionNumber: 1 });
      install();
      const ids = (await eventsOf(id)).filter((e) => e.kind === "approved").map((e) => e.id);
      await Promise.all(ids.map((e) => runReviewHooks(db, { documentId: id, eventIds: [e], actorId: null })));
      await routed_();
      const outcomes = (await db.reviewJob.findMany({ where: { reviewEventId: { in: ids } } })).map((j) => j.outcome);
      expect(outcomes.sort()).toEqual(["settling", "superseded"]);
    });

    it("the viewer's own verdict still being recorded reads pending; it does not when a reviewer still owes one", async () => {
      const id = await doc({ title: "Pending" });
      await routed(id);
      install();
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, bob.id] });
      await routed_();
      setReviewActionHook(undefined); // no job is recorded for the verdicts below
      await approve(id);
      // Bob still owes one: nothing settles, whoever looks.
      expect((await getReviewView(db, id, as(ann))).routing?.lastVerdict).toBeNull();
      await reviewDocument(db, cipher, { documentId: id, viewer: as(bob), verdict: "approve", versionNumber: 1 });
      expect((await getReviewView(db, id, as(bob))).routing?.lastVerdict).toEqual({
        settling: true,
        mine: true,
        pending: true,
      });
      // Not the viewer's verdict: nothing is claimed for Ann or the owner.
      expect((await getReviewView(db, id, as(ann))).routing?.lastVerdict).toBeNull();
      expect((await getReviewView(db, id, as(owner))).routing?.lastVerdict).toBeNull();
    });
  });

  it("falls back to the writer's reviewRouter, read at action time", async () => {
    install();
    const fallbackWriter = await agent({ reviewRouterId: router2 });
    const id = await doc({ agentId: fallbackWriter });
    await submit(id);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([router2]);
    // Turning `router` off stops routing to it.
    await db.agent.update({ where: { id: router2 }, data: { router: false } });
    await approve(id);
    await settle();
    expect(calls).toHaveLength(1);
    await db.agent.update({ where: { id: router2 }, data: { router: true } });
  });

  it("a set's alternatives enter review once; each approval routes on its own, with the set's name", async () => {
    install();
    const setId = await nativeSet(`Concepts ${s}`);
    const a = await doc({ setId, option: "concept-a" });
    const b = await doc({ setId, option: "concept-b" });
    await submit(a);
    await submit(b);
    await settle();
    // The set enters review once: the second member's submit does not route again.
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: submitted on Concepts ${s} (version 1).`);
    calls = [];
    // A native set's documents are reviewed one at a time: each approval routes, and the router sees the set.
    await approve(a);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: approved on Concepts ${s} (version 1).`);
    expect(calls[0].task).toContain(`${b} (concept-b, Spec, waiting, 0 working days)`);
    await approve(b);
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].documentIds.sort()).toEqual([a, b].sort());
    expect(calls[1].task).toContain(`${a} (concept-a, Spec, closed · accepted)`);
    // The set's own approval is still kept when every document is approved.
    const set = await db.documentSet.findUniqueOrThrow({ where: { id: setId } });
    expect(set.approvedAt).not.toBeNull();
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[1].jobId } });
    expect(job).toMatchObject({ setId, documentId: null });
  });

  it("a work set's own documents route each action on their own, named with their set; its alternatives stay one group", async () => {
    install();
    const setId = await nativeSet(`Loyalty ${s}`);
    const epic = await doc({ setId, option: null, title: "Epic" });
    const stories = await doc({ setId, option: null, title: "Stories" });
    const wa = await doc({ setId, option: "wireframes-a", title: "Cards" });
    const wb = await doc({ setId, option: "wireframes-b", title: "List" });
    await submit(epic);
    await submit(stories);
    await submit(wa);
    await submit(wb);
    await settle();
    // Two ordinary documents route their own submits; the two alternatives enter review once.
    expect(calls.map((c) => c.task.split("\n")[0])).toEqual([
      "Review action: submitted on Epic (version 1).",
      "Review action: submitted on Stories (version 1).",
      `Review action: submitted on Loyalty ${s} (version 1).`,
    ]);
    expect(calls[0].task).toContain(`In the set: Loyalty ${s}.`);
    // The router reads the whole set, and sees what is still open.
    expect(calls[0].documentIds.sort()).toEqual([epic, stories, wa, wb].sort());
    expect(calls[0].task).toContain(`${wa} (wireframes-a, Cards, working)`);
    calls = [];
    await approve(epic);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: approved on Epic (version 1).");
    expect(calls[0].task).toContain(`${stories} (Stories, waiting, 0 working days)`);
    // Choosing a wireframe rejects only its alternative, never the epic or the stories.
    calls = [];
    await expect(
      chooseOption(db, cipher, { documentId: wa, viewer: as(ann), versionNumber: 1, reject: [wb, stories] }),
    ).rejects.toThrow("document_choice_not_alternative");
    await chooseOption(db, cipher, { documentId: wa, viewer: as(ann), versionNumber: 1, reject: [wb] });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: option chosen on Loyalty ${s}`);
    expect((await db.document.findUniqueOrThrow({ where: { id: stories } })).reviewState).toBe("in_review");
  });

  it("a set's inputs reach the router, as a task line and read access, only when the set's owner can read them", async () => {
    install();
    const setId = await nativeSet(`Inputs ${s}`);
    const brief = await doc({ title: "Feature brief" });
    const hidden = (await createDocument(db, cipher, { ownerId: bob.id, title: "Bob's notes", markdown: "# n" })).id;
    try {
      const concept = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: "Concept",
          markdown: `# Concept\n\nFrom the [brief](/d/${brief}) and [notes](/d/${hidden}); \`/d/${brief}\` again in code.`,
          agentId: writer,
          setId,
        })
      ).id;
      await submit(concept);
      await settle();
      expect(calls).toHaveLength(1);
      expect(calls[0].task).toContain(`Inputs (what the work was based on): ${brief} (Feature brief, working).`);
      expect(calls[0].task).not.toContain(hidden);
      expect(calls[0].documentIds).toContain(brief);
      expect(calls[0].documentIds).not.toContain(hidden);
    } finally {
      await db.document.delete({ where: { id: hidden } });
    }
  });

  it("a set's own rejected alternative is never one of its inputs, though its documents still link it", async () => {
    install();
    const setId = await nativeSet(`Rejected ${s}`);
    const brief = await doc({ title: "Brief" });
    const a = await doc({ setId, option: "concept-a", title: "A" });
    const b = await doc({ setId, option: "concept-b", title: "B" });
    const page = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Concept page",
        markdown: `# Concepts\n\n[Brief](/d/${brief}), [A](/d/${a}), [B](/d/${b}).`,
        agentId: writer,
        setId,
      })
    ).id;
    await submit(a);
    await submit(b);
    await settle();
    await chooseOption(db, cipher, { documentId: b, viewer: as(ann), versionNumber: 1, reject: [a] });
    await settle();
    calls = [];
    await submit(page);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Inputs (what the work was based on): ${brief} (Brief, working).`);
    expect(calls[0].task.split("\n").find((l) => l.startsWith("Inputs"))).not.toContain(a);
  });

  it("a set's revision after requested changes starts a new round: it routes once, however many members come back", async () => {
    install();
    const setId = await nativeSet(`Rounds ${s}`);
    const a = await doc({ setId, option: "a" });
    const b = await doc({ setId, option: "b" });
    const c = await doc({ setId, option: "c" });
    const requestChanges = (id: string) =>
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    const revise = (id: string, text: string) =>
      publishVersion(db, cipher, {
        documentId: id,
        markdown: `# Spec\n\n${text}`,
        via: "editor",
        createdById: owner.id,
      });
    await submit(a);
    // Neither changing reviewers nor an approval while the set is still being submitted starts a new round.
    await submitForReview(db, cipher, { documentId: a, viewer: as(owner), reviewers: [ann.id, owner.id] });
    await approve(a);
    await submit(b);
    await submit(c);
    await settle();
    expect(calls.filter((x) => x.task.includes("Review action: submitted"))).toHaveLength(1);
    calls = [];
    // Changes on two members; both are revised: the second round routes once, on the first revision.
    await requestChanges(b);
    await requestChanges(c);
    await settle();
    calls = [];
    await revise(b, "shorter");
    await revise(c, "shorter too");
    // A resubmit that changes nothing is no action, and a later publish in the same round is no revision.
    await submitForReview(db, cipher, { documentId: b, viewer: as(owner), reviewers: [ann.id] });
    await revise(b, "shorter still");
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: revised on Rounds ${s} (version 2).`);
    expect((await eventsOf(b)).map((e) => e.kind)).toEqual(["submitted", "changes_requested", "revised"]);
    expect((await db.document.findUniqueOrThrow({ where: { id: b } })).reviewState).toBe("in_review");
    calls = [];
    // Another request for changes starts a third round.
    await reviewDocument(db, cipher, { documentId: c, viewer: as(ann), verdict: "request_changes", versionNumber: 2 });
    await settle();
    calls = [];
    await revise(c, "third");
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("a revision after requested changes routes as revised; an agent's next version in review as updated", async () => {
    install();
    const id = await doc({ title: "Pricing" });
    await routed(id);
    await submit(id);
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    await settle();
    calls = [];
    const child = await db.run.create({ data: { agentId: writer } });
    await publishVersion(db, cipher, { documentId: id, markdown: "# Spec\n\nv2", via: "agent", runId: child.id });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: revised on Pricing (version 2).");
    const revised = (await eventsOf(id)).find((e) => e.kind === "revised")!;
    expect(revised).toMatchObject({ actorRunId: child.id, actorPrincipalId: null, fromState: "changes_requested" });
    // A fix round's next version, still in review: the next step routes.
    calls = [];
    await publishVersion(db, cipher, { documentId: id, markdown: "# Spec\n\nv3", via: "agent", runId: child.id });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: updated on Pricing (version 3).");
    // A person's edit in review (the editor saves often) records and routes nothing.
    calls = [];
    await publishVersion(db, cipher, { documentId: id, markdown: "# Spec\n\nv4", via: "editor", createdById: ann.id });
    await settle();
    expect(calls).toHaveLength(0);
    expect((await eventsOf(id)).filter((e) => e.kind === "updated")).toHaveLength(1);
  });

  it("chooseOption routes once: the chosen option, the rejected ones, and the person's note", async () => {
    install();
    const setId = await nativeSet(`Choice ${s}`);
    const a = await doc({ setId, option: "a" });
    const b = await doc({ setId, option: "b" });
    await submit(a);
    await submit(b);
    await settle();
    calls = [];
    await chooseOption(db, cipher, {
      documentId: b,
      viewer: as(ann),
      versionNumber: 1,
      reject: [a],
      note: "Start with subscriptions.",
    });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: option chosen on Choice ${s} (version 1).`);
    expect(calls[0].task).toContain('Option "b" was chosen; a were rejected.');
    expect(calls[0].task).toContain('Note from Ann Lead: "Start with subscriptions."');
    expect(calls[0].documentIds.sort()).toEqual([a, b].sort());
    // The note is kept with the chosen option too, where the next agents read it.
    const approved = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: b, kind: "approved" } });
    expect(approved.note).toBe("Chose b: Start with subscriptions.");
  });

  it("archiving a set's documents routes once for the set, until another kind of action happens", async () => {
    install();
    const setId = await nativeSet(`Old ${s}`);
    const docs = await Promise.all([1, 2, 3].map((n) => doc({ setId, option: null, title: `Old ${n}` })));
    await settle();
    calls = [];
    for (const id of docs) await setArchived(db, { documentId: id, viewer: as(owner), archived: true });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: archived on");
    // An unarchive is another action: it routes, and the next archive routes again.
    calls = [];
    await setArchived(db, { documentId: docs[0], viewer: as(owner), archived: false });
    await settle();
    expect(calls).toHaveLength(1);
    calls = [];
    await setArchived(db, { documentId: docs[0], viewer: as(owner), archived: true });
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("one router run at a time per set: actions meanwhile queue, and the next run takes them all at once", async () => {
    install();
    liveRuns = true;
    const setId = await nativeSet(`Flows ${s}`);
    const flows = await Promise.all([1, 2, 3, 4].map((n) => doc({ setId, option: null, title: `Flow ${n}` })));
    // Submitted together: only one router run starts; the rest wait for it.
    await Promise.all(flows.map((id) => submit(id)));
    await settle();
    expect(calls).toHaveLength(1);
    const jobs = await db.reviewJob.findMany({ where: { setId }, orderBy: { createdAt: "asc" } });
    expect(jobs.map((j) => j.outcome).sort()).toEqual(["queued", "queued", "queued", "started"]);
    // Nothing starts while that run is running.
    expect(await drainQueuedRouting(db, { routerAgentIds: agents })).toBe(0);
    // Its end: the leader's drain starts ONE router run for the three waiting actions.
    const first = jobs.find((j) => j.outcome === "started")!;
    await db.run.update({ where: { id: first.routerRunId! }, data: { status: "succeeded" } });
    calls = [];
    expect(await drainQueuedRouting(db, { routerAgentIds: agents })).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toMatch(/^3 review actions happened on this work while your previous run was working/);
    expect(calls[0].task.match(/--- Action \d of 3 ---/g)).toHaveLength(3);
    expect(calls[0].task.match(/Read the documents and decide/g)).toHaveLength(1);
    expect(new Set(calls[0].documentIds)).toEqual(new Set(flows));
    const after = await db.reviewJob.findMany({ where: { setId } });
    const lead = after.find((j) => j.id === calls[0].jobId)!;
    expect(lead.outcome).toBe("started");
    expect(after.filter((j) => j.outcome === "combined").every((j) => j.combinedIntoId === lead.id)).toBe(true);
    expect(after.filter((j) => j.outcome === "combined")).toHaveLength(2);
    // A later action while the combined run runs queues again.
    calls = [];
    await reviewDocument(db, cipher, { documentId: flows[0], viewer: as(ann), verdict: "approve", versionNumber: 1 });
    await settle();
    expect(calls).toHaveLength(0);
    expect(await db.reviewJob.count({ where: { setId, outcome: "queued" } })).toBe(1);
  });

  describe("earlier starts in the router's task", () => {
    const composed = () => {
      const executor = { async start() {}, async stop() {} };
      setReviewActionHook(
        createReviewRouterHook({
          secretValues: (agentId) => secretValues(agentId),
          startRouter: reviewRouterStarter({ db, executor: () => executor, cipher }),
          track: (work) => void pending.push(work),
        }),
      );
    };
    const nameOf = async (id: string) => (await db.agent.findUniqueOrThrow({ where: { id } })).name;
    const taskOf = async (runId: string) => (await db.run.findUniqueOrThrow({ where: { id: runId } })).taskOverride!;
    const child = (parentRunId: string, status: "running" | "failed" = "running") =>
      db.run.create({
        data: {
          agentId: writer,
          parentRunId,
          status,
          taskOverride: `write it with ${SECRET}`,
          finalText: `done, used ${SECRET}`,
          error: status === "failed" ? `failed on ${SECRET}` : null,
        },
      });

    it("a run queued while the first one ran lists what that one started meanwhile, and nothing secret (S7)", async () => {
      composed();
      const setId = await nativeSet(`Earlier ${s}`);
      const id = await doc({ setId, option: null, title: `Earlier spec ${s}` });
      await submit(id);
      await settle();
      const first = await db.reviewJob.findFirstOrThrow({ where: { setId, outcome: "started" } });
      // The run being started is not its own earlier run, and nothing was started before it.
      expect(await taskOf(first.routerRunId!)).not.toContain("Your earlier runs on this work already started:");
      // The first run starts a writer, then ann's verdict queues an action behind it.
      await child(first.routerRunId!);
      await approve(id);
      await settle();
      expect(await db.reviewJob.count({ where: { setId, outcome: "queued" } })).toBe(1);
      await db.run.update({ where: { id: first.routerRunId! }, data: { status: "succeeded" } });
      expect(await drainQueuedRouting(db, { routerAgentIds: agents })).toBe(1);
      const second = await db.reviewJob.findFirstOrThrow({
        where: { setId, outcome: "started", id: { not: first.id } },
      });
      const task = await taskOf(second.routerRunId!);
      expect(task).toContain(
        `Your earlier runs on this work already started: ${await nameOf(writer)} just now (running), from "Earlier spec ${s}" version 1.`,
      );
      expect(task).toMatch(/already started:.*\n+Read the documents and decide/);
      expect(task).not.toContain(SECRET);
    });

    it("a failed start reads as failed; another router's starts and this router's starts elsewhere are not listed", async () => {
      composed();
      const setId = await nativeSet(`Scoped ${s}`);
      const otherSet = await nativeSet(`Elsewhere ${s}`);
      const id = await doc({ setId, option: null, title: `Scoped spec ${s}` });
      const elsewhere = await doc({ setId: otherSet, option: null, title: `Elsewhere spec ${s}` });
      // An earlier run of this router on this set, whose child failed.
      const mine = await db.run.create({ data: { agentId: router, status: "succeeded" } });
      await child(mine.id, "failed");
      // router2 on the same set, and this router on another set: each with a running child of another writer.
      const theirs = await db.run.create({ data: { agentId: router2, status: "succeeded" } });
      const away = await db.run.create({ data: { agentId: router, status: "succeeded" } });
      const otherWriter = await agent({ documentTools: writeSetting });
      for (const parentRunId of [theirs.id, away.id])
        await db.run.create({ data: { agentId: otherWriter, parentRunId, status: "running" } });
      const event = async (documentId: string) =>
        (
          await db.documentReviewEvent.create({
            data: {
              documentId,
              versionNumber: 1,
              kind: "submitted",
              fromState: "draft",
              toState: "in_review",
              actorPrincipalId: owner.id,
            },
          })
        ).id;
      await db.reviewJob.createMany({
        data: [
          { routerAgentId: router, setId, documentId: id, reviewEventId: await event(id), routerRunId: mine.id },
          { routerAgentId: router2, setId, documentId: id, reviewEventId: await event(id), routerRunId: theirs.id },
          {
            routerAgentId: router,
            setId: otherSet,
            documentId: elsewhere,
            reviewEventId: await event(elsewhere),
            routerRunId: away.id,
          },
        ].map((j) => ({ ...j, outcome: "started" })),
      });
      await submit(id);
      await settle();
      const started = await db.reviewJob.findFirstOrThrow({
        where: { setId, routerAgentId: router, outcome: "started", routerRunId: { not: mine.id } },
      });
      const task = await taskOf(started.routerRunId!);
      expect(task).toContain(
        `Your earlier runs on this work already started: ${await nameOf(writer)} just now (failed), from "Scoped spec ${s}" version 1.`,
      );
      expect(task).not.toContain(await nameOf(otherWriter));
      expect(task).not.toContain(SECRET);
    });
  });

  it("a work linked to an issue starts its router with that issue; unlinked work starts with none (rule 4)", async () => {
    install();
    const item = await db.workItem.create({
      data: { provider: "jira", key: `RR${s.toUpperCase()}-1`, scopeKey: `RR${s.toUpperCase()}` },
    });
    workItems.push(item.id);
    const setId = await nativeSet(`Linked ${s}`);
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "run" } });
    const inSet = await doc({ setId, option: null });
    const loose = await doc();
    await routed(loose);
    const own = await doc();
    await routed(own);
    await db.workIssueLink.create({ data: { workItemId: item.id, documentId: own, source: "person" } });
    await submit(inSet);
    await submit(loose);
    await submit(own);
    await settle();
    expect(calls).toHaveLength(3);
    const byDoc = (id: string) => calls.find((c) => c.documentIds.includes(id))!;
    expect(byDoc(inSet).workItemId).toBe(item.id);
    expect(byDoc(loose).workItemId ?? null).toBeNull();
    expect(byDoc(own).workItemId).toBe(item.id);
  });

  it("the composed start records a routed attribution on the router run, which counts its spend; none without an issue", async () => {
    const executor = { async start() {}, async stop() {} };
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: reviewRouterStarter({ db, executor: () => executor, cipher }),
        track: (work) => void pending.push(work),
      }),
    );
    const item = await db.workItem.create({
      data: { provider: "jira", key: `RR${s.toUpperCase()}-2`, scopeKey: `RR${s.toUpperCase()}`, title: "kept" },
    });
    workItems.push(item.id);
    const setId = await nativeSet(`Attributed ${s}`);
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "run" } });
    const id = await doc({ setId, option: null });
    await submit(id);
    const plain = await doc();
    await routed(plain);
    await submit(plain);
    await settle();
    const runOf = async (docId: string) => {
      const grant = await db.runDocumentGrant.findFirstOrThrow({ where: { documentId: docId } });
      return grant.runId;
    };
    const attributions = await db.runAttribution.findMany({ where: { runId: await runOf(id) } });
    expect(attributions.map((a) => [a.workItemId, a.source])).toEqual([[item.id, "routed"]]);
    expect(await db.runAttribution.count({ where: { runId: await runOf(plain) } })).toBe(0);
    // The key-only intent leaves the stored WorkItem's fields alone.
    expect((await db.workItem.findUniqueOrThrow({ where: { id: item.id } })).title).toBe("kept");
  });

  it("queued actions drained into one router run carry the work's issue", async () => {
    install();
    liveRuns = true;
    const item = await db.workItem.create({
      data: { provider: "jira", key: `RR${s.toUpperCase()}-3`, scopeKey: `RR${s.toUpperCase()}` },
    });
    workItems.push(item.id);
    const setId = await nativeSet(`Queued ${s}`);
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "run" } });
    const flows = await Promise.all([1, 2].map((n) => doc({ setId, option: null, title: `Q ${n}` })));
    await Promise.all(flows.map((id) => submit(id)));
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].workItemId).toBe(item.id);
    const first = await db.reviewJob.findFirstOrThrow({ where: { setId, outcome: "started" } });
    await db.run.update({ where: { id: first.routerRunId! }, data: { status: "succeeded" } });
    calls = [];
    expect(await drainQueuedRouting(db, { routerAgentIds: agents })).toBe(1);
    expect(calls[0].workItemId).toBe(item.id);
  });

  it("a reservation left starting past its TTL is settled: started if its run exists, route_failed if not", async () => {
    install();
    const id = await doc();
    const event = () =>
      db.documentReviewEvent.create({
        data: { documentId: id, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
      });
    const run = await db.run.create({ data: { agentId: router } });
    const ran = await db.reviewJob.create({
      data: {
        reviewEventId: (await event()).id,
        documentId: id,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "starting",
      },
    });
    const lost = await db.reviewJob.create({
      data: { reviewEventId: (await event()).id, documentId: id, routerAgentId: router, outcome: "starting" },
    });
    const rider = await db.reviewJob.create({
      data: {
        reviewEventId: (await event()).id,
        documentId: id,
        routerAgentId: router,
        outcome: "combined",
        combinedIntoId: lost.id,
      },
    });
    const fresh = await db.reviewJob.create({
      data: { reviewEventId: (await event()).id, documentId: id, routerAgentId: router, outcome: "starting" },
    });
    await db.$executeRaw`UPDATE "ReviewJob" SET "updatedAt" = now() - interval '10 minutes' WHERE "id" IN (${ran.id}, ${lost.id})`;
    await drainQueuedRouting(db, { routerAgentIds: agents });
    const outcome = async (jobId: string) => (await db.reviewJob.findUniqueOrThrow({ where: { id: jobId } })).outcome;
    expect(await outcome(ran.id)).toBe("started");
    expect(await outcome(lost.id)).toBe("route_failed");
    expect(await outcome(rider.id)).toBe("route_failed");
    // A reservation inside its TTL is still starting.
    expect(await outcome(fresh.id)).toBe("starting");
  });

  it("an agent's own action under a router run continues that job (rootJobId)", async () => {
    install();
    const first = await doc();
    await routed(first);
    await submit(first);
    await settle();
    const job1 = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job1.rootJobId).toBeNull();
    const child = await db.run.create({ data: { agentId: writer, parentRunId: job1.routerRunId! } });
    const second = await doc();
    await routed(second);
    await submitForReview(db, cipher, {
      documentId: second,
      viewer: { kind: "agent", agentId: writer, runId: child.id },
      reviewers: [ann.id],
    });
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].task).toContain("By: an agent.");
    const job2 = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[1].jobId } });
    expect(job2.rootJobId).toBe(job1.id);
    // The router run is visible to the person whose job it continues.
    expect(job2.startedById).toBe(owner.id);
    expect(calls[1].triggeredById).toBe(owner.id);
  });

  it("every other kind of action routes once", async () => {
    install();
    const id = await doc({ title: "Kinds" });
    await routed(id);
    const seen: string[] = [];
    const step = async (act: () => Promise<unknown>, kind: string, on = "Kinds") => {
      const before = calls.length;
      await act();
      await settle();
      expect(calls.length - before, kind).toBe(1);
      expect(calls.at(-1)!.task).toContain(`Review action: ${kind.replace(/_/g, " ")} on ${on} `);
      seen.push(kind);
    };
    await step(() => submit(id), "submitted");
    // A change of reviewers while one still owes a verdict starts nothing: it waits as a verdict does (#721).
    const before = calls.length;
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, owner.id] });
    await settle();
    expect(calls.length).toBe(before);
    const changed = (await eventsOf(id)).find((e) => e.kind === "reviewers_changed")!;
    expect((await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: changed.id } })).outcome).toBe(
      "awaiting_verdicts",
    );
    // A verdict while another reviewer (the owner) still owes one starts nothing: its job waits for them (#721).
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    await settle();
    expect(calls.length).toBe(before);
    const requested = (await eventsOf(id)).find((e) => e.kind === "changes_requested")!;
    expect((await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: requested.id } })).outcome).toBe(
      "awaiting_verdicts",
    );
    await step(
      () => forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "ship it" }),
      "force_approved",
    );
    await step(() => reopenDocument(db, cipher, { documentId: id, viewer: as(owner) }), "reopened");
    await step(() => setArchived(db, { documentId: id, viewer: as(owner), archived: true }), "archived");
    await step(() => setArchived(db, { documentId: id, viewer: as(owner), archived: false }), "unarchived");
    // A reject is an action on a set's document: it routes as that action on the set.
    const setId = await nativeSet(`Reject ${s}`);
    const a = await doc({ setId, option: "a", title: "Kinds" });
    await doc({ setId, option: "b" });
    await submit(a);
    await settle();
    await step(
      () => rejectDocument(db, cipher, { documentId: a, viewer: as(owner), note: "no" }),
      "rejected",
      `Reject ${s}`,
    );
    expect(seen).toHaveLength(6);
  });

  it("finished_routes_once_with_task_action_finished", async () => {
    install();
    const id = await doc({ title: "Research notes" });
    await routed(id);
    await finishDocument(db, cipher, {
      documentId: id,
      viewer: { kind: "agent", agentId: writer, runId: `rr-fin-${s}` },
      note: `read it, key ${SECRET}`,
    });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: finished on Research notes (version 1).");
    expect(calls[0].task).toContain(`Documents: ${id} (Research notes, closed · finished).`);
    // The finish note reaches the router as stored: redacted.
    expect(calls[0].task).not.toContain(SECRET);
    expect(calls[0].task).toContain("read it, key [REDACTED]");
    // The same action's hooks again: the event already has its job, so nothing starts.
    const finished = (await eventsOf(id)).find((e) => e.kind === "finished")!;
    await runReviewHooks(db, { documentId: id, eventIds: [finished.id], actorId: null });
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("reworked_not_routed", async () => {
    install();
    const id = await doc({ title: "Rework" });
    await routed(id);
    await finishDocument(db, cipher, { documentId: id, viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(1);
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Spec\n\nv2",
      via: "editor",
      createdById: owner.id,
    });
    await settle();
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(["finished", "reworked"]);
    expect(calls).toHaveLength(1);
    const reworked = (await eventsOf(id)).find((e) => e.kind === "reworked")!;
    expect(await db.reviewJob.count({ where: { reviewEventId: reworked.id } })).toBe(0);
  });

  it("an alternative's finish finds the group's job however many member finishes came after it", async () => {
    const setId = await nativeSet(`Many ${s}`);
    const a = await doc({ setId, option: "many-a" });
    const b = await doc({ setId, option: "many-b" });
    const t0 = Date.now() - 3600_000;
    const finished = (documentId: string, i: number) =>
      db.documentReviewEvent.create({
        data: {
          documentId,
          kind: "finished",
          fromState: "draft",
          toState: "finished",
          versionNumber: 1,
          actorPrincipalId: owner.id,
          createdAt: new Date(t0 + i * 1000),
        },
      });
    await finished(a, 0);
    // More member finishes after a's than any page of them: the one that carries the job is the last.
    let last = { id: "" };
    for (let i = 1; i <= 55; i++) last = await finished(b, i);
    await db.reviewJob.create({ data: { reviewEventId: last.id, documentId: b, routerAgentId: router } });
    try {
      expect(await groupFinishJobEventId(db, { documentId: a, setId, option: "many-a" })).toBe(last.id);
      // The caller's known jobs answer for the document's own finish without a lookup.
      expect(
        await groupFinishJobEventId(db, { documentId: b, setId, option: "many-b", jobEventIds: new Set([last.id]) }),
      ).toBe(last.id);
    } finally {
      await db.reviewJob.deleteMany({ where: { reviewEventId: last.id } });
    }
  });

  it("a group of finished alternatives routes from the finish that completes it, with the whole group", async () => {
    install();
    const setId = await nativeSet(`Sketches ${s}`);
    const a = await doc({ setId, option: "sketch-a" });
    const b = await doc({ setId, option: "sketch-b" });
    // The Review tab reads the same rule: finishing a now would not reach the router (b is still Working).
    const finishRoutes = async (id: string) => (await getReviewView(db, id, as(owner))).routing!.finishRoutes;
    expect(await finishRoutes(a)).toBe(false);
    await finishDocument(db, cipher, { documentId: a, viewer: as(owner) });
    await settle();
    // b is still Working: a's finish does not route.
    expect(calls).toHaveLength(0);
    expect(await finishRoutes(a)).toBe(false);
    // b is the last open member: its finish routes, as the view says.
    expect(await finishRoutes(b)).toBe(true);
    await finishDocument(db, cipher, { documentId: b, viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(1);
    const bFinished = (await eventsOf(b)).find((e) => e.kind === "finished")!;
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } })).reviewEventId).toBe(bFinished.id);
    // a's Review tab shows the group's job as a's own routing: its finish went with b's.
    const aRouting = (await getReviewView(db, a, as(owner))).routing!;
    expect(aRouting.finishJobEventId).toBe(bFinished.id);
    expect(aRouting.jobs.map((j) => j.eventId)).toContain(bFinished.id);
    expect((await getReviewView(db, b, as(owner))).routing!.finishJobEventId).toBe(bFinished.id);
    expect(aRouting.now).toBeInstanceOf(Date);
    expect(calls[0].task).toContain(`Review action: finished on Sketches ${s} (version 1).`);
    expect(calls[0].task).toContain(`${a} (sketch-a, Spec, closed · finished)`);
    expect(calls[0].task).toContain(`${b} (sketch-b, Spec, closed · finished)`);
    expect(calls[0].documentIds.sort()).toEqual([a, b].sort());
    // Rework a (not routed), then finish it again: the group is complete again, so it routes again.
    await publishVersion(db, cipher, { documentId: a, markdown: "# Spec\n\nv2", via: "editor", createdById: owner.id });
    await settle();
    expect(calls).toHaveLength(1);
    await finishDocument(db, cipher, { documentId: a, viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].task).toContain(`Review action: finished on Sketches ${s} (version 2).`);
  });

  it("replaced documents route once, as one action, for the newer document's set", async () => {
    install();
    const setId = await nativeSet(`Rounds ${s}`);
    const r1 = await doc({ setId, option: null, title: "Round 1" });
    const r2 = await doc({ setId, option: null, title: "Round 2" });
    const r3 = await doc({ setId, option: null, title: "Round 3" });
    await replaceDocuments(db, cipher, { byDocumentId: r3, replacedIds: [r1, r2], viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: replaced on Round 3");
    expect(calls[0].documentIds.sort()).toEqual([r1, r2, r3].sort());
    // Reopening a replaced document routes as any reopen does.
    await reopenDocument(db, cipher, { documentId: r1, viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].task).toContain("Review action: reopened on Round 1");
  });

  it("a person's stage close routes once, as a stage close on the set; the router's own close routes nothing", async () => {
    install();
    const setId = await nativeSet(`Directions ${s}`);
    const a = await doc({ setId, option: "dir-a", title: "Direction A" });
    const b = await doc({ setId, option: "dir-b", title: "Direction B" });
    await closeStage(db, cipher, { setId, outcome: "declined", viewer: as(owner), note: "Pivoted" });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: stage closed on Directions ${s} (version 1).`);
    expect(calls[0].task).not.toContain("was chosen");
    expect(calls[0].task).toContain('Note from Olive Owner: "Pivoted"');
    expect(calls[0].documentIds).toEqual(expect.arrayContaining([a, b]));
    calls = [];
    const other = await nativeSet(`Directions 2 ${s}`);
    await doc({ setId: other, option: "dir-c" });
    const run = await db.run.create({ data: { agentId: router } });
    await closeStage(db, cipher, {
      setId: other,
      outcome: "declined",
      viewer: { kind: "agent", agentId: router, runId: run.id },
    });
    await settle();
    expect(calls).toHaveLength(0);
  });

  it("a finished alternative routes nothing while another of its group is waiting", async () => {
    install();
    const setId = await nativeSet(`Drafts ${s}`);
    const a = await doc({ setId, option: "draft-a" });
    const b = await doc({ setId, option: "draft-b" });
    await submit(b);
    await settle();
    calls = [];
    await finishDocument(db, cipher, { documentId: a, viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(0);
  });

  it("a finished document of a set that is not an option routes every time", async () => {
    install();
    const setId = await nativeSet(`Work ${s}`);
    const a = await doc({ setId, option: null, title: "Notes" });
    await doc({ setId, option: null, title: "Other" });
    await finishDocument(db, cipher, { documentId: a, viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(1);
    await publishVersion(db, cipher, { documentId: a, markdown: "# Spec\n\nv2", via: "editor", createdById: owner.id });
    await finishDocument(db, cipher, { documentId: a, viewer: as(owner) });
    await settle();
    expect(calls).toHaveLength(2);
  });

  it("a rework keeps the native set's approval current: a document leaving Closed ends a claimed approval", async () => {
    install();
    const setId = await nativeSet(`Approved ${s}`);
    const a = await doc({ setId, option: null });
    await submit(a);
    await approve(a);
    await settle();
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).approvedAt).not.toBeNull();
    // Stand-in for a set whose approval is claimed with a finished member (Task 7 owns the claim rule): mark a
    // finished, then publish onto it.
    await db.document.update({ where: { id: a }, data: { reviewState: "finished" } });
    await publishVersion(db, cipher, { documentId: a, markdown: "# Spec\n\nv2", via: "editor", createdById: owner.id });
    await settle();
    expect((await db.document.findUniqueOrThrow({ where: { id: a } })).reviewState).toBe("draft");
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).approvedAt).toBeNull();
  });

  it("the note in the task is the stored one, redacted against the document agent's secret values", async () => {
    install();
    const id = await doc();
    await routed(id);
    await submit(id, `token ${SECRET} inside`);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).not.toContain(SECRET);
    expect(calls[0].task).toContain("[REDACTED]");
  });

  it("a refused start records the refusal on the job; the review action still succeeds", async () => {
    install();
    refuse = "run_refused";
    const id = await doc();
    await routed(id);
    const view = await submit(id);
    expect(view.state).toBe("in_review");
    await settle();
    expect(calls).toHaveLength(1);
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job).toMatchObject({ outcome: "run_refused", routerRunId: null });
  });

  const installPlanHook = () =>
    setPlanReviewHook(
      createPlanReviewHook({
        postIssueNotice: async () => {},
        startTicket: async () => ({ refused: "unused" }),
        mentionHandle: async () => null,
        secretValues: async () => [],
        track: (work) => void pending.push(work),
      }),
    );
  let planNumber = 700 + Math.floor(Math.random() * 1000);
  /** plan.md approved, c.md and d.md submitted to Ann; the plan's shared set carries the router. */
  const planFixture = async (onApproved: "build" | "notify") => {
    const plannerId = await agent({
      kind: "coding",
      codingProfile: {
        create: {
          repository: `o/rr-${s}`,
          protectedPaths: [],
          planDocument: {
            store: "wardby",
            onApproved,
            ...(onApproved === "build" ? { builderAgentId: writer } : {}),
          },
        },
      },
    });
    const number = ++planNumber;
    const fixture = await createPlanSetFixture(db, {
      plannerId,
      ownerId: owner.id,
      repository: `o/rr-${s}`,
      number,
      documents: [
        { path: "plan.md", content: "# Plan\n", version: 1 },
        { path: "c.md", content: "c", version: 1, reviewState: "draft" },
        { path: "d.md", content: "d", version: 1, reviewState: "draft" },
      ],
    });
    const setId = (
      await db.documentSet.create({ data: { agentId: plannerId, ownerId: owner.id, routerAgentId: router } })
    ).id;
    await db.planSet.update({ where: { id: fixture.planSetId }, data: { setId } });
    await db.document.updateMany({ where: { planSetId: fixture.planSetId }, data: { setId } });
    const [c, d] = [fixture.documentIds["c.md"], fixture.documentIds["d.md"]];
    await submit(c);
    await submit(d);
    await settle();
    calls = [];
    return { number, c, d, planSetId: fixture.planSetId, plannerId };
  };

  it("a plan set routes the approval its plan hook claimed; a build planner's task says the builder started", async () => {
    install();
    installPlanHook();
    const { number, c, d } = await planFixture("build");
    await approve(c);
    await settle();
    expect(calls).toEqual([]);
    await approve(d);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: approved on Plan ${number} (version 1).`);
    expect(calls[0].task).toContain("The builder for this plan was already started.");
    expect(calls[0].documentIds).toHaveLength(3);
  });

  it("a completing force approval on a build plan says the builder started; a notify plan never does", async () => {
    install();
    installPlanHook();
    const build = await planFixture("build");
    await approve(build.c);
    await forceApprove(db, cipher, { documentId: build.d, viewer: as(owner), note: "go" });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: force approved on Plan ${build.number}`);
    expect(calls[0].task).toContain("The builder for this plan was already started.");
    calls = [];
    const notify = await planFixture("notify");
    await approve(notify.c);
    await approve(notify.d);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: approved on Plan ${notify.number}`);
    expect(calls[0].task).not.toContain("builder");
  });

  it("an extra approval on an already-approved plan set starts no second job", async () => {
    install();
    installPlanHook();
    const { c, d } = await planFixture("notify");
    await approve(c);
    await approve(d);
    await settle();
    expect(calls).toHaveLength(1);
    // Another approved event on a document of the approved set: the plan hook claims nothing, so nothing routes.
    const extra = await db.documentReviewEvent.create({
      data: {
        documentId: d,
        actorPrincipalId: owner.id,
        kind: "approved",
        fromState: "approved",
        toState: "approved",
        versionNumber: 1,
      },
    });
    await runReviewHooks(db, { documentId: d, eventIds: [extra.id], actorId: owner.id });
    await settle();
    expect(calls).toHaveLength(1);
    expect(await db.reviewJob.count({ where: { reviewEventId: extra.id } })).toBe(0);
  });

  it("a plan's option labels and paths are redacted against the planner's secret values in the task", async () => {
    install();
    installPlanHook();
    const { c, d, plannerId } = await planFixture("notify");
    await attachSecret(plannerId, `RR_KEY_${s}`, owner.id, db);
    // Older rows: labels copied raw from the plan path, before publish redacted them.
    await db.document.update({ where: { id: c }, data: { option: `c-${SECRET}`, planPath: `c-${SECRET}.md` } });
    await db.document.update({ where: { id: d }, data: { option: null, planPath: `d-${SECRET}.md` } });
    await chooseOption(db, cipher, { documentId: c, viewer: as(ann), versionNumber: 1, reject: [d] });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain('Option "c-[REDACTED]" was chosen; d-[REDACTED].md were rejected.');
    expect(calls[0].task).toContain(`${c} (c-[REDACTED],`);
    expect(calls[0].task).toContain(`${d} (d-[REDACTED].md,`);
    expect(calls[0].task).not.toContain(SECRET);
  });

  it("loading the planner's secret values failing starts nothing and records route_failed", async () => {
    install();
    installPlanHook();
    const { c, d } = await planFixture("notify");
    secretValues = async () => {
      throw new Error("secrets unavailable");
    };
    await chooseOption(db, cipher, { documentId: c, viewer: as(ann), versionNumber: 1, reject: [d] });
    await settle();
    expect(calls).toEqual([]);
    const event = (await eventsOf(c)).find((e) => e.kind === "approved")!;
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: event.id } });
    expect(job).toMatchObject({ outcome: "route_failed", routerRunId: null });
  });

  it("a start that throws leaves the job with outcome route_failed; the action still succeeds", async () => {
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: async (input) => {
          calls.push(input);
          throw new Error("boom");
        },
        track: (work) => void pending.push(work),
      }),
    );
    const id = await doc();
    await routed(id);
    expect((await submit(id)).state).toBe("in_review");
    await settle();
    expect(calls).toHaveLength(1);
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job).toMatchObject({ outcome: "route_failed", routerRunId: null });
  });

  it("the composed start with a dispatch that throws leaves the job route_failed; the action still succeeds", async () => {
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: reviewRouterStarter({
          db,
          executor: () => ({ async start() {}, async stop() {} }),
          cipher,
          dispatch: async () => {
            throw new Error("boom");
          },
        }),
        track: (work) => void pending.push(work),
      }),
    );
    const id = await doc();
    await routed(id);
    expect((await submit(id)).state).toBe("in_review");
    await settle();
    const event = (await eventsOf(id))[0];
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: event.id } });
    expect(job).toMatchObject({ outcome: "route_failed", routerRunId: null });
  });

  it("the composed start (real dispatch) makes a review_action run with the task, its job link and grants", async () => {
    const started: string[] = [];
    const executor = {
      async start(runId: string) {
        started.push(runId);
      },
      async stop() {},
    };
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: reviewRouterStarter({ db, executor: () => executor, cipher }),
        track: (work) => void pending.push(work),
      }),
    );
    const id = await doc({ title: "Composed" });
    await routed(id);
    await submit(id);
    await settle();
    const event = (await eventsOf(id))[0];
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: event.id } });
    expect(job.outcome).toBe("started");
    const run = await db.run.findUniqueOrThrow({ where: { id: job.routerRunId! } });
    expect(run).toMatchObject({ agentId: router, trigger: "review_action", triggeredById: owner.id });
    expect(run.taskOverride).toContain("Review action: submitted on Composed (version 1).");
    expect(started).toEqual([run.id]);
    const grants = await db.runDocumentGrant.findMany({ where: { runId: run.id } });
    expect(grants.map((g) => g.documentId)).toEqual([id]);
    // Not a router any more by the time it starts: refused, no run.
    const other = await doc();
    await routed(other);
    await db.agent.update({ where: { id: router }, data: { router: false } });
    try {
      const startRouter = reviewRouterStarter({ db, executor: () => executor, cipher });
      const job2 = await db.reviewJob.create({ data: { reviewEventId: `rr-${s}-x`, routerAgentId: router } });
      expect(
        await startRouter({
          routerAgentId: router,
          task: "t",
          triggeredById: null,
          jobId: job2.id,
          documentIds: [other],
        }),
      ).toEqual({ refused: "review_router_invalid" });
      expect(await db.runDocumentGrant.count({ where: { documentId: other } })).toBe(0);
    } finally {
      await db.agent.update({ where: { id: router }, data: { router: true } });
    }
  });

  /** A planner run under `parentRunId` whose stored output is the given plan files (as a coding run stores them). */
  async function plannerRun(plannerId: string, parentRunId: string, paths: string[], number?: number, revision = "") {
    const run = await db.run.create({
      data: { agentId: plannerId, status: "succeeded", trigger: "manual", parentRunId },
    });
    await db.codingRun.create({
      data: {
        runId: run.id,
        task: "t",
        repository: `o/rr-${s}`,
        baseRef: "main",
        headRef: `wardby/run-${run.id}`,
        provider: "codex",
        model: "m",
        timeoutSec: 60,
        protectedPaths: [],
        budgetReservedUsd: 0.1,
        collectPlanFiles: true,
        planNumber: number ?? ++planNumber,
        issueProvider: "github",
        issueKey: `o/rr-${s}#${planNumber}`,
        planFilesStatus: "stored",
      },
    });
    await db.codingRunPlanFile.createMany({
      data: paths.map((path) => ({ runId: run.id, direction: "output", path, content: `# ${path}\n${revision}` })),
    });
    return run.id;
  }

  it("a plan published under a router's job routes once, continuing that job (no new person's job)", async () => {
    install();
    const plannerId = await agent({
      kind: "coding",
      codingProfile: {
        create: {
          repository: `o/rr-${s}`,
          protectedPaths: [],
          planDocument: { store: "wardby", reviewers: [owner.id], onApproved: "notify" },
        },
      },
    });
    const routerRun = await db.run.create({ data: { agentId: router, status: "running", trigger: "review_action" } });
    const root = await db.reviewJob.create({
      data: {
        reviewEventId: `rr-root-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: routerRun.id,
        startedById: ann.id,
        outcome: "started",
      },
    });
    const runId = await plannerRun(plannerId, routerRun.id, ["plan.md", "api.md", "ui.md"]);
    const published = await publishPlanFromRun(db, { cipher, origin: null }, runId);
    expect(published && "documents" in published ? published.documents : []).toHaveLength(3);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].routerAgentId).toBe(router);
    expect(calls[0].documentIds).toHaveLength(3);
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job.rootJobId).toBe(root.id);
    // The job's person, not the plan's owner, and the root counted the start.
    expect(job.startedById).toBe(ann.id);
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: root.id } })).startsUsed).toBe(1);
    const jobs = await db.reviewJob.findMany({ where: { routerAgentId: router, createdAt: { gte: root.createdAt } } });
    expect(jobs.filter((j) => j.rootJobId === null).map((j) => j.id)).toEqual([root.id]);
  });

  it("a plan republished after changes were requested routes its revision once", async () => {
    install();
    const plannerId = await agent({
      kind: "coding",
      reviewRouterId: router,
      codingProfile: {
        create: {
          repository: `o/rr-${s}`,
          protectedPaths: [],
          planDocument: { store: "wardby", reviewers: [owner.id], onApproved: "notify" },
        },
      },
    });
    const top = await db.run.create({ data: { agentId: plannerId, status: "succeeded", trigger: "manual" } });
    const first = await plannerRun(plannerId, top.id, ["plan.md", "api.md"]);
    const number = (await db.codingRun.findUniqueOrThrow({ where: { runId: first } })).planNumber!;
    await publishPlanFromRun(db, { cipher, origin: null }, first);
    await settle();
    expect(calls).toHaveLength(1);
    const api = await db.document.findFirstOrThrow({ where: { planSet: { agentId: plannerId }, planPath: "api.md" } });
    await reviewDocument(db, cipher, {
      documentId: api.id,
      viewer: as(owner),
      verdict: "request_changes",
      versionNumber: 1,
    });
    await settle();
    calls = [];
    const second = await plannerRun(plannerId, top.id, ["plan.md", "api.md"], number, "revised\n");
    await publishPlanFromRun(db, { cipher, origin: null }, second);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: revised on Plan");
  });

  it("agent-made review actions inside one job stop at the router's maxStartsPerDecision", async () => {
    install();
    const limited = await agent({ router: true, description: "limited", maxStartsPerDecision: 2 });
    const routedDoc = async () => {
      const id = await doc();
      await db.document.update({ where: { id }, data: { routerAgentId: limited } });
      return id;
    };
    await submit(await routedDoc());
    await settle();
    expect(calls).toHaveLength(1);
    const rootJobId = calls[0].jobId;
    // Each router run's child submits another routed document: every such run continues the job.
    for (let i = 0; i < 3; i++) {
      const parent = (await db.reviewJob.findUniqueOrThrow({ where: { id: calls.at(-1)!.jobId } })).routerRunId!;
      const child = await db.run.create({ data: { agentId: writer, parentRunId: parent } });
      await submitForReview(db, cipher, {
        documentId: await routedDoc(),
        viewer: { kind: "agent", agentId: writer, runId: child.id },
        reviewers: [ann.id],
      });
      await settle();
    }
    expect(calls).toHaveLength(3);
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: rootJobId } })).startsUsed).toBe(2);
    const stopped = await db.reviewJob.findMany({ where: { rootJobId, outcome: "review_route_limit" } });
    expect(stopped).toHaveLength(1);
    expect(stopped[0].routerRunId).toBeNull();
  });

  it("a router its owner revoked execute on is no longer reached: the writer's reviewRouter and a document's routerAgentId", async () => {
    install();
    const bobRouter = await agent({ router: true, description: "bob routes", ownerId: bob.id });
    const grant = await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: bobRouter,
        granteeKind: "principal",
        granteePrincipalId: owner.id,
        granteeKey: `principal:${owner.id}`,
        level: "execute",
        grantedById: bob.id,
      },
    });
    const fallbackWriter = await agent({ reviewRouterId: bobRouter });
    const id = await doc({ agentId: fallbackWriter });
    await submit(id);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([bobRouter]);
    // Bob revokes: the writer's reviews no longer start Bob's router, and no job is claimed.
    await db.resourceGrant.delete({ where: { id: grant.id } });
    await approve(id);
    await settle();
    expect(calls).toHaveLength(1);
    const approved = (await eventsOf(id)).find((e) => e.kind === "approved")!;
    expect(await db.reviewJob.count({ where: { reviewEventId: approved.id } })).toBe(0);

    // A document's own router (as link_document sets it) needs execute too...
    const linked = await doc();
    await db.document.update({ where: { id: linked }, data: { routerAgentId: bobRouter } });
    await submit(linked);
    await settle();
    expect(calls).toHaveLength(1);
    // ...unless the router's own run tree wrote it (recorded at creation).
    const bobRun = await db.run.create({ data: { agentId: bobRouter } });
    const writerRun = await db.run.create({ data: { agentId: writer, parentRunId: bobRun.id } });
    const fromTree = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "From the tree",
        markdown: "# t",
        agentId: writer,
        runId: writerRun.id,
      })
    ).id;
    expect((await db.document.findUniqueOrThrow({ where: { id: fromTree } })).routerAgentId).toBe(bobRouter);
    await submit(fromTree);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([bobRouter, bobRouter]);
  });

  describe("editing a handed-off brief (#721 R8-4)", () => {
    /** A brief handed off: v1 finished and routed, its router's agent made the Directions set with an overview in review. */
    const handedOff = async (title: string, o: { linkBrief?: boolean } = {}) => {
      const brief = await doc({ title });
      await routed(brief);
      await finishDocument(db, cipher, { documentId: brief, viewer: as(owner) });
      await settle();
      const job = await db.reviewJob.findFirstOrThrow({ where: { documentId: brief } });
      const explorer = await db.run.create({
        data: { agentId: writer, status: "succeeded", parentRunId: job.routerRunId! },
      });
      const set = (
        await db.documentSet.create({
          data: {
            agentId: writer,
            ownerId: owner.id,
            name: `dirs-${randomUUID().slice(0, 6)}`,
            stage: "Directions",
            routerAgentId: router,
            createdByRunId: explorer.id,
          },
        })
      ).id;
      const overview = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: "Directions overview",
          markdown: o.linkBrief === false ? "# Overview\n\nNo links." : `# Overview\n\nFrom the [brief](/d/${brief}).`,
          agentId: writer,
          setId: set,
          runId: explorer.id,
        })
      ).id;
      await submit(overview);
      await settle();
      return { brief, set, overview };
    };
    const publishV2 = (brief: string) =>
      publishVersion(db, cipher, {
        documentId: brief,
        markdown: "# Spec\n\nhello, and gift orders too",
        via: "editor",
        createdById: owner.id,
      });
    /** v2 finished; `then` is the owner's answer to "its project is still running" (keep unless said). */
    const finishV2 = async (brief: string, then: "keep" | "start_over" | undefined = "keep") => {
      await publishV2(brief);
      await finishBrief(db, cipher, { documentId: brief, viewer: as(owner), ...(then ? { then } : {}) });
      await settle();
    };

    it("finishing v2 of a brief with a live project queues no router job, and Keep holds nothing (critic round 10)", async () => {
      install();
      const { brief, overview } = await handedOff("Live brief");
      const before = calls.length;
      await finishV2(brief);
      expect(calls.length).toBe(before);
      expect(await db.reviewJob.count({ where: { documentId: brief, routerRunId: { not: null } } })).toBe(1);
      expect(await documentHold(db, overview)).toBeNull();
    });

    // The decision is recorded when it is made (final review I2), so the brief never later reads as un-handed.
    it("a swallowed finish is recorded: once the first stage is approved the brief still reads handed off, never Take back", async () => {
      install();
      const { brief, overview } = await handedOff("Recorded brief");
      await finishV2(brief);
      const held = await db.reviewJob.findFirstOrThrow({
        where: { documentId: brief, routerRunId: null },
        orderBy: { createdAt: "desc" },
      });
      expect(held.outcome).toBe(BRIEF_EDIT_HELD_OUTCOME);
      // Keep, then the Directions are approved: the landing is gone, the record stays.
      await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
      const view = await getReviewView(db, brief, as(owner), cipher);
      expect(view.routing?.handoff?.started?.stage).toBe("Directions");
      expect(view.can.takeBack).toBe(false);
      // The record is not a routing row ("Not routed."): the hold says what happened.
      expect(view.routing?.jobs.some((j) => j.eventId === held.reviewEventId)).toBe(false);
    });

    // A project still running from v1 never forks a second one (critic check G4): Keep records the finish and starts
    // nothing; Start over stops the project first, then routes as a first finish.
    const keptRunning = async (brief: string) => {
      const before = calls.length;
      await finishV2(brief, "keep");
      expect(calls.length).toBe(before);
      const held = await db.reviewJob.findFirstOrThrow({
        where: { documentId: brief, routerRunId: null },
        orderBy: { createdAt: "desc" },
      });
      expect(held.outcome).toBe(BRIEF_EDIT_HELD_OUTCOME);
    };
    it("the first stage already approved: keep starts nothing", async () => {
      install();
      const { brief, overview } = await handedOff("Approved first stage");
      await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
      await keptRunning(brief);
    });
    it("the first stage declined: keep starts nothing", async () => {
      install();
      const { brief, overview } = await handedOff("Declined first stage");
      await db.document.update({ where: { id: overview }, data: { reviewState: "rejected" } });
      await keptRunning(brief);
    });
    it("a person finishing v2 of a brief whose project runs must choose: refused with project_running", async () => {
      install();
      const { brief, overview } = await handedOff("Unchosen brief");
      await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
      await publishV2(brief);
      await expect(finishBrief(db, cipher, { documentId: brief, viewer: as(owner) })).rejects.toMatchObject({
        message: "document_finish_refused",
        cause: "project_running",
      });
      expect((await db.document.findUniqueOrThrow({ where: { id: brief } })).reviewState).toBe("draft");
    });
    // The stop is itself an action its router hears (as Stop work's is); the brief's v2 is handed as a new job.
    const startsOver = async (brief: string) => {
      await finishV2(brief, "start_over");
      expect(await db.reviewJob.count({ where: { documentId: brief, routerRunId: { not: null } } })).toBe(2);
      expect(await db.reviewJob.count({ where: { documentId: brief, outcome: BRIEF_EDIT_HELD_OUTCOME } })).toBe(0);
    };
    it("start over: the running project is stopped, then v2 routes as a first finish", async () => {
      install();
      const { brief, overview, set } = await handedOff("Start over brief");
      await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
      await startsOver(brief);
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: set } })).workState).toBe("stopped");
    });
    it("start over while the first stage is in review: stopped, never held", async () => {
      install();
      const { brief, overview, set } = await handedOff("Start over in review");
      await startsOver(brief);
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: set } })).workState).toBe("stopped");
      expect(await documentHold(db, overview)).toBeNull();
    });
    // Started from the brief by its router: written from it whether or not its text links it (critic check G2).
    it("a first stage that never links the brief still keeps the edit from routing", async () => {
      install();
      const { brief, overview } = await handedOff("Unlinked first stage", { linkBrief: false });
      const before = calls.length;
      await finishV2(brief);
      expect(calls.length).toBe(before);
      expect(await documentHold(db, overview)).toBeNull();
    });
    // A draft is never held (final review I6): it holds an edit only while its writer may still submit it.
    it("a first stage left as a draft with no writer running: keep starts nothing", async () => {
      install();
      const { brief, overview } = await handedOff("Draft first stage");
      await db.document.update({ where: { id: overview }, data: { reviewState: "draft" } });
      await keptRunning(brief);
    });
    it("a first stage still a draft while its writer runs: finishing v2 forks nothing", async () => {
      install();
      const { brief, overview, set } = await handedOff("Draft writing");
      await db.document.update({ where: { id: overview }, data: { reviewState: "draft" } });
      const made = await db.documentSet.findUniqueOrThrow({ where: { id: set }, select: { createdByRunId: true } });
      await db.run.update({ where: { id: made.createdByRunId! }, data: { status: "running" } });
      const before = calls.length;
      await finishV2(brief);
      expect(calls.length).toBe(before);
    });
    it("a parked project is still its project: keep starts nothing", async () => {
      install();
      const { brief, set } = await handedOff("Parked brief");
      await db.documentSet.update({ where: { id: set }, data: { workState: "parked" } });
      await keptRunning(brief);
    });
    it("the router's agent still running before any stage exists: finishing v2 forks nothing", async () => {
      install();
      const brief = await doc({ title: "Early brief" });
      await routed(brief);
      await finishDocument(db, cipher, { documentId: brief, viewer: as(owner) });
      await settle();
      const job = await db.reviewJob.findFirstOrThrow({ where: { documentId: brief } });
      await db.run.create({ data: { agentId: writer, status: "running", parentRunId: job.routerRunId! } });
      const before = calls.length;
      await finishV2(brief);
      expect(calls.length).toBe(before);
    });

    /** The Directions approved; the router it started had its agent write the Critique, now in review. */
    const withCritique = async (title: string) => {
      const first = await handedOff(title);
      await approve(first.overview);
      await settle();
      const job = await db.reviewJob.findFirstOrThrow({
        where: { setId: first.set, routerRunId: { not: null } },
        orderBy: { createdAt: "desc" },
      });
      const critic = await db.run.create({
        data: { agentId: writer, status: "succeeded", parentRunId: job.routerRunId! },
      });
      const set = (
        await db.documentSet.create({
          data: {
            agentId: writer,
            ownerId: owner.id,
            name: `crit-${randomUUID().slice(0, 6)}`,
            stage: "Critique",
            routerAgentId: router,
            createdByRunId: critic.id,
          },
        })
      ).id;
      const critique = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: "Critique",
          markdown: "# Critique\n\nFrom the directions.",
          agentId: writer,
          setId: set,
          runId: critic.id,
        })
      ).id;
      await submit(critique);
      await settle();
      return { ...first, critiqueSet: set, critique };
    };

    it("lists the stages so far, first to current, for the redo picker", async () => {
      install();
      const p = await withCritique("Stages brief");
      const stages = await briefStages(db, p.brief);
      expect(stages.map((s) => [s.setId, s.label])).toEqual([
        [p.set, "Directions"],
        [p.critiqueSet, "Critique"],
      ]);
    });

    // Redo from a later stage (the user's three-choice finish): the stages before it stay as approved, the chosen
    // one and every one after it are stopped, and the router of the stage before it is asked again, told the brief
    // changed, so it starts the chosen stage again from the new version.
    it("redo from the Critique: the Critique is stopped, the Directions stay approved, and their router starts again", async () => {
      install();
      const p = await withCritique("Redo brief");
      const before = calls.length;
      const jobsBefore = await db.reviewJob.count({ where: { setId: p.set, routerRunId: { not: null } } });
      await publishV2(p.brief);
      await finishBrief(db, cipher, { documentId: p.brief, viewer: as(owner), then: "redo", redoFrom: p.critiqueSet });
      await settle();
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: p.critiqueSet } })).workState).toBe("stopped");
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: p.set } })).workState).toBeNull();
      expect((await db.document.findUniqueOrThrow({ where: { id: p.overview } })).reviewState).toBe("approved");
      expect((await db.document.findUniqueOrThrow({ where: { id: p.brief } })).reviewState).toBe("finished");
      // No second project from the brief: its finish is held as Keep's is.
      expect(await db.reviewJob.count({ where: { documentId: p.brief, routerRunId: { not: null } } })).toBe(1);
      // The Critique's router hears its stop (as Stop work's always is); the Directions' router hears the brief changed.
      const asked = calls.slice(before).filter((c) => c.task.includes("Review action: brief changed"));
      expect(asked).toHaveLength(1);
      const task = asked[0].task;
      expect(task).toContain(`brief ${p.brief}`);
      expect(task).toContain("version 2");
      // Named, so the router rebuilds the Critique and not the stage it is asked on (critic round 11).
      expect(task).toContain(`Critique (set ${p.critiqueSet}`);
      expect(task).toContain("do not build it or its stage again");
      expect(await db.reviewJob.count({ where: { setId: p.set, routerRunId: { not: null } } })).toBe(jobsBefore + 1);
      // The stopped Critique says it is being built again (critic round 11).
      expect((await getReviewView(db, p.critique, as(owner), cipher)).workRebuilt).toBe(true);
      // The brief's card reads the redo, never "kept the earlier work running".
      const finish = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: p.brief, kind: "finished", versionNumber: 2 },
      });
      // As in a real redo, the Directions' router is still deciding: the project is open, not done.
      const asking = await db.reviewJob.findFirstOrThrow({
        where: { setId: p.set, routerRunId: { not: null } },
        orderBy: { createdAt: "desc" },
      });
      await db.run.update({ where: { id: asking.routerRunId! }, data: { status: "running" } });
      const view = await getReviewView(db, p.brief, as(owner), cipher);
      expect(view.routing?.redoneFinishes).toEqual([{ eventId: finish.id, stage: "Critique" }]);
      // Its Routing log shows the router asked to build the Critique again (critic round 13), named as a redo.
      const redoJob = view.routing?.jobs.find((j) => j.briefChanged);
      expect(redoJob?.briefChanged).toEqual({ stage: "Critique", version: 2 });
      expect(redoJob?.eventId).not.toBe(finish.id);
      // Its add-to-brief line says the Critique is being built again, not that it still runs (critic round 11).
      expect(view.addToBrief).toBe(briefRebuildingText("Critique"));
      // Its state line names the redo, never "Directions started" alone (critic round 12).
      expect(view.stateLine?.label).toBe("Sent on · building Critique again");
      expect(view.stateLine?.sentence).toBe("Building Critique again from v2; the stages before it were kept.");
      expect(view.routing?.keptFinishes ?? []).not.toContain(finish.id);
      // Next never names the stopped Critique (critic round 12): the Directions until the new one is written.
      expect((await briefCurrentStage(db, p.brief, as(owner)))?.setId).toBe(p.set);
      expect((await getReviewView(db, p.critique, as(owner), cipher)).rebuiltInto).toBeUndefined();
      // On Projects the stopped Critique reads Being built again, never a bare Stopped beside the router (round 13).
      const stageOf = async (setId: string) =>
        (await listProjects(db, owner.id, { done: false })).rows
          .flatMap((r) => r.strip.stages)
          .find((x) => x.setId === setId);
      expect((await stageOf(p.critiqueSet))?.sub).toBe(REBUILDING_STAGE_TEXT);
      // The router started the critic again; its new Critique is Next, and the stopped one links to it.
      const again = await db.run.create({
        data: { agentId: writer, status: "succeeded", parentRunId: asking.routerRunId! },
      });
      const newSet = (
        await db.documentSet.create({
          data: {
            agentId: writer,
            ownerId: owner.id,
            name: `crit2-${randomUUID().slice(0, 6)}`,
            stage: "Critique",
            routerAgentId: router,
            createdByRunId: again.id,
          },
        })
      ).id;
      const newCritique = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: "Critique",
          markdown: "# Critique\n\nv2.",
          agentId: writer,
          setId: newSet,
          runId: again.id,
        })
      ).id;
      await submit(newCritique);
      await settle();
      expect((await briefCurrentStage(db, p.brief, as(owner)))?.setId).toBe(newSet);
      expect((await getReviewView(db, p.critique, as(owner), cipher)).rebuiltInto).toEqual({
        documentId: newCritique,
        title: "Critique",
      });
      expect((await stageOf(p.critiqueSet))?.sub).toBe(REBUILT_STAGE_TEXT);
      // The new Critique says it was built again from v2, linking back to the stopped one (critic round 13).
      const fresh = await getReviewView(db, newCritique, as(owner), cipher);
      expect(fresh.rebuiltFrom).toMatchObject({ documentId: p.critique, version: 2 });
      expect((await getReviewView(db, p.critique, as(owner), cipher)).rebuiltFrom).toBeUndefined();
      expect((await getReviewView(db, p.overview, as(owner), cipher)).rebuiltFrom).toBeUndefined();
      // The brief says where the project is once the new Critique is in review, never "still running" (round 13).
      const after = await getReviewView(db, p.brief, as(owner), cipher);
      expect(after.addToBrief).toContain("The project is at Critique");
      expect(after.addToBrief).not.toContain("still running");
      // The stopped Critique can't be reopened beside its new copy (round 13): refused, and its row links the new one.
      await expect(
        setWorkState(db, cipher, { target: { setId: p.critiqueSet }, state: null, viewer: as(owner) }),
      ).rejects.toThrow("work_rebuilt");
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: p.critiqueSet } })).workState).toBe("stopped");
      const ownerView = as(owner);
      if (ownerView.kind !== "principal") throw new Error("principal");
      const rows = (await loadWork(db, workViewerOf(ownerView.principalId, ownerView.actsFor))).rows;
      expect(rows.find((r) => r.row.id === p.critiqueSet)?.row.rebuiltInto).toEqual({
        documentId: newCritique,
        title: "Critique",
        pagePath: `/d/${newCritique}`,
      });
      expect(rows.find((r) => r.row.id === newSet)?.row.rebuiltInto).toBeUndefined();
    });
    it("redo from the first stage is start over", async () => {
      install();
      const p = await withCritique("Redo first brief");
      await publishV2(p.brief);
      await finishBrief(db, cipher, { documentId: p.brief, viewer: as(owner), then: "redo", redoFrom: p.set });
      await settle();
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: p.set } })).workState).toBe("stopped");
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: p.critiqueSet } })).workState).toBe("stopped");
      expect(await db.reviewJob.count({ where: { documentId: p.brief, routerRunId: { not: null } } })).toBe(2);
    });
    it("redo from a stage outside the brief's project is refused and finishes nothing", async () => {
      install();
      const p = await withCritique("Redo stranger");
      const other = await nativeSet(`other-${randomUUID().slice(0, 6)}`);
      await publishV2(p.brief);
      await expect(
        finishBrief(db, cipher, { documentId: p.brief, viewer: as(owner), then: "redo", redoFrom: other }),
      ).rejects.toMatchObject({ message: "document_finish_refused", cause: "stage" });
      expect((await db.document.findUniqueOrThrow({ where: { id: p.brief } })).reviewState).toBe("draft");
    });

    it("finishing v2 after the project ended queues a router job as before", async () => {
      install();
      const { brief, set } = await handedOff("Ended brief");
      await db.documentSet.update({ where: { id: set }, data: { workState: "stopped" } });
      const before = calls.length;
      await finishV2(brief, undefined);
      expect(calls.length).toBe(before + 1);
      expect(await db.reviewJob.count({ where: { documentId: brief } })).toBe(2);
    });
  });
});
