/**
 * Hold and rerun (#721) against real PostgreSQL: both triggers hold a document in review (a new input version; a
 * reviewer of the input changing their verdict to request changes), the other direction and a late note do not; a
 * held document's reviewers are not asked and a verdict is refused (document_on_hold, MCP too); its owner is asked
 * (and only its owner); Review as is clears it and asks again; a rewrite starts its agent once, carries the verdict
 * change, keeps a secret value out of everything it writes, reads "rewriting", and returns to On hold when its run
 * ends without a version; a rewritten document's own dependents go on hold and nothing runs; an approval of the input
 * does not start its router while a document written from it is held; approved documents never hold; edits by hand
 * do not clear it; permissions. The executor is a fake. Skipped without DATABASE_URL.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Principal } from "#prisma";
import type { Executor } from "../../providers/executor/types.js";
import type { RateLimiter } from "../../mcp/auth/self-hosted/rate-limit.js";
import { mapped, reviewPayload } from "../../mcp/tools/documents.js";
import { createPrismaClient } from "../db.js";
import { startRouterRun } from "../review-routing/start.js";
import { attachSecret, createSecret } from "../secrets.js";
import { listProjects } from "../work/projects.js";
import { listWork, type WorkList } from "../work/rows.js";
import { setWorkState } from "../work/work-state.js";
import { heldRowText } from "../work/waiting-summary-text.js";
import { keepStageText, redoStageText } from "../work/state.js";
import {
  DOCUMENT_ON_HOLD_TEXT,
  dependentHoldText,
  doThisAfterText,
  heldAskText,
  heldWaitingText,
  holdSentence,
  ON_HOLD_LABEL,
  rewritingLabel,
  verdictChangedAfterText,
  verdictChangeHeldText,
  YOU,
} from "../work/state.js";
import type { Viewer } from "./access.js";
import { createThread, principalNames } from "./comments.js";
import { documentHold, holdFacts, routerHeldBy } from "./hold.js";
import { clearInputChange } from "./input-changed.js";
import { lateNoteNotices, listInputThreads, sendWithInputThreads } from "./input-threads.js";
import { chooseOption, forceApprove, getReviewView, reviewDocument, submitForReview } from "./review.js";
import { createDocument, publishVersion } from "./service.js";

const SECRET = "s3cret-hold-7215";

describe.skipIf(!process.env.DATABASE_URL)("hold and rerun (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const start = vi.fn(async () => {});
  const executor: Executor = { start, async stop() {} };
  const allow: RateLimiter = { check: async () => {} };
  const deps = { executor, cipher, rateLimiter: allow };
  let agentOwner: Principal;
  let owner: Principal;
  let frankie: Principal;
  let rev: Principal;
  let editor: Principal;
  let reader: Principal;
  let agentId: string;
  let frankieName: string;
  let ownerName: string;
  const agentName = `it-hold-${s}`;
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });

  const grant = (resourceType: string, resourceId: string, p: Principal, level: string) =>
    db.resourceGrant.create({
      data: {
        resourceType,
        resourceId,
        granteeKind: "principal",
        granteePrincipalId: p.id,
        granteeKey: `principal:${p.id}`,
        level,
      },
    });

  beforeAll(async () => {
    agentOwner = await db.principal.create({ data: { subject: `it-hold-aowner-${s}` } });
    owner = await db.principal.create({ data: { subject: `it-hold-owner-${s}` } });
    frankie = await db.principal.create({ data: { subject: `it-hold-frankie-${s}` } });
    rev = await db.principal.create({ data: { subject: `it-hold-rev-${s}` } });
    editor = await db.principal.create({ data: { subject: `it-hold-editor-${s}` } });
    reader = await db.principal.create({ data: { subject: `it-hold-reader-${s}` } });
    frankieName = (await principalNames(db, [frankie.id])).get(frankie.id)!;
    ownerName = (await principalNames(db, [owner.id])).get(owner.id)!;
    agentId = (
      await db.agent.create({
        data: {
          name: agentName,
          systemPrompt: "Write documents.",
          model: "claude-haiku-4-5",
          budgetUsd: 1,
          ownerId: agentOwner.id,
          router: true,
          documentTools: { access: "write", reviewers: [agentOwner.id] },
        },
      })
    ).id;
    await grant("agent", agentId, owner, "execute");
    await grant("agent", agentId, editor, "execute");
    await createSecret(`IT_HOLD_${s.slice(0, 8)}`, SECRET, agentOwner.id, cipher, db);
    await attachSecret(agentId, `IT_HOLD_${s.slice(0, 8)}`, agentOwner.id, db);
  });

  afterAll(async () => {
    const owners = [owner.id];
    await db.commentThread.updateMany({
      where: { document: { ownerId: { in: owners } } },
      data: { fromThreadId: null, fromReviewerId: null },
    });
    await db.reviewJob.deleteMany({ where: { routerAgentId: agentId } });
    await db.document.deleteMany({ where: { ownerId: { in: owners } } });
    await db.documentSet.deleteMany({ where: { agentId } });
    await db.runModelUsage.deleteMany({ where: { run: { agentId } } });
    await db.run.deleteMany({ where: { agentId } });
    const people = [agentOwner.id, owner.id, frankie.id, rev.id, editor.id, reader.id];
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: people } } });
    await db.agentSecret.deleteMany({ where: { agentId } });
    await db.secret.deleteMany({ where: { ownerId: agentOwner.id } });
    await db.agent.delete({ where: { id: agentId } });
    await db.principal.deleteMany({ where: { id: { in: people } } });
    await db.$disconnect();
  });

  /** The input: no agent, in review with Frankie as its reviewer, approved by Frankie on v1. */
  async function overview(title: string) {
    const doc = await createDocument(db, cipher, { ownerId: owner.id, title, markdown: "Go north.\n\nThen east." });
    await grant("document", doc.id, reader, "read");
    await grant("document", doc.id, editor, "read");
    await grant("document", doc.id, rev, "read");
    // Two reviewers, so Frankie's verdict alone never closes it.
    await submitForReview(db, cipher, {
      documentId: doc.id,
      viewer: as(owner),
      reviewers: [frankie.id, agentOwner.id],
    });
    await verdict(doc.id, frankie, "approve", 1);
    return doc.id;
  }

  /** The document written from the input by the agent: linked to it, in review with `rev` as its reviewer. */
  async function critique(inputId: string, title = `Critique ${s.slice(0, 4)}`) {
    const doc = await createDocument(db, cipher, {
      ownerId: owner.id,
      title,
      markdown: `Opening line.\n\nSee [the overview](/d/${inputId}) here.`,
      agentId,
    });
    await grant("document", doc.id, editor, "write");
    await grant("document", doc.id, reader, "read");
    await submitForReview(db, cipher, { documentId: doc.id, viewer: as(owner), reviewers: [rev.id, owner.id] });
    return doc.id;
  }

  const verdict = (
    documentId: string,
    p: Principal,
    v: "approve" | "request_changes",
    versionNumber: number,
    note?: string,
  ) =>
    reviewDocument(db, cipher, {
      documentId,
      viewer: as(p),
      verdict: v,
      versionNumber,
      ...(note !== undefined ? { note } : {}),
    });
  const newVersion = (documentId: string, markdown: string, by: Principal = owner) =>
    publishVersion(db, cipher, { documentId, markdown, via: "editor", createdById: by.id });
  const waiting = async (p: Principal) => (await listWork(db, p.id, { tab: "waiting", cipher })) as WorkList;
  /**
   * The Waiting for me badge is one count on every tab (#721 E1): the other tabs only count the asks (no cipher, no
   * per-item checks), and still agree with the list Waiting for me builds.
   */
  const sameCount = async (p: Principal) => {
    const w = await waiting(p);
    const sum = w.summary!;
    expect(w.counts.waiting).toBe(
      sum.needs + sum.briefs.length + (sum.lateVerdicts?.length ?? 0) + (sum.held?.length ?? 0),
    );
    for (const tab of ["active", "approved"] as const)
      expect(((await listWork(db, p.id, { tab, cipher })) as WorkList).counts.waiting).toBe(w.counts.waiting);
  };

  it("a new input version holds a document in review: one label and sentence, no verdict (web and MCP), reviewers not asked, only the owner asked", async () => {
    const x = await overview(`Directions overview A ${s.slice(0, 4)}`);
    const d = await critique(x);
    expect(await documentHold(db, d)).toBeNull();
    await newVersion(x, "Go south.\n\nThen west.");
    const hold = await documentHold(db, d);
    expect(hold?.inputs).toEqual([
      { id: x, title: `Directions overview A ${s.slice(0, 4)}`, from: 1, to: 2, inReview: true },
    ]);
    expect(hold?.verdicts).toEqual([]);

    const view = await getReviewView(db, d, as(rev), cipher);
    expect(view.stateLine?.label).toBe(ON_HOLD_LABEL);
    expect(view.stateLine?.sentence).toBe(
      `On hold: Directions overview A ${s.slice(0, 4)} changed after this was written (v1 → v2). Directions overview A ${s.slice(0, 4)} v2 is still in review.`,
    );
    expect(view.can.review).toBe(false);
    expect(view.hold).toMatchObject({ canRewrite: false, canReviewAsIs: false, owner: ownerName });

    await expect(verdict(d, rev, "approve", 1)).rejects.toThrow("document_on_hold");
    await expect(mapped(() => verdict(d, rev, "approve", 1))).rejects.toThrow(
      `document_on_hold: ${DOCUMENT_ON_HOLD_TEXT}`,
    );
    const mcp = reviewPayload(view);
    expect(mcp.reviewText).toContain(`State: ${ON_HOLD_LABEL}.`);
    expect(mcp.reviewText).toContain(
      `On hold until ${JSON.stringify(ownerName)} rewrites it or sends it to review as is.`,
    );
    expect(mcp.hold).toMatchObject({ inputs: [{ inputDocumentId: x, from: 1, to: 2 }], canRewrite: false });

    // The reviewer is not asked; the owner (a reviewer too) is asked to decide, not to review.
    const revList = await waiting(rev);
    expect(revList.rows.some((r) => r.documents.some((doc) => doc.id === d && doc.asksYou))).toBe(false);
    const ownerList = await waiting(owner);
    expect(ownerList.rows.some((r) => r.documents.some((doc) => doc.id === d && doc.asksYou))).toBe(false);
    const held = ownerList.summary?.held ?? [];
    expect(held.map((a) => a.documentId)).toContain(d);
    const ask = held.find((a) => a.documentId === d)!;
    expect(heldRowText(ask)).toBe(
      heldAskText(`Critique ${s.slice(0, 4)}`, {
        inputs: [{ title: `Directions overview A ${s.slice(0, 4)}`, from: 1, to: 2, inReview: true }],
        verdicts: [],
      }),
    );
    expect(ask.canRewrite).toBe(true);
    await sameCount(owner);
    await sameCount(rev);
    // Work rows (and so Projects and the feature card) say the hold and its owner, never "Waiting for reviewers"
    // (#721 E6): "…waiting for you" to the owner, the owner's name to anyone else.
    const rowOf = (l: WorkList) => [...l.rows, ...(l.quiet ?? [])].find((r) => r.documents.some((doc) => doc.id === d));
    const active = async (p: Principal) => (await listWork(db, p.id, { tab: "active", cipher })) as WorkList;
    expect(rowOf(await active(owner))?.waitingOn).toBe(heldWaitingText(YOU));
    expect(rowOf(await active(rev))?.waitingOn).toBe(heldWaitingText(ownerName));
    expect(heldWaitingText(ownerName)).toBe(`${ON_HOLD_LABEL} · waiting for ${ownerName}`);
    // An editor is not asked (they see the page's actions).
    expect((await waiting(editor)).summary?.held ?? []).toEqual([]);
    const editorView = await getReviewView(db, d, as(editor), cipher);
    expect(editorView.hold).toMatchObject({ canRewrite: true, canReviewAsIs: true, isOwner: false });
  });

  it("a verdict changed to request changes after it was written holds it; the other direction and a late note do not", async () => {
    const x = await overview(`Directions overview B ${s.slice(0, 4)}`);
    const d = await critique(x);
    await verdict(x, frankie, "approve", 1, "a note added late");
    expect(await documentHold(db, d)).toBeNull();
    await verdict(x, frankie, "request_changes", 1);
    const hold = await documentHold(db, d);
    expect(hold?.verdicts.map((v) => v.reviewer)).toEqual([frankieName]);
    const view = await getReviewView(db, d, as(owner), cipher);
    expect(view.stateLine?.sentence).toBe(
      `On hold: ${frankieName} changed their verdict on Directions overview B ${s.slice(0, 4)} to request changes after this was written.`,
    );
    // The late item's notice is not shown beside the hold: the hold is the one notice. It stays in the count.
    const listed = await listInputThreads(db, { documentId: d, viewer: as(owner) });
    expect(listed.notices).toEqual([]);
    expect(listed.total).toBe(1);
    // The owner's Waiting for me has the hold, not the late-verdict item for it.
    const list = await waiting(owner);
    expect((list.summary?.lateVerdicts ?? []).some((a) => a.documentId === d)).toBe(false);
    expect((list.summary?.held ?? []).some((a) => a.documentId === d)).toBe(true);
    // verdict_change_names_hold (E7): on the input, the after-change line names the hold, the same on every read.
    const title = `Critique ${s.slice(0, 4)}`;
    for (let i = 0; i < 2; i++) {
      const input = await getReviewView(db, x, as(owner), cipher);
      const late = input.reviewers.find((r) => r.verdict === "changes_requested")?.verdictLate;
      expect(late).toEqual({ title, router: null, heldFor: ownerName });
      expect(verdictChangedAfterText(late!)).toBe(
        `Too late for the run already started. ${title} is on hold for ${ownerName}, who will see your change.`,
      );
      expect(reviewPayload(input).reviewText).toContain(verdictChangeHeldText(title, ownerName));
    }

    // Back to approve: no hold (good news is only a late item).
    const y = await overview(`Directions overview C ${s.slice(0, 4)}`);
    await verdict(y, frankie, "request_changes", 1);
    const e = await critique(y, `Critique C ${s.slice(0, 4)}`);
    await verdict(y, frankie, "approve", 1);
    expect(await documentHold(db, e)).toBeNull();
  });

  it("Review as is clears it (History, re-asks reviewers, verdicts allowed); a person's own edit does not", async () => {
    const x = await overview(`Directions overview D ${s.slice(0, 4)}`);
    const d = await critique(x);
    await newVersion(x, "Go south.");
    // The owner's own edit of the held document does not end the hold.
    await newVersion(d, `Edited by hand.\n\nSee [the overview](/d/${x}) here.`);
    expect(await documentHold(db, d)).not.toBeNull();
    // A reader cannot send it to review as is.
    await expect(clearInputChange(db, { documentId: d, viewer: as(reader) })).rejects.toThrow(
      "document_review_forbidden",
    );
    await clearInputChange(db, { documentId: d, viewer: as(owner) });
    expect(await documentHold(db, d)).toBeNull();
    const event = await db.documentReviewEvent.findFirst({ where: { documentId: d }, orderBy: { createdAt: "desc" } });
    expect(event).toMatchObject({ kind: "review_as_is", actorPrincipalId: owner.id });
    // History names the person and the input version it was sent on as against (S-8, critique §3 verbatim).
    const asIs = (await getReviewView(db, d, as(owner), cipher)).events.find((e) => e.kind === "review_as_is");
    expect(`${asIs?.actorName} ${asIs?.text}`).toBe(
      `${ownerName} sent it to review as is (Directions overview D ${s.slice(0, 4)} v2).`,
    );
    const revList = await waiting(rev);
    expect(revList.rows.some((r) => r.documents.some((doc) => doc.id === d && doc.asksYou))).toBe(true);
    await verdict(d, rev, "approve", 2);
    // A later input version holds it again.
    await newVersion(x, "Go up.");
    expect((await documentHold(db, d))?.inputs[0]).toMatchObject({ from: 2, to: 3 });
  });

  it("rewrite: starts its agent once with the verdict change, keeps secrets out, reads rewriting, back on hold without a version, cleared by the agent's version; its dependents hold and nothing runs", async () => {
    const x = await overview(`Directions overview E ${s.slice(0, 4)}`);
    const d = await critique(x);
    const later = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: `Plan E ${s.slice(0, 4)}`,
        markdown: `From [the critique](/d/${d}).`,
      })
    ).id;
    await submitForReview(db, cipher, { documentId: later, viewer: as(owner), reviewers: [rev.id] });
    await verdict(x, frankie, "request_changes", 1, `Rotate ${SECRET} before this ships`);
    expect(await documentHold(db, d)).not.toBeNull();
    // A reader cannot rewrite it; a document not on hold refuses a rewrite.
    await expect(
      sendWithInputThreads(db, deps, { documentId: d, viewer: as(reader), threadIds: [], rewrite: true }),
    ).rejects.toThrow();
    await expect(
      sendWithInputThreads(db, deps, { documentId: later, viewer: as(owner), threadIds: [], rewrite: true }),
    ).rejects.toThrow("document_not_on_hold");

    start.mockClear();
    const out = await sendWithInputThreads(db, deps, {
      documentId: d,
      viewer: as(owner),
      threadIds: [],
      rewrite: true,
      // The sender's note (#721 E1) goes with the rewrite too, redacted.
      instruction: `Mind the tone; key ${SECRET}`,
    });
    expect(start).toHaveBeenCalledTimes(1);
    const asked = (await getReviewView(db, d, as(owner), cipher)).events.find((e) => e.kind === "rewrite_requested");
    expect(`${asked?.actorName} ${asked?.text}`).toBe(`${ownerName} asked ${agentName} to rewrite it.`);
    const again = await sendWithInputThreads(db, deps, {
      documentId: d,
      viewer: as(owner),
      threadIds: [],
      rewrite: true,
    });
    expect(again).toMatchObject({ runId: out.runId, alreadyRewriting: true });
    expect(start).toHaveBeenCalledTimes(1);
    // One run: the fixed thread and the verdict change, brought in; no secret value anywhere it wrote.
    const threads = await db.commentThread.findMany({ where: { documentId: d }, include: { comments: true } });
    expect(threads.map((t) => t.sentRunId)).toEqual([out.runId, out.runId]);
    const bodies = threads.flatMap((t) => t.comments.map((c) => c.body)).join("\n");
    expect(bodies).toContain("Rewrite this document from its inputs as they are now");
    expect(bodies).toContain(
      `${frankieName} changed their verdict on "Directions overview E ${s.slice(0, 4)}" to request changes`,
    );
    expect(bodies).not.toContain(SECRET);
    const run = await db.run.findUniqueOrThrow({ where: { id: out.runId }, include: { codingRun: true } });
    expect(JSON.stringify(run)).not.toContain(SECRET);
    expect(JSON.stringify(run)).toContain("Mind the tone; key ");
    expect(bodies).not.toContain("Mind the tone");
    expect(
      (await db.documentReviewEvent.findFirst({ where: { documentId: d, kind: "rewrite_requested" } }))
        ?.actorPrincipalId,
    ).toBe(owner.id);

    const rewriting = await getReviewView(db, d, as(owner), cipher);
    expect(rewriting.stateLine?.label).toBe(rewritingLabel(agentName));
    expect(rewriting.stateLine?.sentence).toContain(`${agentName} is rewriting this from`);
    expect(JSON.stringify(reviewPayload(rewriting))).not.toContain(SECRET);
    expect((await waiting(owner)).summary?.held?.some((a) => a.documentId === d)).toBe(false);

    // The run ends without a new version: back on hold, saying so.
    await db.run.update({ where: { id: out.runId }, data: { status: "failed", finishedAt: new Date() } });
    const back = await getReviewView(db, d, as(owner), cipher);
    expect(back.stateLine?.label).toBe(ON_HOLD_LABEL);
    expect(back.stateLine?.sentence).toContain(`${agentName} stopped without a new version.`);

    // A second rewrite writes a version: the hold ends, and the document written from it goes on hold. No run starts.
    start.mockClear();
    const second = await sendWithInputThreads(db, deps, {
      documentId: d,
      viewer: as(owner),
      threadIds: [],
      rewrite: true,
    });
    const v = await newVersion(d, `Rewritten.\n\nSee [the overview](/d/${x}) here.`);
    await db.documentVersion.updateMany({ where: { documentId: d, number: v.number }, data: { runId: second.runId } });
    await db.run.update({ where: { id: second.runId }, data: { status: "succeeded", finishedAt: new Date() } });
    expect(await documentHold(db, d)).toBeNull();
    const dependent = await documentHold(db, later);
    expect(dependent?.inputs.map((i) => i.id)).toEqual([d]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(holdSentence({ inputs: [{ title: "A", from: 1, to: 2, inReview: false }], verdicts: [] })).toBe(
      "On hold: A changed after this was written (v1 → v2).",
    );
  });

  it("a held stage of the owner's feature: Projects says the hold; the feature leaves Your features until its agent rewrites it, then reads rewriting (#721 E6)", async () => {
    const x = await overview(`Directions overview R ${s.slice(0, 4)}`);
    const setId = (
      await db.documentSet.create({
        data: { agentId, ownerId: owner.id, name: `Feature R ${s.slice(0, 4)}`, stage: "Critique" },
        select: { id: true },
      })
    ).id;
    const d = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: `Critique R ${s.slice(0, 4)}`,
        markdown: `Opening line.\n\nSee [the overview](/d/${x}) here.`,
        agentId,
        setId,
      })
    ).id;
    await grant("document", d, rev, "read");
    await submitForReview(db, cipher, { documentId: d, viewer: as(owner), reviewers: [rev.id, owner.id] });
    const moving = async () => (await waiting(owner)).summary?.moving.some((m) => m.id === setId) ?? false;
    const activeRow = async (p: Principal) =>
      ((await listWork(db, p.id, { tab: "active", cipher })) as WorkList).rows.find((r) => r.id === setId);
    const projectRow = async (p: Principal) =>
      (await listProjects(db, p.id, { done: false })).rows.find((r) => r.id === setId);
    // Not held: while it asks its owner (a reviewer) it is theirs to do; once they approve it waits on rev, and the
    // feature moves on without them.
    expect(await moving()).toBe(false);
    await verdict(d, owner, "approve", 1);
    expect(await moving()).toBe(true);

    await newVersion(x, "Go south.\n\nThen west.");
    expect(await documentHold(db, d)).not.toBeNull();
    // Held: an owner item (Waiting for me's held rows), so not a feature moving without them; rows and Projects say
    // the hold and its owner.
    expect(await moving()).toBe(false);
    expect((await activeRow(owner))?.waitingOn).toBe(heldWaitingText(YOU));
    expect((await projectRow(owner))?.waitingOn).toBe(heldWaitingText(YOU));
    expect((await projectRow(rev))?.waitingOn).toBe(heldWaitingText(ownerName));
    await sameCount(owner);

    // Its agent rewriting it: it waits on that run, as the state line says, and the feature is back under Your
    // features (nothing asks the owner until the run ends).
    const out = await sendWithInputThreads(db, deps, {
      documentId: d,
      viewer: as(owner),
      threadIds: [],
      rewrite: true,
    });
    expect((await activeRow(owner))?.waitingOn).toBe(rewritingLabel(agentName));
    expect((await activeRow(rev))?.waitingOn).toBe(rewritingLabel(agentName));
    expect((await projectRow(owner))?.waitingOn).toBe(rewritingLabel(agentName));
    expect(await moving()).toBe(true);
    expect((await waiting(owner)).summary?.held?.some((a) => a.documentId === d)).toBe(false);
    await sameCount(owner);

    // The run ends without a version: on hold again, waiting for its owner.
    await db.run.update({ where: { id: out.runId }, data: { status: "failed", finishedAt: new Date() } });
    expect((await activeRow(owner))?.waitingOn).toBe(heldWaitingText(YOU));
    expect(await moving()).toBe(false);
    await sameCount(owner);
  });

  it("review order on the panel (E3) and the input's banner showing its dependent's hold (E6)", async () => {
    const x = await overview(`Directions overview O ${s.slice(0, 4)}`);
    const d = await critique(x, `Critique O ${s.slice(0, 4)}`);
    // rev reviews the critique, not the overview (Frankie and agentOwner do), and can read both: told to do the
    // overview first, linked. A reviewer who cannot read the overview is never told its title.
    const view = await getReviewView(db, d, as(rev), cipher);
    expect(view.can.review).toBe(true);
    expect(view.doAfter).toEqual({
      documentId: x,
      title: `Directions overview O ${s.slice(0, 4)}`,
      pagePath: `/d/${x}`,
    });
    expect(reviewPayload(view).reviewText).toContain(doThisAfterText(`Directions overview O ${s.slice(0, 4)}`));
    const blind = await db.principal.create({ data: { subject: `it-hold-blind-${s}` } });
    try {
      await grant("document", d, blind, "comment");
      await submitForReview(db, cipher, { documentId: d, viewer: as(owner), reviewers: [rev.id, owner.id, blind.id] });
      expect((await getReviewView(db, d, as(blind), cipher)).doAfter).toBeNull();
    } finally {
      await db.documentReviewer.deleteMany({ where: { principalId: blind.id } });
      await db.resourceGrant.deleteMany({ where: { granteePrincipalId: blind.id } });
      await db.principal.delete({ where: { id: blind.id } });
    }
    // Once rev has given a verdict, nothing more to order.
    await verdict(d, rev, "approve", 1);
    expect((await getReviewView(db, d, as(rev), cipher)).doAfter).toBeNull();
    // Not held yet: the overview's page names no hold.
    expect((await getReviewView(db, x, as(owner), cipher)).dependentHold).toBeNull();

    // A new overview version holds the critique: the overview's page shows that hold, its owner named.
    await newVersion(x, "Go south.\n\nThen west.");
    const own = await getReviewView(db, x, as(owner), cipher);
    expect(own.dependentHold).toMatchObject({
      documentId: d,
      title: `Critique O ${s.slice(0, 4)}`,
      owner: YOU,
      rewriting: null,
    });
    expect(dependentHoldText(own.dependentHold!.title, YOU, null)).toBe(
      `Critique O ${s.slice(0, 4)}: ${heldWaitingText(YOU)}`,
    );
    expect((await getReviewView(db, x, as(rev), cipher)).dependentHold?.owner).toBe(ownerName);
    expect(reviewPayload(own).reviewText).toContain(dependentHoldText(`Critique O ${s.slice(0, 4)}`, YOU, null));
    // Frankie reviews the overview but cannot read the critique: never told about it.
    expect((await getReviewView(db, x, as(frankie), cipher)).dependentHold).toBeNull();
    // Its agent rewriting it: the overview's page says so.
    await sendWithInputThreads(db, deps, { documentId: d, viewer: as(owner), threadIds: [], rewrite: true });
    expect((await getReviewView(db, x, as(owner), cipher)).dependentHold?.rewriting).toBe(agentName);
  });

  it("an approval of the input starts no router while a document written from it is held; the input's routing says why", async () => {
    const x = await overview(`Directions overview F ${s.slice(0, 4)}`);
    const d = await critique(x);
    await newVersion(x, "Go south.");
    await verdict(x, frankie, "approve", 2);
    const event = await db.documentReviewEvent.findFirstOrThrow({
      where: { documentId: x, kind: "approved", versionNumber: 2 },
    });
    expect(await routerHeldBy(db, { documentId: x, setId: null, eventKind: "approved" })).toMatchObject({ id: d });
    expect(await routerHeldBy(db, { documentId: x, setId: null, eventKind: "changes_requested" })).toBeNull();
    const job = await db.reviewJob.create({ data: { reviewEventId: event.id, documentId: x, routerAgentId: agentId } });
    const dispatch = vi.fn();
    const out = await startRouterRun(
      { db, executor, dispatch },
      {
        routerAgentId: agentId,
        task: "t",
        triggeredById: null,
        jobId: job.id,
        documentIds: [],
        trigger: "review_action",
      },
    );
    expect(out).toEqual({ refused: "document_on_hold" });
    expect(dispatch).not.toHaveBeenCalled();
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).outcome).toBe("document_on_hold");
  });

  it("never holds an approved document; an agent-written document submitted after its input changed is held at once", async () => {
    const x = await overview(`Directions overview G ${s.slice(0, 4)}`);
    const d = await critique(x);
    await verdict(d, rev, "approve", 1);
    await verdict(d, owner, "approve", 1);
    await newVersion(x, "Go south.");
    expect(await documentHold(db, d)).toBeNull();

    // The agent's run started before the input changed; it published after, and submitted.
    const y = await overview(`Directions overview H ${s.slice(0, 4)}`);
    const v1 = await db.documentVersion.findFirstOrThrow({ where: { documentId: y, number: 1 } });
    const run = await db.run.create({
      data: { agentId, status: "succeeded", trigger: "manual", startedAt: new Date(v1.createdAt.getTime() + 1) },
    });
    await newVersion(y, "Go south.");
    const e = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: `Critique H ${s.slice(0, 4)}`,
        markdown: `See [the overview](/d/${y}) here.`,
        agentId,
      })
    ).id;
    await db.documentVersion.updateMany({ where: { documentId: e }, data: { runId: run.id } });
    await submitForReview(db, cipher, { documentId: e, viewer: as(owner), reviewers: [rev.id] });
    expect((await documentHold(db, e))?.inputs[0]).toMatchObject({ id: y, from: 1, to: 2 });
    expect((await waiting(owner)).summary?.held?.some((a) => a.documentId === e)).toBe(true);
  });
  it("an approval starts its router when the only held dependent is held by another input (C-2)", async () => {
    const x = await overview(`Directions overview I ${s.slice(0, 4)}`);
    const z = await overview(`Other input I ${s.slice(0, 4)}`);
    // Written from both: x and z.
    const both = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: `Critique I ${s.slice(0, 4)}`,
        markdown: `Opening.\n\nSee [x](/d/${x}) and [z](/d/${z}).`,
        agentId,
      })
    ).id;
    await db.documentVersion.updateMany({
      where: { documentId: both },
      data: { inputVersions: { [x]: 1, [z]: 1 } },
    });
    await submitForReview(db, cipher, { documentId: both, viewer: as(owner), reviewers: [rev.id] });
    // z changes: the dependent is held, but by z, not by x.
    await newVersion(z, "Changed.");
    expect((await documentHold(db, both))?.inputs.map((i) => i.id)).toEqual([z]);
    expect(await routerHeldBy(db, { documentId: x, setId: null, eventKind: "approved" })).toBeNull();
    // And by z's own approval it is.
    expect(await routerHeldBy(db, { documentId: z, setId: null, eventKind: "approved" })).toMatchObject({ id: both });
  });

  it("the skipped start keeps naming the held document after the hold clears (C-10)", async () => {
    const x = await overview(`Directions overview J ${s.slice(0, 4)}`);
    const d = await critique(x, `Critique J ${s.slice(0, 4)}`);
    await newVersion(x, "Go south.");
    await verdict(x, frankie, "approve", 2);
    const event = await db.documentReviewEvent.findFirstOrThrow({
      where: { documentId: x, kind: "approved", versionNumber: 2 },
    });
    const job = await db.reviewJob.create({ data: { reviewEventId: event.id, documentId: x, routerAgentId: agentId } });
    await startRouterRun(
      { db, executor, dispatch: vi.fn() },
      {
        routerAgentId: agentId,
        task: "t",
        triggeredById: null,
        jobId: job.id,
        documentIds: [],
        trigger: "review_action",
      },
    );
    expect((await db.reviewJob.findUniqueOrThrow({ where: { id: job.id } })).queuedDocumentIds).toEqual([d]);
    await clearInputChange(db, { documentId: d, viewer: as(owner) });
    expect(await documentHold(db, d)).toBeNull();
    const view = await getReviewView(db, x, as(owner), cipher);
    const decisions = (view.routing?.jobs ?? []).map((j) => j.decision);
    expect(decisions).toContain(`Critique J ${s.slice(0, 4)} is on hold; its owner decides.`);
  });

  it("two rewrite asks at the same moment start one run (C-3); an ordinary send while on hold is the rewrite", async () => {
    const x = await overview(`Directions overview K ${s.slice(0, 4)}`);
    const d = await critique(x, `Critique K ${s.slice(0, 4)}`);
    await newVersion(x, "Go south.");
    expect(await documentHold(db, d)).not.toBeNull();
    start.mockClear();
    const [a, b] = await Promise.all([
      sendWithInputThreads(db, deps, { documentId: d, viewer: as(owner), threadIds: [], rewrite: true }),
      sendWithInputThreads(db, deps, { documentId: d, viewer: as(editor), threadIds: [], rewrite: true }),
    ]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(a.runId).toBe(b.runId);
    expect([a.alreadyRewriting, b.alreadyRewriting].filter(Boolean)).toHaveLength(1);
    expect(await db.documentReviewEvent.count({ where: { documentId: d, kind: "rewrite_requested" } })).toBe(1);

    // An ordinary comment send (not marked a rewrite) on another held document starts the rewrite, carrying it.
    const y = await overview(`Directions overview L ${s.slice(0, 4)}`);
    const e = await critique(y, `Critique L ${s.slice(0, 4)}`);
    await newVersion(y, "Go south.");
    const thread = await createThread(db, cipher, {
      documentId: e,
      viewer: as(owner),
      anchor: { type: "text", quote: "Opening line.", prefix: "", suffix: "\n\nSee" },
      body: "Tighten the opening.",
    });
    start.mockClear();
    const sent = await sendWithInputThreads(db, deps, {
      documentId: e,
      viewer: as(owner),
      threadIds: [thread.threadId],
    });
    expect(start).toHaveBeenCalledTimes(1);
    const threads = await db.commentThread.findMany({ where: { documentId: e }, include: { comments: true } });
    expect(threads.every((t) => t.sentRunId === sent.runId)).toBe(true);
    expect(threads.flatMap((t) => t.comments.map((c) => c.body)).join("\n")).toContain(
      "Rewrite this document from its inputs as they are now",
    );
    expect(await db.documentReviewEvent.count({ where: { documentId: e, kind: "rewrite_requested" } })).toBe(1);
  });

  it("stopped_document_never_on_hold (X2): Stop clears the hold, its buttons and the owner item; a send to its agent starts nothing (X1)", async () => {
    const x = await overview(`Directions overview X2 ${s.slice(0, 4)}`);
    const set = await db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `it-hold-x2-${s}` } });
    const d = (
      await createDocument(db, cipher, {
        ownerId: owner.id,
        title: `Critique X2 ${s.slice(0, 4)}`,
        markdown: `Opening line.\n\nSee [the overview](/d/${x}) here.`,
        agentId,
        setId: set.id,
      })
    ).id;
    await submitForReview(db, cipher, { documentId: d, viewer: as(owner), reviewers: [rev.id, owner.id] });
    await newVersion(x, "Go south.");
    expect(await documentHold(db, d)).not.toBeNull();
    expect(((await waiting(owner)).summary?.held ?? []).some((a) => a.documentId === d)).toBe(true);
    const thread = await createThread(db, cipher, {
      documentId: d,
      viewer: as(owner),
      anchor: { type: "text", quote: "Opening line.", prefix: "", suffix: "\n\nSee" },
      body: "Tighten the opening.",
    });

    await setWorkState(db, cipher, {
      target: { setId: set.id },
      state: "stopped",
      reason: "wrapping up",
      viewer: as(owner),
    });

    // Never on hold once stopped: no hold line, no Rewrite / Review as is, no owner item, nobody asked.
    expect(await documentHold(db, d)).toBeNull();
    const view = await getReviewView(db, d, as(owner), cipher);
    expect(view.hold ?? null).toBeNull();
    expect(view.stateLine?.label).not.toBe(ON_HOLD_LABEL);
    const text = reviewPayload(view).reviewText;
    expect(text).not.toContain(ON_HOLD_LABEL);
    expect(text).not.toContain("rewrites it or sends it to review as is");
    expect(reviewPayload(view)).not.toHaveProperty("hold");
    expect(((await waiting(owner)).summary?.held ?? []).some((a) => a.documentId === d)).toBe(false);
    expect((await waiting(rev)).rows.some((r) => r.documents.some((doc) => doc.id === d && doc.asksYou))).toBe(false);

    // The rewrite, and any send to its agent, starts nothing: work_parked says why.
    start.mockClear();
    await expect(
      sendWithInputThreads(db, deps, { documentId: d, viewer: as(owner), threadIds: [], rewrite: true }),
    ).rejects.toThrow("work_parked");
    await expect(
      sendWithInputThreads(db, deps, { documentId: d, viewer: as(owner), threadIds: [thread.threadId] }),
    ).rejects.toThrow("work_parked");
    expect(start).not.toHaveBeenCalled();
    expect(await db.commentThread.count({ where: { documentId: d, sentRunId: { not: null } } })).toBe(0);

    // Reopened: the hold is back (it still holds), and its owner is asked again.
    await setWorkState(db, cipher, { target: { setId: set.id }, state: null, viewer: as(owner) });
    expect(await documentHold(db, d)).not.toBeNull();

    // Frank's case (C2): the hold came from a reviewer changing their verdict on the input; stopping the Critique
    // shows no late-verdict item and no late notice in its place.
    const y = await overview(`Directions overview X2b ${s.slice(0, 4)}`);
    const e = await critique(y, `Critique X2b ${s.slice(0, 4)}`);
    const setB = await db.documentSet.create({ data: { agentId, ownerId: owner.id, name: `it-hold-x2b-${s}` } });
    await db.document.update({ where: { id: e }, data: { setId: setB.id } });
    await verdict(y, frankie, "approve", 1);
    await verdict(y, frankie, "request_changes", 1);
    expect(await documentHold(db, e)).not.toBeNull();
    await setWorkState(db, cipher, { target: { setId: setB.id }, state: "stopped", reason: "done", viewer: as(owner) });
    expect(await documentHold(db, e)).toBeNull();
    for (const who of [owner]) {
      const list = await waiting(who);
      expect((list.summary?.lateVerdicts ?? []).some((a) => a.documentId === e)).toBe(false);
      expect((list.summary?.held ?? []).some((a) => a.documentId === e)).toBe(false);
    }
    expect((await listInputThreads(db, { documentId: e, viewer: as(owner) })).notices).toEqual([]);
    expect(await lateNoteNotices(db, { documentId: e, viewer: as(owner) })).toEqual([]);
  });

  it("a choice (choose_plan_option) is refused while the chosen option is on hold (C-7)", async () => {
    const x = await overview(`Directions overview M ${s.slice(0, 4)}`);
    const set = await db.documentSet.create({ data: { agentId, ownerId: owner.id } });
    const option = async (label: string) => {
      const id = await critique(x, `Option ${label} ${s.slice(0, 4)}`);
      await db.document.update({ where: { id }, data: { setId: set.id, option: `option-${label}` } });
      return id;
    };
    const a = await option("a");
    const b = await option("b");
    await newVersion(x, "Go south.");
    expect(await documentHold(db, a)).not.toBeNull();
    await expect(
      chooseOption(db, cipher, { documentId: a, viewer: as(owner), versionNumber: 1, reject: [b] }),
    ).rejects.toThrow("document_on_hold");
    expect((await db.document.findUniqueOrThrow({ where: { id: b } })).reviewState).toBe("in_review");
  });
  it("a routed send-back whose round is open is held too: Frankie reverses after a first Request changes (S-1)", async () => {
    const x = await overview(`Directions overview N ${s.slice(0, 4)}`);
    const d = await critique(x, `Critique N ${s.slice(0, 4)}`);
    await db.document.update({ where: { id: d }, data: { routerAgentId: agentId } });
    // A first reviewer asks for changes; the owner still owes a verdict: "In review · 1 of 2".
    await verdict(d, rev, "request_changes", 1);
    expect((await db.document.findUniqueOrThrow({ where: { id: d } })).reviewState).toBe("changes_requested");
    expect(await documentHold(db, d)).toBeNull();
    // Frankie reverses on the input: the Critique is on hold, and the owner's verdict is refused.
    await verdict(x, frankie, "request_changes", 1);
    expect((await documentHold(db, d))?.verdicts.map((v) => v.reviewer)).toEqual([frankieName]);
    const view = await getReviewView(db, d, as(owner), cipher);
    expect(view.stateLine?.label).toBe(ON_HOLD_LABEL);
    await expect(verdict(d, owner, "approve", 1)).rejects.toThrow("document_on_hold");
  });

  it("a set on hold never reads its router deciding while a router job waits on it: Work and Active agree (#721 R7)", async () => {
    const x = await overview(`Directions overview W ${s.slice(0, 4)}`);
    const d = await critique(x, `Critique W ${s.slice(0, 4)}`);
    const setId = (
      await db.documentSet.create({
        data: { agentId, ownerId: owner.id, name: `held-${s}`, routerAgentId: agentId, stage: "Critique" },
        select: { id: true },
      })
    ).id;
    await db.document.update({ where: { id: d }, data: { setId, routerAgentId: agentId } });
    // A verdict arrived and its router job waits to settle: before the hold, the row says the router is deciding.
    const event = await db.documentReviewEvent.create({
      data: { documentId: d, kind: "approved", fromState: "in_review", toState: "in_review", versionNumber: 1 },
    });
    await db.reviewJob.create({
      data: {
        reviewEventId: event.id,
        setId,
        routerAgentId: agentId,
        outcome: "settling",
        settleUntil: new Date(Date.now() + 60_000),
      },
    });
    const row = async () =>
      ((await listWork(db, owner.id, { tab: "active", cipher })) as WorkList).rows.find((r) => r.id === setId);
    expect((await row())?.decision).toMatch(/is deciding what starts next…$/u);
    // The input changes: the Critique is on hold. Its owner decides, so no surface says the router is deciding.
    await newVersion(x, "Go south.\n\nThen west.");
    expect(await documentHold(db, d)).not.toBeNull();
    const held = await row();
    expect(held?.decision ?? "").not.toMatch(/is deciding/u);
    expect(held?.working?.stage?.kind).not.toBe("deciding");
  });

  it("on hold: Force approve and Reject are the owner's override only, nobody's while rewriting; a guest reviewer gets the title-free line (S-2, S-3)", async () => {
    const x = await overview(`Directions overview O ${s.slice(0, 4)}`);
    const d = await critique(x, `Critique O ${s.slice(0, 4)}`);
    await db.document.update({ where: { id: d }, data: { finalApproverId: rev.id } });
    await newVersion(x, "Go south.");
    // The final approver (not the owner): neither offered nor allowed.
    const approverView = await getReviewView(db, d, as(rev), cipher);
    expect(approverView.can.force).toBe(false);
    await expect(forceApprove(db, cipher, { documentId: d, viewer: as(rev), note: "ship" })).rejects.toThrow(
      "document_on_hold",
    );
    // The owner keeps it, with the override line in MCP's reviewText.
    const ownerView = await getReviewView(db, d, as(owner), cipher);
    expect(ownerView.can.force).toBe(true);
    expect(reviewPayload(ownerView).reviewText).toContain(
      `Force approve: This is on hold because Directions overview O ${s.slice(0, 4)} changed. Approving now hands the old version on.`,
    );
    // A guest reviewer: the hold line with no titles or names, and no verdict buttons.
    const link = await db.documentShareLink.create({
      data: {
        documentId: d,
        tokenHash: createHash("sha256").update(randomUUID()).digest("hex"),
        permission: "comment",
        expiresAt: new Date(Date.now() + 86_400_000),
        createdById: owner.id,
      },
    });
    const guest = await db.documentGuest.create({ data: { shareLinkId: link.id, name: "Gus" } });
    await db.documentReviewer.create({ data: { documentId: d, guestId: guest.id } });
    const guestView = await getReviewView(
      db,
      d,
      { kind: "guest", guestId: guest.id, shareLinkId: link.id, permission: "comment" },
      cipher,
    );
    expect(guestView.can.review).toBe(false);
    expect(guestView.stateLine?.label).toBe(ON_HOLD_LABEL);
    expect(guestView.stateLine?.sentence).toBe("On hold: an input changed after this was written (v1 → v2).");
    expect(guestView.hold?.owner).toBe("its owner");
    expect(JSON.stringify(guestView.hold)).not.toContain("Directions overview O");
    // While its agent rewrites it, nobody: not even the owner.
    await sendWithInputThreads(db, deps, { documentId: d, viewer: as(owner), threadIds: [], rewrite: true });
    const rewriting = await getReviewView(db, d, as(owner), cipher);
    expect(rewriting.can.force).toBe(false);
    await expect(forceApprove(db, cipher, { documentId: d, viewer: as(owner), note: "ship" })).rejects.toThrow(
      "document_on_hold",
    );
  });
  it("the last reviewer changes their verdict after the router carried the stage on: accepted, the critique is held, its owner is asked (E4)", async () => {
    const x = await overview(`Directions overview E4 ${s.slice(0, 4)}`);
    // The last reviewer approves: the overview is accepted and the loop writes the Critique from it.
    await verdict(x, agentOwner, "approve", 1);
    const d = await critique(x, `Critique E4 ${s.slice(0, 4)}`);
    // The router carries the stage into the Critique (a stage close: replaced, marked "stage").
    await db.$transaction([
      db.document.update({ where: { id: x }, data: { reviewState: "replaced", replacedById: d } }),
      db.documentReviewEvent.create({
        data: {
          documentId: x,
          kind: "replaced",
          fromState: "approved",
          toState: "replaced",
          versionNumber: 1,
          declinedBy: "stage",
        },
      }),
    ]);
    const before = await getReviewView(db, x, as(frankie), cipher);
    expect((await getReviewView(db, x, as(owner), cipher)).replacedBy?.carried).toBe(true);
    // The panel offers the change, and it is recorded.
    expect(before.can.review).toBe(true);
    const after = await verdict(x, frankie, "request_changes", 1, "Wrong direction.");
    expect(after.state).toBe("replaced");
    expect(after.reviewers.find((r) => r.me)).toMatchObject({ verdict: "changes_requested", current: true });
    const event = await db.documentReviewEvent.findFirst({
      where: { documentId: x, kind: "changes_requested" },
      orderBy: { createdAt: "desc" },
    });
    expect(event).toMatchObject({ fromState: "replaced", toState: "replaced" });
    // The Critique goes on hold, and its owner is asked.
    const hold = await documentHold(db, d);
    expect(hold?.verdicts.map((v) => v.reviewer)).toEqual([frankieName]);
    const list = await waiting(owner);
    expect((list.summary?.held ?? []).some((a) => a.documentId === d)).toBe(true);
    await sameCount(owner);
    await sameCount(frankie);
    // Only a listed reviewer: anyone else is still refused.
    await expect(verdict(x, reader, "approve", 1)).rejects.toThrow();
    // A closed stage that was not carried (a real replacement) takes no verdict.
    const y = await overview(`Directions overview E4b ${s.slice(0, 4)}`);
    const z = await overview(`Directions overview E4c ${s.slice(0, 4)}`);
    await db.document.update({ where: { id: y }, data: { reviewState: "replaced", replacedById: z } });
    expect((await getReviewView(db, y, as(frankie), cipher)).can.review).toBe(false);
    await expect(verdict(y, frankie, "request_changes", 1)).rejects.toThrow();
  });

  describe("a brief edited while its project is going (#721 R8-4)", () => {
    /** A run of the router for a job on `on` (a document, or a set), and the agent run it started. */
    const startedFrom = async (on: { documentId?: string; setId?: string }) => {
      const routerRun = (await db.run.create({ data: { agentId, status: "succeeded" } })).id;
      await db.reviewJob.create({
        data: {
          reviewEventId: `hold-brief-${randomUUID()}`,
          routerAgentId: agentId,
          routerRunId: routerRun,
          outcome: "started",
          setId: on.setId ?? null,
          documentId: on.setId ? null : on.documentId!,
        },
      });
      return (await db.run.create({ data: { agentId, status: "succeeded", parentRunId: routerRun } })).id;
    };
    const stage = async (stageLabel: string, runId: string, title: string, markdown: string) => {
      const set = (
        await db.documentSet.create({
          data: {
            agentId,
            ownerId: owner.id,
            name: `${stageLabel.toLowerCase()}-${randomUUID().slice(0, 6)}`,
            stage: stageLabel,
            routerAgentId: agentId,
            createdByRunId: runId,
          },
        })
      ).id;
      const id = (await createDocument(db, cipher, { ownerId: owner.id, title, markdown, agentId, setId: set, runId }))
        .id;
      await submitForReview(db, cipher, { documentId: id, viewer: as(owner), reviewers: [rev.id] });
      return { set, id };
    };
    /** Brief v1 handed off: Directions overview → Critique → Proposal, each in review; then the owner writes v2. */
    const project = async () => {
      const brief = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: `Brief ${randomUUID().slice(0, 4)}`,
          markdown: "# B",
        })
      ).id;
      await db.document.update({ where: { id: brief }, data: { routerAgentId: agentId, reviewState: "finished" } });
      const dirs = await stage(
        "Directions",
        await startedFrom({ documentId: brief }),
        "Directions overview",
        `# O\n\n[brief](/d/${brief})`,
      );
      const option = (
        await createDocument(db, cipher, {
          ownerId: owner.id,
          title: "Direction A",
          markdown: `# A\n\n[brief](/d/${brief})`,
          agentId,
          setId: dirs.set,
        })
      ).id;
      await db.document.update({ where: { id: option }, data: { option: "A" } });
      await submitForReview(db, cipher, { documentId: option, viewer: as(owner), reviewers: [rev.id] });
      const crit = await stage(
        "Critique",
        await startedFrom({ setId: dirs.set }),
        "Critique",
        `# C\n\n[overview](/d/${dirs.id})`,
      );
      const prop = await stage(
        "Proposal",
        await startedFrom({ setId: crit.set }),
        "Proposal",
        `# P\n\n[brief](/d/${brief})`,
      );
      await newVersion(brief, "# B v2");
      return {
        brief,
        overview: dirs.id,
        critique: crit.id,
        proposal: prop.id,
        option,
        sets: [dirs.set, crit.set, prop.set],
      };
    };

    it("labels on a brief-held overview are Redo the Directions from v2 and Keep the Directions", async () => {
      const p = await project();
      const view = await getReviewView(db, p.overview, as(owner), cipher);
      expect(view.hold?.facts.brief).toEqual({ stage: "Directions", version: 2 });
      expect(redoStageText("Directions", 2)).toBe("Redo the Directions from v2");
      expect(keepStageText("Directions")).toBe("Keep the Directions");
      const held = (await waiting(owner)).summary!.held!.find((h) => h.documentId === p.overview)!;
      expect(held.hold.brief).toEqual({ stage: "Directions", version: 2 });
      // A draft option of the same set, held by the same edit, is not the stage: no Redo on it (Fable I8).
      expect((await documentHold(db, p.option))?.brief ?? null).toBeNull();
    });

    it("redo on a brief-held overview replaces the Critique and Proposal built on it", async () => {
      const p = await project();
      await sendWithInputThreads(db, deps, { documentId: p.overview, viewer: as(owner), threadIds: [], rewrite: true });
      for (const id of [p.critique, p.proposal]) {
        const d = await db.document.findUniqueOrThrow({
          where: { id },
          select: { reviewState: true, replacedById: true },
        });
        expect(d).toEqual({ reviewState: "replaced", replacedById: p.overview });
      }
      expect((await db.document.findUniqueOrThrow({ where: { id: p.overview } })).reviewState).toBe("in_review");
      // Editing a handed-off brief never makes a second project: one open project holds its stages.
      const open = (await listProjects(db, owner.id, { done: false })).rows.filter((r) => p.sets.includes(r.id));
      expect(open).toHaveLength(1);
    });

    const stateOf = async (id: string) => (await db.document.findUniqueOrThrow({ where: { id } })).reviewState;

    it("redo also replaces an approved later stage, recorded as redone, not carried (Fable I6, I7)", async () => {
      const p = await project();
      await db.document.update({ where: { id: p.critique }, data: { reviewState: "approved" } });
      await sendWithInputThreads(db, deps, { documentId: p.overview, viewer: as(owner), threadIds: [], rewrite: true });
      expect(await stateOf(p.critique)).toBe("replaced");
      const e = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: p.critique, kind: "replaced" },
        orderBy: { createdAt: "desc" },
      });
      expect(e.declinedBy).toBeNull();
    });

    it("only the owner's explicit Redo closes later stages: a plain send, or another writer's, closes nothing (Fable I4)", async () => {
      const p = await project();
      await sendWithInputThreads(db, deps, { documentId: p.overview, viewer: as(owner), threadIds: [] });
      expect([await stateOf(p.critique), await stateOf(p.proposal)]).toEqual(["in_review", "in_review"]);
      const q = await project();
      await grant("document", q.overview, editor, "write");
      await sendWithInputThreads(db, deps, {
        documentId: q.overview,
        viewer: as(editor),
        threadIds: [],
        rewrite: true,
      });
      expect([await stateOf(q.critique), await stateOf(q.proposal)]).toEqual(["in_review", "in_review"]);
    });

    it("Redo and its closes line are offered only to whom the server does them for (final review I5)", async () => {
      const p = await project();
      await grant("document", p.overview, editor, "write");
      const hold = (await documentHold(db, p.overview))!;
      expect((await holdFacts(db, hold, as(owner))).brief).toBeDefined();
      // Another writer's send is a plain rewrite: their page says Rewrite, not Redo, and promises no closes.
      expect((await holdFacts(db, hold, as(editor))).brief).toBeUndefined();
    });

    it("keep on a brief-held overview clears the hold and leaves the later stages as they are", async () => {
      const p = await project();
      await clearInputChange(db, { documentId: p.overview, viewer: as(owner) });
      expect(await documentHold(db, p.overview)).toBeNull();
      for (const id of [p.critique, p.proposal])
        expect((await db.document.findUniqueOrThrow({ where: { id } })).reviewState).toBe("in_review");
    });
  });
});
