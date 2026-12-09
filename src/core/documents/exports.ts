/**
 * Document exports (spec "Export"), one path for both kinds. A design exports as a file computed on
 * request (board HTML, whole-prototype HTML) or as a rendered job (PNG of one board, PDF of all
 * boards); a Markdown document exports as its stored Markdown (frontmatter and all, unrendered) or as a
 * rendered PDF. Rendered jobs run in a `Renderer`
 * (the renderer service; null = not configured) and are stored in DocumentExport for an hour.
 *
 * Secrets: every input is stored content, redacted against the document agent's secret values when
 * it was written (service.ts), so a file or a renderer request holds none (tests with a fake value
 * prove it for board HTML, prototype HTML and the HTML sent to the renderer). Request bodies and
 * results are never logged: the only log fields are the export id and a fixed code.
 */
import type { Document, DocumentVersion, PrismaClient } from "#prisma";
import { RateLimitError, type RateLimiter } from "../../mcp/auth/self-hosted/rate-limit.js";
import { logger } from "../logger.js";
import { refuseAgentViewer, requireDocumentAccess, type Viewer } from "./access.js";
import { documentHourlyLimiter } from "./agent-loop.js";
import { exportSlug, prototypeFile } from "./boards/export.js";
import { MANIFEST_PATH, parseManifest, type Manifest } from "./boards/format.js";
import { frameHtml, versionFrames } from "./boards/frames.js";
import { loadContent } from "./files.js";
import { MARKDOWN_PDF_WIDTH, markdownPrintFile, markdownToSafeHtml } from "./markdown-export.js";

const log = logger.child({ module: "documents-exports" });

export type FileExportFormat = "board-html" | "prototype" | "markdown";
export type RenderedExportFormat = "png" | "pdf";

export interface Renderer {
  /** `signal`: cancels the render (a dry run's preview wait ran out); the call then rejects. */
  png(input: { html: string; width: number; signal?: AbortSignal }): Promise<Buffer>;
  /** `paginate`: one document on as many print pages as it needs (Markdown); default one page per board. */
  pdf(input: { boards: { html: string; width: number }[]; paginate?: boolean }): Promise<Buffer>;
}

export interface ExportDeps {
  db: PrismaClient;
  /** The renderer service; null = PNG and PDF are not available (export_renderer_unavailable). */
  renderer: Renderer | null;
  /** Wakes a scaled-to-zero renderer before a job renders; a throw fails the job as unavailable. */
  wake?: (exportId: string) => Promise<void>;
  /** Counts requests per document; default: the Postgres limiter over one-hour windows. */
  rateLimiter?: RateLimiter;
}

export const MAX_EXPORT_BYTES = 20 * 1024 * 1024;
export const EXPORTS_PER_DOCUMENT_HOUR = 30;
export const EXPORT_RATE_BUCKET = "document-export";
export const EXPORT_TTL_MS = 3_600_000;
export const EXPORT_STALE_MS = 600_000;
/**
 * How long a scaled-to-zero renderer may take to wake before the export fails as
 * export_renderer_unavailable. A cold GKE Sandbox node can take several minutes; the wait plus one
 * render (the client's 120 s timeout) stays inside EXPORT_STALE_MS, so the sweep never fails a job
 * that is still waiting.
 */
export const RENDERER_WAKE_TIMEOUT_MS = 300_000;

const EXPORT_CODES = new Set([
  "export_format_unsupported",
  "export_sign_in_required",
  "export_not_found",
  "export_rate_limited",
  "export_too_large",
  "export_renderer_unavailable",
  "export_failed",
]);
const codeOf = (err: unknown): string =>
  err instanceof Error && EXPORT_CODES.has(err.message) ? err.message : "export_failed";

type Source = {
  doc: Document;
  version: DocumentVersion;
  content: Awaited<ReturnType<typeof loadContent>>;
};

/** The document (read access required) and the requested or current version with its content. */
async function source(db: PrismaClient, documentId: string, viewer: Viewer, versionNumber?: number): Promise<Source> {
  const doc = await requireDocumentAccess(db, documentId, viewer, "read");
  let version: DocumentVersion | null;
  if (versionNumber !== undefined) {
    version = await db.documentVersion.findUnique({
      where: { documentId_number: { documentId, number: versionNumber } },
    });
    if (!version) throw new Error("document_not_found");
  } else {
    version = doc.currentVersionId
      ? await db.documentVersion.findUnique({ where: { id: doc.currentVersionId } })
      : null;
    if (!version) throw new Error("document_not_found");
  }
  return { doc, version, content: await loadContent(db, version) };
}

