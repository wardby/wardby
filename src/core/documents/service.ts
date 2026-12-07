import { loadVersionFiles } from "./files.js";
import { emptiedBoardProblems } from "./boards/emptied.js";
import { BoardFormatError } from "./boards/errors.js";
import { Prisma } from "#prisma";
import type { Document, DocumentVersion, PrismaClient } from "#prisma";
import type { loadAgentSecretValues } from "../secret-guard.js";
import { redactExactSecretValues } from "../secret-spans.js";
import { routerForRun } from "../review-routing/lineage.js";
import { joinInputsOfDocument, linkCreatedWork } from "../work/issue-links.js";
import { preferIndexScans, withSerializableRetry } from "../serializable-retry.js";
import type { VersionContent } from "./content.js";
import { requireDocumentAccess, type Viewer } from "./access.js";
import { notifyDocumentChange } from "./events.js";
import { notifyOriginOfRun } from "./origin-events.js";
import { assertInputsNotSentBack, inputVersionsFor, notifyDependents } from "./input-changed.js";
import { DOCUMENT_WRITE_ATTEMPTS } from "./limits.js";
import { loadContent, storeVersionFiles } from "./files.js";
import { formatFor, type DocumentKind } from "./formats/index.js";
import { documentSecretValues } from "./redact.js";
import { mergeFilesIntoLatest, mergeIntoLatest } from "./live/merge-latest.js";
import { getVersionState } from "./live/store.js";
import { isLocked } from "./review-state.js";
import { assertNotLocked, recomputeAfterPublish } from "./review.js";
import { runReviewHooks } from "./review-hooks.js";
import { recordFinished } from "./finish.js";
import { stageVersion, versionColumns, writeVersion, type PublishVia } from "./version-write.js";
import type { VersionWarning } from "./warnings.js";

type Cipher = Parameters<typeof loadAgentSecretValues>[1];
export type DocumentServiceDb = PrismaClient;

export type { PublishVia } from "./version-write.js";

/** Exactly one of markdown/files, matching the kind: a document takes Markdown, a design takes files. */
function contentInput(
  kind: DocumentKind,
  input: { markdown?: string; files?: Record<string, string> },
): VersionContent {
  if (kind === "document" && input.markdown !== undefined && input.files === undefined) {
    return { format: "markdown", markdown: input.markdown };
  }
  if (kind === "design" && input.files !== undefined && input.markdown === undefined) {
    return { format: "boards-v1", files: input.files };
  }
  throw new Error("document_format_mismatch");
}

