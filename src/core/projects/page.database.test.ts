/**
 * The project page's Current stage box and History (projects/page.ts), against real PostgreSQL: what each viewer
 * reads, the reviewer chips, the events newest first with the project's start last, and a review note quoting a
 * secret value arriving without it. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { reviewDocument, submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { attachSecret, createSecret } from "../secrets.js";
import { getProject } from "../work/projects.js";
import { withProjectPage } from "./page.js";

describe.skipIf(!process.env.DATABASE_URL)("project page boxes (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const SECRET = `sk-fake-project-page-${s}`;
  const writer = `pp-writer-${s}`;
  let ownerId: string;
  let leeId: string;
  let strangerId: string;
  const as = (principalId: string) => ({ kind: "principal" as const, principalId });

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `pp-owner-${s}` } })).id;
    leeId = (await db.principal.create({ data: { subject: `pp-lee-${s}` } })).id;
    strangerId = (await db.principal.create({ data: { subject: `pp-stranger-${s}` } })).id;
    for (const [principalId, displayName] of [
      [ownerId, "Dana"],
      [leeId, "Lee"],
    ] as const) {
      await db.principalProfile.create({ data: { principalId, displayName, source: "self-hosted" } });
    }
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
    await createSecret(`PP_KEY_${s.slice(0, 8)}`, SECRET, ownerId, cipher, db);
    await attachSecret(writer, `PP_KEY_${s.slice(0, 8)}`, ownerId, db);
  });

  afterAll(async () => {
    await db.project.deleteMany({ where: { ownerId } });
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { ownerId } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: leeId } });
    await db.agentSecret.deleteMany({ where: { agentId: writer } });
    await db.secret.deleteMany({ where: { ownerId } });
    await db.agent.deleteMany({ where: { id: writer } });
    await db.principalProfile.deleteMany({ where: { principalId: { in: [ownerId, leeId] } } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, leeId, strangerId] } } });
    await db.$disconnect();
  });

  it("the current stage's documents with chips, history newest first, the start last, the note redacted", async () => {
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: "Plan" } })).id;
    const plan = (
      await createDocument(db, cipher, { ownerId, title: "Plan overview", markdown: "# P\n", agentId: writer, setId })
    ).id;
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: plan,
        granteeKind: "principal",
        granteePrincipalId: leeId,
        granteeKey: `principal:${leeId}`,
        level: "comment",
      },
    });
    const projectId = (await db.project.create({ data: { ownerId, triggerKind: "request" } })).id;
    await db.stage.create({ data: { projectId, position: 0, label: "Plan", setId, currentDocumentId: plan } });
    await submitForReview(db, cipher, { documentId: plan, viewer: as(ownerId), reviewers: [leeId, ownerId] });
    await reviewDocument(db, cipher, {
      documentId: plan,
      viewer: as(leeId),
      verdict: "request_changes",
      versionNumber: 1,
      note: `Say where card details are kept, not ${SECRET}`,
    });

    const view = await getProject(db, ownerId, { project: projectId });
    const page = await withProjectPage(db, view!, ownerId);
    const box = page.project?.current;
    expect(box?.label).toBe("Plan");
    expect(box?.documents).toEqual([
      expect.objectContaining({
        id: plan,
        title: "Plan overview",
        version: 1,
        by: writer,
        pagePath: `/d/${plan}`,
        reviewers: [
          { name: "Lee", chip: "Changes requested v1", you: false, verdict: "changes_requested", current: true },
          { name: "Dana", chip: "Waiting", you: true, verdict: "none", current: false },
        ],
      }),
    ]);
    const history = page.project?.history ?? [];
    expect(history.map((e) => [e.kind, e.actor])).toEqual([
      ["changes_requested", "Lee"],
      ["submitted", "Dana"],
      ["project_started", null],
    ]);
    expect(history[0].document).toEqual({ id: plan, title: "Plan overview", pagePath: `/d/${plan}` });
    expect(history[0].note).toContain("Say where card details are kept");
    expect(JSON.stringify(page)).not.toContain(SECRET);

    // Lee reads the document: the same box, with Lee as "you".
    const asLee = await withProjectPage(db, (await getProject(db, leeId, { project: projectId }))!, leeId);
    expect(asLee.project?.current?.documents[0].reviewers.find((r) => r.you)?.name).toBe("Lee");
    // Someone who reads none of it gets no project at all.
    expect(await getProject(db, strangerId, { project: projectId })).toBeNull();
  });

  it("a stage nobody has reviewed yet: its document with no reviewers; history is the project's start alone", async () => {
    const projectId = (await db.project.create({ data: { ownerId, triggerKind: "request" } })).id;
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: "Hidden" } })).id;
    await createDocument(db, cipher, { ownerId, title: "Hidden doc", markdown: "# H\n", agentId: writer, setId });
    await db.stage.create({ data: { projectId, position: 0, label: "Hidden", setId } });
    const page = await withProjectPage(db, (await getProject(db, ownerId, { project: projectId }))!, ownerId);
    expect(page.project?.current?.documents.map((d) => [d.title, d.reviewers])).toEqual([["Hidden doc", []]]);
    expect(page.project?.history.map((e) => e.kind)).toEqual(["project_started"]);
  });
});
