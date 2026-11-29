// src/gemini-coding-worker/session-store.docker.test.ts
// Confirms, with the pinned CLI in its image (the binary only, against the real coding proxy and a fake
// model; no spend), where 0.70.0 keeps a headless session and how a later `gemini` resumes it: the facts
// session transcripts and `wardby resume` rely on (spec §5). GEMINI_RECORD=1 writes the fixtures the
// transcript code's unit tests read. Run with npm run test:gemini-docker after npm run gemini:images:local.
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { parseTranscriptFile } from "../coding/transcript/format.js";
import { sanitizeGeminiTranscript } from "../coding/transcript/gemini-cli.js";
import { restoreGeminiSession } from "../coding/transcript/resume/gemini-session.js";
import { geminiArgs } from "../coding/transcript/resume/launch.js";
import { GEMINI_CLI_ENTRY, GEMINI_CLI_VERSION } from "./cli.js";
import {
  call,
  finalJson,
  GEMINI_DOCKER_ENABLED,
  runInImage,
  runWorker,
  sseReply,
  startStack,
  taskInput,
  text,
  type FakeModel,
  type ModelRequest,
  type Stack,
} from "./docker.test-support.js";

const RECORD = process.env.GEMINI_RECORD === "1";
const STUDIO = "google-ai-studio.gemini-4-neon";
const RUN = "run_store";
const MARK = "MARK_FIRST_TURN_7c1d";
const FIXTURES = new URL("../coding/transcript/fixtures/", import.meta.url);
const stacks: Stack[] = [];
afterEach(async () => {
  for (const stack of stacks.splice(0)) await stack.close();
});

/** Turn 0 writes hello.txt; turn 1 answers in prose (so the driver runs its --resume repair); later turns answer the JSON. */
const fake: FakeModel = (request) => {
  if (request.kind !== "main") return sseReply([text("ok")]);
  if (request.turn === 0) return sseReply([call("write_file", { file_path: "hello.txt", content: `${MARK}\n` })]);
  if (request.turn === 1) return sseReply([text("All done, I wrote the file.")]);
  return sseReply([text(finalJson(RUN))]);
};

const bodyText = (request: ModelRequest) => JSON.stringify(request.body);
const section = (out: string, name: string) => out.split(`=== ${name}\n`)[1]?.split("\n=== ")[0] ?? "";
const exitOf = (out: string, name: string) => Number(new RegExp(`^${name}=(\\d+)$`, "m").exec(out)?.[1] ?? -1);

