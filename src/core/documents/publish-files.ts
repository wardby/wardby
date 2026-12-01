/**
 * What a publish of a document or design stores and what it changed, shared by the MCP publish_version tool and
 * native agents' doc_publish_version (one merge behaviour, one changedFiles and diff shape). changedFiles carries
 * paths and sizes only; diff carries content, always stored (or would-be stored, so sanitised and redacted) content,
 * never a request's raw text, and callers return it as document text (wrapped as untrusted over MCP).
 */
import { z } from "zod";
import type { PrismaClient } from "#prisma";
import { requireDocumentAccess, type Viewer } from "./access.js";
import { contentHash, type VersionContent } from "./content.js";
import { publishDryRun, saveDryRun, type DryRunOwner } from "./dry-runs.js";
import { loadContent } from "./files.js";
import { getReviewView, type Cipher, type ReviewView } from "./review.js";
import { getVersion } from "./versions.js";
import { previewPublish, type PublishVia } from "./service.js";
import { SEARCH_TEXT_NOTE } from "./boards/rules.js";
import { warningText } from "./warnings.js";
import { versionDiff } from "./version-diff.js";
import { logger } from "../logger.js";

const log = logger.child({ module: "documents-publish-files" });

/** One file a publish added, changed or removed; bytes is its new UTF-8 size (0 when removed). */
export type FileChange = { path: string; change: "added" | "changed" | "removed"; bytes: number };

/**
 * Arguments that do not fit together (e.g. merge on a document): invalid_arguments naming the fields, with a fixed
 * reason when the schema alone does not explain it (never a value).
 */
export class PublishArgumentsError extends Error {
  readonly fields: string[];
  readonly reason: string | undefined;
  constructor(fields: string[], reason?: string) {
    super("invalid_arguments");
    this.name = "PublishArgumentsError";
    this.fields = fields;
    this.reason = reason;
  }
}

/** The reason a publish whose every edit was skipped (and nothing else changed) is refused, or reported in a dry run. */
export const NOTHING_TO_PUBLISH = "nothing to publish: every edit matched nothing";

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
 * One exact text edit: in `path` of a design (none for a Markdown document), `find` once (or every time with all).
 * On a design, an all: true edit without path is design-wide: every text file of the design, in path order.
 */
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
    "Exact text edits applied in order to the files of baseNumber (each to the result of the ones before): find must occur exactly once in its file, or with all: true every occurrence is replaced (an all: true edit that matches nothing is skipped: replacements 0 and a warning). A design names path (e.g. boards/home.html); a Markdown document leaves path out. On a design, an all: true edit without path is design-wide: it applies to every file (boards, manifest.json, brand.md) in path order, skipping files with no match, and its editSummary entry is { path: 'all files', replacements: <total>, files: [{ path, replacements }] }; e.g. a theme change is one design-wide edit per colour. An exact edit (no all) without path on a design is refused with invalid_arguments: edits. Refused with edit_not_found (no occurrence without all, or no such path) or edit_ambiguous (more than one without all), naming the edit's index; nothing is stored unless every edit applies; when every edit is skipped and nothing else changes, invalid_arguments: edits (nothing to publish). On a design, edits alone keep every other file; with files, merge: true is required and the files apply first. Not with markdown. " +
    SEARCH_TEXT_NOTE,
  items: {
    type: "object",
    properties: {
      path: {
        type: "string",
        minLength: 1,
        maxLength: 300,
        description: "A design's file; none for a document, or for a design-wide all: true edit.",
      },
      find: {
        type: "string",
        minLength: 1,
        maxLength: 100_000,
        description: `The exact text to replace. ${SEARCH_TEXT_NOTE}`,
      },
      replace: { type: "string", maxLength: 100_000 },
      all: {
        type: "boolean",
        description: "Replace every occurrence instead of exactly one; none is not refused (the edit is skipped).",
      },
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

/** What one applied edit did: its index, its path ("the document" for a Markdown document, "all files" for a
 * design-wide edit) and how many times it replaced; a design-wide edit also lists each file it changed (files with
 * no match are left out). Counts only: never the find or replace text. */
export type EditSummary = {
  edit: number;
  path: string;
  replacements: number;
  files?: { path: string; replacements: number }[];
};

/** The path a design-wide edit (all: true, no path) is summarized and warned under. */
export const ALL_FILES = "all files";

/** Occurrences of find in text, not overlapping, from the start. */
function occurrences(text: string, find: string): number[] {
  const at: number[] = [];
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + find.length)) at.push(i);
  return at;
}

