/**
 * The plan bar's payload on the document page API (GET /d/api/<id>) and its warning text. The browser bundle
 * imports this file, so it must import nothing.
 */

/**
 * The one word people see for a coding agent's set of documents: "Report" in report mode (`review: "none"`), else
 * "Plan". Shared by the run reply (wording.ts), the plan bar and the page's warnings, so they never disagree.
 */
export function planNoun(report: boolean | undefined): "Plan" | "Report" {
  return report ? "Report" : "Plan";
}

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
  /** A report set (`review: "none"`): its documents are finished, never reviewed; the bar says "Report N". */
  report?: boolean;
  /** The plan's number; 0 for an option set, which the page never shows. */
  number: number;
  /** Counted documents (not removed) that are approved. */
  approved: number;
  /** Documents of the set that count toward approval (not removed). */
  counted: number;
  /**
   * A person's hold on the set's work (Parked, Stopped, or marked Done), when it has one: the count line then says it
   * in the Work row's word instead of an approval count (Impeccable round 14 b3).
   */
  workState?: "parked" | "stopped" | "completed";
  /** True when the viewer sees only part of the set (a share-link guest): the bar shows no count. */
  partial?: boolean;
  documents: Array<{
    id: string;
    title: string;
    kind: "document" | "design";
    reviewState: string;
    path: string;
    removed: boolean;
    current: boolean;
    /** A native set member's option label: documents with labels of one family are alternatives (option-family.ts). */
    option?: string;
    /** The current version number (what a choice made from the plan bar approves). */
    versionNumber?: number;
    pagePath: string; // "/d/<id>"; empty for a guest (member routes): the chip has no link
    /** A draft whose set has moved on (draft-part-of.ts): what it is part of; it reads "Draft · part of <this>". */
    partOf?: string;
    /** Sent back with nobody working on it yet: "Waiting · changes requested" (#721 WS). */
    changesWaiting?: true;
    /** Replaced, the loop having carried it into a later stage: "Carried into <stage>" (#721 CI, carried.ts). */
    carried?: true;
    /** The one state line's label (#721 proposal 2, core work/state.ts documentStateLine): shown as it is. */
    stateLabel?: string;
    /** Its colour (StateLine.tone, #721 R15 SC3): the row reads this, never a match on the label. */
    stateTone?: "approved" | "review" | "changes" | "draft" | "ended" | "attention";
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
    pagePath: string;
    /** This page (an input opened from the rail). */
    current?: boolean;
    /** Sent back with nobody working on it yet (#721 WS). */
    changesWaiting?: true;
    /** Closed by the loop carrying it into a later stage: "Carried into <stage>" (#721 FR1). */
    carried?: true;
    /** The one state line's label (#721 proposal 2, core work/state.ts documentStateLine): shown as it is. */
    stateLabel?: string;
    /** Its colour (StateLine.tone, #721 R15 SC3): the row reads this, never a match on the label. */
    stateTone?: "approved" | "review" | "changes" | "draft" | "ended" | "attention";
  }>;
}

/** The page's view of a plan document's relative links (src/core/plans/links.ts). */
export interface PlanLinksPayload {
  links: Array<{ href: string; documentId: string; board?: string }>;
  unresolved: string[];
}

/** The page warning for links that match no document of the set. */
export function unresolvedLinksText(planNumber: number, unresolved: readonly string[], report?: boolean): string {
  return `Links to files that are not in ${planNoun(report).toLowerCase()} ${planNumber}: ${unresolved.join(", ")}`;
}
