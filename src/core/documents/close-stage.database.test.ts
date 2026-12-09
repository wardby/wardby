/**
 * Closing a stage (close-stage.ts closeStage, #721) against real PostgreSQL: the router's own run closes every open
 * document of a set its loop moved past, replaced by a later stage's document or declined; closed documents keep
 * their state; every refusal changes nothing; the note and label are stored redacted; the router's own close does
 * not route back to it, a person's routes once; Reopen undoes it. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { handleDocumentTool } from "../document-tools.js";
import { attachSecret, createSecret } from "../secrets.js";
import type { Viewer } from "./access.js";
import { createReviewRouterHook, type StartRouter } from "../review-routing/hook.js";
import { carriedIds } from "./carried.js";
import { closeStage, STAGE_CLOSE_REFUSAL_TEXT, stageCloseRefusalOf } from "./close-stage.js";
import { documentSecretValues } from "./redact.js";
import { setReviewActionHook, type ReviewAction } from "./review-hooks.js";
import { forceApprove, getReviewView, reopenDocument, reviewDocument, submitForReview } from "./review.js";
import { createDocument, publishVersion } from "./service.js";

const ROUTER_SECRET = "r0uter-cl0se-stage-secret";

describe.skipIf(!process.env.DATABASE_URL)("closeStage (database)", { timeout: 60_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID().slice(0, 8);
  const owner = `cs-owner-${s}`;
  const r1 = `cs-r1-${s}`;
  const r2 = `cs-r2-${s}`;
  const stranger = `cs-stranger-${s}`;
  const partial = `cs-partial-${s}`;
  const router = `cs-router-${s}`;
  const writer = `cs-writer-${s}`;
  const otherRouter = `cs-other-router-${s}`;
  const asOwner: Viewer = { kind: "principal", principalId: owner };
  const setting = { access: "write", reviewers: [r1], finalApproverId: null, maxNewPerRun: 20, plans: [] };
  let routerRun: string;
  let childRun: string;
  let otherRouterRun: string;
  let otherChildRun: string;
  let asRouter: Viewer;
  let asChild: Viewer;
  let asOtherRouter: Viewer;
  let actions: ReviewAction[] = [];

  beforeAll(async () => {
    for (const id of [owner, r1, r2, stranger, partial]) await db.principal.create({ data: { id, subject: id } });
    for (const id of [router, writer, otherRouter]) {
      await db.agent.create({
        data: {
          id,
          name: id,
          systemPrompt: "p",
          model: "m",
          budgetUsd: 1,
          ownerId: owner,
          router: id !== writer,
          documentTools: setting,
          ...(id === router
            ? {
                loopLabels: [
                  { name: "Carried into critique", superState: "closed", outcome: "replaced" },
                  { name: "Not taken forward", superState: "closed", outcome: "declined" },
                  { name: "Drafting", superState: "working" },
                ],
              }
            : {}),
        },
      });
    }
    await createSecret(`CS_KEY_${s}`, ROUTER_SECRET, owner, cipher, db);
    await attachSecret(router, `CS_KEY_${s}`, owner, db);
    routerRun = (await db.run.create({ data: { agentId: router } })).id;
    childRun = (await db.run.create({ data: { agentId: writer, parentRunId: routerRun } })).id;
    otherRouterRun = (await db.run.create({ data: { agentId: otherRouter } })).id;
    otherChildRun = (await db.run.create({ data: { agentId: writer, parentRunId: otherRouterRun } })).id;
    asRouter = { kind: "agent", agentId: router, runId: routerRun };
    asChild = { kind: "agent", agentId: writer, runId: childRun };
    asOtherRouter = { kind: "agent", agentId: otherRouter, runId: otherRouterRun };
  });
  afterEach(() => setReviewActionHook(undefined));
  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.planSet.deleteMany({ where: { agentId: writer } });
    await db.agentSecret.deleteMany({ where: { agentId: router } });
    await db.secret.deleteMany({ where: { ownerId: owner } });
    await db.run.deleteMany({ where: { agentId: writer } });
    await db.run.deleteMany({ where: { agentId: { in: [router, otherRouter] } } });
    await db.agent.deleteMany({ where: { id: { in: [router, writer, otherRouter] } } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [r1, r2, partial] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner, r1, r2, stranger, partial] } } });
    await db.$disconnect();
  });

  let n = 0;
  /** A set a writer run under the router made, so its router is the router (or the other router). */
  const routedSet = async (other = false, name = `stage-${n++}`) =>
    (
      await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name,
          createdByRunId: other ? otherChildRun : childRun,
          routerAgentId: other ? otherRouter : router,
        },
      })
    ).id;
  const doc = async (setId: string, title = "Direction", agentId: string | undefined = writer) =>
    (await createDocument(db, cipher, { ownerId: owner, title, markdown: `# ${title}`, agentId, setId })).id;
  const submit = (id: string, reviewers = [r1]) =>
    submitForReview(db, cipher, { documentId: id, viewer: asOwner, reviewers });
  const verdict = (id: string, who: string, v: "approve" | "request_changes", versionNumber = 1) =>
    reviewDocument(db, cipher, {
      documentId: id,
      viewer: { kind: "principal", principalId: who },
      verdict: v,
      versionNumber,
    });
  const row = (id: string) => db.document.findUniqueOrThrow({ where: { id } });
  const stateOf = async (id: string) => (await row(id)).reviewState;
  const refusedWith = async (p: Promise<unknown>, cause: string) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe("stage_close_refused");
    expect(stageCloseRefusalOf(err)).toBe(cause);
  };
  const failsWith = async (p: Promise<unknown>, code: string) => {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(code);
  };
  const eventsOf = (ids: string[], kind: string) =>
    db.documentReviewEvent.count({ where: { documentId: { in: ids }, kind } });

  /**
   * Directions: an overview (approved, or with changes requested), three drafts and one approved; the critique in its
   * own set. A changes-requested overview is never carried forward (#721 R8-5): only declined closes it.
   */
  const directions = async (overviewVerdict: "approve" | "request_changes" = "approve") => {
    const setId = await routedSet();
    const overview = await doc(setId, "Overview");
    await submit(overview);
    await verdict(overview, r1, overviewVerdict);
    const drafts = [await doc(setId, "A"), await doc(setId, "B"), await doc(setId, "C")];
    const approved = await doc(setId, "Approved one");
    await submit(approved);
    await verdict(approved, r1, "approve");
    const critique = await doc(await routedSet(), "Critique");
    return { setId, overview, drafts, approved, critique };
  };

  it("replaced: the router closes its directions set; the open ones become replaced by the critique, approved stays", async () => {
    const d = await directions();
    expect(await stateOf(d.overview)).toBe("approved");
    const out = await closeStage(db, cipher, {
      setId: d.setId,
      outcome: "replaced",
      byDocumentId: d.critique,
      viewer: asRouter,
    });
    expect(out.state).toBe("replaced");
    expect(out.closed.sort()).toEqual([...d.drafts].sort());
    for (const id of out.closed) {
      expect(await row(id)).toMatchObject({ reviewState: "replaced", replacedById: d.critique });
      const events = await db.documentReviewEvent.findMany({ where: { documentId: id, kind: "replaced" } });
      expect(events).toHaveLength(1);
      // Marked "stage": the loop carried these points into the critique (#721 CI), not a replacement.
      expect(events[0]).toMatchObject({
        actorRunId: routerRun,
        actorPrincipalId: null,
        toState: "replaced",
        declinedBy: "stage",
      });
      expect((await getReviewView(db, id, asOwner)).replacedBy).toMatchObject({
        id: d.critique,
        title: "Critique",
        carried: true,
      });
    }
    expect(await row(d.approved)).toMatchObject({ reviewState: "approved", replacedById: null });
    expect(await eventsOf([d.approved], "replaced")).toBe(0);
    // Every list reads them "Done · Carried forward" (#721 FR1): the same rule as the page.
    expect([...(await carriedIds(db, [...out.closed, d.approved]))].sort()).toEqual([...out.closed].sort());
    // Every document closed, one approved: the router's own (deferred) close still claims the set's approval.
    expect((await db.documentSet.findUniqueOrThrow({ where: { id: d.setId } })).approvedAt).not.toBeNull();
  });

  it("declined: drafts and changes_requested become rejected (draft → rejected only here)", async () => {
    const d = await directions("request_changes");
    const out = await closeStage(db, cipher, { setId: d.setId, outcome: "declined", viewer: asRouter });
    expect(out.state).toBe("rejected");
    expect(out.closed).toHaveLength(4);
    for (const id of out.closed) {
      expect(await row(id)).toMatchObject({ reviewState: "rejected", replacedById: null });
      const view = await getReviewView(db, id, asOwner);
      expect(view.state).toBe("rejected");
      expect(view.declinedBy).toBeNull();
    }
    const fromDraft = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: d.drafts[0] } });
    expect(fromDraft).toMatchObject({ kind: "rejected", fromState: "draft", toState: "rejected" });
    expect(await stateOf(d.approved)).toBe("approved");
  });

  it("replaced_refused_while_reviewed_document_has_changes_requested", async () => {
    const d = await directions("request_changes");
    await refusedWith(
      closeStage(db, cipher, { setId: d.setId, outcome: "replaced", byDocumentId: d.critique, viewer: asRouter }),
      "changes_requested",
    );
    expect(await stateOf(d.overview)).toBe("changes_requested");
    for (const id of d.drafts) expect(await stateOf(id)).toBe("draft");
    expect(await eventsOf([d.overview, ...d.drafts], "replaced")).toBe(0);
    expect(STAGE_CLOSE_REFUSAL_TEXT.changes_requested).toBe(
      "A document of the set has a reviewer's request for changes on its current version: the loop sends it back for a new version, or declines the stage. A person who owns it can force approve.",
    );
  });

  it("declined_allowed_with_changes_requested", async () => {
    const d = await directions("request_changes");
    const out = await closeStage(db, cipher, { setId: d.setId, outcome: "declined", viewer: asRouter });
    expect(out.closed).toContain(d.overview);
    expect(await stateOf(d.overview)).toBe("rejected");
  });

  it("close_allowed_when_only_an_option_has_changes_requested", async () => {
    const setId = await routedSet();
    const option = await doc(setId, "Direction A");
    await db.document.update({ where: { id: option }, data: { option: "A" } });
    await submit(option);
    await verdict(option, r1, "request_changes");
    const critique = await doc(await routedSet(), "Critique");
    const out = await closeStage(db, cipher, { setId, outcome: "replaced", byDocumentId: critique, viewer: asRouter });
    expect(out.closed).toEqual([option]);
  });

  it("force_approved_document_carries_on", async () => {
    const d = await directions("request_changes");
    await forceApprove(db, cipher, { documentId: d.overview, viewer: asOwner, note: "Good enough to go on." });
    expect(await stateOf(d.overview)).toBe("approved");
    const out = await closeStage(db, cipher, {
      setId: d.setId,
      outcome: "replaced",
      byDocumentId: d.critique,
      viewer: asRouter,
    });
    expect(out.closed.sort()).toEqual([...d.drafts].sort());
  });

  it("a person's close with force force-approves a changes-requested overview, then carries on", async () => {
    const d = await directions("request_changes");
    const out = await closeStage(db, cipher, {
      setId: d.setId,
      outcome: "replaced",
      byDocumentId: d.critique,
      viewer: asOwner,
      force: true,
      note: "Owner overrides the request.",
    });
    expect(out.approved).toEqual([d.overview]);
    expect(await stateOf(d.overview)).toBe("approved");
    expect(out.closed.sort()).toEqual([...d.drafts].sort());
  });

  it("review_pending: in review with one reviewer's verdict on an older version refuses the whole call", async () => {
    const setId = await routedSet();
    const draft = await doc(setId);
    const waiting = await doc(setId, "Waiting");
    await submit(waiting, [r1, r2]);
    await verdict(waiting, r1, "approve");
    await publishVersion(db, cipher, {
      documentId: waiting,
      markdown: "# v2",
      via: "agent",
      runId: childRun,
      expectedNumber: 1,
    });
    await verdict(waiting, r2, "approve", 2);
    expect(await stateOf(waiting)).toBe("in_review");
    await refusedWith(closeStage(db, cipher, { setId, outcome: "declined", viewer: asRouter }), "review_pending");
    expect(await stateOf(draft)).toBe("draft");
    expect(await eventsOf([draft, waiting], "rejected")).toBe(0);
    // Nobody has spoken at all: pending too.
    const fresh = await routedSet();
    await submit(await doc(fresh));
    await refusedWith(
      closeStage(db, cipher, { setId: fresh, outcome: "declined", viewer: asRouter }),
      "review_pending",
    );
  });

  it("changes requested closes only once every reviewer has a verdict on the current version", async () => {
    // Missing: r1 requested changes, r2 has not spoken.
    const setId = await routedSet();
    const doc1 = await doc(setId);
    await submit(doc1, [r1, r2]);
    await verdict(doc1, r1, "request_changes");
    expect(await stateOf(doc1)).toBe("changes_requested");
    await refusedWith(closeStage(db, cipher, { setId, outcome: "declined", viewer: asRouter }), "review_pending");
    // Every reviewer has spoken on v1: it closes.
    await verdict(doc1, r2, "approve");
    expect(await stateOf(doc1)).toBe("changes_requested");
    const out = await closeStage(db, cipher, { setId, outcome: "declined", viewer: asRouter });
    expect(out.closed).toEqual([doc1]);
    expect(await stateOf(doc1)).toBe("rejected");
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: doc1, kind: "rejected" } });
    expect(event.declinedBy).toBe("stage");
    expect((await getReviewView(db, doc1, asOwner)).declinedBy).toBeNull();
    // Stale: r1 approved v1, r2 requested changes on v2; r1's verdict is on an older version.
    const other = await routedSet();
    const doc2 = await doc(other);
    await submit(doc2, [r1, r2]);
    await verdict(doc2, r1, "approve");
    await publishVersion(db, cipher, {
      documentId: doc2,
      markdown: "# v2",
      via: "agent",
      runId: childRun,
      expectedNumber: 1,
    });
    await verdict(doc2, r2, "request_changes", 2);
    expect(await stateOf(doc2)).toBe("changes_requested");
    await refusedWith(
      closeStage(db, cipher, {
        setId: other,
        outcome: "replaced",
        byDocumentId: await doc(await routedSet()),
        viewer: asRouter,
      }),
      // A request for changes is never carried forward (#721 R8-5), whatever the other verdicts.
      "changes_requested",
    );
    expect(await stateOf(doc2)).toBe("changes_requested");
    await verdict(doc2, r1, "approve", 2);
    expect((await closeStage(db, cipher, { setId: other, outcome: "declined", viewer: asRouter })).closed).toEqual([
      doc2,
    ]);
  });

  describe("force (people only)", () => {
    /** A set with a document in review (r1 approved, r2 has not spoken) and two drafts; the critique elsewhere. */
    const pending = async () => {
      const setId = await routedSet();
      const waiting = await doc(setId, "Waiting");
      await submit(waiting, [r1, r2]);
      await verdict(waiting, r1, "approve");
      const drafts = [await doc(setId, "Draft A"), await doc(setId, "Draft B")];
      const critique = await doc(await routedSet(), "Critique");
      return { setId, waiting, drafts, critique };
    };

    it("force-approves the document in review, the missing reviewers overridden, while the drafts are replaced", async () => {
      const p = await pending();
      actions = [];
      setReviewActionHook(async (_db, action) => void actions.push(action));
      const out = await closeStage(db, cipher, {
        setId: p.setId,
        outcome: "replaced",
        byDocumentId: p.critique,
        note: "Lee is away; moving on",
        force: true,
        viewer: asOwner,
      });
      expect(out.approved).toEqual([p.waiting]);
      expect(out.closed.sort()).toEqual([...p.drafts].sort());
      expect(await row(p.waiting)).toMatchObject({ reviewState: "approved", replacedById: null });
      for (const id of p.drafts)
        expect(await row(id)).toMatchObject({ reviewState: "replaced", replacedById: p.critique });
      const event = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: p.waiting, kind: "force_approved" },
      });
      const missing = await db.documentReviewer.findFirstOrThrow({ where: { documentId: p.waiting, principalId: r2 } });
      expect(event).toMatchObject({ actorPrincipalId: owner, note: "Lee is away; moving on", toState: "approved" });
      expect(event.overridden).toEqual([missing.id]);
      // One action, every event.
      expect(actions).toHaveLength(1);
      expect(actions[0].eventIds).toHaveLength(3);
    });

    it("the forced note is redacted against the router's secret values too: event, review view and router task", async () => {
      const p = await pending();
      const tasks: string[] = [];
      const startRouter: StartRouter = async (input) => {
        tasks.push(input.task);
        return { runId: (await db.run.create({ data: { agentId: router, status: "succeeded" } })).id };
      };
      const work: Promise<void>[] = [];
      setReviewActionHook(
        createReviewRouterHook({
          secretValues: (agentId) => documentSecretValues(db, cipher, agentId),
          startRouter,
          track: (w) => void work.push(w),
        }),
      );
      await closeStage(db, cipher, {
        setId: p.setId,
        outcome: "declined",
        note: `Lee is away, key ${ROUTER_SECRET}`,
        force: true,
        viewer: asOwner,
      });
      await Promise.all(work);
      const event = await db.documentReviewEvent.findFirstOrThrow({
        where: { documentId: p.waiting, kind: "force_approved" },
      });
      expect(event.note).toContain("Lee is away");
      expect(event.note).not.toContain(ROUTER_SECRET);
      expect(JSON.stringify(await getReviewView(db, p.waiting, asOwner))).not.toContain(ROUTER_SECRET);
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).not.toContain(ROUTER_SECRET);
    });

    it("needs a note", async () => {
      const p = await pending();
      for (const note of [undefined, "  "]) {
        await failsWith(
          closeStage(db, cipher, {
            setId: p.setId,
            outcome: "declined",
            force: true,
            viewer: asOwner,
            ...(note ? { note } : {}),
          }),
          "document_review_state_invalid",
        );
      }
      expect(await stateOf(p.waiting)).toBe("in_review");
      expect(await stateOf(p.drafts[0])).toBe("draft");
    });

    it("a writer who is neither owner nor final approver is refused, and nothing changes", async () => {
      const p = await pending();
      for (const id of [p.waiting, ...p.drafts]) {
        await db.resourceGrant.create({
          data: {
            resourceType: "document",
            resourceId: id,
            granteeKind: "principal",
            granteePrincipalId: partial,
            granteeKey: `principal:${partial}`,
            level: "write",
          },
        });
      }
      await failsWith(
        closeStage(db, cipher, {
          setId: p.setId,
          outcome: "declined",
          note: "moving on",
          force: true,
          viewer: { kind: "principal", principalId: partial },
        }),
        "document_review_forbidden",
      );
      expect(await stateOf(p.waiting)).toBe("in_review");
      for (const id of p.drafts) expect(await stateOf(id)).toBe("draft");
      expect(await eventsOf([p.waiting, ...p.drafts], "force_approved")).toBe(0);
    });

    it("an agent cannot force: the core refuses it and doc_close_stage has no force argument", async () => {
      const p = await pending();
      await failsWith(
        closeStage(db, cipher, { setId: p.setId, outcome: "declined", note: "n", force: true, viewer: asRouter }),
        "document_access_denied",
      );
      const out = JSON.parse(
        await handleDocumentTool(
          "doc_close_stage",
          JSON.stringify({ set: p.setId, outcome: "declined", note: "n", force: true }),
          { db, cipher, agentId: router, runId: routerRun },
        ),
      );
      expect(out).toMatchObject({ error: "invalid_arguments" });
      expect(await stateOf(p.waiting)).toBe("in_review");
    });

    it("leaves an already-approved set as it is", async () => {
      const setId = await routedSet();
      const done = await doc(setId);
      await submit(done);
      await verdict(done, r1, "approve");
      const before = await db.documentReviewEvent.count({ where: { documentId: done } });
      expect(
        await closeStage(db, cipher, { setId, outcome: "declined", note: "n", force: true, viewer: asOwner }),
      ).toEqual({ closed: [], approved: [], state: "rejected" });
      expect(await stateOf(done)).toBe("approved");
      expect(await db.documentReviewEvent.count({ where: { documentId: done } })).toBe(before);
    });
  });

  it("not_router_set: another router's run, the router's child run or a missing set is refused alike", async () => {
    const d = await directions();
    for (const viewer of [asOtherRouter, asChild]) {
      await refusedWith(closeStage(db, cipher, { setId: d.setId, outcome: "declined", viewer }), "not_router_set");
    }
    await refusedWith(
      closeStage(db, cipher, { setId: `no-such-${s}`, outcome: "declined", viewer: asRouter }),
      "not_router_set",
    );
    expect(await stateOf(d.drafts[0])).toBe("draft");
  });

  it("plan and status_page sets are refused", async () => {
    const setId = await routedSet();
    const planDoc = await doc(setId);
    await db.planSet.create({
      data: { agentId: writer, repository: "o/r", number: 1, store: "wardby", createdByRunId: childRun, setId },
    });
    await refusedWith(closeStage(db, cipher, { setId, outcome: "declined", viewer: asRouter }), "plan");
    expect(await stateOf(planDoc)).toBe("draft");
    const withStatus = await routedSet();
    const draft = await doc(withStatus);
    const status = await doc(withStatus, "Status");
    await db.document.update({ where: { id: status }, data: { statusPage: true } });
    await refusedWith(
      closeStage(db, cipher, { setId: withStatus, outcome: "declined", viewer: asRouter }),
      "status_page",
    );
    expect(await stateOf(draft)).toBe("draft");
    // A status page never carries the work on either.
    const d = await directions();
    await refusedWith(
      closeStage(db, cipher, { setId: d.setId, outcome: "replaced", byDocumentId: status, viewer: asRouter }),
      "status_page",
    );
  });

  it("person_document: an open document a person wrote refuses the whole call", async () => {
    const setId = await routedSet();
    const draft = await doc(setId);
    // createDocument without an agent: a person's document.
    const mine = (await createDocument(db, cipher, { ownerId: owner, title: "Mine", markdown: "# M", setId })).id;
    expect((await row(mine)).agentId).toBeNull();
    await refusedWith(closeStage(db, cipher, { setId, outcome: "declined", viewer: asRouter }), "person_document");
    expect(await stateOf(draft)).toBe("draft");
  });

  it("by_invalid: replaced without by, declined with by, by in the same set, by in another router's loop", async () => {
    const d = await directions();
    const base = { setId: d.setId, viewer: asRouter };
    await refusedWith(closeStage(db, cipher, { ...base, outcome: "replaced" }), "by_invalid");
    await refusedWith(closeStage(db, cipher, { ...base, outcome: "declined", byDocumentId: d.critique }), "by_invalid");
    await refusedWith(
      closeStage(db, cipher, { ...base, outcome: "replaced", byDocumentId: d.drafts[0] }),
      "by_invalid",
    );
    const foreign = await doc(await routedSet(true), "Other loop");
    await refusedWith(closeStage(db, cipher, { ...base, outcome: "replaced", byDocumentId: foreign }), "by_invalid");
    await refusedWith(
      closeStage(db, cipher, { ...base, outcome: "replaced", byDocumentId: `no-such-${s}` }),
      "by_invalid",
    );
    for (const id of d.drafts) expect(await stateOf(id)).toBe("draft");
  });

  it("label: a declared closed label is set on every closed document; an undeclared one changes nothing", async () => {
    const d = await directions();
    await failsWith(
      closeStage(db, cipher, {
        setId: d.setId,
        outcome: "replaced",
        byDocumentId: d.critique,
        label: "Nope",
        viewer: asRouter,
      }),
      "label_unknown",
    );
    await failsWith(
      closeStage(db, cipher, {
        setId: d.setId,
        outcome: "replaced",
        byDocumentId: d.critique,
        label: "Not taken forward",
        viewer: asRouter,
      }),
      "label_mismatch",
    );
    expect(await stateOf(d.drafts[0])).toBe("draft");
    const out = await closeStage(db, cipher, {
      setId: d.setId,
      outcome: "replaced",
      byDocumentId: d.critique,
      label: "carried into critique",
      viewer: asRouter,
    });
    for (const id of out.closed) expect((await row(id)).label).toBe("Carried into critique");
    expect((await row(d.approved)).label).toBeNull();
  });

  it("note: stored redacted against the router's secret values", async () => {
    const d = await directions();
    await closeStage(db, cipher, {
      setId: d.setId,
      outcome: "declined",
      note: `Pivoted away, key ${ROUTER_SECRET}`,
      viewer: asRouter,
    });
    const events = await db.documentReviewEvent.findMany({ where: { documentId: { in: d.drafts }, kind: "rejected" } });
    expect(events).toHaveLength(3);
    for (const e of events) {
      expect(e.note).toContain("Pivoted away");
      expect(e.note).not.toContain(ROUTER_SECRET);
    }
  });

  it("idempotent: a second close returns closed [] and writes no event", async () => {
    const d = await directions();
    const input = { setId: d.setId, outcome: "replaced" as const, byDocumentId: d.critique, viewer: asRouter };
    await closeStage(db, cipher, input);
    const before = await db.documentReviewEvent.count({ where: { document: { setId: d.setId } } });
    actions = [];
    setReviewActionHook(async (_db, action) => void actions.push(action));
    expect(await closeStage(db, cipher, input)).toEqual({ closed: [], approved: [], state: "replaced" });
    expect(await db.documentReviewEvent.count({ where: { document: { setId: d.setId } } })).toBe(before);
    expect(actions).toHaveLength(0);
  });

  it("a repeated replaced close stays a no-op even when by has closed since", async () => {
    const d = await directions();
    const input = { setId: d.setId, outcome: "replaced" as const, byDocumentId: d.critique, viewer: asRouter };
    await closeStage(db, cipher, input);
    await db.document.update({ where: { id: d.critique }, data: { reviewState: "rejected" } });
    expect(await closeStage(db, cipher, input)).toEqual({ closed: [], approved: [], state: "replaced" });
  });

  it("routing: the router's own close defers routing; a person's close routes once, as a stage close", async () => {
    actions = [];
    setReviewActionHook(async (_db, action) => void actions.push(action));
    const d = await directions();
    actions = [];
    await closeStage(db, cipher, { setId: d.setId, outcome: "replaced", byDocumentId: d.critique, viewer: asRouter });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ deferRouting: true, stageClosed: true, actorId: null });
    // The three drafts (the overview was approved, so it stays as it is).
    expect(actions[0].eventIds).toHaveLength(3);
    const e = await directions("request_changes");
    actions = [];
    await closeStage(db, cipher, { setId: e.setId, outcome: "declined", viewer: asOwner });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ stageClosed: true, actorId: owner });
    expect(actions[0].deferRouting).toBeUndefined();
    expect(actions[0].eventIds).toHaveLength(4);
  });

  it("a person with write on every open document closes it; without write on one, or no access at all, is refused", async () => {
    const setId = await routedSet();
    const a = await doc(setId);
    const b = await doc(setId);
    const grant = (documentId: string, level: string) =>
      db.resourceGrant.create({
        data: {
          resourceType: "document",
          resourceId: documentId,
          granteeKind: "principal",
          granteePrincipalId: partial,
          granteeKey: `principal:${partial}`,
          level,
        },
      });
    await grant(a, "write");
    await grant(b, "read");
    const asPartial: Viewer = { kind: "principal", principalId: partial };
    await failsWith(
      closeStage(db, cipher, { setId, outcome: "declined", viewer: asPartial }),
      "document_access_denied",
    );
    expect(await stateOf(a)).toBe("draft");
    await failsWith(
      closeStage(db, cipher, { setId, outcome: "declined", viewer: { kind: "principal", principalId: stranger } }),
      "document_not_found",
    );
    await db.resourceGrant.updateMany({
      where: { resourceId: b, granteePrincipalId: partial },
      data: { level: "write" },
    });
    const out = await closeStage(db, cipher, { setId, outcome: "declined", viewer: asPartial });
    expect(out.closed.sort()).toEqual([a, b].sort());
    const event = await db.documentReviewEvent.findFirstOrThrow({ where: { documentId: a, kind: "rejected" } });
    expect(event).toMatchObject({ actorPrincipalId: partial, actorRunId: null });
  });

  it("parked work is refused with work_parked and nothing changes", async () => {
    const d = await directions();
    await db.documentSet.update({ where: { id: d.setId }, data: { workState: "parked" } });
    await failsWith(closeStage(db, cipher, { setId: d.setId, outcome: "declined", viewer: asRouter }), "work_parked");
    expect(await stateOf(d.drafts[0])).toBe("draft");
  });

  it("work parked between the checks and the commit is refused with work_parked, and nothing changes", async () => {
    const d = await directions();
    const before = await db.documentReviewEvent.count({ where: { document: { setId: d.setId } } });
    // The park lands after closeStage's first checks, just before its transaction begins.
    let parked = false;
    const racing = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === "$transaction" && !parked) {
          return async (...args: unknown[]) => {
            parked = true;
            await db.documentSet.update({ where: { id: d.setId }, data: { workState: "parked" } });
            return (target.$transaction as (...a: unknown[]) => unknown)(...args);
          };
        }
        const value: unknown = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    await failsWith(
      closeStage(racing, cipher, { setId: d.setId, outcome: "declined", viewer: asRouter }),
      "work_parked",
    );
    expect(parked).toBe(true);
    for (const id of [d.overview, ...d.drafts]) expect(await stateOf(id)).not.toBe("rejected");
    expect(await db.documentReviewEvent.count({ where: { document: { setId: d.setId } } })).toBe(before);
  });

  it("reopen after a close brings a replaced document back to in review and clears the link", async () => {
    const d = await directions();
    await closeStage(db, cipher, { setId: d.setId, outcome: "replaced", byDocumentId: d.critique, viewer: asRouter });
    const view = await reopenDocument(db, cipher, { documentId: d.drafts[0], viewer: asOwner });
    expect(view.state).toBe("in_review");
    expect(view.replacedBy).toBeNull();
    expect((await row(d.drafts[0])).replacedById).toBeNull();
    const e = await directions();
    await closeStage(db, cipher, { setId: e.setId, outcome: "declined", viewer: asRouter });
    const back = await reopenDocument(db, cipher, { documentId: e.drafts[0], viewer: asOwner });
    expect(back.state).toBe("in_review");
    expect((await row(e.drafts[0])).removedFromPlan).toBe(false);
  });

  describe("doc_close_stage", () => {
    const call = async (agentId: string, runId: string, args: Record<string, unknown>) =>
      JSON.parse(await handleDocumentTool("doc_close_stage", JSON.stringify(args), { db, cipher, agentId, runId }));

    it("resolves set by name among the router's own sets only", async () => {
      const name = `Directions ${s}`;
      const mine = await routedSet(false, name);
      const theirs = await routedSet(true, name);
      const myDraft = await doc(mine);
      const theirDraft = await doc(theirs);
      const critique = await doc(await routedSet(), "Critique");
      const out = await call(router, routerRun, {
        set: name,
        outcome: "replaced",
        by: critique,
        label: "Carried into critique",
        note: "The critic has it now",
      });
      expect(out).toEqual({ set: mine, closed: [myDraft], reviewState: "replaced" });
      expect(await stateOf(theirDraft)).toBe("draft");
      // The other router reaches only its own set of that name, and never this one by id.
      expect(await call(otherRouter, otherRouterRun, { set: mine, outcome: "declined" })).toMatchObject({
        error: "stage_close_refused",
        reason: "not_router_set",
        message: STAGE_CLOSE_REFUSAL_TEXT.not_router_set,
      });
      expect(await call(otherRouter, otherRouterRun, { set: name, outcome: "declined" })).toEqual({
        set: theirs,
        closed: [theirDraft],
        reviewState: "rejected",
      });
      // A name nobody in this loop uses: refused alike.
      expect(await call(router, routerRun, { set: `nothing ${s}`, outcome: "declined" })).toMatchObject({
        reason: "not_router_set",
      });
      // Two of the router's own sets with that name: it must give the id.
      await routedSet(false, `${name} twice`);
      const second = await db.documentSet.create({
        data: {
          agentId: writer,
          ownerId: owner,
          name: `${name} twice`,
          createdByRunId: routerRun,
          routerAgentId: router,
        },
      });
      expect(await call(router, routerRun, { set: `${name} twice`, outcome: "declined" })).toMatchObject({
        error: "invalid_arguments",
        fields: ["set"],
      });
      expect(await call(router, routerRun, { set: second.id, outcome: "declined" })).toMatchObject({ set: second.id });
    });

    it("refuses a router whose documentTools access is read: it needs write", async () => {
      const setId = await routedSet();
      const draft = await doc(setId);
      await db.agent.update({ where: { id: router }, data: { documentTools: { ...setting, access: "read" } } });
      try {
        expect(await call(router, routerRun, { set: setId, outcome: "declined" })).toMatchObject({
          error: "document_access_denied",
        });
        expect(await stateOf(draft)).toBe("draft");
      } finally {
        await db.agent.update({ where: { id: router }, data: { documentTools: setting } });
      }
    });

    it("checks its arguments: an outcome it does not know is invalid_arguments", async () => {
      expect(await call(router, routerRun, { set: "x", outcome: "approved" })).toMatchObject({
        error: "invalid_arguments",
        fields: ["outcome"],
      });
    });
  });
});
