/**
 * The Input changed and Run failed flags on the work index rows (#721): batched into the rows and their documents,
 * Resume stage offered only to a person who may execute the failed run's agent, and nothing of a run's error text in
 * the rows MCP presents. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { liftText } from "../../mcp/tools/work.js";
import { listWork } from "./rows.js";
import { setWorkState } from "./work-state.js";
import { REDO_REASON } from "../documents/brief-addition-words.js";
import { getReviewView } from "../documents/review.js";
import { rebuiltStoppedText } from "./state.js";

describe.skipIf(!process.env.DATABASE_URL)("work row flags (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const ERROR_TEXT = `boom-sk-fake-run-error-${s}`;
  let owner: Principal;
  let writer: string;
  let router: string;

  const rowOf = async (setId: string) => {
    const result = await listWork(db, owner.id, { tab: "active" });
    if (!("rows" in result)) throw new Error("expected rows");
    return result.rows.find((r) => r.id === setId)!;
  };

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `fl-owner-${s}` } });
    writer = `fl-writer-${s}`;
    router = `fl-router-${s}`;
    for (const id of [writer, router]) {
      await db.agent.create({
        data: { id, name: id, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner.id, router: id === router },
      });
    }
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.principal.deleteMany({ where: { id: owner.id } });
    await db.$disconnect();
  });

  it("a stage a redo stopped shows no Input changed: its new copy is the one to work on (critic round 14)", async () => {
    const set = await db.documentSet.create({
      data: { agentId: writer, ownerId: owner.id, routerAgentId: router, name: `fl-redo-${s}`, stage: "Critique" },
    });
    const input = (await createDocument(db, cipher, { ownerId: owner.id, title: "Brief", markdown: "# B\n" })).id;
    const dependent = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Critique",
        markdown: `[brief](/d/${input})\n`,
        agentId: writer,
        setId: set.id,
      })
    ).id;
    await publishVersion(db, cipher, {
      documentId: input,
      markdown: "# B\nv2\n",
      via: "editor",
      createdById: owner.id,
    });
    expect((await rowOf(set.id)).inputChanged).toBe(true);
    await db.documentSet.update({
      where: { id: set.id },
      data: { workState: "stopped", workStateReason: REDO_REASON },
    });
    const result = await listWork(db, owner.id, { tab: "approved" });
    if (!("rows" in result)) throw new Error("expected rows");
    const row = result.rows.find((r) => r.id === set.id)!;
    expect(row.inputChanged).toBe(false);
    expect(row.inputChangeCount).toBe(0);
    expect(row.documents.find((d) => d.id === dependent)?.inputChanged).toBe(false);
    // The document page agrees, and its state line points at the new copy, never at a Reopen it refuses.
    const view = await getReviewView(db, dependent, { kind: "principal", principalId: owner.id }, cipher);
    expect(view.flags.inputChanged).toEqual([]);
    expect(view.stateLine?.sentence).toContain(rebuiltStoppedText("Critique"));
  });

  it("rows_carry_both_flags_and_no_error_text", async () => {
    const failed = await db.run.create({ data: { agentId: writer, status: "failed", error: ERROR_TEXT } });
    const set = await db.documentSet.create({
      data: { agentId: writer, ownerId: owner.id, routerAgentId: router, name: `fl-${s}`, createdByRunId: failed.id },
    });
    const input = (await createDocument(db, cipher, { ownerId: owner.id, title: "In", markdown: "# In\n" })).id;
    const dependent = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Dep",
        markdown: `[in](/d/${input})\n`,
        agentId: writer,
        setId: set.id,
      })
    ).id;
    let row = await rowOf(set.id);
    expect(row).toMatchObject({
      inputChanged: false,
      inputChangeCount: 0,
      runFailed: { runId: failed.id, agentId: writer, status: "failed" },
      canResume: true,
    });
    await publishVersion(db, cipher, {
      documentId: input,
      markdown: "# In\nedited\n",
      via: "editor",
      createdById: owner.id,
    });
    row = await rowOf(set.id);
    expect(row.inputChanged).toBe(true);
    expect(row.documents.find((d) => d.id === dependent)?.inputChanged).toBe(true);
    // The count the chip shows: one changed input, on the document and summed on the row.
    expect(row.documents.find((d) => d.id === dependent)?.inputChangeCount).toBe(1);
    expect(row.inputChangeCount).toBe(1);
    // MCP presents the ids and the status, never a run's error text.
    const lines = new Map<string, string>();
    const structured = JSON.stringify(liftText(JSON.parse(JSON.stringify(row)), lines));
    expect(structured).toContain(failed.id);
    expect(structured).not.toContain(ERROR_TEXT);
    expect([...lines.values()].join("\n")).not.toContain(ERROR_TEXT);
    // Parked work cannot be resumed.
    await setWorkState(db, cipher, {
      target: { setId: set.id },
      state: "parked",
      reason: "hold",
      viewer: { kind: "principal", principalId: owner.id },
    });
    expect((await rowOf(set.id)).canResume).toBe(false);
  });
});