/**
 * One edit on one text, with how many times it replaced; replace is literal (no $-patterns). An all: true edit that
 * matches nothing replaces nothing (replacements 0); the caller reports it as skipped.
 */
function applyEdit(text: string, edit: PublishEdit, index: number): { text: string; replacements: number } {
  const at = occurrences(text, edit.find);
  if (at.length === 0 && edit.all) return { text, replacements: 0 };
  if (at.length === 0) throw new PublishEditError("edit_not_found", index, edit.path);
  if (at.length > 1 && !edit.all) throw new PublishEditError("edit_ambiguous", index, edit.path);
  return edit.all
    ? { text: text.split(edit.find).join(edit.replace), replacements: at.length }
    : { text: text.slice(0, at[0]) + edit.replace + text.slice(at[0] + edit.find.length), replacements: 1 };
}

/** Two designs' files are the same: the same paths with the same text. */
function sameFiles(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.hasOwn(b, k) && a[k] === b[k]);
}

/**
 * What a publish with edits stores, from the base version's content: a Markdown document's edited text, or a
 * design's files (base, then `files` when merge, then the edits; a board the final, edited manifest does not list is
 * dropped once, after the edits, as with merge, so an edit can add a board given in `files` to the manifest). Throws PublishArgumentsError(["edits"]) for edits with markdown, with files without
 * merge, a path on a Markdown document or a design's exact (not all: true) edit without one; PublishArgumentsError(["merge"]) for files or
 * merge on a Markdown document; PublishEditError for an edit that does not apply. On a design, an all: true edit
 * without path applies to every file in path order (design-wide; files with no match skipped), summarized under
 * "all files" with the files it changed. editSummary has one entry per
 * edit, in order. An all: true edit that matches nothing is skipped (replacements 0) with a warning naming its index
 * and path; when every edit is skipped and nothing else changes, PublishArgumentsError(["edits"], NOTHING_TO_PUBLISH),
 * or in a dry run one more warning saying so.
 */
