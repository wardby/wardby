/**
 * Trusted control-plane contract for isolated coding jobs. User-controlled
 * values are carried in a versioned input artifact, never expanded into an
 * arbitrary environment map or shell command.
 */

import type { CodingProvider } from "../../coding/provider.js";
import type { WebTools } from "../../coding/google-web-tools.js";

export interface JobResourceLimits {
  cpus: number;
  memoryMb: number;
  pids: number;
  diskMb: number;
}

import type { CollectExclusions } from "../../coding/collect-exclude.js";
import type { CodingServiceKind, ResolvedCodingService } from "../../coding/services/catalog.js";

/** Why a launcher cannot start one of a run's services (WorkspaceJobLauncher.unstartableServices). */
export type UnstartableServiceReason =
  | "start_command_missing"
  | "data_path_reserved"
  | "setup_too_large"
  /** A toolchain, on a launcher that does not start toolchains yet. */
  | "toolchain_unsupported"
  /** A setup job (#589), on a launcher that does not run setup jobs yet. */
  | "setup_unsupported";
/** A service a launcher cannot start: its validated catalog name and why. */
export interface UnstartableService {
  name: string;
  reason: UnstartableServiceReason;
}

/**
 * One of a run's extra repositories (#537): mounted at /repos/<name> wherever /workspace is (the Codex
 * worker, Claude Code's tool runner; never Claude's agent), read-only for a read link. `hostPath` is
 * where the VCS prepared its files (PreparedWorkspace / PreparedReadOnlyCopy.workspacePath); the
 * launcher checks it is the run's own repos/<name>/workspace. Only "write" ones are ever collected.
 */
export interface JobRepositoryMount {
  name: string;
  access: "read" | "write";
  hostPath: string;
}

export interface JobSpec {
  kind: "coding-agent";
  runId: string;
  /**
   * The run's agent. Metadata only: no launcher's job depends on it, and it is left out of every
   * spec hash, so a run dispatched before it was set relaunches with the same hash. The Substrate
   * launcher records it on the run's row (warm rounds remove an agent's parked runs by it).
   */
  agentId?: string;
  /**
   * Set by the executor on a continuation (Substrate warm rounds): the run it continues and what that
   * run must have been retained with for this one to adopt its sandbox — `headSha`, the head of the
   * branch prepared for this round (40 or 64 lowercase hex), and `fingerprint`, the agent's
   * (WARM_FINGERPRINT: 64 lowercase hex). A hint only: a launcher without warm rounds ignores it, and
   * like agentId it is left out of every spec hash.
   */
  warm?: JobWarmStart;
  /** Omitted specs are legacy Codex jobs and retain the single-worker topology. */
  provider?: CodingProvider;
  image: string;
  /** Required only for Claude's credential-free repository tool container. */
  toolImage?: string;
  inputArtifact: string;
  /** Set only when the run's dependency cache is on (CodingRun.dependencyCache); absent otherwise, never false. */
  dependencyCache?: true;
  /**
   * Claude Code and Gemini CLI, set only when the run keeps its session (CodingRun.sessionResume); absent
   * otherwise, never false. On Claude Code the launcher gives the worker's SDK config dir, where the session
   * file grows, its own size-limited scratch so a long session never fills the worker's shared /tmp.
   */
  sessionResume?: true;
  /**
   * Set only when the run has pinned MCP tools (remote MCP servers); absent otherwise, never false.
   * The launcher then delivers the run's MCP token, from the capability vault, as WARDBY_MCP_TOKEN to
   * the agent container only (never Claude's tool runner). The token itself is never in the spec.
   */
  mcpTools?: true;
  /**
   * The coding proxy's CONNECT tunnel port, set only when the tunnel is on and the launcher is Docker
   * or Kubernetes; absent otherwise. A Kubernetes run's NetworkPolicy then also admits this port on the
   * proxy pod, and Claude's tool runner gets the proxy variables in its setup. A port, never a token.
   */
  tunnelPort?: number;
  /**
   * With tunnelPort only: the public CA certificate (PEM) the proxy intercepts TLS with, when the operator
   * set CODING_TUNNEL_TRUST_CA_CERT_FILE. Claude's tool runner gets it as a setup file with the trust
   * variables. Never a key.
   */
  tunnelCaCert?: string;
  /**
   * Claude Code (tool runner) and Gemini CLI: the per-command default and longest time limit, in ms,
   * already capped at timeoutSec (cappedClaudeCommandTimeouts). Claude Code's tool runner gets both in
   * its setup (claude-tool-setup.ts); Gemini CLI gets defaultMs as WARDBY_COMMAND_TIMEOUT_MS. Absent on Codex runs.
   */
  commandTimeouts?: { defaultMs: number; maxMs: number };
  /**
   * Claude Code and Gemini CLI: codingProfile.subAgents fixed at dispatch (CodingRun.subAgents); the
   * launcher delivers it as WARDBY_SUB_AGENTS. Absent on Codex runs.
   */
  subAgents?: boolean;
  /** Gemini CLI only: codingProfile.webTools fixed at dispatch (CodingRun.webTools); delivered as WARDBY_WEB_TOOLS. */
  webTools?: WebTools;
  timeoutSec: number;
  limits: JobResourceLimits;
  labels: Record<string, string>;
  /** Workspace paths never collected; absent on legacy specs, which get the built-in names. */
  collectExclude?: CollectExclusions;
  /**
   * Coding-run services (docs/coding-services.md): catalog snapshots resolved
   * at dispatch, started next to the worker. Their images and environments come
   * from the admin-managed catalog, never from repository content. Absent for
   * a run without services (never an empty list), so such a spec, and its hash,
   * is unchanged.
   */
  services?: ResolvedCodingService[];
  /**
   * The run's extra repositories, in the run's order; absent for a run with none (never an empty
   * list), so such a spec, and its hash, is unchanged.
   */
  repositories?: JobRepositoryMount[];
}

