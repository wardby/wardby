/**
 * Whether a sent-back document's round is undecided (review-round.ts, #721 WS) against real PostgreSQL, driven by real
 * submits and verdicts through the review router hook: a reviewer still owing, then the last verdict's settle window,
 * then the router acted. Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPrismaClient } from "../db.js";
import { createReviewRouterHook, drainSettledRouting, type StartRouter } from "../review-routing/hook.js";
import { setReviewActionHook } from "./review-hooks.js";
import { getReviewView, reviewDocument, submitForReview } from "./review.js";
import { changesWaitingDocs, undecidedRounds } from "./review-round.js";
import { draftPartOf } from "./draft-part-of.js";
import { createDocument } from "./service.js";

describe.skipIf(!process.env.DATABASE_URL)(
  "a sent-back document's review round (database)",
  { timeout: 60_000 },
  () => {
    const db = createPrismaClient();
    const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
    const s = randomUUID().slice(0, 8);
    const owner = `rr-owner-${s}`;
    const lee = `rr-lee-${s}`;
    const sam = `rr-sam-${s}`;
    const writer = `rr-writer-${s}`;
    const router = `rr-router-${s}`;
    const pending: Promise<void>[] = [];
    const deps = {
      startRouter: (async (input) => {
        const run = await db.run.create({ data: { agentId: input.routerAgentId, status: "succeeded" } });
        return { runId: run.id };
      }) satisfies StartRouter,
      secretValues: async () => [] as string[],
    };

    beforeAll(async () => {
      for (const id of [owner, lee, sam]) await db.principal.create({ data: { id, subject: id } });
      await db.agent.create({
        data: { id: writer, name: writer, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner },
      });
      await db.agent.create({
        data: { id: router, name: router, systemPrompt: "p", model: "m", budgetUsd: 1, ownerId: owner, router: true },
      });
      setReviewActionHook(createReviewRouterHook({ ...deps, track: (w) => void pending.push(w) }));
    });
    afterAll(async () => {
      setReviewActionHook(undefined);
      await db.reviewJob.deleteMany({ where: { routerAgentId: router } });
      await db.run.deleteMany({ where: { agentId: router } });
      await db.document.deleteMany({ where: { ownerId: owner } });
      await db.documentSet.deleteMany({ where: { agentId: writer } });
      await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [lee, sam] } } });
      await db.agent.deleteMany({ where: { id: { in: [writer, router] } } });
      await db.principal.deleteMany({ where: { id: { in: [owner, lee, sam] } } });
      await db.$disconnect();
    });

    const settle = async () => {
      await Promise.all(pending.splice(0));
    };
    const person = (principalId: string) => ({ kind: "principal" as const, principalId });
    /** A document in review by Lee and Sam, in a set with (or without) the router. */
    const inReview = async (title: string, routed: boolean, drafts: string[] = []) => {
      const set = await db.documentSet.create({
        data: { agentId: writer, ownerId: owner, name: title, ...(routed ? { routerAgentId: router } : {}) },
      });
      const draftIds: string[] = [];
      for (const t of drafts) {
        const draft = await createDocument(db, cipher, {
          ownerId: owner,
          title: t,
          markdown: `# ${t}\n`,
          agentId: writer,
        });
        await db.document.update({ where: { id: draft.id }, data: { setId: set.id } });
        draftIds.push(draft.id);
      }
      const doc = await createDocument(db, cipher, {
        ownerId: owner,
        title,
        markdown: `# ${title}\n`,
        agentId: writer,
      });
      await db.document.update({ where: { id: doc.id }, data: { setId: set.id } });
      for (const p of [lee, sam])
        await db.resourceGrant.create({
          data: {
            resourceType: "document",
            resourceId: doc.id,
            granteeKind: "principal",
            granteePrincipalId: p,
            granteeKey: `principal:${p}`,
            level: "comment",
          },
        });
      await submitForReview(db, cipher, { documentId: doc.id, viewer: person(owner), reviewers: [lee, sam] });
      await settle();
      return { id: doc.id, setId: set.id, draftIds };
    };
    const verdict = async (id: string, who: string, v: "approve" | "request_changes") => {
      await reviewDocument(db, cipher, { documentId: id, viewer: person(who), verdict: v, versionNumber: 1 });
      await settle();
    };
    const waits = async (d: { id: string; setId: string }) =>
      (await changesWaitingDocs(db, [{ ...d, state: "changes_requested" }])).has(d.id);

    it("a draft's routing log leaves out a sibling's rounds that started nothing while its reviewers owed (#721 RL)", async () => {
      const d = await inReview(`Sibling log ${s}`, true, ["Direction A"]);
      const [draft] = d.draftIds;
      await verdict(d.id, lee, "request_changes");
      // The overview's own log says who it was waiting for; the draft's says nothing of those runs.
      const own = (await getReviewView(db, d.id, person(owner))).routing?.jobs ?? [];
      expect(own.length).toBeGreaterThanOrEqual(2);
      expect(own.every((j) => j.waitingFor.length > 0)).toBe(true);
      expect((await getReviewView(db, draft, person(owner))).routing?.jobs ?? []).toEqual([]);
    });

    it("routed: owed, then the last verdict's settle window, wait; once the router acted it is the author's turn", async () => {
      const d = await inReview(`Routed ${s}`, true);
      // RL: the submit's router run started nothing while both reviewers owed a verdict: it was waiting for them.
      const submitJob = (await getReviewView(db, d.id, person(owner))).routing?.jobs.at(-1);
      expect(submitJob).toMatchObject({ outcome: "started", started: [] });
      expect(submitJob?.waitingFor).toHaveLength(2);
      await verdict(d.id, lee, "request_changes");
      expect((await undecidedRounds(db, [d.id])).get(d.id)).toBe("owed");
      expect(await waits(d)).toBe(true);
      expect((await getReviewView(db, d.id, person(owner))).changesWaiting).toBe(true);
      await verdict(d.id, sam, "approve");
      expect((await undecidedRounds(db, [d.id])).get(d.id)).toBe("router");
      expect(await waits(d)).toBe(true);
      await db.reviewJob.updateMany({
        where: { routerAgentId: router, outcome: "settling" },
        data: { settleUntil: new Date(Date.now() - 1000) },
      });
      await drainSettledRouting(db, deps, { routerAgentIds: [router] });
      expect((await undecidedRounds(db, [d.id])).has(d.id)).toBe(false);
      expect(await waits(d)).toBe(false);
      expect((await getReviewView(db, d.id, person(owner))).changesWaiting).toBe(false);
    });

    it("a draft is part of its sent-back overview only while that round is undecided; once the router acted, Finish is back (#721 PO)", async () => {
      const d = await inReview(`Overview ${s}`, true, [`Direction A ${s}`]);
      const [a] = d.draftIds;
      const asOwner = person(owner);
      // In review: part of it, no Finish and hand.
      expect((await draftPartOf(db, [a])).get(a)?.documentId).toBe(d.id);
      // Lee sends it back while Sam still owes a verdict: the round is undecided, so still part of it.
      await verdict(d.id, lee, "request_changes");
      expect((await draftPartOf(db, [a])).get(a)?.documentId).toBe(d.id);
      expect(await getReviewView(db, a, asOwner)).toMatchObject({ partOf: `Overview ${s}`, partOfRound: true });
      // Sam's verdict is in; the router has not acted yet (its settle window): still part of it.
      await verdict(d.id, sam, "approve");
      expect((await undecidedRounds(db, [d.id])).get(d.id)).toBe("router");
      expect((await draftPartOf(db, [a])).has(a)).toBe(true);
      // The router acts and starts nothing (its run ended): the round is over. The draft is Working again, with
      // Finish and hand back (partOfRound false).
      await db.reviewJob.updateMany({
        where: { routerAgentId: router, outcome: "settling" },
        data: { settleUntil: new Date(Date.now() - 1000) },
      });
      await drainSettledRouting(db, deps, { routerAgentIds: [router] });
      const job = (await getReviewView(db, d.id, asOwner)).routing?.jobs.at(-1);
      expect(job).toMatchObject({ outcome: "started", started: [] });
      expect((await draftPartOf(db, [a])).has(a)).toBe(false);
      const after = await getReviewView(db, a, asOwner);
      expect(after).toMatchObject({ state: "draft", partOf: null, partOfRound: false });
      expect(after.can.finish).toBe(true);
    });

    it("without a router a send-back is the author's at once, even with a reviewer still owing", async () => {
      const d = await inReview(`Unrouted ${s}`, false);
      await verdict(d.id, lee, "request_changes");
      expect((await undecidedRounds(db, [d.id])).get(d.id)).toBe("owed");
      expect(await waits(d)).toBe(false);
    });
  },
);
