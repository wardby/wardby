/**
 * Hold and rerun (#721): work built on something that changed. A document in review (in_review, or a routed
 * send-back whose round is still open, which reads "In review · n of m" too) is **on hold** when, after it was
 * written, one of its inputs changed:
 *
 * 1. the input got a new version: its current version is newer than the one this document was written from (the
 *    version its current version records, `inputVersions`, or the input's newest version when the run that wrote
 *    this document started, whichever is older); or
 * 2. a reviewer of the input changed their verdict on the version this document was written from to request changes
 *    after it was written, having approved that version before (recovery #2's late verdict change; the other
 *    direction is only a late item, never a hold).
 *
 * "Written" is when the run that wrote its newest agent-written version started (the rewrite's, after a rewrite), else
 * when the document was made: a person's own edit never ends a hold, Review as is does. Its inputs are the ones its
 * Comments on inputs lists (input-threads.ts, option C): its set's Inputs rail, or a lone document's own links.
 *
 * Review as is (input-changed.ts clearInputChange) stores the input versions it was cleared against and its time
 * (`inputVersionsCleared`, `inputChangeClearedAt`): an input at that version, and a verdict change before that time,
 * no longer hold. No field is added for the hold: it is computed when read.
 *
 * While on hold its reviewers are not asked (work/loader.ts), a verdict is refused with document_on_hold (review.ts),
 * and a router start for an input's approval is skipped while a document written from it is held (routerHeldBy).
 * Its owner decides: any send to its agent is the rewrite (input-threads.ts rewriteHeldDocument), or Review as is.
 *
 * Output: ids, titles, names, version numbers and times. Nothing here logs.
 */
import type { PrismaClient } from "#prisma";
import { documentAccess, type Viewer } from "./access.js";
import { asWorkHold } from "./review-state.js";
import { principalNames } from "./comments.js";
import { dependentsOfAny } from "./dependents.js";
import { changesWaitingDocs } from "./review-round.js";
import { setInputIds } from "./set-inputs.js";
import { liveAgentWhere } from "../live-agent.js";
import { isBriefShape } from "./brief-handoff.js";
import { briefEditLanding, type BriefEditLanding } from "./next-stage.js";
import { TERMINAL_RUN_STATUSES } from "../host-status.js";
import type { HoldFacts } from "../work/state.js";

/** A changed input of a held document. */
export interface HoldInput {
  id: string;
  title: string;
  from: number;
  to: number;
  /** Its new version is still in review (not decided yet). */
  inReview: boolean;
}

/** A reviewer of an input who changed their verdict to request changes after the document was written. */
export interface HoldVerdict {
  /** The input's reviewer id (DocumentReviewer): what a send of the late item takes. */
  reviewerId: string;
  inputId: string;
  inputTitle: string;
  reviewer: string;
}

export interface DocumentHold {
  documentId: string;
  ownerId: string;
  /** The document's agent (who rewrites it); null when it has none. */
  agentId: string | null;
  agentName: string | null;
  /** The budget group of its agent, if it has one (the rewrite's confirm names it); null otherwise. */
  agentBudgetGroup: string | null;
  inputs: HoldInput[];
  verdicts: HoldVerdict[];
  /** The earliest cause: a send after it is the rewrite. */
  since: Date;
  /** Its agent's run rewriting it now. */
  rewriting: { name: string; startedAt: Date; runId: string } | null;
  /** The last rewrite ended without a new version: its agent's name. */
  stoppedWithout: string | null;
  /**
   * Held by its brief's edit (#721 R8-4): it is the reviewed document of the first stage its brief's router started,
   * and that brief is among its changed inputs. Its stage label, the brief and the brief's new version; else null.
   */
  brief: { inputId: string; stage: string; version: number } | null;
}

/** Read when called: a module-level Set could be built before host-status.js has evaluated (an import cycle). */
const isTerminal = (status: string): boolean => (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);
const OPEN_INPUT = new Set(["in_review", "changes_requested"]);

function snapshot(value: unknown): Record<string, number> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((e): e is [string, number] => typeof e[1] === "number"));
}

