/**
 * A draft whose set has moved on (#721 AA): another document of its native set is in review, or another document's
 * finish already handed the set's group to its router. Nothing is being worked on the draft itself, so it reads
 * "Draft · part of <title>" (the document in review, or else the set's name) instead of "Working", on its page, the
 * set's rail, Work rows and MCP, and its page offers no "Finish and hand to <router>". Titles and set names are stored
 * text: callers show them as text.
 */
import type { PrismaClient } from "#prisma";
import { stateBadge } from "./review-state.js";

/** The draft's state wording when its set has moved on: review-state.ts stateBadge with `partOf`. */
export const draftPartOfText = (title: string): string => stateBadge("draft", { partOf: title });

type Db = Pick<PrismaClient, "document" | "documentSet" | "documentReviewEvent" | "reviewJob">;

/**
 * What a draft is part of: the document in review (its id and title) and its set's name. A caller names the document
 * only to a viewer who can read it, else the set (partOfTitle).
 */
export interface DraftPartOf {
  documentId: string | null;
  title: string | null;
  setName: string;
}

/** The title a viewer is shown: the document in review when `canRead` it, else the set's name. */
export const partOfTitle = (p: DraftPartOf, canRead: (documentId: string) => boolean): string =>
  p.documentId && p.title !== null && canRead(p.documentId) ? p.title : p.setName;

/** For each of `ids` that is such a draft, what it is part of. */
export async function draftPartOf(db: Db, ids: readonly string[]): Promise<Map<string, DraftPartOf>> {
  const out = new Map<string, DraftPartOf>();
  if (ids.length === 0) return out;
  const drafts = await db.document.findMany({
    where: {
      id: { in: [...ids] },
      reviewState: "draft",
      setId: { not: null },
      planSetId: null,
      removedFromPlan: false,
    },
    select: { id: true, setId: true },
  });
  const setIds = [...new Set(drafts.map((d) => d.setId!))];
  if (setIds.length === 0) return out;
  const members = await db.document.findMany({
    where: { setId: { in: setIds }, removedFromPlan: false, statusPage: false },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, setId: true, title: true, reviewState: true },
  });
  // A set's group already handed to its router by a member's finish (hook.ts: a finish routes on the set's job).
  const finishes = await db.documentReviewEvent.findMany({
    where: { kind: "finished", documentId: { in: members.map((m) => m.id) } },
    select: { id: true, documentId: true },
  });
  const routed = new Set(
    (
      await db.reviewJob.findMany({
        where: { reviewEventId: { in: finishes.map((f) => f.id) }, setId: { in: setIds } },
        select: { reviewEventId: true },
      })
    ).map((j) => j.reviewEventId),
  );
  const routedBy = new Map<string, Set<string>>();
  const setOf = new Map(members.map((m) => [m.id, m.setId!]));
  for (const f of finishes) {
    if (!routed.has(f.id)) continue;
    const set = setOf.get(f.documentId)!;
    routedBy.set(set, (routedBy.get(set) ?? new Set()).add(f.documentId));
  }
  const names = new Map(
    (await db.documentSet.findMany({ where: { id: { in: setIds } }, select: { id: true, name: true } })).map((s) => [
      s.id,
      s.name,
    ]),
  );
  for (const d of drafts) {
    const set = d.setId!;
    const setName = names.get(set) ?? "its set";
    const inReview = members.find((m) => m.setId === set && m.id !== d.id && m.reviewState === "in_review");
    if (inReview) {
      out.set(d.id, { documentId: inReview.id, title: inReview.title, setName });
      continue;
    }
    const by = routedBy.get(set);
    if (by && [...by].some((id) => id !== d.id)) out.set(d.id, { documentId: null, title: null, setName });
  }
  return out;
}
