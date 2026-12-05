/**
 * Finishing a document (finish.ts finishDocument, #721) against real PostgreSQL: an agent closes its own working
 * material without review, refused on gates, on submitted documents, outside draft, for anyone but the author, on
 * plan documents and on status pages; a new version onto a finished document takes it back to draft (`reworked`).
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { agentGranteeKey, principalGranteeKey } from "../grants.js";
import { attachSecret, createSecret } from "../secrets.js";
import type { Viewer } from "./access.js";
import { finishDocument } from "./finish.js";
import { getReviewView, submitForReview } from "./review.js";
import { createDocument, publishVersion } from "./service.js";

const SECRET = "sk-fake-721-finish-secret";

describe.skipIf(!process.env.DATABASE_URL)("finishDocument (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const owner = `fin-owner-${s}`;
  const reviewer = `fin-reviewer-${s}`;
  const writer = `fin-writer-${s}`;
  const other = `fin-other-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };
  const asReviewer: Viewer = { kind: "principal", principalId: reviewer };
  const asWriter: Viewer = { kind: "agent", agentId: writer, runId: `fin-run-${s}` };
  const asOther: Viewer = { kind: "agent", agentId: other, runId: `fin-run-o-${s}` };
  const setting = { access: "write", reviewers: [reviewer], finalApproverId: null, maxNewPerRun: 5, plans: [] };

  beforeAll(async () => {
    for (const id of [owner, reviewer]) await db.principal.create({ data: { id, subject: id } });
    for (const id of [writer, other]) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner, documentTools: setting },
      });
    }
    await createSecret(`FIN_KEY_${s}`, SECRET, owner, cipher, db);
    await attachSecret(writer, `FIN_KEY_${s}`, owner, db);
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: { in: [writer, other] } } });
    await db.planSet.deleteMany({ where: { agentId: { in: [writer, other] } } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: [writer, other] } } });
    await db.secret.deleteMany({ where: { ownerId: owner } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, other] } } });
    await db.agent.deleteMany({ where: { id: { in: [writer, other] } } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: reviewer } });
    await db.resourceGrant.deleteMany({ where: { granteeAgentId: other } });
    await db.principal.deleteMany({ where: { id: { in: [owner, reviewer] } } });
    await db.$disconnect();
  });

  const doc = async (data: { setId?: string; statusPage?: boolean; planSetId?: string } = {}) => {
    const id = (
      await createDocument(db, cipher, { ownerId: owner, title: "Notes", markdown: "# Notes", agentId: writer })
    ).id;
    if (Object.keys(data).length) await db.document.update({ where: { id }, data });
    return id;
  };
  const refusedWith = async (p: Promise<unknown>, cause: string) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("document_finish_refused");
    expect((err as Error).cause).toBe(cause);
  };
  const submit = (id: string, viewer: Viewer = asOwner) =>
    submitForReview(db, cipher, { documentId: id, viewer, reviewers: [reviewer] });

  it("agent_finishes_own_draft", async () => {
    const id = await doc();
    expect((await getReviewView(db, id, asWriter)).can.finish).toBe(true);
    const view = await finishDocument(db, cipher, { documentId: id, viewer: asWriter, note: "Used by the next stage" });
    expect(view.state).toBe("finished");
    expect(view.events[0]).toMatchObject({
      kind: "finished",
      fromState: "draft",
      toState: "finished",
      versionNumber: 1,
      note: "Used by the next stage",
    });
    expect(view.can.finish).toBe(false);
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: id, kind: "finished" } });
    expect(event).toMatchObject({ actorRunId: asWriter.kind === "agent" ? asWriter.runId : null });
  });

  it("stores the note redacted against the document agent's secret values", async () => {
    const id = await doc();
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter, note: `done with ${SECRET}` });
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: id, kind: "finished" } });
    expect(event.note).not.toContain(SECRET);
    expect(event.note).toContain("done with");
  });

  it("agent_refused_after_submit", async () => {
    const id = await doc();
    await submit(id);
    await refusedWith(finishDocument(db, cipher, { documentId: id, viewer: asWriter }), "submitted");
    expect((await getReviewView(db, id, asWriter)).can.finish).toBe(false);
  });

  it("agent_refused_in_gate_set", async () => {
    const setId = (
      await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name: `g-${s}`, gate: true } })
    ).id;
    const id = await doc({ setId });
    expect((await getReviewView(db, id, asWriter)).can.finish).toBe(false);
    await refusedWith(finishDocument(db, cipher, { documentId: id, viewer: asWriter }), "gate");
  });

  it("owner_may_finish_in_gate_set", async () => {
    const setId = (
      await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name: `g2-${s}`, gate: true } })
    ).id;
    const id = await doc({ setId });
    expect((await getReviewView(db, id, asOwner)).can.finish).toBe(true);
    const view = await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    expect(view.state).toBe("finished");
  });

  it("refused_on_plan_document", async () => {
    const plan = await db.planSet.create({
      data: { agentId: writer, repository: "o/r", number: 1, store: "wardby", createdByRunId: "r" },
    });
    const id = await doc({ planSetId: plan.id });
    expect((await getReviewView(db, id, asOwner)).can.finish).toBe(false);
    await refusedWith(finishDocument(db, cipher, { documentId: id, viewer: asOwner }), "plan");
  });

  it("refuses a status page, a non-draft document, another agent and a person who is not the owner", async () => {
    const page = await doc({ statusPage: true });
    await refusedWith(finishDocument(db, cipher, { documentId: page, viewer: asOwner }), "status_page");
    const inReview = await doc();
    await submit(inReview);
    // A person who owns it is refused by state, not by the agent-only submitted rule.
    await refusedWith(finishDocument(db, cipher, { documentId: inReview, viewer: asOwner }), "state");
    const id = await doc();
    // Another agent with write on it (a grant) is still not its author.
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: id,
        granteeKind: "agent",
        granteeAgentId: other,
        granteeKey: agentGranteeKey(other),
        level: "write",
      },
    });
    expect((await getReviewView(db, id, asOther)).can.finish).toBe(false);
    await refusedWith(finishDocument(db, cipher, { documentId: id, viewer: asOther }), "author");
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: id,
        granteeKind: "principal",
        granteePrincipalId: reviewer,
        granteeKey: principalGranteeKey(reviewer),
        level: "write",
      },
    });
    expect((await getReviewView(db, id, asReviewer)).can.finish).toBe(false);
    await refusedWith(finishDocument(db, cipher, { documentId: id, viewer: asReviewer }), "author");
    expect((await db.document.findUniqueOrThrow({ where: { id } })).reviewState).toBe("draft");
  });

  it("publish_onto_finished_returns_to_draft_with_reworked", async () => {
    const id = await doc();
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter });
    await publishVersion(db, cipher, { documentId: id, markdown: "# Notes\n\nv2", via: "editor", createdById: owner });
    const view = await getReviewView(db, id, asOwner);
    expect(view.state).toBe("draft");
    expect(view.events[0]).toMatchObject({
      kind: "reworked",
      fromState: "finished",
      toState: "draft",
      versionNumber: 2,
    });
  });

  it("an agent's publish onto its finished document returns it to draft with reworked, by that run", async () => {
    const id = await doc();
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter });
    const runId = (await db.run.create({ data: { agentId: writer } })).id;
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Notes\n\nv2",
      via: "agent",
      createdById: owner,
      runId,
    });
    expect((await db.document.findUniqueOrThrow({ where: { id } })).reviewState).toBe("draft");
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: id, kind: "reworked" } });
    expect(event).toMatchObject({ fromState: "finished", toState: "draft", versionNumber: 2, actorRunId: runId });
    // A draft again: the agent may finish it again.
    expect((await finishDocument(db, cipher, { documentId: id, viewer: asWriter })).state).toBe("finished");
  });

  it("a publish by neither its author nor its owner leaves a finished document finished", async () => {
    const id = await doc();
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter });
    for (const grantee of [
      { granteeKind: "agent", granteeAgentId: other, granteeKey: agentGranteeKey(other) },
      { granteeKind: "principal", granteePrincipalId: reviewer, granteeKey: principalGranteeKey(reviewer) },
    ]) {
      await db.resourceGrant.create({ data: { resourceType: "document", resourceId: id, level: "write", ...grantee } });
    }
    // Another agent's run with write on it.
    const otherRun = (await db.run.create({ data: { agentId: other } })).id;
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Notes\n\nby another agent",
      via: "agent",
      createdById: owner,
      runId: otherRun,
    });
    // A person with write who is not its owner.
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Notes\n\nby a reviewer",
      via: "editor",
      createdById: reviewer,
    });
    expect((await db.document.findUniqueOrThrow({ where: { id } })).reviewState).toBe("finished");
    expect(await db.documentReviewEvent.count({ where: { documentId: id, kind: "reworked" } })).toBe(0);
  });

  it("finish_and_submit_race: the document always ends in review; a finish after the submit is refused", async () => {
    for (let i = 0; i < 3; i++) {
      const id = await doc();
      const [finished] = await Promise.allSettled([
        finishDocument(db, cipher, { documentId: id, viewer: asWriter }),
        submit(id, asWriter),
      ]);
      const kinds = (
        await db.documentReviewEvent.findMany({ where: { documentId: id }, orderBy: [{ createdAt: "asc" }] })
      ).map((e) => e.kind);
      // Submit first: the finish is refused. Finish first: the submit sends the finished document for review.
      expect(kinds).toEqual(finished.status === "fulfilled" ? ["finished", "submitted"] : ["submitted"]);
      expect((await db.document.findUniqueOrThrow({ where: { id } })).reviewState).toBe("in_review");
    }
  });

  it("submit_from_finished: the owner sends a finished document for review as it is; it is never finished again", async () => {
    const id = await doc();
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter });
    expect((await getReviewView(db, id, asOwner)).can.submit).toBe(true);
    const view = await submit(id);
    expect(view.state).toBe("in_review");
    // The current version is reviewed: no new version.
    expect(view.currentVersion).toBe(1);
    expect(view.events[0]).toMatchObject({ kind: "submitted", fromState: "finished", toState: "in_review" });
    expect(view.reviewers.map((r) => r.ref)).toEqual([reviewer]);
    // Never finished again: a person by state, the agent by submitted.
    await refusedWith(finishDocument(db, cipher, { documentId: id, viewer: asOwner }), "state");
    await refusedWith(finishDocument(db, cipher, { documentId: id, viewer: asWriter }), "submitted");
  });

  it("submit_from_finished: the writing agent may submit it; a person without ownership may not", async () => {
    const id = await doc();
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter });
    // A person with write, not the owner: submitting needs ownership, as for a draft.
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: id,
        granteeKind: "principal",
        granteePrincipalId: reviewer,
        granteeKey: principalGranteeKey(reviewer),
        level: "write",
      },
    });
    expect((await getReviewView(db, id, asReviewer)).can.submit).toBe(false);
    await expect(submit(id, asReviewer)).rejects.toThrow("document_access_denied");
    expect((await db.document.findUniqueOrThrow({ where: { id } })).reviewState).toBe("finished");
    // The agent that wrote it, with write: as doc_submit_for_review does.
    const view = await submit(id, asWriter);
    expect(view.state).toBe("in_review");
    expect(view.events[0]).toMatchObject({ kind: "submitted", fromState: "finished" });
  });
});
