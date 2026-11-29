import { describe, it, expect, afterEach, vi } from "vitest";
import { existsSync, mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resumeCommand, withoutLink } from "./command.js";
import { GEMINI_RESUME_FLAG } from "./gemini-session.js";
import {
  claudeArgs,
  geminiArgs,
  mcpConfig,
  moveNote,
  parseClaudeVersion,
  printableCommand,
  UNKNOWN_VERSION_NOTE,
  WORKER_WORKSPACE,
} from "./launch.js";
import {
  BODY,
  FAKE_TOKEN,
  makeRepo,
  meta,
  RUN_ID,
  serveTranscript,
  SESSION_ID,
  transcriptGzip,
} from "./resume.test-support.js";

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.restoreAllMocks();
});

async function setup(repo = makeRepo(), resultBranch: string | null = "wardby/run-x") {
  const gzip = transcriptGzip();
  const served = await serveTranscript({
    gzip,
    meta: meta({ repository: `local:${repo.dir}`, headRef: "main", resultBranch, baseSha: repo.base }, gzip),
  });
  server = served.server;
  const lines: string[] = [];
  const launches: { cwd: string; args: string[] }[] = [];
  const sessionsRoot = mkdtempSync(join(tmpdir(), "wardby-sessions-"));
  const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  const deps = {
    cwd: tmpdir(),
    sessionsRoot,
    out: (line: string) => lines.push(line),
    claudeVersion: async () => "2.1.312 (Claude Code)",
    launch: async (cwd: string, args: string[]) => {
      launches.push({ cwd, args });
      return 0;
    },
  };
  return { repo, link: served.link, lines, launches, sessionsRoot, stdout, deps };
}

function allOutput(lines: string[], stdout: { mock: { calls: unknown[][] } }): string {
  return [...lines, ...stdout.mock.calls.map((call) => String(call[0]))].join("\n");
}

