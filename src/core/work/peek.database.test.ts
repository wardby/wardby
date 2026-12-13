/**
 * The Work card peek's details (work/peek.ts), against real PostgreSQL: each readable document with its version, who
 * wrote it, when, and its reviewers with their chips; documents the viewer cannot read are left out. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { reviewDocument, submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { workViewerOf } from "./loader.js";
import { PEEK_MAX_DOCUMENTS, peekDocuments } from "./peek.js";

describe.skipIf(!process.env.DATABASE_URL)("work peek details (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const writer = `pk-writer-${s}`;
  let ownerId: string;
  let leeId: string;
  let strangerId: string;
  const as = (principalId: string) => ({ kind: "principal" as const, principalId });

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `pk-owner-${s}` } })).id;
    leeId = (await db.principal.create({ data: { subject: `pk-lee-${s}` } })).id;
    strangerId = (await db.principal.create({ data: { subject: `pk-stranger-${s}` } })).id;
    for (const [principalId, displayName] of [
      [ownerId, "Dana"],
      [leeId, "Lee"],
    ] as const) {
      await db.principalProfile.create({ data: { principalId, displayName, source: "self-hosted" } });
    }
    await db.agent.create({
      data: { id: writer, name: "planner", systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: leeId } });
    await db.agent.deleteMany({ where: { id: writer } });
    await db.principalProfile.deleteMany({ where: { principalId: { in: [ownerId, leeId] } } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, leeId, strangerId] } } });
    await db.$disconnect();
  });

  it("gives each readable document's version, writer, time and reviewers; others are left out", async () => {
    const plan = (await createDocument(db, cipher, { ownerId, title: "Plan", markdown: "# P\n", agentId: writer })).id;
    const notes = (await createDocument(db, cipher, { ownerId, title: "Notes", markdown: "# N\n" })).id;
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: plan,
        granteeKind: "principal",
        granteePrincipalId: leeId,
        granteeKey: `principal:${leeId}`,
        level: "comment",
      },
    });
    await submitForReview(db, cipher, { documentId: plan, viewer: as(ownerId), reviewers: [leeId, ownerId] });
    await reviewDocument(db, cipher, { documentId: plan, viewer: as(leeId), verdict: "approve", versionNumber: 1 });

    const mine = await peekDocuments(db, workViewerOf(ownerId, undefined), [notes, plan, "missing-id"]);
    expect(mine.map((d) => d.id)).toEqual([notes, plan]);
    const p = mine[1];
    expect([p.version, p.by, p.pagePath]).toEqual([1, "planner", `/d/${plan}`]);
    expect(Number.isFinite(Date.parse(p.at))).toBe(true);
    expect(p.reviewers).toEqual([
      { name: "Lee", chip: "Approved v1", you: false, verdict: "approved", current: true },
      { name: "Dana", chip: "Waiting", you: true, verdict: "none", current: false },
    ]);
    expect(mine[0]).toMatchObject({ by: "Dana", reviewers: [] });

    // Lee reads the plan only; a stranger reads nothing.
    expect((await peekDocuments(db, workViewerOf(leeId, undefined), [notes, plan])).map((d) => d.id)).toEqual([plan]);
    expect(await peekDocuments(db, workViewerOf(strangerId, undefined), [notes, plan])).toEqual([]);
  });

  it("refuses more documents than a row can have", async () => {
    const ids = Array.from({ length: PEEK_MAX_DOCUMENTS + 1 }, (_, i) => `x${i}`);
    await expect(peekDocuments(db, workViewerOf(ownerId, undefined), ids)).rejects.toThrow("invalid_request");
  });
});
