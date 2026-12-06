/**
 * Document review states against real PostgreSQL: who may act, the state rule applied after each
 * action, concurrency, stale verdicts, force, reopen, archive, events and note redaction.
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import { documentAccess, type Viewer } from "./access.js";
import { createDocumentEventBus, type DocumentEvent } from "./events.js";
import { MAX_REVIEW_NOTE_CHARS } from "./limits.js";
import { setReviewActionHook } from "./review-hooks.js";
import { createDocument, publishVersion } from "./service.js";
import { createShareLink, registerGuest } from "./share-links.js";
import { restoreVersion } from "./versions.js";
import {
  forceApprove,
  getReviewView,
  reopenDocument,
  REVIEWER_COMMENT_IDS,
  reviewCandidates,
  reviewDocument,
  ReviewVersionConflictError,
  setArchived,
  submitForReview,
} from "./review.js";

const SECRET = "s3cret-review-456";

describe.skipIf(!process.env.DATABASE_URL)("document review (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let owner: Principal;
  let ann: Principal;
  let ben: Principal;
  let cat: Principal;
  let outsider: Principal;
  const agentId = `review-agent-${s}`;
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `rv-owner-${s}` } });
    ann = await db.principal.create({ data: { subject: `rv-ann-${s}` } });
    ben = await db.principal.create({ data: { subject: `rv-ben-${s}` } });
    cat = await db.principal.create({ data: { subject: `rv-cat-${s}` } });
    outsider = await db.principal.create({ data: { subject: `rv-out-${s}` } });
    for (const [p, name] of [
      [owner, "Olive Owner"],
      [ann, "Ann Reviewer"],
      [ben, "Ben Reviewer"],
      [cat, "Cat Approver"],
    ] as const) {
      await db.principalProfile.create({ data: { principalId: p.id, displayName: name, source: "oidc" } });
    }
    await db.agent.create({
      data: { id: agentId, name: agentId, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
    });
    await createSecret(`RV_KEY_${s.slice(0, 8)}`, SECRET, owner.id, cipher, db);
    await attachSecret(agentId, `RV_KEY_${s.slice(0, 8)}`, owner.id, db);
  });
  afterAll(async () => {
    const ids = [owner.id, ann.id, ben.id, cat.id, outsider.id];
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: ids } } });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.secret.deleteMany({ where: { ownerId: owner.id } });
    await db.agent.deleteMany({ where: { id: agentId } });
    await db.principalProfile.deleteMany({ where: { principalId: { in: ids } } });
    await db.principal.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  const doc = async (agent = false) =>
    (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Plan",
        markdown: "# Plan\n\nhello",
        ...(agent ? { agentId } : {}),
      })
    ).id;
  const stateOf = async (id: string) =>
    (await db.document.findUniqueOrThrow({ where: { id }, select: { reviewState: true } })).reviewState;
  const eventsOf = (id: string) =>
    db.documentReviewEvent.findMany({ where: { documentId: id }, orderBy: { createdAt: "asc" } });

  it("new documents are drafts; only the owner submits, with at least one reviewer", async () => {
    const id = await doc();
    expect(await stateOf(id)).toBe("draft");
    await expect(submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [] })).rejects.toThrow(
      "document_review_state_invalid",
    );
    await expect(submitForReview(db, cipher, { documentId: id, viewer: as(ann), reviewers: [ann.id] })).rejects.toThrow(
      "document_not_found",
    );
    const view = await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    expect(view.state).toBe("in_review");
    expect(view.progress).toEqual({ approved: 0, total: 2 });
    expect(view.reviewers.map((r) => [r.name, r.verdict])).toEqual([
      ["Ann Reviewer", "none"],
      ["Ben Reviewer", "none"],
    ]);
    expect((await eventsOf(id)).map((e) => [e.kind, e.fromState, e.toState, e.versionNumber])).toEqual([
      ["submitted", "draft", "in_review", 1],
    ]);
  });

  it("naming a reviewer grants comment access when they lack it, and never lowers a grant", async () => {
    const id = await doc();
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: id,
        granteeKind: "principal",
        granteePrincipalId: ben.id,
        granteeKey: `principal:${ben.id}`,
        level: "write",
      },
    });
    await submitForReview(db, cipher, {
      documentId: id,
      viewer: as(owner),
      reviewers: [ann.id, ben.id],
      finalApproverId: cat.id,
    });
    const grants = await db.resourceGrant.findMany({ where: { resourceType: "document", resourceId: id } });
    const level = (p: Principal) => grants.find((g) => g.granteePrincipalId === p.id)?.level;
    expect([level(ann), level(ben), level(cat)]).toEqual(["comment", "write", "comment"]);
    expect(grants.find((g) => g.granteePrincipalId === ann.id)?.source).toBe("document_review");
  });

  it("naming a reviewer who already comments through the plan's access agent writes no grant; it stays live", async () => {
    const lead = `rv-lead-${s}`;
    await db.agent.create({
      data: { id: lead, name: lead, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
    });
    const set = await db.planSet.create({
      data: {
        agentId: agentId,
        accessAgentId: lead,
        repository: `o/rv-${s}`,
        number: 1,
        store: "wardby",
        createdByRunId: "run-x",
      },
    });
    const id = (await db.document.create({ data: { title: "Plan", ownerId: owner.id, planSetId: set.id } })).id;
    const grant = await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: lead,
        granteeKind: "principal",
        granteePrincipalId: ann.id,
        granteeKey: `principal:${ann.id}`,
        level: "read",
      },
    });
    try {
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
      expect(await db.resourceGrant.count({ where: { resourceType: "document", resourceId: id } })).toBe(0);
      expect(await documentAccess(db, id, as(ann))).toBe("comment");
      await db.resourceGrant.delete({ where: { id: grant.id } });
      expect(await documentAccess(db, id, as(ann))).toBe("none");
      expect((await db.documentReviewer.findMany({ where: { documentId: id } })).map((r) => r.principalId)).toEqual([
        ann.id,
      ]);
    } finally {
      await db.document.deleteMany({ where: { id } });
      await db.planSet.deleteMany({ where: { id: set.id } });
      await db.resourceGrant.deleteMany({ where: { resourceId: lead } });
      await db.agent.deleteMany({ where: { id: lead } });
    }
  });

  it("refuses an unknown reviewer, a guest of another document, a view-link guest and a too-long list", async () => {
    const id = await doc();
    const other = await doc();
    const otherLink = await createShareLink(db, { documentId: other, viewer: as(owner), permission: "comment" });
    const stranger = await registerGuest(db, { shareLinkId: otherLink.id, name: "Stranger" });
    const viewLink = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "view" });
    const viewer = await registerGuest(db, { shareLinkId: viewLink.id, name: "Viewer" });
    for (const reviewers of [
      ["no-such-principal"],
      [`guest:${stranger.guestId}`],
      [`guest:${viewer.guestId}`],
      Array.from({ length: 51 }, (_, i) => `p${i}`),
    ]) {
      await expect(submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers })).rejects.toThrow(
        "document_review_state_invalid",
      );
    }
  });

  it("approves once every reviewer approved the current version; changes requested wins", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    let v = await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    expect([v.state, v.progress.approved]).toEqual(["in_review", 1]);
    v = await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ben),
      verdict: "request_changes",
      versionNumber: 1,
      note: "Tighten it",
    });
    expect(v.state).toBe("changes_requested");
    v = await reviewDocument(db, cipher, { documentId: id, viewer: as(ben), verdict: "approve", versionNumber: 1 });
    expect(v.state).toBe("approved");
    expect((await eventsOf(id)).map((e) => e.toState)).toEqual([
      "in_review",
      "in_review",
      "changes_requested",
      "approved",
    ]);
  });

  it("a repeat of the verdict that counts now writes no event; with a note it sets that verdict's note", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    const approve = (p: Principal, note?: string) =>
      reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(p),
        verdict: "approve",
        versionNumber: 1,
        ...(note ? { note } : {}),
      });
    await approve(ann, "First");
    const [before] = await db.documentReviewer.findMany({ where: { documentId: id, principalId: ann.id } });
    // Without a note: nothing changes.
    await approve(ann);
    // A note added after the verdict: on the same verdict (same version, same time), in Reviewers and History.
    const v = await approve(ann, "Second");
    expect(v.reviewers.find((r) => r.me)).toMatchObject({ verdict: "approved", versionNumber: 1, note: "Second" });
    const [after] = await db.documentReviewer.findMany({ where: { documentId: id, principalId: ann.id } });
    expect(after.verdictAt?.getTime()).toBe(before.verdictAt?.getTime());
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(["submitted", "approved"]);
    expect((await eventsOf(id)).find((e) => e.kind === "approved")!.note).toBe("Second");
    // An empty note clears it.
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "approve",
      versionNumber: 1,
      note: "",
    });
    expect((await eventsOf(id)).find((e) => e.kind === "approved")!.note).toBeNull();
    expect((await db.documentReviewer.findFirstOrThrow({ where: { documentId: id, principalId: ann.id } })).note).toBe(
      null,
    );
    // Approved: the approval that made it so, repeated, still changes nothing.
    await approve(ben);
    await approve(ben);
    expect(await stateOf(id)).toBe("approved");
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(["submitted", "approved", "approved"]);
    // Request changes twice: one event.
    const changes = () =>
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    await changes();
    await changes();
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(["submitted", "approved", "approved", "changes_requested"]);
    // A reopen starts a new version, so the same verdict after it (on that version) is recorded.
    const id2 = await doc();
    await submitForReview(db, cipher, { documentId: id2, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id2, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    await reopenDocument(db, cipher, { documentId: id2, viewer: as(owner) });
    await reviewDocument(db, cipher, { documentId: id2, viewer: as(ann), verdict: "approve", versionNumber: 2 });
    expect((await eventsOf(id2)).map((e) => e.kind)).toEqual(["submitted", "approved", "reopened", "approved"]);
  });

  it("only a named reviewer gives a verdict, only on the current version, never on a draft", async () => {
    const id = await doc();
    await expect(
      reviewDocument(db, cipher, { documentId: id, viewer: as(owner), verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow("document_review_forbidden");
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await expect(
      reviewDocument(db, cipher, { documentId: id, viewer: as(owner), verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow("document_review_forbidden");
    await publishVersion(db, cipher, { documentId: id, markdown: "v2", via: "mcp" });
    const stale = reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    await expect(stale).rejects.toBeInstanceOf(ReviewVersionConflictError);
    await expect(stale).rejects.toMatchObject({ message: "document_version_conflict", currentVersion: 2 });
    const draft = await doc();
    await db.documentReviewer.create({ data: { documentId: draft, principalId: ann.id } });
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: draft,
        granteeKind: "principal",
        granteePrincipalId: ann.id,
        granteeKey: `principal:${ann.id}`,
        level: "comment",
      },
    });
    await expect(
      reviewDocument(db, cipher, { documentId: draft, viewer: as(ann), verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow("document_review_state_invalid");
  });

  it("a reviewer who lost access cannot act until the grant is back", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await db.resourceGrant.deleteMany({ where: { resourceId: id, granteePrincipalId: ann.id } });
    await expect(
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow("document_not_found");
    expect((await getReviewView(db, id, as(owner))).reviewers).toHaveLength(1);
  });

  it("a guest reviewer on a comment link approves; a revoked link stops them", async () => {
    const id = await doc();
    const link = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "comment" });
    const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gail" });
    const guest: Viewer = { kind: "guest", guestId, shareLinkId: link.id, permission: "comment" };
    const cands = await reviewCandidates(db, id, as(owner));
    expect(cands.guests).toEqual([{ guestId, name: "Gail" }]);
    await expect(reviewCandidates(db, id, as(ann))).rejects.toThrow();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [`guest:${guestId}`] });
    const v = await reviewDocument(db, cipher, { documentId: id, viewer: guest, verdict: "approve", versionNumber: 1 });
    expect(v.state).toBe("approved");
    expect(v.reviewers[0]).toMatchObject({ kind: "guest", name: "Gail (guest)", ref: `guest:${guestId}`, me: true });
    await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) });
    await db.documentShareLink.update({ where: { id: link.id }, data: { revokedAt: new Date() } });
    await expect(
      reviewDocument(db, cipher, { documentId: id, viewer: guest, verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow("document_not_found");
  });

  it("a guest on a revoked or expired comment link is neither a candidate nor a reviewer", async () => {
    const id = await doc();
    const revoked = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "comment" });
    const gone = await registerGuest(db, { shareLinkId: revoked.id, name: "Gone" });
    const expired = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "comment" });
    const late = await registerGuest(db, { shareLinkId: expired.id, name: "Late" });
    await db.documentShareLink.update({ where: { id: revoked.id }, data: { revokedAt: new Date() } });
    await db.documentShareLink.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await reviewCandidates(db, id, as(owner))).guests).toEqual([]);
    for (const guestId of [gone.guestId, late.guestId]) {
      await expect(
        submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [`guest:${guestId}`] }),
      ).rejects.toThrow("document_review_state_invalid");
    }
    expect(await stateOf(id)).toBe("draft");
  });

  it("access revoked after the early check but before the transaction stops the verdict and the force", async () => {
    // A cipher that revokes a grant while the note is being redacted (between the early check and the transaction).
    const revokingCipher = (principalId: string, documentId: string) => {
      let done = false;
      return {
        ...cipher,
        decrypt: async (v: string) => {
          if (!done) {
            done = true;
            await db.resourceGrant.deleteMany({ where: { resourceId: documentId, granteePrincipalId: principalId } });
          }
          return v;
        },
      };
    };
    const id = await doc(true);
    await submitForReview(db, cipher, {
      documentId: id,
      viewer: as(owner),
      reviewers: [ann.id],
      finalApproverId: cat.id,
    });
    await expect(
      reviewDocument(db, revokingCipher(ann.id, id), {
        documentId: id,
        viewer: as(ann),
        verdict: "approve",
        versionNumber: 1,
        note: "looks fine",
      }),
    ).rejects.toThrow("document_not_found");
    // Refused, not committed: the read-back view after a commit would also fail with document_not_found.
    expect(await stateOf(id)).toBe("in_review");
    expect((await db.documentReviewer.findFirstOrThrow({ where: { documentId: id } })).verdict).toBe("none");
    await expect(
      forceApprove(db, revokingCipher(cat.id, id), { documentId: id, viewer: as(cat), note: "Deadline" }),
    ).rejects.toThrow("document_not_found");
    expect(await stateOf(id)).toBe("in_review");
    expect((await eventsOf(id)).map((e) => e.kind)).toEqual(["submitted"]);
  });

  it("force rights follow the current owner, read inside the transaction", async () => {
    // A cipher that hands the document to Ben while the note is being redacted (after the early check).
    const transferringCipher = (documentId: string) => {
      let done = false;
      return {
        ...cipher,
        decrypt: async (v: string) => {
          if (!done) {
            done = true;
            await db.document.update({ where: { id: documentId }, data: { ownerId: ben.id } });
          }
          return v;
        },
      };
    };
    const id = await doc(true);
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await expect(
      forceApprove(db, transferringCipher(id), { documentId: id, viewer: as(owner), note: "Deadline" }),
    ).rejects.toThrow("document_not_found");
    expect(await stateOf(id)).toBe("in_review");
    // The new owner can force; the old one cannot.
    const { view } = await forceApprove(db, cipher, { documentId: id, viewer: as(ben), note: "Ship it" });
    expect(view.state).toBe("approved");
    expect((await eventsOf(id)).at(-1)).toMatchObject({ kind: "force_approved", actorPrincipalId: ben.id });
    await db.document.delete({ where: { id } });
  });

  it("force approve on a document deleted after the access check says document_not_found", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    // Deletes the document just before force approve reads its final approver (after the access check).
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "document") return Reflect.get(target, prop, receiver);
        return new Proxy(target.document, {
          get(model, name, r) {
            const real = Reflect.get(model, name, r) as (...a: unknown[]) => Promise<unknown>;
            if (name !== "findUnique" && name !== "findUniqueOrThrow") return real;
            return async (args: { select?: Record<string, boolean> }) => {
              if (args?.select?.finalApproverId && args.select.agentId) await target.document.delete({ where: { id } });
              return real.call(model, args);
            };
          },
        });
      },
    });
    await expect(forceApprove(racing, cipher, { documentId: id, viewer: as(owner), note: "Go" })).rejects.toThrow(
      /^document_not_found$/,
    );
  });

  it("two concurrent approvals move the document to approved exactly once", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    await Promise.all([
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 }),
      reviewDocument(db, cipher, { documentId: id, viewer: as(ben), verdict: "approve", versionNumber: 1 }),
    ]);
    expect(await stateOf(id)).toBe("approved");
    const into = (await eventsOf(id)).filter((e) => e.toState === "approved" && e.fromState !== "approved");
    expect(into).toHaveLength(1);
  });

  it("force approves over missing and changes-requested verdicts, with a required note, and records who it overrode", async () => {
    const id = await doc();
    await submitForReview(db, cipher, {
      documentId: id,
      viewer: as(owner),
      reviewers: [ann.id, ben.id],
      finalApproverId: cat.id,
    });
    await expect(forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "  " })).rejects.toThrow(
      "document_review_state_invalid",
    );
    await expect(forceApprove(db, cipher, { documentId: id, viewer: as(ann), note: "ship" })).rejects.toThrow(
      "document_review_forbidden",
    );
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    const { view, overridden } = await forceApprove(db, cipher, { documentId: id, viewer: as(cat), note: "Deadline" });
    expect(view.state).toBe("approved");
    const rows = await db.documentReviewer.findMany({ where: { documentId: id } });
    expect(new Set(overridden)).toEqual(new Set(rows.map((r) => r.id)));
    expect(view.forced).toEqual({
      byName: "Cat Approver",
      versionNumber: 1,
      notes: expect.arrayContaining(["Ann Reviewer had requested changes on v1", "Ben Reviewer had not reviewed v1"]),
    });
    const force = (await eventsOf(id)).at(-1)!;
    expect(force).toMatchObject({ kind: "force_approved", note: "Deadline", actorPrincipalId: cat.id });
    expect(force.overridden).toEqual(overridden);
    // Force on a draft or an approved document is refused.
    await expect(forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "again" })).rejects.toThrow(
      "document_review_state_invalid",
    );
  });

  it("a removed reviewer is recomputed out: the rest decide", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    const v = await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    expect(v.state).toBe("approved");
    expect((await eventsOf(id)).at(-1)).toMatchObject({
      kind: "reviewers_changed",
      fromState: "in_review",
      toState: "approved",
    });
  });

  it("reopen (writers only, approved only) then publish and re-approve", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await expect(reopenDocument(db, cipher, { documentId: id, viewer: as(owner) })).rejects.toThrow(
      "document_review_state_invalid",
    );
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    // A reviewer without write access, and a guest, are told to ask a writer: a review refusal, not "no access".
    await expect(reopenDocument(db, cipher, { documentId: id, viewer: as(ann) })).rejects.toThrow(
      "document_review_forbidden",
    );
    const link = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "comment" });
    const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gail" });
    const guest: Viewer = { kind: "guest", guestId, shareLinkId: link.id, permission: "comment" };
    await expect(reopenDocument(db, cipher, { documentId: id, viewer: guest })).rejects.toThrow(
      "document_review_forbidden",
    );
    expect(await db.documentVersion.count({ where: { documentId: id } })).toBe(1);
    const reopened = await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) });
    expect([reopened.state, reopened.currentVersion]).toEqual(["in_review", 2]);
    // The approval of v1 is on an older version now.
    expect(reopened.reviewers[0]).toMatchObject({ verdict: "approved", versionNumber: 1, current: false });
    // A refused reopen wrote no version.
    await expect(reopenDocument(db, cipher, { documentId: id, viewer: as(owner) })).rejects.toThrow(
      "document_review_state_invalid",
    );
    expect(await db.documentVersion.count({ where: { documentId: id } })).toBe(2);
    await publishVersion(db, cipher, { documentId: id, markdown: "v3", via: "mcp" });
    const v = await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "approve",
      versionNumber: 3,
    });
    expect(v.state).toBe("approved");
  });

  it("reopen creates the next version, a copy of the approved one, and puts it in review", async () => {
    const id = await doc();
    await publishVersion(db, cipher, { documentId: id, markdown: "# Plan\n\nsecond", via: "mcp" });
    const { createThread } = await import("./comments.js");
    await createThread(db, cipher, {
      documentId: id,
      viewer: as(owner),
      anchor: { type: "text", quote: "second", prefix: "", suffix: "" },
      body: "Still open",
    });
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 2 });
    await forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "Ship" });
    const view = await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) });
    expect([view.state, view.currentVersion, view.forced]).toEqual(["in_review", 3, null]);
    expect(view.progress).toEqual({ approved: 0, total: 2 });
    expect(view.can.review).toBe(false);
    const versions = await db.documentVersion.findMany({ where: { documentId: id }, orderBy: { number: "asc" } });
    expect(versions.map((v) => v.number)).toEqual([1, 2, 3]);
    const [v2, v3] = versions.slice(1);
    expect(v3).toMatchObject({
      markdown: v2.markdown,
      contentHash: v2.contentHash,
      format: "markdown",
      via: "review",
      summary: "Reopened for review from v2",
      createdById: owner.id,
      runId: null,
    });
    const docRow = await db.document.findUniqueOrThrow({ where: { id } });
    expect([docRow.currentVersionId, docRow.reviewState]).toEqual([v3.id, "in_review"]);
    // The content is the same, so every open thread keeps its anchor.
    expect((await db.commentThread.findMany({ where: { documentId: id } })).map((t) => t.status)).toEqual(["open"]);
    // v2 stays the approved record: its verdict and force events; the reopen is on v3.
    const events = await eventsOf(id);
    expect(events.map((e) => [e.kind, e.versionNumber, e.fromState, e.toState])).toEqual([
      ["submitted", 2, "draft", "in_review"],
      ["approved", 2, "in_review", "in_review"],
      ["force_approved", 2, "in_review", "approved"],
      ["reopened", 3, "approved", "in_review"],
    ]);
    // The next review action recomputes on v3: nothing given on v2 counts, so it stays in review.
    const after = await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    expect(after.state).toBe("in_review");
  });

  it("reopening a design copies its files to the next version", async () => {
    const { readFileSync } = await import("node:fs");
    const coffee = (p: string) => readFileSync(new URL(`./boards/fixtures/coffee/${p}`, import.meta.url), "utf8");
    const files = {
      "manifest.json": coffee("manifest.json"),
      ...Object.fromEntries(
        ["home", "menu", "about", "visit"].map((b) => [`boards/${b}.html`, coffee(`boards/${b}.html`)]),
      ),
    };
    const design = await createDocument(db, cipher, { kind: "design", ownerId: owner.id, title: "Coffee", files });
    await submitForReview(db, cipher, { documentId: design.id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: design.id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    const texts = await db.documentContent.count({ where: { documentId: design.id } });
    const { getDocument } = await import("./service.js");
    const approved = (await getDocument(db, design.id)).content;
    const view = await reopenDocument(db, cipher, { documentId: design.id, viewer: as(owner) });
    expect([view.state, view.currentVersion]).toEqual(["in_review", 2]);
    const current = await getDocument(db, design.id);
    expect(current.version).toMatchObject({ number: 2, via: "review", summary: "Reopened for review from v1" });
    expect(current.content).toEqual(approved);
    expect(Object.keys(approved.format === "boards-v1" ? approved.files : {}).sort()).toEqual(
      Object.keys(files).sort(),
    );
    const [v1, v2] = await db.documentVersion.findMany({
      where: { documentId: design.id },
      orderBy: { number: "asc" },
    });
    expect(v2.contentHash).toBe(v1.contentHash);
    // The text is shared, not stored again.
    expect(await db.documentContent.count({ where: { documentId: design.id } })).toBe(texts);
  });

  it("a publish racing a reopen never lands on the approved version", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    const [reopen, publish] = await Promise.allSettled([
      reopenDocument(db, cipher, { documentId: id, viewer: as(owner) }),
      publishVersion(db, cipher, { documentId: id, markdown: "racing", via: "editor", expectedNumber: 1 }),
    ]);
    expect(reopen.status).toBe("fulfilled");
    // Refused as locked (before the reopen) or as stale (after it: v2 is the reopen's copy).
    expect(publish.status).toBe("rejected");
    expect(String((publish as PromiseRejectedResult).reason)).toMatch(/document_locked|document_version_conflict/);
    const versions = await db.documentVersion.findMany({ where: { documentId: id }, orderBy: { number: "asc" } });
    expect(versions.map((v) => [v.number, v.via])).toEqual([
      [1, "editor"],
      [2, "review"],
    ]);
  });

  it("a verdict on the approved version after a reopen is stale; one on the new version counts", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) });
    await expect(
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow(ReviewVersionConflictError);
    const v = await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "approve",
      versionNumber: 2,
    });
    expect(v.state).toBe("approved");
    expect(v.reviewers[0]).toMatchObject({ verdict: "approved", versionNumber: 2, current: true });
  });

  it("the force banner does not report changes requested before a reopen as an overridden objection", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    await forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "First" });
    await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) });
    const { view } = await forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "Second" });
    expect(view.forced?.notes).toEqual(["Ann Reviewer had not reviewed v2"]);
  });

  it("a force approval is final: a reviewer cannot request changes, and can.review is false", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    await forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "Ship" });
    await expect(
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 }),
    ).rejects.toThrow("document_review_state_invalid");
    expect(await stateOf(id)).toBe("approved");
    expect((await getReviewView(db, id, as(ann))).can.review).toBe(false);
    // A writer reopens it for review.
    expect((await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) })).state).toBe("in_review");
  });

  it("an approval by every reviewer is not final: a reviewer may still request changes, which unlocks it", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    expect(await stateOf(id)).toBe("approved");
    expect((await getReviewView(db, id, as(ann))).can.review).toBe(true);
    const view = await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "request_changes",
      versionNumber: 1,
    });
    expect(view.state).toBe("changes_requested");
  });

  it("archive and unarchive (owner only) return to the state before", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    await expect(setArchived(db, { documentId: id, viewer: as(ann), archived: true })).rejects.toThrow(
      "document_access_denied",
    );
    expect((await setArchived(db, { documentId: id, viewer: as(owner), archived: true })).state).toBe("archived");
    await expect(
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow("document_review_state_invalid");
    await expect(setArchived(db, { documentId: id, viewer: as(owner), archived: true })).rejects.toThrow(
      "document_review_state_invalid",
    );
    expect((await setArchived(db, { documentId: id, viewer: as(owner), archived: false })).state).toBe(
      "changes_requested",
    );
    expect((await eventsOf(id)).slice(-2).map((e) => e.kind)).toEqual(["archived", "unarchived"]);
    // Archive and unarchive write no version.
    expect(await db.documentVersion.count({ where: { documentId: id } })).toBe(1);
  });

  it("a started agent's task line is redacted against the router's and the agent's secret values; no cipher or a failed load shows none", async () => {
    const id = await doc();
    const routerId = `rv-rrouter-${s}`;
    const childAgent = `rv-rchild-${s}`;
    const base = { systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id };
    await db.agent.create({ data: { id: routerId, name: "Secret router", router: true, ...base } });
    await db.agent.create({ data: { id: childAgent, name: "Secret child", ...base } });
    const ROUTER_SECRET = "fake-router-secret-9911";
    await createSecret(`RV_RKEY_${s.slice(0, 8)}`, ROUTER_SECRET, owner.id, cipher, db);
    await attachSecret(routerId, `RV_RKEY_${s.slice(0, 8)}`, owner.id, db);
    await attachSecret(childAgent, `RV_KEY_${s.slice(0, 8)}`, owner.id, db);
    const event = await db.documentReviewEvent.create({
      data: { documentId: id, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
    });
    const routerRun = await db.run.create({ data: { agentId: routerId } });
    await db.run.create({
      data: {
        agentId: childAgent,
        parentRunId: routerRun.id,
        taskOverride: `Use ${ROUTER_SECRET} and ${SECRET} to deploy\nmore`,
      },
    });
    await db.reviewJob.create({
      data: {
        reviewEventId: event.id,
        documentId: id,
        routerAgentId: routerId,
        routerRunId: routerRun.id,
        outcome: "started",
      },
    });
    try {
      const view = await getReviewView(db, id, as(owner), cipher);
      expect(view.routing!.jobs[0].started).toEqual([
        { agentName: "Secret child", task: "Use [REDACTED] and [REDACTED] to deploy" },
      ]);
      // Fail closed: no cipher, or a cipher that cannot read the values, shows no task text.
      expect((await getReviewView(db, id, as(owner))).routing!.jobs[0].started).toEqual([
        { agentName: "Secret child", task: null },
      ]);
      const broken = { ...cipher, decrypt: async () => Promise.reject(new Error("no key")) };
      const failed = await getReviewView(db, id, as(owner), broken);
      expect(failed.routing!.jobs[0].started).toEqual([{ agentName: "Secret child", task: null }]);
      expect(JSON.stringify([view, failed])).not.toContain(ROUTER_SECRET);
    } finally {
      await db.reviewJob.deleteMany({ where: { documentId: id } });
      await db.run.deleteMany({ where: { agentId: childAgent } });
      await db.run.deleteMany({ where: { agentId: routerId } });
      await db.agentSecret.deleteMany({ where: { agentId: { in: [routerId, childAgent] } } });
      await db.secret.deleteMany({ where: { name: `RV_RKEY_${s.slice(0, 8)}` } });
      await db.agent.deleteMany({ where: { id: { in: [routerId, childAgent] } } });
    }
  });

  it("each job keeps its own newest started agents (a per-job cap), newest first", async () => {
    const id = await doc();
    const routerId = `rv-crouter-${s}`;
    const childAgent = `rv-cchild-${s}`;
    const base = { systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id };
    await db.agent.create({ data: { id: routerId, name: "Cap router", router: true, ...base } });
    await db.agent.create({ data: { id: childAgent, name: "Cap child", ...base } });
    try {
      const t0 = Date.now() - 3_600_000;
      // An older job whose router started 60 agents, and a newer one that started 2.
      const jobWith = async (n: number, at: number) => {
        const event = await db.documentReviewEvent.create({
          data: { documentId: id, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
        });
        const run = await db.run.create({ data: { agentId: routerId } });
        for (let i = 0; i < n; i++) {
          await db.run.create({
            data: {
              agentId: childAgent,
              parentRunId: run.id,
              taskOverride: `task ${i}`,
              startedAt: new Date(at + i * 1000),
            },
          });
        }
        await db.reviewJob.create({
          data: {
            reviewEventId: event.id,
            documentId: id,
            routerAgentId: routerId,
            routerRunId: run.id,
            outcome: "started",
            createdAt: new Date(at),
          },
        });
      };
      await jobWith(60, t0);
      await jobWith(2, t0 + 600_000);
      const jobs = (await getReviewView(db, id, as(owner), cipher)).routing!.jobs;
      expect(jobs.map((j) => j.started.length)).toEqual([2, 10]);
      expect(jobs[0].started.map((c) => c.task)).toEqual(["task 1", "task 0"]);
      expect(jobs[1].started[0].task).toBe("task 59");
    } finally {
      await db.reviewJob.deleteMany({ where: { documentId: id } });
      await db.run.deleteMany({ where: { agentId: childAgent } });
      await db.run.deleteMany({ where: { agentId: routerId } });
      await db.agent.deleteMany({ where: { id: { in: [routerId, childAgent] } } });
    }
  });

  it("each reviewer's entry counts their comments since the current version was published", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    const v1 = await db.documentVersion.findFirstOrThrow({ where: { documentId: id, number: 1 } });
    const thread = await db.commentThread.create({
      data: { documentId: id, number: 1, versionId: v1.id, anchor: { quote: "hello" } },
    });
    const comment = (authorId: string, extra: { deletedAt?: Date; createdAt?: Date } = {}) =>
      db.comment.create({ data: { threadId: thread.id, authorId, body: "x", ...extra } });
    // On v1: counted while v1 is current.
    const counted = await comment(ann.id);
    await comment(ann.id, { deletedAt: new Date() });
    const v = await getReviewView(db, id, as(owner));
    expect(v.reviewers.find((r) => r.ref === ann.id)!.commentCount).toBe(1);
    // The ids of exactly the comments counted: what the Comments panel's "Comments by" shows.
    expect(v.reviewers.find((r) => r.ref === ann.id)!.commentIds).toEqual([counted.id]);
    expect(v.reviewers.find((r) => r.ref === ben.id)!.commentIds).toEqual([]);
    expect(v.reviewers.find((r) => r.ref === ben.id)!.commentCount).toBe(0);
    // A new version: only comments made since it count.
    await publishVersion(db, cipher, { documentId: id, markdown: "v2", via: "mcp" });
    await comment(ben.id);
    const after = await getReviewView(db, id, as(owner));
    expect(after.reviewers.find((r) => r.ref === ann.id)!.commentCount).toBe(0);
    expect(after.reviewers.find((r) => r.ref === ben.id)!.commentCount).toBe(1);
    expect(after.reviewers.find((r) => r.ref === ann.id)!.commentIds).toEqual([]);
  });

  it("past the cap, the count stays exact and the ids are the newest REVIEWER_COMMENT_IDS", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    const v1 = await db.documentVersion.findFirstOrThrow({ where: { documentId: id, number: 1 } });
    const thread = await db.commentThread.create({
      data: { documentId: id, number: 1, versionId: v1.id, anchor: { quote: "hello" } },
    });
    const base = Date.now();
    const total = REVIEWER_COMMENT_IDS + 5;
    await db.comment.createMany({
      data: Array.from({ length: total }, (_, i) => ({
        threadId: thread.id,
        authorId: ann.id,
        body: "x",
        createdAt: new Date(base + i * 1000),
      })),
    });
    const ben1 = await db.comment.create({ data: { threadId: thread.id, authorId: ben.id, body: "x" } });
    const v = await getReviewView(db, id, as(owner));
    const a = v.reviewers.find((r) => r.ref === ann.id)!;
    expect(a.commentCount).toBe(total);
    expect(a.commentIds).toHaveLength(REVIEWER_COMMENT_IDS);
    const newest = await db.comment.findMany({
      where: { threadId: thread.id, authorId: ann.id },
      orderBy: { createdAt: "desc" },
      take: REVIEWER_COMMENT_IDS,
      select: { id: true },
    });
    expect(new Set(a.commentIds)).toEqual(new Set(newest.map((c) => c.id)));
    // Another reviewer's ids are their own, never crowded out.
    expect(v.reviewers.find((r) => r.ref === ben.id)).toMatchObject({ commentCount: 1, commentIds: [ben1.id] });
  });

  it("the count names the document by its stage only where its work holds an earlier stage", async () => {
    const set = (stage: string) =>
      db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `Loop ${stage}`, stage } });
    const brief = await set("Brief");
    const critique = await set("Critique");
    const a = (
      await createDocument(db, cipher, { ownerId: owner.id, title: "Brief", markdown: "# Brief\n", setId: brief.id })
    ).id;
    // The critique links to the brief: the brief's set is its Input, an earlier stage.
    const b = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Critique",
        markdown: `# Critique\n\nOf [the brief](/d/${a})\n`,
        setId: critique.id,
      })
    ).id;
    try {
      expect((await getReviewView(db, b, as(owner))).set).toMatchObject({ stage: "Critique", countStage: "Critique" });
      expect((await getReviewView(db, a, as(owner))).set).toMatchObject({ stage: "Brief", countStage: null });
    } finally {
      await db.document.deleteMany({ where: { id: { in: [a, b] } } });
      await db.documentSet.deleteMany({ where: { id: { in: [brief.id, critique.id] } } });
    }
  });

  it("a guest reviewer's comments are counted under them, keyed by guest", async () => {
    const id = await doc();
    const link = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "comment" });
    const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gail" });
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [`guest:${guestId}`, ann.id] });
    const v1 = await db.documentVersion.findFirstOrThrow({ where: { documentId: id, number: 1 } });
    const thread = await db.commentThread.create({
      data: { documentId: id, number: 1, versionId: v1.id, anchor: { quote: "hello" } },
    });
    const c = await db.comment.create({ data: { threadId: thread.id, guestId, body: "x" } });
    const v = await getReviewView(db, id, as(owner));
    expect(v.reviewers.find((r) => r.kind === "guest")).toMatchObject({ commentCount: 1, commentIds: [c.id] });
    expect(v.reviewers.find((r) => r.ref === ann.id)!.commentIds).toEqual([]);
  });

  it("a verdict's job names the reviewers who had not given theirs yet when it was made", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    const verdict = (p: Principal) =>
      reviewDocument(db, cipher, { documentId: id, viewer: as(p), verdict: "approve", versionNumber: 1 });
    await verdict(ann);
    await verdict(ben);
    const [first, second] = (await eventsOf(id)).filter((e) => e.kind === "approved");
    // A reviewer added after both verdicts was not waited for by either of them.
    await db.documentReviewer.create({
      data: { documentId: id, principalId: owner.id, createdAt: new Date(Date.now() + 1000) },
    });
    const routerId = `rv-waiting-router-${s}`;
    await db.agent.create({
      data: {
        id: routerId,
        name: "Wait router",
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: owner.id,
        router: true,
      },
    });
    try {
      for (const e of [first, second])
        await db.reviewJob.create({
          data: { reviewEventId: e.id, documentId: id, routerAgentId: routerId, outcome: "started" },
        });
      const view = await getReviewView(db, id, as(owner));
      const benName = view.reviewers.find((r) => r.ref === ben.id)!.name;
      const byEvent = new Map(view.routing!.jobs.map((j) => [j.eventId, j.waitingFor]));
      expect(byEvent.get(first.id)).toEqual([benName]);
      expect(byEvent.get(second.id)).toEqual([]);
    } finally {
      await db.reviewJob.deleteMany({ where: { routerAgentId: routerId } });
      await db.agent.deleteMany({ where: { id: routerId } });
    }
  });

  it("the view shows the routing: the router now, each job's outcome, and the agents it started with their task's first line", async () => {
    const id = await doc();
    const none = await getReviewView(db, id, as(owner));
    expect(none.routing).toMatchObject({ router: null, finishRoutes: false, finishJobEventId: null, jobs: [] });

    const routerId = `rv-router-${s}`;
    const childAgent = `rv-child-${s}`;
    await db.agent.create({
      data: {
        id: routerId,
        name: "Release router",
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId: owner.id,
        router: true,
      },
    });
    await db.agent.create({
      data: { id: childAgent, name: "Builder bee", systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
    });
    await db.document.update({ where: { id }, data: { routerAgentId: routerId } });
    const event = await db.documentReviewEvent.create({
      data: { documentId: id, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
    });
    const event2 = await db.documentReviewEvent.create({
      data: { documentId: id, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
    });
    const routerRun = await db.run.create({ data: { agentId: routerId } });
    await db.run.create({
      data: {
        agentId: childAgent,
        parentRunId: routerRun.id,
        taskOverride: `Build it now\nsecond line ${"x".repeat(300)}`,
      },
    });
    await db.reviewJob.create({
      data: {
        reviewEventId: event.id,
        documentId: id,
        routerAgentId: routerId,
        routerRunId: routerRun.id,
        outcome: "started",
      },
    });
    await db.reviewJob.create({
      data: { reviewEventId: event2.id, documentId: id, routerAgentId: routerId, outcome: "review_route_limit" },
    });
    try {
      // A viewer who only reads (no access to the router agent) sees the same names.
      await db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: id,
          granteeKind: "principal",
          granteePrincipalId: ann.id,
          granteeKey: `principal:${ann.id}`,
          level: "read",
        },
      });
      const view = await getReviewView(db, id, as(ann));
      expect(view.routing!.router).toEqual({ id: routerId, name: "Release router" });
      expect(view.routing!.jobs).toHaveLength(2);
      const started = view.routing!.jobs.find((j) => j.outcome === "started")!;
      expect(started.eventId).toBe(event.id);
      // A read-only viewer sees the names and the outcome, not the task; the owner sees the task's first line.
      expect(started.started).toEqual([{ agentName: "Builder bee", task: null }]);
      expect(started.routerName).toBe("Release router");
      const ownerJob = (await getReviewView(db, id, as(owner), cipher)).routing!.jobs.find(
        (j) => j.outcome === "started",
      )!;
      expect(ownerJob.started).toEqual([{ agentName: "Builder bee", task: "Build it now" }]);
      expect(view.routing!.jobs.find((j) => j.outcome === "review_route_limit")!.started).toEqual([]);
      // A share-link guest, named or anonymous, is outside the instance: no router or agent names at all.
      const link = await createShareLink(db, { documentId: id, viewer: as(owner), permission: "comment" });
      const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gail" });
      for (const guest of [
        { kind: "guest" as const, guestId, shareLinkId: link.id, permission: "comment" as const },
        { kind: "guest" as const, guestId: "", shareLinkId: link.id, permission: "comment" as const },
      ]) {
        expect((await getReviewView(db, id, guest, cipher)).routing).toBeNull();
      }
      // Someone who can execute the router (not the document's owner) sees the task line too.
      await db.resourceGrant.create({
        data: {
          resourceType: "agent",
          resourceId: routerId,
          granteeKind: "principal",
          granteePrincipalId: ann.id,
          granteeKey: `principal:${ann.id}`,
          level: "execute",
        },
      });
      const annJob = (await getReviewView(db, id, as(ann), cipher)).routing!.jobs.find((j) => j.outcome === "started")!;
      expect(annJob.started).toEqual([{ agentName: "Builder bee", task: "Build it now" }]);
      // A router turned off is no longer what would happen now; its jobs stay listed.
      await db.agent.update({ where: { id: routerId }, data: { router: false } });
      expect((await getReviewView(db, id, as(owner))).routing!.router).toBeNull();
      await expect(getReviewView(db, id, as(outsider))).rejects.toThrow("document_not_found");
    } finally {
      await db.reviewJob.deleteMany({ where: { documentId: id } });
      await db.run.deleteMany({ where: { agentId: childAgent } });
      await db.run.deleteMany({ where: { agentId: routerId } });
      await db.agent.deleteMany({ where: { id: { in: [routerId, childAgent] } } });
    }
  });

  it("a view's permissions follow the viewer", async () => {
    const id = await doc();
    await submitForReview(db, cipher, {
      documentId: id,
      viewer: as(owner),
      reviewers: [ann.id],
      finalApproverId: cat.id,
    });
    expect((await getReviewView(db, id, as(owner))).can).toEqual({
      submit: true,
      review: false,
      force: true,
      reopen: false,
      // Not a plan document: no Reject (reject.database.test.ts covers plan documents).
      reject: false,
      choose: false,
      archive: true,
      unarchive: false,
      // In review: only a draft is finished (finish.database.test.ts covers Finish).
      finish: false,
      handAgain: false,
      takeBack: false,
      stopHandoff: false,
      addToBrief: false,
      clearInputChange: false,
      // A person who can write it may mark it replaced, whatever its review state (replace.database.test.ts).
      replace: true,
      // No set: no gate to toggle.
      gate: false,
    });
    expect((await getReviewView(db, id, as(ann))).can).toEqual({
      submit: false,
      review: true,
      force: false,
      reopen: false,
      reject: false,
      choose: false,
      archive: false,
      unarchive: false,
      finish: false,
      handAgain: false,
      takeBack: false,
      stopHandoff: false,
      addToBrief: false,
      clearInputChange: false,
      replace: false,
      gate: false,
    });
    expect((await getReviewView(db, id, as(cat))).can.force).toBe(true);
    await expect(getReviewView(db, id, as(outsider))).rejects.toThrow("document_not_found");
  });

  it("a submit note is stored redacted on the submit event, and the action hook gets that event's id", async () => {
    const id = await doc(true);
    const seen: string[][] = [];
    setReviewActionHook(async (_db, action) => void seen.push(action.eventIds));
    try {
      await submitForReview(db, cipher, {
        documentId: id,
        viewer: as(owner),
        reviewers: [ann.id],
        note: `please look ${SECRET}`,
      });
    } finally {
      setReviewActionHook(undefined);
    }
    const [event] = await eventsOf(id);
    expect(event?.note).toBe("please look [REDACTED]");
    expect(seen).toEqual([[event?.id]]);
    await expect(
      submitForReview(db, cipher, {
        documentId: id,
        viewer: as(owner),
        reviewers: [ann.id],
        note: "x".repeat(MAX_REVIEW_NOTE_CHARS + 1),
      }),
    ).rejects.toThrow("comment_too_long");
  });

  it("a serialization retry reports only the committed attempt's event ids, once", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    // The first transaction runs its whole callback (writing its event), then aborts as a serialization conflict.
    let aborted = 0;
    const flaky = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "$transaction") return Reflect.get(target, prop, receiver);
        return (fn: (tx: unknown) => Promise<unknown>, options: unknown) =>
          (target.$transaction as (f: unknown, o: unknown) => Promise<unknown>)(async (tx: unknown) => {
            const out = await fn(tx);
            if (aborted++ === 0) throw Object.assign(new Error("conflict"), { code: "P2034" });
            return out;
          }, options);
      },
    });
    const seen: string[][] = [];
    setReviewActionHook(async (_db, action) => void seen.push(action.eventIds));
    try {
      await reviewDocument(flaky, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    } finally {
      setReviewActionHook(undefined);
    }
    expect(aborted).toBeGreaterThanOrEqual(2);
    expect(seen).toHaveLength(1);
    const ids = new Set((await eventsOf(id)).map((e) => e.id));
    expect(new Set(seen[0]).size).toBe(seen[0]?.length);
    expect(seen[0]).toHaveLength(1);
    for (const eventId of seen[0] ?? []) expect(ids.has(eventId)).toBe(true);
  });

  it("redacts the agent's secret values from notes before they are stored; events carry no content", async () => {
    const id = await doc(true);
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id, ben.id] });
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "request_changes",
      versionNumber: 1,
      note: `key ${SECRET} leaks`,
    });
    await forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: `ok ${SECRET}` });
    const rows = await db.documentReviewer.findMany({ where: { documentId: id } });
    const events = await eventsOf(id);
    const stored = JSON.stringify([rows, events]);
    expect(stored).not.toContain(SECRET);
    expect(stored).toContain("[REDACTED]");
    expect(stored).not.toContain("# Plan");
    expect(JSON.stringify(await getReviewView(db, id, as(owner)))).not.toContain(SECRET);
  });

  it("reopen redacts a value that became an agent secret after the approved version was published", async () => {
    const id = (
      await createDocument(db, cipher, { ownerId: owner.id, title: "Plan", markdown: `# Plan\n\nkey ${SECRET} end` })
    ).id;
    await db.document.update({ where: { id }, data: { agentId } });
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) });
    const versions = await db.documentVersion.findMany({ where: { documentId: id }, orderBy: { number: "asc" } });
    expect(versions.map((v) => v.number)).toEqual([1, 2]);
    expect(versions[0].markdown).toContain(SECRET);
    expect(versions[1].markdown).not.toContain(SECRET);
    expect(versions[1].markdown).toContain("[REDACTED]");
  });

  it("tells live pages about each review change (ids and kind only)", async () => {
    const id = await doc();
    const bus = createDocumentEventBus({ connectionString: process.env.DATABASE_URL! });
    const seen: DocumentEvent[] = [];
    const live = new Promise<void>((resolve) => bus.onState((up) => up && resolve()));
    const off = bus.subscribe((e) => {
      if (e.documentId === id) seen.push(e);
    });
    try {
      await live;
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
      await expect.poll(() => seen.map((e) => e.kind)).toContain("review");
      // A reopen writes a version too: open pages load it.
      await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
      seen.length = 0;
      await reopenDocument(db, cipher, { documentId: id, viewer: as(owner) });
      await expect.poll(() => [...new Set(seen.map((e) => e.kind))].sort()).toEqual(["review", "version"]);
      expect(seen.every((e) => Object.keys(e).sort().join() === "documentId,kind")).toBe(true);
    } finally {
      off();
      await bus.close();
    }
  });

  it("an approved or archived document takes no new version: publish and restore are refused", async () => {
    const id = await doc();
    await publishVersion(db, cipher, { documentId: id, markdown: "v2", via: "mcp" });
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 2 });
    for (const attempt of [
      () => publishVersion(db, cipher, { documentId: id, markdown: "v3", via: "editor", expectedNumber: 2 }),
      () => publishVersion(db, cipher, { documentId: id, markdown: "v3", via: "mcp" }),
      () => publishVersion(db, cipher, { documentId: id, markdown: "v3", via: "agent", runId: "r", expectedNumber: 2 }),
      () => restoreVersion(db, cipher, { documentId: id, viewer: as(owner), number: 1, baseNumber: 2, via: "editor" }),
    ]) {
      await expect(attempt()).rejects.toThrow("document_locked");
    }
    await setArchived(db, { documentId: id, viewer: as(owner), archived: true });
    await expect(publishVersion(db, cipher, { documentId: id, markdown: "v3", via: "mcp" })).rejects.toThrow(
      "document_locked",
    );
    expect(await db.documentVersion.count({ where: { documentId: id } })).toBe(2);
    // Comments stay open in every state.
    const { createThread } = await import("./comments.js");
    await expect(
      createThread(db, cipher, {
        documentId: id,
        viewer: as(owner),
        anchor: { type: "text", quote: "v2", prefix: "", suffix: "" },
        body: "still commentable",
      }),
    ).resolves.toBeTruthy();
  });

  it("a design's board save is refused on an approved design before any file text is stored", async () => {
    const { readFileSync } = await import("node:fs");
    const coffee = (p: string) => readFileSync(new URL(`./boards/fixtures/coffee/${p}`, import.meta.url), "utf8");
    const all = () => ({
      "manifest.json": coffee("manifest.json"),
      ...Object.fromEntries(
        ["home", "menu", "about", "visit"].map((b) => [`boards/${b}.html`, coffee(`boards/${b}.html`)]),
      ),
    });
    const design = await createDocument(db, cipher, {
      kind: "design",
      ownerId: owner.id,
      title: "Coffee",
      files: all(),
    });
    await submitForReview(db, cipher, { documentId: design.id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: design.id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
    const before = await db.documentContent.count({ where: { documentId: design.id } });
    await expect(
      publishVersion(db, cipher, {
        documentId: design.id,
        files: { ...all(), "boards/home.html": coffee("boards/home.html").replace("</body>", "<p>new</p></body>") },
        via: "editor",
        expectedNumber: 1,
      }),
    ).rejects.toThrow("document_locked");
    expect(await db.documentContent.count({ where: { documentId: design.id } })).toBe(before);
  });

  it("a publish while in review recomputes: changes requested on v1 becomes in_review on v2", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "request_changes", versionNumber: 1 });
    expect(await stateOf(id)).toBe("changes_requested");
    await publishVersion(db, cipher, { documentId: id, markdown: "fixed", via: "mcp" });
    expect(await stateOf(id)).toBe("in_review");
    const v = await getReviewView(db, id, as(owner));
    expect(v.reviewers[0]).toMatchObject({ verdict: "changes_requested", versionNumber: 1, current: false });
  });

  it("a document approved after publish's early check is refused inside the transaction", async () => {
    // A cipher that approves while the agent's secret values are read (after the early check, before
    // the transaction), so only the check inside the transaction can refuse the publish.
    const id = await doc(true);
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    let approved = false;
    const approvingCipher = {
      ...cipher,
      decrypt: async (v: string) => {
        if (!approved) {
          approved = true;
          await reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 });
        }
        return v;
      },
    };
    await expect(
      publishVersion(db, approvingCipher, { documentId: id, markdown: "late", via: "mcp", expectedNumber: 1 }),
    ).rejects.toThrow("document_locked");
    expect(approved).toBe(true);
    expect(await stateOf(id)).toBe("approved");
    expect(await db.documentVersion.count({ where: { documentId: id } })).toBe(1);
  });

  it("an approval racing a publish: exactly one wins", async () => {
    const id = await doc();
    await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id] });
    const results = await Promise.allSettled([
      reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber: 1 }),
      publishVersion(db, cipher, { documentId: id, markdown: "racing", via: "mcp", expectedNumber: 1 }),
    ]);
    const versions = await db.documentVersion.count({ where: { documentId: id } });
    const state = await stateOf(id);
    // Either the approval landed first (approved, publish refused) or the publish did (v2, approval stale).
    expect([state, versions]).toEqual(results[0].status === "fulfilled" ? ["approved", 1] : ["in_review", 2]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});