export function applyPublishEdits(
  base: VersionContent,
  input: {
    markdown?: string;
    files?: Record<string, string>;
    merge?: boolean;
    edits: PublishEdit[];
    dryRun?: boolean;
  },
): { markdown?: string; files?: Record<string, string>; editSummary: EditSummary[]; warnings: string[] } {
  if (input.markdown !== undefined || (input.files && !input.merge)) throw new PublishArgumentsError(["edits"]);
  const editSummary: EditSummary[] = [];
  const warnings: string[] = [];
  const summarize = (
    edit: number,
    path: string,
    replacements: number,
    files?: { path: string; replacements: number }[],
  ) => {
    editSummary.push({ edit, path, replacements, ...(files?.length ? { files } : {}) });
    if (replacements === 0) warnings.push(`edit ${edit} (${path}): no matches, skipped`);
  };
  // Every edit skipped and nothing else changed: there is nothing to publish.
  const nothing = (unchanged: boolean) => {
    if (!unchanged || editSummary.some((e) => e.replacements > 0)) return;
    if (!input.dryRun) throw new PublishArgumentsError(["edits"], NOTHING_TO_PUBLISH);
    warnings.push(NOTHING_TO_PUBLISH);
  };
  if (base.format === "markdown") {
    if (input.files || input.merge) throw new PublishArgumentsError(["merge"]);
    if (input.edits.some((e) => e.path !== undefined)) throw new PublishArgumentsError(["edits"]);
    const markdown = input.edits.reduce((text, edit, i) => {
      const out = applyEdit(text, edit, i);
      summarize(i, "the document", out.replacements);
      return out.text;
    }, base.markdown);
    nothing(markdown === base.markdown);
    return { markdown, editSummary, warnings };
  }
  // Without path only a design-wide (all: true) edit: an exact edit names its file.
  if (input.edits.some((e) => e.path === undefined && !e.all)) {
    throw new PublishArgumentsError(["edits"], "a design's edit names its file's path, unless it is all: true");
  }
  // The files over the base without dropping any board yet: an edit may add a new board to the manifest. Boards the
  // final manifest does not list are dropped once, after the edits.
  const files: Record<string, string> = { ...base.files, ...(input.files ?? {}) };
  input.edits.forEach((edit, i) => {
    const path = edit.path;
    if (path === undefined) {
      // Design-wide: every text file in path order (boards, manifest.json, brand.md); files with no match skipped.
      const changed: { path: string; replacements: number }[] = [];
      for (const p of Object.keys(files).sort()) {
        const out = applyEdit(files[p], edit, i);
        if (out.replacements === 0) continue;
        files[p] = out.text;
        changed.push({ path: p, replacements: out.replacements });
      }
      summarize(
        i,
        ALL_FILES,
        changed.reduce((n, f) => n + f.replacements, 0),
        changed,
      );
      return;
    }
    if (!Object.hasOwn(files, path)) throw new PublishEditError("edit_not_found", i, path);
    const out = applyEdit(files[path], edit, i);
    files[path] = out.text;
    summarize(i, path, out.replacements);
  });
  const result = mergeDesignFiles(files, {});
  // A design-wide edit counts only the files the publish keeps: not a board the final manifest dropped.
  for (const entry of editSummary) {
    if (!entry.files) continue;
    const kept = entry.files.filter((f) => Object.hasOwn(result, f.path));
    entry.replacements = kept.reduce((n, f) => n + f.replacements, 0);
    if (kept.length > 0) entry.files = kept;
    else delete entry.files;
  }
  nothing(sameFiles(result, base.files));
  return { files: result, editSummary, warnings };
}

/**
 * What a publish stores: without merge or edits, `markdown` or `files` as given; with merge, the base version's
 * files with `files` over them; with edits, applyPublishEdits on the base version. merge without files, with
 * markdown, or on a Markdown document throws PublishArgumentsError(["merge"]). editSummary and editWarnings (the
 * skipped edits) only with edits.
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
    dryRun?: boolean;
  },
): Promise<{
  markdown?: string;
  files?: Record<string, string>;
  editSummary?: EditSummary[];
  editWarnings?: string[];
}> {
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
  if (input.edits) {
    const { warnings: editWarnings, ...out } = applyPublishEdits(base.content, { ...input, edits: input.edits });
    return { ...out, editWarnings };
  }
  if (base.content.format === "markdown") throw new PublishArgumentsError(["merge"]);
  return { files: mergeDesignFiles(base.content.files, input.files!) };
}

/** The fields a publish by dryRunId must leave out: it publishes what the dry run checked, nothing else. */
const DRY_RUN_ID_ALONE =
  "dryRunId publishes a checked dry run: give no markdown, files, merge, edits or dryRun with it";

/**
 * What a publish stores, handed to `publish` (both publish tools): resolvePublishFiles on the arguments, or with
 * dryRunId the content a kept dry run checked (no edits are applied again), through publishDryRun: bound to the
 * document, baseNumber and `owner`, single use (taken only when `publish` succeeds), dry_run_not_found otherwise.
 * dryRunId with markdown, files, merge, edits or dryRun throws PublishArgumentsError(["dryRunId"]).
 */
