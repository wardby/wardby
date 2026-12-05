/**
 * Gates and status pages (set-flags.ts, #721) against real PostgreSQL: a router's run, or a run it started, marks
 * its set a gate; an unrelated agent is refused, and only a person turns a gate off; a gate set later keeps what
 * was finished and refuses new finishes; a status page is never submitted, finished or replaced; doc_create checks
 * before it stores anything. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { handleDocumentTool } from "../document-tools.js";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import { finishDocument } from "./finish.js";
import { REPLACE_REFUSAL_TEXT, replaceDocuments } from "./replace.js";
import { submitForReview } from "./review.js";
import { assertMayFlag, isRouterRunFor, setGate, setStatusPage } from "./set-flags.js";
import { createDocument } from "./service.js";

describe.skipIf(!process.env.DATABASE_URL)("gates and status pages (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const owner = `sf-owner-${s}`;
  const reviewer = `sf-reviewer-${s}`;
  const stranger = `sf-stranger-${s}`;
  const router = `sf-router-${s}`;
  const writer = `sf-writer-${s}`;
  const outsider = `sf-outsider-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };
  const asStranger: Viewer = { kind: "principal", principalId: stranger };
  const setting = { access: "write", reviewers: [reviewer], finalApproverId: null, maxNewPerRun: 20, plans: [] };
  let routerRun: string;
  let childRun: string;
  let outsiderRun: string;

  beforeAll(async () => {
    for (const id of [owner, reviewer, stranger]) await db.principal.create({ data: { id, subject: id } });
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
    routerRun = (await db.run.create({ data: { agentId: router } })).id;
    childRun = (await db.run.create({ data: { agentId: writer, parentRunId: routerRun } })).id;
    outsiderRun = (await db.run.create({ data: { agentId: outsider } })).id;
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: { in: [router, writer, outsider] } } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, outsider] } } });
    await db.run.deleteMany({ where: { agentId: router } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, outsider] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, reviewer, stranger] } } });
    await db.$disconnect();
  });

  /** A set made by the writer run under the router, so its recorded router is the router. */
  const routedSet = async (name: string) =>
    (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name, createdByRunId: childRun, routerAgentId: router },
      })
    ).id;
  const doc = async (data: { setId?: string; statusPage?: boolean } = {}) =>
    (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Notes",
        markdown: "# Notes",
        agentId: writer,
        ...(data.setId ? { setId: data.setId } : {}),
        ...(data.statusPage ? { statusPage: true } : {}),
      })
    ).id;
  const failsWith = async (p: Promise<unknown>, message: string) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(message);
    return err as Error;
  };
  const gateOf = async (id: string) => (await db.documentSet.findUniqueOrThrow({ where: { id } })).gate;

  it("router_child_run_marks_gate", async () => {
    const setId = await routedSet("gate-a");
    expect(await isRouterRunFor(db, { runId: childRun, setId })).toBe(true);
    expect(await isRouterRunFor(db, { runId: routerRun, setId })).toBe(true);
    await setGate(db, { setId, gate: true, viewer: { kind: "agent", agentId: writer, runId: childRun } });
    expect(await gateOf(setId)).toBe(true);
    const own = await routedSet("gate-b");
    await setGate(db, { setId: own, gate: true, viewer: { kind: "agent", agentId: router, runId: routerRun } });
    expect(await gateOf(own)).toBe(true);
    // The owner sets one too; a stranger cannot.
    const third = await routedSet("gate-c");
    await failsWith(setGate(db, { setId: third, gate: true, viewer: asStranger }), "document_review_forbidden");
    await setGate(db, { setId: third, gate: true, viewer: asOwner });
    expect(await gateOf(third)).toBe(true);
  });

  it("unrelated_agent_refused_gate", async () => {
    const setId = await routedSet("gate-d");
    expect(await isRouterRunFor(db, { runId: outsiderRun, setId })).toBe(false);
    await failsWith(
      setGate(db, { setId, gate: true, viewer: { kind: "agent", agentId: outsider, runId: outsiderRun } }),
      "document_review_forbidden",
    );
    expect(await gateOf(setId)).toBe(false);
    expect(await isRouterRunFor(db, { runId: childRun, setId: "no-such-set" })).toBe(false);
    // A missing set and one the viewer does not own answer alike.
    await failsWith(setGate(db, { setId: "no-such-set", gate: true, viewer: asStranger }), "document_review_forbidden");
    await failsWith(setGate(db, { setId, gate: true, viewer: asStranger }), "document_review_forbidden");
  });

  it("isRouterRunFor_is_false_on_a_cycle_or_a_chain_deeper_than_32", async () => {
    const setId = await routedSet("gate-loop");
    const a = await db.run.create({ data: { agentId: outsider } });
    const b = await db.run.create({ data: { agentId: outsider, parentRunId: a.id } });
    await db.run.update({ where: { id: a.id }, data: { parentRunId: b.id } });
    expect(await isRouterRunFor(db, { runId: b.id, setId })).toBe(false);
    // 35 runs deep, with the router's run at the top: out of reach.
    let parent: string = routerRun;
    for (let i = 0; i < 35; i++)
      parent = (await db.run.create({ data: { agentId: outsider, parentRunId: parent } })).id;
    expect(await isRouterRunFor(db, { runId: parent, setId })).toBe(false);
    await db.run.update({ where: { id: a.id }, data: { parentRunId: null } });
  });

  it("agent_cannot_unset_gate", async () => {
    const setId = await routedSet("gate-e");
    await setGate(db, { setId, gate: true, viewer: asOwner });
    await failsWith(
      setGate(db, { setId, gate: false, viewer: { kind: "agent", agentId: writer, runId: childRun } }),
      "document_review_forbidden",
    );
    await failsWith(
      setGate(db, { setId, gate: false, viewer: { kind: "agent", agentId: router, runId: routerRun } }),
      "document_review_forbidden",
    );
    expect(await gateOf(setId)).toBe(true);
    await setGate(db, { setId, gate: false, viewer: asOwner });
    expect(await gateOf(setId)).toBe(false);
  });

  it("gate_set_later_keeps_finished_refuses_new", async () => {
    const setId = await routedSet("gate-f");
    const early = await doc({ setId });
    const asWriter: Viewer = { kind: "agent", agentId: writer, runId: childRun };
    await finishDocument(db, cipher, { documentId: early, viewer: asWriter });
    await setGate(db, { setId, gate: true, viewer: asOwner });
    expect((await db.document.findUniqueOrThrow({ where: { id: early } })).reviewState).toBe("finished");
    const later = await doc({ setId });
    const err = await failsWith(
      finishDocument(db, cipher, { documentId: later, viewer: asWriter }),
      "document_finish_refused",
    );
    expect(err.cause).toBe("gate");
    // A person still can.
    await finishDocument(db, cipher, { documentId: later, viewer: asOwner });
  });

  it("status_page_cannot_be_submitted", async () => {
    const page = await doc({ statusPage: true });
    const plain = await doc();
    await failsWith(
      submitForReview(db, cipher, { documentId: page, viewer: asOwner, reviewers: [reviewer] }),
      "document_review_state_invalid",
    );
    await failsWith(finishDocument(db, cipher, { documentId: page, viewer: asOwner }), "document_finish_refused");
    // Neither replaced nor replacing.
    await failsWith(
      replaceDocuments(db, cipher, { byDocumentId: plain, replacedIds: [page], viewer: asOwner }),
      "document_replace_refused",
    );
    await failsWith(
      replaceDocuments(db, cipher, { byDocumentId: page, replacedIds: [plain], viewer: asOwner }),
      "document_replace_refused",
    );
    expect((await db.document.findUniqueOrThrow({ where: { id: plain } })).reviewState).toBe("draft");
    expect(await db.documentReviewEvent.count({ where: { documentId: page } })).toBe(0);
  });

  it("status_page_flag_rules", async () => {
    const page = await doc();
    await failsWith(
      setStatusPage(db, { documentId: page, statusPage: true, viewer: asStranger }),
      "document_not_found",
    );
    await setStatusPage(db, { documentId: page, statusPage: true, viewer: asOwner });
    expect((await db.document.findUniqueOrThrow({ where: { id: page } })).statusPage).toBe(true);
    await setStatusPage(db, { documentId: page, statusPage: false, viewer: asOwner });
    // Any submitted history refuses it.
    const submitted = await doc();
    await submitForReview(db, cipher, { documentId: submitted, viewer: asOwner, reviewers: [reviewer] });
    await failsWith(
      setStatusPage(db, { documentId: submitted, statusPage: true, viewer: asOwner }),
      "document_review_state_invalid",
    );
    // Finished history too.
    const finished = await doc();
    await finishDocument(db, cipher, { documentId: finished, viewer: asOwner });
    await failsWith(
      setStatusPage(db, { documentId: finished, statusPage: true, viewer: asOwner }),
      "document_review_state_invalid",
    );
  });

  it("doc_create_checks_before_storing", async () => {
    const call = (runId: string, agentId: string, args: unknown) =>
      handleDocumentTool("doc_create", JSON.stringify(args), { db, cipher, agentId, runId }).then((r) => JSON.parse(r));
    const before = await db.document.count({ where: { ownerId: owner } });
    const sets = await db.documentSet.count({ where: { agentId: outsider } });
    expect(await call(outsiderRun, outsider, { title: "x", markdown: "# x", set: "g", gate: true })).toMatchObject({
      error: "document_review_forbidden",
    });
    expect(await call(outsiderRun, outsider, { title: "x", markdown: "# x", statusPage: true })).toMatchObject({
      error: "document_review_forbidden",
    });
    // A gate needs a set.
    expect(await call(childRun, writer, { title: "x", markdown: "# x", gate: true })).toMatchObject({
      error: "document_review_state_invalid",
    });
    expect(await db.document.count({ where: { ownerId: owner } })).toBe(before);
    expect(await db.documentSet.count({ where: { agentId: outsider } })).toBe(sets);
    // From the router's tree it works: a new named set is a gate; the page is a status page.
    const ok = await call(childRun, writer, { title: "Gate doc", markdown: "# g", set: `gate-${s}`, gate: true });
    expect(ok.setId).toBeTruthy();
    expect(await gateOf(ok.setId)).toBe(true);
    const page = await call(childRun, writer, { title: "Status", markdown: "# s", statusPage: true });
    expect((await db.document.findUniqueOrThrow({ where: { id: page.id } })).statusPage).toBe(true);
    // A status page in a replaces list is a replaceRefused with the shared cause; the document stays.
    const plain = await call(childRun, writer, { title: "Plain", markdown: "# p" });
    const refused = await call(childRun, writer, { title: "Next", markdown: "# n", replaces: [page.id] });
    expect(refused.replaceRefused.cause).toBe("status_page");
    expect(refused.replaceRefused.message).toBe(REPLACE_REFUSAL_TEXT.status_page);
    expect(refused.id).toBeTruthy();
    expect(plain.id).toBeTruthy();
    await expect(assertMayFlag(db, { runId: outsiderRun, setId: null })).resolves.toBeUndefined();
  });
});
