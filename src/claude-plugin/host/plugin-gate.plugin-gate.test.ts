import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { SYNC_MIN_CLAUDE_CODE } from "../command.js";
import { installClaude, legAtLeast, legsFromEnv, type ClaudeInstall } from "./install-claude.js";

const PLUGIN = resolve(import.meta.dirname, "../../../plugins/claude-code");

/** Runs one `claude` command and resolves with its exit code and everything it printed. */
function claude(bin: string, args: string[]): Promise<{ code: number | null; output: string }> {
  // Its own config folder, so the run neither reads nor changes the developer's Claude Code settings.
  const config = mkdtempSync(join(tmpdir(), "wardby-claude-gate-"));
  return new Promise((done, fail) => {
    const child = spawn(bin, args, {
      cwd: PLUGIN,
      env: { ...process.env, CLAUDE_CONFIG_DIR: config, DISABLE_AUTOUPDATER: "1", CI: "1" },
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", fail);
    child.on("close", (code) => done({ code, output }));
  });
}

// One vitest test per version and command: the plugin's own tests (hundreds) collapse into it, so a failure
// names the Claude Code version and carries the full output of the child.
describe.each(legsFromEnv("gate"))("claude-code %s", (leg) => {
  let install: ClaudeInstall;
  beforeAll(async () => {
    install = await installClaude(leg);
  });

  it("validates the plugin manifest", async () => {
    const { code, output } = await claude(install.bin, ["plugin", "validate", PLUGIN]);
    expect(code, `claude ${install.version} plugin validate:\n${output}`).toBe(0);
  });

  // Below the sync floor the sync tests fail by design (no versioned store), so only the pane's tests could run
  // there, and `claude plugin test` cannot pick files. The manifest check and the e2e's session cover that leg.
  it.skipIf(!legAtLeast(leg, SYNC_MIN_CLAUDE_CODE))("passes the plugin's own tests", async () => {
    const { code, output } = await claude(install.bin, ["plugin", "test", PLUGIN]);
    expect(code, `claude ${install.version} plugin test:\n${output}`).toBe(0);
  });
});
