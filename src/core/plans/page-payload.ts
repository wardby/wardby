/**
 * The plan bar's payload on the document page API (GET /d/api/<id>) and its warning text. The browser bundle
 * imports this file, so it must import nothing.
 */

export interface PlanSetPayload {
  /**
   * "options" for a native writer's option set (doc_create `set` + `option`): every open member is an
   * alternative, each member's `path` is its option label, and the bar is titled by `name`. Absent for a plan.
   */
  kind?: "plan" | "options";
  /** The option set's name (an option set only; null when it has none). */
  name?: string | null;
  /** The set's id, as the rail's input links carry it (`?set=`): the plan set's for a plan, else the native set's. */
  setId?: string;
  /**
   * True when the page is an input of this set opened from it (`?set=`, api.ts inputContext), not a member: the
   * rail is shown read-only, with this page marked under Inputs, and nothing in it acts on the set.
   */
  asInput?: boolean;
  /** The plan's number; 0 for an option set, which the page never shows. */
  number: number;
  /** Counted documents (not removed) that are approved. */
  approved: number;
  /** Documents of the set that count toward approval (not removed). */
  counted: number;
  /** True when the viewer sees only part of the set (a share-link guest): the bar shows no count. */
  partial?: boolean;
  /** The count as words ("2 of 3 approved", states/words.ts approvedCount); absent when partial. */
  summary?: string;
  documents: Array<{
    id: string;
    title: string;
    kind: "document" | "design";
    reviewState: string;
    /** Its state words (states/words.ts documentListWords; "Removed" for one taken out of a plan). */
    stateWords: string;
    path: string;
    removed: boolean;
    current: boolean;
    /** A native set member's option label: documents with labels of one family are alternatives (option-family.ts). */
    option?: string;
    /** The current version number (what a choice made from the plan bar approves). */
    versionNumber?: number;
    /**
     * An options stage's option, as its compare card shows it (option-cards.ts OptionCard): its writer, open comment
     * threads and opening paragraph. Absent for any other document, and for a guest.
     */
    card?: {
      by: string | null;
      openComments: number;
      excerpt: string | null;
      /** A design's first board (name, drawn width), previewed from /d/api/<id>/board-preview; null otherwise. */
      board: { name: string; width: number } | null;
    };
    pagePath: string; // "/d/<id>"; empty for a guest (member routes): the chip has no link
  }>;
  /**
   * What the set's work was based on (set-inputs.ts): documents outside the set that its documents link to by page
   * path and the viewer can read. Never counted toward approval. Absent when there are none, and for a guest.
   */
  inputs?: Array<{
    id: string;
    title: string;
    kind: "document" | "design";
    reviewState: string;
    /** Its state words (states/words.ts documentListWords). */
    stateWords: string;
    pagePath: string;
    /** This page (an input opened from the rail). */
    current?: boolean;
  }>;
}

/* The document page's "Parts of this feature" list (work/projects.ts projectParts). */

/** A document of a stage as the parts list shows it: the viewer reads it. */
export interface PartsDocument {
  id: string;
  title: string;
  kind: "document" | "design";
  state: "draft" | "in_review" | "changes_requested" | "approved" | "rejected" | "archived";
  /** Its state words (states/words.ts documentListWords; "Removed" for one taken out of a plan). */
  stateWords: string;
  option: string | null;
  /** Out of its set: removed from a plan, rejected or archived. Listed last in its stage, struck through. */
  removed: boolean;
  /** The option a choice kept (the stage's chosen document). */
  chosen: boolean;
  /** The page this list is drawn on. */
  current: boolean;
  /** A live run is writing it, or routing its review (work/working.ts writingDocuments): its row pulses. */
  writing: boolean;
  /** Its current version number (the hover card's "v2"). */
  version: number;
  /**
   * Its label for the hover card (states/words.ts): in review, the In review label with its own reviewers
   * ("In review · 1 of 2 approved · waiting for Priya"); otherwise its state words, as `stateWords`.
   */
  label: string;
  pagePath: string;
}

/** A document pinned on the project, as the side bar's pinned line shows it (projects/pins.ts PinnedDocument). */
export interface PartsPin {
  documentId: string;
  title: string;
  kind: "document" | "design";
  /** Its state words (states/words.ts documentListWords): the link's tooltip. */
  words: string;
  pagePath: string;
}

/**
 * The agent working on a stage: the Work card's marker (work/loader.ts `working`, only while the state model says
 * the stage is working and a run is live). The agent's name, when its run started, and whether it has started yet.
 */
export interface PartsWorking {
  agentName: string;
  startedAt: string;
  status: "starting" | "working";
}

/** One stage of the project, in order. An unreadable stage keeps its mark and loses its label, words and documents. */
export interface PartsStage {
  key: string;
  label: string | null;
  /** ✓ done, ● open, ○ not run (work/strip.ts StageMark). */
  mark: "done" | "progress" | "partial" | "todo";
  here: boolean;
  /** Its router stage list entry says it may be skipped. */
  optional: boolean;
  /** The stage's page words (states/words.ts stageWords): its label and detail; null when unreadable. */
  headline: string | null;
  line: string | null;
  documents: PartsDocument[];
  /** While the stage is choosing and the viewer may choose: the choose step of its first option (`?step=choose`). */
  chooseHref: string | null;
  /** The agent working on it right now, or null. */
  working: PartsWorking | null;
}

/**
 * The document page's "Parts of this feature" list: the project the document's stage is in, each stage in order with
 * the documents of its set the viewer reads. Null when the document is in no project's stage, or the viewer sees
 * none of the project.
 *
 * Output: display names inside the state model's words, document titles the viewer reads, the project's name (as the
 * project view shows it to the same viewer: its issue's title, else its key), its issue key and in-app link (never
 * the tracker's own URL), its pins' titles and state words (never a pin's note or who pinned it), and ids. No
 * notes, reasons, run output or secret values reach it; nothing here logs.
 */
export interface ProjectParts {
  /** The project's id: what Pin posts to, and the key the side bar remembers its folded inputs by. */
  id: string;
  name: string;
  /** Its pinned documents the viewer reads, in pin order (the work card's pinned line). */
  pinned: PartsPin[];
  /** The documents of its stages the viewer may pin or unpin (write access, projects/pins.ts): ids only. */
  canPin: string[];
  /** The project-level line and where the current stage is: "Open · stage 2 of 4". */
  summary: string;
  issue: { provider: string; key: string; href: string } | null;
  stages: PartsStage[];
}

/** The page's view of a plan document's relative links (src/core/plans/links.ts). */
export interface PlanLinksPayload {
  links: Array<{ href: string; documentId: string; board?: string }>;
  unresolved: string[];
}

/** The page warning for links that match no document of the set. */
export function unresolvedLinksText(planNumber: number, unresolved: readonly string[]): string {
  return `Links to files that are not in plan ${planNumber}: ${unresolved.join(", ")}`;
}
