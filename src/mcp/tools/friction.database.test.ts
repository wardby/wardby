import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { MAX_REPORTS_PER_HOUR } from "../../core/friction/reports.js";
import { principalGranteeKey } from "../../core/grants.js";
import { identityCipher } from "../../native-worker/fixtures.test-support.js";
import type { McpProviders } from "../context.js";
import { buildMcpServer } from "../server.js";
import { SCOPES_SUPPORTED } from "../auth/resource-server.js";
import { registerFrictionTools } from "./friction.js";

const db = createPrismaClient();
const agentIds: string[] = [];
const secretIds: string[] = [];
const principalIds: string[] = [];
const CANONICAL = "https://host/mcp";
// Fake values only.
const AGENT_SECRET = "fake-agent-secret-value-7781";
const GITHUB_TOKEN = "ghp_" + "A".repeat(36);

type Result = { isError?: boolean; content: { text: string }[] };

async function principal(): Promise<Principal> {
  const p = await db.principal.create({ data: { subject: `friction-${randomUUID()}` } });
  principalIds.push(p.id);
  return p;
}

async function agent(ownerId: string) {
  const a = await db.agent.create({
    data: { name: `friction-${randomUUID()}`, systemPrompt: "x", model: "gpt-5.6-luna", budgetUsd: 1, ownerId },
  });
  agentIds.push(a.id);
  return a;
}

async function connect(who: Principal, roles: string[] = []) {
  const providers = { secrets: identityCipher } as unknown as McpProviders;
  const mcp = buildMcpServer({ providers, db, config: { canonicalUri: CANONICAL } });
  mcp.setFixedContext({
    principal: who,
    scopes: new Set(SCOPES_SUPPORTED),
    roles,
    tokenIdentity: { sub: who.subject, client_id: "test-client" },
    canonicalUri: CANONICAL,
    providers,
    db,
    clientSupportsTasks: false,
    mcpReq: { requestState: () => undefined },
  });
  registerFrictionTools(mcp);
  const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
  await server.connect(st);
  await client.connect(ct);
  return {
    call: async (name: string, args: Record<string, unknown>) =>
      (await client.callTool({ name, arguments: args })) as Result,
    close: () => client.close(),
  };
}

const minimal = {
  summary: "search_help missed the article",
  struggle: "Looked for x",
  outcome: "worked_around",
  impact: "minor",
};

