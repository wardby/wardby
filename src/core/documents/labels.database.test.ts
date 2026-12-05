/**
 * Loop labels (labels.ts, #721) against real PostgreSQL: a router's run sets a label its router declares, a label
 * that does not fit the state or is not declared is refused, a label is cleared when the state moves where it no
 * longer fits and kept when it still does, and a secret in a declared name is stored redacted. Skipped without
 * DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { handleDocumentTool } from "../document-tools.js";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import type { Viewer } from "./access.js";
import { finishDocument } from "./finish.js";
import { setDocumentLabel } from "./labels.js";
import { getReviewView, record } from "./review.js";
import { setReviewActionHook } from "./review-hooks.js";
import { createReviewRouterHook, type StartRouter } from "../review-routing/hook.js";
import { createDocument, publishVersion } from "./service.js";

const SECRET = "s3cr3t-value";

describe.skipIf(!process.env.DATABASE_URL)("loop labels (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const owner = `lb-owner-${s}`;
  const stranger = `lb-stranger-${s}`;
  const router = `lb-router-${s}`;
  const writer = `lb-writer-${s}`;
  const outsider = `lb-outsider-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };
  const asStranger: Viewer = { kind: "principal", principalId: stranger };
  const asWriter: Viewer = { kind: "agent", agentId: writer, runId: `lb-wrun-${s}` };
  const setting = { access: "write", reviewers: [owner], finalApproverId: null, maxNewPerRun: 20, plans: [] };
  const labels = [
    { name: "QA: Fail", superState: "closed", outcome: "finished" },
    { name: "QA: Pass", superState: "closed", outcome: "accepted" },
    { name: "Working", superState: "working" },
    { name: "Out for review", superState: "waiting" },
    { name: `Leaky ${SECRET}`, superState: "working" },
  ];
  let routerRun: string;
  let childRun: string;
  let outsiderRun: string;
  let setId: string;

  beforeAll(async () => {
    for (const id of [owner, stranger]) await db.principal.create({ data: { id, subject: id } });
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
          ...(id === router ? { description: "routes", loopLabels: labels } : {}),
        },
      });
    }
    await createSecret(`LB_KEY_${s}`, SECRET, owner, cipher, db);
    await attachSecret(writer, `LB_KEY_${s}`, owner, db);
    routerRun = (await db.run.create({ data: { agentId: router } })).id;
    childRun = (await db.run.create({ data: { agentId: writer, parentRunId: routerRun } })).id;
    outsiderRun = (await db.run.create({ data: { agentId: outsider } })).id;
    setId = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name: `lb-set-${s}`, createdByRunId: childRun, routerAgentId: router },
      })
    ).id;
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.runDocumentGrant.deleteMany({ where: { runId: { in: [routerRun, outsiderRun] } } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, outsider] } } });
    await db.run.deleteMany({ where: { agentId: router } });
    await db.agentSecret.deleteMany({ where: { agentId: writer } });
    await db.secret.deleteMany({ where: { ownerId: owner } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, outsider] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, stranger] } } });
    await db.$disconnect();
  });

  const doc = async () =>
    (await createDocument(db, cipher, { ownerId: owner, title: "Notes", markdown: "# N", agentId: writer, setId })).id;
  const asRouter = async (documentId: string): Promise<Viewer> => {
    // The router's task grants it read access to the documents it routes.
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
  afterEach(() => setReviewActionHook(undefined));
  const stored = async (id: string) => (await db.document.findUniqueOrThrow({ where: { id } })).label;
  const moveTo = (documentId: string, from: string, to: "changes_requested" | "in_review") =>
    db.$transaction((tx) =>
      record(tx, { documentId, viewer: null, kind: "updated", from, to, versionNumber: 1, at: new Date() }),
    );

  it("router_run_sets_declared_label", async () => {
    const id = await doc();
    const viewer = await asRouter(id);
    // Matched ignoring case; the stored value is the declared spelling.
    expect(await setDocumentLabel(db, cipher, { documentId: id, label: "working", viewer })).toEqual({
      label: "Working",
    });
    expect(await stored(id)).toBe("Working");
    const view = await getReviewView(db, id, asOwner);
    expect(view).toMatchObject({ label: "Working", superState: "working", outcome: null });
    // A run the router started sets one too (the writer's child run), and the writer itself.
    expect(
      await setDocumentLabel(db, cipher, {
        documentId: id,
        label: "WORKING",
        viewer: { kind: "agent", agentId: writer, runId: childRun },
      }),
    ).toEqual({ label: "Working" });
    // A person with write access, and null clears.
    expect(await setDocumentLabel(db, cipher, { documentId: id, label: null, viewer: asOwner })).toEqual({
      label: null,
    });
    expect(await stored(id)).toBeNull();
    // The agent tool does the same.
    const out = JSON.parse(
      await handleDocumentTool("doc_set_label", JSON.stringify({ documentId: id, label: "working" }), {
        db,
        cipher,
        agentId: writer,
        runId: `lb-wrun-${s}`,
        ownerId: owner,
      } as never),
    );
    expect(out).toEqual({ id, label: "Working" });
    const refused = JSON.parse(
      await handleDocumentTool("doc_set_label", JSON.stringify({ documentId: id, label: "QA: Fail" }), {
        db,
        cipher,
        agentId: writer,
        runId: `lb-wrun-${s}`,
        ownerId: owner,
      } as never),
    );
    expect(refused).toMatchObject({ error: "label_mismatch" });
  });

  it("label_mismatch_refused", async () => {
    const id = await doc();
    const viewer = await asRouter(id);
    await failsWith(setDocumentLabel(db, cipher, { documentId: id, label: "QA: Fail", viewer }), "label_mismatch");
    await failsWith(
      setDocumentLabel(db, cipher, { documentId: id, label: "Out for review", viewer }),
      "label_mismatch",
    );
    await failsWith(setDocumentLabel(db, cipher, { documentId: id, label: "Nope", viewer }), "label_unknown");
    // The defaults are not in force once the router declares its own.
    await failsWith(setDocumentLabel(db, cipher, { documentId: id, label: "Draft", viewer }), "label_unknown");
    expect(await stored(id)).toBeNull();
    // Not allowed: an agent that is neither the writer nor the router's, a stranger, and null needs the same access.
    await failsWith(
      setDocumentLabel(db, cipher, {
        documentId: id,
        label: "Working",
        viewer: { kind: "agent", agentId: outsider, runId: outsiderRun },
      }),
      "document_not_found",
    );
    await failsWith(
      setDocumentLabel(db, cipher, { documentId: id, label: "Working", viewer: asStranger }),
      "document_not_found",
    );
    await setDocumentLabel(db, cipher, { documentId: id, label: "Working", viewer: asOwner });
    await failsWith(
      setDocumentLabel(db, cipher, { documentId: id, label: null, viewer: asStranger }),
      "document_not_found",
    );
    expect(await stored(id)).toBe("Working");
    // Finishing closes it: now QA: Fail fits and Working does not.
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter });
    await failsWith(setDocumentLabel(db, cipher, { documentId: id, label: "Working", viewer }), "label_mismatch");
    expect(await setDocumentLabel(db, cipher, { documentId: id, label: "qa: fail", viewer })).toEqual({
      label: "QA: Fail",
    });
  });

  it("label_cleared_on_state_change_when_not_fitting", async () => {
    const id = await doc();
    await setDocumentLabel(db, cipher, { documentId: id, label: "Working", viewer: asOwner });
    await moveTo(id, "draft", "in_review");
    expect(await stored(id)).toBeNull();
    await setDocumentLabel(db, cipher, { documentId: id, label: "Out for review", viewer: asOwner });
    // A finish takes it to Closed: the label no longer fits.
    await db.document.update({ where: { id }, data: { reviewState: "draft" } });
    await finishDocument(db, cipher, { documentId: id, viewer: asWriter });
    expect(await stored(id)).toBeNull();
  });

  it("label_kept_when_still_fitting", async () => {
    const id = await doc();
    await setDocumentLabel(db, cipher, { documentId: id, label: "Working", viewer: asOwner });
    // draft -> changes_requested: both Working.
    await moveTo(id, "draft", "changes_requested");
    expect(await stored(id)).toBe("Working");
  });

  it("label_cleared_when_a_person_publishes_and_the_state_moves", async () => {
    // A person publishing onto a document in review, which moves the state by the direct write (no run).
    const id = await doc();
    const rev = `lb-rev-${s}`;
    await db.principal.create({ data: { id: rev, subject: rev } });
    try {
      await db.document.update({ where: { id }, data: { reviewState: "in_review" } });
      await db.documentReviewer.create({
        data: {
          documentId: id,
          principalId: rev,
          verdict: "changes_requested",
          versionNumber: 2,
          verdictAt: new Date(Date.now() + 60_000),
        },
      });
      await setDocumentLabel(db, cipher, { documentId: id, label: "Out for review", viewer: asOwner });
      expect(await stored(id)).toBe("Out for review");
      // The reviewer's verdict is on the version about to be published: publishing recomputes in_review ->
      // changes_requested, a direct state write (no agent run), which leaves Waiting.
      await publishVersion(db, cipher, { documentId: id, markdown: "# N2", via: "editor", createdById: owner });
      const row = await db.document.findUniqueOrThrow({ where: { id } });
      expect(row.reviewState).toBe("changes_requested");
      expect(row.label).toBeNull();
    } finally {
      await db.documentReviewer.deleteMany({ where: { documentId: id } });
      await db.principal.deleteMany({ where: { id: rev } });
    }
  });

  it("label_set_by_a_router_run_is_redacted_against_the_router_secret_too", async () => {
    const ROUTER_SECRET = "r0uter-s3cret-value";
    await db.agent.update({
      where: { id: router },
      data: { loopLabels: [...labels, { name: `Routed ${ROUTER_SECRET}`, superState: "working" }] },
    });
    await createSecret(`LB_RKEY_${s}`, ROUTER_SECRET, owner, cipher, db);
    await attachSecret(router, `LB_RKEY_${s}`, owner, db);
    try {
      const id = await doc();
      const viewer = await asRouter(id);
      const out = await setDocumentLabel(db, cipher, { documentId: id, label: `routed ${ROUTER_SECRET}`, viewer });
      expect(out.label).not.toContain(ROUTER_SECRET);
      expect(await stored(id)).toBe(out.label);
    } finally {
      await db.agentSecret.deleteMany({ where: { agentId: router } });
      await db.agent.update({ where: { id: router }, data: { loopLabels: labels } });
    }
  });

  it("a_label_the_router_no_longer_declares_is_cleared_at_the_next_state_change", async () => {
    const id = await doc();
    await setDocumentLabel(db, cipher, { documentId: id, label: "Working", viewer: asOwner });
    await db.agent.update({ where: { id: router }, data: { loopLabels: [{ name: "Other", superState: "working" }] } });
    try {
      await moveTo(id, "draft", "changes_requested");
      expect(await stored(id)).toBeNull();
    } finally {
      await db.agent.update({ where: { id: router }, data: { loopLabels: labels } });
    }
  });

  it("the router's task carries a label holding a secret only redacted, and tells a send-back from a draft", async () => {
    const calls: Parameters<StartRouter>[0][] = [];
    const pending: Promise<void>[] = [];
    setReviewActionHook(
      createReviewRouterHook({
        startRouter: async (input) => {
          calls.push(input);
          return { runId: (await db.run.create({ data: { agentId: input.routerAgentId, status: "succeeded" } })).id };
        },
        // No task-level redaction here: the label must already be stored redacted.
        secretValues: async () => [],
        track: (w) => pending.push(w),
      }),
    );
    const leaky = await doc();
    await setDocumentLabel(db, cipher, { documentId: leaky, label: `leaky ${SECRET}`, viewer: asOwner });
    const sentBack = await doc();
    await setDocumentLabel(db, cipher, { documentId: sentBack, label: "Working", viewer: asOwner });
    await moveTo(sentBack, "draft", "changes_requested");
    const draft = await doc();
    await setDocumentLabel(db, cipher, { documentId: draft, label: "Working", viewer: asOwner });
    await Promise.all(pending.splice(0));
    calls.length = 0;
    const finished = await doc();
    await finishDocument(db, cipher, { documentId: finished, viewer: asWriter });
    await Promise.all(pending.splice(0));
    expect(calls).toHaveLength(1);
    const task = calls[0].task;
    expect(task).toContain(leaky);
    expect(task).not.toContain(SECRET);
    expect(task).toMatch(new RegExp(`${sentBack} \\([^)]*working · changes requested — Working`));
    expect(task).toMatch(new RegExp(`${draft} \\([^)]*working — Working`));
  });

  it("label_redacted_and_stored_without_the_secret", async () => {
    const id = await doc();
    const out = await setDocumentLabel(db, cipher, { documentId: id, label: `leaky ${SECRET}`, viewer: asOwner });
    expect(out.label).not.toContain(SECRET);
    expect(await stored(id)).toBe(out.label);
  });
});
