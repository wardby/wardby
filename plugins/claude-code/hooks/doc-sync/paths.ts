// Pure: plain values in and out. No "claude-code" import, no I/O, and no runtime import of another file
// (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig).
import type { SyncRoot } from "./roots.js";

/** The deepest a synced file sits: at most this many folders below its task folder (or by-session root). */
export const MAX_DEPTH = 4;
/** Wardby's longest document title (create_document). */
export const MAX_TITLE = 200;
/** Wardby's longest set name (create_document's and add_to_set's set). */
export const MAX_SET_NAME = 100;
/** The most bytes of JSON-encoded Markdown one MCP request carries; the request body is capped at 1 MiB. */
export const MAX_JSON_BYTES = 1_000_000;

/** `path` made absolute against `base` (itself absolute), with "." and ".." folded and "/" as the separator. */
export function resolvePath(base: string, path: string): string {
  const joined = path.startsWith("/") ? path : `${base}/${path}`;
  const out: string[] = [];
  for (const part of joined.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return `/${out.join("/")}`;
}

/** `path` below `dir` ("a/b.md"), or null when it is not strictly inside it. Both absolute and resolved. */
export function relativeTo(dir: string, path: string): string | null {
  const base = dir.replace(/\/+$/, "");
  return path.startsWith(`${base}/`) && path.length > base.length + 1 ? path.slice(base.length + 1) : null;
}

/** Why a file under a sync root is not synced. */
export type SkipReason = "no task folder" | "hidden" | "node_modules" | "not markdown" | "too deep" | "symlink";

/**
 * Where a file under a sync root belongs: its owner (the absolute task folder, or by-session root, whose
 * queue and store entry it shares), that folder's name (a by-session root's path in the workspace), and its
 * path inside it; or why it is skipped.
 */
export type PathVerdict =
  | { isSynced: true; root: SyncRoot; owner: string; folder: string; rel: string }
  | { isSynced: false; root: SyncRoot; reason: SkipReason };

/**
 * The verdict for one file, by the scan rules (TDD D13): a `.md` file (case-sensitive) inside a task folder
 * directly under a by-folder root, or anywhere in a by-session root, at most MAX_DEPTH folders below the task
 * folder or the by-session root, with no name on the way starting with "." and no node_modules folder. Null
 * when the file is under no root. `facts.isLink`, when known, skips a symbolic link. A by-session file's
 * verdict says where it would sync: whether it does depends on a session's claim (TDD D11).
 */
export function scanVerdict(
  path: string,
  workspace: string,
  roots: readonly SyncRoot[],
  facts: { isLink?: boolean } = {},
): PathVerdict | null {
  for (const root of roots) {
    const below = relativeTo(resolvePath(workspace, root.path), path);
    if (below === null) continue;
    const parts = below.split("/");
    const skip = (reason: SkipReason): PathVerdict => ({ isSynced: false, root, reason });
    if (parts.some((part) => part.startsWith("."))) return skip("hidden");
    if (parts.some((part) => part === "node_modules")) return skip("node_modules");
    if (!below.endsWith(".md")) return skip("not markdown");
    if (root.group === "session") {
      // The by-session root holds the files directly: up to MAX_DEPTH folders, then the file.
      if (parts.length > MAX_DEPTH + 1) return skip("too deep");
      if (facts.isLink) return skip("symlink");
      const owner = resolvePath(workspace, root.path);
      return { isSynced: true, root, owner, folder: root.path, rel: below };
    }
    if (parts.length < 2) return skip("no task folder");
    // The task folder, then up to MAX_DEPTH folders, then the file.
    if (parts.length > MAX_DEPTH + 2) return skip("too deep");
    if (facts.isLink) return skip("symlink");
    const folder = parts[0] as string;
    return {
      isSynced: true,
      root,
      owner: resolvePath(workspace, `${root.path}/${folder}`),
      folder,
      rel: parts.slice(1).join("/"),
    };
  }
  return null;
}

/**
 * The task folders that `changed` files start (TDD D17): each task folder of a by-folder root holding a changed
 * file that syncs (a `.md` file by the scan rules), once, in the order met, unless `isStarted` says it has its
 * entry already. Files of by-session roots, and anything that isn't Markdown, start nothing.
 */
export function foldersToStart(
  changed: readonly string[],
  workspace: string,
  roots: readonly SyncRoot[],
  isStarted: (owner: string) => boolean,
): { owner: string; folder: string }[] {
  const out = new Map<string, { owner: string; folder: string }>();
  for (const path of changed) {
    const verdict = scanVerdict(path, workspace, roots);
    if (!verdict?.isSynced || verdict.root.group !== "folder" || out.has(verdict.owner)) continue;
    if (isStarted(verdict.owner)) continue;
    out.set(verdict.owner, { owner: verdict.owner, folder: verdict.folder });
  }
  return [...out.values()];
}

/**
 * The name of the override file task folders used to read (TDD D4). It is no longer read: a folder that still holds
 * one is told so once, and the file is never synced as a document.
 */
export const FOLDER_CONFIG = ".wardby.yml";

/** `text` cut to its last `max` UTF-16 units, never starting on the second half of a surrogate pair. */
function tail(text: string, max: number): string {
  const cut = text.slice(-max);
  return /^[\uDC00-\uDFFF]/.test(cut) ? cut.slice(1) : cut;
}

/**
 * A document's title: its path inside the task folder without ".md". Over MAX_TITLE it keeps the tail,
 * which holds the file's name: "…" and the last MAX_TITLE - 1 characters, from a "/" when one falls there.
 */
export function titleFor(rel: string): string {
  const title = rel.replace(/\.md$/, "");
  if (title.length <= MAX_TITLE) return title;
  const end = tail(title, MAX_TITLE - 1);
  const slash = end.indexOf("/");
  return `…${slash >= 0 ? end.slice(slash) : end}`;
}

/** The most " (n)" a set name is tried with, when the name is taken by a set this workspace doesn't know. */
export const MAX_SET_SUFFIX = 9;

/** `name` with " (n)" for n ≥ 2, cut to leave room for it within MAX_SET_NAME; `name` itself for n = 1. */
export function suffixedName(name: string, n: number): string {
  if (n <= 1) return name;
  const suffix = ` (${n})`;
  const cut = name.slice(0, MAX_SET_NAME - suffix.length);
  return `${/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut}${suffix}`;
}

/** Whether Markdown is too large for one MCP request: its JSON encoding over MAX_JSON_BYTES bytes. */
export function isTooLarge(markdown: string): boolean {
  // Cheap first: no UTF-8 character takes more than 3 bytes per UTF-16 unit, and JSON escapes at most 6.
  if (markdown.length * 6 + 2 <= MAX_JSON_BYTES) return false;
  return new TextEncoder().encode(JSON.stringify(markdown)).length > MAX_JSON_BYTES;
}

/** The most followed files one set (a task folder) holds: the plan publisher's file limit. */
export const MAX_SET_FILES = 200;
/** The most task folders one by-folder root syncs. */
export const MAX_TASK_FOLDERS = 200;
/** The most followed files one workspace holds, to keep the shared store small. */
export const MAX_WORKSPACE_FILES = 2_000;

/** What a folder scan does with one entry of a listing. */
export type ListingVerdict = "descend" | "file" | "config" | Exclude<SkipReason, "no task folder">;

/**
 * One entry of a `$.fs.list` of a folder `depth` folders below its task folder (0: the task folder itself), by
 * the scan rules (TDD D13): hidden names, node_modules and symbolic links are skipped, a folder is entered while
 * it stays within MAX_DEPTH, and only a `.md` file (case-sensitive) is synced. The task folder's own
 * an old `.wardby.yml` is skipped.
 */
export function listingVerdict(entry: { name: string; kind: string; isLink: boolean }, depth: number): ListingVerdict {
  if (depth === 0 && entry.name === FOLDER_CONFIG) return "config";
  if (entry.name.startsWith(".")) return "hidden";
  if (entry.name === "node_modules") return "node_modules";
  if (entry.isLink) return "symlink";
  if (entry.kind === "dir") return depth + 1 > MAX_DEPTH ? "too deep" : "descend";
  return entry.kind === "file" && entry.name.endsWith(".md") ? "file" : "not markdown";
}

/** Whether a file of `size` bytes is too large to sync, known from its size alone; null when it must be read. */
export function isTooLargeBySize(size: number): boolean | null {
  // Its JSON encoding takes at least its UTF-8 bytes and two quotes, and at most six bytes per byte.
  if (size + 2 > MAX_JSON_BYTES) return true;
  if (size * 6 + 2 <= MAX_JSON_BYTES) return false;
  return null;
}

/** One task folder as a sweep found it: whether the store follows it, its followed files and its new ones. */
export type ScannedFolder = { owner: string; isFollowed: boolean; followed: number; fresh: readonly string[] };

/** What the limits leave out: whole task folders, and new files by `${owner}\0${rel}`. */
export type OverLimits = { folders: Set<string>; files: Set<string> };

/**
 * The folders and new files past the limits (TDD D13): MAX_TASK_FOLDERS per root, MAX_SET_FILES per set and
 * MAX_WORKSPACE_FILES per workspace. Files already followed always keep syncing and count first; then folders
 * the store follows come before new ones, each root's in the order given, and new files in the order given.
 */
export function overLimits(roots: readonly (readonly ScannedFolder[])[]): OverLimits {
  const over: OverLimits = { folders: new Set(), files: new Set() };
  const kept: ScannedFolder[] = [];
  for (const folders of roots) {
    const ordered = [...folders.filter((f) => f.isFollowed), ...folders.filter((f) => !f.isFollowed)];
    ordered.forEach((folder, i) => {
      if (i < MAX_TASK_FOLDERS) kept.push(folder);
      else over.folders.add(folder.owner);
    });
  }
  let room = MAX_WORKSPACE_FILES - kept.reduce((sum, folder) => sum + folder.followed, 0);
  for (const folder of [...kept.filter((f) => f.isFollowed), ...kept.filter((f) => !f.isFollowed)]) {
    let inSet = folder.followed;
    for (const rel of folder.fresh) {
      if (inSet < MAX_SET_FILES && room > 0) {
        inSet += 1;
        room -= 1;
      } else over.files.add(`${folder.owner}\0${rel}`);
    }
  }
  for (const owner of over.folders) {
    const folder = roots.flat().find((f) => f.owner === owner);
    for (const rel of folder?.fresh ?? []) over.files.add(`${owner}\0${rel}`);
  }
  return over;
}
