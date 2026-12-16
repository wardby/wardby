// Pure: plain values in and out. No "claude-code" import, no I/O, and no runtime import of another file
// (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig).
//
// A by-session root (TDD "In a by-session root, a file belongs to the session whose own tool call wrote it"):
// the files one Claude session writes there share a set named after its branch. Every session, leader or
// follower, records the files its own tool calls wrote as claims in the store; the leader turns each claim into
// a document in the claiming session's set. The entry holds ids, numbers, hashes, paths, set names and branch
// labels, never file or document text.
import type { FolderChoice } from "./choice.ts";
import type { FileEntry, FolderEntry, LockState } from "./state.ts";
import type { Named } from "./switch.ts";

/** A synced file of a by-session root: the session whose set it went to. */
export type SessionFile = FileEntry & { session: string };

/** One session that claimed files in the root: its set, named after its branch. */
export type SessionSet = {
  /** The set name it asks for: the suggestion made with its first document ("" until then). Sets from before: the branch. */
  label: string;
  /** Its ticket ("jira:KEY-1"), from the branch name; null for none. */
  issue: string | null;
  /** Its set, once its first document made one; null until then. */
  setId: string | null;
  /**
   * The MCP server the set's documents are on (as /mcp names it): the workspace's server at the session's first
   * sync, and never changed after. Absent in a record from before servers were recorded: the workspace's server
   * takes it at its next sync.
   */
  server?: string;
  /** The set's name as Wardby holds it (with any " (n)"); null until then. */
  name: string | null;
  /** The name the set was last settled for (before any " (n)"); absent: the label. A chosen name differs from it. */
  wanted?: string;
  /** What the person chose with /wardby-sync settings: a set name, and a ticket ("none": no ticket). */
  choice?: FolderChoice;
  /** The ticket the branch named, kept when a choice changed `issue`, so taking the choice back returns to it. */
  branchIssue?: string | null;
  /** Who owns the set (the `ownerId` its first document passed); as FolderEntry.set. */
  owner?: Named;
  /** The writer agent every document of the set takes; as FolderEntry.set. Absent or null: none. */
  writerAgent?: Named | null;
  /** The set is on `issue`. */
  attached?: true;
  /** Wardby refused `issue` (none of the person's agents track it); a later session tries again. */
  refused?: "issue_not_tracked";
  /** Lines for that session's Claude, taken by its next tool call (the leader made its set, with a suffix). */
  notices?: string[];
  /** When it last claimed a file ($.clock.now()). */
  lastAt: number;
};

/** A by-session root's entry in the store. */
export type SessionRootEntry = {
  sessions: Record<string, SessionSet>;
  /** Files a session claimed whose documents the leader hasn't made yet: path inside the root → session. */
  claims: Record<string, string>;
  files: Record<string, SessionFile>;
  /** The highest suffix index used per label: 0 for the plain label, n for " (n + 1)". */
  suffixes: Record<string, number>;
  /** When a sweep found the root missing: Wardby is left as it is, as for a task folder. */
  goneAt?: number;
};

/** How long a session that holds no file or claim is kept after its last claim: 30 days. */
export const SESSION_PRUNE_MS = 30 * 24 * 60 * 60 * 1000;

/** The most set names a session's first document tries: its label, then " (2)", " (3)" … */
export const MAX_SESSION_SET_TRIES = 20;

/** The store key of a by-session root's entry: its absolute path. */
export const sessionRootKey = (root: string): string => `docsync/v1/session-root:${root}`;

/** Whether `key` is a by-session root's entry. */
export const isSessionRootKey = (key: string): boolean => key.startsWith(sessionRootKey(""));

