/** Recently opened (spec §2, D7) against real PostgreSQL: throttled to once a minute, 200 kept, readable only. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { recentFor, recordVisit, RECENT_SHOWN, VISITS_KEPT } from "./visits.js";

describe.skipIf(!process.env.DATABASE_URL)("work visits (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const s = randomUUID();
  const project = `WV${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  let me: string;
  let other: string;

  beforeAll(async () => {
    me = (await db.principal.create({ data: { subject: `wv-me-${s}` } })).id;
    other = (await db.principal.create({ data: { subject: `wv-other-${s}` } })).id;
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: { in: [me, other] } } });
    await db.documentSet.deleteMany({ where: { ownerId: me } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.principal.deleteMany({ where: { id: { in: [me, other] } } });
    await db.$disconnect();
  });

  const doc = async (title: string, ownerId = me, setId?: string) =>
    (await db.document.create({ data: { title, ownerId, ...(setId ? { setId } : {}) } })).id;
  const visitedAt = async (documentId: string) =>
    (await db.documentVisit.findUnique({ where: { principalId_documentId: { principalId: me, documentId } } }))
      ?.visitedAt;

  it("a visit within a minute of the last is not written again", async () => {
    const id = await doc("Throttled");
    const t0 = new Date("2026-11-01T10:00:00Z");
    await recordVisit(db, me, id, t0);
    await recordVisit(db, me, id, new Date(t0.getTime() + 30_000));
    expect((await visitedAt(id))?.getTime()).toBe(t0.getTime());
    await recordVisit(db, me, id, new Date(t0.getTime() + 61_000));
    expect((await visitedAt(id))?.getTime()).toBe(t0.getTime() + 61_000);
  });

  it("keeps the newest 200 per person", async () => {
    const ids: string[] = [];
    for (let i = 0; i < VISITS_KEPT + 5; i++) ids.push(await doc(`Cap ${i}`));
    const base = new Date("2026-11-02T00:00:00Z").getTime();
    for (let i = 0; i < ids.length; i++) await recordVisit(db, me, ids[i], new Date(base + i * 1000));
    expect(await db.documentVisit.count({ where: { principalId: me } })).toBe(VISITS_KEPT);
    // The oldest visits went (the earlier test's row and the first of these).
    expect(await visitedAt(ids[0])).toBeUndefined();
    expect(await visitedAt(ids[ids.length - 1])).toBeDefined();
  });

  it("recently opened shows the newest 5 the person can still read, with the set's issue key", async () => {
    const setId = (await db.documentSet.create({ data: { agentId: await agentId(), ownerId: me, name: "S" } })).id;
    const item = await db.workItem.create({ data: { provider: "jira", key: `${project}-1`, scopeKey: project } });
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "person" } });
    const inSet = await doc("In set", me, setId);
    const hidden = await doc("Not mine", other);
    const future = new Date("2030-01-01T00:00:00Z").getTime();
    const mine: string[] = [];
    for (let i = 0; i < 5; i++) mine.push(await doc(`Recent ${i}`));
    for (let i = 0; i < 5; i++) await recordVisit(db, me, mine[i], new Date(future + i * 1000));
    await recordVisit(db, me, inSet, new Date(future + 10_000));
    await recordVisit(db, me, hidden, new Date(future + 20_000));

    const recent = await recentFor(db, me);
    expect(recent).toHaveLength(RECENT_SHOWN);
    expect(recent.map((r) => r.documentId)).toEqual([inSet, mine[4], mine[3], mine[2], mine[1]]);
    expect(recent[0]).toMatchObject({ setId, title: "In set", kind: "document", issueKey: `${project}-1` });
    expect(recent[1].issueKey).toBeNull();
    // No brief behind this set: no project name (#721 R15 3.3), never the set's slug.
    expect(recent[0].feature).toBeNull();
    // Another person never sees these visits.
    expect(await recentFor(db, other)).toEqual([]);
  });

  let agent: string | undefined;
  async function agentId(): Promise<string> {
    if (agent) return agent;
    agent = `wv-agent-${s}`;
    await db.agent.create({
      data: { id: agent, name: agent, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: me },
    });
    return agent;
  }
  afterAll(async () => {
    if (agent) await db.agent.deleteMany({ where: { id: agent } });
  });
});
