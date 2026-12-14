/**
 * A small world for the state scenarios, against real PostgreSQL: an owner (Dana), two reviewers (Lee, Priya), a
 * writer agent and a router agent. Each method is one real event, driven through the same core functions the app
 * uses. Projects, stages and stage outcomes are never written here: the real review router hook (with a start that
 * records a router run instead of running one) makes the project at the first routed action, a set a run inside the
 * project makes becomes its next stage (ensureNamedSet, addStageForRunSet), the owner's actions go through
 * updateProject, and a project finishes through the scheduler leader's sweep (finishIdleProjects). Only the runs an
 * executor would write (a writer's run, a router run's end) are written directly.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "#prisma";
import { setReviewActionHook } from "../documents/review-hooks.js";
import {
  chooseOption,
  forceApprove,
  rejectDocument,
  reopenDocument,
  reviewDocument,
  setArchived,
  submitForReview,
} from "../documents/review.js";
import { createThread } from "../documents/comments.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { ensureNamedSet } from "../documents/sets.js";
import { createProject } from "../projects/create.js";
import { finishIdleProjects } from "../projects/finish.js";
import { clearAppliedUpdates } from "../projects/updates.js";
import { resolveStartStage } from "../projects/stage-brief.js";
import { updateProject } from "../projects/actions.js";
import { routerProjectDone, routerProjectWaiting } from "../projects/router-finish.js";
import { dismissStageUpdate } from "../projects/updates.js";
import { createReviewRouterHook, type StartRouter } from "../review-routing/hook.js";

const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

/**
 * A review action's serializable transaction can lose to another suite's writes when the database suites run in
 * parallel (a write conflict, nothing about this world): the person tries again, as the page would. Anything else
 * is the action's own answer.
 */
async function retryWriteConflict(act: () => Promise<unknown>): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await act();
      return;
    } catch (err) {
      const conflict = err instanceof Error && /write conflict or a deadlock/.test(err.message);
      if (!conflict || attempt >= 5) throw err;
    }
  }
}

export interface Person {
  id: string;
  name: string;
}

export interface Stage {
  label: string;
  /** The stage's set; for a document in no set, the document's id until a router takes it (then its new set). */
  setId: string;
  documentId: string;
  writerRunId: string;
  /** The agent that writes it (the viewer of its submit). */
  writerAgentId: string;
  version: number;
  reviewers: Person[];
  /** An options stage's option documents, by letter (the stage's `documentId` is its overview). */
  options: Record<string, string>;
  /**
   * The stage's shape: an options stage once it has options; a children stage has no set or document; "not_run" is a
   * router stage list entry the project has not run (no stored stage, no set: on the strip by its label only).
   */
  shape: "single" | "options" | "children" | "not_run";
  /** The stored `Stage` row, once the router has taken the work. */
  stageId: string | null;
  /** The chosen option's document, once the owner chose. */
  chosenDocumentId: string | null;
}

type RunStatus = "pending" | "running" | "failed" | "succeeded";

export class World {
  readonly suffix = randomUUID().slice(0, 8);
  readonly writer = `feature-writer-${this.suffix}`;
  readonly router = `feature-router-${this.suffix}`;
  /** A writer whose own router is the feature router: its documents in no set route there (lineage.ts). */
  readonly briefWriter = `brief-writer-${this.suffix}`;
  /** The router of the child projects (one per ticket), with no stage list. */
  readonly ticketRouter = `ticket-router-${this.suffix}`;
  owner!: Person;
  lee!: Person;
  priya!: Person;
  /** The router run deciding now (the newest one the hook started, or the hand-off's), while it runs. */
  private routerRunId: string | null = null;
  /** The project the router's first job created. */
  projectId: string | null = null;
  /** The child projects made for tickets (childProject), in order. */
  readonly children: string[] = [];
  /** The routing the hook started in the background for each action, awaited after it (settle). */
  private pending: Promise<void>[] = [];
  /** Every task the router hook started the router with, in order. */
  readonly routerTasks: string[] = [];
  /** Whether the real review router hook is installed (setUp's `routing`). */
  private routing = false;

  constructor(readonly db: PrismaClient) {}