const G = `node ${GEMINI_CLI_ENTRY}`;
const FLAGS = "-m gemini-4-neon --approval-mode yolo --skip-trust --output-format json";
/** One container: the worker's run (and its repair), the store as it is then, then the resume probes. */
const SCRIPT = String.raw`set -u
cd /workspace
node /opt/wardby/gemini-coding-worker/main.js > /tmp/worker.out 2> /tmp/worker.err
echo "WORKER_EXIT=$?"
ID=$(node -e 'const t=require("fs").readFileSync("/tmp/worker.out","utf8");const m=/session_id\\?":\\?"([0-9a-f-]{36})/.exec(t);process.stdout.write(m?m[1]:"")')
echo "SESSION_ID=$ID"
echo "=== files"; (cd "$HOME/.gemini" && find . -type f | sort)
echo "=== projects"; cat "$HOME/.gemini/projects.json"; echo
echo "=== roots"; for f in "$HOME"/.gemini/tmp/*/.project_root; do printf '%s\t%s\n' "$f" "$(cat "$f")"; done
echo "=== sessions"; for f in "$HOME"/.gemini/tmp/*/chats/session-*.jsonl; do echo "FILE $f"; cat "$f"; echo; echo "END"; done
echo "=== help"; ${G} --help 2>&1 | grep -E -- '--(resume|session-id|session-file|list-sessions|prompt-interactive)' || true
echo "=== probes"
export GEMINI_API_KEY="$WARDBY_RUN_CAPABILITY" GOOGLE_GEMINI_BASE_URL="$WARDBY_PROXY_URL" GOOGLE_GENAI_USE_VERTEXAI=false WARDBY_GEMINI_AUTH_TYPE=gemini-api-key
S=$(ls "$HOME"/.gemini/tmp/workspace/chats/session-*.jsonl | head -n 1)
mv "$S" "$HOME/.gemini/tmp/workspace/chats/session-wardby-renamed.jsonl"
${G} ${FLAGS} --resume "$ID" -p PROBE_RESUME_BY_ID > /tmp/p1.json 2> /tmp/p1.err; echo "RESUME_BY_ID=$?"
${G} ${FLAGS} --session-id "$ID" -p PROBE_SESSION_ID_FLAG > /tmp/p2.json 2> /tmp/p2.err; echo "SESSION_ID_FLAG=$?"
mkdir -p /tmp/elsewhere/your-repo "$HOME/.gemini/tmp/wardby-moved/chats"
node -e 'const f=process.env.HOME+"/.gemini/projects.json";const fs=require("fs");const p=JSON.parse(fs.readFileSync(f,"utf8"));p.projects["/tmp/elsewhere/your-repo"]="wardby-moved";fs.writeFileSync(f,JSON.stringify(p))'
printf '%s' /tmp/elsewhere/your-repo > "$HOME/.gemini/tmp/wardby-moved/.project_root"
cp "$HOME/.gemini/tmp/workspace/chats/session-wardby-renamed.jsonl" "$HOME/.gemini/tmp/wardby-moved/chats/session-wardby-moved.jsonl"
cd /tmp/elsewhere/your-repo
${G} ${FLAGS} --resume "$ID" -p PROBE_MOVED_RESUME > /tmp/p3.json 2> /tmp/p3.err; echo "MOVED_RESUME=$?"
${G} ${FLAGS} --session-id "$ID" -p PROBE_MOVED_SESSION_ID > /tmp/p4.json 2> /tmp/p4.err; echo "MOVED_SESSION_ID=$?"
`;

