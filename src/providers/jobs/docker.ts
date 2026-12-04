import { createHash } from "node:crypto";
import { normalizeCollectExclusions, type CollectExclusions } from "../../coding/collect-exclude.js";
import { pruneCollectExcluded } from "./collect-prune.js";
import { OUT_OF_MEMORY_DIAGNOSTIC, readsWorkerDiagnostic } from "./out-of-memory.js";
import { parseWorkerDiagnosticLine, type WorkerDiagnostic } from "./worker-diagnostic.js";
import { spawn } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve, sep } from "node:path";
import { logger } from "../../core/logger.js";
import { ensurePrivateDirectory } from "../../core/private-directory.js";
import { readBoundedRegularFile } from "../../coding-worker/artifact.js";
import {
  parseCodingWorkerOutputJson,
  PLAN_FILES_ARTIFACT,
  redactAndTruncate,
  MAX_CODING_ARTIFACT_BYTES,
  MAX_CODING_INPUT_BYTES,
} from "../../coding/protocol.js";
import {
  assertDockerHostSupportsIsolation,
  assertClaudeAgentContainerInspection,
  assertClaudeToolRunnerContainerInspection,
  assertIsolationNetworkInspection,
  assertKeeperContainerInspection,
  assertNetworkKeeperContainerInspection,
  assertProxyContainerInspection,
  assertStorageVolumeInspection,
  assertWorkerContainerInspection,
  buildDockerIsolationPlan,
  CLAUDE_TOOL_SETUP_ENV,
  dockerSupportsServicesFor,
  type DockerContainerInspection,
  type DockerHostInfo,
  WORKER_PATHS,
  specToolchain,
} from "./docker-isolation.js";
import type { CodingProvider } from "../../coding/provider.js";
import {
  isToolchainService,
  runSetupJobs,
  sidecarOnly,
  type CodingServiceKind,
} from "../../coding/services/catalog.js";
import { serviceUnreadyError, SETUP_FAILED_ERROR } from "../../coding/services/wording.js";
import { redactExactSecretValues, withEscapedForms } from "../../core/secret-spans.js";
import {
  assertServiceContainerInspection,
  buildDockerServicePlan,
  buildServiceCreateArgs,
  dockerServiceContainerNames,
  dockerSetupContainerName,
  dockerSetupContainerNames,
  validateDockerServices,
  type DockerServiceContainer,
} from "./docker-services.js";
import { claudeToolSetup } from "./claude-tool-setup.js";
import { isMcpToken, MCP_TOKEN_ENV } from "../../coding/mcp-token.js";
import {
  reportServiceState,
  type ServiceFailureReason,
  type ServiceStateReporter,
  type ServiceStateUpdate,
} from "./service-state.js";
import {
  expectedRepositoryHostPath,
  repositoryStorageDirectories,
  storageInitScript,
  SETUP_AGENT_DIRECTORY,
  setupAgentScript,
  TOOLCHAIN_AGENT_DIRECTORY,
  toolchainAgentScript,
} from "./storage-init.js";
import type {
  JobHandle,
  JobRepositoryMount,
  JobResult,
  JobSpec,
  JobStatus,
  MaterializedWorkspace,
  MaterializeWorkspaceOptions,
  WorkspaceJobLauncher,
} from "./types.js";
import { replaceDirectoryFromStaging, takeResultBundle } from "./workspace-swap.js";

const BACKEND = "docker";
const STATE_SCHEMA_VERSION = 1;
const MAX_DOCKER_OUTPUT_BYTES = 1024 * 1024;
const MAX_DOCKER_SEED_DIAGNOSTIC_BYTES = 4 * 1024;
const MAX_WORKSPACE_ENTRIES = 100_000;
/** How long one service image pull may take before the run fails as service_unready. */
export const SERVICE_IMAGE_PULL_TIMEOUT_MS = 300_000;
/**
 * The default bound on a run's whole service start-up (every service's create, start, inspection and
 * readiness probing; image pulls excluded), matching the Kubernetes launcher's pod-start bound.
 */
export const DEFAULT_SERVICE_READY_TIMEOUT_MS = 120_000;
const MAX_SERVICE_PROBE_OUTPUT_BYTES = 64 * 1024;
const TERMINAL_PHASES = new Set<DockerJobRecord["phase"]>(["succeeded", "failed", "stopped", "lost", "removed"]);
// Shared with the Kubernetes and Substrate launchers (worker-diagnostic.ts); re-exported for existing importers.
export { parseWorkerDiagnosticLine, SAFE_WORKER_DIAGNOSTIC, type WorkerDiagnostic } from "./worker-diagnostic.js";
const dockerLog = logger.child({ module: "docker-jobs" });
export interface DockerCommandOptions {
  env?: Record<string, string>;
  maxOutputBytes?: number;
  /** Kill the Docker client and fail after this long (service readiness probes and image pulls). */
  timeoutMs?: number;
}

export interface DockerCommandResult {
  stdout: string;
  stderr: string;
}

export interface DockerCommandRunner {
  run(args: readonly string[], options?: DockerCommandOptions): Promise<DockerCommandResult>;
}

/**
 * Docker failures never include daemon output in their public message -- that
 * message reaches the agent owner. The operator still needs the reason, so the
 * failing subcommand and a redacted, bounded slice of stderr ride along as the
 * `cause`, which only the control-plane log walks (see describeFailure in
 * ../executor/container.ts). Without it a provisioning failure is just
 * `docker_command_failed:1`, which cost a live smoke two blind runs.
 */
export class DockerCommandError extends Error {
  constructor(
    public readonly exitCode: number | null,
    public readonly notFound = false,
    public readonly outputExceeded = false,
    detail?: { subcommand?: string; stderr?: string },
  ) {
    super(outputExceeded ? "docker_output_limit" : `docker_command_failed:${exitCode ?? "spawn"}`, {
      cause:
        detail === undefined
          ? undefined
          : new Error(
              `docker ${detail.subcommand ?? "?"}: ${redactAndTruncate(detail.stderr?.trim() || "(no stderr)", 2_048)}`,
            ),
    });
  }
}

export function isMissingDockerResource(stderr: string): boolean {
  return /no such (?:container|network|volume|object)|network .+ not found|is not connected to network/i.test(stderr);
}

export interface NodeDockerCommandRunnerOptions {
  dockerBinary?: string;
  path?: string;
  homeDir: string;
  dockerHost?: string;
  dockerContext?: string;
}

/** Runs Docker with argument arrays and an explicit, minimal environment. */
export class NodeDockerCommandRunner implements DockerCommandRunner {
  private readonly dockerBinary: string;
  private readonly path: string;

  constructor(private readonly options: NodeDockerCommandRunnerOptions) {
    this.dockerBinary = options.dockerBinary ?? "docker";
    this.path = options.path ?? "/usr/local/bin:/usr/bin:/bin";
  }

  async run(args: readonly string[], options: DockerCommandOptions = {}): Promise<DockerCommandResult> {
    if (args.some((argument) => argument.includes("\0"))) throw new Error("docker_argument_invalid");
    const extraEnv = options.env ?? {};
    if (
      Object.keys(extraEnv).some(
        (key) => key !== "WARDBY_RUN_CAPABILITY" && key !== MCP_TOKEN_ENV && key !== CLAUDE_TOOL_SETUP_ENV,
      )
    )
      throw new Error("docker_environment_invalid");
    const env: NodeJS.ProcessEnv = {
      PATH: this.path,
      HOME: this.options.homeDir,
      LANG: "C",
      LC_ALL: "C",
      ...(this.options.dockerHost ? { DOCKER_HOST: this.options.dockerHost } : {}),
      ...(this.options.dockerContext ? { DOCKER_CONTEXT: this.options.dockerContext } : {}),
      ...extraEnv,
    };
    const maxBytes = options.maxOutputBytes ?? MAX_DOCKER_OUTPUT_BYTES;
    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(this.dockerBinary, [...args], { env, shell: false, stdio: ["ignore", "pipe", "pipe"] });
      if (!child.stdout || !child.stderr) {
        child.kill("SIGKILL");
        rejectPromise(new DockerCommandError(null));
        return;
      }
      let timedOut = false;
      const timer =
        options.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              timedOut = true;
              child.kill("SIGKILL");
            }, options.timeoutMs);
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let bytes = 0;
      let exceeded = false;
      let spawnFailed = false;
      const capture = (chunks: Buffer[]) => (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > maxBytes) {
          exceeded = true;
          child.kill("SIGKILL");
          return;
        }
        chunks.push(chunk);
      };
      child.stdout.on("data", capture(stdout));
      child.stderr.on("data", capture(stderr));
      child.once("error", () => {
        spawnFailed = true;
      });
      child.once("close", (code) => {
        if (timer) clearTimeout(timer);
        if (timedOut) {
          return rejectPromise(
            new DockerCommandError(code, false, false, { subcommand: args[0], stderr: "timed out" }),
          );
        }
        if (exceeded) return rejectPromise(new DockerCommandError(code, false, true));
        if (spawnFailed) return rejectPromise(new DockerCommandError(null));
        const result = {
          stdout: Buffer.concat(stdout).toString("utf8"),
          stderr: Buffer.concat(stderr).toString("utf8"),
        };
        if (code !== 0) {
          return rejectPromise(
            new DockerCommandError(code, isMissingDockerResource(result.stderr), false, {
              subcommand: args[0],
              stderr: result.stderr,
            }),
          );
        }
        resolvePromise(result);
      });
    });
  }
}

