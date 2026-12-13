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
import { chooseCandidates, type SetKind } from "../../core/documents/choose-candidates.js";
import { reviewerChip } from "../../core/documents/reviewer-chip.js";
import { reviewWords } from "../../core/documents/review-words.js";
import {
  CHOOSE_FROM_ROW,
  CHOOSE_THIS_OPTION,
  EDIT_REVIEWERS,
  OPEN_TO_REVIEW,
  START_REVIEW,
  forceLabel,
  verdictLabels,
} from "../../core/documents/action-labels.js";
import { markdownToSafeHtml } from "../../core/documents/markdown-export.js";
import { versionFrames } from "../../core/documents/boards/frames.js";
import { MANIFEST_PATH, parseManifest } from "../../core/documents/boards/format.js";
import {
  readableOptionSet,
  readablePlanSet,
  setMembersWords,
  type PlanSetDocumentView,
} from "../../core/plans/set-view.js";
import { documentWords } from "../../core/states/words.js";
import type { WorkList, WorkRow } from "../../core/work/rows.js";
import { LANES, WAITING_GROUPS, WORK_TAB_NAMES, laneOf, leadOf } from "../../core/work/lanes.js";
import type { McpRequestContext } from "../context.js";
import { pageLink, viewerOf } from "../tools/document-context.js";

export interface DocumentCard {
  documentId: string;
  title: string;
  kind: "document" | "design";
  /** The review state key (in_review, changes_requested, approved, rejected, draft, archived …). */
  state: string;
  /** The head's words, as the web document page (cardHead). */
  head: CardHead;
  /** The buttons this viewer may use here, with the web page's labels (cardActions). */
  actions: CardAction[];
  versionNumber: number;
  currentVersion: number;
  progress: { approved: number; total: number };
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
    /** Each member's words are the web set bar's (setMembersWords). */
    members: { id: string; label: string; title: string; state: string; words: string; current: boolean }[];
  } | null;
  /** The Choose step: the others it leaves Not chosen (`notChosen`, the state's word) and, in a set with no stage, rejects. */
  choose: {
    candidates: { id: string; title: string; label: string; ticked: boolean }[];
    notChosen: string;
    /**
     * An options stage's choice: every other option reads Not chosen and nothing is rejected. False in a set with no
     * stage, where the choice rejects the ticked candidates only.
     */
    stage: boolean;
  } | null;
  bodyHtml?: string;
  boards?: { name: string; width: number; html: string }[];
}

/** The card's head, as the web document page shows it (review-words.ts). */
export interface CardHead {
  /** The stage's headline (a document in no set is its own stage); with no stage, the headline and who it waits for. */
  label: string;
  /** The stage's detail line, or null. */
  detail: string | null;
  /** The state code: the model's word for the state, for the chip's colour (a fixed list in the view). */
  code: string;
  /** In a set: the stage's name (Plan, Directions, …); null in none. */
  place: string | null;
}

export function cardHead(view: ReviewView): CardHead {
  const words = reviewWords(view);
  return {
    label: view.stage ? words.headline : (words.waitingLine ?? words.headline),
    detail: view.stage?.line ?? null,
    code: view.stage?.state ?? view.state,
    place: view.inSet ? (view.stage?.label ?? null) : null,
  };
}

export type CardActionKind =
  | "approve"
  | "request_changes"
  | "force_approve"
  | "choose_this_option"
  | "start_review"
  | "edit_reviewers";

/** A button the card shows: what the viewer may do here that the card can carry out, with the web page's label. */
export interface CardAction {
  kind: CardActionKind;
  label: string;
}

/**
 * The card's buttons, in the web page's order (the verdict, then force, Choose, the reviewer picker), only for what
 * the server allows this viewer (`view.can`, narrowed to the stage's actions in a set). Project actions (Park, Stop,
 * Mark project done) have no MCP tool, so they stay on the web page.
 */
export function cardActions(
  view: ReviewView,
  at: { onCurrent: boolean; myVerdict: "approved" | "changes_requested" | null; candidates: number },
): CardAction[] {
  const out: CardAction[] = [];
  const verdicts = verdictLabels(view.currentVersion);
  if (view.can.review && at.onCurrent && !at.myVerdict)
    out.push({ kind: "approve", label: verdicts.approve }, { kind: "request_changes", label: verdicts.changes });
  if (view.can.force && at.onCurrent) out.push({ kind: "force_approve", label: forceLabel(view.inSet) });
  const stageChoice = view.stage?.actions.includes("choose_this_option") ?? false;
  if (view.can.choose && at.onCurrent && (stageChoice || at.candidates > 0))
    out.push({ kind: "choose_this_option", label: CHOOSE_THIS_OPTION });
  if (view.can.submit)
    out.push(
      view.state === "draft"
        ? { kind: "start_review", label: START_REVIEW }
        : { kind: "edit_reviewers", label: EDIT_REVIEWERS },
    );
  return out;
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
  const words = await setMembersWords(ctx.db, members);
  const mine = review.reviewers.find((r) => r.me && r.current && r.verdict !== "none")?.verdict;
  const card: DocumentCard = {
    documentId: doc.id,
    title: doc.title,
    kind: content.format === "boards-v1" ? "design" : "document",
    state: review.state,
    head: cardHead(review),
    actions: cardActions(review, {
      onCurrent,
      myVerdict: mine === "approved" || mine === "changes_requested" ? mine : null,
      candidates: candidates.length,
    }),
    versionNumber: number,
    currentVersion: review.currentVersion,
    progress: { approved: review.progress.approved, total: review.progress.total },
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
              words: words.get(d.id) ?? "",
              current: d.id === doc.id,
            })),
          }
        : null,
    choose:
      candidates.length > 0
        ? {
            candidates,
            notChosen: documentWords("not_chosen", null).label,
            stage: review.stage?.actions.includes("choose_this_option") ?? false,
          }
        : null,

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

