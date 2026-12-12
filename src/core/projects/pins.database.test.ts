/**
 * Pinned documents on a project, against real PostgreSQL: who may pin (write for a person, a run working for the
 * project for an agent), which documents (the project's or a child project's stages), the limit, unpinning, the note
 * redacted by exact value, and what each viewer reads back (getProject, listProjects). Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { attachSecret, createSecret } from "../secrets.js";
import { getProject, listProjects } from "../work/projects.js";
import { MAX_PINS_PER_PROJECT, pinDocument } from "./pins.js";

describe.skipIf(!process.env.DATABASE_URL)("project pins (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const SECRET = `sk-fake-pin-note-${s}`;
  const OTHER_SECRET = `sk-fake-pin-other-${s}`;
  const router = `pin-router-${s}`;
  const writer = `pin-writer-${s}`;
  const other = `pin-other-${s}`;
  let ownerId: string;
  let readerId: string;
  let strangerId: string;

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `pin-owner-${s}` } })).id;
    readerId = (await db.principal.create({ data: { subject: `pin-reader-${s}` } })).id;
    strangerId = (await db.principal.create({ data: { subject: `pin-stranger-${s}` } })).id;
    await db.principalProfile.create({ data: { principalId: ownerId, displayName: "Dana", source: "self-hosted" } });
    const base = { systemPrompt: "t", model: "t", budgetUsd: 1, ownerId };
    await db.agent.create({ data: { ...base, id: router, name: router, router: true } });
    // A native writer with document tools: its runs read and write the documents it wrote.
    await db.agent.create({
      data: {
        ...base,
        id: writer,
        name: writer,
        kind: "native",
        documentTools: { access: "write", reviewers: [ownerId], finalApproverId: null, maxNewPerRun: 5, plans: [] },
      },
    });
    // Another native agent that writes nothing in the projects but holds its own secret.
    await db.agent.create({
      data: {
        ...base,
        id: other,
        name: other,
        kind: "native",
        documentTools: { access: "read", reviewers: [ownerId], finalApproverId: null, maxNewPerRun: 5, plans: [] },
      },
    });
    await createSecret(`PIN_KEY_${s.slice(0, 8)}`, SECRET, ownerId, cipher, db);
    await attachSecret(writer, `PIN_KEY_${s.slice(0, 8)}`, ownerId, db);
    await createSecret(`PIN_OTHER_${s.slice(0, 8)}`, OTHER_SECRET, ownerId, cipher, db);
    await attachSecret(other, `PIN_OTHER_${s.slice(0, 8)}`, ownerId, db);
  });

  afterAll(async () => {
    await db.run.deleteMany({ where: { agentId: { in: [router, writer, other] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer, other] } } });
    await db.project.deleteMany({ where: { ownerId } });
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { ownerId } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: readerId } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: [writer, other] } } });
    await db.secret.deleteMany({ where: { ownerId } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, other] } } });
    await db.principalProfile.deleteMany({ where: { principalId: ownerId } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, readerId, strangerId] } } });
    await db.$disconnect();
  });

  const me = (principalId: string) => ({ kind: "principal" as const, principalId });
  const codeOf = (p: Promise<unknown>) =>
    p.then(
      () => null,
      (e: unknown) => (e instanceof Error ? e.message : String(e)),
    );
  /** A project with one stage whose set holds `docs` documents by the writer. */
  const project = async (docs = 1, parentProjectId: string | null = null) => {
    const projectId = (
      await db.project.create({
        data: {
          ownerId,
          routerAgentId: router,
          triggerKind: "request",
          ...(parentProjectId ? { parentProjectId } : {}),
        },
      })
    ).id;
    const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: `Plan ${s}` } })).id;
    const ids: string[] = [];
    for (let i = 0; i < docs; i++) {
      ids.push(
        (
          await createDocument(db, cipher, {
            ownerId,
            title: `Pin doc ${i}`,
            markdown: `# ${i}\n`,
            setId,
            agentId: writer,
          })
        ).id,
      );
    }
    await db.stage.create({ data: { projectId, position: 0, label: "Plan", setId, currentDocumentId: ids[0] } });
    return { projectId, setId, ids };
  };
  const grant = (documentId: string, principalId: string, level: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level,
      },
    });

  it("the owner pins and unpins; the project's page and list show it, with who pinned it and the redacted note", async () => {
    const p = await project(2);
    const out = await pinDocument(db, cipher, {
      projectId: p.projectId,
      documentId: p.ids[1],
      pinned: true,
      note: `The chosen one; key ${SECRET}`,
      viewer: me(ownerId),
    });
    expect(out).toEqual({ projectId: p.projectId, documentId: p.ids[1], pinned: true });
    const stored = await db.projectPin.findFirstOrThrow({ where: { projectId: p.projectId } });
    expect(stored.note).not.toContain(SECRET);
    expect(stored.pinnedByPrincipalId).toBe(ownerId);

    const view = await getProject(db, ownerId, { project: p.projectId });
    expect(view?.project?.pinned).toEqual([
      expect.objectContaining({
        documentId: p.ids[1],
        title: "Pin doc 1",
        pinnedBy: "Dana",
        pagePath: `/d/${p.ids[1]}`,
      }),
    ]);
    expect(view?.project?.pinned[0].note).not.toContain(SECRET);
    expect(view?.project?.canPin.sort()).toEqual([...p.ids].sort());
    const listed = await listProjects(db, ownerId, { done: false });
    expect(listed.rows.find((r) => r.id === p.projectId)?.pinned.map((x) => x.documentId)).toEqual([p.ids[1]]);

    // Pinning again changes nothing; unpinning twice succeeds.
    await pinDocument(db, cipher, { projectId: p.projectId, documentId: p.ids[1], pinned: true, viewer: me(ownerId) });
    expect(await db.projectPin.count({ where: { projectId: p.projectId } })).toBe(1);
    for (let i = 0; i < 2; i++) {
      expect(
        await pinDocument(db, cipher, {
          projectId: p.projectId,
          documentId: p.ids[1],
          pinned: false,
          viewer: me(ownerId),
        }),
      ).toMatchObject({ pinned: false });
    }
    expect((await getProject(db, ownerId, { project: p.projectId }))?.project?.pinned).toEqual([]);
  });

  it("only documents in the project's or a child project's stages, and at most ten", async () => {
    const parent = await project(MAX_PINS_PER_PROJECT);
    const child = await project(2, parent.projectId);
    const loose = (await createDocument(db, cipher, { ownerId, title: "Loose", markdown: "# x\n", agentId: writer }))
      .id;
    expect(
      await codeOf(
        pinDocument(db, cipher, { projectId: parent.projectId, documentId: loose, pinned: true, viewer: me(ownerId) }),
      ),
    ).toBe("project_pin_not_linked");
    for (const documentId of parent.ids) {
      await pinDocument(db, cipher, { projectId: parent.projectId, documentId, pinned: true, viewer: me(ownerId) });
    }
    // The child's document may be pinned on the parent, but the parent is full.
    expect(
      await codeOf(
        pinDocument(db, cipher, {
          projectId: parent.projectId,
          documentId: child.ids[0],
          pinned: true,
          viewer: me(ownerId),
        }),
      ),
    ).toBe("project_pin_limit");
    await pinDocument(db, cipher, {
      projectId: parent.projectId,
      documentId: parent.ids[0],
      pinned: false,
      viewer: me(ownerId),
    });
    await pinDocument(db, cipher, {
      projectId: parent.projectId,
      documentId: child.ids[0],
      pinned: true,
      viewer: me(ownerId),
    });
    const pins = (await getProject(db, ownerId, { project: parent.projectId }))?.project?.pinned ?? [];
    expect(pins).toHaveLength(MAX_PINS_PER_PROJECT);
    // In pin order: the child's document, pinned last, is last.
    expect(pins.at(-1)?.documentId).toBe(child.ids[0]);
    expect(
      await codeOf(
        pinDocument(db, cipher, { projectId: "nope", documentId: loose, pinned: true, viewer: me(ownerId) }),
      ),
    ).toBe("work_not_found");
  });

  it("a reader sees pins but may not pin; a stranger may not; a run for the project may, another agent's may not", async () => {
    const p = await project(2);
    await grant(p.ids[0], readerId, "read");
    await pinDocument(db, cipher, { projectId: p.projectId, documentId: p.ids[0], pinned: true, viewer: me(ownerId) });
    expect(
      await codeOf(
        pinDocument(db, cipher, { projectId: p.projectId, documentId: p.ids[0], pinned: false, viewer: me(readerId) }),
      ),
    ).toBe("document_access_denied");
    expect(
      await codeOf(
        pinDocument(db, cipher, { projectId: p.projectId, documentId: p.ids[0], pinned: true, viewer: me(strangerId) }),
      ),
    ).toBe("document_not_found");
    // The reader sees only the pin they can read, and may pin none.
    const asReader = (await getProject(db, readerId, { project: p.projectId }))?.project;
    expect(asReader?.pinned.map((x) => x.documentId)).toEqual([p.ids[0]]);
    expect(asReader?.canPin).toEqual([]);

    const routerRun = (
      await db.run.create({ data: { agentId: router, status: "running", trigger: "manual", projectId: p.projectId } })
    ).id;
    const below = (
      await db.run.create({ data: { agentId: writer, status: "running", trigger: "manual", parentRunId: routerRun } })
    ).id;
    await pinDocument(db, cipher, {
      projectId: p.projectId,
      documentId: p.ids[1],
      pinned: true,
      viewer: { kind: "agent", agentId: writer, runId: below },
    });
    const byRun = (await getProject(db, ownerId, { project: p.projectId }))?.project?.pinned.find(
      (x) => x.documentId === p.ids[1],
    );
    expect(byRun?.pinnedBy).toBe(writer);
    // The same writer, in a run that works for no project: it can write the document but may not pin it here.
    const elsewhere = (await db.run.create({ data: { agentId: writer, status: "running", trigger: "manual" } })).id;
    expect(
      await codeOf(
        pinDocument(db, cipher, {
          projectId: p.projectId,
          documentId: p.ids[1],
          pinned: false,
          viewer: { kind: "agent", agentId: writer, runId: elsewhere },
        }),
      ),
    ).toBe("document_review_forbidden");
    expect(await db.projectPin.count({ where: { projectId: p.projectId, documentId: p.ids[1] } })).toBe(1);
  });

  it("a run below the router whose agent wrote nothing in the project: its own secret is kept out of the note", async () => {
    const p = await project(1);
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: p.ids[0],
        granteeKind: "agent",
        granteeAgentId: other,
        granteeKey: `agent:${other}`,
        level: "read",
      },
    });
    const routerRun = (
      await db.run.create({ data: { agentId: router, status: "running", trigger: "manual", projectId: p.projectId } })
    ).id;
    const below = (
      await db.run.create({ data: { agentId: other, status: "running", trigger: "manual", parentRunId: routerRun } })
    ).id;
    await pinDocument(db, cipher, {
      projectId: p.projectId,
      documentId: p.ids[0],
      pinned: true,
      note: `look: ${OTHER_SECRET}`,
      viewer: { kind: "agent", agentId: other, runId: below },
    });
    const stored = await db.projectPin.findFirstOrThrow({ where: { projectId: p.projectId } });
    expect(stored.note).not.toContain(OTHER_SECRET);
    const shown = (await getProject(db, ownerId, { project: p.projectId }))?.project?.pinned[0];
    expect(JSON.stringify(shown)).not.toContain(OTHER_SECRET);
    await db.resourceGrant.deleteMany({ where: { resourceId: p.ids[0], granteeAgentId: other } });
  });
});