export async function withPublishContent<T>(
  db: PrismaClient,
  input: {
    documentId: string;
    viewer: Viewer;
    baseNumber: number;
    markdown?: string;
    files?: Record<string, string>;
    merge?: boolean;
    edits?: PublishEdit[];
    dryRun?: boolean;
    dryRunId?: string;
  },
  owner: DryRunOwner,
  publish: (content: Awaited<ReturnType<typeof resolvePublishFiles>>) => Promise<T>,
): Promise<T> {
  if (input.dryRunId === undefined) return publish(await resolvePublishFiles(db, input));
  if (
    input.markdown !== undefined ||
    input.files !== undefined ||
    input.merge !== undefined ||
    input.edits !== undefined ||
    input.dryRun !== undefined
  ) {
    throw new PublishArgumentsError(["dryRunId"], DRY_RUN_ID_ALONE);
  }
  return publishDryRun(
    db,
    { id: input.dryRunId, documentId: input.documentId, baseNumber: input.baseNumber, owner },
    (content) => publish(content.format === "markdown" ? { markdown: content.markdown } : { files: content.files }),
  );
}

/** What a publish changed, as both publish tools return it: changedFiles (a design's paths and sizes; null for a
 * Markdown document) and diff (version-diff.ts: the bounded unified diff of the content). */
export type PublishChanges = { changedFiles: FileChange[] | null; diff: string };

/** changedFiles and diff from one version's content to another's. */
export function changesBetween(before: VersionContent, after: VersionContent): PublishChanges {
  const changedFiles =
    before.format === "boards-v1" && after.format === "boards-v1" ? diffFiles(before.files, after.files) : null;
  return { changedFiles, diff: versionDiff(before, after) };
}

/**
 * changedFiles and diff between two stored versions. Compares what was stored, so a publish merged with a live
 * document's newer versions shows everything that differs from its base.
 */
export async function storedChangesBetween(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer; from: number; to: number },
): Promise<PublishChanges> {
  await requireDocumentAccess(db, input.documentId, input.viewer, "read");
  const rows = await db.documentVersion.findMany({
    where: { documentId: input.documentId, number: { in: [input.from, input.to] } },
    select: { id: true, number: true, format: true, markdown: true },
  });
  const from = rows.find((r) => r.number === input.from);
  const to = rows.find((r) => r.number === input.to);
  if (!from || !to) throw new Error("document_version_not_found");
  const [before, after] = await Promise.all([loadContent(db, from), loadContent(db, to)]);
  return changesBetween(before, after);
}

/**
 * storedChangesBetween once the version is stored: the publish has succeeded, so a failure here must not report it
 * as failed. It is logged at warn (the document id and the error's code only, never content) and changedFiles and
 * diff are left out (null). Both publish tools (MCP publish_version, native doc_publish_version) call this.
 */
export async function changesAfterPublish(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer; from: number; to: number },
): Promise<{ changedFiles: FileChange[] | null; diff: string | null }> {
  try {
    return await storedChangesBetween(db, input);
  } catch (err) {
    log.warn({ documentId: input.documentId, code: codeOf(err) }, "could not list a stored publish's changes");
    return { changedFiles: null, diff: null };
  }
}

/** An error's code for the log: its message when it is a code, else its class name. Never free text. */
function codeOf(err: unknown): string {
  if (err instanceof Error) return /^[a-z][a-z0-9_]*$/.test(err.message) ? err.message : err.name;
  return typeof err;
}

/** The part of a review view the review notes read: the state, the version verdicts are on, and the router. */
type VerdictView = Pick<ReviewView, "state"> &
  Partial<Pick<ReviewView, "currentVersion">> & {
    reviewers: Pick<ReviewView["reviewers"][number], "id" | "verdict" | "versionNumber" | "current">[];
    routing?: { router: { id: string } | null } | null;
  };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const inReview = (state: string) => state === "in_review" || state === "changes_requested";

/**
 * The verdicts a publish made stop counting: the approvals and change requests that counted before (in review or
 * changes requested) and do not after, with the version(s) they were on. Counts and version numbers only, never
 * names or notes (person-written text). Null when none did, or when the view before is unknown. A dry run says what
 * would happen.
 */
