/**
 * Close a stage (#721): the loop has moved past a set ("Directions" once the critique is under way), so every open
 * document of it is closed at once. `replaced` names a document of another set of the same loop (the same router)
 * that carries the work on: each open document becomes `replaced` with `replacedById` = that document. `declined` (a
 * pivot: nothing builds on the stage) makes each one `rejected` ("Done · Declined"); `draft → rejected` happens
 * only here. Open = draft, changes_requested, in_review; closed and archived documents are left as they are.
 *
 * Who may: the set's router agent's own run (doc_close_stage; not a run it started), or a person with write access to
 * every open document of the set (close_stage). Refused with stage_close_refused and a fixed reason (`cause`, see
 * STAGE_CLOSE_REFUSAL_TEXT); parked or stopped work is work_parked (assertWorkWritable); a label goes through the loop
 * label rules (label_unknown, label_mismatch). A refusal changes nothing: all of it is one Serializable transaction.
 * A document under review (in review, or changes requested) closes only when every reviewer has a verdict on its
 * current version: a close never cuts a review short. Drafts are not under review. A declined close records its
 * `rejected` events with declinedBy "stage": it closes work the loop moved past, never a judgement of its quality, so
 * agent levels (agent-levels.ts) never count it as a person's decline. A set with nothing open changes nothing and returns closed [].
 *
 * After the commit: live pages and the issue blocks are told, and the review hooks run once with every event. The
 * router's own close does not route back to it (deferRouting); a person's routes once, as "stage closed".
 *
 * Secrets: the note and the label are stored redacted by exact value against each document's agent's secret values
 * and the router's (agentNote); errors are codes and fixed reasons, never text.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { logger } from "../logger.js";
import { atLeast } from "../grants.js";
import { liveAgentWhere } from "../live-agent.js";
import { requestBlockWritesForDocument } from "../work/block-writer.js";
import { assertWorkWritable } from "../work/work-state.js";
import { documentAccess, type Viewer } from "./access.js";
import { refreshLevelMemoryForDocument } from "./agent-levels.js";
import { notifyDocumentChange } from "./events.js";
import { agentNote } from "./gate-recommendations.js";
import { labelFits, labelsInForce } from "./labels.js";
import { runReviewHooks } from "./review-hooks.js";
import { reviewerCounts, type ReviewState } from "./review-state.js";
import { actionTime, applyForceApprove, inReviewTx, readReview, record, type Cipher } from "./review.js";
import { claimSetApproval } from "./sets.js";
import { routerOfSet } from "./set-flags.js";

export type StageCloseRefusal =
  "not_router_set" | "plan" | "status_page" | "person_document" | "review_pending" | "changes_requested" | "by_invalid";

export type StageCloseOutcome = "replaced" | "declined";

/** What each refusal means, for the agent tool and MCP alike (the same words on both paths). */
export const STAGE_CLOSE_REFUSAL_TEXT: Record<StageCloseRefusal, string> = {
  not_router_set: "Only the set's own router closes a stage, and only a set of its own loop.",
  plan: "A plan's set is never closed as a stage: its approval is a person's decision.",
  status_page: "A status page reports progress: it is never closed as a stage, and closes nothing.",
  person_document:
    "An open document of the set was written by a person, not an agent of the loop: a stage close never closes a person's work.",
  review_pending:
    "A document of the set is under review (in review, or changes requested) and not every reviewer has given a verdict on its current version: a stage close never cuts a review short. A person who owns that document, or is its final approver, can close the stage with force (close_stage force and a note): it is force-approved and the rest close.",
  changes_requested:
    "A document of the set has a reviewer's request for changes on its current version: the loop sends it back for a new version, or declines the stage. A person who owns it can force approve.",
  by_invalid:
    "replaced needs by, a document in another set of the same loop that is not itself closed as replaced, declined or archived; declined takes no by.",
};

/** The causes, in the order the tools name them. */
export const STAGE_CLOSE_REFUSALS = Object.keys(STAGE_CLOSE_REFUSAL_TEXT) as StageCloseRefusal[];

/**
 * What a stage close does, for doc_close_stage and close_stage alike: the same words on both paths (each tool adds
 * only who may call it and its argument names).
 */
