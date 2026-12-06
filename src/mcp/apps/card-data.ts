/**
 * The data get_document returns in its result `_meta["wardby/card"]` for a client that declared MCP Apps: what
 * the card view (document-card.ts) renders, by the document page's own rules (review buttons, the set bar,
 * the Choose step's candidates). Never in structuredContent (Claude would show that to the model instead of
 * the text). Every string here is stored text that was redacted on write (titles, option labels, set names,
 * Markdown and board files), so the card opens no new secret path. Reviewer and final-approver names are the
 * names get_document's text result already gives (reviewText); the view shows them as text only and never puts
 * them in a message to Claude.
 */
import type { VersionContent } from "../../core/documents/content.js";
import type { ReviewView } from "../../core/documents/review.js";
import {
  docStateWords,
  replacedByText,
  reviewersApprovedText,
  stateBadge,
} from "../../core/documents/review-state.js";
import { listedStateMarks } from "../../core/documents/review-round.js";
import { chooseCandidates, type SetKind } from "../../core/documents/choose-candidates.js";
import { reviewerChip } from "../../core/documents/reviewer-chip.js";
import { markdownToSafeHtml } from "../../core/documents/markdown-export.js";
import { versionFrames } from "../../core/documents/boards/frames.js";
import { MANIFEST_PATH, parseManifest } from "../../core/documents/boards/format.js";
import { readableOptionSet, readablePlanSet, type PlanSetDocumentView } from "../../core/plans/set-view.js";
import type { WorkList, WorkRow } from "../../core/work/rows.js";
import type { McpRequestContext } from "../context.js";
import { pageLink, viewerOf } from "../tools/document-context.js";

export interface DocumentCard {
  documentId: string;
  title: string;
  kind: "document" | "design";
  /** The review state key (in_review, changes_requested, approved, rejected, draft, archived …). */
  state: string;
  /** The state's wording for people (review-state.ts stateBadge): a send-back, a choice and an agent's close included. */
  stateText: string;
  versionNumber: number;
  currentVersion: number;
  progress: { approved: number; total: number };
  /** The count in the page banner's words (review-state.ts reviewersApprovedText), the stage named as the page does. */
  progressText: string;
  /** Review buttons: the person may review and this is the current version. */
  canReview: boolean;
  /** The person's own verdict on the current version, or null (Task 5 shows "You approved vN"). */
  myVerdict: "approved" | "changes_requested" | null;
  /** The page's Reviewers list: every reviewer, with their chip in the page's wording (reviewerChip). */
  reviewers: {
    name: string;
    chip: string;
    me: boolean;
    /** The chip colour, as the page: the verdict, and older when it is on an earlier version. */
    verdict: "none" | "approved" | "changes_requested";
    older: boolean;
  }[];
  /** The final approver's name, shown as the page does ("Final approver: <name>"), or null. */
  finalApprover: string | null;
  /**
   * The person may submit for review or replace the reviewers (review.can.submit): the page's Start review on a
   * draft, its Edit reviewers otherwise. The card's button asks Claude, who lists the candidates.
   */
  canSubmit: boolean;
  pageUrl: string | null;
  set: {
    name: string;
    members: { id: string; label: string; title: string; state: string; stateText: string; current: boolean }[];
  } | null;
  choose: { candidates: { id: string; title: string; label: string; ticked: boolean }[] } | null;
  bodyHtml?: string;
  boards?: { name: string; width: number; html: string }[];
}

