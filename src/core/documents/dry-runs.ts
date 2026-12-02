/**
 * Checked dry runs kept for a commit by id (DocumentDryRun): a dry run of publish_version / doc_publish_version
 * keeps what the version would store (sanitised and redacted by the format adapter, never the request), so the
 * caller can publish it with dryRunId instead of resending it. Bound to the document, the base number and the
 * caller; single use; DRY_RUN_TTL_MS long. Every mismatch is the one code dry_run_not_found, so ids cannot be probed.
 */
import { randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "#prisma";
import { BoardFormatError } from "./boards/errors.js";
import type { VersionContent } from "./content.js";
import { logger } from "../logger.js";

const log = logger.child({ module: "documents-dry-runs" });

/** How long a dry run can be published by id. */
export const DRY_RUN_TTL_MS = 30 * 60_000;

/** Who may publish a dry run: the MCP principal (agentId null), or a native agent and the owner it publishes as. */
export type DryRunOwner = { principalId: string; agentId: string | null };

/** The one refusal for an id that is unknown, someone else's, for another document or base, used, or expired. */
export const DRY_RUN_NOT_FOUND = "dry_run_not_found";

/**
 * The refusals publishVersion makes before its version commits: a dry run whose publish fails with one of these is
 * put back. Any other error may come after the commit (an acknowledgement lost), so the dry run stays used: a retry
 * on a document being edited live would otherwise merge the same change twice.
 */
const REFUSED_BEFORE_COMMIT = new Set([
  "document_version_conflict",
  "document_locked",
  "document_base_unavailable",
  "document_summary_invalid",
  "document_not_found",
]);
const refusedBeforeCommit = (err: unknown): boolean =>
  err instanceof BoardFormatError || (err instanceof Error && REFUSED_BEFORE_COMMIT.has(err.message));

/**
 * Keeps a dry run's prepared content; returns its id and expiry. It replaces the same caller's earlier dry runs on
 * the document: only the newest id per caller and document can be published.
 */
export async function saveDryRun(
  db: Pick<PrismaClient, "documentDryRun">,
  input: { documentId: string; baseNumber: number; owner: DryRunOwner; content: VersionContent; now?: Date },
): Promise<{ id: string; expiresAt: Date }> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + DRY_RUN_TTL_MS);
  const id = `dr_${randomBytes(24).toString("base64url")}`;
  await db.documentDryRun.deleteMany({
    where: { documentId: input.documentId, principalId: input.owner.principalId, agentId: input.owner.agentId },
  });
  await db.documentDryRun.create({
    data: {
      id,
      documentId: input.documentId,
      baseNumber: input.baseNumber,
      principalId: input.owner.principalId,
      agentId: input.owner.agentId,
      format: input.content.format,
      markdown: input.content.format === "markdown" ? input.content.markdown : null,
      ...(input.content.format === "boards-v1" ? { files: input.content.files } : {}),
      expiresAt,
    },
  });
  return { id, expiresAt };
}

/** A kept row's content, or null when it does not hold one (never expected). */
function contentOf(row: { format: string; markdown: string | null; files: Prisma.JsonValue }): VersionContent | null {
  if (row.format === "markdown" && row.markdown !== null) return { format: "markdown", markdown: row.markdown };
  if (row.format !== "boards-v1" || !row.files || typeof row.files !== "object" || Array.isArray(row.files)) {
    return null;
  }
  const files = Object.entries(row.files);
  if (!files.every(([, text]) => typeof text === "string")) return null;
  return { format: "boards-v1", files: Object.fromEntries(files) as Record<string, string> };
}

/**
 * Publishes a kept dry run: takes it (so a concurrent use of the same id is refused), runs `publish` with its
 * content, and puts it back only when the publish is refused before its version commits (REFUSED_BEFORE_COMMIT,
 * e.g. document_version_conflict, or BoardFormatError), so the same id can be tried again until it expires; after
 * any other error it stays used (fail closed). Throws dry_run_not_found for an id that is
 * unknown, expired, used, or bound to another document, base number or caller.
 */
export async function publishDryRun<T>(
  db: Pick<PrismaClient, "documentDryRun">,
  key: { id: string; documentId: string; baseNumber: number; owner: DryRunOwner; now?: Date },
  publish: (content: VersionContent) => Promise<T>,
): Promise<T> {
  const now = key.now ?? new Date();
  const row = await db.documentDryRun.findFirst({
    where: {
      id: key.id,
      documentId: key.documentId,
      baseNumber: key.baseNumber,
      principalId: key.owner.principalId,
      agentId: key.owner.agentId,
      expiresAt: { gt: now },
    },
  });
  const content = row ? contentOf(row) : null;
  if (!row || !content) throw new Error(DRY_RUN_NOT_FOUND);
  // Taken: a second use while this one publishes finds nothing.
  const taken = await db.documentDryRun.deleteMany({ where: { id: row.id } });
  if (taken.count !== 1) throw new Error(DRY_RUN_NOT_FOUND);
  try {
    return await publish(content);
  } catch (err) {
    if (!refusedBeforeCommit(err)) throw err;
    const { files, ...rest } = row;
    await db.documentDryRun
      .create({ data: { ...rest, ...(files !== null ? { files } : {}) } })
      .catch((restoreErr: unknown) => {
        // The document went meanwhile, or the row is back already: the refusal stands either way.
        log.warn(
          { documentId: row.documentId, errorName: restoreErr instanceof Error ? restoreErr.name : typeof restoreErr },
          "could not keep a dry run after its publish was refused",
        );
      });
    throw err;
  }
}

/** Deletes dry runs past their expiry (documents/sweep.ts, each reconciler pass). */
export async function sweepDryRuns(db: Pick<PrismaClient, "documentDryRun">, now: Date = new Date()): Promise<number> {
  return (await db.documentDryRun.deleteMany({ where: { expiresAt: { lt: now } } })).count;
}