interface DesignParts {
  files: Record<string, string>;
  manifest: Manifest;
}

function designParts(content: Source["content"]): DesignParts {
  if (content.format !== "boards-v1") throw new Error("export_format_unsupported");
  return { files: content.files, manifest: parseManifest(content.files[MANIFEST_PATH] ?? "") };
}

/** A board the manifest lists (export_not_found otherwise) and its stored file. */
function boardOf(parts: DesignParts, id: string) {
  const entry = parts.manifest.boards.find((b) => b.id === id);
  const html = entry ? parts.files[entry.file] : undefined;
  if (!entry || html === undefined) throw new Error("export_not_found");
  return { entry, html };
}

const boardIds = (m: Manifest) => new Set(m.boards.map((b) => b.id));

export async function exportFile(
  db: PrismaClient,
  input: { documentId: string; viewer: Viewer; format: FileExportFormat; board?: string; versionNumber?: number },
): Promise<{ filename: string; mime: string; body: string }> {
  const { doc, version, content } = await source(db, input.documentId, input.viewer, input.versionNumber);
  if (input.format === "markdown") {
    // Exactly the stored text of that version: frontmatter included, nothing rendered or rewritten.
    if (doc.kind === "design" || content.format !== "markdown") throw new Error("export_format_unsupported");
    return {
      filename: `${exportSlug(doc.title, "document")}.md`,
      mime: "text/markdown; charset=utf-8",
      body: content.markdown,
    };
  }
  if (doc.kind !== "design") throw new Error("export_format_unsupported");
  const parts = designParts(content);
  const slug = exportSlug(doc.title);
  if (input.format === "board-html") {
    if (!input.board) throw new Error("export_format_unsupported");
    const { entry, html } = boardOf(parts, input.board);
    return { filename: `${slug}-${entry.id}.html`, mime: "text/html", body: html };
  }
  if (input.format !== "prototype") throw new Error("export_format_unsupported");
  const boards = versionFrames(version.id, "play", parts.manifest.boards, parts.files);
  return {
    filename: `${slug}-prototype.html`,
    mime: "text/html",
    body: prototypeFile({ title: doc.title, boards }),
  };
}

const owner = (viewer: Viewer) => {
  refuseAgentViewer(viewer);
  return viewer.kind === "principal" ? { requestedById: viewer.principalId } : { guestId: viewer.guestId };
};

export async function requestRenderedExport(
  deps: ExportDeps,
  input: { documentId: string; viewer: Viewer; format: RenderedExportFormat; board?: string; versionNumber?: number },
): Promise<{ exportId: string }> {
  // Before anything is counted: an agent never consumes an export rate-limit slot.
  refuseAgentViewer(input.viewer);
  const { db } = deps;
  const { doc, version, content } = await source(db, input.documentId, input.viewer, input.versionNumber);
  let board: string | undefined;
  if (doc.kind === "design") {
    const parts = designParts(content);
    if (input.format === "png") {
      if (!input.board) throw new Error("export_format_unsupported");
      board = boardOf(parts, input.board).entry.id;
    } else if (input.format !== "pdf") {
      throw new Error("export_format_unsupported");
    }
  } else if (input.format !== "pdf") {
    // A rendered Markdown document is a PDF only (its Markdown is a file export).
    throw new Error("export_format_unsupported");
  }
  // An anonymous share-link reader (no guest session) cannot ask for a rendered file.
  if (input.viewer.kind === "guest" && input.viewer.guestId === "") throw new Error("export_sign_in_required");
  // No renderer configured: refuse now (503), before the rate limit counts it or a row exists.
  if (!deps.renderer) throw new Error("export_renderer_unavailable");
  try {
    await (deps.rateLimiter ?? documentHourlyLimiter(db)).check(EXPORT_RATE_BUCKET, doc.id, EXPORTS_PER_DOCUMENT_HOUR);
  } catch (err) {
    if (err instanceof RateLimitError) throw new Error("export_rate_limited", { cause: err });
    throw err;
  }
  const row = await db.documentExport.create({
    data: {
      documentId: doc.id,
      versionId: version.id,
      format: input.format,
      ...(board ? { board } : {}),
      ...owner(input.viewer),
    },
    select: { id: true },
  });
  return { exportId: row.id };
}

async function fail(db: PrismaClient, exportId: string, code: string): Promise<void> {
  await db.documentExport.updateMany({
    where: { id: exportId, status: "running" },
    data: { status: "failed", errorCode: code, finishedAt: new Date() },
  });
}

