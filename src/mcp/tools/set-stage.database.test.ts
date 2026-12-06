/**
 * Stage labels per set (#721) against real PostgreSQL: doc_create's `stage` stores the router's declared spelling
 * only from the router's run tree, only with a set and only a declared stage (stage_unknown), and nothing is stored on
 * a refusal; a set's stage, once set, stays. list_work and get_project carry `stage` (lifted as text), the strip is
 * labelled and ordered by the router's current loopStages, a stage the router no longer declares still shows, and a
 * stage holding a secret value delivered to the agent is stored and shown only redacted. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { handleDocumentTool } from "../../core/document-tools.js";
import { createDocument } from "../../core/documents/service.js";
import { writeStage } from "../../core/documents/set-flags.js";
import { attachSecret, createSecret } from "../../core/secrets.js";
import { getProject } from "../../core/work/projects.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerDocumentTools } from "./documents.js";
import { registerWorkTools } from "./work.js";

describe.skipIf(!process.env.DATABASE_URL)("set stage labels (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const SECRET = `sk-fake-stage-${s.slice(0, 8)}`;
  const project = `SS${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  const router = `ss-router-${s}`;
  const writer = `ss-writer-${s}`;
  const outsider = `ss-outsider-${s}`;
  const secretName = `SS_KEY_${s.slice(0, 8).replace(/-/g, "_").toUpperCase()}`;
  let owner: Principal;
  let routerRun: string;
  let childRun: string;
  let outsiderRun: string;
  const setting = (id: string) => ({
    access: "write",
    reviewers: [id],
    finalApproverId: null,
    maxNewPerRun: 20,
    plans: [],
  });

  async function connect(p: Principal) {
    const providers = { secrets: cipher, executor: {} } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    const ctx: McpRequestContext = {
      principal: p,
      scopes: new Set(["documents:read", "documents:write"]),
      roles: [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    };
    mcp.setFixedContext(ctx);
    registerDocumentTools(mcp);
    registerWorkTools(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    return async (name: string, args: Record<string, unknown> = {}) => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { type: string; text: string }[];
      };
      const text = result.content[0].text;
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        // an error message
      }
      return { isError: Boolean(result.isError), text, json };
    };
  }

  const create = (runId: string, agentId: string, args: Record<string, unknown>) =>
    handleDocumentTool("doc_create", JSON.stringify({ markdown: "# x", ...args }), {
      db,
      cipher,
      agentId,
      runId,
    }).then((r) => JSON.parse(r));
  const stageOf = async (setId: string) => (await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).stage;

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `ss-owner-${s}` } });
    for (const id of [router, writer, outsider]) {
      await db.agent.create({
        data: {
          id,
          name: id,
          systemPrompt: "t",
          model: "t",
          budgetUsd: 1,
          ownerId: owner.id,
          documentTools: setting(owner.id),
          ...(id === router
            ? {
                router: true,
                description: "routes",
                loopStages: ["Epic", "Brief", "Design", "QA", `Keys ${SECRET}`],
              }
            : {}),
        },
      });
    }
    await createSecret(secretName, SECRET, owner.id, cipher, db);
    await attachSecret(router, secretName, owner.id, db);
    routerRun = (await db.run.create({ data: { agentId: router } })).id;
    childRun = (await db.run.create({ data: { agentId: writer, parentRunId: routerRun } })).id;
    outsiderRun = (await db.run.create({ data: { agentId: outsider } })).id;
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.documentSet.deleteMany({ where: { agentId: { in: [router, writer, outsider] } } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, outsider] } } });
    await db.run.deleteMany({ where: { agentId: router } });
    await db.agentSecret.deleteMany({ where: { agentId: router } });
    await db.secret.deleteMany({ where: { name: secretName } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, outsider] } } });
    await db.principal.deleteMany({ where: { id: owner.id } });
    await db.$disconnect();
  });

  it("doc_create stores the declared spelling of a stage, ignoring case, from the router's tree", async () => {
    const made = await create(childRun, writer, { title: "D1", set: `feat-design-${s}`, stage: "  design " });
    expect(made.error).toBeUndefined();
    expect(await stageOf(made.setId)).toBe("Design");
    // The router's own run may name one too.
    const own = await create(routerRun, router, { title: "E1", set: `feat-epic-${s}`, stage: "EPIC" });
    expect(await stageOf(own.setId)).toBe("Epic");
  });

  it("refuses an unknown stage, a stage without a set and a run outside the router's tree, storing nothing", async () => {
    const docs = await db.document.count({ where: { ownerId: owner.id } });
    const sets = await db.documentSet.count({ where: { agentId: { in: [writer, outsider] } } });
    expect(await create(childRun, writer, { title: "x", set: `feat-x-${s}`, stage: "Deploy" })).toMatchObject({
      error: "stage_unknown",
    });
    expect(await create(childRun, writer, { title: "x", stage: "Design" })).toMatchObject({
      error: "document_review_state_invalid",
    });
    expect(await create(outsiderRun, outsider, { title: "x", set: `feat-y-${s}`, stage: "Design" })).toMatchObject({
      error: "document_review_forbidden",
    });
    expect(await db.document.count({ where: { ownerId: owner.id } })).toBe(docs);
    expect(await db.documentSet.count({ where: { agentId: { in: [writer, outsider] } } })).toBe(sets);
  });

  it("a set's stage stays: the same stage again is a no-op, a different one is refused", async () => {
    const set = `feat-brief-${s}`;
    const first = await create(childRun, writer, { title: "B1", set, stage: "Brief" });
    const again = await create(childRun, writer, { title: "B2", set, stage: "brief" });
    expect(again.error).toBeUndefined();
    expect(again.setId).toBe(first.setId);
    const docs = await db.document.count({ where: { setId: first.setId } });
    expect(await create(childRun, writer, { title: "B3", set, stage: "QA" })).toMatchObject({
      error: "document_review_forbidden",
    });
    expect(await db.document.count({ where: { setId: first.setId } })).toBe(docs);
    // A document joining the set without a stage leaves it as it is.
    await create(childRun, writer, { title: "B4", set });
    expect(await stageOf(first.setId)).toBe("Brief");
  });

  it("a stage stored after the check refuses the create with document_review_forbidden, leaving no document", async () => {
    const set = `feat-race-${s}`;
    const first = await create(childRun, writer, { title: "R1", set });
    expect(await stageOf(first.setId)).toBeNull();
    const docs = async () => db.document.count({ where: { setId: first.setId } });
    const before = await docs();
    // Another run's stage lands between doc_create's check and its write: the write, in the create's transaction,
    // refuses, and the document is rolled back with it.
    await expect(
      createDocument(db, cipher, {
        ownerId: owner.id,
        title: "R2",
        markdown: "# x",
        agentId: writer,
        runId: childRun,
        setId: first.setId,
        inTransaction: async (tx) => {
          await db.documentSet.update({ where: { id: first.setId }, data: { stage: "Design" } });
          await writeStage(tx, first.setId, "QA");
        },
      }),
    ).rejects.toThrow("document_review_forbidden");
    expect(await docs()).toBe(before);
    expect(await stageOf(first.setId)).toBe("Design");
    await db.documentSet.update({ where: { id: first.setId }, data: { stage: null } });

    // Two doc_create calls naming different stages at once: one stage wins, the other call is refused, never told
    // its document was made without its stage.
    const [a, b] = await Promise.all([
      create(childRun, writer, { title: "R3", set, stage: "Design" }),
      create(childRun, writer, { title: "R4", set, stage: "QA" }),
    ]);
    const made = [a, b].filter((r) => r.error === undefined);
    expect(made).toHaveLength(1);
    expect([a, b].filter((r) => r.error === "document_review_forbidden")).toHaveLength(1);
    expect(await stageOf(first.setId)).toBe(made[0] === a ? "Design" : "QA");
    expect(await docs()).toBe(before + 1);
  });

  it("the strip orders staged sets by loopStages and labels them; list_work and get_project carry stage, lifted", async () => {
    // Made in reverse order, with an unstaged set and one whose stage the router later drops.
    const qa = await create(childRun, writer, { title: "Q", set: `strip-qa-${s}`, stage: "QA" });
    const plain = await create(childRun, writer, { title: "P", set: `strip-plain-${s}` });
    const design = await create(childRun, writer, { title: "D", set: `strip-design-${s}`, stage: "Design" });
    const brief = await create(childRun, writer, { title: "B", set: `strip-brief-${s}`, stage: "Brief" });
    const dropped = await create(childRun, writer, { title: "K", set: `strip-keys-${s}`, stage: `Keys ${SECRET}` });
    const ids = [qa, plain, design, brief, dropped].map((m) => m.setId as string);
    const issue = await db.workItem.create({ data: { provider: "jira", key: `${project}-1`, scopeKey: project } });
    for (const setId of ids) await db.workIssueLink.create({ data: { workItemId: issue.id, setId, source: "run" } });

    // A stage holding a secret value delivered to the agent is stored redacted.
    const keys = await stageOf(dropped.setId);
    expect(keys).not.toBeNull();
    expect(keys).not.toContain(SECRET);

    const project1 = await getProject(db, owner.id, { issue: { provider: "jira", key: `${project}-1` } }, cipher);
    expect(project1).not.toBeNull();
    const labels = (p: NonNullable<typeof project1>) =>
      p.strip.stages.filter((st) => st.setId && ids.includes(st.setId)).map((st) => st.label);
    // Declared order (Brief, Design, QA), then today's order: the unstaged set, and the redacted stage (it no longer
    // matches what the router declares, so it orders as undeclared but still shows its stored text).
    expect(labels(project1!)).toEqual(["Brief", "Design", "QA", `strip-plain-${s}`, keys]);
    expect(JSON.stringify(project1)).not.toContain(SECRET);
    const row = project1!.sets.find((r) => r.id === design.setId)!;
    expect(row).toMatchObject({ title: `strip-design-${s}`, stage: "Design" });
    expect(project1!.sets.find((r) => r.id === plain.setId)!.stage).toBeNull();

    // The router drops QA and Keys: they still display their stored text, after the declared ones.
    await db.agent.update({ where: { id: router }, data: { loopStages: ["Epic", "Brief", "Design"] } });
    try {
      const project2 = await getProject(db, owner.id, { issue: { provider: "jira", key: `${project}-1` } }, cipher);
      const after = labels(project2!);
      expect(after.slice(0, 2)).toEqual(["Brief", "Design"]);
      expect(after.slice(2).sort()).toEqual(["QA", keys, `strip-plain-${s}`].sort());
    } finally {
      await db.agent.update({
        where: { id: router },
        data: { loopStages: ["Epic", "Brief", "Design", "QA", `Keys ${SECRET}`] },
      });
    }

    const call = await connect(owner);
    const listed = await call("list_work", { tab: "active", detail: true });
    expect(listed.isError).toBe(false);
    expect(listed.text).not.toContain(SECRET);
    const listedRow = listed.json.rows.find((r: any) => r.id === design.setId);
    // Text: out of the structure, in the wrapped titlesText; a set without one keeps stage null in the structure.
    expect(listedRow).not.toHaveProperty("stage");
    expect(listed.json.titlesText).toContain(`${design.setId}.stage: "Design"`);
    expect(listed.json.rows.find((r: any) => r.id === plain.setId).stage).toBeNull();
    expect(listed.json.titlesText).toContain(`${dropped.setId}.stage`);
    // The compact rows' "Usually next in this loop" is the router's declared text: redacted against its values.
    const compact = await call("list_work", { tab: "active" });
    expect(compact.isError).toBe(false);
    expect(compact.text).not.toContain(SECRET);
    expect(compact.json.titlesText).toContain(`${design.setId}.usuallyNextText: "Usually next in this loop: QA."`);

    const got = await call("get_project", { issue: `jira:${project}-1` });
    expect(got.isError).toBe(false);
    expect(got.text).not.toContain(SECRET);
    expect(got.json.titlesText).toContain(`${brief.setId}.stage: "Brief"`);
  });
});