/** The holds of the documents among `documentIds` that are on hold (the others are absent). */
export async function documentHolds(
  db: PrismaClient,
  documentIds: readonly string[],
): Promise<Map<string, DocumentHold>> {
  const out = new Map<string, DocumentHold>();
  if (documentIds.length === 0) return out;
  const found = await db.document.findMany({
    where: { id: { in: [...new Set(documentIds)] }, reviewState: { in: ["in_review", "changes_requested"] } },
    select: {
      id: true,
      ownerId: true,
      agentId: true,
      setId: true,
      planSetId: true,
      planSet: { select: { setId: true } },
      reviewState: true,
      createdAt: true,
      inputVersionsCleared: true,
      inputChangeClearedAt: true,
      currentVersion: { select: { inputVersions: true } },
    },
  });
  // A routed send-back whose round is still open (others still owe a verdict, or its router has not acted) reads
  // "In review · n of m" (work/state.ts, the same predicate): it is in review for the hold too.
  const sentBack = found.filter((d) => d.reviewState === "changes_requested");
  const openRound = sentBack.length
    ? await changesWaitingDocs(
        db,
        sentBack.map((d) => ({ id: d.id, setId: d.setId, state: d.reviewState })),
      )
    : new Set<string>();
  const inRound = found.filter((d) => d.reviewState === "in_review" || openRound.has(d.id));
  // Parked, stopped or done work asks no one (#721 X2): its documents are never on hold, so a stopped document shows
  // no hold line, no Rewrite / Review as is and no owner item. A reopen brings the hold back if it still holds.
  const held = await heldWorkDocuments(db, inRound);
  const docs = inRound.filter((d) => !held.has(d.id));
  if (docs.length === 0) return out;

  // When each was written: the start of the run that wrote its newest agent-written version, else its creation.
  const runVersions = await db.documentVersion.findMany({
    where: { documentId: { in: docs.map((d) => d.id) }, runId: { not: null } },
    orderBy: [{ number: "desc" }],
    select: { documentId: true, runId: true },
  });
  const newestRun = new Map<string, string>();
  for (const v of runVersions) if (!newestRun.has(v.documentId)) newestRun.set(v.documentId, v.runId!);
  const writeRuns = newestRun.size
    ? await db.run.findMany({ where: { id: { in: [...newestRun.values()] } }, select: { id: true, startedAt: true } })
    : [];
  const runStart = new Map(writeRuns.map((r) => [r.id, r.startedAt]));
  const writtenAt = new Map(
    docs.map((d) => [d.id, (newestRun.has(d.id) ? runStart.get(newestRun.get(d.id)!) : undefined) ?? d.createdAt]),
  );

  // Each document's inputs: its set's Inputs rail (every member of the set), else its own links. Read once per set.
  const inputsOf = new Map<string, string[]>();
  const inputsOfSet = new Map<string, string[]>();
  for (const d of docs) {
    const key = d.planSetId ? `p:${d.planSetId}` : d.setId ? `s:${d.setId}` : null;
    if (!key) {
      inputsOf.set(d.id, await setInputIds(db, [d.id]));
      continue;
    }
    if (!inputsOfSet.has(key)) {
      const rows = await db.document.findMany({
        where: { ...(d.planSetId ? { planSetId: d.planSetId } : { setId: d.setId }), removedFromPlan: false },
        select: { id: true },
      });
      const members = rows.map((r) => r.id);
      inputsOfSet.set(key, await setInputIds(db, members.includes(d.id) ? members : [...members, d.id]));
    }
    inputsOf.set(d.id, inputsOfSet.get(key)!);
  }
  const inputIds = [...new Set([...inputsOf.values()].flat())];
  if (inputIds.length === 0) return out;
  const inputs = new Map(
    (
      await db.document.findMany({
        where: { id: { in: inputIds }, reviewState: { not: "archived" } },
        select: {
          id: true,
          title: true,
          reviewState: true,
          setId: true,
          planSetId: true,
          routerAgentId: true,
          statusPage: true,
          currentVersion: { select: { number: true, createdAt: true } },
        },
      })
    ).map((i) => [i.id, i]),
  );
  // Each input's versions, numbers and times only, newest first: grouped once, so each lookup reads one input's own.
  const versionsOf = new Map<string, { number: number; createdAt: Date }[]>();
  for (const v of await db.documentVersion.findMany({
    where: { documentId: { in: [...inputs.keys()] } },
    orderBy: [{ number: "desc" }],
    select: { documentId: true, number: true, createdAt: true },
  })) {
    const list = versionsOf.get(v.documentId) ?? [];
    list.push({ number: v.number, createdAt: v.createdAt });
    versionsOf.set(v.documentId, list);
  }
  // The input's newest version at `at` (null: it had none yet).
  const versionAt = (inputId: string, at: Date): number | null => {
    let n: number | null = null;
    for (const v of versionsOf.get(inputId) ?? []) if (v.createdAt <= at && (n === null || v.number > n)) n = v.number;
    return n;
  };
  const versionTime = (inputId: string, number: number): Date | undefined =>
    versionsOf.get(inputId)?.find((v) => v.number === number)?.createdAt;

  // Verdicts to request changes on the inputs, and the approvals given on the same versions before.
  const reviewers = await db.documentReviewer.findMany({
    where: { documentId: { in: [...inputs.keys()] }, verdict: "changes_requested", verdictAt: { not: null } },
    select: { id: true, documentId: true, principalId: true, guestId: true, versionNumber: true, verdictAt: true },
  });
  const approvals = reviewers.length
    ? await db.documentReviewEvent.findMany({
        where: { documentId: { in: [...new Set(reviewers.map((r) => r.documentId))] }, kind: "approved" },
        select: { documentId: true, versionNumber: true, actorPrincipalId: true, actorGuestId: true, createdAt: true },
      })
    : [];

  type Draft = {
    doc: (typeof docs)[number];
    inputs: HoldInput[];
    verdicts: (HoldVerdict & { at: Date })[];
    since: Date;
  };
  const drafts: Draft[] = [];
  for (const d of docs) {
    const written = writtenAt.get(d.id)!;
    const recorded = snapshot(d.currentVersion?.inputVersions);
    const cleared = snapshot(d.inputVersionsCleared);
    const clearedAt = d.inputChangeClearedAt;
    const changed: HoldInput[] = [];
    const verdicts: (HoldVerdict & { at: Date })[] = [];
    let since: Date | null = null;
    const earliest = (at: Date) => {
      if (!since || at < since) since = at;
    };
    for (const inputId of inputsOf.get(d.id) ?? []) {
      const input = inputs.get(inputId);
      const current = input?.currentVersion?.number;
      if (!input || current === undefined) continue;
      const atWrite = versionAt(inputId, written);
      const candidates = [recorded[inputId], atWrite ?? undefined].filter((n): n is number => n !== undefined);
      if (candidates.length === 0) continue; // an input newer than this document: it was not written from it
      // Sent to review as is at a later version: the change is counted from there.
      const asIs = cleared[inputId];
      const from = Math.max(Math.min(...candidates), asIs !== undefined && asIs <= current ? asIs : 0);
      if (current > from && cleared[inputId] !== current) {
        changed.push({
          id: inputId,
          title: input.title,
          from,
          to: current,
          inReview: OPEN_INPUT.has(input.reviewState),
        });
        earliest(versionTime(inputId, from + 1) ?? input.currentVersion!.createdAt);
      }
      for (const r of reviewers) {
        if (r.documentId !== inputId || r.versionNumber !== from || !r.verdictAt) continue;
        if (r.verdictAt <= written || (clearedAt && r.verdictAt <= clearedAt)) continue;
        const approvedBefore = approvals.some(
          (e) =>
            e.documentId === inputId &&
            e.versionNumber === from &&
            e.createdAt <= written &&
            ((r.principalId !== null && e.actorPrincipalId === r.principalId) ||
              (r.guestId !== null && e.actorGuestId === r.guestId)),
        );
        if (!approvedBefore) continue;
        verdicts.push({ reviewerId: r.id, inputId, inputTitle: input.title, reviewer: "", at: r.verdictAt });
        earliest(r.verdictAt);
      }
    }
    if (since && (changed.length || verdicts.length)) drafts.push({ doc: d, inputs: changed, verdicts, since });
  }
  if (drafts.length === 0) return out;

  // Reviewers' names, as the review panel gives them.
  const reviewerRows = reviewers.filter((r) => drafts.some((x) => x.verdicts.some((v) => v.reviewerId === r.id)));
  const names = await principalNames(
    db,
    reviewerRows.flatMap((r) => (r.principalId ? [r.principalId] : [])),
  );
  const guestIds = reviewerRows.flatMap((r) => (r.guestId ? [r.guestId] : []));
  const guests = new Map(
    guestIds.length
      ? (await db.documentGuest.findMany({ where: { id: { in: guestIds } }, select: { id: true, name: true } })).map(
          (g) => [g.id, `${g.name} (guest)`],
        )
      : [],
  );
  const nameOf = (id: string): string => {
    const r = reviewerRows.find((x) => x.id === id);
    if (r?.principalId) return names.get(r.principalId) ?? "Former member";
    if (r?.guestId) return guests.get(r.guestId) ?? "Guest";
    return "Someone";
  };

  // The rewrite: a send to its agent after the hold began (threads sent with a run), still going or ended.
  const agentIds = [...new Set(drafts.flatMap((x) => (x.doc.agentId ? [x.doc.agentId] : [])))];
  const agents = new Map(
    agentIds.length
      ? (
          await db.agent.findMany({
            where: liveAgentWhere({ id: { in: agentIds } }),
            select: { id: true, name: true, budgetGroup: { select: { name: true } } },
          })
        ).map((a) => [a.id, a])
      : [],
  );
  const sends = await db.commentThread.findMany({
    where: { documentId: { in: drafts.map((x) => x.doc.id) }, sentRunId: { not: null } },
    orderBy: [{ sentAt: "desc" }],
    select: { documentId: true, sentRunId: true, sentAt: true },
  });
  const sendRuns = new Map(
    sends.length
      ? (
          await db.run.findMany({
            where: { id: { in: [...new Set(sends.map((t) => t.sentRunId!))] } },
            select: { id: true, status: true, startedAt: true, agent: { select: { name: true } } },
          })
        ).map((r) => [r.id, r])
      : [],
  );
  const landings = new Map<string, Promise<BriefEditLanding | null>>();
  for (const x of drafts) {
    const brief = await briefHolding(db, x.doc, x.inputs, (id) => inputs.get(id), landings);
    const agent = x.doc.agentId ? (agents.get(x.doc.agentId) ?? null) : null;
    const agentName = agent?.name ?? null;
    const after = sends.filter((t) => t.documentId === x.doc.id && t.sentAt && t.sentAt >= x.since);
    const running = after.map((t) => sendRuns.get(t.sentRunId!)).find((r) => r && !isTerminal(r.status)) ?? null;
    const last = after.length ? (sendRuns.get(after[0].sentRunId!) ?? null) : null;
    out.set(x.doc.id, {
      documentId: x.doc.id,
      ownerId: x.doc.ownerId,
      agentId: x.doc.agentId,
      agentName,
      agentBudgetGroup: agent?.budgetGroup?.name ?? null,
      inputs: x.inputs,
      verdicts: x.verdicts.map(({ at: _at, ...v }) => ({ ...v, reviewer: nameOf(v.reviewerId) })),
      since: x.since,
      rewriting: running ? { name: running.agent.name, startedAt: running.startedAt, runId: running.id } : null,
      // A rewrite that wrote a version moved "written" past the cause, so a hold still here means it wrote none.
      stoppedWithout: !running && last && isTerminal(last.status) ? last.agent.name : null,
      brief,
    });
  }
  return out;
}