export interface DockerArtifactTransfer {
  seedDirectory(sourceDirectory: string, container: string, destination: string): Promise<void>;
  seedInput(sourceFile: string, container: string): Promise<void>;
  /**
   * Copies `source` from the keeper into `destination`. With `gitHistory` (#536), the root `.git`'s
   * result bundle is taken to `gitHistory.bundleDestination` and the root `.git` dropped before validation.
   */
  materializeDirectory(
    container: string,
    source: string,
    destination: string,
    maxBytes: number,
    exclusions: CollectExclusions,
    gitHistory?: MaterializeWorkspaceOptions["gitHistory"],
  ): Promise<MaterializedWorkspace>;
}

export function dockerTransferEnvironment(path: string): NodeJS.ProcessEnv {
  // Docker CLI needs a home directory for its isolated client configuration.
  return { PATH: path, HOME: "/tmp", LANG: "C", LC_ALL: "C", COPYFILE_DISABLE: "1" };
}

function dockerSeedFailure(stage: "archive" | "extract", exitCode: number | null, stderr: Buffer[]): Error {
  const output = Buffer.concat(stderr).toString("utf8");
  let diagnostic = exitCode === null ? "spawn" : `exit_${exitCode}`;
  if (/permission denied/i.test(output)) diagnostic = "permission_denied";
  else if (/executable file not found|command not found/i.test(output)) diagnostic = "command_missing";
  else if (/no such file or directory/i.test(output)) diagnostic = "path_missing";
  // CI enables this only for the synthetic Vitest fixture, never for production runs.
  const debugOutput = process.env.NODE_ENV === "test" && process.env.WARDBY_DOCKER_SEED_DEBUG === "1";
  const details = debugOutput ? `:stderr=${JSON.stringify(output.trim() || "<empty>")}` : "";
  return new Error(`docker_seed_failed:${stage}:${diagnostic}${details}`);
}

/** Streams tar archives into the unprivileged keeper; no host bind mounts are used. */
export class NodeDockerArtifactTransfer implements DockerArtifactTransfer {
  constructor(
    private readonly dockerBinary = "docker",
    private readonly path = "/usr/local/bin:/usr/bin:/bin",
  ) {}

  async seedDirectory(sourceDirectory: string, container: string, destination: string): Promise<void> {
    const metadata = await lstat(sourceDirectory);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("docker_seed_directory_invalid");
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const archive = spawn("tar", ["-C", sourceDirectory, "-cf", "-", "."], {
        env: dockerTransferEnvironment(this.path),
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const extract = spawn(
        this.dockerBinary,
        [
          "container",
          "exec",
          "--interactive",
          "--user",
          "10001:10001",
          "--workdir",
          "/",
          container,
          "tar",
          "-C",
          destination,
          "--no-same-owner",
          "--no-same-permissions",
          "-xf",
          "-",
        ],
        { env: dockerTransferEnvironment(this.path), shell: false, stdio: ["pipe", "ignore", "pipe"] },
      );
      let failed = false;
      let archiveExit: number | null | undefined;
      let extractExit: number | null | undefined;
      const archiveStderr: Buffer[] = [];
      const extractStderr: Buffer[] = [];
      const capture = (chunks: Buffer[]) => {
        let capturedBytes = 0;
        return (chunk: Buffer) => {
          const remaining = MAX_DOCKER_SEED_DIAGNOSTIC_BYTES - capturedBytes;
          if (remaining <= 0) return;
          const captured = chunk.subarray(0, remaining);
          chunks.push(captured);
          capturedBytes += captured.length;
        };
      };
      const fail = (error: Error) => {
        if (failed) return;
        failed = true;
        archive.kill("SIGKILL");
        extract.kill("SIGKILL");
        rejectPromise(error);
      };
      const finish = () => {
        if (failed || archiveExit === undefined || extractExit === undefined) return;
        if (archiveExit !== 0) return fail(dockerSeedFailure("archive", archiveExit, archiveStderr));
        if (extractExit !== 0) return fail(dockerSeedFailure("extract", extractExit, extractStderr));
        resolvePromise();
      };
      archive.once("error", () => fail(dockerSeedFailure("archive", null, archiveStderr)));
      extract.once("error", () => fail(dockerSeedFailure("extract", null, extractStderr)));
      if (!archive.stdout || !archive.stderr || !extract.stdin || !extract.stderr)
        return fail(dockerSeedFailure("extract", null, extractStderr));
      archive.stdout.pipe(extract.stdin);
      archive.stderr.on("data", capture(archiveStderr));
      extract.stderr.on("data", capture(extractStderr));
      archive.stdout.once("error", () => fail(dockerSeedFailure("archive", null, archiveStderr)));
      extract.stdin.once("error", () => fail(dockerSeedFailure("extract", null, extractStderr)));
      archive.once("close", (code) => {
        archiveExit = code;
        finish();
      });
      extract.once("close", (code) => {
        extractExit = code;
        finish();
      });
    });
  }

  async seedInput(sourceFile: string, container: string): Promise<void> {
    const metadata = await lstat(sourceFile);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_CODING_INPUT_BYTES) {
      throw new Error("docker_input_artifact_invalid");
    }
    const docker = new NodeDockerCommandRunner({
      dockerBinary: this.dockerBinary,
      homeDir: "/tmp",
      path: this.path,
    });
    await docker.run(["container", "cp", sourceFile, `${container}:/run/wardby/storage/input/input.json`]);
  }

  async materializeDirectory(
    container: string,
    source: string,
    destination: string,
    maxBytes: number,
    exclusions: CollectExclusions,
    gitHistory?: MaterializeWorkspaceOptions["gitHistory"],
  ): Promise<MaterializedWorkspace> {
    let bundle = false;
    try {
      await replaceDirectoryFromStaging(
        destination,
        maxBytes,
        "docker_workspace_destination_invalid",
        async (staging) => {
          await new NodeDockerCommandRunner({ dockerBinary: this.dockerBinary, homeDir: "/tmp", path: this.path }).run([
            "container",
            "cp",
            `${container}:${source}/.`,
            staging,
          ]);
          // A history run's root .git leaves the copy here, its bundle kept; validation then never sees it.
          if (gitHistory) bundle = await takeResultBundle(staging, gitHistory);
          // Before replaceDirectoryFromStaging validates: excluded folders never count.
          await pruneCollectExcluded(staging, exclusions);
        },
      );
    } catch (error) {
      // A workspace that was not collected leaves no bundle behind either.
      if (bundle && gitHistory) await rm(gitHistory.bundleDestination, { force: true });
      throw error;
    }
    return { bundle };
  }
}

export async function validateMaterializedWorkspace(root: string, maxBytes: number): Promise<void> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error("docker_workspace_limit_invalid");
  let entries = 0;
  let bytes = 0;
  const visit = async (directory: string): Promise<void> => {
    const handle = await opendir(directory);
    for await (const entry of handle) {
      entries += 1;
      if (entries > MAX_WORKSPACE_ENTRIES) throw new Error("docker_workspace_entry_limit");
      if (entry.name.toLowerCase() === ".git") throw new Error("docker_workspace_nested_repository");
      const fullPath = resolve(directory, entry.name);
      const metadata = await lstat(fullPath);
      if (metadata.isSymbolicLink()) {
        const target = await readlink(fullPath);
        const resolvedTarget = resolve(directory, target);
        if (isAbsolute(target) || (resolvedTarget !== root && !resolvedTarget.startsWith(`${root}${sep}`))) {
          throw new Error("docker_workspace_symlink_escape");
        }
      } else if (metadata.isDirectory()) {
        await visit(fullPath);
      } else if (metadata.isFile()) {
        bytes += metadata.size;
        if (bytes > maxBytes) throw new Error("docker_workspace_size_limit");
      } else {
        throw new Error("docker_workspace_special_file");
      }
    }
  };
  await visit(root);
}

export interface DockerJobLauncherOptions {
  stateRoot: string;
  workspaceRoot: string;
  proxyContainer: string;
  resolveCapability: (runId: string) => Promise<string>;
  /**
   * The run's MCP token (the capability vault), asked for only when the spec has mcpTools; the agent
   * container gets it as WARDBY_MCP_TOKEN, through the docker process's environment like the
   * capability. Absent = a run with MCP tools can't be launched.
   */
  resolveMcpToken?: (runId: string) => Promise<string | undefined>;
  /** Consult the durable application state before a startup sweep deletes resources. */
  isRunActive: (runId: string, handle: JobHandle) => Promise<boolean>;
  docker?: DockerCommandRunner;
  transfer?: DockerArtifactTransfer;
  now?: () => number;
  /** Waits between service readiness probes; tests replace it. */
  sleep?: (milliseconds: number) => Promise<void>;
  /**
   * The bound on a run's whole service start-up, image pulls excluded (default
   * DEFAULT_SERVICE_READY_TIMEOUT_MS). Start-up never runs past the run's own deadline either.
   */
  serviceReadyTimeoutMs?: number;
  /** Display-only observer of each service's start-up state (the viewer); its errors are ignored. */
  onServiceState?: ServiceStateReporter;
  /** Optional observer invoked after provisioning fails but before resources are cleaned up. */
  onProvisionFailure?: (context: { runId: string; keeperContainer: string }) => Promise<void>;
}

