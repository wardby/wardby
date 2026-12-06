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
import { finishDocument, handToRouterAgain } from "../documents/finish.js";
import { getReviewView } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { listedStateMarks } from "../documents/state-facts.js";
import { attachSecret, createSecret } from "../secrets.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { reviewJson } from "../../web/api.js";
import { getProject } from "./projects.js";
import { listWork, type WorkList } from "./rows.js";
import { waitingSummaryText } from "./waiting-summary-text.js";

describe.skipIf(!process.env.DATABASE_URL)("the brief as the first stage (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID().slice(0, 8);
  const owner = `br-owner-${s}`;
  const other = `br-other-${s}`;
  const router = `br-router-${s}`;
  const writer = `br-writer-${s}`;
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
    await createSecret(secretName, SECRET, owner, cipher, db);
    await attachSecret(router, secretName, owner, db);
  });
  afterAll(async () => {
    await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
    await db.document.deleteMany({ where: { ownerId: { in: [owner, other] } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [writer, router] } } });
    await db.agentSecret.deleteMany({ where: { agentId: router } }).catch(() => undefined);
    await db.secret.deleteMany({ where: { name: secretName } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer] } } });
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
    // Counted in the top line.
    expect(waitingSummaryText({ ...list.summary!, newest: null, needs: 0 }, new Date())).toMatch(
      /^1 thing needs you: your brief to finish\./,
    );
    // No cipher: no next stage (fail closed).
    const bare = (await listWork(db, owner, { tab: "waiting" })) as WorkList;
    expect(bare.summary!.briefs.find((b) => b.documentId === mine)!.nextStageLabel).toBeNull();
    await db.document.update({ where: { id: mine }, data: { reviewState: "archived" } });
  });

  it("finished: handed to its router, then 'ran and started no agent' with Hand again, then the first stage", async () => {
    const id = await brief(owner, `Brief: loyalty ${s}`);
    // No router hook in tests: the finish writes no job, and a fresh finish reads as handed to its router.
    await finishDocument(db, cipher, { documentId: id, viewer: asOwner });
    let view = await getReviewView(db, id, asOwner, cipher);
    expect(view.stateLine).toMatchObject({
      label: `Handed to ${router}`,
      sentence: `${router} is choosing the first stage.`,
    });
    let list = await waiting();
    const feature = list.summary!.moving.find((m) => m.id === id)!;
    expect(feature).toMatchObject({ name: `loyalty ${s}`, waitingOn: `${router} is choosing the first stage.` });
    expect(feature.stages.map((st) => st.label)).toEqual(["Brief"]);
    expect(list.summary!.briefs.some((b) => b.documentId === id)).toBe(false);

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
    expect(view.stateLine).toMatchObject({
      label: `Handed to ${router}`,
      sentence: `${router} ran and started no agent.`,
    });
    expect(view.can.handAgain).toBe(true);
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
    expect(view.stateLine.sentence).toBe(`${router} is choosing the first stage.`);
    expect(await db.documentReviewEvent.count({ where: { documentId: id, kind: "finished" } })).toBe(2);
    // Not again while it is with the router.
    await expect(handToRouterAgain(db, cipher, { documentId: id, viewer: asOwner })).rejects.toMatchObject({
      message: "document_finish_refused",
      cause: "not_needed",
    });

    // The router's run started the writer, which wrote the Directions stage: "Started Directions", and the feature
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
    expect(view.stateLine.label).toBe("Started Directions");
    const marks = await listedStateMarks(db, [{ id, setId: null, state: "finished" }]);
    expect(marks.labels.get(id)).toBe("Started Directions");

    const project = await getProject(db, owner, { work: setId }, cipher);
    expect(project?.name).toBe(`loyalty ${s}`);
    expect(project?.strip.stages[0]).toMatchObject({
      label: "Brief",
      mark: "done",
      setId: null,
      sub: "Started Directions",
    });
    expect(project?.strip.stages.some((st) => st.setId === setId)).toBe(true);
    list = await waiting();
    const moving = list.summary!.moving.find((m) => m.id === setId);
    expect(moving?.name).toBe(`loyalty ${s}`);
    expect(moving?.stages[0].label).toBe("Brief");
    expect(moving?.open?.pagePath).toContain(overview);
    expect(JSON.stringify(list)).not.toContain(TASK_SECRET);
    expect(JSON.stringify(project)).not.toContain(TASK_SECRET);
  });
});
