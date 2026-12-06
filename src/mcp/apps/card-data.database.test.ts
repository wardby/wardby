/**
 * get_document's MCP Apps card data against real PostgreSQL: only a client that declared the extension gets
 * `_meta["wardby/card"]` (never structuredContent); the card's body, boards, review buttons and Choose candidates
 * follow the document page's rules; secret values never reach it. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLIENT_CAPABILITIES_META_KEY, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../../core/db.js";
import { chooseCandidates, type SetKind } from "../../core/documents/choose-candidates.js";
import { finishDocument } from "../../core/documents/finish.js";
import { getReviewView, submitForReview } from "../../core/documents/review.js";
import { createDocument } from "../../core/documents/service.js";
import { reviewerChip } from "../../core/documents/reviewer-chip.js";
import { parseManifest } from "../../core/documents/boards/format.js";
import { readableOptionSet, readablePlanSet, type PlanSetDocumentView } from "../../core/plans/set-view.js";
import type { McpProviders, McpRequestContext } from "../context.js";
import { buildMcpServer } from "../server.js";
import { registerDocumentTools } from "../tools/documents.js";
import { MCP_APP_MIME, MCP_APPS_EXTENSION_ID } from "../capabilities.js";
import type { DocumentCard } from "./card-data.js";

const APPS_CAPABILITIES = { extensions: { [MCP_APPS_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME] } } };

type ToolResult = {
  isError?: boolean;
  content: { type: string; text: string }[];
  structuredContent?: unknown;
  _meta?: Record<string, unknown>;
};

describe.skipIf(!process.env.DATABASE_URL)("get_document card data (database)", () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let owner: Principal;
  let reviewer: Principal;
  let reader: Principal;
  let agentId: string;

  const executor = { start: async () => {}, stop: async () => {} };
  async function connect(p: Principal, capabilities: Record<string, unknown> = APPS_CAPABILITIES) {
    const providers = { secrets: cipher, executor } as unknown as McpProviders;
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
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" }, capabilities });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = async (name: string, args: Record<string, unknown> = {}, meta?: Record<string, unknown>) => {
      const result = (await client.callTool({ name, arguments: args, ...(meta ? { _meta: meta } : {}) })) as ToolResult;
      let json: any = null;
      try {
        json = JSON.parse(result.content[0].text);
      } catch {
        // an error message
      }
      return { ...result, json, card: result._meta?.["wardby/card"] as DocumentCard | undefined };
    };
    return Object.assign(call, { server });
  }

  const coffee = (p: string) =>
    readFileSync(new URL(`../../core/documents/boards/fixtures/coffee/${p}`, import.meta.url), "utf8");
  const coffeeFiles = (): Record<string, string> => ({
    "manifest.json": coffee("manifest.json"),
    "brand.md": coffee("brand.md"),
    ...Object.fromEntries(
      ["home", "menu", "about", "visit"].map((id) => [`boards/${id}.html`, coffee(`boards/${id}.html`)]),
    ),
  });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `carddata-owner-${s}` } });
    reviewer = await db.principal.create({ data: { subject: `carddata-reviewer-${s}` } });
    reader = await db.principal.create({ data: { subject: `carddata-reader-${s}` } });
    agentId = (
      await db.agent.create({
        data: { name: `carddata-agent-${s}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner.id },
      })
    ).id;
  });
  afterAll(async () => {
    await db.document.updateMany({ where: { ownerId: owner.id }, data: { planSetId: null, setId: null } });
    await db.planSet.deleteMany({ where: { agentId } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.secret.deleteMany({ where: { ownerId: owner.id } });
    await db.agent.deleteMany({ where: { id: agentId } });
    await db.resourceGrant.deleteMany({
      where: { granteePrincipalId: { in: [owner.id, reviewer.id, reader.id] } },
    });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, reviewer.id, reader.id] } } });
    await db.$disconnect();
  });

  const grantRead = (documentId: string, p: Principal) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: p.id,
        granteeKey: `principal:${p.id}`,
        level: "read",
      },
    });

  it("no card data without the MCP Apps capability", async () => {
    const callApps = await connect(owner);
    const id = (await callApps("create_document", { title: "Plain", markdown: "# Plain\n\nbody" })).json
      .documentId as string;
    const plain = await connect(owner, {});
    const out = await plain("get_document", { documentId: id });
    expect(out.isError).toBeFalsy();
    expect(out._meta?.["wardby/card"]).toBeUndefined();
    expect(out.structuredContent).toBeUndefined();
    // Today's fields (with a public origin the page link is url; without one it is pagePath).
    expect(Object.keys(out.json)).toEqual(expect.arrayContaining(["documentText", "number", "reviewState", "url"]));
    expect(out.json.url).toBe(`https://wardby.example/d/${id}`);
    // The text is the same for a client with the extension: only _meta is added.
    const withApps = await callApps("get_document", { documentId: id });
    expect(withApps.content).toEqual(out.content);
  });

  it("a document's card", async () => {
    const call = await connect(owner);
    const id = (
      await call("create_document", {
        title: "Card doc",
        markdown: "# Heading One\n\nSome text.\n\n<script>alert(1)</script>\n",
      })
    ).json.documentId as string;
    const out = await call("get_document", { documentId: id });
    expect(out.structuredContent).toBeUndefined();
    const card = out.card!;
    expect(card).toMatchObject({
      documentId: id,
      kind: "document",
      title: "Card doc",
      state: "draft",
      versionNumber: 1,
      currentVersion: 1,
      progress: { approved: 0, total: 0 },
      pageUrl: `https://wardby.example/d/${id}`,
      set: null,
      choose: null,
    });
    expect(card.bodyHtml).toMatch(/<h1[^>]*>Heading One<\/h1>/);
    expect(card.bodyHtml).not.toContain("<script");
    expect(card).not.toHaveProperty("boards");
  });

  it("a design's card", async () => {
    const call = await connect(owner);
    const files = coffeeFiles();
    const id = (await call("create_document", { kind: "design", title: "Coffee", files })).json.documentId as string;
    const out = await call("get_document", { documentId: id });
    expect(out.structuredContent).toBeUndefined();
    const card = out.card!;
    expect(card).toMatchObject({ documentId: id, kind: "design", title: "Coffee", versionNumber: 1 });
    expect(card).not.toHaveProperty("bodyHtml");
    const manifestBoards = parseManifest(files["manifest.json"]).boards;
    expect(card.boards!.map((b) => b.name)).toEqual(manifestBoards.map((b) => b.name));
    for (const b of card.boards!) {
      expect(b.width).toBeGreaterThan(0);
      expect(b.html.length).toBeGreaterThan(0);
      expect(b.html).not.toMatch(/href=/i);
    }
  });

  it("omitContent leaves the text out of the result and keeps the card whole", async () => {
    const call = await connect(owner);
    const marker = "omit-content-body-4e2a";
    const docId = (
      await call("create_document", { title: "Omit doc", markdown: `# Omit\n\n${marker} text.\n` })
    ).json.documentId as string;
    const doc = await call("get_document", { documentId: docId, omitContent: true });
    expect(doc.isError).toBeFalsy();
    expect(doc.json).not.toHaveProperty("documentText");
    expect(doc.content[0].text).not.toContain(marker);
    expect(doc.content[0].text).not.toContain("Omit doc");
    expect(doc.json).toMatchObject({ number: 1, reviewState: "draft", url: `https://wardby.example/d/${docId}` });
    expect(doc.card!.bodyHtml).toContain(marker);
    // false (or left out) reads the text as before.
    expect((await call("get_document", { documentId: docId, omitContent: false })).json.documentText).toContain(marker);

    const files = coffeeFiles();
    const designId = (await call("create_document", { kind: "design", title: "Omit design", files })).json
      .documentId as string;
    const design = await call("get_document", { documentId: designId, omitContent: true });
    expect(design.json).not.toHaveProperty("documentText");
    expect(design.json.kind).toBe("design");
    expect(design.json.files.map((f: { path: string }) => f.path)).toEqual(Object.keys(files).sort());
    expect(design.json.files[0].bytes).toBeGreaterThan(0);
    expect(design.json.warnings).toEqual(expect.any(Array));
    for (const [path, content] of Object.entries(files)) {
      // No file's content anywhere in the text result (each file is long; its first 60 characters stand in).
      expect(design.content[0].text, path).not.toContain(content.slice(0, 60));
    }
    expect(design.card!.boards!.length).toBe(parseManifest(files["manifest.json"]).boards.length);
    expect(design.card!.boards![0].html.length).toBeGreaterThan(0);
  });

  it("review buttons per role", async () => {
    const callOwner = await connect(owner);
    const callReviewer = await connect(reviewer);
    const callReader = await connect(reader);
    const id = (await callOwner("create_document", { title: "Roles", markdown: "# R\n" })).json.documentId as string;
    await grantRead(id, reader);
    await callOwner("submit_for_review", { documentId: id, reviewers: [reviewer.id] });

    const asked = (await callReviewer("get_document", { documentId: id })).card!;
    expect(asked).toMatchObject({ canReview: true, myVerdict: null, state: "in_review" });
    expect(asked.progress).toEqual({ approved: 0, total: 1 });

    const notAsked = (await callReader("get_document", { documentId: id })).card!;
    expect(notAsked.canReview).toBe(false);
    expect(notAsked.myVerdict).toBeNull();

    const ownerView = await getReviewView(db, id, { kind: "principal", principalId: owner.id });
    expect((await callOwner("get_document", { documentId: id })).card!.canReview).toBe(ownerView.can.review);

    const verdict = await callReviewer("review_document", { documentId: id, verdict: "approve", versionNumber: 1 });
    expect(verdict.isError).toBeFalsy();
    const after = (await callReviewer("get_document", { documentId: id })).card!;
    expect(after.myVerdict).toBe("approved");
    expect(after.progress).toEqual({ approved: 1, total: 1 });

    // A real refusal's first text is its code alone or "<code>: <detail>": the shape the card's short() reads the
    // code from (document-card.ts, the same pattern), never the rest. The SDK's own input validation has no code.
    const shortCode = (text: string) => text.match(/^[a-z][a-z0-9_]*(?=:|$)/)?.[0];
    const refusals = [
      await callReader("review_document", { documentId: id, verdict: "approve", versionNumber: 1 }),
      await callReviewer("review_document", { documentId: id, verdict: "request_changes", versionNumber: 99 }),
      await callReviewer("review_document", { documentId: id, verdict: "nope", versionNumber: 1 }),
    ];
    expect(refusals.map((r) => r.isError)).toEqual([true, true, true]);
    const firsts = refusals.map((r) => r.content[0].text);
    expect(firsts[0]).toBe("document_access_denied");
    expect(firsts[1].startsWith("document_version_conflict: ")).toBe(true);
    expect(firsts.map(shortCode)).toEqual(["document_access_denied", "document_version_conflict", undefined]);
  });

  it("no Submit where it does not apply (#721 E2): a brief handed to its router, a draft whose set is in review", async () => {
    const callOwner = await connect(owner);
    const asOwner = { kind: "principal" as const, principalId: owner.id };
    const router = (
      await db.agent.create({
        data: { name: `carddata-router-${s}`, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner.id, router: true },
      })
    ).id;
    try {
      // A finished document with no router may still be submitted as it is; a brief handed to its router may not.
      const plain = (await createDocument(db, cipher, { ownerId: owner.id, title: "Plain", markdown: "# P" })).id;
      await finishDocument(db, cipher, { documentId: plain, viewer: asOwner });
      expect((await callOwner("get_document", { documentId: plain })).card!.canSubmit).toBe(true);
      const brief = (await createDocument(db, cipher, { ownerId: owner.id, title: "Brief: chips", markdown: "# B" })).id;
      await db.document.update({ where: { id: brief }, data: { routerAgentId: router } });
      await finishDocument(db, cipher, { documentId: brief, viewer: asOwner });
      expect((await callOwner("get_document", { documentId: brief })).card!.canSubmit).toBe(false);

      // A draft of a set whose other document is in review (part of that round): no Submit.
      const setId = (
        await db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `round-${s}` }, select: { id: true } })
      ).id;
      const inReview = (
        await createDocument(db, cipher, { ownerId: owner.id, title: "Option A", markdown: "# A", setId })
      ).id;
      const draft = (
        await createDocument(db, cipher, { ownerId: owner.id, title: "Option B", markdown: "# B", setId })
      ).id;
      expect((await callOwner("get_document", { documentId: draft })).card!.canSubmit).toBe(true);
      await submitForReview(db, cipher, { documentId: inReview, viewer: asOwner, reviewers: [reviewer.id] });
      expect((await callOwner("get_document", { documentId: draft })).card!.canSubmit).toBe(false);
    } finally {
      await db.document.updateMany({ where: { routerAgentId: router }, data: { routerAgentId: null } });
      await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
      await db.agent.delete({ where: { id: router } });
    }
  });

  it("reviewer chips in the page's wording, the final approver, and Submit for the owner", async () => {
    const callOwner = await connect(owner);
    const callReviewer = await connect(reviewer);
    const callReader = await connect(reader);
    const named = (principalId: string, displayName: string) =>
      db.principalProfile.upsert({
        where: { principalId },
        create: { principalId, displayName, source: "oidc" },
        update: { displayName },
      });
    await named(reviewer.id, "Rae <b>x</b>");
    await named(reader.id, "Reed");
    const id = (await callOwner("create_document", { title: "Chips", markdown: "# C\n" })).json.documentId as string;

    // A draft: no reviewers yet; the owner may submit, a reader may not.
    const draft = (await callOwner("get_document", { documentId: id })).card!;
    expect(draft).toMatchObject({ state: "draft", reviewers: [], finalApprover: null, canSubmit: true });
    await grantRead(id, reader);
    expect((await callReader("get_document", { documentId: id })).card!.canSubmit).toBe(false);
    // The owner's text result carries the candidates (people with access) whenever the card offers Submit.
    expect((await callOwner("get_document", { documentId: id })).json.reviewCandidates).toEqual(
      expect.arrayContaining([reader.id]),
    );

    const submitted = await callOwner("submit_for_review", {
      documentId: id,
      reviewers: [reviewer.id, reader.id],
      finalApproverId: owner.id,
    });
    expect(submitted.isError).toBeFalsy();
    await callReviewer("review_document", { documentId: id, verdict: "approve", versionNumber: 1 });

    const view = await getReviewView(db, id, { kind: "principal", principalId: reviewer.id });
    const asReviewer = (await callReviewer("get_document", { documentId: id })).card!;
    expect(asReviewer.reviewers).toEqual(
      view.reviewers.map((r) => ({
        name: r.name,
        chip: reviewerChip(r),
        me: r.me,
        verdict: r.verdict,
        older: r.verdict !== "none" && !r.current,
      })),
    );
    expect(asReviewer.reviewers.find((r) => r.me)).toEqual({ name: "Rae <b>x</b>", chip: "Approved v1", me: true, verdict: "approved", older: false });
    expect(asReviewer.reviewers.find((r) => !r.me)).toEqual({ name: "Reed", chip: "No verdict yet", me: false, verdict: "none", older: false });
    expect(asReviewer.finalApprover).toBe(view.finalApprover!.name);
    // A reviewer cannot submit or edit the reviewers.
    expect(asReviewer.canSubmit).toBe(false);

    await callReader("review_document", {
      documentId: id,
      verdict: "request_changes",
      versionNumber: 1,
      note: "more",
    });
    // In review (changes requested): the owner may still replace the reviewers (the page's Edit reviewers).
    const asOwner = (await callOwner("get_document", { documentId: id })).card!;
    expect(asOwner.state).toBe("changes_requested");
    expect(asOwner.canSubmit).toBe(true);
    expect(asOwner.reviewers.find((r) => r.name === "Reed")!.chip).toBe("Changes requested v1");
    expect((await callOwner("get_document", { documentId: id })).json.reviewCandidates).toEqual(
      expect.arrayContaining([reviewer.id, reader.id]),
    );
    // The reviewer's note is not card data.
    expect(JSON.stringify(asOwner)).not.toContain("more");
  });

  it("review buttons only on the current version", async () => {
    const callOwner = await connect(owner);
    const callReviewer = await connect(reviewer);
    const id = (await callOwner("create_document", { title: "Old", markdown: "# v1\n" })).json.documentId as string;
    await callOwner("publish_version", { documentId: id, baseNumber: 1, markdown: "# v2\n" });
    await callOwner("submit_for_review", { documentId: id, reviewers: [reviewer.id] });
    const old = (await callReviewer("get_document", { documentId: id, versionNumber: 1 })).card!;
    expect(old).toMatchObject({ versionNumber: 1, currentVersion: 2, canReview: false });
    expect((await callReviewer("get_document", { documentId: id })).card!.canReview).toBe(true);
  });

  it("choose candidates equal the page's", async () => {
    const callOwner = await connect(owner);
    const callReviewer = await connect(reviewer);
    const make = async (title: string) => {
      const docId = (await callOwner("create_document", { title, markdown: `# ${title}\n` })).json
        .documentId as string;
      return docId;
    };
    const submit = (docId: string) => callOwner("submit_for_review", { documentId: docId, reviewers: [reviewer.id] });
    const viewer = { kind: "principal" as const, principalId: reviewer.id };
    const expected = (members: PlanSetDocumentView[], current: string, kind: SetKind) =>
      chooseCandidates(
        members.map((d) => ({ ...d, current: d.id === current })),
        kind,
      ).map((c) => ({ id: c.id, title: c.title, label: c.path, ticked: c.ticked }));

    // A plan set: plan.md, two options of one family and a shared screen.
    const plan = await db.planSet.create({
      data: { agentId, repository: "o/card-data", number: 7, store: "wardby", createdByRunId: "fixture" },
    });
    const planMembers: Record<string, string> = {};
    for (const [title, planPath] of [
      ["Plan", "plan.md"],
      ["Option A", "option-a/screen.md"],
      ["Option B", "option-b/screen.md"],
      ["Shared", "shared.md"],
    ] as const) {
      const docId = await make(title);
      await db.document.update({ where: { id: docId }, data: { planSetId: plan.id, planPath } });
      await submit(docId);
      planMembers[planPath] = docId;
    }
    const chosenPlan = planMembers["option-a/screen.md"];
    const planCard = (await callReviewer("get_document", { documentId: chosenPlan })).card!;
    const planSet = (await readablePlanSet(db, plan.id, viewer))!;
    expect(planCard.choose).not.toBeNull();
    expect(planCard.choose!.candidates).toEqual(expected(planSet.documents, chosenPlan, "plan"));
    expect(planCard.choose!.candidates.some((c) => c.ticked)).toBe(true);
    expect(planCard.choose!.candidates.some((c) => !c.ticked)).toBe(true);
    expect(planCard.set).toMatchObject({ name: "Plan 7" });
    expect(planCard.set!.members.map((m) => m.id).sort()).toEqual(Object.values(planMembers).sort());
    expect(planCard.set!.members.find((m) => m.current)!.id).toBe(chosenPlan);

    // An option set: two alternatives in one group.
    const optionSet = await db.documentSet.create({
      data: { agentId, ownerId: owner.id, name: `Logos ${s.slice(0, 6)}` },
    });
    const optionIds: string[] = [];
    for (const option of ["a", "b"]) {
      const docId = await make(`Logo ${option}`);
      await db.document.update({ where: { id: docId }, data: { setId: optionSet.id, option } });
      await submit(docId);
      optionIds.push(docId);
    }
    const optionCard = (await callReviewer("get_document", { documentId: optionIds[0] })).card!;
    const options = (await readableOptionSet(db, optionSet.id, viewer))!;
    expect(optionCard.choose!.candidates).toEqual(expected(options.documents, optionIds[0], "options"));
    expect(optionCard.choose!.candidates).toEqual([
      { id: optionIds[1], title: "Logo b", label: "b", ticked: true },
    ]);
    expect(optionCard.set).toMatchObject({ name: `Logos ${s.slice(0, 6)}` });

    // Someone who cannot choose gets no candidates.
    await grantRead(optionIds[0], reader);
    expect((await (await connect(reader))("get_document", { documentId: optionIds[0] })).card!.choose).toBeNull();
  });

  it("no set bar for a two-member set once one member is removed", async () => {
    const call = await connect(owner);
    const set = await db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `Pair ${s.slice(0, 6)}` } });
    const ids: string[] = [];
    for (const option of ["a", "b"]) {
      const docId = (await call("create_document", { title: `Pair ${option}`, markdown: "# Pair\n" })).json
        .documentId as string;
      await db.document.update({ where: { id: docId }, data: { setId: set.id, option } });
      ids.push(docId);
    }
    expect((await call("get_document", { documentId: ids[0] })).card!.set!.members).toHaveLength(2);
    await db.document.update({ where: { id: ids[1] }, data: { removedFromPlan: true } });
    expect((await call("get_document", { documentId: ids[0] })).card!.set).toBeNull();
  });

  it("a carried stage reads as carried on the card and in its set bar (#721 FR1)", async () => {
    const call = await connect(owner);
    const set = await db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `Dirs ${s.slice(0, 6)}` } });
    const next = await db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `Crit ${s.slice(0, 6)}` } });
    const make = async (title: string, setId: string) => {
      const docId = (await call("create_document", { title, markdown: `# ${title}\n` })).json.documentId as string;
      // One agent writes both stages: only the "stage" mark makes a replacement a carry.
      await db.document.update({ where: { id: docId }, data: { setId, agentId } });
      return docId;
    };
    const [a, b] = [await make("Direction A", set.id), await make("Direction B", set.id)];
    const critique = await make("Critique", next.id);
    for (const id of [a, b]) {
      await db.document.update({ where: { id }, data: { reviewState: "replaced", replacedById: critique } });
    }
    await db.documentReviewEvent.create({
      data: { documentId: a, kind: "replaced", fromState: "draft", toState: "replaced", versionNumber: 1, declinedBy: "stage" },
    });
    await db.documentReviewEvent.create({
      data: { documentId: b, kind: "replaced", fromState: "draft", toState: "replaced", versionNumber: 1 },
    });
    const card = (await call("get_document", { documentId: a })).card!;
    expect(card.stateText).toBe("Carried into Critique");
    expect(card.set!.members.map((m) => [m.title, m.stateText])).toEqual([
      ["Direction A", "Carried forward"],
      ["Direction B", "Closed · Replaced"],
    ]);
    expect((await call("get_document", { documentId: b })).card!.stateText).toBe("Closed · Replaced by Critique");
  });

  it("secret values never reach the card", async () => {
    const secret = "fake-card-secret-9f3a";
    const secretRow = await db.secret.create({
      data: { name: `carddata-${s}`, ciphertext: secret, keyId: "test", ownerId: owner.id },
    });
    await db.agentSecret.create({ data: { agentId, secretId: secretRow.id, boundName: "CARD_KEY" } });
    const call = await connect(owner);

    const docId = (await call("create_document", { title: "S", markdown: "# S\n" })).json.documentId as string;
    await db.document.update({ where: { id: docId }, data: { agentId } });
    const pub = await call("publish_version", {
      documentId: docId,
      baseNumber: 1,
      markdown: `# S\n\nthe key is ${secret}\n`,
    });
    expect(pub.isError).toBeFalsy();
    const doc = await call("get_document", { documentId: docId });
    expect(doc.card!.bodyHtml).toContain("the key is [REDACTED]");
    expect(JSON.stringify(doc._meta)).not.toContain(secret);

    const files = coffeeFiles();
    const designId = (await call("create_document", { kind: "design", title: "SD", files })).json
      .documentId as string;
    await db.document.update({ where: { id: designId }, data: { agentId } });
    const home = files["boards/home.html"].replace(/<\/body>|$/, (m) => `<p>key ${secret}</p>${m}`);
    const pubDesign = await call("publish_version", {
      documentId: designId,
      baseNumber: 1,
      files: { ...files, "boards/home.html": home },
    });
    expect(pubDesign.isError).toBeFalsy();
    const design = await call("get_document", { documentId: designId });
    expect(design.card!.boards!.some((b) => b.html.includes("key [REDACTED]"))).toBe(true);
    expect(JSON.stringify(design._meta)).not.toContain(secret);
  });

  it("an envelope-declared client gets the card", async () => {
    // A 2026-07-28 client sends its capabilities in every request's envelope (caller _meta keys take precedence
    // over the client's own). This client declared none at connect, so only the envelope carries the extension.
    const call = await connect(owner, {});
    const id = (await call("create_document", { title: "Env", markdown: "# Env\n" })).json.documentId as string;
    expect(call.server.server.getClientCapabilities()?.extensions).toBeUndefined();
    expect((await call("get_document", { documentId: id })).card).toBeUndefined();
    const viaEnvelope = await call("get_document", { documentId: id }, { [CLIENT_CAPABILITIES_META_KEY]: APPS_CAPABILITIES });
    expect(viaEnvelope.card).toMatchObject({ documentId: id, kind: "document" });
    // The envelope wins over the session: a client that declared the extension at connect but not in this request.
    const declared = await connect(owner);
    const without = await declared("get_document", { documentId: id }, { [CLIENT_CAPABILITIES_META_KEY]: {} });
    expect(without.card).toBeUndefined();
  });
});
