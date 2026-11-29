#!/usr/bin/env node
import { PLAN_FILES_ARTIFACT, PLAN_FOLDER_PATH, type CodingTaskInput } from "../coding/protocol.js";
import { readCodingInput, writeCodingOutputAtomic, writePlanFilesOutputAtomic } from "../coding-worker/artifact.js";
import { readWorkerCredentials } from "../coding-worker/credentials.js";
import { describeError, workerTracerFor, type DebugTracer } from "../coding-worker/debug-trace.js";
import { safeOutputIssues, safeWorkerErrorCode } from "../coding-worker/errors.js";
import { readMcpConfig } from "../coding-worker/mcp-config.js";
import { WORKER_HOME } from "../coding-worker/run-frame.js";
import { collectPlanFolder } from "../coding-worker/plan-folder.mjs";
import { capturePlanFiles, finishRun } from "../coding-worker/plan-output.js";
import { deriveRegistryToken } from "../coding/registry/token.js";
import { deriveTunnelToken } from "../coding/tunnel-token.js";
import { runGeminiCodingWorker } from "./driver.js";
import { readGeminiRunSettings } from "./settings.js";
import { TRANSCRIPT_OUTPUT_PATH, writeGeminiTranscript } from "./transcript.js";

const INPUT_PATH = "/run/wardby/input/input.json";
const OUTPUT_PATH = "/run/wardby/output/result.json";
const WORKSPACE_PATH = "/workspace";
/** Where the extra repositories are mounted; a run with git history bundles each one there (#536). */
const REPOS_PATH = "/repos";

function required(name: "WARDBY_PROXY_URL"): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name.toLowerCase()}_missing`);
  return value;
}

const controller = new AbortController();
for (const signal of ["SIGTERM", "SIGINT"] as const) process.once(signal, () => controller.abort());

let stage: "input" | "execution" | "output" = "input";
// Only for a run the operator asked to trace; see debug-trace.ts. Pod log only.
let trace: DebugTracer | undefined;
let input: CodingTaskInput | undefined;
// Session resume: the CLI session's id (its init event) and every secret the CLI's shells could have seen.
let sessionId: string | undefined;
let runSecrets: string[] = [];
const writeResult = async (): Promise<void> => {
  try {
    input = await readCodingInput(INPUT_PATH);
    stage = "execution";
    const proxyBaseUrl = required("WARDBY_PROXY_URL");
    // WARDBY_RUN_CAPABILITY, plus on Substrate the header mode (x-goog-api-key, the header the CLI
    // sends its key in and the gateway fills) and the registry token (credentials.ts).
    const credentials = readWorkerCredentials(process.env, ["x-goog-api-key"]);
    const { capability, capabilityHeader, registryToken } = credentials;
    // Set only when the run has MCP tools; the driver then adds the wardby_mcp server.
    const mcp = readMcpConfig();
    // WARDBY_SUB_AGENTS, WARDBY_WEB_TOOLS, WARDBY_COMMAND_TIMEOUT_MS (decision 11); invalid fails the run.
    const runSettings = readGeminiRunSettings(process.env);
    runSecrets = [
      capability,
      registryToken ?? deriveRegistryToken(capability),
      deriveTunnelToken(capability),
      ...(mcp ? [mcp.token] : []),
    ];
    trace = workerTracerFor(input, credentials, mcp?.token, (line) => process.stdout.write(line));
    const output = await runGeminiCodingWorker({
      input,
      workspace: WORKSPACE_PATH,
      reposRoot: REPOS_PATH,
      proxyBaseUrl,
      capability,
      runSettings,
      ...(mcp ? { mcpToken: mcp.token } : {}),
      ...(mcp?.header ? { mcpTokenHeader: mcp.header } : {}),
      ...(registryToken ? { registryToken } : {}),
      ...(capabilityHeader ? { capabilityHeader } : {}),
      signal: controller.signal,
      onSessionId: (id) => {
        sessionId = id;
      },
      onProgress: (event) => process.stdout.write(`${JSON.stringify(event)}\n`),
      trace,
    });
    stage = "output";
    await writeCodingOutputAtomic(OUTPUT_PATH, output);
  } catch (error) {
    trace?.record("worker_error", { stage, error: describeError(error) });
    const safeCode = safeWorkerErrorCode(error);
    const code = controller.signal.aborted
      ? "worker_cancelled"
      : safeCode === "worker_failed"
        ? `worker_${stage}_failed`
        : safeCode;
    const issues = code === "coding_output_invalid" ? safeOutputIssues(error) : undefined;
    process.stderr.write(`${JSON.stringify({ error: code, ...(issues ? { issues } : {}) })}\n`);
    process.exitCode = controller.signal.aborted ? 143 : 1;
  }
};

// Session resume: after the result (or failure) is written, before the plan files, so a capture problem
// never changes the run's outcome or exit code. Not on cancellation: the container is being stopped.
// Never logged beyond a fixed warning code; the file is redacted by exact value (transcript.ts).
const captureTranscript = async (): Promise<void> => {
  if (!input?.sessionResume || !sessionId || controller.signal.aborted) return;
  await writeGeminiTranscript({
    home: WORKER_HOME,
    workspace: WORKSPACE_PATH,
    sessionId,
    outputPath: TRANSCRIPT_OUTPUT_PATH,
    secrets: runSecrets,
  }).catch(() => {
    process.stderr.write(`${JSON.stringify({ warning: "transcript_capture_failed" })}\n`);
  });
};

// Plan files: after the result (or failure), so a capture problem never changes the run's outcome.
// Not on cancellation. Never logged: only a fixed warning code.
await finishRun({
  writeResult: async () => {
    await writeResult();
    await captureTranscript();
  },
  capture: () =>
    capturePlanFiles({
      input,
      aborted: controller.signal.aborted,
      root: PLAN_FOLDER_PATH,
      collect: () => collectPlanFolder(PLAN_FOLDER_PATH),
      write: (plan) => writePlanFilesOutputAtomic(`/run/wardby/output/${PLAN_FILES_ARTIFACT}`, plan),
      warn: () => process.stderr.write(`${JSON.stringify({ warning: "plan_files_capture_failed" })}\n`),
    }),
  aborted: () => controller.signal.aborted,
});
