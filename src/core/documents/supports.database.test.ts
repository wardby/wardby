/**
 * Supporting documents against real PostgreSQL: setting and clearing the link, one level only, what each
 * viewer sees, and a supporting document following the router of the one it supports. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "./service.js";
import { setSupports, supportsView } from "./supports.js";
import type { Viewer } from "./access.js";

describe.skipIf(!process.env.DATABASE_URL)("supporting documents (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const owner = `sup-owner-${s}`;
  const stranger = `sup-stranger-${s}`;
  const me: Viewer = { kind: "principal", principalId: owner };
  const them: Viewer = { kind: "principal", principalId: stranger };
  let router: string;

  const make = async (title: string) =>
    (await createDocument(db, cipher, { ownerId: owner, createdById: owner, title, markdown: `# ${title}` })).id;

  beforeAll(async () => {
    await db.principal.create({ data: { id: owner, subject: owner } });
    await db.principal.create({ data: { id: stranger, subject: stranger } });
    router = (
      await db.agent.create({
        data: { name: `sup-router-${s}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner, router: true },
      })
    ).id;
  });
  afterAll(async () => {
    await db.document.updateMany({ where: { ownerId: owner }, data: { supportsId: null } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.agent.deleteMany({ where: { id: router } });
    await db.principal.deleteMany({ where: { id: { in: [owner, stranger] } } });
    await db.$disconnect();
  });

  it("links a document to the one it supports, lists both ways, and clears", async () => {
    const epic = await make("Epic");
    const wires = await make("Wireframes");
    const linked = await setSupports(db, { documentId: wires, supportsId: epic, viewer: me });
    expect(linked).toMatchObject({ id: epic, title: "Epic", pagePath: `/d/${epic}`, reviewState: "draft" });
    expect(await supportsView(db, epic, me)).toEqual({
      supports: null,
      supporting: [expect.objectContaining({ id: wires, title: "Wireframes", kind: "document" })],
    });
    expect((await supportsView(db, wires, me)).supports?.id).toBe(epic);
    // Someone who cannot read either document sees nothing of them.
    expect(await supportsView(db, epic, them)).toEqual({ supports: null, supporting: [] });
    await expect(setSupports(db, { documentId: wires, supportsId: null, viewer: them })).rejects.toThrow(
      "document_not_found",
    );
    expect(await setSupports(db, { documentId: wires, supportsId: null, viewer: me })).toBeNull();
    expect((await supportsView(db, epic, me)).supporting).toEqual([]);
  });

  it("allows one level only, and never itself", async () => {
    const epic = await make("Epic 2");
    const design = await make("Design 2");
    const note = await make("Note 2");
    await setSupports(db, { documentId: design, supportsId: epic, viewer: me });
    const refused = (documentId: string, supportsId: string) =>
      expect(setSupports(db, { documentId, supportsId, viewer: me })).rejects.toThrow("document_supports_invalid");
    await refused(note, design); // design already supports another
    await refused(epic, note); // others support epic
    await refused(note, note);
    // A document a viewer cannot read is not found, never linked.
    await expect(setSupports(db, { documentId: note, supportsId: "missing-doc", viewer: me })).rejects.toThrow(
      "document_not_found",
    );
  });

  it("gives a supporting document with no router the router of the one it supports", async () => {
    const epic = await make("Epic 3");
    await db.document.update({ where: { id: epic }, data: { routerAgentId: router } });
    const design = await make("Design 3");
    await setSupports(db, { documentId: design, supportsId: epic, viewer: me });
    expect((await db.document.findUniqueOrThrow({ where: { id: design } })).routerAgentId).toBe(router);
  });
});
