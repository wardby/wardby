// The sync of workspace Markdown to Wardby documents (TDD "Sync workspace Markdown docs to Wardby documents").
// It gets its engine calls as values (SyncDeps), so plugin tests drive it through the kit's stubs. It logs
// nothing, and what it stores, toasts and tells Claude is built from paths, names, numbers and codes only.
import type { EngineInterface } from "claude-code";

import { Backoff, Batcher } from "./batch.ts";
import { choiceKey, NO_DEFAULTS, readFolderChoice, YOU, type Defaults, type FolderChoice } from "./choice.ts";
import {
  fallbackName,
  MAX_FILE_CHARS,
  MAX_TOTAL_CHARS,
  readSuggestion,
  wantedIssue,
  type SetFile,
  type WantedIssue,
} from "./folder-config.ts";
import {
  bumped,
  dirtyKey,
  dirtySince,
  holderOf,
  leaseKey,
  readDirty,
  releaseLease,
  stepLease,
  type DirtyMark,
} from "./lease.ts";
import { linkedPaths, localForm, publishForm, relativeLink, type LinkTarget, type PublishForm } from "./links.ts";
import {
  archivedNotice,
  AUTO_MODE_TOAST,
  configIgnoredToast,
  conflictNotice,
  conflictToast,
  defaultRefusedToast,
  ownerRefusedToast,
  writerAgentNotLinkedToast,
  writerAgentRemovedToast,
  writerAgentRefusedToast,
  deadLinksNotice,
  issueNotTrackedToast,
  keepsNameToast,
  keptOnRenameToast,
  leftBehindToast,
  lockedToast,
  MAX_CONFLICT_LINKS,
  mergedNotice,
  movedLockedToast,
  movedNotice,
  newSetNotice,
  newSetToast,
  noLeaderNotice,
  noSessionSetToast,
  noSetNameToast,
  notSyncedNotice,
  serverWaitNotice,
  OLD_ENGINE_TOAST,
  offNotice,
  overLimitToast,
  pulledNotice,
  renamedNotice,
  sessionSuffixNotice,
  setNameTakenToast,
  statusText,
  SYNC_STATUS_OFF_TEXT,
  syncedNotice,
  tooLargeToast,
  unarchivedNotice,
  unreachableToast,
  type FileStatus,
  type FolderStatus,
  type NotSyncedReason,
} from "./messages.ts";
import {
  errorCode,
  isNeutralised,
  RemoteError,
  remoteOf,
  type CreatedDocument,
  type JoinedSet,
  type ListedDocument,
  type Remote,
} from "./remote.ts";
import { pairRenames } from "./rename.ts";
import type { SetFolder } from "./setup.ts";
import type { SyncRoot } from "./roots.ts";
import {
  changedFiles,
  emptySessionRoot,
  firstSuffix,
  isSessionRoot,
  isSessionRootKey,
  MAX_SESSION_SET_TRIES,
  readSessionRoot,
  sessionRootKey,
  withClaim,
  withEntryFile,
  withoutClaims,
  withoutSessionNotices,
  withoutSessionSet,
  withoutStaleSessions,
  withSessionFile,
  ticketWantedOf,
  withSessionChoice,
  withSessionFileSets,
  withSessionIssue,
  withSessionMoved,
  withSessionTicket,
  wantedSetOf,
  withSessionNotice,
  withSessionServer,
  withSessionSet,
  withSessionSuggestion,
  withSessionOwner,
  withSessionWriterAgent,
  type SessionRootEntry,
  type Snapshot,
} from "./session-sets.ts";
import {
  FOLDER_CONFIG,
  foldersToStart,
  isTooLarge,
  isTooLargeBySize,
  listingVerdict,
  MAX_SET_SUFFIX,
  overLimits,
  relativeTo,
  resolvePath,
  scanVerdict,
  suffixedName,
  titleFor,
  type OverLimits,
  type PathVerdict,
  type ScannedFolder,
} from "./paths.ts";
import {
  emptyFolder,
  folderKey,
  fromCreate,
  fromPublish,
  fromPull,
  GONE_PRUNE_MS,
  isMerge,
  lockOf,
  readFolder,
  Unsaved,
  updateEntry,
  withArchived,
  withConflict,
  withFile,
  withFileAgents,
  withFileSets,
  withFolderSet,
  withGone,
  withIssue,
  withLocked,
  withoutArchived,
  withoutFile,
  withoutGone,
  withoutLock,
  withPendingLinks,
  withRenamed,
  withSeen,
  withSetOwner,
  withSetServer,
  isUnmade,
  withSetWriterAgent,
  type FileEntry,
  type Conflict,
  type FileFacts,
  type SentFacts,
  type FolderEntry,
  type HasFiles,
  type IssueState,
  type LockState,
  type VersionedStore,
} from "./state.ts";
import { readSwitch, switchKey, workspaceOf, type Named } from "./switch.ts";

/** A call of `tool` on the MCP server `server` (as /mcp names it): parseResult over $.mcp.call. */
export type ServerCall = (server: string, tool: string, args: Record<string, unknown>) => Promise<unknown>;

export type SyncDeps = {
  /**
   * register.tsx's: parseResult over $.mcp.call. Each set's calls go to the server the set is on, never to whichever
   * server the runs pane shows.
   */
  call: ServerCall;
  fs: {
    read: (path: string) => Promise<unknown>;
    stat: (path: string) => ReturnType<EngineInterface["fs"]["stat"]>;
    /** $.fs.write with { ifVersion }: writes only while the file stands at that version. */
    write: (path: string, text: string, options: { ifVersion: number }) => Promise<{ isSet: boolean }>;
    /** $.fs.list: a folder's entries, with each file's size and modification time. */
    list: (path: string) => Promise<readonly ListingEntry[]>;
  };
  /**
   * $.store: versioned reads and writes, its keys (to find the sets this workspace knows and the task folders it
   * followed), and a conditional delete (to drop a folder gone for 30 days; without it the entry stays).
   */
  store: VersionedStore & {
    keys: () => Promise<string[]>;
    delete?: (key: string, options: { ifVersion: number }) => Promise<unknown>;
  };
  clock: {
    now: () => Promise<number>;
    after: (ms: number, fn: () => void) => { cancel: () => void };
  };
  /** The session's project root ($.session.root()); roots are relative to it. */
  workspace: string;
  roots: SyncRoot[];
  toast: (text: string) => void;
  /**
   * Whether `server` has document sets (an add_to_set tool, TDD D7). Asked before a file's sync call, so a server
   * that joins after session start still syncs; it toasts once when the answer is no.
   */
  hasSetTools: (server: string) => Promise<boolean>;
  /**
   * Whether `server`'s tools are listed yet: a connector may connect after session start. Until it is, the start
   * sweep waits, /wardby-sync says so, and the files of its sets wait. Absent: always up.
   */
  isServerUp?: (server: string) => Promise<boolean>;
  /**
   * The server this folder's runs pane uses (its choice, else the fallback, R14): what /wardby-sync on offers first,
   * and what a workspace turned on before servers were recorded takes, once.
   */
  folderServer: () => Promise<string>;
  /**
   * How `server` is shown to the person (`name (short id)`), and the line naming the other Wardby servers connected
   * (null: none); null when no Wardby server is connected at all (they may still be connecting). Absent: the name.
   */
  describeServer?: (server: string) => Promise<{ name: string; hint: string | null } | null>;
  /** This session's id ($.session.id()): who holds a sync root's lease (TDD D9). */
  session: string;
  /**
   * Whether this session may lead now: something draws it ($.session.surfaces() isn't empty). Asked at every
   * lease step, as surfaces attach and detach during a session. A plain `claude -p` or SDK run with nothing
   * attached never leads: it may end mid-sync, and nobody is there to merge a conflict. It hands its changes over.
   */
  canLead: () => Promise<boolean>;
  /**
   * One small-model call over the files of a set about to start: the model's JSON reply (parsed or as text), or
   * null when it didn't answer, was cut short or timed out. What comes back is read by suggest.ts, never trusted.
   */
  suggestSet: (files: SetFile[]) => Promise<unknown>;
  /**
   * What the plugin's two options (Default owner, Default writer agent) come to on `server`: asked when sync starts
   * a set there. It rejects when Wardby couldn't be asked (the set is then the person's, with no writer agent, and the
   * next new set asks again).
   */
  defaults: (server: string) => Promise<Defaults>;
  /** The two options as the person typed them (empty: none): /wardby-sync status shows them, asking Wardby nothing. */
  optionNames: () => { owner: string; writerAgent: string };
};

/** One entry of a $.fs.list. */
export type ListingEntry = { name: string; kind: string; size: number; mtimeMs: number; isLink: boolean };

/**
 * When the newest of `files` last changed, in ms: the later of its document's `syncedAt` (Wardby's time, known after a
 * sweep) and the file's own modification time at its last sync (known after any write); 0 when neither is.
 */
const latestChange = (files: Iterable<{ syncedAt?: string; mtimeMs?: number }>): number => {
  let latest = 0;
  for (const file of files) {
    const synced = file.syncedAt === undefined ? Number.NaN : Date.parse(file.syncedAt);
    latest = Math.max(latest, Number.isNaN(synced) ? 0 : synced, file.mtimeMs ?? 0);
  }
  return latest;
};

export type { SetFolder };

export type DocSync = {
  /**
   * After Claude's Write or Edit of `path` (absolute): syncs it; resolves the context lines for Claude. A `.md` file in a task folder with no entry starts the
   * folder (TDD D17): its entry is stored, and the leader then syncs the folder's other files too. While the
   * workspace is off, the path is only remembered for this session's /wardby-sync on, and the first such write
   * this session tells Claude sync is off (D18).
   */
  afterWrite(path: string): Promise<string[]>;
  /**
   * Before Claude's Read of `path` (absolute): a synced file that Wardby changed gets Wardby's text first, or
   * Claude hears of the conflict; resolves the context lines for Claude.
   */
  beforeRead(path: string): Promise<string[]>;
  /**
   * Before Claude's Bash call: the Markdown under every root, by size and time (listings only), so that afterBash
   * can tell which files the command wrote. Undefined when it didn't look: the workspace is off, or a listing
   * failed (afterBash then starts and claims nothing).
   */
  beforeBash(): Promise<Snapshot | undefined>;
  /**
   * After Claude's Bash call: the files new or changed since `before` start their task folders (TDD D17) or are
   * claimed by this session in a by-session root (D11); then every followed, claimed or new file of the started
   * folders and by-session roots whose size or time changed syncs (rapid saves of one file batched); resolves the
   * context lines for Claude.
   */
  afterBash(before?: Snapshot): Promise<string[]>;
  /**
   * /wardby-sync on (TDD D16, D19): starts the task folders of this session's writes made while off, or claims them
   * in their by-session roots (D18); turns the workspace's switch on to `server` (keeping when it was first turned
   * on, and the server it already records), leads if this session may, and syncs everything under the roots, asking
   * Wardby which documents changed and pulling their newer versions; resolves the context lines. A session that
   * doesn't lead asks the leader to sync.
   */
  turnOn(server?: string): Promise<string[]>;
  /**
   * The server the workspace's new sets go to: as its switch records it (`isRecorded`), else this folder's server.
   * Writes nothing.
   */
  server(): Promise<{ server: string; isRecorded: boolean }>;
  /**
   * /wardby-sync off: deletes the workspace's switch, lets go of this session's leases and drops the saves waiting
   * for their batch or for an outage to end. Wardby is left as it is. False when the switch is still on after it (the
   * store stayed busy, or couldn't be read): then nothing else changes.
   */
  turnOff(): Promise<boolean>;
  /** Whether the workspace's switch is on, as the store holds it now: for /wardby-sync's usage text. */
  isOn(): Promise<boolean>;
  /** The task folders that have a set, and this session's by-session sets (those the settings question can change). */
  folders(): Promise<SetFolder[]>;
  /**
   * How many documents of the task folder `folder`'s set (or of `session`'s by-session set in the root `folder`)
   * Wardby holds locked (approved, rejected or archived), and in which states: such a set keeps its name.
   */
  locked(folder: string, session?: string): Promise<{ count: number; states: LockState[]; archivedOnly?: boolean }>;
  /**
   * The settings question changed the choice of the task folder `folder` (absolute), or of the by-session set of
   * `session` in the root `folder`: its set name and ticket apply now, by the root's leader, or at the leader's
   * next tick when another session leads; resolves the context lines.
   */
  applyChoice(folder: string, session?: string): Promise<string[]>;
  /**
   * What the small model suggests for the set of the task folder `folder` (or of `session`'s by-session set in the
   * root `folder`), from its files as they are now: a name (null when none came) and an issue found in the files.
   * One model call; a failed call is no suggestion.
   */
  suggest(folder: string, session?: string): Promise<{ name: string | null; issue: { ref: string } | null }>;
  /**
   * The writer agent of a set's documents: the set's own (null: none), and whether the documents differ among
   * themselves. Read from Wardby's listing, and from what sync last linked for a document the listing leaves out.
   */
  writerAgents(folder: string, session?: string): Promise<{ set: Named | null; isMixed: boolean }>;
  /** At the end of a turn: publishes the saves still batched; their lines come with the next tool call. */
  flush(): Promise<void>;
  /**
   * The /wardby-sync text: each file under the roots, its state and link, or why it doesn't sync; and the lines for
   * Claude it hands over (the notices waiting for a tool call, and each conflict no Claude has been told of yet).
   */
  status(): Promise<{ text: string; lines: string[] }>;
  /**
   * At session start: drops the switches of workspaces that are gone (deleted worktrees); then, in a workspace
   * that is on, takes the leases of the roots no session leads; a root taken is swept in the background, Wardby
   * asked too. Resolves once the leases were tried.
   */
  start(): Promise<void>;
  /** The lines of jobs that finished after their hook stopped waiting; each is handed out once. */
  takeNotices(): string[];
  /**
   * Every TICK_MS: reads the workspace's switch (off: lets go of the leases), renews this session's leases, takes
   * a free one, and as a leader sweeps the roots another session marked dirty (TDD D9, D16). A follower's Claude
   * hears, with its next tool call, which of its writes the leader has synced since.
   */
  tick(): Promise<void>;
  /**
   * Every POLL_MS, between ticks: as a leader, sweeps the roots another session marked dirty, so a follower's
   * write syncs within about a second and the follower's wait for it mostly ends with its line. Store reads only
   * until a mark moved.
   */
  poll(): Promise<void>;
  /** At session end: lets go of this session's leases, so another session takes them on its next tick. */
  release(): Promise<void>;
};

/** The longest a hook waits for its own job; past it the job's lines come with a later tool call. */
const HOOK_WAIT_MS = 5_000;
/** How often a follower's write looks in the store for the leader's sync of it, while it waits. */
const AWAIT_POLL_MS = 250;
/** How long a follower keeps waiting to hear that the leader synced its write, before letting it go. */
const AWAIT_MS = 10 * 60_000;
/** How often the start sweep looks again for a server that isn't connected yet, and for how long in all. */
const START_RETRY_MS = 5_000;
const START_GIVE_UP_MS = 120_000;

/** A Read within this long of the file's last check by a Read asks Wardby nothing, unless the file changed. */
const READ_RECHECK_MS = 10_000;

/**
 * What started a sync of a file: Claude's write of it (or a sweep for local changes), Claude about to read it, or
 * a sweep that asks Wardby too (`check`, with the person's documents as list_documents gave them). `batch`: a
 * change within BATCH_MS of the file's last version waits for the batch instead of publishing now.
 */
type Trigger = {
  kind: "write" | "read" | "check";
  isLate: boolean;
  batch?: boolean;
  listed?: ReadonlyMap<string, ListedDocument>;
  /**
   * A leader's sweep for changes another session handed over: its lines reach no Claude, so a conflict it finds
   * is stored untold, for whichever Claude touches the file next.
   */
  isQuiet?: boolean;
  /** A sweep of whole folders, not a Read or save of one file: it tells a conflict only once (see `conflict`). */
  isSweep?: boolean;
};
const TIMED_OUT = Symbol("timed out");

/** The most documents one add_to_set call takes (the server's MAX_SET_JOIN). */
const MAX_SET_JOIN = 50;
/** add_to_set refusals that are about the set, not the documents: another name is tried. */
const SET_REFUSED = new Set([
  "document_set_approved",
  "document_set_owner_mismatch",
  "document_set_plan",
  "document_set_router_conflict",
]);

/** The store key an earlier build kept the last owner and router answer under: deleted when sync is turned on. */
const OLD_LAST_CHOICE_KEY = "docsync/v1/last-choice";

/** What the store holds per set owner: a task folder's entry, or a by-session root's. */
type StoreEntry = FolderEntry | SessionRootEntry;

/** The name a task folder's entry asks for its set; a by-session root's asks for none. */
const wantedOf = (entry: StoreEntry): string => (isSessionRoot(entry) ? "" : entry.set.wanted);

/** A Claude Code whose $.store has no versions (isVersioned, ifVersion): the sync can't keep its map safely. */
class StoreUnversioned extends Error {}

