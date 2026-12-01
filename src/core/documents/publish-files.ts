/**
 * What a publish of a design stores and what it changed, shared by the MCP publish_version tool and native agents'
 * doc_publish_version (one merge behaviour, one changedFiles shape). Paths and sizes only: no file content leaves here.
 */
import { z } from "zod";
import type { PrismaClient } from "#prisma";
import { requireDocumentAccess, type Viewer } from "./access.js";
import type { VersionContent } from "./content.js";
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

/** One exact text edit: in `path` of a design (none for a Markdown document), `find` once (or every time with all). */
export type PublishEdit = { path?: string; find: string; replace: string; all?: boolean };

/** The edits argument as both publish tools validate it (MCP publish_version, native doc_publish_version). */
export const PublishEditsSchema = z
  .array(
    z
      .object({
        path: z.string().min(1).max(300).optional(),
        find: z.string().min(1).max(100_000),
        replace: z.string().max(100_000),
        all: z.boolean().optional(),
      })
      .strict(),
  )
  .min(1)
  .max(100);

/** The edits argument's JSON schema, shared by both publish tools. */
export const publishEditsJsonSchema = {
  type: "array",
  minItems: 1,
  maxItems: 100,
  description:
    "Exact text edits applied in order to the files of baseNumber (each to the result of the ones before): find must occur exactly once in its file, or at least once with all: true (every occurrence is replaced). A design names path (e.g. boards/home.html); a Markdown document leaves path out. Refused with edit_not_found (no occurrence, or no such path) or edit_ambiguous (more than one without all), naming the edit's index; nothing is stored unless every edit applies. On a design, edits alone keep every other file; with files, merge: true is required and the files apply first. Not with markdown.",
  items: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1, maxLength: 300, description: "A design's file; none for a document." },
      find: { type: "string", minLength: 1, maxLength: 100_000, description: "The exact text to replace." },
      replace: { type: "string", maxLength: 100_000 },
      all: { type: "boolean", description: "Replace every occurrence (at least one) instead of exactly one." },
    },
    required: ["find", "replace"],
    additionalProperties: false,
  },
} as const;

/**
 * An edit that does not apply: edit_not_found (no occurrence, or no such path) or edit_ambiguous (more than one
 * occurrence without all). Carries the edit's index and path only, never its find/replace text or file content.
 */
export class PublishEditError extends Error {
  readonly code: "edit_not_found" | "edit_ambiguous";
  readonly index: number;
  readonly path: string | undefined;
  constructor(code: "edit_not_found" | "edit_ambiguous", index: number, path: string | undefined) {
    super(code);
    this.name = "PublishEditError";
    this.code = code;
    this.index = index;
    this.path = path;
  }
}

/** Occurrences of find in text, not overlapping, from the start. */
function occurrences(text: string, find: string): number[] {
  const at: number[] = [];
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + find.length)) at.push(i);
  return at;
}

/** One edit on one text; replace is literal (no $-patterns). */
function applyEdit(text: string, edit: PublishEdit, index: number): string {
  const at = occurrences(text, edit.find);
  if (at.length === 0) throw new PublishEditError("edit_not_found", index, edit.path);
  if (at.length > 1 && !edit.all) throw new PublishEditError("edit_ambiguous", index, edit.path);
  return edit.all
    ? text.split(edit.find).join(edit.replace)
    : text.slice(0, at[0]) + edit.replace + text.slice(at[0] + edit.find.length);
}

/**
 * What a publish with edits stores, from the base version's content: a Markdown document's edited text, or a
 * design's files (base, then `files` when merge, then the edits; a board the edited manifest no longer lists is
 * dropped, as with merge). Throws PublishArgumentsError(["edits"]) for edits with markdown, with files without
 * merge, a path on a Markdown document or a design edit without one; PublishArgumentsError(["merge"]) for files or
 * merge on a Markdown document; PublishEditError for an edit that does not apply.
 */
export function applyPublishEdits(
  base: VersionContent,
  input: { markdown?: string; files?: Record<string, string>; merge?: boolean; edits: PublishEdit[] },
): { markdown?: string; files?: Record<string, string> } {
  if (input.markdown !== undefined || (input.files && !input.merge)) throw new PublishArgumentsError(["edits"]);
  if (base.format === "markdown") {
    if (input.files || input.merge) throw new PublishArgumentsError(["merge"]);
    if (input.edits.some((e) => e.path !== undefined)) throw new PublishArgumentsError(["edits"]);
    return { markdown: input.edits.reduce((text, edit, i) => applyEdit(text, edit, i), base.markdown) };
  }
  if (input.edits.some((e) => e.path === undefined)) throw new PublishArgumentsError(["edits"]);
  const files = input.files ? mergeDesignFiles(base.files, input.files) : { ...base.files };
  input.edits.forEach((edit, i) => {
    const path = edit.path!;
    if (!Object.hasOwn(files, path)) throw new PublishEditError("edit_not_found", i, path);
    files[path] = applyEdit(files[path], edit, i);
  });
  return { files: mergeDesignFiles(files, {}) };
}

/**
 * What a publish stores: without merge or edits, `markdown` or `files` as given; with merge, the base version's
 * files with `files` over them; with edits, applyPublishEdits on the base version. merge without files, with
 * markdown, or on a Markdown document throws PublishArgumentsError(["merge"]).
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
    edits?: PublishEdit[];
  },
): Promise<{ markdown?: string; files?: Record<string, string> }> {
  const given = {
    ...(input.markdown !== undefined ? { markdown: input.markdown } : {}),
    ...(input.files !== undefined ? { files: input.files } : {}),
  };
  if (!input.merge && !input.edits) return given;
  if (input.edits && (input.markdown !== undefined || (input.files && !input.merge))) {
    throw new PublishArgumentsError(["edits"]);
  }
  if (!input.edits && (!input.files || input.markdown !== undefined)) throw new PublishArgumentsError(["merge"]);
  const base = await getVersion(db, { documentId: input.documentId, viewer: input.viewer, number: input.baseNumber });
  if (input.edits) return applyPublishEdits(base.content, { ...input, edits: input.edits });
  if (base.content.format === "markdown") throw new PublishArgumentsError(["merge"]);
  return { files: mergeDesignFiles(base.content.files, input.files!) };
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
