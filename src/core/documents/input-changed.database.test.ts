/**
 * Input changed against real PostgreSQL (#721, design §5): a publish records its direct inputs' versions, an input
 * edit flags the document that links it, the author's next publish (a run of its agent; with no agent, its owner's own
 * save) or a person's Clear ends the flag while anyone else's save keeps it, an input's publish notifies its dependents, and Clear is a person's, with write
 * access, and never routed. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { principalGranteeKey } from "../grants.js";
import type { Viewer } from "./access.js";
import * as events from "./events.js";
import { clearInputChange, dependentsOf, inputChanged, inputVersionsFor } from "./input-changed.js";
import { getReviewView } from "./review.js";
import { createDocument, publishVersion } from "./service.js";
import { restoreVersion } from "./versions.js";

describe.skipIf(!process.env.DATABASE_URL)("input changed (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  let owner: Principal;
  let stranger: Principal;
  let reader: Principal;
  const principals: string[] = [];
  const agentId = `ic-agent-${s}`;
  const person = (id = owner.id): Viewer => ({ kind: "principal", principalId: id });

  const make = async (title: string, markdown = `# ${title}\n`, agent?: string) =>
    (await createDocument(db, cipher, { ownerId: owner.id, title, markdown, ...(agent ? { agentId: agent } : {}) })).id;
  /** A publish by a run of `agent` (the document's author when it is the document's agent). */
  const agentEdit = async (documentId: string, markdown: string, agent = agentId) => {
    const run = await db.run.create({ data: { agentId: agent } });
    return publishVersion(db, cipher, { documentId, markdown, via: "agent", runId: run.id });
  };
  const edit = (documentId: string, markdown: string) =>
    publishVersion(db, cipher, { documentId, markdown, via: "editor", createdById: owner.id });
  const flagged = async (id: string) => (await inputChanged(db, [id])).get(id) ?? [];

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `ic-owner-${s}` } });
    stranger = await db.principal.create({ data: { subject: `ic-stranger-${s}` } });
    reader = await db.principal.create({ data: { subject: `ic-reader-${s}` } });
    principals.push(owner.id, stranger.id, reader.id);
    for (const id of [agentId, `${agentId}-other`]) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id },
      });
    }
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.run.deleteMany({ where: { agentId: { in: [agentId, `${agentId}-other`] } } });
    await db.agent.deleteMany({ where: { id: { in: [agentId, `${agentId}-other`] } } });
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
    const dependent = await make("Dependent", `[in](/d/${input})\n`, agentId);
    await edit(input, "# Input\nchanged\n");
    expect(await flagged(dependent)).toHaveLength(1);
    await agentEdit(dependent, `[in](/d/${input}) updated\n`);
    expect(await flagged(dependent)).toEqual([]);
    expect(
      (await db.documentVersion.findFirstOrThrow({ where: { documentId: dependent, number: 2 } })).inputVersions,
    ).toEqual({
      [input]: 2,
    });
  });

  it("a_persons_save_or_another_agents_publish_keeps_the_flag", async () => {
    const input = await make("Input");
    const other = await make("Other");
    const dependent = await make("Dependent", `[in](/d/${input})\n`, agentId);
    await edit(input, "# Input\nchanged\n");
    // A person's save (the editor, the live copy's checkpoint) keeps what was recorded; a link new in it is recorded
    // at its current version.
    await edit(dependent, `[in](/d/${input}) and [other](/d/${other}) typed\n`);
    expect(await flagged(dependent)).toEqual([{ inputId: input, recorded: 1, current: 2 }]);
    expect(
      (await db.documentVersion.findFirstOrThrow({ where: { documentId: dependent, number: 2 } })).inputVersions,
    ).toEqual({ [input]: 1, [other]: 1 });
    // A run of another agent is not the author either.
    await agentEdit(dependent, `[in](/d/${input}) and [other](/d/${other}) typed more\n`, `${agentId}-other`);
    expect(await flagged(dependent)).toHaveLength(1);
    // The author's publish ends it.
    await agentEdit(dependent, `[in](/d/${input}) and [other](/d/${other}) rewritten\n`);
    expect(await flagged(dependent)).toEqual([]);
  });

  it("no_agent_the_owners_own_save_is_the_authors", async () => {
    const input = await make("Input");
    const dependent = await make("Dependent", `[in](/d/${input})\n`);
    await edit(input, "# Input\nchanged\n");
    expect(await flagged(dependent)).toHaveLength(1);
    // Someone else's save (the editor, or the live copy's checkpoint credited to them) keeps the flag.
    await publishVersion(db, cipher, {
      documentId: dependent,
      markdown: `[in](/d/${input}) by someone else\n`,
      via: "editor",
      createdById: stranger.id,
    });
    expect(await flagged(dependent)).toEqual([{ inputId: input, recorded: 1, current: 2 }]);
    // The owner restoring an earlier version keeps it too: that text was written against the older input.
    await restoreVersion(db, cipher, {
      documentId: dependent,
      viewer: person(),
      number: 1,
      baseNumber: 2,
      via: "editor",
    });
    expect(await flagged(dependent)).toHaveLength(1);
    // The owner's own save of a document with no agent is the author's: it ends the flag.
    await edit(dependent, `[in](/d/${input}) rewritten by its owner\n`);
    expect(await flagged(dependent)).toEqual([]);
    // On a document with an agent, the owner's save is not the author's.
    const agentDoc = await make("Agent dependent", `[in](/d/${input})\n`, agentId);
    await edit(input, "# Input\nchanged again\n");
    await edit(agentDoc, `[in](/d/${input}) owner typed\n`);
    expect(await flagged(agentDoc)).toHaveLength(1);
  });

  it("an_inputs_publish_notifies_its_dependents", async () => {
    const input = await make("Input");
    const dependent = await make("Dependent", `[in](/d/${input})\n`);
    const unrelated = await make("Unrelated");
    expect(await dependentsOf(db, input)).toEqual([dependent]);
    const spy = vi.spyOn(events, "notifyDocumentChange");
    try {
      await edit(input, "# Input\nchanged\n");
      const sent = spy.mock.calls.map(([, documentId, kind]) => ({ documentId, kind }));
      // The same id-only review event a review action sends, for the dependent; nothing for an unrelated document.
      expect(sent).toContainEqual({ documentId: dependent, kind: "review" });
      expect(sent.some((e) => e.documentId === unrelated)).toBe(false);
    } finally {
      spy.mockRestore();
    }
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
