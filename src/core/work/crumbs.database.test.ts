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
    await db.document.deleteMany({ where: { ownerId: { in: [ownerId, outsiderId] } } });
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
      { label: "Shared second", href: `/d/?work=${unnamed}#stage-${unnamed}` },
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

  it("a loose set on an issue: Work / KEY title / set / title", async () => {
    const epic = await item(1, "Lead-to-cash");
    const stories = await newSet("Stories");
    const id = await doc("Story: quote to order", stories);
    await db.workIssueLink.create({ data: { workItemId: epic, setId: stories, source: "person" } });
    expect(await crumbsFor(db, id, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: `${key(1)} Lead-to-cash`, href: issue(1) },
      { label: "Stories", href: `${issue(1)}#stage-${stories}` },
      { label: "Story: quote to order v1", href: null },
    ]);
  });

  it("a document with its own issue in a set with no issue shows its own issue, with no walk to a parent", async () => {
    await item(5, "Billing epic");
    const ticket = await item(6, "Invoice story", 5);
    const loose = await newSet("Unlinked stories");
    const story = await doc("Story: invoice", loose);
    await db.workIssueLink.create({ data: { workItemId: ticket, documentId: story, source: "created_ticket" } });
    expect(await crumbsFor(db, story, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: `${key(6)} Invoice story`, href: issue(6) },
      { label: "Story: invoice v1", href: null },
    ]);
  });

  it("a reader of a later stage only sees no name for the first stage it cannot read", async () => {
    const first = await newSet("Hidden first stage", true);
    await doc("Hidden doc", first);
    const theirs = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: outsiderId, name: "Their stage" },
        select: { id: true },
      })
    ).id;
    const mine = await db.document.create({
      data: { title: "Their doc", ownerId: outsiderId, setId: theirs },
      select: { id: true },
    });
    const p = await db.project.create({
      data: { ownerId, routerAgentId: router, triggerKind: "request" },
      select: { id: true },
    });
    await db.stage.create({ data: { projectId: p.id, position: 0, label: "Secret label", setId: first } });
    await db.stage.create({ data: { projectId: p.id, position: 1, label: "Theirs", setId: theirs } });
    const labels = (await crumbsFor(db, mine.id, { kind: "principal", principalId: outsiderId }, null)).map(
      (c) => c.label,
    );
    expect(labels).toEqual(["Work", "Project", "Their stage", "Their doc v0"]);
    expect(labels.join(" ")).not.toMatch(/Secret label|Hidden first stage/);
  });

  it("a set in a stored project: Work / project / set / title; an input opened from a set's rail uses that set's trail", async () => {
    const first = await newSet("Lead-to-cash concepts", true);
    const concept = await doc("Concept A", first);
    const second = await newSet("Concept B round", true);
    const b = await doc("Concept B", second, `# B\n\nFrom [A](/d/${concept}).\n`);
    const p = await db.project.create({
      data: { ownerId, routerAgentId: router, triggerKind: "request" },
      select: { id: true },
    });
    await db.stage.create({ data: { projectId: p.id, position: 0, label: "Concepts", setId: first } });
    await db.stage.create({ data: { projectId: p.id, position: 1, label: "Round two", setId: second } });
    const href = `/d/?project=${p.id}`;
    expect(await crumbsFor(db, b, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: "Lead-to-cash concepts", href },
      { label: "Concept B round", href: `${href}#stage-${second}` },
      { label: "Concept B v1", href: null },
    ]);
    // The first stage's set: the project is named after it, so it shows once.
    expect(await crumbsFor(db, concept, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: "Lead-to-cash concepts", href: `${href}#stage-${first}` },
      { label: "Concept A v1", href: null },
    ]);
    // Concept A opened from the second set's rail (?set=) shows the second set's trail.
    expect((await crumbsFor(db, concept, me(), second)).map((c) => c.label)).toEqual([
      "Work",
      "Lead-to-cash concepts",
      "Concept B round",
      "Concept A v1",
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

    // With an issue, the project crumb is the issue.
    await item(8, "Concepts epic");
    const workItem = await db.workItem.findUniqueOrThrow({
      where: { provider_key: { provider: "jira", key: key(8) } },
      select: { id: true },
    });
    await db.project.update({ where: { id: p.id }, data: { workItemId: workItem.id } });
    expect(await crumbsFor(db, b, me(), null)).toEqual([
      { label: "Work", href: "/d/" },
      { label: `${key(8)} Concepts epic`, href: issue(8) },
      { label: "Concept B round", href: `${issue(8)}#stage-${second}` },
      { label: "Concept B v1", href: null },
    ]);
    await db.project.delete({ where: { id: p.id } });
  });
});