/** A commit id: SHA-1 (40) or SHA-256 (64) lowercase hex. */
export const WARM_HEAD_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** An agent fingerprint: SHA-256, 64 lowercase hex. */
export const WARM_FINGERPRINT = /^[0-9a-f]{64}$/;

/** JobSpec.warm: see there. */
export interface JobWarmStart {
  fromRunId: string;
  headSha: string;
  fingerprint: string;
}

/** What a succeeded job was retained with (WorkspaceJobLauncher.retain): the same shapes as JobWarmStart. */
export interface JobRetention {
  headSha: string;
  fingerprint: string;
}

/** Why a continuation started on a fresh sandbox instead of the retained one (a fixed list). */
export const WARM_COLD_REASONS = [
  "not_parked",
  "expired",
  "actor_missing",
  "actor_not_suspended",
  "branch_moved",
  "fingerprint_changed",
  "capacity",
] as const;
export type WarmColdReason = (typeof WARM_COLD_REASONS)[number];

/** Whether a continuation's launch adopted the retained sandbox, and if not, why. */
export type WarmOutcome = { adopted: true } | { adopted: false; reason: WarmColdReason };

/** Opaque provider reference. Callers persist both fields exactly as given. */
export interface JobHandle {
  backend: string;
  id: string;
}

export type JobStatus =
  | {
      state: "pending" | "running";
      /**
       * Only ever on `pending`: the backend refused this job's launch for capacity (JobCapacityError)
       * and nothing of it is running, nor will it start on its own. A caller that finds its job so
       * may return the run to its queue and later `launch` the same spec again.
       */
      capacityRefused?: true;
    }
  | { state: "succeeded" }
  | { state: "failed"; reason?: string }
  | { state: "stopped" }
  | { state: "lost" };

