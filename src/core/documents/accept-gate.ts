/**
 * Closing a gate (#721 §11): `doc_accept_gate` lets an agent close a Waiting document of a tiered gate set through
 * the level it earned, under the tier a person (or the router, upward only) set. Wardby enforces, in this order, and
 * again inside the Serializable transaction that writes:
 *   - the document is Waiting, in a gate set with a tier (gate_no_tier) of a kind the router's owner declared and did
 *     not make people-only (gate_people_only; an undeclared kind is people-only);
 *   - the work is not parked or stopped (work_parked);
 *   - the checks the kind's closeRequires lists (all five when it lists none): no_self_accept (gate_self_accept: the
 *     agent wrote the document or any document of the set), and the stop signals no_input_changed, no_run_failed,
 *     no_changes_requested and no_open_threads (gate_stop_signal, its cause naming the check);
 *   - the agent's level for that kind in that loop is at least the tier (gate_level_insufficient).
 * The close is `approved` with an `agent_accepted` event carrying the evidence (numbers and the gate kind), which
 * decides the state as a force approval does. `reject` declines sibling options by choice in the same transaction.
 * A spot check is created when the tier's rate selects the event. The agent's call is recorded as an accept, so a
 * person's later reopen counts against it.
 *
 * Secrets: the note is agent-written and redacted against the document agent's and the accepting agent's secret
 * values before it is stored (each rejected document's note against its own agent's too). Errors are codes; nothing
 * here logs.
 */
import type { Prisma, PrismaClient } from "#prisma";
import { requireDocumentAccess, type Viewer } from "./access.js";
import { agentLevel } from "./agent-levels.js";
import { notifyDocumentChange } from "./events.js";
import { agentNote, gateOfDocument } from "./gate-recommendations.js";
import { inputChanged } from "./input-changed.js";
import { MAX_REVIEW_NOTE_CHARS } from "./limits.js";
import {
  actionTime,
  applyReject,
  assertAlternatives,
  choiceNote,
  getReviewView,
  inReviewTx,
  MAX_CHOOSE_REJECTS,
  memberOf,
  readReview,
  record,
  type Cipher,
  type GateEvidence,
  type ReviewView,
} from "./review.js";
import { runReviewHooks } from "./review-hooks.js";
import { createSpotCheckIn } from "./spot-checks.js";
import { closeChecksOf, loadLoopRules, type CloseCheck } from "../review-routing/loop-rules.js";
import { resolveRouter } from "../review-routing/lineage.js";
import { runFailed } from "../work/run-failed.js";
import { assertWorkActive } from "../work/work-state.js";
import { liveAgentWhere } from "../live-agent.js";

type Tx = Prisma.TransactionClient;
type AgentViewer = Viewer & { kind: "agent" };

/** The stop signal a refused close names as its cause. */
export type StopSignal = Exclude<CloseCheck, "no_self_accept">;

const fail = (code: string, cause?: string): never => {
  throw cause === undefined ? new Error(code) : new Error(code, { cause });
};

/** Whether the agent wrote the document or any document of the set (as its own agent, or in a run of it). */
async function wroteInSet(tx: Tx, agentId: string, setId: string): Promise<boolean> {
  if (await tx.document.findFirst({ where: { setId, agentId }, select: { id: true } })) return true;
  const versions = await tx.documentVersion.findMany({
    where: { document: { setId }, runId: { not: null } },
    distinct: ["runId"],
    select: { runId: true },
  });
  const runIds = versions.flatMap((v) => (v.runId ? [v.runId] : []));
  if (runIds.length === 0) return false;
  return (await tx.run.count({ where: { id: { in: runIds }, agentId } })) > 0;
}