/**
 * The brief behind a hold (#721 R8-4): a changed input of brief shape whose edit lands on this very document
 * (next-stage.ts briefEditLanding: its first stage's reviewed document, written from it and still open), the one rule
 * the routing hook and the brief's words read. The landing's label and the brief's new version; null otherwise.
 * `landings` caches each brief's landing across the held documents of one read.
 */
async function briefHolding(
  db: PrismaClient,
  doc: { id: string },
  changed: readonly HoldInput[],
  inputOf: (
    id: string,
  ) =>
    { setId: string | null; planSetId: string | null; routerAgentId: string | null; statusPage: boolean } | undefined,
  landings: Map<string, Promise<BriefEditLanding | null>>,
): Promise<DocumentHold["brief"]> {
  for (const i of changed) {
    const row = inputOf(i.id);
    if (!row || !isBriefShape(row)) continue;
    let landing = landings.get(i.id);
    if (!landing) {
      landing = briefEditLanding(db, i.id);
      landings.set(i.id, landing);
    }
    const l = await landing;
    if (l && l.documentId === doc.id) return { inputId: i.id, stage: l.label, version: i.to };
  }
  return null;
}

/**
 * The documents among `docs` whose work a person parked, stopped or marked done (work-state.ts): the state of the
 * document's set (its own, or its plan's shared set), else of an issue a document outside a set is live-linked to.
 */