/** A by-session root's entry with nothing claimed yet. */
export function emptySessionRoot(): SessionRootEntry {
  return { sessions: {}, claims: {}, files: {}, suffixes: {} };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored value read as a by-session root's entry; null when it isn't one (unset, or another shape). */
export function readSessionRoot(value: unknown): SessionRootEntry | null {
  if (!isRecord(value) || !isRecord(value.sessions) || !isRecord(value.claims) || !isRecord(value.files)) return null;
  return { ...(value as SessionRootEntry), suffixes: isRecord(value.suffixes) ? (value.suffixes as never) : {} };
}

/** Whether a store entry is a by-session root's (rather than a task folder's). */
export function isSessionRoot(entry: FolderEntry | SessionRootEntry): entry is SessionRootEntry {
  return "sessions" in entry;
}

/**
 * The entry with `rel` claimed by `session`, unless a document or another claim already has it: a synced file
 * stays in its set, and the first claim wins. The session's record is made at its first claim, with no
 * name or issue yet (its first document's suggestion gives them); a later claim only moves `lastAt`.
 */
export function withClaim(entry: SessionRootEntry, rel: string, session: string, now: number): SessionRootEntry {
  if (entry.files[rel] || entry.claims[rel] !== undefined) return entry;
  const known = entry.sessions[session];
  const record: SessionSet = known
    ? { ...known, lastAt: now }
    : { label: "", issue: null, setId: null, name: null, lastAt: now };
  return {
    ...entry,
    sessions: { ...entry.sessions, [session]: record },
    claims: { ...entry.claims, [rel]: session },
  };
}

/** The entry without the claims of `rels` (made into documents, or of files gone before they were). */
export function withoutClaims(entry: SessionRootEntry, rels: readonly string[]): SessionRootEntry {
  if (!rels.some((rel) => entry.claims[rel] !== undefined)) return entry;
  const claims = { ...entry.claims };
  for (const rel of rels) delete claims[rel];
  return { ...entry, claims };
}

/**
 * The entry with `file` at `rel`, in the session its old entry (or `session`) names, and `rel`'s claim made
 * into it.
 */
export function withSessionFile(
  entry: SessionRootEntry,
  rel: string,
  file: FileEntry,
  session?: string,
): SessionRootEntry {
  const owner = session ?? (file as Partial<SessionFile>).session ?? entry.files[rel]?.session ?? entry.claims[rel];
  const stored: SessionFile = { ...file, session: owner ?? "" };
  return withoutClaims({ ...entry, files: { ...entry.files, [rel]: stored } }, [rel]);
}

/** A task folder's or a by-session root's entry with `file` at `rel` (a by-session file keeps its session). */
export function withEntryFile<E extends FolderEntry | SessionRootEntry>(entry: E, rel: string, file: FileEntry): E {
  if (isSessionRoot(entry)) return withSessionFile(entry, rel, file) as E;
  return { ...entry, files: { ...entry.files, [rel]: file } };
}

/** The entry with the session's set settled: its id and name, and its label's suffix index `n` as used. */
export function withSessionSet(
  entry: SessionRootEntry,
  session: string,
  set: { id: string; name: string; wanted?: string; owner?: Named; writerAgent?: Named | null },
  n: number,
): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  const used = Math.max(entry.suffixes[record.label] ?? 0, n);
  return {
    ...entry,
    sessions: {
      ...entry.sessions,
      [session]: {
        ...record,
        setId: set.id,
        name: set.name,
        ...(set.wanted !== undefined ? { wanted: set.wanted } : {}),
        ...(set.owner ? { owner: set.owner } : {}),
        ...(set.writerAgent ? { writerAgent: set.writerAgent } : {}),
      },
    },
    suffixes: { ...entry.suffixes, [record.label]: used },
  };
}

/** The entry with the session's set on `server`, unless it already records one: a set's server never changes. */
export function withSessionServer(entry: SessionRootEntry, session: string, server: string): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record || record.server) return entry;
  return { ...entry, sessions: { ...entry.sessions, [session]: { ...record, server } } };
}

/** The entry with the session's ticket attached (or refused by Wardby). */
export function withSessionIssue(
  entry: SessionRootEntry,
  session: string,
  state: { attached: true } | { refused: "issue_not_tracked" },
): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  const { attached: _a, refused: _r, ...rest } = record;
  return { ...entry, sessions: { ...entry.sessions, [session]: { ...rest, ...state } } };
}

/** The name the session's set is settled for: the one it was last moved to, else its branch label. */
export const wantedSetOf = (record: SessionSet): string => record.wanted ?? record.label;

/**
 * The entry with the session's choice replaced. An empty choice is kept as `{}`, which asks for the branch's own
 * name and ticket again; `null` takes the choice away.
 */
export function withSessionChoice(
  entry: SessionRootEntry,
  session: string,
  choice: FolderChoice | null,
): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  const { choice: _old, ...rest } = record;
  return { ...entry, sessions: { ...entry.sessions, [session]: choice ? { ...rest, choice } : rest } };
}

/** The entry with `owner` as the owner of the session's set. */
export function withSessionOwner(entry: SessionRootEntry, session: string, owner: Named): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  return { ...entry, sessions: { ...entry.sessions, [session]: { ...record, owner } } };
}

/** The entry with `agent` as the writer agent of the session's set (null: none). */
export function withSessionWriterAgent(
  entry: SessionRootEntry,
  session: string,
  agent: Named | null,
): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  return { ...entry, sessions: { ...entry.sessions, [session]: { ...record, writerAgent: agent } } };
}

/**
 * The entry with the session's suggestion made: the name and issue its set is asked to have, stored as its choice
 * (`isSuggested`, so status doesn't call them chosen), as the label the set is settled for, and as its issue.
 */
export function withSessionSuggestion(
  entry: SessionRootEntry,
  session: string,
  suggestion: { name: string; issue: string | null },
): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  const choice: FolderChoice = {
    set: suggestion.name,
    issue: suggestion.issue === null ? "none" : { ref: suggestion.issue },
    isSuggested: true,
  };
  const next: SessionSet = { ...record, label: suggestion.name, issue: suggestion.issue, choice };
  return { ...entry, sessions: { ...entry.sessions, [session]: next } };
}

/** The ticket the session's set should be on: the chosen one ("none": no ticket), else the branch's. */
export function ticketWantedOf(record: SessionSet): string | null {
  const chosen = record.choice?.issue;
  if (chosen === "none") return null;
  if (chosen) return chosen.ref;
  return record.branchIssue !== undefined ? record.branchIssue : record.issue;
}