/** Renders a queued export and stores the bytes. Never throws; failures are stored as a fixed code. */
export async function runExport(deps: ExportDeps, exportId: string): Promise<void> {
  const { db } = deps;
  try {
    const claimed = await db.documentExport.updateMany({
      where: { id: exportId, status: "queued" },
      data: { status: "running" },
    });
    if (claimed.count === 0) return;
    try {
      const row = await db.documentExport.findUniqueOrThrow({ where: { id: exportId } });
      if (!deps.renderer) throw new Error("export_renderer_unavailable");
      if (deps.wake) {
        try {
          await deps.wake(exportId);
        } catch {
          throw new Error("export_renderer_unavailable");
        }
      }
      const doc = await db.document.findUniqueOrThrow({ where: { id: row.documentId } });
      const version = await db.documentVersion.findUniqueOrThrow({ where: { id: row.versionId } });
      const content = await loadContent(db, version);
      let bytes: Buffer;
      let mime: string;
      if (doc.kind === "design") {
        const parts = designParts(content);
        const ids = boardIds(parts.manifest);
        // Overview mode: a rendered image has no links.
        const framed = (file: string) => frameHtml(parts.files[file] ?? "", "overview", ids);
        if (row.format === "png") {
          const { entry } = boardOf(parts, row.board ?? "");
          bytes = await deps.renderer.png({ html: framed(entry.file), width: entry.width });
          mime = "image/png";
        } else {
          const boards = parts.manifest.boards.map((b) => ({ html: framed(b.file), width: b.width }));
          bytes = await deps.renderer.pdf({ boards });
          mime = "application/pdf";
        }
      } else {
        if (content.format !== "markdown") throw new Error("export_failed");
        const safe = markdownToSafeHtml(content.markdown);
        // Count only: never the dropped references themselves.
        if (safe.droppedImages > 0) log.info({ exportId, droppedImages: safe.droppedImages }, "export left out images");
        const html = markdownPrintFile(doc.title, safe.html);
        bytes = await deps.renderer.pdf({ boards: [{ html, width: MARKDOWN_PDF_WIDTH }], paginate: true });
        mime = "application/pdf";
      }
      if (bytes.length > MAX_EXPORT_BYTES) throw new Error("export_too_large");
      // Only a still-running job completes: a swept or deleted row is never resurrected.
      await db.documentExport.updateMany({
        where: { id: exportId, status: "running" },
        data: { status: "done", mime, data: new Uint8Array(bytes), size: bytes.length, finishedAt: new Date() },
      });
    } catch (err) {
      const code = codeOf(err);
      log.warn({ exportId, code }, "export failed");
      await fail(db, exportId, code);
    }
  } catch (err) {
    log.error(
      { exportId, errorName: err instanceof Error ? err.name : typeof err },
      "export job could not be recorded",
    );
  }
}

async function ownRow(db: PrismaClient, exportId: string, viewer: Viewer) {
  refuseAgentViewer(viewer);
  const row = await db.documentExport.findUnique({ where: { id: exportId } });
  const mine =
    row &&
    (viewer.kind === "principal"
      ? row.requestedById === viewer.principalId
      : viewer.guestId !== "" && row.guestId === viewer.guestId);
  if (!row || !mine) throw new Error("export_not_found");
  try {
    await requireDocumentAccess(db, row.documentId, viewer, "read");
  } catch {
    throw new Error("export_not_found");
  }
  return row;
}

export async function exportStatus(
  db: PrismaClient,
  input: { exportId: string; viewer: Viewer },
): Promise<{ id: string; documentId: string; status: string; errorCode: string | null; format: string }> {
  const row = await ownRow(db, input.exportId, input.viewer);
  return { id: row.id, documentId: row.documentId, status: row.status, errorCode: row.errorCode, format: row.format };
}

export async function exportBytes(
  db: PrismaClient,
  input: { exportId: string; viewer: Viewer },
): Promise<{ filename: string; mime: string; body: Buffer }> {
  const row = await ownRow(db, input.exportId, input.viewer);
  if (row.status !== "done" || !row.data || !row.mime) throw new Error("export_not_found");
  const doc = await db.document.findUnique({ where: { id: row.documentId }, select: { title: true, kind: true } });
  if (!doc) throw new Error("export_not_found");
  const filename =
    doc.kind === "design"
      ? `${exportSlug(doc.title)}-${row.board ?? "boards"}.${row.format}`
      : `${exportSlug(doc.title, "document")}.${row.format}`;
  return { filename, mime: row.mime, body: Buffer.from(row.data) };
}

