/**
 * The lifecycle matrix (#721 R15 1.7): one loop project walked through its life — verdicts owed, the last verdict in
 * with the router deciding, the next stage being written, the next stage written, then ended by a person's Stop,
 * reopened, and ended by Mark project done. At every row the surfaces that show it agree, read fresh each time (as a
 * page does without a reload): the document page (review view and its web JSON), MCP get_document's reviewText, the
 * Work row (list_work), the project page's row, the Routing decision on the page and the row, and the project's end on
 * its page and its Projects row. Browser rows of the same matrix are left to the browser suite. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import { closeStage } from "../documents/close-stage.js";
import { getReviewView, reviewDocument, submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { reviewJson } from "../../web/api.js";
import { loadWork } from "./loader.js";
import { listWork, type WorkList } from "./rows.js";
import { getProject, listProjects } from "./projects.js";
import { stripEndText } from "./strip.js";
import { setWorkState } from "./work-state.js";

describe.skipIf(!process.env.DATABASE_URL)(
  "lifecycle matrix: every surface agrees (database)",
  { timeout: 120_000 },
  () => {
    const db = createPrismaClient();
    const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
    const s = randomUUID().slice(0, 8);
    const owner = `lm-owner-${s}`;
    const reviewer = `lm-reviewer-${s}`;
    const router = `lm-router-${s}`;
    const writer = `lm-writer-${s}`;
    const asOwner: Viewer = { kind: "principal", principalId: owner };
    const runStopper = { stop: async () => undefined, removeRetainedRounds: async () => 0 };

    beforeAll(async () => {
      for (const id of [owner, reviewer]) await db.principal.create({ data: { id, subject: id } });
      const setting = { access: "write", reviewers: [], finalApproverId: null, maxNewPerRun: 20, plans: [] };
      for (const id of [router, writer])
        await db.agent.create({
          data: {
            id,
            name: id,
            systemPrompt: "p",
            model: "m",
            budgetUsd: 1,
            ownerId: owner,
            router: id === router,
            documentTools: setting,
            ...(id === router ? { loopStages: ["Directions", "Critique"] } : {}),
          },
        });
    });
    afterAll(async () => {
      await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
      await db.document.deleteMany({ where: { ownerId: owner } });
      await db.documentSet.deleteMany({ where: { agentId: writer } });
      await db.run.deleteMany({ where: { agentId: { in: [writer, router] }, parentRunId: { not: null } } });
      await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
      await db.agent.deleteMany({ where: { id: { in: [router, writer] } } });
      await db.principal.deleteMany({ where: { id: { in: [owner, reviewer] } } });
      await db.$disconnect();
    });

    /** What each surface shows for one document, read fresh. */
    const surfaces = async (id: string, setId: string, projectId: string) => {
      const view = await getReviewView(db, id, asOwner, cipher);
      const text = String(reviewPayload(view).reviewText);
      const row = (await loadWork(db, owner, cipher)).rows.find((r) => r.row.id === setId)?.row;
      const project = await getProject(db, owner, { work: projectId }, cipher, asOwner);
      const projectRow = project?.sets.find((r) => r.id === setId);
      return {
        label: {
          page: view.stateLine.label,
          web: reviewJson(view).stateLine.label,
          mcp: /State: (.*?)\.(?: |$)/m.exec(text)?.[1] ?? null,
          workRow: row?.documents.find((d) => d.id === id)?.stateLabel ?? null,
          projectRow: projectRow?.documents.find((d) => d.id === id)?.stateLabel ?? null,
        },
        sentence: view.stateLine.sentence,
        decision: {
          page: view.routing?.jobs.find((j) => j.decision)?.decision ?? null,
          workRow: row?.decision ?? null,
        },
        project,
      };
    };
    const agree = (got: Record<string, string | null>, label?: string) => {
      const values = new Set(Object.values(got));
      expect(values.size, JSON.stringify(got)).toBe(1);
      if (label) expect([...values][0]).toBe(label);
    };
    const projectEnd = async (projectId: string) => {
      const page = await getProject(db, owner, { work: projectId }, cipher, asOwner);
      const viewer = { principalId: owner, actsFor: [owner] };
      const listed = (await listProjects(db, viewer, { done: true })).rows.find((p) => p.id === projectId);
      return {
        page: page ? stripEndText(page.strip.stages).text : null,
        done: listed ? stripEndText(listed.strip.stages).text : null,
      };
    };

    it("walks one project from review to its end; each row reads the same on every surface", async () => {
      const directions = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId: owner, name: `lm-dirs-${s}`, routerAgentId: router, stage: "Directions" },
        })
      ).id;
      const overview = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Overview",
          markdown: "# O",
          agentId: writer,
          setId: directions,
        })
      ).id;
      const draft = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Direction A",
          markdown: "# A",
          agentId: writer,
          setId: directions,
        })
      ).id;
      await submitForReview(db, cipher, { documentId: overview, viewer: asOwner, reviewers: [reviewer] });

      // Row 1: a verdict owed.
      let at = await surfaces(overview, directions, directions);
      agree(at.label, "In review · 0 of 1 verdicts in");
      agree((await surfaces(draft, directions, directions)).label, "Part of Overview");

      // Row 2: the last verdict in; the router's run is deciding what starts next.
      await reviewDocument(db, cipher, {
        documentId: overview,
        viewer: { kind: "principal", principalId: reviewer },
        verdict: "approve",
        versionNumber: 1,
      });
      const event = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: overview, kind: "approved" },
        orderBy: { createdAt: "desc" },
      });
      const routerRun = (await db.run.create({ data: { agentId: router, status: "running" } })).id;
      await db.reviewJob.create({
        data: {
          reviewEventId: event.id,
          setId: directions,
          routerAgentId: router,
          routerRunId: routerRun,
          outcome: "started",
        },
      });
      at = await surfaces(overview, directions, directions);
      agree(at.label);
      agree(at.decision, "Choosing what starts next…");
      // A draft never reads Working while the router decides (1.6).
      const deciding = await surfaces(draft, directions, directions);
      agree(deciding.label, "Part of Overview");

      // Row 3: the router started the Critique's agent, which is writing it.
      const child = (await db.run.create({ data: { agentId: writer, status: "running", parentRunId: routerRun } })).id;
      const critiqueSet = (
        await db.documentSet.create({
          data: {
            agentId: writer,
            ownerId: owner,
            name: `lm-crit-${s}`,
            routerAgentId: router,
            stage: "Critique",
            createdByRunId: child,
          },
        })
      ).id;
      const critique = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Critique",
          markdown: "# C",
          agentId: writer,
          setId: critiqueSet,
        })
      ).id;
      await db.documentVersion.updateMany({ where: { documentId: critique }, data: { runId: child } });
      // The router closes the Directions stage into the Critique, as a loop does: its drafts are carried on.
      await closeStage(db, cipher, {
        setId: directions,
        outcome: "replaced",
        byDocumentId: critique,
        viewer: { kind: "agent", agentId: router, runId: routerRun },
      });
      agree((await surfaces(draft, directions, directions)).label, "Carried into Critique");
      await db.run.update({ where: { id: routerRun }, data: { status: "succeeded" } });
      at = await surfaces(overview, directions, directions);
      agree(at.label);
      agree(at.decision, "Moved on: the Critique is being written.");

      // Row 4: the Critique is written (its agent finished) and sent for review.
      await db.run.update({ where: { id: child }, data: { status: "succeeded" } });
      await submitForReview(db, cipher, { documentId: critique, viewer: asOwner, reviewers: [reviewer] });
      at = await surfaces(overview, directions, directions);
      agree(at.label);
      agree(at.decision, "Moved on: the Critique is written.");
      agree((await surfaces(critique, critiqueSet, directions)).label, "In review · 0 of 1 verdicts in");
      // The Critique is the last stage still open: its Stop ends the project, on both surfaces that offer Stop (1.4).
      expect(at.project?.sets.find((r) => r.id === critiqueSet)?.stopEndsProject).toBe(true);
      const active = (await listWork(db, owner, { tab: "active", cipher })) as WorkList;
      expect([...active.rows, ...(active.quiet ?? [])].find((r) => r.id === critiqueSet)?.stopEndsProject).toBe(true);

      // Row 5: a person stops the last open stage: the project ends, and every page says who and why (1.4, 1.8).
      await setWorkState(
        db,
        cipher,
        { target: { setId: critiqueSet }, state: "stopped", reason: "not needed now", viewer: asOwner },
        { runStopper },
      );
      const stopped = await surfaces(critique, critiqueSet, directions);
      agree(stopped.label, "Stopped");
      expect(stopped.sentence).toMatch(/^Stopped by .+: not needed now\. No one is asked any more: open reviews/u);
      expect(await projectEnd(directions)).toEqual({
        page: "Ended · 1 done, 1 stopped",
        done: "Ended · 1 done, 1 stopped",
      });
      expect(stopped.project?.canReopen).toBe(true);

      // Row 6: Reopen project, then Mark project done: the open Critique reads Stopped (the wrap-up), the project ends.
      await setWorkState(db, cipher, { target: { work: directions }, state: null, viewer: asOwner });
      agree((await surfaces(critique, critiqueSet, directions)).label, "In review · 0 of 1 verdicts in");
      await setWorkState(
        db,
        cipher,
        { target: { work: directions }, state: "completed", viewer: asOwner },
        { runStopper },
      );
      const wrapped = await surfaces(critique, critiqueSet, directions);
      agree(wrapped.label, "Stopped");
      expect(wrapped.sentence).toMatch(/^Stopped when the project was marked done by .+\. No one is asked any more/u);
      const end = await projectEnd(directions);
      expect(end.page).toBe(end.done);
    });
  },
);
