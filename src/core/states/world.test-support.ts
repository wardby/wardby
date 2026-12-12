/**
 * A small world for the state scenarios, against real PostgreSQL: an owner (Dana), two reviewers (Lee, Priya), a
 * writer agent and a router agent. Each method is one real event, driven through the same core functions the app
 * uses, with runs and review jobs written as the executor and router hook would write them.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "#prisma";
import { chooseOption, reviewDocument, submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { ensureNamedSet } from "../documents/sets.js";
import { createProject } from "../projects/create.js";
import { resolveStartStage } from "../projects/stage-brief.js";
import { updateProject } from "../projects/actions.js";

const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

export interface Person {
  id: string;
  name: string;
}

export interface Stage {
  label: string;
  setId: string;
  documentId: string;
  writerRunId: string;
  version: number;
  reviewers: Person[];
  /** An options stage's option documents, by letter (the stage's `documentId` is its overview). */
  options: Record<string, string>;
  /** The stage's shape: an options stage once it has options; a children stage has no set or document. */
  shape: "single" | "options" | "children";
  /** The stored `Stage` row, once the router has taken the work. */
  stageId: string | null;
  /** The chosen option's document, once the owner chose. */
  chosenDocumentId: string | null;
}

/** An event the clean model has and `main` does not: the step records it as refused. */
export class NotOnMainError extends Error {
  constructor(feature: string) {
    super(`not_on_main: ${feature}`);
    this.name = "NotOnMainError";
  }
}

type RunStatus = "pending" | "running" | "failed" | "succeeded";

export class World {
  readonly suffix = randomUUID().slice(0, 8);
  readonly writer = `feature-writer-${this.suffix}`;
  readonly router = `feature-router-${this.suffix}`;
  /** The router of the child projects (one per ticket), with no stage list. */
  readonly ticketRouter = `ticket-router-${this.suffix}`;
  owner!: Person;
  lee!: Person;
  priya!: Person;
  private routerRunId: string | null = null;
  /** The project the router's first job created, and its newest stage. */
  projectId: string | null = null;
  private lastStage: { id: string; position: number } | null = null;
  /** The child projects made for tickets (childProject), in order. */
  readonly children: string[] = [];

  constructor(readonly db: PrismaClient) {}

  async setUp(): Promise<void> {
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
    await this.db.agent.create({
      data: {
        ...base,
        id: this.writer,
        name: this.writer,
        reviewRouterId: null,
        documentTools: { access: "write", reviewers: [this.lee.id, this.priya.id] },
      },
    });
    await this.db.agent.create({ data: { ...base, id: this.router, name: this.router, router: true } });
    await this.db.agent.create({ data: { ...base, id: this.ticketRouter, name: this.ticketRouter, router: true } });
  }

