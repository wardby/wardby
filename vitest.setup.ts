// Tests load modules directly, not through cli.ts/env.ts, so the HTTP runtime
// has to be installed here too — several suites import (transitively) the
// Kubernetes client, which hijacks the global dispatcher process-wide and
// breaks Node's built-in fetch for every suite that follows in the same worker.
import "./src/core/http-runtime.js";
import dotenvFlow from "dotenv-flow";

// dotenv-flow omits .env.local for NODE_ENV=test by default. Tests opt into
// local settings while retaining dedicated test files as the final override.
dotenvFlow.config({
  files: [".env", ".env.local", ".env.test", ".env.test.local"],
});

// Each Prisma client sizes its pg pool to availableParallelism() * 2 + 1 (src/core/db.ts), and Vitest runs
// availableParallelism() - 1 files at once, so a many-core machine opens more connections than Postgres
// allows ("too many clients already"). Cap every pool the tests open; a URL that already sets
// connection_limit keeps its own value. db.ts (poolSettings) and pg-auth.ts both accept it. Never log the URL.
const TEST_DB_POOL_MAX = "4";
if (process.env.DATABASE_URL) {
  try {
    const url = new URL(process.env.DATABASE_URL);
    if (!url.searchParams.has("connection_limit")) {
      url.searchParams.set("connection_limit", TEST_DB_POOL_MAX);
      process.env.DATABASE_URL = url.toString();
    }
  } catch {
    // Not a URL: leave it for the tests that check malformed values.
  }
}
