/**
 * A plan set as one viewer sees it: its number and the documents of the set that viewer can read
 * (documentAccess per document, so a share-link guest sees only the document their link opens).
 * get_document (MCP) and the page's plan bar both read it; the MCP result leaves titles out, since
 * people wrote them and they belong in each document's own wrapped text.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "../documents/access.js";
import { setInputIds } from "../documents/set-inputs.js";
import { documentPlacements, type Placement } from "../states/load.js";
import { documentListWords } from "../states/words.js";

export interface PlanSetDocumentView {
  id: string;
  title: string;
  kind: "document" | "design";
  path: string;
  reviewState: string;
  versionNumber: number;
  removed: boolean;
  /** A native set member's option label (its group of alternatives); absent when it has none, and in plans. */
  option?: string;
}

/**
 * A set member's words on the set bar (the web page's and the MCP card's): a plan's documents and an option set's
 * members read a stored rejection as Not chosen (model.ts DocumentFacts.option), and an option its place in its stage.
 */
export function setMemberWords(d: PlanSetDocumentView, placed: Placement | undefined): string {
  return documentListWords({
    reviewState: d.reviewState,
    version: d.versionNumber,
    removed: d.removed,
    option: true,
    ...placed,
  });
}

/** Every member's set bar words, by id. */
export async function setMembersWords(
  db: PrismaClient,
  members: readonly PlanSetDocumentView[],
): Promise<Map<string, string>> {
  const placed = await documentPlacements(
    db,
    members.map((d) => d.id),
  );
  return new Map(members.map((d) => [d.id, setMemberWords(d, placed.get(d.id))]));
}

export async function readablePlanSet(
  db: PrismaClient,
  planSetId: string,
  viewer: Viewer,
): Promise<{ number: number; documents: PlanSetDocumentView[] } | null> {
  const set = await db.planSet.findUnique({
    where: { id: planSetId },
    select: {
      number: true,
      documents: {
        orderBy: { planPath: "asc" },
        select: {
          id: true,
          title: true,
          kind: true,
          planPath: true,
          reviewState: true,
          removedFromPlan: true,
          currentVersion: { select: { number: true } },
        },
      },
    },
  });
  if (!set) return null;
  return {
    number: set.number,
    documents: await readableMembers(
      db,
      set.documents.map((d) => ({ ...d, path: d.planPath ?? "" })),
      viewer,
    ),
  };
}

/**
 * A native option set as one viewer sees it: its name and the members that viewer can read, each with its
 * option label as its path (the title when it has none), in label order.
 */
export async function readableOptionSet(
  db: PrismaClient,
  setId: string,
  viewer: Viewer,
): Promise<{ name: string | null; documents: PlanSetDocumentView[] } | null> {
  const set = await db.documentSet.findUnique({
    where: { id: setId },
    select: {
      name: true,
      documents: {
        orderBy: [{ option: "asc" }, { createdAt: "asc" }],
        select: {
          id: true,
          title: true,
          kind: true,
          option: true,
          reviewState: true,
          removedFromPlan: true,
          currentVersion: { select: { number: true } },
        },
      },
    },
  });
  if (!set) return null;
  return {
    name: set.name,
    documents: await readableMembers(
      db,
      set.documents.map((d) => ({ ...d, path: d.option ?? d.title })),
      viewer,
    ),
  };
}

/** The members `viewer` can read (documentAccess per document), as the set views list them. */
async function readableMembers(
  db: PrismaClient,
  members: Array<{
    id: string;
    title: string;
    kind: string;
    path: string;
    reviewState: string;
    removedFromPlan: boolean;
    currentVersion: { number: number } | null;
    option?: string | null;
  }>,
  viewer: Viewer,
): Promise<PlanSetDocumentView[]> {
  const documents: PlanSetDocumentView[] = [];
  for (const d of members) {
    if ((await documentAccess(db, d.id, viewer)) === "none") continue;
    documents.push({
      id: d.id,
      title: d.title,
      kind: d.kind === "design" ? "design" : "document",
      path: d.path,
      reviewState: d.reviewState,
      versionNumber: d.currentVersion?.number ?? 0,
      removed: d.removedFromPlan,
      ...(d.option ? { option: d.option } : {}),
    });
  }
  return documents;
}

/** A set's input as one viewer sees it (set-inputs.ts): a document its documents link to, outside the set. */
export interface SetInputView {
  id: string;
  title: string;
  kind: "document" | "design";
  reviewState: string;
  /** Its state words (states/words.ts documentListWords). */
  stateWords: string;
}

/**
 * The inputs of a set (the documents its open members link to by page path) that `viewer` can read, in
 * first-linked order. The caller leaves a share-link guest out: their view of the set is partial.
 */
export async function readableSetInputs(
  db: PrismaClient,
  memberIds: readonly string[],
  viewer: Viewer,
): Promise<SetInputView[]> {
  const ids = await setInputIds(db, memberIds);
  if (ids.length === 0) return [];
  const rows = await db.document.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      title: true,
      kind: true,
      reviewState: true,
      option: true,
      planSetId: true,
      currentVersion: { select: { number: true } },
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const placed = await documentPlacements(db, ids);
  const out: SetInputView[] = [];
  for (const id of ids) {
    const d = byId.get(id);
    if (!d || (await documentAccess(db, id, viewer)) === "none") continue;
    out.push({
      id,
      title: d.title,
      kind: d.kind === "design" ? "design" : "document",
      reviewState: d.reviewState,
      stateWords: documentListWords({
        reviewState: d.reviewState,
        version: d.currentVersion?.number ?? 1,
        option: d.option !== null || d.planSetId !== null,
        ...placed.get(id),
      }),
    });
  }
  return out;
}
