/**
 * Closing a gate (accept-gate.ts, #721 §11) against real PostgreSQL: an agent closes a Waiting gate document only at
 * a level at least the gate's tier, never its own work, never with a stop signal or parked work, never a people-only
 * kind or an untiered set; the close records its evidence, declines sibling options by choice, counts toward the
 * set's approval and routes; a person's reopen of it is a serious miss. The router sets a tier at doc_create (never
 * below the kind's floor) and only raises it later. Skipped without DATABASE_URL.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { handleDocumentTool } from "../document-tools.js";
import { acceptGate } from "./accept-gate.js";
import { agentLevel, agentRecord } from "./agent-levels.js";
import {
  levelsFixture,
  rejection,
  testCipher as cipher,
  DEFAULT_RULES,
  type LevelsFixture,
} from "./agent-levels.test-support.js";
import { recommendGate } from "./gate-recommendations.js";
import { reopenDocument, reviewDocument } from "./review.js";
import { setReviewActionHook } from "./review-hooks.js";
import { createDocument } from "./service.js";
import { setGateTier } from "./set-flags.js";
import { closeChecksOf, loadLoopRules } from "../review-routing/loop-rules.js";
import { createReviewRouterHook, type StartRouter } from "../review-routing/hook.js";
import { attachSecret, createSecret } from "../secrets.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { buildModel } from "../work/block-writer.js";
import { workViewerOf } from "../work/loader.js";
import { pinsFor } from "../work/pins.js";
import { listWork } from "../work/rows.js";

describe.skipIf(!process.env.DATABASE_URL)("accept gate (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  let fx: LevelsFixture;

  const approve = (documentId: string) =>
    reviewDocument(db, cipher, { documentId, viewer: fx.asAnn, verdict: "approve", versionNumber: 1 });
  /** n agreed accept calls by the judge in a set of `kind`: level 2 at 3 (DEFAULT_RULES). */
  const earn = async (viewer: LevelsFixture["asJudge"], kind: string, n = 3) => {
    const set = await fx.gateSet({ kind });
    for (let i = 0; i < n; i++) {
      const doc = await fx.gateDoc(set);
      await recommendGate(db, cipher, { documentId: doc, viewer, verdict: "accept" });
      await approve(doc);
    }
  };
  const accept = (documentId: string, viewer = fx.asJudge, reject?: string[]) =>
    acceptGate(db, cipher, { documentId, viewer, note: "looks right", ...(reject ? { reject } : {}) });
  const stateOf = async (id: string) => (await db.document.findUniqueOrThrow({ where: { id } })).reviewState;

  beforeAll(async () => {
    fx = await levelsFixture(db, "ag");
    await fx.setRules({
      levelRules: DEFAULT_RULES,
      gateKinds: {
        design: {},
        build: { floor: 3 },
        people: { peopleOnly: true },
        lax: { closeRequires: ["no_run_failed"] },
      },
    });
    await earn(fx.asJudge, "design");
    await earn(fx.asJudge, "lax");
  });
  afterAll(async () => {
    setReviewActionHook(undefined);
    await fx.cleanup();
    await db.$disconnect();
  });
  afterEach(() => setReviewActionHook(undefined));

  it("agent_at_tier_accepts_with_evidence_and_rules_version", async () => {
    const doc = await fx.gateDoc(await fx.gateSet({ tier: 2 }));
    const view = await accept(doc);
    expect(view.state).toBe("approved");
    expect(view.outcome).toBe("accepted");
    expect(view.acceptedByAgent).toEqual({ agentName: fx.judge, level: 2, tier: 2 });
    const { version } = await loadLoopRules(db, fx.router);
    const event = view.events.find((e) => e.kind === "agent_accepted");
    expect(event?.evidence).toEqual({
      gateKind: "design",
      level: 2,
      tier: 2,
      calls: 3,
      agreement: 1,
      seriousMisses: 0,
      windowDays: 30,
      rulesVersion: version,
    });
    // The close decides the state: a reviewer's verdict no longer changes it.
    expect((await rejection(approve(doc))).message).toBe("document_review_state_invalid");
  });

  it("below_tier_refused_gate_level_insufficient", async () => {
    const doc = await fx.gateDoc(await fx.gateSet({ tier: 1 }));
    expect((await rejection(accept(doc, fx.asJudge2))).message).toBe("gate_level_insufficient");
    const high = await fx.gateDoc(await fx.gateSet({ tier: 3 }));
    expect((await rejection(accept(high))).message).toBe("gate_level_insufficient");
    expect(await stateOf(doc)).toBe("in_review");
    expect(await stateOf(high)).toBe("in_review");
  });

  it("wrote_in_set_refused_gate_self_accept", async () => {
    const set = await fx.gateSet();
    const doc = await fx.gateDoc(set);
    // The writer never accepts its own work.
    expect((await rejection(accept(doc, fx.asWriter))).message).toBe("gate_self_accept");
    await createDocument(db, cipher, {
      ownerId: fx.owner,
      title: "Judge's note",
      markdown: "# Note",
      agentId: fx.judge,
      via: "agent",
      runId: fx.judgeRun,
      setId: set,
    });
    expect((await rejection(accept(doc))).message).toBe("gate_self_accept");
    expect(await stateOf(doc)).toBe("in_review");
  });

  it("untiered_refused_gate_no_tier", async () => {
    const doc = await fx.gateDoc(await fx.gateSet({ tier: null }));
    expect((await rejection(accept(doc))).message).toBe("gate_no_tier");
    const plain = await db.documentSet.create({
      data: {
        agentId: fx.writer,
        ownerId: fx.owner,
        name: `plain-${fx.s}`,
        createdByRunId: fx.writerRun,
        gateTier: 1,
        gateKind: "design",
      },
    });
    expect((await rejection(accept(await fx.gateDoc(plain.id)))).message).toBe("gate_no_tier");
  });

  it("people_only_kind_refused", async () => {
    const doc = await fx.gateDoc(await fx.gateSet({ kind: "people" }));
    expect((await rejection(accept(doc))).message).toBe("gate_people_only");
    // A kind the router's owner never declared is people-only.
    const undeclared = await fx.gateDoc(await fx.gateSet({ kind: "undeclared" }));
    expect((await rejection(accept(undeclared))).message).toBe("gate_people_only");
  });

  it("router_tier_below_floor_refused", async () => {
    const ctx = { db, cipher, agentId: fx.router, runId: fx.routerRun };
    const before = await db.document.count({ where: { ownerId: fx.owner } });
    const create = (gateTier: number) =>
      handleDocumentTool(
        "doc_create",
        JSON.stringify({
          title: "Build",
          markdown: "# Build",
          set: "build-stage",
          gate: true,
          gateKind: "build",
          gateTier,
        }),
        ctx,
      );
    expect(JSON.parse(await create(2)).error).toBe("gate_tier_below_floor");
    expect(await db.document.count({ where: { ownerId: fx.owner } })).toBe(before);
    expect(await db.documentSet.count({ where: { createdByRunId: fx.routerRun, name: "build-stage" } })).toBe(0);
    const made = JSON.parse(await create(3));
    expect(made.error).toBeUndefined();
    const set = await db.documentSet.findUniqueOrThrow({ where: { id: made.setId } });
    expect(set).toMatchObject({ gate: true, gateKind: "build", gateTier: 3 });
    // A tier needs a kind, and a kind needs a gate.
    const bad = await handleDocumentTool(
      "doc_create",
      JSON.stringify({ title: "X", markdown: "# X", set: "other", gateTier: 3 }),
      ctx,
    );
    expect(JSON.parse(bad).error).toBe("document_review_state_invalid");
  });

  it("router_may_raise_not_lower_tier", async () => {
    const setId = await fx.gateSet({ tier: 2 });
    const tierOf = async () => (await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).gateTier;
    await setGateTier(db, { setId, tier: 3, viewer: fx.asRouter });
    expect(await tierOf()).toBe(3);
    for (const tier of [2, null]) {
      expect((await rejection(setGateTier(db, { setId, tier, viewer: fx.asRouter }))).message).toBe(
        "document_review_forbidden",
      );
    }
    // Another loop's router may not touch it.
    const other = { kind: "agent" as const, agentId: fx.router2, runId: fx.router2Run };
    expect((await rejection(setGateTier(db, { setId, tier: 4, viewer: other }))).message).toBe(
      "document_review_forbidden",
    );
    // A person who owns the set lowers or clears it; the router never tiers an untiered set.
    await setGateTier(db, { setId, tier: 1, viewer: fx.asOwner });
    expect(await tierOf()).toBe(1);
    await setGateTier(db, { setId, tier: null, viewer: fx.asOwner });
    expect((await rejection(setGateTier(db, { setId, tier: 2, viewer: fx.asRouter }))).message).toBe(
      "document_review_forbidden",
    );
    expect((await rejection(setGateTier(db, { setId, tier: 1, viewer: fx.asAnn }))).message).toBe(
      "document_review_forbidden",
    );
    // Never below the kind's floor.
    const build = await fx.gateSet({ kind: "build", tier: 3 });
    expect((await rejection(setGateTier(db, { setId: build, tier: 2, viewer: fx.asRouter }))).message).toBe(
      "document_review_forbidden",
    );
  });

  it("stop_signal_unresolved_thread_refused", async () => {
    const doc = await fx.gateDoc(await fx.gateSet());
    const row = await db.document.findUniqueOrThrow({ where: { id: doc } });
    await db.commentThread.create({
      data: { documentId: doc, number: 1, versionId: row.currentVersionId!, anchor: {}, status: "open" },
    });
    const err = await rejection(accept(doc));
    expect(err.message).toBe("gate_stop_signal");
    expect(err.cause).toBe("no_open_threads");
    // Resolved, it no longer stops the close.
    await db.commentThread.updateMany({ where: { documentId: doc }, data: { status: "resolved" } });
    expect((await accept(doc)).state).toBe("approved");
  });

  it("stop_signal_input_changed_refused", async () => {
    const set = await fx.gateSet();
    const input = await fx.gateDoc(set);
    const doc = await fx.gateDoc(set);
    const row = await db.document.findUniqueOrThrow({ where: { id: doc } });
    // Published against version 0 of an input now at version 1.
    await db.documentVersion.update({ where: { id: row.currentVersionId! }, data: { inputVersions: { [input]: 0 } } });
    const err = await rejection(accept(doc));
    expect(err.message).toBe("gate_stop_signal");
    expect(err.cause).toBe("no_input_changed");
  });

  it("stop_signal_run_failed_refused", async () => {
    const failed = await db.run.create({ data: { agentId: fx.writer, parentRunId: fx.routerRun, status: "failed" } });
    const set = await db.documentSet.create({
      data: {
        agentId: fx.writer,
        ownerId: fx.owner,
        name: `failed-${fx.s}`,
        createdByRunId: failed.id,
        routerAgentId: fx.router,
        gate: true,
        gateKind: "design",
        gateTier: 1,
      },
    });
    const doc = await fx.gateDoc(set.id);
    // The set's latest run is the failed one (it started after the writer's).
    await db.run.update({ where: { id: failed.id }, data: { startedAt: new Date(Date.now() + 60_000) } });
    const err = await rejection(accept(doc));
    expect(err.message).toBe("gate_stop_signal");
    expect(err.cause).toBe("no_run_failed");
  });

  it("accept_refused_when_parked", async () => {
    const setId = await fx.gateSet();
    const doc = await fx.gateDoc(setId);
    await db.documentSet.update({ where: { id: setId }, data: { workState: "parked", workStateById: fx.owner } });
    const err = await rejection(accept(doc));
    expect(err.message).toBe("work_parked");
    expect(await stateOf(doc)).toBe("in_review");
  });

  it("an agent's close reads as the agent's on work rows, pins and the tracker block", async () => {
    const setId = await fx.gateSet();
    const doc = await fx.gateDoc(setId);
    await accept(doc);
    const item = await db.workItem.create({
      data: { provider: "jira", key: `AG${fx.s.toUpperCase()}-2`, scopeKey: `AG${fx.s.toUpperCase()}` },
    });
    try {
      await db.workIssueLink.create({ data: { setId, workItemId: item.id, source: "person" } });
      await db.documentPin.create({ data: { workItemId: item.id, documentId: doc, position: 0 } });
      const closer = { agentName: fx.judge, tier: 1 };
      const result = await listWork(db, fx.owner, { tab: "approved" });
      if (!("rows" in result)) throw new Error("expected rows");
      const listed = result.rows.flatMap((r) => r.documents).find((d) => d.id === doc);
      expect(listed?.acceptedByAgent).toMatchObject(closer);
      const pins = await pinsFor(db, { workItemId: item.id, viewer: workViewerOf(fx.owner, undefined) });
      expect(pins.find((p) => p.documentId === doc)?.acceptedByAgent).toMatchObject(closer);
      const model = await buildModel(db, fx.owner, { ...item, parentKey: null }, "https://w.example");
      expect(model.pinned?.[0]?.state).toMatch(
        new RegExp(`^Closed · Accepted by agent ${fx.judge} \\(level \\d, tier 1\\)$`),
      );
    } finally {
      await db.documentPin.deleteMany({ where: { workItemId: item.id } });
      await db.workIssueLink.deleteMany({ where: { workItemId: item.id } });
      await db.workItem.delete({ where: { id: item.id } });
    }
  });

  it("doc_recommend_gate is refused on parked work, and nothing is recorded", async () => {
    const setId = await fx.gateSet();
    const doc = await fx.gateDoc(setId);
    await db.documentSet.update({ where: { id: setId }, data: { workState: "stopped", workStateById: fx.owner } });
    const ctx = { db, cipher, agentId: fx.judge, runId: fx.judgeRun };
    const out = JSON.parse(
      await handleDocumentTool("doc_recommend_gate", JSON.stringify({ documentId: doc, verdict: "accept" }), ctx),
    );
    expect(out).toMatchObject({ error: "work_parked", reason: "stopped" });
    expect(await db.gateRecommendation.count({ where: { documentId: doc } })).toBe(0);
  });

  it("the set's own state governs a close: an issue park holds it, a person's reopen of the set frees it", async () => {
    const setId = await fx.gateSet();
    const doc = await fx.gateDoc(setId);
    const item = await db.workItem.create({
      data: {
        provider: "jira",
        key: `AG${fx.s.toUpperCase()}-1`,
        scopeKey: `AG${fx.s.toUpperCase()}`,
        workState: "parked",
      },
    });
    try {
      await db.workIssueLink.create({ data: { setId, workItemId: item.id, source: "person" } });
      await db.documentSet.update({
        where: { id: setId },
        data: { workState: "parked", workStateById: fx.owner, parkedByIssueId: item.id },
      });
      expect((await rejection(accept(doc))).message).toBe("work_parked");
      // A person reopened the set directly; its issue stays parked.
      await db.documentSet.update({
        where: { id: setId },
        data: { workState: null, workStateById: null, parkedByIssueId: null },
      });
      await accept(doc);
      expect(await stateOf(doc)).toBe("approved");
    } finally {
      await db.workIssueLink.deleteMany({ where: { workItemId: item.id } });
      await db.documentSet.update({ where: { id: setId }, data: { parkedByIssueId: null } });
      await db.workItem.delete({ where: { id: item.id } });
    }
  });

  it("accept_with_reject_declines_siblings_by_choice", async () => {
    const setId = await fx.gateSet();
    const a = await fx.gateDoc(setId, { option: "shape-a" });
    const b = await fx.gateDoc(setId, { option: "shape-b" });
    const c = await fx.gateDoc(setId, { option: "shape-c" });
    const other = await fx.gateDoc(setId);
    // Only alternatives of the same group.
    expect((await rejection(accept(a, fx.asJudge, [other]))).message).toBe("document_choice_not_alternative");
    await accept(a, fx.asJudge, [b]);
    expect(await stateOf(a)).toBe("approved");
    expect(await stateOf(b)).toBe("rejected");
    expect(await stateOf(c)).toBe("in_review");
    const declined = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: b, kind: "rejected" } });
    expect(declined).toMatchObject({
      declinedBy: "choice",
      actorRunId: fx.judgeRun,
      note: "Chose shape-a: looks right",
    });
  });

  it("gate close never declines a sibling a person already decided", async () => {
    const setId = await fx.gateSet();
    const a = await fx.gateDoc(setId, { option: "shape-a" });
    const b = await fx.gateDoc(setId, { option: "shape-b" });
    await approve(b);
    expect(await stateOf(b)).toBe("approved");
    const eventsBefore = await db.documentReviewEvent.count({ where: { documentId: { in: [a, b] } } });
    expect((await rejection(accept(a, fx.asJudge, [b]))).message).toBe("document_review_state_invalid");
    expect(await stateOf(a)).toBe("in_review");
    expect(await stateOf(b)).toBe("approved");
    expect(await db.documentReviewEvent.count({ where: { documentId: { in: [a, b] } } })).toBe(eventsBefore);
    expect(await db.gateRecommendation.count({ where: { documentId: a } })).toBe(0);
  });

  it("person_reopen_of_agent_accept_is_serious_miss", async () => {
    const record = () =>
      agentRecord(db, {
        agentId: fx.judge,
        routerAgentId: fx.router,
        gateKind: "design",
        windowDays: 30,
        now: new Date(),
      });
    const doc = await fx.gateDoc(await fx.gateSet());
    await accept(doc);
    const before = await record();
    await reopenDocument(db, cipher, { documentId: doc, viewer: fx.asOwner });
    const after = await record();
    expect(after.seriousMisses - before.seriousMisses).toBe(1);
    expect(after.calls).toBe(before.calls);
  });

  it("agent_accepted_completes_set_approval_and_routes", async () => {
    const calls: Parameters<StartRouter>[0][] = [];
    const pending: Promise<void>[] = [];
    setReviewActionHook(
      createReviewRouterHook({
        startRouter: async (input) => {
          calls.push(input);
          return { runId: (await db.run.create({ data: { agentId: input.routerAgentId, status: "succeeded" } })).id };
        },
        secretValues: async () => [],
        track: (w) => pending.push(w),
      }),
    );
    const setId = await fx.gateSet();
    const doc = await fx.gateDoc(setId);
    await Promise.all(pending.splice(0));
    calls.length = 0;
    await accept(doc);
    await Promise.all(pending.splice(0));
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).approvedAt).not.toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].routerAgentId).toBe(fx.router);
    expect(calls[0].task).toContain("Review action: agent accepted");
    // The judge's level by now (a reopen earlier in this file cost it level 2), and the gate's tier.
    expect(calls[0].task).toMatch(new RegExp(`Accepted by agent ${fx.judge} \\(level [12], tier 1\\)\\.`));
    expect(calls[0].task).toContain(`By: ${fx.judge}.`);
  });

  it("close_requires_subset_skips_unlisted_checks", async () => {
    const setId = await fx.gateSet({ kind: "lax" });
    const doc = await fx.gateDoc(setId);
    const row = await db.document.findUniqueOrThrow({ where: { id: doc } });
    await db.commentThread.create({
      data: { documentId: doc, number: 1, versionId: row.currentVersionId!, anchor: {}, status: "open" },
    });
    // The judge also wrote in the set: no_self_accept is not listed either.
    await createDocument(db, cipher, {
      ownerId: fx.owner,
      title: "Judge's note",
      markdown: "# Note",
      agentId: fx.judge,
      via: "agent",
      runId: fx.judgeRun,
      setId,
    });
    expect((await accept(doc)).state).toBe("approved");
  });

  it("accept note redacted and kept out of the MCP structure", async () => {
    const secret = "fake-accept-secret-5521";
    const name = `AG_J_${fx.s.replace(/-/g, "_")}`;
    await createSecret(name, secret, fx.owner, cipher, db);
    await attachSecret(fx.judge, name, fx.owner, db);
    const setId = await fx.gateSet();
    const a = await fx.gateDoc(setId, { option: "tone-a" });
    const b = await fx.gateDoc(setId, { option: "tone-b" });
    const view = await acceptGate(db, cipher, {
      documentId: a,
      viewer: fx.asJudge,
      note: `fine, key ${secret} unchanged`,
      reject: [b],
    });
    const notes = (
      await db.documentReviewEvent.findMany({ where: { documentId: { in: [a, b] } }, select: { note: true } })
    ).map((e) => e.note ?? "");
    const rec = await db.gateRecommendation.findFirstOrThrow({ where: { documentId: a, agentId: fx.judge } });
    for (const text of [...notes, rec.note ?? ""]) expect(text).not.toContain(secret);
    expect(notes.some((n) => n.includes("fine, key"))).toBe(true);
    // MCP: numbers structured; the agent's name and the note only in reviewText.
    const payload = reviewPayload(view);
    const { reviewText, ...structure } = payload;
    expect(structure.acceptedByAgent).toEqual({ level: expect.any(Number), tier: 1 });
    expect(JSON.stringify(structure)).not.toContain("fine, key");
    expect(JSON.stringify(structure)).not.toContain(fx.judge);
    expect(JSON.stringify(structure)).not.toContain("design");
    expect(reviewText).not.toContain(secret);
    expect(reviewText).toContain(`Accepted by agent "${fx.judge}"`);
    const event = structure.events.find((e) => e.kind === "agent_accepted") as { evidence?: Record<string, unknown> };
    expect(Object.keys(event.evidence ?? {}).sort()).toEqual(
      ["agreement", "calls", "level", "rulesVersion", "seriousMisses", "tier", "windowDays"].sort(),
    );
    await db.agentSecret.deleteMany({ where: { agentId: fx.judge } });
    await db.secret.deleteMany({ where: { ownerId: fx.owner } });
  });

  it("close_requires_default_all_five", async () => {
    expect([...closeChecksOf(undefined)].sort()).toEqual(
      ["no_changes_requested", "no_input_changed", "no_open_threads", "no_run_failed", "no_self_accept"].sort(),
    );
    expect([...closeChecksOf({})].length).toBe(5);
    // "design" lists none: an open thread stops the close.
    const doc = await fx.gateDoc(await fx.gateSet());
    const row = await db.document.findUniqueOrThrow({ where: { id: doc } });
    await db.commentThread.create({
      data: { documentId: doc, number: 1, versionId: row.currentVersionId!, anchor: {}, status: "open" },
    });
    expect((await rejection(accept(doc))).cause).toBe("no_open_threads");
  });

  it("doc_create never lowers a person's tier, whatever the kind", async () => {
    const ctx = { db, cipher, agentId: fx.router, runId: fx.routerRun };
    const create = (extra: Record<string, unknown>) =>
      handleDocumentTool(
        "doc_create",
        JSON.stringify({ title: "Stage", markdown: "# Stage", set: "person-tiered", gate: true, ...extra }),
        ctx,
      );
    const made = JSON.parse(await create({}));
    expect(made.error).toBeUndefined();
    const tierOf = async () => (await db.documentSet.findUniqueOrThrow({ where: { id: made.setId } })).gateTier;
    // A person sets tier 3 on the set before the router names a kind.
    await setGateTier(db, { setId: made.setId, tier: 3, viewer: fx.asOwner });
    expect(JSON.parse(await create({ gateKind: "design", gateTier: 2 })).error).toBe("document_review_forbidden");
    expect(await tierOf()).toBe(3);
    // Raising stays allowed.
    expect(JSON.parse(await create({ gateKind: "design", gateTier: 4 })).error).toBeUndefined();
    expect(await tierOf()).toBe(4);
  });

  it("doc_set_gate_tier: the router raises a tier, never lowers it or goes below the floor", async () => {
    const call = (agentId: string, runId: string, setId: string, tier: number) =>
      handleDocumentTool("doc_set_gate_tier", JSON.stringify({ setId, tier }), { db, cipher, agentId, runId });
    const setId = await fx.gateSet({ tier: 2 });
    const tierOf = async (id = setId) => (await db.documentSet.findUniqueOrThrow({ where: { id } })).gateTier;
    expect(JSON.parse(await call(fx.router, fx.routerRun, setId, 3))).toEqual({ setId, gateTier: 3 });
    expect(await tierOf()).toBe(3);
    expect(JSON.parse(await call(fx.router, fx.routerRun, setId, 2)).error).toBe("document_review_forbidden");
    expect(await tierOf()).toBe(3);
    // Another loop's router is refused.
    expect(JSON.parse(await call(fx.router2, fx.router2Run, setId, 4)).error).toBe("document_review_forbidden");
    expect(await tierOf()).toBe(3);
    // Below the kind's floor (build: 3), even when raising.
    const build = await fx.gateSet({ kind: "build", tier: 1 });
    expect(JSON.parse(await call(fx.router, fx.routerRun, build, 2)).error).toBe("gate_tier_below_floor");
    expect(await tierOf(build)).toBe(1);
  });

  it("the floor binds at close: raised above the set's tier, an agent at the old tier is refused", async () => {
    const doc = await fx.gateDoc(await fx.gateSet({ tier: 1 }));
    const kinds = {
      design: {},
      build: { floor: 3 },
      people: { peopleOnly: true },
      lax: { closeRequires: ["no_run_failed" as const] },
    };
    // By here the judge is at level 1: it meets the set's tier, not the floor of 2.
    const { level } = await agentLevel(db, {
      agentId: fx.judge,
      routerAgentId: fx.router,
      gateKind: "design",
      now: new Date(),
    });
    expect(level).toBe(1);
    await fx.setRules({ gateKinds: { ...kinds, design: { floor: 2 } } });
    try {
      expect((await rejection(accept(doc))).message).toBe("gate_level_insufficient");
      expect(await stateOf(doc)).toBe("in_review");
    } finally {
      await fx.setRules({ gateKinds: kinds });
    }
  });
});
