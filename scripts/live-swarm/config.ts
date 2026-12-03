// Settings shared by every swarm script.
//   SWARM_BASE  server under test (default ${BASE})
//   SWARM_OUT   folder for browser sessions and results (default scripts/live-swarm/out, git-ignored). It holds
//               session cookies: keep it private.
//   SWARM_OWNER owner of the documents the setups create (required by the setups)
//   SWARM_I_KNOW=1 lets the setups and runners use a database whose name has no "swarm" in it, or a server that
//               is not on this machine
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const BASE = process.env.SWARM_BASE ?? "http://localhost:3430";
export const HOST = new URL(BASE).hostname;
export const WS_BASE = BASE.replace(/^http/, "ws");
export const OUT = process.env.SWARM_OUT ?? fileURLToPath(new URL("./out", import.meta.url));

/** Creates the output folder (mode 700) and returns it. */
export function ensureOut(): string {
  mkdirSync(OUT, { recursive: true, mode: 0o700 });
  return OUT;
}

/** The owner's subject (sign-in name) for the documents a setup creates. */
export function requireOwner(): string {
  const owner = process.env.SWARM_OWNER;
  if (!owner) {
    console.error("SWARM_OWNER is required: the sign-in name that owns the swarm's documents, e.g. owner@example.test");
    process.exit(1);
  }
  return owner;
}

/**
 * Refuses to write to a database or server that does not look like a throwaway swarm target: the database name must
 * contain "swarm" and SWARM_BASE must be on this machine, unless SWARM_I_KNOW=1. The setups and runners create
 * principals, grants, sessions and versions, and the checkout's .env may point DATABASE_URL somewhere real.
 */
export function guardTarget(): void {
  if (process.env.SWARM_I_KNOW === "1") return;
  const why: string[] = [];
  let dbName = "";
  try {
    dbName = new URL(process.env.DATABASE_URL ?? "").pathname.replace(/^\//, "");
  } catch {
    why.push("DATABASE_URL is not set or not a URL");
  }
  if (dbName && !/swarm/i.test(dbName)) why.push(`the database "${dbName}" has no "swarm" in its name`);
  if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(HOST))
    why.push(`SWARM_BASE is not on this machine (${HOST})`);
  if (why.length) {
    console.error(
      `Refusing to run: ${why.join("; ")}. Use a throwaway swarm database and a local server, or set SWARM_I_KNOW=1.`,
    );
    process.exit(1);
  }
}

/** Text with every tag removed (repeated until none is left), for comparing content. Never rendered. */
export function stripTags(s: string): string {
  let prev: string;
  do {
    prev = s;
    s = s.replace(/<[^>]*>/g, "");
  } while (s !== prev);
  return s;
}

/** `s` with regular-expression syntax escaped, for building a pattern from a marker or an argument. */
export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Ends a runner: exit code 1 when it found lost or duplicated text or other problems, so automation can tell. */
export function finish(failed: boolean): never {
  process.exit(failed ? 1 : 0);
}
