import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { BoardFormatError } from "./boards/errors.js";
import { publishDryRun, saveDryRun } from "./dry-runs.js";

describe.skipIf(!process.env.DATABASE_URL)("kept dry runs (database)", () => {
  const db = createPrismaClient();
  const s = randomUUID();
  let p: Principal;
  let docA: string;
  let docB: string;
  const content = { format: "markdown" as const, markdown: "x" };
  const mine = () => ({ principalId: p.id, agentId: null });
  beforeAll(async () => {
    p = await db.principal.create({ data: { subject: `dryruns-${s}` } });
    docA = (await db.document.create({ data: { title: "A", ownerId: p.id } })).id;
    docB = (await db.document.create({ data: { title: "B", ownerId: p.id } })).id;
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: p.id } });
    await db.principal.delete({ where: { id: p.id } });
    await db.$disconnect();
  });
  const exists = async (id: string) => (await db.documentDryRun.findUnique({ where: { id } })) !== null;

  it("a newer dry run replaces the same caller's earlier one on that document, and no one else's", async () => {
    const first = await saveDryRun(db, { documentId: docA, baseNumber: 1, owner: mine(), content });
    const agent = await saveDryRun(db, {
      documentId: docA,
      baseNumber: 1,
      owner: { principalId: p.id, agentId: `agent-${s}` },
      content,
    });
    const otherDoc = await saveDryRun(db, { documentId: docB, baseNumber: 1, owner: mine(), content });
    const second = await saveDryRun(db, { documentId: docA, baseNumber: 2, owner: mine(), content });
    expect(await exists(first.id)).toBe(false);
    expect(await exists(second.id)).toBe(true);
    expect(await exists(agent.id)).toBe(true);
    expect(await exists(otherDoc.id)).toBe(true);
  });

  it("a known refusal before the commit puts the dry run back; any other error leaves it used", async () => {
    const key = async () => ({
      id: (await saveDryRun(db, { documentId: docA, baseNumber: 1, owner: mine(), content })).id,
      documentId: docA,
      baseNumber: 1,
      owner: mine(),
    });
    for (const refusal of [
      new Error("document_version_conflict"),
      new Error("document_locked"),
      new Error("document_base_unavailable"),
      new Error("document_summary_invalid"),
      new Error("document_not_found"),
      new BoardFormatError(["boards/a.html: empty"]),
    ]) {
      const k = await key();
      await expect(publishDryRun(db, k, () => Promise.reject(refusal))).rejects.toBe(refusal);
      expect(await exists(k.id), refusal.message).toBe(true);
    }
    // An unknown error may come after the version was stored (a lost acknowledgement): fail closed.
    const k = await key();
    const unknown = new Error("connection reset");
    await expect(publishDryRun(db, k, () => Promise.reject(unknown))).rejects.toBe(unknown);
    expect(await exists(k.id)).toBe(false);
    await expect(publishDryRun(db, k, async () => "published")).rejects.toThrow("dry_run_not_found");
  });
});