export function staleVerdictNote(
  before: VerdictView | null,
  after: VerdictView,
  newVersion: number,
  dryRun = false,
): string | null {
  if (!before || !inReview(before.state)) return null;
  const stillCounts = new Set(after.reviewers.filter((r) => r.current).map((r) => r.id));
  const stale = before.reviewers.filter((r) => r.current && r.verdict !== "none" && !stillCounts.has(r.id));
  if (stale.length === 0) return null;
  const approvals = stale.filter((r) => r.verdict === "approved").length;
  const changes = stale.length - approvals;
  const parts = [
    ...(approvals ? [plural(approvals, "approval")] : []),
    ...(changes ? [plural(changes, "change request")] : []),
  ];
  const versions = [...new Set(stale.map((r) => r.versionNumber))].sort((a, b) => (a ?? 0) - (b ?? 0));
  const on = versions.map((v) => `v${v}`).join(" and ");
  return dryRun
    ? `${parts.join(" and ")} on ${on} would stop counting: v${newVersion} would need review.`
    : `${parts.join(" and ")} on ${on} no longer ${stale.length === 1 ? "counts" : "count"}: v${newVersion} needs review again.`;
}

/**
 * The reviewNote both publish tools return for a document in review or with changes requested (null for any other
 * state, or when the view before is unknown): the verdicts the publish made stop counting, or that nobody approved or
 * asked for changes on the version before. When the publish records a review action and a review router is set, it adds that the router
 * is told about it (the hook may still skip it: a repeat, or over the router's limit): a publish onto changes requested is the action "revised"; in review only an agent run's publish is
 * one ("updated"; review.ts recomputeAfterPublish). Counts and version numbers only, never names. A dry run says
 * what would happen.
 */
export function reviewNote(
  before: VerdictView | null,
  after: VerdictView,
  newVersion: number,
  opts: { byAgentRun: boolean; dryRun?: boolean },
): string | null {
  if (!before || !inReview(before.state)) return null;
  const dry = opts.dryRun ?? false;
  const verdicts =
    staleVerdictNote(before, after, newVersion, dry) ??
    `Nobody has approved or asked for changes on v${before.currentVersion ?? newVersion - 1} yet: v${newVersion} ${dry ? "would need" : "needs"} review.`;
  const notified = Boolean(before.routing?.router) && (before.state === "changes_requested" || opts.byAgentRun);
  if (!notified) return verdicts;
  return `${verdicts} The review router is told about it.`;
}

/**
 * The review view before a publish, for reviewNoteAfterPublish. A failure here must not refuse the publish: it is
 * logged at warn (the document id and the error's code only) and the note is left out (null).
 */
export async function reviewBeforePublish(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer },
): Promise<VerdictView | null> {
  try {
    return await getReviewView(db, input.documentId, input.viewer);
  } catch (err) {
    log.warn(
      { documentId: input.documentId, code: codeOf(err) },
      "could not read a document's review before a publish",
    );
    return null;
  }
}

/**
 * reviewNote once the version is stored (against the review view now). The publish has succeeded, so a failure
 * here is logged at warn (id and code only) and the note left out. Both publish tools call this; byAgentRun is
 * true for a native agent's doc_publish_version.
 */
export async function reviewNoteAfterPublish(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer; before: VerdictView | null; number: number; byAgentRun: boolean },
): Promise<string | null> {
  const { before } = input;
  if (!before || !inReview(before.state)) return null;
  const opts = { byAgentRun: input.byAgentRun };
  // Nothing counted before: no second read.
  const none = { state: before.state, reviewers: [] };
  if (staleVerdictNote(before, none, 0) === null) return reviewNote(before, none, input.number, opts);
  try {
    return reviewNote(before, await getReviewView(db, input.documentId, input.viewer), input.number, opts);
  } catch (err) {
    log.warn({ documentId: input.documentId, code: codeOf(err) }, "could not read a document's review after a publish");
    return null;
  }
}

