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
import { PROJECT_HISTORY_LIMIT, projectHistoryPage, withProjectPage } from "./page.js";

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

  it("a stage's documents with chips, history newest first, the start last, the note redacted", async () => {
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
    const [box, ...more] = page.project?.stageBoxes ?? [];
    expect(more).toEqual([]);
    expect(box?.setId).toBe(setId);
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
    expect(asLee.project?.stageBoxes[0]?.documents[0].reviewers.find((r) => r.you)?.name).toBe("Lee");
    // Someone who reads none of it gets no project at all.
    expect(await getProject(db, strangerId, { project: projectId })).toBeNull();
  });

  it("every stage with a set gets its own box, in stage order, so the page can open any of them", async () => {
    const projectId = (await db.project.create({ data: { ownerId, triggerKind: "request" } })).id;
    const boxes: string[] = [];
    for (const [position, name] of ["Brief", "Stories"].entries()) {
      const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name } })).id;
      await createDocument(db, cipher, { ownerId, title: `${name} doc`, markdown: "# D\n", agentId: writer, setId });
      await db.stage.create({ data: { projectId, position, label: name, setId } });
      boxes.push(setId);
    }
    const page = await withProjectPage(db, (await getProject(db, ownerId, { project: projectId }))!, ownerId);
    expect(page.project?.stageBoxes.map((b) => [b.setId, b.label, b.documents.map((d) => d.title)])).toEqual([
      [boxes[0], "Brief", ["Brief doc"]],
      [boxes[1], "Stories", ["Stories doc"]],
    ]);
  });

  it("a stage nobody has reviewed yet: its document with no reviewers; history is the project's start alone", async () => {
    const projectId = (await db.project.create({ data: { ownerId, triggerKind: "request" } })).id;
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: "Hidden" } })).id;
    await createDocument(db, cipher, { ownerId, title: "Hidden doc", markdown: "# H\n", agentId: writer, setId });
    await db.stage.create({ data: { projectId, position: 0, label: "Hidden", setId } });
    const page = await withProjectPage(db, (await getProject(db, ownerId, { project: projectId }))!, ownerId);
    expect(page.project?.stageBoxes.map((b) => b.documents.map((d) => [d.title, d.reviewers]))).toEqual([
      [["Hidden doc", []]],
    ]);
    expect(page.project?.history.map((e) => e.kind)).toEqual(["project_started"]);
    expect(page.project?.historyCount).toBe(1);
    expect(page.project?.historyMore).toBe(false);
  });

  it("pages history with `before` back to the project's start, never showing an event on a document you can't read", async () => {
    const base = Date.now() - 3_600_000;
    const projectId = (
      await db.project.create({ data: { ownerId, triggerKind: "request", createdAt: new Date(base - 60_000) } })
    ).id;
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: "Paged" } })).id;
    const shared = (
      await createDocument(db, cipher, { ownerId, title: "Shared doc", markdown: "# S\n", agentId: writer, setId })
    ).id;
    const own = (
      await createDocument(db, cipher, { ownerId, title: "Owner only", markdown: "# O\n", agentId: writer, setId })
    ).id;
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: shared,
        granteeKind: "principal",
        granteePrincipalId: leeId,
        granteeKey: `principal:${leeId}`,
        level: "comment",
      },
    });
    await db.stage.create({ data: { projectId, position: 0, label: "Paged", setId } });
    // 25 events on the shared document and 3 on the owner's own, a second apart, oldest first, after the start.
    const events = [
      ...Array.from({ length: 25 }, (_, i) => ({ documentId: shared, at: i * 2 })),
      ...Array.from({ length: 3 }, (_, i) => ({ documentId: own, at: i * 2 + 1 })),
    ];
    for (const e of events) {
      await db.documentReviewEvent.create({
        data: {
          documentId: e.documentId,
          actorPrincipalId: ownerId,
          kind: "approved",
          fromState: "in_review",
          toState: "approved",
          versionNumber: 1,
          createdAt: new Date(base + e.at * 1000),
        },
      });
    }

    // Lee reads only the shared document: 25 events and the start.
    const view = (await getProject(db, leeId, { project: projectId }))!;
    const first = (await withProjectPage(db, view, leeId)).project!;
    expect(first.history).toHaveLength(PROJECT_HISTORY_LIMIT);
    expect(first.historyCount).toBe(26);
    expect(first.historyMore).toBe(true);
    expect(first.history.every((e) => e.document?.id === shared)).toBe(true);
    expect(first.history.every((e) => typeof e.id === "string")).toBe(true);

    const next = await projectHistoryPage(db, view, first.history.at(-1)!.id!);
    expect(next.more).toBe(false);
    expect(next.entries.map((e) => e.kind)).toEqual([...Array(5).fill("approved"), "project_started"]);
    expect(next.entries.slice(0, -1).every((e) => e.document?.id === shared)).toBe(true);
    // No event repeats across the pages, and they stay newest first.
    const ats = [...first.history, ...next.entries].map((e) => Date.parse(e.at));
    expect([...ats].sort((a, b) => b - a)).toEqual(ats);
    const ids = [...first.history, ...next.entries.slice(0, -1)].map((e) => e.id);
    expect(new Set(ids).size).toBe(25);

    // A cursor on a document Lee can't read is refused, so it can't be used to probe one.
    const hidden = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: own } });
    await expect(projectHistoryPage(db, view, hidden.id)).rejects.toThrow("invalid_request");
    await expect(projectHistoryPage(db, view, "no-such-event")).rejects.toThrow("invalid_request");

    // The owner reads both: 28 events and the start.
    const asOwner = (await withProjectPage(db, (await getProject(db, ownerId, { project: projectId }))!, ownerId))
      .project!;
    expect(asOwner.historyCount).toBe(29);
  });
});
