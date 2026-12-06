/**
 * Replacing documents (replace.ts replaceDocuments, #721) against real PostgreSQL: a newer document marks older
 * ones replaced in one transaction, one `replaced` event each and one hook call with all of them; an agent is
 * refused on a document someone is deciding, a person is not; reopen takes a replaced document back and clears the
 * link. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import { replaceDocuments } from "./replace.js";
import { setReviewActionHook, type ReviewAction } from "./review-hooks.js";
import { getReviewView, reopenDocument, submitForReview } from "./review.js";
import { createDocument } from "./service.js";

describe.skipIf(!process.env.DATABASE_URL)("replaceDocuments (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const owner = `rep-owner-${s}`;
  const reviewer = `rep-reviewer-${s}`;
  const writer = `rep-writer-${s}`;
  const other = `rep-other-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };
  const asWriter: Viewer = { kind: "agent", agentId: writer, runId: `rep-run-${s}` };
  const setting = { access: "write", reviewers: [reviewer], finalApproverId: null, maxNewPerRun: 5, plans: [] };
  let actions: ReviewAction[] = [];

  beforeAll(async () => {
    for (const id of [owner, reviewer]) await db.principal.create({ data: { id, subject: id } });
    for (const id of [writer, other]) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner, documentTools: setting },
      });
    }
  });
  afterEach(() => setReviewActionHook(undefined));
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: { in: [writer, other] } } });
    await db.planSet.deleteMany({ where: { agentId: { in: [writer, other] } } });
    await db.agent.deleteMany({ where: { id: { in: [writer, other] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, reviewer] } } });
    await db.$disconnect();
  });

  const doc = async (data: { agentId?: string; setId?: string; planSetId?: string; title?: string } = {}) =>
    (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: data.title ?? "QA report",
        markdown: "# QA",
        agentId: data.agentId ?? writer,
        ...(data.setId ? { setId: data.setId } : {}),
      })
    ).id;
  const refusedWith = async (p: Promise<unknown>, cause: string) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("document_replace_refused");
    expect((err as Error).cause).toBe(cause);
  };
  const stateOf = async (id: string) => (await db.document.findUniqueOrThrow({ where: { id } })).reviewState;
  const submit = (id: string) =>
    submitForReview(db, cipher, { documentId: id, viewer: asOwner, reviewers: [reviewer] });

  it("agent_replaces_own_qa_report", async () => {
    setReviewActionHook(async (_db, action) => void actions.push(action));
    actions = [];
    const older1 = await doc({ title: "QA round 1" });
    const older2 = await doc({ title: "QA round 2" });
    const newer = await doc({ title: "QA round 3" });
    const done = await replaceDocuments(db, cipher, {
      byDocumentId: newer,
      replacedIds: [older1, older2],
      viewer: asWriter,
    });
    expect(done.sort()).toEqual([older1, older2].sort());
    for (const id of [older1, older2]) {
      const row = await db.document.findUniqueOrThrow({ where: { id } });
      expect(row).toMatchObject({ reviewState: "replaced", replacedById: newer });
      const view = await getReviewView(db, id, asOwner);
      expect(view.state).toBe("replaced");
      // Mark replaced by is a real replacement: "Replaced by", never "Carried into" (#721 CI).
      expect(view.replacedBy).toEqual({ id: newer, title: "QA round 3", carried: false, stage: null });
      expect(view.events[0]).toMatchObject({ kind: "replaced", fromState: "draft", toState: "replaced" });
    }
    expect((await getReviewView(db, newer, asOwner)).replacedBy).toBeNull();
    // One action, one hook call with both events, about the newer document.
    expect(actions).toHaveLength(1);
    expect(actions[0].documentId).toBe(newer);
    expect(actions[0].eventIds).toHaveLength(2);
  });

  it("agent_refused_replacing_waiting", async () => {
    const waiting = await doc();
    await submit(waiting);
    const newer = await doc();
    await refusedWith(
      replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: [waiting], viewer: asWriter }),
      "state",
    );
    expect(await stateOf(waiting)).toBe("in_review");
    expect(await db.documentReviewEvent.count({ where: { documentId: waiting, kind: "replaced" } })).toBe(0);
  });

  it("person_replaces_waiting", async () => {
    const waiting = await doc();
    await submit(waiting);
    const newer = await doc();
    expect(
      await replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: [waiting], viewer: asOwner }),
    ).toEqual([waiting]);
    expect(await stateOf(waiting)).toBe("replaced");
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: waiting, kind: "replaced" } });
    expect(event).toMatchObject({ fromState: "in_review", toState: "replaced", actorPrincipalId: owner });
  });

  it("reopen_clears_replaced", async () => {
    const older = await doc();
    const newer = await doc();
    await replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: [older], viewer: asWriter });
    const before = await getReviewView(db, older, asOwner);
    expect(before.can.reopen).toBe(true);
    const view = await reopenDocument(db, cipher, { documentId: older, viewer: asOwner });
    expect(view.state).toBe("in_review");
    expect(view.replacedBy).toBeNull();
    expect((await db.document.findUniqueOrThrow({ where: { id: older } })).replacedById).toBeNull();
  });

  it("replaced_routes_once", async () => {
    actions = [];
    setReviewActionHook(async (_db, action) => void actions.push(action));
    const ids = [await doc(), await doc(), await doc()];
    const newer = await doc();
    await replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: ids, viewer: asWriter });
    expect(actions).toHaveLength(1);
    expect(actions[0].eventIds).toHaveLength(3);
    const kinds = await db.documentReviewEvent.findMany({ where: { id: { in: actions[0].eventIds } } });
    expect(kinds.every((e) => e.kind === "replaced")).toBe(true);
  });

  it("refuses by scope, plan, self and state, and changes nothing when any one is refused", async () => {
    const newer = await doc();
    const good = await doc();
    // Another agent's document outside the set.
    const foreign = await doc({ agentId: other });
    await refusedWith(
      replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: [good, foreign], viewer: asWriter }),
      "scope",
    );
    expect(await stateOf(good)).toBe("draft");
    // The same set admits another agent's document, for a person.
    const setId = (await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name: `s-${s}` } })).id;
    const inSetA = await doc({ setId });
    const inSetB = await doc({ setId, agentId: other });
    await replaceDocuments(db, cipher, { byDocumentId: inSetA, replacedIds: [inSetB], viewer: asOwner });
    expect(await stateOf(inSetB)).toBe("replaced");
    await refusedWith(
      replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: [newer], viewer: asWriter }),
      "self",
    );
    const plan = await db.planSet.create({
      data: { agentId: writer, repository: "o/r", number: 1, store: "wardby", createdByRunId: "r" },
    });
    const planDoc = await doc();
    await db.document.update({ where: { id: planDoc }, data: { planSetId: plan.id } });
    await refusedWith(
      replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: [planDoc], viewer: asWriter }),
      "plan",
    );
    // Already replaced by another document: not replaceable again; by the same one it is left as it is.
    const inSetC = await doc({ setId });
    await refusedWith(
      replaceDocuments(db, cipher, { byDocumentId: inSetC, replacedIds: [inSetB], viewer: asOwner }),
      "state",
    );
    expect(
      await replaceDocuments(db, cipher, { byDocumentId: inSetA, replacedIds: [inSetB], viewer: asOwner }),
    ).toEqual([]);
    expect(await replaceDocuments(db, cipher, { byDocumentId: newer, replacedIds: [], viewer: asWriter })).toEqual([]);
    await refusedWith(
      replaceDocuments(db, cipher, {
        byDocumentId: newer,
        replacedIds: Array.from({ length: 21 }, (_, i) => `x${i}`),
        viewer: asWriter,
      }),
      "scope",
    );
  });
});
