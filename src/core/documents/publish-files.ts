/**
 * What a publish of a design stores and what it changed, shared by the MCP publish_version tool and native agents'
 * doc_publish_version (one merge behaviour, one changedFiles shape). Paths and sizes only: no file content leaves here.
 */
import type { PrismaClient } from "#prisma";
import { requireDocumentAccess, type Viewer } from "./access.js";
import { loadVersionFiles } from "./files.js";
import { getVersion } from "./versions.js";
import { logger } from "../logger.js";

const log = logger.child({ module: "documents-publish-files" });

/** One file a publish added, changed or removed; bytes is its new UTF-8 size (0 when removed). */
export type FileChange = { path: string; change: "added" | "changed" | "removed"; bytes: number };

/** Arguments that do not fit together (e.g. merge on a document): invalid_arguments naming the fields. */
export class PublishArgumentsError extends Error {
  readonly fields: string[];
  constructor(fields: string[]) {
    super("invalid_arguments");
    this.name = "PublishArgumentsError";
    this.fields = fields;
  }
}

/**
 * A merge publish's files: the base version's files with the given ones over them; when manifest.json lists boards,
 * a board file it no longer lists is dropped (a board removed), and brand.md and listed boards are kept.
 */
export function mergeDesignFiles(
  base: Record<string, string>,
  changed: Record<string, string>,
): Record<string, string> {
  const merged = { ...base, ...changed };
  let listed: Set<string> | null = null;
  try {
    const manifest = JSON.parse(merged["manifest.json"] ?? "") as { boards?: { file?: unknown }[] };
    if (Array.isArray(manifest.boards)) {
      listed = new Set(manifest.boards.map((b) => b.file).filter((f): f is string => typeof f === "string"));
    }
  } catch {
    // An unreadable manifest is the board check's to refuse; nothing is dropped here.
  }
  if (!listed) return merged;
  return Object.fromEntries(Object.entries(merged).filter(([p]) => !p.startsWith("boards/") || listed.has(p)));
}

/** Paths and sizes only, sorted by path; bytes is the new UTF-8 size, 0 when removed. */
export function diffFiles(before: Record<string, string>, after: Record<string, string>): FileChange[] {
  const out: FileChange[] = [];
  const paths = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  for (const path of paths) {
    const [b, a] = [before[path], after[path]];
    if (a === undefined) out.push({ path, change: "removed", bytes: 0 });
    else if (b === undefined) out.push({ path, change: "added", bytes: Buffer.byteLength(a, "utf8") });
    else if (a !== b) out.push({ path, change: "changed", bytes: Buffer.byteLength(a, "utf8") });
  }
  return out;
}

/**
 * The files a publish stores: without merge, `files` as given; with merge, the base version's files with `files`
 * over them. merge without files, with markdown, or on a Markdown document throws PublishArgumentsError(["merge"]).
 */
export async function resolvePublishFiles(
  db: PrismaClient,
  input: {
    documentId: string;
    viewer: Viewer;
    baseNumber: number;
    markdown?: string;
    files?: Record<string, string>;
    merge?: boolean;
  },
): Promise<Record<string, string> | undefined> {
  if (!input.merge) return input.files;
  if (!input.files || input.markdown !== undefined) throw new PublishArgumentsError(["merge"]);
  const base = await getVersion(db, { documentId: input.documentId, viewer: input.viewer, number: input.baseNumber });
  if (base.content.format === "markdown") throw new PublishArgumentsError(["merge"]);
  return mergeDesignFiles(base.content.files, input.files);
}

/**
 * changedFiles between two stored versions of a design (null for a Markdown document). Compares what was stored,
 * so a publish merged with a live design's newer versions lists everything that differs from its base.
 */
export async function changedFilesBetween(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer; from: number; to: number },
): Promise<FileChange[] | null> {
  await requireDocumentAccess(db, input.documentId, input.viewer, "read");
  const rows = await db.documentVersion.findMany({
    where: { documentId: input.documentId, number: { in: [input.from, input.to] } },
    select: { id: true, number: true, format: true },
  });
  const from = rows.find((r) => r.number === input.from);
  const to = rows.find((r) => r.number === input.to);
  if (!from || !to) throw new Error("document_version_not_found");
  if (from.format !== "boards-v1" || to.format !== "boards-v1") return null;
  const [before, after] = await Promise.all([loadVersionFiles(db, from.id), loadVersionFiles(db, to.id)]);
  return diffFiles(before, after);
}

/**
 * changedFilesBetween once the version is stored: the publish has succeeded, so a failure here must not report it
 * as failed. It is logged at warn (the document id and the error's code only, never content) and changedFiles is
 * left out (null). Both publish tools (MCP publish_version, native doc_publish_version) call this.
 */
export async function changedFilesAfterPublish(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer; from: number; to: number },
): Promise<FileChange[] | null> {
  try {
    return await changedFilesBetween(db, input);
  } catch (err) {
    log.warn({ documentId: input.documentId, code: codeOf(err) }, "could not list a stored publish's changed files");
    return null;
  }
}

/** An error's code for the log: its message when it is a code, else its class name. Never free text. */
function codeOf(err: unknown): string {
  if (err instanceof Error) return /^[a-z][a-z0-9_]*$/.test(err.message) ? err.message : err.name;
  return typeof err;
}