describe.skipIf(!process.env.DATABASE_URL)("friction report tools (PostgreSQL)", () => {
  let reporter: Principal;
  let other: Principal;
  let admin: Principal;

  beforeAll(async () => {
    [reporter, other, admin] = [await principal(), await principal(), await principal()];
  });

  afterAll(async () => {
    await db.frictionReport.deleteMany({ where: { reporterId: { in: principalIds } } });
    await db.resourceGrant.deleteMany({ where: { resourceId: { in: agentIds } } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.secret.deleteMany({ where: { id: { in: secretIds } } });
    await db.run.deleteMany({ where: { agentId: { in: agentIds } } });
    await db.agent.deleteMany({ where: { id: { in: agentIds } } });
    await db.principal.deleteMany({ where: { id: { in: principalIds } } });
    await db.$disconnect();
  });

  it("saves a report with the reporter, client and time set by wardby", async () => {
    const mcp = await connect(reporter);
    const before = Date.now();
    const res = await mcp.call("report_friction", {
      ...minimal,
      labels: ["Docs", "docs", "mcp-tool"],
      attempts: [
        { what: "searched for the tool name", result: "failed" },
        { what: "read the mcp article", result: "worked" },
      ],
      suggestion: "tag the article with the tool name",
      toolName: "search_help",
      model: "some-model",
    });
    await mcp.close();
    expect(res.isError).toBeFalsy();
    const { id } = JSON.parse(res.content[0].text) as { id: string };
    const row = await db.frictionReport.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      source: "agent",
      reporterId: reporter.id,
      clientId: "test-client",
      clientModel: "some-model",
      labels: ["docs", "mcp-tool"],
      status: "new",
      outcome: "worked_around",
      toolName: "search_help",
    });
    expect(row.attempts).toEqual([
      { what: "searched for the tool name", result: "failed" },
      { what: "read the mcp article", result: "worked" },
    ]);
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("refuses reporter-set fields and bad enums", async () => {
    const mcp = await connect(reporter);
    const spoof = await mcp.call("report_friction", { ...minimal, reporterId: other.id });
    expect(spoof.isError).toBe(true);
    const bad = await mcp.call("report_friction", { ...minimal, outcome: "fine" });
    expect(bad.isError).toBe(true);
    const label = await mcp.call("report_friction", { ...minimal, labels: ["has space"] });
    expect(label.isError).toBe(true);
    await mcp.close();
  });

  it("redacts token shapes and the linked agent's secret values from every text field", async () => {
    const a = await agent(reporter.id);
    const secretId = `friction-secret-${randomUUID()}`;
    secretIds.push(secretId);
    await db.secret.create({
      data: {
        id: secretId,
        name: `friction-${randomUUID()}`,
        ciphertext: AGENT_SECRET,
        keyId: "test",
        ownerId: reporter.id,
      },
    });
    await db.agentSecret.create({ data: { agentId: a.id, secretId, boundName: "api" } });
    const run = await db.run.create({ data: { agentId: a.id } });
    const leak = `value ${AGENT_SECRET} and ${GITHUB_TOKEN}`;
    const mcp = await connect(reporter);
    const res = await mcp.call("report_friction", {
      summary: `summary ${GITHUB_TOKEN}`,
      struggle: leak,
      outcome: "blocked",
      impact: "blocked",
      attempts: [{ what: leak, result: "failed" }],
      suggestion: leak,
      errorCode: AGENT_SECRET,
      labels: ["auth", GITHUB_TOKEN.toLowerCase()],
      runId: run.id,
    });
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).not.toContain(AGENT_SECRET);
    const { id } = JSON.parse(res.content[0].text) as { id: string };
    const row = await db.frictionReport.findUniqueOrThrow({ where: { id } });
    const stored = JSON.stringify(row);
    expect(stored).not.toContain(AGENT_SECRET);
    expect(stored).not.toContain(GITHUB_TOKEN);
    expect(row.struggle).toContain("[REDACTED]");
    expect(row.labels).toEqual(["auth"]);
    expect(row.agentId).toBe(a.id);
    const listed = await mcp.call("list_friction_reports", { id });
    expect(listed.content[0].text).not.toContain(AGENT_SECRET);
    await mcp.close();
  });

  it("refuses a run or agent the reporter cannot read, and fails closed when secrets cannot load", async () => {
    const a = await agent(other.id);
    const mcp = await connect(reporter);
    const hidden = await mcp.call("report_friction", { ...minimal, agentId: a.id });
    expect(hidden.isError).toBe(true);
    expect(hidden.content[0].text).toMatch(/not found/);
    await mcp.close();

    const own = await agent(reporter.id);
    const secretId = `friction-secret-${randomUUID()}`;
    secretIds.push(secretId);
    await db.secret.create({
      data: {
        id: secretId,
        name: `friction-${randomUUID()}`,
        ciphertext: AGENT_SECRET,
        keyId: "test",
        ownerId: reporter.id,
      },
    });
    await db.agentSecret.create({ data: { agentId: own.id, secretId, boundName: "api" } });
    const count = await db.frictionReport.count({ where: { reporterId: reporter.id } });
    const mcp2 = await connect(reporter);
    const spy = vi.spyOn(identityCipher, "decrypt").mockRejectedValue(new Error("kms down"));
    const failed = await mcp2.call("report_friction", { ...minimal, struggle: AGENT_SECRET, agentId: own.id });
    spy.mockRestore();
    await mcp2.close();
    expect(failed.isError).toBe(true);
    expect(failed.content[0].text).not.toContain(AGENT_SECRET);
    expect(await db.frictionReport.count({ where: { reporterId: reporter.id } })).toBe(count);
  });

  it("lists your own reports; all: true needs admin:view", async () => {
    const otherMcp = await connect(other);
    await otherMcp.call("report_friction", { ...minimal, labels: ["sandbox"] });
    const own = JSON.parse((await otherMcp.call("list_friction_reports", {})).content[0].text) as {
      reports: { reporter: { id: string } }[];
    };
    expect(own.reports.length).toBeGreaterThan(0);
    expect(own.reports.every((r) => r.reporter.id === other.id)).toBe(true);
    const denied = await otherMcp.call("list_friction_reports", { all: true });
    expect(denied.isError).toBe(true);
    await otherMcp.close();

    const adminMcp = await connect(admin, ["admin"]);
    const all = JSON.parse(
      (await adminMcp.call("list_friction_reports", { all: true, label: "sandbox" })).content[0].text,
    ) as {
      reports: { reporter: { id: string }; labels: string[] }[];
    };
    expect(all.reports.some((r) => r.reporter.id === other.id)).toBe(true);
    expect(all.reports.every((r) => r.labels.includes("sandbox"))).toBe(true);
    await adminMcp.close();
  });

  it("lets an admin triage a report and records who and when", async () => {
    const mcp = await connect(reporter);
    const { id } = JSON.parse(
      (await mcp.call("report_friction", { ...minimal, labels: ["docs"] })).content[0].text,
    ) as {
      id: string;
    };
    const notAdmin = await mcp.call("update_friction_report", { id, status: "fixed" });
    expect(notAdmin.isError).toBe(true);
    await mcp.close();

    const adminMcp = await connect(admin, ["admin"]);
    const res = await adminMcp.call("update_friction_report", {
      id,
      status: "triaged",
      addLabels: ["Help"],
      removeLabels: ["docs"],
      triageNote: `see ${GITHUB_TOKEN}`,
      issueUrl: "https://github.com/your-org/your-repo/issues/1",
    });
    expect(res.isError).toBeFalsy();
    const row = await db.frictionReport.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({
      status: "triaged",
      labels: ["help"],
      triagedById: admin.id,
      issueUrl: "https://github.com/your-org/your-repo/issues/1",
    });
    expect(row.triageNote).not.toContain(GITHUB_TOKEN);
    expect(row.triagedAt).not.toBeNull();
    const badUrl = await adminMcp.call("update_friction_report", { id, issueUrl: "javascript:alert(1)" });
    expect(badUrl.isError).toBe(true);
    const cleared = await adminMcp.call("update_friction_report", { id, issueUrl: null });
    expect(cleared.isError).toBeFalsy();
    expect((await db.frictionReport.findUniqueOrThrow({ where: { id } })).issueUrl).toBeNull();
    const missing = await adminMcp.call("update_friction_report", { id: "nope", status: "fixed" });
    expect(missing.content[0].text).toMatch(/not found/);
    await adminMcp.close();
  });

  it(`refuses more than ${MAX_REPORTS_PER_HOUR} reports an hour from one reporter`, async () => {
    const busy = await principal();
    await db.frictionReport.createMany({
      data: Array.from({ length: MAX_REPORTS_PER_HOUR }, () => ({
        reporterId: busy.id,
        summary: "s",
        struggle: "s",
        outcome: "blocked",
        impact: "minor",
      })),
    });
    const mcp = await connect(busy);
    const res = await mcp.call("report_friction", minimal);
    await mcp.close();
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toMatch(/last hour/);
  });

  async function agentWithSecret(ownerId: string, value: string) {
    const a = await agent(ownerId);
    const secretId = `friction-secret-${randomUUID()}`;
    secretIds.push(secretId);
    await db.secret.create({
      data: { id: secretId, name: `friction-${randomUUID()}`, ciphertext: value, keyId: "test", ownerId },
    });
    await db.agentSecret.create({ data: { agentId: a.id, secretId, boundName: "api" } });
    return a;
  }

  it("drops a label whose lowercased form is a secret or a token", async () => {
    const hex = "abcdef0123456789abcdef";
    const a = await agentWithSecret(reporter.id, hex);
    const mcp = await connect(reporter);
    const res = await mcp.call("report_friction", {
      ...minimal,
      agentId: a.id,
      labels: ["auth", hex.toUpperCase(), GITHUB_TOKEN.toUpperCase()],
    });
    await mcp.close();
    expect(res.isError).toBeFalsy();
    const { id } = JSON.parse(res.content[0].text) as { id: string };
    const row = await db.frictionReport.findUniqueOrThrow({ where: { id } });
    expect(row.labels).toEqual(["auth"]);
    expect(JSON.stringify(row)).not.toContain(hex);
  });

  it("withholds a linked report's text from a reader who does not own the agent", async () => {
    const probe = "fake-probe-guess-5521";
    const a = await agentWithSecret(other.id, probe);
    await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: a.id,
        granteeKind: "principal",
        granteePrincipalId: reporter.id,
        granteeKey: principalGranteeKey(reporter.id),
        level: "read",
      },
    });
    const mcp = await connect(reporter);
    const res = await mcp.call("report_friction", {
      ...minimal,
      struggle: `is it ${probe}?`,
      documentId: probe,
      labels: ["probe-label"],
      agentId: a.id,
    });
    expect(res.isError).toBeFalsy();
    const { id } = JSON.parse(res.content[0].text) as { id: string };
    expect(res.content[0].text).not.toContain("REDACTED");
    const mine = JSON.parse((await mcp.call("list_friction_reports", { id })).content[0].text) as {
      reports: Record<string, unknown>[];
    };
    expect(mine.reports[0]).toMatchObject({ id, textWithheld: true });
    expect(mine.reports[0]).not.toHaveProperty("struggle");
    expect(mine.reports[0]).not.toHaveProperty("labels");
    expect(mine.reports[0].links).toEqual({ runId: null, agentId: a.id });
    expect(JSON.stringify(mine)).not.toContain("REDACTED");
    const byLabel = JSON.parse((await mcp.call("list_friction_reports", { label: "probe-label" })).content[0].text) as {
      reports: unknown[];
    };
    expect(byLabel.reports).toEqual([]);
    await mcp.close();

    // An admin sees the text, redacted. (The owner case: the reporter owns the agent in the redaction test.)
    const adminMcp = await connect(admin, ["admin"]);
    const seen = JSON.parse((await adminMcp.call("list_friction_reports", { all: true, id })).content[0].text) as {
      reports: { struggle?: string }[];
    };
    expect(seen.reports[0].struggle).toBe("is it [REDACTED]?");
    await adminMcp.close();
  });

  it("refuses a run id the caller can't read with the same text as a missing one", async () => {
    const a = await agent(other.id);
    const run = await db.run.create({ data: { agentId: a.id } });
    const mcp = await connect(reporter);
    const hidden = await mcp.call("report_friction", { ...minimal, runId: run.id });
    const missing = await mcp.call("report_friction", { ...minimal, runId: "missing-run" });
    await mcp.close();
    expect(hidden.isError).toBe(true);
    expect(hidden.content[0].text.replace(run.id, "X")).toBe(missing.content[0].text.replace("missing-run", "X"));
  });

  it("pages with a cursor and filters by status, outcome, source and since", async () => {
    const pager = await principal();
    const base = Date.now() - 10 * 60 * 1000;
    await db.frictionReport.createMany({
      data: Array.from({ length: 5 }, (_, i) => ({
        reporterId: pager.id,
        summary: `s${i}`,
        struggle: "s",
        outcome: i % 2 === 0 ? "blocked" : "gave_up",
        impact: "minor",
        status: i === 0 ? "fixed" : "new",
        createdAt: new Date(base + i * 60 * 1000),
      })),
    });
    const mcp = await connect(pager);
    type Page = { reports: { id: string; summary: string }[]; nextCursor: string | null };
    const list = async (args: Record<string, unknown>) =>
      JSON.parse((await mcp.call("list_friction_reports", args)).content[0].text) as Page;
    const first = await list({ limit: 2 });
    expect(first.reports.map((r) => r.summary)).toEqual(["s4", "s3"]);
    const second = await list({ limit: 2, cursor: first.nextCursor });
    expect(second.reports.map((r) => r.summary)).toEqual(["s2", "s1"]);
    const third = await list({ limit: 2, cursor: second.nextCursor });
    expect(third.reports.map((r) => r.summary)).toEqual(["s0"]);
    expect(third.nextCursor).toBeNull();
    // A full last page has no cursor either.
    const exact = await list({ limit: 5 });
    expect(exact.reports).toHaveLength(5);
    expect(exact.nextCursor).toBeNull();
    expect((await list({ status: "fixed" })).reports.map((r) => r.summary)).toEqual(["s0"]);
    expect((await list({ outcome: "gave_up" })).reports.map((r) => r.summary)).toEqual(["s3", "s1"]);
    expect((await list({ source: "person" })).reports).toEqual([]);
    const since = new Date(base + 3 * 60 * 1000 - 1000).toISOString();
    expect((await list({ since })).reports.map((r) => r.summary)).toEqual(["s4", "s3"]);
    const bad = await mcp.call("list_friction_reports", { since: "not-a-date" });
    expect(bad.isError).toBe(true);
    await mcp.close();
  });

  it("caps labels at 8 on triage and ignores removing a label that is not there", async () => {
    const mcp = await connect(reporter);
    const { id } = JSON.parse(
      (await mcp.call("report_friction", { ...minimal, labels: ["a1", "a2", "a3", "a4", "a5", "a6", "a7"] })).content[0]
        .text,
    ) as { id: string };
    await mcp.close();
    const adminMcp = await connect(admin, ["admin"]);
    const ok = await adminMcp.call("update_friction_report", { id, addLabels: ["a8"], removeLabels: ["zz"] });
    expect(ok.isError).toBeFalsy();
    const tooMany = await adminMcp.call("update_friction_report", { id, addLabels: ["a9"] });
    expect(tooMany.isError).toBe(true);
    expect(tooMany.content[0].text).toMatch(/At most 8 labels/);
    await adminMcp.close();
    expect((await db.frictionReport.findUniqueOrThrow({ where: { id } })).labels).toHaveLength(8);
  });
});