  /**
   * `routing`: install the real review router hook (the scenarios). Other suites that borrow the world store their
   * stages themselves and route nothing.
   */
  async setUp(options: { routing?: boolean } = {}): Promise<void> {
    const person = async (name: string): Promise<Person> => {
      const p = await this.db.principal.create({
        data: {
          subject: `states-${name.toLowerCase()}-${this.suffix}`,
          profile: { create: { displayName: name, source: "self-hosted" } },
        },
      });
      return { id: p.id, name };
    };
    this.owner = await person("Dana");
    this.lee = await person("Lee");
    this.priya = await person("Priya");
    const base = { systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: this.owner.id };
    const documentTools = { access: "write", reviewers: [this.lee.id, this.priya.id] };
    await this.db.agent.create({ data: { ...base, id: this.router, name: this.router, router: true } });
    await this.db.agent.create({ data: { ...base, id: this.ticketRouter, name: this.ticketRouter, router: true } });
    await this.db.agent.create({
      data: { ...base, id: this.writer, name: this.writer, reviewRouterId: null, documentTools },
    });
    await this.db.agent.create({
      data: { ...base, id: this.briefWriter, name: this.briefWriter, reviewRouterId: this.router, documentTools },
    });
    this.routing = options.routing === true;
    if (!this.routing) return;
    // The real router hook. Its start records a router run working for the project, as the composed start does,
    // left running: the scenario says when the router's run ends.
    const startRouter: StartRouter = async (input) => {
      this.routerTasks.push(input.task);
      const run = await this.db.run.create({
        data: {
          agentId: input.routerAgentId,
          status: "running",
          trigger: "manual",
          projectId: input.projectId ?? null,
        },
      });
      return { runId: run.id };
    };
    setReviewActionHook(
      createReviewRouterHook({
        startRouter,
        secretValues: async () => [],
        track: (work) => void this.pending.push(work),
      }),
    );
  }

  async tearDown(): Promise<void> {
    setReviewActionHook(undefined);
    const agents = [this.writer, this.briefWriter, this.router, this.ticketRouter];
    const people = [this.owner, this.lee, this.priya].filter(Boolean).map((p) => p.id);
    await this.db.reviewJob.deleteMany({ where: { routerAgentId: { in: [this.router, this.ticketRouter] } } });
    if (this.owner) {
      await this.db.project.updateMany({ where: { ownerId: this.owner.id }, data: { parentProjectId: null } });
      await this.db.project.deleteMany({ where: { ownerId: this.owner.id } });
    }
    await this.db.runAttribution.deleteMany({ where: { workItem: { scopeKey: this.ticketScope } } });
    await this.db.workItem.deleteMany({ where: { scopeKey: this.ticketScope } });
    await this.db.document.deleteMany({ where: { ownerId: { in: people } } });
    await this.db.documentSet.deleteMany({ where: { OR: [{ agentId: { in: agents } }, { ownerId: { in: people } }] } });
    for (let i = 0; i < 4; i++) {
      await this.db.run.deleteMany({ where: { agentId: { in: agents }, childRuns: { none: {} } } });
    }
    await this.db.run.deleteMany({ where: { agentId: { in: agents } } });
    await this.db.agent.deleteMany({ where: { id: { in: agents } } });
    await this.db.principalProfile.deleteMany({ where: { principalId: { in: people } } });
    await this.db.principal.deleteMany({ where: { id: { in: people } } });
  }

  private async run(agentId: string, status: RunStatus, parentRunId: string | null = null): Promise<string> {
    const finished = status === "succeeded" || status === "failed";
    return (
      await this.db.run.create({
        data: { agentId, status, trigger: "manual", parentRunId, finishedAt: finished ? new Date() : null },
      })
    ).id;
  }

  private async finish(runId: string, status: "succeeded" | "failed" = "succeeded"): Promise<void> {
    await this.db.run.update({ where: { id: runId }, data: { status, finishedAt: new Date() } });
  }

  /** Awaits the routing the hook started in the background for every action so far. */
  private async settle(): Promise<void> {
    while (this.pending.length) await Promise.all(this.pending.splice(0));
  }

  /**
   * One routed action: the router's run deciding now ends first (it started nothing more), so the action reaches a
   * router that is free, as it would in time; then the action, its routing, and what it made: the stage's project and
   * stored stage, and the router run it started.
   */
  private async routed(stage: Stage, act: () => Promise<unknown>): Promise<void> {
    await this.routerEnds({ finishProjects: false });
    await retryWriteConflict(act);
    await this.settle();
    await this.pickUp(stage);
  }