  async tearDown(): Promise<void> {
    const agents = [this.writer, this.router, this.ticketRouter];
    const people = [this.owner, this.lee, this.priya].filter(Boolean).map((p) => p.id);
    await this.db.reviewJob.deleteMany({ where: { routerAgentId: this.router } });
    if (this.owner) {
      await this.db.project.updateMany({ where: { ownerId: this.owner.id }, data: { parentProjectId: null } });
      await this.db.project.deleteMany({ where: { ownerId: this.owner.id } });
    }
    await this.db.workItem.deleteMany({ where: { scopeKey: this.ticketScope } });
    await this.db.document.deleteMany({ where: { ownerId: { in: people } } });
    await this.db.documentSet.deleteMany({ where: { agentId: { in: agents } } });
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

  /** The writer starts the stage's first document (under the router's run once the loop is under way). */
  async startStage(label: string): Promise<Stage> {
    const setId = (
      await this.db.documentSet.create({
        data: { agentId: this.writer, ownerId: this.owner.id, routerAgentId: this.router, name: label },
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
      version: 1,
      reviewers: [],
      options: {},
      shape: "single",
      stageId: null,
      chosenDocumentId: null,
    };
  }

  /**
   * The owner hands the work to the router before anything is written (request_work), so the project and its first
   * stage exist from the start, as createProject will make them. Later stages are stored by `routerStartsNext`.
   */
  async startFirstStage(label: string, shape: Stage["shape"] = "single"): Promise<Stage> {
    if (this.projectId) throw new Error("the project already started");
    this.projectId = (
      await this.db.project.create({
        data: { ownerId: this.owner.id, routerAgentId: this.router, triggerKind: "request" },
        select: { id: true },
      })
    ).id;
    const stage = await this.startStage(label);
    stage.shape = shape;
    this.lastStage = await this.storeStage(stage);
    return stage;
  }

  /**
   * An options stage: the writer writes an overview and one document per option, in the same set and run; each option
   * points to its overview through createDocument's partOf (spec section 2), as doc_create and create_document do.
   */
  async startOptionsStage(label: string, letters: string[]): Promise<Stage> {
    const stage = await this.startFirstStage(label, "options");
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
    return stage;
  }

  /**
   * The owner picks one option on the options stage (chooseOption stores the stage's `chosenDocumentId`); the others
   * read Not chosen from the stage, and nothing is rejected.
   */
  async choose(stage: Stage, letter: string): Promise<void> {
    const chosen = stage.options[letter];
    if (!chosen) throw new Error(`no option ${letter}`);
    await chooseOption(this.db, cipher, {
      documentId: chosen,
      viewer: { kind: "principal", principalId: this.owner.id },
      versionNumber: 1,
      reject: [],
    });
    stage.chosenDocumentId = chosen;
  }

  /** The stored `Stage` for this stage's set, next in the project (as createProject and the router will write it). */
  private async storeStage(stage: Stage): Promise<{ id: string; position: number }> {
    if (!this.projectId) throw new Error("no project yet");
    const position = this.lastStage ? this.lastStage.position + 1 : 0;
    const row = await this.db.stage.create({
      data: {
        projectId: this.projectId,
        position,
        label: stage.label,
        shape: stage.shape,
        setId: stage.setId,
        currentDocumentId: stage.documentId,
        chosenDocumentId: stage.chosenDocumentId,
      },
      select: { id: true },
    });
    stage.stageId = row.id;
    return { id: row.id, position };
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

  /** The tracker project the scenario's tickets are in. */
  get ticketScope(): string {
    return `T${this.suffix.toUpperCase().replace(/[^A-Z]/g, "X")}`;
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
      select: { id: true, position: true, label: true },
    });
    if (!row || row.label !== label) throw new Error(`no children stage ${label}`);
    this.lastStage = { id: row.id, position: row.position };
    return {
      label,
      setId: "",
      documentId: "",
      writerRunId: "",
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
    await this.db.agent.update({ where: { id: this.router }, data: { stages: World.STAGES } });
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
   * The router's run starts its writer, which makes the project's first set (named `name`) and writes its first
   * document: the set becomes a stage through the real path (ensureNamedSet, addStageForRunSet), so the router's
   * stage list decides which one.
   */
  async routerWritesFirst(name: string): Promise<Stage> {
    if (!this.projectId) throw new Error("no project yet");
    this.routerRunId = await this.run(this.router, "running");
    await this.db.run.update({ where: { id: this.routerRunId }, data: { projectId: this.projectId } });
    const writerRunId = await this.run(this.writer, "running", this.routerRunId);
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
      select: { id: true, position: true, label: true, shape: true },
    });
    this.lastStage = { id: stored.id, position: stored.position };
    return {
      label: stored.label,
      setId,
      documentId: doc.id,
      writerRunId,
      version: 1,
      reviewers: [],
      options: {},
      shape: stored.shape === "options" ? "options" : "single",
      stageId: stored.id,
      chosenDocumentId: null,
    };
  }

  /** The writer finishes and asks the reviewers; its run ends. */
  async submit(stage: Stage, reviewers: Person[]): Promise<void> {
    await submitForReview(this.db, cipher, {
      documentId: stage.documentId,
      viewer: { kind: "agent", agentId: this.writer, runId: stage.writerRunId },
      reviewers: reviewers.map((r) => r.id),
    });
    await this.finish(stage.writerRunId);
    stage.reviewers = reviewers;
  }

  async approve(stage: Stage, who: Person): Promise<void> {
    await reviewDocument(this.db, cipher, {
      documentId: stage.documentId,
      viewer: { kind: "principal", principalId: who.id },
      verdict: "approve",
      versionNumber: stage.version,
    });
  }

  async requestChanges(stage: Stage, who: Person): Promise<void> {
    await reviewDocument(this.db, cipher, {
      documentId: stage.documentId,
      viewer: { kind: "principal", principalId: who.id },
      verdict: "request_changes",
      versionNumber: stage.version,
      note: "One more pass, please.",
    });
  }

  /**
   * The router hook claims a job for the stage's last action and starts the router run. The first hand-off creates
   * the project and the stage for this set before the run starts (spec section 6), as createProject will.
   */
  async routerStarts(stage: Stage): Promise<void> {
    // A test may have put the set in a stage of its own already; then there is nothing to create.
    const stored = await this.db.stage.findUnique({ where: { setId: stage.setId }, select: { id: true } });
    if (!this.projectId && !stored) {
      this.projectId = (
        await this.db.project.create({
          data: { ownerId: this.owner.id, routerAgentId: this.router, triggerKind: "request" },
          select: { id: true },
        })
      ).id;
      this.lastStage = await this.storeStage(stage);
    }
    this.routerRunId = await this.run(this.router, "running");
    await this.db.reviewJob.create({
      data: {
        reviewEventId: `ev-${randomUUID()}`,
        setId: stage.setId,
        routerAgentId: this.router,
        routerRunId: this.routerRunId,
      },
    });
  }

  /** The router's child run starts writing the next stage (the router's own run is still live). */
  async routerStartsNext(label: string): Promise<Stage> {
    const stage = await this.startStage(label);
    // The next stage is stored first, then the previous stage's outcome and its pointer to it.
    const previous = this.lastStage;
    const next = await this.storeStage(stage);
    if (previous) {
      await this.db.stage.update({
        where: { id: previous.id },
        data: { outcome: "moved_on", nextStageId: next.id },
      });
    }
    this.lastStage = next;
    return stage;
  }

  /** The router's own run ends; its child run carries on. */
  async routerEnds(): Promise<void> {
    if (this.routerRunId) await this.finish(this.routerRunId);
    this.routerRunId = null;
  }
}
