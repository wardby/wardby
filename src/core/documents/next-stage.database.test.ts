/**
 * The stage after a document (#721 R8-1) against real PostgreSQL: read from routing facts (a review job on the document
 * or its set → the router's run → the runs it started → the set they made), never from body links. The reviewed
 * document of that set, never a draft option; the newest live set when several were started; nothing for a viewer who
 * cannot read it. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import { createDocument } from "./service.js";
import { stageAfter, stageAfterUnchecked } from "./next-stage.js";

describe.skipIf(!process.env.DATABASE_URL)("stage after a document (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const writer = `ns-writer-${s}`;
  const router = `ns-router-${s}`;
  const principals: string[] = [];
  let owner: string;
  let stranger: string;
  const as = (principalId: string): Viewer => ({ kind: "principal", principalId });

  beforeAll(async () => {
    owner = (await db.principal.create({ data: { subject: `ns-owner-${s}` } })).id;
    stranger = (await db.principal.create({ data: { subject: `ns-stranger-${s}` } })).id;
    principals.push(owner, stranger);
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner },
    });
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: owner, router: true },
    });
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: { in: principals } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  const doc = async (title: string, opts: { setId?: string; markdown?: string; option?: string } = {}) => {
    const d = (await createDocument(db, cipher, {
      ownerId: owner,
      title,
      markdown: opts.markdown ?? `# ${title}\n`,
      agentId: writer,
      ...(opts.setId ? { setId: opts.setId } : {}),
    })) as { id: string };
    if (opts.option) await db.document.update({ where: { id: d.id }, data: { option: opts.option } });
    return d.id;
  };
  const brief = async (title: string) => {
    const id = await doc(title);
    await db.document.update({ where: { id }, data: { routerAgentId: router, reviewState: "finished" } });
    return id;
  };
  /** The writer run a router run started, for a review job on `job`. */
  const startedFrom = async (job: { setId?: string; documentId: string }) => {
    const routerRun = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
    await db.reviewJob.create({
      data: {
        reviewEventId: `ns-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: routerRun,
        outcome: "started",
        setId: job.setId ?? null,
        documentId: job.documentId,
      },
    });
    return (await db.run.create({ data: { agentId: writer, status: "succeeded", parentRunId: routerRun } })).id;
  };
  const stage = async (name: string, createdByRunId: string, workState: string | null = null) =>
    (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name, routerAgentId: router, createdByRunId, workState },
        select: { id: true },
      })
    ).id;

  it("next_after_brief_is_the_overview_not_a_draft", async () => {
    const b = await brief(`Brief: tips ${s}`);
    const set = await stage(`tips-directions-${s}`, await startedFrom({ documentId: b }));
    await doc("Direction A", { setId: set, option: "A", markdown: `# A\n\n[brief](/d/${b})\n` });
    await doc("Direction B", { setId: set, option: "B", markdown: `# B\n\n[brief](/d/${b})\n` });
    const overview = await doc("Directions overview", { setId: set });
    expect((await stageAfter(db, b, as(owner)))?.documentId).toBe(overview);
    expect((await stageAfterUnchecked(db, b))?.setId).toBe(set);
  });

  it("next_after_critique_is_the_proposal_without_body_links", async () => {
    const b = await brief(`Brief: compare ${s}`);
    const critSet = await stage(`compare-critique-${s}`, await startedFrom({ documentId: b }));
    const critique = await doc("Critique", { setId: critSet });
    const propSet = await stage(`compare-proposal-${s}`, await startedFrom({ setId: critSet, documentId: critique }));
    // The proposer links the brief, not the Critique.
    const proposal = await doc("Proposal", { setId: propSet, markdown: `# Proposal\n\n[brief](/d/${b})\n` });
    const after = await stageAfter(db, critique, as(owner));
    expect(after).toEqual({ setId: propSet, documentId: proposal, title: "Proposal" });
  });

  it("next_after_brief_follows_newest_finish", async () => {
    const b = await brief(`Brief: refinish ${s}`);
    const first = await stage(`refinish-a-${s}`, await startedFrom({ documentId: b }));
    await doc("Overview v1 work", { setId: first });
    const second = await stage(`refinish-b-${s}`, await startedFrom({ documentId: b }));
    const newer = await doc("Overview v2 work", { setId: second });
    expect((await stageAfter(db, b, as(owner)))?.documentId).toBe(newer);
  });

  it("next_after_skips_stopped_set", async () => {
    const b = await brief(`Brief: stopped ${s}`);
    const live = await stage(`stopped-a-${s}`, await startedFrom({ documentId: b }));
    const kept = await doc("Live overview", { setId: live });
    const stopped = await stage(`stopped-b-${s}`, await startedFrom({ documentId: b }), "stopped");
    await doc("Stopped overview", { setId: stopped });
    expect((await stageAfter(db, b, as(owner)))?.documentId).toBe(kept);
  });

  it("next_after_hidden_from_unreadable_viewer", async () => {
    const b = await brief(`Brief: hidden ${s}`);
    const set = await stage(`hidden-${s}`, await startedFrom({ documentId: b }));
    await doc("Hidden overview", { setId: set });
    expect(await stageAfter(db, b, as(stranger))).toBeNull();
    expect(await stageAfter(db, b, { kind: "principal", principalId: owner, shareLinkId: "x" })).toBeNull();
  });

  it("next_after_none_before_any_document", async () => {
    const b = await brief(`Brief: empty ${s}`);
    await stage(`empty-${s}`, await startedFrom({ documentId: b }));
    expect(await stageAfter(db, b, as(owner))).toBeNull();
    const c = await brief(`Brief: nothing ${s}`);
    expect(await stageAfterUnchecked(db, c)).toBeNull();
  });
});
