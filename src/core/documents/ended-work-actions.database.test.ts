/**
 * Ended work offers no meaningless actions (#721 R8-3) against real PostgreSQL: on stopped work the review view
 * offers no Force approve, no Submit or reviewer edit and no Reject, and the server refuses them with work_parked; a
 * stopped document says how to resume. Reject on an approved document is offered, with its window said, until the
 * stage after it starts. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import {
  chooseOption,
  forceApprove,
  getReviewView,
  rejectDocument,
  reviewDocument,
  submitForReview,
} from "./review.js";
import { createDocument } from "./service.js";
import { listedStateFacts } from "./state-facts.js";
import { rejectWindowText, stoppedByText } from "../work/state.js";
import { reviewJson } from "../../web/api.js";
import { reviewPayload } from "../../mcp/tools/documents.js";

describe.skipIf(!process.env.DATABASE_URL)(
  "ended work offers no meaningless actions (database)",
  { timeout: 30_000 },
  () => {
    const db = createPrismaClient();
    const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
    const s = randomUUID().slice(0, 8);
    const owner = `ew-owner-${s}`;
    const reviewer = `ew-reviewer-${s}`;
    const writer = `ew-writer-${s}`;
    const router = `ew-router-${s}`;
    const asOwner: Viewer = { kind: "principal", principalId: owner };

    beforeAll(async () => {
      for (const id of [owner, reviewer]) await db.principal.create({ data: { id, subject: id } });
      const setting = { access: "write", reviewers: [], finalApproverId: null, maxNewPerRun: 20, plans: [] };
      await db.agent.create({
        data: {
          id: writer,
          name: writer,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: owner,
          documentTools: setting,
        },
      });
      await db.agent.create({
        data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner, router: true },
      });
    });
    afterAll(async () => {
      await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
      await db.document.deleteMany({ where: { ownerId: owner } });
      await db.documentSet.deleteMany({ where: { agentId: writer } });
      await db.run.deleteMany({ where: { agentId: { in: [writer, router] }, parentRunId: { not: null } } });
      await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
      await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
      await db.principal.deleteMany({ where: { id: { in: [owner, reviewer] } } });
      await db.$disconnect();
    });

    /** A loop's document in review, in its own set. */
    const inReview = async () => {
      const setId = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId: owner, name: `ew-${randomUUID().slice(0, 6)}`, routerAgentId: router },
        })
      ).id;
      const id = (
        await createDocument(db, cipher, { ownerId: owner, title: "Overview", markdown: "# O", agentId: writer, setId })
      ).id;
      await submitForReview(db, cipher, { documentId: id, viewer: asOwner, reviewers: [reviewer] });
      return { id, setId };
    };
    const stop = (setId: string) =>
      db.documentSet.update({
        where: { id: setId },
        data: { workState: "stopped", workStateById: owner, workStateReason: "not needed now" },
      });

    it("stopped work: the view has no force, no submit (Edit reviewers), no reject, and says who stopped it and why", async () => {
      const d = await inReview();
      await stop(d.setId);
      const view = await getReviewView(db, d.id, asOwner, cipher);
      expect([view.can.force, view.can.submit, view.can.reject]).toEqual([false, false, false]);
      // Who stopped it and why, on every page of the project (#721 R15 1.8, D7).
      const by = /^Stopped by \S+: not needed now\. No one is asked any more/u;
      expect(view.stateLine.sentence).toMatch(by);
      expect(stoppedByText("Frank Owner", "not needed now")).toBe("Stopped by Frank Owner: not needed now.");
      // The page and MCP get_document say the same: no promise of a verdict to come.
      const page = reviewJson(view);
      expect(page.reviewers.every((r) => "ended" in r && r.ended === true)).toBe(true);
      const text = String(reviewPayload(view).reviewText);
      expect(text).toContain(": no verdict");
      expect(text).not.toContain("no verdict yet");
      expect(text).toContain(view.stateLine.sentence!);
      // Without a cipher no reason is shown: a reason is never read unredacted.
      expect((await getReviewView(db, d.id, asOwner)).stateLine.sentence).toMatch(/^Stopped by \S+\. No one/u);
    });

    // Critic check G5: done or stopped work offers only what works there: no gate, no Mark replaced, no editing.
    it("done or stopped work offers no gate toggle and no Mark replaced, says no one is asked, and the page locks", async () => {
      for (const state of ["stopped", "completed"] as const) {
        const d = await inReview();
        await db.documentSet.update({ where: { id: d.setId }, data: { workState: state } });
        const view = await getReviewView(db, d.id, asOwner, cipher);
        expect([view.can.gate, view.can.replace]).toEqual([false, false]);
        expect(view.stateLine.sentence).toContain("No one is asked any more");
        expect(reviewJson(view).workEnded).toBe(state);
      }
      const open = await inReview();
      const view = await getReviewView(db, open.id, asOwner, cipher);
      expect(view.can.gate).toBe(true);
      expect(reviewJson(view).workEnded).toBeUndefined();
    });

    it("force_approve, reject and submit on stopped work are refused with work_parked", async () => {
      const d = await inReview();
      await stop(d.setId);
      await expect(forceApprove(db, cipher, { documentId: d.id, viewer: asOwner, note: "go" })).rejects.toThrow(
        "work_parked",
      );
      await expect(rejectDocument(db, cipher, { documentId: d.id, viewer: asOwner, note: "no" })).rejects.toThrow(
        "work_parked",
      );
      await expect(
        submitForReview(db, cipher, { documentId: d.id, viewer: asOwner, reviewers: [reviewer, owner] }),
      ).rejects.toThrow("work_parked");
    });

    it("the loop's last stage names no next stage: no 'until the next stage starts' (#721 R15 1.2)", async () => {
      await db.agent.update({ where: { id: router }, data: { loopStages: ["Directions", "Critique"] } });
      try {
        const d = await inReview();
        await db.documentSet.update({ where: { id: d.setId }, data: { stage: "Critique" } });
        await reviewDocument(db, cipher, {
          documentId: d.id,
          viewer: { kind: "principal", principalId: reviewer },
          verdict: "approve",
          versionNumber: 1,
        });
        const view = await getReviewView(db, d.id, asOwner, cipher);
        expect(view.state).toBe("approved");
        expect(view.routing?.lastStage).toBe(true);
        expect(view.rejectWindow ?? null).toBeNull();
        expect(String(reviewPayload(view).reviewText)).not.toContain("until the next stage starts");
      } finally {
        await db.agent.update({ where: { id: router }, data: { loopStages: [] } });
      }
    });

    it("a sibling's settle minute never shows the change window on another approved document of the set (#721 R16 review-2 I3')", async () => {
      const a = await inReview();
      const b = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Direction B",
          markdown: "# B",
          agentId: writer,
          setId: a.setId,
        })
      ).id;
      // Both approved by a reviewer; direction-a long ago, direction-b just now, with the set's job settling.
      const approve = (documentId: string, createdAt: Date) =>
        db.documentReviewEvent.create({
          data: {
            documentId,
            kind: "approved",
            fromState: "in_review",
            toState: "approved",
            versionNumber: 1,
            createdAt,
          },
        });
      await approve(a.id, new Date(Date.now() - 86_400_000));
      const onB = await approve(b, new Date());
      await db.document.updateMany({ where: { id: { in: [a.id, b] } }, data: { reviewState: "approved" } });
      await db.reviewJob.create({
        data: {
          reviewEventId: onB.id,
          documentId: null,
          setId: a.setId,
          routerAgentId: router,
          outcome: "settling",
          settleUntil: new Date(Date.now() + 60_000),
        },
      });
      const facts = await listedStateFacts(db, [
        { id: a.id, setId: a.setId, state: "approved" },
        { id: b, setId: a.setId, state: "approved" },
      ]);
      expect(facts.get(b)?.changeWindow).toBe("next_stage");
      expect(facts.get(a.id)?.changeWindow ?? null).toBeNull();
    });

    it("reject on an approved document is offered until the next stage starts, then not", async () => {
      const d = await inReview();
      await reviewDocument(db, cipher, {
        documentId: d.id,
        viewer: { kind: "principal", principalId: reviewer },
        verdict: "approve",
        versionNumber: 1,
      });
      let view = await getReviewView(db, d.id, asOwner, cipher);
      expect(view.state).toBe("approved");
      expect(view.can.reject).toBe(true);
      expect(view.rejectWindow).toBe(rejectWindowText("the next stage"));
      expect(reviewJson(view).rejectWindow).toBe(view.rejectWindow);
      expect(String(reviewPayload(view).reviewText)).toContain(view.rejectWindow!);
      // The router's run on its set started the next stage, which wrote its document.
      const routerRun = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
      await db.reviewJob.create({
        data: {
          reviewEventId: `ew-${randomUUID()}`,
          routerAgentId: router,
          routerRunId: routerRun,
          outcome: "started",
          setId: d.setId,
        },
      });
      const child = (await db.run.create({ data: { agentId: writer, status: "running", parentRunId: routerRun } })).id;
      const next = (
        await db.documentSet.create({
          data: {
            agentId: writer,
            ownerId: owner,
            name: `ew-next-${s}-${randomUUID().slice(0, 4)}`,
            routerAgentId: router,
            createdByRunId: child,
          },
        })
      ).id;
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Critique",
        markdown: "# C",
        agentId: writer,
        setId: next,
      });
      view = await getReviewView(db, d.id, asOwner, cipher);
      expect(view.can.reject).toBe(false);
      expect(view.rejectWindow ?? null).toBeNull();
      // The server agrees (final review I4): an MCP client or a stale page cannot reject it either.
      await expect(rejectDocument(db, cipher, { documentId: d.id, viewer: asOwner, note: "late" })).rejects.toThrow(
        "document_review_state_invalid",
      );
      expect((await db.document.findUnique({ where: { id: d.id }, select: { reviewState: true } }))?.reviewState).toBe(
        "approved",
      );
    });

    it("choose_plan_option on stopped work is refused with work_parked (final review I4)", async () => {
      const d = await inReview();
      const other = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Other",
          markdown: "# X",
          agentId: writer,
          setId: d.setId,
        })
      ).id;
      await stop(d.setId);
      await expect(
        chooseOption(db, cipher, { documentId: d.id, viewer: asOwner, versionNumber: 1, reject: [other] }),
      ).rejects.toThrow("work_parked");
    });
  },
);
