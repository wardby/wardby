// Pure: plain values in and out. No "claude-code" import, no I/O of its own, and no runtime import of another
// file (src/claude-plugin/doc-sync.test.ts imports this under the repository's own tsconfig).
//
// Whether Markdown sync is on in a workspace (TDD D16, D19): one store key per workspace, set by /wardby-sync on
// and deleted by /wardby-sync off. Absent is off, so nothing syncs until someone turns it on. The key holds the
// workspace's path; the value holds when it was turned on, and the Wardby server its new sets go to.

/** What every switch key starts with; the workspace's absolute path follows it. */
const SWITCH_PREFIX = "docsync/v1/workspace:";

/** The store key of the workspace's switch: its absolute path ($.session.root()). */
export const switchKey = (workspace: string): string => `${SWITCH_PREFIX}${workspace}`;

/** The workspace a switch key is for; null for any other key (a folder entry, a lease, a dirty mark). */
export function workspaceOf(key: string): string | null {
  if (!key.startsWith(SWITCH_PREFIX)) return null;
  const workspace = key.slice(SWITCH_PREFIX.length);
  return workspace === "" ? null : workspace;
}

/** An id and the name shown for it: a person, a team (its `principalId`), or a writer agent. */
export type Named = { id: string; name: string };

/**
 * A workspace's switch while it is on: when it was turned on, and the MCP server its new document sets go to (as
 * /mcp names it). A switch written before servers were recorded has no `server`: this folder's server takes it once.
 */
export type Switch = { at: number; server?: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A stored value read as an id with its name; null when it isn't one. */
export function readNamed(value: unknown): Named | null {
  if (!isRecord(value)) return null;
  const { id, name } = value;
  return typeof id === "string" && id !== "" && typeof name === "string" && name !== "" ? { id, name } : null;
}

/**
 * The switch a stored value holds; null when there is none, or it isn't one (read as off). A switch written by an
 * earlier build holds `{ at, owner, router }`: the two extra fields are ignored, so a workspace turned on with that
 * build stays on.
 */
export function readSwitch(value: unknown): Switch | null {
  if (!isRecord(value)) return null;
  const { at, server } = value;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return typeof server === "string" && server !== "" ? { at, server } : { at };
}

/**
 * What `/wardby-sync <args>` asks for: `on`, `off`, `status` or `settings`, in any case and spacing; anything else,
 * nothing included, shows how to use it, so a mistyped command never turns sync on.
 */
export function parseSyncArgs(args: string): "on" | "off" | "status" | "settings" | "usage" {
  const word = args.trim().toLowerCase();
  return word === "on" || word === "off" || word === "status" || word === "settings" ? word : "usage";
}