  /** The stage's stored row and project, and the newest router run started for its set while it runs. */
  private async pickUp(stage: Stage): Promise<void> {
    const doc = await this.db.document.findUnique({ where: { id: stage.documentId }, select: { setId: true } });
    if (doc?.setId) stage.setId = doc.setId;
    const stored = await this.db.stage.findUnique({
      where: { setId: stage.setId },
      select: { id: true, projectId: true },
    });
    if (stored) {
      stage.stageId = stored.id;
      this.projectId ??= stored.projectId;
    }
    const job = await this.db.reviewJob.findFirst({
      where: { setId: stage.setId, routerRunId: { not: null } },
      orderBy: { createdAt: "desc" },
      select: { routerRunId: true },
    });
    const run = job?.routerRunId
      ? await this.db.run.findUnique({ where: { id: job.routerRunId }, select: { id: true, status: true } })
      : null;
    if (run?.status === "running") this.routerRunId = run.id;
  }

  /**
   * The writer starts a set's first document in a set of its own with the feature router (under the router's run
   * deciding now, if any). A loose set until a review action on it reaches the router; other suites store its stage
   * themselves.
   */
  async startStage(label: string, options: { router?: boolean } = {}): Promise<Stage> {
    const routerAgentId = options.router === false ? null : this.router;
    const setId = (
      await this.db.documentSet.create({
        data: { agentId: this.writer, ownerId: this.owner.id, routerAgentId, name: label },
        select: { id: true },
      })
    ).id;
    const writerRunId = await this.run(this.writer, "running", this.routerRunId);
    const doc = await createDocument(this.db, cipher, {
      ownerId: this.owner.id,
      title: label,
      markdown: `# ${label}\n`,
      agentId: this.writer,
      runId: writerRunId,
      setId,
    });
    return {
      label,
      setId,
      documentId: doc.id,
      writerRunId,
      writerAgentId: this.writer,
      version: 1,
      reviewers: [],
      options: {},
      shape: "single",
      stageId: null,
      chosenDocumentId: null,
    };
  }

  /**
   * The owner hands the work to the router before anything is written (request_work): the project exists from the
   * start (createProject, with no stage yet), and the router's run starts its writer, whose first set becomes the
   * first stage (routerWritesFirst).
   */
  async startFirstStage(label: string): Promise<Stage> {
    if (this.projectId) throw new Error("the project already started");
    this.projectId = (
      await createProject(this.db, { ownerId: this.owner.id, routerAgentId: this.router, triggerKind: "request" })
    ).projectId;
    return this.routerWritesFirst(label);
  }

  /**
   * An options stage, from the router's stage list (its Directions entry is an options stage): the writer writes an
   * overview and one document per option, in the same set and run; each option points to its overview through
   * createDocument's partOf (spec section 2), as doc_create and create_document do.
   */
  async startOptionsStage(label: string, letters: string[]): Promise<Stage> {
    await this.useStageList();
    const stage = await this.startFirstStage(label);
    const family = label.toLowerCase();
    for (const letter of letters) {
      const doc = await createDocument(this.db, cipher, {
        ownerId: this.owner.id,
        title: `${label} ${letter.toUpperCase()}`,
        markdown: `# ${label} ${letter.toUpperCase()}\n`,
        agentId: this.writer,
        runId: stage.writerRunId,
        setId: stage.setId,
        option: `${family}-${letter}`,
        partOfId: stage.documentId,
      });
      stage.options[letter] = doc.id;
    }
    stage.shape = "options";
    return stage;
  }

  /**
   * A document in no set: the brief writer (whose own router is the feature router) writes it in a run of its own.
   * Nothing is in a project until a review action on it reaches the router.
   */
  async writeLoneDocument(title: string): Promise<Stage> {
    const writerRunId = await this.run(this.briefWriter, "running");
    const doc = await createDocument(this.db, cipher, {
      ownerId: this.owner.id,
      title,
      markdown: `# ${title}\n`,
      agentId: this.briefWriter,
      runId: writerRunId,
    });
    return {
      label: title,
      setId: doc.id,
      documentId: doc.id,
      writerRunId,
      writerAgentId: this.briefWriter,
      version: 1,
      reviewers: [],
      options: {},
      shape: "single",
      stageId: null,
      chosenDocumentId: null,
    };
  }

