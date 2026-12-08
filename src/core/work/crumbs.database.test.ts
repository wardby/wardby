/** The breadcrumb trail (spec §2b) against real PostgreSQL, one test per case the spec lists. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { crumbsFor } from "./crumbs.js";

describe.skipIf(!process.env.DATABASE_URL)("work crumbs (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const writer = `wc-writer-${s}`;
  const router = `wc-router-${s}`;
  const project = `WC${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const key = (n: number) => `${project}-${n}`;
  let ownerId: string;
  let outsiderId: string;
  const me = () => ({ kind: "principal" as const, principalId: ownerId });

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `wc-owner-${s}` } })).id;
    outsiderId = (await db.principal.create({ data: { subject: `wc-out-${s}` } })).id;
    await db.agent.create({ data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, outsiderId] } } });
    await db.$disconnect();
  });

  const newSet = async (name: string, routed = false) =>
    (
      await db.documentSet.create({
        data: { agentId: writer, ownerId, name, routerAgentId: routed ? router : null },
        select: { id: true },
      })
    ).id;
  const doc = async (title: string, setId?: string, markdown?: string) =>
    (
      await createDocument(db, cipher, {
        ownerId,
        title,
        markdown: markdown ?? `# ${title}\n`,
        agentId: writer,
        ...(setId ? { setId } : {}),
      })
    ).id;
  const item = async (n: number, title: string, parent?: number) =>
    (
      await db.workItem.create({
        data: { provider: "jira", key: key(n), scopeKey: project, title, parentKey: parent ? key(parent) : null },
      })
    ).id;
  const issue = (n: number) => `/d/?issue=jira:${key(n)}`;

  it("a share-link guest gets the plain title", async () => {
    const id = await doc("Release notes draft");
    const guest = { kind: "guest" as const, guestId: "g", shareLinkId: "l", permission: "view" as const };
    expect(await crumbsFor(db, id, guest, null)).toEqual([{ label: "Release notes draft v1", href: null }]);
    // A member who cannot read it gets no trail either.
    expect(await crumbsFor(db, id, { kind: "principal", principalId: outsiderId }, null)).toEqual([
      { label: "Release notes draft v1", href: null },
    ]);
  });

  it("an unnamed set is labelled with the first document the viewer can read, never an unreadable one", async () => {
    const unnamed = (await db.documentSet.create({ data: { agentId: writer, ownerId }, select: { id: true } })).id;
    await doc("Secret first draft", unnamed);
    const second = await doc("Shared second", unnamed);
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: second,
        granteeKind: "principal",
        granteePrincipalId: outsiderId,
        granteeKey: `principal:${outsiderId}`,
        level: "read",
      },
    });
    const trail = await crumbsFor(db, second, { kind: "principal", principalId: outsiderId }, null);
    expect(trail).toEqual([
      { label: "Work", href: "/d/" },
      { label: "Shared second", href: `/d/?work=${unnamed}#stage-${unnamed}`, projectHref: `/d/?work=${unnamed}` },
      { label: "Shared second v1", href: null },
    ]);
    expect(JSON.stringify(trail)).not.toContain("Secret");
    // The owner reads both: the first document names the set.
    expect((await crumbsFor(db, second, me(), null))[1].label).toBe("Secret first draft");
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: outsiderId } });
  });

  it("a document in no set and no project: Work / title", async () => {
    const id = await doc("Lone draft");
    expect(await crumbsFor(db, id, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: "Lone draft v1", href: null },
    ]);
  });

  it("an issue's set: Work / KEY title / set / title", async () => {
    const epic = await item(1, "Lead-to-cash");
    const stories = await newSet("Stories");
    const id = await doc("Story: quote to order", stories);
    await db.workIssueLink.create({ data: { workItemId: epic, setId: stories, source: "person" } });
    expect(await crumbsFor(db, id, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      // The project page its stage is on: ended work's Reopen project links it (#721 R15 1.4).
      { label: `${key(1)} Lead-to-cash`, href: issue(1), projectHref: issue(1) },
      { label: "Stories", href: `${issue(1)}#stage-${stories}` },
      { label: "Story: quote to order v1", href: null },
    ]);

    // Split work: a document with its own child ticket shows the ticket instead of the set.
    const child = await item(2, "Quote to order", 1);
    const story2 = await doc("Story: invoicing", stories);
    await db.workIssueLink.create({ data: { workItemId: child, documentId: story2, source: "created_ticket" } });
    expect(await crumbsFor(db, story2, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: `${key(1)} Lead-to-cash`, href: issue(1), projectHref: issue(1) },
      { label: `${key(2)} Quote to order`, href: issue(2) },
      { label: "Story: invoicing v1", href: null },
    ]);

    // A set attached to the child ticket (a plan): Work / epic / child / title.
    const plan = await newSet("Plan set");
    const planDoc = await doc("Plan #52", plan);
    await db.workIssueLink.create({ data: { workItemId: child, setId: plan, source: "run" } });
    expect((await crumbsFor(db, planDoc, me(), null)).map((c) => c.label)).toEqual([
      "Work",
      `${key(1)} Lead-to-cash`,
      `${key(2)} Quote to order`,
      "Plan #52 v1",
    ]);
  });

  it("a document with its own issue in a set with no issue shows its own issue's trail", async () => {
    await item(5, "Billing epic");
    const ticket = await item(6, "Invoice story", 5);
    const loose = await newSet("Unlinked stories");
    const story = await doc("Story: invoice", loose);
    await db.workIssueLink.create({ data: { workItemId: ticket, documentId: story, source: "created_ticket" } });
    expect(await crumbsFor(db, story, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: `${key(5)} Billing epic`, href: issue(5) },
      { label: `${key(6)} Invoice story`, href: issue(6) },
      { label: "Story: invoice v1", href: null },
    ]);
    // Its own issue is a root: Work / KEY title / title (the set is not a stage of that issue).
    const root = await item(7, "Standalone ticket");
    const other = await doc("Story: other", loose);
    await db.workIssueLink.create({ data: { workItemId: root, documentId: other, source: "created_ticket" } });
    expect(await crumbsFor(db, other, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: `${key(7)} Standalone ticket`, href: issue(7) },
      { label: "Story: other v1", href: null },
    ]);
  });

  it("no issue yet: Work / first set / set / title; an input in no set opened from a set's rail uses that set's trail", async () => {
    const first = await newSet("Lead-to-cash concepts", true);
    const concept = await doc("Concept A", first);
    const second = await newSet("Concept B round", true);
    const b = await doc("Concept B", second, `# B\n\nFrom [A](/d/${concept}).\n`);
    expect(await crumbsFor(db, b, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: "Lead-to-cash concepts", href: `/d/?work=${first}` },
      { label: "Concept B round", href: `/d/?work=${first}#stage-${second}`, projectHref: `/d/?work=${first}` },
      { label: "Concept B v1", href: null },
    ]);
    // The first set itself: the project is the set, so it shows once.
    expect(await crumbsFor(db, concept, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: "Lead-to-cash concepts", href: `/d/?work=${first}#stage-${first}`, projectHref: `/d/?work=${first}` },
      { label: "Concept A v1", href: null },
    ]);
    // Concept A opened from the second set's rail (?set=) still shows its own stage, as its rail does (#721 R16 P10):
    // never the stage the reader came from.
    expect(await crumbsFor(db, concept, me(), second)).toEqual(await crumbsFor(db, concept, me(), null));
    // A document in no set (a brief, a plain input) opened from a set's rail takes that set's trail.
    const brief = await doc("Plain input");
    expect((await crumbsFor(db, brief, me(), second)).map((c) => c.label)).toEqual([
      "Work",
      "Lead-to-cash concepts",
      "Concept B round",
      "Plain input v1",
    ]);
    // A ?set= the viewer cannot read is ignored.
    const foreign = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: outsiderId, name: "Foreign" },
        select: { id: true },
      })
    ).id;
    await db.document.create({ data: { title: "Foreign doc", ownerId: outsiderId, setId: foreign } });
    expect((await crumbsFor(db, concept, me(), foreign)).map((c) => c.label)).not.toContain("Foreign");
    await db.document.deleteMany({ where: { setId: foreign } });
    await db.documentSet.delete({ where: { id: foreign } });
  });

  it("no project and no brief: the stage crumb is the stage's name, beside the first set's (#721 D-R16-6)", async () => {
    const staged = (name: string, stage: string) =>
      db.documentSet
        .create({ data: { agentId: writer, ownerId, name, stage, routerAgentId: router }, select: { id: true } })
        .then((x) => x.id);
    const first = await staged(`r14-${s.slice(0, 8)}-saved-card-reminders-directions`, "Directions");
    const overview = await doc("Directions overview", first);
    const second = await staged(`r14-${s.slice(0, 8)}-saved-card-reminders-critique`, "Critique");
    const critique = await doc("Critique: saved card reminders", second, `# C\n\nFrom [O](/d/${overview}).\n`);
    const labels = (await crumbsFor(db, critique, me(), null)).map((c) => c.label);
    expect(labels).toEqual([
      "Work",
      `r14 ${s.slice(0, 8)} saved card reminders directions`,
      "Critique",
      "Critique: saved card reminders v1",
    ]);
  });
});
