/** The work index rows (spec §2) against real PostgreSQL: readable rows only, tabs, paging and search. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteAgentInTx } from "../agent-delete.js";
import { createPrismaClient } from "../db.js";
import {
  forceApprove,
  getReviewView,
  rejectDocument,
  reopenDocument,
  reviewDocument,
  setArchived,
  submitForReview,
} from "../documents/review.js";
import { createDocument, publishVersion } from "../documents/service.js";
import { principalNames } from "../documents/comments.js";
import { doThisAfterText, reopenedNoticeText } from "./state.js";
import { createShareLink, registerGuest } from "../documents/share-links.js";
import { loadWork } from "./loader.js";
import { indexLanding, listWork, type WorkList } from "./rows.js";
import { nextStageText } from "./waiting-summary-text.js";
import { listProjects } from "./projects.js";

describe.skipIf(!process.env.DATABASE_URL)("work rows (database)", { timeout: 120_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  const writer = `wr-writer-${s}`;
  const project = `WR${s
    .slice(0, 6)
    .toUpperCase()
    .replace(/[^A-Z]/g, "X")}`;
  let ownerId: string;
  let viewerId: string;
  let pagerId: string;
  const principals: string[] = [];

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `wr-owner-${s}` } })).id;
    viewerId = (await db.principal.create({ data: { subject: `wr-viewer-${s}` } })).id;
    pagerId = (await db.principal.create({ data: { subject: `wr-pager-${s}` } })).id;
    principals.push(ownerId, viewerId, pagerId);
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: { in: principals } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principals } } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.agent.deleteMany({ where: { id: writer } });
    await db.principal.deleteMany({ where: { id: { in: principals } } });
    await db.$disconnect();
  });

  const newSet = async (name: string, owner = ownerId) =>
    (await db.documentSet.create({ data: { agentId: writer, ownerId: owner, name }, select: { id: true } })).id;
  const doc = async (title: string, opts: { setId?: string; option?: string; owner?: string } = {}) =>
    (
      await createDocument(db, cipher, {
        ownerId: opts.owner ?? ownerId,
        title,
        markdown: `# ${title}\n`,
        agentId: writer,
        ...(opts.setId ? { setId: opts.setId } : {}),
        ...(opts.option ? { option: opts.option } : {}),
      })
    ).id;
  const grant = (documentId: string, principalId: string, level: "read" | "comment") =>
    db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: documentId,
        granteeKind: "principal",
        granteePrincipalId: principalId,
        granteeKey: `principal:${principalId}`,
        level,
      },
    });
  const setReview = (id: string, reviewState: string) => db.document.update({ where: { id }, data: { reviewState } });
  const reviewer = (
    documentId: string,
    principalId: string,
    extra: { verdict?: string; versionNumber?: number } = {},
  ) =>
    db.documentReviewer.create({
      data: {
        documentId,
        principalId,
        verdict: extra.verdict ?? "none",
        versionNumber: extra.versionNumber ?? null,
        verdictAt: extra.verdict && extra.verdict !== "none" ? new Date() : null,
      },
    });
  const age = async (id: string, days: number, setId?: string) => {
    const at = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    await db.$executeRaw`UPDATE "Document" SET "updatedAt" = ${at} WHERE "id" = ${id}`;
    if (setId) await db.$executeRaw`UPDATE "DocumentSet" SET "updatedAt" = ${at} WHERE "id" = ${setId}`;
  };
  const list = async (principalId: string, opts: Parameters<typeof listWork>[2]) =>
    (await listWork(db, principalId, opts)) as WorkList;

  it("a draft whose set's overview is in review reads part of it (#721 AA): by title when readable, else the set", async () => {
    const setId = await newSet("Directions AA");
    const overview = await doc("Directions overview AA", { setId });
    const draft = await doc("Direction A AA", { setId });
    await setReview(overview, "in_review");
    const ownRow = (await loadWork(db, ownerId)).rows.find((r) => r.setId === setId)!;
    expect(ownRow.row.documents.find((d) => d.id === draft)?.partOf).toBe("Directions overview AA");
    expect(ownRow.row.documents.find((d) => d.id === overview)?.partOf).toBeUndefined();
    // A viewer who reads only the draft: the set's name, never the title of a document they cannot read.
    await grant(draft, viewerId, "read");
    const theirRow = (await loadWork(db, viewerId)).rows.find((r) => r.setId === setId)!;
    expect(theirRow.row.documents.map((d) => [d.id, d.partOf])).toEqual([[draft, "Directions AA"]]);
  });

  it("a viewer sees only rows and documents they can read; a set with an unreadable document shows the rest", async () => {
    const setId = await newSet("Mixed set");
    const a = await doc("Readable A", { setId });
    await doc("Hidden B", { setId });
    const lone = await doc("Hidden lone");
    await grant(a, viewerId, "read");

    const mine = await list(viewerId, { tab: "active" });
    const row = mine.rows.find((r) => r.id === setId);
    expect(row).toMatchObject({ kind: "set", title: "Mixed set", agentName: writer });
    expect(row?.documents.map((d) => d.id)).toEqual([a]);
    expect(row?.documents[0]).toMatchObject({ pagePath: `/d/${a}`, version: 1, state: "draft" });
    expect(mine.rows.some((r) => r.id === lone)).toBe(false);
    expect(JSON.stringify(mine)).not.toContain("Hidden");

    // The owner sees both documents of the set, and the lone document as its own row.
    const owner = await list(ownerId, { tab: "active" });
    expect(owner.rows.find((r) => r.id === setId)?.documents).toHaveLength(2);
    expect(owner.rows.find((r) => r.id === lone)).toMatchObject({ kind: "document", title: "Hidden lone" });
  });

  it("Waiting holds a pending review and an open choice, not a reviewer who already gave a current verdict", async () => {
    const pending = await doc("Waiting review");
    await setReview(pending, "in_review");
    await grant(pending, viewerId, "comment");
    await reviewer(pending, viewerId);

    const done = await doc("Already reviewed");
    await setReview(done, "in_review");
    await grant(done, viewerId, "comment");
    await reviewer(done, viewerId, { verdict: "approved", versionNumber: 1 });

    // An older verdict (on v0) counts as pending again.
    const stale = await doc("Stale verdict");
    await setReview(stale, "in_review");
    await grant(stale, viewerId, "comment");
    await reviewer(stale, viewerId, { verdict: "changes_requested", versionNumber: 0 });

    const choiceSet = await newSet("Wireframes");
    const optA = await doc("Wire A", { setId: choiceSet, option: "wireframes-a" });
    const optB = await doc("Wire B", { setId: choiceSet, option: "wireframes-b" });
    for (const id of [optA, optB]) {
      await setReview(id, "in_review");
      await grant(id, viewerId, "comment");
      await reviewer(id, viewerId, { verdict: "approved", versionNumber: 1 });
    }
    // The viewer asked first on the choice: it is the oldest request.
    await db.documentReviewer.updateMany({
      where: { documentId: { in: [optA, optB] } },
      data: { createdAt: new Date(Date.now() - 60 * 60 * 1000) },
    });

    const waiting = await list(viewerId, { tab: "waiting" });
    const ids = waiting.rows.map((r) => r.id);
    expect(ids).toContain(pending);
    expect(ids).toContain(stale);
    expect(ids).toContain(choiceSet);
    expect(ids).not.toContain(done);
    expect(waiting.rows.find((r) => r.id === pending)).toMatchObject({ ask: "review" });
    expect(waiting.rows.find((r) => r.id === choiceSet)).toMatchObject({ ask: "choose" });
    expect(waiting.rows.find((r) => r.id === choiceSet)?.state.summary).toBe("Choosing A · B");
    // asksYou marks the documents that ask the viewer: the pending review and both options of the open choice.
    expect(waiting.rows.find((r) => r.id === pending)?.documents[0].asksYou).toBe(true);
    expect(waiting.rows.find((r) => r.id === choiceSet)?.documents.map((d) => d.asksYou)).toEqual([true, true]);
    const active = await list(viewerId, { tab: "active" });
    expect(active.rows.find((r) => r.id === done)?.documents[0].asksYou).toBe(false);
    // Newest first by default (#721 E): the older choice comes after the pending review, and first when oldest first.
    expect(ids.indexOf(choiceSet)).toBeGreaterThan(ids.indexOf(pending));
    const oldest = (await list(viewerId, { tab: "waiting", sort: "oldest" })).rows.map((r) => r.id);
    expect(oldest.indexOf(choiceSet)).toBeLessThan(oldest.indexOf(pending));
    expect(waiting.counts.waiting).toBe(waiting.rows.length);

    // Read access only: no choosing (can.choose needs comment), and the owner who is no reviewer is not asked.
    const owner = await list(ownerId, { tab: "waiting" });
    expect(owner.rows.map((r) => r.id)).not.toContain(choiceSet);
  });

  it("a reviewer who still owes a verdict on a changes_requested document is asked; a status page asks no one", async () => {
    const working = await doc("Author's turn");
    await setReview(working, "changes_requested");
    await grant(working, viewerId, "comment");
    await reviewer(working, viewerId);
    await reviewer(working, pagerId, { verdict: "changes_requested", versionNumber: 1 });
    // Once the viewer's own verdict is in, it no longer asks them.
    const spoken = await doc("Spoken");
    await setReview(spoken, "changes_requested");
    await grant(spoken, viewerId, "comment");
    await reviewer(spoken, viewerId, { verdict: "approved", versionNumber: 1 });
    const setId = await newSet("Status page set");
    const page = await doc("Status", { setId });
    await db.document.update({ where: { id: page }, data: { reviewState: "in_review", statusPage: true } });
    await grant(page, viewerId, "comment");
    await reviewer(page, viewerId);

    const waiting = await list(viewerId, { tab: "waiting" });
    const ids = waiting.rows.map((r) => r.id);
    expect(ids).toContain(working);
    expect(waiting.rows.find((r) => r.id === working)).toMatchObject({ ask: "review" });
    expect(ids).not.toContain(spoken);
    expect(ids).not.toContain(setId);
    const all = await list(viewerId, { tab: "active" });
    expect(all.rows.find((r) => r.id === setId)?.ask ?? null).toBeNull();
  });

  it("row_overdue_past_router_threshold", async () => {
    const router = `wr-router-${s}`;
    await db.agent.create({
      data: {
        id: router,
        name: router,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId,
        router: true,
        waitingThresholdDays: 2,
        timezone: "UTC",
      },
    });
    try {
      const setId = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId, name: "Overdue set", routerAgentId: router },
          select: { id: true },
        })
      ).id;
      const old = await doc("Waited a week", { setId });
      await setReview(old, "in_review");
      const sent = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
      const submitted = (at: Date, kind = "submitted") =>
        db.documentReviewEvent.create({
          data: {
            documentId: old,
            kind,
            fromState: "draft",
            toState: "in_review",
            versionNumber: 1,
            actorPrincipalId: ownerId,
            createdAt: at,
          },
        });
      await submitted(sent);
      // A status page waiting longer never counts toward the age.
      const page = await doc("Status", { setId });
      await db.document.update({ where: { id: page }, data: { reviewState: "in_review", statusPage: true } });
      await db.documentReviewEvent.create({
        data: {
          documentId: page,
          kind: "submitted",
          fromState: "draft",
          toState: "in_review",
          versionNumber: 1,
          actorPrincipalId: ownerId,
          createdAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
        },
      });

      const row = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(row?.waitingThresholdDays).toBe(2);
      expect(row?.waitingDays).toBeGreaterThanOrEqual(9);
      expect(row?.overdue).toBe(true);

      // A resubmission restarts the age: a fresh one is no longer overdue.
      await submitted(new Date());
      const fresh = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(fresh?.waitingDays).toBe(0);
      expect(fresh?.overdue).toBe(false);

      // No threshold set: an age, never overdue.
      await db.agent.update({ where: { id: router }, data: { waitingThresholdDays: null } });
      await db.documentReviewEvent.deleteMany({ where: { documentId: old } });
      await submitted(sent);
      const open = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(open?.waitingThresholdDays).toBeNull();
      expect(open?.overdue).toBe(false);
      expect(open?.waitingDays).toBeGreaterThanOrEqual(9);
    } finally {
      await db.documentSet.deleteMany({ where: { routerAgentId: router } });
      await db.agent.deleteMany({ where: { id: router } });
    }
  });

  it("an agent's drafts left unsent, with no agent at work, wait on the owner (#721 R7-14)", async () => {
    const setId = await newSet("Unsent drafts");
    await doc("Proposal left unsent", { setId });
    const row = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
    expect(row?.waitingFor).toMatchObject({ on: "unsent" });
    expect(row?.waitingOn).toBe("Written but not sent for review: send it or finish it.");
    expect(row?.waitingOn).not.toContain(writer);
  });

  it("a Working set reads working, a status page is not counted, and a finished set is done", async () => {
    const setId = await newSet("Working set");
    const changes = await doc("Needs changes", { setId });
    await setReview(changes, "changes_requested");
    // The send-back names the reviewer whose current verdict asked for changes; an older one on v0 does not count.
    await reviewer(changes, viewerId, { verdict: "changes_requested", versionNumber: 1 });
    await reviewer(changes, pagerId, { verdict: "changes_requested", versionNumber: 0 });
    const page = await doc("Status page", { setId });
    await db.document.update({ where: { id: page }, data: { statusPage: true } });
    const rows = await list(ownerId, { tab: "active" });
    const row = rows.rows.find((r) => r.id === setId);
    expect(row?.state).toMatchObject({ summary: "Working · changes requested", progress: { approved: 0, total: 1 } });
    // One name: the current request only (the person's display name, as the row names its reviewers).
    expect(row?.waitingFor).toMatchObject({ on: "author", who: writer, changesRequested: true });
    const by = row?.waitingFor?.on === "author" ? (row.waitingFor.requestedBy ?? []) : [];
    expect(by).toHaveLength(1);
    expect(row?.waitingOn).toBe(`With ${writer} · changes requested by ${by[0]}`);
    // Another agent working on the set now (a live run below its review job) has it, not its first writer (#721 MC4).
    const critic = `wr-critic2-${s}`;
    await db.agent.create({ data: { id: critic, name: critic, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    try {
      const run = await db.run.create({ data: { agentId: critic, status: "running" } });
      const event = await db.documentReviewEvent.create({
        data: {
          documentId: changes,
          kind: "changes_requested",
          fromState: "in_review",
          toState: "changes_requested",
          versionNumber: 1,
        },
      });
      await db.reviewJob.create({
        data: { reviewEventId: event.id, routerAgentId: critic, setId, routerRunId: run.id, outcome: "started" },
      });
      const worked = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(worked?.waitingOn).toBe(`With ${critic} · changes requested by ${by[0]}`);
    } finally {
      await db.reviewJob.deleteMany({ where: { routerAgentId: critic } });
      await db.run.deleteMany({ where: { agentId: critic } });
      await db.agent.deleteMany({ where: { id: critic } });
    }

    await setReview(changes, "finished");
    const after = (await list(ownerId, { tab: "approved" })).rows.find((r) => r.id === setId);
    expect(after?.state).toMatchObject({ summary: "Done", done: true });
  });

  it("a routed set sent back while reviewers still owe a verdict waits on them, not on its writer", async () => {
    const router = `wr-router2-${s}`;
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
    try {
      const setId = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId, name: "Routed set", routerAgentId: router },
          select: { id: true },
        })
      ).id;
      const changes = await doc("Sent back", { setId });
      await setReview(changes, "changes_requested");
      await grant(changes, viewerId, "comment");
      await grant(changes, pagerId, "comment");
      await reviewer(changes, pagerId, { verdict: "changes_requested", versionNumber: 1 });
      await reviewer(changes, viewerId);
      const row = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(row?.waitingFor).toMatchObject({ on: "verdicts", router, approvedBy: [] });
      // Nobody works on it while a reviewer still owes a verdict: Waiting, never Working (#721 WS); counted as in
      // review, as its badge reads (#721 S-15).
      expect(row?.state.summary).toMatch(/^In review/);
      expect(row?.documents[0].changesWaiting).toBe(true);
      const w = row?.waitingFor?.on === "verdicts" ? row.waitingFor : null;
      const [owes, asked] = [w!.who[0], w!.requestedBy[0]];
      expect(row?.waitingOn).toBe(`Waiting for ${owes} · changes requested by ${asked}`);
      // The viewer who owes the verdict: asked, in their Waiting for me, and never "Working" to them.
      const mine = (await list(viewerId, { tab: "waiting" })).rows.find((r) => r.id === setId);
      expect(mine?.ask).toBe("review");
      expect(mine?.waitingOn).toBe(`${asked} requested changes · you're the last reviewer`);
      expect(mine?.state.summary).toBe("Waiting for your review");
      // Their Approve is the last verdict owed on a routed document: the row's Approve opens the step (#721 LN).
      expect(mine?.documents.find((d) => d.id === changes)?.approveHandsTo).toBe(router);
      // Not to anyone whose Approve would not be the last (the owner may not approve; pager already gave a verdict).
      expect(
        (await list(pagerId, { tab: "active" })).rows.find((r) => r.id === setId)?.documents[0].approveHandsTo,
      ).toBeNull();
      // The reviewer who requested changes: who it waits for, and what the router does then.
      const theirs = (await list(pagerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(theirs?.waitingOn).toBe(
        `Changes requested by you. Waiting for ${owes}. When every reviewer has given a verdict, ${router} decides what comes next.`,
      );
      // Once every verdict is in, it is with the writer again.
      await db.documentReviewer.updateMany({
        where: { documentId: changes, principalId: viewerId },
        data: { verdict: "approved", versionNumber: 1, verdictAt: new Date() },
      });
      const after = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(after?.waitingOn).toBe(`With ${writer} · changes requested by ${asked}`);
      // Every verdict in and no router job left to act: the author's turn.
      expect(after?.state.summary).toBe("Working · changes requested");
      expect(after?.documents[0].changesWaiting).toBeUndefined();
    } finally {
      await db.documentSet.deleteMany({ where: { routerAgentId: router } });
      await db.agent.deleteMany({ where: { id: router } });
    }
  });

  it("the verdicts line covers only the documents still owed a verdict, names a guest, and each document has its own", async () => {
    const router = `wr-router3-${s}`;
    await db.agent.create({
      data: {
        id: router,
        name: router,
        systemPrompt: "t",
        model: "t",
        budgetUsd: 1,
        ownerId,
        router: true,
        waitingThresholdDays: 0,
        timezone: "UTC",
      },
    });
    try {
      const setId = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId, name: "Two sent back", routerAgentId: router },
          select: { id: true },
        })
      ).id;
      // A: Pager asked for changes, a guest still owes a verdict. B: the viewer asked for changes, nobody owes one.
      const a = await doc("Owed A", { setId });
      const b = await doc("Settled B", { setId });
      for (const id of [a, b]) await setReview(id, "changes_requested");
      await reviewer(a, pagerId, { verdict: "changes_requested", versionNumber: 1 });
      const link = await createShareLink(db, {
        documentId: a,
        viewer: { kind: "principal", principalId: ownerId },
        permission: "comment",
      });
      const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gail" });
      await db.documentReviewer.create({ data: { documentId: a, guestId, verdict: "none" } });
      await reviewer(b, viewerId, { verdict: "changes_requested", versionNumber: 1 });
      // A was sent to review long ago: a sent-back document still owed a verdict has a waiting age.
      await db.documentReviewEvent.create({
        data: {
          documentId: a,
          kind: "submitted",
          fromState: "draft",
          toState: "in_review",
          versionNumber: 1,
          actorPrincipalId: ownerId,
          createdAt: new Date(Date.now() - 14 * 24 * 60 * 60 * 1000),
        },
      });

      const loaded = (await loadWork(db, ownerId)).rows.find((r) => r.setId === setId)!;
      const line = loaded.row.waitingFor;
      expect(line).toMatchObject({ on: "verdicts", who: ["Gail (guest)"], router });
      // Only A's reviewers: the viewer's change request on B is not on A's line.
      expect(line?.on === "verdicts" ? line.requestedBy : null).toHaveLength(1);
      expect(loaded.verdictsOf.has(a)).toBe(true);
      expect(loaded.verdictsOf.has(b)).toBe(false);
      expect(loaded.row.waitingDays).toBeGreaterThanOrEqual(9);
      expect(loaded.row.overdue).toBe(true);
    } finally {
      await db.documentSet.deleteMany({ where: { routerAgentId: router } });
      await db.agent.deleteMany({ where: { id: router } });
    }
  });

  it("a router its person cannot run is not named: the sent-back document is with its writer", async () => {
    const router = `wr-router4-${s}`;
    // Owned by someone else, with no grant to the set's owner: routing would not run it.
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId: pagerId, router: true },
    });
    try {
      const setId = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId, name: "Unrunnable router", routerAgentId: router },
          select: { id: true },
        })
      ).id;
      const d = await doc("Sent back", { setId });
      await setReview(d, "changes_requested");
      await reviewer(d, pagerId, { verdict: "changes_requested", versionNumber: 1 });
      await reviewer(d, viewerId);
      const row = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId);
      expect(row?.waitingFor).toMatchObject({ on: "author", who: writer });
    } finally {
      await db.documentSet.deleteMany({ where: { routerAgentId: router } });
      await db.agent.deleteMany({ where: { id: router } });
    }
  });

  it("without a router, a sent-back document is with its writer, except to a reviewer who still owes a verdict", async () => {
    const lone = await doc("Unrouted");
    await setReview(lone, "changes_requested");
    await grant(lone, viewerId, "comment");
    await reviewer(lone, pagerId, { verdict: "approved", versionNumber: 1 });
    await reviewer(lone, viewerId);
    const owner = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === lone);
    expect(owner?.waitingFor).toMatchObject({ on: "author" });
    const mine = (await list(viewerId, { tab: "waiting" })).rows.find((r) => r.id === lone);
    const w = mine?.waitingFor?.on === "verdicts" ? mine.waitingFor : null;
    expect(w).toMatchObject({ router: null, requestedBy: [] });
    expect(mine?.waitingOn).toBe(`${w!.approvedBy[0]} approved · you're the last reviewer`);
    // No router: the last reviewer's Approve stays one click from the row.
    expect(mine?.documents[0]).toMatchObject({ canApprove: true, approveHandsTo: null });
  });

  it("a chosen set with an alternative reopened in review is waiting on its reviewer again, not approved", async () => {
    const setId = await newSet("Reopened choice");
    const optA = await doc("Reopen A", { setId, option: "reopen-a" });
    const optC = await doc("Reopen C", { setId, option: "reopen-c" });
    await setReview(optC, "approved");
    await setReview(optA, "in_review");
    for (const id of [optA, optC]) await grant(id, viewerId, "comment");
    await reviewer(optC, viewerId, { verdict: "approved", versionNumber: 1 });
    await reviewer(optA, viewerId);

    const waiting = await list(viewerId, { tab: "waiting" });
    const row = waiting.rows.find((r) => r.id === setId);
    expect(row).toBeDefined();
    expect(row?.state).toMatchObject({ summary: "Choosing A · C", tone: "choose", done: false });
    expect(row?.ask).toBe("choose");
    expect(row?.documents.find((d) => d.id === optA)).toMatchObject({ canChoose: true });

    const approved = await list(viewerId, { tab: "approved" });
    expect(approved.rows.map((r) => r.id)).not.toContain(setId);
  });

  it("the row actions' booleans follow the document page's rules: reviewer, owner, outsider, final approver, read-only reviewer", async () => {
    const outsiderId = (await db.principal.create({ data: { subject: `wr-outsider-${s}` } })).id;
    // A final approver who is not one of the reviewers (Reject is theirs), and a reviewer whose grant is only read.
    const approverId = (await db.principal.create({ data: { subject: `wr-approver-${s}` } })).id;
    const readerId = (await db.principal.create({ data: { subject: `wr-readonly-${s}` } })).id;
    principals.push(outsiderId, approverId, readerId);
    const as = (principalId: string) => ({ kind: "principal" as const, principalId });
    const submit = (documentId: string) =>
      submitForReview(db, cipher, {
        documentId,
        viewer: as(ownerId),
        reviewers: [viewerId, readerId],
        finalApproverId: approverId,
      });
    const verdict = (documentId: string, v: "approve" | "request_changes") =>
      reviewDocument(db, cipher, { documentId, viewer: as(viewerId), verdict: v, versionNumber: 1 });

    // A choice between two options, both asked of the viewer.
    const choice = await newSet("Flag choice");
    const optA = await doc("Flag A", { setId: choice, option: "layout-a" });
    const optB = await doc("Flag B", { setId: choice, option: "layout-b" });
    // A set with a document the viewer approved, one they asked changes on, and one force-approved.
    const mixed = await newSet("Flag mixed");
    const approvedByMe = await doc("Flag approved by me", { setId: mixed });
    const changesByMe = await doc("Flag changes by me", { setId: mixed });
    const forced = await doc("Flag forced", { setId: mixed });
    // A lone document waiting on the viewer (no set: nothing to reject).
    const lone = await doc("Flag lone");
    // A rejected document in the mixed set: Archive takes it too.
    const rejected = await doc("Flag rejected", { setId: mixed });
    for (const id of [optA, optB, approvedByMe, changesByMe, forced, lone, rejected]) {
      await submit(id);
      await grant(id, outsiderId, "read");
      await grant(id, approverId, "comment").catch(() => undefined);
    }
    await rejectDocument(db, cipher, { documentId: rejected, viewer: as(ownerId), note: "not this one" });
    // The read-only reviewer: still listed, but their grant is read (no verdicts on the page).
    await db.resourceGrant.updateMany({
      where: { resourceType: "document", granteePrincipalId: readerId },
      data: { level: "read" },
    });
    await verdict(approvedByMe, "approve");
    await verdict(changesByMe, "request_changes");
    await forceApprove(db, cipher, { documentId: forced, viewer: as(ownerId), note: "ship it" });

    // What the document page offers each viewer (review-ui.ts): Approve, Request changes or Reject, Choose, Archive.
    const pageFlags = async (documentId: string, principalId: string) => {
      const r = await getReviewView(db, documentId, as(principalId), cipher);
      const mine = r.reviewers.find((x) => x.me && x.current)?.verdict ?? "none";
      return {
        canApprove: r.can.review && r.state !== "approved" && mine !== "approved",
        // A current reviewer only (#721 E2): Reject alone (an owner, a final approver) opens by the title link.
        canOpenReview: r.can.review,
        canChoose: r.can.choose,
        archive: r.can.archive,
      };
    };
    const rowsOf = async (principalId: string) => {
      const [active, approved] = await Promise.all([
        list(principalId, { tab: "active" }),
        list(principalId, { tab: "approved" }),
      ]);
      return [...active.rows, ...(active.quiet ?? []), ...approved.rows];
    };
    for (const who of [viewerId, ownerId, outsiderId, approverId, readerId]) {
      const rows = await rowsOf(who);
      for (const rowId of [choice, mixed, lone]) {
        const row = rows.find((r) => r.id === rowId);
        expect(row, `${who} sees ${rowId}`).toBeDefined();
        // Archive covers every member not archived, a rejected one included.
        const archive: boolean[] = [];
        for (const id of row!.archiveIds) archive.push((await pageFlags(id, who)).archive);
        if (rowId === mixed) expect(row!.archiveIds).toContain(rejected);
        for (const d of row!.documents) {
          const page = await pageFlags(d.id, who);
          expect(d).toMatchObject({
            id: d.id,
            canApprove: page.canApprove,
            canOpenReview: page.canOpenReview,
            // Choose is offered only inside an open choice (the Waiting for me rule).
            canChoose: rowId === choice ? page.canChoose : false,
          });
        }
        expect(row!.canArchive).toBe(archive.length > 0 && archive.every(Boolean));
      }
    }

    // Spot checks, so the comparison above cannot pass by both sides being false.
    const viewerRows = await rowsOf(viewerId);
    const flagsOf = (id: string) => viewerRows.flatMap((r) => r.documents).find((d) => d.id === id)!;
    expect(flagsOf(optA)).toMatchObject({ canApprove: true, canOpenReview: true, canChoose: true, version: 1 });
    expect(flagsOf(approvedByMe)).toMatchObject({ canApprove: false, canOpenReview: true });
    expect(flagsOf(changesByMe)).toMatchObject({ canApprove: true, canOpenReview: true });
    // A force approval ended the verdicts: nothing to review, so no Open to review (#721 E2).
    expect(flagsOf(forced)).toMatchObject({ canApprove: false, canOpenReview: false });
    expect(flagsOf(lone)).toMatchObject({ canApprove: true, canOpenReview: true, canChoose: false });
    expect(viewerRows.find((r) => r.id === mixed)?.canArchive).toBe(false);
    const ownerRows = await rowsOf(ownerId);
    expect(ownerRows.find((r) => r.id === mixed)?.canArchive).toBe(true);
    // Park and Stop (#721): the owner may, a reviewer with comment access may not; a lone document has neither.
    expect(ownerRows.find((r) => r.id === mixed)?.canHold).toBe(true);
    expect(viewerRows.find((r) => r.id === mixed)?.canHold).toBe(false);
    expect(viewerRows.find((r) => r.id === lone)?.canHold).toBe(false);
    const ownerFlags = ownerRows.flatMap((r) => r.documents).find((d) => d.id === forced)!;
    expect(ownerFlags).toMatchObject({ canApprove: false, canOpenReview: false });
    const outsiderRows = await rowsOf(outsiderId);
    for (const d of outsiderRows.flatMap((r) => r.documents))
      expect(d).toMatchObject({ canApprove: false, canOpenReview: false, canChoose: false });
    expect(outsiderRows.find((r) => r.id === mixed)?.canArchive).toBe(false);
    // The final approver may reject but gives no verdict: no Open to review (#721 E2), the title opens it; the
    // read-only reviewer gets neither.
    const approverFlags = (await rowsOf(approverId)).flatMap((r) => r.documents).find((d) => d.id === changesByMe)!;
    expect(approverFlags).toMatchObject({ canApprove: false, canOpenReview: false });
    for (const d of (await rowsOf(readerId)).flatMap((r) => r.documents))
      expect(d).toMatchObject({ canApprove: false, canOpenReview: false, canChoose: false });
  });

  it("review order: an input in the viewer's list comes before the document written from it, with Do this after (#721 E3)", async () => {
    const as = (principalId: string) => ({ kind: "principal" as const, principalId });
    const input = await doc("E3 Directions overview");
    const later = (
      await createDocument(db, cipher, {
        ownerId,
        title: "E3 Critique",
        markdown: `# E3 Critique\n\nFrom [the overview](/d/${input}).\n`,
        agentId: writer,
      })
    ).id;
    const lone = await doc("E3 Unrelated");
    // Submitted input first, so newest first would list the critique (and the unrelated one) before it.
    for (const id of [input, later, lone])
      await submitForReview(db, cipher, { documentId: id, viewer: as(ownerId), reviewers: [viewerId] });
    const rows = (await list(viewerId, { tab: "waiting" })).rows.filter((r) => [input, later, lone].includes(r.id));
    const ids = rows.map((r) => r.id);
    expect(ids.indexOf(input)).toBe(ids.indexOf(later) - 1);
    const dependent = rows.find((r) => r.id === later)!;
    expect(dependent.after).toMatchObject({ rowId: input, documentId: input, title: "E3 Directions overview" });
    expect(doThisAfterText(dependent.after!.title)).toBe("Do this after E3 Directions overview.");
    expect(rows.find((r) => r.id === input)?.after).toBeUndefined();
    expect(rows.find((r) => r.id === lone)?.after).toBeUndefined();
    // Every sort keeps it (the page sorts with the same function).
    for (const sort of ["oldest", "others_waiting"] as const) {
      const sorted = (await list(viewerId, { tab: "waiting", sort })).rows
        .map((r) => r.id)
        .filter((id) => [input, later].includes(id));
      expect(sorted).toEqual([input, later]);
    }
  });

  it("a document a person reopened says so in its reviewer's list: who, and the version their approval is on (#721 E-5)", async () => {
    const as = (principalId: string) => ({ kind: "principal" as const, principalId });
    const id = await doc("Reopened after approval");
    await submitForReview(db, cipher, { documentId: id, viewer: as(ownerId), reviewers: [viewerId] });
    await reviewDocument(db, cipher, { documentId: id, viewer: as(viewerId), verdict: "approve", versionNumber: 1 });
    expect((await list(viewerId, { tab: "waiting" })).rows.some((r) => r.id === id)).toBe(false);
    await reopenDocument(db, cipher, { documentId: id, viewer: as(ownerId) });
    const ownerName = (await principalNames(db, [ownerId])).get(ownerId)!;
    const row = (await list(viewerId, { tab: "waiting" })).rows.find((r) => r.id === id);
    const d = row?.documents.find((x) => x.id === id);
    expect(d?.asksYou).toBe(true);
    expect(d?.reopened).toEqual({ by: ownerName, approvedVersion: 1 });
    expect(reopenedNoticeText(d!.reopened!.by, d!.reopened!.approvedVersion)).toBe(
      `Reopened by ${ownerName}. Your approval is on v1.`,
    );
    // A new version after the reopen starts a new round: the notice is gone.
    await publishVersion(db, cipher, {
      documentId: id,
      markdown: "# Reopened\n\nRevised.\n",
      via: "editor",
      createdById: ownerId,
    });
    await submitForReview(db, cipher, { documentId: id, viewer: as(ownerId), reviewers: [viewerId] }).catch(
      () => undefined,
    );
    const later = (await list(viewerId, { tab: "waiting" })).rows.find((r) => r.id === id);
    expect(later?.documents.find((x) => x.id === id)?.reopened).toBeUndefined();
  });

  it("Archive takes a set's rejected option too: archiving archiveIds takes the row off the index", async () => {
    const as = { kind: "principal" as const, principalId: ownerId };
    const setId = await newSet("Options to drop");
    const a = await doc("Drop opt A", { setId, option: "drop-a" });
    const b = await doc("Drop opt B", { setId, option: "drop-b" });
    for (const id of [a, b]) await submitForReview(db, cipher, { documentId: id, viewer: as, reviewers: [viewerId] });
    await rejectDocument(db, cipher, { documentId: b, viewer: as, note: "no" });
    const row = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId)!;
    expect(row.documents.map((d) => d.id)).toEqual([a]);
    expect([...row.archiveIds].sort()).toEqual([a, b].sort());
    expect(row.canArchive).toBe(true);
    for (const id of row.archiveIds) await setArchived(db, { documentId: id, viewer: as, archived: true });
    for (const tab of ["active", "approved", "waiting"] as const) {
      const res = await list(ownerId, { tab });
      expect([...res.rows, ...(res.quiet ?? [])].some((r) => r.id === setId)).toBe(false);
    }
  });

  it("Waiting for me sorts newest first by default, oldest first, or others waiting on you first (#721 E)", async () => {
    const sorter = (await db.principal.create({ data: { subject: `wr-sorter-${s}` } })).id;
    principals.push(sorter);
    const as = { kind: "principal" as const, principalId: ownerId };
    const backdate = async (id: string, daysAgo: number) => {
      const at = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
      await db.documentReviewEvent.updateMany({ where: { documentId: id }, data: { createdAt: at } });
      await db.documentReviewer.updateMany({ where: { documentId: id }, data: { createdAt: at } });
    };
    const submitted = async (title: string, daysAgo: number, reviewers: string[]) => {
      const id = await doc(title);
      await submitForReview(db, cipher, { documentId: id, viewer: as, reviewers });
      await backdate(id, daysAgo);
      return id;
    };
    // Two reviewers, both owe: nobody waits on the sorter alone.
    const shared = await submitted("Sort shared", 3, [sorter, ownerId]);
    // The sorter is the only reviewer: the author waits on them.
    const alone = await submitted("Sort alone", 1, [sorter]);
    // The other reviewer approved: the sorter's is the last verdict owed.
    const last = await submitted("Sort last", 5, [sorter, ownerId]);
    await reviewDocument(db, cipher, { documentId: last, viewer: as, verdict: "approve", versionNumber: 1 });
    await backdate(last, 5);
    const ids = (r: WorkList) => r.rows.map((x) => x.id);
    const byDefault = await list(sorter, { tab: "waiting" });
    expect(ids(byDefault)).toEqual([alone, shared, last]);
    expect(ids(await list(sorter, { tab: "waiting", sort: "newest" }))).toEqual([alone, shared, last]);
    expect(ids(await list(sorter, { tab: "waiting", sort: "oldest" }))).toEqual([last, shared, alone]);
    const others = await list(sorter, { tab: "waiting", sort: "others_waiting" });
    expect(ids(others)).toEqual([alone, last, shared]);
    expect(others.rows.map((r) => r.othersWaitOnYou)).toEqual([true, true, false]);
    // Per document too (a project's lone-document rows read it): the document that waits on the sorter.
    expect(others.rows.map((r) => r.documents.find((d) => d.asksYou)?.othersWaitOnYou)).toEqual([true, true, false]);
    // The count, the newest line and the other sections do not change with the order.
    expect(others.counts.waiting).toBe(byDefault.counts.waiting);
    expect(others.summary?.newest?.title).toBe(byDefault.summary?.newest?.title);

    // In review for 6 days with another reviewer, and the sorter added only now: it asked them just now, so it is the
    // newest (first, and the one "Newest:" names), though its row's age is 6 days.
    const late = await submitted("Sort late ask", 6, [ownerId]);
    await grant(late, sorter, "comment");
    await reviewer(late, sorter);
    const now = await list(sorter, { tab: "waiting" });
    expect(ids(now)[0]).toBe(late);
    expect(now.summary?.newest?.title).toBe("Sort late ask");
    const lateRow = now.rows[0];
    expect(lateRow.waitingSince!.getTime()).toBeLessThan(lateRow.askedAt!.getTime() - 5 * 24 * 60 * 60 * 1000);
    expect(ids(await list(sorter, { tab: "waiting", sort: "oldest" })).at(-1)).toBe(late);
  });

  it("Active excludes rows unchanged for 15 days: they are in quiet", async () => {
    const fresh = await doc("Fresh work");
    const oldSet = await newSet("Old set");
    const old = await doc("Old work", { setId: oldSet });
    await age(old, 15, oldSet);
    const res = await list(ownerId, { tab: "active" });
    expect(res.rows.map((r) => r.id)).toContain(fresh);
    expect(res.rows.map((r) => r.id)).not.toContain(oldSet);
    expect(res.quiet?.map((r) => r.id)).toContain(oldSet);
    expect(res.counts.active).toBe(res.rows.length);
  });

  it("Approved pages 25 rows with a cursor across 30, newest approval first", async () => {
    const base = Date.now() - 10 * 24 * 60 * 60 * 1000;
    const ids: string[] = [];
    for (let i = 0; i < 30; i++) {
      const id = await doc(`Approved ${i}`, { owner: pagerId });
      await setReview(id, "approved");
      await db.documentReviewEvent.create({
        data: {
          documentId: id,
          kind: "approved",
          fromState: "in_review",
          toState: "approved",
          versionNumber: 1,
          createdAt: new Date(base + i * 60_000),
        },
      });
      ids.push(id);
    }
    const first = await list(pagerId, { tab: "approved" });
    expect(first.rows).toHaveLength(25);
    expect(first.rows[0].id).toBe(ids[29]);
    expect(first.rows[0].approvedAt?.getTime()).toBe(base + 29 * 60_000);
    expect(first.next).not.toBeNull();
    expect(first.counts.approved).toBe(30);
    const second = await list(pagerId, { tab: "approved", cursor: first.next! });
    expect(second.rows.map((r) => r.id)).toEqual([ids[4], ids[3], ids[2], ids[1], ids[0]]);
    expect(second.next).toBeNull();
  });

  it("search matches titles and set names; a bare issue key redirects to its view", async () => {
    const setId = await newSet("Lead-to-cash concepts");
    await doc("Concept Zebra", { setId });
    const other = await doc("Unrelated note");

    const byTitle = await list(ownerId, { tab: "active", q: "zEbRa" });
    expect(byTitle.rows.map((r) => r.id)).toEqual([setId]);
    const byName = await list(ownerId, { tab: "active", q: "lead-to-CASH" });
    expect(byName.rows.map((r) => r.id)).toEqual([setId]);
    expect(byName.rows.map((r) => r.id)).not.toContain(other);
    // A slug set name shows as words (#721 D1), so the words find it as well as the slug.
    const slugSet = await newSet("weekend-delivery-slots");
    await doc("Slots draft", { setId: slugSet });
    expect((await list(ownerId, { tab: "active", q: "delivery slots" })).rows.map((r) => r.id)).toEqual([slugSet]);
    expect((await list(ownerId, { tab: "active", q: "weekend-delivery" })).rows.map((r) => r.id)).toEqual([slugSet]);

    expect(await listWork(db, ownerId, { tab: "active", q: "PROJ-123" })).toEqual({
      redirect: "/d/?issue=jira:PROJ-123",
    });
    expect(await listWork(db, ownerId, { tab: "active", q: "proj-123" })).toEqual({
      redirect: "/d/?issue=jira:PROJ-123",
    });
    expect(await listWork(db, ownerId, { tab: "active", q: "Owner/Repo#12" })).toEqual({
      redirect: "/d/?issue=github:owner%2Frepo%2312",
    });
  });

  it("a set's issue shows on its row and filters by issue", async () => {
    const setId = await newSet("Linked set");
    await doc("Linked doc", { setId });
    const item = await db.workItem.create({
      data: { provider: "jira", key: `${project}-1`, scopeKey: project, title: "Lead-to-cash" },
    });
    await db.workIssueLink.create({ data: { workItemId: item.id, setId, source: "person" } });
    const res = await list(ownerId, { tab: "active", issue: { provider: "jira", key: `${project}-1` } });
    expect(res.rows.map((r) => r.id)).toEqual([setId]);
    expect(res.rows[0].issue).toEqual({
      workItemId: item.id,
      provider: "jira",
      key: `${project}-1`,
      title: "Lead-to-cash",
      url: null,
    });
  });

  it("a soft-deleted agent's rows stay with no agent name, id or filter for it", async () => {
    const ghost = `wr-ghost-${s}`;
    await db.agent.create({ data: { id: ghost, name: ghost, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId } });
    try {
      const setId = (
        await db.documentSet.create({ data: { agentId: ghost, ownerId, name: "Ghost set" }, select: { id: true } })
      ).id;
      const mk = async (title: string, inSet: boolean) =>
        (
          await createDocument(db, cipher, {
            ownerId,
            title,
            markdown: `# ${title}\n`,
            agentId: ghost,
            ...(inSet ? { setId } : {}),
          })
        ).id;
      await mk("Ghost doc", true);
      const lone = await mk("Ghost lone", false);
      // A run makes the delete soft (main's delete_agent): the agent row stays as its runs' FK target.
      await db.run.create({ data: { agentId: ghost, status: "succeeded", trigger: "manual" } });
      const before = await list(ownerId, { tab: "active" });
      expect(before.rows.find((r) => r.id === setId)).toMatchObject({ agentId: ghost, agentName: ghost });
      expect(before.filters.agents.some((a) => a.id === ghost)).toBe(true);

      await db.$transaction((tx) => deleteAgentInTx(tx, { id: ghost, name: ghost }));
      // A stale link (the delete clears Document.agentId): the loader still treats the agent as gone.
      await db.document.update({ where: { id: lone }, data: { agentId: ghost } });
      const after = await list(ownerId, { tab: "active" });
      const setRow = after.rows.find((r) => r.id === setId);
      const loneRow = after.rows.find((r) => r.id === lone);
      expect(setRow).toMatchObject({ kind: "set", agentId: null, agentName: null });
      expect(loneRow).toMatchObject({ kind: "document", agentId: null, agentName: null });
      expect(setRow?.waitingOn).not.toContain(ghost);
      expect(after.filters.agents.some((a) => a.id === ghost)).toBe(false);
      expect(JSON.stringify(after)).not.toContain(ghost);
      expect((await list(ownerId, { tab: "active", agentId: ghost })).rows).toEqual([]);
    } finally {
      await db.document.deleteMany({ where: { OR: [{ agentId: ghost }, { set: { agentId: ghost } }] } });
      await db.documentSet.deleteMany({ where: { agentId: ghost } });
      await db.run.deleteMany({ where: { agentId: ghost } });
      await db.agent.deleteMany({ where: { id: ghost } });
    }
  });

  it("offers agent and repository filters from the viewer's readable rows only", async () => {
    const hidden = `wr-hidden-${s}`;
    await db.agent.create({
      data: { id: hidden, name: hidden, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
    try {
      const filterer = (await db.principal.create({ data: { subject: `wr-filterer-${s}` } })).id;
      principals.push(filterer);
      const seen = await createDocument(db, cipher, {
        ownerId,
        title: "Seen",
        markdown: "# Seen\n",
        agentId: writer,
        repository: "acme/seen",
      });
      await createDocument(db, cipher, {
        ownerId,
        title: "Unseen",
        markdown: "# Unseen\n",
        agentId: hidden,
        repository: "acme/unseen",
      });
      await grant(seen.id, filterer, "read");
      // A set of the writer's holding a readable document by a helper agent, in its own repository: the filters
      // offer everything the match uses (every readable member's agent and repository), not only the row's owner.
      const helper = `wr-helper-${s}`;
      await db.agent.create({
        data: { id: helper, name: helper, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
      });
      const mixed = await newSet("Mixed set");
      const byHelper = await createDocument(db, cipher, {
        ownerId,
        title: "By helper",
        markdown: "# By helper\n",
        agentId: helper,
        setId: mixed,
        repository: "acme/helper",
      });
      // A member of the same set the filterer cannot read: its agent and repository stay out.
      await createDocument(db, cipher, {
        ownerId,
        title: "Hidden member",
        markdown: "# Hidden member\n",
        agentId: hidden,
        setId: mixed,
        repository: "acme/unseen",
      });
      await grant(byHelper.id, filterer, "read");
      const res = await list(filterer, { tab: "active" });
      expect(res.filters).toEqual({
        agents: [
          { id: helper, name: helper },
          { id: writer, name: writer },
        ].sort((a, b) => a.name.localeCompare(b.name)),
        repositories: ["acme/helper", "acme/seen"],
        labels: [],
      });
      expect(res.rows.map((r) => [r.title, r.agentId, r.repository]).sort()).toEqual([
        ["Mixed set", writer, "acme/helper"],
        ["Seen", writer, "acme/seen"],
      ]);
      expect(JSON.stringify(res)).not.toContain(hidden);
      expect(JSON.stringify(res)).not.toContain("acme/unseen");
      // Every offered choice matches: the helper agent finds the set it wrote a document in.
      const byHelperAgent = await list(filterer, { tab: "active", agentId: helper });
      expect(byHelperAgent.rows.map((r) => r.id)).toEqual([mixed]);
      const byHelperRepo = await list(filterer, { tab: "active", repository: "acme/helper" });
      expect(byHelperRepo.rows.map((r) => r.id)).toEqual([mixed]);
      // Filtering narrows the rows, never the choices.
      const none = await list(filterer, { tab: "active", repository: "acme/other" });
      expect(none.rows).toEqual([]);
      expect(none.filters.repositories).toEqual(["acme/helper", "acme/seen"]);
      await db.document.deleteMany({ where: { agentId: helper } });
      await db.agent.deleteMany({ where: { id: helper } });
    } finally {
      await db.document.deleteMany({ where: { agentId: hidden } });
      await db.agent.deleteMany({ where: { id: hidden } });
    }
  });

  it("search matches the keys and titles of a row's set-level and document-level issues", async () => {
    const bySet = await newSet("Plain set one");
    await doc("Plain doc one", { setId: bySet });
    const setItem = await db.workItem.create({
      data: { provider: "jira", key: `${project}-7`, scopeKey: project, title: "Quartermaster epic" },
    });
    await db.workIssueLink.create({ data: { workItemId: setItem.id, setId: bySet, source: "person" } });
    const byDoc = await newSet("Plain set two");
    const story = await doc("Plain doc two", { setId: byDoc });
    const docItem = await db.workItem.create({
      data: { provider: "jira", key: `${project}-8`, scopeKey: project, title: "Zeppelin story" },
    });
    await db.workIssueLink.create({ data: { workItemId: docItem.id, documentId: story, source: "created_ticket" } });

    expect((await list(ownerId, { tab: "active", q: "quartermaster" })).rows.map((r) => r.id)).toEqual([bySet]);
    expect((await list(ownerId, { tab: "active", q: "zeppelin" })).rows.map((r) => r.id)).toEqual([byDoc]);
    // A whole key, in any case, opens the issue instead of searching.
    expect(await listWork(db, ownerId, { tab: "active", q: `${project}-8`.toLowerCase() })).toEqual({
      redirect: `/d/?issue=jira:${project}-8`,
    });
  });
  it("Waiting for me's summary: your features moving on without you, your verdicts waiting for others, one count", async () => {
    const danaId = (await db.principal.create({ data: { subject: `wr-dana-${s}` } })).id;
    principals.push(danaId);
    const router = `wr-router5-${s}`;
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
    try {
      const routedSet = async (name: string, owner: string, stage: string) =>
        (
          await db.documentSet.create({
            data: { agentId: writer, ownerId: owner, name, routerAgentId: router, stage },
            select: { id: true },
          })
        ).id;
      const staged = async (title: string, setId: string, owner: string, markdown?: string) =>
        (
          await createDocument(db, cipher, {
            ownerId: owner,
            title,
            markdown: markdown ?? `# ${title}\n`,
            agentId: writer,
            setId,
          })
        ).id;
      // A: Dana's brief (approved), then a critique in review that waits on Pager, not Dana: moving on without her.
      const a1 = await routedSet(`feat-a-${s}`, danaId, "Brief");
      const aBrief = await staged("A brief", a1, danaId);
      await setReview(aBrief, "approved");
      const a2 = await routedSet(`feat-a-critique-${s}`, ownerId, "Critique");
      const aCritique = await staged("A critique", a2, ownerId, `# A critique\n\nOf [the brief](/d/${aBrief})\n`);
      await setReview(aCritique, "in_review");
      await grant(aCritique, danaId, "read");
      await reviewer(aCritique, pagerId);
      // B: Dana's draft brief, older activity: moving too, after A.
      const b1 = await routedSet(`feat-b-${s}`, danaId, "Brief");
      const bBrief = await staged("B brief", b1, danaId);
      await age(bBrief, 3, b1);
      // C: Dana's, but its critique asks her review: in her list, never "moving on without you".
      const c1 = await routedSet(`feat-c-${s}`, danaId, "Brief");
      const cBrief = await staged("C brief", c1, danaId);
      await setReview(cBrief, "approved");
      const c2 = await routedSet(`feat-c-critique-${s}`, ownerId, "Critique");
      const cCritique = await staged("C critique", c2, ownerId, `# C\n\nOf [the brief](/d/${cBrief})\n`);
      await setReview(cCritique, "in_review");
      await grant(cCritique, danaId, "comment");
      await reviewer(cCritique, danaId);
      // D: Dana's and done: left out.
      const d1 = await routedSet(`feat-d-${s}`, danaId, "Brief");
      const dBrief = await staged("D brief", d1, danaId);
      await setReview(dBrief, "approved");
      // E: someone else's; Dana approved its document, Pager still owes a verdict: waiting for others, not hers.
      const e1 = await routedSet(`feat-e-${s}`, ownerId, "Brief");
      const eBrief = await staged("E brief", e1, ownerId);
      await setReview(eBrief, "in_review");
      await grant(eBrief, danaId, "comment");
      await grant(eBrief, pagerId, "comment");
      await grant(eBrief, viewerId, "comment");
      await reviewer(eBrief, danaId, { verdict: "approved", versionNumber: 1 });
      await reviewer(eBrief, pagerId, { verdict: "changes_requested", versionNumber: 1 });
      await reviewer(eBrief, viewerId);

      const mine = await list(danaId, { tab: "waiting" });
      const summary = mine.summary!;
      // One source: the line's count, the tab's count and the rows agree.
      expect(summary.needs).toBe(mine.rows.length);
      expect(mine.counts.waiting).toBe(mine.rows.length);
      expect(mine.rows.map((r) => r.id)).toContain(c2);
      expect(summary.newest?.title).toBe("C critique");
      const moving = summary.moving.filter((m) => [a1, b1, c1, d1, e1].includes(m.id));
      expect(moving.map((m) => m.id)).toEqual([a1, b1]);
      const a = moving[0];
      expect(a).toMatchObject({ name: `feat-a-${s}`, href: `/d/?work=${a1}` });
      // Stages up to the current one, never one still to come; the current stage's document to open.
      expect(a.stages.map((st) => [st.label, st.mark])).toEqual([
        ["Brief", "done"],
        ["Critique", "progress"],
      ]);
      expect(a.open).toEqual({ stage: "Critique", pagePath: `/d/${aCritique}` });
      expect(a.waitingOn).not.toBe("");
      const reviewed = summary.reviewed.filter((r) => r.documentId === eBrief);
      expect(reviewed).toHaveLength(1);
      expect(reviewed[0]).toMatchObject({
        title: "E brief",
        setName: `feat-e-${s}`,
        verdict: "approved",
        version: 1,
        approvedBy: [],
        router: null,
      });
      expect(reviewed[0].requestedBy).toHaveLength(1);
      expect(reviewed[0].waitingFor).toHaveLength(1);
      // A reviewer who owns none of these has none of them moving; Pager (changes requested) waits on others too; the
      // viewer still owes E a verdict: it asks them, so it is not "waiting for others" to them.
      const pager = (await list(pagerId, { tab: "waiting" })).summary!;
      expect(pager.moving.some((m) => [a1, b1, c1, d1, e1].includes(m.id))).toBe(false);
      expect(pager.reviewed.some((r) => r.documentId === eBrief)).toBe(true);
      expect((await list(viewerId, { tab: "waiting" })).summary!.reviewed.some((r) => r.documentId === eBrief)).toBe(
        false,
      );
      // Other tabs carry no summary.
      expect((await list(danaId, { tab: "active" })).summary).toBeUndefined();
      // A parked feature waits on a person, not on the chain: not moving. A stage with no label opens by its set's name.
      const f1 = await routedSet(`feat-f-${s}`, danaId, "Brief");
      await staged("F brief", f1, danaId);
      await db.documentSet.update({ where: { id: f1 }, data: { workState: "parked" } });
      const g1 = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId: danaId, name: `feat-g-${s}`, routerAgentId: router },
          select: { id: true },
        })
      ).id;
      const gDoc = await staged("G draft", g1, danaId);
      const later = (await list(danaId, { tab: "waiting" })).summary!.moving;
      expect(later.some((m) => m.id === f1)).toBe(false);
      expect(later.find((m) => m.id === g1)?.open).toEqual({ stage: `feat-g-${s}`, pagePath: `/d/${gDoc}` });
      // CG (#721): D's finished brief handed to its router, which is running: D moves on without Dana at once, and
      // says the router is deciding; once the router starts another agent, that agent and when it started.
      await setReview(dBrief, "finished");
      const event = await db.documentReviewEvent.create({
        data: { documentId: dBrief, kind: "finished", fromState: "draft", toState: "finished", versionNumber: 1 },
      });
      const routerRun = await db.run.create({ data: { agentId: router, status: "running" } });
      await db.reviewJob.create({
        data: {
          reviewEventId: event.id,
          routerAgentId: router,
          setId: d1,
          routerRunId: routerRun.id,
          outcome: "started",
        },
      });
      const deciding = (await list(danaId, { tab: "waiting" })).summary!.moving.find((m) => m.id === d1);
      expect(deciding?.nextStage).toMatchObject({ agentName: router, kind: "deciding" });
      expect(deciding?.stages.map((st) => [st.label, st.mark])).toEqual([["Brief", "done"]]);
      expect(nextStageText(deciding!.nextStage!, new Date())).toBe(`${router} is deciding what starts next…`);
      // K1 (#721): while that router run is live the feature is in progress: on Active, never on Done, and an open
      // project (never under Finished projects).
      expect((await list(danaId, { tab: "active" })).rows.some((r) => r.id === d1)).toBe(true);
      expect((await list(danaId, { tab: "approved" })).rows.some((r) => r.id === d1)).toBe(false);
      const openIds = (await listProjects(db, danaId, { done: false })).rows.map((p) => p.id);
      const doneIds = (await listProjects(db, danaId, { done: true })).rows.map((p) => p.id);
      expect(openIds).toContain(d1);
      expect(doneIds).not.toContain(d1);
      const critic = `wr-critic-${s}`;
      await db.agent.create({
        data: { id: critic, name: critic, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
      });
      try {
        await db.run.update({ where: { id: routerRun.id }, data: { status: "succeeded", finishedAt: new Date() } });
        await db.run.create({ data: { agentId: critic, status: "running", parentRunId: routerRun.id } });
        const next = (await list(danaId, { tab: "waiting" })).summary!.moving.find((m) => m.id === d1);
        expect(next?.nextStage).toMatchObject({ agentName: critic, kind: "next" });
        expect(nextStageText(next!.nextStage!, new Date())).toBe(
          `${critic} is writing the next stage · started just now`,
        );
        // The reviewer's "Waiting for others" row says the same while an agent works on its set.
        // The router's run of E's job (it ended) started the critic: the critic's run is below it.
        const eRun = await db.run.create({ data: { agentId: router, status: "succeeded", finishedAt: new Date() } });
        await db.run.create({ data: { agentId: critic, status: "running", parentRunId: eRun.id } });
        const eEvent = await db.documentReviewEvent.create({
          data: {
            documentId: eBrief,
            kind: "approved",
            fromState: "in_review",
            toState: "in_review",
            versionNumber: 1,
          },
        });
        await db.reviewJob.create({
          data: {
            reviewEventId: eEvent.id,
            routerAgentId: router,
            setId: e1,
            routerRunId: eRun.id,
            outcome: "started",
          },
        });
        const eRow = (await list(danaId, { tab: "waiting" })).summary!.reviewed.find((r) => r.documentId === eBrief);
        expect(eRow?.nextStage).toMatchObject({ agentName: critic, kind: "next" });
      } finally {
        await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
        await db.run.deleteMany({ where: { agentId: { in: [router, critic] } } });
        await db.agent.deleteMany({ where: { id: critic } });
      }
    } finally {
      await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
      await db.document.deleteMany({ where: { set: { routerAgentId: router } } });
      await db.documentSet.deleteMany({ where: { routerAgentId: router } });
      await db.agent.deleteMany({ where: { id: router } });
    }
  });
  it("names guests still owed a verdict on the review line; resolves routers for verdicts given only on Waiting for me", async () => {
    const router = `wr-router6-${s}`;
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
    try {
      const routedSet = async (name: string) =>
        (
          await db.documentSet.create({
            data: { agentId: writer, ownerId, name, routerAgentId: router },
            select: { id: true },
          })
        ).id;
      // Guest: Pager approved, a guest still owes a verdict: the owner's review line names the guest too.
      const guestSet = await routedSet(`guest-owed-${s}`);
      const g = await doc("Guest owed", { setId: guestSet });
      await setReview(g, "in_review");
      await reviewer(g, pagerId, { verdict: "approved", versionNumber: 1 });
      const link = await createShareLink(db, {
        documentId: g,
        viewer: { kind: "principal", principalId: ownerId },
        permission: "comment",
      });
      const { guestId } = await registerGuest(db, { shareLinkId: link.id, name: "Gwen" });
      await db.documentReviewer.create({ data: { documentId: g, guestId, verdict: "none" } });
      const line = (await loadWork(db, ownerId)).rows.find((r) => r.setId === guestSet)?.row.waitingFor;
      expect(line).toEqual({ on: "review", who: ["Gwen (guest)"] });

      // The viewer approved H and no one else owes it: on Waiting for me, the router decides what comes next.
      const hSet = await routedSet(`viewer-approved-${s}`);
      const hDoc = await doc("Viewer approved", { setId: hSet });
      await setReview(hDoc, "in_review");
      await grant(hDoc, viewerId, "comment");
      await reviewer(hDoc, viewerId, { verdict: "approved", versionNumber: 1 });
      const looked: string[] = []; // documents whose router was looked up
      const spied = db.$extends({
        query: {
          document: {
            async findUnique({ args, query }) {
              // The router lookup's read (lineage.ts documentRouter: the document with its plan set's set).
              if (typeof args.where?.id === "string" && args.select && "planSet" in args.select)
                looked.push(args.where.id);
              return query(args);
            },
          },
        },
      }) as unknown as typeof db;
      const reviewedH = async () =>
        ((await listWork(spied, viewerId, { tab: "waiting" })) as WorkList).summary!.reviewed.find(
          (r) => r.documentId === hDoc,
        );
      expect((await reviewedH())?.router).toBe(router);
      expect(looked).toContain(hDoc);
      // Other tabs never read Waiting for others; the state line (#721 proposal 2) resolves its router once for the
      // label ("In review · …"), not per verdict.
      looked.length = 0;
      for (const tab of ["active", "approved"] as const) await listWork(spied, viewerId, { tab });
      expect(looked.filter((id) => id === hDoc).length).toBeLessThanOrEqual(2);
      expect((await loadWork(db, viewerId)).rows.find((r) => r.setId === hSet)?.reviewedByMe).toEqual([]);
      // Once the router has acted on the last verdict (a routing job for it), it is no longer named.
      const event = await db.documentReviewEvent.create({
        data: {
          documentId: hDoc,
          kind: "approved",
          fromState: "in_review",
          toState: "in_review",
          versionNumber: 1,
          actorPrincipalId: viewerId,
        },
      });
      await db.reviewJob.create({ data: { reviewEventId: event.id, routerAgentId: router, documentId: hDoc } });
      expect((await reviewedH())?.router).toBeNull();
      // While that last verdict waits out its settle window (review-routing/settle.ts), the router starts soon.
      await db.reviewJob.updateMany({ where: { reviewEventId: event.id }, data: { outcome: "settling" } });
      expect(await reviewedH()).toMatchObject({ router, routerStartsSoon: true });

      // The index lands on Waiting for me when a quiet section has rows, even with nothing asking; else on Active.
      const quietId = (await db.principal.create({ data: { subject: `wr-quiet-${s}` } })).id;
      const idleId = (await db.principal.create({ data: { subject: `wr-idle-${s}` } })).id;
      principals.push(quietId, idleId);
      await grant(hDoc, quietId, "comment");
      await reviewer(hDoc, quietId, { verdict: "approved", versionNumber: 1 });
      const quiet = await indexLanding(db, quietId);
      expect(quiet.tab).toBe("waiting");
      expect(quiet.list.counts.waiting).toBe(0);
      expect(quiet.list.summary?.reviewed.map((r) => r.documentId)).toEqual([hDoc]);
      const idle = await indexLanding(db, idleId);
      expect(idle.tab).toBe("active");
      expect(idle.list.summary).toBeUndefined();
    } finally {
      await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
      await db.documentSet.deleteMany({ where: { routerAgentId: router } });
      await db.agent.deleteMany({ where: { id: router } });
    }
  });
  it("a plan document's router is its plan's set's, as review actions resolve it, never its own set's", async () => {
    const router = `wr-router7-${s}`;
    await db.agent.create({
      data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
    });
    try {
      const plain = await newSet(`plan-home-${s}`);
      const routed = (
        await db.documentSet.create({
          data: { agentId: writer, ownerId, name: `plan-routed-${s}`, routerAgentId: router },
          select: { id: true },
        })
      ).id;
      const plan = await db.planSet.create({
        data: {
          agentId: writer,
          repository: `wr-${s.slice(0, 8)}/plans`,
          number: 1,
          store: "native",
          createdByRunId: `wr-run-${s}`,
          setId: routed,
        },
      });
      // D first, in the same set: a key by set alone would give P the router D resolved (none).
      const d = await doc("Plain D", { setId: plain });
      const p = await doc("Plan P", { setId: plain });
      await db.document.update({ where: { id: p }, data: { planSetId: plan.id } });
      for (const id of [d, p]) {
        await setReview(id, "in_review");
        await grant(id, viewerId, "comment");
        await reviewer(id, viewerId, { verdict: "approved", versionNumber: 1 });
      }
      const row = (await loadWork(db, viewerId, undefined, { reviewed: true })).rows.find((r) =>
        r.docs.some((x) => x.id === p),
      );
      const routerOf = (id: string) => row?.reviewedByMe.find((r) => r.documentId === id)?.router;
      expect(routerOf(p)).toBe(router);
      expect(routerOf(d)).toBeNull();
    } finally {
      await db.planSet.deleteMany({ where: { agentId: writer } });
      await db.documentSet.deleteMany({ where: { routerAgentId: router } });
      await db.agent.deleteMany({ where: { id: router } });
    }
  });
});