/** The first stop signal the kind's checks find on the document, or null. */
async function stopSignal(
  tx: Tx,
  input: { documentId: string; setId: string; checks: ReadonlySet<CloseCheck>; currentVersion: number },
): Promise<StopSignal | null> {
  const { checks, documentId } = input;
  if (checks.has("no_input_changed") && (await inputChanged(tx, [documentId])).has(documentId)) {
    return "no_input_changed";
  }
  if (checks.has("no_run_failed") && (await runFailed(tx, [input.setId])).get(input.setId)) return "no_run_failed";
  if (
    checks.has("no_changes_requested") &&
    (await tx.documentReviewer.count({
      where: { documentId, verdict: "changes_requested", versionNumber: input.currentVersion },
    })) > 0
  ) {
    return "no_changes_requested";
  }
  if (checks.has("no_open_threads") && (await tx.commentThread.count({ where: { documentId, status: "open" } })) > 0) {
    return "no_open_threads";
  }
  return null;
}

/** Refuses with work_parked when the set, or an issue it is linked to, is parked or stopped. */
async function assertSetActive(tx: Tx, setId: string): Promise<void> {
  await assertWorkActive(tx, { setId });
  const links = await tx.workIssueLink.findMany({ where: { setId, detachedAt: null }, select: { workItemId: true } });
  for (const link of links) await assertWorkActive(tx, { workItemId: link.workItemId });
}

/**
 * Every rule of the close, read in `tx`: the same function runs before the transaction (to fail fast, before any
 * note is redacted) and inside it (the decision). Returns what the close records.
 */
async function decideClose(
  tx: Tx,
  input: { documentId: string; viewer: AgentViewer; now: Date },
): Promise<{
  setId: string;
  routerAgentId: string;
  routerOwnerId: string | null;
  evidence: GateEvidence;
  spotCheckRates: Record<string, number>;
  currentVersion: number;
}> {
  const doc = await tx.document.findUnique({
    where: { id: input.documentId },
    select: {
      reviewState: true,
      statusPage: true,
      planSetId: true,
      setId: true,
      currentVersion: { select: { number: true } },
      set: {
        select: {
          gate: true,
          gateKind: true,
          gateTier: true,
          agentId: true,
          ownerId: true,
          routerAgentId: true,
          createdByRunId: true,
        },
      },
    },
  });
  if (!doc) return fail("document_not_found");
  const set = doc.planSetId === null ? doc.set : null;
  if (doc.reviewState !== "in_review" || doc.statusPage || !doc.currentVersion) {
    return fail("document_review_state_invalid");
  }
  if (!set || !doc.setId || !set.gate || set.gateTier === null || !set.gateKind) return fail("gate_no_tier");
  const routerAgentId = await resolveRouter(tx, {
    routerAgentId: set.routerAgentId,
    writerAgentId: set.agentId,
    ownerId: set.ownerId,
    recordedByRunId: set.createdByRunId,
  });
  // No router: no loop rules, so the kind is declared by nobody.
  if (!routerAgentId) return fail("gate_people_only");
  const rules = await loadLoopRules(tx, routerAgentId);
  const kind = rules.gateKinds[set.gateKind];
  if (!kind || kind.peopleOnly) return fail("gate_people_only");
  await assertSetActive(tx, doc.setId);
  const checks = closeChecksOf(kind);
  if (checks.has("no_self_accept") && (await wroteInSet(tx, input.viewer.agentId, doc.setId))) {
    return fail("gate_self_accept");
  }
  const signal = await stopSignal(tx, {
    documentId: input.documentId,
    setId: doc.setId,
    checks,
    currentVersion: doc.currentVersion.number,
  });
  if (signal) return fail("gate_stop_signal", signal);
  const { level, evidence } = await agentLevel(tx, {
    agentId: input.viewer.agentId,
    routerAgentId,
    gateKind: set.gateKind,
    now: input.now,
  });
  if (level < set.gateTier) return fail("gate_level_insufficient");
  const router = await tx.agent.findUnique({ where: liveAgentWhere({ id: routerAgentId }), select: { ownerId: true } });
  return {
    setId: doc.setId,
    routerAgentId,
    routerOwnerId: router?.ownerId ?? null,
    evidence: { ...evidence, tier: set.gateTier },
    spotCheckRates: rules.spotCheckRates,
    currentVersion: doc.currentVersion.number,
  };
}

