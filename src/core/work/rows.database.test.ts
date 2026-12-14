/** The work index rows (spec §2) against real PostgreSQL: readable rows only, tabs, paging and search. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteAgentInTx } from "../agent-delete.js";
import { createPrismaClient } from "../db.js";
import {
  forceApprove,
  getReviewView,
  rejectDocument,
  reviewDocument,
  setArchived,
  submitForReview,
} from "../documents/review.js";
import { createDocument } from "../documents/service.js";
import { listArchived, listWork, type ArchivedList, type WorkList } from "./rows.js";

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
  /** The writer's live run: a draft it is writing is on Active (a draft with no live run is the owner's). */
  let liveRun: string;
  const principals: string[] = [];

  beforeAll(async () => {
    ownerId = (await db.principal.create({ data: { subject: `wr-owner-${s}` } })).id;
    viewerId = (await db.principal.create({ data: { subject: `wr-viewer-${s}` } })).id;
    pagerId = (await db.principal.create({ data: { subject: `wr-pager-${s}` } })).id;
    principals.push(ownerId, viewerId, pagerId);
    await db.agent.create({
      data: { id: writer, name: writer, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId },
    });
    liveRun = (await db.run.create({ data: { agentId: writer, status: "running", trigger: "manual" } })).id;
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: { in: principals } } });
    await db.documentSet.deleteMany({ where: { agentId: writer } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: principals } } });
    await db.workItem.deleteMany({ where: { scopeKey: project } });
    await db.run.deleteMany({ where: { agentId: writer } });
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
        runId: liveRun,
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
  /** A document leaves its draft: the writer's run that wrote it is no longer on it (else it reads Being revised). */
  const setReview = async (id: string, reviewState: string) => {
    await db.documentVersion.updateMany({ where: { documentId: id }, data: { runId: null } });
    return db.document.update({ where: { id }, data: { reviewState } });
  };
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

  it("Waiting holds the reviews the viewer still owes, not a reviewer who already gave a current verdict", async () => {
    const pending = await doc("Waiting review");
    await setReview(pending, "in_review");
    await grant(pending, viewerId, "comment");
    await reviewer(pending, viewerId);

    const done = await doc("Already reviewed");
    await setReview(done, "in_review");
    await grant(done, viewerId, "comment");
    await reviewer(done, viewerId, { verdict: "approved", versionNumber: 1 });

    // An older verdict (on v0) counts as pending again. (A document with changes asked is the router's, so the stale
    // verdict is shown on one in review.)
    const stale = await doc("Stale verdict");
    await setReview(stale, "in_review");
    await grant(stale, viewerId, "comment");
    await reviewer(stale, viewerId, { verdict: "changes_requested", versionNumber: 0 });

    // A loose set's options are counted like any document (there is no choosing step outside a project stage): both
    // approved by the viewer, nobody owes a verdict, so it waits on nobody.
    const choiceSet = await newSet("Wireframes");
    const optA = await doc("Wire A", { setId: choiceSet, option: "wireframes-a" });
    const optB = await doc("Wire B", { setId: choiceSet, option: "wireframes-b" });
    for (const id of [optA, optB]) {
      await setReview(id, "in_review");
      await grant(id, viewerId, "comment");
      await reviewer(id, viewerId, { verdict: "approved", versionNumber: 1 });
    }
    // The viewer was asked on the stale one first: it is the oldest request.
    await db.documentReviewer.updateMany({
      where: { documentId: stale },
      data: { createdAt: new Date(Date.now() - 60 * 60 * 1000) },
    });

    const waiting = await list(viewerId, { tab: "waiting" });
    const ids = waiting.rows.map((r) => r.id);
    expect(ids).toContain(pending);
    expect(ids).toContain(stale);
    expect(ids).not.toContain(choiceSet);
    expect(ids).not.toContain(done);
    expect(waiting.rows.find((r) => r.id === pending)?.state).toMatchObject({
      code: "in_review",
      tab: "waiting",
      done: false,
      working: false,
    });
    expect(waiting.rows.find((r) => r.id === stale)?.state).toMatchObject({ code: "in_review", tab: "waiting" });
    expect(ids.indexOf(stale)).toBeLessThan(ids.indexOf(pending));
    expect(waiting.counts.waiting).toBe(waiting.rows.length);

    // The owner who is no reviewer is not asked.
    const owner = await list(ownerId, { tab: "waiting" });
    expect(owner.rows.map((r) => r.id)).not.toContain(pending);
    expect(owner.rows.map((r) => r.id)).not.toContain(choiceSet);
  });

  it("a set with one document approved and another in review waits on its reviewer, not approved", async () => {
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
    expect(row?.state).toMatchObject({ code: "in_review", done: false, tab: "waiting" });
    expect(row?.state.line).toMatch(/^In review · \d of \d approved · waiting for /);
    // A loose option set keeps main's Choose… until it is an options stage in a project.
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
    // Sent for review once its writer's run is done (a live run under changes asked reads Being revised).
    const submit = async (documentId: string) => {
      await db.documentVersion.updateMany({ where: { documentId }, data: { runId: null } });
      return submitForReview(db, cipher, {
        documentId,
        viewer: as(ownerId),
        reviewers: [viewerId, readerId],
        finalApproverId: approverId,
      });
    };
    const verdict = (documentId: string, v: "approve" | "request_changes") =>
      reviewDocument(db, cipher, {
        documentId,
        viewer: as(viewerId),
        verdict: v,
        versionNumber: 1,
        note: "Needs changes",
      });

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
    await forceApprove(db, cipher, { documentId: forced, viewer: as(approverId), note: "ship it" });

    // What the document page offers each viewer (review-ui.ts): Approve, Request changes or Reject, Choose, Archive.
    const pageFlags = async (documentId: string, principalId: string) => {
      const r = await getReviewView(db, documentId, as(principalId), cipher);
      const mine = r.reviewers.find((x) => x.me && x.current)?.verdict ?? "none";
      return {
        canApprove: r.can.review && r.state !== "approved" && mine !== "approved",
        canOpenReview: (r.can.review && mine !== "changes_requested") || r.can.reject,
        canChoose: r.can.choose,
        archive: r.can.archive,
      };
    };
    // Every row the viewer has, whichever tab it is on (each row is on one tab: the state model's).
    const rowsOf = async (principalId: string) => {
      const [waiting, active, approved] = await Promise.all([
        list(principalId, { tab: "waiting" }),
        list(principalId, { tab: "active" }),
        list(principalId, { tab: "approved" }),
      ]);
      return [...waiting.rows, ...active.rows, ...(active.quiet ?? []), ...approved.rows];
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
            // A loose option set offers Choose… as the page does (main's rule, until it is an options stage).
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
    expect(flagsOf(forced)).toMatchObject({ canApprove: false, canOpenReview: true });
    expect(flagsOf(lone)).toMatchObject({ canApprove: true, canOpenReview: true, canChoose: false });
    expect(viewerRows.find((r) => r.id === mixed)?.canArchive).toBe(false);
    const ownerRows = await rowsOf(ownerId);
    expect(ownerRows.find((r) => r.id === mixed)?.canArchive).toBe(true);
    const ownerFlags = ownerRows.flatMap((r) => r.documents).find((d) => d.id === forced)!;
    expect(ownerFlags).toMatchObject({ canApprove: false, canOpenReview: true });
    const outsiderRows = await rowsOf(outsiderId);
    for (const d of outsiderRows.flatMap((r) => r.documents))
      expect(d).toMatchObject({ canApprove: false, canOpenReview: false, canChoose: false });
    expect(outsiderRows.find((r) => r.id === mixed)?.canArchive).toBe(false);
    // The final approver may reject (Open to review) but gives no verdict; the read-only reviewer gets neither.
    const approverFlags = (await rowsOf(approverId)).flatMap((r) => r.documents).find((d) => d.id === changesByMe)!;
    expect(approverFlags).toMatchObject({ canApprove: false, canOpenReview: true });
    for (const d of (await rowsOf(readerId)).flatMap((r) => r.documents))
      expect(d).toMatchObject({ canApprove: false, canOpenReview: false, canChoose: false });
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

  describe("archived documents (docs/states.md Off the board: Archived)", () => {
    const as = (principalId: string) => ({ kind: "principal" as const, principalId });
    const archive = (id: string) => setArchived(db, { documentId: id, viewer: as(ownerId), archived: true });
    const listArchivedFor = async (principalId: string, opts: Parameters<typeof listArchived>[2] = {}) =>
      (await listArchived(db, principalId, opts)) as ArchivedList;

    it("a live set's card leaves its archived documents out; they are listed as archived instead", async () => {
      const setId = await newSet("Half archived");
      const kept = await doc("Kept part", { setId });
      const gone = await doc("Archived part", { setId });
      await archive(gone);

      const row = (await list(ownerId, { tab: "active" })).rows.find((r) => r.id === setId)!;
      expect(row.documents.map((d) => d.id)).toEqual([kept]);
      expect(row.rejectedCount).toBe(0);

      const archived = await listArchivedFor(ownerId, {});
      const entry = archived.rows.find((r) => r.id === gone);
      expect(entry).toMatchObject({
        title: "Archived part",
        kind: "document",
        version: 1,
        pagePath: `/d/${gone}`,
        canUnarchive: true,
        set: { id: setId, name: "Half archived", wholeSetArchived: false },
      });
      expect(entry?.archivedAt).toBeInstanceOf(Date);
      expect(archived.rows.some((r) => r.id === kept)).toBe(false);
    });

    it("lists a fully archived set's documents and a lone archived document, newest archived first", async () => {
      const setId = await newSet("All archived");
      const one = await doc("Whole set one", { setId });
      const two = await doc("Whole set two", { setId });
      const lone = await doc("Lone archived");
      await archive(one);
      await archive(two);
      await archive(lone);
      // Archive times one second apart, oldest first, so the order is certain.
      for (const [i, id] of [one, two, lone].entries())
        await db.$executeRaw`UPDATE "DocumentReviewEvent" SET "createdAt" = ${new Date(Date.now() - (3 - i) * 1000)} WHERE "documentId" = ${id} AND "kind" = 'archived'`;

      const rows = (await listArchivedFor(ownerId, {})).rows.filter((r) => [one, two, lone].includes(r.id));
      expect(rows.map((r) => r.id)).toEqual([lone, two, one]);
      expect(rows.find((r) => r.id === lone)?.set).toBeNull();
      expect(rows.find((r) => r.id === one)?.set).toEqual({ id: setId, name: "All archived", wholeSetArchived: true });
    });

    it("Unarchive is the owner's: a reader sees the archived document without it", async () => {
      const lone = await doc("Read-only archived");
      await grant(lone, viewerId, "read");
      await archive(lone);
      const entry = (await listArchivedFor(viewerId, {})).rows.find((r) => r.id === lone);
      expect(entry).toMatchObject({ canUnarchive: false });
    });

    it("counts archived documents, narrows by search, and pages 25 at a time", async () => {
      const ids: string[] = [];
      for (let i = 0; i < 27; i++) ids.push(await doc(`Pager archived ${i}`, { owner: pagerId }));
      for (const id of ids) await setArchived(db, { documentId: id, viewer: as(pagerId), archived: true });

      const first = await listArchivedFor(pagerId, {});
      expect(first.counts.archived).toBe(27);
      expect(first.rows).toHaveLength(25);
      expect(first.next).not.toBeNull();
      const second = await listArchivedFor(pagerId, { cursor: first.next! });
      expect(second.rows).toHaveLength(2);
      expect(new Set([...first.rows, ...second.rows].map((r) => r.id))).toEqual(new Set(ids));

      const found = await listArchivedFor(pagerId, { q: "archived 13" });
      expect(found.rows.map((r) => r.title)).toEqual(["Pager archived 13"]);
      expect(found.counts.archived).toBe(1);
      // The other tabs carry the archived count too, for the sidebar.
      expect((await list(pagerId, { tab: "active" })).counts.archived).toBe(27);
    });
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
      const before = await list(ownerId, { tab: "waiting" });
      expect(before.rows.find((r) => r.id === setId)).toMatchObject({ agentId: ghost, agentName: ghost });
      expect(before.filters.agents.some((a) => a.id === ghost)).toBe(true);

      await db.$transaction((tx) => deleteAgentInTx(tx, { id: ghost, name: ghost }));
      // A stale link (the delete clears Document.agentId): the loader still treats the agent as gone.
      await db.document.update({ where: { id: lone }, data: { agentId: ghost } });
      const after = await list(ownerId, { tab: "waiting" });
      const setRow = after.rows.find((r) => r.id === setId);
      const loneRow = after.rows.find((r) => r.id === lone);
      expect(setRow).toMatchObject({ kind: "set", agentId: null, agentName: null });
      expect(loneRow).toMatchObject({ kind: "document", agentId: null, agentName: null });
      expect(JSON.stringify(setRow?.state)).not.toContain(ghost);
      expect(after.filters.agents.some((a) => a.id === ghost)).toBe(false);
      expect(JSON.stringify(after)).not.toContain(ghost);
      expect((await list(ownerId, { tab: "waiting", agentId: ghost })).rows).toEqual([]);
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

  describe("the state model's facts on the row", () => {
    const router = `wr-router-${s}`;
    const named: Record<string, string> = {};
    const person = async (name: string) => {
      const id = (
        await db.principal.create({
          data: {
            subject: `wr-${name.toLowerCase()}-${s}`,
            profile: { create: { displayName: name, source: "self-hosted" } },
          },
        })
      ).id;
      principals.push(id);
      named[name] = id;
      return id;
    };
    const run = async (agentId: string, status: "running" | "succeeded") =>
      (
        await db.run.create({
          data: { agentId, status, trigger: "manual", finishedAt: status === "running" ? null : new Date() },
        })
      ).id;
    const as = (principalId: string) => ({ kind: "principal" as const, principalId });
    const rowIn = async (principalId: string, id: string) => {
      for (const tab of ["waiting", "active", "approved"] as const) {
        const res = await list(principalId, { tab });
        const row = [...res.rows, ...(res.quiet ?? [])].find((r) => r.id === id);
        if (row) return { tab, row };
      }
      return null;
    };

    beforeAll(async () => {
      await db.agent.create({
        data: { id: router, name: router, systemPrompt: "t", model: "t", budgetUsd: 1, ownerId, router: true },
      });
      await person("Lee");
      await person("Priya");
    });
    afterAll(async () => {
      await db.project.deleteMany({ where: { ownerId } });
      await db.document.deleteMany({ where: { ownerId } });
      await db.run.deleteMany({ where: { agentId: { in: [writer, router] }, id: { not: liveRun } } });
      await db.agent.deleteMany({ where: { id: router } });
      await db.principalProfile.deleteMany({ where: { principalId: { in: Object.values(named) } } });
    });

    it("a done row shows nobody working, even with a live run under it", async () => {
      const setId = await newSet("Finished brief");
      const live = await run(writer, "running");
      const id = (
        await createDocument(db, cipher, {
          ownerId,
          title: "Brief",
          markdown: "# Brief\n",
          agentId: writer,
          runId: live,
          setId,
        })
      ).id;
      // While the run writes it, the writer has it and is working.
      const writing = await rowIn(ownerId, setId);
      expect(writing?.tab).toBe("active");
      expect(writing?.row.state).toMatchObject({ code: "being_written", holder: [writer], working: true });
      expect(writing?.row.working).toMatchObject({ agentName: writer, status: "working" });

      // Approved (a loose set: that is the end of it) while the run is still live: done, nobody has it, nobody works.
      await setReview(id, "approved");
      const done = await rowIn(ownerId, setId);
      expect(done?.tab).toBe("approved");
      expect(done?.row.state).toMatchObject({
        code: "approved",
        done: true,
        holder: [],
        working: false,
        tab: "approved",
      });
      expect(done?.row.state.line).toBe("Approved · no next step");
      expect(done?.row.working).toBeNull();
    });

    it("who has it is the reviewers who still owe a verdict, not the writer", async () => {
      const setId = await newSet("Critique");
      const wrote = await run(writer, "succeeded");
      const id = (
        await createDocument(db, cipher, {
          ownerId,
          title: "Critique",
          markdown: "# Critique\n",
          agentId: writer,
          runId: wrote,
          setId,
        })
      ).id;
      await submitForReview(db, cipher, { documentId: id, viewer: as(ownerId), reviewers: [named.Lee, named.Priya] });
      await reviewDocument(db, cipher, { documentId: id, viewer: as(named.Lee), verdict: "approve", versionNumber: 1 });

      const owner = await rowIn(ownerId, setId);
      expect(owner?.tab).toBe("active");
      expect(owner?.row.state).toMatchObject({ code: "in_review", holder: ["Priya"], working: false });
      expect(owner?.row.state.holder).not.toContain(writer);
      expect(owner?.row.state.line).toMatch(/^In review · \d of \d approved · waiting for Priya$/);
      expect(owner?.row.working).toBeNull();
      // The page's words are the state model's: the stage name, the one label (the chip) and the detail line.
      expect(owner?.row.state.words).toEqual({
        stage: "Critique",
        headline: "In review · 1 of 2 approved · waiting for Priya",
        sentence: null,
      });
      // Waiting for me is the holder's tab: Priya's, not Lee's (who has answered).
      const priya = await rowIn(named.Priya, setId);
      expect(priya?.tab).toBe("waiting");
      // Priya is the last verdict owed: the next step starts when she acts.
      expect(priya?.row.state.blocking).toBe(true);
      expect(owner?.row.state.blocking).toBe(false);
      expect((await rowIn(named.Lee, setId))?.tab).toBe("active");
    });

    it("Coming to you: a reviewer of a document being revised sees it coming, not waiting; nobody else does", async () => {
      const setId = await newSet("Revise me");
      const wrote = await run(writer, "succeeded");
      const id = (
        await createDocument(db, cipher, {
          ownerId,
          title: "Revise me",
          markdown: "# Revise me\n",
          agentId: writer,
          runId: wrote,
          setId,
        })
      ).id;
      await submitForReview(db, cipher, { documentId: id, viewer: as(ownerId), reviewers: [named.Priya] });
      expect((await rowIn(named.Priya, setId))?.row.state).toMatchObject({ tab: "waiting", comingToYou: false });
      await reviewDocument(db, cipher, {
        documentId: id,
        viewer: as(named.Priya),
        verdict: "request_changes",
        note: "Needs changes",
        versionNumber: 1,
      });
      // Changes asked, no run yet: the owner has it; it is not coming to Priya (nothing is being written).
      expect((await rowIn(named.Priya, setId))?.row.state).toMatchObject({
        code: "changes_asked",
        tab: "active",
        comingToYou: false,
      });
      // The writer's run is live again: being revised. Priya (a reviewer) sees it coming; the owner and Lee do not.
      await db.run.update({ where: { id: wrote }, data: { status: "running", finishedAt: null } });
      const priya = await rowIn(named.Priya, setId);
      expect(priya?.row.state).toMatchObject({
        code: "being_revised",
        tab: "active",
        comingToYou: true,
        blocking: false,
      });
      expect((await rowIn(ownerId, setId))?.row.state.comingToYou).toBe(false);
      expect((await rowIn(named.Lee, setId))?.row.state.comingToYou ?? false).toBe(false);
    });

    it("an approved set in a project stage with no outcome is not done: the router has it until the outcome is stored", async () => {
      const setId = await newSet("Directions");
      const id = await doc("Directions", { setId });
      await setReview(id, "approved");
      const project = await db.project.create({ data: { ownerId, routerAgentId: router, triggerKind: "request" } });
      const stage = await db.stage.create({
        data: { projectId: project.id, position: 0, label: "Directions", setId, currentDocumentId: id },
      });

      const choosing = await rowIn(ownerId, setId);
      expect(choosing?.tab).toBe("active");
      // The row carries its project for the card's Park… / Stop…: the owner may act, a reviewer may not.
      expect(choosing?.row.project).toEqual({ id: project.id, parked: false, canAct: true });
      expect(choosing?.row.state).toMatchObject({ code: "approved", done: false, holder: [router], working: true });
      expect(choosing?.row.state.line).toBe(`Approved · ${router} is choosing what comes next`);
      expect(choosing?.row.approvedAt).toBeNull();

      const next = await db.stage.create({ data: { projectId: project.id, position: 1, label: "Critique" } });
      await db.stage.update({ where: { id: stage.id }, data: { outcome: "moved_on", nextStageId: next.id } });
      const moved = await rowIn(ownerId, setId);
      expect(moved?.tab).toBe("approved");
      expect(moved?.row.state).toMatchObject({ code: "moved_on", done: true, holder: [], working: false });
      expect(moved?.row.state.line).toBe("Moved on · to Critique");
    });

    it("a choosing stage waits on its owner, who alone is offered Choose on the options", async () => {
      const setId = await newSet("Layouts");
      const overview = await doc("Layouts", { setId });
      const optA = await doc("Layout A", { setId, option: "layout-a" });
      const optB = await doc("Layout B", { setId, option: "layout-b" });
      await db.document.updateMany({ where: { id: { in: [optA, optB] } }, data: { partOfId: overview } });
      await setReview(overview, "approved");
      for (const d of [overview, optA, optB]) await grant(d, viewerId, "comment");
      const project = await db.project.create({ data: { ownerId, routerAgentId: router, triggerKind: "request" } });
      await db.stage.create({
        data: {
          projectId: project.id,
          position: 0,
          label: "Layouts",
          shape: "options",
          setId,
          currentDocumentId: overview,
        },
      });

      const owner = await rowIn(ownerId, setId);
      expect(owner?.tab).toBe("waiting");
      expect(owner?.row.state).toMatchObject({ code: "choosing", working: false });
      expect(owner?.row.state.line).toMatch(/^Choosing · pick one of \d+ directions · waiting for /);
      expect(
        owner?.row.documents
          .filter((d) => d.canChoose)
          .map((d) => d.id)
          .sort(),
      ).toEqual([optA, optB].sort());
      const viewer = await rowIn(viewerId, setId);
      expect(viewer?.tab).toBe("active");
      expect(viewer?.row.documents.some((d) => d.canChoose)).toBe(false);
    });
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
});
