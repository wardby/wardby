/**
 * Choosing an option on a project's options stage (step 7a.5), against real PostgreSQL: chooseOption stores the
 * stage's chosenDocumentId and one `chosen` event on the overview, rejects nothing, and is refused unless the stage
 * is Choosing, the chooser is its owner and the document is an option of the counted overview. The review router is
 * told the option was chosen. Skipped without DATABASE_URL.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createReviewRouterHook, type StartRouter } from "../review-routing/hook.js";
import { World, type Stage } from "../states/world.test-support.js";
import { setReviewActionHook } from "./review-hooks.js";
import { chooseOption, getReviewView, reviewDocument, submitForReview } from "./review.js";
import { createDocument } from "./service.js";
import { documentSecretValues } from "./redact.js";
import { attachSecret, createSecret } from "../secrets.js";

const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };

describe.skipIf(!process.env.DATABASE_URL)("choose on an options stage (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const worlds: World[] = [];

  afterEach(async () => {
    setReviewActionHook(undefined);
    for (const w of worlds.splice(0)) await w.tearDown();
  }, 60_000);

  /** A world whose Directions options stage is Choosing (or, with approve: false, still in review). */
  const choosing = async (opts: { approve?: boolean } = {}): Promise<{ w: World; stage: Stage }> => {
    const w = new World(db);
    worlds.push(w);
    await w.setUp();
    const stage = await w.startOptionsStage("Directions", ["a", "b", "c"]);
    await w.submit(stage, [w.lee, w.priya]);
    if (opts.approve !== false) {
      await w.approve(stage, w.lee);
      await w.approve(stage, w.priya);
    }
    return { w, stage };
  };
  const choose = (w: World, documentId: string, who = w.owner, note?: string) =>
    chooseOption(db, cipher, {
      documentId,
      viewer: { kind: "principal", principalId: who.id },
      versionNumber: 1,
      reject: [],
      ...(note ? { note } : {}),
    });

  it("stores the choice on the stage and one chosen event on the overview; the other options read Not chosen", async () => {
    const { w, stage } = await choosing();
    const out = await choose(w, stage.options.b, w.owner, "Bolder");
    expect(out.rejected).toEqual([]);
    expect((await db.stage.findUniqueOrThrow({ where: { setId: stage.setId } })).chosenDocumentId).toBe(
      stage.options.b,
    );
    const events = await db.documentReviewEvent.findMany({ where: { documentId: stage.documentId, kind: "chosen" } });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ note: "Chose directions-b: Bolder", actorPrincipalId: w.owner.id });
    // Nothing is rejected: every option keeps its own review state.
    const options = await db.document.findMany({ where: { id: { in: Object.values(stage.options) } } });
    expect(options.every((d) => d.reviewState === "draft")).toBe(true);
    const other = await getReviewView(db, stage.options.a, { kind: "principal", principalId: w.owner.id });
    expect(other.stage).toMatchObject({ of: "document", state: "not_chosen" });
    const overview = await getReviewView(db, stage.documentId, { kind: "principal", principalId: w.owner.id });
    expect(overview.stage?.state).toBe("approved");
  });

  it("an option is never reviewed: Start review is neither offered nor accepted, before or after the choice", async () => {
    const { w, stage } = await choosing();
    const owner = { kind: "principal" as const, principalId: w.owner.id };
    const startReview = (id: string) =>
      submitForReview(db, cipher, { documentId: id, viewer: owner, reviewers: [w.lee.id] });
    // Option, not chosen yet.
    expect((await getReviewView(db, stage.options.a, owner)).can.submit).toBe(false);
    await expect(startReview(stage.options.a)).rejects.toThrow("document_review_state_invalid");
    await choose(w, stage.options.b);
    // Not chosen, and Chosen.
    for (const id of [stage.options.a, stage.options.b]) {
      expect((await getReviewView(db, id, owner)).can.submit).toBe(false);
      await expect(startReview(id)).rejects.toThrow("document_review_state_invalid");
    }
    expect(await db.documentReviewer.count({ where: { documentId: { in: Object.values(stage.options) } } })).toBe(0);
  });

  it("keeps the overview writer's secret values out of the stored choice note and the router's task", async () => {
    const { w, stage } = await choosing();
    const fake = `fake-secret-${w.suffix}-value`;
    const name = `CHOOSE_KEY_${w.suffix}`;
    await createSecret(name, fake, w.owner.id, cipher, db);
    await attachSecret(w.writer, name, w.owner.id, db);
    const calls: Parameters<StartRouter>[0][] = [];
    const pending: Promise<void>[] = [];
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: (agentId) => documentSecretValues(db, cipher, agentId),
        startRouter: async (input) => {
          calls.push(input);
          return { runId: (await db.run.create({ data: { agentId: input.routerAgentId, status: "succeeded" } })).id };
        },
        track: (work) => void pending.push(work),
      }),
    );
    try {
      await choose(w, stage.options.a, w.owner, `use ${fake} for it`);
      await Promise.all(pending);
      const event = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: stage.documentId, kind: "chosen" },
      });
      expect(event.note).not.toContain(fake);
      expect(calls).toHaveLength(1);
      expect(calls[0].task).not.toContain(fake);
    } finally {
      await db.agentSecret.deleteMany({ where: { agentId: w.writer } });
      await db.secret.deleteMany({ where: { name } });
    }
  });

  it("is refused before the overview is approved, for anyone but the owner, and once an option is chosen", async () => {
    const early = await choosing({ approve: false });
    await expect(choose(early.w, early.stage.options.a)).rejects.toThrow("document_review_state_invalid");

    const { w, stage } = await choosing();
    // Lee reviews the overview but cannot open the options; with comment on one, the choice is still the owner's.
    await expect(choose(w, stage.options.a, w.lee)).rejects.toThrow("document_not_found");
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: stage.options.a,
        granteeKind: "principal",
        granteePrincipalId: w.lee.id,
        granteeKey: `principal:${w.lee.id}`,
        level: "comment",
      },
    });
    await expect(choose(w, stage.options.a, w.lee)).rejects.toThrow("document_review_state_invalid");
    await db.resourceGrant.deleteMany({ where: { resourceId: stage.options.a } });
    await choose(w, stage.options.a);
    await expect(choose(w, stage.options.b)).rejects.toThrow("document_review_state_invalid");
    expect((await db.stage.findUniqueOrThrow({ where: { setId: stage.setId } })).chosenDocumentId).toBe(
      stage.options.a,
    );
  });

  it("is refused for a document that is not an option of the counted overview", async () => {
    const { w, stage } = await choosing();
    const loose = await createDocument(db, cipher, {
      ownerId: w.owner.id,
      title: "Side note",
      markdown: "# Side\n",
      agentId: w.writer,
      setId: stage.setId,
    });
    await expect(choose(w, loose.id)).rejects.toThrow("document_choice_not_alternative");
    await expect(choose(w, stage.documentId)).rejects.toThrow("document_choice_not_alternative");
    expect((await db.stage.findUniqueOrThrow({ where: { setId: stage.setId } })).chosenDocumentId).toBeNull();
  });

  it("tells the review router the option was chosen", async () => {
    const { w, stage } = await choosing();
    const calls: Parameters<StartRouter>[0][] = [];
    const pending: Promise<void>[] = [];
    setReviewActionHook(
      createReviewRouterHook({
        secretValues: async () => [],
        startRouter: async (input) => {
          calls.push(input);
          return { runId: (await db.run.create({ data: { agentId: input.routerAgentId, status: "succeeded" } })).id };
        },
        track: (work) => void pending.push(work),
      }),
    );
    await choose(w, stage.options.c, w.owner, "Go with C");
    await Promise.all(pending);
    expect(calls).toHaveLength(1);
    expect(calls[0].task).toContain("Review action: option chosen on Directions");
    expect(calls[0].task).toContain('Option "directions-c" was chosen.');
    expect(calls[0].task).toContain('Note from Dana: "Go with C"');
  });

  it("a set that is not an options stage keeps the choice that rejects the other alternatives", async () => {
    const w = new World(db);
    worlds.push(w);
    await w.setUp();
    const stage = await w.startStage("Concepts");
    const make = (letter: string) =>
      createDocument(db, cipher, {
        ownerId: w.owner.id,
        title: `Concept ${letter}`,
        markdown: "# C\n",
        agentId: w.writer,
        setId: stage.setId,
        option: `concept-${letter}`,
      });
    const [a, b] = [await make("a"), await make("b")];
    for (const id of [a.id, b.id]) {
      await submitForReview(db, cipher, {
        documentId: id,
        viewer: { kind: "agent", agentId: w.writer, runId: stage.writerRunId },
        reviewers: [w.lee.id],
      });
    }
    await reviewDocument(db, cipher, {
      documentId: a.id,
      viewer: { kind: "principal", principalId: w.lee.id },
      verdict: "approve",
      versionNumber: 1,
    });
    const out = await chooseOption(db, cipher, {
      documentId: a.id,
      viewer: { kind: "principal", principalId: w.lee.id },
      versionNumber: 1,
      reject: [b.id],
    });
    expect(out.rejected).toEqual([b.id]);
    expect((await db.document.findUniqueOrThrow({ where: { id: b.id } })).reviewState).toBe("rejected");
  });
});