  /** The owner writes a document themself, with no run: it is in no set and no project. */
  async writeOwnDocument(title: string): Promise<Stage> {
    const doc = await createDocument(this.db, cipher, { ownerId: this.owner.id, title, markdown: `# ${title}\n` });
    return {
      label: title,
      setId: doc.id,
      documentId: doc.id,
      // No run and no agent wrote it: the owner sends it for review themself (submitOwn).
      writerRunId: "",
      writerAgentId: "",
      version: 1,
      reviewers: [],
      options: {},
      shape: "single",
      stageId: null,
      chosenDocumentId: null,
    };
  }

  /**
   * The owner picks one option on the options stage (chooseOption stores the stage's `chosenDocumentId`); the others
   * read Not chosen from the stage, and nothing is rejected.
   */
  async choose(stage: Stage, letter: string): Promise<void> {
    const chosen = stage.options[letter];
    if (!chosen) throw new Error(`no option ${letter}`);
    await this.routed(stage, () =>
      chooseOption(this.db, cipher, {
        documentId: chosen,
        viewer: { kind: "principal", principalId: this.owner.id },
        versionNumber: 1,
        reject: [],
      }),
    );
    stage.chosenDocumentId = chosen;
  }

  /** The writer adds another document to the stage's set, in a run of its own; returned as a stage to act on it. */
  async addDocument(stage: Stage, title: string): Promise<Stage> {
    const writerRunId = await this.run(stage.writerAgentId, "running");
    const doc = await createDocument(this.db, cipher, {
      ownerId: this.owner.id,
      title,
      markdown: `# ${title}\n`,
      agentId: stage.writerAgentId,
      runId: writerRunId,
      setId: stage.setId,
    });
    await this.settle();
    return { ...stage, label: title, documentId: doc.id, writerRunId, version: 1, reviewers: [], options: {} };
  }

  /** One option of an options stage, as a stage of its own to read its document page (Not chosen, Archived). */
  option(stage: Stage, letter: string): Stage {
    const documentId = stage.options[letter];
    if (!documentId) throw new Error(`no option ${letter}`);
    return { ...stage, documentId, label: `${stage.label} ${letter.toUpperCase()}`, options: {} };
  }

  /** A router stage list entry the project has not run yet: on the Projects strip by its label. */
  notRun(label: string): Stage {
    return {
      label,
      setId: "",
      documentId: "",
      writerRunId: "",
      writerAgentId: "",
      version: 1,
      reviewers: [],
      options: {},
      shape: "not_run",
      stageId: null,
      chosenDocumentId: null,
    };
  }

  /** The owner archives (or unarchives) a document. */
  async archive(stage: Stage, archived = true): Promise<void> {
    await setArchived(this.db, {
      documentId: stage.documentId,
      viewer: { kind: "principal", principalId: this.owner.id },
      archived,
    });
  }

  /** The stage's writer run ends without sending the draft for review: no run is live on it. */
  async writerStops(stage: Stage): Promise<void> {
    await this.finish(stage.writerRunId, "succeeded");
  }

  /** The stage's writer run fails (the executor ends it as failed). */
  async writerFails(stage: Stage): Promise<void> {
    await this.finish(stage.writerRunId, "failed");
  }

  /** The owner stops the stage's project with a reason (spec sections 6 and 13): the project action Stop. */
  async stop(stage: Stage, reason: string): Promise<void> {
    const row = stage.stageId
      ? await this.db.stage.findUnique({ where: { id: stage.stageId }, select: { projectId: true } })
      : null;
    if (!row) throw new Error("the stage is in no project");
    await updateProject(this.db, cipher, { projectId: row.projectId, action: "stop", reason, who: this.owner.id });
  }

  /** The owner marks the project done while a stage is open (spec section 6): the project action Mark done. */
  async markProjectDone(): Promise<void> {
    if (!this.projectId) throw new Error("no project yet");
    await updateProject(this.db, cipher, { projectId: this.projectId, action: "mark_done", who: this.owner.id });
  }

  /** The owner parks the project until a date (spec section 5): the project action Park. */
  async park(until: Date): Promise<void> {
    if (!this.projectId) throw new Error("no project yet");
    await updateProject(this.db, cipher, { projectId: this.projectId, action: "park", until, who: this.owner.id });
  }

  /**
   * The park date passes: the stored date moves back by `days` (as the clock moving forward would make it), the
   * project still parked. Nothing restarts by itself.
   */
  async parkDatePasses(days: number): Promise<Date> {
    if (!this.projectId) throw new Error("no project yet");
    const until = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    await this.db.project.update({ where: { id: this.projectId }, data: { parkedUntil: until } });
    return until;
  }