export interface JobResult {
  exitCode: number;
  reason: "completed" | "failed" | "stopped" | "timed_out" | "lost";
  resultArtifact?: string;
  /** Fixed worker-owned failure code; never raw container output. */
  diagnostic?: string;
  /** Output-schema failure locations (`path:code`) that passed SAFE_CODING_OUTPUT_ISSUE; never values. */
  diagnosticIssues?: string[];
}

/**
 * The backend has no room for this job right now (Kubernetes: the namespace ResourceQuota). No
 * workload of the job is left running; the backend may keep a record of the refusal (Kubernetes
 * does: its run record, which `status` then reports as `pending` with `capacityRefused`). The
 * caller may launch the same spec again later.
 */
export class JobCapacityError extends Error {
  readonly code = "coding_capacity_exceeded";
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "JobCapacityError";
  }
}

/**
 * Lifecycle invariants implemented by every launcher:
 *
 * - `launch` is idempotent by runId for an identical spec and rejects a
 *   different spec for the same runId.
 * - `launch` may reject with JobCapacityError when the backend has no room for
 *   the job; nothing of it is then left running, and a later `launch` of the
 *   same spec provisions it afresh.
 * - pending may become running or terminal; running may become terminal;
 *   terminal states never change.
 * - `collect` is repeatable for a terminal job until `remove` succeeds.
 * - `stop` and `remove` are idempotent and best effort; removing an active
 *   job is rejected so cleanup cannot silently become an implicit stop.
 * - no operation implicitly relaunches a missing, stopped, or removed job.
 */
export interface JobLauncher {
  /**
   * The handle `launch(spec)` will return, when a backend can derive it from the spec alone with no
   * side effects. Callers persist it *before* launching, so a crash mid-launch still leaves a handle
   * to stop and remove the run's resources with. `launch` must return an equal handle. Backends that
   * cannot know the handle in advance omit this, and callers persist only after `launch` returns.
   */
  plannedHandle?: (spec: JobSpec) => JobHandle | undefined;
  /**
   * Whether the cluster has room for this spec's job right now (Kubernetes: the namespace
   * ResourceQuota). Asked before a run claims a slot; false keeps the run queued so it is retried
   * later instead of failing when the job is refused. Absent, or any doubt, means yes: the launch
   * itself stays the authority.
   */
  hasCapacityFor?: (spec: JobSpec) => Promise<boolean>;
  /**
   * Starts any one-time start-up check (e.g. Kubernetes's memoized cluster preflight) right away,
   * instead of waiting for the first `launch()`. Never throws — a failure is only logged — and
   * `launch()` still runs and reports the same check itself, memoized exactly as if this had never
   * been called. Composition roots call this, fire-and-forget, only from a long-running server
   * process's own start-up (`wardby serve`, the MCP server, `wardby scheduler`); never from a
   * one-shot CLI command. Absent on a launcher with nothing to warm up (e.g. Docker).
   */
  warmUp?: () => Promise<void>;
  launch: (spec: JobSpec) => Promise<JobHandle>;
  status: (handle: JobHandle) => Promise<JobStatus>;
  collect: (handle: JobHandle) => Promise<JobResult>;
  /**
   * The run's session transcript file (the worker's session.jsonl), at most `maxBytes`; undefined
   * when there is none or the job's storage is gone (a stopped job). Throws `transcript_too_large`
   * when larger. Never cached in the job record: it is not redacted yet. Call before `remove`.
   */
  readTranscript?: (handle: JobHandle, maxBytes: number) => Promise<string | undefined>;
  /**
   * The run's plan-files output (the worker's plan-files.json), at most `maxBytes`; undefined when
   * there is none or the job's storage is gone. Throws `plan_files_too_large` when larger. Never
   * cached in the job record: it is not redacted yet. Call before `remove`.
   */
  readPlanFiles?: (handle: JobHandle, maxBytes: number) => Promise<string | undefined>;
  stop: (handle: JobHandle, reason?: string) => Promise<void>;
  remove: (handle: JobHandle) => Promise<void>;
}

