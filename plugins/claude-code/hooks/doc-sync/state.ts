// Pure: plain values in and out. No "claude-code" import, no I/O of its own, and no runtime import of another
// file (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig). The store it
// writes through is handed in.
//
// What the sync keeps in $.store: ids, version numbers, hashes, sizes, times and names. Never file or
// document text (CLAUDE.md "Secrets never leave their boundary"): the store is one shared JSON file.
import type { Named } from "./switch.ts";

/** One synced file: its document and what was last published or pulled. */
export type FileEntry = {
  documentId: string;
  /** The set the document is in (null when it joined none). */
  setId: string | null;
  /** Only when it differs from the path's title (titleFor): cut to Wardby's limit. */
  title?: string;
  /**
   * The document's page as Wardby gave it, so a session that doesn't lead can link it (TDD D9). Kept from the
   * first sync that learned it.
   */
  url?: string;
  /** The last version this sync published or pulled. */
  number: number;
  /** Hash of the file's text (its local form, relative links) at `number` (SHA-256, first 128 bits, base64url). */
  hash: string;
  /** Hash of the text published or pulled at `number` (its published form, links to synced files as /d/<id>). */
  sentHash: string;
  /**
   * Workspace-relative paths of the `.md` files under a root that the file links to and that had no document when
   * it was last published: once one gets its document, the file publishes once more (TDD D15).
   */
  pendingLinks?: string[];
  /** How many of its links open nothing in Wardby; never their text. */
  deadLinks?: number;
  /** The file's size and modification time at the last sync. */
  size: number;
  mtimeMs: number;
  /**
   * The document's `updatedAt` as list_documents showed it when the sync last found it at `number`: while it
   * still reads so, a sweep asks Wardby nothing more about it.
   */
  syncedAt?: string;
  /** Approved, rejected or archived in Wardby: the file no longer publishes. */
  locked?: LockState;
  /**
   * Wardby had version `wardbyNumber` while the file held unsynced changes of hash `localHash`, and Claude was
   * asked to merge. The next save whose hash differs from `localHash` publishes on `wardbyNumber`. `untold`: the
   * leader found it in a sweep for another session's changes, and no Claude has been asked yet; nothing publishes
   * until one is, and `localHash` is then the file as it was when that Claude was told.
   */
  conflict?: Conflict;
  /** The file was deleted, and the sync archived its document; a file back at this path unarchives it. */
  archived?: true;
  /** The writer agent's id the sync last linked to the document; absent or null: none. */
  writerAgent?: string | null;
};

/** A conflict handed (or still to be handed) to Claude: see FileEntry.conflict. */
export type Conflict = { wardbyNumber: number; localHash: string; untold?: true };

/** The review states in which Wardby refuses new versions (document_locked). */
export type LockState = "approved" | "rejected" | "archived";

/** The review state as a lock, or null when the document takes versions. */
export function lockOf(reviewState: string | null): LockState | null {
  return reviewState === "approved" || reviewState === "rejected" || reviewState === "archived" ? reviewState : null;
}

/** One task folder: its set and its files, by path inside the folder ("03-watch-probe/README.md"). */
export type FolderEntry = {
  set: {
    /** Null until the folder's first document is created in it. */
    id: string | null;
    /** As Wardby holds it. */
    name: string;
    /** The name the folder asks for (the person's choice, else its own name), cut to Wardby's limit. */
    wanted: string;
    /**
     * The MCP server the set's documents are on (as /mcp names it): the workspace's server when the folder started,
     * and never changed after. Absent in an entry from before servers were recorded: the workspace's server takes it
     * at the folder's next sync.
     */
    server?: string;
    /**
     * Who owns the set: the `ownerId` the sync passed when it started the set, with the name shown for it. Absent:
     * the person.
     */
    owner?: Named;
    /**
     * The writer agent every document of the set takes (new ones at creation, the rest by link_document), with the
     * name shown for it. Absent or null: none.
     */
    writerAgent?: Named | null;
  };
  /** The ticket the set is put on; null for none. */
  issue: IssueState | null;
  files: Record<string, FileEntry>;
  /**
   * When a sweep first found the task folder missing ($.clock.now()): it is no longer followed, and Wardby is left
   * as it is. Cleared when the folder is back; the entry is removed GONE_PRUNE_MS after.
   */
  goneAt?: number;
  /** A `.wardby.yml` in the folder was told to be ignored (it is no longer read); not told again. */
  configNoticed?: true;
};

