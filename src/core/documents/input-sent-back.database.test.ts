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
      run = (await db.run.create({ data: { agentId: writer, status: "running" } })).id;
    });

    afterAll(async () => {
      await db.document.deleteMany({ where: { ownerId: owner } });
      await db.documentSet.deleteMany({ where: { agentId: writer } });
      await db.run.deleteMany({ where: { agentId: writer } });
      await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
      await db.principal.deleteMany({ where: { id: { in: [owner, reviewer] } } });
      await db.$disconnect();
    });

    const set = async (name: string) =>
      (
        await db.documentSet.create({
          data: { agentId: writer, ownerId: owner, name: `${name}-${s}`, routerAgentId: router },
        })
      ).id;
    /** An overview in a loop's set with a current request for changes. */
    const sentBack = async () => {
      const setId = await set(`dirs-${randomUUID().slice(0, 4)}`);
      const overview = (
        await createDocument(db, cipher, {
          ownerId: owner,
          title: "Overview",
          markdown: "# O\n",
          agentId: writer,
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

    it("a person may still write from it, and a force-approved overview is an input again", async () => {
      const overview = await sentBack();
      await expect(critiqueFrom(overview, {})).resolves.toBeDefined();
      await forceApprove(db, cipher, { documentId: overview, viewer: asOwner, note: "Go on." });
      await expect(critiqueFrom(overview)).resolves.toBeDefined();
    });
  },
);