/** The warning a dry run on a document being edited live carries: it compared against the base, not merged. */
export const liveDryRunWarning = (base: number): string => `live edits since v${base} are not included in a dry run`;

/** What a dry run returns: the fields a publish returns, where they make sense, and what it would store. */
export interface DryRunResult {
  dryRun: true;
  wouldBeNumber: number;
  /** Warning texts: the prepared content's, the skipped edits', and the live note. */
  warnings: string[];
  changedFiles: FileChange[] | null;
  /** The bounded unified diff from baseNumber to what the publish would store (version-diff.ts). */
  diff: string;
  editSummary?: EditSummary[];
  reviewNote: string | null;
  /** What the publish would store (sanitised and redacted), for previews; never put in a text result. */
  content: VersionContent;
  /**
   * The id that publishes exactly this content (dryRunId on the publish), and when it expires; absent when there is
   * nothing to publish (the content equals baseNumber's, or every edit was skipped).
   */
  dryRunId?: string;
  dryRunExpiresAt?: string;
}

/**
 * A dry run of a publish, shared by both publish tools (MCP publish_version and native doc_publish_version, with
 * dryRun: true): resolvePublishFiles (files, merge, edits) and previewPublish (checks, sanitising, redaction) on
 * baseNumber, storing nothing. changedFiles and diff are the would-be content against the base version's stored content;
 * reviewNote says what the publish would do to the review. The content is kept for DRY_RUN_TTL_MS (dry-runs.ts)
 * under dryRunId, for `owner` to publish without resending it, unless there is nothing to publish. The caller has
 * checked write access.
 */
export async function dryRunPublish(
  db: PrismaClient,
  cipher: Cipher,
  input: {
    documentId: string;
    viewer: Viewer;
    baseNumber: number;
    markdown?: string;
    files?: Record<string, string>;
    merge?: boolean;
    edits?: PublishEdit[];
    summary?: string;
    via: PublishVia;
    byAgentRun: boolean;
    owner: DryRunOwner;
  },
): Promise<DryRunResult> {
  const { editSummary, editWarnings, ...content } = await resolvePublishFiles(db, { ...input, dryRun: true });
  const before = await reviewBeforePublish(db, { documentId: input.documentId, viewer: input.viewer });
  const preview = await previewPublish(db, cipher, {
    documentId: input.documentId,
    ...content,
    via: input.via,
    summary: input.summary,
    expectedNumber: input.baseNumber,
  });
  const base = await getVersion(db, { documentId: input.documentId, viewer: input.viewer, number: input.baseNumber });
  // Against what the version would store (sanitised and redacted), never the request.
  const { changedFiles, diff } = changesBetween(base.content, preview.content);
  const after = { state: before?.state ?? "draft", reviewers: [] };
  // Nothing to publish (the same content as the base, or every edit skipped): no id to publish it by.
  const nothing =
    contentHash(preview.content) === contentHash(base.content) || (editWarnings ?? []).includes(NOTHING_TO_PUBLISH);
  const kept = nothing
    ? null
    : await saveDryRun(db, {
        documentId: input.documentId,
        baseNumber: input.baseNumber,
        owner: input.owner,
        content: preview.content,
      });
  return {
    dryRun: true,
    wouldBeNumber: preview.wouldBeNumber,
    warnings: [
      ...preview.warnings.map(warningText),
      ...(editWarnings ?? []),
      ...(preview.liveSince !== null ? [liveDryRunWarning(preview.liveSince)] : []),
    ],
    changedFiles,
    diff,
    ...(editSummary ? { editSummary } : {}),
    reviewNote: reviewNote(before, after, preview.wouldBeNumber, { byAgentRun: input.byAgentRun, dryRun: true }),
    content: preview.content,
    ...(kept ? { dryRunId: kept.id, dryRunExpiresAt: kept.expiresAt.toISOString() } : {}),
  };
}
