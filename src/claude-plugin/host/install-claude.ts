import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PANE_MIN_CLAUDE_CODE, SYNC_MIN_CLAUDE_CODE } from "../command.js";

const run = promisify(execFile);
const PACKAGE = "@anthropic-ai/claude-code";

export type ClaudeInstall = { version: string; bin: string };

/** Whether a Claude Code leg is at least `floor`: "latest" always is; anything else is compared by number. */
export function legAtLeast(leg: string, floor: string): boolean {
  if (leg === "latest") return true;
  const parts = (v: string): number[] => v.split(/[.-]/).slice(0, 3).map(Number);
  const [a, b] = [parts(leg), parts(floor)];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
}

/**
 * The Claude Code versions a plugin test runs against. `gate` (`claude plugin validate`, and `claude plugin test`
 * where sync exists) runs on the pane floor, the sync floor and the latest release. `e2e` (sync through a real
 * session) runs on the sync floor and the latest release, since sync is off below it. `CLAUDE_VERSION` (comma
 * separated; a version, "latest", "floor" for the sync floor or "pane-floor") replaces the list; `e2e` drops the
 * legs below the sync floor, so one CI setting can serve both suites.
 */
export function legsFromEnv(kind: "gate" | "e2e", env: NodeJS.ProcessEnv = process.env): string[] {
  const alias: Record<string, string> = { floor: SYNC_MIN_CLAUDE_CODE, "pane-floor": PANE_MIN_CLAUDE_CODE };
  const wanted = env.CLAUDE_VERSION?.split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .map((leg) => alias[leg] ?? leg);
  const legs = wanted?.length ? wanted : [PANE_MIN_CLAUDE_CODE, SYNC_MIN_CLAUDE_CODE, "latest"];
  return kind === "e2e" ? legs.filter((leg) => legAtLeast(leg, SYNC_MIN_CLAUDE_CODE)) : legs;
}

/** Where installs live. The folder name is the resolved version, so a second run installs nothing. */
export function cacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  return env.WARDBY_CLAUDE_CACHE || join(homedir(), ".cache", "wardby-claude-plugin-tests");
}

export function claudeBinPath(prefix: string): string {
  return join(prefix, "node_modules", ".bin", process.platform === "win32" ? "claude.cmd" : "claude");
}

async function resolveVersion(version: string): Promise<string> {
  if (version !== "latest") return version;
  const { stdout } = await run("npm", ["view", PACKAGE, "dist-tags.latest"], { timeout: 60_000 });
  const resolved = stdout.trim();
  if (!/^\d+\.\d+\.\d+/.test(resolved))
    throw new Error(`npm did not return a version for ${PACKAGE}@latest: ${stdout}`);
  return resolved;
}

const installs = new Map<string, Promise<ClaudeInstall>>();

/**
 * Installs one Claude Code version into the cache (once) and returns its binary. Never uses the `claude` on PATH
 * or a CLAUDE_BIN, so a developer's own version cannot make a local run differ from CI.
 */
export function installClaude(version: string, env: NodeJS.ProcessEnv = process.env): Promise<ClaudeInstall> {
  const key = `${cacheRoot(env)}\0${version}`;
  let pending = installs.get(key);
  if (!pending) {
    pending = doInstall(version, env);
    installs.set(key, pending);
    // A failed install must not be remembered, or one transient error fails every later call in this run.
    pending.catch(() => installs.delete(key));
  }
  return pending;
}

async function doInstall(version: string, env: NodeJS.ProcessEnv): Promise<ClaudeInstall> {
  const resolved = await resolveVersion(version);
  const prefix = join(cacheRoot(env), resolved);
  const bin = claudeBinPath(prefix);
  if (!(await works(bin))) {
    await mkdir(prefix, { recursive: true });
    await run("npm", ["install", "--prefix", prefix, "--no-audit", "--no-fund", `${PACKAGE}@${resolved}`], {
      timeout: 600_000,
      env: { ...process.env, DISABLE_AUTOUPDATER: "1" },
    });
    if (!(await works(bin))) throw new Error(`${PACKAGE}@${resolved} installed but ${bin} does not run`);
  }
  return { version: resolved, bin };
}

async function works(bin: string): Promise<boolean> {
  if (!existsSync(bin)) return false;
  try {
    await run(bin, ["--version"], { timeout: 60_000, env: { ...process.env, DISABLE_AUTOUPDATER: "1" } });
    return true;
  } catch {
    return false;
  }
}
