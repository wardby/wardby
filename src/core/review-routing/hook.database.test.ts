/**
 * The router review hook (#646, spec §3) against real PostgreSQL: which router a review action reaches (the
 * document's, the writer's reviewRouter, a set's), once per action (the job claim), a set routing as one piece
 * of work (its completed approval, a choice), an agent's own action continuing the person's job, the task text
 * (with the stored, redacted note) and a refused start. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import { attachSecret, createSecret } from "../secrets.js";
import { documentAccess, type Viewer } from "../documents/access.js";
import {
  runReviewActionHook,
  runReviewHooks,
  setReviewActionHook,
  type ReviewAction,
} from "../documents/review-hooks.js";
import {
  chooseOption,
  forceApprove,
  rejectDocument,
  reopenDocument,
  reviewDocument,
  setArchived,
  submitForReview,
} from "../documents/review.js";
import { documentSecretValues } from "../documents/redact.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { createPlanReviewHook, setPlanReviewHook } from "../plans/approval.js";
import { createPlanSetFixture } from "../plans/build.test-support.js";
import { publishPlanFromRun } from "../plans/publish.js";
import { reviewRouterStarter } from "../../providers/executor/composition.js";
import { createReviewRouterHook, drainQueuedRouting, replayHeldOnOpenProjects, type StartRouter } from "./hook.js";
import { routeHeldActions, updateProject } from "../projects/actions.js";
import { addMember, createTeam, removeMember } from "../teams/teams.js";

const SECRET = "s3cret-router-789";

describe.skipIf(!process.env.DATABASE_URL)("review router hook (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  let owner: Principal;
  let ann: Principal;
  let bob: Principal;
  const agents: string[] = [];
  const workItems: string[] = [];
  let router: string;
  let router2: string;
  let writer: string;
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });
  const writeSetting = { access: "write", reviewers: ["x"], finalApproverId: null, maxNewPerRun: 5, plans: [] };

  const agent = async (data: Record<string, unknown> = {}) => {
    const row = await db.agent.create({
      data: {
        name: `rr-${s}-${agents.length}`,
        systemPrompt: "p",
        model: "m",
        budgetUsd: 1,
        ownerId: owner.id,
        ...data,
      },
    });
    agents.push(row.id);
    return row.id;
  };

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `rr-owner-${s}` } });
    ann = await db.principal.create({ data: { subject: `rr-ann-${s}` } });
    bob = await db.principal.create({ data: { subject: `rr-bob-${s}` } });
    await db.principalProfile.create({ data: { principalId: owner.id, displayName: "Olive Owner", source: "oidc" } });
    await db.principalProfile.create({ data: { principalId: ann.id, displayName: "Ann Lead", source: "oidc" } });
    router = await agent({ router: true, description: "routes work" });
    router2 = await agent({ router: true, description: "routes other work" });
    writer = await agent({ documentTools: writeSetting });
    await createSecret(`RR_KEY_${s}`, SECRET, owner.id, cipher, db);
    await attachSecret(writer, `RR_KEY_${s}`, owner.id, db);
  });

  // The fake start: records every call and starts a run of the router (no executor).
  let calls: Parameters<StartRouter>[0][] = [];
  let pending: Promise<void>[] = [];
  let refuse: string | null = null;
  const startRouter: StartRouter = async (input) => {
    calls.push(input);
    if (refuse) return { refused: refuse };
    // A finished run unless a test keeps router runs live (the queue: one router run at a time per piece of work).
    const run = await db.run.create({
      data: {
        agentId: input.routerAgentId,
        status: liveRuns ? "running" : "succeeded",
        projectId: input.projectId ?? null,
      },
    });
    return { runId: run.id };
  };
  let liveRuns = false;
  /** The router hook's secret values: the stored ones, through the test cipher (documentSecretValues). */
  let secretValues = (agentId: string): Promise<readonly string[]> => documentSecretValues(db, cipher, agentId);
  const install = () =>
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter,
        track: (work) => void pending.push(work),
      }),
    );
  /** Awaits the background routing of every action so far. */
  const settle = async () => {
    while (pending.length) await Promise.all(pending.splice(0));
  };

  afterEach(() => {
    setReviewActionHook(undefined);
    setPlanReviewHook(undefined);
    calls = [];
    pending = [];
    refuse = null;
    liveRuns = false;
    secretValues = (agentId) => documentSecretValues(db, cipher, agentId);
  });
  afterAll(async () => {
    const ids = [owner.id, ann.id, bob.id];
    await db.reviewJob.deleteMany({ where: { routerAgentId: { in: agents } } });
    await db.runAttribution.deleteMany({ where: { workItemId: { in: workItems } } });
    const agentRuns = (await db.run.findMany({ where: { agentId: { in: agents } }, select: { id: true } })).map(
      (r) => r.id,
    );
    await db.codingRunPlanFile.deleteMany({ where: { runId: { in: agentRuns } } });
    await db.codingRun.deleteMany({ where: { runId: { in: agentRuns } } });
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.planSet.deleteMany({ where: { agentId: { in: agents } } });
    await db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
    await db.workItem.deleteMany({ where: { id: { in: workItems } } });
    await db.run.deleteMany({ where: { agentId: { in: agents }, parentRunId: { not: null } } });
    await db.run.deleteMany({ where: { agentId: { in: agents } } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: ids } } });
    await db.runDocumentGrant.deleteMany({ where: { runId: { in: agentRuns } } });
    await db.agentSecret.deleteMany({ where: { agentId: { in: agents } } });
    await db.secret.deleteMany({ where: { ownerId: owner.id } });
    await db.agent.deleteMany({ where: { id: { in: agents } } });
    await db.principalProfile.deleteMany({ where: { principalId: { in: ids } } });
    await db.principal.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  });

  const doc = async (input: { title?: string; agentId?: string; setId?: string; option?: string | null } = {}) =>
    (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: input.title ?? "Spec",
        markdown: "# Spec\n\nhello",
        agentId: input.agentId ?? writer,
        ...(input.setId ? { setId: input.setId } : {}),
        // A set's document is an alternative ("x") unless given option null: then it is one of the set's own.
        ...(input.setId && input.option !== null ? { option: input.option ?? "x" } : {}),
      })
    ).id;
  const routed = async (id: string) => db.document.update({ where: { id }, data: { routerAgentId: router } });
  const submit = (id: string, note?: string) =>
    submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [ann.id], ...(note ? { note } : {}) });
  const approve = (id: string, versionNumber = 1) =>
    reviewDocument(db, cipher, { documentId: id, viewer: as(ann), verdict: "approve", versionNumber });
  const nativeSet = async (name: string) =>
    (await db.documentSet.create({ data: { agentId: writer, ownerId: owner.id, name, routerAgentId: router } })).id;
  const eventsOf = (id: string) =>
    db.documentReviewEvent.findMany({ where: { documentId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

  it("no router anywhere: nothing starts and no job is claimed", async () => {
    install();
    const id = await doc();
    await submit(id);
    await settle();
    expect(calls).toEqual([]);
    expect(await db.reviewJob.count({ where: { documentId: id } })).toBe(0);
    // No hand-off to a router: no project.
    expect(await db.stage.count({ where: { currentDocumentId: id } })).toBe(0);
  });

  it("an approval that reaches a router stage list's children entry adds the children stage before the router starts", async () => {
    install();
    const listed = await agent({
      router: true,
      stages: [
        { label: "Spec", shape: "single" },
        { label: "Wait for tickets", shape: "children" },
      ],
    });
    const id = await doc({ title: "Spec" });
    await db.document.update({ where: { id }, data: { routerAgentId: listed } });
    await submit(id);
    await settle();
    const first = await db.stage.findUniqueOrThrow({ where: { currentDocumentId: id } });
    expect(await db.stage.count({ where: { projectId: first.projectId } })).toBe(1);
    await approve(id);
    await settle();
    const stages = await db.stage.findMany({ where: { projectId: first.projectId }, orderBy: { position: "asc" } });
    // The document became its stage in a set of its own; a children stage has no set.
    expect(stages.map((st) => [st.label, st.shape, st.setId !== null])).toEqual([
      ["Spec", "single", true],
      ["Wait for tickets", "children", false],
    ]);
    expect(stages[0]).toMatchObject({ outcome: "moved_on", nextStageId: stages[1].id });
    // The router is told the children stage is the current one.
    expect(calls[1].task).toContain("Wait for tickets (children, current)");
    await db.project.deleteMany({ where: { id: first.projectId } });
  });

  it("the document's router starts once per action, with the action in its task and read access to it", async () => {
    install();
    const id = await doc({ title: "Checkout spec" });
    await routed(id);
    await submit(id);
    await approve(id);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([router, router]);
    expect(calls[1].task).toContain("Review action: approved on Checkout spec (version 1).");
    expect(calls[1].task).toContain("By: Ann Lead.");
    expect(calls[1].documentIds).toEqual([id]);
    // Each granted document with its title and review state.
    expect(calls[1].task).toContain(`Documents: ${id} (Checkout spec, approved).`);
    expect(calls[1].triggeredById).toBe(ann.id);
    // The first hand-off made the project and put the document in a set of its own, the project's first stage; the
    // next action keeps that project and routes as the set's.
    const { setId } = await db.document.findUniqueOrThrow({ where: { id }, select: { setId: true } });
    expect(setId).not.toBeNull();
    const stage = await db.stage.findUniqueOrThrow({ where: { currentDocumentId: id }, include: { project: true } });
    expect(stage).toMatchObject({ position: 0, label: "Checkout spec", setId });
    expect(stage.project).toMatchObject({ ownerId: owner.id, routerAgentId: router, triggerKind: "document" });
    expect(calls.map((c) => c.projectId)).toEqual([stage.projectId, stage.projectId]);
    const approvedEvent = (await eventsOf(id)).find((e) => e.kind === "approved")!;
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: approvedEvent.id } });
    expect(job).toMatchObject({ id: calls[1].jobId, documentId: null, setId, routerAgentId: router });
    expect(job.outcome).toBe("started");
    expect(job.routerRunId).not.toBeNull();
    // The same action's hooks again (a retry): the event already has its job, so nothing starts.
    await runReviewHooks(db, { documentId: id, eventIds: [approvedEvent.id], actorId: ann.id });
    await settle();
    expect(calls).toHaveLength(2);
  });

  it("a router that makes no project (routerProject none) still gets each action, and the work stays loose", async () => {
    install();
    const loner = await agent({
      router: true,
      routerProject: "none",
      description: "answers questions",
      stages: [{ label: "Report", shape: "single", optional: false }],
    });
    const setId = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner.id, name: "Report", routerAgentId: loner, requestedById: bob.id },
      })
    ).id;
    const inSet = await doc({ setId, option: null, title: "Billing report" });
    const loose = await doc({ title: "Loose answer" });
    await db.document.update({ where: { id: loose }, data: { routerAgentId: loner } });
    await submit(inSet);
    await approve(inSet);
    await submit(loose);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([loner, loner, loner]);
    expect(calls.map((c) => c.projectId ?? null)).toEqual([null, null, null]);
    // No stage list in the task: stages belong to projects.
    expect(calls[0].task).not.toContain("Stages (your stage list");
    expect(await db.project.count({ where: { routerAgentId: loner } })).toBe(0);
    expect(await db.stage.count({ where: { setId } })).toBe(0);
    // The loose document was not put in a set of its own: that only happens for a project's first stage.
    expect((await db.document.findUniqueOrThrow({ where: { id: loose } })).setId).toBeNull();
    // The person who asked reads the set's documents.
    expect(await documentAccess(db, inSet, as(bob))).toBe("read");
  });

  it("with a stage list on the router, the task carries it and the set becomes its entry", async () => {
    install();
    const staged = await agent({
      router: true,
      description: "routes staged work",
      stages: [
        { label: "Critique", shape: "single", optional: false },
        { label: "Plan", shape: "bundle", optional: false },
      ],
    });
    const setId = (
      await db.documentSet.create({
        data: { agentId: writer, ownerId: owner.id, name: "Critique", routerAgentId: staged },
      })
    ).id;
    const id = await doc({ setId, option: null, title: "Critique" });
    await submit(id);
    await settle();
    expect(calls).toHaveLength(1);
    const lines = calls[0].task.split("\n");
    expect(lines).toContain("Stages (your stage list, in order): Critique (single, current), Plan (bundle).");
    expect(lines.at(-1)).toContain("decide who gets the work next");
    expect(await db.stage.findUniqueOrThrow({ where: { setId } })).toMatchObject({
      label: "Critique",
      shape: "single",
    });
  });

  it("a parked, done or ended project's work routes nothing: the action is held, no router starts, until it is open again", async () => {
    install();
    const id = await doc({ title: "Parked spec" });
    await routed(id);
    await submit(id);
    await settle();
    expect(calls).toHaveLength(1);
    const { projectId, setId } = await db.stage.findUniqueOrThrow({ where: { currentDocumentId: id } });
    const routedJobs = () => db.reviewJob.count({ where: { setId: setId!, NOT: { outcome: "held" } } });
    // A parked project takes the action and holds it.
    await db.project.update({ where: { id: projectId }, data: { state: "parked" } });
    const jobs = await routedJobs();
    await approve(id, 1);
    await settle();
    expect(calls).toHaveLength(1);
    expect(await routedJobs()).toBe(jobs);
    // A done or ended project takes no review action at all (project_closed): nothing is held or routed.
    for (const state of ["done", "ended"]) {
      await db.project.update({ where: { id: projectId }, data: { state } });
      await expect(reopenDocument(db, cipher, { documentId: id, viewer: as(owner) })).rejects.toThrow("project_closed");
      await expect(
        reviewDocument(db, cipher, {
          documentId: id,
          viewer: as(ann),
          verdict: "request_changes",
          note: "Needs changes",
          versionNumber: 1,
        }),
      ).rejects.toThrow("project_closed");
      await settle();
      expect(calls).toHaveLength(1);
      expect(await routedJobs()).toBe(jobs);
    }
    expect(await db.reviewJob.count({ where: { heldProjectId: projectId, outcome: "held" } })).toBe(1);
    // Opened behind the action's back (no unpark), so the held one stays held; drop it for what follows.
    await db.reviewJob.deleteMany({ where: { heldProjectId: projectId } });
    await db.project.update({ where: { id: projectId }, data: { state: "open" } });
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "request_changes",
      note: "Needs changes",
      versionNumber: 1,
    });
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].projectId).toBe(projectId);
  });

  it("unpark routes the action held while parked, once", async () => {
    install();
    const id = await doc({ title: "Held spec" });
    await routed(id);
    await submit(id);
    await settle();
    expect(calls).toHaveLength(1);
    const { projectId } = await db.stage.findUniqueOrThrow({ where: { currentDocumentId: id } });
    await updateProject(db, cipher, { projectId, action: "park", who: owner.id });
    await approve(id, 1);
    await settle();
    expect(calls).toHaveLength(1);
    await updateProject(db, cipher, { projectId, action: "unpark", who: owner.id });
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].task).toContain("Review action: approved");
    // Nothing is held any more: a second unpark-like replay starts nothing.
    await routeHeldActions(db, projectId);
    await settle();
    expect(calls).toHaveLength(2);
  });

  it("a hold that races an Unpark is routed at once; one the replay missed is routed by the leader's sweep", async () => {
    install();
    const id = await doc({ title: "Raced spec" });
    await routed(id);
    await submit(id);
    await settle();
    expect(calls).toHaveLength(1);
    const { projectId } = await db.stage.findUniqueOrThrow({ where: { currentDocumentId: id } });
    await updateProject(db, cipher, { projectId, action: "park", who: owner.id });
    await approve(id, 1);
    await settle();
    const heldRow = await db.reviewJob.findFirstOrThrow({ where: { heldProjectId: projectId, outcome: "held" } });
    const action = heldRow.heldAction as unknown as ReviewAction;
    await db.reviewJob.delete({ where: { id: heldRow.id } });

    // The project is parked when the hook reads it, and an Unpark commits just as the action is held: the hook reads
    // the project again and routes it, once.
    const racing = new Proxy(db, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop);
        if (prop !== "reviewJob") {
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        }
        return new Proxy(target.reviewJob, {
          get(jobs, key) {
            const fn: unknown = Reflect.get(jobs, key);
            if (key !== "create" || typeof fn !== "function") return typeof fn === "function" ? fn.bind(jobs) : fn;
            return async (...args: unknown[]) => {
              const made = await (fn as (...a: unknown[]) => Promise<unknown>).apply(jobs, args);
              await target.project.update({ where: { id: projectId }, data: { state: "open" } });
              return made;
            };
          },
        });
      },
    });
    await runReviewActionHook(racing, action);
    await settle();
    expect(calls).toHaveLength(2);
    expect(await db.reviewJob.count({ where: { heldProjectId: projectId, outcome: "held" } })).toBe(0);

    // A held row left on a project that is open (the replay missed it) is routed by the sweep, and only once.
    await updateProject(db, cipher, { projectId, action: "park", who: owner.id });
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "request_changes",
      note: "Needs changes",
      versionNumber: 1,
    });
    await settle();
    expect(await db.reviewJob.count({ where: { heldProjectId: projectId, outcome: "held" } })).toBe(1);
    await db.project.update({ where: { id: projectId }, data: { state: "open" } });
    expect(await replayHeldOnOpenProjects(db)).toBeGreaterThanOrEqual(1);
    await settle();
    expect(calls).toHaveLength(3);
    expect(await replayHeldOnOpenProjects(db)).toBe(0);
    await settle();
    expect(calls).toHaveLength(3);
  });

  it("falls back to the writer's reviewRouter, read at action time", async () => {
    install();
    const fallbackWriter = await agent({ reviewRouterId: router2 });
    const id = await doc({ agentId: fallbackWriter });
    await submit(id);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([router2]);
    // Turning `router` off stops routing to it.
    await db.agent.update({ where: { id: router2 }, data: { router: false } });
    await approve(id);
    await settle();
    expect(calls).toHaveLength(1);
    await db.agent.update({ where: { id: router2 }, data: { router: true } });
  });

  it("a set's alternatives enter review once; each approval routes on its own, with the set's name", async () => {
    install();
    const setId = await nativeSet(`Concepts ${s}`);
    const a = await doc({ setId, option: "concept-a" });
    const b = await doc({ setId, option: "concept-b" });
    await submit(a);
    await submit(b);
    await settle();
    // The set enters review once: the second member's submit does not route again.
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: submitted on Concepts ${s} (version 1).`);
    calls = [];
    // A native set's documents are reviewed one at a time: each approval routes, and the router sees the set.
    await approve(a);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: approved on Concepts ${s} (version 1).`);
    expect(calls[0].task).toContain(`${b} (concept-b, Spec, in review)`);
    await approve(b);
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].documentIds.sort()).toEqual([a, b].sort());
    expect(calls[1].task).toContain(`${a} (concept-a, Spec, approved)`);
    // The set's own approval is still kept when every document is approved.
    const set = await db.documentSet.findUniqueOrThrow({ where: { id: setId } });
    expect(set.approvedAt).not.toBeNull();
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[1].jobId } });
    expect(job).toMatchObject({ setId, documentId: null });
    // One project for the set, its first stage, whichever member's action routed.
    const stage = await db.stage.findUniqueOrThrow({ where: { setId } });
    expect(stage).toMatchObject({ position: 0, label: `Concepts ${s}`, shape: "bundle" });
    expect(calls.map((c) => c.projectId)).toEqual([stage.projectId, stage.projectId]);
    expect(await db.project.count({ where: { stages: { some: { setId } } } })).toBe(1);
  });

  it("a work set's own documents route each action on their own, named with their set; its alternatives stay one group", async () => {
    install();
    const setId = await nativeSet(`Loyalty ${s}`);
    const epic = await doc({ setId, option: null, title: "Epic" });
    const stories = await doc({ setId, option: null, title: "Stories" });
    const wa = await doc({ setId, option: "wireframes-a", title: "Cards" });
    const wb = await doc({ setId, option: "wireframes-b", title: "List" });
    await submit(epic);
    await submit(stories);
    await submit(wa);
    await submit(wb);
    await settle();
    // Two ordinary documents route their own submits; the two alternatives enter review once.
    expect(calls.map((c) => c.task.split("\n")[0])).toEqual([
      "Review action: submitted on Epic (version 1).",
      "Review action: submitted on Stories (version 1).",
      `Review action: submitted on Loyalty ${s} (version 1).`,
    ]);
    expect(calls[0].task).toContain(`In the set: Loyalty ${s}.`);
    // The router reads the whole set, and sees what is still open.
    expect(calls[0].documentIds.sort()).toEqual([epic, stories, wa, wb].sort());
    expect(calls[0].task).toContain(`${wa} (wireframes-a, Cards, draft)`);
    calls = [];
    await approve(epic);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: approved on Epic (version 1).");
    expect(calls[0].task).toContain(`${stories} (Stories, in review)`);
    // Choosing a wireframe rejects only its alternative, never the epic or the stories.
    calls = [];
    await expect(
      chooseOption(db, cipher, { documentId: wa, viewer: as(ann), versionNumber: 1, reject: [wb, stories] }),
    ).rejects.toThrow("document_choice_not_alternative");
    await chooseOption(db, cipher, { documentId: wa, viewer: as(ann), versionNumber: 1, reject: [wb] });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: option chosen on Loyalty ${s}`);
    expect((await db.document.findUniqueOrThrow({ where: { id: stories } })).reviewState).toBe("in_review");
  });

  it("a set's inputs reach the router, as a task line and read access, only when the set's owner can read them", async () => {
    install();
    const setId = await nativeSet(`Inputs ${s}`);
    const brief = await doc({ title: "Feature brief" });
    const hidden = (await createDocument(db, cipher, { ownerId: bob.id, title: "Bob's notes", markdown: "# n" })).id;
    try {
      const concept = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: "Concept",
          markdown: `# Concept\n\nFrom the [brief](/d/${brief}) and [notes](/d/${hidden}); \`/d/${brief}\` again in code.`,
          agentId: writer,
          setId,
        })
      ).id;
      await submit(concept);
      await settle();
      expect(calls).toHaveLength(1);
      expect(calls[0].task).toContain(`Inputs (what the work was based on): ${brief} (Feature brief, draft).`);
      expect(calls[0].task).not.toContain(hidden);
      expect(calls[0].documentIds).toContain(brief);
      expect(calls[0].documentIds).not.toContain(hidden);
    } finally {
      await db.document.delete({ where: { id: hidden } });
    }
  });

  it("a set's own rejected alternative is never one of its inputs, though its documents still link it", async () => {
    install();
    const setId = await nativeSet(`Rejected ${s}`);
    const brief = await doc({ title: "Brief" });
    const a = await doc({ setId, option: "concept-a", title: "A" });
    const b = await doc({ setId, option: "concept-b", title: "B" });
    const page = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "Concept page",
        markdown: `# Concepts\n\n[Brief](/d/${brief}), [A](/d/${a}), [B](/d/${b}).`,
        agentId: writer,
        setId,
      })
    ).id;
    await submit(a);
    await submit(b);
    await settle();
    await chooseOption(db, cipher, { documentId: b, viewer: as(ann), versionNumber: 1, reject: [a] });
    await settle();
    calls = [];
    await submit(page);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Inputs (what the work was based on): ${brief} (Brief, draft).`);
    expect(calls[0].task.split("\n").find((l) => l.startsWith("Inputs"))).not.toContain(a);
  });

  it("a set's revision after requested changes starts a new round: it routes once, however many members come back", async () => {
    install();
    const setId = await nativeSet(`Rounds ${s}`);
    const a = await doc({ setId, option: "a" });
    const b = await doc({ setId, option: "b" });
    const c = await doc({ setId, option: "c" });
    const requestChanges = (id: string) =>
      reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(ann),
        verdict: "request_changes",
        note: "Needs changes",
        versionNumber: 1,
      });
    const revise = (id: string, text: string) =>
      publishVersion(db, cipher, {
        documentId: id,
        markdown: `# Spec\n\n${text}`,
        via: "editor",
        createdById: owner.id,
      });
    await submit(a);
    // Neither changing reviewers nor an approval while the set is still being submitted starts a new round.
    await submitForReview(db, cipher, { documentId: a, viewer: as(owner), reviewers: [ann.id, owner.id] });
    await approve(a);
    await submit(b);
    await submit(c);
    await settle();
    expect(calls.filter((x) => x.task.includes("Review action: submitted"))).toHaveLength(1);
    calls = [];
    // Changes on two members; both are revised: the second round routes once, on the first revision.
    await requestChanges(b);
    await requestChanges(c);
    await settle();
    calls = [];
    await revise(b, "shorter");
    await revise(c, "shorter too");
    // A resubmit that changes nothing is no action, and a later publish in the same round is no revision.
    await submitForReview(db, cipher, { documentId: b, viewer: as(owner), reviewers: [ann.id] });
    await revise(b, "shorter still");
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: revised on Rounds ${s} (version 2).`);
    expect((await eventsOf(b)).map((e) => e.kind)).toEqual(["submitted", "changes_requested", "revised"]);
    expect((await db.document.findUniqueOrThrow({ where: { id: b } })).reviewState).toBe("in_review");
    calls = [];
    // Another request for changes starts a third round.
    await reviewDocument(db, cipher, {
      documentId: c,
      viewer: as(ann),
      verdict: "request_changes",
      note: "Needs changes",
      versionNumber: 2,
    });
    await settle();
    calls = [];
    await revise(c, "third");
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("a revision after requested changes routes as revised; an agent's next version in review as updated", async () => {
    install();
    const id = await doc({ title: "Pricing" });
    await routed(id);
    await submit(id);
    await reviewDocument(db, cipher, {
      documentId: id,
      viewer: as(ann),
      verdict: "request_changes",
      note: "Needs changes",
      versionNumber: 1,
    });
    await settle();
    calls = [];
    const child = await db.run.create({ data: { agentId: writer } });
    await publishVersion(db, cipher, { documentId: id, markdown: "# Spec\n\nv2", via: "agent", runId: child.id });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: revised on Pricing (version 2).");
    const revised = (await eventsOf(id)).find((e) => e.kind === "revised")!;
    expect(revised).toMatchObject({ actorRunId: child.id, actorPrincipalId: null, fromState: "changes_requested" });
    // A fix round's next version, still in review: the next step routes.
    calls = [];
    await publishVersion(db, cipher, { documentId: id, markdown: "# Spec\n\nv3", via: "agent", runId: child.id });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: updated on Pricing (version 3).");
    // A person's edit in review (the editor saves often) records and routes nothing.
    calls = [];
    await publishVersion(db, cipher, { documentId: id, markdown: "# Spec\n\nv4", via: "editor", createdById: ann.id });
    await settle();
    expect(calls).toHaveLength(0);
    expect((await eventsOf(id)).filter((e) => e.kind === "updated")).toHaveLength(1);
  });

  it("chooseOption routes once: the chosen option, the rejected ones, and the person's note", async () => {
    install();
    const setId = await nativeSet(`Choice ${s}`);
    const a = await doc({ setId, option: "a" });
    const b = await doc({ setId, option: "b" });
    await submit(a);
    await submit(b);
    await settle();
    calls = [];
    await chooseOption(db, cipher, {
      documentId: b,
      viewer: as(ann),
      versionNumber: 1,
      reject: [a],
      note: "Start with subscriptions.",
    });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: option chosen on Choice ${s} (version 1).`);
    expect(calls[0].task).toContain('Option "b" was chosen; a were rejected.');
    expect(calls[0].task).toContain('Note from Ann Lead: "Start with subscriptions."');
    expect(calls[0].documentIds.sort()).toEqual([a, b].sort());
    // The note is kept with the chosen option too, where the next agents read it.
    const approved = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: b, kind: "approved" } });
    expect(approved.note).toBe("Chose b: Start with subscriptions.");
  });

  it("a choice made while the project is parked routes on unpark exactly as it was made", async () => {
    install();
    const setId = await nativeSet(`Held choice ${s}`);
    const a = await doc({ setId, option: "a" });
    const b = await doc({ setId, option: "b" });
    await submit(a);
    await submit(b);
    await settle();
    const { projectId } = await db.stage.findUniqueOrThrow({ where: { setId } });
    await updateProject(db, cipher, { projectId, action: "park", who: owner.id });
    calls = [];
    await chooseOption(db, cipher, { documentId: b, viewer: as(ann), versionNumber: 1, reject: [a], note: "B." });
    await settle();
    expect(calls).toHaveLength(0);
    await updateProject(db, cipher, { projectId, action: "unpark", who: owner.id });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: option chosen on Held choice ${s} (version 1).`);
    expect(calls[0].task).toContain('Option "b" was chosen; a were rejected.');
    expect(calls[0].projectId).toBe(projectId);
    // Taken once: unparking again routes nothing more.
    await routeHeldActions(db, projectId);
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("a set a project's run made that is no stage routes in that project, never a second one, and waits while parked", async () => {
    install();
    const first = await doc({ title: "First" });
    await routed(first);
    await submit(first);
    await settle();
    const { projectId } = await db.stage.findUniqueOrThrow({ where: { currentDocumentId: first } });
    const routerRun = await db.run.create({ data: { agentId: router, projectId } });
    const looseSet = (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner.id,
          name: `Extra ${s}`,
          routerAgentId: router,
          createdByRunId: routerRun.id,
        },
      })
    ).id;
    const extra = await doc({ setId: looseSet, option: null, title: "Extra" });
    const projects = await db.project.count({ where: { ownerId: owner.id } });
    calls = [];
    await submit(extra);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].projectId).toBe(projectId);
    expect(await db.project.count({ where: { ownerId: owner.id } })).toBe(projects);
    // Parked: the set's action is held, not routed and not a new project.
    await updateProject(db, cipher, { projectId, action: "park", who: owner.id });
    await approve(extra);
    await settle();
    expect(calls).toHaveLength(1);
    expect(await db.project.count({ where: { ownerId: owner.id } })).toBe(projects);
    await updateProject(db, cipher, { projectId, action: "unpark", who: owner.id });
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].task).toContain("Review action: approved");
  });

  it("a router job queued behind a running router run waits while the project is parked, then starts on unpark", async () => {
    install();
    liveRuns = true;
    const id = await doc({ title: "Queued spec" });
    await routed(id);
    await submit(id);
    await settle();
    expect(calls).toHaveLength(1);
    const { projectId, setId } = await db.stage.findUniqueOrThrow({ where: { currentDocumentId: id } });
    // The next action queues behind the running router run (the document's set is the piece of work now).
    await approve(id);
    await settle();
    expect(calls).toHaveLength(1);
    expect(await db.reviewJob.count({ where: { setId: setId!, outcome: "queued" } })).toBe(1);
    await updateProject(db, cipher, { projectId, action: "park", who: owner.id });
    // The router run ends while parked: the queue drains nothing, the job keeps waiting.
    await db.run.updateMany({ where: { agentId: router, status: "running" }, data: { status: "succeeded" } });
    liveRuns = false;
    await drainQueuedRouting(db);
    await settle();
    expect(calls).toHaveLength(1);
    expect(await db.reviewJob.count({ where: { setId: setId!, outcome: "queued" } })).toBe(1);
    await updateProject(db, cipher, { projectId, action: "unpark", who: owner.id });
    await settle();
    expect(calls).toHaveLength(2);
    expect(await db.reviewJob.count({ where: { setId: setId!, outcome: "queued" } })).toBe(0);
  });

  it("archiving a set's documents routes once for the set, until another kind of action happens", async () => {
    install();
    const setId = await nativeSet(`Old ${s}`);
    const docs = await Promise.all([1, 2, 3].map((n) => doc({ setId, option: null, title: `Old ${n}` })));
    await settle();
    calls = [];
    for (const id of docs) await setArchived(db, { documentId: id, viewer: as(owner), archived: true });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: archived on");
    // An unarchive is another action: it routes, and the next archive routes again.
    calls = [];
    await setArchived(db, { documentId: docs[0], viewer: as(owner), archived: false });
    await settle();
    expect(calls).toHaveLength(1);
    calls = [];
    await setArchived(db, { documentId: docs[0], viewer: as(owner), archived: true });
    await settle();
    expect(calls).toHaveLength(1);
  });

  it("one router run at a time per set: actions meanwhile queue, and the next run takes them all at once", async () => {
    install();
    liveRuns = true;
    const setId = await nativeSet(`Flows ${s}`);
    const flows = await Promise.all([1, 2, 3, 4].map((n) => doc({ setId, option: null, title: `Flow ${n}` })));
    // Submitted together: only one router run starts; the rest wait for it.
    await Promise.all(flows.map((id) => submit(id)));
    await settle();
    expect(calls).toHaveLength(1);
    const jobs = await db.reviewJob.findMany({ where: { setId }, orderBy: { createdAt: "asc" } });
    expect(jobs.map((j) => j.outcome).sort()).toEqual(["queued", "queued", "queued", "started"]);
    // Nothing starts while that run is running.
    expect(await drainQueuedRouting(db)).toBe(0);
    // Its end: the leader's drain starts ONE router run for the three waiting actions.
    const first = jobs.find((j) => j.outcome === "started")!;
    await db.run.update({ where: { id: first.routerRunId! }, data: { status: "succeeded" } });
    calls = [];
    expect(await drainQueuedRouting(db)).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toMatch(/^3 review actions happened on this work while your previous run was working/);
    expect(calls[0].task.match(/--- Action \d of 3 ---/g)).toHaveLength(3);
    expect(calls[0].task.match(/Read the documents and decide/g)).toHaveLength(1);
    expect(new Set(calls[0].documentIds)).toEqual(new Set(flows));
    const after = await db.reviewJob.findMany({ where: { setId } });
    const lead = after.find((j) => j.id === calls[0].jobId)!;
    expect(lead.outcome).toBe("started");
    expect(after.filter((j) => j.outcome === "combined").every((j) => j.combinedIntoId === lead.id)).toBe(true);
    expect(after.filter((j) => j.outcome === "combined")).toHaveLength(2);
    // A later action while the combined run runs queues again.
    calls = [];
    await reviewDocument(db, cipher, { documentId: flows[0], viewer: as(ann), verdict: "approve", versionNumber: 1 });
    await settle();
    expect(calls).toHaveLength(0);
    expect(await db.reviewJob.count({ where: { setId, outcome: "queued" } })).toBe(1);
  });

  it("a work linked to an issue starts its router with that issue; unlinked work starts with none (rule 4)", async () => {
    install();
    const item = await db.workItem.create({
      data: { provider: "jira", key: `RR${s.toUpperCase()}-1`, scopeKey: `RR${s.toUpperCase()}` },
    });
    workItems.push(item.id);
    const setId = await nativeSet(`Linked ${s}`);
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "run" } });
    const inSet = await doc({ setId, option: null });
    const loose = await doc();
    await routed(loose);
    const own = await doc();
    await routed(own);
    await db.workIssueLink.create({ data: { workItemId: item.id, documentId: own, source: "person" } });
    await submit(inSet);
    await submit(loose);
    await submit(own);
    await settle();
    expect(calls).toHaveLength(3);
    const byDoc = (id: string) => calls.find((c) => c.documentIds.includes(id))!;
    expect(byDoc(inSet).workItemId).toBe(item.id);
    expect(byDoc(loose).workItemId ?? null).toBeNull();
    expect(byDoc(own).workItemId).toBe(item.id);
  });

  it("the composed start records a routed attribution on the router run, which counts its spend; none without an issue", async () => {
    const executor = { async start() {}, async stop() {} };
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: reviewRouterStarter({ db, executor: () => executor, cipher }),
        track: (work) => void pending.push(work),
      }),
    );
    const item = await db.workItem.create({
      data: { provider: "jira", key: `RR${s.toUpperCase()}-2`, scopeKey: `RR${s.toUpperCase()}`, title: "kept" },
    });
    workItems.push(item.id);
    const setId = await nativeSet(`Attributed ${s}`);
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "run" } });
    const id = await doc({ setId, option: null });
    await submit(id);
    const plain = await doc();
    await routed(plain);
    await submit(plain);
    await settle();
    const runOf = async (docId: string) => {
      const grant = await db.runDocumentGrant.findFirstOrThrow({ where: { documentId: docId } });
      return grant.runId;
    };
    const attributions = await db.runAttribution.findMany({ where: { runId: await runOf(id) } });
    expect(attributions.map((a) => [a.workItemId, a.source])).toEqual([[item.id, "routed"]]);
    expect(await db.runAttribution.count({ where: { runId: await runOf(plain) } })).toBe(0);
    // The key-only intent leaves the stored WorkItem's fields alone.
    expect((await db.workItem.findUniqueOrThrow({ where: { id: item.id } })).title).toBe("kept");
  });

  it("queued actions drained into one router run carry the work's issue", async () => {
    install();
    liveRuns = true;
    const item = await db.workItem.create({
      data: { provider: "jira", key: `RR${s.toUpperCase()}-3`, scopeKey: `RR${s.toUpperCase()}` },
    });
    workItems.push(item.id);
    const setId = await nativeSet(`Queued ${s}`);
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "run" } });
    const flows = await Promise.all([1, 2].map((n) => doc({ setId, option: null, title: `Q ${n}` })));
    await Promise.all(flows.map((id) => submit(id)));
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].workItemId).toBe(item.id);
    const first = await db.reviewJob.findFirstOrThrow({ where: { setId, outcome: "started" } });
    await db.run.update({ where: { id: first.routerRunId! }, data: { status: "succeeded" } });
    calls = [];
    expect(await drainQueuedRouting(db)).toBe(1);
    expect(calls[0].workItemId).toBe(item.id);
  });

  it("a reservation left starting past its TTL is settled: started if its run exists, route_failed if not", async () => {
    install();
    const id = await doc();
    const event = () =>
      db.documentReviewEvent.create({
        data: { documentId: id, kind: "approved", fromState: "in_review", toState: "approved", versionNumber: 1 },
      });
    const run = await db.run.create({ data: { agentId: router } });
    const ran = await db.reviewJob.create({
      data: {
        reviewEventId: (await event()).id,
        documentId: id,
        routerAgentId: router,
        routerRunId: run.id,
        outcome: "starting",
      },
    });
    const lost = await db.reviewJob.create({
      data: { reviewEventId: (await event()).id, documentId: id, routerAgentId: router, outcome: "starting" },
    });
    const rider = await db.reviewJob.create({
      data: {
        reviewEventId: (await event()).id,
        documentId: id,
        routerAgentId: router,
        outcome: "combined",
        combinedIntoId: lost.id,
      },
    });
    const fresh = await db.reviewJob.create({
      data: { reviewEventId: (await event()).id, documentId: id, routerAgentId: router, outcome: "starting" },
    });
    await db.$executeRaw`UPDATE "ReviewJob" SET "updatedAt" = now() - interval '10 minutes' WHERE "id" IN (${ran.id}, ${lost.id})`;
    await drainQueuedRouting(db);
    const outcome = async (jobId: string) => (await db.reviewJob.findUniqueOrThrow({ where: { id: jobId } })).outcome;
    expect(await outcome(ran.id)).toBe("started");
    expect(await outcome(lost.id)).toBe("route_failed");
    expect(await outcome(rider.id)).toBe("route_failed");
    // A reservation inside its TTL is still starting.
    expect(await outcome(fresh.id)).toBe("starting");
  });

  it("an agent's own action under a router run continues that job (rootJobId)", async () => {
    install();
    const first = await doc();
    await routed(first);
    await submit(first);
    await settle();
    const job1 = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job1.rootJobId).toBeNull();
    const child = await db.run.create({ data: { agentId: writer, parentRunId: job1.routerRunId! } });
    const second = await doc();
    await routed(second);
    await submitForReview(db, cipher, {
      documentId: second,
      viewer: { kind: "agent", agentId: writer, runId: child.id },
      reviewers: [ann.id],
    });
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1].task).toContain("By: an agent.");
    const job2 = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[1].jobId } });
    expect(job2.rootJobId).toBe(job1.id);
    // The router run is visible to the person whose job it continues.
    expect(job2.startedById).toBe(owner.id);
    expect(calls[1].triggeredById).toBe(owner.id);
  });

  it("every other kind of action routes once", async () => {
    install();
    const id = await doc({ title: "Kinds" });
    await routed(id);
    const seen: string[] = [];
    const step = async (act: () => Promise<unknown>, kind: string, on = "Kinds") => {
      const before = calls.length;
      await act();
      await settle();
      expect(calls.length - before, kind).toBe(1);
      expect(calls.at(-1)!.task).toContain(`Review action: ${kind.replace(/_/g, " ")} on ${on} `);
      seen.push(kind);
    };
    await step(() => submit(id), "submitted");
    // The owner names themself final approver: in a set (the document's own, made at its first routed action) only the
    // final approver approves without waiting.
    await step(
      () =>
        submitForReview(db, cipher, {
          documentId: id,
          viewer: as(owner),
          reviewers: [ann.id, owner.id],
          finalApproverId: owner.id,
        }),
      "reviewers_changed",
    );
    await step(
      () => forceApprove(db, cipher, { documentId: id, viewer: as(owner), note: "ship it" }),
      "force_approved",
    );
    // The router moved on from it (as addStageForRunSet records): its owner may reopen it for review.
    await db.stage.update({ where: { currentDocumentId: id }, data: { outcome: "moved_on" } });
    await step(() => reopenDocument(db, cipher, { documentId: id, viewer: as(owner) }), "reopened");
    // Changes are asked on the reopened version: once asked, the final approver may no longer approve without waiting
    // (docs/states.md, Changes asked), so this comes after the approval without waiting.
    await step(
      () =>
        reviewDocument(db, cipher, {
          documentId: id,
          viewer: as(ann),
          verdict: "request_changes",
          note: "Needs changes",
          versionNumber: 2,
        }),
      "changes_requested",
    );
    // The document is now its project's stage's current document, which is never archived (spec section 8); a
    // document of a routed set is archived and unarchived as on main, and each routes once.
    const kept = await nativeSet(`Archive ${s}`);
    const member = await doc({ setId: kept, option: null, title: "Kinds" });
    await step(() => setArchived(db, { documentId: member, viewer: as(owner), archived: true }), "archived");
    await step(() => setArchived(db, { documentId: member, viewer: as(owner), archived: false }), "unarchived");
    await expect(setArchived(db, { documentId: id, viewer: as(owner), archived: true })).rejects.toThrow(
      "document_archive_blocked",
    );
    // A reject is an action on a set's document: it routes as that action on the set.
    const setId = await nativeSet(`Reject ${s}`);
    const a = await doc({ setId, option: "a", title: "Kinds" });
    await doc({ setId, option: "b" });
    await submit(a);
    await settle();
    await step(
      () => rejectDocument(db, cipher, { documentId: a, viewer: as(owner), note: "no" }),
      "rejected",
      `Reject ${s}`,
    );
    expect(seen).toHaveLength(8);
  });

  it("the note in the task is the stored one, redacted against the document agent's secret values", async () => {
    install();
    const id = await doc();
    await routed(id);
    await submit(id, `token ${SECRET} inside`);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).not.toContain(SECRET);
    expect(calls[0].task).toContain("[REDACTED]");
  });

  it("a refused start records the refusal on the job; the review action still succeeds", async () => {
    install();
    refuse = "run_refused";
    const id = await doc();
    await routed(id);
    const view = await submit(id);
    expect(view.state).toBe("in_review");
    await settle();
    expect(calls).toHaveLength(1);
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job).toMatchObject({ outcome: "run_refused", routerRunId: null });
  });

  const installPlanHook = () =>
    setPlanReviewHook(
      createPlanReviewHook({
        postIssueNotice: async () => {},
        startTicket: async () => ({ refused: "unused" }),
        mentionHandle: async () => null,
        secretValues: async () => [],
        track: (work) => void pending.push(work),
      }),
    );
  let planNumber = 700 + Math.floor(Math.random() * 1000);
  /** plan.md approved, c.md and d.md submitted to Ann; the plan's shared set carries the router. */
  const planFixture = async (onApproved: "build" | "notify") => {
    const plannerId = await agent({
      kind: "coding",
      codingProfile: {
        create: {
          repository: `o/rr-${s}`,
          protectedPaths: [],
          planDocument: {
            store: "wardby",
            onApproved,
            ...(onApproved === "build" ? { builderAgentId: writer } : {}),
          },
        },
      },
    });
    const number = ++planNumber;
    const fixture = await createPlanSetFixture(db, {
      plannerId,
      ownerId: owner.id,
      repository: `o/rr-${s}`,
      number,
      documents: [
        { path: "plan.md", content: "# Plan\n", version: 1 },
        { path: "c.md", content: "c", version: 1, reviewState: "draft" },
        { path: "d.md", content: "d", version: 1, reviewState: "draft" },
      ],
    });
    const setId = (
      await db.documentSet.create({ data: { agentId: plannerId, ownerId: owner.id, routerAgentId: router } })
    ).id;
    await db.planSet.update({ where: { id: fixture.planSetId }, data: { setId } });
    await db.document.updateMany({ where: { planSetId: fixture.planSetId }, data: { setId } });
    const [c, d] = [fixture.documentIds["c.md"], fixture.documentIds["d.md"]];
    await submit(c);
    await submit(d);
    await settle();
    calls = [];
    return { number, c, d, planSetId: fixture.planSetId, plannerId };
  };

  it("a plan set routes the approval its plan hook claimed; a build planner's task says the builder started", async () => {
    install();
    installPlanHook();
    const { number, c, d } = await planFixture("build");
    await approve(c);
    await settle();
    expect(calls).toEqual([]);
    await approve(d);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: approved on Plan ${number} (version 1).`);
    expect(calls[0].task).toContain("The builder for this plan was already started.");
    expect(calls[0].documentIds).toHaveLength(3);
  });

  it("a completing force approval on a build plan says the builder started; a notify plan never does", async () => {
    install();
    installPlanHook();
    const build = await planFixture("build");
    await approve(build.c);
    // In a set, approving without waiting is the final approver's (the owner here).
    await db.document.update({ where: { id: build.d }, data: { finalApproverId: owner.id } });
    await forceApprove(db, cipher, { documentId: build.d, viewer: as(owner), note: "go" });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: force approved on Plan ${build.number}`);
    expect(calls[0].task).toContain("The builder for this plan was already started.");
    calls = [];
    const notify = await planFixture("notify");
    await approve(notify.c);
    await approve(notify.d);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain(`Review action: approved on Plan ${notify.number}`);
    expect(calls[0].task).not.toContain("builder");
  });

  it("an extra approval on an already-approved plan set starts no second job", async () => {
    install();
    installPlanHook();
    const { c, d } = await planFixture("notify");
    await approve(c);
    await approve(d);
    await settle();
    expect(calls).toHaveLength(1);
    // Another approved event on a document of the approved set: the plan hook claims nothing, so nothing routes.
    const extra = await db.documentReviewEvent.create({
      data: {
        documentId: d,
        actorPrincipalId: owner.id,
        kind: "approved",
        fromState: "approved",
        toState: "approved",
        versionNumber: 1,
      },
    });
    await runReviewHooks(db, { documentId: d, eventIds: [extra.id], actorId: owner.id });
    await settle();
    expect(calls).toHaveLength(1);
    expect(await db.reviewJob.count({ where: { reviewEventId: extra.id } })).toBe(0);
  });

  it("a plan's option labels and paths are redacted against the planner's secret values in the task", async () => {
    install();
    installPlanHook();
    const { c, d, plannerId } = await planFixture("notify");
    await attachSecret(plannerId, `RR_KEY_${s}`, owner.id, db);
    // Older rows: labels copied raw from the plan path, before publish redacted them.
    await db.document.update({ where: { id: c }, data: { option: `c-${SECRET}`, planPath: `c-${SECRET}.md` } });
    await db.document.update({ where: { id: d }, data: { option: null, planPath: `d-${SECRET}.md` } });
    await chooseOption(db, cipher, { documentId: c, viewer: as(ann), versionNumber: 1, reject: [d] });
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain('Option "c-[REDACTED]" was chosen; d-[REDACTED].md were rejected.');
    expect(calls[0].task).toContain(`${c} (c-[REDACTED],`);
    expect(calls[0].task).toContain(`${d} (d-[REDACTED].md,`);
    expect(calls[0].task).not.toContain(SECRET);
  });

  it("loading the planner's secret values failing starts nothing and records route_failed", async () => {
    install();
    installPlanHook();
    const { c, d } = await planFixture("notify");
    secretValues = async () => {
      throw new Error("secrets unavailable");
    };
    await chooseOption(db, cipher, { documentId: c, viewer: as(ann), versionNumber: 1, reject: [d] });
    await settle();
    expect(calls).toEqual([]);
    const event = (await eventsOf(c)).find((e) => e.kind === "approved")!;
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: event.id } });
    expect(job).toMatchObject({ outcome: "route_failed", routerRunId: null });
  });

  it("a start that throws leaves the job with outcome route_failed; the action still succeeds", async () => {
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: async (input) => {
          calls.push(input);
          throw new Error("boom");
        },
        track: (work) => void pending.push(work),
      }),
    );
    const id = await doc();
    await routed(id);
    expect((await submit(id)).state).toBe("in_review");
    await settle();
    expect(calls).toHaveLength(1);
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job).toMatchObject({ outcome: "route_failed", routerRunId: null });
  });

  it("the composed start with a dispatch that throws leaves the job route_failed; the action still succeeds", async () => {
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: reviewRouterStarter({
          db,
          executor: () => ({ async start() {}, async stop() {} }),
          cipher,
          dispatch: async () => {
            throw new Error("boom");
          },
        }),
        track: (work) => void pending.push(work),
      }),
    );
    const id = await doc();
    await routed(id);
    expect((await submit(id)).state).toBe("in_review");
    await settle();
    const event = (await eventsOf(id))[0];
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: event.id } });
    expect(job).toMatchObject({ outcome: "route_failed", routerRunId: null });
  });

  it("the composed start (real dispatch) makes a review_action run with the task, its job link and grants", async () => {
    const started: string[] = [];
    const executor = {
      async start(runId: string) {
        started.push(runId);
      },
      async stop() {},
    };
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => secretValues(agentId),
        startRouter: reviewRouterStarter({ db, executor: () => executor, cipher }),
        track: (work) => void pending.push(work),
      }),
    );
    const id = await doc({ title: "Composed" });
    await routed(id);
    await submit(id);
    await settle();
    const event = (await eventsOf(id))[0];
    const job = await db.reviewJob.findUniqueOrThrow({ where: { reviewEventId: event.id } });
    expect(job.outcome).toBe("started");
    const run = await db.run.findUniqueOrThrow({ where: { id: job.routerRunId! } });
    expect(run).toMatchObject({ agentId: router, trigger: "review_action", triggeredById: owner.id });
    expect(run.taskOverride).toContain("Review action: submitted on Composed (version 1).");
    expect(started).toEqual([run.id]);
    const grants = await db.runDocumentGrant.findMany({ where: { runId: run.id } });
    expect(grants.map((g) => g.documentId)).toEqual([id]);
    // Not a router any more by the time it starts: refused, no run.
    const other = await doc();
    await routed(other);
    await db.agent.update({ where: { id: router }, data: { router: false } });
    try {
      const startRouter = reviewRouterStarter({ db, executor: () => executor, cipher });
      const job2 = await db.reviewJob.create({ data: { reviewEventId: `rr-${s}-x`, routerAgentId: router } });
      expect(
        await startRouter({
          routerAgentId: router,
          task: "t",
          triggeredById: null,
          jobId: job2.id,
          documentIds: [other],
        }),
      ).toEqual({ refused: "review_router_invalid" });
      expect(await db.runDocumentGrant.count({ where: { documentId: other } })).toBe(0);
    } finally {
      await db.agent.update({ where: { id: router }, data: { router: true } });
    }
  });

  /** A planner run under `parentRunId` whose stored output is the given plan files (as a coding run stores them). */
  async function plannerRun(plannerId: string, parentRunId: string, paths: string[], number?: number, revision = "") {
    const run = await db.run.create({
      data: { agentId: plannerId, status: "succeeded", trigger: "manual", parentRunId },
    });
    await db.codingRun.create({
      data: {
        runId: run.id,
        task: "t",
        repository: `o/rr-${s}`,
        baseRef: "main",
        headRef: `wardby/run-${run.id}`,
        provider: "codex",
        model: "m",
        timeoutSec: 60,
        protectedPaths: [],
        budgetReservedUsd: 0.1,
        collectPlanFiles: true,
        planNumber: number ?? ++planNumber,
        issueProvider: "github",
        issueKey: `o/rr-${s}#${planNumber}`,
        planFilesStatus: "stored",
      },
    });
    await db.codingRunPlanFile.createMany({
      data: paths.map((path) => ({ runId: run.id, direction: "output", path, content: `# ${path}\n${revision}` })),
    });
    return run.id;
  }

  it("a plan published under a router's job routes once, continuing that job (no new person's job)", async () => {
    install();
    const plannerId = await agent({
      kind: "coding",
      codingProfile: {
        create: {
          repository: `o/rr-${s}`,
          protectedPaths: [],
          planDocument: { store: "wardby", reviewers: [owner.id], onApproved: "notify" },
        },
      },
    });
    const routerRun = await db.run.create({ data: { agentId: router, status: "running", trigger: "review_action" } });
    const root = await db.reviewJob.create({
      data: {
        reviewEventId: `rr-root-${randomUUID()}`,
        routerAgentId: router,
        routerRunId: routerRun.id,
        startedById: ann.id,
        outcome: "started",
      },
    });
    const runId = await plannerRun(plannerId, routerRun.id, ["plan.md", "api.md", "ui.md"]);
    const published = await publishPlanFromRun(db, { cipher, origin: null }, runId);
    expect(published && "documents" in published ? published.documents : []).toHaveLength(3);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].routerAgentId).toBe(router);
    expect(calls[0].documentIds).toHaveLength(3);
    const job = await db.reviewJob.findUniqueOrThrow({ where: { id: calls[0].jobId } });
    expect(job.rootJobId).toBe(root.id);
    // The job's person, not the plan's owner, and the root counted the start.
    expect(job.startedById).toBe(ann.id);
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: root.id } })).startsUsed).toBe(1);
    const jobs = await db.reviewJob.findMany({ where: { routerAgentId: router, createdAt: { gte: root.createdAt } } });
    expect(jobs.filter((j) => j.rootJobId === null).map((j) => j.id)).toEqual([root.id]);
  });

  it("a plan republished after changes were requested routes its revision once", async () => {
    install();
    const plannerId = await agent({
      kind: "coding",
      reviewRouterId: router,
      codingProfile: {
        create: {
          repository: `o/rr-${s}`,
          protectedPaths: [],
          planDocument: { store: "wardby", reviewers: [owner.id], onApproved: "notify" },
        },
      },
    });
    const top = await db.run.create({ data: { agentId: plannerId, status: "succeeded", trigger: "manual" } });
    const first = await plannerRun(plannerId, top.id, ["plan.md", "api.md"]);
    const number = (await db.codingRun.findUniqueOrThrow({ where: { runId: first } })).planNumber!;
    await publishPlanFromRun(db, { cipher, origin: null }, first);
    await settle();
    expect(calls).toHaveLength(1);
    const api = await db.document.findFirstOrThrow({ where: { planSet: { agentId: plannerId }, planPath: "api.md" } });
    await reviewDocument(db, cipher, {
      documentId: api.id,
      viewer: as(owner),
      verdict: "request_changes",
      note: "Needs changes",
      versionNumber: 1,
    });
    await settle();
    calls = [];
    const second = await plannerRun(plannerId, top.id, ["plan.md", "api.md"], number, "revised\n");
    await publishPlanFromRun(db, { cipher, origin: null }, second);
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: revised on Plan");
  });

  it("agent-made review actions inside one job stop at the router's maxStartsPerDecision", async () => {
    install();
    const limited = await agent({ router: true, description: "limited", maxStartsPerDecision: 2 });
    const routedDoc = async () => {
      const id = await doc();
      await db.document.update({ where: { id }, data: { routerAgentId: limited } });
      return id;
    };
    await submit(await routedDoc());
    await settle();
    expect(calls).toHaveLength(1);
    const rootJobId = calls[0].jobId;
    // Each router run's child submits another routed document: every such run continues the job.
    for (let i = 0; i < 3; i++) {
      const parent = (await db.reviewJob.findUniqueOrThrow({ where: { id: calls.at(-1)!.jobId } })).routerRunId!;
      const child = await db.run.create({ data: { agentId: writer, parentRunId: parent } });
      await submitForReview(db, cipher, {
        documentId: await routedDoc(),
        viewer: { kind: "agent", agentId: writer, runId: child.id },
        reviewers: [ann.id],
      });
      await settle();
    }
    expect(calls).toHaveLength(3);
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: rootJobId } })).startsUsed).toBe(2);
    const stopped = await db.reviewJob.findMany({ where: { rootJobId, outcome: "review_route_limit" } });
    expect(stopped).toHaveLength(1);
    expect(stopped[0].routerRunId).toBeNull();
  });

  it("a router its owner revoked execute on is no longer reached: the writer's reviewRouter and a document's routerAgentId", async () => {
    install();
    const bobRouter = await agent({ router: true, description: "bob routes", ownerId: bob.id });
    const grant = await db.resourceGrant.create({
      data: {
        resourceType: "agent",
        resourceId: bobRouter,
        granteeKind: "principal",
        granteePrincipalId: owner.id,
        granteeKey: `principal:${owner.id}`,
        level: "execute",
        grantedById: bob.id,
      },
    });
    const fallbackWriter = await agent({ reviewRouterId: bobRouter });
    const id = await doc({ agentId: fallbackWriter });
    await submit(id);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([bobRouter]);
    // Bob revokes: the writer's reviews no longer start Bob's router, and no job is claimed.
    await db.resourceGrant.delete({ where: { id: grant.id } });
    await approve(id);
    await settle();
    expect(calls).toHaveLength(1);
    const approved = (await eventsOf(id)).find((e) => e.kind === "approved")!;
    expect(await db.reviewJob.count({ where: { reviewEventId: approved.id } })).toBe(0);

    // A document's own router (as link_document sets it) needs execute too...
    const linked = await doc();
    await db.document.update({ where: { id: linked }, data: { routerAgentId: bobRouter } });
    await submit(linked);
    await settle();
    expect(calls).toHaveLength(1);
    // ...unless the router's own run tree wrote it (recorded at creation).
    const bobRun = await db.run.create({ data: { agentId: bobRouter } });
    const writerRun = await db.run.create({ data: { agentId: writer, parentRunId: bobRun.id } });
    const fromTree = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: "From the tree",
        markdown: "# t",
        agentId: writer,
        runId: writerRun.id,
      })
    ).id;
    expect((await db.document.findUniqueOrThrow({ where: { id: fromTree } })).routerAgentId).toBe(bobRouter);
    await submit(fromTree);
    await settle();
    expect(calls.map((c) => c.routerAgentId)).toEqual([bobRouter, bobRouter]);
  });

  it("a router the owner's team owns starts for the owner's document, until the owner leaves the team", async () => {
    install();
    const admin = { principalId: bob.id, roles: new Set(["admin"]) };
    const team = await createTeam(db, admin, { name: `rr-team-${s}` });
    try {
      await addMember(db, admin, team.id, owner.id);
      const teamRouter = await agent({ router: true, description: "team routes", ownerId: team.principalId });
      const id = await doc();
      await db.document.update({ where: { id }, data: { routerAgentId: teamRouter } });
      await submit(id);
      await settle();
      expect(calls.map((c) => c.routerAgentId)).toEqual([teamRouter]);
      // Removed from the team: the next action on the document starts nothing, and no job is claimed.
      await removeMember(db, admin, team.id, owner.id);
      await approve(id);
      await settle();
      expect(calls).toHaveLength(1);
      const approved = (await eventsOf(id)).find((e) => e.kind === "approved")!;
      expect(await db.reviewJob.count({ where: { reviewEventId: approved.id } })).toBe(0);
    } finally {
      // The router itself is cleaned up with the other agents; the team (and its principal) goes now.
      await db.teamMember.deleteMany({ where: { teamId: team.id } });
      await db.agent.updateMany({ where: { ownerId: team.principalId }, data: { ownerId: null } });
      await db.principal.delete({ where: { id: team.principalId } });
    }
  });
});