async function heldWorkDocuments(
  db: PrismaClient,
  docs: readonly { id: string; setId: string | null; planSet: { setId: string | null } | null }[],
): Promise<Set<string>> {
  const out = new Set<string>();
  if (docs.length === 0) return out;
  const setOf = (d: (typeof docs)[number]) => d.setId ?? d.planSet?.setId ?? null;
  const setIds = [...new Set(docs.flatMap((d) => (setOf(d) ? [setOf(d)!] : [])))];
  const heldSets = new Set(
    setIds.length
      ? (await db.documentSet.findMany({ where: { id: { in: setIds } }, select: { id: true, workState: true } }))
          .filter((x) => asWorkHold(x.workState))
          .map((x) => x.id)
      : [],
  );
  const lone = docs.filter((d) => !setOf(d)).map((d) => d.id);
  const links = lone.length
    ? await db.workIssueLink.findMany({
        where: { documentId: { in: lone }, detachedAt: null },
        select: { documentId: true, workItem: { select: { workState: true } } },
      })
    : [];
  for (const d of docs) {
    const setId = setOf(d);
    if (setId ? heldSets.has(setId) : links.some((l) => l.documentId === d.id && asWorkHold(l.workItem.workState)))
      out.add(d.id);
  }
  return out;
}

/**
 * The documents among `ids` whose work is parked, stopped or marked done (#721 X2): they show no hold, and none of
 * their late verdict changes or late note notices either (late-verdicts.ts, input-threads.ts). Ids only.
 */
