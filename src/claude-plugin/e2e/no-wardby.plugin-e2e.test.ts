/**
 * A workspace whose only MCP server is not Wardby: the plugin must detect that from the real server list and sync
 * nothing, even with sync turned on and Markdown written under a sync root.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { e2eEnvironment, startSession, type Session } from "./harness.js";

const env = e2eEnvironment();

describe.skipIf(!env)("a server that is not Wardby", () => {
  const sessions: Session[] = [];
  afterAll(async () => {
    // Last started first: a joined session must stop before the one that owns the database and the folder.
    for (const session of sessions.reverse()) await session.stop();
  });

  describe.each(Object.keys(env?.bins ?? {}))("claude %s", (version) => {
    it("syncs nothing", async () => {
      let workspace = "";
      const session = await startSession({
        version,
        bin: env!.bins[version],
        server: "stub",
        rules: [
          {
            name: "write",
            times: 1,
            when: (r) =>
              r.lastUserText.includes("create plan") && r.toolResults.length === 0 && r.toolNames.includes("Write"),
            reply: () => ({
              tool: "Write",
              input: { file_path: `${workspace}/.agents/artifacts/e2e-task/plan.md`, content: "# Plan\n" },
            }),
          },
          { name: "done", when: (r) => r.toolResults.length > 0, reply: { text: "done" } },
        ],
      });
      sessions.push(session);
      workspace = session.workspace;
      await session.serverReady();
      const seen = session.compact().length;
      session.send("/wardby-sync on\r");
      // Sync turns on, but the only server cannot hold documents, so the plugin has nowhere to sync to.
      await session.waitFor("the plugin to answer", () => session.compact().slice(seen).includes("Markdownsyncison"));
      session.send("create plan\r");
      await session.waitFor("the file", () => existsSync(join(workspace, ".agents/artifacts/e2e-task/plan.md")));
      await session.waitFor("the turn to end", () => (session.model.model.fired().done ?? 0) >= 1);
      // The plugin sweeps every 5 s: wait out two ticks before saying nothing happened.
      await new Promise((done) => setTimeout(done, 11_000));
      const { rows } = await session.db.query('SELECT count(*)::int AS n FROM "Document"');
      expect(rows[0]!.n).toBe(0);
      // Nothing was claimed either: no line on screen says a file was synced.
      expect(session.compact()).not.toMatch(/syncedto/i);
    });
  });
});
