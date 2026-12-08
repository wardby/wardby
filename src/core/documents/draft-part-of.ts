/**
 * A draft whose set has moved on (#721 AA): another document of its native set has an open review round (in review,
 * or changes requested while that round is undecided: a reviewer still owes a verdict on its current version or its
 * router has not acted yet, undecided-rounds.ts) or has closed it (approved, or carried on: #721 R7-8), or a finish of another
 * alternative of its own group already handed that group to its router after the draft's current version. No run is
 * writing the draft and no agent is working on its set (a live run of the draft's writer, of the set's router or below
 * either is Working, as before), so it reads
 * "Draft · part of <title>" (the document in review, or else the set's name) instead of "Working", on its page, the
 * set's rail, Work rows and MCP. While a sibling's review round is open (documentId set) its page offers no "Finish
 * and hand to <router>": finishing would start the router mid-review (Mark finished stays under Owner actions). In the
 * routed-group case the card follows the routing view's finishRoutes. Titles and set names are stored text: callers
 * show them as text.
 */
import type { PrismaClient } from "#prisma";
import { liveOnSets } from "../work/working.js";
import { optionGroup } from "./option-family.js";
import { undecidedRounds } from "./undecided-rounds.js";
import { stateBadge } from "./review-state.js";

/** The draft's state wording when its set has moved on: review-state.ts stateBadge with `partOf`. */
export const draftPartOfText = (title: string): string => stateBadge("draft", { partOf: title });

/** What follows draftPartOfText on the page's Review tab and in MCP's reviewText: the same words on both. */
export const DRAFT_PART_OF_NOTE = "Nothing is being worked on it now.";

type Db = PrismaClient;

/**
 * What a draft is part of: the document in review (its id and title) and its set's name. A caller names the document
 * only to a viewer who can read it, else the set (partOfTitle).
 */
export interface DraftPartOf {
  documentId: string | null;
  title: string | null;
  setName: string;
  /**
   * The document named has an open review round (in review, or sent back and undecided): finishing the draft now would
   * start the router mid-review. False when it is closed (#721 R7-8): the drafts are the author's again, Finish and all.
   */
  roundOpen: boolean;
}

/** The title a viewer is shown: the document in review when `canRead` it, else the set's name. */
export const partOfTitle = (p: DraftPartOf, canRead: (documentId: string) => boolean): string =>
  p.documentId && p.title !== null && canRead(p.documentId) ? p.title : p.setName;