export async function documentsOfHeldWork(db: PrismaClient, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const docs = await db.document.findMany({
    where: { id: { in: [...new Set(ids)] } },
    select: { id: true, setId: true, planSet: { select: { setId: true } } },
  });
  return heldWorkDocuments(db, docs);
}

/** One document's hold, or null. */
export async function documentHold(db: PrismaClient, documentId: string): Promise<DocumentHold | null> {
  return (await documentHolds(db, [documentId])).get(documentId) ?? null;
}

/**
 * Refuses a verdict on a held document (review.ts). Read before the verdict's own transaction (see routerHeldBy for
 * why a hold appearing at that instant slipping past is acceptable).
 */
export async function assertNotOnHold(db: PrismaClient, documentId: string): Promise<void> {
  if (await documentHold(db, documentId)) throw new Error("document_on_hold");
}

/**
 * Force approve and Reject on a held document (#721 hold and rerun ruling): the owner's deliberate override only,
 * and nobody's while its agent rewrites it (the rewrite would land on a decided document). document_on_hold otherwise.
 * Read before the action's transaction, as assertNotOnHold.
 */
export async function assertHoldOverride(db: PrismaClient, documentId: string, isOwner: boolean): Promise<void> {
  const hold = await documentHold(db, documentId);
  if (hold && (hold.rewriting !== null || !isOwner)) throw new Error("document_on_hold");
}

