// Pure: plain values in and out. No "claude-code" import, no I/O of its own, and no runtime import of another
// file (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig). The timer it
// starts is handed in.
//
// Rapid saves become one version, and a server that can't be reached is retried after a growing wait (TDD
// "Rapid saves become one version; failures retry on the next trigger").

/** Saves of one file within this long of its last version become one version, published at the window's end. */
export const BATCH_MS = 15_000;
/** The first wait after Wardby couldn't be reached; it doubles with each failure in a row. */
export const FIRST_BACKOFF_MS = 30_000;
/** The longest wait between tries (as the pane's MAX_BACKOFF_MS). */
export const MAX_BACKOFF_MS = 600_000;

/** The wait after `failures` failed tries in a row (at least 1): 30 s, 60 s, … up to 10 min. */
export function backoffMs(failures: number): number {
  return Math.min(FIRST_BACKOFF_MS * 2 ** Math.max(0, Math.min(failures - 1, 30)), MAX_BACKOFF_MS);
}

type After = (ms: number, fn: () => void) => { cancel: () => void };

/**
 * Per file: when this session last made a version of it, and whether a save waits to be published. A held file
 * is published once by `fire`, BATCH_MS after the save that was held first, unless something publishes it sooner.
 */
export class Batcher {
  private readonly sentAt = new Map<string, number>();
  private readonly timers = new Map<string, { cancel: () => void }>();

  constructor(
    private readonly after: After,
    private readonly fire: (path: string) => void,
  ) {}

  /** Whether the file got a version less than BATCH_MS before `now`: a save now waits. */
  isRecent(path: string, now: number): boolean {
    const at = this.sentAt.get(path);
    return at !== undefined && now - at < BATCH_MS;
  }

  /** Holds a save of the file: published by the timer started with the first held save. */
  hold(path: string): void {
    if (this.timers.has(path)) return;
    this.timers.set(
      path,
      this.after(BATCH_MS, () => {
        this.timers.delete(path);
        this.fire(path);
      }),
    );
  }

  /** A version of the file was made at `now`: a held save is in it, and later saves wait from here. */
  sent(path: string, now: number): void {
    this.sentAt.set(path, now);
    this.drop(path);
  }

  /** Stops waiting for the file: whoever calls this syncs it now. */
  drop(path: string): void {
    this.timers.get(path)?.cancel();
    this.timers.delete(path);
  }

  isHeld(path: string): boolean {
    return this.timers.has(path);
  }

  /** The files whose saves wait. */
  held(): string[] {
    return [...this.timers.keys()];
  }
}

/**
 * Whether Wardby can be reached: after a try that couldn't reach it, no call is made until the wait is over; any
 * answer from the server ends the outage. Files that couldn't sync meanwhile wait to be tried again.
 */
export class Backoff {
  private failures = 0;
  private nextAt = 0;
  private isTold = false;
  /** Absolute paths of files that couldn't sync because Wardby couldn't be reached. */
  readonly waiting = new Set<string>();

  /** Whether a call at `now` waits instead of being made. */
  isWaiting(now: number): boolean {
    return this.failures > 0 && now < this.nextAt;
  }

  /** A try at `now` couldn't reach Wardby. Calls that were already under way count as the same try. */
  failed(now: number): void {
    if (this.isWaiting(now)) return;
    this.failures += 1;
    this.nextAt = now + backoffMs(this.failures);
  }

  /** Wardby answered: the outage, if any, is over. */
  reached(): void {
    this.failures = 0;
    this.nextAt = 0;
    this.isTold = false;
  }

  /** The number of files waiting, the first time an outage is asked about; null after that, or with none. */
  toTell(): number | null {
    if (this.failures === 0 || this.isTold || this.waiting.size === 0) return null;
    this.isTold = true;
    return this.waiting.size;
  }
}
