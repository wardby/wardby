/**
 * The owner's project actions (spec sections 5, 6 and 13), against real PostgreSQL: each action from the states it
 * is offered in, project_action_invalid from the others, who may act, the arguments each takes, and the end reason
 * redacted by exact value before it is stored and read back. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Executor } from "../../providers/executor/types.js";
import { dispatchRun } from "../dispatch.js";
import { createPrismaClient } from "../db.js";
import { createDocument } from "../documents/service.js";
import { attachSecret, createSecret } from "../secrets.js";
import { loadSetStages } from "../states/load.js";
import { stageView } from "../states/model.js";
import { stageWords } from "../states/words.js";
import { getProject } from "../work/projects.js";
import { listWork } from "../work/rows.js";
import { MAX_END_REASON_CHARS, projectActionArgsProblem, projectIsOpen, updateProject } from "./actions.js";

const DAY = 24 * 60 * 60 * 1000;

describe.skipIf(!process.env.DATABASE_URL)("project actions (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "t", encrypt: async (x: string) => x, decrypt: async (x: string) => x };
  const s = randomUUID();
  const SECRET = `sk-fake-project-action-${s}`;
  const router = `pa-router-${s}`;
  const writer = `pa-writer-${s}`;
  let ownerId: string;
  let readerId: string;
  let strangerId: string;

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `pa-owner-${s}` } })).id;
    readerId = (await db.principal.create({ data: { subject: `pa-reader-${s}` } })).id;
    strangerId = (await db.principal.create({ data: { subject: `pa-stranger-${s}` } })).id;
    await db.principalProfile.create({ data: { principalId: ownerId, displayName: "Dana", source: "self-hosted" } });
    const base = { systemPrompt: "t", model: "t", budgetUsd: 1, ownerId };
    await db.agent.create({ data: { ...base, id: router, name: router, router: true } });
    await db.agent.create({ data: { ...base, id: writer, name: writer } });
    // The writer holds the secret: a reason that quotes it is stored without it.
    await createSecret(`PA_KEY_${s.slice(0, 8)}`, SECRET, ownerId, cipher, db);
    await attachSecret(writer, `PA_KEY_${s.slice(0, 8)}`, ownerId, db);
  });

  afterAll(async () => {
    await db.run.deleteMany({ where: { agentId: { in: [router, writer] }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: [router, writer] } } });
    await db.project.deleteMany({ where: { ownerId } });
    await db.document.deleteMany({ where: { ownerId } });
    await db.documentSet.deleteMany({ where: { ownerId } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: readerId } });
    await db.agentSecret.deleteMany({ where: { agentId: writer } });
    await db.secret.deleteMany({ where: { ownerId } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer] } } });
    await db.principalProfile.deleteMany({ where: { principalId: ownerId } });
    await db.principal.deleteMany({ where: { id: { in: [ownerId, readerId, strangerId] } } });
    await db.$disconnect();
  });

  /** A project with two stages: the first moved on, the second open (its set has one document by the writer). */
  const project = async (state = "open") => {
    const projectId = (
      await db.project.create({ data: { ownerId, routerAgentId: router, triggerKind: "request", state } })
    ).id;
    const stages = [];
    for (const [position, label] of ["Directions", "Critique"].entries()) {
      const setId = (await db.documentSet.create({ data: { ownerId, agentId: writer, name: label } })).id;
      const documentId = (
        await createDocument(db, cipher, { ownerId, title: label, markdown: `# ${label}\n`, setId, agentId: writer })
      ).id;
      const stageId = (
        await db.stage.create({
          data: { projectId, position, label, shape: "single", setId, currentDocumentId: documentId },
        })
      ).id;
      stages.push({ setId, documentId, stageId });
    }
    await db.stage.update({
      where: { id: stages[0].stageId },
      data: { outcome: "moved_on", nextStageId: stages[1].stageId },
    });
    return { projectId, first: stages[0], current: stages[1] };
  };
  const row = (projectId: string) => db.project.findUniqueOrThrow({ where: { id: projectId } });
  const outcomeOf = async (stageId: string) => (await db.stage.findUniqueOrThrow({ where: { id: stageId } })).outcome;
  const codeOf = async (p: Promise<unknown>) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).not.toContain(SECRET);
    expect(message).toMatch(/^[a-z_]+$/);
    return message;
  };

  it("stop: the project ends, the current stage ends with it, and the reason is stored redacted", async () => {
    const p = await project();
    const out = await updateProject(db, cipher, {
      projectId: p.projectId,
      action: "stop",
      reason: `  Out of scope; the key was ${SECRET}  `,
      who: ownerId,
    });
    expect(out).toMatchObject({ projectId: p.projectId, state: "ended", endKind: "stopped", parkedUntil: null });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    const r = await row(p.projectId);
    expect(r).toMatchObject({ state: "ended", endKind: "stopped", endedById: ownerId });
    expect(r.endedAt).toBeInstanceOf(Date);
    expect(r.endReason).toContain("Out of scope; the key was ");
    expect(r.endReason).not.toContain(SECRET);
    expect(await outcomeOf(p.current.stageId)).toBe("ended");
    expect(await outcomeOf(p.first.stageId)).toBe("moved_on");

    // The loader reads the reason again; the page's stage line shows it, with no secret value.
    const loaded = (await loadSetStages(db, [p.current.setId])).get(p.current.setId);
    expect(loaded?.facts.ended).toEqual({ by: "Dana", kind: "stopped", reason: r.endReason });
    const words = stageWords("Critique", stageView(loaded!.facts));
    expect(words.label).toBe("Ended · stopped by Dana");
    expect(words.detail).toBe(r.endReason);
    expect(JSON.stringify(words)).not.toContain(SECRET);

    // get_project's core shows the state, who, when and the reason (redacted).
    const view = await getProject(db, ownerId, { project: p.projectId });
    expect(view?.project?.state).toBe("ended");
    expect(view?.project?.ended).toEqual({ kind: "stopped", by: "Dana", at: r.endedAt, reason: r.endReason });
    expect(view?.project?.parked).toBeNull();
    expect(JSON.stringify(view)).not.toContain(SECRET);
    expect(await projectIsOpen(db, p.projectId)).toBe(false);
  });

  it("mark done: ended as marked_done with no reason; a blank reason on stop is none", async () => {
    const p = await project();
    const out = await updateProject(db, cipher, { projectId: p.projectId, action: "mark_done", who: ownerId });
    expect(out).toMatchObject({ state: "ended", endKind: "marked_done" });
    expect((await row(p.projectId)).endReason).toBeNull();
    expect(await outcomeOf(p.current.stageId)).toBe("ended");
    const q = await project();
    await updateProject(db, cipher, { projectId: q.projectId, action: "stop", reason: "   ", who: ownerId });
    expect((await row(q.projectId)).endReason).toBeNull();
  });

  it("park, change the date, unpark; stop from parked clears the park", async () => {
    const now = new Date();
    const p = await project();
    const until = new Date(now.getTime() + 3 * DAY);
    expect(
      await updateProject(db, cipher, { projectId: p.projectId, action: "park", until, who: ownerId, now }),
    ).toMatchObject({ state: "parked", parkedUntil: until });
    expect(await row(p.projectId)).toMatchObject({ state: "parked", parkedById: ownerId });
    expect(await outcomeOf(p.current.stageId)).toBeNull();
    expect(await projectIsOpen(db, p.projectId)).toBe(false);
    const view = await getProject(db, ownerId, { project: p.projectId });
    expect(view?.project?.parked).toEqual({ until, by: "Dana" });
    expect(view?.project?.ended).toBeNull();

    const later = new Date(now.getTime() + 10 * DAY);
    await updateProject(db, cipher, { projectId: p.projectId, action: "change_date", until: later, who: ownerId, now });
    expect((await row(p.projectId)).parkedUntil).toEqual(later);
    await updateProject(db, cipher, { projectId: p.projectId, action: "unpark", who: ownerId });
    expect(await row(p.projectId)).toMatchObject({ state: "open", parkedUntil: null, parkedById: null });
    expect(await projectIsOpen(db, p.projectId)).toBe(true);

    // Park with no date; then stop it.
    await updateProject(db, cipher, { projectId: p.projectId, action: "park", who: ownerId });
    expect(await row(p.projectId)).toMatchObject({ state: "parked", parkedUntil: null });
    await updateProject(db, cipher, { projectId: p.projectId, action: "stop", who: ownerId });
    expect(await row(p.projectId)).toMatchObject({ state: "ended", parkedUntil: null, parkedById: null });
  });

  it("no router or agent run starts for a parked, done or ended project: dispatch refuses project_not_open", async () => {
    const executor: Executor = { start: vi.fn(async () => {}), async stop() {} };
    const runsOf = async (agentId: string) => db.run.count({ where: { agentId } });
    for (const state of ["parked", "done", "ended"]) {
      const p = await project(state);
      const before = await runsOf(router);
      expect(
        await codeOf(dispatchRun({ db, executor, agentId: router, taskOverride: "next", projectId: p.projectId })),
      ).toBe("project_not_open");
      expect(await runsOf(router)).toBe(before);
    }
    // An open project starts; a sub-agent of its router run starts too, until the project is stopped.
    const p = await project();
    const started = await dispatchRun({ db, executor, agentId: router, taskOverride: "next", projectId: p.projectId });
    expect(started?.run.projectId).toBe(p.projectId);
    const child = await dispatchRun({ db, executor, agentId: writer, taskOverride: "w", parentRunId: started!.run.id });
    expect(child?.run.id).toBeTruthy();
    await updateProject(db, cipher, { projectId: p.projectId, action: "stop", who: ownerId });
    const writerRuns = await runsOf(writer);
    expect(
      await codeOf(dispatchRun({ db, executor, agentId: writer, taskOverride: "w", parentRunId: started!.run.id })),
    ).toBe("project_not_open");
    expect(await runsOf(writer)).toBe(writerRuns);
    // A run working for no project is untouched.
    expect((await dispatchRun({ db, executor, agentId: writer, taskOverride: "w" }))?.run.projectId).toBeNull();
  });

  it("a parked project leaves Waiting for me, and is back in the owner's on or after its date", async () => {
    const p = await project();
    const waiting = async () => {
      const list = await listWork(db, ownerId, { tab: "waiting" });
      return "rows" in list ? list.rows.map((r) => r.id) : [];
    };
    // A draft with no run is nobody's; asked for review, it is the reviewer's. Here the owner is asked.
    await db.documentReviewer.create({
      data: { documentId: p.current.documentId, principalId: ownerId, verdict: "none", versionNumber: 1 },
    });
    await db.document.update({ where: { id: p.current.documentId }, data: { reviewState: "in_review" } });
    expect(await waiting()).toContain(p.current.setId);
    await updateProject(db, cipher, {
      projectId: p.projectId,
      action: "park",
      until: new Date(Date.now() + DAY),
      who: ownerId,
    });
    expect(await waiting()).not.toContain(p.current.setId);
    // The date passes (stored directly: a park date must be in the future when it is set).
    await db.project.update({ where: { id: p.projectId }, data: { parkedUntil: new Date(Date.now() - 1000) } });
    expect(await waiting()).toContain(p.current.setId);
    const list = await listWork(db, ownerId, { tab: "waiting" });
    const card = "rows" in list ? list.rows.find((r) => r.id === p.current.setId) : undefined;
    expect(card?.state.line).toContain("· Parked by ");
    expect(card?.state.markers).toEqual(["parked"]);
    // It never restarts by itself: still parked.
    expect((await row(p.projectId)).state).toBe("parked");
  });

  it("reopen: an ended or done project opens again; the ending is undone, other outcomes kept", async () => {
    const p = await project();
    await updateProject(db, cipher, { projectId: p.projectId, action: "stop", reason: "No", who: ownerId });
    expect(await updateProject(db, cipher, { projectId: p.projectId, action: "reopen", who: ownerId })).toMatchObject({
      state: "open",
      endKind: null,
      endedAt: null,
    });
    expect(await row(p.projectId)).toMatchObject({
      state: "open",
      endKind: null,
      endReason: null,
      endedById: null,
      endedAt: null,
    });
    expect(await outcomeOf(p.current.stageId)).toBeNull();
    expect(await outcomeOf(p.first.stageId)).toBe("moved_on");
    const done = await project("done");
    await updateProject(db, cipher, { projectId: done.projectId, action: "reopen", who: ownerId });
    expect((await row(done.projectId)).state).toBe("open");
  });

  it("anything else is project_action_invalid, and changes nothing", async () => {
    const open = await project();
    for (const action of ["change_date", "unpark", "reopen"] as const) {
      const until = action === "change_date" ? new Date(Date.now() + DAY) : undefined;
      expect(await codeOf(updateProject(db, cipher, { projectId: open.projectId, action, until, who: ownerId }))).toBe(
        "project_action_invalid",
      );
    }
    const parked = await project("parked");
    expect(await codeOf(updateProject(db, cipher, { projectId: parked.projectId, action: "park", who: ownerId }))).toBe(
      "project_action_invalid",
    );
    for (const state of ["ended", "done"]) {
      const closed = await project(state);
      for (const action of ["stop", "mark_done", "park", "unpark"] as const) {
        expect(await codeOf(updateProject(db, cipher, { projectId: closed.projectId, action, who: ownerId }))).toBe(
          "project_action_invalid",
        );
      }
      expect(await outcomeOf(closed.current.stageId)).toBeNull();
    }
    expect((await row(open.projectId)).state).toBe("open");
  });

  it("only the owner: a reader gets project_owner_only, anyone else work_not_found", async () => {
    const p = await project();
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: p.current.documentId,
        granteeKind: "principal",
        granteePrincipalId: readerId,
        granteeKey: `principal:${readerId}`,
        level: "write",
      },
    });
    expect(await codeOf(updateProject(db, cipher, { projectId: p.projectId, action: "stop", who: readerId }))).toBe(
      "project_owner_only",
    );
    expect(await codeOf(updateProject(db, cipher, { projectId: p.projectId, action: "stop", who: strangerId }))).toBe(
      "work_not_found",
    );
    expect(await codeOf(updateProject(db, cipher, { projectId: `nope-${s}`, action: "stop", who: ownerId }))).toBe(
      "work_not_found",
    );
    // Someone acting for the owner (a Team's member) may.
    await updateProject(db, cipher, {
      projectId: p.projectId,
      action: "park",
      who: { principalId: readerId, actsFor: [readerId, ownerId] },
    });
    expect(await row(p.projectId)).toMatchObject({ state: "parked", parkedById: readerId });
  });

  it("arguments that do not fit the action are invalid_request, with fixed words", async () => {
    const now = new Date();
    const problem = (a: Parameters<typeof projectActionArgsProblem>[0]) => projectActionArgsProblem(a, now);
    expect(problem({ action: "stop", reason: "x".repeat(MAX_END_REASON_CHARS) })).toBeNull();
    expect(problem({ action: "stop", reason: "x".repeat(MAX_END_REASON_CHARS + 1) })).toBe(
      "reason is at most 500 characters",
    );
    expect(problem({ action: "mark_done", reason: "x" })).toBe("reason is only for stop and reopen");
    expect(problem({ action: "reopen", reason: "x" })).toBeNull();
    expect(problem({ action: "stop", until: new Date(now.getTime() + DAY) })).toBe(
      "until is only for park and change_date",
    );
    expect(problem({ action: "change_date" })).toBe("change_date needs until");
    expect(problem({ action: "park", until: new Date(now.getTime() - 1) })).toBe("until must be in the future");
    expect(problem({ action: "park", until: new Date(now.getTime() + 366 * DAY) })).toBe(
      "until must be at most a year away",
    );
    expect(problem({ action: "park", until: new Date("nope") })).toBe("until must be a date");
    expect(problem({ action: "park" })).toBeNull();
    const p = await project();
    expect(
      await codeOf(
        updateProject(db, cipher, { projectId: p.projectId, action: "mark_done", reason: SECRET, who: ownerId }),
      ),
    ).toBe("invalid_request");
    expect((await row(p.projectId)).state).toBe("open");
  });
});
