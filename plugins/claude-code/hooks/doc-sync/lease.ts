// Pure: plain values in and out. No "claude-code" import, no I/O of its own, and no runtime import of another
// file (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig). The store it
// reads and writes is handed in.
//
// One Claude Code session per sync root talks to Wardby: the one holding the root's lease in the shared store
// (TDD D9, "One session per workspace talks to Wardby; the others hand over through the store"). The others
// mark the root dirty, and the leader's tick sweeps it. The lease and the mark hold session ids, times and
// counts only.

/** How long a lease lasts without a renewal: a leader that crashed is replaced this long after its last one. */
export const LEASE_MS = 60_000;
/** A leader renews once less than this is left, so every 20 s with a tick every 5 s. */
export const RENEW_WITHIN_MS = 40_000;
/** How often each session's tick runs: the leader renews and sweeps what followers marked; a follower takes a free lease. */
export const TICK_MS = 5_000;
/** How often a leader looks at the dirty marks between ticks, so a follower's write syncs within about a second. */
export const POLL_MS = 1_000;

/** Who leads a sync root, and until when ($.clock.now() milliseconds). */
export type Lease = { session: string; until: number };

/**
 * A sync root's dirty mark: `count` moves with each change a follower hands over; `remoteAt` is the count at
 * the last time a follower asked for a sweep that asks Wardby too (/wardby-sync), 0 for never.
 */
export type DirtyMark = { count: number; remoteAt: number };

/** The store key of a sync root's lease: its absolute path. */
export const leaseKey = (root: string): string => `docsync/v1/lease:${root}`;
/** The store key of a sync root's dirty mark: its absolute path. */
export const dirtyKey = (root: string): string => `docsync/v1/dirty:${root}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored value read as a lease; null when unset or of another shape. */
export function readLease(value: unknown): Lease | null {
  if (!isRecord(value) || typeof value.session !== "string" || typeof value.until !== "number") return null;
  return { session: value.session, until: value.until };
}

/** A stored value read as a dirty mark; nothing marked when unset or of another shape. */
export function readDirty(value: unknown): DirtyMark {
  if (!isRecord(value) || typeof value.count !== "number") return { count: 0, remoteAt: 0 };
  return { count: value.count, remoteAt: typeof value.remoteAt === "number" ? value.remoteAt : 0 };
}

/** The mark after one more change handed over; `remote` asks the leader to ask Wardby too. */
export function bumped(mark: DirtyMark, remote: boolean): DirtyMark {
  const count = mark.count + 1;
  return { count, remoteAt: remote ? count : mark.remoteAt };
}

/** Whether the mark moved since the leader last swept at `seen`, and whether a follower asked for Wardby too. */
export function dirtySince(mark: DirtyMark, seen: number): { isDirty: boolean; isRemote: boolean } {
  return { isDirty: mark.count !== seen, isRemote: mark.count !== seen && mark.remoteAt > seen };
}

/**
 * What a session does with a root's lease at `now`: keep or renew its own; take a free one, or take over one
 * that ran out (a session that may lead); else follow its holder (`holder` null: nobody leads it now).
 */
export type LeaseStep = { kind: "keep" | "renew" | "take" | "take over" } | { kind: "follow"; holder: string | null };

export function leaseStep(held: Lease | null, me: string, now: number, canLead: boolean): LeaseStep {
  if (held?.session === me) return { kind: held.until - now < RENEW_WITHIN_MS ? "renew" : "keep" };
  if (held && held.until >= now) return { kind: "follow", holder: held.session };
  if (!canLead) return { kind: "follow", holder: null };
  return { kind: held ? "take over" : "take" };
}

/** The store calls the lease makes: $.store's versioned get, compare-and-set and conditional delete. */
export type LeaseStore = {
  get: (key: string, options: { isVersioned: true }) => Promise<{ value: unknown; version: number }>;
  set: (key: string, value: unknown, options: { ifVersion: number }) => Promise<{ isSet: boolean; version: number }>;
  delete?: (key: string, options: { ifVersion: number }) => Promise<unknown>;
};

/** A store without versions: the lease can't be held safely. */
export class LeaseUnversioned extends Error {}

/** The lease as stored, with the version to write it back at. */
async function held(store: LeaseStore, key: string): Promise<{ lease: Lease | null; version: number }> {
  const got: unknown = await store.get(key, { isVersioned: true });
  if (!isRecord(got) || typeof got.version !== "number") throw new LeaseUnversioned();
  return { lease: readLease(got.value), version: got.version };
}

/**
 * One step of the root's lease at `now` (TDD D9's tick): renews, takes or takes over with a compare-and-set,
 * so of two sessions taking one free lease only one wins. Resolves whether `me` leads the root now, and who
 * does when it doesn't (null: nobody, or a session that just won a race).
 */
export async function stepLease(
  store: LeaseStore,
  key: string,
  me: string,
  now: number,
  canLead: boolean,
): Promise<{ isLeader: boolean; holder: string | null }> {
  const { lease, version } = await held(store, key);
  const step = leaseStep(lease, me, now, canLead);
  if (step.kind === "follow") return { isLeader: false, holder: step.holder };
  if (step.kind === "keep") return { isLeader: true, holder: me };
  const { isSet } = await store.set(key, { session: me, until: now + LEASE_MS }, { ifVersion: version });
  return isSet ? { isLeader: true, holder: me } : { isLeader: false, holder: null };
}

/** Who holds the root's lease at `now`; null when nobody does, or it ran out. */
export async function holderOf(store: LeaseStore, key: string, now: number): Promise<string | null> {
  const { lease } = await held(store, key);
  return lease && lease.until >= now ? lease.session : null;
}

/** Lets go of the root's lease, only while it is still `me`'s (a session that took it over keeps it). */
export async function releaseLease(store: LeaseStore, key: string, me: string): Promise<void> {
  if (!store.delete) return;
  const { lease, version } = await held(store, key);
  if (lease?.session === me) await store.delete(key, { ifVersion: version });
}