/** One work row as the list card shows it: stored text, the issue's key only, and the row's buttons. */
export interface WorkCardRow {
  title: string;
  /** The row's state label, from the state model (stageWords().label). */
  state: string;
  /** The issue key only (never the tracker's title or url). */
  issue: string | null;
  agent: string | null;
  /** The group the row sits in: a board lane on Active, a Waiting for me group, or "done". */
  group: string;
  /** The board's main button (leadOf), with the board's label. */
  lead: { kind: "review" | "choose"; documentId: string; label: string } | null;
  /** On Waiting for me, Approve as a second button, as the web list's row. */
  approve: { documentId: string; versionNumber: number; label: string } | null;
  documents: {
    id: string;
    title: string;
    kind: string;
    state: string;
    /** The document list words (states/words.ts documentListWords), as the web shows them. */
    words: string;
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
  /** The tabs, named as the web sidebar (WORK_TAB_NAMES). */
  tabs: { key: string; name: string; count: number | null }[];
  /** The groups this tab's rows sit in, in order, each named; empty ones left out. */
  groups: { id: string; name: string }[];
  rows: WorkCardRow[];
  quiet: WorkCardRow[];
}

const CARD_TABS = ["waiting", "active", "approved"] as const;

const groupOf = (tab: string, r: WorkRow): string =>
  tab === "waiting" ? (r.state.blocking ? "blocking" : "only") : tab === "active" ? laneOf(r) : "done";

const GROUP_ORDER: Record<string, readonly { id: string; name: string }[]> = {
  waiting: [
    { id: "blocking", name: WAITING_GROUPS.blocking.name },
    { id: "only", name: WAITING_GROUPS.only.name },
  ],
  // Every lane, Done included: a row laneOf puts in Done on this tab still has a group.
  active: LANES,
  approved: [{ id: "done", name: WORK_TAB_NAMES.approved }],
};

const workCardRow =
  (tab: string) =>
  (r: WorkRow): WorkCardRow => {
    const lead = leadOf(r);
    const approveDoc = tab === "waiting" ? r.documents.find((d) => d.canApprove) : undefined;
    return {
      title: r.title,
      state: r.state.line,
      issue: r.issue ? r.issue.key : null,
      agent: r.agentName,
      group: groupOf(tab, r),
      lead: lead ? { ...lead, label: lead.kind === "choose" ? CHOOSE_FROM_ROW : OPEN_TO_REVIEW } : null,
      approve: approveDoc
        ? {
            documentId: approveDoc.id,
            versionNumber: approveDoc.version,
            label: verdictLabels(approveDoc.version).approve,
          }
        : null,
      documents: r.documents.map((d) => ({
        id: d.id,
        title: d.title,
        kind: d.kind,
        state: d.state,
        words: d.words,
        option: d.option,
        canApprove: d.canApprove,
        canChoose: d.canChoose,
      })),
    };
  };

/**
 * The list card's data from the rows the text result carries (the same rows, the same order): no new source, so
 * no new secret path. Counts drop the null Projects count (list_projects carries it).
 */
export function workListCard(input: { tab: string; q: string; result: WorkList }): WorkListCard {
  const { result } = input;
  const counts: Record<string, number> = {};
  for (const [k, v] of Object.entries(result.counts)) if (typeof v === "number") counts[k] = v;
  const rows = result.rows.map(workCardRow(input.tab));
  const used = new Set(rows.map((r) => r.group));
  return {
    tab: input.tab,
    q: input.q,
    counts,
    tabs: CARD_TABS.map((key) => ({ key, name: WORK_TAB_NAMES[key], count: counts[key] ?? null })),
    groups: (GROUP_ORDER[input.tab] ?? []).filter((g) => used.has(g.id)),
    rows,
    quiet: (result.quiet ?? []).map(workCardRow(input.tab)),
  };
}

/** The list card for an issue-key search: the ref to ask for, and no rows (the text result is `{ issue }`). */
export function issueListCard(input: { tab: string; q: string; issue: string | null }): WorkListCard {
  return {
    tab: input.tab,
    q: input.q,
    issue: input.issue,
    counts: {},
    tabs: CARD_TABS.map((key) => ({ key, name: WORK_TAB_NAMES[key], count: null })),
    groups: [],
    rows: [],
    quiet: [],
  };
}