describe("wardby resume", () => {
  it("imports the session, checks the run out and starts claude --resume with the stand-in", async () => {
    const { repo, link, lines, launches, sessionsRoot, stdout, deps } = await setup();
    expect(await resumeCommand([link], deps)).toBe(0);
    const sessionFile = join(sessionsRoot, RUN_ID, `${SESSION_ID}.jsonl`);
    expect(readFileSync(sessionFile, "utf8")).toBe(BODY);
    const configPath = join(sessionsRoot, RUN_ID, "mcp-config.json");
    const checkout = join(repo.dir, "..", `app-run-${RUN_ID.slice(-8)}`);
    expect(JSON.parse(readFileSync(configPath, "utf8"))).toEqual(mcpConfig({ checkout, from: "/workspace" }));
    expect(statSync(configPath).mode & 0o777).toBe(0o600);
    expect(launches).toHaveLength(1);
    expect(launches[0].cwd).toBe(checkout);
    expect(launches[0].args.slice(0, 6)).toEqual([
      "--resume",
      sessionFile,
      "--mcp-config",
      configPath,
      "--system-prompt-snapshot",
      "off",
    ]);
    expect(launches[0].args[6]).toBe("--append-system-prompt");
    expect(launches[0].args[7]).toBe(
      moveNote({ runId: RUN_ID, ref: "wardby/run-x", from: "/workspace", checkout, runChanges: true }),
    );
    expect(launches[0].args[7]).toContain("already contains the run's changes");
    const output = allOutput(lines, stdout);
    expect(output).toContain(`Session file: ${sessionFile}`);
    expect(output).toContain(`Checkout:     ${checkout} at wardby/run-x`);
    expect(output).not.toContain(FAKE_TOKEN);
    expect(output).not.toContain(encodeURIComponent(FAKE_TOKEN));
  });

  it("the move note says the run's changes are missing when the checkout fell back to the base commit", async () => {
    const repo = makeRepo();
    const { link, launches, deps } = await setup(repo, "wardby/run-gone");
    expect(await resumeCommand([link], deps)).toBe(0);
    const note = launches[0].args[7];
    expect(note).toContain(`checked out at ${repo.base}`);
    expect(note).toContain("the run's changes are not in it");
    expect(note).not.toContain("already contains");
  });

  it("--here leaves the run's changes out of the move note", async () => {
    const { link, launches, deps } = await setup();
    expect(await resumeCommand([link, "--here"], deps)).toBe(0);
    const note = launches[0].args[7];
    expect(note).not.toContain("already contains");
    expect(note).not.toContain("changes are not in it");
  });

  it("--print prints the command instead of starting claude, and so does a missing claude", async () => {
    const first = await setup();
    expect(await resumeCommand([first.link, "--print"], first.deps)).toBe(0);
    expect(first.launches).toHaveLength(0);
    const printed = String(first.stdout.mock.calls.at(-1)?.[0]);
    expect(printed).toMatch(/^cd .* && claude --resume /);
    expect(printed).not.toContain(FAKE_TOKEN);
    server?.close();

    const second = await setup();
    expect(await resumeCommand([second.link], { ...second.deps, claudeVersion: async () => undefined })).toBe(0);
    expect(second.launches).toHaveLength(0);
    expect(second.lines.join("\n")).toMatch(/claude\) was not found on PATH/);
    // Unknown version: the flag stays in, with a note on removing it for an old Claude Code.
    expect(String(second.stdout.mock.calls.at(-1)?.[0])).toContain("--system-prompt-snapshot off");
    expect(second.lines).toContain(`Note: ${UNKNOWN_VERSION_NOTE}`);
  });

  it("writes nothing when the checkout is refused", async () => {
    const { link, lines, sessionsRoot, deps } = await setup();
    const other = mkdtempSync(join(tmpdir(), "occupied-"));
    expect(await resumeCommand([link, "--dir", other], deps)).toBe(1);
    expect(lines.at(-1)).toMatch(/^wardby resume: .*already exists/);
    expect(() => statSync(join(sessionsRoot, RUN_ID))).toThrow();
  });

  it("removes the link from an unexpected error's message", async () => {
    const { link, lines, stdout, deps } = await setup();
    // An error that is not a ResumeError (a bug, or a file system or spawn failure).
    const code = await resumeCommand([link], {
      ...deps,
      launch: () => Promise.reject(new Error(`launch failed for ${link} (${encodeURIComponent(FAKE_TOKEN)})`)),
    });
    expect(code).toBe(1);
    expect(lines.at(-1)).toBe("wardby resume: launch failed for [link] ([link])");
    expect(allOutput(lines, stdout)).not.toContain(FAKE_TOKEN);
    expect(allOutput(lines, stdout)).not.toContain(encodeURIComponent(FAKE_TOKEN));
    expect(withoutLink(`a ${link} b ${FAKE_TOKEN} c ${encodeURIComponent(FAKE_TOKEN)}`, link)).toBe(
      "a [link] b [link] c [link]",
    );
  });

  it('reads the link from standard input with "-", keeping it out of argv', async () => {
    const { link, lines, launches, stdout, deps } = await setup();
    expect(await resumeCommand(["-"], { ...deps, readLink: async () => `${link}\n` })).toBe(0);
    expect(launches).toHaveLength(1);
    expect(launches[0].args.join(" ")).not.toContain(FAKE_TOKEN);
    expect(allOutput(lines, stdout)).not.toContain(FAKE_TOKEN);
  });

  it("refuses a local: run from a remote link and writes nothing", async () => {
    const { link, lines, sessionsRoot, deps } = await setup();
    const remote = link.replace(/^http:\/\/127\.0\.0\.1:\d+/, "https://wardby.example.com");
    // The remote server is the local test server underneath.
    const viaLocal: typeof globalThis.fetch = (input, init) =>
      globalThis.fetch(
        (input instanceof URL ? input.href : (input as string)).replace(
          "https://wardby.example.com",
          new URL(link).origin,
        ),
        init,
      );
    expect(await resumeCommand([remote], { ...deps, fetch: viaLocal })).toBe(1);
    expect(lines.at(-1)).toMatch(/^wardby resume: local_repository_refused: /);
    expect(() => statSync(join(sessionsRoot, RUN_ID))).toThrow();
  });

  it("restores a Gemini CLI run into ~/.gemini and starts gemini on the session in the checkout, printing the note", async () => {
    const repo = makeRepo();
    const gzip = transcriptGzip(
      `${JSON.stringify({ sessionId: SESSION_ID, type: "user" })}\n`,
      SESSION_ID,
      "gemini-cli",
    );
    const served = await serveTranscript({
      gzip,
      meta: meta(
        {
          provider: "gemini-cli",
          repository: `local:${repo.dir}`,
          headRef: "main",
          resultBranch: "wardby/run-x",
          baseSha: repo.base,
        },
        gzip,
      ),
    });
    server = served.server;
    const lines: string[] = [];
    const launches: { cwd: string; args: string[] }[] = [];
    const geminiHome = mkdtempSync(join(tmpdir(), "wardby-gemini-home-"));
    const sessionsRoot = mkdtempSync(join(tmpdir(), "wardby-sessions-"));
    const code = await resumeCommand([served.link], {
      cwd: tmpdir(),
      geminiHome,
      sessionsRoot,
      out: (line) => lines.push(line),
      geminiVersion: async () => "0.70.0",
      launchGemini: async (cwd, args) => {
        launches.push({ cwd, args });
        return 0;
      },
      launch: () => Promise.reject(new Error("claude must not start")),
    });
    expect(code, lines.join("\n")).toBe(0);
    expect(launches).toHaveLength(1);
    expect(launches[0].args).toEqual(geminiArgs(SESSION_ID));
    const all = lines.join("\n");
    expect(all).toContain("Paste this as your first message:");
    expect(all).toContain(`This conversation was moved from wardby run ${RUN_ID}`);
    expect(all).not.toContain(FAKE_TOKEN);
    // The CLI finds the project by the folder it starts in, which the OS reports with links resolved.
    const projects = JSON.parse(readFileSync(join(geminiHome, ".gemini", "projects.json"), "utf8")) as {
      projects: Record<string, string>;
    };
    expect(projects.projects).toEqual({ [realpathSync(launches[0].cwd)]: `wardby-run-${RUN_ID}` });
    // The printed note is the one Claude Code's resume uses, with the Gemini tool sentence.
    const note = lines[lines.indexOf("Paste this as your first message:") + 1];
    expect(note).toBe(
      moveNote({
        runId: RUN_ID,
        ref: "wardby/run-x",
        from: WORKER_WORKSPACE,
        checkout: launches[0].cwd,
        runChanges: true,
        provider: "gemini-cli",
      }),
    );
    // Nothing is written under ~/.wardby/sessions for a Gemini run.
    expect(existsSync(join(sessionsRoot, RUN_ID))).toBe(false);
  });

  it("prints the gemini command when gemini is not installed, and warns about another CLI version", async () => {
    const run = async (version: string | undefined) => {
      const repo = makeRepo();
      const gzip = transcriptGzip(
        `${JSON.stringify({ sessionId: SESSION_ID, type: "user" })}\n`,
        SESSION_ID,
        "gemini-cli",
      );
      const served = await serveTranscript({
        gzip,
        meta: meta(
          {
            provider: "gemini-cli",
            repository: `local:${repo.dir}`,
            headRef: "main",
            resultBranch: "wardby/run-x",
            baseSha: repo.base,
          },
          gzip,
        ),
      });
      server?.close();
      server = served.server;
      const lines: string[] = [];
      const launches: unknown[] = [];
      const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
      const code = await resumeCommand([served.link], {
        cwd: tmpdir(),
        geminiHome: mkdtempSync(join(tmpdir(), "wardby-gemini-home-")),
        out: (line) => lines.push(line),
        geminiVersion: async () => version,
        launchGemini: async (...call) => {
          launches.push(call);
          return 0;
        },
      });
      const output = allOutput(lines, stdout);
      stdout.mockRestore();
      return { code, output, launches };
    };
    const missing = await run(undefined);
    expect(missing.code).toBe(0);
    expect(missing.launches).toEqual([]);
    expect(missing.output).toContain("Gemini CLI (gemini) was not found on PATH");
    expect(missing.output).toContain(`&& gemini ${GEMINI_RESUME_FLAG} ${SESSION_ID}`);
    expect(missing.output).not.toContain(FAKE_TOKEN);
    const other = await run("0.71.0");
    expect(other.output).toContain("this session was recorded with Gemini CLI 0.70.0");
    expect(other.launches).toHaveLength(1);
    // Equal as versions, not as text: 10.70.0 and 0.70.01 contain "0.70.0" but are not 0.70.0.
    for (const version of ["10.70.0", "0.70.01"]) {
      expect((await run(version)).output).toContain("this session was recorded with Gemini CLI 0.70.0");
    }
    const same = await run("0.70.0");
    expect(same.output).not.toContain("this session was recorded with");
    // gemini --version may print more than the number.
    expect((await run("gemini 0.70.0 (build 5)")).output).not.toContain("this session was recorded with");
  });

  it("writes nothing to ~/.gemini when a Gemini CLI run's checkout is refused", async () => {
    const repo = makeRepo();
    const gzip = transcriptGzip(
      `${JSON.stringify({ sessionId: SESSION_ID, type: "user" })}\n`,
      SESSION_ID,
      "gemini-cli",
    );
    const served = await serveTranscript({
      gzip,
      meta: meta(
        { provider: "gemini-cli", repository: `local:${repo.dir}`, headRef: "main", baseSha: repo.base },
        gzip,
      ),
    });
    server = served.server;
    const lines: string[] = [];
    const geminiHome = mkdtempSync(join(tmpdir(), "wardby-gemini-home-"));
    const occupied = mkdtempSync(join(tmpdir(), "occupied-"));
    const code = await resumeCommand([served.link, "--dir", occupied], {
      cwd: tmpdir(),
      geminiHome,
      out: (line) => lines.push(line),
      geminiVersion: async () => "0.70.0",
      launchGemini: async () => 0,
    });
    expect(code).toBe(1);
    expect(lines.at(-1)).toMatch(/^wardby resume: .*already exists/);
    expect(existsSync(join(geminiHome, ".gemini"))).toBe(false);
  });

  it("prints usage for bad arguments", async () => {
    const lines: string[] = [];
    expect(await resumeCommand([], { out: (l) => lines.push(l) })).toBe(2);
    expect(await resumeCommand(["a", "--dir", "x", "--here"], { out: (l) => lines.push(l) })).toBe(2);
    expect(lines[0]).toMatch(/^usage: wardby resume/);
  });
});