export async function createDocument(
  db: DocumentServiceDb,
  cipher: Cipher,
  input: {
    kind?: DocumentKind;
    ownerId: string;
    title: string;
    markdown?: string;
    files?: Record<string, string>;
    agentId?: string;
    repository?: string;
    path?: string;
    baseRef?: string;
    via?: PublishVia;
    /** The run that wrote version 1 (an agent creating a document). */
    runId?: string;
    /** Who version 1 is credited to; defaults to the owner (an agent creates for its owner). */
    createdById?: string;
    /** The native option set it joins (sets.ts ensureNamedSet), and its option label there. */
    setId?: string;
    option?: string;
    /** A status page (set-flags.ts: the caller has checked who may). */
    statusPage?: boolean;
    /**
     * Runs inside the transaction that creates the document, after it is written: a write that must commit with the
     * document or not at all (doc_create's set stage). A throw rolls the whole create back.
     */
    inTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
  },
): Promise<{ id: string; versionId: string; warnings: VersionWarning[] }> {
  const fmt = formatFor(input.kind ?? "document");
  const content = contentInput(fmt.kind, input);
  const secrets = await documentSecretValues(db, cipher, input.agentId ?? null);
  const prepared = fmt.prepare(content, secrets);
  // The title is shown on pages, share pages and MCP lists: redacted like the body.
  const title = redactExactSecretValues(input.title, secrets);
  // The router whose work produced this document (#646): its review actions go there.
  const routerAgentId = await routerForRun(db, input.runId ?? null);
  const created = await db.$transaction(async (tx) => {
    const doc = await tx.document.create({
      data: {
        routerAgentId,
        kind: fmt.kind,
        title,
        ownerId: input.ownerId,
        agentId: input.agentId ?? null,
        repository: input.repository ?? null,
        path: input.path ?? null,
        baseRef: input.baseRef ?? null,
        setId: input.setId ?? null,
        statusPage: input.statusPage === true,
        // Model-written, shown with the set: redacted like the title.
        option: input.option === undefined ? null : redactExactSecretValues(input.option, secrets),
      },
    });
    const inputVersions = await inputVersionsFor(tx, prepared.content, doc.id);
    // A run's new document is never built on a document sent back for changes (#721 R8-5).
    await assertInputsNotSentBack(tx, {
      inputIds: Object.keys(inputVersions),
      inSet: input.setId !== undefined && input.setId !== null,
      setId: input.setId ?? null,
      runId: input.runId,
      statusPage: input.statusPage === true,
    });
    const version = await tx.documentVersion.create({
      data: {
        documentId: doc.id,
        number: 1,
        ...versionColumns(fmt.format, prepared),
        via: input.via ?? "editor",
        createdById: input.createdById ?? input.ownerId,
        runId: input.runId ?? null,
        // What its direct inputs were when it was written (input-changed.ts).
        inputVersions,
      },
    });
    if (prepared.content.format === "boards-v1") {
      await storeVersionFiles(tx, doc.id, version.id, prepared.content.files);
    }
    await tx.document.update({ where: { id: doc.id }, data: { currentVersionId: version.id } });
    await input.inTransaction?.(tx);
    return { id: doc.id, versionId: version.id, warnings: prepared.warnings };
  });
  // A lone document a run made takes the run's issue (work/issue-links.ts rule 1); a set's document goes with its set.
  // After the commit, and it never fails the create.
  if (input.runId && !input.setId) await linkCreatedWork(db, { documentId: created.id }, input.runId);
  // A document created into a set with an issue: what it links to may join that issue (rule 3).
  if (input.setId) await joinInputsOfDocument(db, created.id);
  // A run writing a set's document is a stage moving: the documents its router was asked about hear it (#721 R8-2).
  if (input.setId && input.runId) await notifyOriginOfRun(db, input.runId);
  return created;
}

/**
 * Whether a publish is the document's author's, the one that ends Input changed (input-changed.ts): a run of the
 * document's own agent; for a document with no agent, its owner's own save (the editor, the live copy's checkpoint
 * credited to them, or MCP), never a run's publish. A restore is never the author's: it brings back text written
 * against older inputs.
 */
async function isAuthorWrite(
  tx: Pick<PrismaClient, "run">,
  doc: { agentId: string | null; ownerId: string },
  input: { runId?: string; createdById?: string; allowRestoredSummary?: boolean },
): Promise<boolean> {
  if (input.allowRestoredSummary) return false;
  if (doc.agentId === null) return !input.runId && input.createdById !== undefined && input.createdById === doc.ownerId;
  if (!input.runId) return false;
  const run = await tx.run.findUnique({ where: { id: input.runId }, select: { agentId: true } });
  return run?.agentId === doc.agentId;
}