/**
 * The entry with the session's set moved to `set`: its id and name, and the name it was moved for. The documents keep
 * their owner (`set.owner` when the old set's record was already forgotten), and the set is not on the ticket yet.
 */
export function withSessionMoved(
  entry: SessionRootEntry,
  session: string,
  set: { id: string; name: string; wanted: string; owner?: Named; writerAgent?: Named | null },
): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  const { attached: _a, refused: _r, ...rest } = record;
  const owner = set.owner ?? record.owner;
  const writerAgent = set.writerAgent !== undefined ? set.writerAgent : record.writerAgent;
  const moved: SessionSet = {
    ...rest,
    setId: set.id,
    name: set.name,
    wanted: set.wanted,
    ...(owner ? { owner } : {}),
    ...(writerAgent ? { writerAgent } : {}),
  };
  return { ...entry, sessions: { ...entry.sessions, [session]: moved } };
}

/** The entry with the session's files in `setIds` now in those sets (null: in none), and those in `locks` marked locked. */
export function withSessionFileSets(
  entry: SessionRootEntry,
  setIds: Record<string, string | null>,
  locks: Record<string, LockState>,
): SessionRootEntry {
  const files = { ...entry.files };
  for (const [rel, setId] of Object.entries(setIds)) {
    const file = files[rel];
    if (file) files[rel] = { ...file, setId };
  }
  for (const [rel, locked] of Object.entries(locks)) {
    const file = files[rel];
    if (file) files[rel] = { ...file, locked };
  }
  return { ...entry, files };
}

/** The entry with the session's ticket changed to `ref` (null: none), not attached yet and not refused. */
export function withSessionTicket(entry: SessionRootEntry, session: string, ref: string | null): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  const { attached: _a, refused: _r, ...rest } = record;
  const branchIssue = record.branchIssue !== undefined ? record.branchIssue : record.issue;
  return { ...entry, sessions: { ...entry.sessions, [session]: { ...rest, issue: ref, branchIssue } } };
}

/** The entry with a line waiting for the session's Claude. */
export function withSessionNotice(entry: SessionRootEntry, session: string, notice: string): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record) return entry;
  const notices = [...(record.notices ?? []), notice];
  return { ...entry, sessions: { ...entry.sessions, [session]: { ...record, notices } } };
}

/** The entry with the first `count` of the session's waiting lines taken (lines added meanwhile stay). */
export function withoutSessionNotices(entry: SessionRootEntry, session: string, count: number): SessionRootEntry {
  const record = entry.sessions[session];
  if (!record?.notices?.length) return entry;
  const { notices, ...rest } = record;
  const left = notices.slice(count);
  return { ...entry, sessions: { ...entry.sessions, [session]: left.length ? { ...rest, notices: left } : rest } };
}

/** The entry with any session's set `setId` forgotten: Wardby deleted it once emptied. */
export function withoutSessionSet(entry: SessionRootEntry, setId: string): SessionRootEntry {
  if (!Object.values(entry.sessions).some((record) => record.setId === setId)) return entry;
  const sessions: Record<string, SessionSet> = {};
  for (const [id, record] of Object.entries(entry.sessions)) {
    if (record.setId === setId) {
      const { owner: _o, writerAgent: _g, wanted: _w, ...rest } = record;
      sessions[id] = { ...rest, setId: null, name: null };
    } else sessions[id] = record;
  }
  return { ...entry, sessions };
}

/**
 * The entry without sessions that hold no file and no claim and last claimed more than SESSION_PRUNE_MS before
 * `now`; unchanged when none is that old.
 */
export function withoutStaleSessions(entry: SessionRootEntry, now: number): SessionRootEntry {
  const holding = new Set([...Object.values(entry.files).map((f) => f.session), ...Object.values(entry.claims)]);
  const stale = Object.entries(entry.sessions).filter(
    ([id, record]) => !holding.has(id) && !record.notices?.length && now - record.lastAt > SESSION_PRUNE_MS,
  );
  if (stale.length === 0) return entry;
  const sessions = { ...entry.sessions };
  for (const [id] of stale) delete sessions[id];
  return { ...entry, sessions };
}

/** The suffix index a session's first set starts at: past the highest one an earlier session of its label used. */
export function firstSuffix(entry: SessionRootEntry, label: string): number {
  const used = entry.suffixes[label];
  return used === undefined ? 0 : used + 1;
}

/** Each Markdown file of the by-session roots by absolute path, with its size and modification time. */
export type Snapshot = ReadonlyMap<string, { size: number; mtimeMs: number }>;

/**
 * The files a command made or changed, from a snapshot taken just before it and one just after: new paths, and
 * paths whose size or modification time moved. A file the command deleted isn't one.
 */
export function changedFiles(before: Snapshot, after: Snapshot): string[] {
  const out: string[] = [];
  for (const [path, now] of after) {
    const was = before.get(path);
    if (!was || was.size !== now.size || was.mtimeMs !== now.mtimeMs) out.push(path);
  }
  return out;
}
