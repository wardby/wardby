/**
 * The data get_document returns in its result `_meta["wardby/card"]` for a client that declared MCP Apps: what
 * the card view (document-card.ts) renders, by the document page's own rules (review buttons, the set bar,
 * the Choose step's candidates). Never in structuredContent (Claude would show that to the model instead of
 * the text). Every string here is stored text that was redacted on write (titles, option labels, set names,
 * Markdown and board files), so the card opens no new secret path.
 */
import type { VersionContent } from "../../core/documents/content.js";
import type { ReviewView } from "../../core/documents/review.js";
import { chooseCandidates, type SetKind } from "../../core/documents/choose-candidates.js";
import { markdownToSafeHtml } from "../../core/documents/markdown-export.js";
import { versionFrames } from "../../core/documents/boards/frames.js";
import { MANIFEST_PATH, parseManifest } from "../../core/documents/boards/format.js";
import { readableOptionSet, readablePlanSet, type PlanSetDocumentView } from "../../core/plans/set-view.js";
import type { McpRequestContext } from "../context.js";
import { pageLink, viewerOf } from "../tools/document-context.js";

export interface DocumentCard {
  documentId: string;
  title: string;
  kind: "document" | "design";
  /** The review state key (in_review, changes_requested, approved, rejected, draft, archived …). */
  state: string;
  versionNumber: number;
  currentVersion: number;
  progress: { approved: number; total: number };
  /** Review buttons: the person may review and this is the current version. */
  canReview: boolean;
  /** The person's own verdict on the current version, or null (Task 5 shows "You approved vN"). */
  myVerdict: "approved" | "changes_requested" | null;
  pageUrl: string | null;
  set: {
    name: string;
    members: { id: string; label: string; title: string; state: string; current: boolean }[];
  } | null;
  choose: { candidates: { id: string; title: string; label: string; ticked: boolean }[] } | null;
  bodyHtml?: string;
  boards?: { name: string; width: number; html: string }[];
}

interface CardDocument {
  id: string;
  title: string;
  planSetId: string | null;
  setId: string | null;
}

/** The document's set as the caller can read it: the page's plan bar (a plan, or a native option set). */
async function readableSet(
  ctx: McpRequestContext,
  doc: CardDocument,
): Promise<{ kind: SetKind; name: string; documents: PlanSetDocumentView[] } | null> {
  const viewer = viewerOf(ctx);
  if (doc.planSetId) {
    const plan = await readablePlanSet(ctx.db, doc.planSetId, viewer);
    return plan ? { kind: "plan", name: `Plan ${plan.number}`, documents: plan.documents } : null;
  }
  if (doc.setId) {
    const options = await readableOptionSet(ctx.db, doc.setId, viewer);
    // The plan bar's own name for an unnamed option set.
    return options ? { kind: "options", name: options.name || "Set", documents: options.documents } : null;
  }
  return null;
}

export async function documentCard(
  ctx: McpRequestContext,
  input: { doc: CardDocument; number: number; content: VersionContent; review: ReviewView },
): Promise<DocumentCard> {
  const { doc, number, content, review } = input;
  const onCurrent = number === review.currentVersion;
  const set = await readableSet(ctx, doc);
  const candidates =
    set && review.can.choose && onCurrent
      ? chooseCandidates(
          set.documents.map((d) => ({ ...d, current: d.id === doc.id })),
          set.kind,
        ).map((c) => ({ id: c.id, title: c.title, label: c.path, ticked: c.ticked }))
      : [];
  const mine = review.reviewers.find((r) => r.me && r.current && r.verdict !== "none")?.verdict;
  const card: DocumentCard = {
    documentId: doc.id,
    title: doc.title,
    kind: content.format === "boards-v1" ? "design" : "document",
    state: review.state,
    versionNumber: number,
    currentVersion: review.currentVersion,
    progress: { approved: review.progress.approved, total: review.progress.total },
    canReview: review.can.review && onCurrent,
    myVerdict: mine === "approved" || mine === "changes_requested" ? mine : null,
    pageUrl: pageLink(ctx, `/d/${doc.id}`).url ?? null,
    set:
      set && set.documents.length >= 2
        ? {
            name: set.name,
            members: set.documents
              .filter((d) => !d.removed)
              .map((d) => ({
                id: d.id,
                label: d.path,
                title: d.title,
                state: d.reviewState,
                current: d.id === doc.id,
              })),
          }
        : null,
    choose: candidates.length > 0 ? { candidates } : null,
  };
  if (content.format === "markdown") {
    // The PDF export's renderer: no script, no handler, no external references.
    return { ...card, bodyHtml: markdownToSafeHtml(content.markdown).html };
  }
  // The design's boards as Overview frames (the stored, sanitised boards with their links removed).
  const version = await ctx.db.documentVersion.findUnique({
    where: { documentId_number: { documentId: doc.id, number } },
    select: { id: true },
  });
  const boards = version
    ? versionFrames(version.id, "overview", parseManifest(content.files[MANIFEST_PATH] ?? "").boards, content.files)
    : [];
  return { ...card, boards: boards.map((b) => ({ name: b.name, width: b.width, html: b.html })) };
}
