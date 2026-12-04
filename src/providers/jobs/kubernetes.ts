/**
 * KubernetesJobLauncher: runs one Codex coding job as one pod (a trusted
 * `keeper` container that owns the storage volume, plus the untrusted
 * `worker`), with its own NetworkPolicy and capability Secret.
 *
 * All job state lives in Kubernetes — a per-run record ConfigMap updated with
 * optimistic concurrency (`resourceVersion`) — rather than in local files or
 * in-process timers, so any control-plane replica can observe, collect, stop,
 * or remove any run, and a restarted process loses nothing.
 *
 * Containers in a pod start together, so the worker cannot simply be started
 * later the way Docker's is. Instead its command waits for a seeded marker
 * the launcher writes through the keeper only after the pod and policy have
 * been read back and attested against the canonical builders, the pod's
 * NetworkPolicy is observed to be enforced (CNIs program a new pod's policy
 * a few seconds after it starts), and the workspace and input have been
 * seeded. Seeding is real wall-clock time bounded only by the run's own
 * timeoutSec, so enforcement is re-probed one last time immediately before
 * the marker write, with nothing else awaited in between — a NetworkPolicy
 * landing after the first proof but before release must still be caught.
 * Until that gate opens, nothing untrusted runs.
 */
import { spawn } from "node:child_process";
import { copyFile, lstat, mkdtemp, open, rm, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { PassThrough, Writable, type Readable } from "node:stream";
import { finished } from "node:stream/promises";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import type { V1ConfigMap, V1ContainerStatus, V1Pod, V1ResourceQuota } from "@kubernetes/client-node";
import type { KubernetesJobConfig } from "../../config/providers.js";
import { logger } from "../../core/logger.js";
import { redactExactSecretValues, withEscapedForms } from "../../core/secret-spans.js";
import { CODING_MCP_GATEWAY_UNAVAILABLE, DISABLED_POWER, wakeTimeoutMs, type Power } from "../../core/power.js";
import {
  MAX_CODING_ARTIFACT_BYTES,
  MAX_CODING_INPUT_BYTES,
  MAX_DEBUG_TRACE_LINE_BYTES,
  parseCodingWorkerOutputJson,
  PLAN_FILES_ARTIFACT,
} from "../../coding/protocol.js";
import { CODING_PROXY_DENY_PORT, CODING_PROXY_PORT } from "./docker-isolation.js";
import { parseWorkerDiagnosticLine, type WorkerDiagnostic } from "./docker.js";
import {
  KubernetesAlreadyExistsError,
  KubernetesConflictError,
  KubernetesQuotaExceededError,
  type KubernetesApi,
} from "./kubernetes-api.js";
import {
  ENFORCEMENT_PROBE_DENY_REACHABLE,
  ENFORCEMENT_PROBE_PROVEN,
  ENFORCEMENT_PROBE_DENY_REFUSED,
  ENFORCEMENT_PROBE_PROXY_UNREACHABLE,
  KEEPER_CONTAINER,
  KEEPER_SEEDED_MARKER,
  KUBERNETES_ISOLATION_ERROR,
  STORAGE_ROOT,
  TOOL_RUNNER_CONTAINER,
  WORKER_CONTAINER,
  assertRunNetworkPolicyMatches,
  assertRunPodMatches,
  buildCapabilitySecret,
  buildRunNetworkPolicy,
  buildRunPod,
  enforcementStreakScript,
  kubernetesRunNames,
  kubernetesRunNamesForToken,
  runLabels,
  serviceContainerName,
  validateKubernetesSpec,
} from "./kubernetes-isolation.js";
import { claudeToolSetup } from "./claude-tool-setup.js";
import { isMcpToken } from "../../coding/mcp-token.js";
import { podQuotaUsage, quotaShortfall, type PodQuotaUsage } from "./kubernetes-quota.js";
import { readProxyWitness } from "./kubernetes-witness.js";
import { safeExtract } from "./safe-extract.js";
import {
  reportServiceState,
  type ServiceFailureReason,
  type ServiceState,
  type ServiceStateReporter,
} from "./service-state.js";
import type { CodingProvider } from "../../coding/provider.js";
import { runningServices, type CodingServiceKind } from "../../coding/services/catalog.js";
import { GVISOR_RUNTIME_CLASS } from "./kubernetes-platform.js";
import { serviceUnreadyError } from "../../coding/services/wording.js";
import {
  JobCapacityError,
  type JobHandle,
  type JobRepositoryMount,
  type JobResult,
  type JobSpec,
  type JobStatus,
  type MaterializedWorkspace,
  type MaterializeWorkspaceOptions,
  type WorkspaceJobLauncher,
} from "./types.js";
import { expectedRepositoryHostPath } from "./storage-init.js";
import { OUT_OF_MEMORY_DIAGNOSTIC, readsWorkerDiagnostic } from "./out-of-memory.js";
import { replaceDirectoryFromStaging, RESULT_BUNDLE_FILE } from "./workspace-swap.js";
import {
  collectExclusions,
  normalizeCollectExclusions,
  tarExcludeArgs,
  type CollectExclusions,
} from "../../coding/collect-exclude.js";

/** The per-run object names, always derived through kubernetes-isolation's single naming source. */
type RunNames = ReturnType<typeof kubernetesRunNamesForToken>;

const BACKEND = "kubernetes";
const RECORD_SCHEMA_VERSION = 1;
const RECORD_KEY = "record.json";
const STOP_GRACE_SECONDS = 10;
const DIAGNOSTIC_TAIL_LINES = 8;
// The API cuts the tail from its FRONT at limitBytes, so this must hold every
// tail line at full size: a debug-traced run writes lines of up to
// MAX_DEBUG_TRACE_LINE_BYTES just before its diagnostic line.
const DIAGNOSTIC_LIMIT_BYTES = DIAGNOSTIC_TAIL_LINES * MAX_DEBUG_TRACE_LINE_BYTES;
const MAX_WORKSPACE_ENTRIES = 100_000;
const MAX_RECORD_ATTEMPTS = 5;
const READY_POLL_MS = 250;
const DEFAULT_READY_TIMEOUT_MS = 120_000;
const DEFAULT_ENFORCEMENT_TIMEOUT_MS = 30_000;
const ENFORCEMENT_POLL_MS = 500;
/** Consecutive proven probes required (8787 reachable, 8788 blocked): one dropped SYN must not open the gate. */
const ENFORCEMENT_BLOCKED_STREAK = 3;
/**
 * Default time budget for ONE enforcement probe (the probe makes two sequential connects, so it
 * gives up after at most 6 s of its own connect timeouts). Overridable per KubernetesJobConfig's
 * `enforcementExecTimeoutMs` (KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS) — a resource-constrained
 * keeper (e.g. a laptop `kind` cluster's default 250m CPU / 128Mi limit) can take noticeably
 * longer than this to run even a healthy probe to completion.
 *
 * The probes of one streak run inside a single exec (`enforcementStreakScript`), so the exec's own
 * timeout is derived from this per-probe budget: ENFORCEMENT_BLOCKED_STREAK probes plus the
 * ENFORCEMENT_POLL_MS gaps between them (`streakExecTimeoutMs`; 31_000 at this default). The
 * constructor then floors the overall wall-clock bound at that one-streak-exec value, so a raised
 * per-probe budget can never leave the bound shorter than a single streak.
 */
const DEFAULT_ENFORCEMENT_EXEC_TIMEOUT_MS = 10_000;

/**
 * What the gate reports at its bound, by the last probe's exit code. Each names a different place
 * to look, and each carries the reason in its own message rather than in the documentation: an
 * operator reads the error, not this file.
 *
 * Anything not listed here is an exit code the probe never produces, so the probe did not run to
 * completion (a crash, a missing interpreter, an OOM-killed keeper) and NOTHING was measured. That
 * must not be reported as "the policy was not enforced": it says nothing whatever about the policy,
 * and sending an operator to the CNI over a dead exec wastes the one clue they were given.
 */
const ENFORCEMENT_VERDICTS: Readonly<Record<number, { code: string; detail: string }>> = {
  // No ENFORCEMENT_PROBE_PROVEN entry, deliberately: the whole streak runs in one exec
  // (enforcementStreakScript), which exits PROVEN only after ENFORCEMENT_BLOCKED_STREAK consecutive
  // proven probes — and that opens the gate before the bound is ever checked. A streak broken by
  // flapping exits with the breaking probe's own code, so the verdict is always one of these.
  [ENFORCEMENT_PROBE_DENY_REACHABLE]: {
    code: "kubernetes_policy_not_enforced",
    detail: `the deny port ${CODING_PROXY_DENY_PORT} accepted a connection, so no policy is blocking it (or the policy is not port-scoped) — look at the CNI`,
  },
  [ENFORCEMENT_PROBE_PROXY_UNREACHABLE]: {
    code: "kubernetes_policy_witness_unavailable",
    detail: `the proxy port ${CODING_PROXY_PORT} could not be reached, so nothing could be witnessed — look at the proxy pod and its Service, not the CNI`,
  },
  [ENFORCEMENT_PROBE_DENY_REFUSED]: {
    code: "kubernetes_policy_witness_unserved",
    detail:
      `the deny port ${CODING_PROXY_DENY_PORT} answered with a refusal (RST) instead of being dropped. Two causes, ` +
      "either of which voids the witness: nothing is serving the deny port, or this cluster's CNI rejects " +
      "instead of dropping, in which case a genuine denial is indistinguishable from an unserved port and " +
      "this cluster needs a different witness",
  },
};

const ENFORCEMENT_PROBE_DID_NOT_RUN = {
  code: "kubernetes_policy_probe_unusable",
  detail:
    "the probe exited with a code it never produces, so it did not run to completion (a crash, a missing " +
    "interpreter, or an OOM-killed keeper). Nothing was measured, so this says nothing about the policy",
};

/**
 * Where in the launch a probe run happened: `initial` is the first proof, before anything is seeded.
 * `pre_marker` is the re-confirmation run again immediately before the gate marker is written — the
 * whole point of which is that seeding runs for real wall-clock time (up to the run's own timeoutSec)
 * with nothing else re-checked in between, so a NetworkPolicy landing in that window must be caught
 * here, not assumed still absent because it was absent at `initial`. The two stages use distinct error
 * codes so an operator can tell "this run's policy was never enforced" apart from "it was enforced when
 * first proven, but something reopened this pod's egress while the workspace was being seeded" — the
 * second is the far more alarming one (active drift/compromise during a live launch), not just a bug hazard.
 */
type EnforcementStage = "initial" | "pre_marker";

/** Same shape as ENFORCEMENT_VERDICTS/ENFORCEMENT_PROBE_DID_NOT_RUN, but for the `pre_marker` stage. */
const ENFORCEMENT_VERDICTS_PRE_MARKER: Readonly<Record<number, { code: string; detail: string }>> = {
  // No ENFORCEMENT_PROBE_PROVEN entry, for the same reason as ENFORCEMENT_VERDICTS: a proven streak
  // exec opens the gate, so it never reaches enforcementVerdict.
  [ENFORCEMENT_PROBE_DENY_REACHABLE]: {
    code: "kubernetes_policy_enforcement_lost_before_marker",
    detail:
      `the deny port ${CODING_PROXY_DENY_PORT} was proven blocked earlier in this launch, but the re-probe ` +
      "run immediately before opening the gate found it reachable — a NetworkPolicy change during seeding " +
      "(GitOps drift, a stale re-apply, anything else with NetworkPolicy write access in this namespace) " +
      "silently reopened this run's egress; look at what changed policies in this namespace, not just the CNI",
  },
  [ENFORCEMENT_PROBE_PROXY_UNREACHABLE]: {
    code: "kubernetes_policy_witness_unavailable_before_marker",
    detail:
      `the proxy port ${CODING_PROXY_PORT} could not be reached on the re-probe run immediately before ` +
      "opening the gate, so enforcement could not be re-confirmed — look at the proxy pod and its Service",
  },
  [ENFORCEMENT_PROBE_DENY_REFUSED]: {
    code: "kubernetes_policy_witness_unserved_before_marker",
    detail:
      `the deny port ${CODING_PROXY_DENY_PORT} answered with a refusal (RST) instead of being dropped on ` +
      "the re-probe run immediately before opening the gate — the witness itself became unserved during seeding",
  },
};

const ENFORCEMENT_PROBE_DID_NOT_RUN_PRE_MARKER = {
  code: "kubernetes_policy_probe_unusable_before_marker",
  detail:
    "the re-probe run immediately before opening the gate exited with a code it never produces, so it did " +
    "not run to completion. Nothing was measured, so this says nothing about whether the policy still holds",
};

/** The gate's verdict, carrying the exit code, the address it probed, and which stage produced it. */
function enforcementVerdict(exitCode: number, proxyIp: string, stage: EnforcementStage): Error {
  const table = stage === "initial" ? ENFORCEMENT_VERDICTS : ENFORCEMENT_VERDICTS_PRE_MARKER;
  const fallback = stage === "initial" ? ENFORCEMENT_PROBE_DID_NOT_RUN : ENFORCEMENT_PROBE_DID_NOT_RUN_PRE_MARKER;
  const { code, detail } = table[exitCode] ?? fallback;
  return new Error(`${code}: probing ${proxyIp}, the last probe exited ${exitCode}; ${detail}`, {
    cause: { exitCode, address: proxyIp, stage },
  });
}
/** Bound for small keeper commands (seeded marker, result artifact read). */
const SHORT_EXEC_TIMEOUT_MS = 60_000;
const FATAL_WAITING_REASONS = new Set([
  "ErrImagePull",
  "ImagePullBackOff",
  "InvalidImageName",
  "CreateContainerConfigError",
  "CreateContainerError",
  "CrashLoopBackOff",
]);
const IMAGE_WAITING_REASONS = new Set(["ErrImagePull", "ImagePullBackOff", "InvalidImageName"]);

/**
 * A service sidecar's start-up state as the pod status shows it. The kubelet runs the startup
 * probe, so attempt counts are unknown here; checks mirror waitForKeeper's own failure rules.
 */
function observedServiceState(status: V1ContainerStatus | undefined): {
  state: ServiceState;
  reason?: ServiceFailureReason;
} {
  if (status === undefined) return { state: "pending" };
  if ((status.restartCount ?? 0) > 0) return { state: "failed", reason: "probe_failed" };
  const waiting = status.state?.waiting?.reason ?? "";
  if (IMAGE_WAITING_REASONS.has(waiting)) return { state: "failed", reason: "image_unavailable" };
  if (FATAL_WAITING_REASONS.has(waiting)) return { state: "failed", reason: "start_failed" };
  if (status.state?.terminated !== undefined) return { state: "failed", reason: "exited" };
  if (status.started === true) return { state: "ready" };
  if (status.state?.running !== undefined) return { state: "probing" };
  return { state: "pending" };
}
/** A run capability as the launchers accept it (also the Substrate launcher's check). */
export const CAPABILITY = /^rrp_[A-Za-z0-9_-]{16,512}$/;
const TOKEN = /^[a-f0-9]{20}$/;
const WORKSPACE_STORAGE = `${STORAGE_ROOT}/workspace`;
const INPUT_STORAGE = `${STORAGE_ROOT}/input`;
const RESULT_PATH = `${STORAGE_ROOT}/output/result.json`;
const TRANSCRIPT_PATH = `${STORAGE_ROOT}/output/session.jsonl`;
const PLAN_FILES_PATH = `${STORAGE_ROOT}/output/${PLAN_FILES_ARTIFACT}`;
/** Stands in for the proxy ClusterIP when building a pod only to count its resources. */
const QUOTA_PROBE_PROXY_IP = "10.0.0.1";

/** A Kubernetes object name (RFC 1123 subdomain). */
const DNS_1123_NAME = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;

const kubernetesLog = logger.child({ module: "kubernetes-jobs" });

type Phase = "provisioning" | "requeued" | "active" | "succeeded" | "failed" | "stopped" | "lost" | "removed";
type ResultPhase = "succeeded" | "failed" | "stopped" | "lost";
const PHASES = new Set<Phase>([
  "provisioning",
  "requeued",
  "active",
  "succeeded",
  "failed",
  "stopped",
  "lost",
  "removed",
]);
const TERMINAL_PHASES = new Set<Phase>(["succeeded", "failed", "stopped", "lost", "removed"]);

interface RunRecord {
  schemaVersion: number;
  runId: string;
  specHash: string;
  diskMb: number;
  createdAt: number;
  deadlineAt: number;
  phase: Phase;
  result?: JobResult;
  /** Collection exclusions from the spec; absent on records from before they existed. */
  collectExclude?: CollectExclusions;
  /** The spec's writable extra repositories by name, the only ones ever collected; absent for a run with none. */
  writableRepositories?: string[];
}

export interface KubernetesClusterInfo {
  /** The proxy Service's ClusterIP: the enforcement witness's address (8787 reachable, 8788 not). */
  proxyIp: string;
}

export interface KubernetesJobLauncherOptions {
  api: KubernetesApi;
  config: KubernetesJobConfig;
  workspaceRoot: string; // same root the VCS provider prepares workspaces under
  resolveCapability: (runId: string) => Promise<string>;
  /**
   * The run's MCP token (the capability vault), asked for only when the spec has mcpTools; it goes into
   * the run's Secret next to the capability. Absent = a run with MCP tools can't be launched.
   */
  resolveMcpToken?: (runId: string) => Promise<string | undefined>;
  /**
   * Cluster preflight run once before the first launch; failure fails every launch. It may return the
   * proxy ClusterIP it validated; otherwise the launcher reads the proxy witness once itself. Either way
   * the gate probes the address `provision` re-reads for that launch, not this memoized one.
   */
  preflight?: () => Promise<KubernetesClusterInfo | void>;
  /**
   * Low-power mode: `launch()` wakes the (possibly scaled-to-zero) coding proxy before its preflight,
   * and `warmUp()` defers the preflight while the proxy is asleep. Default `DISABLED_POWER` (no-op).
   */
  power?: Power;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  readyTimeoutMs?: number; // default 120_000
  /**
   * How long to wait for the run's NetworkPolicy to be enforced before seeding. Default 30_000,
   * but never *less* than one full streak exec's timeout
   * (`enforcementExecTimeoutMs * ENFORCEMENT_BLOCKED_STREAK + ENFORCEMENT_POLL_MS * (ENFORCEMENT_BLOCKED_STREAK - 1)`,
   * 31_000 at the default exec timeout): see the constructor. An explicit override here is a floor
   * raise, not an escape hatch — the gate still needs room for a full streak of probes at whatever
   * the effective per-probe budget is.
   */
  enforcementTimeoutMs?: number;
  /**
   * Time budget for a single enforcement probe. Default 10_000 (DEFAULT_ENFORCEMENT_EXEC_TIMEOUT_MS).
   * A streak's probes share one exec, whose timeout is this times ENFORCEMENT_BLOCKED_STREAK plus
   * the poll gaps between them. Raise this on a resource-constrained cluster (e.g. `kind` on a
   * laptop) where a healthy probe can legitimately take longer than 10 s to run inside the
   * keeper's CPU/memory limits.
   */
  enforcementExecTimeoutMs?: number;
  createArchive?: (directory: string) => { stream: Readable; done: Promise<number> }; // default: host `tar`
  /** Display-only observer of each service sidecar's start-up state (the viewer); its errors are ignored. */
  onServiceState?: ServiceStateReporter;
  onWarning?: (message: string) => void;
}

// ---------------------------------------------------------------------------
// Pure helpers: the lifecycle rules.

/** The spec hash a launch fence compares (also the Substrate launcher's). */
export function stableSpecHash(spec: JobSpec): string {
  // agentId and warm are metadata (see JobSpec), never part of the job's identity.
  const { agentId: _agentId, warm: _warm, ...job } = spec;
  return createHash("sha256")
    .update(
      JSON.stringify({
        ...job,
        labels: Object.fromEntries(Object.entries(spec.labels).sort(([left], [right]) => left.localeCompare(right))),
      }),
    )
    .digest("hex");
}

function isTerminal(phase: Phase): boolean {
  return TERMINAL_PHASES.has(phase);
}

function statusFor(record: RunRecord): JobStatus {
  switch (record.phase) {
    case "provisioning":
      return { state: "pending" };
    case "requeued":
      return { state: "pending", capacityRefused: true };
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

function resultFor(phase: ResultPhase): JobResult {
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

function parseRecord(configMap: V1ConfigMap): RunRecord {
  let decoded: Partial<RunRecord>;
  try {
    decoded = JSON.parse(configMap.data?.[RECORD_KEY] ?? "") as Partial<RunRecord>;
  } catch {
    throw new Error("kubernetes_record_invalid");
  }
  if (
    decoded === null ||
    typeof decoded !== "object" ||
    decoded.schemaVersion !== RECORD_SCHEMA_VERSION ||
    typeof decoded.runId !== "string" ||
    typeof decoded.specHash !== "string" ||
    !Number.isSafeInteger(decoded.diskMb) ||
    !Number.isFinite(decoded.createdAt) ||
    !Number.isFinite(decoded.deadlineAt) ||
    !PHASES.has(decoded.phase as Phase)
  ) {
    throw new Error("kubernetes_record_invalid");
  }
  return decoded as RunRecord;
}

interface PodObservation {
  phase: Phase;
  result?: JobResult;
  /** Set when the pod must be deleted (with this grace) before the new phase is recorded. */
  deleteGraceSeconds?: number;
}

/** Slack for clock skew between the kubelet's finishedAt and the control plane's deadline. */
export const FINISHED_AT_SKEW_MS = 5_000;

/** Whether a worker's exit 0 happened on a live pod, not past the deadline, with a parseable finish time. */
function exitedCleanlyInTime(pod: V1Pod, finishedAt: Date | string | undefined, deadlineAt: number): boolean {
  if (pod.status?.reason === "DeadlineExceeded" || pod.metadata?.deletionTimestamp) return false;
  if (finishedAt === undefined || finishedAt === null) return false;
  const finished = new Date(finishedAt).getTime();
  return Number.isFinite(finished) && finished <= deadlineAt + FINISHED_AT_SKEW_MS;
}

/** A Claude run's tool runner that restarted or exited: its socket (and any in-flight command) is gone. */
function toolRunnerFailed(statuses: readonly V1ContainerStatus[] | undefined): boolean {
  const tool = statuses?.find((status) => status.name === TOOL_RUNNER_CONTAINER);
  return tool !== undefined && ((tool.restartCount ?? 0) > 0 || tool.state?.terminated !== undefined);
}

/**
 * The out-of-memory diagnostic for a pod whose tool runner or worker the kubelet killed for memory
 * (#326): the tool runner first, since a worker whose tool runner died fails for that reason.
 */
function outOfMemoryDiagnostic(pod: V1Pod): string | undefined {
  const killed = (status: V1ContainerStatus | undefined) =>
    status?.state?.terminated?.reason === "OOMKilled" || status?.lastState?.terminated?.reason === "OOMKilled";
  const tool = pod.status?.initContainerStatuses?.find((status) => status.name === TOOL_RUNNER_CONTAINER);
  if (killed(tool)) return OUT_OF_MEMORY_DIAGNOSTIC.toolRunner;
  const worker = pod.status?.containerStatuses?.find((status) => status.name === WORKER_CONTAINER);
  if (worker?.state?.terminated?.reason === "OOMKilled") return OUT_OF_MEMORY_DIAGNOSTIC.agent;
  return undefined;
}

/** Maps a pod read-back onto the next record state; `undefined` means "no change". Never called for terminal records. */
/** A setup job's main container is `setup-<name>` (kubernetes-isolation.ts setupContainerName, #589). */
const SETUP_CONTAINER_PREFIX = "setup-";
/** How much of a failed setup job's output reaches the operator log (redacted), and nothing beyond it. */
const SETUP_TAIL_LINES = 200;
const SETUP_TAIL_BYTES = 8 * 1024;

/** The pod's setup containers' statuses, in pod order. */
function setupStatuses(pod: V1Pod | undefined): V1ContainerStatus[] {
  return (pod?.status?.containerStatuses ?? []).filter((status) => status.name.startsWith(SETUP_CONTAINER_PREFIX));
}

/** A setup job's state for the run's readiness report: waiting, running, exited 0, exited otherwise. */
function observedSetupState(status: V1ContainerStatus): { state: "pending" | "probing" | "ready" | "failed" } & {
  reason?: "exited";
} {
  const terminated = status.state?.terminated;
  if (terminated) return terminated.exitCode === 0 ? { state: "ready" } : { state: "failed", reason: "exited" };
  return status.state?.running ? { state: "probing" } : { state: "pending" };
}

/**
 * Every catalog value in the pod's container environments (the services', the toolchain's and the
 * setup jobs' serviceEnv; never a Secret reference): what a setup job's output tail is redacted against.
 */
function podEnvironmentValues(pod: V1Pod | undefined): string[] {
  const containers = [...(pod?.spec?.initContainers ?? []), ...(pod?.spec?.containers ?? [])];
  return containers.flatMap((container) => (container.env ?? []).flatMap((env) => (env.value ? [env.value] : [])));
}

function observePod(
  pod: V1Pod | undefined,
  record: RunRecord,
  now: number,
  readyTimeoutMs: number,
): PodObservation | undefined {
  if (!pod) {
    if (record.phase === "provisioning" && now - record.createdAt < readyTimeoutMs) return undefined;
    return { phase: "lost", result: resultFor("lost") };
  }
  const worker = pod.status?.containerStatuses?.find((status) => status.name === WORKER_CONTAINER);
  const terminated = worker?.state?.terminated;
  // Exit 0 counts as success only if the worker finished on its own, before the deadline, on a live pod:
  // a SIGTERM from the kubelet's deadline or a pod deletion can be trapped by the untrusted worker and
  // turned into exit 0, and by then the keeper holding the result is gone too.
  if (terminated?.exitCode === 0 && exitedCleanlyInTime(pod, terminated.finishedAt, record.deadlineAt)) {
    return { phase: "succeeded", result: resultFor("succeeded") };
  }
  if (now >= record.deadlineAt || pod.status?.reason === "DeadlineExceeded") {
    return { phase: "failed", result: { exitCode: 124, reason: "timed_out" }, deleteGraceSeconds: STOP_GRACE_SECONDS };
  }
  // A setup job (#589) that exited non-zero, or that can never start (its image can't be pulled or
  // its container created): the agent must never start (its gate refuses too), so fail the run with
  // the job's own code and stop the pod. Checked after the deadline, so a job the deadline or a pod
  // deletion killed (143, 137) reads as timed_out, not as a failed job.
  const failedSetup = setupStatuses(pod).find(
    (status) =>
      (status.state?.terminated !== undefined && status.state.terminated.exitCode !== 0) ||
      FATAL_WAITING_REASONS.has(status.state?.waiting?.reason ?? ""),
  );
  if (failedSetup) {
    return {
      phase: "failed",
      result: {
        exitCode: Math.max(1, failedSetup.state?.terminated?.exitCode ?? 1),
        reason: "failed",
        diagnostic: `coding_setup_failed:${failedSetup.name.slice(SETUP_CONTAINER_PREFIX.length)}`,
      },
      deleteGraceSeconds: STOP_GRACE_SECONDS,
    };
  }
  // Docker's worker_tool_runner_failed, for the same reason: without its tool runner a Claude worker
  // can only stall until the deadline. Checked only while the worker still runs, so a clean finish
  // (checked above) or the pod's own teardown never reads as a tool-runner failure.
  if (!terminated && toolRunnerFailed(pod.status?.initContainerStatuses)) {
    const outOfMemory = outOfMemoryDiagnostic(pod);
    return {
      phase: "failed",
      result: {
        exitCode: outOfMemory ? 137 : 1,
        reason: "failed",
        diagnostic: outOfMemory ?? "worker_tool_runner_failed",
      },
      deleteGraceSeconds: STOP_GRACE_SECONDS,
    };
  }
  if (terminated) {
    // An exit 0 that failed the guard above (pod being deleted, no usable finish time) is not a success.
    if (terminated.exitCode === 0) return { phase: "failed", result: resultFor("failed") };
    const outOfMemory = outOfMemoryDiagnostic(pod);
    return {
      phase: "failed",
      result: {
        exitCode: terminated.reason === "OOMKilled" ? 137 : Math.max(1, terminated.exitCode ?? 1),
        reason: "failed",
        ...(outOfMemory ? { diagnostic: outOfMemory } : {}),
      },
    };
  }
  if (pod.status?.phase === "Failed") return { phase: "failed", result: resultFor("failed") };
  // Nothing to record: a provisioning record is promoted only by the launch that owns it (after the
  // gate opens), and refresh() never calls this for a terminal one, so the phase is already right.
  return undefined;
}

/** Collects at most `limit` bytes; anything more only sets `exceeded`. */
class BoundedCollector extends Writable {
  private readonly chunks: Buffer[] = [];
  private bytes = 0;
  exceeded = false;

  constructor(private readonly limit: number) {
    super();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) this.exceeded = true;
    else this.chunks.push(chunk);
    callback();
  }

  text(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

/** Writes at most `limit` bytes, as raw Buffers, to an open file; anything more only sets `exceeded`. */
class BoundedFileSink extends Writable {
  private bytes = 0;
  exceeded = false;

  constructor(
    private readonly file: FileHandle,
    private readonly limit: number,
  ) {
    super();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    this.bytes += chunk.length;
    if (this.bytes > this.limit) {
      this.exceeded = true;
      callback();
      return;
    }
    this.file.write(chunk).then(() => callback(), callback);
  }
}

/** The bundle read's exit code when there is no bundle to take (none, a symlink, or not a regular file). */
const RESULT_BUNDLE_ABSENT_EXIT = 3;

/**
 * Run by the keeper's own `node` (every worker image ships it) as `node -e <script> <gitDir> <limit>`:
 * streams `<gitDir>/wardby-result.bundle` to stdout, at most limit+1 bytes so the caller can tell an
 * oversized one. The worker may have written anything there, so `<gitDir>` must be a real folder
 * (lstat) and the bundle is opened with O_NOFOLLOW (a symlink fails to open) and O_NONBLOCK (a FIFO
 * never blocks), then must be a regular file; otherwise it exits RESULT_BUNDLE_ABSENT_EXIT.
 */
const RESULT_BUNDLE_READ_SCRIPT = [
  'const fs = require("node:fs");',
  "const [gitDir, limitText] = process.argv.slice(1);",
  `const absent = () => process.exit(${RESULT_BUNDLE_ABSENT_EXIT});`,
  "let git;",
  "try { git = fs.lstatSync(gitDir); } catch { absent(); }",
  "if (!git.isDirectory()) absent();",
  "let fd;",
  "try {",
  `  fd = fs.openSync(gitDir + ${JSON.stringify(`/${RESULT_BUNDLE_FILE}`)}, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);`,
  "} catch { absent(); }",
  "if (!fs.fstatSync(fd).isFile()) absent();",
  'fs.createReadStream("", { fd, start: 0, end: Number(limitText) }).pipe(process.stdout);',
].join("\n");

/** Archives a trusted local directory with the host's `tar`, under a minimal environment. */
export function hostTarArchive(directory: string): { stream: Readable; done: Promise<number> } {
  const child = spawn("tar", ["-C", directory, "-cf", "-", "."], {
    shell: false,
    stdio: ["ignore", "pipe", "ignore"],
    // COPYFILE_DISABLE stops macOS tar from adding `._*` metadata entries.
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", COPYFILE_DISABLE: "1" },
  });
  // Take ownership of stdout immediately. A small tree archives in milliseconds, and when the child
  // exits Node resume()s (discards) any stdout pipe nobody has consumed yet — which would silently
  // drop the whole archive before the exec WebSocket connects. Piping into a PassThrough buffers it
  // (with backpressure on tar) until the exec attaches.
  const stream = new PassThrough();
  child.stdout.pipe(stream);
  child.stdout.once("error", (error) => stream.destroy(error));
  // Without a listener, an unhandled "error" event on a stream surfaces asynchronously as an
  // uncaughtException and crashes the process (not a synchronous throw) — and `destroy(error)`
  // above emits exactly that on `stream`. The failure is still observable through `done` (the
  // child's close/error handlers below) and through the exec/extract that reads `stream`.
  stream.on("error", () => undefined);
  const done = new Promise<number>((resolvePromise) => {
    child.once("error", () => resolvePromise(-1));
    child.once("close", (code) => resolvePromise(code ?? -1));
  });
  stream.once("close", () => {
    // A seed that fails destroys this stream; don't leave tar blocked on a full pipe.
    if (!stream.readableEnded && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  return { stream, done };
}

function errorWithCode(code: string, cause?: unknown): Error {
  return cause === undefined ? new Error(code) : new Error(code, { cause });
}

// ---------------------------------------------------------------------------

export class KubernetesJobLauncher implements WorkspaceJobLauncher {
  private readonly api: KubernetesApi;
  private readonly namespace: string;
  private readonly workspaceRoot: string;
  private readonly now: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly readyTimeoutMs: number;
  private readonly createArchive: (directory: string) => { stream: Readable; done: Promise<number> };
  private readonly warn: (message: string) => void;
  private readonly enforcementTimeoutMs: number;
  private readonly enforcementExecTimeoutMs: number;
  /** Timeout of one streak exec: ENFORCEMENT_BLOCKED_STREAK probes plus the gaps between them. */
  private readonly streakExecTimeoutMs: number;
  private preflightResult?: Promise<KubernetesClusterInfo>;
  private readonly power: Power;

  constructor(private readonly options: KubernetesJobLauncherOptions) {
    this.api = options.api;
    this.power = options.power ?? DISABLED_POWER;
    this.namespace = options.config.namespace;
    this.workspaceRoot = resolve(options.workspaceRoot);
    if (this.workspaceRoot === resolve("/")) throw new Error("kubernetes_launcher_path_invalid");
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms)));
    this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.enforcementExecTimeoutMs = options.enforcementExecTimeoutMs ?? DEFAULT_ENFORCEMENT_EXEC_TIMEOUT_MS;
    // One exec runs a whole streak: ENFORCEMENT_BLOCKED_STREAK probes, each within its own
    // per-probe budget, with ENFORCEMENT_POLL_MS between consecutive probes.
    this.streakExecTimeoutMs =
      this.enforcementExecTimeoutMs * ENFORCEMENT_BLOCKED_STREAK +
      ENFORCEMENT_POLL_MS * (ENFORCEMENT_BLOCKED_STREAK - 1);
    // Never less than one full streak exec's worst case: a longer configured per-probe budget that
    // left this unchanged could make the wall-clock bound expire inside the first slow streak exec,
    // leaving no room to retry a streak broken while the policy was still being programmed — which
    // would turn "the keeper is just slow" into an indistinguishable "the policy is not enforced"
    // false negative. At the defaults this raises DEFAULT_ENFORCEMENT_TIMEOUT_MS (30_000) to the
    // default streak exec timeout (10_000 * 3 + 500 * 2 = 31_000).
    this.enforcementTimeoutMs = Math.max(
      options.enforcementTimeoutMs ?? DEFAULT_ENFORCEMENT_TIMEOUT_MS,
      this.streakExecTimeoutMs,
    );
    this.createArchive = options.createArchive ?? hostTarArchive;
    this.warn = options.onWarning ?? ((message) => kubernetesLog.warn(message));
  }

  /**
   * Services run as native sidecars in the run pod (kubernetes-isolation.ts), for either provider:
   * Claude Code's tool runner is a sidecar in the same pod, so it reaches them on 127.0.0.1 too.
   */
  supportsServicesFor(provider: CodingProvider): boolean {
    return provider === "codex" || provider === "claude-code";
  }

  /**
   * Sidecars and a toolchain on any runtime class. A docker service (a rootless dockerd sidecar, kubernetes-isolation.ts
   * dockerServiceSidecar) only with the gVisor runtime class: its security context adds SETUID and
   * SETGID for newuidmap and keeps privilege escalation possible, and only gVisor keeps the node
   * outside what that daemon can reach. buildRunPod refuses it without gVisor too.
   */
  supportsServiceKind(kind: CodingServiceKind): boolean {
    return kind !== "docker" || this.options.config.runtimeClassName === GVISOR_RUNTIME_CLASS;
  }

  /**
   * Every per-run object name derives from the run id, so the handle is known before any cluster call.
   * The executor persists it first; a crash mid-launch then still has a handle to clean up with (the
   * launcher itself has no `list` permission and so can never rediscover stray objects).
   */
  plannedHandle(spec: JobSpec): JobHandle | undefined {
    try {
      validateKubernetesSpec(spec);
      return { backend: BACKEND, id: `${this.namespace}/${kubernetesRunNames(spec.runId).token}` };
    } catch {
      // An invalid spec has no handle; launch() rejects with the real reason.
      return undefined;
    }
  }

  /**
   * Whether this spec's pod fits the free room in the namespace's ResourceQuota
   * (KubernetesJobConfig.resourceQuota), counted from the same pod `launch` would create. Any
   * doubt (no quota configured, unreadable, unparseable, a spec the pod builder rejects) answers
   * yes, so the launch and the API server stay the authority.
   */
  async hasCapacityFor(spec: JobSpec): Promise<boolean> {
    const quotaName = this.options.config.resourceQuota;
    if (!quotaName) return true;
    let quota: V1ResourceQuota | undefined;
    try {
      quota = await this.api.readResourceQuota(this.namespace, quotaName);
    } catch {
      this.warnOnce("kubernetes_resource_quota_unreadable: capacity is not checked before launch");
      return true;
    }
    if (!quota) {
      this.warnOnce(`kubernetes_resource_quota_missing: ${quotaName}; capacity is not checked before launch`);
      return true;
    }
    let usage: PodQuotaUsage;
    try {
      const { runtimeClassName, priorityClassName, platform } = this.options.config;
      // The proxy address only fills a hosts entry; it doesn't change what the pod requests.
      const pod = buildRunPod(spec, {
        namespace: this.namespace,
        proxyIp: QUOTA_PROBE_PROXY_IP,
        runtimeClassName,
        priorityClassName,
        platform,
      });
      usage = podQuotaUsage(pod);
    } catch {
      return true;
    }
    return quotaShortfall(quota, usage) === null;
  }

  private readonly warnedOnce = new Set<string>();
  /** The last setup-job state reported per `<runId>/<name>`, so each change is reported once (#589). */
  private readonly setupReported = new Map<string, string>();

  private warnOnce(message: string): void {
    if (this.warnedOnce.has(message)) return;
    this.warnedOnce.add(message);
    this.warn(message);
  }

  /**
   * Wakes what the run needs before anything is created: the coding proxy always, and the native
   * gateway too for a run with MCP tools (its MCP calls go proxy -> gateway; without a gateway the
   * worker would start with its MCP tools missing). Both wake at once, so a cold start waits for
   * the slower of the two, not their sum. A gateway that does not wake fails the launch with
   * coding_mcp_gateway_unavailable; the proxy's own wake error is reported first.
   */
  private async wakeForRun(spec: JobSpec): Promise<void> {
    const opts = { timeoutMs: wakeTimeoutMs(this.readyTimeoutMs), runId: spec.runId };
    const [proxy, gateway] = await Promise.allSettled([
      this.power.ensureAwake("proxy", opts),
      spec.mcpTools ? this.power.ensureAwake("gateway", opts) : Promise.resolve(),
    ]);
    if (proxy.status === "rejected") throw proxy.reason;
    if (gateway.status === "rejected") {
      throw new Error(
        `${CODING_MCP_GATEWAY_UNAVAILABLE}: the native gateway, which serves this run's MCP tools, did not wake.`,
        { cause: gateway.reason },
      );
    }
  }

  async launch(spec: JobSpec): Promise<JobHandle> {
    try {
      validateKubernetesSpec(spec);
      // Before any side effect: every extra's files must be in this run's own repos/<name>.
      for (const r of spec.repositories ?? []) this.repositoryHostPath(spec.runId, r);
    } catch (error) {
      // The thrown error already carries the real reason (e.g.
      // "kubernetes_isolation_unsupported:image-not-registry-digest") and is rethrown unchanged;
      // this only makes that reason visible to an operator watching logs before the caller (which
      // may only surface the top-level error code) does anything with it. Nothing here is derived
      // from spec content beyond that fixed reason tag — no image reference, no limit value.
      if (error instanceof Error) this.warn(`kubernetes_spec_rejected: ${error.message}`);
      throw error;
    }
    // Low-power mode: the proxy may be scaled to zero; wake it before the preflight reads it. Guarded
    // (not just a no-op await) so mode off keeps launch() joining an in-flight warm-up synchronously.
    if (this.power.enabled) await this.wakeForRun(spec);
    await this.runPreflight();
    const names = kubernetesRunNames(spec.runId);
    const handle: JobHandle = { backend: BACKEND, id: `${this.namespace}/${names.token}` };
    const specHash = stableSpecHash(spec);
    const existing = await this.readRecord(names);
    if (existing && !this.isRequeued(existing, specHash)) {
      return this.existingLaunch(existing.record, specHash, handle);
    }
    const createdAt = this.now();
    const record: RunRecord = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      runId: spec.runId,
      specHash,
      diskMb: spec.limits.diskMb,
      createdAt,
      deadlineAt: createdAt + spec.timeoutSec * 1000,
      phase: "provisioning",
      collectExclude: spec.collectExclude ?? collectExclusions([]),
      ...(spec.repositories?.some((r) => r.access === "write")
        ? { writableRepositories: spec.repositories.filter((r) => r.access === "write").map((r) => r.name) }
        : {}),
    };
    if (existing) {
      // Replaces the requeued record; a conflict means another replica got there first.
      try {
        await this.api.replaceConfigMap(
          this.namespace,
          names.record,
          this.recordConfigMap(names, record, existing.resourceVersion),
        );
      } catch (error) {
        if (!(error instanceof KubernetesConflictError)) throw error;
        const raced = await this.readRecord(names);
        if (!raced) throw error;
        if (!this.isRequeued(raced, specHash)) return this.existingLaunch(raced.record, specHash, handle);
        // Requeued again by the other replica (its attempt was refused too): start over from that record.
        return this.launch(spec);
      }
    } else {
      try {
        // The record is the idempotency fence before any other cluster side effect. A quota refusing
        // this create itself (a count/configmaps quota) is not a capacity refusal: it fails the run.
        await this.api.createConfigMap(this.namespace, this.recordConfigMap(names, record));
      } catch (error) {
        if (!(error instanceof KubernetesAlreadyExistsError)) throw error;
        const raced = await this.readRecord(names);
        if (!raced) throw error;
        if (!this.isRequeued(raced, specHash)) return this.existingLaunch(raced.record, specHash, handle);
        // Another replica requeued it between our read and create: start over from the requeued record.
        return this.launch(spec);
      }
    }
    try {
      await this.provision(spec, names, record);
    } catch (error) {
      if (error instanceof KubernetesQuotaExceededError) {
        // Capacity, not failure: leave a record a later launch() provisions afresh.
        await this.updateRecord(names, () => ({ phase: "requeued" })).catch(() => undefined);
        await this.cleanupRun(names, 0);
        this.hintQuotaUnconfigured(error.quotaName);
        throw new JobCapacityError("kubernetes_quota_exceeded: the namespace ResourceQuota has no room for this run", {
          cause: error,
        });
      }
      // Record the failure before deleting the pod, so a replica that observes "no pod" in between
      // can't record `lost` first and have this more specific outcome dropped.
      await this.updateRecord(names, () => ({
        phase: "failed",
        result: { exitCode: 1, reason: "failed", diagnostic: "kubernetes_provisioning_failed" },
      })).catch(() => undefined);
      await this.cleanupRun(names, 0);
      throw error;
    }
    return structuredClone(handle);
  }

  async status(handle: JobHandle): Promise<JobStatus> {
    const names = this.namesFor(handle);
    const found = names && (await this.readRecord(names));
    if (!names || !found) throw new Error("job_not_found");
    if (found.record.phase === "removed") throw new Error("job_removed");
    return structuredClone(statusFor(await this.refresh(names, found.record)));
  }

  async collect(handle: JobHandle): Promise<JobResult> {
    const names = this.namesFor(handle);
    const found = names && (await this.readRecord(names));
    if (!names || !found) throw new Error("job_not_found");
    if (found.record.phase === "removed") throw new Error("job_removed");
    const record = await this.refresh(names, found.record);
    if (!isTerminal(record.phase)) throw new Error("job_not_terminal");
    const phase = record.phase as ResultPhase;
    let result = record.result ?? resultFor(phase);
    if (phase === "failed" && readsWorkerDiagnostic(result.diagnostic)) {
      const diagnostic = await this.readWorkerDiagnostic(names);
      if (diagnostic) result = { ...result, ...diagnostic };
    }
    if (phase === "succeeded" && !result.resultArtifact) {
      result = { ...result, resultArtifact: await this.readResultArtifact(names, record.runId) };
    }
    if (JSON.stringify(result) !== JSON.stringify(record.result)) {
      const stored = result;
      const updated = await this.updateRecord(names, (current) =>
        current.phase === phase ? { phase, result: stored } : undefined,
      );
      if (updated.phase === "removed") throw new Error("job_removed");
    }
    return structuredClone(result);
  }

  async materializeWorkspace(
    handle: JobHandle,
    destination: string,
    name?: string,
    options: MaterializeWorkspaceOptions = {},
  ): Promise<MaterializedWorkspace> {
    const names = this.namesFor(handle);
    const found = names && (await this.readRecord(names));
    if (!names || !found) throw new Error("job_not_found");
    const record = await this.refresh(names, found.record);
    if (record.phase !== "succeeded") throw new Error("job_not_succeeded");
    let expected: string | undefined;
    let source = WORKSPACE_STORAGE;
    if (name === undefined) {
      expected = resolve(this.workspaceRoot, record.runId, "workspace");
    } else {
      // Only a writable extra of the launched spec is ever collected; a read one never leaves the pod.
      if (!record.writableRepositories?.includes(name)) throw new Error("kubernetes_workspace_destination_invalid");
      expected = expectedRepositoryHostPath(this.workspaceRoot, record.runId, name);
      source = `${STORAGE_ROOT}/repos/${name}`;
    }
    if (!expected || resolve(destination) !== expected || !expected.startsWith(`${this.workspaceRoot}${sep}`)) {
      throw new Error("kubernetes_workspace_destination_invalid");
    }
    const target = expected;
    const maxBytes = record.diskMb * 1024 * 1024;
    const gitHistory = options.gitHistory && {
      ...options.gitHistory,
      // A bundle never exceeds the run's disk, whatever the configured limit.
      maxBundleBytes: Math.min(options.gitHistory.maxBundleBytes, maxBytes),
    };
    if (gitHistory && (!Number.isSafeInteger(gitHistory.maxBundleBytes) || gitHistory.maxBundleBytes <= 0)) {
      throw new Error("job_result_bundle_limit_invalid");
    }
    let bundle = false;
    try {
      await replaceDirectoryFromStaging(
        target,
        maxBytes,
        "kubernetes_workspace_destination_invalid",
        async (staging) => {
          await this.extractWorkspace(
            names,
            source,
            staging,
            maxBytes,
            this.transferBudgetMs(record),
            // Names are always the current built-in list; only the paths come from the record.
            normalizeCollectExclusions(record.collectExclude?.paths),
            // A history run's root .git never leaves the pod; only its bundle does, read on its own below.
            gitHistory !== undefined,
          );
          if (gitHistory)
            bundle = await this.readResultBundle(names, source, gitHistory, this.transferBudgetMs(record));
        },
      );
    } catch (error) {
      // A workspace that was not collected leaves no bundle behind either.
      if (bundle && gitHistory) await rm(gitHistory.bundleDestination, { force: true });
      throw error;
    }
    return { bundle };
  }

  /**
   * Streams `<source>/.git/wardby-result.bundle` from the keeper to `bundleDestination` with one
   * bounded exec (RESULT_BUNDLE_READ_SCRIPT). The exec's stdout carries raw Buffers, written as they
   * come, never decoded. False when there is no regular-file bundle; `vcs_result_bundle_too_large`
   * past `maxBundleBytes`. Leaves no file behind unless it returns true.
   */
  private async readResultBundle(
    names: RunNames,
    source: string,
    gitHistory: NonNullable<MaterializeWorkspaceOptions["gitHistory"]>,
    timeoutMs: number,
  ): Promise<boolean> {
    const { bundleDestination, maxBundleBytes } = gitHistory;
    const file = await open(bundleDestination, "w", 0o600);
    const sink = new BoundedFileSink(file, maxBundleBytes);
    let exitCode: number;
    try {
      try {
        exitCode = await this.api.exec(
          this.namespace,
          names.pod,
          KEEPER_CONTAINER,
          ["node", "-e", RESULT_BUNDLE_READ_SCRIPT, `${source}/.git`, String(maxBundleBytes)],
          { stdout: sink, timeoutMs },
        );
        if (!sink.writableEnded) sink.end();
        await finished(sink);
      } catch (error) {
        sink.destroy();
        throw errorWithCode("kubernetes_result_bundle_read_failed", error);
      } finally {
        await file.close();
      }
      if (exitCode === RESULT_BUNDLE_ABSENT_EXIT) {
        await rm(bundleDestination, { force: true });
        return false;
      }
      if (exitCode !== 0) throw new Error("kubernetes_result_bundle_read_failed");
      if (sink.exceeded) throw new Error("vcs_result_bundle_too_large");
      return true;
    } catch (error) {
      await rm(bundleDestination, { force: true });
      throw error;
    }
  }

  async stop(handle: JobHandle, _reason?: string): Promise<void> {
    const names = this.namesFor(handle);
    const found = names && (await this.readRecord(names));
    if (!names || !found || isTerminal(found.record.phase)) return;
    await this.api.deletePod(this.namespace, names.pod, STOP_GRACE_SECONDS);
    await this.updateRecord(names, () => ({ phase: "stopped", result: resultFor("stopped") }));
  }

  async remove(handle: JobHandle): Promise<void> {
    const names = this.namesFor(handle);
    const found = names && (await this.readRecord(names));
    if (!names || !found || found.record.phase === "removed") return;
    const record = await this.refresh(names, found.record);
    if (!isTerminal(record.phase)) throw new Error("job_not_terminal");
    await this.api.deletePod(this.namespace, names.pod, 0);
    await this.api.deleteNetworkPolicy(this.namespace, names.policy);
    await this.api.deleteSecret(this.namespace, names.secret);
    // The record stays as a tombstone so the run is never relaunched.
    await this.updateRecord(names, () => ({ phase: "removed" }));
  }

  // -------------------------------------------------------------------------
  // Launch

  /**
   * Low-power mode: whether the proxy is scaled to zero. A failed check is logged by code only (the
   * leading reason code, else the error's class name -- never the raw message, which could carry
   * cluster detail) and counts as awake, so warm-up runs the preflight as it would without the mode.
   */
  private async proxyAsleep(): Promise<boolean> {
    try {
      return await this.power.isAsleep("proxy");
    } catch (error) {
      const code =
        (error instanceof Error && /^[a-z][a-z0-9_]*(?=:)/.exec(error.message)?.[0]) ||
        (error instanceof Error ? error.name : "unknown");
      this.warn(`kubernetes_preflight_power_check_failed: ${code}`);
      return false;
    }
  }

  /**
   * Starts the memoized cluster preflight (`runPreflight`) right away, instead of waiting for the
   * first `launch()`, so a long-running server process's own start-up pays the preflight's cost (a
   * canary pod on `kind`: ~20s) rather than that process's first coding run. Never throws: it only
   * reports the outcome (an info line on success, a warning naming the failure code otherwise) so
   * an operator sees a misconfigured cluster at boot. Any `launch()` already awaiting this same
   * attempt (concurrent with this call) still fails exactly as it does today when the preflight
   * failed — it shares the same rejected promise. But unlike a preflight `launch()` starts on its
   * own, a start-up failure here is **not** left stuck memoized: a transient cluster problem at
   * process start must not fail every coding run until restart, so the failed attempt is cleared
   * (only if nothing has already started a newer one — compared by identity, never by state) and
   * the *next* `launch()` runs the preflight fresh. A successful warm-up stays memoized as always.
   * In low-power mode, while the proxy is asleep, warm-up is skipped (the memo stays unset) rather
   * than waking the proxy only for the preflight; the first `launch()` wakes it and runs the preflight.
   */
  async warmUp(): Promise<void> {
    if (this.power.enabled && (await this.proxyAsleep())) {
      kubernetesLog.info(
        "kubernetes_preflight_deferred: proxy asleep (low-power mode); the first coding run runs the preflight",
      );
      return;
    }
    const attempt = this.runPreflight();
    try {
      await attempt;
      kubernetesLog.info("kubernetes_preflight_warm_up_succeeded: cluster preflight passed at start-up");
    } catch (error) {
      // Only clear the memo if it still holds this exact attempt: a concurrent launch() or warmUp()
      // may have already seen this same rejection and started a fresh one (which must survive), and
      // nothing else could have replaced this attempt with anything but a newer one, since
      // runPreflight() never overwrites an already-set, still-pending-or-resolved promise.
      if (this.preflightResult === attempt) this.preflightResult = undefined;
      // Same code-only convention as every other failure this launcher logs (e.g. launch()'s
      // kubernetes_spec_rejected above): the error's own message is the fixed reason code set by
      // runPreflight's errorWithCode (KUBERNETES_ISOLATION_ERROR) — never the raw cause, which could
      // carry cluster detail.
      const code = error instanceof Error ? error.message : String(error);
      this.warn(`kubernetes_preflight_warm_up_failed: ${code}`);
    }
  }

  /**
   * Memoized: the preflight (or, without one, a single proxy-witness read) runs once per launcher —
   * including its failure, which stays memoized and fails every subsequent `launch()` immediately,
   * for a preflight `launch()` itself started (there was no `warmUp()`, or `warmUp()`'s own failed
   * attempt was already cleared). `warmUp()` is the one caller that clears a failed attempt instead
   * of leaving it stuck; see its own doc comment.
   */
  private runPreflight(): Promise<KubernetesClusterInfo> {
    this.preflightResult ??= (async () => {
      try {
        const provided = (await this.options.preflight?.())?.proxyIp;
        if (provided !== undefined) {
          if (isIP(provided) === 0) throw new Error("kubernetes_proxy_unavailable");
          return { proxyIp: provided };
        }
        const witness = await readProxyWitness(this.api, this.namespace, this.options.config.proxyService);
        return { proxyIp: witness.clusterIp };
      } catch (error) {
        throw errorWithCode(KUBERNETES_ISOLATION_ERROR, error);
      }
    })();
    return this.preflightResult;
  }

  /**
   * Waits until the run's NetworkPolicy is enforced on this pod: the keeper (same network namespace
   * as the worker) must, on ENFORCEMENT_BLOCKED_STREAK consecutive probes 500 ms apart, reach the
   * proxy on CODING_PROXY_PORT and fail to reach it on CODING_PROXY_DENY_PORT. Anything else resets
   * the streak; the wall-clock bound still applies.
   *
   * The whole streak runs in ONE keeper exec (`enforcementStreakScript`), so exec and interpreter
   * start-up is paid once per streak rather than once per probe. That exec exits 0 only after the
   * full streak was proven; otherwise it stops at the first non-proven probe and exits with that
   * probe's code. Any non-zero exit is a broken streak: if the bound has been reached it is the
   * verdict, else the launcher waits ENFORCEMENT_POLL_MS and starts a fresh streak from zero. The
   * exec is bounded by `streakExecTimeoutMs` (the per-probe budget times the streak, plus the gaps);
   * an exec that times out or fails throws, failing the launch exactly as a failed probe exec did.
   *
   * "Fail to reach" means the connect *timed out* — the packet was dropped. A refusal (RST) is not
   * a denial: it proves the SYN reached the destination host, so the deny port is merely unserved
   * and witnesses nothing. That is its own verdict, below.
   *
   * The verdict at the bound is taken from the *last* probe, not from whether any probe was ever
   * unavailable: an early blip while the pod's networking came up must not send an operator looking
   * at the proxy when the real problem is an unenforced policy. The three non-proven outcomes stay
   * distinct because they send an operator to three different places: the CNI, the proxy pod, and
   * the deny listener.
   *
   * `stage` only changes which error codes a bound produces (see `EnforcementStage`); the probe
   * machinery itself — the script, the streak, the poll interval, the wall-clock bound — is identical
   * for the initial proof and for `provision`'s later re-confirmation immediately before the marker
   * write. That re-confirmation deliberately requires the same full `ENFORCEMENT_BLOCKED_STREAK`
   * consecutive proven probes, not a single one-shot probe: seeding (the window it's guarding) can run
   * for real hours, so the few hundred extra milliseconds a streak costs in the common, still-enforced
   * case is negligible, while a single probe could pass on a lucky sample the same way one dropped SYN
   * must not open the gate at the initial proof either.
   */
  private async waitForPolicyEnforcement(
    names: RunNames,
    proxyIp: string,
    stage: EnforcementStage = "initial",
  ): Promise<void> {
    const command = ["node", "-e", enforcementStreakScript(proxyIp, ENFORCEMENT_BLOCKED_STREAK, ENFORCEMENT_POLL_MS)];
    const started = this.now();
    for (;;) {
      // `exitCode` is this attempt's streak, which stops at (and exits with) its first non-proven
      // probe, and the bound below is only ever reached from here — so the verdict is always the
      // *last* probe's, never a remembered earlier one.
      const exitCode = await this.api.exec(this.namespace, names.pod, KEEPER_CONTAINER, command, {
        timeoutMs: this.streakExecTimeoutMs,
      });
      if (exitCode === ENFORCEMENT_PROBE_PROVEN) return;
      if (this.now() - started >= this.enforcementTimeoutMs) {
        throw enforcementVerdict(exitCode, proxyIp, stage);
      }
      await this.sleep(ENFORCEMENT_POLL_MS);
    }
  }

  /** True when `found` is a requeued record for this spec, which launch() replaces with a fresh one. */
  private isRequeued(found: { record: RunRecord }, specHash: string): boolean {
    if (found.record.phase !== "requeued") return false;
    if (found.record.specHash !== specHash) throw new Error("job_spec_conflict");
    return true;
  }

  /** Tells the operator once that a quota refused a pod while no quota is configured for the pre-launch check. */
  private hintQuotaUnconfigured(refusedQuota: string | undefined): void {
    if (this.options.config.resourceQuota) return;
    const name = refusedQuota !== undefined && DNS_1123_NAME.test(refusedQuota) ? refusedQuota : undefined;
    this.warnOnce(
      `kubernetes_resource_quota_unconfigured: a pod was refused by ${name ? `ResourceQuota ${name}` : "a ResourceQuota"}; ` +
        `set KUBERNETES_RESOURCE_QUOTA=${name ?? "<name>"} and grant the launcher get on that ResourceQuota so runs wait before they start`,
    );
  }

  private existingLaunch(record: RunRecord, specHash: string, handle: JobHandle): JobHandle {
    if (record.specHash !== specHash) throw new Error("job_spec_conflict");
    // A still-`provisioning` record is not re-provisioned: another replica may legitimately be mid-launch.
    // If that launch crashed instead, the run is left to the deadline — its pod never opens the gate and
    // is bounded by timeoutSec + POD_DEADLINE_GRACE_SECONDS — and observation then records it timed out or lost.
    return structuredClone(handle);
  }

  private async provision(spec: JobSpec, names: RunNames, record: RunRecord): Promise<void> {
    const { runtimeClassName, priorityClassName, proxyService, platform } = this.options.config;
    if (!runtimeClassName) {
      this.warn(
        "kubernetes_runtime_class_unset: no runtime class configured; coding pods run without gVisor (development clusters only)",
      );
    }
    const capability = await this.options.resolveCapability(spec.runId);
    if (!CAPABILITY.test(capability)) throw new Error("kubernetes_capability_invalid");
    const mcpToken = spec.mcpTools ? await this.options.resolveMcpToken?.(spec.runId) : undefined;
    if (spec.mcpTools && !isMcpToken(mcpToken)) {
      throw new Error("kubernetes_mcp_token_invalid");
    }
    // Re-read (not just the ClusterIP): the gate below reads "deny port unreachable" as evidence,
    // which is only meaningful against a Service that actually exposes it with a ready backend.
    const witness = await readProxyWitness(this.api, this.namespace, proxyService);
    const proxyIp = witness.clusterIp;

    const pod = buildRunPod(spec, {
      namespace: this.namespace,
      proxyIp,
      runtimeClassName,
      priorityClassName,
      platform,
    });
    const policy = buildRunNetworkPolicy(spec, this.namespace);
    const toolSetup = spec.provider === "claude-code" ? claudeToolSetup(spec, capability) : undefined;
    await this.createIfMissing(() =>
      this.api.createSecret(
        this.namespace,
        buildCapabilitySecret(spec, this.namespace, capability, toolSetup, mcpToken),
      ),
    );
    await this.createIfMissing(() => this.api.createNetworkPolicy(this.namespace, policy));
    await this.createIfMissing(() => this.api.createPod(this.namespace, pod));
    await this.waitForKeeper(
      names,
      spec.runId,
      // The sidecars, toolchain and docker service: a setup job (#589) is not a sidecar, so there is none to wait for.
      runningServices(spec.services ?? []).map((service) => service.name),
      spec.provider === "claude-code",
    );

    const [actualPod, actualPolicy] = await Promise.all([
      this.api.readPod(this.namespace, names.pod),
      this.api.readNetworkPolicy(this.namespace, names.policy),
    ]);
    if (!actualPod || !actualPolicy) throw new Error(KUBERNETES_ISOLATION_ERROR);
    assertRunPodMatches(actualPod, pod, platform);
    assertRunNetworkPolicyMatches(actualPolicy, policy);
    await this.waitForPolicyEnforcement(names, proxyIp);

    const budget = this.transferBudgetMs(record);
    await this.seedDirectory(names, this.runWorkspace(spec.runId), WORKSPACE_STORAGE, budget);
    // Each extra from the VCS's prepared folder (the spec's hostPath), into the repos/<name> storage-init made.
    for (const r of spec.repositories ?? []) {
      await this.seedDirectory(
        names,
        this.repositoryHostPath(spec.runId, r),
        `${STORAGE_ROOT}/repos/${r.name}`,
        budget,
      );
    }
    await this.seedInput(names, spec.inputArtifact, budget);
    // Never open the gate for a run that was stopped (or otherwise finished) while it was being seeded.
    const current = await this.readRecord(names);
    if (!current || isTerminal(current.record.phase)) throw new Error("kubernetes_launch_superseded");
    // Re-confirm enforcement one last time, with nothing else awaited between this and the marker
    // write below: seeding above ran for real wall-clock time (bounded only by the run's own
    // timeoutSec), and nothing since the initial proof re-checked anything. A NetworkPolicy landing
    // in that window — GitOps drift, a stale re-apply, an unrelated future feature, anything else
    // with NetworkPolicy write access in this namespace — would otherwise silently reopen this pod's
    // egress at the exact moment the untrusted worker is released into it, and this launch would have
    // no way to notice. Re-attesting the run's own NetworkPolicy object cannot catch this (policies
    // are additive: a second policy under a different name is invisible to a comparison against the
    // object this launch built); only re-probing the pod's actual, observed egress can.
    await this.waitForPolicyEnforcement(names, proxyIp, "pre_marker");
    const marker = await this.api.exec(
      this.namespace,
      names.pod,
      KEEPER_CONTAINER,
      ["node", "-e", `require("node:fs").writeFileSync(${JSON.stringify(KEEPER_SEEDED_MARKER)}, "")`],
      { timeoutMs: SHORT_EXEC_TIMEOUT_MS },
    );
    if (marker !== 0) throw new Error("kubernetes_seed_failed");
    const updated = await this.updateRecord(names, () => ({ phase: "active" }));
    // Another replica may have stopped the run mid-launch; don't leave its pod running.
    if (updated.phase !== "active") await this.api.deletePod(this.namespace, names.pod, 0).catch(() => undefined);
  }

  private async createIfMissing(create: () => Promise<unknown>): Promise<void> {
    try {
      await create();
    } catch (error) {
      if (!(error instanceof KubernetesAlreadyExistsError)) throw error;
    }
  }

  private async waitForKeeper(
    names: RunNames,
    runId: string,
    serviceNames: readonly string[],
    toolRunner = false,
  ): Promise<void> {
    const started = this.now();
    const reported = new Map<string, string>();
    const report = async (name: string, observed: { state: ServiceState; reason?: ServiceFailureReason }) => {
      const key = `${observed.state}:${observed.reason ?? ""}`;
      if (reported.get(name) === key) return;
      reported.set(name, key);
      await reportServiceState(this.options.onServiceState, { runId, name, ...observed });
    };
    for (;;) {
      const pod = await this.api.readPod(this.namespace, names.pod);
      if (!pod || pod.status?.phase === "Failed") throw new Error("kubernetes_pod_start_failed");
      const statuses = pod.status?.containerStatuses ?? [];
      const initStatuses = pod.status?.initContainerStatuses ?? [];
      const sidecar = (name: string) => initStatuses.find((status) => status.name === serviceContainerName(name));
      for (const name of serviceNames) await report(name, observedServiceState(sidecar(name)));
      // A service sidecar that restarted (its startup probe gave up), can't be pulled or created, or
      // exited will never let the keeper start. Name the service rather than a generic start failure.
      const failedService = serviceNames.find((name) => {
        const status = sidecar(name);
        return (
          status !== undefined &&
          ((status.restartCount ?? 0) > 0 ||
            FATAL_WAITING_REASONS.has(status.state?.waiting?.reason ?? "") ||
            status.state?.terminated !== undefined)
        );
      });
      if (failedService !== undefined) throw serviceUnreadyError(failedService);
      const toolStatus = initStatuses.find((status) => status.name === TOOL_RUNNER_CONTAINER);
      if (
        toolRunner &&
        (toolRunnerFailed(initStatuses) || FATAL_WAITING_REASONS.has(toolStatus?.state?.waiting?.reason ?? ""))
      ) {
        throw new Error("kubernetes_tool_runner_failed");
      }
      const keeper = statuses.find((status) => status.name === KEEPER_CONTAINER);
      if (
        [...initStatuses, ...statuses].some((status) =>
          FATAL_WAITING_REASONS.has(status.state?.waiting?.reason ?? ""),
        ) ||
        // A failed init container (kubectl's Init:Error) or a keeper that already exited can never become ready.
        initStatuses.some((status) => (status.state?.terminated?.exitCode ?? 0) !== 0) ||
        keeper?.state?.terminated !== undefined
      ) {
        throw new Error("kubernetes_pod_start_failed");
      }
      if (keeper?.ready === true) {
        // Native sidecars start in order before the keeper, so a ready keeper means every service started.
        for (const name of serviceNames) await report(name, { state: "ready" });
        return;
      }
      if (this.now() - started >= this.readyTimeoutMs) {
        if (toolRunner && toolStatus?.started !== true) {
          throw new Error("kubernetes_tool_runner_unready");
        }
        // At the bound, a service that never passed its startup probe (still pulling, still starting)
        // is why the keeper never started.
        const waiting = serviceNames.find((name) => sidecar(name)?.started !== true);
        if (waiting !== undefined) {
          await report(waiting, { state: "failed", reason: "timed_out" });
          throw serviceUnreadyError(waiting);
        }
        throw new Error("kubernetes_pod_start_timeout");
      }
      await this.sleep(READY_POLL_MS);
    }
  }

  /** A spec's extra repository host path, refused unless it is the run's own repos/<name>/workspace. */
  private repositoryHostPath(runId: string, entry: JobRepositoryMount): string {
    const expected = expectedRepositoryHostPath(this.workspaceRoot, runId, entry.name);
    if (!expected || resolve(entry.hostPath) !== expected) throw new Error("kubernetes_workspace_path_invalid");
    return expected;
  }

  private runWorkspace(runId: string): string {
    const workspace = resolve(this.workspaceRoot, runId, "workspace");
    if (!workspace.startsWith(`${this.workspaceRoot}${sep}`)) throw new Error("kubernetes_workspace_path_invalid");
    return workspace;
  }

  /** Streams a trusted local directory into `destination` inside the keeper. */
  private async seedDirectory(names: RunNames, directory: string, destination: string, timeoutMs: number) {
    const metadata = await lstat(directory);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error("kubernetes_seed_failed");
    const archive = this.createArchive(directory);
    const archived = archive.done;
    archived.catch(() => undefined);
    try {
      const extracted = await this.api.exec(
        this.namespace,
        names.pod,
        KEEPER_CONTAINER,
        ["tar", "-C", destination, "--no-same-owner", "--no-same-permissions", "-xf", "-"],
        { stdin: archive.stream, timeoutMs },
      );
      // On a failed extract, the archive is destroyed (in the catch) before anything waits on it,
      // so an archive nobody drains can't hang the launch.
      if (extracted !== 0) throw new Error("kubernetes_seed_failed");
      if ((await archived) !== 0) throw new Error("kubernetes_seed_failed");
    } catch (error) {
      archive.stream.destroy();
      if (error instanceof Error && error.message === "kubernetes_seed_failed") throw error;
      throw errorWithCode("kubernetes_seed_failed", error);
    }
  }

  private async seedInput(names: RunNames, inputArtifact: string, timeoutMs: number): Promise<void> {
    const staging = await mkdtemp(join(tmpdir(), "wardby-k8s-input-"));
    try {
      const source = await lstat(inputArtifact);
      if (!source.isFile() || source.size > MAX_CODING_INPUT_BYTES) {
        throw new Error("kubernetes_input_artifact_invalid");
      }
      const copy = join(staging, "input.json");
      await copyFile(inputArtifact, copy);
      // Re-check the copy: the source could have changed between lstat and copy.
      const copied = await lstat(copy);
      if (!copied.isFile() || copied.size > MAX_CODING_INPUT_BYTES) {
        throw new Error("kubernetes_input_artifact_invalid");
      }
      await this.seedDirectory(names, staging, INPUT_STORAGE, timeoutMs);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  private async cleanupRun(names: RunNames, podGraceSeconds: number): Promise<void> {
    await this.api.deletePod(this.namespace, names.pod, podGraceSeconds).catch(() => undefined);
    await this.api.deleteNetworkPolicy(this.namespace, names.policy).catch(() => undefined);
    await this.api.deleteSecret(this.namespace, names.secret).catch(() => undefined);
  }

  // -------------------------------------------------------------------------
  // Observation and collection

  /** Observes a non-terminal run against its pod and persists any transition; returns the stored record. */
  private async refresh(names: RunNames, record: RunRecord): Promise<RunRecord> {
    // A requeued run has no pod by design; observing it would record it lost.
    if (isTerminal(record.phase) || record.phase === "requeued") return record;
    const pod = await this.api.readPod(this.namespace, names.pod);
    await this.reportSetupJobs(record.runId, pod);
    const observed = observePod(pod, record, this.now(), this.readyTimeoutMs);
    if (!observed) return record;
    if (observed.result?.diagnostic?.startsWith("coding_setup_failed:")) {
      // Before the pod is deleted: its log goes with it.
      await this.logSetupFailure(names, pod, observed.result.diagnostic, observed.result.exitCode);
    }
    if (observed.deleteGraceSeconds !== undefined) {
      await this.api.deletePod(this.namespace, names.pod, observed.deleteGraceSeconds);
    }
    return this.updateRecord(names, () => ({ phase: observed.phase, result: observed.result }));
  }

  /** Each setup job's progress (#589) through the service-state reporter, once per change. */
  private async reportSetupJobs(runId: string, pod: V1Pod | undefined): Promise<void> {
    for (const status of setupStatuses(pod)) {
      const name = status.name.slice(SETUP_CONTAINER_PREFIX.length);
      const observed = observedSetupState(status);
      const key = `${runId}/${name}`;
      const value = `${observed.state}:${observed.reason ?? ""}`;
      if (this.setupReported.get(key) === value) continue;
      this.setupReported.set(key, value);
      if (observed.state === "pending") continue;
      await reportServiceState(this.options.onServiceState, { runId, name, ...observed });
    }
  }

  /**
   * A failed setup job's bounded output tail, for operators only (the operator-diagnostics exception
   * in CLAUDE.md's secrets rule): redacted by exact value against every catalog value in the pod's
   * container environments, and never on the run, the result or anything published.
   */
  private async logSetupFailure(
    names: RunNames,
    pod: V1Pod | undefined,
    diagnostic: string,
    exitCode: number,
  ): Promise<void> {
    const container = `${SETUP_CONTAINER_PREFIX}${diagnostic.slice("coding_setup_failed:".length)}`;
    let tail = "";
    try {
      // Read more than is kept, so a value straddling the start of what's kept is still redacted whole.
      tail = await this.api.readLogTail(this.namespace, names.pod, container, SETUP_TAIL_LINES, SETUP_TAIL_BYTES * 4);
    } catch {
      // Optional: the container's log may already be gone.
    }
    const whole = redactExactSecretValues(tail, withEscapedForms(podEnvironmentValues(pod)));
    const redacted = whole.length > SETUP_TAIL_BYTES ? whole.slice(-SETUP_TAIL_BYTES) : whole;
    this.warn(`${diagnostic} (exit ${exitCode}); its output tail, redacted:\n${redacted}`);
  }

  /** Reads only a fixed diagnostic code from a failed worker's bounded log tail; never keeps anything else. */
  private async readWorkerDiagnostic(names: RunNames): Promise<WorkerDiagnostic | undefined> {
    let raw: string;
    try {
      raw = await this.api.readLogTail(
        this.namespace,
        names.pod,
        WORKER_CONTAINER,
        DIAGNOSTIC_TAIL_LINES,
        DIAGNOSTIC_LIMIT_BYTES,
      );
    } catch {
      // Diagnostics are optional (the pod may already be gone after a timeout).
      return undefined;
    }
    for (const line of raw.split("\n").reverse()) {
      const diagnostic = parseWorkerDiagnosticLine(line);
      if (diagnostic) return diagnostic;
    }
    return undefined;
  }

  async readTranscript(handle: JobHandle, maxBytes: number): Promise<string | undefined> {
    return this.readOutputFile(handle, TRANSCRIPT_PATH, maxBytes, "transcript_too_large", true);
  }

  async readPlanFiles(handle: JobHandle, maxBytes: number): Promise<string | undefined> {
    return this.readOutputFile(handle, PLAN_FILES_PATH, maxBytes, "plan_files_too_large");
  }

  private async readOutputFile(
    handle: JobHandle,
    path: string,
    maxBytes: number,
    tooLarge: string,
    /** Throw (rather than return undefined) when the exec failed on a pod that is still there: the transcript chore retries. */
    retryable = false,
  ): Promise<string | undefined> {
    const names = this.namesFor(handle);
    const found = names && (await this.readRecord(names));
    if (!names || !found) return undefined;
    const collector = new BoundedCollector(maxBytes);
    let exitCode: number;
    try {
      exitCode = await this.api.exec(
        this.namespace,
        names.pod,
        KEEPER_CONTAINER,
        ["head", "-c", String(maxBytes + 1), path],
        { stdout: collector, timeoutMs: SHORT_EXEC_TIMEOUT_MS },
      );
      if (!collector.writableEnded) collector.end();
      await finished(collector);
    } catch (error) {
      collector.destroy();
      // A pod that is gone (a stopped or removed run) has nothing to collect. An exec that failed on a pod
      // that is still there (or a pod lookup that failed) is worth another try: it throws, so a caller that
      // retries (the coding run's release-job chore) does not remove the pod first. A readPod error propagates.
      if (found.record.phase === "removed" || !(await this.api.readPod(this.namespace, names.pod))) return undefined;
      if (!retryable) return undefined;
      throw errorWithCode("transcript_unreadable", error);
    }
    if (exitCode !== 0) return undefined;
    if (collector.exceeded) throw new Error(tooLarge);
    return collector.text();
  }

  private async readResultArtifact(names: RunNames, runId: string): Promise<string> {
    const collector = new BoundedCollector(MAX_CODING_ARTIFACT_BYTES);
    let raw: string;
    try {
      const exitCode = await this.api.exec(
        this.namespace,
        names.pod,
        KEEPER_CONTAINER,
        ["head", "-c", String(MAX_CODING_ARTIFACT_BYTES + 1), RESULT_PATH],
        { stdout: collector, timeoutMs: SHORT_EXEC_TIMEOUT_MS },
      );
      if (!collector.writableEnded) collector.end();
      await finished(collector);
      if (exitCode !== 0 || collector.exceeded) throw new Error("kubernetes_result_artifact_invalid");
      raw = collector.text();
    } catch (error) {
      collector.destroy();
      if (error instanceof Error && error.message === "kubernetes_result_artifact_invalid") throw error;
      throw errorWithCode("kubernetes_result_artifact_invalid", error);
    }
    let output: ReturnType<typeof parseCodingWorkerOutputJson>;
    try {
      output = parseCodingWorkerOutputJson(raw);
    } catch (error) {
      throw errorWithCode("kubernetes_result_artifact_invalid", error);
    }
    if (output.runId !== runId) throw new Error("kubernetes_result_run_mismatch");
    return JSON.stringify(output);
  }

  /**
   * Streams a keeper folder (`source`: the workspace, or a writable extra's repos/<name>) through the
   * strict extractor into `staging`.
   * The transfer is bounded by `timeoutMs` (see transferBudgetMs): on expiry the
   * extraction is aborted. On any failure the output stream this method created
   * is destroyed, since the exec's own timeout does not end it. Excluded dependency
   * and cache paths never leave the pod (see src/coding/collect-exclude.ts).
   */
  private async extractWorkspace(
    names: RunNames,
    source: string,
    staging: string,
    maxBytes: number,
    timeoutMs: number,
    exclusions: CollectExclusions,
    excludeRootGit = false,
  ) {
    const output = new PassThrough();
    // Errors are surfaced through the exec/extraction promises; never let a late destroy() crash the process.
    output.on("error", () => undefined);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref();
    const extraction = safeExtract(
      output,
      staging,
      { maxBytes, maxEntries: MAX_WORKSPACE_ENTRIES },
      {
        signal: controller.signal,
      },
    );
    const execution = this.api
      .exec(
        this.namespace,
        names.pod,
        KEEPER_CONTAINER,
        [
          "tar",
          "-C",
          source,
          ...tarExcludeArgs(exclusions),
          // Anchored: this drops the root .git only, never a nested one (which validation still refuses).
          ...(excludeRootGit ? ["--anchored", "--exclude=./.git"] : []),
          "-cf",
          "-",
          ".",
        ],
        { stdout: output, timeoutMs },
      )
      .then((exitCode) => {
        if (exitCode !== 0) throw new Error("kubernetes_workspace_archive_failed");
        if (!output.writableEnded) output.end();
      });
    // Unblock the extractor as soon as the exec fails, rather than waiting for the deadline.
    execution.catch((error: unknown) => output.destroy(error instanceof Error ? error : new Error(String(error))));
    try {
      await Promise.all([extraction, execution]);
    } catch (error) {
      controller.abort();
      output.destroy();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Time allowed for one workspace/input transfer: the run's full timeout
   * (deadlineAt - createdAt), measured from when the transfer starts. The
   * remaining run deadline is not used because collection legitimately
   * happens after a run has finished close to (or past) its deadline.
   */
  private transferBudgetMs(record: RunRecord): number {
    return Math.max(1000, record.deadlineAt - record.createdAt);
  }

  // -------------------------------------------------------------------------
  // Records

  private namesFor(handle: JobHandle): RunNames | undefined {
    if (handle.backend !== BACKEND || typeof handle.id !== "string") return undefined;
    const [namespace, token, ...rest] = handle.id.split("/");
    if (rest.length > 0 || namespace !== this.namespace || !token || !TOKEN.test(token)) return undefined;
    return kubernetesRunNamesForToken(token);
  }

  private recordConfigMap(names: RunNames, record: RunRecord, resourceVersion?: string): V1ConfigMap {
    return {
      apiVersion: "v1",
      kind: "ConfigMap",
      metadata: {
        name: names.record,
        namespace: this.namespace,
        labels: runLabels(record.runId),
        annotations: { "wardby.io/run-id": record.runId },
        ...(resourceVersion ? { resourceVersion } : {}),
      },
      data: { [RECORD_KEY]: JSON.stringify(record) },
    };
  }

  private async readRecord(names: RunNames): Promise<{ record: RunRecord; resourceVersion?: string } | undefined> {
    const configMap = await this.api.readConfigMap(this.namespace, names.record);
    if (!configMap) return undefined;
    const record = parseRecord(configMap);
    // The record must belong to the run its name was derived from.
    if (kubernetesRunNames(record.runId).token !== names.token) throw new Error("kubernetes_record_invalid");
    return { record, resourceVersion: configMap.metadata?.resourceVersion };
  }

  /**
   * Applies a transition with optimistic concurrency, retrying on conflict.
   * `transition` sees the freshly read record and returns the new phase/result
   * (or `undefined` for no change). A terminal record never moves to another
   * phase except `removed`; it may only have its result filled in.
   */
  private async updateRecord(
    names: RunNames,
    transition: (current: RunRecord) => { phase: Phase; result?: JobResult } | undefined,
  ): Promise<RunRecord> {
    for (let attempt = 0; attempt < MAX_RECORD_ATTEMPTS; attempt += 1) {
      const found = await this.readRecord(names);
      if (!found) throw new Error("job_not_found");
      const current = found.record;
      const next = transition(current);
      if (!next) return current;
      const regresses = isTerminal(current.phase) && next.phase !== current.phase && next.phase !== "removed";
      if (regresses || current.phase === "removed") return current;
      const updated: RunRecord = { ...current, phase: next.phase };
      if (next.result) updated.result = next.result;
      try {
        await this.api.replaceConfigMap(
          this.namespace,
          names.record,
          this.recordConfigMap(names, updated, found.resourceVersion),
        );
        return updated;
      } catch (error) {
        if (!(error instanceof KubernetesConflictError)) throw error;
      }
    }
    throw new Error("kubernetes_record_conflict");
  }
}