/** How long the entry of a task folder found missing is kept: 30 days. */
export const GONE_PRUNE_MS = 30 * 24 * 60 * 60 * 1000;

/** The folder's ticket: its ref, where it comes from, and whether the set is on it. */
export type IssueState = {
  ref: string;
  source: "folder" | "file";
  /** attach_issue succeeded for the set the entry holds now. */
  attached: boolean;
  /** Wardby refused it: none of the person's agents track it. Tried again by a later session. */
  refused?: "issue_not_tracked";
};

/** The store key of a task folder's entry: its absolute path. */
export const folderKey = (folder: string): string => `docsync/v1:${folder}`;

/** A folder entry with no set and no files yet. */
export function emptyFolder(wanted: string): FolderEntry {
  return { set: { id: null, name: wanted, wanted }, issue: null, files: {} };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored value read as a folder entry; null when it isn't one (unset, or another shape). */
export function readFolder(value: unknown): FolderEntry | null {
  if (!isRecord(value) || !isRecord(value.set) || !isRecord(value.files)) return null;
  return value as FolderEntry;
}

/** Any store entry that holds files by path: a task folder's, or a by-session root's. */
export type HasFiles = { files: Record<string, FileEntry>; goneAt?: number };

/** The entry with `rel` set to `file`. */
export function withFile<E extends HasFiles>(entry: E, rel: string, file: FileEntry): E {
  return { ...entry, files: { ...entry.files, [rel]: file } };
}

/** The entry holding the set a create joined, unless it already holds one; unchanged when none was joined. */
export function withSet(entry: FolderEntry, set: { id: string; name: string } | null): FolderEntry {
  if (!set || entry.set.id !== null) return entry;
  return { ...entry, set: { ...entry.set, id: set.id, name: set.name } };
}

/**
 * The entry holding `set` as its set. A set of another id is no longer on the folder's ticket as far as the
 * entry knows, so the ticket is attached again.
 */
export function withFolderSet(entry: FolderEntry, set: FolderEntry["set"]): FolderEntry {
  const moved = set.id !== entry.set.id && entry.issue !== null;
  // The documents keep their owner and writer agent when they move to another set.
  const owner = set.owner ?? entry.set.owner;
  const writerAgent = set.writerAgent !== undefined ? set.writerAgent : entry.set.writerAgent;
  // The set stays on its server: a set of another name is made on the same one.
  const server = set.server ?? entry.set.server;
  return {
    ...entry,
    set: {
      ...set,
      ...(owner ? { owner } : {}),
      ...(writerAgent ? { writerAgent } : {}),
      ...(server ? { server } : {}),
    },
    ...(moved && entry.issue ? { issue: { ...entry.issue, attached: false } } : {}),
  };
}

/**
 * Whether the folder's set holds nothing on any server yet: no set made and no document. A folder started while sync
 * was off records the server that was the fallback then, which may be no Wardby server at all; until something is
 * made, the set goes where the workspace's new sets go.
 */
export function isUnmade(entry: FolderEntry): boolean {
  return entry.set.id === null && Object.keys(entry.files).length === 0;
}

/**
 * The entry with its set on `server`, unless it already records one: a set's server never changes once anything of
 * it is made. A set with nothing made yet (isUnmade) takes `server`.
 */
export function withSetServer(entry: FolderEntry, server: string): FolderEntry {
  if (entry.set.server === server || (entry.set.server && !isUnmade(entry))) return entry;
  return { ...entry, set: { ...entry.set, server } };
}

/** The entry with `owner` as the owner of its set. */
export function withSetOwner(entry: FolderEntry, owner: Named): FolderEntry {
  return { ...entry, set: { ...entry.set, owner } };
}

/** The entry with `agent` as the writer agent of its set (null: none). */
export function withSetWriterAgent(entry: FolderEntry, agent: Named | null): FolderEntry {
  return { ...entry, set: { ...entry.set, writerAgent: agent } };
}

/** The entry with the files named in `agents` now linked to those writer agents (null: none); others unchanged. */
export function withFileAgents<E extends HasFiles>(entry: E, agents: Record<string, string | null>): E {
  const files = { ...entry.files };
  for (const [rel, agent] of Object.entries(agents)) {
    const file = files[rel];
    if (file) files[rel] = { ...file, writerAgent: agent };
  }
  return { ...entry, files };
}

/** The entry with `issue` as its ticket. */
export function withIssue(entry: FolderEntry, issue: IssueState | null): FolderEntry {
  return { ...entry, issue: issue === null ? null : { ...issue } };
}

/** The entry with the files named in `setIds` now in those sets (null: in none); others unchanged. */
export function withFileSets(entry: FolderEntry, setIds: Record<string, string | null>): FolderEntry {
  const files = { ...entry.files };
  for (const [rel, setId] of Object.entries(setIds)) {
    const file = files[rel];
    if (file) files[rel] = { ...file, setId };
  }
  return { ...entry, files };
}

/** What a sync read from the file it sent: its hash, size and modification time. */
export type FileFacts = { hash: string; size: number; mtimeMs: number };

/**
 * What a version holds as Wardby has it: the hash of its published form, and its links still waiting for a
 * document and those that open nothing. Absent: the file has no links to rewrite, so both forms are one.
 */
export type SentFacts = { hash: string; pendingLinks: readonly string[]; deadLinks: number };

/** The file's entry with `sent` as its published form (or the local form, when `sent` is absent). */
function withSent(file: FileEntry, facts: FileFacts, sent: SentFacts | undefined): FileEntry {
  const { pendingLinks: _pending, deadLinks: _dead, ...rest } = file;
  return {
    ...rest,
    sentHash: sent?.hash ?? facts.hash,
    ...(sent?.pendingLinks.length ? { pendingLinks: [...sent.pendingLinks] } : {}),
    ...(sent?.deadLinks ? { deadLinks: sent.deadLinks } : {}),
  };
}

/** A file's entry after create_document made its document (version 1). */
export function fromCreate(
  created: { documentId: string; setId: string | null; title: string | null; url?: string },
  facts: FileFacts,
  sent?: SentFacts,
): FileEntry {
  const file: FileEntry = {
    documentId: created.documentId,
    setId: created.setId,
    ...(created.title !== null ? { title: created.title } : {}),
    ...(created.url !== undefined ? { url: created.url } : {}),
    number: 1,
    hash: facts.hash,
    sentHash: facts.hash,
    size: facts.size,
    mtimeMs: facts.mtimeMs,
  };
  return withSent(file, facts, sent);
}

/**
 * A file's entry after publish_version stored version `number` of it; any conflict is settled, and the listed
 * `updatedAt` is no longer the document's.
 */
export function fromPublish(
  previous: FileEntry,
  number: number,
  facts: FileFacts,
  sent?: SentFacts,
  url?: string,
): FileEntry {
  const { conflict: _settled, syncedAt: _changed, ...rest } = previous;
  const page = rest.url ?? url;
  const next = { ...rest, ...(page ? { url: page } : {}), number, hash: facts.hash, size: facts.size };
  return withSent({ ...next, mtimeMs: facts.mtimeMs }, facts, sent);
}

/**
 * A file's entry after Wardby's version `number` was written into it: `facts` of the file as written (its local
 * form), `sent` of Wardby's text.
 */
export function fromPull(previous: FileEntry, number: number, facts: FileFacts, sent?: SentFacts): FileEntry {
  return fromPublish(previous, number, facts, sent);
}

/** A file's entry whose links wait for these documents now: a republish for links left none of them resolved. */
export function withPendingLinks(file: FileEntry, pendingLinks: readonly string[]): FileEntry {
  const { pendingLinks: _was, ...rest } = file;
  return pendingLinks.length ? { ...rest, pendingLinks: [...pendingLinks] } : rest;
}

/**
 * A file's entry after a check found nothing to sync: the file's size and modification time as seen (so the next
 * sweep skips it without reading it) and, when given, the document's `updatedAt` as listed.
 */
export function withSeen(file: FileEntry, seen: { size: number; mtimeMs: number; syncedAt?: string }): FileEntry {
  return {
    ...file,
    size: seen.size,
    mtimeMs: seen.mtimeMs,
    ...(seen.syncedAt !== undefined ? { syncedAt: seen.syncedAt } : {}),
  };
}

/** A file's entry whose document Wardby no longer locks. */
export function withoutLock(file: FileEntry): FileEntry {
  const { locked: _unlocked, ...rest } = file;
  return rest;
}

/**
 * A file's entry with Claude asked to merge Wardby's version `wardbyNumber` into unsynced changes; `untold` when
 * no Claude has been asked yet.
 */
export function withConflict(file: FileEntry, conflict: Conflict): FileEntry {
  const { untold, ...rest } = conflict;
  return { ...file, conflict: { ...rest, ...(untold ? { untold } : {}) } };
}

/**
 * Whether the save of hash `hash` is Claude's merge of the conflict: a Claude was asked, and the file changed
 * since then.
 */
export function isMerge(conflict: Conflict | undefined, wardbyNumber: number, hash: string): boolean {
  return (
    conflict !== undefined && !conflict.untold && conflict.wardbyNumber === wardbyNumber && conflict.localHash !== hash
  );
}

/** A file's entry whose document Wardby has locked: it publishes no more. */
export function withLocked(file: FileEntry, locked: LockState): FileEntry {
  return { ...file, locked };
}

/** A file's entry whose document the sync archived, because the file was deleted. */
export function withArchived(file: FileEntry): FileEntry {
  return { ...file, archived: true };
}

/** A file's entry whose document was unarchived, because the file is back. */
export function withoutArchived(file: FileEntry): FileEntry {
  const { archived: _back, ...rest } = file;
  return rest;
}

/**
 * The entry with the file at `from` moved to `to` (a rename inside the folder): same document, its old title kept
 * (`title`, or none when it equals the new path's). Unchanged when `from` no longer holds `documentId`.
 */
export function withRenamed<E extends HasFiles>(
  entry: E,
  move: { from: string; to: string; documentId: string; title: string | null },
): E {
  const file = entry.files[move.from];
  if (!file || file.documentId !== move.documentId) return entry;
  const { [move.from]: _moved, ...files } = entry.files;
  const { title: _old, ...rest } = file;
  return {
    ...entry,
    files: { ...files, [move.to]: { ...rest, ...(move.title !== null ? { title: move.title } : {}) } },
  };
}

/** The entry without the file at `rel`, when it still holds `documentId` (a compare-and-set of a move out). */
export function withoutFile<E extends HasFiles>(entry: E, rel: string, documentId: string): E {
  if (entry.files[rel]?.documentId !== documentId) return entry;
  const { [rel]: _gone, ...files } = entry.files;
  return { ...entry, files };
}

/** The entry of a task folder (or by-session root) found missing at `at`; an earlier time already recorded stays. */
export function withGone<E extends HasFiles>(entry: E, at: number): E {
  return entry.goneAt !== undefined ? entry : { ...entry, goneAt: at };
}

/** The entry of a task folder (or by-session root) that is there again. */
export function withoutGone<E extends HasFiles>(entry: E): E {
  const { goneAt: _back, ...rest } = entry;
  return rest as E;
}

/** The store calls updateEntry makes: $.store's versioned get and compare-and-set. */
export type VersionedStore = {
  get: (key: string, options: { isVersioned: true }) => Promise<{ value: unknown; version: number }>;
  set: (key: string, value: unknown, options: { ifVersion: number }) => Promise<{ isSet: boolean; version: number }>;
};

/**
 * Reads `key`, applies the pure `change` to a copy (or to `empty()` when unset) and writes it back at the
 * version read; a lost race reads and applies again, up to `tries` times. Resolves the value written, or null
 * when every try lost or the store refused (the caller keeps the change unsaved). `change` may run more than
 * once, so it calls nothing.
 */
export async function updateEntry<E>(
  store: VersionedStore,
  key: string,
  empty: () => E,
  change: (entry: E) => E,
  tries = 5,
): Promise<E | null> {
  for (let i = 0; i < tries; i++) {
    try {
      const held = await store.get(key, { isVersioned: true });
      const next = change(held.value === undefined ? empty() : structuredClone(held.value as E));
      if ((await store.set(key, next, { ifVersion: held.version })).isSet) return next;
    } catch {
      // The store's lock was busy, or the write was refused: try again, then leave it unsaved.
    }
  }
  return null;
}

/**
 * Changes that could not be saved, per store key, in the order made. The next job on that key's queue
 * writes them before anything else, and reads apply them meanwhile, so a created document is never
 * forgotten while the session lives.
 */
export class Unsaved<E> {
  private readonly changes = new Map<string, ((entry: E) => E)[]>();

  add(key: string, change: (entry: E) => E): void {
    this.changes.set(key, [...(this.changes.get(key) ?? []), change]);
  }

  /** The changes waiting for `key` as one change; null when none wait. */
  pending(key: string): ((entry: E) => E) | null {
    const waiting = this.changes.get(key);
    if (!waiting?.length) return null;
    return (entry) => waiting.reduce((e, change) => change(e), entry);
  }

  /** Forgets the first `count` changes of `key`, once they were written. */
  saved(key: string, count: number): void {
    const rest = (this.changes.get(key) ?? []).slice(count);
    if (rest.length) this.changes.set(key, rest);
    else this.changes.delete(key);
  }

  count(key: string): number {
    return this.changes.get(key)?.length ?? 0;
  }
}
