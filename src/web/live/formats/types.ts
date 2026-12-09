/**
 * What the live server needs from a kind of document (spec "common interfaces for like systems"): Markdown documents
 * and designs share one live server — sign-in, access, review lock, tickets, epoch, leases, replicas — and differ
 * only in these steps. Documents: formats/markdown.ts.
 */
import type * as Y from "yjs";

/** The transaction origin of the server's own writes to a live document: never credited to anyone as an edit. */
export const SERVER_ORIGIN = "wardby-server";

/** A stored version, as the live server reads it. */
export interface LiveVersion {
  number: number;
  /** The version it was based on (null for the first). */
  baseNumber: number | null;
  format: string;
  markdown: string | null;
}

/** What a checkpoint publishes (publishVersion's content fields: a design's complete file set). */
export type LiveContent = { markdown: string } | { files: Record<string, string> };

export interface LiveFormat {
  /**
   * Which version of this format's editor schema its live documents are built with. Raise it when a change to the
   * editor reads the same stored text into different nodes (YAML frontmatter once read as a rule, a paragraph and a
   * list): a live document saved under an older one is built again from its version the next time it is opened,
   * when it has no edits since that version. Live documents saved before this field existed count as 1.
   */
  readonly schema: number;
  /** A new live document from the current version, or null when this version cannot be edited live. */
  seed(documentId: string, v: LiveVersion): Promise<Y.Doc | null>;
  /** What this format compares checkpoints against, read from a stored version. */
  versionText(documentId: string, v: LiveVersion): Promise<string>;
  /**
   * What a checkpoint would publish now and the text it compares next time, or null when nothing changed since
   * `since`. Runs synchronously from the state it is given, so the version is exactly that state.
   */
  snapshot(doc: Y.Doc, since: string): { content: LiveContent; text: string } | null;
  /**
   * Version `v` merged into the live document from its base state, or "reset" when it cannot be. `live` is the live
   * document as it is now (read only): a format whose changes are not all CRDT merges (a design's text boxes are
   * whole strings) builds its update on a copy of it, so the changes land after everyone's edits.
   */
  merge(
    documentId: string,
    base: Uint8Array,
    v: LiveVersion,
    live: Y.Doc,
  ): Promise<{ update: Uint8Array; versionState: Uint8Array; text: string } | "reset">;
  /**
   * Why an incoming edit is refused, or null. `scratch` is a copy of the live document before the edit; `apply`
   * applies the edit to it (the format may watch what it changes, to check only that). Must call `apply` once.
   */
  refuse(scratch: Y.Doc, apply: () => void, secretValues: string[]): string | null;
  /** Comment anchors follow the live document after a merge or before a checkpoint. */
  refreshAnchors(documentId: string, doc: Y.Doc): Promise<void>;
}