/** Who decides, for a reader the owner's name is not shown to (a share-link visitor). */
export const HOLD_OWNER_UNNAMED = "its owner";

/**
 * The hold as `viewer` may see it, for the state line: an input it cannot read has no title (and its reviewers no
 * names); with no viewer (lists), no titles or names at all.
 */
export async function holdFacts(db: PrismaClient, hold: DocumentHold, viewer: Viewer | null): Promise<HoldFacts> {
  const readable = new Set<string>();
  if (viewer && viewer.kind !== "guest") {
    for (const id of new Set([...hold.inputs.map((i) => i.id), ...hold.verdicts.map((v) => v.inputId)]))
      if ((await documentAccess(db, id, viewer)) !== "none") readable.add(id);
  }
  return {
    inputs: hold.inputs.map((i) => ({
      title: readable.has(i.id) ? i.title : null,
      from: i.from,
      to: i.to,
      inReview: i.inReview,
    })),
    verdicts: hold.verdicts.map((v) => ({
      reviewer: readable.has(v.inputId) ? v.reviewer : null,
      input: readable.has(v.inputId) ? v.inputTitle : null,
    })),
    rewriting: hold.rewriting ? { name: hold.rewriting.name, startedAt: hold.rewriting.startedAt } : null,
    stoppedWithout: hold.stoppedWithout,
    // Redo is the owner's (final review I5): only they see it and its closes line; to anyone else a send is a plain
    // rewrite and the page says so.
    ...(hold.brief && viewer && (await documentAccess(db, hold.documentId, viewer)) === "owner"
      ? { brief: { stage: hold.brief.stage, version: hold.brief.version } }
      : {}),
  };
}

/** The job outcome of a router start skipped for a held document (review-routing/start.ts). */
export const DOCUMENT_ON_HOLD_OUTCOME = "document_on_hold";

/**
 * The held document a skipped router job named when it was skipped: stored on the job (in `queuedDocumentIds`, which
 * only a queued job otherwise uses), so the routing line keeps naming it after the hold clears. Null for an older job
 * that stored none.
 */
export const heldDocumentOf = (job: {
  outcome: string | null;
  queuedDocumentIds?: readonly string[];
}): string | null => (job.outcome === DOCUMENT_ON_HOLD_OUTCOME ? (job.queuedDocumentIds?.[0] ?? null) : null);

/** The review events whose router start would move on from an input (a copy of a held document could follow). */
const MOVES_ON = new Set(["approved", "force_approved", "agent_accepted"]);

/**
 * The held (or rewriting) document written from the input a router job is for, when the job's event moves on from
 * that input (an approval): its router does not start another copy of it; the owner decides. Null otherwise. Only a
 * hold that one of the job's own documents caused counts (a changed input or a changed verdict on it): a dependent
 * held because of some other input does not stop this router.
 *
 * Read outside any transaction, as the verdict check is (review.ts assertNotOnHold): a hold that appears in the same
 * instant can slip past. That is acceptable: the hold is a guard against stale work, not an access rule, and the
 * next approval or Review as is reads it again; nothing is lost that the owner cannot redo.
 */
export async function routerHeldBy(
  db: PrismaClient,
  job: { documentId: string | null; setId: string | null; eventKind: string | null },
): Promise<{ id: string; title: string } | null> {
  if (!job.eventKind || !MOVES_ON.has(job.eventKind)) return null;
  const sources = job.documentId
    ? [job.documentId]
    : job.setId
      ? (await db.document.findMany({ where: { setId: job.setId }, select: { id: true } })).map((d) => d.id)
      : [];
  if (sources.length === 0) return null;
  const source = new Set(sources);
  const dependents = (await dependentsOfAny(db, sources)).filter((d) => !source.has(d));
  if (dependents.length === 0) return null;
  const holds = await documentHolds(db, dependents);
  const first = [...holds.values()].find(
    (h) => h.inputs.some((i) => source.has(i.id)) || h.verdicts.some((v) => source.has(v.inputId)),
  );
  if (!first) return null;
  return db.document.findUnique({ where: { id: first.documentId }, select: { id: true, title: true } });
}