/** Options for collecting a history run's workspace (#536). */
export interface MaterializeWorkspaceOptions {
  /**
   * Set for a history run: the collector takes `<workspace>/.git/wardby-result.bundle` (a regular file,
   * never a symlink, of at most `maxBundleBytes`, itself capped at the run's disk) to `bundleDestination`,
   * a trusted path outside the workspace, and drops the root `.git` before validating. A nested `.git`
   * elsewhere is still refused. Unset: a `.git` anywhere is refused, as before.
   */
  gitHistory?: { bundleDestination: string; maxBundleBytes: number };
}

/** What a collection produced besides the workspace itself. */
export interface MaterializedWorkspace {
  /** Whether a result bundle was written to `gitHistory.bundleDestination`; always false without history. */
  bundle: boolean;
}

/** A launcher that can safely copy a terminal worker workspace back to trusted storage. */
export interface WorkspaceJobLauncher extends JobLauncher {
  /**
   * Copies the job's /workspace to `destination` (the run's default workspace), or with `name` that
   * writable extra repository's /repos/<name> to its own workspace. A read repository is never collected.
   */
  materializeWorkspace: (
    handle: JobHandle,
    destination: string,
    name?: string,
    options?: MaterializeWorkspaceOptions,
  ) => Promise<MaterializedWorkspace>;
  /**
   * Whether this launcher starts JobSpec.services for a run of `provider`: Kubernetes, Docker and
   * Substrate, for Codex and Claude Code. Absent means no services at all.
   */
  supportsServicesFor?(provider: CodingProvider): boolean;
  /**
   * Whether this launcher starts services of `kind` (catalog.ts CODING_SERVICE_KINDS), asked only when
   * it starts services at all. Kubernetes starts "docker" only with the gVisor runtime class; Docker
   * and Substrate start sidecars only. Absent: "sidecar" only. Dispatch refuses a run with a service
   * of another kind with service_kind_unsupported, before unstartableServices is asked.
   */
  supportsServiceKind?(kind: CodingServiceKind): boolean;
  /**
   * The services of a run this launcher cannot start, with why (each at most once, in name order);
   * [] when it can start them all. Dispatch refuses the run with service_launcher_unsupported and the
   * first one's sentence. Absent (Docker, Kubernetes): every resolved service can start.
   */
  unstartableServices?(services: readonly ResolvedCodingService[]): UnstartableService[];
  /**
   * Whether this launcher has warm rounds on (Substrate, SUBSTRATE_WARM_ROUNDS): only then does the
   * executor ask for a previous round, set JobSpec.warm, retain, read warmOutcome or remove parks.
   * Absent or false: every run takes the plain path (launch, collect, remove), even on a launcher
   * that implements retain.
   */
  readonly warmRounds?: boolean;
  /**
   * Keeps a succeeded job's sandbox for the next round; false = it was removed instead. Called in
   * place of `remove` only for a run that finished successfully and whose branch push succeeded,
   * with the pushed commit and the agent's fingerprint (a continuation adopts the sandbox only when
   * its JobSpec.warm carries the same two). A job that cannot be kept (not succeeded, retention off
   * or full, a failed step) is removed as by `remove`, which then throws as `remove` does. Absent
   * (Docker, Kubernetes): never retained, so callers `remove`.
   */
  retain?(handle: JobHandle, retention: JobRetention): Promise<boolean>;
  /**
   * For a job launched with JobSpec.warm: whether it adopted the retained sandbox, and if not why;
   * undefined for any other job (or when the launcher has warm rounds off). Read from the backend's
   * own record, so it answers after a control-plane restart too.
   */
  warmOutcome?(handle: JobHandle): Promise<WarmOutcome | undefined>;
  /**
   * Removes every sandbox retained for `filter.agentId`'s runs (the agent was deleted, changed what
   * its fingerprint covers, or a run of it was stopped); how many went. Best effort: a park that
   * could not be removed now is left to its expiry. Absent (Docker, Kubernetes): nothing is retained.
   */
  removeParked?(filter: { agentId: string }): Promise<number>;
}
