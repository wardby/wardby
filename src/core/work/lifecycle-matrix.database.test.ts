/**
 * The lifecycle matrix (#721 R15 1.7), written from the spec row, not from the code's output. Rows: a verdict owed,
 * the last verdict in (the settle minute), the router deciding, the next stage being written, the next stage written
 * (its agent finished), ended by Stop, ended on its own (every stage done), ended by Mark project done, and a stage on
 * hold. Surfaces at every row, read fresh as an open page re-reads them (no reload): the header pill (the review
 * view's label and its web JSON), the strip (the document page's working bar, crumbs.ts workingBarText), the panel and
 * Routing log (the view's routing decision and settle line), the Inputs chip (the next stage's rail), the Work row
 * (web loadWork) and MCP list_work (listWork), the project page's row and its chip (the strip's end on the project
 * page and its Projects row), and MCP get_document (reviewText's State line). "One step later": every row reads both
 * documents of the walk, so a page opened at an earlier row is checked after the step that changed it.
 *
 * Browser rows of the same matrix are left to the browser suite. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import { closeStage } from "../documents/close-stage.js";
import { getReviewView, reviewDocument, submitForReview } from "../documents/review.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { SETTLING } from "../review-routing/settle.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { documentPayload, reviewJson } from "../../web/api.js";
import type { WebDeps } from "../../web/context.js";
import { loadWork } from "./loader.js";
import { listWork, type WorkList } from "./rows.js";
import { getProject, listProjects } from "./projects.js";
import { stripEndText } from "./strip.js";
import { allVerdictsInText, ON_HOLD_LABEL, workingStripText } from "./state.js";
import { setWorkState } from "./work-state.js";

/** What a routing phrase says happens now, whatever its words: the fact two surfaces must agree on. */
const phase = (text: string | null | undefined): string | null => {
  if (!text) return null;
  if (/starts in about a minute/u.test(text)) return "soon";
  if (/Choosing what starts next/u.test(text)) return "deciding";
  if (/being written|is writing|writing the/u.test(text)) return "writing";
  if (/is written|was written|wrote/u.test(text)) return "written";
  if (/started no agent|nothing (more )?starts|started nothing|Nothing started|project is done/u.test(text))
    return "nothing";
  return `other: ${text}`;
};

