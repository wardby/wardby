/**
 * list_work for assistants (#721 change 7): compact rows by default (detail: true gives today's rows), each
 * document's state block, names of reviewers on reviewed documents never shown as empty lists, and documentId's alias
 * id. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { createDocument, publishVersion } from "../../core/documents/service.js";
import { heldWaitingText } from "../../core/work/state.js";
import { reopenDocument, reviewDocument, submitForReview } from "../../core/documents/review.js";
import { principalNames } from "../../core/documents/comments.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerDocumentTools } from "./documents.js";
import { registerWorkTools } from "./work.js";

describe.skipIf(!process.env.DATABASE_URL)("list_work compact rows (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const SECRET = `sk-fake-compact-${s}`;
  const people: Record<string, Principal> = {};
  let mixed: string;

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
        content: { text: string }[];
        isError?: boolean;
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

  beforeAll(async () => {
    for (const n of ["owner", "viewer", "sam", "lee", "priya"])
      people[n] = await db.principal.create({
        data: { subject: `lwc-${n}-${s}` },
      });
    const grant = (documentId: string, who: Principal) =>
      db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: documentId,
          granteeKind: "principal",
          granteePrincipalId: who.id,
          granteeKey: `principal:${who.id}`,
          level: "comment",
        },
      });
    const asOwner = { kind: "principal" as const, principalId: people.owner.id };
    // Twenty documents in review that ask the viewer (titles hold a fake secret-looking value: it stays in text).
    for (let i = 0; i < 20; i++) {
      const id = (
        await createDocument(db, cipher, {
          ownerId: people.owner.id,
          title: `Compact ${i} ${SECRET}`,
          markdown: `# Compact ${i}\n\nBody text that never appears in a row. ${"lorem ".repeat(40)}`,
        })
      ).id;
      await grant(id, people.viewer);
      await submitForReview(db, cipher, { documentId: id, viewer: asOwner, reviewers: [people.viewer.id] });
    }
    // Three other reviewers in mixed states, the viewer having approved (change 7 item 4).
    mixed = (await createDocument(db, cipher, { ownerId: people.owner.id, title: "Mixed", markdown: "# Mixed" })).id;
    for (const p of [people.viewer, people.sam, people.lee, people.priya]) await grant(mixed, p);
    await submitForReview(db, cipher, {
      documentId: mixed,
      viewer: asOwner,
      reviewers: [people.viewer.id, people.sam.id, people.lee.id, people.priya.id],
    });
    const verdict = (who: Principal, v: "approve" | "request_changes") =>
      reviewDocument(db, cipher, {
        documentId: mixed,
        viewer: { kind: "principal", principalId: who.id },
        verdict: v,
        versionNumber: 1,
        ...(v === "request_changes" ? { note: `fix it ${SECRET}` } : {}),
      });
    await verdict(people.viewer, "approve");
    await verdict(people.sam, "approve");
    await verdict(people.lee, "request_changes");
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: people.owner.id } });
    await db.resourceGrant.deleteMany({
      where: { granteePrincipalId: { in: Object.values(people).map((p) => p.id) } },
    });
    await db.principal.deleteMany({ where: { id: { in: Object.values(people).map((p) => p.id) } } });
    await db.$disconnect();
  });

  it("gives compact rows with each document's state, under 12 KB for twenty rows (each with its sentence); detail: true gives the full rows", async () => {
    const call = await connect(people.viewer);
    const compact = await call("list_work", {});
    expect(compact.isError).toBe(false);
    expect(compact.text.length).toBeLessThan(12_000);
    const row = compact.json.rows[0];
    expect(Object.keys(row)).toEqual(expect.arrayContaining(["id", "documentId", "asksYou", "href", "state"]));
    expect(row.state).toMatchObject({ label: "Waiting", super: "waiting", outcome: null });
    // Titles and names are text: never in the structure; no note or document body anywhere in a compact row.
    expect(JSON.stringify(compact.json.rows)).not.toContain(SECRET);
    expect(compact.text).not.toContain("Body text");
    expect(compact.text).not.toContain("fix it");
    const full = await call("list_work", { detail: true });
    expect(full.text.length).toBeGreaterThan(compact.text.length);
    expect(full.json.rows[0].documents[0]).toHaveProperty("version");
  });

  it("names who approved, asked for changes and is still owed on a document the viewer reviewed (item 4)", async () => {
    const call = await connect(people.viewer);
    const out = await call("list_work", {});
    const reviewed = out.json.summary.reviewed.find((r: { documentId: string }) => r.documentId === mixed);
    expect(reviewed).toBeDefined();
    // Never an empty list that reads as "nobody": the names are in titlesText.
    for (const k of ["approvedBy", "requestedBy", "waitingFor"]) expect(reviewed[k]).toBeUndefined();
    const names = await principalNames(db, [people.sam.id, people.lee.id, people.priya.id]);
    const name = (p: Principal) => JSON.stringify(names.get(p.id) ?? "Former member");
    expect(out.json.titlesText).toContain(`${mixed}.approvedBy[0]: ${name(people.sam)}`);
    expect(out.json.titlesText).toContain(`${mixed}.requestedBy[0]: ${name(people.lee)}`);
    expect(out.json.titlesText).toContain(`${mixed}.waitingFor[0]: ${name(people.priya)}`);
    expect(reviewed.state).toMatchObject({ label: "Working · changes requested" });
  });

  it("a document a person reopened carries the page's line as reopenedText, in titlesText (#721 E-5)", async () => {
    const asOwner = { kind: "principal" as const, principalId: people.owner.id };
    const id = (await createDocument(db, cipher, { ownerId: people.owner.id, title: "Reopen", markdown: "# R" })).id;
    await submitForReview(db, cipher, { documentId: id, viewer: asOwner, reviewers: [people.sam.id] });
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: { kind: "principal", principalId: people.sam.id },
      verdict: "approve",
      versionNumber: 1,
    });
    await reopenDocument(db, cipher, { documentId: id, viewer: asOwner });
    const out = await (await connect(people.sam))("list_work", {});
    const row = out.json.rows.find((r: { id: string }) => r.id === id);
    expect(row).toBeDefined();
    expect(row.reopenedText).toBeUndefined();
    const ownerName = (await principalNames(db, [people.owner.id])).get(people.owner.id)!;
    expect(out.json.titlesText).toContain(
      `${id}.reopenedText: ${JSON.stringify(`Reopened by ${ownerName}. Your approval is on v1.`)}`,
    );
    // Only the viewer's own asks carry it: the owner (who reopened it, and reviews nothing) lists it without one.
    const mine = await (await connect(people.owner))("list_work", { tab: "active" });
    expect(mine.json.rows.some((r: { id: string }) => r.id === id)).toBe(true);
    expect(mine.json.titlesText ?? "").not.toContain(`${id}.reopenedText`);
    // Once the reviewer has given their verdict on the reopened version, the notice is gone.
    const current = await db.documentVersion.findFirstOrThrow({
      where: { documentId: id },
      orderBy: { number: "desc" },
      select: { number: true },
    });
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: { kind: "principal", principalId: people.sam.id },
      verdict: "approve",
      versionNumber: current.number,
    });
    const after = await (await connect(people.sam))("list_work", { tab: "active" });
    expect(after.json.titlesText ?? "").not.toContain(`${id}.reopenedText`);
  });

  it("a held row's waitingFor names its owner, as waitingOn does (#721 E6)", async () => {
    const asOwner = { kind: "principal" as const, principalId: people.owner.id };
    const input = (await createDocument(db, cipher, { ownerId: people.owner.id, title: "Held in", markdown: "# A" }))
      .id;
    const held = (
      await createDocument(db, cipher, {
        ownerId: people.owner.id,
        title: "Held out",
        markdown: `# B\n\nFrom [the input](/d/${input}).`,
      })
    ).id;
    await submitForReview(db, cipher, { documentId: held, viewer: asOwner, reviewers: [people.lee.id] });
    await publishVersion(db, cipher, {
      documentId: input,
      markdown: "# A again",
      via: "editor",
      createdById: people.owner.id,
    });
    const out = await (await connect(people.lee))("list_work", { tab: "active" });
    const row = out.json.rows.find((r: { id: string }) => r.id === held);
    expect(row).toBeDefined();
    const ownerName = (await principalNames(db, [people.owner.id])).get(people.owner.id)!;
    expect(out.json.titlesText).toContain(`${held}.waitingFor[0]: ${JSON.stringify(ownerName)}`);
    expect(out.json.titlesText).toContain(`${held}.waitingOn: ${JSON.stringify(heldWaitingText(ownerName))}`);
  });

  it("review order: the input's row first, the later one with after and afterText in titlesText (#721 E3)", async () => {
    const asOwner = { kind: "principal" as const, principalId: people.owner.id };
    const input = (await createDocument(db, cipher, { ownerId: people.owner.id, title: "E3 input", markdown: "# I" }))
      .id;
    const later = (
      await createDocument(db, cipher, {
        ownerId: people.owner.id,
        title: "E3 later",
        markdown: `# L\n\nFrom [it](/d/${input}).`,
      })
    ).id;
    for (const id of [input, later])
      await submitForReview(db, cipher, { documentId: id, viewer: asOwner, reviewers: [people.lee.id] });
    const out = await (await connect(people.lee))("list_work", {});
    const ids = out.json.rows.map((r: { id: string }) => r.id).filter((id: string) => [input, later].includes(id));
    expect(ids).toEqual([input, later]);
    const row = out.json.rows.find((r: { id: string }) => r.id === later);
    expect(row.after).toMatchObject({ documentId: input });
    expect(out.json.titlesText).toContain(`${later}.afterText: ${JSON.stringify("Do this after E3 input.")}`);
  });

  it("each row is one sentence: title, feature, why it is yours (#721 R16 3.4)", async () => {
    const out = await (await connect(people.viewer))("list_work", {});
    const row = out.json.rows[0];
    expect(row.rowText).toBeUndefined(); // text: lifted
    expect(out.json.titlesText).toMatch(
      new RegExp(`${row.id}\\.rowText: "Compact \\d+ [^"]*: your review is asked\\."`),
    );
  });

  it("a search with nothing on the tab asked for says which tab its matches are on (#721 R16 3.4)", async () => {
    // Lee asked for changes on Mixed: it asks Lee nothing, and lists on Active.
    const call = await connect(people.lee);
    const out = await call("list_work", { q: "mixed" });
    expect(out.json.rows).toEqual([]);
    expect(out.json.matchesElsewhereText).toContain('Nothing on this tab matches "mixed"; 1 on tab: active.');
    const active = await call("list_work", { tab: "active", q: "mixed" });
    expect(active.json.rows.map((r: { id: string }) => r.id)).toEqual([mixed]);
    expect(active.json.matchesElsewhereText).toBeUndefined();
  });

  it("takes id for documentId; refuses two different ones and an unknown key by name", async () => {
    const call = await connect(people.viewer);
    const byId = await call("get_document", { id: mixed });
    expect(byId.isError).toBe(false);
    expect(byId.json.state.label).toBe("Working · changes requested");
    const both = await call("get_document", { id: mixed, documentId: "other" });
    expect(both.isError).toBe(true);
    expect(both.text).toContain("document_id_argument_invalid");
    const unknown = await call("get_document", { doc: mixed });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toContain('unknown argument "doc"');
    expect(unknown.text).not.toContain(mixed);
  });
});