/** For each of `ids` that is such a draft, what it is part of. */
export async function draftPartOf(db: Db, ids: readonly string[]): Promise<Map<string, DraftPartOf>> {
  const out = new Map<string, DraftPartOf>();
  if (ids.length === 0) return out;
  const found = await db.document.findMany({
    where: {
      id: { in: [...ids] },
      reviewState: "draft",
      setId: { not: null },
      planSetId: null,
      removedFromPlan: false,
      statusPage: false,
    },
    select: { id: true, setId: true, option: true, createdAt: true, currentVersion: { select: { createdAt: true } } },
  });
  // A draft a run is still writing (any of its versions' runs pending or running) is Working, not "part of".
  const versions = found.length
    ? await db.documentVersion.findMany({
        where: { documentId: { in: found.map((d) => d.id) }, runId: { not: null } },
        select: { documentId: true, runId: true },
      })
    : [];
  const runIds = [...new Set(versions.map((v) => v.runId!))];
  const live = new Set(
    (runIds.length
      ? await db.run.findMany({
          where: { id: { in: runIds }, status: { in: ["pending", "running"] } },
          select: { id: true },
        })
      : []
    ).map((r) => r.id),
  );
  const written = new Set(versions.filter((v) => live.has(v.runId!)).map((v) => v.documentId));
  const unwritten = found.filter((d) => !written.has(d.id));
  // A set an agent is working on now (working.ts: a live run that wrote it, a live router run of its review jobs, or
  // any run below those, such as the router's child revising a draft before it publishes) is Working: its drafts may be
  // the work in hand.
  // Real runs only (#721 R6-2): a router still about to decide keeps the draft part of its round, not "in hand".
  const marks = await liveOnSets(db, [...new Set(unwritten.map((d) => d.setId!))]);
  // The router's own run, deciding what starts next with no agent started yet, is not work on the draft (#721 R15
  // 1.6), and nor is an agent it started to write the next stage (kind "next"): the draft stays part of its round,
  // never "Working". Only the set's own writer revising ("revising") is work in hand.
  const busy = (setId: string) => {
    const mark = marks.get(setId);
    if (mark?.stage?.kind === "deciding" || mark?.stage?.kind === "next") return false;
    return mark?.status === "starting" || mark?.status === "working";
  };
  const drafts = unwritten.filter((d) => !busy(d.setId!));
  const setIds = [...new Set(drafts.map((d) => d.setId!))];
  if (setIds.length === 0) return out;
  const members = await db.document.findMany({
    where: { setId: { in: setIds }, removedFromPlan: false, statusPage: false },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true, setId: true, title: true, reviewState: true, option: true, updatedAt: true },
  });
  // The finishes that handed an alternative group to its router (hook.ts: a group's finish routes on the set's job).
  const finishes = await db.documentReviewEvent.findMany({
    where: { kind: "finished", documentId: { in: members.filter((m) => m.option !== null).map((m) => m.id) } },
    select: { id: true, documentId: true, createdAt: true },
  });
  const routed = new Set(
    (finishes.length
      ? await db.reviewJob.findMany({
          where: { reviewEventId: { in: finishes.map((f) => f.id) }, setId: { in: setIds } },
          select: { reviewEventId: true },
        })
      : []
    ).map((j) => j.reviewEventId),
  );
  const memberOf = new Map(members.map((m) => [m.id, m]));
  // A sent-back sibling counts only while its round is undecided (#721 PO): once its router acted (and started nothing,
  // say), the round is over and the drafts are the author's again: Working, with Finish and hand.
  const undecided = await undecidedRounds(
    db,
    members.filter((m) => m.reviewState === "changes_requested").map((m) => m.id),
  );
  const names = new Map(
    (await db.documentSet.findMany({ where: { id: { in: setIds } }, select: { id: true, name: true } })).map((s) => [
      s.id,
      s.name,
    ]),
  );
  for (const d of drafts) {
    const set = d.setId!;
    const setName = names.get(set) ?? "its set";
    // A sibling whose review round is open: in review, or sent back (changes requested) while its round is
    // undecided. One in review is preferred.
    const sibling = (state: string) =>
      members.find(
        (m) =>
          m.setId === set &&
          m.id !== d.id &&
          m.reviewState === state &&
          (state !== "changes_requested" || undecided.has(m.id)),
      );
    // Or, once that round is over (#721 R7-8), the document it went through: accepted, or carried on by its loop, and
    // closed after the draft was made. The draft never reads Working beside the overview it fed. A draft written after
    // it closed is new work, not part of it.
    const closedSibling = (state: string) =>
      members.find(
        (m) =>
          m.setId === set &&
          m.id !== d.id &&
          m.reviewState === state &&
          m.option === null &&
          m.updatedAt >= d.createdAt,
      );
    const inReview = sibling("in_review") ?? sibling("changes_requested");
    if (inReview) {
      out.set(d.id, { documentId: inReview.id, title: inReview.title, setName, roundOpen: true });
      continue;
    }
    const closed = d.option === null ? (closedSibling("approved") ?? closedSibling("replaced")) : undefined;
    if (closed) {
      out.set(d.id, { documentId: closed.id, title: closed.title, setName, roundOpen: false });
      continue;
    }
    // Only another alternative of the draft's own group, finished and routed after the draft's current version: a
    // draft reworked since (a newer version) is the group's live work, and its own finish routes the group again.
    if (d.option === null) continue;
    const group = optionGroup(d.option);
    const since = d.currentVersion?.createdAt ?? null;
    const handedOn = finishes.some((f) => {
      const m = memberOf.get(f.documentId);
      return (
        routed.has(f.id) &&
        m !== undefined &&
        m.id !== d.id &&
        m.setId === set &&
        m.option !== null &&
        optionGroup(m.option) === group &&
        (since === null || f.createdAt > since)
      );
    });
    if (handedOn) out.set(d.id, { documentId: null, title: null, setName, roundOpen: false });
  }
  return out;
}
