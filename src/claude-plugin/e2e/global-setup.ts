// Global setup of the "plugin-e2e" project (vitest.config.ts): installs the Claude Code versions the run needs
// and migrates one template database, which each session clones. Without DATABASE_URL the tests skip locally
// and fail in CI, so a missing database cannot turn the CI job green.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import dotenvFlow from "dotenv-flow";
import pg from "pg";
import { cacheRoot, installClaude, legsFromEnv } from "../host/install-claude.js";
import { withDatabase } from "./harness.js";

const run = promisify(execFile);

/** The node-pty the macOS terminal uses (harness.ts openTerminal). Pinned; installed into the test cache once. */
const NODE_PTY = "node-pty@1.1.0";

/**
 * Installs node-pty into its own folder of the test cache, on macOS only, and returns that folder. It is not a
 * dependency of this package: it has no Linux prebuild, so `npm ci` there would compile it and need a compiler.
 */
async function installNodePty(): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined;
  const dir = join(cacheRoot(), NODE_PTY);
  if (!existsSync(join(dir, "node_modules", "node-pty", "package.json"))) {
    await run("npm", ["install", "--prefix", dir, "--no-save", "--no-audit", "--no-fund", NODE_PTY]);
  }
  return dir;
}
dotenvFlow.config({ files: [".env", ".env.local", ".env.test", ".env.test.local"] });

export default async function setup(): Promise<() => Promise<void>> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    if (process.env.CI) throw new Error("plugin-e2e needs DATABASE_URL: the CI job must provide Postgres");
    process.stdout.write("[plugin-e2e] DATABASE_URL is not set: the end-to-end tests are skipped\n");
    return async () => {};
  }
  const base = decodeURIComponent(new URL(url).pathname.slice(1));
  const template = `${base}_pe2e_tpl`;
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  try {
    const { rows } = await admin.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE starts_with(datname, $1)",
      [`${base}_pe2e_`],
    );
    for (const { datname } of rows) await admin.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    await admin.query(`CREATE DATABASE "${template}"`);
  } finally {
    await admin.end();
  }
  const [installs, nodePty] = await Promise.all([
    Promise.all(legsFromEnv("e2e").map((leg) => installClaude(leg))),
    installNodePty(),
    run("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: withDatabase(url, template) } }),
  ]);
  process.env.WARDBY_E2E_DATABASE_URL = url;
  process.env.WARDBY_E2E_TEMPLATE_DB = template;
  if (nodePty) process.env.WARDBY_E2E_NODE_PTY = nodePty;
  process.env.WARDBY_E2E_BINS = JSON.stringify(Object.fromEntries(installs.map((i) => [i.version, i.bin])));

  return async () => {
    const cleanup = new pg.Client({ connectionString: url });
    await cleanup.connect();
    try {
      const { rows } = await cleanup.query<{ datname: string }>(
        "SELECT datname FROM pg_database WHERE starts_with(datname, $1)",
        [`${base}_pe2e_`],
      );
      for (const { datname } of rows) await cleanup.query(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
    } finally {
      await cleanup.end();
    }
  };
}
