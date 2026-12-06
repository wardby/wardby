/**
 * Whether a sent-back document's review round is still undecided (#721 WS, PO): a reviewer still owes a verdict on its
 * current version, or the router job of its newest verdict (or change of reviewers) has not acted yet. One rule for
 * the state wording ("Waiting · changes requested") and for a draft's "part of" its sibling's round (the rule itself is
 * undecided-rounds.ts).
 */
import type { PrismaClient } from "#prisma";
import { undecidedRounds } from "./undecided-rounds.js";
import { carriedIds } from "./carried.js";
import { workingOnSets } from "../work/working.js";
import { documentRouter } from "../review-routing/lineage.js";

export { undecidedRounds };

/**
 * The changes_requested documents among `docs` that wait rather than work (#721 WS): their round is undecided on a
 * routed document (a reviewer still owes a verdict and a router acts once every verdict is in, or the router has not
 * acted yet) and no agent is working on their set now (a live WorkingMark: workingOnSets' "starting" or "working").
 * They read "Waiting · changes requested"; the rest "Working · changes requested" (the author's turn). Without a
 * router a send-back is the author's at once, as the Work row's "With <writer>" line says.
 */
export async function changesWaitingDocs(
  db: PrismaClient,
  docs: readonly { id: string; setId: string | null; state: string }[],
): Promise<Set<string>> {
  const sentBack = docs.filter((d) => d.state === "changes_requested");
  const undecided = await undecidedRounds(
    db,
    sentBack.map((d) => d.id),
  );
  if (undecided.size === 0) return new Set();
  // A reviewer still owing waits only where a router acts once every verdict is in.
  for (const [id, why] of [...undecided])
    if (why === "owed" && (await documentRouter(db, id)) === null) undecided.delete(id);
  const setIds = [...new Set(sentBack.flatMap((d) => (d.setId && undecided.has(d.id) ? [d.setId] : [])))];
  const marks = await workingOnSets(db, setIds);
  const live = (setId: string | null) => {
    const m = setId ? marks.get(setId) : undefined;
    return m !== undefined && m.status !== "failed";
  };
  return new Set(sentBack.filter((d) => undecided.has(d.id) && !live(d.setId)).map((d) => d.id));
}

/**
 * What a list of documents needs beyond the stored state to word it (review-state.ts docStateWords): which send-backs
 * wait (changesWaitingDocs) and which replaced documents were carried into a later stage (carried.ts). One call for
 * the set bar, the MCP App card and the project's pins.
 */
export async function listedStateMarks(
  db: PrismaClient,
  docs: readonly { id: string; setId: string | null; state: string }[],
): Promise<{ changesWaiting: Set<string>; carried: Set<string> }> {
  const [changesWaiting, carried] = await Promise.all([
    changesWaitingDocs(db, docs),
    carriedIds(
      db,
      docs.filter((d) => d.state === "replaced").map((d) => d.id),
    ),
  ]);
  return { changesWaiting, carried };
}
