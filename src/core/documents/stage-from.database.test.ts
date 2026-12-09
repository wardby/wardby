/**
 * The next stage written from another version (#721 R6-3) against real PostgreSQL: a reviewer asked about v2 is told
 * which version the stage uses, that it does not wait, and what a verdict on v2 changes; on hold, being written by a
 * router-started run, and written from v2 while v2 is still in review. Also in review_document's result.
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import { principalNames } from "./comments.js";
import { getReviewView, reviewDocument, submitForReview } from "./review.js";
import { createDocument, publishVersion } from "./service.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { reviewJson } from "../../web/api.js";

describe.skipIf(!process.env.DATABASE_URL)("stage written from another version (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let owner: Principal;
  let priya: Principal;
  let ownerName: string;
  const agents: string[] = [];
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `it-sf-owner-${s}` } });
    priya = await db.principal.create({ data: { subject: `it-sf-priya-${s}` } });
    ownerName = (await principalNames(db, [owner.id])).get(owner.id)!;
  });

  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: { in: agents } } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.run.updateMany({ where: { agentId: { in: agents } }, data: { parentRunId: null } });
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [owner.id, priya.id] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, priya.id] } } });
    await db.$disconnect();
  });

  const agent = async (name: string) => {
    const a = await db.agent.create({
      data: { name: `${name}-${s}`, systemPrompt: "x", model: "claude-haiku-4-5", budgetUsd: 1, ownerId: owner.id },
    });
    agents.push(a.id);
    return a;
  };
  const read = (documentId: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: priya.id,
        granteeKey: `principal:${priya.id}`,
        level: "read",
      },
    });
  async function input(title: string) {
    const doc = await createDocument(db, cipher, { ownerId: owner.id, title, markdown: "Go north." });
    await submitForReview(db, cipher, { documentId: doc.id, viewer: as(owner), reviewers: [priya.id] });
    return doc.id;
  }
  async function writtenFrom(inputId: string, title: string) {
    const doc = await createDocument(db, cipher, { ownerId: owner.id, title, markdown: `From [it](/d/${inputId}).` });
    await read(doc.id);
    return doc.id;
  }
  const v2 = (documentId: string) =>
    publishVersion(db, cipher, { documentId, markdown: "Go north, then east.", via: "editor" });

  it("on hold: written from v1, not this v2; an approval here starts nothing new until its owner decides", async () => {
    const x = await input(`Overview held ${s}`);
    const title = `Critique held ${s.slice(0, 6)}`;
    const d = await writtenFrom(x, title);
    await submitForReview(db, cipher, { documentId: d, viewer: as(owner), reviewers: [owner.id] });
    await v2(x);
    const view = await getReviewView(db, x, as(priya), cipher);
    expect(view.stageFrom).toEqual({ title, agent: null, owner: ownerName, from: 1, status: "held" });
    expect(reviewJson(view).stageFrom).toEqual(view.stageFrom);
    const out = reviewPayload(view);
    expect(out.stageFrom).toEqual({ fromVersion: 1, status: "held" });
    expect(out.reviewText).toContain(
      `${title} was written from v1, not this v2: it does not wait for your review. It is on hold for ${ownerName}, who decides whether it is rewritten from v2; until then an approval here starts nothing new.`,
    );
    // Not a reviewer: nothing to say.
    expect((await getReviewView(db, x, as(owner), cipher)).stageFrom ?? null).toBeNull();
  });

  it("being written: a run the router started from the v1 approval is still going", async () => {
    const x = await input(`Overview writing ${s}`);
    const approved = await reviewDocument(db, cipher, {
      documentId: x,
      viewer: as(priya),
      verdict: "approve",
      versionNumber: 1,
    });
    const event = approved.events.find((e) => e.kind === "approved")!;
    const router = await agent("it-sf-router");
    const critic = await agent("it-sf-critic");
    const routerRun = await db.run.create({ data: { agentId: router.id, status: "succeeded" } });
    await db.run.create({ data: { agentId: critic.id, status: "running", parentRunId: routerRun.id } });
    await db.reviewJob.create({
      data: {
        reviewEventId: event.id,
        documentId: x,
        routerAgentId: router.id,
        routerRunId: routerRun.id,
        outcome: "started",
      },
    });
    // Reopened as v2 (the reviewer asked again), while the critic still writes from v1.
    await db.document.update({ where: { id: x }, data: { reviewState: "in_review" } });
    await v2(x);
    const view = await getReviewView(db, x, as(priya), cipher);
    expect(view.stageFrom).toEqual({
      title: null,
      agent: critic.name,
      owner: null,
      from: 1,
      status: "writing",
    });
    // The step phrase names the work, not the agent (#721 D8).
    const text = reviewPayload(view).reviewText;
    expect(text).toContain("The next stage is being written from v1, not this v2: it does not wait for your review.");
    expect(text).not.toContain(critic.name);
    // Once that run ends, nothing is being written from v1.
    await db.run.updateMany({ where: { agentId: critic.id }, data: { status: "succeeded" } });
    expect((await getReviewView(db, x, as(priya), cipher)).stageFrom ?? null).toBeNull();
  });

  it("written from this v2 while v2 is still in review", async () => {
    const x = await input(`Overview written ${s}`);
    await v2(x);
    const title = `Critique v2 ${s.slice(0, 6)}`;
    await writtenFrom(x, title);
    const view = await getReviewView(db, x, as(priya), cipher);
    expect(view.stageFrom).toEqual({ title, agent: null, owner: ownerName, from: 2, status: "written" });
  });
});
