// Pure: plain values in and out. No "claude-code" import, no I/O, and no runtime import of another file
// (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig).
//
// A rename is a disappearance and an appearance with the same hash in one sweep (TDD "A rename is a
// disappearance and an appearance with the same hash in one sweep").

/** A file by its path ("/"-separated; any common base) and the hash of its text. */
export type HashedFile = { path: string; hash: string };

/** A followed file that disappeared, paired with a new file that appeared: the document moves with it. */
export type RenamePair = { from: string; to: string };

/** How many trailing path segments `a` and `b` share: 1 when only the file name matches. */
export function commonTail(a: string, b: string): number {
  const x = a.split("/");
  const y = b.split("/");
  let n = 0;
  while (n < x.length && n < y.length && x[x.length - 1 - n] === y[y.length - 1 - n]) n += 1;
  return n;
}

/** `path` without its last `tail` segments, as a folder prefix ending in "/". */
function prefixOf(path: string, tail: number): string {
  const parts = path.split("/");
  return `${parts.slice(0, parts.length - tail).join("/")}/`;
}

/** The one item of `items` with the highest score of at least 1; null on a tie or when none scores. */
function uniqueBest(items: readonly string[], score: (item: string) => number): string | null {
  let best: string | null = null;
  let top = 0;
  let isTie = false;
  for (const item of items) {
    const s = score(item);
    if (s > top) {
      best = item;
      top = s;
      isTie = false;
    } else if (s === top && s > 0) isTie = true;
  }
  return isTie ? null : best;
}

/**
 * Pairs files that disappeared (`gone`) with files that appeared (`fresh`) in one sweep:
 *
 * 1. By hash: a fresh file and a gone file with the same hash, each the only one of that hash, pair. When a hash
 *    has more than one file on either side (two empty README.md), a pair is made only where both files are each
 *    other's one best match by the rest of the path (most trailing segments in common, at least the file name).
 * 2. By folder: a step-1 pair whose paths share their file name and differ only in a folder prefix
 *    (sub/a/x.md → sub2/a/x.md: sub/ → sub2/) pairs the other gone files under the old prefix with the fresh
 *    files at the same path under the new one, even when their text changed.
 *
 * Every other file is no rename: gone files are deleted, fresh ones new.
 */
export function pairRenames(gone: readonly HashedFile[], fresh: readonly HashedFile[]): RenamePair[] {
  const pairs: RenamePair[] = [];
  const usedGone = new Set<string>();
  const usedFresh = new Set<string>();
  const pair = (from: string, to: string) => {
    pairs.push({ from, to });
    usedGone.add(from);
    usedFresh.add(to);
  };

  // 1. By hash.
  const byHash = (files: readonly HashedFile[]) => {
    const out = new Map<string, string[]>();
    for (const file of files) out.set(file.hash, [...(out.get(file.hash) ?? []), file.path]);
    return out;
  };
  const goneByHash = byHash(gone);
  for (const [hash, fresher] of byHash(fresh)) {
    const older = goneByHash.get(hash) ?? [];
    if (older.length === 0) continue;
    if (older.length === 1 && fresher.length === 1) {
      pair(older[0] as string, fresher[0] as string);
      continue;
    }
    for (const to of fresher) {
      const from = uniqueBest(
        older.filter((g) => !usedGone.has(g)),
        (g) => commonTail(g, to),
      );
      if (from === null) continue;
      const back = uniqueBest(
        fresher.filter((f) => !usedFresh.has(f)),
        (f) => commonTail(from, f),
      );
      if (back === to) pair(from, to);
    }
  }

  // 2. By folder, from the pairs step 1 made.
  const freshPaths = new Set(fresh.map((file) => file.path));
  for (const { from, to } of [...pairs]) {
    const tail = commonTail(from, to);
    if (tail < 1) continue;
    const oldPrefix = prefixOf(from, tail);
    const newPrefix = prefixOf(to, tail);
    if (oldPrefix === newPrefix) continue;
    for (const file of gone) {
      if (usedGone.has(file.path) || !file.path.startsWith(oldPrefix)) continue;
      const target = `${newPrefix}${file.path.slice(oldPrefix.length)}`;
      if (freshPaths.has(target) && !usedFresh.has(target)) pair(file.path, target);
    }
  }
  return pairs;
}