  /**
   * The owner reopens a done or ended project (the project action Reopen), with an optional note for the router. A
   * done project that held nothing asks its router again: the router run that starts is the one deciding now.
   */
  async reopenProject(note?: string): Promise<void> {
    if (!this.projectId) throw new Error("no project yet");
    await updateProject(this.db, cipher, {
      projectId: this.projectId,
      action: "reopen",
      ...(note !== undefined ? { reason: note } : {}),
      who: this.owner.id,
    });
    await this.settle();
    await this.pickUpProjectRouterRun();
  }

  /** The router run deciding now: the project's newest running router run, if any. */
  private async pickUpProjectRouterRun(): Promise<void> {
    if (!this.projectId) return;
    const run = await this.db.run.findFirst({
      where: { projectId: this.projectId, agentId: this.router, status: "running" },
      orderBy: { startedAt: "desc" },
      select: { id: true },
    });
    if (run) this.routerRunId = run.id;
  }

  /** The router's finish (docs/states.md "How a router finishes"): implicit (the default) or explicit. */
  async setRouterFinish(finish: "implicit" | "explicit"): Promise<void> {
    await this.db.agent.update({ where: { id: this.router }, data: { routerFinish: finish } });
  }

  /** The router's run deciding now says what the project is waiting on (project_waiting). */
  async routerSaysWaiting(reason: string): Promise<void> {
    await this.settle();
    await this.pickUpProjectRouterRun();
    if (!this.routerRunId) throw new Error("no router run deciding now");
    await routerProjectWaiting(this.db, cipher, { runId: this.routerRunId, agentId: this.router, reason });
  }

  /** The router's run deciding now says the work is done (project_done). */
  async routerSaysDone(reason: string): Promise<void> {
    await this.settle();
    await this.pickUpProjectRouterRun();
    if (!this.routerRunId) throw new Error("no router run deciding now");
    await routerProjectDone(this.db, cipher, { runId: this.routerRunId, agentId: this.router, reason });
  }

