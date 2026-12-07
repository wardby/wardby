/**
 * The guard for the one state line (#721 proposal 2): for each situation, every surface shows the same label — the
 * review view (the page's pill, banner and review panel), the web payload, MCP get_document/review_document's
 * reviewText, the Work rows (list_work and the Work page) and every list's labels (the set rail, the Inputs rail, the
 * MCP App card, pins). Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import { closeStage } from "../documents/close-stage.js";
import { forceApprove, getReviewView, reviewDocument, submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { listedStateMarks } from "../documents/state-facts.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { documentPayload, reviewJson } from "../../web/api.js";
import type { WebDeps } from "../../web/context.js";
import { loadWork } from "./loader.js";

describe.skipIf(!process.env.DATABASE_URL)("one state line on every surface (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const owner = `sl-owner-${s}`;
  const [sam, lee, priya] = ["sam", "lee", "priya"].map((n) => `sl-${n}-${s}`);
  const router = `sl-router-${s}`;
  const writer = `sl-writer-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };
  let routerRun: string;
  let childRun: string;

  beforeAll(async () => {
    for (const id of [owner, sam, lee, priya]) await db.principal.create({ data: { id, subject: id } });
    const setting = { access: "write", reviewers: [], finalApproverId: null, maxNewPerRun: 20, plans: [] };
    for (const id of [router, writer])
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
          ...(id === router ? { loopStages: ["Directions", "Critique"] } : {}),
        },
      });
    routerRun = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
    childRun = (await db.run.create({ data: { agentId: writer, parentRunId: routerRun, status: "succeeded" } })).id;
  });
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, sam, lee, priya] } } });
    await db.$disconnect();
  });

  let n = 0;
  const set = async (stage: string) =>
    (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `${stage}-${s}-${n++}`,
          createdByRunId: childRun,
          routerAgentId: router,
          stage,
        },
      })
    ).id;
  const doc = async (setId: string, title: string) =>
    (await createDocument(db, cipher, { ownerId: owner, title, markdown: `# ${title}`, agentId: writer, setId })).id;
  const verdict = (id: string, who: string, v: "approve" | "request_changes") =>
    reviewDocument(db, cipher, {
      documentId: id,
      viewer: { kind: "principal", principalId: who },
      verdict: v,
      versionNumber: 1,
    });

  /** The label each surface shows for `id`, by surface. */
  const labels = async (id: string, setId: string) => {
    const view = await getReviewView(db, id, asOwner, cipher);
    const text = reviewPayload(view).reviewText;
    const row = (await loadWork(db, owner)).rows.flatMap((r) => r.row.documents).find((d) => d.id === id);
    // A list holds the set's members (the set rail), each with its own state.
    const members = await db.document.findMany({
      where: { setId },
      select: { id: true, reviewState: true, label: true },
    });
    const listed = await listedStateMarks(
      db,
      members.map((m) => ({ id: m.id, setId, state: m.reviewState, label: m.label })),
    );
    return {
      view: view.stateLine.label,
      web: reviewJson(view).stateLine.label,
      mcp: /State: (.*?)\.(?: |$)/m.exec(text)?.[1] ?? null,
      workRow: row?.stateLabel ?? null,
      list: listed.labels.get(id) ?? null,
    };
  };
  const everywhere = (label: string) => ({ view: label, web: label, mcp: label, workRow: label, list: label });

  it("a routed review, a send-back still owed, all verdicts in, then the stage carried: one label each time", async () => {
    const directions = await set("Directions");
    const critiqueSet = await set("Critique");
    const overview = await doc(directions, "Directions overview");
    const draft = await doc(directions, "Direction A");
    const critique = await doc(critiqueSet, "Critique: gift messages");
    await submitForReview(db, cipher, { documentId: overview, viewer: asOwner, reviewers: [sam, lee, priya] });

    expect(await labels(overview, directions)).toEqual(everywhere("In review · 0 of 3 verdicts in"));
    expect(await labels(draft, directions)).toEqual(everywhere("Part of Directions overview"));

    // Lee asks for changes while Sam and Priya still owe theirs: never "Working" or "changes requested" yet.
    await verdict(overview, lee, "request_changes");
    expect(await labels(overview, directions)).toEqual(everywhere("In review · 1 of 3 verdicts in"));
    const view = await getReviewView(db, overview, asOwner, cipher);
    expect(view.stateLine.sentence).toBe(
      `${"Lee"} asked for changes. Waiting for Sam and Priya. Nothing starts until all three have given a verdict.`
        .replace("Lee", view.reviewers.find((r) => r.ref === lee)!.name)
        .replace("Sam", view.reviewers.find((r) => r.ref === sam)!.name)
        .replace("Priya", view.reviewers.find((r) => r.ref === priya)!.name),
    );

    await verdict(overview, sam, "approve");
    await verdict(overview, priya, "approve");
    // (Without the router hook no routing job records the last verdict, so the "all verdicts in" row is covered by
    // the naming table in state-line.test.ts, not here.)

    // After a request for changes every surface says the same (#721 R8-5): one label, never "all verdicts in".
    const sentBack = await labels(overview, directions);
    expect(sentBack).toEqual(everywhere(sentBack.view));
    expect(sentBack.view).not.toMatch(/all verdicts in|moved on/i);

    // The router cannot carry it on: a request for changes sends it back (#721 R8-5).
    const close = () =>
      closeStage(db, cipher, {
        setId: directions,
        outcome: "replaced",
        byDocumentId: critique,
        viewer: { kind: "agent", agentId: router, runId: routerRun },
      });
    await expect(close()).rejects.toThrow("stage_close_refused");
    expect(await labels(overview, directions)).toEqual(sentBack);

    // Only a person's Force approve overrides it; then the stage carries on, the drafts reading the same everywhere.
    await forceApprove(db, cipher, { documentId: overview, viewer: asOwner, note: "Go on." });
    await close();
    expect(await labels(draft, directions)).toEqual(everywhere("Carried into Critique"));
  });

  it("the Routing log and get_document say what the router decided, from what its run did (#721 change 7 item 6)", async () => {
    const directions = await set("Directions");
    const critiqueSet = await set("Critique");
    const overview = await doc(directions, "Overview to decide");
    await submitForReview(db, cipher, { documentId: overview, viewer: asOwner, reviewers: [sam] });
    await verdict(overview, sam, "approve");
    const event = await db.documentReviewEvent.findFirstOrThrow({
      where: { documentId: overview, kind: "approved" },
      orderBy: { createdAt: "desc" },
    });
    // Mark done is offered only until the router has acted for good (#721 R7-3): then the stage reads Done.
    const canMark = async () =>
      (await loadWork(db, owner)).rows.find((r) => r.row.id === directions)?.row.canComplete ?? null;
    expect(await canMark()).toBe(true);
    const run = (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id;
    await db.reviewJob.create({
      data: {
        reviewEventId: event.id,
        documentId: overview,
        routerAgentId: router,
        routerRunId: run,
        outcome: "started",
      },
    });
    const decision = async () =>
      (await getReviewView(db, overview, asOwner, cipher)).routing?.jobs.find((j) => j.decision)?.decision ?? null;
    // The Work row says the same, from the same function (router-decisions.ts, S-7).
    const rowDecision = async () =>
      (await loadWork(db, owner)).rows.find((r) => r.row.id === directions)?.row.decision ?? null;
    // Nothing started, nobody owed: "started nothing".
    expect(await decision()).toBe(`Nothing started after this (${router} decided).`);
    expect(await rowDecision()).toBe(`Nothing started after this (${router} decided).`);
    expect(await canMark()).toBe(false);
    // While its run is still going: deciding, never "started nothing" (E5).
    await db.run.update({ where: { id: run }, data: { status: "running" } });
    expect(await decision()).toBe(`${router} is deciding what starts next…`);
    expect(await rowDecision()).toBe(`${router} is deciding what starts next…`);
    await db.run.update({ where: { id: run }, data: { status: "succeeded" } });
    // Its child wrote the next stage's document: moved on, named by that stage.
    const child = (await db.run.create({ data: { agentId: writer, parentRunId: run, status: "running" } })).id;
    const next = await doc(critiqueSet, "Critique written by the child");
    await db.documentVersion.updateMany({ where: { documentId: next }, data: { runId: child } });
    expect(await decision()).toBe(`Moved on: ${writer} is writing the Critique (${router} decided).`);
    expect(await rowDecision()).toBe(`Moved on: ${writer} is writing the Critique (${router} decided).`);
    expect(await canMark()).toBe(false);
    // The Critique exists, so no one works on the Directions any more: no working bar on its page (#721 R7-4).
    const web = { db, cipher } as unknown as WebDeps;
    expect((await documentPayload(web, overview, asOwner, false)).working ?? null).toBeNull();
    const view = await getReviewView(db, overview, asOwner, cipher);
    expect(reviewPayload(view).reviewText).toContain(`Routing: Moved on: ${writer} is writing the Critique`);
    // Had it written this document instead: sent back.
    await db.documentVersion.updateMany({ where: { documentId: next }, data: { runId: null } });
    await db.documentVersion.updateMany({ where: { documentId: overview }, data: { runId: child } });
    expect(await decision()).toBe(`Sent back: ${writer} is revising it (${router} decided).`);
    expect(await rowDecision()).toBe(`Sent back: ${writer} is revising it (${router} decided).`);
    // The next stage in the router's declared loop, never a promise.
    expect(view.routing?.usuallyNext).toBe("Critique");
    expect(reviewPayload(view).usuallyNext).toEqual({ stageLabel: "Critique" });
  });
});
