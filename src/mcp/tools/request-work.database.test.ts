import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import type { McpProviders } from "../context.js";
import { buildMcpServer } from "../server.js";
import { SCOPES_SUPPORTED } from "../auth/resource-server.js";
import { registerRequestWorkTool } from "./request-work.js";
import { registerTriggerTool } from "./trigger.js";
import { createPlanDocumentSet, ensureNamedSet } from "../../core/documents/sets.js";
import { documentAccess } from "../../core/documents/access.js";
import { listDocumentsFor } from "../../core/documents/list.js";
import { createDocument } from "../../core/documents/service.js";
import { requesterForRun } from "../../core/router-project.js";

const db = createPrismaClient();
const principalIds: string[] = [];
const documentIds: string[] = [];
const agentIds: string[] = [];
const CANONICAL = "https://host/mcp";
const tag = randomUUID().slice(0, 8);
const jiraProject = `RW${tag.toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
const executor = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
const cipher = { keyId: () => "test", encrypt: async (v: string) => v, decrypt: async (v: string) => v };

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `request-work-${randomUUID()}` } });
  principalIds.push(p.id);
  return p;
}
async function agent(ownerId: string, name: string, data: Record<string, unknown> = {}) {
  const a = await db.agent.create({
    data: {
      name: `${name}-${tag}`,
      systemPrompt: "route",
      model: "claude-sonnet-5-5",
      budgetUsd: 2,
      ownerId,
      ...data,
    },
  });
  agentIds.push(a.id);
  return a;
}
async function connect(who: Principal, tool = "request_work") {
  const providers = { executor } as unknown as McpProviders;
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL } });
  mcp.setFixedContext({
    principal: who,
    scopes: new Set(SCOPES_SUPPORTED),
    roles: [],
    canonicalUri: CANONICAL,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  });
  registerRequestWorkTool(mcp);
  registerTriggerTool(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  return async (args: Record<string, unknown>) => {
    const result = (await client.callTool({ name: tool, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    return { isError: result.isError === true, text: result.content[0].text };
  };
}

async function document(ownerId: string, title: string) {
  const d = await db.document.create({ data: { title, ownerId } });
  documentIds.push(d.id);
  return d;
}

afterAll(async () => {
  await db.reviewJob.deleteMany({ where: { routerAgentId: { in: agentIds } } });
  await db.document.deleteMany({ where: { ownerId: { in: principalIds } } });
  await db.documentSet.deleteMany({ where: { agentId: { in: agentIds } } });
  await db.runDocumentGrant.deleteMany({ where: { documentId: { in: documentIds } } });
  await db.runAttribution.deleteMany({ where: { run: { agentId: { in: agentIds } } } });
  await db.run.deleteMany({ where: { agentId: { in: agentIds } } });
  await db.document.deleteMany({ where: { id: { in: documentIds } } });
  await db.workItem.deleteMany({ where: { provider: "jira", key: { startsWith: `${jiraProject}-` } } });
  await db.resourceGrant.deleteMany({ where: { resourceType: "agent", resourceId: { in: agentIds } } });
  await db.agent.deleteMany({ where: { id: { in: agentIds } } });
  await db.principal.deleteMany({ where: { id: { in: principalIds } } });
  await db.$disconnect();
});

describe("request_work", () => {
  it("ranks only routers the caller can run, and starts nothing", async () => {
    const me = await principal();
    const other = await principal();
    const mine = await agent(me.id, "mobile-router", { router: true, description: "mobile app screens and design" });
    await agent(other.id, "hidden-router", { router: true, description: "mobile design too" });
    const shared = await agent(other.id, "shared-router", { router: true, description: "mobile design shared" });
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: shared.id,
        granteeKind: "principal",
        granteePrincipalId: me.id,
        granteeKey: `principal:${me.id}`,
        level: "execute",
      },
    });
    const readOnly = await agent(other.id, "readonly-router", { router: true, description: "mobile design read" });
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: readOnly.id,
        granteeKind: "principal",
        granteePrincipalId: me.id,
        granteeKey: `principal:${me.id}`,
        level: "read",
      },
    });
    const call = await connect(me);
    const before = await db.run.count({ where: { agentId: { in: agentIds } } });
    const ranked = await call({ request: "mobile design for checkout" });
    expect(ranked.isError).toBe(false);
    expect(
      JSON.parse(ranked.text)
        .routers.map((r: { id: string }) => r.id)
        .sort(),
    ).toEqual([mine.id, shared.id].sort());
    expect(await db.run.count({ where: { agentId: { in: agentIds } } })).toBe(before);

    const none = JSON.parse((await call({ request: "quarterly taxes" })).text);
    expect(none.routers).toEqual([]);
    expect(none.yours.sort()).toEqual([mine.name, shared.name].sort());
    expect(none.yours).not.toContain(`hidden-router-${tag}`);
    expect(none.yours).not.toContain(readOnly.name);
  });

  it("with router starts a run with the request as its task and a job pointing at that run", async () => {
    const me = await principal();
    const router = await agent(me.id, "starter", { router: true, description: "anything" });
    const call = await connect(me);
    const out = await call({ request: "please plan the checkout", router: router.id });
    expect(out.isError).toBe(false);
    const body = JSON.parse(out.text);
    expect(body.router).toEqual({ id: router.id, name: router.name });
    const run = await db.run.findUniqueOrThrow({ where: { id: body.runId } });
    expect(run.taskOverride).toBe("please plan the checkout");
    expect(run.trigger).toBe("manual");
    expect(run.triggeredById).toBe(me.id);
    const job = await db.reviewJob.findFirstOrThrow({ where: { routerAgentId: router.id } });
    expect(job.routerRunId).toBe(run.id);
    expect(job.outcome).toBe("started");
    expect(job.reviewEventId.startsWith("request:")).toBe(true);
    expect(job.documentId).toBeNull();
    // The hand-off made the project before the run started; it has no stage until the router's runs make a set.
    expect(run.projectId).not.toBeNull();
    const project = await db.project.findUniqueOrThrow({ where: { id: run.projectId! }, include: { stages: true } });
    expect(project).toMatchObject({
      ownerId: me.id,
      routerAgentId: router.id,
      triggerKind: "request",
      triggerRef: job.id,
    });
    expect(project.stages).toEqual([]);
  });

  it("startAt stores the project's start stage and the task carries the router's stage list", async () => {
    const me = await principal();
    const router = await agent(me.id, "staged", {
      router: true,
      description: "anything",
      stages: [
        { label: "Directions", shape: "options", optional: false },
        { label: "Critique", shape: "single", optional: false },
      ],
    });
    const call = await connect(me);
    const out = await call({ request: "critique the checkout", router: router.id, startAt: "critique" });
    expect(out.isError).toBe(false);
    const run = await db.run.findUniqueOrThrow({ where: { id: JSON.parse(out.text).runId } });
    const project = await db.project.findUniqueOrThrow({ where: { id: run.projectId! } });
    expect(project.startStage).toBe("Critique");
    expect(run.taskOverride).toBe(
      [
        "critique the checkout",
        "",
        "Stages (your stage list, in order): Directions (options, not run), Critique (single).",
        "Name a stage's set after its label (a set named Critique becomes the Critique stage); you cannot add a stage that is not on the list.",
        "When you delegate the work that starts a stage, pass its label as stage; a stage starts once, so if the delegation is refused with stage_exists, it was already started: do not start it again.",
      ].join("\n"),
    );
  });

  it("refuses a startAt that is not on the router's list, or a router with no list, with project_stage_unknown", async () => {
    const me = await principal();
    const staged = await agent(me.id, "staged-refuse", {
      router: true,
      description: "anything",
      stages: [{ label: "Directions", shape: "options", optional: false }],
    });
    const plain = await agent(me.id, "unstaged", { router: true, description: "anything" });
    const call = await connect(me);
    for (const router of [staged.id, plain.id]) {
      const out = await call({ request: "go", router, startAt: "Critique" });
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(/^project_stage_unknown: /);
      expect(await db.reviewJob.count({ where: { routerAgentId: router } })).toBe(0);
    }
    const noRouter = await call({ request: "go", startAt: "Directions" });
    expect(noRouter.isError).toBe(true);
    expect(noRouter.text).toContain("startAt");
  });

  it("documents: the router run may read them, and its task lists them after the request", async () => {
    const me = await principal();
    const router = await agent(me.id, "with-docs", { router: true, description: "anything" });
    const source = await document(me.id, "Epic\nsource");
    const brief = await document(me.id, "Brief");
    const call = await connect(me);
    const out = await call({
      request: "start checkout at Epic",
      router: router.id,
      documents: [source.id, brief.id, source.id],
    });
    expect(out.isError).toBe(false);
    const run = await db.run.findUniqueOrThrow({ where: { id: JSON.parse(out.text).runId } });
    const grants = await db.runDocumentGrant.findMany({ where: { runId: run.id }, select: { documentId: true } });
    expect(grants.map((g) => g.documentId).sort()).toEqual([source.id, brief.id].sort());
    expect(run.taskOverride).toBe(
      [
        "start checkout at Epic",
        "",
        `Documents for this request (read them with doc_get): ${source.id} (Epic source), ${brief.id} (Brief).`,
      ].join("\n"),
    );
    // A per-run grant only: no standing share was made.
    expect(
      await db.resourceGrant.count({ where: { resourceType: "document", resourceId: { in: [source.id, brief.id] } } }),
    ).toBe(0);
  });

  it("documents: one the caller cannot read refuses the request, and nothing starts", async () => {
    const me = await principal();
    const other = await principal();
    const router = await agent(me.id, "docs-refused", { router: true, description: "anything" });
    const mine = await document(me.id, "Mine");
    const theirs = await document(other.id, "THEIR-SECRET-TITLE");
    const call = await connect(me);
    for (const ids of [[mine.id, theirs.id], ["no-such-document"]]) {
      const out = await call({ request: "go", router: router.id, documents: ids });
      expect(out.isError).toBe(true);
      expect(out.text).toContain("document_not_found");
      expect(out.text).not.toContain("THEIR-SECRET-TITLE");
    }
    expect(await db.reviewJob.count({ where: { routerAgentId: router.id } })).toBe(0);
    expect(await db.project.count({ where: { routerAgentId: router.id } })).toBe(0);
    // Without router, documents are ignored: the ranking answers as before.
    const ranked = await call({ request: "anything", documents: [theirs.id] });
    expect(ranked.isError).toBe(false);
  });

  it("issue: the router run counts toward a tracked issue", async () => {
    const me = await principal();
    const router = await agent(me.id, "with-issue", { router: true, description: "anything" });
    await db.agentIssueProject.create({
      data: { agentId: router.id, provider: "jira", projectKey: jiraProject, access: "read", authorizedById: me.id },
    });
    const call = await connect(me);
    const out = await call({ request: "go", router: router.id, issue: `jira:${jiraProject.toLowerCase()}-7` });
    expect(out.isError).toBe(false);
    const runId = JSON.parse(out.text).runId as string;
    const attribution = await db.runAttribution.findUniqueOrThrow({ where: { runId }, include: { workItem: true } });
    expect(attribution.source).toBe("routed");
    expect(attribution.workItem).toMatchObject({ provider: "jira", key: `${jiraProject}-7` });
  });

  it("issue: one no agent of the caller's tracks, or not a ref, refuses the request", async () => {
    const me = await principal();
    const router = await agent(me.id, "issue-refused", { router: true, description: "anything" });
    const call = await connect(me);
    const untracked = await call({ request: "go", router: router.id, issue: "jira:NOPE-1" });
    expect(untracked.isError).toBe(true);
    expect(untracked.text).toContain("issue_not_tracked");
    const bad = await call({ request: "go", router: router.id, issue: "MMK 1860" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("invalid_request");
    expect(bad.text).not.toContain("MMK 1860");
    expect(await db.reviewJob.count({ where: { routerAgentId: router.id } })).toBe(0);
  });

  it("trigger_agent documents: a router run may read them and its task lists them; other agents are refused", async () => {
    const me = await principal();
    const other = await principal();
    const router = await agent(me.id, "trigger-docs", { router: true, description: "anything" });
    const plain = await agent(me.id, "trigger-plain");
    const source = await document(me.id, "Source");
    const theirs = await document(other.id, "Theirs");
    const trigger = await connect(me, "trigger_agent");
    const out = await trigger({ agentId: router.id, task: "go", documents: [source.id] });
    expect(out.isError).toBe(false);
    const run = await db.run.findUniqueOrThrow({ where: { id: JSON.parse(out.text).runId } });
    expect(run.taskOverride).toBe(`go\n\nDocuments for this request (read them with doc_get): ${source.id} (Source).`);
    expect(await db.runDocumentGrant.findMany({ where: { runId: run.id }, select: { documentId: true } })).toEqual([
      { documentId: source.id },
    ]);
    const unreadable = await trigger({ agentId: router.id, documents: [theirs.id] });
    expect(unreadable.isError).toBe(true);
    expect(unreadable.text).toContain("document_not_found");
    const notRouter = await trigger({ agentId: plain.id, documents: [source.id] });
    expect(notRouter.isError).toBe(true);
    expect(notRouter.text).toContain("documents: only for a router agent");
    expect(await db.run.count({ where: { agentId: plain.id } })).toBe(0);
  });

  it("refuses an agent that is not a router, without echoing the request", async () => {
    const me = await principal();
    const plain = await agent(me.id, "plain");
    const call = await connect(me);
    const out = await call({ request: "SECRET-REQUEST-TEXT", router: plain.id });
    expect(out.isError).toBe(true);
    expect(out.text).toContain("review_router_invalid");
    expect(out.text).not.toContain("SECRET-REQUEST-TEXT");
    expect(await db.reviewJob.count({ where: { routerAgentId: plain.id } })).toBe(0);
  });

  it("refuses a router the caller cannot run as trigger_agent does", async () => {
    const me = await principal();
    const other = await principal();
    const theirs = await agent(other.id, "theirs", { router: true, description: "x" });
    const readOnly = await agent(other.id, "read-only", { router: true, description: "x" });
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: readOnly.id,
        granteeKind: "principal",
        granteePrincipalId: me.id,
        granteeKey: `principal:${me.id}`,
        level: "read",
      },
    });
    const call = await connect(me);
    const hidden = await call({ request: "work", router: theirs.id });
    expect(hidden.isError).toBe(true);
    expect(hidden.text).toMatch(/not found/i);
    const denied = await call({ request: "work", router: readOnly.id });
    expect(denied.isError).toBe(true);
    expect(denied.text).not.toContain("review_router_invalid");
    expect(await db.run.count({ where: { agentId: { in: [theirs.id, readOnly.id] } } })).toBe(0);
    expect(await db.reviewJob.count({ where: { routerAgentId: { in: [theirs.id, readOnly.id] } } })).toBe(0);
  });

  it("lists a router everyone may run, and caps the no-match list at 20 names", async () => {
    const me = await principal();
    const other = await principal();
    const open = await agent(other.id, "open-router", { router: true, description: "zebra stripes" });
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: open.id,
        granteeKind: "everyone",
        granteeKey: "everyone",
        level: "execute",
      },
    });
    const call = await connect(me);
    const ranked = JSON.parse((await call({ request: "zebra stripes" })).text);
    expect(ranked.routers.map((r: { id: string }) => r.id)).toContain(open.id);
    for (let i = 0; i < 21; i++)
      await agent(me.id, `many-${String(i).padStart(2, "0")}`, { router: true, description: "q" });
    const none = JSON.parse((await call({ request: "nothing matches this wording" })).text);
    expect(none.yours).toHaveLength(20);
    expect([...none.yours].sort()).toEqual(none.yours);
  });

  it("refuses at persist when the router was switched off mid-dispatch, and keeps the job with its outcome", async () => {
    const me = await principal();
    const router = await agent(me.id, "flipped", { router: true, description: "x" });
    const stale = await db.agent.findUniqueOrThrow({ where: { id: router.id }, include: { codingProfile: true } });
    await db.agent.update({ where: { id: router.id }, data: { router: false } });
    const spy = vi.spyOn(db.agent, "findUnique").mockResolvedValueOnce(stale);
    const call = await connect(me);
    const out = await call({ request: "SECRET-REQUEST-TEXT", router: router.id });
    spy.mockRestore();
    expect(out.isError).toBe(true);
    expect(out.text).toContain("review_router_invalid");
    expect(await db.run.count({ where: { agentId: router.id } })).toBe(0);
    const job = await db.reviewJob.findFirstOrThrow({ where: { routerAgentId: router.id } });
    expect(job.outcome).toBe("review_router_invalid");
    expect(job.routerRunId).toBeNull();
    // Nothing was handed over, so no project stays.
    expect(await db.project.count({ where: { routerAgentId: router.id } })).toBe(0);
  });
  describe("a router that makes no project (routerProject none, #846)", () => {
    let n = 0;
    async function noProjectRouter() {
      n++;
      const owner = await principal();
      const asker = await principal();
      const router = await agent(owner.id, `no-project-${n}`, {
        router: true,
        routerProject: "none",
        description: "answers questions",
        stages: [{ label: "Report", shape: "single", optional: false }],
      });
      await db.resourceGrant.create({
        data: {
          resourceType: "agent",
          resourceId: router.id,
          granteeKind: "principal",
          granteePrincipalId: asker.id,
          granteeKey: `principal:${asker.id}`,
          level: "execute",
        },
      });
      const writer = await agent(owner.id, `analyst-${n}`, { description: "writes reports" });
      return { owner, asker, router, writer };
    }

    it("starts the router with no project, and its task carries no stage list", async () => {
      const { asker, router } = await noProjectRouter();
      const call = await connect(asker);
      const out = await call({ request: "how does billing work?", router: router.id });
      expect(out.isError).toBe(false);
      const run = await db.run.findUniqueOrThrow({ where: { id: JSON.parse(out.text).runId } });
      expect(run.projectId).toBeNull();
      expect(run.taskOverride).toBe("how does billing work?");
      expect(await db.project.count({ where: { routerAgentId: router.id } })).toBe(0);
      const job = await db.reviewJob.findFirstOrThrow({ where: { routerAgentId: router.id } });
      expect(job).toMatchObject({ routerRunId: run.id, outcome: "started", startedById: asker.id });
    });

    it("refuses startAt with project_stage_unknown, and starts nothing", async () => {
      const { asker, router } = await noProjectRouter();
      const call = await connect(asker);
      const out = await call({ request: "go", router: router.id, startAt: "Report" });
      expect(out.isError).toBe(true);
      expect(out.text).toMatch(/^project_stage_unknown: /);
      expect(await db.reviewJob.count({ where: { routerAgentId: router.id } })).toBe(0);
    });

    it("the person who asked reads the sets and documents its work writes; nobody else gains anything", async () => {
      const { owner, asker, router, writer } = await noProjectRouter();
      const stranger = await principal();
      const call = await connect(asker);
      const routerRunId = JSON.parse((await call({ request: "explain billing", router: router.id })).text).runId;
      const child = await db.run.create({ data: { agentId: writer.id, parentRunId: routerRunId } });
      expect(await requesterForRun(db, child.id)).toBe(asker.id);

      // A named set and a plan's shared set, both made in the run tree, record the person who asked.
      const setId = await ensureNamedSet(db, {
        agentId: writer.id,
        ownerId: owner.id,
        runId: child.id,
        name: "Report",
      });
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).requestedById).toBe(asker.id);
      const planSetShared = await db.$transaction((tx) =>
        createPlanDocumentSet(tx, { agentId: writer.id, ownerId: owner.id, runId: child.id }),
      );
      expect((await db.documentSet.findUniqueOrThrow({ where: { id: planSetShared } })).requestedById).toBe(asker.id);
      // No set is a stage: the router makes no project.
      expect(await db.stage.count({ where: { setId: { in: [setId, planSetShared] } } })).toBe(0);

      const inSet = await db.document.create({ data: { title: "Billing report", ownerId: owner.id, setId } });
      // A document the run tree writes in no set records the person who asked when it is created.
      const loose = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: "Loose note",
          markdown: "# Loose note",
          agentId: writer.id,
          via: "agent",
          runId: child.id,
        })
      ).id;
      expect((await db.document.findUniqueOrThrow({ where: { id: loose } })).requestedById).toBe(asker.id);
      const other = await db.document.create({ data: { title: "Unrelated", ownerId: owner.id } });
      documentIds.push(inSet.id, loose, other.id);
      const as = (p: Principal) => ({ kind: "principal" as const, principalId: p.id });
      expect(await documentAccess(db, inSet.id, as(asker))).toBe("read");
      expect(await documentAccess(db, loose, as(asker))).toBe("read");
      expect(await documentAccess(db, other.id, as(asker))).toBe("none");
      expect(await documentAccess(db, inSet.id, as(stranger))).toBe("none");
      expect(await documentAccess(db, inSet.id, as(owner))).toBe("owner");
      const listed = (await listDocumentsFor(db, asker.id, { limit: 50 })).rows.map((r) => r.id);
      expect(listed).toContain(inSet.id);
      expect(listed).toContain(loose);
      expect(listed).not.toContain(other.id);
      expect((await listDocumentsFor(db, asker.id, { limit: 50, ownedOnly: true })).rows).toEqual([]);

      // A later router run that a review action on that set started passes the same person on.
      const later = await db.run.create({ data: { agentId: router.id } });
      await db.reviewJob.create({
        data: {
          reviewEventId: `review-${randomUUID()}`,
          setId,
          routerAgentId: router.id,
          routerRunId: later.id,
          startedById: owner.id,
        },
      });
      const laterChild = await db.run.create({ data: { agentId: writer.id, parentRunId: later.id } });
      expect(await requesterForRun(db, laterChild.id)).toBe(asker.id);
      // And one started by a review action on the loose document.
      const onLoose = await db.run.create({ data: { agentId: router.id } });
      await db.reviewJob.create({
        data: {
          reviewEventId: `review-${randomUUID()}`,
          documentId: loose,
          routerAgentId: router.id,
          routerRunId: onLoose.id,
          startedById: owner.id,
        },
      });
      const onLooseChild = await db.run.create({ data: { agentId: writer.id, parentRunId: onLoose.id } });
      expect(await requesterForRun(db, onLooseChild.id)).toBe(asker.id);
    });

    it("a router that makes projects records no asker", async () => {
      const me = await principal();
      const router = await agent(me.id, "with-project", { router: true, description: "anything" });
      const writer = await agent(me.id, "writer-with-project", { description: "writes" });
      const call = await connect(me);
      const routerRunId = JSON.parse((await call({ request: "plan it", router: router.id })).text).runId;
      const child = await db.run.create({ data: { agentId: writer.id, parentRunId: routerRunId } });
      expect(await requesterForRun(db, child.id)).toBeNull();
      const made = await createDocument(db, cipher, {
        ownerId: me.id,
        title: "Plan note",
        markdown: "# Plan note",
        agentId: writer.id,
        via: "agent",
        runId: child.id,
      });
      documentIds.push(made.id);
      expect((await db.document.findUniqueOrThrow({ where: { id: made.id } })).requestedById).toBeNull();
    });
  });
});