  /** The owner reopens the stage's approved document for review (a new version, back in review). */
  async reopen(stage: Stage): Promise<void> {
    await this.routed(stage, () =>
      reopenDocument(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "principal", principalId: this.owner.id },
      }),
    );
    stage.version += 1;
  }

  /** The owner says a stage's Update marker is not needed. */
  async notNeeded(stage: Stage): Promise<void> {
    if (!stage.stageId) throw new Error("the stage is in no project");
    await dismissStageUpdate(this.db, { stageId: stage.stageId, who: this.owner.id });
  }

  /** The tracker project the scenario's tickets are in. */
  get ticketScope(): string {
    return `T${this.suffix.toUpperCase().replace(/[^A-Z]/g, "X")}`;
  }

  /** The router's stage list gains an entry at its end (a stage after the children stage, say). */
  async addStageListEntry(label: string, shape: "single" | "options" | "bundle"): Promise<void> {
    await this.db.agent.update({
      where: { id: this.router },
      data: { stages: [...World.STAGES, { label, shape, optional: false }] },
    });
  }

  /** The router uses its stage list from here on (spec section 2's example, World.STAGES). */
  async useStageList(): Promise<void> {
    await this.db.agent.update({ where: { id: this.router }, data: { stages: World.STAGES } });
  }

  /**
   * A ticket the stage's set created gets its own project (spec section 6): the ticket is recorded on the set as
   * `created_ticket`, as recordCreatedTicket does, and work linked to the ticket is handed to another router; the new
   * project takes the ticket as its issue and finds its parent from the created_ticket link (the real path,
   * createProject). Returns the child project's id.
   */
  async childProject(from: Stage): Promise<string> {
    const n = this.children.length + 1;
    const ticket = (
      await this.db.workItem.create({
        data: { provider: "jira", key: `${this.ticketScope}-${n}`, scopeKey: this.ticketScope },
        select: { id: true },
      })
    ).id;
    await this.db.workIssueLink.create({ data: { workItemId: ticket, setId: from.setId, source: "created_ticket" } });
    const setId = (
      await this.db.documentSet.create({
        data: { agentId: this.writer, ownerId: this.owner.id, name: `Ticket ${n}` },
        select: { id: true },
      })
    ).id;
    await this.db.workIssueLink.create({ data: { workItemId: ticket, setId, source: "run" } });
    const { projectId } = await createProject(this.db, {
      ownerId: this.owner.id,
      routerAgentId: this.ticketRouter,
      triggerKind: "request",
      setId,
    });
    this.children.push(projectId);
    return projectId;
  }

  /** The owner ends a child project: marks it done, or stops it (the project actions). */
  async endChild(index: number, action: "mark_done" | "stop"): Promise<void> {
    const projectId = this.children[index];
    if (!projectId) throw new Error(`no child project ${index}`);
    await updateProject(this.db, cipher, { projectId, action, who: this.owner.id });
  }

  /** The project's stored children stage (a stage with no set or document), once it was added. */
  async childrenStage(label: string): Promise<Stage> {
    if (!this.projectId) throw new Error("no project yet");
    const row = await this.db.stage.findFirst({
      where: { projectId: this.projectId, shape: "children" },
      select: { id: true, label: true },
    });
    if (!row || row.label !== label) throw new Error(`no children stage ${label}`);
    return {
      label,
      setId: "",
      documentId: "",
      writerRunId: "",
      writerAgentId: "",
      version: 1,
      reviewers: [],
      options: {},
      shape: "children",
      stageId: row.id,
      chosenDocumentId: null,
    };
  }

  /** The router's stage list for the scenarios that use one (spec section 2's example). */
  static readonly STAGES = [
    { label: "Directions", shape: "options", optional: false },
    { label: "Critique", shape: "single", optional: false },
    { label: "Plan", shape: "bundle", optional: false },
    { label: "Wait for tickets", shape: "children", optional: true },
  ];

  /**
   * The owner hands the work to the router to start at a later stage of its stage list (spec section 6), as
   * request_work with startAt does: the label is checked against the list and stored as the project's start stage.
   */
  async startAt(label: string): Promise<void> {
    if (this.projectId) throw new Error("the project already started");
    await this.useStageList();
    const startStage = await resolveStartStage(this.db, this.router, label);
    this.projectId = (
      await createProject(this.db, {
        ownerId: this.owner.id,
        routerAgentId: this.router,
        triggerKind: "request",
        startStage,
      })
    ).projectId;
  }

  /**
   * The router's run (the hand-off's) starts its writer, which makes the project's first set (named `name`) and writes
   * its first document: the set becomes a stage through the real path (ensureNamedSet, addStageForRunSet), so the
   * router's stage list decides which one.
   */
  async routerWritesFirst(name: string): Promise<Stage> {
    if (!this.projectId) throw new Error("no project yet");
    this.routerRunId = await this.run(this.router, "running");
    await this.db.run.update({ where: { id: this.routerRunId }, data: { projectId: this.projectId } });
    return this.writeUnderRouter(name);
  }

  /** The router's run deciding now starts its writer on the next set: it becomes the next stage (addStageForRunSet). */
  async routerStartsNext(name: string): Promise<Stage> {
    if (!this.routerRunId) throw new Error("no router run is deciding");
    return this.writeUnderRouter(name);
  }

  /** A Jira issue in the world's own scope (removed at tear-down), by key suffix. */
  private async issue(suffix: string): Promise<{ id: string; key: string }> {
    const key = `${this.ticketScope}-${suffix}`;
    const item = await this.db.workItem.create({
      data: { provider: "jira", key, scopeKey: this.ticketScope },
      select: { id: true },
    });
    return { id: item.id, key };
  }

  /** The project takes an issue of its own. Returns its key. */
  async projectIssue(suffix: string): Promise<string> {
    if (!this.projectId) throw new Error("no project yet");
    const item = await this.issue(suffix);
    await this.db.project.update({ where: { id: this.projectId }, data: { workItemId: item.id } });
    return item.key;
  }

  /**
   * As routerStartsNext, with the writer's run working on another issue (its attribution): its new set is linked to
   * that issue (linkCreatedWork), and joining the project, whose issue differs, marks the link pending (Issue to
   * confirm). Returns the stage and the set's issue key.
   */
  async routerStartsNextOnIssue(name: string, suffix: string): Promise<{ stage: Stage; key: string }> {
    if (!this.routerRunId) throw new Error("no router run is deciding");
    const item = await this.issue(suffix);
    return { stage: await this.writeUnderRouter(name, item.id), key: item.key };
  }

  private async writeUnderRouter(name: string, workItemId?: string): Promise<Stage> {
    const writerRunId = await this.run(this.writer, "running", this.routerRunId);
    if (workItemId)
      await this.db.runAttribution.create({ data: { runId: writerRunId, workItemId, source: "explicit" } });
    const setId = await ensureNamedSet(this.db, {
      agentId: this.writer,
      ownerId: this.owner.id,
      runId: writerRunId,
      name,
    });
    const doc = await createDocument(this.db, cipher, {
      ownerId: this.owner.id,
      title: name,
      markdown: `# ${name}\n`,
      agentId: this.writer,
      runId: writerRunId,
      setId,
    });
    const stored = await this.db.stage.findUniqueOrThrow({
      where: { setId },
      select: { id: true, label: true, shape: true },
    });
    return {
      label: stored.label,
      setId,
      documentId: doc.id,
      writerRunId,
      writerAgentId: this.writer,
      version: 1,
      reviewers: [],
      options: {},
      shape: stored.shape === "options" ? "options" : "single",
      stageId: stored.id,
      chosenDocumentId: null,
    };
  }

  /** The writer finishes and asks the reviewers; its run ends. */
  async submit(stage: Stage, reviewers: Person[], finalApprover?: Person): Promise<void> {
    await this.routed(stage, async () => {
      await submitForReview(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "agent", agentId: stage.writerAgentId, runId: stage.writerRunId },
        reviewers: reviewers.map((r) => r.id),
        ...(finalApprover ? { finalApproverId: finalApprover.id } : {}),
      });
      await this.finish(stage.writerRunId);
    });
    stage.reviewers = reviewers;
  }

  /** The owner sends a document they wrote themself for review. */
  async submitOwn(stage: Stage, reviewers: Person[], finalApprover?: Person): Promise<void> {
    await this.routed(stage, () =>
      submitForReview(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "principal", principalId: this.owner.id },
        reviewers: reviewers.map((r) => r.id),
        ...(finalApprover ? { finalApproverId: finalApprover.id } : {}),
      }),
    );
    stage.reviewers = reviewers;
  }

  async approve(stage: Stage, who: Person): Promise<void> {
    await this.routed(stage, () =>
      reviewDocument(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "principal", principalId: who.id },
        verdict: "approve",
        versionNumber: stage.version,
      }),
    );
  }

  /** The final approver approves without waiting for the other reviewers, with a note (`forceApprove`). */
  async forceApprove(stage: Stage, who: Person, note: string): Promise<void> {
    await this.routed(stage, () =>
      forceApprove(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "principal", principalId: who.id },
        note,
      }),
    );
  }

  /** A person rejects the stage's document with a note (`rejectDocument`): it goes back for a redo. */
  async reject(stage: Stage, who: Person, note: string): Promise<void> {
    await this.routed(stage, () =>
      rejectDocument(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "principal", principalId: who.id },
        note,
      }),
    );
  }

  async requestChanges(stage: Stage, who: Person): Promise<void> {
    await this.routed(stage, () =>
      reviewDocument(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "principal", principalId: who.id },
        verdict: "request_changes",
        versionNumber: stage.version,
        note: "One more pass, please.",
      }),
    );
  }

  /** A person opens `n` comment threads on the stage's current version (the real comments path). */
  async comment(stage: Stage, who: Person, n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      await createThread(this.db, cipher, {
        documentId: stage.documentId,
        viewer: { kind: "principal", principalId: who.id },
        anchor: { type: "text", quote: stage.label, prefix: "# ", suffix: "" },
        body: `Note ${i + 1}`,
      });
    }
  }

  /** The router's run starts its writer on the stage's next version; the router's run ends, the writer carries on. */
  async startRevision(stage: Stage): Promise<void> {
    if (!this.routerRunId) throw new Error("no router run is deciding");
    const runId = await this.run(stage.writerAgentId, "running", this.routerRunId);
    await this.routerEnds({ finishProjects: false });
    await this.settle();
    stage.writerRunId = runId;
  }

  /**
   * The router's run deciding starts an agent on a later stage to bring it up to date with the earlier stage's new
   * version: the stage's writer agent, under the router's run. The stage's earlier writer run, if live, ends first.
   */
  async routerUpdates(stage: Stage): Promise<void> {
    if (!this.routerRunId) throw new Error("no router run is deciding");
    await this.finish(stage.writerRunId);
    stage.writerRunId = await this.run(stage.writerAgentId, "running", this.routerRunId);
    await this.settle();
  }

  /**
   * The agent updating a later stage writes its next version and finishes; the router's run deciding ends, then the
   * leader's sweep runs.
   */
  async updateDone(stage: Stage): Promise<void> {
    await this.updateWritten(stage);
    if (this.projectId) {
      await finishIdleProjects(this.db, { projectIds: [this.projectId] });
      await clearAppliedUpdates(this.db, { projectIds: [this.projectId] });
    }
  }

  /**
   * The agent updating a later stage writes its next version and finishes, and the router's run ends, before the
   * leader's sweep runs.
   */
  async updateWritten(stage: Stage): Promise<void> {
    await publishVersion(this.db, cipher, {
      documentId: stage.documentId,
      markdown: `# ${stage.label}\n\nUpdated.\n`,
      via: "agent",
      runId: stage.writerRunId,
    });
    await this.settle();
    stage.version += 1;
    await this.finish(stage.writerRunId);
    await this.routerEnds({ finishProjects: false });
  }

  /** The agent updating a later stage finishes without writing anything; the router's run ends, the sweep runs. */
  async updateEndsWithoutWriting(stage: Stage): Promise<void> {
    await this.finish(stage.writerRunId);
    await this.routerEnds();
  }

  /** The owner writes the stage's next version on the page (a person's revision, answering the changes asked). */
  async ownerRevises(stage: Stage): Promise<void> {
    await publishVersion(this.db, cipher, {
      documentId: stage.documentId,
      markdown: `# ${stage.label}\n\nRevised by hand.\n`,
      via: "editor",
      createdById: this.owner.id,
    });
    await this.settle();
    stage.version += 1;
  }

  /** The revising writer publishes the next version (its run still live: it sends it for review next). */
  async publishRevision(stage: Stage): Promise<void> {
    await publishVersion(this.db, cipher, {
      documentId: stage.documentId,
      markdown: `# ${stage.label}\n\nRevised.\n`,
      via: "agent",
      runId: stage.writerRunId,
    });
    await this.settle();
    stage.version += 1;
  }

  /**
   * The router's run picks the revision up: its writer writes the stage's next version, answering the changes asked
   * (a `revised` event), and its run ends.
   */
  async revise(stage: Stage): Promise<void> {
    if (!this.routerRunId) throw new Error("no router run is deciding");
    const runId = await this.run(stage.writerAgentId, "running", this.routerRunId);
    // The router's run ends once it has started the writer; the writer carries on.
    await this.routerEnds({ finishProjects: false });
    await publishVersion(this.db, cipher, {
      documentId: stage.documentId,
      markdown: `# ${stage.label}\n\nRevised.\n`,
      via: "agent",
      runId,
    });
    await this.settle();
    await this.finish(runId);
    await this.pickUp(stage);
    stage.version += 1;
    stage.writerRunId = runId;
  }

  /**
   * The router reads the documents and acts on the newest action: here it starts nothing new yet (it already started
   * what it would at the action, or will next). The run the hook started for that action is the one deciding.
   */
  async routerStarts(stage: Stage): Promise<void> {
    if (!this.routing) {
      // Without the hook (other suites): the hand-off as the hook makes it, createProject with the set, then the
      // router run and the job the hook would record.
      if (!(await this.db.stage.findUnique({ where: { setId: stage.setId }, select: { id: true } }))) {
        await createProject(this.db, {
          ownerId: this.owner.id,
          routerAgentId: this.router,
          triggerKind: "document",
          setId: stage.setId,
        });
      }
      await this.pickUp(stage);
      this.routerRunId = await this.run(this.router, "running");
      await this.db.run.update({ where: { id: this.routerRunId }, data: { projectId: this.projectId } });
      await this.db.reviewJob.create({
        data: {
          reviewEventId: `ev-${randomUUID()}`,
          setId: stage.setId,
          routerAgentId: this.router,
          routerRunId: this.routerRunId,
          outcome: "started",
        },
      });
      return;
    }
    await this.settle();
    await this.pickUp(stage);
    if (!this.routerRunId) throw new Error("no router run started for the stage");
  }

  /**
   * The router's run deciding now ends; its child runs carry on. Then the scheduler leader's sweep runs for this
   * project (finishIdleProjects): a project whose last stage is approved and whose router started nothing more is done.
   */
  async routerEnds(options: { finishProjects?: boolean } = {}): Promise<void> {
    if (this.routerRunId) await this.finish(this.routerRunId);
    this.routerRunId = null;
    if (options.finishProjects !== false && this.projectId) {
      await finishIdleProjects(this.db, { projectIds: [this.projectId] });
      await clearAppliedUpdates(this.db, { projectIds: [this.projectId] });
    }
  }
}
