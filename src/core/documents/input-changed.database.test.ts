/**
 * Input changed against real PostgreSQL (#721, design §5): a publish records its direct inputs' versions, an input
 * edit flags the document that links it, the author's next publish or a person's Clear ends the flag, and Clear
 * is a person's, with write access, and never routed. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { principalGranteeKey } from "../grants.js";
import type { Viewer } from "./access.js";
import { clearInputChange, inputChanged, inputVersionsFor } from "./input-changed.js";
import { getReviewView } from "./review.js";
import { createDocument, publishVersion } from "./service.js";

describe.skipIf(!process.env.DATABASE_URL)("input changed (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  let owner: Principal;
  let stranger: Principal;
  let reader: Principal;
  const principals: string[] = [];
  const person = (id = owner.id): Viewer => ({ kind: "principal", principalId: id });

  const make = async (title: string, markdown = `# ${title}\n`) =>
    (await createDocument(db, cipher, { ownerId: owner.id, title, markdown })).id;
  const edit = (documentId: string, markdown: string) =>
    publishVersion(db, cipher, { documentId, markdown, via: "editor", createdById: owner.id });
  const flagged = async (id: string) => (await inputChanged(db, [id])).get(id) ?? [];

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `ic-owner-${s}` } });
    stranger = await db.principal.create({ data: { subject: `ic-stranger-${s}` } });
    reader = await db.principal.create({ data: { subject: `ic-reader-${s}` } });
    principals.push(owner.id, stranger.id, reader.id);
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  it("publish_records_input_versions", async () => {
    const input = await make("Input");
    await edit(input, "# Input\nv2\n");
    const ghost = "cghostghostghostghostghos1";
    const dependent = await make("Dependent", `See [in](/d/${input}) and [gone](/d/${ghost}).\n`);
    const version = await db.documentVersion.findFirstOrThrow({ where: { documentId: dependent, number: 1 } });
    // Existing documents only, at their current version.
    expect(version.inputVersions).toEqual({ [input]: 2 });
    expect(await inputVersionsFor(db, { format: "markdown", markdown: `[x](/d/${input})` })).toEqual({ [input]: 2 });
    expect(await inputVersionsFor(db, { format: "markdown", markdown: "no links" })).toEqual({});
    expect(await flagged(dependent)).toEqual([]);
  });

  it("input_edit_flags_dependent", async () => {
    const input = await make("Input");
    const dependent = await make("Dependent", `[in](/d/${input})\n`);
    await edit(input, "# Input\nchanged\n");
    expect(await flagged(dependent)).toEqual([{ inputId: input, recorded: 1, current: 2 }]);
    // An archived input flags nothing.
    await db.document.update({ where: { id: input }, data: { reviewState: "archived" } });
    expect(await flagged(dependent)).toEqual([]);
    // The review view says so, and who may clear it.
    await db.document.update({ where: { id: input }, data: { reviewState: "draft" } });
    const view = await getReviewView(db, dependent, person());
    expect(view.flags.inputChanged).toEqual([{ inputId: input, recorded: 1, current: 2 }]);
    expect(view.can.clearInputChange).toBe(true);
  });

  it("author_publish_clears", async () => {
    const input = await make("Input");
    const dependent = await make("Dependent", `[in](/d/${input})\n`);
    await edit(input, "# Input\nchanged\n");
    expect(await flagged(dependent)).toHaveLength(1);
    await edit(dependent, `[in](/d/${input}) updated\n`);
    expect(await flagged(dependent)).toEqual([]);
    expect(
      (await db.documentVersion.findFirstOrThrow({ where: { documentId: dependent, number: 2 } })).inputVersions,
    ).toEqual({
      [input]: 2,
    });
  });

  it("person_clear_clears_until_next_input_edit", async () => {
    const input = await make("Input");
    const dependent = await make("Dependent", `[in](/d/${input})\n`);
    await edit(input, "# Input\nchanged\n");
    await clearInputChange(db, { documentId: dependent, viewer: person() });
    expect(await flagged(dependent)).toEqual([]);
    const row = await db.document.findUniqueOrThrow({ where: { id: dependent } });
    expect(row.inputChangeClearedById).toBe(owner.id);
    expect(row.inputChangeClearedAt).toBeInstanceOf(Date);
    expect(row.inputVersionsCleared).toEqual({ [input]: 2 });
    // One event, never routed.
    const events = await db.documentReviewEvent.findMany({
      where: { documentId: dependent, kind: "input_change_cleared" },
    });
    expect(events).toHaveLength(1);
    expect(await db.reviewJob.count({ where: { reviewEventId: events[0].id } })).toBe(0);
    // The next edit of the input flags it again.
    await edit(input, "# Input\nchanged again\n");
    expect(await flagged(dependent)).toEqual([{ inputId: input, recorded: 1, current: 3 }]);
  });

  it("clear_is_a_persons_with_write_access", async () => {
    const input = await make("Input");
    const dependent = await make("Dependent", `[in](/d/${input})\n`);
    await edit(input, "# Input\nchanged\n");
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: dependent,
        granteeKind: "principal",
        granteePrincipalId: reader.id,
        granteeKey: principalGranteeKey(reader.id),
        level: "read",
      },
    });
    await expect(clearInputChange(db, { documentId: dependent, viewer: person(reader.id) })).rejects.toThrow(
      "document_review_forbidden",
    );
    await expect(clearInputChange(db, { documentId: dependent, viewer: person(stranger.id) })).rejects.toThrow(
      "document_not_found",
    );
    await expect(
      clearInputChange(db, { documentId: dependent, viewer: { kind: "agent", agentId: "a", runId: "r" } }),
    ).rejects.toThrow("document_review_forbidden");
    expect(await flagged(dependent)).toHaveLength(1);
    // The reader cannot read the input: the flag stands, but its versions are not shown to them.
    expect((await getReviewView(db, dependent, person(reader.id))).flags.inputChanged).toEqual([
      { inputId: input, recorded: null, current: null },
    ]);
    expect((await getReviewView(db, dependent, person())).flags.inputChanged).toEqual([
      { inputId: input, recorded: 1, current: 2 },
    ]);
  });
});