/** Deletes exports past their hour and fails jobs stuck queued or running. */
export async function sweepExports(
  db: Pick<PrismaClient, "documentExport">,
  now: Date = new Date(),
): Promise<{ deleted: number; failed: number }> {
  const deleted = await db.documentExport.deleteMany({
    where: { createdAt: { lt: new Date(now.getTime() - EXPORT_TTL_MS) } },
  });
  const failed = await db.documentExport.updateMany({
    where: {
      status: { in: ["queued", "running"] },
      createdAt: { lt: new Date(now.getTime() - EXPORT_STALE_MS) },
    },
    data: { status: "failed", errorCode: "export_failed", finishedAt: now },
  });
  return { deleted: deleted.count, failed: failed.count };
}

/** PNG previews one dry run renders at most (publish_version dryRun), and how long it waits for them in all. */
export const MAX_PUBLISH_PREVIEWS = 6;
export const PUBLISH_PREVIEW_WAIT_MS = 45_000;

/**
 * PNG previews of a dry run's changed boards (publish_version dryRun): each board file in `paths` that the
 * would-be manifest lists, at most MAX_PUBLISH_PREVIEWS, rendered as the PNG export renders a board (overview
 * frame, the manifest's width) from the would-be files, which are sanitised and redacted as a stored version's
 * are. Nothing is stored. Each board rendered is one charge to the document's export bucket (EXPORT_RATE_BUCKET,
 * EXPORTS_PER_DOCUMENT_HOUR), taken before it renders: a full bucket stops the previews with unavailable
 * "export_rate_limited". Never throws: no renderer, a failed render or a wait over `waitMs` (default
 * PUBLISH_PREVIEW_WAIT_MS) gives no images and "export_renderer_unavailable"; a wait that runs out aborts the
 * render in flight and starts no more. The log has the code only.
 */
export async function renderBoardPreviews(
  deps: Pick<ExportDeps, "db" | "renderer" | "wake" | "rateLimiter"> | undefined,
  documentId: string,
  files: Record<string, string>,
  paths: string[],
  opts: { waitMs?: number } = {},
): Promise<{ images: { path: string; png: Buffer }[]; unavailable: string | null }> {
  const renderer = deps?.renderer;
  if (!deps || !renderer) return { images: [], unavailable: "export_renderer_unavailable" };
  let manifest: Manifest;
  try {
    manifest = parseManifest(files[MANIFEST_PATH] ?? "");
  } catch {
    // The publish's board check refuses an unreadable manifest first; nothing to show.
    return { images: [], unavailable: null };
  }
  const wanted = new Set(paths);
  const boards = manifest.boards
    .filter((b) => wanted.has(b.file) && files[b.file] !== undefined)
    .slice(0, MAX_PUBLISH_PREVIEWS);
  if (boards.length === 0) return { images: [], unavailable: null };
  const ids = boardIds(manifest);
  const limiter = deps.rateLimiter ?? documentHourlyLimiter(deps.db);
  const controller = new AbortController();
  const images: { path: string; png: Buffer }[] = [];
  const work = async (): Promise<string | null> => {
    if (deps.wake) {
      try {
        await deps.wake("publish-preview");
      } catch {
        throw new Error("export_renderer_unavailable");
      }
    }
    for (const b of boards) {
      if (controller.signal.aborted) throw new Error("export_renderer_unavailable");
      try {
        await limiter.check(EXPORT_RATE_BUCKET, documentId, EXPORTS_PER_DOCUMENT_HOUR);
      } catch (err) {
        if (err instanceof RateLimitError) return "export_rate_limited";
        throw err;
      }
      const html = frameHtml(files[b.file], "overview", ids);
      images.push({ path: b.file, png: await renderer.png({ html, width: b.width, signal: controller.signal }) });
    }
    return null;
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    const limited = await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          // Cancel the render in flight; the loop starts no more.
          controller.abort();
          reject(new Error("export_renderer_unavailable"));
        }, opts.waitMs ?? PUBLISH_PREVIEW_WAIT_MS);
      }),
    ]);
    if (limited) log.warn({ documentId, code: limited }, "publish previews unavailable");
    return { images: [...images], unavailable: limited };
  } catch (err) {
    controller.abort();
    // The log has the fixed code; the caller says only that previews are unavailable.
    log.warn({ documentId, code: codeOf(err) }, "publish previews unavailable");
    return { images: [], unavailable: "export_renderer_unavailable" };
  } finally {
    clearTimeout(timer);
  }
}