type DockerJobPhase = "provisioning" | "active" | "succeeded" | "failed" | "stopped" | "lost" | "removed";

/** A toolchain's readiness on Docker: its command agent accepts on the run's loopback (#599). */
const TOOLCHAIN_READINESS = {
  command: ["/opt/wardby-cmd/wardby-cmd", "ready", "127.0.0.1:7071"],
  periodSeconds: 1,
  timeoutSeconds: 5,
  failureThreshold: 60,
} as const;

/** What waitForServiceReady learned before a failure, for the display-only state report. */
interface ServiceFailure {
  reason: ServiceFailureReason;
  attempts?: number;
}

interface DockerJobRecord {
  schemaVersion: number;
  runId: string;
  spec: JobSpec;
  specHash: string;
  handle: JobHandle;
  jobId: string;
  createdAt: number;
  deadlineAt: number;
  capabilityHash: string;
  /** SHA-256 (hex) of the run's MCP token; only on a record whose spec has mcpTools. */
  mcpTokenHash?: string;
  phase: DockerJobPhase;
  result?: JobResult;
}

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableSpecHash(spec: JobSpec): string {
  // agentId and warm are metadata (see JobSpec), never part of the job's identity.
  const { agentId: _agentId, warm: _warm, ...job } = spec;
  return hash(
    JSON.stringify({
      ...job,
      labels: Object.fromEntries(Object.entries(spec.labels).sort(([left], [right]) => left.localeCompare(right))),
    }),
  );
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function isTerminal(record: DockerJobRecord): boolean {
  return TERMINAL_PHASES.has(record.phase);
}

function statusFor(record: DockerJobRecord): JobStatus {
  switch (record.phase) {
    case "provisioning":
      return { state: "pending" };
    case "active":
      return { state: "running" };
    case "succeeded":
      return { state: "succeeded" };
    case "failed":
      return { state: "failed", ...(record.result?.reason === "timed_out" ? { reason: "timed_out" } : {}) };
    case "stopped":
      return { state: "stopped" };
    case "lost":
      return { state: "lost" };
    case "removed":
      throw new Error("job_removed");
  }
}

function resultFor(phase: Exclude<DockerJobPhase, "provisioning" | "active" | "removed">): JobResult {
  switch (phase) {
    case "succeeded":
      return { exitCode: 0, reason: "completed" };
    case "failed":
      return { exitCode: 1, reason: "failed" };
    case "stopped":
      return { exitCode: 143, reason: "stopped" };
    case "lost":
      return { exitCode: 1, reason: "lost" };
  }
}

function ensureCapability(value: string): string {
  if (!/^rrp_[A-Za-z0-9_-]{16,512}$/.test(value)) throw new Error("docker_capability_invalid");
  return value;
}

function appendLabels(args: readonly string[], labels: Record<string, string>): string[] {
  const entrypointIndex = args.indexOf("--entrypoint");
  const imageIndex = entrypointIndex >= 0 ? entrypointIndex + 2 : args.length - 1;
  if (!args[imageIndex]) throw new Error("docker_plan_invalid");
  const trusted = Object.entries(labels).flatMap(([key, value]) => ["--label", `${key}=${value}`]);
  return [...args.slice(0, imageIndex), ...trusted, ...args.slice(imageIndex)];
}

function stateFileName(runId: string): string {
  return `${hash(runId)}.json`;
}

function resourceLabels(record: DockerJobRecord): Record<string, string> {
  return {
    "io.wardby.managed": "true",
    "io.wardby.component": "coding-worker",
    "io.wardby.run-sha256": hash(record.runId),
    "io.wardby.run-id": record.runId,
    "io.wardby.job-id": record.jobId,
    "io.wardby.spec-sha256": record.specHash,
    "io.wardby.created-at": new Date(record.createdAt).toISOString(),
    "io.wardby.schema": String(STATE_SCHEMA_VERSION),
  };
}

function labelsMatch(actual: Record<string, string> | undefined, expected: Record<string, string>): boolean {
  return Object.entries(expected).every(([key, value]) => actual?.[key] === value);
}

/**
 * A run's service start-up budget: `budgetMs` from the start, extended by the time image pulls took,
 * and never past the run's deadline.
 */
class ServiceStartBudget {
  private readonly startedAt: number;
  private excludedMs = 0;

  constructor(
    private readonly now: () => number,
    private readonly budgetMs: number,
    private readonly deadlineAt: number,
  ) {
    this.startedAt = now();
  }

  /** What is left of the budget, capped by the run's deadline; zero once either runs out. */
  remainingMs(): number {
    const now = this.now();
    return Math.max(0, Math.min(this.startedAt + this.excludedMs + this.budgetMs - now, this.deadlineAt - now));
  }

  /** What is left before the run's deadline: the only bound (besides its own) on an image pull. */
  untilDeadlineMs(): number {
    return Math.max(0, this.deadlineAt - this.now());
  }

  exclude(milliseconds: number): void {
    this.excludedMs += Math.max(0, milliseconds);
  }
}

/** How long past a setup job's own timeout the launcher waits for its container to exit. */
const SETUP_WAIT_GRACE_SECONDS = 30;
/** How much of a failed setup job's output reaches the operator log (redacted), and nothing beyond it. */
const SETUP_TAIL_LINES = 200;
const SETUP_TAIL_BYTES = 8 * 1024;

/**
 * A failed setup job's output tail for the operator log (#589): redacted by exact value against every
 * catalog value in the run's services' and setup jobs' environments, and bounded. Never on the run.
 */
export function redactedSetupTail(output: string, spec: Pick<JobSpec, "services">): string {
  // A docker service (never started here) has no catalog environment.
  const values = (spec.services ?? []).flatMap((service) =>
    service.kind === "docker" ? [] : Object.values(service.serviceEnv),
  );
  // Redact the whole read first, then keep the end: cutting first could leave the end of a value
  // that straddles the cut unredacted. Escaped forms too (a tool may print a value JSON-escaped).
  const redacted = redactExactSecretValues(output, withEscapedForms(values));
  return redacted.length > SETUP_TAIL_BYTES ? redacted.slice(-SETUP_TAIL_BYTES) : redacted;
}

/** `coding_setup_failed:<name>` (the executor's service_setup): a setup job exited non-zero or timed out. */
function setupFailed(name: string): Error {
  return new Error(`${SETUP_FAILED_ERROR}:${name}`);
}

/** `coding_service_unready:<name>` (the executor's service_unready), keeping the Docker failure as the operator's cause. */
function serviceUnready(name: string, cause?: unknown): Error {
  const error = serviceUnreadyError(name);
  if (cause !== undefined) error.cause = cause;
  return error;
}

function capabilityFromInspection(container: DockerContainerInspection): string | undefined {
  return container.Config?.Env?.find((value) => value.startsWith("WARDBY_RUN_CAPABILITY="))?.slice(
    "WARDBY_RUN_CAPABILITY=".length,
  );
}

function mcpTokenFromInspection(container: DockerContainerInspection): string | undefined {
  const prefix = `${MCP_TOKEN_ENV}=`;
  return container.Config?.Env?.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function dockerState(inspection: {
  State?: { Running?: boolean; Status?: string; ExitCode?: number; OOMKilled?: boolean };
}): DockerJobPhase | undefined {
  const state = inspection.State;
  if (!state) return undefined;
  if (state.Running || state.Status === "restarting") return "active";
  if (state.Status === "created") return "provisioning";
  if (state.Status === "exited") {
    if (state.OOMKilled) return "failed";
    return state.ExitCode === 0 ? "succeeded" : "failed";
  }
  return undefined;
}

function terminalResult(
  phase: DockerJobPhase,
  inspection?: { State?: { ExitCode?: number; OOMKilled?: boolean } },
): JobResult | undefined {
  if (phase === "succeeded") return { exitCode: 0, reason: "completed" };
  if (phase === "failed")
    return {
      // Docker reports 137 itself when the main process was killed for memory; a child killed
      // for memory still sets OOMKilled while the main process exits on its own code.
      exitCode: Math.max(1, inspection?.State?.ExitCode ?? (inspection?.State?.OOMKilled ? 137 : 1)),
      reason: "failed",
      // A process in the worker container was killed for memory (#326): named, so the run says
      // so, unless the worker wrote its own diagnostic (see readsWorkerDiagnostic).
      ...(inspection?.State?.OOMKilled ? { diagnostic: OUT_OF_MEMORY_DIAGNOSTIC.agent } : {}),
    };
  if (phase === "stopped" || phase === "lost") return resultFor(phase);
  return undefined;
}

export class DockerJobLauncher implements WorkspaceJobLauncher {
  private readonly stateRoot: string;
  private readonly workspaceRoot: string;
  private readonly docker: DockerCommandRunner;
  private readonly transfer: DockerArtifactTransfer;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly serviceReadyTimeoutMs: number;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly ready: Promise<void>;

  constructor(private readonly options: DockerJobLauncherOptions) {
    this.stateRoot = resolve(options.stateRoot);
    this.workspaceRoot = resolve(options.workspaceRoot);
    if (this.stateRoot === resolve("/") || this.workspaceRoot === resolve("/"))
      throw new Error("docker_launcher_path_invalid");
    this.docker = options.docker ?? new NodeDockerCommandRunner({ homeDir: join(this.stateRoot, ".home") });
    this.transfer = options.transfer ?? new NodeDockerArtifactTransfer();
    this.now = options.now ?? Date.now;
    this.sleep =
      options.sleep ?? ((milliseconds) => new Promise((resolvePromise) => setTimeout(resolvePromise, milliseconds)));
    this.serviceReadyTimeoutMs = options.serviceReadyTimeoutMs ?? DEFAULT_SERVICE_READY_TIMEOUT_MS;
    if (!Number.isFinite(this.serviceReadyTimeoutMs) || this.serviceReadyTimeoutMs <= 0)
      throw new Error("docker_launcher_service_timeout_invalid");
    this.ready = this.initialize();
  }

  /** Starts JobSpec.services (a network keeper plus one hardened container per service) for Codex and Claude Code runs. */
  supportsServicesFor(provider: CodingProvider): boolean {
    return dockerSupportsServicesFor(provider);
  }

  /**
   * Sidecars, a toolchain and setup jobs, never a docker service (a rootless dockerd next to the run): that kind
   * is Kubernetes-with-gVisor only, so dispatch refuses it here with service_kind_unsupported, and
   * docker-services.ts refuses one that reaches a launch anyway.
   */
  supportsServiceKind(kind: CodingServiceKind): boolean {
    return kind !== "docker";
  }

  async launch(spec: JobSpec): Promise<JobHandle> {
    await this.ready;
    return this.withRun(spec.runId, async () => this.launchLocked(spec));
  }

  async status(handle: JobHandle): Promise<JobStatus> {
    await this.ready;
    const record = await this.findRecord(handle);
    if (!record) throw new Error("job_not_found");
    return this.withRun(record.runId, async () => {
      const current = await this.readRecord(record.runId);
      if (!current) throw new Error("job_not_found");
      if (current.phase === "removed") throw new Error("job_removed");
      await this.refresh(current);
      return clone(statusFor(current));
    });
  }

  async collect(handle: JobHandle): Promise<JobResult> {
    await this.ready;
    const record = await this.findRecord(handle);
    if (!record) throw new Error("job_not_found");
    return this.withRun(record.runId, async () => {
      const current = await this.requireRecord(record.runId);
      if (current.phase === "removed") throw new Error("job_removed");
      await this.refresh(current);
      if (!isTerminal(current)) throw new Error("job_not_terminal");
      if (!current.result) current.result = resultFor(current.phase as "succeeded" | "failed" | "stopped" | "lost");
      if (current.phase === "failed" && readsWorkerDiagnostic(current.result.diagnostic)) {
        const diagnostic = await this.readWorkerFailureDiagnostic(current);
        if (diagnostic) {
          current.result = { ...current.result, ...diagnostic };
          await this.writeRecord(current);
        }
      }
      if (current.phase === "succeeded" && !current.result.resultArtifact) {
        const artifact = await this.readResultArtifact(current);
        current.result = { ...current.result, resultArtifact: artifact };
        await this.writeRecord(current);
      }
      return clone(current.result);
    });
  }

  async materializeWorkspace(
    handle: JobHandle,
    destination: string,
    name?: string,
    options: MaterializeWorkspaceOptions = {},
  ): Promise<MaterializedWorkspace> {
    await this.ready;
    const record = await this.findRecord(handle);
    if (!record) throw new Error("job_not_found");
    return this.withRun(record.runId, async () => {
      const current = await this.requireRecord(record.runId);
      await this.refresh(current);
      if (current.phase !== "succeeded") throw new Error("job_not_succeeded");
      let expected: string;
      let source: string;
      if (name === undefined) {
        expected = resolve(this.workspaceRoot, current.runId, "workspace");
        source = "/run/wardby/storage/workspace";
      } else {
        // Only a writable extra of this spec is ever collected; a read one never leaves the keeper.
        const entry = current.spec.repositories?.find((r) => r.name === name);
        if (entry?.access !== "write") throw new Error("docker_workspace_destination_invalid");
        expected = this.repositoryHostPath(current.runId, entry);
        source = `${WORKER_PATHS.storage}/repos/${entry.name}`;
      }
      if (resolve(destination) !== expected || !expected.startsWith(`${this.workspaceRoot}${sep}`)) {
        throw new Error("docker_workspace_destination_invalid");
      }
      const diskBytes = current.spec.limits.diskMb * 1024 * 1024;
      return this.transfer.materializeDirectory(
        this.keeperName(current),
        source,
        expected,
        diskBytes,
        // Names are always the current built-in list; only the paths come from the spec.
        normalizeCollectExclusions(current.spec.collectExclude?.paths),
        options.gitHistory && {
          ...options.gitHistory,
          // A bundle never exceeds the run's disk, whatever the configured limit.
          maxBundleBytes: Math.min(options.gitHistory.maxBundleBytes, diskBytes),
        },
      );
    });
  }

  async stop(handle: JobHandle, _reason?: string): Promise<void> {
    await this.ready;
    const record = await this.findRecord(handle);
    if (!record) return;
    await this.withRun(record.runId, async () => {
      const current = await this.readRecord(record.runId);
      if (!current || isTerminal(current)) return;
      await this.stopRecord(current, false);
    });
  }

  async remove(handle: JobHandle): Promise<void> {
    await this.ready;
    const record = await this.findRecord(handle);
    if (!record) return;
    await this.withRun(record.runId, async () => {
      const current = await this.requireRecord(record.runId);
      if (current.phase === "removed") return;
      await this.refresh(current);
      if (!isTerminal(current)) throw new Error("job_not_terminal");
      await this.cleanupResources(current);
      current.phase = "removed";
      await this.writeRecord(current);
      this.clearDeadline(current);
    });
  }

  private async initialize(): Promise<void> {
    await ensurePrivateDirectory(this.stateRoot);
    await mkdir(join(this.stateRoot, ".home"), { recursive: true, mode: 0o700 });
    await realpath(this.stateRoot);
    const records = await this.allRecords();
    for (const record of records) {
      if (record.phase === "removed") continue;
      try {
        if (record.deadlineAt <= this.now()) {
          const active = await this.options.isRunActive(record.runId, clone(record.handle));
          if (active) await this.withRun(record.runId, async () => this.stopRecord(record, true));
          else await this.withRun(record.runId, async () => this.sweepExpired(record));
        } else if (!isTerminal(record)) {
          this.scheduleDeadline(record);
        }
      } catch (error) {
        // One record's startup recovery must never abort the whole launcher:
        // a stale container/network another process already reaped, a
        // transient daemon hiccup, or an unrecognized Docker error string
        // should surface as a logged recovery failure, not crash the server.
        dockerLog.warn({ err: error, runId: record.runId }, "docker_startup_recovery_failed");
      }
    }
  }

  private async launchLocked(spec: JobSpec): Promise<JobHandle> {
    const plan = buildDockerIsolationPlan(spec, this.options.proxyContainer);
    // Before any side effect: every extra's files must be in this run's own repos/<name>.
    for (const r of spec.repositories ?? []) this.repositoryHostPath(spec.runId, r);
    const services = buildDockerServicePlan(spec);
    const specHash = stableSpecHash(spec);
    const existing = await this.readRecord(spec.runId);
    if (existing) {
      if (existing.specHash !== specHash) throw new Error("job_spec_conflict");
      if (existing.phase === "removed" || isTerminal(existing)) return clone(existing.handle);
      if (existing.phase === "provisioning") {
        // Provisioning can create some resources before a host crash. Never
        // guess which side effects completed or launch another agent pair.
        await this.cleanupResources(existing).catch(() => undefined);
        existing.phase = "lost";
        existing.result = resultFor("lost");
        await this.writeRecord(existing);
        this.clearDeadline(existing);
        return clone(existing.handle);
      }
      const capability = ensureCapability(await this.options.resolveCapability(spec.runId));
      if (hash(capability) !== existing.capabilityHash) throw new Error("docker_capability_changed");
      const mcpToken = await this.mcpTokenFor(spec);
      if ((mcpToken === undefined ? undefined : hash(mcpToken)) !== existing.mcpTokenHash) {
        throw new Error("docker_mcp_token_changed");
      }
      if (existing.phase === "active") {
        await this.refresh(existing);
        return clone(existing.handle);
      }
      return this.provision(existing, plan, services, capability, mcpToken);
    }
    await this.validateInputArtifact(spec.inputArtifact);
    const capability = ensureCapability(await this.options.resolveCapability(spec.runId));
    const mcpToken = await this.mcpTokenFor(spec);
    const record: DockerJobRecord = {
      schemaVersion: STATE_SCHEMA_VERSION,
      runId: spec.runId,
      spec: clone(spec),
      specHash,
      handle: { backend: BACKEND, id: plan.names.workerContainer },
      jobId: `job-${hash(`${spec.runId}:${specHash}`).slice(0, 24)}`,
      createdAt: this.now(),
      deadlineAt: this.now() + plan.deadlineMs,
      capabilityHash: hash(capability),
      ...(mcpToken !== undefined ? { mcpTokenHash: hash(mcpToken) } : {}),
      phase: "provisioning",
    };
    // This durable record is the idempotency fence before any Docker side effect.
    await this.writeRecord(record);
    try {
      return await this.provision(record, plan, services, capability, mcpToken);
    } catch (error) {
      await this.options
        .onProvisionFailure?.({ runId: record.runId, keeperContainer: plan.names.keeperContainer })
        .catch(() => undefined);
      await this.cleanupResources(record).catch(() => undefined);
      record.phase = "lost";
      record.result = resultFor("lost");
      await this.writeRecord(record).catch(() => undefined);
      throw error;
    }
  }

  /** The run's MCP token for a spec with mcpTools (refused unless well formed); undefined otherwise, unasked. */
  private async mcpTokenFor(spec: JobSpec): Promise<string | undefined> {
    if (!spec.mcpTools) return undefined;
    const token = await this.options.resolveMcpToken?.(spec.runId);
    if (!isMcpToken(token)) throw new Error("docker_mcp_token_invalid");
    return token;
  }

  private async provision(
    record: DockerJobRecord,
    plan: ReturnType<typeof buildDockerIsolationPlan>,
    services: readonly DockerServiceContainer[],
    capability: string,
    mcpToken?: string,
  ): Promise<JobHandle> {
    await this.assertHost();
    const labels = resourceLabels(record);
    await this.createAndAssert(
      appendLabels(plan.networkCreateArgs, labels),
      ["network", "inspect", plan.names.network],
      (value) => {
        const inspected = value as Parameters<typeof assertIsolationNetworkInspection>[0];
        assertIsolationNetworkInspection(inspected, record.runId);
        if (!labelsMatch(inspected.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      },
    );
    await this.createAndAssert(
      appendLabels(plan.storageVolumeCreateArgs, labels),
      ["volume", "inspect", plan.names.storageVolume],
      (value) => {
        const inspected = value as Parameters<typeof assertStorageVolumeInspection>[0];
        assertStorageVolumeInspection(inspected, record.spec);
        if (!labelsMatch(inspected.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      },
    );
    await this.createAndAssert(
      appendLabels(plan.keeperCreateArgs, labels),
      ["container", "inspect", plan.names.keeperContainer],
      (value) => {
        const inspected = value as DockerContainerInspection;
        assertKeeperContainerInspection(inspected, record.spec);
        if (!labelsMatch(inspected.Config?.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      },
    );
    await this.startContainer(plan.names.keeperContainer);
    await this.waitForStorage(plan.names.keeperContainer);
    await this.seedRun(record, plan.names.keeperContainer);
    await this.run(plan.proxyNetworkConnectArgs);
    const proxy = await this.inspect<DockerContainerInspection>(["container", "inspect", this.options.proxyContainer]);
    assertProxyContainerInspection(proxy, record.runId);
    // Built before anything starts, so a setup past the tool runner's bounds fails the launch early.
    const toolSetup = record.spec.provider === "claude-code" ? claudeToolSetup(record.spec, capability) : undefined;
    // Services first (a run with services only): the Codex worker and Claude Code's tool runner join
    // the network keeper's namespace, so it must exist, and every service must pass readiness before
    // anything that runs the run's commands starts.
    const networkKeeperId = plan.networkKeeperCreateArgs
      ? await this.startServices(
          record,
          plan.networkKeeperCreateArgs,
          plan.names.networkKeeperContainer,
          services,
          labels,
        )
      : undefined;
    // Setup jobs (#589): one at a time, once every service is ready, before anything that runs the
    // agent or its commands starts. A failure fails the launch, so the agent never starts.
    if (networkKeeperId !== undefined) await this.runSetupJobs(record, labels, networkKeeperId);
    if (plan.toolCreateArgs) {
      await this.createAndAssert(
        appendLabels(plan.toolCreateArgs, labels),
        ["container", "inspect", plan.names.toolContainer],
        (value) => {
          assertClaudeToolRunnerContainerInspection(
            value as DockerContainerInspection,
            record.spec,
            toolSetup!,
            networkKeeperId,
          );
          if (!labelsMatch((value as DockerContainerInspection).Config?.Labels, labels)) {
            throw new Error("docker_resource_attestation_failed");
          }
        },
        { env: { WARDBY_TOOL_SETUP: toolSetup! } },
      );
      await this.startContainer(plan.names.toolContainer);
      await this.waitForToolRunner(plan.names.toolContainer);
    }
    const workerArgs = appendLabels(plan.workerCreateArgs, labels);
    await this.createAndAssert(
      workerArgs,
      ["container", "inspect", plan.names.workerContainer],
      (value) => {
        const inspected = value as DockerContainerInspection;
        if (record.spec.provider === "claude-code") {
          assertClaudeAgentContainerInspection(inspected, record.spec, capability, mcpToken);
        } else {
          assertWorkerContainerInspection(inspected, record.spec, capability, networkKeeperId, mcpToken);
        }
        if (!labelsMatch(inspected.Config?.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      },
      { env: { WARDBY_RUN_CAPABILITY: capability, ...(mcpToken !== undefined ? { [MCP_TOKEN_ENV]: mcpToken } : {}) } },
    );
    await this.startContainer(plan.names.workerContainer);
    record.phase = "active";
    await this.writeRecord(record);
    this.scheduleDeadline(record);
    return clone(record.handle);
  }

  /**
   * A run with services (docs/coding-services.md). The network keeper joins the run's internal
   * network and owns the namespace; each service joins it and must pass its catalog readiness
   * command before the next one starts, as Kubernetes starts native sidecars. The whole start-up is
   * bounded (ServiceStartBudget): running out fails as coding_service_unready for the service being
   * waited on. Returns the keeper's container ID, which Docker may report as the services' and
   * worker's network mode.
   */
  private async startServices(
    record: DockerJobRecord,
    keeperArgs: readonly string[],
    keeperName: string,
    services: readonly DockerServiceContainer[],
    labels: Record<string, string>,
  ): Promise<string> {
    const budget = new ServiceStartBudget(this.now, this.serviceReadyTimeoutMs, record.deadlineAt);
    const keeper = (await this.createAndAssert(
      appendLabels(keeperArgs, labels),
      ["container", "inspect", keeperName],
      (value) => {
        const inspected = value as DockerContainerInspection;
        assertNetworkKeeperContainerInspection(inspected, record.spec);
        if (!labelsMatch(inspected.Config?.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      },
    )) as DockerContainerInspection;
    const keeperId = keeper.Id;
    if (!keeperId) throw new Error("docker_resource_attestation_failed");
    await this.startContainer(keeperName);
    const report = (name: string, update: Omit<ServiceStateUpdate, "runId" | "name">) =>
      reportServiceState(this.options.onServiceState, { runId: record.runId, name, ...update });
    for (const planned of services) await report(planned.service.name, { state: "pending" });
    for (const planned of services) {
      const name = planned.service.name;
      const failure: ServiceFailure = { reason: "image_unavailable" };
      let attempts: number;
      try {
        if (budget.remainingMs() <= 0) throw serviceUnready(name);
        await this.ensureServiceImage(planned, budget);
        if (budget.remainingMs() <= 0) throw serviceUnready(name);
        failure.reason = "start_failed";
        let createFailure: DockerCommandError | undefined;
        try {
          await this.createAndAssert(
            appendLabels(planned.createArgs, labels),
            ["container", "inspect", planned.container],
            (value) => {
              const inspected = value as DockerContainerInspection;
              assertServiceContainerInspection(inspected, record.spec, planned.service, keeperId);
              if (!labelsMatch(inspected.Config?.Labels, labels)) throw new Error("docker_resource_attestation_failed");
            },
            undefined,
            (error) => {
              createFailure = error;
            },
          );
        } catch (error) {
          // createAndAssert tolerates a failed create (a crash retry may find it made), so a service
          // Docker refused to create shows up as a failed inspection; the create's own failure is the
          // useful cause, not that generic "not found". Attestation failures rethrow as is.
          if (error instanceof DockerCommandError) throw serviceUnready(name, createFailure ?? error);
          throw error;
        }
        if (budget.remainingMs() <= 0) throw serviceUnready(name);
        try {
          await this.startContainer(planned.container);
        } catch (error) {
          throw serviceUnready(name, error);
        }
        failure.reason = "probe_failed";
        await report(name, { state: "probing", attempts: 0 });
        attempts = await this.waitForServiceReady(planned, budget, failure, (made) =>
          report(name, { state: "probing", attempts: made }),
        );
      } catch (error) {
        const reason = failure.reason !== "exited" && budget.remainingMs() <= 0 ? "timed_out" : failure.reason;
        await report(name, {
          state: "failed",
          reason,
          ...(failure.attempts === undefined ? {} : { attempts: failure.attempts }),
        });
        throw error;
      }
      await report(name, { state: "ready", attempts });
    }
    return keeperId;
  }

  /**
   * A local copy of the digest-pinned image is used as is; otherwise it is pulled, bounded by its
   * own limit and the run's deadline. Pull time does not count toward the start-up budget.
   */
  /**
   * Each setup job in declaration order: create and attest its container (the services' hardening, the
   * checkout and the agent read-only, `wardby-cmd once` as its entrypoint), start it, wait for it to
   * exit, and remove it. A non-zero exit (or no exit within its timeout) logs its redacted output tail
   * for operators and fails the launch with coding_setup_failed:<name>.
   */
  private async runSetupJobs(record: DockerJobRecord, labels: Record<string, string>, keeperId: string): Promise<void> {
    const jobs = runSetupJobs(validateDockerServices(record.spec));
    const report = (name: string, update: Omit<ServiceStateUpdate, "runId" | "name">) =>
      reportServiceState(this.options.onServiceState, { runId: record.runId, name, ...update });
    for (const job of jobs) {
      const container = dockerSetupContainerName(record.runId, job.name);
      const planned: DockerServiceContainer = {
        service: job,
        container,
        createArgs: buildServiceCreateArgs(record.spec, job),
      };
      const budget = new ServiceStartBudget(this.now, this.serviceReadyTimeoutMs, record.deadlineAt);
      try {
        await this.ensureServiceImage(planned, budget);
      } catch {
        await report(job.name, { state: "failed", reason: "image_unavailable" });
        throw setupFailed(job.name);
      }
      await this.createAndAssert(
        appendLabels(planned.createArgs, labels),
        ["container", "inspect", container],
        (value) => {
          const inspected = value as DockerContainerInspection;
          assertServiceContainerInspection(inspected, record.spec, job, keeperId);
          if (!labelsMatch(inspected.Config?.Labels, labels)) throw new Error("docker_resource_attestation_failed");
        },
      );
      await this.startContainer(container);
      await report(job.name, { state: "probing" });
      let exitCode: number;
      // Never past the run's own deadline: setup counts inside the run's timeout.
      const untilDeadline = record.deadlineAt - this.now();
      if (untilDeadline <= 0) {
        await report(job.name, { state: "failed", reason: "timed_out" });
        throw setupFailed(job.name);
      }
      try {
        const waited = await this.run(["container", "wait", container], {
          timeoutMs: Math.min((job.timeoutSeconds + SETUP_WAIT_GRACE_SECONDS) * 1_000, untilDeadline),
        });
        exitCode = Number.parseInt(waited.stdout.trim(), 10);
      } catch {
        await this.stopContainer(container);
        exitCode = 124;
      }
      if (exitCode !== 0) {
        await report(job.name, { state: "failed", reason: "exited" });
        await this.logSetupFailure(record, container, job.name, Number.isFinite(exitCode) ? exitCode : 1);
        throw setupFailed(job.name);
      }
      await report(job.name, { state: "ready" });
      await this.removeContainerIfAttested(container, labels, true);
    }
  }

  /** A failed setup job's output tail, for operators only (CLAUDE.md's operator-diagnostics exception). */
  private async logSetupFailure(record: DockerJobRecord, container: string, job: string, exitCode: number) {
    let output = "";
    try {
      const logs = await this.run(["container", "logs", "--tail", String(SETUP_TAIL_LINES), container], {
        maxOutputBytes: SETUP_TAIL_BYTES * 4,
      });
      output = `${logs.stdout}${logs.stderr}`;
    } catch {
      // Optional: the container's log may be gone or too large.
    }
    dockerLog.warn(
      {
        event: "coding.setup_failed",
        runId: record.runId,
        job,
        exitCode,
        tail: redactedSetupTail(output, record.spec),
      },
      "a setup job failed; the run did not start",
    );
  }

  private async ensureServiceImage(planned: DockerServiceContainer, budget: ServiceStartBudget): Promise<void> {
    try {
      await this.run(["image", "inspect", "--format", "{{.Id}}", planned.service.image]);
      return;
    } catch {
      // Missing (or unreadable): pull it by its digest below.
    }
    const untilDeadline = budget.untilDeadlineMs();
    if (untilDeadline <= 0) throw serviceUnready(planned.service.name);
    const startedAt = this.now();
    try {
      await this.run(["image", "pull", "--quiet", planned.service.image], {
        timeoutMs: Math.min(SERVICE_IMAGE_PULL_TIMEOUT_MS, untilDeadline),
      });
    } catch (error) {
      throw serviceUnready(planned.service.name, error);
    } finally {
      budget.exclude(this.now() - startedAt);
    }
  }

  /**
   * The catalog readiness command, like a Kubernetes startup probe: every periodSeconds, each
   * attempt bounded by timeoutSeconds, failing after failureThreshold consecutive failures. A
   * service that exited or vanished fails at once, and so does one still unready when the start-up
   * budget runs out (each probe and wait is clipped to what is left of it). Probe output is never
   * logged or kept, so these errors carry no cause. Returns the number of probes made; records
   * why it failed in `failure` for the display-only state report.
   */
  private async waitForServiceReady(
    planned: DockerServiceContainer,
    budget: ServiceStartBudget,
    failure: ServiceFailure,
    onProbeFailed: (attempts: number) => Promise<void>,
  ): Promise<number> {
    // A toolchain (#599) is ready once its command agent listens, like its Kubernetes startup probe.
    const { command, periodSeconds, timeoutSeconds, failureThreshold } = isToolchainService(planned.service)
      ? TOOLCHAIN_READINESS
      : sidecarOnly(planned.service).readiness;
    const name = planned.service.name;
    let failures = 0;
    for (;;) {
      if (budget.remainingMs() <= 0) throw serviceUnready(name);
      let state: { State?: { Running?: boolean } };
      try {
        state = await this.inspect(["container", "inspect", planned.container]);
      } catch (error) {
        if (error instanceof DockerCommandError) {
          failure.reason = "exited";
          throw serviceUnready(name);
        }
        throw error;
      }
      if (state.State?.Running !== true) {
        failure.reason = "exited";
        throw serviceUnready(name);
      }
      const remaining = budget.remainingMs();
      if (remaining <= 0) throw serviceUnready(name);
      try {
        await this.run(["container", "exec", planned.container, ...command], {
          timeoutMs: Math.min(timeoutSeconds * 1_000, remaining),
          maxOutputBytes: MAX_SERVICE_PROBE_OUTPUT_BYTES,
        });
        return failures + 1;
      } catch {
        failures += 1;
        failure.attempts = failures;
        if (failures >= failureThreshold) throw serviceUnready(name);
      }
      await onProbeFailed(failures);
      const wait = Math.min(periodSeconds * 1_000, budget.remainingMs());
      if (wait <= 0) throw serviceUnready(name);
      await this.sleep(wait);
    }
  }

  private async refresh(record: DockerJobRecord): Promise<void> {
    if (isTerminal(record)) return;
    if (record.deadlineAt <= this.now()) {
      await this.stopRecord(record, true);
      return;
    }
    let inspection: DockerContainerInspection & {
      State?: { Running?: boolean; Status?: string; ExitCode?: number; OOMKilled?: boolean };
    };
    try {
      inspection = await this.inspect(["container", "inspect", record.handle.id]);
    } catch (error) {
      if (error instanceof DockerCommandError && error.notFound) {
        record.phase = "lost";
        record.result = resultFor("lost");
        await this.writeRecord(record);
        this.clearDeadline(record);
        return;
      }
      throw new Error("docker_status_unavailable", { cause: error });
    }
    if (!labelsMatch(inspection.Config?.Labels, resourceLabels(record)))
      throw new Error("docker_resource_attestation_failed");
    const capability = capabilityFromInspection(inspection);
    if (!capability || hash(capability) !== record.capabilityHash)
      throw new Error("docker_resource_attestation_failed");
    // Only a run with MCP tools carries a token, and only the one its record hashed.
    const mcpToken = record.spec.mcpTools ? mcpTokenFromInspection(inspection) : undefined;
    if (record.spec.mcpTools && (!mcpToken || hash(mcpToken) !== record.mcpTokenHash))
      throw new Error("docker_resource_attestation_failed");
    if (record.spec.provider === "claude-code") {
      assertClaudeAgentContainerInspection(inspection, record.spec, capability, mcpToken);
      const tool = await this.inspect<
        DockerContainerInspection & { State?: { Running?: boolean; Status?: string; OOMKilled?: boolean } }
      >([
        "container",
        "inspect",
        buildDockerIsolationPlan(record.spec, this.options.proxyContainer).names.toolContainer,
      ]);
      assertClaudeToolRunnerContainerInspection(
        tool,
        record.spec,
        claudeToolSetup(record.spec, capability),
        await this.attestedNetworkKeeperId(record),
      );
      if (tool.State?.Running !== true || tool.State?.Status !== "running") {
        record.phase = "failed";
        // Killed for memory (#326): named, so the run says so; any other exit is the generic tool-runner failure.
        record.result = tool.State?.OOMKilled
          ? { exitCode: 137, reason: "failed", diagnostic: OUT_OF_MEMORY_DIAGNOSTIC.toolRunner }
          : { exitCode: 1, reason: "failed", diagnostic: "worker_tool_runner_failed" };
        await this.writeRecord(record);
        this.clearDeadline(record);
        return;
      }
    } else {
      assertWorkerContainerInspection(
        inspection,
        record.spec,
        capability,
        await this.attestedNetworkKeeperId(record),
        mcpToken,
      );
    }
    const phase = dockerState(inspection);
    if (!phase || phase === "provisioning" || phase === "active") return;
    record.phase = phase;
    record.result = terminalResult(phase, inspection);
    await this.writeRecord(record);
    this.clearDeadline(record);
  }

  private async stopRecord(record: DockerJobRecord, timedOut: boolean): Promise<void> {
    if (isTerminal(record)) return;
    await this.stopContainer(record.handle.id);
    if (record.spec.provider === "claude-code") {
      await this.stopContainer(buildDockerIsolationPlan(record.spec, this.options.proxyContainer).names.toolContainer);
    }
    // Services stop with the run; they (and the network keeper) are removed with its other resources.
    for (const service of dockerServiceContainerNames(record.spec)) await this.stopContainer(service);
    for (const job of dockerSetupContainerNames(record.spec)) await this.stopContainer(job);
    record.phase = timedOut ? "failed" : "stopped";
    record.result = timedOut ? { exitCode: 124, reason: "timed_out" } : resultFor("stopped");
    await this.writeRecord(record);
    this.clearDeadline(record);
  }

  private async stopContainer(name: string): Promise<void> {
    try {
      await this.run(["container", "stop", "--time", "10", name]);
    } catch (error) {
      if (!(error instanceof DockerCommandError && error.notFound))
        throw new Error("docker_stop_failed", { cause: error });
    }
  }

  private async sweepExpired(record: DockerJobRecord): Promise<void> {
    // The DB verifier ran immediately before this call; never sweep by label alone.
    try {
      await this.cleanupResources(record);
    } catch (error) {
      if (!(error instanceof DockerCommandError && error.notFound)) throw error;
    }
    record.phase = "removed";
    await this.writeRecord(record);
    this.clearDeadline(record);
  }

  private async cleanupResources(record: DockerJobRecord): Promise<void> {
    const plan = buildDockerIsolationPlan(record.spec, this.options.proxyContainer);
    const labels = resourceLabels(record);
    await this.removeContainerIfAttested(plan.names.workerContainer, labels);
    if (plan.toolCreateArgs) await this.removeContainerIfAttested(plan.names.toolContainer, labels);
    // Services, then the network keeper: nothing (the Codex worker, Claude's tool runner, a service)
    // may still share its namespace when it goes.
    // --volumes: an image VOLUME the attestation rejected must not outlive its container.
    for (const service of dockerServiceContainerNames(record.spec)) {
      await this.removeContainerIfAttested(service, labels, true);
    }
    // A setup job's container is removed once it succeeds; one that failed (or a launch cut short) here.
    for (const job of dockerSetupContainerNames(record.spec)) await this.removeContainerIfAttested(job, labels, true);
    if (plan.networkKeeperCreateArgs) {
      await this.removeContainerIfAttested(plan.names.networkKeeperContainer, labels);
    }
    await this.runIgnoreMissing(["network", "disconnect", plan.names.network, this.options.proxyContainer]);
    await this.removeContainerIfAttested(plan.names.keeperContainer, labels);
    await this.removeNetworkIfAttested(plan.names.network, labels);
    await this.removeVolumeIfAttested(plan.names.storageVolume, labels);
  }

  private async removeContainerIfAttested(
    name: string,
    labels: Record<string, string>,
    anonymousVolumes = false,
  ): Promise<void> {
    try {
      const inspected = await this.inspect<DockerContainerInspection>(["container", "inspect", name]);
      if (!labelsMatch(inspected.Config?.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      await this.runIgnoreMissing(["container", "rm", "--force", ...(anonymousVolumes ? ["--volumes"] : []), name]);
    } catch (error) {
      if (!(error instanceof DockerCommandError && error.notFound)) throw error;
    }
  }

  private async removeNetworkIfAttested(name: string, labels: Record<string, string>): Promise<void> {
    try {
      const inspected = await this.inspect<{ Labels?: Record<string, string> }>(["network", "inspect", name]);
      if (!labelsMatch(inspected.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      await this.runIgnoreMissing(["network", "rm", name]);
    } catch (error) {
      if (!(error instanceof DockerCommandError && error.notFound)) throw error;
    }
  }

  private async removeVolumeIfAttested(name: string, labels: Record<string, string>): Promise<void> {
    try {
      const inspected = await this.inspect<{ Labels?: Record<string, string> }>(["volume", "inspect", name]);
      if (!labelsMatch(inspected.Labels, labels)) throw new Error("docker_resource_attestation_failed");
      await this.runIgnoreMissing(["volume", "rm", name]);
    } catch (error) {
      if (!(error instanceof DockerCommandError && error.notFound)) throw error;
    }
  }

  private async seedRun(record: DockerJobRecord, keeper: string): Promise<void> {
    const runRoot = resolve(this.workspaceRoot, record.runId);
    if (!runRoot.startsWith(`${this.workspaceRoot}/`)) throw new Error("docker_workspace_path_invalid");
    // Checked again at seeding: a re-provisioned record's spec is the one stored at launch.
    const repositories = (record.spec.repositories ?? []).map((r) => ({
      name: r.name,
      hostPath: this.repositoryHostPath(record.runId, r),
    }));
    await this.transfer.seedDirectory(resolve(runRoot, "workspace"), keeper, "/run/wardby/storage/workspace");
    const toolchain = specToolchain(record.spec) !== undefined;
    const setupJobs = runSetupJobs(record.spec.services ?? []).length > 0;
    if (toolchain || setupJobs) {
      // The command agent and the run's token for the toolchain (#599), before any service starts: the
      // keeper runs Wardby's own worker image, which carries the agent. Nothing is printed.
      await this.run([
        "container",
        "exec",
        keeper,
        "node",
        "-e",
        [
          storageInitScript(WORKER_PATHS.storage, [
            ...(toolchain ? [TOOLCHAIN_AGENT_DIRECTORY] : []),
            ...(setupJobs ? [SETUP_AGENT_DIRECTORY] : []),
          ]),
          // The token only into `cmd`, for the toolchain; setup jobs get the agent alone in `cmd-bin` (#589).
          ...(toolchain ? [toolchainAgentScript(WORKER_PATHS.storage)] : []),
          ...(setupJobs ? [setupAgentScript(WORKER_PATHS.storage)] : []),
        ].join("\n"),
      ]);
    }
    // The control plane's own git folder (<runRoot>/git) is never seeded: no worker or tool-runner
    // mount reads the keeper's storage/git, and Kubernetes never seeded it either. A history run's
    // worker gets its repository as <workspace>/.git, prepared by the control plane (#536).
    if (repositories.length > 0) {
      // The keeper creates only its fixed folders; the extras' mount sources are made here, owned by the run uid.
      await this.run([
        "container",
        "exec",
        keeper,
        "node",
        "-e",
        storageInitScript(WORKER_PATHS.storage, repositoryStorageDirectories(record.spec)),
      ]);
      for (const r of repositories) {
        await this.transfer.seedDirectory(r.hostPath, keeper, `${WORKER_PATHS.storage}/repos/${r.name}`);
      }
    }
    await this.transfer.seedInput(record.spec.inputArtifact, keeper);
  }

  /**
   * An extra repository's host path from the spec (the VCS's prepared workspace), refused unless it is
   * this run's own repos/<name>/workspace under the workspace root.
   */
  private repositoryHostPath(runId: string, entry: JobRepositoryMount): string {
    const expected = expectedRepositoryHostPath(this.workspaceRoot, runId, entry.name);
    if (!expected || resolve(entry.hostPath) !== expected) throw new Error("docker_workspace_path_invalid");
    return expected;
  }

  async readTranscript(handle: JobHandle, maxBytes: number): Promise<string | undefined> {
    return this.readOutputFile(handle, "session.jsonl", maxBytes, "transcript_too_large");
  }

  async readPlanFiles(handle: JobHandle, maxBytes: number): Promise<string | undefined> {
    return this.readOutputFile(handle, PLAN_FILES_ARTIFACT, maxBytes, "plan_files_too_large");
  }

  private async readOutputFile(
    handle: JobHandle,
    name: string,
    maxBytes: number,
    tooLarge: string,
  ): Promise<string | undefined> {
    await this.ready;
    const record = await this.findRecord(handle);
    if (!record) return undefined;
    const staging = await mkdtemp(join(this.stateRoot, ".wardby-output-"));
    const target = join(staging, name);
    try {
      try {
        await this.run(["container", "cp", `${this.keeperName(record)}:/run/wardby/storage/output/${name}`, target]);
      } catch {
        return undefined;
      }
      return await readBoundedRegularFile(target, maxBytes, tooLarge);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  private async readResultArtifact(record: DockerJobRecord): Promise<string> {
    const staging = await mkdtemp(join(this.stateRoot, ".wardby-result-"));
    const target = join(staging, "result.json");
    try {
      await this.run(["container", "cp", `${this.keeperName(record)}:/run/wardby/storage/output/result.json`, target]);
      const raw = await readBoundedRegularFile(target, MAX_CODING_ARTIFACT_BYTES, "docker_result_artifact_invalid");
      const output = parseCodingWorkerOutputJson(raw);
      if (output.runId !== record.runId) throw new Error("docker_result_run_mismatch");
      return JSON.stringify(output);
    } catch (error) {
      if (error instanceof Error && error.message === "docker_result_run_mismatch") throw error;
      throw new Error("docker_result_artifact_invalid", { cause: error });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  private async readWorkerFailureDiagnostic(record: DockerJobRecord): Promise<WorkerDiagnostic | undefined> {
    try {
      const logs = await this.run(["container", "logs", "--tail", "8", record.handle.id]);
      const raw = `${logs.stdout}\n${logs.stderr}`;
      for (const line of raw.split("\n").reverse()) {
        const diagnostic = parseWorkerDiagnosticLine(line);
        if (diagnostic) return diagnostic;
      }
    } catch {
      // Diagnostics are optional and must never affect terminal cleanup.
    }
    return undefined;
  }

  private keeperName(record: DockerJobRecord): string {
    return buildDockerIsolationPlan(record.spec, this.options.proxyContainer).names.keeperContainer;
  }

  /** For a run with services: the attested network keeper's ID, which the worker's network mode may name. */
  private async attestedNetworkKeeperId(record: DockerJobRecord): Promise<string | undefined> {
    if (record.spec.services === undefined) return undefined;
    const name = buildDockerIsolationPlan(record.spec, this.options.proxyContainer).names.networkKeeperContainer;
    let keeper: DockerContainerInspection;
    try {
      keeper = await this.inspect<DockerContainerInspection>(["container", "inspect", name]);
    } catch (error) {
      throw new Error("docker_status_unavailable", { cause: error });
    }
    assertNetworkKeeperContainerInspection(keeper, record.spec);
    if (!labelsMatch(keeper.Config?.Labels, resourceLabels(record)) || !keeper.Id) {
      throw new Error("docker_resource_attestation_failed");
    }
    return keeper.Id;
  }

  private async assertHost(): Promise<void> {
    const info = await this.inspect<DockerHostInfo>(["info", "--format", "{{json .}}"]);
    assertDockerHostSupportsIsolation(info);
  }

  private async createAndAssert(
    createArgs: readonly string[],
    inspectArgs: readonly string[],
    assert: (value: unknown) => void,
    options?: DockerCommandOptions,
    onCreateFailure?: (error: DockerCommandError) => void,
  ): Promise<unknown> {
    try {
      await this.run(createArgs, options);
    } catch (error) {
      // A retry may find a resource created before the previous process crashed.
      if (error instanceof DockerCommandError) onCreateFailure?.(error);
    }
    const inspected = await this.inspect(inspectArgs);
    assert(inspected);
    return inspected;
  }

  private async waitForStorage(keeper: string): Promise<void> {
    // The keeper emits this fixed marker only after creating every storage
    // directory. Reading logs avoids consuming one of its 16 PID slots.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const logs = await this.run(["container", "logs", "--tail", "8", keeper]);
        if (`${logs.stdout}\n${logs.stderr}`.split("\n").includes("wardby_storage_ready")) return;
      } catch {
        // A just-started container can reject log reads before its log driver initializes.
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    throw new Error("docker_storage_not_ready");
  }

  private async waitForToolRunner(tool: string): Promise<void> {
    // The runner prints this fixed marker only after binding its Unix socket.
    // Reading logs avoids adding a process to its tightly bounded PID cgroup.
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const logs = await this.run(["container", "logs", "--tail", "8", tool]);
        if (`${logs.stdout}\n${logs.stderr}`.split("\n").includes("wardby_tool_runner_ready")) return;
      } catch {
        // A just-started container can reject log reads before its log driver initializes.
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
    throw new Error("docker_tool_runner_not_ready");
  }

  private async validateInputArtifact(path: string): Promise<void> {
    const metadata = await lstat(path);
    if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > MAX_CODING_INPUT_BYTES) {
      throw new Error("docker_input_artifact_invalid");
    }
  }

  private async run(args: readonly string[], options?: DockerCommandOptions): Promise<DockerCommandResult> {
    return this.docker.run(args, options);
  }

  private async runIgnoreMissing(args: readonly string[]): Promise<void> {
    try {
      await this.run(args);
    } catch (error) {
      if (!(error instanceof DockerCommandError && error.notFound)) throw error;
    }
  }

  private async startContainer(name: string): Promise<void> {
    try {
      await this.run(["container", "start", name]);
    } catch (error) {
      if (!(error instanceof DockerCommandError)) throw error;
      const inspection = await this.inspect<{ State?: { Running?: boolean } }>(["container", "inspect", name]);
      if (inspection.State?.Running !== true) throw new Error("docker_start_failed", { cause: error });
    }
  }

  private async inspect<T>(args: readonly string[]): Promise<T> {
    const output = (await this.run(args, { maxOutputBytes: MAX_DOCKER_OUTPUT_BYTES })).stdout;
    let decoded: unknown;
    try {
      decoded = JSON.parse(output);
    } catch {
      throw new Error("docker_inspection_invalid");
    }
    return (Array.isArray(decoded) ? decoded[0] : decoded) as T;
  }

  private async findRecord(handle: JobHandle): Promise<DockerJobRecord | undefined> {
    if (handle.backend !== BACKEND) throw new Error("job_backend_mismatch");
    return (await this.allRecords()).find((record) => record.handle.id === handle.id);
  }

  private async requireRecord(runId: string): Promise<DockerJobRecord> {
    const record = await this.readRecord(runId);
    if (!record) throw new Error("job_not_found");
    return record;
  }

  private async readRecord(runId: string): Promise<DockerJobRecord | undefined> {
    try {
      const decoded = JSON.parse(await readFile(join(this.stateRoot, stateFileName(runId)), "utf8")) as DockerJobRecord;
      if (
        decoded.schemaVersion !== STATE_SCHEMA_VERSION ||
        decoded.runId !== runId ||
        decoded.handle?.backend !== BACKEND ||
        !decoded.handle.id ||
        !decoded.specHash ||
        !decoded.capabilityHash
      ) {
        throw new Error("docker_state_invalid");
      }
      return decoded;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  private async allRecords(): Promise<DockerJobRecord[]> {
    const entries = await readdir(this.stateRoot, { withFileTypes: true });
    if (entries.length > 10_000) throw new Error("docker_state_limit");
    const records = await Promise.all(
      entries
        .filter((entry) => entry.isFile() && /^[a-f0-9]{64}\.json$/.test(entry.name))
        .map(async (entry) => JSON.parse(await readFile(join(this.stateRoot, entry.name), "utf8")) as DockerJobRecord),
    );
    if (
      records.some(
        (record) =>
          record.schemaVersion !== STATE_SCHEMA_VERSION || stateFileName(record.runId) !== hash(record.runId) + ".json",
      )
    ) {
      throw new Error("docker_state_invalid");
    }
    return records;
  }

  private async writeRecord(record: DockerJobRecord): Promise<void> {
    const path = join(this.stateRoot, stateFileName(record.runId));
    const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(record)}\n`);
      await file.sync();
      await file.close();
      await rename(temporary, path);
      const directory = await open(dirname(path), "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    } catch (error) {
      await file.close().catch(() => undefined);
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
  }

  private async withRun<T>(runId: string, action: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(runId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const next = new Promise<void>((resolvePromise) => {
      release = resolvePromise;
    });
    const queued = previous.then(() => next);
    this.locks.set(runId, queued);
    await previous;
    try {
      return await action();
    } finally {
      release();
      if (this.locks.get(runId) === queued) this.locks.delete(runId);
    }
  }

  private scheduleDeadline(record: DockerJobRecord): void {
    this.clearDeadline(record);
    const delay = Math.max(0, record.deadlineAt - this.now());
    const timer = setTimeout(() => {
      void this.withRun(record.runId, async () => {
        const current = await this.readRecord(record.runId);
        if (current && !isTerminal(current) && current.deadlineAt <= this.now()) await this.stopRecord(current, true);
      }).catch(() => undefined);
    }, delay);
    timer.unref();
    this.timers.set(record.runId, timer);
  }

  private clearDeadline(record: DockerJobRecord): void {
    const timer = this.timers.get(record.runId);
    if (timer) clearTimeout(timer);
    this.timers.delete(record.runId);
  }
}
