/**
 * The Input changed popover's data against real PostgreSQL (#721): a readable input gives its title, `vN → vM`, who
 * published vM (a person's name or the agent's) and when; an input the viewer cannot read is only counted, with no
 * id, title or version; a set's flagged documents are grouped; the document itself must be readable. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { principalGranteeKey } from "../grants.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { inputChangesFor } from "./input-changes.js";
import { workViewerOf } from "./loader.js";

describe.skipIf(!process.env.DATABASE_URL)("input changes popover (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  let owner: Principal;
  let other: Principal;
  let reader: Principal;
  let agentId: string;
  const as = (p: Principal) => workViewerOf(p.id, undefined);
  const grantRead = (documentId: string, p: Principal) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: p.id,
        granteeKey: principalGranteeKey(p.id),
        level: "read",
      },
    });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `icp-owner-${s}` } });
    other = await db.principal.create({ data: { subject: `icp-other-${s}` } });
    reader = await db.principal.create({ data: { subject: `icp-reader-${s}` } });
    agentId = (
      await db.agent.create({
        data: { name: `icp-writer-${s}`, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
      })
    ).id;
  });
  afterAll(async () => {
    const ids = [owner.id, other.id, reader.id];
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: ids } } });
    await db.document.deleteMany({ where: { ownerId: { in: ids } } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.run.deleteMany({ where: { agentId } });
    await db.agent.deleteMany({ where: { id: agentId } });
    await db.principal.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  it("lists a readable input with its versions, author and time; an unreadable one only as a count", async () => {
    const mine = (await createDocument(db, cipher, { ownerId: owner.id, title: "Mine", markdown: "# Mine\n" })).id;
    const secret = (
      await createDocument(db, cipher, { ownerId: other.id, title: "Hidden input", markdown: "# Hidden\n" })
    ).id;
    // The owner can read the hidden input when the dependent is written, so it is recorded as an input.
    await grantRead(secret, owner);
    const dependent = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Dependent",
        markdown: `[a](/d/${mine}) [b](/d/${secret})\n`,
      })
    ).id;
    // The input is published again by an agent's run; the hidden one by its owner.
    const run = await db.run.create({ data: { agentId, status: "succeeded", trigger: "manual" } });
    await publishVersion(db, cipher, { documentId: mine, markdown: "# Mine\nv2\n", via: "agent", runId: run.id });
    await publishVersion(db, cipher, {
      documentId: secret,
      markdown: "# Hidden\nv2\n",
      via: "editor",
      createdById: other.id,
    });
    // A reader of the dependent and of `mine`, not of the hidden input.
    await grantRead(dependent, reader);
    await grantRead(mine, reader);

    const view = await inputChangesFor(db, as(reader), { documentId: dependent });
    expect(view.groups).toHaveLength(1);
    const [g] = view.groups;
    expect(g).toMatchObject({ documentId: dependent, title: "Dependent", unreadable: 1 });
    expect(g.lines).toEqual([
      {
        documentId: mine,
        kind: "document",
        title: "Mine",
        pagePath: `/d/${mine}`,
        from: 1,
        to: 2,
        by: `icp-writer-${s}`,
        at: expect.any(String),
      },
    ]);
    // Nothing about the hidden input: no id, no title, no version number.
    const json = JSON.stringify(view);
    expect(json).not.toContain(secret);
    expect(json).not.toContain("Hidden input");

    // The owner, who can read both, sees both, the person's name for the hidden one's v2.
    const full = await inputChangesFor(db, as(owner), { documentId: dependent });
    expect(full.groups[0].unreadable).toBe(0);
    expect(full.groups[0].lines.map((l) => [l.title, l.from, l.to])).toEqual([
      ["Mine", 1, 2],
      ["Hidden input", 1, 2],
    ]);
    expect(full.groups[0].lines[1].by).toBeTruthy();

    // A person who cannot read the dependent gets work_not_found.
    await expect(inputChangesFor(db, as(other), { documentId: dependent })).rejects.toThrow("work_not_found");
  });

  it("a set's flagged documents are grouped; unflagged ones are left out", async () => {
    const setId = (
      await db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `icp-set-${s}` }, select: { id: true } })
    ).id;
    const input = (await createDocument(db, cipher, { ownerId: owner.id, title: "Brief", markdown: "# Brief\n" })).id;
    const a = (
      await createDocument(db, cipher, { ownerId: owner.id, title: "A", markdown: `[b](/d/${input})\n`, setId })
    ).id;
    await createDocument(db, cipher, { ownerId: owner.id, title: "B", markdown: "no links\n", setId });
    await publishVersion(db, cipher, {
      documentId: input,
      markdown: "# Brief\nv2\n",
      via: "editor",
      createdById: owner.id,
    });
    const view = await inputChangesFor(db, as(owner), { setId });
    expect(view.groups.map((g) => [g.documentId, g.title, g.lines.map((l) => l.title)])).toEqual([[a, "A", ["Brief"]]]);
    await expect(inputChangesFor(db, as(reader), { setId })).rejects.toThrow("work_not_found");
  });
});
