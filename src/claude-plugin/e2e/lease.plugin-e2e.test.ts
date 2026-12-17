/**
 * Two real `claude` sessions in one workspace. One leads the sync (holds the root's lease in Claude Code's plugin
 * store); a file the other writes is synced by the leader; when the leader ends, the other takes over. The plugin's
 * own tests write the second session's store keys by hand; here two processes contend for the real store.
 */
import { afterAll, describe, expect, it } from "vitest";
import { e2eEnvironment, startSession, type Session } from "./harness.js";
import type { Rule } from "./fake-model.js";

const env = e2eEnvironment();
const TASK = ".agents/artifacts/e2e-lease";

describe.skipIf(!env)("two sessions in one workspace", () => {
  const sessions: Session[] = [];
  afterAll(async () => {
    // Last started first: a joined session must stop before the one that owns the database and the folder.
    for (const session of sessions.reverse()) await session.stop();
  });

  describe.each(Object.keys(env?.bins ?? {}))("claude %s", (version) => {
    it("syncs a follower's write through the leader, and takes over when the leader ends", async () => {
      let workspace = "";
      const write = (name: string, prompt: string, file: string): Rule => ({
        name,
        times: 1,
        when: (r) => r.lastUserText.includes(prompt) && r.toolResults.length === 0 && r.toolNames.includes("Write"),
        reply: () => ({ tool: "Write", input: { file_path: `${workspace}/${TASK}/${file}`, content: `# ${file}\n` } }),
      });
      const done: Rule = { name: "done", when: (r) => r.toolResults.length > 0, reply: { text: "done" } };
      const bin = env!.bins[version];

      const leader = await startSession({ version, bin, rules: [done] });
      sessions.push(leader);
      workspace = leader.workspace;
      await leader.syncOn();

      const follower = await startSession({
        version,
        bin,
        join: leader,
        rules: [write("first", "write first", "first.md"), write("second", "write second", "second.md"), done],
      });
      sessions.push(follower);
      await follower.serverReady();
      const titles = async () =>
        (await leader.db.query<{ title: string }>('SELECT title FROM "Document" ORDER BY "createdAt"')).rows.map(
          (row) => row.title,
        );

      // The follower writes; the leader's server creates the document.
      follower.send("write first\r");
      await follower.waitFor("the follower's file as a document", async () => (await titles()).includes("first"));

      // The leader ends and lets go of the lease; the follower leads and syncs its next write itself.
      await leader.exit();
      follower.send("write second\r");
      await follower.waitFor(
        "the second file after the takeover",
        async () => (await titles()).includes("second"),
        90_000,
      );
      expect(await titles()).toEqual(["first", "second"]);
      expect(follower.model.model.unfired()).toEqual([]);
    });
  });
});