export const STAGE_CLOSE_DESCRIPTION = `Closes a stage the loop has moved past: every open document of the set (draft, changes requested, in review) is closed at once. outcome replaced: each becomes replaced by a document of another set of the same loop (the later stage that carries the work on). outcome declined: each becomes declined (a pivot: nothing builds on the stage). Documents already closed (approved, finished, declined, replaced) or archived are left as they are. A document in review always needs every reviewer's verdict on its current version or force (it is then approved or changes requested, or force-approved), so it never closes as replaced or declined itself. A request for changes sends the document back: the set's reviewed document (not a draft option) with changes requested never closes as replaced (changes_requested); send it to its author for a new version, or close the stage as declined. A draft option with changes requested closes only when every reviewer has given a verdict on its current version. label (optional) is a closed loop label the router declares, set on every document closed (label_unknown, label_mismatch). note (optional) is stored redacted with each event. Refused with stage_close_refused and a reason: ${STAGE_CLOSE_REFUSALS.join(", ")}; on parked or stopped work with work_parked; then nothing changes. A set with nothing open changes nothing (closed is empty). Reopen for review takes a closed document back.`;

/** The refusal reason of a stage_close_refused error, or null for any other error. */
export function stageCloseRefusalOf(err: unknown): StageCloseRefusal | null {
  if (!(err instanceof Error) || err.message !== "stage_close_refused") return null;
  return typeof err.cause === "string" && err.cause in STAGE_CLOSE_REFUSAL_TEXT
    ? (err.cause as StageCloseRefusal)
    : null;
}

const log = logger.child({ module: "close-stage" });

const refuse = (cause: StageCloseRefusal): never => {
  throw new Error("stage_close_refused", { cause });
};

/** The states a stage close closes. */
export const OPEN_STATES: readonly ReviewState[] = ["draft", "changes_requested", "in_review"];

/** The most sets one name is looked up among. */
const MAX_NAMED_SETS = 200;

/**
 * A set of this router's loop by id or name (doc_close_stage): only sets whose router is `routerAgentId` count, so a
 * name another loop also uses never reaches that loop's set. An id wins; several of the router's sets sharing the name
 * is ambiguous; none is setId null.
 */
