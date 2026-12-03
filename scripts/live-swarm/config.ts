// Settings shared by every swarm script.
//   SWARM_BASE  server under test (default ${BASE})
//   SWARM_OUT   folder for browser sessions and results (default scripts/live-swarm/out, git-ignored). It holds
//               session cookies: keep it private.
//   SWARM_OWNER owner of the documents the setups create (required by the setups)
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
