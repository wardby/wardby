/**
 * Shadow calls (gate-recommendations.ts, #721 §11) against real PostgreSQL: one call per agent per version, a later
 * call replacing it; the note is redacted of the document agent's and the calling agent's secret values; calls are
 * only on Waiting documents of a gate set with a kind. Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import { levelsFixture, rejection, testCipher as cipher, type LevelsFixture } from "./agent-levels.test-support.js";
import { recommendGate } from "./gate-recommendations.js";
import { agentRecord } from "./agent-levels.js";
import { reviewDocument } from "./review.js";
import { createDocument } from "./service.js";

const WRITER_SECRET = "fake-writer-secret-4471";
const JUDGE_SECRET = "fake-judge-secret-9182";

describe.skipIf(!process.env.DATABASE_URL)("gate recommendations (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  let fx: LevelsFixture;

  beforeAll(async () => {
    fx = await levelsFixture(db, "gr");
    await createSecret(`GR_W_${fx.s.replace(/-/g, "_")}`, WRITER_SECRET, fx.owner, cipher, db);
    await attachSecret(fx.writer, `GR_W_${fx.s.replace(/-/g, "_")}`, fx.owner, db);
    await createSecret(`GR_J_${fx.s.replace(/-/g, "_")}`, JUDGE_SECRET, fx.owner, cipher, db);
    await attachSecret(fx.judge, `GR_J_${fx.s.replace(/-/g, "_")}`, fx.owner, db);
  });
  afterAll(async () => {
    await db.agentSecret.deleteMany({ where: { agentId: { in: [fx.writer, fx.judge] } } });
    await db.secret.deleteMany({ where: { ownerId: fx.owner } });
    await fx.cleanup();
    await db.$disconnect();
  });

  it("recommendation_replaced_by_later_call_same_version", async () => {
    const doc = await fx.gateDoc(await fx.gateSet());
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge, verdict: "accept", note: "fine" });
    const first = await db.gateRecommendation.findFirstOrThrow({ where: { documentId: doc } });
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge, verdict: "changes" });
    const rows = await db.gateRecommendation.findMany({ where: { documentId: doc } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      versionNumber: 1,
      agentId: fx.judge,
      runId: fx.judgeRun,
      routerAgentId: fx.router,
      gateKind: "design",
      verdict: "changes",
      note: null,
    });
    expect(rows[0].createdAt.getTime()).toBeGreaterThanOrEqual(first.createdAt.getTime());
    // Another agent's call is its own row.
    await recommendGate(db, cipher, { documentId: doc, viewer: fx.asJudge2, verdict: "decline" });
    expect(await db.gateRecommendation.count({ where: { documentId: doc } })).toBe(2);
    // Nothing on the document changed.
    expect((await db.document.findUniqueOrThrow({ where: { id: doc } })).reviewState).toBe("in_review");
  });

  it("recommendation_note_redacted", async () => {
    const doc = await fx.gateDoc(await fx.gateSet());
    await recommendGate(db, cipher, {
      documentId: doc,
      viewer: fx.asJudge,
      verdict: "decline",
      note: `writer key ${WRITER_SECRET} and mine ${JUDGE_SECRET}`,
    });
    const row = await db.gateRecommendation.findFirstOrThrow({ where: { documentId: doc } });
    expect(row.note).not.toContain(WRITER_SECRET);
    expect(row.note).not.toContain(JUDGE_SECRET);
    expect(row.note).toContain("writer key");
  });

  it("calls only on waiting gate documents", async () => {
    const plain = await db.documentSet.create({
      data: { agentId: fx.writer, ownerId: fx.owner, name: `plain-${fx.s}`, createdByRunId: fx.writerRun },
    });
    const notGate = await fx.gateDoc(plain.id);
    expect(
      (await rejection(recommendGate(db, cipher, { documentId: notGate, viewer: fx.asJudge, verdict: "accept" })))
        .message,
    ).toBe("document_review_state_invalid");
    const noKind = await fx.gateDoc(await fx.gateSet({ kind: null }));
    expect(
      (await rejection(recommendGate(db, cipher, { documentId: noKind, viewer: fx.asJudge, verdict: "accept" })))
        .message,
    ).toBe("document_review_state_invalid");
    // A document the agent cannot read answers as missing.
    const outsider = { kind: "agent" as const, agentId: fx.router2, runId: fx.router2Run };
    const doc = await fx.gateDoc(await fx.gateSet());
    expect(
      (await rejection(recommendGate(db, cipher, { documentId: doc, viewer: outsider, verdict: "accept" }))).message,
    ).toBe("document_not_found");
  });

  it("no call on a set the agent wrote in, and none counts", async () => {
    const set = await fx.gateSet();
    const doc = await fx.gateDoc(set);
    const call = (viewer: LevelsFixture["asJudge"]) =>
      recommendGate(db, cipher, { documentId: doc, viewer, verdict: "accept" });
    // The writer never grades its own document.
    expect((await rejection(call(fx.asWriter))).message).toBe("gate_self_call");
    // Nor an agent that wrote another document of the set.
    await createDocument(db, cipher, {
      ownerId: fx.owner,
      title: "Judge's own",
      markdown: "# Mine",
      agentId: fx.judge2,
      via: "agent",
      runId: fx.judge2Run,
      setId: set,
    });
    expect((await rejection(call(fx.asJudge2))).message).toBe("gate_self_call");
    expect(await db.gateRecommendation.count({ where: { documentId: doc } })).toBe(0);
    // A call stored on its own set anyway (written before this rule) never counts toward the writer's record.
    await db.gateRecommendation.create({
      data: {
        documentId: doc,
        versionNumber: 1,
        agentId: fx.writer,
        runId: fx.writerRun,
        routerAgentId: fx.router,
        gateKind: "design",
        verdict: "accept",
      },
    });
    await reviewDocument(db, cipher, { documentId: doc, viewer: fx.asAnn, verdict: "approve", versionNumber: 1 });
    const rec = await agentRecord(db, {
      agentId: fx.writer,
      routerAgentId: fx.router,
      gateKind: "design",
      windowDays: 30,
      now: new Date(),
    });
    expect(rec).toEqual({ calls: 0, agreements: 0, seriousMisses: 0 });
  });
});
