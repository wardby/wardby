// Pure: plain values in and out. No "claude-code" import, no I/O, and no runtime import of another file
// (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig).

/** One sync root: a folder relative to the workspace, grouped by task folder or by Claude session. */
export type SyncRoot = { path: string; group: "folder" | "session" };

/** Why an entry of the syncRoots setting was skipped, or that the list was cut. */
export type RootProblem =
  | { kind: "absolute" | "parent" | "workspace" | "nested" | "duplicate"; entry: string }
  | { kind: "too-many"; kept: number; given: number };

/** The most roots one workspace syncs; later entries are dropped with one toast. */
export const MAX_ROOTS = 10;

const BY_SESSION = /\s*\(by session\)\s*$/i;

/** The entry as a clean relative path ("./docs//x/" → "docs/x"), or the reason it can't be one. */
function normalized(entry: string): { path: string } | { problem: "absolute" | "parent" } {
  const spelled = entry.replace(/\\/g, "/");
  if (/^([/~]|[A-Za-z]:)/.test(spelled)) return { problem: "absolute" };
  const parts = spelled.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === "..")) return { problem: "parent" };
  return { path: parts.join("/") };
}

const isInside = (inner: string, outer: string): boolean => inner.startsWith(`${outer}/`);

/**
 * The roots the syncRoots setting lists: comma-separated paths relative to the workspace, each optionally
 * ending in "(by session)". Empty (or not a string) turns sync off. An absolute entry, one holding "..",
 * or one inside another root (or repeating one) is skipped and reported through `warn`; the rest apply.
 * Past MAX_ROOTS entries only the first MAX_ROOTS are read, reported once.
 */
export function parseSyncRoots(value: unknown, warn: (problem: RootProblem) => void = () => {}): SyncRoot[] {
  if (typeof value !== "string") return [];
  const given = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (given.length > MAX_ROOTS) warn({ kind: "too-many", kept: MAX_ROOTS, given: given.length });
  const valid: (SyncRoot & { entry: string })[] = [];
  for (const entry of given.slice(0, MAX_ROOTS)) {
    const group = BY_SESSION.test(entry) ? "session" : "folder";
    const clean = normalized(entry.replace(BY_SESSION, "").trim());
    if ("problem" in clean) {
      warn({ kind: clean.problem, entry });
      continue;
    }
    // "", "." and "./" all name the workspace itself, which would hold every other root and its own files.
    if (clean.path === "") {
      warn({ kind: "workspace", entry });
      continue;
    }
    valid.push({ path: clean.path, group, entry });
  }
  const roots: SyncRoot[] = [];
  valid.forEach((root, i) => {
    if (valid.some((other) => isInside(root.path, other.path))) return warn({ kind: "nested", entry: root.entry });
    if (valid.slice(0, i).some((other) => other.path === root.path))
      return warn({ kind: "duplicate", entry: root.entry });
    roots.push({ path: root.path, group: root.group });
  });
  return roots;
}
