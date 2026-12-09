/**
 * The Input changed popover's JSON shapes (input-changes.ts builds them): types only, so the browser bundle can
 * import them without the server code.
 */

/** One changed input the viewer can read. */
export interface InputChangeLine {
  documentId: string;
  /** "document" or "design". */
  kind: string;
  title: string;
  pagePath: string;
  from: number;
  to: number;
  /** Who published `to`: a person's display name or an agent's name; null when it is not known. */
  by: string | null;
  /** When `to` was published (ISO). */
  at: string;
}

/** A flagged document's changed inputs: the readable ones as lines, the others as a count. */
export interface InputChangeGroup {
  documentId: string;
  /** "document" or "design". */
  kind: string;
  title: string;
  pagePath: string;
  lines: InputChangeLine[];
  unreadable: number;
}

export interface InputChangesView {
  groups: InputChangeGroup[];
}
