// Global setup of the "plugin-e2e" project (vitest.config.ts): installs the Claude Code versions the run needs
// and migrates one template database, which each session clones. Without DATABASE_URL the tests skip locally
// and fail in CI, so a missing database cannot turn the CI job green.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import dotenvFlow from "dotenv-flow";
import pg from "pg";
import { installClaude, legsFromEnv } from "../host/install-claude.js";
import { withDatabase } from "./harness.js";

const run = promisify(execFile);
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
  const [installs] = await Promise.all([
    Promise.all(legsFromEnv("e2e").map((leg) => installClaude(leg))),
    run("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: withDatabase(url, template) } }),
  ]);
  process.env.WARDBY_E2E_DATABASE_URL = url;
  process.env.WARDBY_E2E_TEMPLATE_DB = template;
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
