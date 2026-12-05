/**
 * Guard: every direct agent query and every raw SQL over "Agent" in source
 * filters out soft-deleted agents (src/core/live-agent.ts), or is listed in
 * ALLOWED with the number of unfiltered sites and why.
 * shortcut: relation reads (`include: { agent: … }`, `where: { agent: … }`) are not scanned; the
 * soft-delete database tests cover them. Upgrade to a type-level check if they regress.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "..", "..");
const SRC = join(ROOT, "src");

/** Files allowed this many unfiltered sites, and why. A new site in one of them still fails. */
const ALLOWED: Record<string, { count: number; reason: string }> = {
  "src/mcp/auth/grants-cli.ts": {
    count: 17,
    reason:
      "upgrade report run against pre-migration schemas (no deletedAt column; links are removed on delete), " +
      "and an update of the row read live in the same transaction",
  },
  "src/mcp/tools/agents.ts": {
    count: 4,
    reason: "two updates of the row read live in the same transaction; two list_agents reads whose where is built live",
  },
  "src/mcp/server.ts": { count: 1, reason: "MCP prompts: where built by readableAgentsWhere / liveAgentWhere above" },
  "src/mcp/tools/agent-links.ts": { count: 1, reason: "where built by readableAgentsWhere / LIVE_AGENT above" },
  "src/core/work/input-changes.ts": {
    count: 1,
    reason: "names the author of a past input version: history, so a deleted agent's name still shows",
  },
  "src/mcp/tools/runs.ts": { count: 1, reason: "where built by readableAgentsWhere / LIVE_AGENT above" },
  "src/mcp/tools/cost-report.ts": { count: 1, reason: "where built by readableAgentsWhere" },
  "src/mcp/tools/scheduling.ts": { count: 1, reason: "update of the row read live in the same transaction" },
  "src/core/budget-groups.ts": { count: 1, reason: "spend exception: a run tree's root agent, for its cap" },
  "src/core/cost-report.ts": { count: 1, reason: "spend exception: labels for cost rows" },
  "src/viewer/spend.ts": {
    count: 2,
    reason: "spend exception: the Spend page shows soft-deleted agents (group totals and the agent filter)",
  },
  "src/viewer/users.ts": { count: 1, reason: "spend exception: an owner's spend over all of its agents" },
  "src/core/agent-prompt-versions.ts": { count: 1, reason: "update of the row read live in the same transaction" },
  "src/core/grants.ts": { count: 1, reason: "updateMany of ids read live just before" },
  "src/core/scheduler.ts": { count: 1, reason: "writes lastScheduledAt on the row dispatchRun just read live" },
  "src/cli.ts": { count: 3, reason: "updates of the row read live just before" },
  "src/import/create.ts": {
    count: 2,
    reason: "upsert/update by name: a soft-deleted agent's name was freed by its rename",
  },
  "src/quickstart/coding-db.ts": { count: 1, reason: "update of the row read live just before" },
  "src/quickstart/index.ts": { count: 1, reason: "update of the row read live just before" },
};

const QUERY =
  /\.agent\.(findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|count|groupBy|aggregate|update|updateMany|upsert)\(/g;
const LIVE = /LIVE_AGENT|liveAgentWhere|deletedAt/;

/** The text of the call starting at `open` (an opening paren), by paren matching. */
function callText(source: string, open: number): string {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === "(") depth++;
    else if (source[i] === ")" && --depth === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

/** Every unfiltered site in one file's source: direct agent queries and raw SQL literals over "Agent". */
export function unfilteredSites(source: string): number[] {
  const lines: number[] = [];
  const lineOf = (index: number) => source.slice(0, index).split("\n").length;
  for (const m of source.matchAll(QUERY)) {
    const open = m.index + m[0].length - 1;
    if (!LIVE.test(callText(source, open))) lines.push(lineOf(m.index));
  }
  for (const m of source.matchAll(/`[^`]*\b(?:FROM|JOIN|UPDATE|INTO) "Agent"[^`]*`/g)) {
    if (!/LIVE_AGENT_SQL|deletedAt/.test(m[0])) lines.push(lineOf(m.index));
  }
  return lines;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sourceFiles(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$|\.test-support\.ts$|\.d\.ts$/.test(entry.name)) return [];
    return [path];
  });
}

describe("live-agent guard", () => {
  it("flags only the unfiltered call (self-check)", () => {
    const fixture = [
      "await db.agent.findUnique({ where: liveAgentWhere({ id }) });",
      "await db.agent.findMany({ where: { ownerId } });",
      'await db.$queryRaw`SELECT 1 FROM "Agent" a WHERE ${LIVE_AGENT_SQL("a")}`;',
      'await db.$queryRaw`SELECT 1 FROM "Agent" a`;',
    ].join("\n");
    expect(unfilteredSites(fixture)).toEqual([2, 4]);
  });

  it("every agent query in src filters soft-deleted agents or is allowlisted", () => {
    const problems: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const rel = relative(ROOT, file).split("\\").join("/");
      const sites = unfilteredSites(readFileSync(file, "utf8"));
      const allowed = ALLOWED[rel]?.count ?? 0;
      if (sites.length > allowed) problems.push(`${rel}: lines ${sites.join(", ")} (allowed ${allowed})`);
    }
    expect(
      problems,
      "Add LIVE_AGENT / liveAgentWhere from src/core/live-agent.ts to each, or an ALLOWED entry with the reason:\n" +
        problems.join("\n"),
    ).toEqual([]);
  });
});
