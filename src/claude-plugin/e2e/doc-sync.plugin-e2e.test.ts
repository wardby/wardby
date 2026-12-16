/**
 * One real `claude` session in a pseudo-terminal, with the plugin loaded from this checkout, the real `wardby mcp`
 * over stdio on Postgres, and a fake model that makes the tool calls. It checks what the plugin's own tests cannot:
 * that the real server's results are the shape the sync reads, through the whole path from Claude's `Write` to a
 * row in Postgres and back. Assertions read the database, never the plugin.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { e2eEnvironment, startSession, type Session } from "./harness.js";
import type { Rule } from "./fake-model.js";

const env = e2eEnvironment();
const TASK = ".agents/artifacts/e2e-task";

/** A rule for one of the prompts below: it answers the first main-thread request that carries the prompt. */
const prompted = (
  name: string,
  prompt: string,
  tool: string,
  input: (workspace: string) => Record<string, unknown>,
) => {
  let workspace = "";
  const rule: Rule = {
    name,
    times: 1,
    when: (r) => r.lastUserText.includes(prompt) && r.toolResults.length === 0 && r.toolNames.includes(tool),
    reply: () => ({ tool, input: input(workspace) }),
  };
  return { rule, at: (path: string) => void (workspace = path) };
};

describe.skipIf(!env)("Markdown sync through a real claude session", () => {
  const sessions: Session[] = [];
  afterAll(async () => {
    // Last started first: a joined session must stop before the one that owns the database and the folder.
    for (const session of sessions.reverse()) await session.stop();
  });

  describe.each(Object.keys(env?.bins ?? {}))("claude %s", (version) => {
    it("creates, publishes, pulls, renames and archives a document", async () => {
      const create = prompted("write", "create plan", "Write", (ws) => ({
        file_path: `${ws}/${TASK}/plan.md`,
        content: "# Plan\n\nhello\n",
      }));
      const edit = prompted("edit", "edit plan", "Edit", (ws) => ({
        file_path: `${ws}/${TASK}/plan.md`,
        old_string: "hello",
        new_string: "hello world",
      }));
      const read = prompted("read", "read plan", "Read", (ws) => ({ file_path: `${ws}/${TASK}/plan.md` }));
      const rename = prompted("rename", "rename plan", "Bash", () => ({
        command: `mv ${TASK}/plan.md ${TASK}/plan-renamed.md`,
        description: "rename",
      }));
      const remove = prompted("remove", "delete plan", "Bash", () => ({
        command: `rm ${TASK}/plan-renamed.md`,
        description: "delete",
      }));
      const done: Rule = { name: "done", when: (r) => r.toolResults.length > 0, reply: { text: "done" } };
      const session = await startSession({
        version,
        bin: env!.bins[version],
        rules: [create.rule, edit.rule, read.rule, rename.rule, remove.rule, done],
      });
      sessions.push(session);
      for (const prompted of [create, edit, read, rename, remove]) prompted.at(session.workspace);
      const file = (name: string) => join(session.workspace, TASK, name);
      const documents = async () =>
        (
          await session.db.query<{
            id: string;
            title: string;
            reviewState: string;
            versions: number;
            markdown: string;
          }>(
            `SELECT d.id, d.title, d."reviewState",
                    (SELECT max(number) FROM "DocumentVersion" v WHERE v."documentId" = d.id)::int AS versions,
                    (SELECT markdown FROM "DocumentVersion" v WHERE v."documentId" = d.id ORDER BY number DESC LIMIT 1) AS markdown
               FROM "Document" d ORDER BY d."createdAt"`,
          )
        ).rows;
      // A prompt sent while Claude is still finishing the last turn is queued and reaches the model as injected text,
      // not as the person's message, so each turn is over (Claude's Stop hook ran) before the next prompt.
      const endedTurns = () => session.turnsEnded();
      let turns = 0;
      const turnDone = async (rule: string) => {
        await session.waitFor(
          `the model to finish the ${rule} turn`,
          () => (session.model.model.fired()[rule] ?? 0) >= 1,
        );
        turns += 1;
        await session.waitFor(`Claude to end the ${rule} turn`, () => endedTurns() >= turns);
      };

      await session.syncOn();

      // Write creates the document.
      session.send("create plan\r");
      const created = await session.waitFor("the document in Postgres", async () => (await documents())[0]);
      expect(created).toMatchObject({ title: "plan", versions: 1, markdown: "# Plan\n\nhello\n" });

      // Edit publishes a new version.
      await session.waitFor("the model to finish the first turn", () => session.model.model.fired().done >= 1);
      turns += 1;
      await session.waitFor("Claude to end the first turn", () => endedTurns() >= turns);
      session.send("edit plan\r");
      await turnDone("edit");
      const edited = await session.waitFor("version 2", async () => (await documents()).find((d) => d.versions === 2));
      expect(edited.markdown).toBe("# Plan\n\nhello world\n");

      // An edit made in Wardby reaches the file when Claude reads it.
      await session.callTool("publish_version", {
        documentId: created.id,
        baseNumber: 2,
        markdown: "# Plan\n\nedited in Wardby\n",
      });
      session.send("read plan\r");
      await turnDone("read");
      await session.waitFor("the Wardby edit in the file", () =>
        readFileSync(file("plan.md"), "utf8").includes("edited in Wardby"),
      );

      // A rename keeps the one document; a delete archives it.
      session.send("rename plan\r");
      await turnDone("rename");
      await session.waitFor("the renamed file", () => existsSync(file("plan-renamed.md")));
      expect(await documents()).toHaveLength(1);
      session.send("delete plan\r");
      await turnDone("remove");
      await session.waitFor("the document archived", async () => (await documents())[0]?.reviewState === "archived");
      expect(session.model.model.unfired()).toEqual([]);
    });
  });
});