export async function acceptGate(
  db: PrismaClient,
  cipher: Cipher,
  input: { documentId: string; viewer: AgentViewer; note: string; reject?: string[] },
): Promise<ReviewView> {
  const { viewer } = input;
  if (viewer.kind !== "agent") return fail("document_access_denied");
  await requireDocumentAccess(db, input.documentId, viewer, "read");
  if (input.note.trim() === "" || input.note.length > MAX_REVIEW_NOTE_CHARS) fail("document_review_state_invalid");
  const rejectIds = [...new Set(input.reject ?? [])];
  if (rejectIds.length > MAX_CHOOSE_REJECTS || rejectIds.includes(input.documentId)) {
    fail("document_review_state_invalid");
  }
  // Fail fast, before any secret value is loaded: the transaction decides again.
  await db.$transaction((tx) => decideClose(tx, { documentId: input.documentId, viewer, now: new Date() }));
  const gate = await gateOfDocument(db, input.documentId);
  const note = await agentNote(db, cipher, gate?.documentAgentId ?? null, viewer.agentId, input.note);
  // The siblings a choice declines: readable, options of the chosen document's group, each note redacted.
  const rejectNotes = new Map<string, string | null>();
  if (rejectIds.length) {
    for (const id of rejectIds) await requireDocumentAccess(db, id, viewer, "read");
    const rows = await db.document.findMany({
      where: { id: { in: [input.documentId, ...rejectIds] } },
      select: { id: true, agentId: true, option: true, setId: true, planSetId: true },
    });
    const chosen = rows.find((r) => r.id === input.documentId);
    if (!chosen || rows.length !== rejectIds.length + 1) fail("document_not_found");
    assertAlternatives(chosen!, rows);
    const text = choiceNote(chosen!.option ?? "", input.note.trim());
    for (const r of rows) {
      if (r.id !== input.documentId)
        rejectNotes.set(r.id, await agentNote(db, cipher, r.agentId, viewer.agentId, text));
    }
  }
  const eventIds: string[] = [];
  await inReviewTx(
    db,
    async (tx) => {
      await requireDocumentAccess(tx, input.documentId, viewer, "read");
      const now = new Date();
      const close = await decideClose(tx, { documentId: input.documentId, viewer, now });
      const { doc, rule, lastEventAt } = await readReview(tx, input.documentId);
      const set = memberOf(doc);
      const eventId = await record(tx, {
        documentId: input.documentId,
        viewer,
        kind: "agent_accepted",
        from: doc.reviewState,
        to: "approved",
        versionNumber: rule.currentVersion,
        at: await actionTime(tx, lastEventAt),
        note,
        evidence: close.evidence,
      });
      eventIds.push(eventId);
      // The agent's own call on this version is an accept: a person's later reopen counts against it.
      await tx.gateRecommendation.upsert({
        where: {
          documentId_versionNumber_agentId: {
            documentId: input.documentId,
            versionNumber: rule.currentVersion,
            agentId: viewer.agentId,
          },
        },
        create: {
          documentId: input.documentId,
          versionNumber: rule.currentVersion,
          agentId: viewer.agentId,
          runId: viewer.runId,
          routerAgentId: close.routerAgentId,
          gateKind: close.evidence.gateKind,
          verdict: "accept",
          note,
          createdAt: now,
        },
        update: {
          runId: viewer.runId,
          routerAgentId: close.routerAgentId,
          gateKind: close.evidence.gateKind,
          verdict: "accept",
          note,
          createdAt: now,
        },
      });
      for (const id of rejectIds) {
        eventIds.push(
          await applyReject(tx, {
            documentId: id,
            viewer,
            note: rejectNotes.get(id) ?? null,
            declinedBy: "choice",
            memberOf: set ?? undefined,
            gateClose: true,
          }),
        );
      }
      await createSpotCheckIn(tx, {
        eventId,
        documentId: input.documentId,
        routerAgentId: close.routerAgentId,
        agentId: viewer.agentId,
        tier: close.evidence.tier,
        assigneeId: close.routerOwnerId,
        rates: close.spotCheckRates,
      });
    },
    eventIds,
  );
  for (const id of [input.documentId, ...rejectIds]) await notifyDocumentChange(db, id, "review");
  await runReviewHooks(db, { documentId: input.documentId, eventIds, actorId: null });
  return getReviewView(db, input.documentId, viewer, cipher);
}
