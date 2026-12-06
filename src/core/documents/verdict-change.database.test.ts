/**
 * A reviewer's verdict change answered in one sentence (#721 R6-5) against real PostgreSQL: getReviewView's myChange
 * (late after the document written from it was started, in time before, none for a first verdict), the held owner
 * once that document is in review, and review_document's result (reviewPayload) saying it in place of "starts in
 * about a minute" and "You can change this until…". Skipped without DATABASE_URL.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Principal } from "#prisma";
import { createPrismaClient } from "../db.js";
import type { Viewer } from "./access.js";
import { principalNames } from "./comments.js";
import { getReviewView, reviewDocument, submitForReview } from "./review.js";
import { createDocument } from "./service.js";
import { reviewPayload } from "../../mcp/tools/documents.js";
import { reviewJson } from "../../web/api.js";

describe.skipIf(!process.env.DATABASE_URL)("verdict change answer (database)", { timeout: 30_000 }, () => {
  const db = createPrismaClient();
  const cipher = { keyId: () => "test", encrypt: async (s: string) => s, decrypt: async (s: string) => s };
  const s = randomUUID();
  let owner: Principal;
  let priya: Principal;
  let ownerName: string;
  const as = (p: Principal): Viewer => ({ kind: "principal", principalId: p.id });

  beforeAll(async () => {
    owner = await db.principal.create({ data: { subject: `it-vc-owner-${s}` } });
    priya = await db.principal.create({ data: { subject: `it-vc-priya-${s}` } });
    ownerName = (await principalNames(db, [owner.id])).get(owner.id)!;
  });

  afterAll(async () => {
    await db.document.deleteMany({ where: { ownerId: owner.id } });
    await db.resourceGrant.deleteMany({ where: { granteePrincipalId: { in: [owner.id, priya.id] } } });
    await db.principal.deleteMany({ where: { id: { in: [owner.id, priya.id] } } });
    await db.$disconnect();
  });

  async function input(title: string) {
    const doc = await createDocument(db, cipher, { ownerId: owner.id, title, markdown: "Go north." });
    await submitForReview(db, cipher, { documentId: doc.id, viewer: as(owner), reviewers: [priya.id] });
    return doc.id;
  }
  async function writtenFrom(inputId: string, title: string) {
    const doc = await createDocument(db, cipher, {
      ownerId: owner.id,
      title,
      markdown: `From [the input](/d/${inputId}).`,
    });
    await db.resourceGrant.create({
      data: {
        resourceType: "document",
        resourceId: doc.id,
        granteeKind: "principal",
        granteePrincipalId: priya.id,
        granteeKey: `principal:${priya.id}`,
        level: "read",
      },
    });
    return doc.id;
  }
  const verdict = (documentId: string, v: "approve" | "request_changes") =>
    reviewDocument(db, cipher, { documentId, viewer: as(priya), verdict: v, versionNumber: 1 });

  it("a first verdict is no change: no answer", async () => {
    const x = await input(`First ${s}`);
    const view = await verdict(x, "approve");
    expect(view.myChange ?? null).toBeNull();
    expect(reviewJson(view).myChange).toBeNull();
    expect(reviewPayload(view).verdictChange).toBeNull();
  });

  it("a change before anything started from this version is in time", async () => {
    const x = await input(`In time ${s}`);
    await verdict(x, "request_changes");
    const view = await verdict(x, "approve");
    expect(view.myChange).toEqual({ to: "approved", late: false, heldFor: null });
    expect(reviewPayload(view).verdictChange).toEqual({ to: "approved", late: false });
  });

  it("a change after the document written from it was started is late: what goes on hold and for whom", async () => {
    const x = await input(`Directions ${s}`);
    await verdict(x, "approve");
    const title = `Critique ${s.slice(0, 6)}`;
    await writtenFrom(x, title);
    // A moment later, so the change is after the Critique's start.
    await new Promise((r) => setTimeout(r, 20));
    const view = await verdict(x, "request_changes");
    expect(view.myChange).toEqual({ to: "changes_requested", late: true, heldFor: null });
    const out = reviewPayload(view);
    expect(out.verdictChange).toEqual({ to: "changes_requested", late: true });
    expect(out.routerStartsSoon).toBe(false);
    expect(out.reviewText).toContain(
      `Too late for the run already started: ${title} was started from v1 without your change. Once it's in review it goes on hold for ${ownerName}, who will see your change.`,
    );
    expect(out.reviewText).not.toContain("You can change this until");
    expect(out.reviewText).not.toContain("starts in about a minute");
  });

  it("once the document written from it is in review, the late change names who it is on hold for", async () => {
    const x = await input(`Directions held ${s}`);
    await verdict(x, "approve");
    const title = `Critique held ${s.slice(0, 6)}`;
    const d = await writtenFrom(x, title);
    await submitForReview(db, cipher, { documentId: d, viewer: as(owner), reviewers: [owner.id] });
    await new Promise((r) => setTimeout(r, 20));
    await verdict(x, "request_changes");
    const view = await getReviewView(db, x, as(priya), cipher);
    expect(view.myChange).toEqual({ to: "changes_requested", late: true, heldFor: ownerName });
    expect(reviewPayload(view).reviewText).toContain(
      `Too late for the run already started. ${title} is on hold for ${ownerName}, who will see your change.`,
    );
  });
});
