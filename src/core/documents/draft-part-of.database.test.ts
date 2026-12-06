/**
 * A draft whose set has moved on (draft-part-of.ts, #721 AA) against real PostgreSQL: another document of its set in
 * review names it ("Draft · part of <title>"), a finish that routed the set's group names the set, and the review
 * view, Work rows and MCP's reviewText say the same; a viewer who cannot read the document in review gets the set's
 * name. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { draftPartOf, draftPartOfText, partOfTitle } from "./draft-part-of.js";
import { getReviewView } from "./review.js";
import { createDocument } from "./service.js";
import { stateBadge } from "./review-state.js";

describe.skipIf(!process.env.DATABASE_URL)("a draft whose set has moved on (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const owner = `dpo-owner-${s}`;
  const other = `dpo-other-${s}`;
  const writer = `dpo-writer-${s}`;

  beforeAll(async () => {
    for (const id of [owner, other]) await db.principal.create({ data: { id, subject: id } });
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner, router: true },
    });
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: writer } });
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.agent.deleteMany({ where: { id: writer } });
    await db.principal.deleteMany({ where: { id: { in: [owner, other] } } });
    await db.$disconnect();
  });

  const setWith = async (name: string, titles: string[]) => {
    const set = await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name } });
    const ids: string[] = [];
    for (const title of titles) {
      const d = await createDocument(db, cipher, { ownerId: owner, title, markdown: `# ${title}\n` });
      await db.document.update({ where: { id: d.id }, data: { setId: set.id } });
      ids.push(d.id);
    }
    return { set, ids };
  };

  it("names the document in review, then the set once a finish routed its group; nothing for a lone draft", async () => {
    const { ids } = await setWith(`Directions ${s}`, ["Directions overview", "Direction A", "Direction B"]);
    const [overview, a, b] = ids;
    expect((await draftPartOf(db, [a, b])).size).toBe(0);
    await db.document.update({ where: { id: overview }, data: { reviewState: "in_review" } });
    const parts = await draftPartOf(db, [overview, a, b]);
    expect(parts.has(overview)).toBe(false);
    expect(parts.get(a)).toEqual({ documentId: overview, title: "Directions overview", setName: `Directions ${s}` });
    // A viewer who cannot read the overview is told the set.
    expect(partOfTitle(parts.get(a)!, () => false)).toBe(`Directions ${s}`);
    expect(draftPartOfText("Directions overview")).toBe("Draft · part of Directions overview");
    expect(stateBadge("draft", { partOf: "X" })).toBe("Draft · part of X");
    expect(stateBadge("in_review", { partOf: "X" })).toBe("Waiting");

    // The review view (page and MCP) for the owner, who reads the overview.
    const view = await getReviewView(db, a, { kind: "principal", principalId: owner });
    expect(view.partOf).toBe("Directions overview");
    expect(reviewPayload(view).reviewText).toContain(
      'Draft · part of "Directions overview". Nothing is being worked on it now',
    );

    // Another set: the overview finished and its finish routed the group.
    const routed = await setWith(`Routed ${s}`, ["Overview", "Draft"]);
    await db.document.update({ where: { id: routed.ids[0] }, data: { reviewState: "finished" } });
    const event = await db.documentReviewEvent.create({
      data: { documentId: routed.ids[0], kind: "finished", fromState: "draft", toState: "finished", versionNumber: 1 },
    });
    expect((await draftPartOf(db, [routed.ids[1]])).size).toBe(0);
    await db.reviewJob.create({
      data: { reviewEventId: event.id, setId: routed.set.id, routerAgentId: writer, outcome: "started" },
    });
    expect((await draftPartOf(db, [routed.ids[1]])).get(routed.ids[1])).toEqual({
      documentId: null,
      title: null,
      setName: `Routed ${s}`,
    });
  });
});
