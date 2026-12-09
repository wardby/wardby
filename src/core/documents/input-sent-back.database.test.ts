/**
 * A request for changes sends the document back (#721 R8-5) against real PostgreSQL: a run cannot write a new
 * document of the next stage from a loop's reviewed document that has a current request for changes
 * (input_changes_requested); the sent-back document's own next version is always allowed, and a person may still
 * link it. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import { forceApprove, reviewDocument, submitForReview } from "./review.js";
import { createDocument, publishVersion } from "./service.js";

describe.skipIf(!process.env.DATABASE_URL)(
  "an input with a request for changes (database)",
  { timeout: 30_000 },
  () => {
    const db = createPrismaClient();
    const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
    const s = randomUUID().slice(0, 8);
    const owner = `sb-owner-${s}`;
    const reviewer = `sb-reviewer-${s}`;
    const writer = `sb-writer-${s}`;
    const router = `sb-router-${s}`;
    /** A writer whose router is resolved through its own reviewRouter, not recorded on its sets. */
    const writer2 = `sb-writer2-${s}`;
    const asOwner: Viewer = { kind: "principal", principalId: owner };
    let run: string;

    beforeAll(async () => {
      for (const id of [owner, reviewer]) await db.principal.create({ data: { id, subject: id } });
      await db.agent.create({
        data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
      });
      await db.agent.create({
        data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner, router: true },
      });
      await db.agent.create({
        data: {
          id: writer2,
          name: writer2,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: owner,
          reviewRouterId: router,
        },
      });
      run = (await db.run.create({ data: { agentId: writer, status: "running" } })).id;
    });

    afterAll(async () => {
      await db.document.deleteMany({ where: { ownerId: owner } });
      await db.documentSet.deleteMany({ where: { agentId: { in: [writer, writer2] } } });
      await db.run.deleteMany({ where: { agentId: { in: [writer, writer2, router] } } });
      await db.agent.deleteMany({ where: { id: { in: [writer, writer2] } } });
      await db.agent.deleteMany({ where: { id: router } });
      await db.principal.deleteMany({ where: { id: { in: [owner, reviewer] } } });
      await db.$disconnect();
    });

    const set = async (name: string, by: { agentId?: string; routerAgentId?: string | null } = {}) =>
      (
        await db.documentSet.create({
          data: {
            agentId: by.agentId ?? writer,
            ownerId: owner,
            name: `${name}-${s}`,
            routerAgentId: by.routerAgentId === undefined ? router : by.routerAgentId,
          },
        })
      ).id;
    /** An overview in a loop's set with a current request for changes. */
    const sentBack = async (by: { agentId?: string; routerAgentId?: string | null } = {}) => {
      const setId = await set(`dirs-${randomUUID().slice(0, 4)}`, by);
      const overview = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Overview",
          markdown: "# O\n",
          agentId: by.agentId ?? writer,
          setId,
        })
      ).id;
      await submitForReview(db, cipher, { documentId: overview, viewer: asOwner, reviewers: [reviewer] });
      await reviewDocument(db, cipher, {
        documentId: overview,
        viewer: { kind: "principal", principalId: reviewer },
        verdict: "request_changes",
        versionNumber: 1,
      });
      // The writer's run starts after the request for changes: work that has not moved on yet.
      run = (await db.run.create({ data: { agentId: writer, status: "running" } })).id;
      return overview;
    };
    const critiqueFrom = async (overview: string, opts: { runId?: string } = { runId: run }) =>
      createDocument(db, cipher, {
        ownerId: owner,
        title: "Critique",
        markdown: `# C\n\nFrom [the overview](/d/${overview}).\n`,
        agentId: writer,
        setId: await set(`crit-${randomUUID().slice(0, 4)}`),
        ...opts,
      });

    it("a Critique cannot be written from an overview with a current request for changes", async () => {
      const overview = await sentBack();
      await expect(critiqueFrom(overview)).rejects.toThrow("input_changes_requested");
      expect(await db.document.count({ where: { ownerId: owner, title: "Critique" } })).toBe(0);
    });

    it("the overview's own v2 is allowed", async () => {
      const overview = await sentBack();
      await expect(
        publishVersion(db, cipher, { documentId: overview, markdown: "# O v2\n", via: "agent", runId: run }),
      ).resolves.toBeDefined();
    });

    // Owner decision 2026-12-07 (final review I1): a stage already started when the verdict changed is held, never
    // refused: "always send back" applies to work that has not moved on yet.
    it("a writer already running when the verdict changed may still write: its stage is held instead", async () => {
      const early = (await db.run.create({ data: { agentId: writer, status: "running" } })).id;
      await new Promise((r) => setTimeout(r, 5));
      const overview = await sentBack();
      await expect(critiqueFrom(overview, { runId: early })).resolves.toBeDefined();
      const child = (await db.run.create({ data: { agentId: writer, status: "running", parentRunId: early } })).id;
      await expect(critiqueFrom(overview, { runId: child })).resolves.toBeDefined();
    });

    it("a person may still write from it, and a force-approved overview is an input again", async () => {
      const overview = await sentBack();
      await expect(critiqueFrom(overview, {})).resolves.toBeDefined();
      await forceApprove(db, cipher, { documentId: overview, viewer: asOwner, note: "Go on." });
      await expect(critiqueFrom(overview)).resolves.toBeDefined();
    });

    it("a status page, the router's own run, and a lone document may still link it", async () => {
      const overview = await sentBack();
      const link = `# S\n\nSee [the overview](/d/${overview}).\n`;
      await expect(
        createDocument(db, cipher, {
          ownerId: owner,
          title: "Status",
          markdown: link,
          agentId: writer,
          setId: await set(`status-${randomUUID().slice(0, 4)}`),
          statusPage: true,
          runId: run,
        }),
      ).resolves.toBeDefined();
      const routerRun = (await db.run.create({ data: { agentId: router, status: "running" } })).id;
      await expect(
        createDocument(db, cipher, {
          ownerId: owner,
          title: "Router summary",
          markdown: link,
          agentId: writer,
          setId: await set(`summary-${randomUUID().slice(0, 4)}`),
          runId: routerRun,
        }),
      ).resolves.toBeDefined();
      await expect(
        createDocument(db, cipher, {
          ownerId: owner,
          title: "Lone notes",
          markdown: link,
          agentId: writer,
          runId: run,
        }),
      ).resolves.toBeDefined();
    });

    it("a set whose router is resolved through its writer counts too", async () => {
      const overview = await sentBack({ agentId: writer2, routerAgentId: null });
      await expect(critiqueFrom(overview)).rejects.toThrow("input_changes_requested");
    });

    it("a run's new version that newly links it is refused too", async () => {
      const overview = await sentBack();
      const critique = await createDocument(db, cipher, {
        ownerId: owner,
        title: "Critique unlinked",
        markdown: "# C\n",
        agentId: writer,
        setId: await set(`crit-${randomUUID().slice(0, 4)}`),
        runId: run,
      });
      await expect(
        publishVersion(db, cipher, {
          documentId: critique.id,
          markdown: `# C v2\n\nFrom [the overview](/d/${overview}).\n`,
          via: "agent",
          runId: run,
        }),
      ).rejects.toThrow("input_changes_requested");
    });
  },
);
