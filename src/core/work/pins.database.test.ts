/**
 * Pinned documents and status pages (#721 §12, §4) against real PostgreSQL: who pins, the limit, readability, the
 * project view's Pinned and Status sections, the tracker block (status links first, never their text) and a fake
 * secret kept out of a pin's note. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { handleDocumentTool } from "../document-tools.js";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import * as events from "../documents/events.js";
import { createDocument } from "../documents/service.js";
import { attachSecret, createSecret } from "../secrets.js";
import { blockAdf, blockMarkdown } from "./block-render.js";
import { buildModel } from "./block-writer.js";
import { workViewerOf } from "./loader.js";
import { MAX_PINS_PER_ISSUE, STATUS_EXCERPT_CHARS, pinDocument, pinsFor, statusDocsFor } from "./pins.js";
import { getProject } from "./projects.js";
import { liftText } from "../../mcp/tools/work.js";

const SECRET = "pin-s3cr3t-value";
const ORIGIN = "https://wardby.example.test";

describe.skipIf(!process.env.DATABASE_URL)("pinned documents and status pages (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const project = `PN${s.toUpperCase().replace(/[^A-Z]/g, "X")}`;
  const owner = `pn-owner-${s}`;
  const stranger = `pn-stranger-${s}`;
  const router = `pn-router-${s}`;
  const writer = `pn-writer-${s}`;
  const outsider = `pn-outsider-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };
  const asStranger: Viewer = { kind: "principal", principalId: stranger };
  const ownerView = workViewerOf(owner, undefined);
  const strangerView = workViewerOf(stranger, undefined);
  const setting = { access: "write", reviewers: [owner], finalApproverId: null, maxNewPerRun: 20, plans: [] };
  let routerRun: string;
  let outsiderRun: string;
  let n = 0;

  beforeAll(async () => {
    for (const id of [owner, stranger]) await db.principal.create({ data: { id, subject: id } });
    await db.principalProfile.create({ data: { principalId: owner, displayName: "Olive Owner", source: "oidc" } });
    for (const id of [router, writer, outsider]) {
      await db.agent.create({
        data: {
          id,
          name: id,
          systemPrompt: "p",
          model: "m",
          budgetUsd: 1,
          ownerId: owner,
          router: id === router,
          documentTools: setting,
        },
      });
    }
    await createSecret(`PN_KEY_${s}`, SECRET, owner, cipher, db);
    await attachSecret(writer, `PN_KEY_${s}`, owner, db);
    routerRun = (await db.run.create({ data: { agentId: router } })).id;
    outsiderRun = (await db.run.create({ data: { agentId: outsider } })).id;
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.runDocumentGrant.deleteMany({ where: { runId: { in: [routerRun, outsiderRun] } } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer, outsider] } } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.agentSecret.deleteMany({ where: { agentId: writer } });
    await db.secret.deleteMany({ where: { ownerId: owner } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, outsider] } } });
    await db.principalProfile.deleteMany({ where: { principalId: owner } });
    await db.principal.deleteMany({ where: { id: { in: [owner, stranger] } } });
    await db.$disconnect();
  });

  const newSet = async (name: string) =>
    (await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name, routerAgentId: router } })).id;
  const doc = async (title: string, setId?: string, markdown?: string) =>
    (
      await createDocument(db, cipher, {
        ownerId: owner,
        title,
        markdown: markdown ?? `# ${title}\n`,
        agentId: writer,
        ...(setId ? { setId } : {}),
      })
    ).id;
  const issue = async (parentKey?: string) => {
    n += 1;
    return db.workItem.create({
      data: {
        provider: "jira",
        key: `${project}-${n}`,
        scopeKey: project,
        title: `Issue ${n}`,
        parentKey: parentKey ?? null,
      },
    });
  };
  const linkSet = (workItemId: string, setId: string) =>
    db.workIssueLink.create({ data: { workItemId, setId, source: "person" } });
  const asRouter = async (documentId: string): Promise<Viewer> => {
    await db.runDocumentGrant.upsert({
      where: { runId_documentId: { runId: routerRun, documentId } },
      create: { runId: routerRun, documentId },
      update: {},
    });
    return { kind: "agent", agentId: router, runId: routerRun };
  };
  const failsWith = async (p: Promise<unknown>, message: string) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(message);
  };
  const pin = (documentId: string, workItemId: string | null, viewer: Viewer, note?: string) =>
    pinDocument(db, cipher, { documentId, workItemId, pinned: true, viewer, ...(note !== undefined ? { note } : {}) });
  const grantRead = (documentId: string, principalId: string) =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level: "read",
      },
    });
  const statusPage = (id: string) => db.document.update({ where: { id }, data: { statusPage: true } });

  /** An issue with one set of one document, linked. */
  const linked = async (title = "Doc") => {
    const item = await issue();
    const setId = await newSet(`pn-set-${n}-${s}`);
    await linkSet(item.id, setId);
    const documentId = await doc(title, setId);
    return { item, setId, documentId };
  };

  it("router_run_pins_linked_document", async () => {
    const { item, documentId } = await linked();
    const viewer = await asRouter(documentId);
    const events = await db.documentReviewEvent.count({ where: { documentId } });
    expect(await pin(documentId, null, viewer, "the plan of record")).toEqual({ pinned: true, workItemId: item.id });
    const [p] = await pinsFor(db, { workItemId: item.id, viewer: ownerView });
    expect(p).toMatchObject({
      documentId,
      state: "draft",
      pinnedBy: router,
      note: "the plan of record",
      pagePath: `/d/${documentId}`,
    });
    // The agent tool does the same, and unpins; pinning again is idempotent.
    const call = async (args: object) =>
      JSON.parse(
        await handleDocumentTool("doc_pin", JSON.stringify(args), {
          db,
          cipher,
          agentId: router,
          runId: routerRun,
          ownerId: owner,
        } as never),
      );
    expect(await call({ documentId, pinned: true })).toEqual({ id: documentId, pinned: true, issue: item.id });
    expect(await db.documentPin.count({ where: { workItemId: item.id } })).toBe(1);
    expect(await call({ documentId, pinned: false })).toEqual({ id: documentId, pinned: false, issue: item.id });
    expect(await db.documentPin.count({ where: { workItemId: item.id } })).toBe(0);
    // Pins change no state and record no review event.
    expect(await db.documentReviewEvent.count({ where: { documentId } })).toBe(events);
    expect((await db.document.findUniqueOrThrow({ where: { id: documentId } })).reviewState).toBe("draft");
  });

  it("unrelated_agent_refused", async () => {
    const { item, documentId } = await linked();
    await db.runDocumentGrant.create({ data: { runId: outsiderRun, documentId } });
    await failsWith(
      pin(documentId, null, { kind: "agent", agentId: outsider, runId: outsiderRun }),
      "document_review_forbidden",
    );
    // The writer is not the router either.
    const writerRun = (await db.run.create({ data: { agentId: writer } })).id;
    await db.runDocumentGrant.create({ data: { runId: writerRun, documentId } });
    await failsWith(
      pin(documentId, null, { kind: "agent", agentId: writer, runId: writerRun }),
      "document_review_forbidden",
    );
    expect(await db.documentPin.count({ where: { workItemId: item.id } })).toBe(0);
  });

  it("person_pins_and_unpins", async () => {
    const { item, documentId } = await linked();
    expect(await pin(documentId, null, asOwner)).toEqual({ pinned: true, workItemId: item.id });
    expect((await pinsFor(db, { workItemId: item.id, viewer: ownerView }))[0]).toMatchObject({
      pinnedBy: "Olive Owner",
    });
    // A reader without write access cannot pin or unpin; one who cannot read gets not found.
    await grantRead(documentId, stranger);
    await failsWith(pin(documentId, null, asStranger), "document_access_denied");
    await failsWith(
      pinDocument(db, cipher, { documentId, workItemId: null, pinned: false, viewer: asStranger }),
      "document_access_denied",
    );
    const unpin = () => pinDocument(db, cipher, { documentId, workItemId: item.id, pinned: false, viewer: asOwner });
    expect(await unpin()).toEqual({ pinned: false, workItemId: item.id });
    // Not pinned any more: a no-op success.
    expect(await unpin()).toEqual({ pinned: false, workItemId: item.id });
  });

  it("pin_and_unpin_send_the_documents_review_event", async () => {
    const { item, documentId } = await linked();
    const spy = vi.spyOn(events, "notifyDocumentChange");
    const sent = () => spy.mock.calls.map(([, id, kind]) => ({ id, kind }));
    try {
      await pin(documentId, null, asOwner);
      // The same id-only event park and stop send, so open project pages and index tabs refetch.
      expect(sent()).toEqual([{ id: documentId, kind: "review" }]);
      spy.mockClear();
      await pinDocument(db, cipher, { documentId, workItemId: item.id, pinned: false, viewer: asOwner });
      expect(sent()).toEqual([{ id: documentId, kind: "review" }]);
      spy.mockClear();
      // Unpinning what is not pinned changes nothing and says nothing.
      await pinDocument(db, cipher, { documentId, workItemId: item.id, pinned: false, viewer: asOwner });
      expect(sent()).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("unlinked_document_refused_pin_not_linked", async () => {
    const lone = await doc("Lone");
    await failsWith(pin(lone, null, asOwner), "pin_not_linked");
    const { documentId } = await linked();
    const other = await issue();
    await failsWith(pin(documentId, other.id, asOwner), "pin_not_linked");
    // A document linked to a child ticket pins on its parent, and on the child.
    const parent = await issue();
    const child = await issue(parent.key);
    const setId = await newSet(`pn-child-${s}`);
    await linkSet(child.id, setId);
    const d = await doc("Child doc", setId);
    expect(await pin(d, parent.id, asOwner)).toEqual({ pinned: true, workItemId: parent.id });
    expect(await pin(d, null, asOwner)).toEqual({ pinned: true, workItemId: child.id });
  });

  it("eleventh_pin_refused_pin_limit", async () => {
    const item = await issue();
    const setId = await newSet(`pn-limit-${s}`);
    await linkSet(item.id, setId);
    const ids: string[] = [];
    for (let i = 0; i < MAX_PINS_PER_ISSUE; i++) {
      const d = await doc(`Pin ${i}`, setId);
      ids.push(d);
      await pin(d, null, asOwner);
    }
    const extra = await doc("One too many", setId);
    await failsWith(pin(extra, null, asOwner), "pin_limit");
    // Pinning one already pinned still works at the limit; an unpin makes room.
    expect(await pin(ids[0], null, asOwner)).toMatchObject({ pinned: true });
    await pinDocument(db, cipher, { documentId: ids[3], workItemId: null, pinned: false, viewer: asOwner });
    expect(await pin(extra, null, asOwner)).toMatchObject({ pinned: true });
    const shown = await pinsFor(db, { workItemId: item.id, viewer: ownerView });
    expect(shown.map((p) => p.documentId)).toEqual([...ids.filter((_, i) => i !== 3), extra]);
  });

  it("project_view_lists_pins_first_in_order", async () => {
    const { item, setId, documentId } = await linked("First");
    const second = await doc("Second", setId);
    const third = await doc("Third", setId);
    await pin(third, null, asOwner);
    await pin(documentId, null, asOwner, "decision");
    await pin(second, null, asOwner);
    await db.document.update({ where: { id: second }, data: { reviewState: "archived" } });
    await db.document.update({ where: { id: documentId }, data: { label: "Approved" } });
    const view = await getProject(db, ownerView, { issue: { provider: "jira", key: item.key } });
    expect(view?.pinned.map((p) => [p.title, p.state, p.label, p.note])).toEqual([
      ["Third", "draft", null, null],
      ["First", "draft", "Approved", "decision"],
      ["Second", "archived", null, null],
    ]);
    expect(view?.pinned[0].pagePath).toBe(`/d/${third}`);
  });

  it("unreadable_pin_hidden", async () => {
    const { item, setId, documentId } = await linked("Readable");
    const hidden = await doc("Hidden", setId);
    await pin(documentId, null, asOwner);
    await pin(hidden, null, asOwner);
    await grantRead(documentId, stranger);
    const view = await getProject(db, strangerView, { issue: { provider: "jira", key: item.key } });
    expect(view?.pinned.map((p) => p.title)).toEqual(["Readable"]);
    expect((await pinsFor(db, { workItemId: item.id, viewer: strangerView })).map((p) => p.title)).toEqual([
      "Readable",
    ]);
  });

  it("block_renders_pinned_first", async () => {
    const { item, documentId } = await linked("Plan of record");
    await pin(documentId, null, asOwner, "the one");
    await db.document.update({ where: { id: documentId }, data: { label: "Approved", reviewState: "approved" } });
    const model = await buildModel(db, owner, item, ORIGIN);
    expect(model.pinned).toEqual([
      {
        title: "Plan of record",
        url: `${ORIGIN}/d/${documentId}`,
        state: "Closed · Accepted",
        label: "Approved",
        note: "the one",
      },
    ]);
    const md = blockMarkdown(model, "github");
    expect(md.indexOf("**Pinned**")).toBeGreaterThan(-1);
    expect(md.indexOf("**Pinned**")).toBeLessThan(md.indexOf("#stage-"));
    expect(md).toContain(`[Plan of record](${ORIGIN}/d/${documentId}) — Closed · Accepted · Approved: the one`);
    const adf = JSON.stringify(blockAdf(model));
    expect(adf).toContain("Plan of record");
    expect(adf.indexOf("Pinned")).toBeLessThan(adf.indexOf("#stage-"));
  });

  it("block_and_view_mark_a_carried_pin_carried_forward", async () => {
    // A stage the loop closed into a later one (#721 FR1): the list words, never "Closed · Replaced".
    const { item, setId, documentId } = await linked("Directions");
    const critique = await doc("Critique", await newSet(`pn-next-${n}-${s}`));
    const real = await doc("Old notes", setId);
    await pin(documentId, null, asOwner);
    await pin(real, null, asOwner);
    for (const [id, mark] of [
      [documentId, "stage"],
      [real, null],
    ] as const) {
      await db.document.update({ where: { id }, data: { reviewState: "replaced", replacedById: critique } });
      await db.documentReviewEvent.create({
        data: {
          documentId: id,
          kind: "replaced",
          fromState: "draft",
          toState: "replaced",
          versionNumber: 1,
          declinedBy: mark,
        },
      });
    }
    const view = await getProject(db, ownerView, { issue: { provider: "jira", key: item.key } });
    expect(view?.pinned.map((p) => [p.title, p.carried ?? false])).toEqual([
      ["Directions", true],
      ["Old notes", false],
    ]);
    const model = await buildModel(db, owner, item, ORIGIN);
    expect(model.pinned?.map((p) => p.state)).toEqual(["Closed · Carried forward", "Closed · Replaced"]);
  });

  it("pin_note_redacted_and_lifted", async () => {
    const { item, documentId } = await linked();
    // The document's agent (writer) holds the secret: the router's note about it is redacted before it is stored.
    await pin(documentId, null, await asRouter(documentId), `see ${SECRET} for details`);
    const row = await db.documentPin.findFirstOrThrow({ where: { workItemId: item.id } });
    expect(row.note).not.toContain(SECRET);
    expect(row.note).toContain("see ");
    const view = await getProject(db, ownerView, { issue: { provider: "jira", key: item.key } });
    const lines = new Map<string, string>();
    const structure = liftText(
      { pinned: view?.pinned.map(({ state, ...p }) => ({ ...p, reviewState: state })) },
      lines,
    );
    expect(JSON.stringify(structure)).not.toContain("see ");
    expect(JSON.stringify(structure)).not.toContain(SECRET);
    expect([...lines.values()].some((t) => t.startsWith("see "))).toBe(true);
    expect([...lines.keys()].some((k) => k === `${documentId}.note`)).toBe(true);
    expect([...lines.values()].join("\n")).not.toContain(SECRET);
    // The block model carries the stored (redacted) note only.
    expect(JSON.stringify(await buildModel(db, owner, item, ORIGIN))).not.toContain(SECRET);
  });

  it("project_view_lists_status_docs_newest_first_with_excerpt", async () => {
    const item = await issue();
    const setId = await newSet(`pn-status-${s}`);
    await linkSet(item.id, setId);
    const older = await doc("Older status", setId, "# Older\n\nBuild is green.");
    const long = await doc("Newer status", setId, `# Newer\n\n${"x".repeat(2000)}`);
    const plain = await doc("Not a status page", setId);
    await statusPage(older);
    await statusPage(long);
    await db.document.update({ where: { id: older }, data: { updatedAt: new Date(Date.now() - 60_000) } });
    const view = await getProject(db, ownerView, { issue: { provider: "jira", key: item.key } });
    expect(view?.status.map((d) => d.title)).toEqual(["Newer status", "Older status"]);
    expect(view?.status[0]).toMatchObject({
      documentId: long,
      truncated: true,
      by: writer,
      version: 1,
      pagePath: `/d/${long}`,
    });
    expect(view?.status[0].excerpt).toHaveLength(STATUS_EXCERPT_CHARS);
    expect(view?.status[0].excerpt.startsWith("# Newer")).toBe(true);
    expect(view?.status[1]).toMatchObject({ truncated: false, excerpt: "# Older\n\nBuild is green." });
    expect(view?.status.some((d) => d.documentId === plain)).toBe(false);
    // The excerpt is lifted out of MCP's structure.
    const lines = new Map<string, string>();
    const structure = JSON.stringify(liftText({ status: view?.status }, lines));
    expect(structure).not.toContain("Build is green");
    expect(lines.get(`${older}.excerpt`)).toBe("# Older\n\nBuild is green.");
  });

  it("unreadable_status_doc_hidden", async () => {
    const { item, setId, documentId } = await linked("Visible status");
    const hidden = await doc("Hidden status", setId);
    await statusPage(documentId);
    await statusPage(hidden);
    await grantRead(documentId, stranger);
    const view = await getProject(db, strangerView, { issue: { provider: "jira", key: item.key } });
    expect(view?.status.map((d) => d.title)).toEqual(["Visible status"]);
    // An archived status page is left out too.
    await db.document.update({ where: { id: documentId }, data: { reviewState: "archived" } });
    expect(await statusDocsFor(db, { workItemId: item.id, setIds: [], viewer: ownerView })).toEqual([
      expect.objectContaining({ title: "Hidden status" }),
    ]);
  });

  it("issueless_project_lists_status_docs", async () => {
    // An issue-less set made by the router's work: the project is the chain from its first set.
    const setId = await newSet(`pn-issueless-${s}`);
    const status = await doc("Loop status", setId, "# Loop\n\nHalfway.");
    await doc("Draft", setId);
    await statusPage(status);
    const view = await getProject(db, ownerView, { work: setId });
    expect(view?.issue).toBeNull();
    expect(view?.pinned).toEqual([]);
    expect(view?.status).toEqual([expect.objectContaining({ documentId: status, excerpt: "# Loop\n\nHalfway." })]);
    const stranger2 = await getProject(db, strangerView, { work: setId });
    expect(stranger2).toBeNull();
  });

  it("block_lists_status_doc_link_without_text", async () => {
    const item = await issue();
    const setId = await newSet(`pn-blockstatus-${s}`);
    await linkSet(item.id, setId);
    const status = await doc("Loop status", setId, "# Loop\n\nPrivate progress text.");
    const pinned = await doc("Decision", setId);
    await statusPage(status);
    await pin(pinned, null, asOwner);
    const model = await buildModel(db, owner, item, ORIGIN);
    expect(model.status).toEqual([
      { title: "Loop status", url: `${ORIGIN}/d/${status}`, updatedAt: expect.any(String) },
    ]);
    const md = blockMarkdown(model, "github");
    expect(md).toContain(`[Loop status](${ORIGIN}/d/${status}) — updated `);
    // Status first, then pins, then the sets; none of the document's text.
    expect(md.indexOf("**Status**")).toBeLessThan(md.indexOf("**Pinned**"));
    expect(md.indexOf("**Pinned**")).toBeLessThan(md.indexOf("[Decision]"));
    expect(md).not.toContain("Private progress");
    expect(JSON.stringify(blockAdf(model))).not.toContain("Private progress");
    expect(JSON.stringify(model)).not.toContain("Private progress");
  });

  it("unpin_with_no_issue_is_a_no_op", async () => {
    const lone = await doc("Lone unpin");
    expect(
      await pinDocument(db, cipher, { documentId: lone, workItemId: null, pinned: false, viewer: asOwner }),
    ).toEqual({ pinned: false, workItemId: null });
  });

  it("detached_link_hides_pin_but_keeps_row", async () => {
    const { item, setId, documentId } = await linked("Soon detached");
    await pin(documentId, null, asOwner);
    expect(await pinsFor(db, { workItemId: item.id, viewer: ownerView })).toHaveLength(1);
    await db.workIssueLink.updateMany({ where: { setId, workItemId: item.id }, data: { detachedAt: new Date() } });
    expect(await pinsFor(db, { workItemId: item.id, viewer: ownerView })).toEqual([]);
    expect(await db.documentPin.count({ where: { workItemId: item.id } })).toBe(1);
    // Linked again, it shows again.
    await db.workIssueLink.updateMany({ where: { setId, workItemId: item.id }, data: { detachedAt: null } });
    expect(await pinsFor(db, { workItemId: item.id, viewer: ownerView })).toHaveLength(1);
  });

  it("status_limit_applies_after_readability", async () => {
    const { item, setId, documentId } = await linked("Readable old status");
    await statusPage(documentId);
    await db.document.update({ where: { id: documentId }, data: { updatedAt: new Date(Date.now() - 3_600_000) } });
    await grantRead(documentId, stranger);
    for (let i = 0; i < 55; i++) await statusPage(await doc(`Hidden status ${i}`, setId));
    const found = await statusDocsFor(db, { workItemId: item.id, setIds: [], viewer: strangerView });
    expect(found.map((d) => d.title)).toEqual(["Readable old status"]);
  });
});