/** listedStateMarks for a set's members, each with its own set (a plan's members can sit in different sets). */
async function membersMarks(ctx: McpRequestContext, members: readonly PlanSetDocumentView[]) {
  const rows = await ctx.db.document.findMany({
    where: { id: { in: members.map((d) => d.id) } },
    select: { id: true, setId: true, reviewState: true },
  });
  return listedStateMarks(
    ctx.db,
    rows.map((d) => ({ id: d.id, setId: d.setId, state: d.reviewState })),
  );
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
  // The set bar lists members still in the set: removed ones first left out, then at least two needed.
  const members = (set?.documents ?? []).filter((d) => !d.removed);
  // The words every list uses (#721 WS, FR1): a send-back that waits, a stage carried on.
  const marks =
    members.length >= 2
      ? await membersMarks(ctx, members)
      : { changesWaiting: new Set<string>(), carried: new Set<string>() };
  const mine = review.reviewers.find((r) => r.me && r.current && r.verdict !== "none")?.verdict;
  const card: DocumentCard = {
    documentId: doc.id,
    title: doc.title,
    kind: content.format === "boards-v1" ? "design" : "document",
    state: review.state,
    // The page's badge: a replaced document names its replacement (review-model.ts badgeText).
    stateText:
      review.state === "replaced" && review.replacedBy
        ? replacedByText(review.replacedBy)
        : stateBadge(review.state, {
            declinedBy: review.declinedBy,
            acceptedByAgent: review.acceptedByAgent,
            partOf: review.partOf,
            changesWaiting: review.changesWaiting,
          }),
    versionNumber: number,
    currentVersion: review.currentVersion,
    progress: { approved: review.progress.approved, total: review.progress.total },
    progressText: reviewersApprovedText(review.progress.approved, review.progress.total, review.set?.countStage),
    canReview: review.can.review && onCurrent,
    myVerdict: mine === "approved" || mine === "changes_requested" ? mine : null,
    reviewers: review.reviewers.map((r) => ({
      name: r.name,
      chip: reviewerChip(r),
      me: r.me,
      verdict: r.verdict,
      older: r.verdict !== "none" && !r.current,
    })),
    finalApprover: review.finalApprover?.name ?? null,
    canSubmit: review.can.submit,
    pageUrl: pageLink(ctx, `/d/${doc.id}`).url ?? null,
    set:
      set && members.length >= 2
        ? {
            name: set.name,
            members: members.map((d) => ({
              id: d.id,
              label: d.path,
              title: d.title,
              state: d.reviewState,
              stateText: docStateWords(d.reviewState, {
                changesWaiting: marks.changesWaiting.has(d.id),
                carried: marks.carried.has(d.id),
              }),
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

/** One work row as the list card shows it: stored text, the issue's key only, and the row's document buttons. */
export interface WorkCardRow {
  title: string;
  /** The row's state summary. */
  state: string;
  tone: string;
  waitingOn: string | null;
  /** The issue key only (never the tracker's title or url). */
  issue: string | null;
  agent: string | null;
  /** Parked or stopped by a person (#721); the reason is text and is not here. */
  workState: "parked" | "stopped" | null;
  documents: {
    id: string;
    title: string;
    kind: string;
    state: string;
    /** The state's wording for people (review-state.ts stateBadge), an agent's close included. */
    stateText: string;
    /** Fixed enums (review-state.ts); the loop label is text and is not here. */
    superState: string;
    outcome: string | null;
    option: string | null;
    canApprove: boolean;
    canChoose: boolean;
  }[];
}

/** What list_work returns in its result `_meta["wardby/list"]` for a client that declared MCP Apps. */
export interface WorkListCard {
  tab: string;
  q: string;
  /** For an issue-key search: the ref to ask for (the text result is `{ issue }`, with no rows). */
  issue?: string | null;
  counts: Record<string, number>;
  rows: WorkCardRow[];
  quiet: WorkCardRow[];
}

const workCardRow = (r: WorkRow): WorkCardRow => ({
  title: r.title,
  state: r.state.summary,
  tone: r.state.tone,
  waitingOn: r.waitingOn,
  issue: r.issue ? r.issue.key : null,
  agent: r.agentName,
  workState: r.workState,
  documents: r.documents.map((d) => ({
    id: d.id,
    title: d.title,
    kind: d.kind,
    state: d.state,
    stateText: docStateWords(d.state, {
      acceptedByAgent: d.acceptedByAgent ?? null,
      partOf: d.partOf ?? null,
      changesWaiting: d.changesWaiting === true,
      carried: d.carried === true,
    }),
    superState: d.superState,
    outcome: d.outcome,
    option: d.option,
    canApprove: d.canApprove,
    canChoose: d.canChoose,
  })),
});

/**
 * The list card's data from the rows the text result carries (the same rows, the same order): no new source, so
 * no new secret path. Counts drop the null Projects count (list_projects carries it).
 */
export function workListCard(input: { tab: string; q: string; result: WorkList }): WorkListCard {
  const { result } = input;
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(result.counts)) if (typeof v === "number") counts[k] = v;
  return {
    tab: input.tab,
    q: input.q,
    counts,
    rows: result.rows.map(workCardRow),
    quiet: (result.quiet ?? []).map(workCardRow),
  };
}

/** The list card for an issue-key search: the ref to ask for, and no rows (the text result is `{ issue }`). */
export function issueListCard(input: { tab: string; q: string; issue: string | null }): WorkListCard {
  return { tab: input.tab, q: input.q, issue: input.issue, counts: {}, rows: [], quiet: [] };
}
