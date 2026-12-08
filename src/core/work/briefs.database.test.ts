/**
 * The brief as the first stage (#721 proposal 1): Waiting for me's own-brief row, the hand-off line from the one state
 * function, "Hand to <router> again", the feature named after the brief with the brief first on its strip, and the
 * secrets rule (run and task text never reach a row; the router's declared next stage is redacted against its secret
 * values). Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "../documents/access.js";
import { finishDocument, handToRouterAgain, stopHandoff, takeBackFinish } from "../documents/finish.js";
import { getReviewView } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { listedStateMarks } from "../documents/state-facts.js";
import { attachSecret, createSecret } from "../secrets.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { reviewJson } from "../../web/api.js";
import { crumbsFor } from "./crumbs.js";
import { briefFeatureNames, briefOfSet } from "./feature-names.js";
import { handleDocumentTool } from "../document-tools.js";
import { agentGranteeKey } from "../grants.js";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import type { McpProviders } from "../../mcp/context.js";
import { buildMcpServer } from "../../mcp/server.js";
import { registerDocumentTools } from "../../mcp/tools/documents.js";
import { basedOnText, briefFeatureName } from "./state.js";
import { documentPayload } from "../../web/api.js";
import type { WebDeps } from "../../web/context.js";
import { getProject } from "./projects.js";
import { setWorkState } from "./work-state.js";
import { listWork, type WorkList } from "./rows.js";
import { waitingCount, waitingSummaryText } from "./waiting-summary-text.js";
import { tooLateRouterStartedText, tooLateToTakeBackText } from "./state.js";
import { nothingStartedText } from "./started-nothing-words.js";

describe.skipIf(!process.env.DATABASE_URL)("the brief as the first stage (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const owner = `br-owner-${s}`;
  const other = `br-other-${s}`;
  const router = `br-router-${s}`;
  const writer = `br-writer-${s}`;
  const othersWriter = `br-others-writer-${s}`;
  const SECRET = `sk-fake-brief-${s}`;
  const TASK_SECRET = `sk-fake-task-${s}`;
  const secretName = `BR_KEY_${s.toUpperCase().replace(/-/g, "_")}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };

  beforeAll(async () => {
    for (const id of [owner, other]) await db.principal.create({ data: { id, subject: id } });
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
          ...(id === router ? { loopStages: ["Brief", `Directions ${SECRET}`, "Critique"] } : {}),
        },
      });
    // An agent the owner may not stop runs of (someone else's, triggered by them).
    await db.agent.create({
      data: { id: othersWriter, name: othersWriter, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: other },
    });
    await createSecret(secretName, SECRET, owner, cipher, db);
    await attachSecret(router, secretName, owner, db);
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.document.deleteMany({ where: { ownerId: { in: [owner, other] } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router, othersWriter] } } });
    await db.agentSecret.deleteMany({ where: { agentId: router } }).catch(() => undefined);
    await db.secret.deleteMany({ where: { name: secretName } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, othersWriter] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, other] } } });
    await db.$disconnect();
  });

  const brief = async (who: string, title: string) => {
    const id = (await createDocument(db, cipher, { ownerId: who, title, markdown: `# ${title}` })).id;
    await db.document.update({ where: { id }, data: { routerAgentId: router } });
    return id;
  };
  const waiting = async (who = owner) => (await listWork(db, who, { tab: "waiting", cipher })) as WorkList;

  it("an unfinished brief of your own asks you to finish it; nobody else's does", async () => {
    const mine = await brief(owner, `Brief: gift messages ${s}`);
    await brief(other, `Brief: not yours ${s}`);
    const list = await waiting();
    const row = list.summary!.briefs.find((b) => b.documentId === mine)!;
    expect(row).toMatchObject({ name: `gift messages ${s}`, briefAsk: "finish", router });
    // The router's declared stage after Brief, redacted against the router's secret values.
    expect(row.nextStageLabel).toMatch(/^Directions /);
    expect(row.nextStageLabel).not.toContain(SECRET);
    expect(list.summary!.briefs.every((b) => !b.name.includes("not yours"))).toBe(true);
    // One count (#721 E1): the badge (counts.waiting, on every tab) is the items listed and the top line's number.
    const needYou = waitingCount(list.summary!);
    expect(list.counts.waiting).toBe(needYou);
    expect(list.counts.waiting).toBeGreaterThan(list.rows.length);
    expect(((await listWork(db, owner, { tab: "active" })) as WorkList).counts.waiting).toBe(needYou);
    expect(waitingSummaryText(list.summary!, new Date())).toMatch(new RegExp(`^${needYou} things? needs? you`));
    // Counted in the top line.
    expect(waitingSummaryText({ ...list.summary!, newest: null, needs: 0 }, new Date())).toMatch(
      /^1 thing needs you: your brief to finish\./,
    );
    // No cipher: no next stage (fail closed).
    const bare = (await listWork(db, owner, { tab: "waiting" })) as WorkList;
    expect(bare.summary!.briefs.find((b) => b.documentId === mine)!.nextStageLabel).toBeNull();
    await db.document.update({ where: { id: mine }, data: { reviewState: "archived" } });
  });

  it("finished: handed to its router, then Nothing started with Hand again, then the first stage", async () => {
    const id = await brief(owner, `Brief: loyalty ${s}`);
    // No router hook in tests: the finish writes no job, and a fresh finish reads as handed to its router.
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    let view = await getReviewView(db, id, asOwner, cipher);
    expect(view.stateLine).toMatchObject({
      label: `Handed to ${router}`,
      sentence: "Choosing what starts next…",
    });
    let list = await waiting();
    const feature = list.summary!.moving.find((m) => m.id === id)!;
    expect(feature).toMatchObject({ name: `loyalty ${s}`, waitingOn: "Choosing what starts next…" });
    expect(feature.stages.map((st) => st.label)).toEqual(["Brief"]);
    expect(list.summary!.briefs.some((b) => b.documentId === id)).toBe(false);
    // K1 (#721): while its router decides, the brief's work is in progress: on Active, never on Done.
    expect(((await listWork(db, owner, { tab: "active" })) as WorkList).rows.some((r) => r.id === id)).toBe(true);
    expect(((await listWork(db, owner, { tab: "approved" })) as WorkList).rows.some((r) => r.id === id)).toBe(false);

    // The router's run took the finish and ended having started nothing: it asks the owner.
    const finish = await db.documentReviewEvent.findFirstOrThrow({
      where: { documentId: id, kind: "finished" },
      orderBy: { createdAt: "desc" },
    });
    const run = await db.run.create({
      data: { agentId: router, status: "succeeded", taskOverride: `route it ${TASK_SECRET}` },
    });
    await db.reviewJob.create({
      data: {
        reviewEventId: finish.id,
        documentId: id,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "started",
      },
    });
    view = await getReviewView(db, id, asOwner, cipher);
    // #721 R16 4.1: amber Nothing started, with a reason and the way forward in one sentence (no agent name).
    const chose = nothingStartedText({ kind: "chose_nothing" });
    expect(view.stateLine).toMatchObject({ label: "Nothing started", sentence: chose, tone: "attention" });
    expect(view.can.handAgain).toBe(true);
    // #721 R16 I3: no guessed reason. Another brief of the owner's with the same name and started work is never
    // read as a clash (nothing refuses on a name), and no reader is told such a brief exists.
    const title = (await db.document.findUniqueOrThrow({ where: { id }, select: { title: true } })).title;
    const twin = (await createDocument(db, cipher, { ownerId: owner, title, markdown: "# twin" })).id;
    await db.document.update({ where: { id: twin }, data: { routerAgentId: router } });
    const twinFinish = await db.documentReviewEvent.create({
      data: { documentId: twin, kind: "finished", fromState: "draft", toState: "finished", versionNumber: 1 },
    });
    const twinRun = await db.run.create({ data: { agentId: router, status: "succeeded" } });
    await db.reviewJob.create({
      data: {
        reviewEventId: twinFinish.id,
        documentId: twin,
        routerAgentId: router,
        routerRunId: twinRun.id,
        outcome: "started",
      },
    });
    const twinChild = await db.run.create({ data: { agentId: router, status: "running", parentRunId: twinRun.id } });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.stateLine.sentence).toBe(chose);
    expect(view.stateLine.sentence).not.toContain("already exists");
    await db.run.delete({ where: { id: twinChild.id } });
    await db.reviewJob.deleteMany({ where: { documentId: twin } });
    await db.run.delete({ where: { id: twinRun.id } });
    await db.document.delete({ where: { id: twin } });
    // One sentence on the page and over MCP; no second paragraph beside it.
    expect("startedNothingNext" in reviewJson(view)).toBe(false);
    expect(reviewPayload(view).reviewText).toContain(`State: Nothing started. ${chose}`);
    // Its reason, read from facts only: a refused start of another agent (a run step's tool and status, never its
    // text), then the run's own status.
    const step = await db.runStep.create({
      data: {
        runId: run.id,
        seq: 1,
        kind: "tool",
        tool: "delegate_to_writer",
        summary: `start it ${TASK_SECRET}`,
        status: "error",
        detail: `{"error":"x"} ${TASK_SECRET}`,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.stateLine.sentence).toBe(nothingStartedText({ kind: "start_refused" }));
    expect(JSON.stringify(reviewJson(view))).not.toContain(TASK_SECRET);
    await db.runStep.delete({ where: { id: step.id } });
    await db.run.update({ where: { id: run.id }, data: { status: "budget_exhausted" } });
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.stateLine.sentence).toBe(nothingStartedText({ kind: "budget" }));
    await db.run.update({ where: { id: run.id }, data: { status: "succeeded" } });
    view = await getReviewView(db, id, asOwner, cipher);
    const payload = reviewPayload(view);
    expect(payload).toMatchObject({ handoff: { routerRunId: run.id, nothing: true, canHandAgain: true } });
    expect(reviewJson(view).routing?.handoff).toMatchObject({ nothing: true, router });
    list = await waiting();
    expect(list.summary!.briefs.find((b) => b.documentId === id)).toMatchObject({
      briefAsk: "nothing",
      routerRunId: run.id,
    });
    expect(list.summary!.moving.some((m) => m.id === id)).toBe(false);
    // Run and task text never reach any of it.
    for (const out of [JSON.stringify(list), JSON.stringify(payload), JSON.stringify(reviewJson(view))])
      expect(out).not.toContain(TASK_SECRET);

    // Hand again: a new finish, with its router again.
    view = await handToRouterAgain(db, cipher, { documentId: id, viewer: asOwner });
    expect(view.stateLine.label).toBe(`Handed to ${router}`);
    expect(view.stateLine.sentence).toBe("Choosing what starts next…");
    expect(await db.documentReviewEvent.count({ where: { documentId: id, kind: "finished" } })).toBe(2);
    // Not again while it is with the router.
    await expect(handToRouterAgain(db, cipher, { documentId: id, viewer: asOwner })).rejects.toMatchObject({
      message: "document_finish_refused",
      cause: "not_needed",
    });

    // The router's run started the writer, which wrote the Directions stage: "Handed off · Directions started", and the feature
    // is the project, named after the brief, with the brief first on its strip.
    const finish2 = await db.documentReviewEvent.findFirstOrThrow({
      where: { documentId: id, kind: "finished" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const run2 = await db.run.create({ data: { agentId: router, status: "succeeded" } });
    await db.reviewJob.create({
      data: {
        reviewEventId: finish2.id,
        documentId: id,
        routerAgentId: router,
        routerRunId: run2.id,
        outcome: "started",
      },
    });
    const child = await db.run.create({ data: { agentId: writer, parentRunId: run2.id, status: "running" } });
    const setId = (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `loyalty-directions-${s}`,
          createdByRunId: child.id,
          routerAgentId: router,
          stage: "Directions",
        },
      })
    ).id;
    const overview = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Directions overview",
        markdown: "# o",
        agentId: writer,
        setId,
        runId: child.id,
      })
    ).id;
    view = await getReviewView(db, id, asOwner, cipher);
    expect(view.stateLine.label).toBe("Handed off · Directions started");
    const marks = await listedStateMarks(db, [{ id, setId: null, state: "finished" }]);
    expect(marks.labels.get(id)).toBe("Handed off · Directions started");

    const project = await getProject(db, owner, { work: setId }, cipher);
    expect(project?.name).toBe(`loyalty ${s}`);
    expect(project?.strip.stages[0]).toMatchObject({
      label: "Brief",
      mark: "done",
      setId: null,
      sub: "",
    });
    expect(project?.strip.stages.some((st) => st.setId === setId)).toBe(true);
    // The brief's stage links to it like every other stage (#721 R16 P4), for its owner and for a reviewer who reads it.
    expect(project?.strip.stages[0].href).toBe(`/d/${id}`);
    const grantRead = (documentId: string) =>
      db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: documentId,
          granteeKind: "principal",
          granteePrincipalId: other,
          granteeKey: `principal:${other}`,
          level: "comment",
        },
      });
    await grantRead(overview);
    const unread = await getProject(db, other, { work: setId }, cipher);
    // Someone who cannot read the brief: its place and mark, never its link.
    expect(unread?.strip.stages[0]).toMatchObject({ label: "Brief", href: null });
    await grantRead(id);
    const read = await getProject(db, other, { work: setId }, cipher);
    expect(read?.strip.stages[0]).toMatchObject({ label: "Brief", href: `/d/${id}` });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: other } });
    list = await waiting();
    const moving = list.summary!.moving.find((m) => m.id === setId);
    expect(moving?.name).toBe(`loyalty ${s}`);
    expect(moving?.stages[0].label).toBe("Brief");
    expect(moving?.open?.pagePath).toContain(overview);
    // Named after the brief everywhere, never the set's slug (S-4): the row, its link text, the breadcrumb.
    const active = (await listWork(db, owner, { tab: "active", cipher })) as WorkList;
    const setRow = active.rows.find((r) => r.id === setId);
    expect(setRow?.feature).toBe(`loyalty ${s}`);
    const crumbs = await crumbsFor(db, overview, asOwner, null);
    expect(crumbs.map((c) => c.label)).toEqual(["Work", `loyalty ${s}`, "Directions", "Directions overview v1"]);
    expect(JSON.stringify(crumbs)).not.toContain(`loyalty-directions-${s}`);
    // Someone who cannot read the brief keeps the set's own name.
    expect((await crumbsFor(db, overview, { kind: "principal", principalId: other }, null)).length).toBeLessThanOrEqual(
      1,
    );
    expect(JSON.stringify(list)).not.toContain(TASK_SECRET);
    expect(JSON.stringify(project)).not.toContain(TASK_SECRET);
  });
  // As an executor does: the stop makes the run's terminal write itself.
  const stopped: string[] = [];
  const executor = {
    stop: async (runId: string, reason?: string) => {
      stopped.push(runId);
      await db.run.updateMany({
        where: { id: runId, status: { in: ["pending", "running"] } },
        data: { status: "cancelled", error: reason ?? null, finishedAt: new Date() },
      });
    },
  };
  const newestFinish = (id: string) =>
    db.documentReviewEvent.findFirstOrThrow({
      where: { documentId: id, kind: "finished" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });

  it("Take it back (#721 recovery 3): before any job, a pending job, a running router run; refused once an agent works", async () => {
    // 1. No job yet: back to a draft, with a taken_back event, and a job written taken back so the hook starts nothing.
    const a = await brief(owner, `Brief: take back a ${s}`);
    await finishDocument(db, cipher, { documentId: a, viewer: asOwner });
    let view = await getReviewView(db, a, asOwner, cipher);
    expect(view.can.takeBack).toBe(true);
    expect((await waiting()).summary!.moving.find((m) => m.id === a)?.canTakeBack).toBe(true);
    // Not someone else's to take back.
    await expect(
      takeBackFinish(db, cipher, { documentId: a, viewer: { kind: "principal", principalId: other } }),
    ).rejects.toThrow();
    view = await takeBackFinish(db, cipher, { documentId: a, viewer: asOwner });
    expect(view.state).toBe("draft");
    expect(view.events[0]).toMatchObject({ kind: "taken_back", fromState: "finished", toState: "draft" });
    const finishA = await newestFinish(a);
    expect(await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: finishA.id } })).toMatchObject({
      outcome: "taken_back",
    });
    // A draft again: Finish is the ask once more; taking back twice is refused (state).
    expect((await waiting()).summary!.briefs.some((b) => b.documentId === a && b.briefAsk === "finish")).toBe(true);
    await expect(takeBackFinish(db, cipher, { documentId: a, viewer: asOwner })).rejects.toMatchObject({
      cause: "state",
    });

    // 2. A queued job: cancelled.
    const b = await brief(owner, `Brief: take back b ${s}`);
    await finishDocument(db, cipher, { documentId: b, viewer: asOwner });
    const jobB = await db.reviewJob.create({
      data: { reviewEventId: (await newestFinish(b)).id, documentId: b, routerAgentId: router, outcome: "queued" },
    });
    await takeBackFinish(db, cipher, { documentId: b, viewer: asOwner });
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: jobB.id } })).outcome).toBe("taken_back");

    // 3. A job being started right now: too late.
    const c = await brief(owner, `Brief: take back c ${s}`);
    await finishDocument(db, cipher, { documentId: c, viewer: asOwner });
    await db.reviewJob.create({
      data: { reviewEventId: (await newestFinish(c)).id, documentId: c, routerAgentId: router, outcome: "starting" },
    });
    await expect(takeBackFinish(db, cipher, { documentId: c, viewer: asOwner })).rejects.toMatchObject({
      message: "document_finish_refused",
      cause: "too_late",
    });
    expect((await getReviewView(db, c, asOwner, cipher)).state).toBe("finished");

    // 4. The router's run is going and has started nothing: stopped (the owner owns the router), then a draft.
    const d = await brief(owner, `Brief: take back d ${s}`);
    await finishDocument(db, cipher, { documentId: d, viewer: asOwner });
    const runD = await db.run.create({ data: { agentId: router, status: "running", triggeredById: owner } });
    await db.reviewJob.create({
      data: {
        reviewEventId: (await newestFinish(d)).id,
        documentId: d,
        routerAgentId: router,
        routerRunId: runD.id,
        outcome: "started",
      },
    });
    // Without a way to stop runs it is too late.
    await expect(takeBackFinish(db, cipher, { documentId: d, viewer: asOwner })).rejects.toMatchObject({
      cause: "too_late",
    });
    view = await takeBackFinish(db, cipher, { documentId: d, viewer: asOwner, executor });
    expect(view.state).toBe("draft");
    expect(stopped).toContain(runD.id);
    expect((await db.run.findUniqueOrThrow({ where: { id: runD.id } })).status).toBe("cancelled");

    // 5. An agent was started: too late; the line names it, and Stop the work… stops the runs (the brief stays finished).
    const e = await brief(owner, `Brief: take back e ${s}`);
    await finishDocument(db, cipher, { documentId: e, viewer: asOwner });
    const runE = await db.run.create({ data: { agentId: router, status: "running", triggeredById: owner } });
    await db.reviewJob.create({
      data: {
        reviewEventId: (await newestFinish(e)).id,
        documentId: e,
        routerAgentId: router,
        routerRunId: runE.id,
        outcome: "started",
      },
    });
    const childE = await db.run.create({
      data: { agentId: writer, parentRunId: runE.id, status: "running", triggeredById: owner },
    });
    view = await getReviewView(db, e, asOwner, cipher);
    expect(view.can.takeBack).toBe(false);
    expect(view.can.stopHandoff).toBe(true);
    expect((await waiting()).summary!.moving.find((m) => m.id === e)?.canTakeBack).toBeUndefined();
    await expect(takeBackFinish(db, cipher, { documentId: e, viewer: asOwner, executor })).rejects.toMatchObject({
      cause: "too_late",
    });
    const payload = reviewPayload(view);
    expect(payload.handoff).toMatchObject({ canTakeBack: false, canStopWork: true });
    expect(payload.reviewText).toContain(tooLateToTakeBackText(writer));
    expect(reviewJson(view).routing?.handoff).toMatchObject({ agent: { name: writer } });
    const r = await stopHandoff(db, cipher, { documentId: e, viewer: asOwner, executor });
    expect(r.view.state).toBe("finished");
    // The writer's run first, then the router's: two runs, each counted once.
    expect(r.runsStopped).toBe(2);
    expect(r.runsNotStopped).toBe(0);
    for (const id of [runE.id, childE.id])
      expect((await db.run.findUniqueOrThrow({ where: { id } })).status).toBe("cancelled");
    // Not someone else's to stop.
    await expect(
      stopHandoff(db, cipher, { documentId: e, viewer: { kind: "principal", principalId: other }, executor }),
    ).rejects.toThrow();
  });
  it("a take-back racing the router's start is refused when the job became started meanwhile (C-1)", async () => {
    const f = await brief(owner, `Brief: take back race ${s}`);
    await finishDocument(db, cipher, { documentId: f, viewer: asOwner });
    // Read before the take-back's transaction: the job is still being started, with no run yet.
    const job = await db.reviewJob.create({
      data: { reviewEventId: (await newestFinish(f)).id, documentId: f, routerAgentId: router, outcome: "queued" },
    });
    // Between that read and the transaction, the router's run starts (the job moves to started, its run going).
    let flipped = false;
    const racing = new Proxy(db, {
      get(target, key) {
        if (key === "$transaction")
          return async (...args: unknown[]) => {
            if (!flipped) {
              flipped = true;
              const run = await target.run.create({
                data: { agentId: router, status: "running", triggeredById: other },
              });
              await target.reviewJob.update({
                where: { id: job.id },
                data: { outcome: "started", routerRunId: run.id },
              });
            }
            return (target.$transaction as (...a: unknown[]) => unknown)(...args);
          };
        const v = Reflect.get(target, key) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    await expect(takeBackFinish(racing, cipher, { documentId: f, viewer: asOwner, executor })).rejects.toMatchObject({
      message: "document_finish_refused",
      cause: "too_late",
    });
    expect(flipped).toBe(true);
    expect((await getReviewView(db, f, asOwner, cipher)).state).toBe("finished");
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).outcome).toBe("started");
  });

  it("take_back_gone_says_why (X3): once the first stage is written, the owner reads who started what, never a silent gap", async () => {
    const x = await brief(owner, `Brief: take back gone ${s}`);
    await finishDocument(db, cipher, { documentId: x, viewer: asOwner });
    // While nothing has started: the button, and no too-late line.
    let view = await getReviewView(db, x, asOwner, cipher);
    expect(view.can.takeBack).toBe(true);
    expect(view.takeBackTooLate ?? null).toBeNull();
    const runX = await db.run.create({ data: { agentId: router, status: "succeeded", triggeredById: owner } });
    await db.reviewJob.create({
      data: {
        reviewEventId: (await newestFinish(x)).id,
        documentId: x,
        routerAgentId: router,
        routerRunId: runX.id,
        outcome: "started",
      },
    });
    const childX = await db.run.create({
      data: { agentId: writer, parentRunId: runX.id, status: "running", triggeredById: owner },
    });
    // The agent works and has written nothing yet: the recovery 3 line, beside Stop the work….
    view = await getReviewView(db, x, asOwner, cipher);
    expect(view.can.takeBack).toBe(false);
    expect(view.takeBackTooLate).toBe(tooLateToTakeBackText(writer));
    // It wrote the first stage (a set with a stage label): no button; Stop the work… stays while that agent still
    // works (#721 R16 P8: it no longer flashes for the few seconds before the first version), and the reason stays.
    const setX = (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `gone-directions-${s}`,
          createdByRunId: childX.id,
          routerAgentId: router,
          stage: "Directions",
        },
      })
    ).id;
    await createDocument(db, cipher, {
      ownerId: owner,
      title: "Directions overview",
      markdown: "# o",
      agentId: writer,
      setId: setX,
      runId: childX.id,
    });
    view = await getReviewView(db, x, asOwner, cipher);
    expect(view.stateLine.label).toBe("Handed off · Directions started");
    expect(view.can.takeBack).toBe(false);
    expect(view.can.stopHandoff).toBe(true);
    // Once the work it started has ended, there is nothing to stop.
    await db.run.update({ where: { id: childX.id }, data: { status: "succeeded" } });
    view = await getReviewView(db, x, asOwner, cipher);
    expect(view.can.stopHandoff).toBe(false);
    const line = tooLateRouterStartedText(router, writer);
    expect(line).toBe(`Too late: ${router} already started ${writer}.`);
    expect(view.takeBackTooLate).toBe(line);
    // The same words on the web and in MCP's reviewText.
    expect(reviewJson(view).takeBackTooLate).toBe(line);
    expect(reviewPayload(view).reviewText).toContain(line);
    // Only the person who could have taken it back reads it.
    const otherView = await getReviewView(db, x, { kind: "principal", principalId: other }, cipher).catch(() => null);
    expect(otherView?.takeBackTooLate ?? null).toBeNull();
  });

  it("Stop the work… when the owner may stop the router but not a run it started: counts what was really stopped (C-6)", async () => {
    const g = await brief(owner, `Brief: stop work mixed ${s}`);
    await finishDocument(db, cipher, { documentId: g, viewer: asOwner });
    const runG = await db.run.create({ data: { agentId: router, status: "running", triggeredById: owner } });
    await db.reviewJob.create({
      data: {
        reviewEventId: (await newestFinish(g)).id,
        documentId: g,
        routerAgentId: router,
        routerRunId: runG.id,
        outcome: "started",
      },
    });
    const mine = await db.run.create({
      data: { agentId: writer, parentRunId: runG.id, status: "running", triggeredById: owner },
    });
    const theirs = await db.run.create({
      data: { agentId: othersWriter, parentRunId: runG.id, status: "running", triggeredById: other },
    });
    const r = await stopHandoff(db, cipher, { documentId: g, viewer: asOwner, executor });
    // The owner's writer run, then the router's run, whose stop also stops the run it started that the owner could
    // not stop alone (stop_run's own cascade): three stopped, none still going.
    expect(r.runsStopped).toBe(3);
    expect(r.runsNotStopped).toBe(0);
    for (const id of [runG.id, mine.id, theirs.id])
      expect((await db.run.findUniqueOrThrow({ where: { id } })).status).toBe("cancelled");
  });
  it("Mark project done for work started from a brief: every set of its chain, the brief counted (S-5)", async () => {
    const b = await brief(owner, `Brief: done chain ${s}`);
    await finishDocument(db, cipher, { documentId: b, viewer: asOwner });
    const run = await db.run.create({ data: { agentId: router, status: "succeeded" } });
    await db.reviewJob.create({
      data: {
        reviewEventId: (await newestFinish(b)).id,
        documentId: b,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "started",
      },
    });
    const child = await db.run.create({ data: { agentId: writer, parentRunId: run.id, status: "succeeded" } });
    const setId = (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `done-chain-${s}`,
          createdByRunId: child.id,
          stage: "Directions",
        },
      })
    ).id;
    const doc = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Directions",
        markdown: "# d",
        agentId: writer,
        setId,
        runId: child.id,
      })
    ).id;
    // A draft is open: the project's wrap-up is offered all the same (#721 R6-1); a single stage's Mark done is not.
    expect((await getProject(db, owner, { work: setId }, cipher))?.canComplete).toBe(true);
    await expect(setWorkState(db, cipher, { target: { setId }, state: "completed", viewer: asOwner })).rejects.toThrow(
      "work_not_done",
    );
    await finishDocument(db, cipher, { documentId: doc, viewer: asOwner });
    // Every stage done and nothing at work: the project has ended, so it is no longer offered (#721 R7-1).
    expect((await getProject(db, owner, { work: setId }, cipher))?.canComplete).toBeUndefined();
    // Someone who may not write it is never offered it, and is refused.
    await expect(
      setWorkState(db, cipher, {
        target: { work: setId },
        state: "completed",
        viewer: { kind: "principal", principalId: other },
      }),
    ).rejects.toThrow();
    await setWorkState(db, cipher, { target: { work: setId }, state: "completed", viewer: asOwner });
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).workState).toBe("completed");
    // Done, it is reopened where the dialog said (#721 critic check G5): Reopen on its project, for its owner only.
    expect((await getProject(db, owner, { work: setId }, cipher))?.canReopen).toBe(true);
    expect((await getProject(db, other, { work: setId }, cipher))?.canReopen).toBeUndefined();
    await setWorkState(db, cipher, { target: { work: setId }, state: null, viewer: asOwner });
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: setId } })).workState).toBeNull();
    expect((await getProject(db, owner, { work: setId }, cipher))?.canReopen).toBeUndefined();
  });
  it("Based on: <brief> (#721 E2) and the brief first under Inputs (E11), for a reader of the brief only", async () => {
    const title = `Brief: based on ${s}`;
    const b = await brief(owner, title);
    await finishDocument(db, cipher, { documentId: b, viewer: asOwner });
    const run = await db.run.create({ data: { agentId: router, status: "succeeded" } });
    await db.reviewJob.create({
      data: {
        reviewEventId: (await newestFinish(b)).id,
        documentId: b,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "started",
      },
    });
    const child = await db.run.create({ data: { agentId: writer, parentRunId: run.id, status: "succeeded" } });
    const setId = (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `based-on-${s}`,
          createdByRunId: child.id,
          routerAgentId: router,
          stage: "Directions",
        },
      })
    ).id;
    const doc = (
      await createDocument(db, cipher, {
        ownerId: owner,
        title: "Directions",
        markdown: "# d",
        agentId: writer,
        setId,
        runId: child.id,
      })
    ).id;
    expect(await briefOfSet(db, setId, asOwner)).toEqual({ id: b, title });
    expect(await briefOfSet(db, setId, { kind: "principal", principalId: other })).toBeNull();
    // The feature's name is one name for everyone who sees the set (#721 D1), the brief link for its readers only.
    expect((await briefFeatureNames(db, [setId], { kind: "principal", principalId: other })).get(setId)).toBe(
      briefFeatureName(title),
    );
    const web = { db, cipher } as unknown as WebDeps;
    const page = await documentPayload(web, doc, asOwner, false);
    expect(page.basedOn).toEqual({ id: b, title });
    const inputs = (page as { planSet?: { inputs?: { id: string; stateLabel?: string }[] } }).planSet?.inputs ?? [];
    expect(inputs[0]).toMatchObject({ id: b, stateLabel: "Handed off · Directions started" });
    // Not on the brief itself.
    expect((await documentPayload(web, b, asOwner, false)).basedOn).toBeUndefined();
    // The brief links to the stage it started (#721 R7-5): "Next:" beside its title.
    expect((await documentPayload(web, b, asOwner, false)).nextStage).toEqual({ id: doc, title: "Directions" });
    // get_document says the same: basedOn.documentId and a "Based on:" line in the wrapped reviewText.
    const got = await getDocumentOverMcp(owner, doc);
    expect(got.basedOn).toEqual({ documentId: b });
    expect(got.reviewText).toContain(`${basedOnText(JSON.stringify(title))}.`);
    expect(got).not.toHaveProperty("basedOn.title");
    expect((await getDocumentOverMcp(other, doc).catch(() => ({}))) as object).not.toHaveProperty("basedOn");
    // An agent's doc_list and doc_get name the brief too, so a router matches a set to its brief by id, not by name;
    // only when the agent can read the brief.
    const reader = `br-reader-${s}`;
    await db.agent.create({
      data: {
        id: reader,
        name: reader,
        systemPrompt: "p",
        model: "m",
        budgetUsd: 1,
        ownerId: owner,
        documentTools: { access: "read", reviewers: ["x"], finalApproverId: null, maxNewPerRun: 5, plans: [] },
      },
    });
    const grant = (resourceId: string) =>
      db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId,
          granteeKind: "agent",
          granteeAgentId: reader,
          granteeKey: agentGranteeKey(reader),
          level: "read",
        },
      });
    const ctx = { db, cipher, agentId: reader, runId: (await db.run.create({ data: { agentId: reader } })).id };
    const tool = async (name: string, args: object) =>
      JSON.parse(await handleDocumentTool(name, JSON.stringify(args), ctx)) as Record<string, any>;
    await grant(doc);
    expect((await tool("doc_list", { set: setId })).documents[0].basedOn).toBeNull();
    expect((await tool("doc_get", { documentId: doc })).basedOn).toBeNull();
    await grant(b);
    const ref = { id: b, pagePath: `/d/${b}` };
    expect((await tool("doc_list", { set: setId })).documents[0].basedOn).toEqual(ref);
    expect((await tool("doc_get", { documentId: doc })).basedOn).toEqual(ref);
    // The brief itself, outside any set, is based on nothing.
    expect((await tool("doc_get", { documentId: b })).basedOn).toBeNull();
    // Once the project it started has ended, the brief reads Done like every page of it (#721 R7-3): past tense, no
    // "Add to the brief", no too-late line, on the page and over MCP.
    expect((await getReviewView(db, b, asOwner, cipher)).stateLine?.label).toBe("Handed off · Directions started");
    await finishDocument(db, cipher, { documentId: doc, viewer: asOwner });
    await setWorkState(db, cipher, { target: { setId }, state: "completed", viewer: asOwner });
    const ended = await getReviewView(db, b, asOwner, cipher);
    expect(ended.stateLine).toMatchObject({
      label: "Done",
      sentence: "It started the Directions. The project is done: nothing more starts from it.",
    });
    expect(ended.addToBrief).toBeUndefined();
    expect(ended.can.addToBrief).toBe(false);
    expect(ended.takeBackTooLate ?? null).toBeNull();
    expect(reviewPayload(ended).reviewText).toContain("The project is done");
    // One end for the whole project (#721 R15 1.3): the brief's label is the project page's own end line.
    const { getProject } = await import("./projects.js");
    const { stripEndText } = await import("./strip.js");
    const project = await getProject(db, owner, { work: setId });
    expect(ended.stateLine?.label).toBe(stripEndText(project!.strip.stages).text);
    // Stopped instead: the brief says the project was stopped, as the project page does.
    await setWorkState(db, cipher, { target: { setId }, state: "stopped", reason: "pausing it", viewer: asOwner });
    const stopped = await getReviewView(db, b, asOwner, cipher);
    const stoppedProject = await getProject(db, owner, { work: setId });
    expect(stopped.stateLine?.label).toBe(stripEndText(stoppedProject!.strip.stages).text);
    expect(stopped.stateLine?.sentence).not.toContain("The project is done");
    // And who stopped it and why, as under the project page's strip (#721 R15 1.8).
    expect(stopped.stateLine?.sentence).toMatch(/Stopped by .+: pausing it\.$/u);
    // The Inputs chip on the stage reads the same end, never "Directions started" (#721 R15 2.3).
    const rail = (await documentPayload(web, doc, asOwner, false)) as {
      planSet?: { inputs?: { id: string; stateLabel?: string }[] };
    };
    expect(rail.planSet?.inputs?.[0]).toMatchObject({ id: b, stateLabel: stopped.stateLine?.label });
  });

  /** get_document over MCP as `principalId`: the JSON result. */
  async function getDocumentOverMcp(principalId: string, documentId: string): Promise<Record<string, any>> {
    const principal = await db.principal.findUniqueOrThrow({ where: { id: principalId } });
    const providers = {
      secrets: cipher,
      executor: { start: async () => {}, stop: async () => {} },
    } as unknown as McpProviders;
    const canonicalUri = "https://wardby.example/mcp";
    const mcp = buildMcpServer({ providers, db, config: { canonicalUri } });
    mcp.setFixedContext({
      principal,
      scopes: new Set(["documents:read"]),
      roles: [],
      canonicalUri,
      providers,
      db,
      clientSupportsTasks: false,
      mcpReq: { requestState: () => undefined },
    });
    registerDocumentTools(mcp);
    const server = (await mcp.factory({ era: "modern" })) as import("@modelcontextprotocol/server").McpServer;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" }, { versionNegotiation: { mode: "auto" } });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const result = (await client.callTool({ name: "get_document", arguments: { documentId, omitContent: true } })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    if (result.isError) throw new Error(result.content[0].text);
    return JSON.parse(result.content[0].text) as Record<string, any>;
  }
});
