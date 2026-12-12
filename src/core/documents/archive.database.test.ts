/**
 * Archive in a project against real PostgreSQL (spec section 8, archive-guard.ts): blocked for the stage's current
 * document, its chosen option and any option while the stage is Choosing; everything else, and everything outside a
 * project, archives as on `main`. Unarchive is always allowed and returns the document as it was; an archived
 * document cannot be chosen; archiving a document out for review takes it off its reviewers' Waiting for me.
 * The page's can.archive, the work index's row Archive and archive_document (mapped) follow the one rule.
 * Skipped without DATABASE_URL.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { mapped } from "../../mcp/tools/documents.js";
import { World, type Person, type Stage } from "../states/world.test-support.js";
import { loadWork } from "../work/loader.js";
import { ARCHIVE_BLOCK_REASONS, archiveBlock, DocumentArchiveBlockedError } from "./archive-guard.js";
import { createDocument } from "./service.js";
import { chooseOption, getReviewView, rejectDocument, reviewDocument, setArchived, submitForReview } from "./review.js";

const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
/** A fake secret value in a document's title and text: no refusal may carry it. */
const FAKE_SECRET = "sk-fake-archive-SECRET-4242";

describe.skipIf(!process.env.DATABASE_URL)("archive in a project (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const worlds: World[] = [];
  const as = (p: Person) => ({ kind: "principal" as const, principalId: p.id });
  const newWorld = async () => {
    const w = new World(db);
    worlds.push(w);
    await w.setUp();
    return w;
  };
  const archive = (w: World, documentId: string, archived = true) =>
    setArchived(db, { documentId, viewer: as(w.owner), archived });
  const refusal = async (p: Promise<unknown>): Promise<DocumentArchiveBlockedError> => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(DocumentArchiveBlockedError);
    return err as DocumentArchiveBlockedError;
  };
  /** A project with `s`'s set as its first stage; `current` stores the stage's current document. */
  const inProject = async (w: World, s: Stage, opts: { shape?: string; current?: boolean } = {}) => {
    const project = await db.project.create({
      data: { ownerId: w.owner.id, routerAgentId: w.router, triggerKind: "request" },
    });
    return db.stage.create({
      data: {
        projectId: project.id,
        position: 0,
        label: s.label,
        shape: opts.shape ?? "single",
        setId: s.setId,
        currentDocumentId: opts.current === false ? null : s.documentId,
      },
    });
  };
  const addDocument = (w: World, s: Stage, title: string) =>
    createDocument(db, cipher, {
      ownerId: w.owner.id,
      title,
      markdown: `# ${title}\n`,
      agentId: w.writer,
      setId: s.setId,
    });

  let world: World;
  beforeAll(async () => {
    world = await newWorld();
  }, 60_000);

  afterAll(async () => {
    for (const w of worlds) await w.tearDown();
    await db.$disconnect();
  }, 60_000);

  it("the stage's current document is not archived: can.archive is false with the reason, and setArchived refuses it", async () => {
    const s = await world.startStage("Critique");
    await inProject(world, s);
    const view = await getReviewView(db, s.documentId, as(world.owner));
    expect(view.can.archive).toBe(false);
    expect(view.can.archiveBlocked).toEqual({
      rule: "current",
      reason: "Archive is blocked for the stage's current document.",
    });
    const err = await refusal(archive(world, s.documentId));
    expect(err.message).toBe("document_archive_blocked");
    expect(err.rule).toBe("current");
    expect((await db.document.findUniqueOrThrow({ where: { id: s.documentId } })).reviewState).toBe("draft");
  });

  it("with no stored current document, the one the loader counts is current; an older one archives", async () => {
    const s = await world.startStage("Outline");
    const newer = await addDocument(world, s, "Outline v2");
    await inProject(world, s, { current: false });
    expect(await archiveBlock(db, newer.id)).toBe("current");
    expect(await archiveBlock(db, s.documentId)).toBeNull();
    const done = await archive(world, s.documentId);
    expect(done.state).toBe("archived");
  });

  it("a bundle stage counts every live document as current; one rejected out of the plan then archives", async () => {
    const s = await world.startStage("Plan");
    const second = await addDocument(world, s, "Plan part 2");
    await inProject(world, s, { shape: "bundle", current: false });
    expect(await archiveBlock(db, s.documentId)).toBe("current");
    expect(await archiveBlock(db, second.id)).toBe("current");
    await submitForReview(db, cipher, { documentId: second.id, viewer: as(world.owner), reviewers: [world.lee.id] });
    await rejectDocument(db, cipher, { documentId: second.id, viewer: as(world.owner), note: "not needed" });
    expect(await archiveBlock(db, second.id)).toBeNull();
    expect((await archive(world, second.id)).state).toBe("archived");
  });

  it("an options stage: an option archives while the overview is in review; while choosing none does; then the chosen one stays and the others archive", async () => {
    const w = await newWorld();
    const s = await w.startOptionsStage("Directions", ["a", "b", "c"]);
    await w.submit(s, [w.lee]);
    // Not choosing yet: an option is not critical.
    expect(await archiveBlock(db, s.options.c)).toBeNull();
    expect(await archiveBlock(db, s.documentId)).toBe("current");
    expect((await archive(w, s.options.c)).state).toBe("archived");

    await w.approve(s, w.lee);
    // Choosing: every live option stays, with the reason on the page.
    for (const id of [s.options.a, s.options.b]) expect(await archiveBlock(db, id)).toBe("choosing");
    // An archived option cannot be chosen: unarchive first.
    await expect(
      chooseOption(db, cipher, {
        documentId: s.options.c,
        viewer: as(w.owner),
        versionNumber: 1,
        reject: [s.options.a],
      }),
    ).rejects.toThrow("document_review_state_invalid");
    expect((await db.document.findUniqueOrThrow({ where: { id: s.options.c } })).reviewState).toBe("archived");
    expect(await db.stage.findUniqueOrThrow({ where: { setId: s.setId } })).toMatchObject({ chosenDocumentId: null });
    const view = await getReviewView(db, s.options.a, as(w.owner));
    expect(view.can).toMatchObject({
      archive: false,
      archiveBlocked: { rule: "choosing", reason: "Archive is blocked for an option while choosing." },
    });
    expect((await refusal(archive(w, s.options.a))).rule).toBe("choosing");

    // Unarchive returns it as it was (in review), and it is an option of the choice again.
    expect((await archive(w, s.options.c, false)).state).toBe("in_review");
    expect(await archiveBlock(db, s.options.c)).toBe("choosing");

    await w.choose(s, "b");
    expect(await archiveBlock(db, s.options.b)).toBe("chosen");
    expect((await refusal(archive(w, s.options.b))).rule).toBe("chosen");
    expect((await getReviewView(db, s.options.b, as(w.owner))).can.archiveBlocked?.reason).toBe(
      "Archive is blocked for the chosen option.",
    );
    // The options not chosen archive, and unarchive returns them as they were (main stores them rejected).
    expect((await archive(w, s.options.a)).state).toBe("archived");
    expect((await archive(w, s.options.a, false)).state).toBe("rejected");
  });

  it("outside a project main's rules stay: a loose set's documents and a document in no set archive", async () => {
    const s = await world.startStage("Loose ideas");
    expect((await getReviewView(db, s.documentId, as(world.owner))).can).toMatchObject({
      archive: true,
      archiveBlocked: null,
    });
    expect((await archive(world, s.documentId)).state).toBe("archived");
    const lone = await createDocument(db, cipher, { ownerId: world.owner.id, title: "Lone", markdown: "# Lone\n" });
    expect((await archive(world, lone.id)).state).toBe("archived");
  });

  it("a document in no set that is a stage's current document is not archived", async () => {
    const lone = await createDocument(db, cipher, { ownerId: world.owner.id, title: "Brief", markdown: "# Brief\n" });
    const project = await db.project.create({
      data: { ownerId: world.owner.id, routerAgentId: world.router, triggerKind: "document" },
    });
    await db.stage.create({ data: { projectId: project.id, position: 0, label: "Brief", currentDocumentId: lone.id } });
    expect((await refusal(archive(world, lone.id))).rule).toBe("current");
  });

  it("the work index row follows the rule: no Archive on a project's stage, Archive on a loose set", async () => {
    const kept = await world.startStage("Kept stage");
    const extra = await addDocument(world, kept, "Kept stage notes");
    await inProject(world, kept);
    const loose = await world.startStage("Loose row");
    const { rows } = await loadWork(db, world.owner.id);
    const keptRow = rows.find((r) => r.row.id === kept.setId)?.row;
    expect(keptRow).toMatchObject({ canArchive: false, archiveIds: [extra.id] });
    const looseRow = rows.find((r) => r.row.id === loose.setId)?.row;
    expect(looseRow).toMatchObject({ canArchive: true, archiveIds: [loose.documentId] });
  });

  it("unarchive is always allowed, even for a document the stage now counts as current", async () => {
    const s = await world.startStage("Spike");
    await archive(world, s.documentId);
    // The project points at it after it was archived.
    await inProject(world, s);
    const back = await archive(world, s.documentId, false);
    expect(back.state).toBe("draft");
    expect(back.can.archiveBlocked?.rule).toBe("current");
  });

  it("archiving a document out for review takes it off its reviewers' Waiting for me and keeps the history; unarchive brings the request back", async () => {
    const doc = await createDocument(db, cipher, { ownerId: world.owner.id, title: "Review me", markdown: "# R\n" });
    await submitForReview(db, cipher, { documentId: doc.id, viewer: as(world.owner), reviewers: [world.lee.id] });
    const tabOf = async () => (await loadWork(db, world.lee.id)).rows.find((r) => r.row.id === doc.id)?.row.state.tab;
    expect(await tabOf()).toBe("waiting");

    await archive(world, doc.id);
    expect(await tabOf()).not.toBe("waiting");
    const lee = await getReviewView(db, doc.id, as(world.lee));
    expect(lee.can.review).toBe(false);
    await expect(
      reviewDocument(db, cipher, { documentId: doc.id, viewer: as(world.lee), verdict: "approve", versionNumber: 1 }),
    ).rejects.toThrow("document_review_state_invalid");
    // The history stays: the reviewer and the submit and archive events.
    expect(lee.reviewers.map((r) => r.name)).toEqual(["Lee"]);
    expect(lee.events.map((e) => e.kind)).toEqual(expect.arrayContaining(["submitted", "archived"]));

    const back = await archive(world, doc.id, false);
    expect(back.state).toBe("in_review");
    expect(await tabOf()).toBe("waiting");
  });

  it("the refusal names the rule and carries no document text or secret value, on the page and over MCP", async () => {
    const s = await world.startStage(`Secret ${FAKE_SECRET}`);
    await db.document.update({ where: { id: s.documentId }, data: { title: `Title ${FAKE_SECRET}` } });
    await inProject(world, s);
    const err = await refusal(archive(world, s.documentId));
    const view = await getReviewView(db, s.documentId, as(world.owner));
    const mcp = await mapped(() => archive(world, s.documentId)).then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(mcp?.message).toBe(
      `document_archive_blocked: ${ARCHIVE_BLOCK_REASONS.current} The project's other documents can still be archived.`,
    );
    for (const out of [err.message, err.rule, JSON.stringify(view.can), mcp?.message ?? ""]) {
      expect(out).not.toContain(FAKE_SECRET);
      expect(out).not.toContain("Secret");
    }
  });
});