describe.skipIf(!process.env.DATABASE_URL)(
  "lifecycle matrix: every surface agrees (database)",
  { timeout: 180_000 },
  () => {
    const db = createPrismaClient();
    const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
    const web = { db, cipher } as unknown as WebDeps;
    const s = randomUUID().slice(0, 8);
    const owner = `lm-owner-${s}`;
    const reviewer = `lm-reviewer-${s}`;
    const router = `lm-router-${s}`;
    const writer = `lm-writer-${s}`;
    const asOwner: Viewer = { kind: "principal", principalId: owner };
    const asReviewer: Viewer = { kind: "principal", principalId: reviewer };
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

    /** Every list_work tab's rows (MCP list_work reads the same lists). */
    const listed = async () => {
      const out = [];
      for (const tab of ["waiting", "active", "approved"] as const) {
        const l = (await listWork(db, owner, { tab, cipher })) as WorkList;
        out.push(...l.rows, ...(l.quiet ?? []), ...(l.stopped ?? []));
      }
      return out;
    };

    /** What each surface shows for one document, read fresh. `next`: the stage whose Inputs rail lists it. */
    const surfaces = async (id: string, setId: string, projectId: string, next?: string) => {
      const view = await getReviewView(db, id, asOwner, cipher);
      const text = String(reviewPayload(view).reviewText);
      const page = await documentPayload(web, id, asOwner, false);
      const row = (await loadWork(db, owner, cipher)).rows.find((r) => r.row.id === setId)?.row;
      const mcpRow = (await listed()).find((r) => r.id === setId);
      const project = await getProject(db, owner, { work: projectId }, cipher, asOwner);
      const projectRow = project?.sets.find((r) => r.id === setId);
      const rail = next
        ? (
            (await documentPayload(web, next, asOwner, false)) as {
              planSet?: { inputs?: { id: string; stateLabel?: string }[] };
            }
          ).planSet?.inputs?.find((d) => d.id === id)
        : undefined;
      // The Review panel's settle line (review-ui.ts settleLine), else the Routing log's newest decision.
      const panel =
        view.routing?.lastVerdict?.settling && view.routing.router
          ? allVerdictsInText([], view.routing.router.name, true)
          : (view.routing?.jobs.find((j) => j.decision)?.decision ?? null);
      return {
        label: {
          pill: view.stateLine.label,
          web: reviewJson(view).stateLine.label,
          getDocument: /State: (.*?)\.(?: |$)/m.exec(text)?.[1] ?? null,
          workRow: row?.documents.find((d) => d.id === id)?.stateLabel ?? null,
          listWork: mcpRow?.documents.find((d) => d.id === id)?.stateLabel ?? null,
          projectRow: projectRow?.documents.find((d) => d.id === id)?.stateLabel ?? null,
          ...(next ? { inputsChip: rail?.stateLabel ?? null } : {}),
        },
        sentence: view.stateLine.sentence,
        routing: {
          panel,
          strip: page.working ? workingStripText(page.working) : null,
          workRow: row?.decision ?? null,
          listWork: mcpRow?.decision ?? null,
        },
        project,
      };
    };
    const agree = (got: Record<string, string | null>, label?: string) => {
      const values = new Set(Object.values(got));
      expect(values.size, JSON.stringify(got)).toBe(1);
      if (label) expect([...values][0]).toBe(label);
    };
    /**
     * The routing surfaces say the same thing happens now: one phase among those that speak, and `expected` when given.
     * The strip may be silent once the next stage is written (nobody works on this set); while the router is about to
     * start or deciding it must speak.
     */
    const sameRouting = (got: Record<string, string | null>, expected: string | null) => {
      const phases = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, phase(v)]));
      const spoken = new Set(Object.values(phases).filter((p) => p !== null));
      expect(spoken.size <= 1, JSON.stringify(got)).toBe(true);
      expect([...spoken][0] ?? null, JSON.stringify(got)).toBe(expected);
      if (expected === "soon" || expected === "deciding") expect(phases.strip, JSON.stringify(got)).toBe(expected);
    };
    const projectEnd = async (projectId: string) => {
      const page = await getProject(db, owner, { work: projectId }, cipher, asOwner);
      const viewer = { principalId: owner, actsFor: [owner] };
      const done = (await listProjects(db, viewer, { done: true })).rows.find((p) => p.id === projectId);
      const open = (await listProjects(db, viewer, { done: false })).rows.find((p) => p.id === projectId);
      return {
        page: page ? stripEndText(page.strip.stages).text : null,
        chip: done ? stripEndText(done.strip.stages).text : open ? stripEndText(open.strip.stages).text : null,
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
      sameRouting(at.routing, null);
      agree((await surfaces(draft, directions, directions)).label, "Part of Overview");

      // Row 2: the last verdict in; the settle minute before its router starts.
      await reviewDocument(db, cipher, {
        documentId: overview,
        viewer: asReviewer,
        verdict: "approve",
        versionNumber: 1,
      });
      const event = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: overview, kind: "approved" },
        orderBy: { createdAt: "desc" },
      });
      const job = await db.reviewJob.create({
        data: {
          reviewEventId: event.id,
          setId: directions,
          routerAgentId: router,
          outcome: SETTLING,
          settleUntil: new Date(Date.now() + 60_000),
        },
      });
      at = await surfaces(overview, directions, directions);
      agree(at.label);
      sameRouting(at.routing, "soon");

      // Row 3: the router's run is deciding what starts next.
      const routerRun = (await db.run.create({ data: { agentId: router, status: "running" } })).id;
      await db.reviewJob.update({
        where: { id: job.id },
        data: { outcome: "started", routerRunId: routerRun, settleUntil: null },
      });
      at = await surfaces(overview, directions, directions);
      agree(at.label);
      sameRouting(at.routing, "deciding");
      // A draft never reads Working while the router decides (1.6).
      agree((await surfaces(draft, directions, directions)).label, "Part of Overview");

      // Row 4: the router started the Critique's agent, which is writing it; the router closes Directions into it.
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
          markdown: `# C\n\nFrom [the overview](/d/${overview}).`,
          agentId: writer,
          setId: critiqueSet,
        })
      ).id;
      await db.documentVersion.updateMany({ where: { documentId: critique }, data: { runId: child } });
      await closeStage(db, cipher, {
        setId: directions,
        outcome: "replaced",
        byDocumentId: critique,
        viewer: { kind: "agent", agentId: router, runId: routerRun },
      });
      agree((await surfaces(draft, directions, directions)).label, "Carried into Critique");
      at = await surfaces(overview, directions, directions, critique);
      agree(at.label);
      sameRouting(at.routing, "writing");
      // The router's own run is still ending after it started the agent: still not deciding (2.1).
      await db.run.update({ where: { id: routerRun }, data: { status: "succeeded" } });
      at = await surfaces(overview, directions, directions, critique);
      agree(at.label);
      sameRouting(at.routing, "writing");

      // Row 5: the Critique is written (its agent finished) and sent for review.
      await db.run.update({ where: { id: child }, data: { status: "succeeded" } });
      await submitForReview(db, cipher, { documentId: critique, viewer: asOwner, reviewers: [reviewer] });
      at = await surfaces(overview, directions, directions, critique);
      agree(at.label);
      sameRouting(at.routing, "written");
      agree((await surfaces(critique, critiqueSet, directions)).label, "In review · 0 of 1 verdicts in");
      expect(at.project?.sets.find((r) => r.id === critiqueSet)?.stopEndsProject).toBe(true);

      // Row 6: a person stops the last open stage: the project ends, every surface says so, with who and why.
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
        chip: "Ended · 1 done, 1 stopped",
      });
      expect(stopped.project?.canReopen).toBe(true);
      // One step later, the Overview's page (open since row 5) reads the same on every surface.
      agree((await surfaces(overview, directions, directions, critique)).label);

      // Row 7: Reopen project, then the Critique (the loop's last stage) is approved and its router starts nothing:
      // the project ends on its own.
      await setWorkState(db, cipher, { target: { work: directions }, state: null, viewer: asOwner });
      agree((await surfaces(critique, critiqueSet, directions)).label, "In review · 0 of 1 verdicts in");
      await reviewDocument(db, cipher, {
        documentId: critique,
        viewer: asReviewer,
        verdict: "approve",
        versionNumber: 1,
      });
      const last = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: critique, kind: "approved" },
        orderBy: { createdAt: "desc" },
      });
      const lastRun = (await db.run.create({ data: { agentId: router, status: "succeeded", finishedAt: new Date() } }))
        .id;
      await db.reviewJob.create({
        data: {
          reviewEventId: last.id,
          setId: critiqueSet,
          routerAgentId: router,
          routerRunId: lastRun,
          outcome: "started",
        },
      });
      const auto = await surfaces(critique, critiqueSet, directions);
      agree(auto.label);
      sameRouting(auto.routing, "nothing");
      const autoEnd = await projectEnd(directions);
      expect(autoEnd.page).toBe("Done");
      expect(autoEnd.chip).toBe(autoEnd.page);

      // Row 8: Reopen project, then Mark project done: the project ends, worded the same on its page and chip.
      await setWorkState(db, cipher, { target: { work: directions }, state: null, viewer: asOwner });
      await setWorkState(
        db,
        cipher,
        { target: { work: directions }, state: "completed", viewer: asOwner },
        { runStopper },
      );
      agree((await surfaces(critique, critiqueSet, directions)).label);
      const end = await projectEnd(directions);
      expect(end.page).toBe(end.chip);
      expect(end.page).toMatch(/^(Done|Ended)/u);
    });

    it("a stage on hold reads On hold on every surface, and the change that held it reads the same", async () => {
      const dirs = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId: owner, name: `lm-hd-${s}`, routerAgentId: router, stage: "Directions" },
        })
      ).id;
      const input = (
        await createDocument(db, cipher, { ownerId: owner, title: "Hold overview", markdown: "Go north.", setId: dirs })
      ).id;
      await submitForReview(db, cipher, { documentId: input, viewer: asOwner, reviewers: [reviewer, owner] });
      const crit = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId: owner, name: `lm-hc-${s}`, routerAgentId: router, stage: "Critique" },
        })
      ).id;
      const held = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Hold critique",
          markdown: `See [the overview](/d/${input}).`,
          agentId: writer,
          setId: crit,
        })
      ).id;
      await submitForReview(db, cipher, { documentId: held, viewer: asOwner, reviewers: [reviewer] });
      agree((await surfaces(held, crit, crit)).label, "In review · 0 of 1 verdicts in");
      await publishVersion(db, cipher, { documentId: input, markdown: "Go south.", via: "editor", createdById: owner });
      const at = await surfaces(held, crit, crit);
      agree(at.label, ON_HOLD_LABEL);
      // Its input's page, one step later, still reads the same everywhere.
      agree((await surfaces(input, dirs, dirs)).label);
    });
  },
);