/** SHA-256 of the text, first 128 bits, base64url: enough to tell versions apart, short in the store. */
async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const bytes = [...new Uint8Array(digest).slice(0, 16)];
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function createDocSync(deps: SyncDeps): DocSync {
  // Wardby unreachable: no call until the wait is over; any answer ends the outage (TDD "failures retry").
  const backoff = new Backoff();
  const call = async (server: string, tool: string, args: Record<string, unknown>): Promise<unknown> => {
    const now = await deps.clock.now();
    if (backoff.isWaiting(now)) throw new RemoteError("unreachable");
    try {
      const reply = await deps.call(server, tool, args);
      backoff.reached();
      return reply;
    } catch (error) {
      const code = errorCode(tool, error);
      if (code === "unreachable") backoff.failed(now);
      // Auto mode refused it before it left Claude Code: Wardby wasn't asked, so an outage goes on.
      else if (code !== "refused_by_auto_mode") backoff.reached();
      throw error;
    }
  };
  // Each server's calls, made once: a set's calls go to the server its documents are on.
  const remotes = new Map<string, Remote>();
  function remoteOn(server: string): Remote {
    let made = remotes.get(server);
    if (!made) {
      made = remoteOf((tool, args) => call(server, tool, args));
      remotes.set(server, made);
    }
    return made;
  }
  // The held saves that are another session's (a leader's quiet sweep held them): their publish is told to no Claude.
  const quietHeld = new Set<string>();
  // Saves of a file within 15 s of its last version wait, and publish as one (TDD D5), another session's too.
  const batcher = new Batcher(
    (ms, fn) => deps.clock.after(ms, fn),
    (path) => void syncHeld(path).then((lines) => notices.push(...lines)),
  );
  // The code of each file's last failed sync this session (absolute path), for /wardby-sync.
  const lastCode = new Map<string, string>();
  // Each document's page as Wardby last gave it, for /wardby-sync.
  const pages = new Map<string, string>();
  let isToldOverLimit = false;
  const unsaved = new Unsaved<StoreEntry>();
  const notices: string[] = [];
  /**
   * Conflict notices made but not yet given to a Claude, by their text: the conflict each is about, recorded as told
   * once the notice goes out (`delivered`).
   */
  const untoldLines = new Map<
    string,
    {
      owner: string;
      key: string;
      wanted: string;
      rel: string;
      documentId: string;
      wardbyNumber: number;
      localHash: string;
    }
  >();
  // Files already toasted as too large this session: one toast each.
  const toldTooLarge = new Set<string>();
  // Set once this Claude Code's store turned out to have no versions: sync stays off, after one toast.
  let isStoreUnversioned = false;

  // One promise chain per owner (a task folder): its jobs run in order, other folders' alongside.
  const queues = new Map<string, Promise<unknown>>();
  function enqueue<T>(owner: string, job: () => Promise<T>): Promise<T> {
    const run = (queues.get(owner) ?? Promise.resolve()).then(job, job);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    queues.set(owner, settled);
    // A finished queue is dropped, unless a later job has joined it since.
    void settled.then(() => {
      if (queues.get(owner) === settled) queues.delete(owner);
    });
    return run;
  }

  /** The job's lines, if it finishes within HOOK_WAIT_MS; else none now, and its lines become notices. */
  async function within(job: Promise<string[]>, trigger: Trigger): Promise<string[]> {
    let fire: () => void = () => {};
    const timedOut = new Promise<typeof TIMED_OUT>((resolve) => (fire = () => resolve(TIMED_OUT)));
    const timer = deps.clock.after(HOOK_WAIT_MS, () => fire());
    const done = await Promise.race([job, timedOut]);
    if (done !== TIMED_OUT) {
      timer.cancel();
      return done;
    }
    // The tool goes ahead: a pull that lands later asks Claude to read the file again.
    trigger.isLate = true;
    void job.then((lines) => notices.push(...lines));
    return [];
  }

  // The sync roots this session leads (absolute paths), by the lease each holds in the store (TDD D9). Only a
  // leader calls Wardby for a root; the others hand their changes over through its dirty mark.
  const leading = new Set<string>();
  // Each led root's dirty count as of this session's last sweep of it.
  const seenDirty = new Map<string, number>();
  // Set at session end: this session leads nothing more.
  let isReleased = false;
  // Told once this session: nobody syncs this workspace now, so a write waits for a session that can lead.
  let isToldNoLeader = false;
  // Told once this session: auto mode refuses the sync's Wardby calls.
  let isToldAutoMode = false;
  // Whether the workspace's switch was on at this session's last lease step (TDD D16). Off: no lease, no listing
  // and no Wardby call. Every trigger steps the lease first, so only beforeBash reads it up to a tick old.
  let isOnNow = false;
  // Whether this session could lead at its last lease step: the workspace is on, and something drew it.
  let canLeadNow = false;
  // The start sweep the last lease step began, having taken a lease: /wardby-sync on waits for it instead of
  // sweeping a second time.
  let takenSweep: Promise<void> | null = null;
  // Whether the store answered the switch's last read with a version: one without versions reads as off, for that
  // reason, and a write then gets no off note (TDD D18).
  let hasVersions = true;
  // The server the workspace's switch recorded at its last read; null when it records none (or is off).
  let switchServer: string | null = null;
  // Paths this session wrote under a root while the workspace was off (TDD D18), in memory only: its own
  // /wardby-sync on starts their task folders or claims them. Another session's on doesn't see them.
  const wroteWhileOff = new Set<string>();
  // Told once this session: the workspace is off, so its writes stay local until the person turns sync on.
  let isToldOff = false;
  const workspaceKey = switchKey(deps.workspace);
  const rootPath = (root: SyncRoot): string => resolvePath(deps.workspace, root.path);
  const leads = (root: SyncRoot): boolean => leading.has(rootPath(root));
  // The by-session roots (absolute paths).
  const sessionRoots = deps.roots.filter((root) => root.group === "session").map(rootPath);

  // One lease step at a time: a trigger and a tick that meet share it.
  let stepping: Promise<void> | null = null;
  /** Renews this session's leases and takes free ones (a session that may lead); first thing in every trigger. */
  function lead(): Promise<void> {
    stepping ??= stepLeases().finally(() => {
      stepping = null;
    });
    return stepping;
  }

  /** A new lease step, after any step under way: one that read the switch before it changed doesn't count. */
  async function leadAfresh(): Promise<void> {
    await stepping?.catch(() => {});
    await lead();
  }

  /** Whether the workspace's switch is on, as the store holds it now. */
  async function readOn(): Promise<boolean> {
    const held: unknown = await deps.store.get(workspaceKey, { isVersioned: true });
    // A store without versions reads as off; /wardby-sync on says why.
    hasVersions =
      typeof held === "object" && held !== null && typeof (held as { version?: unknown }).version === "number";
    const read = typeof held === "object" && held !== null ? readSwitch((held as { value?: unknown }).value) : null;
    switchServer = read?.server ?? null;
    return read !== null;
  }

  /**
   * The server the workspace's new sets go to (R6): the one its switch records. A workspace turned on before servers
   * were recorded takes this folder's server, written to its switch once that server is connected (so a server still
   * connecting at session start isn't written in its place).
   */
  async function workspaceServer(): Promise<string> {
    if (switchServer !== null) return switchServer;
    const server = await deps.folderServer();
    if (!isOnNow || !(await isServerUp(server))) return server;
    const written = await updateEntry<unknown>(
      deps.store,
      workspaceKey,
      () => null,
      (stored) => {
        const held = readSwitch(stored);
        return held ? { at: held.at, server: held.server ?? server } : stored;
      },
    ).catch(() => null);
    switchServer = readSwitch(written)?.server ?? null;
    return switchServer ?? server;
  }

  /**
   * The server a task folder's set is on: the one it records once anything of it is made; else (no entry, an entry
   * from before servers were recorded, or nothing made yet) the server the workspace's new sets go to.
   */
  async function setServerOf(entry: FolderEntry | null): Promise<string> {
    return entry?.set.server !== undefined && !isUnmade(entry) ? entry.set.server : await workspaceServer();
  }

  /** Whether `server`'s tools are listed (a connector may connect after the start). */
  const isServerUp = async (server: string): Promise<boolean> =>
    deps.isServerUp ? deps.isServerUp(server).catch(() => false) : true;

  // Servers whose sets were told to wait this session, while they weren't connected: one notice each.
  const toldWaiting = new Set<string>();

  /**
   * Whether calls to `server` can go out now: its tools are listed and it has document sets. A server that isn't
   * connected while another Wardby server is gets one notice for Claude per session, with the other servers named
   * (R10); one still connecting with no Wardby server up yet waits quietly. `path`, when given, waits for it.
   */
  async function isReady(server: string, path?: string): Promise<boolean> {
    if (!(await isServerUp(server))) {
      if (path !== undefined) {
        lastCode.set(path, "server_not_connected");
        backoff.waiting.add(path);
      }
      if (!toldWaiting.has(server)) {
        const shown = deps.describeServer
          ? await deps.describeServer(server).catch(() => null)
          : { name: server, hint: null };
        if (shown) {
          toldWaiting.add(server);
          notices.push(serverWaitNotice(shown.name, shown.hint));
        }
      }
      return false;
    }
    return deps.hasSetTools(server);
  }

  /** How a server is shown to the person: `name (short id)`, or its name. */
  const serverShown = async (server: string): Promise<string> =>
    (deps.describeServer ? await deps.describeServer(server).catch(() => null) : null)?.name ?? server;

  /** Lets go of every lease this session holds. */
  async function releaseAll(): Promise<void> {
    const held = [...leading];
    leading.clear();
    for (const abs of held) await releaseLease(deps.store, leaseKey(abs), deps.session).catch(() => {});
  }

  /**
   * Off: the saves waiting for their batch or for an outage to end are dropped, so nothing publishes after it.
   * The files keep their changes, which sync by size and time once the workspace is on again.
   */
  function dropHeld(): void {
    for (const path of batcher.held()) batcher.drop(path);
    quietHeld.clear();
    backoff.waiting.clear();
  }

  async function stepLeases(): Promise<void> {
    if (isReleased) return;
    // The store busy: as at the last step.
    isOnNow = await readOn().catch(() => isOnNow);
    canLeadNow = isOnNow && (await deps.canLead().catch(() => false));
    if (!canLeadNow) {
      // Turned off, or nothing draws this session any more (its last surface detached): it lets go of its leases
      // at once, so a session someone is at takes them on its next tick, instead of waiting for them to run out.
      if (!isOnNow) dropHeld();
      await releaseAll();
      return;
    }
    const now = await deps.clock.now();
    let isTaken = false;
    for (const root of deps.roots) {
      const abs = rootPath(root);
      try {
        const { isLeader } = await stepLease(deps.store, leaseKey(abs), deps.session, now, true);
        if (!isLeader) {
          leading.delete(abs);
          continue;
        }
        if (leading.has(abs)) continue;
        // Taken now: what followers marked so far is in the sweep that follows.
        const mark = await deps.store.get(dirtyKey(abs), { isVersioned: true });
        seenDirty.set(abs, readDirty(mark.value).count);
        leading.add(abs);
        isTaken = true;
      } catch {
        // The store was busy: the next tick tries again. A store without versions shows at the first sync.
      }
    }
    // A session new to the lead sweeps as at session start: edits made meanwhile, a set move or a batch left half
    // done by the session before, and Wardby's newer versions.
    if (isTaken) takenSweep = startSweep().catch(() => {});
  }

  /**
   * Turns the workspace's switch on (keeping when it was first turned on). Resolves whether it is on after it. The
   * last owner and router answer an earlier build kept is deleted, if it is there.
   */
  async function setSwitch(server: string | undefined): Promise<boolean> {
    const held: unknown = await deps.store.get(workspaceKey, { isVersioned: true });
    if (typeof held !== "object" || held === null || typeof (held as { version?: unknown }).version !== "number") {
      throw new StoreUnversioned();
    }
    const at = readSwitch((held as { value: unknown }).value)?.at ?? (await deps.clock.now());
    const fallback = server ?? (await deps.folderServer());
    const set = await updateEntry<unknown>(
      deps.store,
      workspaceKey,
      () => null,
      // A workspace already on keeps its server: new sets there go where its others went.
      (current) => {
        const was = readSwitch(current);
        return { at: was?.at ?? at, server: was?.server ?? fallback };
      },
    );
    switchServer = readSwitch(set)?.server ?? switchServer;
    await dropOldLastChoice().catch(() => {});
    return set !== null;
  }

  /** Deletes the owner and router answer an earlier build kept (no longer read). */
  async function dropOldLastChoice(): Promise<void> {
    if (!deps.store.delete) return;
    const held = await deps.store.get(OLD_LAST_CHOICE_KEY, { isVersioned: true });
    if (held.value !== undefined) await deps.store.delete(OLD_LAST_CHOICE_KEY, { ifVersion: held.version });
  }

  /** Turns the workspace's switch off: deleted at the version read, read again if another session changed it. */
  async function deleteSwitch(): Promise<void> {
    for (let i = 0; i < 5; i++) {
      const held = await deps.store.get(workspaceKey, { isVersioned: true });
      if (readSwitch(held.value) === null) return;
      if (deps.store.delete) await deps.store.delete(workspaceKey, { ifVersion: held.version });
      else await deps.store.set(workspaceKey, null, { ifVersion: held.version });
    }
  }

  /**
   * At session start: the switch of each workspace whose folder is gone (a deleted worktree) is deleted, so a
   * worktree made again at that path starts off. A folder that can't be looked at (another machine, no access)
   * keeps its switch: only "not found" counts as gone. Other keys of a gone workspace stay, as before.
   */
  async function pruneSwitches(): Promise<void> {
    if (!deps.store.delete) return;
    for (const key of await deps.store.keys()) {
      const workspace = workspaceOf(key);
      if (workspace === null) continue;
      const isGone = await deps.fs.stat(workspace).then(
        () => false,
        (error: unknown) => error instanceof Error && /\bENOENT\b/.test(error.message),
      );
      if (!isGone) continue;
      const held = await deps.store.get(key, { isVersioned: true });
      if (held.value !== undefined) await deps.store.delete(key, { ifVersion: held.version });
    }
  }

  /** Who leads the root now; null when nobody does. */
  async function holder(root: SyncRoot): Promise<string | null> {
    const now = await deps.clock.now();
    return holderOf(deps.store, leaseKey(rootPath(root)), now).catch(() => null);
  }

  /** A follower's change under the root, handed to the leader: its next tick sweeps (and asks Wardby, `remote`). */
  async function handOver(root: SyncRoot, remote: boolean): Promise<void> {
    const empty = (): DirtyMark => ({ count: 0, remoteAt: 0 });
    await updateEntry<DirtyMark>(deps.store, dirtyKey(rootPath(root)), empty, (mark) =>
      bumped(readDirty(mark), remote),
    );
  }

  /** A stored value read as the entry `key` holds: a by-session root's, or a task folder's. */
  const readEntry = (key: string, value: unknown): StoreEntry | null =>
    isSessionRootKey(key) ? readSessionRoot(value) : readFolder(value);
  const emptyEntry = (key: string, wanted: string): StoreEntry =>
    isSessionRootKey(key) ? emptySessionRoot() : emptyFolder(wanted);

  /** The entry at `key` as stored, with the changes not yet saved applied; null when there is none. */
  async function entryAt(key: string, wanted: string): Promise<StoreEntry | null> {
    const held: unknown = await deps.store.get(key, { isVersioned: true });
    if (typeof held !== "object" || held === null || typeof (held as { version?: unknown }).version !== "number") {
      throw new StoreUnversioned();
    }
    const stored = readEntry(key, (held as { value: unknown }).value);
    const pending = unsaved.pending(key);
    return pending ? pending(stored ?? emptyEntry(key, wanted)) : stored;
  }

  /** The folder's entry as stored, with the changes not yet saved applied; null when there is none. */
  async function current(key: string, wanted: string): Promise<FolderEntry | null> {
    const entry = await entryAt(key, wanted);
    return entry && !isSessionRoot(entry) ? entry : null;
  }

  /** A by-session root's entry as stored, with the changes not yet saved applied; null when there is none. */
  async function sessionRoot(key: string): Promise<SessionRootEntry | null> {
    const entry = await entryAt(key, "");
    return entry && isSessionRoot(entry) ? entry : null;
  }

  /** Writes `change` to the entry at `key`, after any changes still unsaved; keeps them all if it can't. */
  async function saveAny(key: string, wanted: string, change: (entry: StoreEntry) => StoreEntry): Promise<void> {
    unsaved.add(key, change);
    await flush(key, wanted);
  }

  /** Writes `change` to the folder's entry, after any changes still unsaved; keeps them all if it can't. */
  const save = (key: string, wanted: string, change: (entry: FolderEntry) => FolderEntry): Promise<void> =>
    saveAny(key, wanted, (e) => (isSessionRoot(e) ? e : change(e)));

  /** Writes `change` to a by-session root's entry, after any changes still unsaved. */
  const saveSession = (key: string, change: (entry: SessionRootEntry) => SessionRootEntry): Promise<void> =>
    saveAny(key, "", (e) => (isSessionRoot(e) ? change(e) : e));

  /** Writes the entry's unsaved changes, oldest first; those that still can't be written wait. */
  async function flush(key: string, wanted: string): Promise<void> {
    const count = unsaved.count(key);
    const pending = unsaved.pending(key);
    if (!pending) return;
    if (await updateEntry(deps.store, key, () => emptyEntry(key, wanted), pending)) unsaved.saved(key, count);
  }

  /** When a Read last checked each file against Wardby (absolute path → $.clock.now()). */
  const readCheckedAt = new Map<string, number>();

  /** The store key of the entry a synced file's verdict puts it in: its task folder's, or its by-session root's. */
  const keyOf = (verdict: Extract<PathVerdict, { isSynced: true }>): string =>
    verdict.root.group === "session" ? sessionRootKey(verdict.owner) : folderKey(verdict.owner);

  /** A task folder as one job sees it: its store key, and the set name and ticket it asks for. */
  type Folder = {
    owner: string;
    key: string;
    /** The folder's path in the workspace, for toasts. */
    relpath: string;
    /** The set name it asks for: its choice, else its set's; "" before the folder's first set. */
    want: string;
    issue: WantedIssue;
    /** The writer agent its choice asks for (null: none); undefined: its choice names none. */
    writerAgent?: Named | null;
    /** The owner its choice asks the set to move to; undefined: its choice names none. */
    ownerChoice?: Named;
    /** The server its set is on (R5): as its entry records it, else the workspace's server. */
    server: string;
  };

  // Tickets refused (issue_not_tracked) this session, by folder and ref: tried again by a later session.
  const refusedIssues = new Set<string>();
  // Folders whose locked documents were left behind by a set move, told once this session.
  const toldLeftBehind = new Set<string>();
  // Sets (by folder, or by session root and session) whose chosen writer agent Wardby refused, told once this session.
  const toldAgentNotLinked = new Set<string>();

  /** What the person chose for the task folder `owner` with the settings question; null when nothing. */
  async function choiceOf(owner: string): Promise<FolderChoice | null> {
    const held = await deps.store.get(choiceKey(owner), { isVersioned: true }).catch(() => null);
    return held ? readFolderChoice(held.value) : null;
  }

  /**
   * The task folder `owner`, with the set name and ticket it asks for: its choice (a suggestion, or the person's),
   * else what its set already is. Never its own name: a folder with neither has no name yet (`want` is "") until
   * its first document's suggestion gives it one.
   */
  async function folderOf(owner: string): Promise<Folder> {
    const relpath = relativeTo(deps.workspace, owner) ?? owner;
    const choice = await choiceOf(owner);
    const entry = await current(folderKey(owner), "");
    return {
      owner,
      key: folderKey(owner),
      relpath,
      want: choice?.set ?? entry?.set.wanted ?? "",
      issue: wantedIssue(choice, entry?.issue ? { ref: entry.issue.ref, source: entry.issue.source } : null),
      writerAgent: choice?.writerAgent,
      ownerChoice: choice?.owner,
      server: await setServerOf(entry),
    };
  }

  /** The server a by-session root's session `claimant` syncs to: as its record holds it, else the workspace's. */
  async function sessionServer(entry: SessionRootEntry | null, claimant: string | undefined): Promise<string> {
    const recorded = claimant === undefined ? undefined : entry?.sessions[claimant]?.server;
    return recorded ?? (await workspaceServer());
  }

  /** A session's set records its server (R5), the first time it syncs: the workspace's server then. */
  async function claimSessionServer(key: string, claimant: string): Promise<string> {
    const entry = await sessionRoot(key);
    const server = await sessionServer(entry, claimant);
    if (entry?.sessions[claimant] && entry.sessions[claimant].server === undefined) {
      await saveSession(key, (e) => withSessionServer(e, claimant, server));
    }
    return server;
  }

  /** Whether some folder entry of this workspace holds the set `setId`: a set this workspace made. */
  async function isKnownSet(setId: string): Promise<boolean> {
    const prefix = folderKey(`${deps.workspace.replace(/\/+$/, "")}/`);
    for (const key of await deps.store.keys()) {
      if (!key.startsWith(prefix)) continue;
      if ((await current(key, ""))?.set.id === setId) return true;
    }
    return false;
  }

  /**
   * Wardby deleted the emptied set `setId`: any other folder entry of this workspace that holds it lets go, and
   * so does any by-session root's session whose set it was.
   */
  async function forgetSet(setId: string, except: string): Promise<void> {
    const prefix = folderKey(`${deps.workspace.replace(/\/+$/, "")}/`);
    for (const key of await deps.store.keys()) {
      if (!key.startsWith(prefix) || key === except) continue;
      if ((await current(key, ""))?.set.id !== setId) continue;
      await save(key, "", (e) => (e.set.id === setId ? { ...e, set: { ...e.set, id: null } } : e));
    }
    for (const root of sessionRoots) {
      const key = sessionRootKey(root);
      const entry = await sessionRoot(key);
      if (entry && Object.values(entry.sessions).some((s) => s.setId === setId)) {
        await saveSession(key, (e) => withoutSessionSet(e, setId));
      }
    }
  }

  /**
   * The entries of this workspace's task folders and by-session roots still followed, by their folder (absolute):
   * each holds files by their path inside it.
   */
  async function followedEntries(): Promise<{ owner: string; key: string; entry: HasFiles }[]> {
    const prefix = folderKey(`${deps.workspace.replace(/\/+$/, "")}/`);
    const out: { owner: string; key: string; entry: HasFiles }[] = [];
    for (const key of await deps.store.keys()) {
      if (!key.startsWith(prefix)) continue;
      const entry = await current(key, "");
      if (entry && entry.goneAt === undefined) out.push({ owner: key.slice(folderKey("").length), key, entry });
    }
    for (const root of sessionRoots) {
      const key = sessionRootKey(root);
      const entry = await sessionRoot(key);
      if (entry && entry.goneAt === undefined) out.push({ owner: root, key, entry });
    }
    return out;
  }

  /**
   * What a link to the `.md` file at `abs` names (TDD D14): a followed file's document; a file under a root that
   * has no document yet (pending); or nothing in Wardby. `entries` keeps the folder entries read, by key.
   */
  async function targetOf(abs: string, entries: Map<string, StoreEntry | null>): Promise<LinkTarget> {
    const verdict = scanVerdict(abs, deps.workspace, deps.roots);
    if (!verdict?.isSynced) return { kind: "dead", reason: "not synced" };
    const stat = await deps.fs.stat(abs).catch(() => null);
    if (!stat || stat.kind !== "file") return { kind: "dead", reason: "missing" };
    if (stat.isLink) return { kind: "dead", reason: "not synced" };
    const key = keyOf(verdict);
    if (!entries.has(key)) entries.set(key, await entryAt(key, ""));
    const file = entries.get(key)?.files[verdict.rel];
    // A by-session file no session claimed yet stays pending, and costs nothing (TDD D15).
    return file ? { kind: "document", documentId: file.documentId } : { kind: "pending" };
  }

  /** The text the sync publishes for the file at `path`: links to synced files as /d/<id> (TDD D14). */
  async function formOf(markdown: string, path: string): Promise<PublishForm> {
    const entries = new Map<string, StoreEntry | null>();
    const targets = new Map<string, LinkTarget>();
    for (const abs of linkedPaths(markdown, path, deps.workspace)) targets.set(abs, await targetOf(abs, entries));
    return publishForm(
      markdown,
      path,
      deps.workspace,
      (abs) => targets.get(abs) ?? { kind: "dead", reason: "missing" },
    );
  }

  /** What the entry keeps of a published form: its hash, its pending links and how many links are dead. */
  async function sentOf(form: PublishForm, text = form.text): Promise<SentFacts> {
    return { hash: await hashOf(text), pendingLinks: form.pending, deadLinks: form.dead.length };
  }

  /** For Claude, when a sync raised the file's count of links that open nothing in Wardby above `before`. */
  function deadNotice(relpath: string, form: PublishForm, before: number): string[] {
    if (form.dead.length <= before) return [];
    return [deadLinksNotice(relpath, [...new Set(form.dead.map((dead) => dead.line))])];
  }

  /** Each followed document of this workspace and its file (absolute), archived ones included. */
  async function documentPaths(): Promise<Map<string, string>> {
    const paths = new Map<string, string>();
    for (const { owner, entry } of await followedEntries()) {
      for (const [rel, file] of Object.entries(entry.files)) paths.set(file.documentId, `${owner}/${rel}`);
    }
    return paths;
  }

  // Workspace paths of files given a document since the last relink pass: files linking to them republish once.
  const created = new Set<string>();

  /**
   * Puts the documents in the folder's set by name (TDD D2): `want`, else `want (2)` … `(9)` when the name
   * belongs to a set this workspace doesn't know (another repository's, or one made by hand), or the set
   * refuses them. Starts at suffix `from`. Resolves the set joined, or null (the documents are in none).
   */
  async function joinNamed(f: Folder, documentIds: string[], from: number): Promise<JoinedSet | null> {
    for (let n = from; n <= MAX_SET_SUFFIX; n++) {
      const name = suffixedName(f.want, n);
      let joined: JoinedSet;
      try {
        joined = await remoteOn(f.server).addToSet({ documentIds, set: name });
      } catch (error) {
        if (error instanceof RemoteError && SET_REFUSED.has(error.code)) continue;
        throw error;
      }
      if (joined.created || (await isKnownSet(joined.id))) {
        // A set of this workspace's under that name was already told of when it was started.
        if (n > 1 && joined.created) deps.toast(setNameTakenToast(f.want, joined.name));
        return joined;
      }
      // Someone else's set of that name: back out of it, and try the next name.
      for (const documentId of documentIds) await remoteOn(f.server).removeFromSet(documentId);
    }
    deps.toast(noSetNameToast(f.relpath, f.want));
    return null;
  }

  /**
   * The set a new document should end in, after create_document joined `created.set` (TDD D2): the folder's
   * stored set; else a set by the folder's name that this workspace made or that the create started; else
   * the next free " (n)" name. Resolves null when the document is in no set.
   */
  async function settleNewSet(f: Folder, stored: string | null, created: CreatedDocument): Promise<JoinedSet | null> {
    const joined = created.set;
    const documentId = created.documentId;
    if (stored !== null) {
      if (joined && !joined.created) return joined;
      // The stored set is gone, and its id named a new set; or the set refused the document.
      if (joined) {
        const left = await remoteOn(f.server).removeFromSet(documentId);
        if (left.setDeleted && left.setId) await forgetSet(left.setId, f.key);
      }
      return joinNamed(f, [documentId], 1);
    }
    if (joined && (joined.created || (await isKnownSet(joined.id)))) return joined;
    if (joined) await remoteOn(f.server).removeFromSet(documentId);
    return joinNamed(f, [documentId], 2);
  }

  /**
   * How many of these files' documents Wardby holds locked (approved, rejected or archived: a locked document can't
   * leave its set), and in which states. Archived by the sync (a deleted file) doesn't count. Wardby is asked; its
   * answer failing falls back on what the entry knows.
   */
  async function lockedAmong(
    remote: Remote,
    files: readonly FileEntry[],
  ): Promise<{ count: number; states: LockState[]; archivedOnly: boolean }> {
    const found = await Promise.all(
      files
        .filter((file) => !file.archived)
        .map(async (file) => {
          const state = await remote.getDocumentState(file.documentId).catch(() => null);
          return state ? lockOf(state.reviewState) : (file.locked ?? null);
        }),
    );
    const locks = found.filter((lock): lock is LockState => lock !== null);
    return {
      count: locks.length,
      states: [...new Set(locks)],
      // Every document of the set is archived by the sync: a rename has nothing to move.
      archivedOnly: files.length > 0 && files.every((file) => file.archived),
    };
  }

  /**
   * A set name can't be applied (the set has locked documents): the folder's choice goes back to the name the set
   * has, so the move is not tried again.
   */
  async function keepFolderName(f: Folder, entry: FolderEntry): Promise<void> {
    await updateEntry<unknown>(
      deps.store,
      choiceKey(f.owner),
      () => ({}),
      (stored) => ({ ...(readFolderChoice(stored) ?? {}), set: entry.set.wanted }),
    );
  }

  /**
   * Takes a file's document out of its set (a set it leaves empty is forgotten, `key` aside). Resolves null when it
   * left or was in none, and the lock it is under when Wardby won't let it go.
   */
  async function leaveSet(remote: Remote, file: FileEntry, key: string): Promise<LockState | null> {
    try {
      const left = await remote.removeFromSet(file.documentId);
      if (left.setDeleted && left.setId) await forgetSet(left.setId, key);
    } catch (error) {
      const code = error instanceof RemoteError ? error.code : "";
      if (code === "document_not_in_set") return null;
      if (code !== "document_locked") throw error;
      const state = await remote.getDocumentState(file.documentId).catch(() => null);
      return lockOf(state?.reviewState ?? null) ?? "approved";
    }
    return null;
  }

  /**
   * Makes the folder's set match what it asks for (TDD D8): a changed name moves every movable document to a
   * set of the new name, and documents outside the folder's set join it. Locked documents stay where they are.
   * Progress is stored as it stands even when a call fails, so a later job moves the rest.
   */
  async function moveSet(f: Folder, entry: FolderEntry): Promise<void> {
    const remote = remoteOn(f.server);
    const setIds: Record<string, string | null> = {};
    const locks: Record<string, LockState> = {};
    let set: FolderEntry["set"] | null = null;
    const setOf = (rel: string): string | null =>
      rel in setIds ? (setIds[rel] ?? null) : (entry.files[rel]?.setId ?? null);
    // A deleted file's archived document stays where it is, as a locked one does.
    const movable = () =>
      Object.entries(entry.files).filter(([rel, file]) => !file.locked && !file.archived && !(rel in locks));

    /** Takes the file's document out of its set; a locked one is recorded, and stays. */
    async function leave(rel: string, file: FileEntry): Promise<void> {
      const lock = await leaveSet(remote, file, f.key);
      if (lock === null) setIds[rel] = null;
      else locks[rel] = lock;
    }

    // Locked documents can't leave the set, so a new name would split it: the set keeps its name.
    if (f.want !== entry.set.wanted) {
      const locked = await lockedAmong(remote, Object.values(entry.files));
      if (locked.count > 0) {
        await keepFolderName(f, entry);
        deps.toast(keepsNameToast(f.relpath, entry.set.name, locked.count, locked.states));
        return;
      }
    }
    try {
      if (f.want !== entry.set.wanted) {
        for (const [rel, file] of movable()) if (setOf(rel) !== null) await leave(rel, file);
        const first = movable().slice(0, MAX_SET_JOIN);
        const joined = first.length
          ? await joinNamed(
              f,
              first.map(([, file]) => file.documentId),
              1,
            )
          : null;
        set = { id: joined?.id ?? null, name: joined?.name ?? f.want, wanted: f.want };
        if (joined) for (const [rel] of first) setIds[rel] = joined.id;
      }
      const target = set ? set.id : entry.set.id;
      if (target === null) return;
      for (const [rel, file] of movable()) if (setOf(rel) !== target && setOf(rel) !== null) await leave(rel, file);
      const joining = movable().filter(([rel]) => setOf(rel) !== target);
      for (let i = 0; i < joining.length; i += MAX_SET_JOIN) {
        const chunk = joining.slice(i, i + MAX_SET_JOIN);
        await remote.addToSet({ documentIds: chunk.map(([, file]) => file.documentId), set: target });
        for (const [rel] of chunk) setIds[rel] = target;
      }
    } finally {
      if (set || Object.keys(setIds).length || Object.keys(locks).length) {
        await save(f.key, f.want, (e) => {
          let next = withFileSets(e, setIds);
          for (const [rel, lock] of Object.entries(locks)) {
            const file = next.files[rel];
            if (file) next = withFile(next, rel, withLocked(file, lock));
          }
          return set ? withFolderSet(next, set) : next;
        });
      }
      if (set) {
        const finalId = set.id;
        const left = Object.entries(entry.files).filter(
          ([rel, file]) =>
            !file.archived && (file.locked || rel in locks) && file.setId !== null && file.setId !== finalId,
        );
        if (left.length && !toldLeftBehind.has(f.owner)) {
          toldLeftBehind.add(f.owner);
          deps.toast(leftBehindToast(f.relpath, left.length, entry.set.name));
        }
      }
    }
  }

  /**
   * Puts the folder's set on the ticket it asks for: a changed ticket is detached, then the new one attached.
   * A ticket Wardby refuses (issue_not_tracked) is recorded and toasted once, and tried again next session;
   * `isTold`: the caller tells the person itself (the new-set toast), so no toast of its own.
   */
  async function settleIssue(f: Folder, isTold = false): Promise<void> {
    const remote = remoteOn(f.server);
    const entry = await current(f.key, f.want);
    const setId = entry?.set.id ?? null;
    if (!entry || setId === null) return;
    let have = entry.issue;
    if (have && have.ref !== f.issue?.ref) {
      if (have.attached) {
        try {
          await remote.detachIssue({ setId, issue: have.ref });
        } catch (error) {
          if (!(error instanceof RemoteError && error.code === "work_not_found")) throw error;
        }
      }
      have = null;
      await save(f.key, f.want, (e) => withIssue(e, null));
    }
    const want = f.issue;
    if (!want) return;
    const state: IssueState = have ?? { ref: want.ref, source: want.source, attached: false };
    if (state.attached) {
      if (state.source !== want.source)
        await save(f.key, f.want, (e) => withIssue(e, { ...state, source: want.source }));
      return;
    }
    const tried = `${f.owner}\0${want.ref}`;
    if (refusedIssues.has(tried)) return;
    let next: IssueState;
    try {
      await remote.attachIssue({ setId, issue: want.ref });
      next = { ref: want.ref, source: want.source, attached: true };
    } catch (error) {
      if (!(error instanceof RemoteError && error.code === "issue_not_tracked")) throw error;
      refusedIssues.add(tried);
      if (!isTold) deps.toast(issueNotTrackedToast(f.relpath, want.ref));
      next = { ref: want.ref, source: want.source, attached: false, refused: "issue_not_tracked" };
    }
    await save(f.key, f.want, (e) => withIssue(e, next));
  }

  /**
   * Links the writer agent `want` (null: none) to each of `docs` that isn't on it, as Wardby lists it (`listed`;
   * what sync last linked where the listing has no row). A document being answered (document_link_busy) is left for
   * the next sync and the others go on; one that is gone or locked is passed over for good; a writer agent Wardby refuses for the document's owner
   * (document_agent_unavailable) stops the rest. Resolves the documents now on `want`, by path, how many were left
   * for later, and whether Wardby refused. Any other failure throws, carrying what was linked before it.
   */
  async function linkAgents(
    remote: Remote,
    docs: readonly (readonly [string, FileEntry])[],
    want: Named | null,
    listed: ReadonlyMap<string, ListedDocument> | null,
  ): Promise<{ linked: Record<string, string | null>; skipped: number; isRefused: boolean }> {
    const linked: Record<string, string | null> = {};
    const agentId = want?.id ?? null;
    let skipped = 0;
    for (const [rel, file] of docs) {
      if (file.archived) continue;
      const row = listed?.get(file.documentId);
      // A listing row without an agentId (an older server) says nothing: what sync last linked stands.
      const have = row && row.agentId !== undefined ? row.agentId : (file.writerAgent ?? null);
      if (have === agentId) {
        if ((file.writerAgent ?? null) !== agentId) linked[rel] = agentId;
        continue;
      }
      try {
        await remote.linkWriterAgent({ documentId: file.documentId, agentId });
        linked[rel] = agentId;
      } catch (error) {
        const code = error instanceof RemoteError ? error.code : "";
        // Only a document being answered is left for the next sync. One that is gone or locked won't take the
        // agent however often it is asked, so the request is done for it.
        if (code === "document_link_busy") {
          skipped++;
          continue;
        }
        if (code === "document_locked" || code === "document_not_found") continue;
        if (code === "document_agent_unavailable") return { linked, skipped, isRefused: true };
        throw Object.assign(error instanceof Error ? error : new Error("error"), { linked });
      }
    }
    return { linked, skipped, isRefused: false };
  }

  /** Takes a request (the owner to move to, the writer agent to link) out of a task folder's choice: it is done. */
  async function dropChoiceField(owner: string, field: "owner" | "writerAgent"): Promise<void> {
    await updateEntry<unknown>(
      deps.store,
      choiceKey(owner),
      () => ({}),
      (stored) => {
        const { [field]: _gone, ...rest } = readFolderChoice(stored) ?? {};
        return rest;
      },
    );
  }

  /**
   * Moves the set `docs` belong to to `to` (transfer_resource moves the whole set from any member). A new owner
   * that can't run the set's writer agent (document_transfer_agent_unavailable) has every document unlinked, and the
   * move is tried again. Resolves "moved", "refused" (the person is told; the set stays), or "later" (a thread is
   * being sent, so a document can't be unlinked yet); a failure throws, carrying the documents unlinked before it.
   */
  async function moveOwner(
    remote: Remote,
    docs: readonly (readonly [string, FileEntry])[],
    to: Named,
    where: { relpath: string; set: string },
  ): Promise<{ status: "moved" | "refused" | "later"; unlinked: Record<string, string | null>; isUnlinked: boolean }> {
    const unlinked: Record<string, string | null> = {};
    const member = docs.find(([, file]) => !file.archived) ?? docs[0];
    if (!member) return { status: "moved", unlinked, isUnlinked: false };
    let isUnlinked = false;
    for (;;) {
      try {
        await remote.transferSet({ documentId: member[1].documentId, ownerId: to.id });
        return { status: "moved", unlinked, isUnlinked };
      } catch (error) {
        const code = error instanceof RemoteError ? error.code : "";
        if (code === "document_transfer_agent_unavailable" && !isUnlinked) {
          isUnlinked = true;
          const listed = await remote.listOwnDocuments().catch(() => null);
          const out = await linkAgents(remote, docs, null, listed).catch((failure: unknown) => {
            Object.assign(unlinked, (failure as { linked?: Record<string, string | null> }).linked ?? {});
            throw Object.assign(failure instanceof Error ? failure : new Error("error"), { unlinked });
          });
          Object.assign(unlinked, out.linked);
          if (out.skipped > 0 || out.isRefused) return { status: "later", unlinked, isUnlinked };
          continue;
        }
        const why =
          code === "document_transfer_set_name_taken"
            ? "name_taken"
            : code === "document_owner_invalid" ||
                code === "document_transfer_plan" ||
                code === "document_access_denied"
              ? "refused"
              : null;
        if (why === null) throw Object.assign(error instanceof Error ? error : new Error("error"), { unlinked });
        deps.toast(ownerRefusedToast(where.relpath, where.set, to.name, why));
        return { status: "refused", unlinked, isUnlinked };
      }
    }
  }

  /**
   * Moves the folder's set to the owner its choice names, before its writer agent is settled (Wardby checks the
   * writer agent against the owner). The request leaves the choice once the set has moved or Wardby refused it.
   */
  async function settleOwner(f: Folder): Promise<void> {
    const want = f.ownerChoice;
    if (want === undefined) return;
    const entry = await current(f.key, f.want);
    if (!entry || entry.set.id === null) return;
    const isSame = entry.set.owner === undefined ? want.name === YOU : entry.set.owner.id === want.id;
    if (isSame) {
      await dropChoiceField(f.owner, "owner");
      return;
    }
    let out: Awaited<ReturnType<typeof moveOwner>>;
    try {
      out = await moveOwner(remoteOn(f.server), Object.entries(entry.files), want, {
        relpath: f.relpath,
        set: entry.set.name,
      });
    } catch (error) {
      const unlinked = (error as { unlinked?: Record<string, string | null> }).unlinked ?? {};
      if (Object.keys(unlinked).length) await save(f.key, f.want, (e) => withFileAgents(e, unlinked));
      throw error;
    }
    const agent = entry.set.writerAgent ?? null;
    await save(f.key, f.want, (e) => {
      let next = withFileAgents(e, out.unlinked);
      if (out.status === "moved") next = withSetOwner(next, want);
      if (out.status === "moved" && out.isUnlinked) next = withSetWriterAgent(next, null);
      return next;
    });
    if (out.status === "later") return;
    await dropChoiceField(f.owner, "owner");
    // The person chose the new writer agent with the owner: that is not "removed".
    if (out.status === "moved" && out.isUnlinked && agent && !f.writerAgent) {
      deps.toast(writerAgentRemovedToast(entry.set.name, want.name, agent.name));
    }
  }

  /**
   * Puts every document of the folder's set on the writer agent its choice names, and the set itself, so a document
   * made later takes it too. A writer agent Wardby won't link is told once and dropped from the choice.
   */
  async function settleWriterAgent(f: Folder): Promise<void> {
    const want = f.writerAgent;
    if (want === undefined) return;
    const entry = await current(f.key, f.want);
    if (!entry || entry.set.id === null) return;
    const remote = remoteOn(f.server);
    const listed = await remote.listOwnDocuments().catch(() => null);
    let result: Awaited<ReturnType<typeof linkAgents>>;
    try {
      result = await linkAgents(remote, Object.entries(entry.files), want, listed);
    } catch (error) {
      const linked = (error as { linked?: Record<string, string | null> }).linked ?? {};
      if (Object.keys(linked).length) await save(f.key, f.want, (e) => withFileAgents(e, linked));
      throw error;
    }
    const isSame = (entry.set.writerAgent?.id ?? null) === (want?.id ?? null);
    if (Object.keys(result.linked).length > 0 || (!isSame && !result.isRefused)) {
      await save(f.key, f.want, (e) => {
        const linked = withFileAgents(e, result.linked);
        return result.isRefused ? linked : withSetWriterAgent(linked, want);
      });
    }
    // Asked for once: a request that is done (or refused) leaves the choice, so nothing asks Wardby again.
    if (result.isRefused || result.skipped === 0) await dropChoiceField(f.owner, "writerAgent");
    if (result.isRefused && !toldAgentNotLinked.has(f.owner)) {
      toldAgentNotLinked.add(f.owner);
      deps.toast(writerAgentNotLinkedToast(f.relpath, entry.set.name, want?.name ?? ""));
    }
  }

  /**
   * Brings the folder's set and ticket in line with what it asks for, before a job's own work. A failed call
   * leaves the rest to a later job and never stops the job.
   */
  async function converge(f: Folder): Promise<void> {
    // A folder from before servers were recorded, or one with nothing made yet: its set is on the workspace's server,
    // which it now records.
    if ((await current(f.key, f.want))?.set.server !== f.server) {
      await save(f.key, f.want, (e) => withSetServer(e, f.server));
    }
    const entry = await current(f.key, f.want);
    if (!entry || (entry.set.id === null && entry.set.wanted === f.want)) return;
    for (const step of [
      () => moveSet(f, entry),
      () => settleIssue(f),
      () => settleOwner(f),
      () => settleWriterAgent(f),
    ]) {
      try {
        await step();
      } catch (error) {
        if (error instanceof StoreUnversioned) throw error;
      }
    }
  }

  /** One file's sync, as one job on its owner's queue: what it knows, and what it shows Claude and people. */
  type Job = {
    path: string;
    relpath: string;
    /** The folder `rel` is inside: the task folder, or the by-session root. */
    owner: string;
    /** The task folder; null in a by-session root. */
    folder: Folder | null;
    key: string;
    wanted: string;
    rel: string;
    title: string;
    trigger: Trigger;
    /** The file as read: its text, its facts, and the version $.fs gave it (for a conditional write). */
    markdown: string;
    facts: FileFacts;
    version: number | undefined;
    /** The server the file's set is on: every call of the job goes there. */
    server: string;
  };

  /** Stores `file` as the job's file entry (a by-session file keeps its session). */
  const saveFile = (job: Job, file: FileEntry) => saveAny(job.key, job.wanted, (e) => withEntryFile(e, job.rel, file));

  /** Where a synced file's entry is: its folder (and what the folder asks for), or its by-session root. */
  type Place = { owner: string; key: string; wanted: string; folder: Folder | null };
  async function placeOf(verdict: Extract<PathVerdict, { isSynced: true }>): Promise<Place> {
    if (verdict.root.group === "session") {
      return { owner: verdict.owner, key: sessionRootKey(verdict.owner), wanted: "", folder: null };
    }
    const folder = await folderOf(verdict.owner);
    return { owner: folder.owner, key: folder.key, wanted: folder.want, folder };
  }

  /**
   * A failure of a job as the line Claude gets; a store without versions turns sync off, after one toast. A file
   * that couldn't reach Wardby waits to be tried again once the outage's wait is over.
   */
  function failed(path: string, relpath: string, error: unknown): string[] {
    if (error instanceof StoreUnversioned) {
      if (!isStoreUnversioned) deps.toast(OLD_ENGINE_TOAST);
      isStoreUnversioned = true;
      return [];
    }
    // A failed MCP call reads as its code; anything else (the file or the store refusing) as "error".
    const code = error instanceof RemoteError ? error.code : "error";
    lastCode.set(path, code);
    if (code === "unreachable") backoff.waiting.add(path);
    if (code === "refused_by_auto_mode" && !isToldAutoMode) {
      isToldAutoMode = true;
      deps.toast(AUTO_MODE_TOAST);
    }
    return [notSyncedNotice(relpath, code)];
  }

  /** The person hears of an outage once, with the number of files waiting for it. */
  function tellOutage(): void {
    const waiting = backoff.toTell();
    if (waiting !== null) deps.toast(unreachableToast(waiting));
  }

  /** The file got a version from this session: later saves within the batch window wait for the next. */
  async function sent(path: string): Promise<void> {
    lastCode.delete(path);
    backoff.waiting.delete(path);
    batcher.sent(path, await deps.clock.now());
  }

  /**
   * One sync of one file, on its folder's queue (TDD "One sync of one file"): create its document, publish its
   * change, write Wardby's newer version into it, or hand a conflict to Claude. The folder's set and ticket
   * are brought in line first.
   */
  async function syncFile(
    path: string,
    verdict: Extract<PathVerdict, { isSynced: true }>,
    trigger: Trigger,
  ): Promise<string[]> {
    const relpath = relativeTo(deps.workspace, path) ?? path;
    try {
      const place = await placeOf(verdict);
      await flush(place.key, place.wanted);
      const stat = await deps.fs.stat(path).catch(() => null);
      // Gone again, a folder, or a link: nothing to sync (deletes and renames are found by sweeps).
      if (!stat || stat.kind !== "file" || stat.isLink) return [];
      const known = await entryAt(place.key, place.wanted);
      // A task folder with no entry isn't started: no session wrote Markdown in it (TDD D17), so nothing syncs.
      if (place.folder && known === null) return [];
      // A Read syncs only a file that already has its document.
      if (trigger.kind === "read" && !known?.files[verdict.rel]) return [];
      // The server the file's set is on (R5): its calls go there, whatever the runs pane shows. While it isn't
      // connected the file waits; other sets sync.
      const session =
        known && isSessionRoot(known) ? (known.files[verdict.rel]?.session ?? known.claims[verdict.rel]) : undefined;
      const server = place.folder
        ? place.folder.server
        : await sessionServer(known && isSessionRoot(known) ? known : null, session);
      if (!(await isReady(server, path))) return [];
      if (place.folder) await converge(place.folder);
      else if (known && isSessionRoot(known)) {
        // The session whose set the file belongs to: what the person chose for it applies before the file syncs.
        if (session !== undefined && known.sessions[session]) await convergeSession(place.key, place.owner, session);
      }
      const entry = await entryAt(place.key, place.wanted);
      const file = entry?.files[verdict.rel];
      // In a by-session root a file without a document syncs only once a session claimed it (TDD D11).
      const claimant = entry && isSessionRoot(entry) && !file ? entry.claims[verdict.rel] : undefined;
      if (!file && !place.folder && claimant === undefined) return [];
      const markdown = await deps.fs.read(path);
      if (typeof markdown !== "string") return [];
      const job: Job = {
        path,
        relpath,
        owner: place.owner,
        folder: place.folder,
        key: place.key,
        wanted: place.wanted,
        rel: verdict.rel,
        title: file?.title ?? titleFor(verdict.rel),
        trigger,
        markdown,
        facts: { hash: await hashOf(markdown), size: stat.size, mtimeMs: stat.mtimeMs },
        version: stat.version,
        server,
      };
      const lines = file
        ? await update(job, file)
        : place.folder
          ? await create(job, place.folder, entry && !isSessionRoot(entry) ? entry : null)
          : await createInSession(job, claimant as string);
      // Wardby answered for this file: it no longer waits for an outage to end.
      backoff.waiting.delete(path);
      return lines;
    } catch (error) {
      return failed(path, relpath, error);
    }
  }

  /** After the settings question changed a task folder's choice: its set name and ticket apply at once. */
  async function applyChoiceNow(owner: string): Promise<string[]> {
    const relpath = relativeTo(deps.workspace, owner) ?? owner;
    try {
      const f = await folderOf(owner);
      await flush(f.key, f.want);
      if (!(await isReady(f.server))) return [];
      await converge(f);
      return [];
    } catch (error) {
      return failed(owner, relpath, error);
    }
  }

  /** The text is over what one MCP request carries: one toast per file, and a line for Claude. */
  function tooLarge(job: Job): string[] {
    lastCode.set(job.path, "document_too_large");
    if (!toldTooLarge.has(job.path)) deps.toast(tooLargeToast(job.relpath));
    toldTooLarge.add(job.path);
    return [notSyncedNotice(job.relpath, "document_too_large")];
  }

  /**
   * create_document, and when the set refuses the document before it is made (an approved set holds the name,
   * or the set is another owner's: SET_REFUSED), the document is made in no set, with the same owner. The
   * callers then put it in a set by a numbered name, as they do for a document that joined someone else's set.
   */
  async function createOrUnset(
    remote: Remote,
    args: Parameters<Remote["createDocument"]>[0],
  ): ReturnType<Remote["createDocument"]> {
    try {
      return await remote.createDocument(args);
    } catch (error) {
      if (!(error instanceof RemoteError && SET_REFUSED.has(error.code) && args.set !== undefined)) throw error;
    }
    const { set: _set, ...unset } = args;
    return remote.createDocument(unset);
  }

  /**
   * create_document with the owner a set starts with and the writer agent. An owner Wardby refuses
   * (document_owner_invalid: the person can't act for it) leaves the set the person's, and a writer agent it
   * refuses (document_agent_unavailable: the owner can't run it, or the agent is gone) leaves the document without
   * one: the document is
   * created again without the refused field, each at most once.
   */
  async function createDoc(
    remote: Remote,
    args: Parameters<Remote["createDocument"]>[0],
  ): Promise<{
    made: CreatedDocument;
    isOwnerRefused: boolean;
    isAgentRefused: boolean;
  }> {
    let current = args;
    let isOwnerRefused = false;
    let isAgentRefused = false;
    for (;;) {
      try {
        return { made: await createOrUnset(remote, current), isOwnerRefused, isAgentRefused };
      } catch (error) {
        if (!(error instanceof RemoteError)) throw error;
        if (error.code === "document_owner_invalid" && current.ownerId !== undefined) {
          const { ownerId: _refused, ...without } = current;
          current = without;
          isOwnerRefused = true;
        } else if (
          // An agent that is gone, or that the person can't use, is refused with a code of its own: without the
          // agent the document syncs too. Any other failure (an unclassified "error") is not about the agent.
          (error.code === "document_agent_unavailable" || error.code === "agent_unavailable") &&
          current.agentId !== undefined
        ) {
          const { agentId: _refused, ...without } = current;
          current = without;
          isAgentRefused = true;
        } else throw error;
      }
    }
  }

  /** What the plugin's options come to for a set about to start; none while Wardby can't be asked. */
  async function defaultsNow(server: string): Promise<Defaults> {
    try {
      return await deps.defaults(server);
    } catch (error) {
      // Auto mode refused the lists: told once, with the tools to allow. Any other failure is tried again at the next set.
      if (errorCode("whoami", error) === "refused_by_auto_mode" && !isToldAutoMode) {
        isToldAutoMode = true;
        deps.toast(AUTO_MODE_TOAST);
      }
      return NO_DEFAULTS;
    }
  }

  // Default values told to the person this session, by option and value: one toast each.
  const toldDefaults = new Set<string>();

  /**
   * The person hears once per session and value that a default of theirs wasn't used for `set`. A writer agent the
   * set already had that Wardby refused for a later document is told too, once, by name.
   */
  function tellDefaultProblems(
    defaults: Defaults,
    refused: { isOwnerRefused: boolean; isAgentRefused: boolean },
    set: string,
  ): void {
    const problems = [...defaults.problems];
    if (refused.isOwnerRefused && defaults.owner) problems.push({ option: "owner", value: defaults.owner.name });
    if (refused.isAgentRefused && defaults.writerAgent) {
      problems.push({ option: "writerAgent", value: defaults.writerAgent.name });
    }
    for (const problem of problems) {
      const key = `${problem.option}\0${problem.value}`;
      if (toldDefaults.has(key)) continue;
      toldDefaults.add(key);
      deps.toast(defaultRefusedToast(problem.option, problem.value, set));
    }
  }

  /** A joiner's writer agent that Wardby refused: told once per session and agent. */
  function tellAgentUnavailable(agent: Named, set: string): void {
    const key = `joiner\0${agent.name}`;
    if (toldDefaults.has(key)) return;
    toldDefaults.add(key);
    deps.toast(writerAgentRefusedToast(agent.name, set));
  }

  /**
   * The Markdown of a set as the model reads it: by path inside the folder, read in that order until the input's
   * limit is met. A file that can't be read is left out.
   */
  async function readSetFiles(listed: readonly { rel: string; path: string }[]): Promise<SetFile[]> {
    const files: SetFile[] = [];
    let total = 0;
    for (const { rel, path } of [...listed].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) {
      if (total >= MAX_TOTAL_CHARS) break;
      const text = await deps.fs.read(path).catch(() => null);
      if (typeof text !== "string") continue;
      files.push({ path: rel, text });
      total += Math.min(text.length, MAX_FILE_CHARS);
    }
    return files;
  }

  /**
   * What the small model makes of `files`: a name (null when it gave none, or none that reads as one) and an issue
   * (only with evidence found in a file). Any failure of the call reads as no answer. Nothing of the reply is logged.
   */
  async function suggestOver(files: SetFile[]): Promise<{ name: string | null; issue: { ref: string } | null }> {
    if (files.length === 0) return { name: null, issue: null };
    let reply: unknown = null;
    try {
      reply = await deps.suggestSet(files);
    } catch {
      reply = null;
    }
    return readSuggestion(reply, files);
  }

  /** The task folder's files, as a set made now would hold them. */
  async function folderSetFiles(owner: string): Promise<SetFile[]> {
    const tree = await walkTree(owner);
    return readSetFiles(tree.files.map((file) => ({ rel: file.rel, path: file.path })));
  }

  /**
   * A task folder about to start its set: the name and issue the files suggest, written as the folder's choice
   * (`isSuggested`) so they stay as they are, and the folder as asking for them. A folder the model gave no name
   * is named by its first file.
   */
  async function suggested(f: Folder): Promise<Folder> {
    const files = await folderSetFiles(f.owner);
    const read = await suggestOver(files);
    const name = read.name ?? fallbackName(files);
    await updateEntry<unknown>(
      deps.store,
      choiceKey(f.owner),
      () => ({}),
      () => ({ set: name, issue: read.issue ?? "none", isSuggested: true }),
    );
    return { ...f, want: name, issue: read.issue ? { ref: read.issue.ref, source: "file" } : null };
  }

  /**
   * A by-session set about to start: the name and issue this session's files suggest, stored as the session's
   * choice (`isSuggested`) and as the label and issue the set is settled for.
   */
  async function suggestedForSession(key: string, root: string, claimant: string): Promise<void> {
    const entry = await sessionRoot(key);
    if (!entry) return;
    const listed = Object.entries(entry.files)
      .filter(([, file]) => file.session === claimant)
      .map(([rel]) => rel);
    for (const [rel, owner] of Object.entries(entry.claims)) if (owner === claimant) listed.push(rel);
    const files = await readSetFiles(listed.map((rel) => ({ rel, path: `${root}/${rel}` })));
    const read = await suggestOver(files);
    const name = read.name ?? fallbackName(files);
    await saveSession(key, (e) => withSessionSuggestion(e, claimant, { name, issue: read.issue?.ref ?? null }));
  }

  /** The file's first sync: a read-only document in its folder's set, and the set on the folder's ticket. */
  async function create(job: Job, first: Folder, folder: FolderEntry | null): Promise<string[]> {
    let f = first;
    const form = await formOf(job.markdown, job.path);
    if (isTooLarge(form.text)) return tooLarge(job);
    const stored = folder?.set.id ?? null;
    // A set about to start with no name yet takes the suggestion for its files: written as its choice, so the name
    // and issue stay as they are and the person can change them.
    if (stored === null && f.want === "") f = await suggested(f);
    // The default owner goes only on the document that starts a set; one joining a set gets that set's owner.
    const defaults = stored === null ? await defaultsNow(job.server) : NO_DEFAULTS;
    // A document joining a set takes the set's writer agent, not the default.
    const joinerAgent = folder?.set.writerAgent ?? null;
    const agent = stored !== null ? joinerAgent : defaults.writerAgent;
    const { made, isOwnerRefused, isAgentRefused } = await createDoc(remoteOn(job.server), {
      title: job.title,
      markdown: form.text,
      readOnly: true,
      set: stored ?? f.want,
      ...(stored !== null
        ? folder?.set.owner
          ? { ownerId: folder.set.owner.id }
          : {}
        : defaults.owner
          ? { ownerId: defaults.owner.id }
          : {}),
      ...(agent ? { agentId: agent.id } : {}),
    });
    const owner = isOwnerRefused ? null : defaults.owner;
    const writerAgent = stored !== null || isAgentRefused ? null : defaults.writerAgent;
    if (isAgentRefused && joinerAgent) tellAgentUnavailable(joinerAgent, made.set?.name ?? f.want);
    const title = job.title === job.rel.replace(/\.md$/, "") ? null : job.title;
    const entry = {
      ...fromCreate(
        { documentId: made.documentId, setId: made.set?.id ?? null, title, url: made.url },
        job.facts,
        await sentOf(form),
      ),
      ...(agent && !isAgentRefused ? { writerAgent: agent.id } : {}),
    };
    // Stored before anything else, so the document is never forgotten.
    await saveFile(job, entry);
    created.add(workspacePath(job.path));
    pages.set(made.documentId, made.url);
    await sent(job.path);
    let set: JoinedSet | null = made.set;
    try {
      set = await settleNewSet(f, stored, made);
      const setId = set?.id ?? null;
      await save(job.key, job.wanted, (e) => {
        const next = withFileSets(e, { [job.rel]: setId });
        if (!set || next.set.id === set.id) return next;
        return withFolderSet(next, {
          id: set.id,
          name: set.name,
          wanted: f.want,
          server: job.server,
          ...(owner ? { owner } : {}),
          ...(writerAgent ? { writerAgent } : {}),
        });
      });
      // A new set's ticket refusal is told in the new-set toast, not in a toast of its own.
      await settleIssue(f, stored === null);
    } catch (error) {
      // The document exists: a set or ticket that didn't settle is left to a later job.
      if (error instanceof StoreUnversioned) throw error;
    }
    const name = set?.name ?? null;
    const lines = [
      syncedNotice({ relpath: job.relpath, title: job.title, number: entry.number, set: name, url: made.url }),
    ];
    // The folder's first document: the person is told what was made, and Claude gets the same facts.
    if (stored === null && set) {
      const now = await current(job.key, job.wanted).catch(() => null);
      const issue = f.issue ? { ref: f.issue.ref, isTracked: now?.issue?.refused === undefined } : null;
      const ownerName = (owner ?? now?.set.owner)?.name ?? YOU;
      const writerName = (writerAgent ?? now?.set.writerAgent)?.name ?? null;
      deps.toast(
        newSetToast({
          relpath: workspacePath(job.owner),
          set: set.name,
          issue,
          owner: ownerName,
          writerAgent: writerName,
        }),
      );
      tellDefaultProblems(defaults, { isOwnerRefused, isAgentRefused }, set.name);
      lines.push(
        newSetNotice({
          relpath: workspacePath(job.owner),
          set: set.name,
          issue: issue?.ref ?? null,
          owner: ownerName,
          writerAgent: writerName,
        }),
      );
    }
    return [...lines, ...deadNotice(job.relpath, form, 0)];
  }

  /** The set name a session tries at suffix index `n`: its label, then "<label> (2)", "<label> (3)" … */
  const sessionSetName = (label: string, n: number): string => suffixedName(label, n + 1);

  /**
   * A claimed file's first sync in a by-session root (TDD D11, D12): a read-only document in the claiming
   * session's set. The session's first document names that set after its branch, with the next free " (n)" when
   * an earlier session (or another of the person's sets) has the name; then the set goes on the branch's ticket.
   * A session never joins another session's set.
   */
  async function createInSession(job: Job, claimant: string): Promise<string[]> {
    const form = await formOf(job.markdown, job.path);
    if (isTooLarge(form.text)) return tooLarge(job);
    let entry = await sessionRoot(job.key);
    let record = entry?.sessions[claimant];
    if (!entry || !record) return [];
    // The session's set is on the server its record holds, from its first document on.
    if (record.server === undefined) await saveSession(job.key, (e) => withSessionServer(e, claimant, job.server));
    const stored = record.setId;
    // A session's first document names its set by what the session's files suggest, stored as its choice.
    if (stored === null && (record.choice?.set ?? record.label) === "") {
      await suggestedForSession(job.key, job.owner, claimant);
      entry = await sessionRoot(job.key);
      record = entry?.sessions[claimant];
      if (!entry || !record) return [];
    }
    // The name the set asks for: the person's choice, or the suggestion.
    const label = record.choice?.set ?? record.label;
    const from = firstSuffix(entry, label);
    // As for a task folder: the default owner goes only on the document that starts the session's set.
    const defaults = stored === null ? await defaultsNow(job.server) : NO_DEFAULTS;
    const joinerAgent = record.writerAgent ?? null;
    const agent = stored !== null ? joinerAgent : defaults.writerAgent;
    const { made, isOwnerRefused, isAgentRefused } = await createDoc(remoteOn(job.server), {
      title: job.title,
      markdown: form.text,
      readOnly: true,
      set: stored ?? sessionSetName(label, from),
      ...(stored !== null
        ? record.owner
          ? { ownerId: record.owner.id }
          : {}
        : defaults.owner
          ? { ownerId: defaults.owner.id }
          : {}),
      ...(agent ? { agentId: agent.id } : {}),
    });
    const owner = isOwnerRefused ? null : defaults.owner;
    const writerAgent = stored !== null || isAgentRefused ? null : defaults.writerAgent;
    if (isAgentRefused && joinerAgent) tellAgentUnavailable(joinerAgent, made.set?.name ?? label);
    const title = job.title === job.rel.replace(/\.md$/, "") ? null : job.title;
    const file = {
      ...fromCreate(
        { documentId: made.documentId, setId: made.set?.id ?? null, title, url: made.url },
        job.facts,
        await sentOf(form),
      ),
      ...(agent && !isAgentRefused ? { writerAgent: agent.id } : {}),
    };
    // Stored before anything else, so the document is never forgotten: the claim becomes the file.
    await saveSession(job.key, (e) => withSessionFile(e, job.rel, file, claimant));
    created.add(workspacePath(job.path));
    pages.set(made.documentId, made.url);
    await sent(job.path);
    let set: JoinedSet | null = made.set;
    const lines: string[] = [];
    try {
      const settled = await settleSessionSet(job, label, stored, made, from);
      set = settled.set;
      const setId = set?.id ?? null;
      await saveSession(job.key, (e) => {
        const now = e.files[job.rel];
        let next = now?.documentId === made.documentId ? withSessionFile(e, job.rel, { ...now, setId }) : e;
        if (settled.set && settled.isNew) {
          const named = { id: settled.set.id, name: settled.set.name, wanted: label };
          next = withSessionSet(
            next,
            claimant,
            { ...named, ...(owner ? { owner } : {}), ...(writerAgent ? { writerAgent } : {}) },
            settled.n,
          );
        }
        return next;
      });
      if (settled.set && settled.isNew && settled.n > 0) {
        const notice = sessionSuffixNotice({
          label,
          taken: sessionSetName(label, settled.n - 1),
          name: settled.set.name,
          root: workspacePath(job.owner),
          url: made.url,
        });
        // Told to the Claude of the session that wrote the file: through the store when it is another session.
        if (claimant !== deps.session) await saveSession(job.key, (e) => withSessionNotice(e, claimant, notice));
        else if (job.trigger.isQuiet) notices.push(notice);
        else lines.push(notice);
      }
      if (settled.set) await settleSessionIssue(job.key, job.owner, claimant, settled.set.id, settled.isNew);
      if (settled.set && settled.isNew) {
        // The session's first document: the person is told what was made, and the claiming session's Claude too.
        const now = (await sessionRoot(job.key))?.sessions[claimant];
        const issue = record.issue ? { ref: record.issue, isTracked: now?.refused === undefined } : null;
        const ownerName = (owner ?? now?.owner)?.name ?? YOU;
        const writerName = (writerAgent ?? now?.writerAgent)?.name ?? null;
        deps.toast(
          newSetToast({
            relpath: workspacePath(job.owner),
            set: settled.set.name,
            issue,
            owner: ownerName,
            writerAgent: writerName,
          }),
        );
        tellDefaultProblems(defaults, { isOwnerRefused, isAgentRefused }, settled.set.name);
        const notice = newSetNotice({
          relpath: workspacePath(job.owner),
          set: settled.set.name,
          issue: issue?.ref ?? null,
          owner: ownerName,
          writerAgent: writerName,
        });
        if (claimant !== deps.session) await saveSession(job.key, (e) => withSessionNotice(e, claimant, notice));
        else if (job.trigger.isQuiet) notices.push(notice);
        else lines.push(notice);
      }
    } catch (error) {
      // The document exists: a set or ticket that didn't settle is left to the session's next document.
      if (error instanceof StoreUnversioned) throw error;
    }
    return [
      syncedNotice({ relpath: job.relpath, title: job.title, number: 1, set: set?.name ?? null, url: made.url }),
      ...lines,
      ...deadNotice(job.relpath, form, 0),
    ];
  }

  /**
   * The set a session's new document ends in, after create_document joined `made.set` (TDD D12): the session's
   * stored set; else, for its first document, a set the create started under its label (at suffix index `from`);
   * else the next free " (n)". `isNew` when this made the session's set, at suffix index `n`.
   */
  async function settleSessionSet(
    job: Job,
    label: string,
    stored: string | null,
    made: CreatedDocument,
    from: number,
  ): Promise<{ set: JoinedSet | null; isNew: boolean; n: number }> {
    const joined = made.set;
    if (stored !== null) {
      if (joined && !joined.created) return { set: joined, isNew: false, n: 0 };
      // The session's set is gone, and its id named a new set (or the set refused the document): out of it, and
      // a set by the label again.
      if (joined) await remoteOn(job.server).removeFromSet(made.documentId);
      const entry = await sessionRoot(job.key);
      return probeSessionSet(job, label, made.documentId, entry ? firstSuffix(entry, label) : 0, MAX_SESSION_SET_TRIES);
    }
    if (joined?.created) return { set: joined, isNew: true, n: from };
    // Someone's set had that name: an earlier session's, or one made by hand. Out of it, and the next name.
    if (joined) await remoteOn(job.server).removeFromSet(made.documentId);
    return probeSessionSet(job, label, made.documentId, from + 1, MAX_SESSION_SET_TRIES - 1);
  }

  // By-session roots told this session that no set name was free.
  const toldNoSessionSet = new Set<string>();

  /** Tries the session's label with suffix indexes from `from` until add_to_set starts a set; at most `tries`. */
  async function probeSessionSet(
    job: Job,
    label: string,
    documentId: string,
    from: number,
    tries: number,
  ): Promise<{ set: JoinedSet | null; isNew: boolean; n: number }> {
    for (let n = from; n < from + tries; n++) {
      let joined: JoinedSet;
      try {
        joined = await remoteOn(job.server).addToSet({ documentIds: [documentId], set: sessionSetName(label, n) });
      } catch (error) {
        if (error instanceof RemoteError && SET_REFUSED.has(error.code)) continue;
        throw error;
      }
      if (joined.created) return { set: joined, isNew: true, n };
      await remoteOn(job.server).removeFromSet(documentId);
    }
    if (!toldNoSessionSet.has(job.owner)) deps.toast(noSessionSetToast(workspacePath(job.owner), label));
    toldNoSessionSet.add(job.owner);
    return { set: null, isNew: false, n: from };
  }

  /**
   * Puts the session's set on the ticket its branch names, once. A ticket Wardby refuses (issue_not_tracked) is
   * recorded and toasted once, and tried again by a later session.
   */
  async function settleSessionIssue(
    key: string,
    root: string,
    claimant: string,
    setId: string,
    isTold = false,
  ): Promise<void> {
    const entry = await sessionRoot(key);
    const record = entry?.sessions[claimant];
    if (!record?.issue || record.attached || record.setId !== setId) return;
    const tried = `${key}\0${claimant}\0${record.issue}`;
    if (refusedIssues.has(tried)) return;
    try {
      await remoteOn(await sessionServer(entry, claimant)).attachIssue({ setId, issue: record.issue });
      await saveSession(key, (e) => withSessionIssue(e, claimant, { attached: true }));
    } catch (error) {
      if (!(error instanceof RemoteError && error.code === "issue_not_tracked")) throw error;
      refusedIssues.add(tried);
      if (!isTold) deps.toast(issueNotTrackedToast(workspacePath(root), record.issue));
      await saveSession(key, (e) => withSessionIssue(e, claimant, { refused: "issue_not_tracked" }));
    }
  }

  // Sessions whose set a move left locked documents behind in, told once this session.
  const toldSessionLeftBehind = new Set<string>();
  // By-session sets told this session that no name was free for a chosen one.
  const toldNoChosenName = new Set<string>();

  /**
   * Moves a session's documents to a set of the name the person chose (as moveSet does for a task folder): every
   * movable document leaves its set and joins one by that name, with the next free " (n)" when another set holds
   * it. A session never joins a set it didn't start. Progress is stored as it stands, so a later sweep finishes.
   */
  async function moveSessionSet(key: string, root: string, claimant: string): Promise<void> {
    const entry = await sessionRoot(key);
    const record = entry?.sessions[claimant];
    if (!entry || !record) return;
    const remote = remoteOn(await sessionServer(entry, claimant));
    // No chosen name: the branch's own.
    const want = record.choice?.set ?? record.label;
    const mine = Object.entries(entry.files).filter(([, file]) => file.session === claimant);
    if (mine.length === 0) return;
    const relpath = workspacePath(root);
    const setIds: Record<string, string | null> = {};
    const locks: Record<string, LockState> = {};
    const setOf = (rel: string): string | null =>
      rel in setIds ? (setIds[rel] ?? null) : (entry.files[rel]?.setId ?? null);
    const movable = () => mine.filter(([rel, file]) => !file.locked && !file.archived && !(rel in locks));
    const leave = async (rel: string, file: FileEntry): Promise<void> => {
      const lock = await leaveSet(remote, file, key);
      if (lock === null) setIds[rel] = null;
      else locks[rel] = lock;
    };
    let target = record.setId;
    let moved: { id: string; name: string } | null = null;
    // Locked documents can't leave the set, so a new name would split it: the set keeps its name.
    if (want !== wantedSetOf(record)) {
      const locked = await lockedAmong(
        remote,
        mine.map(([, file]) => file),
      );
      if (locked.count > 0) {
        const kept = wantedSetOf(record);
        await saveSession(key, (e) => {
          const { set: _set, ...rest } = e.sessions[claimant]?.choice ?? {};
          return withSessionChoice(e, claimant, kept === record.label ? rest : { ...rest, set: kept });
        });
        deps.toast(keepsNameToast(relpath, record.name ?? record.label, locked.count, locked.states));
        return;
      }
    }
    try {
      if (want !== wantedSetOf(record)) {
        for (const [rel, file] of movable()) if (setOf(rel) !== null) await leave(rel, file);
        const first = movable().slice(0, MAX_SET_JOIN);
        if (first.length) {
          const ids = first.map(([, file]) => file.documentId);
          for (let n = 1; n <= MAX_SESSION_SET_TRIES && !moved; n++) {
            let joined: JoinedSet;
            try {
              joined = await remote.addToSet({ documentIds: ids, set: suffixedName(want, n) });
            } catch (error) {
              if (error instanceof RemoteError && SET_REFUSED.has(error.code)) continue;
              throw error;
            }
            if (joined.created) moved = { id: joined.id, name: joined.name };
            // Someone's set of that name: out of it, and the next name.
            else for (const id of ids) await remote.removeFromSet(id);
          }
          if (!moved) {
            // No name was free: the documents go back to the set they left, by its name.
            const back = await remote.addToSet({ documentIds: ids, set: record.name ?? wantedSetOf(record) });
            for (const [rel] of first) setIds[rel] = back.id;
            target = back.id;
            if (!toldNoChosenName.has(key + claimant)) {
              toldNoChosenName.add(key + claimant);
              deps.toast(noSetNameToast(relpath, want));
            }
          } else {
            for (const [rel] of first) setIds[rel] = moved.id;
            target = moved.id;
            const settled = moved;
            await saveSession(key, (e) =>
              withSessionMoved(e, claimant, {
                ...settled,
                wanted: want,
                ...(record.owner ? { owner: record.owner } : {}),
              }),
            );
          }
        }
      }
      if (target === null) return;
      for (const [rel, file] of movable()) if (setOf(rel) !== target && setOf(rel) !== null) await leave(rel, file);
      const joining = movable().filter(([rel]) => setOf(rel) !== target);
      for (let i = 0; i < joining.length; i += MAX_SET_JOIN) {
        const chunk = joining.slice(i, i + MAX_SET_JOIN);
        await remote.addToSet({ documentIds: chunk.map(([, file]) => file.documentId), set: target });
        for (const [rel] of chunk) setIds[rel] = target;
      }
    } finally {
      if (Object.keys(setIds).length || Object.keys(locks).length) {
        await saveSession(key, (e) => withSessionFileSets(e, setIds, locks));
      }
      const left = mine.filter(
        ([rel, file]) =>
          !file.archived && (file.locked || rel in locks) && file.setId !== null && file.setId !== target,
      );
      if (moved && left.length && !toldSessionLeftBehind.has(key + claimant)) {
        toldSessionLeftBehind.add(key + claimant);
        deps.toast(leftBehindToast(relpath, left.length, record.name ?? record.label));
      }
    }
  }

  /**
   * Brings a session's set and ticket in line with what the person chose, before anything else of the sweep: a
   * failed call leaves the rest to the next sweep.
   */
  async function convergeSession(key: string, root: string, claimant: string): Promise<void> {
    // A session's set from before servers were recorded: on the workspace's server, which it now records.
    const server = await claimSessionServer(key, claimant);
    const isChosen = (await sessionRoot(key))?.sessions[claimant]?.choice !== undefined;
    for (const step of [
      async () => {
        if (isChosen) await moveSessionSet(key, root, claimant);
      },
      async () => {
        const record = (await sessionRoot(key))?.sessions[claimant];
        if (!isChosen || !record || record.setId === null) return;
        const ref = ticketWantedOf(record);
        if (ref !== record.issue) {
          if (record.attached && record.issue) {
            try {
              await remoteOn(server).detachIssue({ setId: record.setId, issue: record.issue });
            } catch (error) {
              if (!(error instanceof RemoteError && error.code === "work_not_found")) throw error;
            }
          }
          await saveSession(key, (e) => withSessionTicket(e, claimant, ref));
        }
        await settleSessionIssue(key, root, claimant, record.setId);
      },
      () => settleSessionOwner(key, root, claimant),
      () => settleSessionWriterAgent(key, root, claimant),
    ]) {
      try {
        await step();
      } catch (error) {
        if (error instanceof StoreUnversioned) throw error;
      }
    }
  }

  /** The owner a by-session set's choice names: this session's set moves to it, as a task folder's does. */
  async function settleSessionOwner(key: string, root: string, claimant: string): Promise<void> {
    const entry = await sessionRoot(key);
    const record = entry?.sessions[claimant];
    const want = record?.choice?.owner;
    if (!entry || !record || record.setId === null || want === undefined) return;
    const dropRequest = () =>
      saveSession(key, (e) => {
        const { owner: _o, ...rest } = e.sessions[claimant]?.choice ?? {};
        return withSessionChoice(e, claimant, rest);
      });
    const isSame = record.owner === undefined ? want.name === YOU : record.owner.id === want.id;
    if (isSame) {
      await dropRequest();
      return;
    }
    const mine = Object.entries(entry.files).filter(([, file]) => file.session === claimant);
    const set = record.name ?? record.label;
    let out: Awaited<ReturnType<typeof moveOwner>>;
    try {
      out = await moveOwner(remoteOn(await sessionServer(entry, claimant)), mine, want, {
        relpath: workspacePath(root),
        set,
      });
    } catch (error) {
      const unlinked = (error as { unlinked?: Record<string, string | null> }).unlinked ?? {};
      if (Object.keys(unlinked).length) await saveSession(key, (e) => withFileAgents(e, unlinked));
      throw error;
    }
    await saveSession(key, (e) => {
      let next = withFileAgents(e, out.unlinked);
      if (out.status === "moved") next = withSessionOwner(next, claimant, want);
      if (out.status === "moved" && out.isUnlinked) next = withSessionWriterAgent(next, claimant, null);
      return next;
    });
    if (out.status === "later") return;
    await dropRequest();
    const agent = record.writerAgent ?? null;
    if (out.status === "moved" && out.isUnlinked && agent && !record.choice?.writerAgent) {
      deps.toast(writerAgentRemovedToast(set, want.name, agent.name));
    }
  }

  /** The writer agent a by-session set's choice names, linked to every document of this session's set. */
  async function settleSessionWriterAgent(key: string, root: string, claimant: string): Promise<void> {
    const entry = await sessionRoot(key);
    const record = entry?.sessions[claimant];
    const want = record?.choice?.writerAgent;
    if (!entry || !record || record.setId === null || want === undefined) return;
    const mine = Object.entries(entry.files).filter(([, file]) => file.session === claimant);
    const remote = remoteOn(await sessionServer(entry, claimant));
    const listed = await remote.listOwnDocuments().catch(() => null);
    let result: Awaited<ReturnType<typeof linkAgents>>;
    try {
      result = await linkAgents(remote, mine, want, listed);
    } catch (error) {
      const linked = (error as { linked?: Record<string, string | null> }).linked ?? {};
      if (Object.keys(linked).length) await saveSession(key, (e) => withFileAgents(e, linked));
      throw error;
    }
    const isSame = (record.writerAgent?.id ?? null) === (want?.id ?? null);
    if (Object.keys(result.linked).length > 0 || (!isSame && !result.isRefused)) {
      await saveSession(key, (e) => {
        const linked = withFileAgents(e, result.linked);
        return result.isRefused ? linked : withSessionWriterAgent(linked, claimant, want);
      });
    }
    // Asked for once: a request that is done (or refused) leaves the choice, so nothing asks Wardby again.
    if (result.isRefused || result.skipped === 0) {
      await saveSession(key, (e) => {
        const { writerAgent: _w, ...rest } = e.sessions[claimant]?.choice ?? {};
        return withSessionChoice(e, claimant, rest);
      });
    }
    const told = `${key}\0${claimant}`;
    if (result.isRefused && !toldAgentNotLinked.has(told)) {
      toldAgentNotLinked.add(told);
      deps.toast(writerAgentNotLinkedToast(workspacePath(root), record.name ?? record.label, want?.name ?? ""));
    }
  }

  /** After the settings question changed a by-session set's choice: its name and ticket apply at once. */
  async function applySessionChoiceNow(root: string, claimant: string): Promise<string[]> {
    try {
      const key = sessionRootKey(root);
      await flush(key, "");
      if (!(await isReady(await sessionServer(await sessionRoot(key), claimant)))) return [];
      await convergeSession(key, root, claimant);
      return [];
    } catch (error) {
      return failed(root, workspacePath(root), error);
    }
  }

  // The by-session roots where this session claimed files: lines the leader left for its Claude are read there.
  const claimedIn = new Set<string>();

  /**
   * This session's own tool call wrote the file: it claims it in its by-session root (TDD D11), whether it leads
   * or follows. A file with a document, or claimed by another session, stays theirs. Resolves whether it claimed.
   */
  async function claim(verdict: Extract<PathVerdict, { isSynced: true }>): Promise<boolean> {
    const key = sessionRootKey(verdict.owner);
    await flush(key, "");
    const entry = await sessionRoot(key);
    if (entry?.files[verdict.rel] || entry?.claims[verdict.rel] !== undefined) return false;
    const now = await deps.clock.now();
    await saveSession(key, (e) => withClaim(e, verdict.rel, deps.session, now));
    claimedIn.add(verdict.owner);
    return true;
  }

  /** The by-session files this session's Bash call made or changed are claimed; each root's leader is told. */
  async function claimChanged(changed: readonly string[]): Promise<void> {
    const touched = new Set<SyncRoot>();
    for (const path of changed) {
      const verdict = scanVerdict(path, deps.workspace, deps.roots);
      if (!verdict?.isSynced || verdict.root.group !== "session") continue;
      await claim(verdict);
      touched.add(verdict.root);
    }
    for (const root of touched) if (!leads(root)) await handOver(root, false);
  }

  /**
   * The task folder `owner` (named `name`) is started (TDD D17): its entry is stored, empty, unless it has one.
   * Leader or follower: a start mark records this session's own write, as a claim does. Resolves whether this
   * started it.
   */
  async function startFolder(owner: string): Promise<boolean> {
    const f = await folderOf(owner);
    await flush(f.key, f.want);
    if ((await current(f.key, f.want)) !== null) return false;
    // updateEntry writes emptyFolder(want) when the key is unset; a session that started it meanwhile keeps its own.
    // The folder's set goes to the workspace's server, and stays there (R5).
    await save(f.key, f.want, (e) => withSetServer(e, f.server));
    return true;
  }

  /** The task folders where this session's Bash call made or changed Markdown, and that have no entry, start. */
  async function startChanged(changed: readonly string[]): Promise<void> {
    if (changed.length === 0) return;
    const keys = new Set(await deps.store.keys());
    const picked = foldersToStart(changed, deps.workspace, deps.roots, (owner) => keys.has(folderKey(owner)));
    for (const { owner } of picked) await enqueue(owner, () => startFolder(owner));
  }

  /**
   * Claude's Write, Edit or NotebookEdit of `path` while the workspace is off (TDD D18): Markdown that would sync is
   * remembered, in memory only, for this session's /wardby-sync on; the first one this session tells Claude, by its
   * path only. No store, file or Wardby call.
   */
  function rememberWhileOff(path: string): string[] {
    const verdict = scanVerdict(path, deps.workspace, deps.roots);
    // Not under a root, not Markdown that syncs, or a store without versions (off for that reason, with its own
    // toast once sync is tried).
    if (!verdict?.isSynced || !hasVersions) return [];
    wroteWhileOff.add(path);
    if (isToldOff) return [];
    isToldOff = true;
    return [offNotice(workspacePath(path))];
  }

  /**
   * At this session's /wardby-sync on: each path it wrote while off starts its task folder (TDD D17), or is claimed
   * in its by-session root (D11), leader or follower. A path whose store write failed is kept for the next on; a
   * store without versions throws.
   */
  async function startRemembered(): Promise<void> {
    for (const path of [...wroteWhileOff]) {
      const verdict = scanVerdict(path, deps.workspace, deps.roots);
      try {
        if (verdict?.isSynced && verdict.root.group === "session") await claim(verdict);
        else if (verdict?.isSynced) await enqueue(verdict.owner, () => startFolder(verdict.owner));
        wroteWhileOff.delete(path);
      } catch (error) {
        if (error instanceof StoreUnversioned) throw error;
      }
    }
  }

  /**
   * A folder's entries for a Bash snapshot. A folder that isn't there lists as empty; any other failure throws, so a
   * snapshot that couldn't look is no snapshot, and never makes every file look new.
   */
  async function listForSnapshot(path: string): Promise<readonly ListingEntry[]> {
    return deps.fs.list(path).catch((error: unknown) => {
      if (error instanceof Error && /\b(ENOENT|ENOTDIR)\b/.test(error.message)) return [];
      throw error;
    });
  }

  /** The Markdown at most MAX_DEPTH folders below `dir`, by size and time, into `out`: listings only, no reads. */
  async function snapshotTree(dir: string, depth: number, out: Map<string, { size: number; mtimeMs: number }>) {
    for (const entry of await listForSnapshot(dir)) {
      const verdict = listingVerdict(entry, depth);
      const path = `${dir}/${entry.name}`;
      if (verdict === "descend") await snapshotTree(path, depth + 1, out);
      else if (verdict === "file") out.set(path, { size: entry.size, mtimeMs: entry.mtimeMs });
    }
  }

  /**
   * Each Markdown file under every root, by size and time: the before and after of a Bash call. Listings only (one
   * $.fs.list per folder), so a command that touches nothing costs no reads.
   */
  async function snapshot(): Promise<Snapshot> {
    const out = new Map<string, { size: number; mtimeMs: number }>();
    for (const root of deps.roots) {
      const base = rootPath(root);
      if (root.group === "session") {
        await snapshotTree(base, 0, out);
        continue;
      }
      for (const entry of await listForSnapshot(base)) {
        // As an entry one folder down: a folder is a task folder; a file outside one never syncs.
        if (listingVerdict(entry, 1) === "descend") await snapshotTree(`${base}/${entry.name}`, 0, out);
      }
    }
    return out;
  }

  /** Lines the leader left in the store for this session's Claude (its set got a suffix); each taken once. */
  async function takeStored(): Promise<string[]> {
    const out: string[] = [];
    for (const root of claimedIn) {
      const key = sessionRootKey(root);
      const waiting = (await sessionRoot(key))?.sessions[deps.session]?.notices ?? [];
      if (waiting.length === 0) continue;
      await saveSession(key, (e) => withoutSessionNotices(e, deps.session, waiting.length));
      out.push(...waiting);
    }
    return out;
  }

  /** A document's page as Wardby last gave it, else its path. */
  const pageOf = (documentId: string): string => pages.get(documentId) ?? `/d/${documentId}`;

  /**
   * A synced file. One back at the path of a document the sync archived (it was deleted) unarchives it first
   * (TDD "A rename is a disappearance…"), then syncs as any other.
   */
  async function update(job: Job, held: FileEntry): Promise<string[]> {
    if (!held.archived) return compare(job, held);
    const file = withoutArchived(held);
    // Archived by someone in Wardby too (locked): the lock stands, and the file doesn't publish.
    if (held.locked) {
      await saveFile(job, file);
      return compare(job, file);
    }
    try {
      await remoteOn(job.server).archiveDocument(held.documentId, false);
    } catch (error) {
      // Unarchived in Wardby already.
      if (!(error instanceof RemoteError && error.code === "document_review_state_invalid")) throw error;
    }
    await saveFile(job, file);
    return [unarchivedNotice(job.relpath, job.title, pageOf(held.documentId)), ...(await compare(job, file))];
  }

  /** A synced file: compares the two facts, did the file change and did Wardby change (TDD D3). */
  async function compare(job: Job, held: FileEntry): Promise<string[]> {
    let file = held;
    const isLocal = job.facts.hash !== file.hash;
    const listed = job.trigger.listed?.get(file.documentId);
    // Locked in Wardby: no more publishes, and no calls, until a sweep that asks Wardby sees the state change.
    if (file.locked) {
      if (job.trigger.kind !== "check")
        return isLocal && job.trigger.kind === "write" ? [notSyncedNotice(job.relpath, "document_locked")] : [];
      if (listed && lockOf(listed.reviewState)) return [];
      const state = await remoteOn(job.server).getDocumentState(file.documentId);
      if (lockOf(state.reviewState)) return [];
      file = withoutLock(file);
      await saveFile(job, file);
    }
    const now = await deps.clock.now();
    // A change within the batch window of the file's last version waits, and publishes with the batch (D5).
    if (isLocal && job.trigger.batch && (batcher.isHeld(job.path) || batcher.isRecent(job.path, now))) {
      // Held for another session's save (a quiet sweep): its publish tells this Claude nothing, unless this
      // session saves the file too before it goes.
      if (!job.trigger.isQuiet) quietHeld.delete(job.path);
      else if (!batcher.isHeld(job.path)) quietHeld.add(job.path);
      batcher.hold(job.path);
      return [];
    }
    // A write checks Wardby only before it publishes (TDD "What each trigger scans"); a Read checks to pull.
    if (job.trigger.kind === "write" && !isLocal) return seen(job, file);
    if (job.trigger.kind === "read" && !isLocal) {
      const at = readCheckedAt.get(job.path);
      if (at !== undefined && now - at < READ_RECHECK_MS) return [];
    }
    // A sweep that asks Wardby skips a document whose listed change is the one this sync last saw.
    if (job.trigger.kind === "check" && !isLocal && listed && listed.updatedAt === file.syncedAt) {
      return seen(job, file);
    }
    const state = await remoteOn(job.server).getDocumentState(file.documentId);
    pages.set(file.documentId, state.url);
    if (job.trigger.kind === "read") readCheckedAt.set(job.path, now);
    const isWardby = state.currentVersion > file.number;
    if (!isLocal && !isWardby) return seen(job, file, listed?.updatedAt);
    if (!isLocal) return pull(job, file, state.currentVersion);
    const locked = lockOf(state.reviewState);
    if (locked) return lock(job, file, locked);
    if (!isWardby) return publish(job, file, file.number, state.url);
    // Both changed: once Claude has saved since being told of this version, its file is the merge.
    if (isMerge(file.conflict, state.currentVersion, job.facts.hash)) {
      return publish(job, file, state.currentVersion, state.url);
    }
    return conflict(job, file, state.currentVersion, { isLocal: true, localHash: job.facts.hash });
  }

  /**
   * Nothing to sync: the entry keeps the file's size and time as seen, so the next sweep doesn't read it again,
   * and the document's listed change, when known.
   */
  async function seen(job: Job, file: FileEntry, syncedAt?: string): Promise<string[]> {
    const same = file.size === job.facts.size && file.mtimeMs === job.facts.mtimeMs;
    if (!same || (syncedAt !== undefined && syncedAt !== file.syncedAt)) {
      await saveFile(job, withSeen(file, { size: job.facts.size, mtimeMs: job.facts.mtimeMs, syncedAt }));
    }
    return [];
  }

  /** Records the lock, toasts once, and tells Claude the file wasn't synced. */
  async function lock(job: Job, file: FileEntry, locked: NonNullable<FileEntry["locked"]>): Promise<string[]> {
    await saveFile(job, withLocked(file, locked));
    deps.toast(lockedToast(job.relpath, locked));
    return [notSyncedNotice(job.relpath, "document_locked")];
  }

  /**
   * Asks Claude to merge Wardby's version `wardbyNumber` into the file (TDD D6), and records it; the person gets
   * a toast the first time this version meets these local changes. The conflict stays untold until its notice
   * reaches a Claude (`delivered`): a notice that waits for a tool call and is lost, with a session that ended
   * first, is told again.
   */
  async function conflict(
    job: Job,
    file: FileEntry,
    wardbyNumber: number,
    c: { isLocal: boolean; localHash: string },
  ): Promise<string[]> {
    const told = file.conflict;
    const isQuiet = job.trigger.isQuiet === true;
    const isNew = told?.wardbyNumber !== wardbyNumber;
    // A Claude already has the notice for this Wardby version and these local changes.
    const wasTold = !isNew && told.untold !== true && told.localHash === c.localHash;
    if (!wasTold && (isNew || told.localHash !== c.localHash || told.untold !== true)) {
      await saveFile(job, withConflict(file, { wardbyNumber, localHash: c.localHash, untold: true }));
      if (isNew || !isQuiet) deps.toast(conflictToast(job.relpath, c.isLocal));
    }
    // A quiet sweep's lines reach no Claude: the conflict waits, untold, for the next Claude to touch the file.
    if (isQuiet) return [];
    // A sweep (Bash, session start, turn end) meets an unresolved conflict again and again: a Claude already told of
    // this Wardby version and these local changes isn't told again. A Read or save of the file still tells it.
    if (job.trigger.isSweep === true && wasTold) return [];
    const entry = await entryAt(job.key, job.wanted);
    const line = conflictLines(job.path, job.relpath, job.title, job.owner, entry, file, wardbyNumber, c.isLocal);
    if (!wasTold) {
      untoldLines.set(line, {
        owner: job.owner,
        key: job.key,
        wanted: job.wanted,
        rel: job.rel,
        documentId: file.documentId,
        wardbyNumber,
        localHash: c.localHash,
      });
    }
    return [line];
  }

  /**
   * Records as told each conflict whose notice is among `lines`, now on their way to Claude, unless the file's
   * conflict moved on meanwhile. Queued on each folder's queue at once, so a later sync of the file sees it told.
   */
  function delivered(lines: readonly string[]): Promise<void> {
    const saves: Promise<void>[] = [];
    for (const line of lines) {
      const tell = untoldLines.get(line);
      if (!tell) continue;
      untoldLines.delete(line);
      const told = enqueue(tell.owner, () =>
        saveAny(tell.key, tell.wanted, (e) => {
          const now = e.files[tell.rel];
          const c = now?.conflict;
          if (!now || now.documentId !== tell.documentId || c?.untold !== true) return e;
          if (c.wardbyNumber !== tell.wardbyNumber || c.localHash !== tell.localHash) return e;
          return withEntryFile(
            e,
            tell.rel,
            withConflict(now, { wardbyNumber: c.wardbyNumber, localHash: c.localHash }),
          );
        }),
      );
      saves.push(told.catch(() => {}));
    }
    return Promise.all(saves).then(() => {});
  }

  /** `lines` as they go to Claude: each conflict among them is recorded as told. */
  function handed(lines: string[]): string[] {
    void delivered(lines);
    return lines;
  }

  /**
   * The conflict notice for Claude (TDD D6), with the set's files mapped from /d/<id> to the relative paths Claude
   * writes for them: Wardby's text links them as /d/<id>.
   */
  function conflictLines(
    path: string,
    relpath: string,
    title: string,
    owner: string,
    entry: StoreEntry | null,
    file: FileEntry,
    wardbyNumber: number,
    isLocal: boolean,
  ): string {
    // The set's files: a task folder's, or in a by-session root those of the same set.
    const isSameSet = (other: FileEntry) => !entry || !isSessionRoot(entry) || other.setId === file.setId;
    const files = Object.entries<FileEntry>(entry?.files ?? {})
      .filter(([, other]) => !other.archived && isSameSet(other))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, MAX_CONFLICT_LINKS);
    const links = files.map(([rel, other]) => ({
      documentId: other.documentId,
      link: relativeLink(path, `${owner}/${rel}`),
    }));
    return conflictNotice({
      relpath,
      title,
      documentId: file.documentId,
      wardbyNumber,
      baseNumber: file.number,
      isLocal,
      links,
    });
  }

  /** Publishes the file as the version after `baseNumber`, its links to synced files as /d/<id> (`form`). */
  async function publish(
    job: Job,
    file: FileEntry,
    baseNumber: number,
    url: string,
    known?: PublishForm,
  ): Promise<string[]> {
    const form = known ?? (await formOf(job.markdown, job.path));
    if (isTooLarge(form.text)) return tooLarge(job);
    const remote = remoteOn(job.server);
    let number: number;
    try {
      number = await remote.publishVersion({ documentId: file.documentId, baseNumber, markdown: form.text });
    } catch (error) {
      const code = error instanceof RemoteError ? error.code : "";
      if (code === "document_locked") {
        const state = await remote.getDocumentState(file.documentId).catch(() => null);
        return lock(job, file, lockOf(state?.reviewState ?? null) ?? "approved");
      }
      if (code === "document_version_conflict" || code === "document_base_unavailable") {
        // Someone published after the pre-check: the same conflict as one the pre-check sees.
        const state = await remote.getDocumentState(file.documentId);
        if (state.currentVersion > file.number) {
          return conflict(job, file, state.currentVersion, { isLocal: true, localHash: job.facts.hash });
        }
      }
      throw error;
    }
    await sent(job.path);
    if (number > baseNumber + 1) return merged(job, file, number);
    await saveFile(job, fromPublish(file, number, job.facts, await sentOf(form), url));
    return [
      syncedNotice({ relpath: job.relpath, title: job.title, number, set: await setName(job), url }),
      ...deadNotice(job.relpath, form, file.deadLinks ?? 0),
    ];
  }

  /**
   * The set name as stored, for the synced line: the folder's, or in a by-session root the file's session's (when
   * the file is in it); null while there is none.
   */
  async function setName(job: Job): Promise<string | null> {
    return setNameIn(await entryAt(job.key, job.wanted), job.rel);
  }

  /** The set name `entry` stores for its file `rel`: the folder's, or the file's session's; null while none. */
  function setNameIn(entry: StoreEntry | null, rel: string): string | null {
    if (!entry) return null;
    if (!isSessionRoot(entry)) return entry.set.id ? entry.set.name : null;
    const file = entry.files[rel];
    const record = file ? entry.sessions[file.session] : undefined;
    return record?.setId && record.setId === file?.setId ? record.name : null;
  }

  /** A version written into the file: the file's facts as written (local form), Wardby's text's, and its links. */
  type Written = { facts: FileFacts; sent: SentFacts; form: PublishForm };

  /**
   * Wardby's version `number` written into the file, only while the file still stands as the job read it, with
   * each /d/<id> of a followed document as the relative path to its file (TDD D14). Resolves what was written,
   * or null when the file changed meanwhile, or "unwritable" when the text can't be written as Wardby holds it.
   */
  async function writeBack(job: Job, file: FileEntry, number: number): Promise<Written | null | "unwritable"> {
    const text = await remoteOn(job.server).getVersionText(file.documentId, number);
    if (text === null || isNeutralised(text)) return "unwritable";
    if (job.version === undefined) return null;
    const paths = await documentPaths();
    const local = localForm(text, job.path, (documentId) => paths.get(documentId));
    const { isSet } = await deps.fs.write(job.path, local, { ifVersion: job.version });
    if (!isSet) return null;
    const stat = await deps.fs.stat(job.path).catch(() => null);
    const form = await formOf(local, job.path);
    return {
      facts: {
        hash: await hashOf(local),
        size: stat?.size ?? job.facts.size,
        mtimeMs: stat?.mtimeMs ?? job.facts.mtimeMs,
      },
      sent: await sentOf(form, text),
      form,
    };
  }

  /** The file is unchanged and Wardby has a newer version: Wardby leads, so its text goes into the file. */
  async function pull(job: Job, file: FileEntry, number: number): Promise<string[]> {
    const written = await writeBack(job, file, number);
    if (written === "unwritable") return conflict(job, file, number, { isLocal: false, localHash: job.facts.hash });
    // The file changed since it was read: the next trigger syncs what it holds now.
    if (written === null) return [];
    const syncedAt = job.trigger.listed?.get(file.documentId)?.updatedAt;
    await saveFile(job, withSeen(fromPull(file, number, written.facts, written.sent), { ...written.facts, syncedAt }));
    return [
      pulledNotice(job.relpath, number, job.trigger.kind === "read" && !job.trigger.isLate),
      ...deadNotice(job.relpath, written.form, file.deadLinks ?? 0),
    ];
  }

  /**
   * The server merged the publish with a version someone else made meanwhile, as `number`: the merge goes into
   * the file when the file is still what was sent; else Claude merges, from the version before the publish.
   */
  async function merged(job: Job, file: FileEntry, number: number): Promise<string[]> {
    const written = await writeBack(job, file, number);
    if (written !== null && written !== "unwritable") {
      await saveFile(job, fromPull(file, number, written.facts, written.sent));
      return [mergedNotice(job.relpath, number), ...deadNotice(job.relpath, written.form, file.deadLinks ?? 0)];
    }
    const now = written === null ? await deps.fs.read(job.path).catch(() => null) : job.markdown;
    const localHash = typeof now === "string" ? await hashOf(now) : job.facts.hash;
    return conflict(job, file, number, { isLocal: true, localHash });
  }

  /** A file in a task folder as a sweep listed it. */
  type ListedFile = { path: string; rel: string; size: number; mtimeMs: number };
  /** A task folder as a sweep found it: its Markdown, what it skipped and why, and its entry. */
  type FolderScan = {
    owner: string;
    name: string;
    files: ListedFile[];
    skipped: { rel: string; reason: NotSyncedReason }[];
    entry: FolderEntry | null;
  };
  /** A by-session root as a sweep found it: its Markdown, what it skipped and why, and its entry. */
  type SessionScan = {
    owner: string;
    files: ListedFile[];
    skipped: { rel: string; reason: NotSyncedReason }[];
    entry: SessionRootEntry | null;
  };
  /** A task folder (or by-session root) the store follows that a sweep no longer finds. */
  type MissingFolder = { owner: string; key: string; entry: StoreEntry };
  /**
   * Everything under the roots: task folders, by-session roots, entries outside task folders, what the limits
   * leave out, and the followed task folders and by-session roots that are missing.
   */
  type Survey = {
    folders: FolderScan[];
    sessions: SessionScan[];
    loose: { path: string; isDir: boolean; reason: NotSyncedReason }[];
    over: OverLimits;
    missing: MissingFolder[];
  };

  /**
   * How the limits (TDD D13) count a by-session root: each session's files as one set, under a name of its own
   * (`over` holds them so).
   */
  const sessionGroup = (root: string, session: string): string => `${root}\u0001${session}`;

  /** A folder's entries in name order; none when it is missing or can't be listed. */
  async function listOf(path: string): Promise<ListingEntry[]> {
    const entries = await deps.fs.list(path).catch(() => []);
    return [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  /** A task folder's (or by-session root's) Markdown at most MAX_DEPTH folders down, and what the scan rules skip (TDD D13). */
  async function walkTree(owner: string): Promise<Pick<FolderScan, "files" | "skipped">> {
    const scan: Pick<FolderScan, "files" | "skipped"> = { files: [], skipped: [] };
    async function walk(dir: string, prefix: string, depth: number): Promise<void> {
      for (const entry of await listOf(dir)) {
        const rel = `${prefix}${entry.name}`;
        const verdict = listingVerdict(entry, depth);
        if (verdict === "config") continue;
        if (verdict === "descend") await walk(`${dir}/${entry.name}`, `${rel}/`, depth + 1);
        else if (verdict === "file") {
          scan.files.push({ path: `${dir}/${entry.name}`, rel, size: entry.size, mtimeMs: entry.mtimeMs });
        } else if (verdict !== "hidden" || entry.kind === "dir") {
          // Hidden files (.DS_Store and the like) aren't worth a line; a hidden folder is.
          scan.skipped.push({ rel: entry.kind === "dir" ? `${rel}/` : rel, reason: verdict });
        }
      }
    }
    await walk(owner, "", 0);
    return scan;
  }

  /** The task folder's Markdown at most MAX_DEPTH folders down, what the scan rules skip, and its entry. */
  async function scanFolder(owner: string, name: string): Promise<FolderScan> {
    const tree = await walkTree(owner);
    return { owner, name, ...tree, entry: await current(folderKey(owner), "") };
  }

  /** Whether the folder `path` is there: its parent lists it as a folder. */
  async function isFolderThere(path: string): Promise<boolean> {
    const at = path.lastIndexOf("/");
    const name = path.slice(at + 1);
    return (await listOf(path.slice(0, at) || "/")).some((e) => e.name === name && e.kind === "dir" && !e.isLink);
  }

  /**
   * A by-session root as a sweep sees it; null when the root isn't there (its entry, if any, is then missing).
   * Its files count against the limits per session (`perRoot`).
   */
  async function scanSessionRoot(base: string, perRoot: ScannedFolder[][]): Promise<SessionScan | null> {
    if (!(await isFolderThere(base))) return null;
    const tree = await walkTree(base);
    const entry = await sessionRoot(sessionRootKey(base));
    const groups = new Map<string, { followed: number; fresh: string[] }>();
    for (const file of tree.files) {
      const known = entry?.files[file.rel];
      const claimant = known ? known.session : entry?.claims[file.rel];
      if (claimant === undefined) continue;
      const group = groups.get(claimant) ?? { followed: 0, fresh: [] };
      if (known) group.followed += 1;
      else group.fresh.push(file.rel);
      groups.set(claimant, group);
    }
    perRoot.push(
      [...groups].map(([session, group]) => ({
        owner: sessionGroup(base, session),
        isFollowed: group.followed > 0,
        followed: group.followed,
        fresh: group.fresh,
      })),
    );
    return { owner: base, ...tree, entry };
  }

  /**
   * Lists the by-folder roots `isIn` picks (all by default): one $.fs.list per folder, and one store read per task
   * folder.
   */
  async function survey(isIn: (root: SyncRoot) => boolean = () => true): Promise<Survey> {
    const folders: FolderScan[] = [];
    const sessions: SessionScan[] = [];
    const loose: Survey["loose"] = [];
    const perRoot: ScannedFolder[][] = [];
    const missing: MissingFolder[] = [];
    let keys: string[] | null = null;
    for (const root of deps.roots) {
      if (!isIn(root)) continue;
      const base = resolvePath(deps.workspace, root.path);
      if (root.group === "session") {
        const scan = await scanSessionRoot(base, perRoot);
        if (scan) sessions.push(scan);
        else {
          const entry = await sessionRoot(sessionRootKey(base));
          if (entry) missing.push({ owner: base, key: sessionRootKey(base), entry });
        }
        continue;
      }
      const scanned: ScannedFolder[] = [];
      const present = new Set<string>();
      for (const entry of await listOf(base)) {
        const path = `${base}/${entry.name}`;
        // As an entry one folder down: a folder is a task folder, and a file is in none.
        const verdict = listingVerdict(entry, 1);
        if (verdict === "descend") {
          present.add(entry.name);
          const scan = await scanFolder(path, entry.name);
          folders.push(scan);
          // A folder no session started (TDD D17) never syncs, so it takes none of the limits' room.
          if (scan.entry === null) continue;
          scanned.push({
            owner: path,
            isFollowed: scan.entry !== null,
            followed: scan.files.filter((file) => scan.entry?.files[file.rel]).length,
            fresh: scan.files.filter((file) => !scan.entry?.files[file.rel]).map((file) => file.rel),
          });
        } else if (verdict === "file") loose.push({ path, isDir: false, reason: "no task folder" });
        else if (verdict !== "config" && (verdict !== "hidden" || entry.kind === "dir")) {
          loose.push({ path, isDir: entry.kind === "dir", reason: verdict });
        }
      }
      perRoot.push(scanned);
      // Task folders the store follows under this root that are gone (or the root itself is).
      keys ??= await deps.store.keys();
      const prefix = folderKey(`${base}/`);
      for (const key of keys) {
        const name = key.startsWith(prefix) ? key.slice(prefix.length) : "";
        if (name === "" || name.includes("/") || present.has(name)) continue;
        const entry = await current(key, "");
        if (entry) missing.push({ owner: `${base}/${name}`, key, entry });
      }
    }
    return { folders, sessions, loose, over: overLimits(perRoot), missing };
  }

  /**
   * One sweep: every started task folder (one with an entry, TDD D17) runs one job on its queue, which brings its
   * set and ticket in line and syncs each file whose size or time changed. A folder no session wrote Markdown in is
   * left alone. A `check` trigger also asks Wardby which of the person's documents changed (list_documents), and
   * checks those.
   */
  async function sweepAll(trigger: Trigger): Promise<string[]> {
    if (isStoreUnversioned || leading.size === 0) return [];
    trigger.isSweep = true;
    let found: Survey;
    try {
      found = await survey(leads);
    } catch (error) {
      return error instanceof StoreUnversioned ? failed("", "", error) : [];
    }
    if (found.over.files.size > 0 && !isToldOverLimit) {
      isToldOverLimit = true;
      deps.toast(overLimitToast(found.over.files.size));
    }
    const work = found.folders.filter((scan) => !found.over.folders.has(scan.owner) && scan.entry !== null);
    // A by-session root syncs only what a session claimed or synced: one with no entry has nothing to do.
    const sessionWork = found.sessions.filter((scan) => scan.entry !== null);
    // A missing folder is seen once, and its entry dropped after GONE_PRUNE_MS; meanwhile it costs nothing.
    const now = await deps.clock.now();
    found.missing = found.missing.filter((m) => m.entry.goneAt === undefined || now - m.entry.goneAt > GONE_PRUNE_MS);
    const isIdle = work.length === 0 && sessionWork.length === 0 && found.missing.length === 0;
    if (isIdle) return [];
    if (trigger.kind === "check") {
      // Each connected server that holds documents of these sets is asked which of the person's documents changed.
      const listed = new Map<string, ListedDocument>();
      let isListed = false;
      for (const server of await serversOf(work, sessionWork)) {
        if (!(await isReady(server))) continue;
        const rows = await remoteOn(server)
          .listOwnDocuments()
          .catch(() => undefined);
        if (!rows) continue;
        isListed = true;
        for (const [documentId, row] of rows) {
          listed.set(documentId, row);
          pages.set(documentId, row.url);
        }
      }
      if (isListed) trigger.listed = listed;
    }
    // Renames, moves and deletes first, so each folder's job finds its entries where the files are now.
    // A new path paired as a rename is never created as a new document: a move that failed is tried again later.
    const renamed = new Set<string>();
    const moved = await applyMoves(found, renamed).catch(() => [] as string[]);
    const jobs = [
      ...work.map((scan) =>
        enqueue(scan.owner, () => sweepFolder(scan, found.over, trigger, renamed)).catch(() => [] as string[]),
      ),
      ...sessionWork.map((scan) =>
        enqueue(scan.owner, () => sweepSession(scan, found.over, trigger, renamed)).catch(() => [] as string[]),
      ),
    ];
    const lines = [...moved, ...(await Promise.all(jobs)).flat(), ...(await relinkCreated())];
    tellOutage();
    return lines;
  }

  /** The servers the documents of these task folders and by-session roots are on. */
  async function serversOf(folders: readonly FolderScan[], sessions: readonly SessionScan[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (const scan of folders) {
      if (scan.entry && Object.keys(scan.entry.files).length > 0) {
        out.add(await setServerOf(scan.entry));
      }
    }
    for (const scan of sessions) {
      for (const file of Object.values(scan.entry?.files ?? {})) out.add(await sessionServer(scan.entry, file.session));
    }
    return out;
  }

  /** A followed file a sweep no longer finds: in a task folder still there, or in one that is missing. */
  type GoneFile = {
    /** The server its document is on. */
    server: string;
    path: string;
    owner: string;
    key: string;
    wanted: string;
    rel: string;
    file: FileEntry;
    isFolderGone: boolean;
  };
  /** A Markdown file a sweep found with no entry: new, or the new path of a renamed one. */
  type FreshFile = { path: string; owner: string; name: string; rel: string };

  // Files told of once this session: moved into another folder while their document is locked.
  const toldMovedLocked = new Set<string>();

  const workspacePath = (path: string): string => relativeTo(deps.workspace, path) ?? path;

  /**
   * The sweep's renames and deletes (TDD "A rename is a disappearance and an appearance with the same hash in one
   * sweep"): followed files gone and files new in this sweep pair by hash, then by a renamed folder's prefix. A
   * pair keeps its document: renamed in its folder, or moved into the new folder's set. A gone file left over is
   * archived when its task folder is still there; a missing task folder is only marked gone, and changes nothing
   * in Wardby. Adds each paired new path to `renamed`. Resolves the lines for Claude.
   */
  async function applyMoves(found: Survey, renamed: Set<string>): Promise<string[]> {
    const gone: GoneFile[] = [];
    // Whether each server can be called now: a document on one that isn't connected waits, as its file's sync does.
    const ready = new Map<string, boolean>();
    const isUp = async (server: string): Promise<boolean> => {
      if (!ready.has(server)) ready.set(server, await isReady(server));
      return ready.get(server) === true;
    };
    for (const scan of found.folders) {
      if (!scan.entry) continue;
      const server = await setServerOf(scan.entry);
      if (!(await isUp(server))) continue;
      const present = new Set(scan.files.map((file) => file.rel));
      for (const [rel, file] of Object.entries(scan.entry.files)) {
        if (file.archived || present.has(rel)) continue;
        const path = `${scan.owner}/${rel}`;
        // Only a file that is really gone: a listing that failed deletes nothing.
        const isThere = await deps.fs.stat(path).then(
          () => true,
          () => false,
        );
        if (isThere) continue;
        const wanted = scan.entry.set.wanted;
        const key = folderKey(scan.owner);
        gone.push({ server, path, owner: scan.owner, key, wanted, rel, file, isFolderGone: false });
      }
    }
    for (const scan of found.sessions) {
      if (!scan.entry) continue;
      const present = new Set(scan.files.map((file) => file.rel));
      for (const [rel, file] of Object.entries(scan.entry.files)) {
        if (file.archived || present.has(rel)) continue;
        const path = `${scan.owner}/${rel}`;
        const isThere = await deps.fs.stat(path).then(
          () => true,
          () => false,
        );
        if (isThere) continue;
        const server = await sessionServer(scan.entry, file.session);
        if (!(await isUp(server))) continue;
        const key = sessionRootKey(scan.owner);
        gone.push({ server, path, owner: scan.owner, key, wanted: "", rel, file, isFolderGone: false });
      }
    }
    for (const m of found.missing) {
      if (m.entry.goneAt !== undefined) continue;
      for (const [rel, file] of Object.entries<FileEntry>(m.entry.files)) {
        if (file.archived) continue;
        const wanted = wantedOf(m.entry);
        const server = isSessionRoot(m.entry)
          ? await sessionServer(m.entry, m.entry.files[rel]?.session)
          : await setServerOf(m.entry);
        const path = `${m.owner}/${rel}`;
        gone.push({ server, path, owner: m.owner, key: m.key, wanted, rel, file, isFolderGone: true });
      }
    }

    const lines: string[] = [];
    const paired = new Set<string>();
    if (gone.length > 0) {
      // New files are read for their hash only when something is gone.
      const fresh = new Map<string, FreshFile & { hash: string }>();
      for (const scan of found.folders) {
        // A folder no session started takes no document over: a file moved into it leaves its document archived.
        if (!scan.entry) continue;
        for (const file of scan.files) {
          if (scan.entry?.files[file.rel]) continue;
          const text = await deps.fs.read(file.path).catch(() => null);
          if (typeof text !== "string") continue;
          const hash = await hashOf(text);
          fresh.set(file.path, { path: file.path, owner: scan.owner, name: scan.name, rel: file.rel, hash });
        }
      }
      // In a by-session root only a claimed file is new: one no session wrote never takes a document over.
      for (const scan of found.sessions) {
        for (const file of scan.files) {
          if (scan.entry?.files[file.rel] || scan.entry?.claims[file.rel] === undefined) continue;
          const text = await deps.fs.read(file.path).catch(() => null);
          if (typeof text !== "string") continue;
          const hash = await hashOf(text);
          fresh.set(file.path, { path: file.path, owner: scan.owner, name: "", rel: file.rel, hash });
        }
      }
      const byPath = new Map(gone.map((g) => [g.path, g]));
      const pairs = pairRenames(
        gone.map((g) => ({ path: g.path, hash: g.file.hash })),
        [...fresh.values()],
      );
      // A renamed task folder keeps its set, its name and its ticket: its documents are renamed within it. The
      // folder's name decides nothing, so a rename moves nothing in Wardby.
      const keeping = new Set<string>();
      const asked = new Set<string>();
      for (const { from, to } of pairs) {
        const g = byPath.get(from) as GoneFile;
        const f = fresh.get(to) as FreshFile;
        const group = `${g.owner}\0${f.owner}`;
        if (g.owner === f.owner || !g.isFolderGone || sessionRoots.includes(f.owner) || asked.has(group)) continue;
        asked.add(group);
        if (await enqueue(f.owner, () => keepFolderSet(g, f)).catch(() => false)) keeping.add(group);
      }
      const jobs = pairs.map(({ from, to }) => {
        const g = byPath.get(from) as GoneFile;
        const f = fresh.get(to) as FreshFile;
        paired.add(from);
        renamed.add(to);
        const job =
          g.owner === f.owner
            ? () => renameIn(g, f)
            : sessionRoots.includes(f.owner)
              ? () => moveIntoSession(g, f, renamed)
              : keeping.has(`${g.owner}\0${f.owner}`)
                ? () => renameKept(g, f)
                : () => moveFile(g, f, renamed);
        return enqueue(f.owner, job).catch(() => [] as string[]);
      });
      lines.push(...(await Promise.all(jobs)).flat());
    }

    // Deleted files of task folders still there: their documents are archived, one folder's on its queue.
    const deleted = new Map<string, GoneFile[]>();
    for (const g of gone) {
      if (g.isFolderGone || paired.has(g.path)) continue;
      deleted.set(g.owner, [...(deleted.get(g.owner) ?? []), g]);
    }
    const archives = [...deleted].map(([owner, files]) =>
      enqueue(owner, async () => {
        const out: string[] = [];
        for (const g of files) out.push(...(await archiveGone(g).catch(() => [] as string[])));
        return out;
      }).catch(() => [] as string[]),
    );
    lines.push(...(await Promise.all(archives)).flat());

    // Task folders missing: marked gone (nothing in Wardby changes), and dropped GONE_PRUNE_MS later.
    const now = await deps.clock.now();
    await Promise.all(
      found.missing.map((m) =>
        enqueue(m.owner, async () => {
          if (m.entry.goneAt === undefined) await saveAny(m.key, wantedOf(m.entry), (e) => withGone(e, now));
          else await prune(m.key, now);
        }).catch(() => undefined),
      ),
    );
    return lines;
  }

  /** Drops the entry of a task folder gone for more than GONE_PRUNE_MS, unless it changed meanwhile. */
  async function prune(key: string, now: number): Promise<void> {
    if (!deps.store.delete || unsaved.count(key) > 0) return;
    const held = await deps.store.get(key, { isVersioned: true });
    const goneAt = readEntry(key, held.value)?.goneAt;
    if (goneAt === undefined || now - goneAt <= GONE_PRUNE_MS) return;
    await deps.store.delete(key, { ifVersion: held.version });
  }

  /** The title a renamed file keeps (its old one), and what its entry stores: null when it equals the new path's. */
  function keptTitle(file: FileEntry, from: string, to: string): { title: string; stored: string | null } {
    const title = file.title ?? titleFor(from);
    return { title, stored: title === titleFor(to) ? null : title };
  }

  /** A file renamed inside its task folder: its entry moves to the new path; same document, same set. */
  async function renameIn(g: GoneFile, f: FreshFile): Promise<string[]> {
    await flush(g.key, g.wanted);
    const entry = await entryAt(g.key, g.wanted);
    const file = entry?.files[g.rel];
    if (!file || file.documentId !== g.file.documentId || entry?.files[f.rel]) return [];
    const { title, stored } = keptTitle(file, g.rel, f.rel);
    await saveAny(g.key, g.wanted, (e) => {
      const next = withRenamed(e, { from: g.rel, to: f.rel, documentId: file.documentId, title: stored });
      // In a by-session root the new path was claimed: it is the same file, in the same session's set.
      return isSessionRoot(next) ? withoutClaims(next, [f.rel]) : next;
    });
    const url = pageOf(file.documentId);
    return [renamedNotice({ from: workspacePath(g.path), to: workspacePath(f.path), title, url })];
  }

  /**
   * A task folder was renamed (the old one is gone, a new one started): the new folder takes over the set, its
   * ticket and its choice; the old entry lets go of the set. The set keeps its name: the folder's name decides
   * nothing. Resolves whether it did (the caller then renames each document within the set); false leaves the files
   * to the usual move (a folder with a set of its own, or an old folder that never made one).
   */
  async function keepFolderSet(g: GoneFile, f: FreshFile): Promise<boolean> {
    const old = await current(g.key, g.wanted);
    const target = await folderOf(f.owner);
    const there = await current(target.key, "");
    // Only into a folder with nothing of its own yet: a set already there is that folder's.
    if (!old || old.set.id === null || !there || there.set.id !== null || Object.keys(there.files).length > 0) {
      return false;
    }
    const before = await choiceOf(g.owner);
    await updateEntry<unknown>(
      deps.store,
      choiceKey(f.owner),
      () => ({}),
      () => before ?? {},
    );
    await save(target.key, old.set.wanted, (e) => ({
      ...e,
      set: { ...old.set },
      issue: old.issue ? { ...old.issue } : null,
    }));
    await save(g.key, g.wanted, (e) => ({ ...e, set: { ...e.set, id: null } }));
    // A set with locked documents can't be moved if the person later renames it: told once, with the rename.
    const locked = await lockedAmong(remoteOn(g.server), Object.values(old.files));
    if (locked.count > 0)
      deps.toast(keptOnRenameToast(workspacePath(f.owner), old.set.name, locked.count, locked.states));
    return true;
  }

  /** A file of a renamed folder whose set was kept: its document stays in that set, and its entry moves to the new folder. */
  async function renameKept(g: GoneFile, f: FreshFile): Promise<string[]> {
    const target = await folderOf(f.owner);
    await flush(target.key, target.want);
    await flush(g.key, g.wanted);
    const there = await current(target.key, target.want);
    const file = (await entryAt(g.key, g.wanted))?.files[g.rel];
    if (!file || file.documentId !== g.file.documentId || file.archived || there?.files[f.rel]) return [];
    const { title, stored } = keptTitle(file, g.rel, f.rel);
    const { title: _old, session: _session, ...rest } = file as FileEntry & { session?: string };
    const moved: FileEntry = { ...rest, ...(stored !== null ? { title: stored } : {}) };
    await save(target.key, target.want, (e) => withFile(e, f.rel, moved));
    await saveAny(g.key, g.wanted, (e) => withoutFile(e, g.rel, file.documentId));
    return [
      renamedNotice({ from: workspacePath(g.path), to: workspacePath(f.path), title, url: pageOf(file.documentId) }),
    ];
  }

  /**
   * A file moved into another task folder, on that folder's queue: its document leaves its set and joins the
   * new folder's (TDD D2's rules for a name), and the entry moves from the old folder's entry (a compare-and-set
   * on the document id) to the new one's. A locked document can't change sets: the old file counts as deleted,
   * and the new one syncs to a new document.
   */
  async function moveFile(g: GoneFile, f: FreshFile, renamed: Set<string>): Promise<string[]> {
    const target = await folderOf(f.owner);
    await flush(target.key, target.want);
    await flush(g.key, g.wanted);
    const there = await current(target.key, target.want);
    // A folder with no set and no name yet has nowhere to take the document: it counts as deleted, and the new file
    // makes a document when its folder starts its set.
    // A document can't move to a set on another server: the old file counts as deleted, and the new one syncs to
    // a new document on its folder's server.
    if (target.want === "" || target.server !== g.server) {
      renamed.delete(f.path);
      return g.isFolderGone ? [] : archiveGone(g);
    }
    const remote = remoteOn(g.server);
    const file = (await entryAt(g.key, g.wanted))?.files[g.rel];
    if (!file || file.documentId !== g.file.documentId || file.archived || there?.files[f.rel]) return [];
    const from = workspacePath(g.path);
    const to = workspacePath(f.path);
    const documentId = file.documentId;
    if (file.locked) return movedLocked(g, f, renamed, from, to, file.locked);

    const targetId = there?.set.id ?? null;
    if (file.setId !== null && file.setId !== targetId) {
      try {
        const left = await remote.removeFromSet(documentId);
        if (left.setDeleted && left.setId) await forgetSet(left.setId, target.key);
      } catch (error) {
        const code = error instanceof RemoteError ? error.code : "";
        if (code === "document_locked") {
          const state = await remote.getDocumentState(documentId).catch(() => null);
          return movedLocked(g, f, renamed, from, to, lockOf(state?.reviewState ?? null) ?? "approved");
        }
        if (code !== "document_not_in_set") throw error;
      }
      // The entry keeps its old set until the move is stored: its folder's set move never pulls it back, and a
      // later sweep that finds the move again hears document_not_in_set, and only joins the new set.
    }
    let joined: JoinedSet | null = null;
    if (targetId !== null && file.setId === targetId) {
      joined = { id: targetId, name: there?.set.name ?? target.want, created: false };
    } else {
      if (targetId !== null) {
        const added = await remote.addToSet({ documentIds: [documentId], set: targetId });
        // The folder's stored set is gone, and its id named a new set: out again, and join by name.
        if (added.created) await remote.removeFromSet(documentId);
        else joined = added;
      }
      joined ??= await joinNamed(target, [documentId], 1);
    }

    const { title, stored } = keptTitle(file, g.rel, f.rel);
    const { title: _old, session: _session, ...rest } = file as FileEntry & { session?: string };
    const moved: FileEntry = { ...rest, ...(stored !== null ? { title: stored } : {}), setId: joined?.id ?? null };
    await save(target.key, target.want, (e) => {
      const next = withFile(e, f.rel, moved);
      if (!joined || next.set.id === joined.id) return next;
      return withFolderSet(next, { id: joined.id, name: joined.name, wanted: target.want });
    });
    await saveAny(g.key, g.wanted, (e) => withoutFile(e, g.rel, documentId));
    await settleIssue(target).catch((error: unknown) => {
      if (error instanceof StoreUnversioned) throw error;
    });
    return [movedNotice({ from, to, title, set: joined?.name ?? null, url: pageOf(documentId) })];
  }

  /**
   * A move into another folder of a file whose document is locked: one toast, then as a delete and a new file. The
   * old document is archived when its folder is still there; the new path is created by its folder's sweep job.
   */
  async function movedLocked(
    g: GoneFile,
    f: FreshFile,
    renamed: Set<string>,
    from: string,
    to: string,
    locked: LockState,
  ): Promise<string[]> {
    if (!toldMovedLocked.has(g.path)) deps.toast(movedLockedToast(from, to, locked));
    toldMovedLocked.add(g.path);
    renamed.delete(f.path);
    return g.isFolderGone ? [] : archiveGone(g);
  }

  /**
   * A synced file moved into a by-session root from elsewhere (a task folder, or another by-session root): it keeps
   * its document and its set (a synced file stays in its set), and becomes a file of the session that claimed its
   * new path.
   */
  async function moveIntoSession(g: GoneFile, f: FreshFile, renamed: Set<string>): Promise<string[]> {
    const key = sessionRootKey(f.owner);
    await flush(key, "");
    await flush(g.key, g.wanted);
    const there = await sessionRoot(key);
    const claimant = there?.claims[f.rel];
    const file = (await entryAt(g.key, g.wanted))?.files[g.rel];
    if (!there || claimant === undefined || there.files[f.rel]) return [];
    // The claiming session's set is on another server: as a delete and a new file.
    if ((await sessionServer(there, claimant)) !== g.server) {
      renamed.delete(f.path);
      return g.isFolderGone ? [] : archiveGone(g);
    }
    if (!file || file.documentId !== g.file.documentId || file.archived) return [];
    const { title, stored } = keptTitle(file, g.rel, f.rel);
    const { title: _old, ...rest } = file;
    const moved: FileEntry = { ...rest, ...(stored !== null ? { title: stored } : {}) };
    await saveSession(key, (e) => withSessionFile(e, f.rel, moved, claimant));
    await saveAny(g.key, g.wanted, (e) => withoutFile(e, g.rel, file.documentId));
    const url = pageOf(file.documentId);
    return [renamedNotice({ from: workspacePath(g.path), to: workspacePath(f.path), title, url })];
  }

  /** A deleted file's document is archived (unless Wardby has it archived already), and its entry says so. */
  async function archiveGone(g: GoneFile): Promise<string[]> {
    const file = (await entryAt(g.key, g.wanted))?.files[g.rel];
    if (!file || file.documentId !== g.file.documentId || file.archived) return [];
    if (file.locked !== "archived") {
      try {
        await remoteOn(g.server).archiveDocument(file.documentId, true);
      } catch (error) {
        // Archived in Wardby already.
        if (!(error instanceof RemoteError && error.code === "document_review_state_invalid")) throw error;
      }
    }
    await saveAny(g.key, g.wanted, (e) => {
      const now = e.files[g.rel];
      return now?.documentId === file.documentId ? withEntryFile(e, g.rel, withArchived(now)) : e;
    });
    return [archivedNotice(workspacePath(g.path), file.title ?? titleFor(g.rel), pageOf(file.documentId))];
  }

  /** A task folder that still holds an old `.wardby.yml` is told once that it is no longer read. */
  async function noticeConfig(f: Folder): Promise<void> {
    try {
      const entry = await current(f.key, f.want);
      if (!entry || entry.configNoticed) return;
      const stat = await deps.fs.stat(`${f.owner}/${FOLDER_CONFIG}`).catch(() => null);
      if (!stat || stat.kind !== "file") return;
      deps.toast(configIgnoredToast(f.relpath));
      await save(f.key, f.want, (e) => ({ ...e, configNoticed: true }));
    } catch (error) {
      if (error instanceof StoreUnversioned) throw error;
    }
  }

  /** One task folder's part of a sweep, on its queue. */
  async function sweepFolder(
    scan: FolderScan,
    over: OverLimits,
    trigger: Trigger,
    renamed: ReadonlySet<string> = new Set(),
  ): Promise<string[]> {
    const lines: string[] = [];
    try {
      const f = await folderOf(scan.owner);
      await flush(f.key, f.want);
      // A folder found missing by an earlier sweep is back: it is followed again.
      if ((await current(f.key, f.want))?.goneAt !== undefined) await save(f.key, f.want, withoutGone);
      // Its set's server isn't connected: its files wait for a later sweep.
      if (!(await isReady(f.server))) return lines;
      await converge(f);
      await noticeConfig(f);
      const entry = await current(f.key, f.want);
      for (const file of scan.files) {
        if (over.files.has(`${scan.owner}\0${file.rel}`)) continue;
        const known = entry?.files[file.rel];
        // The new path of a rename whose move didn't finish: it waits for the move, not a new document.
        if (!known && renamed.has(file.path)) continue;
        // Unchanged since its last sync, by size and time: a stat sweep is done with it, and a check sweep too
        // when the document's listed change (or lock) is the one this sync last saw. A file back where a deleted
        // file's archived document is never skipped: its document is unarchived.
        if (known && !known.archived && known.size === file.size && known.mtimeMs === file.mtimeMs) {
          if (trigger.kind !== "check") continue;
          const listed = trigger.listed?.get(known.documentId);
          if (listed && (known.locked ? lockOf(listed.reviewState) !== null : listed.updatedAt === known.syncedAt)) {
            continue;
          }
        }
        const verdict = scanVerdict(file.path, deps.workspace, deps.roots);
        if (!verdict?.isSynced) continue;
        lines.push(...(await syncFile(file.path, verdict, trigger)));
      }
    } catch (error) {
      if (error instanceof StoreUnversioned) lines.push(...failed("", "", error));
    }
    return lines;
  }

  /**
   * A task folder the write of `written` just started (TDD D17), on its queue after that file's own sync: the
   * folder's other Markdown files sync, within the limits, as a sweep of that one folder.
   */
  async function sweepStarted(owner: string, written: string): Promise<string[]> {
    const found = await survey(leads);
    const scan = found.folders.find((s) => s.owner === owner);
    if (!scan || scan.entry === null || found.over.folders.has(owner)) return [];
    // The written file synced (or failed) a moment ago, and has its own line.
    const others = { ...scan, files: scan.files.filter((file) => file.path !== written) };
    return sweepFolder(others, found.over, { kind: "write", isLate: true, isSweep: true });
  }

  /**
   * One by-session root's part of a sweep, on its queue: its synced files whose size or time changed sync, and
   * the files a session claimed get their documents (TDD D11). It claims nothing: a file no session wrote stays
   * unsynced. Claims of files gone before their documents were made are dropped.
   */
  async function sweepSession(
    scan: SessionScan,
    over: OverLimits,
    trigger: Trigger,
    renamed: ReadonlySet<string> = new Set(),
  ): Promise<string[]> {
    const lines: string[] = [];
    const key = sessionRootKey(scan.owner);
    try {
      await flush(key, "");
      // A root found missing by an earlier sweep is back: it is followed again.
      if ((await sessionRoot(key))?.goneAt !== undefined) await saveSession(key, withoutGone);
      let entry = await sessionRoot(key);
      if (!entry) return [];
      // What the person chose for a session's set applies before the files sync.
      const settling = Object.entries(entry.sessions).filter(
        ([, record]) => record.choice !== undefined || record.setId !== null,
      );
      for (const [id] of settling) {
        if (await isReady(await sessionServer(entry, id))) await convergeSession(key, scan.owner, id);
      }
      if (settling.length) entry = (await sessionRoot(key)) ?? entry;
      for (const file of scan.files) {
        const known = entry.files[file.rel];
        const claimant = known ? known.session : entry.claims[file.rel];
        if (claimant === undefined) continue;
        if (over.files.has(`${sessionGroup(scan.owner, claimant)}\0${file.rel}`)) continue;
        if (!known && renamed.has(file.path)) continue;
        if (known && !known.archived && known.size === file.size && known.mtimeMs === file.mtimeMs) {
          if (trigger.kind !== "check") continue;
          const listed = trigger.listed?.get(known.documentId);
          if (listed && (known.locked ? lockOf(listed.reviewState) !== null : listed.updatedAt === known.syncedAt)) {
            continue;
          }
        }
        const verdict = scanVerdict(file.path, deps.workspace, deps.roots);
        if (!verdict?.isSynced) continue;
        lines.push(...(await syncFile(file.path, verdict, trigger)));
      }
      // A claimed file deleted before the leader made its document: nothing reached Wardby, so the claim goes.
      const listed = new Set(scan.files.map((file) => file.rel));
      const stale: string[] = [];
      for (const rel of Object.keys(entry.claims)) {
        if (listed.has(rel)) continue;
        const isThere = await deps.fs.stat(`${scan.owner}/${rel}`).then(
          () => true,
          () => false,
        );
        if (!isThere) stale.push(rel);
      }
      const now = await deps.clock.now();
      const after = withoutStaleSessions(withoutClaims(entry, stale), now);
      if (after !== entry) await saveSession(key, (e) => withoutStaleSessions(withoutClaims(e, stale), now));
    } catch (error) {
      if (error instanceof StoreUnversioned) lines.push(...failed("", "", error));
    }
    return lines;
  }

  /** Syncs a file whose save waited for its batch, or for an outage to end: now, on its folder's queue. */
  async function syncHeld(path: string): Promise<string[]> {
    batcher.drop(path);
    const isQuiet = quietHeld.delete(path);
    const verdict = scanVerdict(path, deps.workspace, deps.roots);
    if (!verdict?.isSynced || isStoreUnversioned) return [];
    // The lease passed to another session meanwhile: the save is handed over to it.
    if (!leads(verdict.root)) {
      backoff.waiting.delete(path);
      await handOver(verdict.root, false).catch(() => {});
      return [];
    }
    // Another session's save: the session that wrote it hears it from the store (TDD D9), this Claude nothing.
    const trigger: Trigger = { kind: "write", isLate: true, ...(isQuiet ? { isQuiet } : {}) };
    const lines = await enqueue(verdict.owner, () => syncFile(path, verdict, trigger)).catch(() => [] as string[]);
    lines.push(...(await relinkCreated()));
    tellOutage();
    return isQuiet ? [] : lines;
  }

  /**
   * After the creates of a trigger (TDD D15): each followed file whose pendingLinks name a file that just got its
   * document republishes once, on its own folder's queue, so its link opens that document. A republish never
   * creates a document, so files that link to each other can't loop.
   */
  async function relinkCreated(): Promise<string[]> {
    if (created.size === 0) return [];
    const targets = new Set(created);
    created.clear();
    const jobs: Promise<string[]>[] = [];
    try {
      for (const { owner, entry } of await followedEntries()) {
        for (const [rel, file] of Object.entries(entry.files)) {
          if (!file.pendingLinks?.some((target) => targets.has(target))) continue;
          jobs.push(enqueue(owner, () => relinkFile(`${owner}/${rel}`, targets)).catch(() => [] as string[]));
        }
      }
    } catch {
      // The store couldn't be read: the links wait for the file's own next publish.
    }
    return (await Promise.all(jobs)).flat();
  }

  /**
   * One linking file's republish for links: nothing when it has local edits (its own publish relinks) or Wardby
   * is past its version (the pull or conflict runs first); else its published form as the next version, when that
   * changed. Pending links still waiting are kept.
   */
  async function relinkFile(path: string, targets: ReadonlySet<string>): Promise<string[]> {
    const verdict = scanVerdict(path, deps.workspace, deps.roots);
    if (!verdict?.isSynced) return [];
    const relpath = workspacePath(path);
    try {
      const place = await placeOf(verdict);
      await flush(place.key, place.wanted);
      const entry = await entryAt(place.key, place.wanted);
      const file = entry?.files[verdict.rel];
      if (!file?.pendingLinks?.some((target) => targets.has(target))) return [];
      const server =
        place.folder?.server ??
        (await sessionServer(entry && isSessionRoot(entry) ? entry : null, (file as { session?: string }).session));
      if (!(await isReady(server))) return [];
      if (file.archived || file.locked || file.conflict) return [];
      const stat = await deps.fs.stat(path).catch(() => null);
      if (!stat || stat.kind !== "file" || stat.isLink) return [];
      const markdown = await deps.fs.read(path);
      if (typeof markdown !== "string") return [];
      const job: Job = {
        path,
        relpath,
        owner: place.owner,
        folder: place.folder,
        key: place.key,
        wanted: place.wanted,
        rel: verdict.rel,
        title: file.title ?? titleFor(verdict.rel),
        trigger: { kind: "write", isLate: true },
        markdown,
        facts: { hash: await hashOf(markdown), size: stat.size, mtimeMs: stat.mtimeMs },
        version: stat.version,
        server,
      };
      if (job.facts.hash !== file.hash) return [];
      const form = await formOf(markdown, path);
      if ((await hashOf(form.text)) === file.sentHash) {
        await saveFile(job, withPendingLinks(file, form.pending));
        return [];
      }
      const state = await remoteOn(server).getDocumentState(file.documentId);
      pages.set(file.documentId, state.url);
      if (state.currentVersion > file.number || lockOf(state.reviewState)) return [];
      return await publish(job, file, file.number, state.url, form);
    } catch (error) {
      return failed(path, relpath, error);
    }
  }

  /** Once an outage's wait is over, the files that waited for it are tried again; their lines become notices. */
  async function retryWaiting(): Promise<void> {
    if (backoff.waiting.size === 0 || backoff.isWaiting(await deps.clock.now())) return;
    await Promise.all([...backoff.waiting].map((path) => syncHeld(path).then((lines) => notices.push(...lines))));
  }

  /**
   * As a leader, sweeps the roots it leads whose dirty mark another session moved since its last sweep of them.
   * Lines of a sweep for another session's changes reach no Claude here: the session that wrote a file hears it
   * synced from the store (heardSynced), and conflicts wait in the store for the Claude that touches the file next.
   */
  async function sweepDirty(): Promise<void> {
    let isDirty = false;
    let isRemote = false;
    for (const root of deps.roots) {
      const abs = rootPath(root);
      if (!leading.has(abs)) continue;
      const mark = readDirty((await deps.store.get(dirtyKey(abs), { isVersioned: true })).value);
      const since = dirtySince(mark, seenDirty.get(abs) ?? 0);
      if (!since.isDirty) continue;
      seenDirty.set(abs, mark.count);
      isDirty = true;
      isRemote ||= since.isRemote;
    }
    // Another session's saves batch as this session's own do (TDD D5): a burst of edits is one version.
    const trigger: Trigger = { kind: isRemote ? "check" : "write", isLate: true, isQuiet: true, batch: true };
    if (isDirty) await sweepAll(trigger).catch(() => []);
  }

  /**
   * This session's writes in roots another session leads, until the leader synced them (TDD D9): by path, the
   * file's time as written, the version its entry stood at before, and when it was written.
   */
  const awaited = new Map<
    string,
    { verdict: Extract<PathVerdict, { isSynced: true }>; mtimeMs: number; before: string | null; at: number }
  >();

  /**
   * Remembers this session's write of `path`, handed over to the leader, so its Claude hears when the leader
   * synced it. Store and stat reads only.
   */
  async function awaitSync(path: string, verdict: Extract<PathVerdict, { isSynced: true }>): Promise<void> {
    const stat = await deps.fs.stat(path).catch(() => null);
    if (!stat || stat.kind !== "file") return;
    const file = (await entryAt(keyOf(verdict), ""))?.files[verdict.rel];
    const before = file ? `${file.documentId}\0${file.number}` : null;
    awaited.set(path, { verdict, mtimeMs: stat.mtimeMs, before, at: await deps.clock.now() });
  }

  /**
   * The synced line for each awaited write the leader has synced since, as the leader's own write gives it, said
   * once; `only` limits it to those paths. A write the leader found unchanged (same document, same version) is
   * let go with no line, as the leader's own is. One the leader hasn't synced in AWAIT_MS is let go too: a
   * failure there is the leader's to tell. Store reads only.
   */
  async function heardSynced(only?: ReadonlySet<string>): Promise<string[]> {
    if (awaited.size === 0) return [];
    const now = await deps.clock.now();
    const lines: string[] = [];
    for (const [path, w] of [...awaited]) {
      if (only && !only.has(path)) continue;
      // This session leads the root now: its own sweep's line says it.
      if (leads(w.verdict.root)) {
        awaited.delete(path);
        continue;
      }
      const entry = await entryAt(keyOf(w.verdict), "");
      const file = entry?.files[w.verdict.rel];
      if (file && !file.archived && !file.conflict && file.mtimeMs >= w.mtimeMs) {
        awaited.delete(path);
        if (`${file.documentId}\0${file.number}` === w.before) continue;
        const title = file.title ?? titleFor(w.verdict.rel);
        const url = file.url ?? pageOf(file.documentId);
        const set = setNameIn(entry, w.verdict.rel);
        lines.push(syncedNotice({ relpath: workspacePath(path), title, number: file.number, set, url }));
      } else if (now - w.at > AWAIT_MS) awaited.delete(path);
    }
    return lines;
  }

  /**
   * Waits up to HOOK_WAIT_MS for the leader to sync this session's writes of `paths`: the lines of those it synced
   * meanwhile; the others' come with a later tool call.
   */
  async function heardWithin(paths: ReadonlySet<string>): Promise<string[]> {
    const lines: string[] = [];
    for (let waited = 0; waited < HOOK_WAIT_MS; waited += AWAIT_POLL_MS) {
      await new Promise<void>((resolve) => deps.clock.after(AWAIT_POLL_MS, resolve));
      lines.push(...(await heardSynced(paths)));
      if (![...paths].some((path) => awaited.has(path))) break;
    }
    return lines;
  }

  /**
   * A follower's Write, Edit or Read of a synced file (TDD D9): no call to Wardby. A conflict the leader stored is
   * told to this Claude, and recorded as told, so the next save of the file is the merge the leader publishes. A
   * write is handed over to the leader through the root's dirty mark, and waits a little for the leader to sync
   * it: the leader's line for it comes now, or with a later tool call.
   */
  async function follow(
    path: string,
    verdict: Extract<PathVerdict, { isSynced: true }>,
    kind: "write" | "read",
  ): Promise<string[]> {
    const relpath = workspacePath(path);
    try {
      const key = keyOf(verdict);
      const entry = await entryAt(key, "");
      const file = entry?.files[verdict.rel];
      const lines: string[] = [];
      const c = file?.conflict;
      if (file && c && !file.archived) {
        const text = await deps.fs.read(path).catch(() => null);
        const hash = typeof text === "string" ? await hashOf(text) : null;
        if (hash !== null && !isMerge(c, c.wardbyNumber, hash)) {
          await saveAny(key, "", (e) => {
            const now = e.files[verdict.rel];
            if (now?.documentId !== file.documentId || now.conflict?.wardbyNumber !== c.wardbyNumber) return e;
            return withEntryFile(e, verdict.rel, withConflict(now, { wardbyNumber: c.wardbyNumber, localHash: hash }));
          });
          const title = file.title ?? titleFor(verdict.rel);
          lines.push(
            conflictLines(path, relpath, title, verdict.owner, entry, file, c.wardbyNumber, hash !== file.hash),
          );
        }
      }
      if (kind === "write") {
        // Recorded before the hand-over, so the leader's sync of it is found. A file in conflict publishes nothing
        // until Claude saves the merge: no line to wait for.
        if (lines.length === 0) await awaitSync(path, verdict);
        await handOver(verdict.root, false);
        const isLed = (await holder(verdict.root)) !== null;
        if (!isLed && !canLeadNow && !isToldNoLeader) {
          isToldNoLeader = true;
          lines.push(noLeaderNotice(relpath));
        }
        // Only a file's first document is waited for, so its link is there at once; an edit may wait in the
        // leader's batch (D5), and its line comes with a later tool call.
        if (isLed && awaited.get(path)?.before === null) lines.push(...(await heardWithin(new Set([path]))));
      }
      lines.push(...(await heardSynced()), ...(await takeStored()));
      return lines;
    } catch (error) {
      return failed(path, relpath, error);
    }
  }

  /**
   * After a follower's Bash call: each by-folder root it doesn't lead whose files changed by size or time, appeared
   * or went is handed over to its leader. Listings and store reads only.
   */
  async function handOverChanges(): Promise<void> {
    const others = deps.roots.filter((root) => root.group === "folder" && !leads(root));
    if (others.length === 0) return;
    const found = await survey((root) => !leads(root));
    for (const root of others) {
      const base = `${rootPath(root)}/`;
      const isIn = (owner: string) => owner.startsWith(base);
      if (hasChanges(found, isIn)) await handOver(root, false);
    }
  }

  /** Whether a survey found files under the task folders `isIn` picks that the store doesn't have as they are. */
  function hasChanges(found: Survey, isIn: (owner: string) => boolean): boolean {
    for (const scan of found.folders) {
      // A folder no session started has nothing for the leader to sync.
      if (!isIn(scan.owner) || scan.entry === null) continue;
      const files = scan.entry.files;
      for (const file of scan.files) {
        const known = files[file.rel];
        if (!known || known.archived || known.size !== file.size || known.mtimeMs !== file.mtimeMs) return true;
      }
      const listed = new Set(scan.files.map((file) => file.rel));
      if (Object.entries(files).some(([rel, known]) => !known.archived && !listed.has(rel))) return true;
    }
    return found.missing.some((m) => isIn(m.owner) && m.entry.goneAt === undefined);
  }

  /** One listed file's state for /wardby-sync. */
  async function fileStatus(
    file: ListedFile,
    entry: HasFiles | null,
    over: { folder: boolean; file: boolean },
    untold?: string[],
  ): Promise<FileStatus> {
    const known = entry?.files[file.rel];
    if (!known) {
      const code = lastCode.get(file.path);
      if (over.folder) return { rel: file.rel, state: "not synced", reason: "folder limit" };
      if (over.file) return { rel: file.rel, state: "not synced", reason: "limit" };
      if (isTooLargeBySize(file.size) === true || code === "document_too_large") {
        return { rel: file.rel, state: "not synced", reason: "too large" };
      }
      return { rel: file.rel, state: "not synced", reason: { code: code ?? "not tried yet" } };
    }
    const url = pageOf(known.documentId);
    // Back where a deleted file's archived document is: it is unarchived on its next sync.
    if (known.archived)
      return { rel: file.rel, state: "changed", why: lastCode.get(file.path) ?? "not tried yet", url };
    if (known.locked) return { rel: file.rel, state: "locked", locked: known.locked, url };
    if (known.conflict) {
      const { wardbyNumber } = known.conflict;
      const isUntold = known.conflict.untold === true;
      if (isUntold) untold?.push(file.path);
      return { rel: file.rel, state: "conflict", wardbyNumber, baseNumber: known.number, isUntold, url };
    }
    if (batcher.isHeld(file.path)) return { rel: file.rel, state: "changed", why: "held", url };
    if (known.size !== file.size || known.mtimeMs !== file.mtimeMs) {
      const text = await deps.fs.read(file.path).catch(() => null);
      if (typeof text === "string" && (await hashOf(text)) !== known.hash) {
        const why = lastCode.get(file.path) ?? "not tried yet";
        return { rel: file.rel, state: "changed", why, url };
      }
    }
    return { rel: file.rel, state: "synced", number: known.number, url };
  }

  // A tick still running when the next comes: the next one is skipped.
  let ticking = false;

  // The start sweep: one at a time, and retried while the server isn't connected yet, up to START_GIVE_UP_MS.
  let starting: Promise<void> | null = null;
  let startWaited = 0;
  function startSweep(): Promise<void> {
    starting ??= (async () => {
      if (!(await isServerUp(await workspaceServer()))) {
        // Later triggers still sync; the start sweep alone gives up, quietly.
        if (startWaited < START_GIVE_UP_MS) {
          startWaited += START_RETRY_MS;
          deps.clock.after(START_RETRY_MS, () => void startSweep().catch(() => {}));
        }
        return;
      }
      notices.push(...(await sweepAll({ kind: "check", isLate: true }).catch(() => [])));
    })().finally(() => {
      starting = null;
    });
    return starting;
  }

  /** Links of the listed files synced in `entry` that open nothing in Wardby, read from the files now: by line. */
  async function deadLinksOf(
    files: readonly ListedFile[],
    entry: HasFiles | null,
  ): Promise<NonNullable<FolderStatus["deadLinks"]>> {
    const out: NonNullable<FolderStatus["deadLinks"]> = [];
    for (const file of files) {
      const known = entry?.files[file.rel];
      if (!known || known.archived) continue;
      const text = await deps.fs.read(file.path).catch(() => null);
      if (typeof text !== "string") continue;
      for (const dead of (await formOf(text, file.path)).dead) out.push({ rel: file.rel, ...dead });
    }
    return out;
  }

  /**
   * A by-session root as /wardby-sync lists it: one group per session, under its set and ticket, then the files
   * no session wrote ("not synced") and what the scan rules skip.
   */
  async function sessionStatus(
    scan: SessionScan,
    over: OverLimits,
    workspace: string,
    untold?: string[],
  ): Promise<FolderStatus[]> {
    const entry = scan.entry;
    const groups = new Map<string, { files: FileStatus[]; listed: ListedFile[] }>();
    const groupOf = (session: string) => {
      const group = groups.get(session) ?? { files: [], listed: [] };
      groups.set(session, group);
      return group;
    };
    for (const file of scan.files) {
      const known = entry?.files[file.rel];
      const claimant = known ? known.session : entry?.claims[file.rel];
      if (claimant === undefined) {
        groupOf("").files.push({ rel: file.rel, state: "not synced", reason: "unclaimed" });
        continue;
      }
      const isOverFolder = over.folders.has(sessionGroup(scan.owner, claimant));
      const isOverFile = over.files.has(`${sessionGroup(scan.owner, claimant)} ${file.rel}`);
      const group = groupOf(claimant);
      group.files.push(await fileStatus(file, entry, { folder: isOverFolder, file: isOverFile }, untold));
      group.listed.push(file);
    }
    for (const skip of scan.skipped)
      groupOf("").files.push({ rel: skip.rel, state: "not synced", reason: skip.reason });
    const listed = new Set(scan.files.map((file) => file.rel));
    for (const [rel, known] of Object.entries(entry?.files ?? {})) {
      if (listed.has(rel)) continue;
      const url = pageOf(known.documentId);
      groupOf(known.session).files.push({ rel, state: "deleted", isArchived: known.archived === true, url });
    }
    const relpath = workspacePath(scan.owner);
    const out: FolderStatus[] = [];
    // Each session's set first, in the order met; the files no session wrote last.
    const order = [...groups.keys()].sort((a, b) => (a === "" ? 1 : 0) - (b === "" ? 1 : 0));
    for (const session of order) {
      const group = groups.get(session) as { files: FileStatus[]; listed: ListedFile[] };
      group.files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
      const record = session === "" ? undefined : entry?.sessions[session];
      const issue = record?.issue
        ? {
            ref: record.issue,
            attached: record.attached === true,
            ...(record.refused ? { refused: record.refused } : {}),
          }
        : null;
      const deadLinks = await deadLinksOf(group.listed, entry);
      const server = record?.setId ? (record.server ?? workspace) : workspace;
      out.push({
        relpath,
        ...(server !== workspace ? { server: await serverShown(server) } : {}),
        set: record?.setId
          ? {
              name: record.name ?? "",
              isChosen: record.choice?.set !== undefined && record.choice.isSuggested !== true,
              ...setUrlField(
                setPageOf(
                  record.setId,
                  Object.values(entry?.files ?? {})
                    .filter((f) => f.session === session)
                    .map((f) => f.documentId),
                ),
              ),
            }
          : null,
        owner: record?.owner ?? null,
        writerAgent: record?.writerAgent ?? null,
        issue,
        files: group.files,
        ...(deadLinks.length ? { deadLinks } : {}),
      });
    }
    return out;
  }

  /**
   * A set's page in Wardby (`/d/?work=<set id>`), on the host its documents' pages are on. Undefined while none of
   * those pages is a full URL (the server gave a path only): a path can't be opened from a terminal.
   */
  function setPageOf(setId: string, documentIds: string[]): string | undefined {
    for (const documentId of documentIds) {
      try {
        const page = new URL(pageOf(documentId));
        if (page.protocol === "https:" || page.protocol === "http:") {
          return `${page.origin}/d/?work=${encodeURIComponent(setId)}`;
        }
      } catch {
        // A path, not a URL: try the next document.
      }
    }
    return undefined;
  }

  const setUrlField = (url: string | undefined): { url?: string } => (url ? { url } : {});

  /**
   * The /wardby-sync text, from a fresh listing of the roots and the store; the files in a conflict no Claude has
   * been told of yet are added to `untold`.
   */
  async function statusOf(isAsked: boolean, untold?: string[]): Promise<string> {
    const off = "Markdown sync is off:";
    const oldEngine = `${off} it needs a newer Claude Code. Run \`claude update\`, then restart Claude Code.`;
    if (isStoreUnversioned) return oldEngine;
    if (!isOnNow) return SYNC_STATUS_OFF_TEXT;
    let found: Survey;
    try {
      found = await survey();
    } catch {
      return oldEngine;
    }
    // The server matters only to a leader: a follower lists what the store holds.
    const isAny =
      found.folders.length > 0 || found.loose.length > 0 || found.sessions.some((scan) => scan.files.length > 0);
    // The workspace's server: where new sets go, and what the waiting lines name.
    const workspace = await workspaceServer();
    if (isAny && leading.size > 0 && !(await isServerUp(workspace))) {
      return `Markdown sync is waiting: the Wardby server ${await serverShown(workspace)} isn't connected yet. Try /wardby-sync status again in a moment.`;
    }
    if (isAny && leading.size > 0 && !(await deps.hasSetTools(workspace))) {
      return `${off} the Wardby server ${await serverShown(workspace)} isn't connected, or has no document sets (the add_to_set tool).`;
    }
    // Roots another session leads, or nobody does: who syncs them.
    const other = deps.roots.find((root) => !leads(root));
    const handover = other ? { session: await holder(other), canLead: canLeadNow, isAsked } : undefined;
    const folders: FolderStatus[] = [];
    // Task folders no session wrote Markdown in (TDD D17): one line each, by path and count, never their files.
    const unstarted: { relpath: string; count: number }[] = [];
    for (const scan of found.folders) {
      if (scan.entry === null) {
        if (scan.files.length > 0) unstarted.push({ relpath: workspacePath(scan.owner), count: scan.files.length });
        continue;
      }
      const files: FileStatus[] = [];
      const isOverFolder = found.over.folders.has(scan.owner);
      for (const file of scan.files) {
        const isOverFile = found.over.files.has(`${scan.owner}\0${file.rel}`);
        files.push(await fileStatus(file, scan.entry, { folder: isOverFolder, file: isOverFile }, untold));
      }
      for (const skip of scan.skipped) files.push({ rel: skip.rel, state: "not synced", reason: skip.reason });
      // Followed files that are gone: their documents archived, or not yet.
      const listed = new Set(scan.files.map((file) => file.rel));
      for (const [rel, known] of Object.entries(scan.entry?.files ?? {})) {
        if (listed.has(rel)) continue;
        files.push({ rel, state: "deleted", isArchived: known.archived === true, url: pageOf(known.documentId) });
      }
      if (files.length === 0) continue;
      files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
      // Links of the synced files that open nothing in Wardby, read from the files now: by line, never by text.
      const deadLinks: NonNullable<FolderStatus["deadLinks"]> = [];
      deadLinks.push(...(await deadLinksOf(scan.files, scan.entry)));
      const stored = scan.entry?.set;
      const relpath = relativeTo(deps.workspace, scan.owner) ?? scan.owner;
      const choice = await choiceOf(scan.owner);
      const server = stored?.server ?? workspace;
      folders.push({
        relpath,
        ...(server !== workspace ? { server: await serverShown(server) } : {}),
        // Chosen: the name was chosen with /wardby-sync settings; the suggestion made with the set isn't a choice.
        set: stored?.id
          ? {
              name: stored.name,
              isChosen: choice?.set !== undefined && choice.isSuggested !== true,
              ...setUrlField(
                setPageOf(
                  stored.id,
                  Object.values(scan.entry?.files ?? {}).map((f) => f.documentId),
                ),
              ),
            }
          : null,
        owner: stored?.owner ?? null,
        writerAgent: stored?.writerAgent ?? null,
        issue: scan.entry?.issue ?? null,
        files,
        ...(deadLinks.length ? { deadLinks } : {}),
      });
    }
    for (const scan of found.sessions) folders.push(...(await sessionStatus(scan, found.over, workspace, untold)));
    const loose = found.loose.map((entry) => ({
      relpath: `${relativeTo(deps.workspace, entry.path) ?? entry.path}${entry.isDir ? "/" : ""}`,
      reason: entry.reason,
    }));
    // Roots the scan found empty because listing them failed (not because they are missing): said, with the reason.
    const unreadable: { root: string; reason: string }[] = [];
    for (const root of deps.roots) {
      const reason = await deps.fs.list(resolvePath(deps.workspace, root.path)).then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      if (reason !== null && !/ENOENT|no such file|not found/i.test(reason))
        unreadable.push({ root: root.path, reason });
    }
    // The names as the options hold them: status asks Wardby nothing.
    const names = deps.optionNames();
    return statusText({
      roots: deps.roots.map((root) => (root.group === "session" ? `${root.path} (by session)` : root.path)),
      defaults: { owner: names.owner.trim() || YOU, writerAgent: names.writerAgent.trim() || null },
      folders,
      ...(unstarted.length > 0 ? { unstarted } : {}),
      loose,
      server: await serverShown(workspace),
      isUnreachable: backoff.isWaiting(await deps.clock.now()),
      ...(handover ? { handover } : {}),
      ...(unreadable.length > 0 ? { unreadable } : {}),
    });
  }

  /**
   * The lines for Claude before its Read of `path`: a synced file that Wardby changed gets Wardby's text first, or
   * Claude hears of the conflict. Not yet handed to Claude.
   */
  async function readLines(path: string): Promise<string[]> {
    const verdict = scanVerdict(path, deps.workspace, deps.roots);
    if (!verdict?.isSynced || isStoreUnversioned) return [];
    await lead();
    if (!isOnNow) return [];
    if (!leads(verdict.root)) return follow(path, verdict, "read");
    // A save still waiting for its batch publishes now, so the Read sees what Wardby holds (TDD D5).
    batcher.drop(path);
    quietHeld.delete(path);
    const trigger: Trigger = { kind: "read", isLate: false };
    const job = enqueue(verdict.owner, () => syncFile(path, verdict, trigger)).catch(() => []);
    return within(job, trigger);
  }

  return {
    async afterWrite(path) {
      if (isStoreUnversioned) return [];
      await lead();
      // The workspace is off (TDD D16): nothing syncs, and nothing is handed over. The write is remembered for this
      // session's /wardby-sync on, and Claude hears once (D18).
      if (!isOnNow) return rememberWhileOff(path);
      const verdict = scanVerdict(path, deps.workspace, deps.roots);
      if (!verdict?.isSynced) return [];
      // This session's write claims the file in a by-session root (TDD D11), or starts its task folder (D17),
      // leader or not.
      let isStarted = false;
      try {
        if (verdict.root.group === "session") await claim(verdict);
        else isStarted = await enqueue(verdict.owner, () => startFolder(verdict.owner));
      } catch (error) {
        return failed(path, workspacePath(path), error);
      }
      if (!leads(verdict.root)) return follow(path, verdict, "write");
      // Whether the file's server is connected and has sets is asked by its sync, per set (R5).
      const trigger: Trigger = { kind: "write", isLate: false, batch: true };
      const written = enqueue(verdict.owner, () => syncFile(path, verdict, trigger)).catch(() => [] as string[]);
      // A folder this write started: its other Markdown files follow, after the written one, on the folder's queue.
      const others = isStarted
        ? enqueue(verdict.owner, () => sweepStarted(verdict.owner, path)).catch(() => [] as string[])
        : Promise.resolve([] as string[]);
      const job = Promise.all([written, others]).then(async ([first, rest]) => {
        const lines = [...first, ...rest, ...(await relinkCreated())];
        tellOutage();
        return lines;
      });
      const lines = await within(job, trigger);
      void retryWaiting().catch(() => {});
      return handed(lines);
    },

    async beforeRead(path) {
      return handed(await readLines(path));
    },

    async beforeBash() {
      // Off as of the last lease step (at most a tick ago): no listing, and no snapshot to compare with after.
      if (isStoreUnversioned || !isOnNow) return undefined;
      return snapshot().catch(() => undefined);
    },

    async afterBash(before) {
      if (isStoreUnversioned) return [];
      await lead();
      if (!isOnNow) return [];
      // Markdown this command wrote under a root another session leads: its lines come once the leader synced it.
      const mine = new Set<string>();
      if (before) {
        try {
          const changed = changedFiles(before, await snapshot());
          // New or changed Markdown starts its task folder first, so a sweep's rename pairing sees it (TDD D17).
          await startChanged(changed);
          for (const path of changed) {
            const verdict = scanVerdict(path, deps.workspace, deps.roots);
            if (!verdict?.isSynced || leads(verdict.root) || (await holder(verdict.root)) === null) continue;
            await awaitSync(path, verdict);
            // Waited for only when it gets its first document, as after a Write.
            if (awaited.get(path)?.before === null) mine.add(path);
          }
          await claimChanged(changed);
        } catch (error) {
          if (error instanceof StoreUnversioned) return failed("", "", error);
        }
      }
      await handOverChanges().catch(() => {});
      const trigger: Trigger = { kind: "write", isLate: false, batch: true };
      const lines = await within(
        sweepAll(trigger).catch(() => []),
        trigger,
      );
      const heard = mine.size > 0 ? await heardWithin(mine).catch(() => []) : [];
      return handed([...lines, ...heard, ...(await heardSynced().catch(() => []))]);
    },

    async turnOn(server) {
      if (isStoreUnversioned) return [];
      let isSet: boolean;
      try {
        // This session's writes made while off start their folders or are claimed (TDD D18) before the switch goes
        // on: once it is on, a lease taken (by the step below, or by a tick meanwhile) begins the start sweep at
        // once, and a follower's hand-over below has the leader sweep; either must find them.
        await startRemembered();
        isSet = await setSwitch(server);
      } catch (error) {
        // A store without versions: one toast, and /wardby-sync says Claude Code needs an update.
        return error instanceof StoreUnversioned ? failed("", "", error) : [];
      }
      takenSweep = null;
      await leadAfresh();
      if (!isSet || !isOnNow) return [];
      // Roots another session leads: it is asked to sweep them, asking Wardby too, on its next tick.
      for (const root of deps.roots) {
        if (!leads(root)) await handOver(root, true).catch(() => {});
      }
      // A lease just taken began the start sweep, which asks Wardby too: its lines come as notices.
      const swept = takenSweep as Promise<void> | null;
      if (swept) {
        await swept;
        return [];
      }
      return handed(await sweepAll({ kind: "check", isLate: true }).catch(() => []));
    },

    async turnOff() {
      await deleteSwitch().catch(() => {});
      // Another session kept writing the switch, or the store failed: still on, so this session carries on as before.
      if (await readOn().catch(() => true)) return false;
      // A step under way may have read the switch before it went: it finishes first, so it can't take a lease
      // after the release below.
      await stepping?.catch(() => {});
      isOnNow = false;
      canLeadNow = false;
      dropHeld();
      await releaseAll();
      return true;
    },

    async isOn() {
      return readOn().catch(() => false);
    },

    async server() {
      await readOn().catch(() => false);
      return switchServer !== null
        ? { server: switchServer, isRecorded: true }
        : { server: await deps.folderServer(), isRecorded: false };
    },

    async folders() {
      const out: SetFolder[] = [];
      for (const { owner, key } of await followedEntries()) {
        if (isSessionRootKey(key)) continue;
        const entry = await current(key, "");
        if (!entry || entry.set.id === null) continue;
        out.push({
          folder: owner,
          relpath: workspacePath(owner),
          set: entry.set.name,
          issue: entry.issue?.ref ?? null,
          owner: entry.set.owner?.name ?? YOU,
          ownerId: entry.set.owner?.id ?? null,
          writerAgent: entry.set.writerAgent?.name ?? null,
          changedAt: latestChange(Object.values(entry.files)),
          server: await setServerOf(entry),
        });
      }
      // This session's own sets in the by-session roots; another session's is that session's to change.
      for (const root of sessionRoots) {
        const rootEntry = await sessionRoot(sessionRootKey(root));
        const record = rootEntry?.sessions[deps.session];
        if (!rootEntry || !record || record.setId === null) continue;
        out.push({
          folder: root,
          relpath: `${workspacePath(root)} (this session)`,
          set: record.name ?? record.label,
          issue: record.issue,
          owner: record.owner?.name ?? YOU,
          ownerId: record.owner?.id ?? null,
          writerAgent: record.writerAgent?.name ?? null,
          changedAt: latestChange(Object.values(rootEntry.files).filter((file) => file.session === deps.session)),
          session: deps.session,
          server: await sessionServer(rootEntry, deps.session),
        });
      }
      return out.sort((a, b) => (a.relpath < b.relpath ? -1 : a.relpath > b.relpath ? 1 : 0));
    },

    async locked(folder, session) {
      if (session !== undefined) {
        const entry = await sessionRoot(sessionRootKey(folder));
        return lockedAmong(
          remoteOn(await sessionServer(entry, session)),
          Object.values(entry?.files ?? {}).filter((file) => file.session === session),
        );
      }
      const entry = await current(folderKey(folder), "");
      return lockedAmong(remoteOn(await setServerOf(entry)), Object.values(entry?.files ?? {}));
    },

    async applyChoice(folder, session) {
      if (isStoreUnversioned || !isOnNow) return [];
      const root = deps.roots.find((r) => {
        if (session !== undefined) return r.group === "session" && rootPath(r) === folder;
        const below = r.group === "folder" ? relativeTo(rootPath(r), folder) : null;
        return below !== null && below !== "" && !below.includes("/");
      });
      if (!root) return [];
      if (!leads(root)) {
        await handOver(root, false).catch(() => {});
        return [];
      }
      const trigger: Trigger = { kind: "write", isLate: false };
      return within(
        enqueue(folder, () =>
          session !== undefined ? applySessionChoiceNow(folder, session) : applyChoiceNow(folder),
        ).catch(() => []),
        trigger,
      );
    },

    async suggest(folder, session) {
      if (isStoreUnversioned) return { name: null, issue: null };
      if (session === undefined) return suggestOver(await folderSetFiles(folder));
      const entry = await sessionRoot(sessionRootKey(folder));
      const mine = Object.entries(entry?.files ?? {})
        .filter(([, file]) => file.session === session)
        .map(([rel]) => ({ rel, path: `${folder}/${rel}` }));
      return suggestOver(await readSetFiles(mine));
    },

    async writerAgents(folder, session) {
      let set: Named | null = null;
      let files: FileEntry[] = [];
      let server: string;
      if (session !== undefined) {
        const entry = await sessionRoot(sessionRootKey(folder));
        set = entry?.sessions[session]?.writerAgent ?? null;
        files = Object.values(entry?.files ?? {}).filter((file) => file.session === session);
        server = await sessionServer(entry, session);
      } else {
        const entry = await current(folderKey(folder), "");
        set = entry?.set.writerAgent ?? null;
        files = Object.values(entry?.files ?? {});
        server = await setServerOf(entry);
      }
      const listed = await remoteOn(server)
        .listOwnDocuments()
        .catch(() => null);
      const agents = new Set<string | null>();
      for (const file of files) {
        if (file.archived) continue;
        const row = listed?.get(file.documentId);
        // As linkAgents reads it: a row without an agentId (an older server) says nothing about the agent.
        agents.add(row && row.agentId !== undefined ? row.agentId : (file.writerAgent ?? null));
      }
      return { set, isMixed: agents.size > 1 };
    },

    async flush() {
      if (isStoreUnversioned || !isOnNow) return;
      await Promise.all(batcher.held().map((path) => syncHeld(path).then((lines) => notices.push(...lines))));
      await retryWaiting();
    },

    async status() {
      const isAsked = deps.roots.some((root) => !leads(root));
      const untold: string[] = [];
      const text = await statusOf(isAsked, untold);
      // /wardby-sync makes no tool call: it hands Claude the notices waiting for one, and tells it of each conflict
      // no Claude has been told of yet, as a Read of the file would.
      const told: string[] = [];
      for (const path of untold) told.push(...(await readLines(path).catch(() => [] as string[])));
      const lines = [...new Set([...told, ...notices.splice(0)])];
      if (lines.length === 0) return { text, lines };
      await delivered(lines);
      // The states as they are now that Claude has the notices.
      return { text: await statusOf(isAsked), lines };
    },

    async start() {
      await pruneSwitches().catch(() => {});
      // In a workspace that is on, taking a lease starts the start sweep in the background; a follower leaves the
      // sweep to the leader.
      await lead();
    },

    async tick() {
      if (isStoreUnversioned || ticking) return;
      ticking = true;
      try {
        await lead();
        await sweepDirty();
        // Lines the leader left for this session's Claude come with its next tool call, and so do the lines of
        // this session's writes the leader has synced since.
        if (claimedIn.size > 0) notices.push(...(await takeStored()));
        notices.push(...(await heardSynced()));
      } catch {
        // The store was busy: the next tick looks again.
      } finally {
        ticking = false;
      }
    },

    async poll() {
      if (isStoreUnversioned || ticking || leading.size === 0) return;
      ticking = true;
      try {
        await sweepDirty();
      } catch {
        // The store was busy: the next tick looks again.
      } finally {
        ticking = false;
      }
    },

    async release() {
      isReleased = true;
      const held = [...leading];
      leading.clear();
      for (const abs of held) await releaseLease(deps.store, leaseKey(abs), deps.session).catch(() => {});
    },

    takeNotices() {
      // A sweep can make the same notice again while it waits: each goes out once.
      return handed([...new Set(notices.splice(0))]);
    },
  };
}
