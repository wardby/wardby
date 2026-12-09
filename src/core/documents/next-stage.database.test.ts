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
import { briefLiveProject, stageAfter, stageAfterUnchecked } from "./next-stage.js";
import { documentPayload } from "../../web/api.js";
import type { WebDeps } from "../../web/context.js";
import { writtenFrom } from "./late-notes.js";
import { setInputIds } from "./set-inputs.js";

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
  const startedFrom = async (
    job: { setId?: string; documentId: string },
    writerStatus: "succeeded" | "running" = "succeeded",
  ) => {
    const routerRun = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
    await db.reviewJob.create({
      data: {
        reviewEventId: `ns-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: routerRun,
        outcome: "started",
        // A set's job names the set only (production writes documentId null when setId is set).
        setId: job.setId ?? null,
        documentId: job.setId ? null : job.documentId,
      },
    });
    return (await db.run.create({ data: { agentId: writer, status: writerStatus, parentRunId: routerRun } })).id;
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

  it("next_after_ignores_an_earlier_set_the_router_only_wrote_into", async () => {
    const b = await brief(`Brief: backwards ${s}`);
    const first = await stage(`backwards-a-${s}`, await startedFrom({ documentId: b }));
    const overview = await doc("Overview backwards", { setId: first });
    const critSet = await stage(`backwards-crit-${s}`, await startedFrom({ setId: first, documentId: overview }));
    const critique = await doc("Critique backwards", { setId: critSet });
    // Changes requested on the Critique: its router reruns the explorer, which writes v2 of the Overview.
    const rerun = await startedFrom({ setId: critSet, documentId: critique });
    await db.documentVersion.updateMany({ where: { documentId: overview }, data: { runId: rerun } });
    expect(await stageAfter(db, critique, as(owner))).toBeNull();
  });

  it("next_after_is_the_first_set_one_run_made", async () => {
    const b = await brief(`Brief: one run ${s}`);
    const lead = await startedFrom({ documentId: b });
    const firstSet = await stage(`onerun-a-${s}`, lead);
    const overview = await doc("Overview one run", { setId: firstSet });
    const sub = (await db.run.create({ data: { agentId: writer, status: "succeeded", parentRunId: lead } })).id;
    const later = await stage(`onerun-b-${s}`, sub);
    await doc("Sub-run notes", { setId: later });
    expect((await stageAfter(db, b, as(owner)))?.documentId).toBe(overview);
  });

  it("next_after_skips_rejected_and_prefers_the_document_in_review", async () => {
    const b = await brief(`Brief: pick ${s}`);
    const set = await stage(`pick-${s}`, await startedFrom({ documentId: b }));
    const rejected = await doc("Overview v1 rejected", { setId: set });
    await db.document.update({ where: { id: rejected }, data: { reviewState: "rejected" } });
    await doc("Scratch notes", { setId: set });
    const inReview = await doc("Overview in review", { setId: set });
    await db.document.update({ where: { id: inReview }, data: { reviewState: "in_review" } });
    expect((await stageAfter(db, b, as(owner)))?.documentId).toBe(inReview);
  });

  it("next_after_never_a_status_page (final review I8)", async () => {
    const b = await brief(`Brief: status ${s}`);
    const lead = await startedFrom({ documentId: b });
    // The started agent's own status page, in a set it made first.
    const statusSet = await stage(`status-own-${s}`, lead);
    const own = await doc("Run status", { setId: statusSet });
    await db.document.update({ where: { id: own }, data: { statusPage: true } });
    // The stage's set, with a status page written before the overview.
    const set = await stage(`status-stage-${s}`, lead);
    const inSet = await doc("Stage status", { setId: set });
    await db.document.update({ where: { id: inSet }, data: { statusPage: true } });
    const overview = await doc("Overview status", { setId: set });
    expect(await stageAfter(db, b, as(owner))).toEqual({ setId: set, documentId: overview, title: "Overview status" });
  });

  it("a stage's inputs include what its router was started for, with no link (critic check G2)", async () => {
    const b = await brief(`Brief: no links ${s}`);
    const dirs = await stage(`nolink-dirs-${s}`, await startedFrom({ documentId: b }));
    const overview = await doc("Overview no links", { setId: dirs });
    expect(await setInputIds(db, [overview])).toEqual([b]);
    // A stage started from a set's job: that set's reviewed document is the input.
    await db.document.update({ where: { id: overview }, data: { reviewState: "in_review" } });
    const crit = await stage(`nolink-crit-${s}`, await startedFrom({ setId: dirs, documentId: overview }));
    const critique = await doc("Critique no links", { setId: crit });
    expect(await setInputIds(db, [critique])).toEqual([overview]);
    // A link to the same document is not listed twice; other links follow.
    const other = await doc("Other input");
    const both = await doc("Critique with links", {
      setId: crit,
      markdown: `# C\n\n[o](/d/${overview}) [x](/d/${other})\n`,
    });
    expect(await setInputIds(db, [critique, both])).toEqual([overview, other]);
  });

  it("next_after_none_before_any_document", async () => {
    const b = await brief(`Brief: empty ${s}`);
    await stage(`empty-${s}`, await startedFrom({ documentId: b }));
    expect(await stageAfter(db, b, as(owner))).toBeNull();
    const c = await brief(`Brief: nothing ${s}`);
    expect(await stageAfterUnchecked(db, c)).toBeNull();
  });
  it("document page Next on a Critique names the Proposal when the Proposal links only the brief", async () => {
    const web = { db, cipher } as unknown as WebDeps;
    const b = await brief(`Brief: page ${s}`);
    const critSet = await stage(`page-critique-${s}`, await startedFrom({ documentId: b }));
    const critique = await doc("Critique page", { setId: critSet });
    const propSet = await stage(`page-proposal-${s}`, await startedFrom({ setId: critSet, documentId: critique }));
    const proposal = await doc("Proposal page", { setId: propSet, markdown: `# P\n\n[brief](/d/${b})\n` });
    expect((await documentPayload(web, critique, as(owner), false)).nextStage).toEqual({
      id: proposal,
      title: "Proposal page",
    });
  });

  it("brief page Next names the overview, never a draft", async () => {
    const web = { db, cipher } as unknown as WebDeps;
    const b = await brief(`Brief: page drafts ${s}`);
    const set = await stage(`page-dirs-${s}`, await startedFrom({ documentId: b }));
    await doc("Direction A page", { setId: set, option: "A", markdown: `# A\n\n[brief](/d/${b})\n` });
    expect((await documentPayload(web, b, as(owner), false)).nextStage).toBeUndefined();
    const overview = await doc("Directions overview page", { setId: set });
    expect((await documentPayload(web, b, as(owner), false)).nextStage?.id).toBe(overview);
  });

  // The stage its router started from this document counts it as an input (started-from.ts), links or not, so the hold
  // the too-late line promises really happens (final review I7, critic check G2).
  it("a routed next stage counts the document it was started from, with or without a link", async () => {
    const b = await brief(`Brief: unlinked ${s}`);
    const critSet = await stage(`unl-critique-${s}`, await startedFrom({ documentId: b }));
    const critique = await doc("Critique unlinked", { setId: critSet });
    const propSet = await stage(`unl-proposal-${s}`, await startedFrom({ setId: critSet, documentId: critique }));
    await doc("Proposal unlinked", { setId: propSet, markdown: `# P\n\n[brief](/d/${b})\n` });
    expect((await writtenFrom(db, critique, as(owner)))?.notFromThis).toBeUndefined();
    const linked = await stage(`lnk-proposal-${s}`, await startedFrom({ setId: critSet, documentId: critique }));
    await doc("Proposal linked", { setId: linked, markdown: `# P\n\n[critique](/d/${critique})\n` });
    expect((await writtenFrom(db, critique, as(owner)))?.notFromThis).toBeUndefined();
  });

  it("the too-late line names the stage the router started, not a document that only links the input", async () => {
    const b = await brief(`Brief: late ${s}`);
    const set = await stage(`late-dirs-${s}`, await startedFrom({ documentId: b }));
    const overview = await doc("Overview late", { setId: set, markdown: `# O\n\n[brief](/d/${b})\n` });
    // A draft written later links the brief too: the newest linking document, but not the stage.
    await doc("Direction A late", { setId: set, option: "A", markdown: `# A\n\n[brief](/d/${b})\n` });
    expect((await writtenFrom(db, b, as(owner)))?.id).toBe(overview);
  });
  it("brief page Next waits while the stage's agent is still writing its drafts (critic round 10)", async () => {
    const web = { db, cipher } as unknown as WebDeps;
    const b = await brief(`Brief: writing ${s}`);
    const run = await startedFrom({ documentId: b }, "running");
    const set = await stage(`writing-dirs-${s}`, run);
    // Its agent wrote a first draft, not yet an option and not in review: not the stage's document.
    await doc("Direction A writing", { setId: set });
    expect((await documentPayload(web, b, as(owner), false)).nextStage).toBeUndefined();
    const overview = await doc("Directions overview writing", { setId: set });
    await db.document.update({ where: { id: overview }, data: { reviewState: "in_review" } });
    expect((await documentPayload(web, b, as(owner), false)).nextStage?.id).toBe(overview);
  });

  it("brief page Next follows the project to its current stage, and the running label names it (critic round 10)", async () => {
    const web = { db, cipher } as unknown as WebDeps;
    const b = await brief(`Brief: current ${s}`);
    const dirs = await stage(`current-dirs-${s}`, await startedFrom({ documentId: b }));
    await db.documentSet.update({ where: { id: dirs }, data: { stage: "Directions" } });
    const overview = await doc("Overview current", { setId: dirs });
    await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
    expect((await briefLiveProject(db, b))?.label).toBe("Directions");
    const crit = await stage(`current-crit-${s}`, await startedFrom({ setId: dirs, documentId: overview }));
    await db.documentSet.update({ where: { id: crit }, data: { stage: "Critique" } });
    const critique = await doc("Critique current", { setId: crit });
    await db.document.update({ where: { id: critique }, data: { reviewState: "in_review" } });
    expect((await documentPayload(web, b, as(owner), false)).nextStage).toEqual({
      id: critique,
      title: "Critique current",
    });
    expect((await briefLiveProject(db, b))?.label).toBe("Critique");
    // The overview's own Next is still the stage after it.
    expect((await documentPayload(web, overview, as(owner), false)).nextStage?.id).toBe(critique);
  });
  it("brief page Next never names the last or a stopped stage once the project ended (#721 R15 1.9)", async () => {
    const web = { db, cipher } as unknown as WebDeps;
    const chain = async (tag: string) => {
      const b = await brief(`Brief: ended ${tag} ${s}`);
      const dirs = await stage(`ended-dirs-${tag}-${s}`, await startedFrom({ documentId: b }));
      const overview = await doc(`Overview ended ${tag}`, { setId: dirs });
      await db.document.update({ where: { id: overview }, data: { reviewState: "approved" } });
      const crit = await stage(`ended-crit-${tag}-${s}`, await startedFrom({ setId: dirs, documentId: overview }));
      const critique = await doc(`Critique ended ${tag}`, { setId: crit });
      return { b, overview, crit, critique };
    };
    // Stopped on its last open stage: the brief names no Next, and the overview's Next is not the stopped stage.
    const stopped = await chain("stop");
    await db.document.update({ where: { id: stopped.critique }, data: { reviewState: "in_review" } });
    expect((await documentPayload(web, stopped.b, as(owner), false)).nextStage?.id).toBe(stopped.critique);
    await db.documentSet.update({ where: { id: stopped.crit }, data: { workState: "stopped" } });
    expect((await documentPayload(web, stopped.b, as(owner), false)).nextStage).toBeUndefined();
    expect((await documentPayload(web, stopped.overview, as(owner), false)).nextStage).toBeUndefined();
    // Done: every stage accepted, the brief names no Next either (its state line says the end).
    const done = await chain("done");
    await db.document.update({ where: { id: done.critique }, data: { reviewState: "approved" } });
    expect((await documentPayload(web, done.b, as(owner), false)).nextStage).toBeUndefined();
    // The overview still links the stage after it: that stage is done, not stopped.
    expect((await documentPayload(web, done.overview, as(owner), false)).nextStage?.id).toBe(done.critique);
  });
});
