/**
 * A draft whose set has moved on (draft-part-of.ts, #721 AA) against real PostgreSQL: another document of its set in
 * review names it ("Part of <title>"), a finish that routed the set's group names the set, and the review
 * view, Work rows and MCP's reviewText say the same; a viewer who cannot read the document in review gets the set's
 * name. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { draftPartOf, draftPartOfText, partOfTitle } from "./draft-part-of.js";
import { getReviewView } from "./review.js";
import { createDocument } from "./service.js";
import { stateBadge } from "./review-state.js";

describe.skipIf(!process.env.DATABASE_URL)("a draft whose set has moved on (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const owner = `dpo-owner-${s}`;
  const other = `dpo-other-${s}`;
  const writer = `dpo-writer-${s}`;
  const nextWriter = `dpo-next-${s}`;

  beforeAll(async () => {
    for (const id of [owner, other]) await db.principal.create({ data: { id, subject: id } });
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner, router: true },
    });
    await db.agent.create({
      data: { id: nextWriter, name: nextWriter, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner },
    });
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: writer } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: nextWriter } });
    await db.agent.deleteMany({ where: { id: { in: [writer, nextWriter] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, other] } } });
    await db.$disconnect();
  });

  const setWith = async (name: string, titles: string[]) => {
    const set = await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name } });
    const ids: string[] = [];
    for (const title of titles) {
      const d = await createDocument(db, cipher, { ownerId: owner, title, markdown: `# ${title}\n` });
      await db.document.update({ where: { id: d.id }, data: { setId: set.id } });
      ids.push(d.id);
    }
    return { set, ids };
  };

  it("names the document in review, then the set once a finish routed its group; nothing for a lone draft", async () => {
    const { ids } = await setWith(`Directions ${s}`, ["Directions overview", "Direction A", "Direction B"]);
    const [overview, a, b] = ids;
    expect((await draftPartOf(db, [a, b])).size).toBe(0);
    await db.document.update({ where: { id: overview }, data: { reviewState: "in_review" } });
    const parts = await draftPartOf(db, [overview, a, b]);
    expect(parts.has(overview)).toBe(false);
    expect(parts.get(a)).toEqual({
      documentId: overview,
      title: "Directions overview",
      setName: `Directions ${s}`,
      roundOpen: true,
    });
    // A viewer who cannot read the overview is told the set.
    expect(partOfTitle(parts.get(a)!, () => false)).toBe(`Directions ${s}`);
    expect(draftPartOfText("Directions overview")).toBe("Part of Directions overview");
    expect(stateBadge("draft", { partOf: "X" })).toBe("Part of X");
    expect(stateBadge("in_review", { partOf: "X" })).toBe("Waiting");

    // The review view (page and MCP) for the owner, who reads the overview.
    const view = await getReviewView(db, a, { kind: "principal", principalId: owner });
    expect(view.partOf).toBe("Directions overview");
    expect(reviewPayload(view).reviewText).toContain(
      'Part of "Directions overview". Nothing is being worked on it now',
    );

    // Another set: an alternative of the draft's own group finished after the draft's current version, and its
    // finish routed the group.
    const routed = await setWith(`Routed ${s}`, ["Direction B", "Direction A", "Notes", "Variant X"]);
    const [bId, aId, notes, x] = routed.ids;
    const opts: [string, string][] = [
      [bId, "direction-b"],
      [aId, "direction-a"],
      [x, "variant-x"],
    ];
    for (const [id, option] of opts) await db.document.update({ where: { id }, data: { option } });
    const finish = async (documentId: string, routedToo = true) => {
      await db.document.update({ where: { id: documentId }, data: { reviewState: "finished" } });
      const event = await db.documentReviewEvent.create({
        data: {
          documentId,
          kind: "finished",
          fromState: "draft",
          toState: "finished",
          versionNumber: 1,
          createdAt: new Date(Date.now() + 60_000),
        },
      });
      if (routedToo)
        await db.reviewJob.create({
          data: { reviewEventId: event.id, setId: routed.set.id, routerAgentId: writer, outcome: "started" },
        });
    };
    // An unrelated group's routed finish says nothing of A (or of Notes, which has no group).
    await finish(x);
    expect((await draftPartOf(db, [aId, notes])).size).toBe(0);
    await finish(bId);
    const handed = await draftPartOf(db, [aId, notes]);
    expect(handed.get(aId)).toEqual({ documentId: null, title: null, setName: `Routed ${s}`, roundOpen: false });
    expect(handed.has(notes)).toBe(false);
    // A routed group is no open review round: its Finish and hand follows finishRoutes.
    const handedView = await getReviewView(db, aId, { kind: "principal", principalId: owner });
    expect(handedView.partOf).toBe(`Routed ${s}`);
    expect(handedView.partOfRound).toBe(false);
  });

  it("a draft reworked after its group was handed on, or one a run is still writing, is not 'part of'", async () => {
    const { set, ids } = await setWith(`Rework ${s}`, ["Direction B", "Direction A"]);
    const [bId, aId] = ids;
    await db.document.update({ where: { id: bId }, data: { option: "direction-b", reviewState: "finished" } });
    await db.document.update({ where: { id: aId }, data: { option: "direction-a" } });
    const event = await db.documentReviewEvent.create({
      data: {
        documentId: bId,
        kind: "finished",
        fromState: "draft",
        toState: "finished",
        versionNumber: 1,
        createdAt: new Date(Date.now() + 60_000),
      },
    });
    await db.reviewJob.create({
      data: { reviewEventId: event.id, setId: set.id, routerAgentId: writer, outcome: "started" },
    });
    expect((await draftPartOf(db, [aId])).has(aId)).toBe(true);
    // The router asked for a revision: A's new version (after the routed finish) is the group's live work again.
    const a = await db.document.findUniqueOrThrow({ where: { id: aId }, select: { currentVersionId: true } });
    await db.documentVersion.update({
      where: { id: a.currentVersionId! },
      data: { createdAt: new Date(Date.now() + 120_000) },
    });
    expect((await draftPartOf(db, [aId])).size).toBe(0);

    // A draft a live run is writing, beside a document in review: Working, not "part of"; once the run ends it is.
    const live = await setWith(`Live ${s}`, ["Overview", "Direction C"]);
    const [overview, c] = live.ids;
    await db.document.update({ where: { id: overview }, data: { reviewState: "in_review" } });
    const run = await db.run.create({ data: { agentId: writer, status: "running" } });
    try {
      await db.documentVersion.updateMany({ where: { documentId: c }, data: { runId: run.id } });
      expect((await draftPartOf(db, [c])).size).toBe(0);
      await db.run.update({ where: { id: run.id }, data: { status: "succeeded" } });
      expect((await draftPartOf(db, [c])).get(c)?.documentId).toBe(overview);
    } finally {
      await db.documentVersion.updateMany({ where: { documentId: c }, data: { runId: null } });
      await db.run.deleteMany({ where: { id: run.id } });
    }
  });

  it("a draft beside an overview that was accepted or carried on is part of it, never Working (#721 R7-8)", async () => {
    const { ids } = await setWith(`Closed ${s}`, ["Overview", "Direction A"]);
    const [overview, a] = ids;
    await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
    expect((await draftPartOf(db, [a])).get(a)?.documentId).toBe(overview);
    // Its round is over: the draft keeps Finish and Submit (only an open round withholds them).
    expect((await draftPartOf(db, [a])).get(a)?.roundOpen).toBe(false);
    await db.document.update({ where: { id: overview }, data: { reviewState: "replaced" } });
    expect((await draftPartOf(db, [a])).get(a)?.documentId).toBe(overview);
    // A draft made after the overview closed is new work, not part of it.
    await db.document.update({ where: { id: a }, data: { createdAt: new Date(Date.now() + 60_000) } });
    expect((await draftPartOf(db, [a])).has(a)).toBe(false);
  });

  it("a draft whose set an agent is working on (the router's run, or its child that has not published yet) is not 'part of'", async () => {
    const { set, ids } = await setWith(`Busy ${s}`, ["Direction B", "Direction A"]);
    const [bId, aId] = ids;
    await db.document.update({ where: { id: bId }, data: { option: "direction-b", reviewState: "finished" } });
    await db.document.update({ where: { id: aId }, data: { option: "direction-a" } });
    const event = await db.documentReviewEvent.create({
      data: {
        documentId: bId,
        kind: "finished",
        fromState: "draft",
        toState: "finished",
        versionNumber: 1,
        createdAt: new Date(Date.now() + 60_000),
      },
    });
    const routerRun = await db.run.create({ data: { agentId: writer, status: "running" } });
    const child = await db.run.create({ data: { agentId: writer, status: "running", parentRunId: routerRun.id } });
    try {
      await db.reviewJob.create({
        data: {
          reviewEventId: event.id,
          setId: set.id,
          routerAgentId: writer,
          outcome: "started",
          routerRunId: routerRun.id,
        },
      });
      // The router's run is live, and so is its child revising A (nothing published by it yet): Working.
      expect((await draftPartOf(db, [aId])).size).toBe(0);
      await db.run.update({ where: { id: routerRun.id }, data: { status: "succeeded" } });
      expect((await draftPartOf(db, [aId])).size).toBe(0);
      // Both ended: the group was handed on and nothing is being worked.
      await db.run.update({ where: { id: child.id }, data: { status: "succeeded" } });
      expect((await draftPartOf(db, [aId])).has(aId)).toBe(true);
    } finally {
      await db.reviewJob.deleteMany({ where: { reviewEventId: event.id } });
      await db.run.deleteMany({ where: { id: { in: [child.id, routerRun.id] } } });
    }
  });

  it("a draft never reads Working while the router only decides: it stays part of the round (#721 R15 1.6)", async () => {
    const { set, ids } = await setWith(`Deciding ${s}`, ["Overview", "Direction A"]);
    const [overview, a] = ids;
    await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
    const event = await db.documentReviewEvent.create({
      data: { documentId: overview, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
    });
    const routerRun = await db.run.create({ data: { agentId: writer, status: "running" } });
    try {
      await db.reviewJob.create({
        data: {
          reviewEventId: event.id,
          setId: set.id,
          routerAgentId: writer,
          outcome: "started",
          routerRunId: routerRun.id,
        },
      });
      // The router's own run is live and has started no one: it is choosing what starts next, not working on the draft.
      expect((await draftPartOf(db, [a])).get(a)?.documentId).toBe(overview);
      // Once it starts an agent on the set, that agent's work is in hand: Working, as before.
      const child = await db.run.create({ data: { agentId: writer, status: "running", parentRunId: routerRun.id } });
      expect((await draftPartOf(db, [a])).has(a)).toBe(false);
      await db.run.delete({ where: { id: child.id } });
      // An agent writing the next stage (not this set's writer) is not work on this draft either: it stays part of
      // its round until the stage is carried (#721 R15 1.6, kind "next").
      const elsewhere = await db.run.create({
        data: { agentId: nextWriter, status: "running", parentRunId: routerRun.id },
      });
      expect((await draftPartOf(db, [a])).get(a)?.documentId).toBe(overview);
      await db.run.delete({ where: { id: elsewhere.id } });
    } finally {
      await db.reviewJob.deleteMany({ where: { reviewEventId: event.id } });
      await db.run.deleteMany({ where: { id: routerRun.id } });
    }
  });

  it("an overview sent back whose round is over (nobody owes, no router job open) is not a round its drafts are part of; one in review is", async () => {
    const { ids } = await setWith(`Sent back ${s}`, ["Directions overview", "Direction A", "Other overview"]);
    const [overview, a, other] = ids;
    // Sent back with no reviewer owing and no router job open (#721 PO): the round is over, the drafts are Working.
    // The owed and router-pending cases are driven through real verdicts in review-round.database.test.ts.
    await db.document.update({ where: { id: overview }, data: { reviewState: "changes_requested" } });
    expect((await draftPartOf(db, [a, other])).has(a)).toBe(false);
    const view = await getReviewView(db, a, { kind: "principal", principalId: owner });
    expect(view.partOf).toBeNull();
    expect(view.partOfRound).toBe(false);
    // A sibling in review is an open round.
    await db.document.update({ where: { id: other }, data: { reviewState: "in_review" } });
    expect((await draftPartOf(db, [a])).get(a)?.documentId).toBe(other);
  });
});