describe("launch arguments", () => {
  it("adds --system-prompt-snapshot off only for Claude Code versions that have it", () => {
    const base = { sessionFile: "/s.jsonl", mcpConfigPath: "/c.json", note: "n" };
    expect(claudeArgs({ ...base, version: parseClaudeVersion("2.1.257 (Claude Code)") })).toContain(
      "--system-prompt-snapshot",
    );
    expect(claudeArgs({ ...base, version: parseClaudeVersion("2.1.256 (Claude Code)") })).not.toContain(
      "--system-prompt-snapshot",
    );
    // Unknown: included (every current release has it).
    expect(claudeArgs({ ...base, version: parseClaudeVersion("unknown") })).toContain("--system-prompt-snapshot");
    expect(claudeArgs({ ...base, version: [3, 0, 0] })).toContain("--append-system-prompt");
  });

  it("gives a Gemini CLI run the same move note with its own tool sentence", () => {
    const opts = { runId: RUN_ID, ref: "wardby/run-x", from: "/workspace", checkout: "/src/app", runChanges: true };
    const claude = moveNote(opts);
    const gemini = moveNote({ ...opts, provider: "gemini-cli" });
    expect(moveNote({ ...opts, provider: "claude-code" })).toBe(claude);
    const shared = claude.slice(0, claude.indexOf("The run_command tool"));
    expect(gemini.startsWith(shared)).toBe(true);
    expect(gemini.slice(shared.length)).toBe(
      "The run's wardby MCP tools (mcp_wardby_mcp_...) only worked inside the worker and are gone: use your local tools in /src/app.",
    );
    expect(printableCommand("/src/my app", geminiArgs(SESSION_ID), "gemini")).toBe(
      `cd '/src/my app' && gemini ${GEMINI_RESUME_FLAG} ${SESSION_ID}`,
    );
  });

  it("quotes the printed command for a POSIX shell", () => {
    expect(printableCommand("/tmp/a b", ["--append-system-prompt", "it's here"])).toBe(
      `cd '/tmp/a b' && claude --append-system-prompt 'it'\\''s here'`,
    );
  });
});