export async function routerSetByIdOrName(
  db: PrismaClient,
  routerAgentId: string,
  idOrName: string,
): Promise<{ setId: string | null; ambiguous: boolean }> {
  const rows = await db.documentSet.findMany({
    where: {
      OR: [{ id: idOrName }, { name: idOrName }],
      // Only sets this router could resolve for (recorded, or the writer's reviewRouter); routerOfSet decides.
      AND: [{ OR: [{ routerAgentId }, { agent: { reviewRouterId: routerAgentId } }] }],
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: MAX_NAMED_SETS,
    select: { id: true },
  });
  const mine: string[] = [];
  for (const row of rows) if ((await routerOfSet(db, row.id)) === routerAgentId) mine.push(row.id);
  if (mine.includes(idOrName)) return { setId: idOrName, ambiguous: false };
  if (mine.length > 1) return { setId: null, ambiguous: true };
  return { setId: mine[0] ?? null, ambiguous: false };
}

export async function closeStage(
  db: PrismaClient,
  cipher: Cipher,
  input: {
    setId: string;
    outcome: StageCloseOutcome;
    byDocumentId?: string;
    label?: string;
    note?: string;
    /**
     * People only (close_stage force): each document that would refuse with review_pending is force-approved
     * instead (review.ts applyForceApprove: its owner or final approver, read live), in the same transaction. Needs a
     * note. Not allowed to agents (document_access_denied, as forceApprove).
     */
    force?: boolean;
    /**
     * Internal (#721 R8-4), never from a tool: a person's Redo of a stage held by its brief's edit closes the stages
     * built on it as replaced by the held document, reviews and all (the redo writes them again, and their reviewers are
     * asked then). People only; nothing is routed, since the redo is already the decision.
     */
    redo?: boolean;
    viewer: Viewer;
  },
): Promise<{ closed: string[]; approved: string[]; state: "replaced" | "rejected" }> {
  const { viewer, setId } = input;
  const to = input.outcome === "replaced" ? "replaced" : "rejected";
  if (viewer.kind === "guest") throw new Error("document_review_forbidden");
  const force = input.force === true;
  const redo = input.redo === true;
  if (redo && (viewer.kind !== "principal" || input.outcome !== "replaced")) throw new Error("document_access_denied");
  // An agent never force-approves (review.ts denies it), so it never forces a close.
  if (force && viewer.kind !== "principal") throw new Error("document_access_denied");
  if (force && (input.note === undefined || input.note.trim() === "")) {
    throw new Error("document_review_state_invalid");
  }
  const routerAgentId = await routerOfSet(db, setId);
  if (viewer.kind === "agent") {
    // Only the router's own run, and only for a set of its loop: a missing set answers alike, so a refusal never
    // confirms another loop's set exists.
    if (routerAgentId === null || routerAgentId !== viewer.agentId) refuse("not_router_set");
  } else {
    // A person needs write on every open document; no access to any document of the set (or no such set) is
    // document_not_found, as everywhere.
    const docs = await db.document.findMany({ where: { setId }, select: { id: true, reviewState: true } });
    const access = await Promise.all(docs.map(async (d) => ({ ...d, access: await documentAccess(db, d.id, viewer) })));
    if (!access.some((d) => d.access !== "none")) throw new Error("document_not_found");
    for (const d of access) {
      if (OPEN_STATES.includes(d.reviewState as ReviewState) && !atLeast("document", d.access, "write")) {
        throw new Error("document_access_denied");
      }
    }
  }
  /**
   * The set is not a plan's, its router is still the one read above (an agent's must be its own), and the work is
   * not parked or stopped (work_parked). Checked before anything is read and again first in the transaction, so a
   * park or a router change between the two is refused.
   */
  const assertSetClosable = async (tx: Prisma.TransactionClient) => {
    const router = await routerOfSet(tx, setId);
    if (router !== routerAgentId || (viewer.kind === "agent" && router !== viewer.agentId)) refuse("not_router_set");
    const set = await tx.documentSet.findUnique({
      where: { id: setId },
      select: { planSet: { select: { id: true } } },
    });
    if (!set) return refuse("not_router_set");
    if (set.planSet) refuse("plan");
    await assertWorkWritable(tx, { setId });
  };
  await assertSetClosable(db);
  if (input.outcome === "replaced" ? input.byDocumentId === undefined : input.byDocumentId !== undefined) {
    refuse("by_invalid");
  }

  // The label: one the router declares (or a default), fitting the closed state.
  let declaredLabel: string | null = null;
  if (input.label !== undefined) {
    const router = routerAgentId
      ? await db.agent.findUnique({ where: liveAgentWhere({ id: routerAgentId }), select: { loopLabels: true } })
      : null;
    const wanted = input.label.trim().toLowerCase();
    const declared = labelsInForce(router?.loopLabels).find((l) => l.name.toLowerCase() === wanted);
    if (!declared) throw new Error("label_unknown");
    if (!labelFits(declared, to)) throw new Error("label_mismatch");
    declaredLabel = declared.name;
  }
  // Note and label as stored, per document agent: redacted against that agent's secret values and the router's.
  const stored = new Map<string | null, { note: string | null; label: string | null }>();
  const storedFor = async (agentId: string | null) => {
    let s = stored.get(agentId);
    if (!s) {
      s = {
        note: await agentNote(db, cipher, agentId, routerAgentId, input.note),
        label:
          declaredLabel === null
            ? null
            : ((await agentNote(db, cipher, agentId, routerAgentId, declaredLabel)) ?? declaredLabel),
      };
      stored.set(agentId, s);
    }
    return s;
  };
  // Length-checked once up front (comment_too_long), before anything is read in the transaction.
  const docAgents = await db.document.findMany({ where: { setId }, select: { agentId: true }, distinct: ["agentId"] });
  for (const d of docAgents) await storedFor(d.agentId);

  const eventIds: string[] = [];
  const closed: string[] = [];
  const approved: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      closed.length = 0;
      approved.length = 0;
      await assertSetClosable(tx);
      const open = await tx.document.findMany({
        // A redo replaces what was decided on the old version too (approved, finished): it is all written again.
        where: { setId, reviewState: { in: redo ? [...OPEN_STATES, "approved", "finished"] : [...OPEN_STATES] } },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        select: { id: true, option: true },
      });
      // Nothing open: a repeat stays a no-op even when by has closed since.
      if (open.length === 0) return;
      if (input.byDocumentId !== undefined) {
        const by = await tx.document.findUnique({
          where: { id: input.byDocumentId },
          select: {
            id: true,
            setId: true,
            statusPage: true,
            reviewState: true,
            planSet: { select: { setId: true } },
          },
        });
        // Unreadable or missing answers as an invalid by, so a refusal never confirms a document exists. The router
        // needs no read access here: the loop check below is its authority.
        if (!by) return refuse("by_invalid");
        if (viewer.kind === "principal" && (await documentAccess(tx, by.id, viewer)) === "none") refuse("by_invalid");
        const bySetId = by.setId ?? by.planSet?.setId ?? null;
        if (bySetId === null || bySetId === setId) refuse("by_invalid");
        if (routerAgentId === null || (await routerOfSet(tx, bySetId as string)) !== routerAgentId) {
          refuse("by_invalid");
        }
        if (by.statusPage) refuse("status_page");
        if (by.reviewState === "replaced" || by.reviewState === "rejected" || by.reviewState === "archived") {
          refuse("by_invalid");
        }
      }
      // Every check before any write: a refusal leaves the whole set as it was.
      const reads = [];
      const forced: { id: string; agentId: string | null }[] = [];
      for (const { id, option } of open) {
        const read = await readReview(tx, id);
        const { doc, rule } = read;
        if (doc.planSetId !== null) refuse("plan");
        if (doc.statusPage) refuse("status_page");
        if (doc.agentId === null) refuse("person_document");
        if (viewer.kind === "principal" && !atLeast("document", await documentAccess(tx, id, viewer), "write")) {
          throw new Error("document_access_denied");
        }
        // A request for changes sends the document back (#721 R8-5): the set's reviewed document (option null) with
        // one is never carried forward as replaced. Only a person's Force approve overrides it (close_stage force
        // force-approves it below); a draft option's request counts for that option alone.
        if (redo) {
          reads.push(read);
          continue;
        }
        if (input.outcome === "replaced" && option === null && doc.reviewState === "changes_requested") {
          if (!force) refuse("changes_requested");
          forced.push({ id: doc.id, agentId: doc.agentId });
          continue;
        }
        // Under review: every reviewer must have spoken on the current version (in review with nobody asked waits too).
        const underReview = doc.reviewState === "in_review" || doc.reviewState === "changes_requested";
        if (
          underReview &&
          ((doc.reviewState === "in_review" && rule.reviewers.length === 0) ||
            !rule.reviewers.every((r) => reviewerCounts(r, rule)))
        ) {
          if (!force) refuse("review_pending");
          forced.push({ id: doc.id, agentId: doc.agentId });
          continue;
        }
        reads.push(read);
      }
      // Forced first: a viewer who may not force any one of them refuses the whole call (document_review_forbidden).
      for (const f of forced) {
        const out = await applyForceApprove(tx, {
          documentId: f.id,
          viewer: viewer as Viewer & { kind: "principal" },
          // The same note as the close events: redacted against the document agent's and the router's secret values.
          note: (await storedFor(f.agentId)).note,
        });
        eventIds.push(out.eventId);
        approved.push(f.id);
      }
      for (const { doc, rule, lastEventAt } of reads) {
        const { note, label } = await storedFor(doc.agentId);
        eventIds.push(
          await record(tx, {
            documentId: doc.id,
            viewer,
            kind: to,
            from: doc.reviewState,
            to,
            versionNumber: rule.currentVersion,
            at: await actionTime(tx, lastEventAt),
            note,
            // Not a quality judgement: agent levels skip it (and the badge reads Done · Declined). On a replaced
            // close it marks the loop's carry ("Carried into <title>"), never a person's Mark replaced by.
            // A redo is not the loop's carry: its documents read replaced by the redone stage, never "Carried into".
            declinedBy: redo ? undefined : ("stage" as const),
            // As a reject: a declined document leaves its set's count; reopen puts it back.
            extra: input.byDocumentId
              ? { replacedBy: { connect: { id: input.byDocumentId } } }
              : { removedFromPlan: true },
          }),
        );
        // After record, which clears a label that no longer fits the new state.
        if (label !== null) await tx.document.update({ where: { id: doc.id }, data: { label } });
        closed.push(doc.id);
      }
    },
    eventIds,
  );
  const changed = [...closed, ...approved];
  if (changed.length === 0) return { closed: [], approved: [], state: to };
  for (const id of input.byDocumentId && closed.length ? [...changed, input.byDocumentId] : changed) {
    await notifyDocumentChange(db, id, "review");
  }
  // The hooks take one document per action (the first changed, with every event); the others' issue blocks are
  // asked for here, and their level memory after the hooks.
  for (const id of changed.slice(1)) await requestBlockWritesForDocument(db, id);
  const own = viewer.kind === "agent" || redo;
  await runReviewHooks(db, {
    documentId: changed[0],
    eventIds,
    actorId: viewer.kind === "principal" ? viewer.principalId : null,
    stageClosed: true,
    // The router made the decision: its own close does not start it again.
    ...(own ? { deferRouting: true } : {}),
  });
  // A decision on each gate document may change an agent's record: every changed one, not only the first (never throws).
  for (const id of changed.slice(1)) await refreshLevelMemoryForDocument(db, id);
  // The routing hook keeps a native set's approval current on every action; a deferred one skips it, so here.
  if (own) {
    await claimSetApproval(db, { kind: "documents", setId }, null).catch((err: unknown) => {
      log.warn({ setId, errorName: err instanceof Error ? err.name : typeof err }, "stage close set approval failed");
    });
  }
  return { closed, approved, state: to };
}
