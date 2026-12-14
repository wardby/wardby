/**
 * The Work board's lanes (spec §2), decided only by the state model's facts on a row: the one rule for the web board
 * (web/app/work-cards.ts) and the MCP list card (mcp/apps/card-data.ts), so a row sits in the same lane on both.
 */
import { documentWords } from "../states/words.js";
import type { RowState } from "./state.js";

export type Lane = "turn" | "others" | "working" | "parked" | "done";

export const LANES: readonly { id: Lane; name: string }[] = [
  { id: "turn", name: "Your turn" },
  { id: "others", name: "Waiting for others" },
  { id: "working", name: "Working" },
  { id: "parked", name: "Parked" },
  { id: "done", name: "Done" },
];

/**
 * The lane a row goes in, decided only by the state model's facts on the row (never by its words), in this order:
 *
 * 1. Done: the stage is done (`state.done`, the Approved tab's rows).
 * 2. Your turn: the row is on the viewer's Waiting for me (`state.tab === "waiting"`), parked or not, so the lane
 *    always matches that count.
 * 3. Parked: the project is parked (the `parked` marker code; a code, never shown).
 * 4. Working: someone is working on it (`state.working`), or nobody holds it (an agent or a router has it next).
 * 5. Waiting for others: a person other than the viewer holds it.
 */
export function laneOf(row: { state: Pick<RowState, "done" | "tab" | "markers" | "working" | "holder"> }): Lane {
  const s = row.state;
  if (s.done || s.tab === "approved") return "done";
  if (s.tab === "waiting") return "turn";
  if (s.markers.includes("parked")) return "parked";
  if (s.working || s.holder.length === 0) return "working";
  return "others";
}

/** A row's main button on the board and the MCP list: Open to review, or Choose…, on one document. */
export type Lead = { kind: "review" | "choose"; documentId: string } | null;

/**
 * The main button: Choose… where the server says the choice is made (`chooseDocumentId`), else Open to review on the
 * document the viewer may approve, else on any other they may review (on a Waiting for me row), else none.
 */
export function leadOf(row: {
  state: Pick<RowState, "done" | "tab">;
  documents: readonly { id: string; canApprove: boolean; canOpenReview: boolean }[];
  chooseDocumentId: string | null;
}): Lead {
  if (row.chooseDocumentId) return { kind: "choose", documentId: row.chooseDocumentId };
  const reviewWork = (d: (typeof row.documents)[number]) =>
    !row.state.done && (d.canApprove || (d.canOpenReview && row.state.tab === "waiting"));
  const review = row.documents.find((d) => reviewWork(d) && d.canApprove) ?? row.documents.find(reviewWork);
  return review ? { kind: "review", documentId: review.id } : null;
}

/** The Work tabs' names (the web sidebar and the MCP list's tabs). */
export const WORK_TAB_NAMES = {
  waiting: "Waiting for me",
  active: "Active",
  approved: "Done",
  projects: "Projects",
  archived: documentWords("archived", null).label,
} as const;

/** Waiting for me's groups: Others wait on you (`state.blocking`), Only you, and the uncounted Coming to you. */
export const WAITING_GROUPS = {
  blocking: { name: "Others wait on you", note: "the next step starts when you act" },
  only: { name: "Only you", note: "nothing else waits on these yet" },
  coming: { name: "Coming to you", note: "not counted: nothing to do yet" },
} as const;
