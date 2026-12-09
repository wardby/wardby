/**
 * Read only (people may not edit on the page; agents and MCP still publish) against real PostgreSQL: who may switch
 * it, its review events, its independence from the review lock, and which publishes it refuses.
 * Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import { listDocumentsFor } from "./list.js";
import { assertPageEditable, getReviewView, reopenDocument, setArchived, setReadOnly } from "./review.js";
import { createDocument, publishVersion } from "./service.js";

describe.skipIf(!process.env.DATABASE_URL)("document read only (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let owner: Principal;
  let writer: Principal;
  let commenter: Principal;
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `ro-owner-${s}` } });
    writer = await db.principal.create({ data: { subject: `ro-writer-${s}` } });
    commenter = await db.principal.create({ data: { subject: `ro-commenter-${s}` } });
  });
  afterAll(async () => {
    const ids = [owner.id, writer.id, commenter.id];
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: ids } } });
    await db.principal.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  const grant = (documentId: string, p: Principal, level: "comment" | "write") =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: p.id,
        granteeKey: `principal:${p.id}`,
        level,
      },
    });
  const doc = async (readOnly?: boolean) => {
    const { id } = await createDocument(db, cipher, {
      ownerId: owner.id,
      title: "Stable",
      markdown: "# Stable\n\ntext",
      ...(readOnly === undefined ? {} : { readOnly }),
    });
    await grant(id, writer, "write");
    await grant(id, commenter, "comment");
    return id;
  };
  const kindsOf = async (id: string) =>
    (await db.documentReviewEvent.findMany({ where: { documentId: id }, orderBy: { createdAt: "asc" } })).map(
      (e) => e.kind,
    );

  it("starts editable, or read only when created so; the view and the list say which", async () => {
    const plain = await doc();
    const stable = await doc(true);
    expect((await getReviewView(db, plain, as(owner))).readOnly).toBe(false);
    const view = await getReviewView(db, stable, as(owner));
    expect(view.readOnly).toBe(true);
    expect(view.state).toBe("draft");
    const listed = (await listDocumentsFor(db, owner.id, { limit: 50 })).rows;
    expect(listed.find((d) => d.id === stable)?.readOnly).toBe(true);
    expect(listed.find((d) => d.id === plain)?.readOnly).toBe(false);
  });

  it("a member with write switches it on and off, recorded once per change; the review state is untouched", async () => {
    const id = await doc();
    const on = await setReadOnly(db, { documentId: id, viewer: as(writer), readOnly: true });
    expect(on.readOnly).toBe(true);
    expect(on.state).toBe("draft");
    // The same value again changes nothing and records nothing.
    await setReadOnly(db, { documentId: id, viewer: as(owner), readOnly: true });
    const off = await setReadOnly(db, { documentId: id, viewer: as(owner), readOnly: false });
    expect(off.readOnly).toBe(false);
    expect(await kindsOf(id)).toEqual(["read_only_on", "read_only_off"]);
    expect(off.events.map((e) => e.kind)).toEqual(["read_only_off", "read_only_on"]);
    expect(off.can.setReadOnly).toBe(true);
  });

  it("is refused for comment access and for an agent; neither can see the switch", async () => {
    const id = await doc();
    await expect(setReadOnly(db, { documentId: id, viewer: as(commenter), readOnly: true })).rejects.toThrow(
      "document_access_denied",
    );
    expect((await getReviewView(db, id, as(commenter))).can.setReadOnly).toBe(false);
    const agent: Viewer = { kind: "agent", agentId: `ro-agent-${s}`, runId: `ro-run-${s}` };
    await expect(setReadOnly(db, { documentId: id, viewer: agent, readOnly: true })).rejects.toThrow();
    expect((await db.document.findUniqueOrThrow({ where: { id } })).readOnly).toBe(false);
  });

  it("refuses only the page's edits: MCP and agent publishes still land", async () => {
    const id = await doc(true);
    await expect(assertPageEditable(db, id)).rejects.toThrow("document_read_only");
    const v2 = await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Stable\n\nby mcp",
      via: "mcp",
      createdById: owner.id,
      expectedNumber: 1,
    });
    expect(v2.number).toBe(2);
    const v3 = await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Stable\n\nby agent",
      via: "agent",
      createdById: owner.id,
      expectedNumber: 2,
    });
    expect(v3.number).toBe(3);
    await setReadOnly(db, { documentId: id, viewer: as(owner), readOnly: false });
    await expect(assertPageEditable(db, id)).resolves.toBeUndefined();
  });

  it("is independent of the review lock: archive and unarchive keep it, and it can change while archived", async () => {
    const id = await doc(true);
    await setArchived(db, { documentId: id, viewer: as(owner), archived: true });
    expect((await getReviewView(db, id, as(owner))).readOnly).toBe(true);
    const off = await setReadOnly(db, { documentId: id, viewer: as(owner), readOnly: false });
    expect(off.state).toBe("archived");
    expect(off.readOnly).toBe(false);
    await setReadOnly(db, { documentId: id, viewer: as(owner), readOnly: true });
    const back = await setArchived(db, { documentId: id, viewer: as(owner), archived: false });
    expect(back.state).toBe("draft");
    expect(back.readOnly).toBe(true);
    // Reopen is refused for a draft; the flag is not a review state.
    await expect(reopenDocument(db, cipher, { documentId: id, viewer: as(owner) })).rejects.toThrow();
  });
});