/** Refused with document_locked while the document is approved or archived (every route publishes here). */
export async function publishVersion(
  db: DocumentServiceDb,
  cipher: Cipher,
  input: {
    documentId: string;
    markdown?: string;
    files?: Record<string, string>;
    via: PublishVia;
    createdById?: string;
    runId?: string;
    summary?: string;
    /** The number the editor started from: when it is no longer the latest, throws document_version_conflict. */
    expectedNumber?: number;
    /** Only restoreVersion sets this: a summary reading "Restored v<N>" marks a restore, so no one else may write it. */
    allowRestoredSummary?: boolean;
    /**
     * Only the live server's checkpoints set this: expectedNumber must be the latest version, as without live
     * editing (the live server merges every newer version in first). Otherwise a live document merges a publish
     * based on an older version with everything published since (mergeIntoLatest).
     */
    strictBase?: boolean;
    /** Plan publish: a revision's review hooks skip routing and its event id is added here (as submitForReview). */
    deferRouting?: { eventIds: string[] };
    /**
     * Report publish (plans/publish.ts, `review: "none"`): in the same transaction the new version is finished by
     * this viewer (finish.ts recordFinished) instead of the usual recompute, so a finished document stays finished and
     * a draft becomes finished. A document in any other state is recomputed as usual.
     */
    finish?: Viewer;
  },
): Promise<{
  versionId: string;
  number: number;
  reanchored: { kept: number; outdated: number };
  warnings: VersionWarning[];
}> {
  if (input.summary !== undefined && !input.allowRestoredSummary && /^\s*Restored v\d+/i.test(input.summary)) {
    throw new Error("document_summary_invalid");
  }
  const doc = await db.document.findUnique({
    where: { id: input.documentId },
    select: { agentId: true, ownerId: true, kind: true, reviewState: true, currentVersionId: true },
  });
  if (!doc) throw new Error("document_not_found");
  // Early refusal (the transaction below decides): a locked design must not store orphan file text.
  if (isLocked(doc.reviewState)) throw new Error("document_locked");
  const fmt = formatFor(doc.kind);
  const content = contentInput(fmt.kind, input);
  const secrets = await documentSecretValues(db, cipher, doc.agentId);
  // A committed dry run (dryRunId) arrives already prepared: sanitising and redaction must give the same result twice.
  let prepared = fmt.prepare(content, secrets);
  let expectedNumber = input.expectedNumber;
  if (!input.strictBase && expectedNumber !== undefined && prepared.content.format === "markdown") {
    const merged = await mergeIntoLatest(db, input.documentId, expectedNumber, prepared.content.markdown);
    if (merged) {
      // The merged text is new text: it passes the same checks (and redaction) as any publish.
      prepared = fmt.prepare({ format: "markdown", markdown: merged.markdown }, secrets);
      expectedNumber = merged.latest;
    }
  } else if (!input.strictBase && expectedNumber !== undefined && prepared.content.format === "boards-v1") {
    const merged = await mergeFilesIntoLatest(db, input.documentId, expectedNumber, prepared.content.files);
    if (merged) {
      prepared = fmt.prepare({ format: "boards-v1", files: merged.files }, secrets);
      expectedNumber = merged.latest;
    }
  }
  // An agent, MCP client or repository import that sends a board without its body would wipe it silently (the
  // page's own editor saves exactly what is on the canvas, and a restore brings back what was there, so neither is
  // checked).
  if (
    prepared.content.format === "boards-v1" &&
    input.via !== "editor" &&
    !input.allowRestoredSummary &&
    doc.currentVersionId
  ) {
    const before = await loadVersionFiles(db, doc.currentVersionId);
    const problems = emptiedBoardProblems(before, prepared.content.files);
    if (problems.length > 0) throw new BoardFormatError(problems);
  }
  const summary = input.summary === undefined ? null : redactExactSecretValues(input.summary, secrets);
  const staged = await stageVersion(db, input.documentId, fmt, prepared, expectedNumber);
  const published = await withSerializableRetry(
    () =>
      db.$transaction(
        async (tx) => {
          await preferIndexScans(tx);
          await assertNotLocked(tx, input.documentId);
          const written = await writeVersion(tx, input.documentId, staged, {
            via: input.via,
            createdById: input.createdById,
            runId: input.runId,
            summary,
            expectedNumber,
            // Only the author's write ends Input changed (input-changed.ts).
            byAuthor: await isAuthorWrite(tx, doc, input),
          });
          const finishedEventId = input.finish
            ? await recordFinished(tx, { documentId: input.documentId, viewer: input.finish })
            : null;
          const revisedEventId =
            finishedEventId ??
            (await recomputeAfterPublish(tx, input.documentId, {
              principalId: input.createdById,
              runId: input.runId,
              agentId: doc.agentId,
            }));
          return { ...written, warnings: prepared.warnings, revisedEventId };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    { attempts: DOCUMENT_WRITE_ATTEMPTS },
  );
  // After the commit: the editor, MCP and the agent loop all publish here.
  await notifyDocumentChange(db, input.documentId, "version");
  // The documents built on this one may now be flagged Input changed: their open pages and work rows refetch.
  await notifyDependents(db, input.documentId);
  // A new version of a set's document may link new Inputs to the set's issue (work/issue-links.ts rule 3).
  await joinInputsOfDocument(db, input.documentId);
  const { revisedEventId, ...result } = published;
  if (revisedEventId) {
    // A revision that answers requested changes is a review action (#646): its hooks run as any action's do.
    await notifyDocumentChange(db, input.documentId, "review");
    await runReviewHooks(db, {
      documentId: input.documentId,
      eventIds: [revisedEventId],
      actorId: input.runId ? null : (input.createdById ?? null),
      ...(input.deferRouting ? { deferRouting: true } : {}),
    });
    input.deferRouting?.eventIds.push(revisedEventId);
  }
  return result;
}

/**
 * A dry run of publishVersion: the same checks and preparation (format, board checks, sanitising, secret
 * redaction and its warnings) on content based on `expectedNumber`, storing nothing: no version, no review event,
 * no hook, no change to a live copy. A stale base is refused with document_version_conflict as the publish would
 * refuse it, except on a document being edited live, where the publish would merge with the versions since: the
 * dry run does not merge (liveSince is the base, for the caller's warning; document_base_unavailable as the merge
 * would refuse). wouldBeNumber is the number the publish would get; content is what it would store.
 */
export async function previewPublish(
  db: DocumentServiceDb,
  cipher: Cipher,
  input: {
    documentId: string;
    markdown?: string;
    files?: Record<string, string>;
    via: PublishVia;
    summary?: string;
    expectedNumber: number;
  },
): Promise<{ wouldBeNumber: number; content: VersionContent; warnings: VersionWarning[]; liveSince: number | null }> {
  if (input.summary !== undefined && /^\s*Restored v\d+/i.test(input.summary)) {
    throw new Error("document_summary_invalid");
  }
  const doc = await db.document.findUnique({
    where: { id: input.documentId },
    select: { agentId: true, kind: true, reviewState: true },
  });
  if (!doc) throw new Error("document_not_found");
  if (isLocked(doc.reviewState)) throw new Error("document_locked");
  const fmt = formatFor(doc.kind);
  const prepared = fmt.prepare(contentInput(fmt.kind, input), await documentSecretValues(db, cipher, doc.agentId));
  const last = await db.documentVersion.aggregate({
    where: { documentId: input.documentId },
    _max: { number: true },
  });
  const latest = last._max.number ?? 0;
  let liveSince: number | null = null;
  if (input.expectedNumber !== latest) {
    const live = (await db.documentLiveState.count({ where: { documentId: input.documentId } })) > 0;
    if (!live || input.expectedNumber > latest) throw new Error("document_version_conflict");
    if (!(await getVersionState(db, input.documentId, input.expectedNumber))) {
      throw new Error("document_base_unavailable");
    }
    liveSince = input.expectedNumber;
  }
  // The emptied-board check publishVersion makes, against the base the dry run compares with.
  if (prepared.content.format === "boards-v1" && input.via !== "editor") {
    const base = await db.documentVersion.findUnique({
      where: { documentId_number: { documentId: input.documentId, number: input.expectedNumber } },
      select: { id: true },
    });
    if (base) {
      const problems = emptiedBoardProblems(await loadVersionFiles(db, base.id), prepared.content.files);
      if (problems.length > 0) throw new BoardFormatError(problems);
    }
  }
  return { wouldBeNumber: latest + 1, content: prepared.content, warnings: prepared.warnings, liveSince };
}

export async function getDocument(
  db: DocumentServiceDb,
  documentId: string,
): Promise<{ document: Document; version: DocumentVersion; content: VersionContent }> {
  const document = await db.document.findUnique({ where: { id: documentId }, include: { currentVersion: true } });
  if (!document || !document.currentVersion) throw new Error("document_not_found");
  const { currentVersion, ...rest } = document;
  return { document: rest, version: currentVersion, content: await loadContent(db, currentVersion) };
}

/**
 * Sets or clears a document's agent and repository link. The caller has already checked the link itself (the
 * agent, the repository and the path). Only the owner may change it, and not while a send is in flight: that run
 * publishes back through the link it started with. Content is untouched; the next send uses the new link.
 */
export async function linkDocument(
  db: DocumentServiceDb,
  input: {
    documentId: string;
    viewer: Viewer;
    link: { agentId: string | null; repository: string | null; path: string | null; baseRef: string | null };
  },
): Promise<void> {
  await requireDocumentAccess(db, input.documentId, input.viewer, "owner");
  const updated = await db.document.updateMany({
    where: {
      id: input.documentId,
      threads: { none: { sentRunId: { not: null }, answeredRunId: null } },
    },
    data: input.link,
  });
  if (updated.count === 0) throw new Error("document_link_busy");
  await notifyDocumentChange(db, input.documentId, "thread");
}
