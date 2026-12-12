/**
 * A small world for the state scenarios, against real PostgreSQL: an owner (Dana), two reviewers (Lee, Priya), a
 * writer agent and a router agent. Each method is one real event, driven through the same core functions the app
 * uses, with runs and review jobs written as the executor and router hook would write them.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "#prisma";
import { chooseOption, reviewDocument, submitForReview } from "../documents/review.js";
import { createDocument } from "../documents/service.js";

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
  owner!: Person;
  lee!: Person;
  priya!: Person;
  private routerRunId: string | null = null;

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
  }

  async tearDown(): Promise<void> {
    const agents = [this.writer, this.router];
    const people = [this.owner, this.lee, this.priya].filter(Boolean).map((p) => p.id);
    await this.db.reviewJob.deleteMany({ where: { routerAgentId: this.router } });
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
    return { label, setId, documentId: doc.id, writerRunId, version: 1, reviewers: [], options: {} };
  }

  /** An options stage: the writer writes an overview and one document per option, in the same set and run. */
  async startOptionsStage(label: string, letters: string[]): Promise<Stage> {
    const stage = await this.startStage(label);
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
      });
      stage.options[letter] = doc.id;
    }
    return stage;
  }

  /** The owner picks one option; the others are not chosen. */
  async choose(stage: Stage, letter: string): Promise<void> {
    const chosen = stage.options[letter];
    if (!chosen) throw new Error(`no option ${letter}`);
    await chooseOption(this.db, cipher, {
      documentId: chosen,
      viewer: { kind: "principal", principalId: this.owner.id },
      versionNumber: 1,
      reject: Object.entries(stage.options)
        .filter(([l]) => l !== letter)
        .map(([, id]) => id),
    });
  }

  /** The owner stops the stage (spec section 6). Not on `main`. */
  async stop(_stage: Stage, _reason: string): Promise<void> {
    throw new NotOnMainError("Stop");
  }

  /** The owner marks the project done while a stage is open (spec section 6). Not on `main`. */
  async markProjectDone(): Promise<void> {
    throw new NotOnMainError("Mark project done");
  }

  /** The owner parks the project until a date (spec section 5). Not on `main`. */
  async park(_until: Date): Promise<void> {
    throw new NotOnMainError("Park");
  }

  /** A loop handed to the router starting at a later stage (spec section 6). Not on `main`. */
  async startAt(_label: string): Promise<void> {
    throw new NotOnMainError("Start at a stage");
  }

  /** The writer finishes and asks the reviewers; its run ends. */
  async submit(stage: Stage, reviewers: Person[]): Promise<void> {
    await submitForReview(this.db, cipher, {
      documentId: stage.documentId,
      viewer: { kind: "agent", agentId: this.writer, runId: stage.writerRunId },
      reviewers: reviewers.map((r) => r.id),
    });
    // On `main` an option is chosen through review, so the writer also sends each option to the owner to pick from.
    for (const optionId of Object.values(stage.options)) {
      await submitForReview(this.db, cipher, {
        documentId: optionId,
        viewer: { kind: "agent", agentId: this.writer, runId: stage.writerRunId },
        reviewers: [this.owner.id],
      });
    }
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

  /** The router hook claims a job for the stage's last action and starts the router run. */
  async routerStarts(stage: Stage): Promise<void> {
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
    return this.startStage(label);
  }

  /** The router's own run ends; its child run carries on. */
  async routerEnds(): Promise<void> {
    if (this.routerRunId) await this.finish(this.routerRunId);
    this.routerRunId = null;
  }
}