describe.skipIf(!GEMINI_DOCKER_ENABLED)("Gemini CLI 0.70.0 session store (pinned CLI, fake model)", () => {
  it("keeps one session per run under ~/.gemini and resumes it by id, also from another folder", async () => {
    const stack = await startStack({ model: STUDIO, fakeModel: fake });
    stacks.push(stack);
    const io = await mkdtemp(join(tmpdir(), "wardby-gemini-store-"));
    const ws = join(io, "workspace");
    for (const dir of [join(io, "input"), join(io, "output"), ws]) await mkdir(dir, { recursive: true });
    await writeFile(
      join(io, "input", "input.json"),
      JSON.stringify(taskInput(STUDIO, { runId: RUN, headRef: `wardby/run-${RUN}`, debugTrace: true })),
    );
    for (const dir of [join(io, "output"), ws]) await chmod(dir, 0o777);
    const env = { WARDBY_PROXY_URL: stack.proxyUrl, WARDBY_RUN_CAPABILITY: stack.capability };
    const run = await runInImage(["sh", "-c", SCRIPT], {
      env,
      extraArgs: [
        "-v",
        `${join(io, "input")}:/run/wardby/input:ro`,
        "-v",
        `${join(io, "output")}:/run/wardby/output`,
        "-v",
        `${ws}:/workspace`,
      ],
    });
    const out = run.stdout;
    expect(exitOf(out, "WORKER_EXIT"), run.stderr).toBe(0);
    const id = /^SESSION_ID=([0-9a-f-]{36})$/m.exec(out)?.[1];
    expect(id).toBeDefined();
    // A1, A2
    const projects = JSON.parse(section(out, "projects")) as unknown;
    expect(projects).toEqual({ projects: { "/workspace": "workspace" } });
    expect(section(out, "roots").trim()).toBe("/home/wardby/.gemini/tmp/workspace/.project_root\t/workspace");
    // A3, A4, A5
    const files = section(out, "sessions")
      .split("FILE ")
      .filter((chunk) => chunk.trim());
    expect(files).toHaveLength(1);
    const [path, ...rest] = files[0].split("\n");
    expect(path).toMatch(/^\/home\/wardby\/\.gemini\/tmp\/workspace\/chats\/session-[A-Za-z0-9._-]+\.jsonl$/);
    const body = rest.join("\n").split("\nEND")[0].trim();
    expect(body).toContain(id!);
    expect(body).toContain(MARK);
    expect(body).toContain("Your last reply was not");
    for (const line of body.split("\n").filter((l) => l.trim())) {
      const value = JSON.parse(line) as unknown;
      expect(value !== null && typeof value === "object" && !Array.isArray(value)).toBe(true);
    }
    expect(body).not.toContain(stack.capability);
    // A7, A8: the flag that resumed by id with the history, from the workspace and from another folder.
    // The first request carrying the probe must already hold the first run's turn: a fresh session
    // (what --session-id starts) also sends MARK later, because the fake model writes it again on turn 0.
    const resumed = (probe: string) => {
      const first = stack.requests.find((r) => r.kind === "main" && bodyText(r).includes(probe));
      return first !== undefined && bodyText(first).includes(MARK);
    };
    const exits = Object.fromEntries(
      ["RESUME_BY_ID", "SESSION_ID_FLAG", "MOVED_RESUME", "MOVED_SESSION_ID"].map((name) => [name, exitOf(out, name)]),
    );
    const byResume =
      exits.RESUME_BY_ID === 0 &&
      resumed("PROBE_RESUME_BY_ID") &&
      exits.MOVED_RESUME === 0 &&
      resumed("PROBE_MOVED_RESUME");
    const bySessionId =
      exits.SESSION_ID_FLAG === 0 &&
      resumed("PROBE_SESSION_ID_FLAG") &&
      exits.MOVED_SESSION_ID === 0 &&
      resumed("PROBE_MOVED_SESSION_ID");
    // The driver resumes with --resume <id> (driver.ts): pin that flag, and that --session-id (which starts a
    // fresh session on this CLI) is not what carries the history, so a CLI bump that swaps them fails here.
    expect(byResume, JSON.stringify(exits)).toBe(true);
    expect(bySessionId, JSON.stringify(exits)).toBe(false);
    if (RECORD) {
      await writeFile(new URL("gemini-session-0.70.0.jsonl", FIXTURES), `${body}\n`);
      await writeFile(
        new URL("gemini-session-store-0.70.0.json", FIXTURES),
        `${JSON.stringify(
          {
            cli: GEMINI_CLI_VERSION,
            sessionId: id,
            projects,
            projectRoot: "/workspace",
            sessionFile: path.split("/").at(-1),
            help: section(out, "help").split("\n").filter(Boolean),
            resumeFlag: byResume ? "--resume" : "--session-id",
            exits,
          },
          null,
          2,
        )}\n`,
      );
    }
  }, 600_000);

  it("a run with session resume leaves a redacted transcript the recorder takes", async () => {
    const stack = await startStack({ model: STUDIO, fakeModel: fake });
    stacks.push(stack);
    const ws = await mkdtemp(join(tmpdir(), "wardby-gemini-ws-"));
    const run = await runWorker({
      input: taskInput(STUDIO, { runId: RUN, headRef: `wardby/run-${RUN}`, sessionResume: true }),
      workspace: ws,
      env: { WARDBY_PROXY_URL: stack.proxyUrl, WARDBY_RUN_CAPABILITY: stack.capability },
    });
    expect(run.result?.outcome, run.stderr).toBe("changes_ready");
    const text = await readFile(join(run.outputDir, "session.jsonl"), "utf8");
    expect(text).not.toContain(stack.capability);
    const file = parseTranscriptFile(text)!;
    expect(file.header).toMatchObject({ provider: "gemini-cli", status: "ok", agentVersion: GEMINI_CLI_VERSION });
    expect(file.body).toContain(MARK);
    expect(sanitizeGeminiTranscript(file.body, file.header.sessionId)).not.toBeNull();
  }, 300_000);

  it("wardby resume's restore of the stored transcript resumes in the pinned CLI with the full history", async () => {
    const stack = await startStack({ model: STUDIO, fakeModel: fake });
    stacks.push(stack);
    const ws = await mkdtemp(join(tmpdir(), "wardby-gemini-ws-"));
    const env = { WARDBY_PROXY_URL: stack.proxyUrl, WARDBY_RUN_CAPABILITY: stack.capability };
    const run = await runWorker({
      input: taskInput(STUDIO, { runId: RUN, headRef: `wardby/run-${RUN}`, sessionResume: true }),
      workspace: ws,
      env,
    });
    expect(run.result?.outcome, run.stderr).toBe("changes_ready");
    // The sanitised, redacted transcript the recorder stores and the download route serves.
    const text = await readFile(join(run.outputDir, "session.jsonl"), "utf8");
    const header = parseTranscriptFile(text)!.header;
    const downloaded = {
      meta: {
        runId: "runstore0001",
        sessionId: header.sessionId,
        provider: "gemini-cli" as const,
        repository: "your-org/your-repo",
        headRef: `wardby/run-${RUN}`,
        resultBranch: null,
        baseSha: null,
        sha256: "",
      },
      gzip: gzipSync(Buffer.from(text)),
    };
    const hostHome = await mkdtemp(join(tmpdir(), "wardby-gemini-host-home-"));
    const restored = await restoreGeminiSession(downloaded, { home: hostHome, checkout: "/tmp/elsewhere/your-repo" });
    expect(restored.outcome).toBe("written");
    // The user's own sign-in, which a real ~/.gemini already has (the worker writes the same setting per run).
    await writeFile(
      join(hostHome, ".gemini", "settings.json"),
      JSON.stringify({ security: { auth: { selectedType: "gemini-api-key" } } }),
    );
    // Test only: the image runs as uid 10001.
    await promisify(execFile)("chmod", ["-R", "a+rwX", hostHome]);
    const id = header.sessionId;
    const script = String.raw`set -u
export GEMINI_API_KEY="$WARDBY_RUN_CAPABILITY" GOOGLE_GEMINI_BASE_URL="$WARDBY_PROXY_URL" GOOGLE_GENAI_USE_VERTEXAI=false WARDBY_GEMINI_AUTH_TYPE=gemini-api-key HOME=/home/wardby
mkdir -p /tmp/elsewhere/your-repo && cd /tmp/elsewhere/your-repo
node ${GEMINI_CLI_ENTRY} -m gemini-4-neon --approval-mode yolo --skip-trust --output-format json ${geminiArgs(id).join(" ")} -p PROBE_WARDBY_RESUME > /tmp/r.json 2> /tmp/r.err; echo "RESUMED=$?"
# The same folder reached through a link: the CLI keys the project by the real path (wardby resume does the same).
ln -s /tmp/elsewhere/your-repo /tmp/linked-repo && cd /tmp/linked-repo
node ${GEMINI_CLI_ENTRY} -m gemini-4-neon --approval-mode yolo --skip-trust --output-format json ${geminiArgs(id).join(" ")} -p PROBE_WARDBY_RESUME_LINK > /tmp/r2.json 2> /tmp/r2.err; echo "RESUMED_LINK=$?"
[ -s /tmp/r.err ] && { echo "=== stderr"; tail -c 2000 /tmp/r.err; }; true`;
    const resumed = await runInImage(["sh", "-c", script], {
      plain: true,
      env,
      extraArgs: ["-v", `${hostHome}:/home/wardby`, "--add-host", "host.docker.internal:host-gateway"],
    });
    expect(exitOf(resumed.stdout, "RESUMED"), `${resumed.stdout}\n${resumed.stderr}`).toBe(0);
    // The first request carrying the probe already holds the run's first turn: the restored history reached
    // the model (a fresh session would start at turn 0 without it).
    const first = stack.requests.find((r) => r.kind === "main" && bodyText(r).includes("PROBE_WARDBY_RESUME"));
    expect(first, resumed.stdout).toBeDefined();
    expect(bodyText(first!)).toContain(MARK);
    expect(first!.turn).toBeGreaterThan(0);
    // Started from a link to the checkout, the CLI still finds the restored project: it keys by the real path.
    expect(exitOf(resumed.stdout, "RESUMED_LINK"), `${resumed.stdout}\n${resumed.stderr}`).toBe(0);
    const viaLink = stack.requests.find((r) => r.kind === "main" && bodyText(r).includes("PROBE_WARDBY_RESUME_LINK"));
    expect(viaLink, resumed.stdout).toBeDefined();
    expect(bodyText(viaLink!)).toContain(MARK);
  }, 600_000);
});
