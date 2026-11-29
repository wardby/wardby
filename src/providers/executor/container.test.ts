import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostBudgetSentence, ownerBudgetSentence, type BudgetEventView } from "../../core/budget-events.js";
import type { TopUpOutcome } from "../../core/budget-topup.js";
import { InMemoryCodingRunObserver } from "../../coding/observability.js";
import {
  budgetStoppedSummary,
  CONTINUATION_CLOSED_ERROR,
  WORKER_BUDGET_EXHAUSTED_SUMMARY,
} from "../../coding/continuation-wording.js";
import { MAX_CODING_BASE_INPUT_BYTES, MAX_CODING_TASK_BYTES } from "../../coding/protocol.js";
import type {
  PlanFilesPathList,
  PlanFilesRecorder,
  PlanFilesStatus,
  RecordPlanFilesInput,
} from "../../coding/plan-files/recorder.js";
import type { PlanFile } from "../../coding/plan-files/store.js";
import { mentionTaskText } from "../../core/host-events.js";
import { mcpTokenHash } from "../../coding/mcp-token.js";
import type { McpToolPin } from "../../core/mcp-tools.js";
import type { NativeToolPin } from "../../core/coding-native-tools.js";
import type { CodingProvider } from "../../coding/provider.js";
import { BUILTIN_CODING_SERVICES } from "../../coding/services/builtins.js";
import { resolvedFromDefinition } from "../../coding/services/catalog.js";
import { CHILD_RUN_FAILURE_CODES } from "../../core/error-code.js";
import { CODING_MCP_GATEWAY_UNAVAILABLE } from "../../core/power.js";
import { createRepoAccessGate, type RepoAccessDecision, type RepoAccessGate } from "../../core/repo-access.js";
import { shippedCatalog } from "../llm/catalog.js";
import { SHIPPED_CATALOG_VERSION } from "../llm/catalog-shipped.js";
import { entryOf } from "../llm/catalog-types.js";
import { ReviewHostError, type HostPermission } from "../review-host/types.js";
import {
  JobCapacityError,
  type JobHandle,
  type JobResult,
  type JobRetention,
  type JobSpec,
  type JobStatus,
  type MaterializeWorkspaceOptions,
  type WarmOutcome,
  type WorkspaceJobLauncher,
} from "../jobs/types.js";
import {
  systemPromptSha256,
  warmFingerprint,
  type WarmFingerprintInput,
  type WarmSecretVersion,
} from "../jobs/warm-fingerprint.js";
import type { RunStepBatch } from "../../core/run-steps/types.js";
import type {
  ContinuationFinishedDetails,
  ContinuationOutcome,
  ContinuationTarget,
  DescriptionWriteOutcome,
  FinalizeChangesDetails,
  FinalizeChangesResult,
  PreparedReadOnlyCopy,
  PreparedWorkspace,
  ReadOnlyCopyInput,
  VcsPrepareInput,
  VcsProvider,
} from "../vcs/types.js";
import { countWorkspaceEntries, GitCommandError, redactGitOutput } from "../vcs/git.js";
import { pullRequestBody, type DescriptionBaseline, type RelatedPullRequestEntry } from "../vcs/github.js";
import { descriptionSha256 } from "../vcs/pr-description.js";
import { stableSpecHash } from "../jobs/kubernetes.js";
import {
  CAPACITY_RETRY_BACKOFF_MS,
  CATEGORY_BY_PREFIX,
  ContainerExecutor,
  failureCategory,
  type CapacityRequeueOutcome,
  DESCRIPTION_REFRESH_TIMEOUT_MS,
  RunCapabilityVault,
  TRANSCRIPT_MAX_ATTEMPTS,
  type LinkedIssueRef,
  type LinkedIssueSource,
  type StoredDescriptionBaseline,
  describeFailure,
  normalizeCollectedLockfiles,
  type CodingSessionController,
  type CodingRunRecord,
  type ContainerExecutionStore,
  type ContainerExecutorOptions,
  type ContainerRunSnapshot,
  type ExtraPublishRecord,
  type RunRepositorySnapshot,
  type ProvisioningClaim,
  type WorkspaceBase,
  storedTests,
} from "./container.js";
import { CODING_FOLLOW_UP_KINDS } from "./container-follow-ups.js";
import { ExecutorClosingError } from "./types.js";
import {
  RunTranscriptRecorder,
  transcriptBlobKey,
  type RecordResult,
  type RecordTranscriptInput,
  type RunTranscriptRecorderDeps,
  type TranscriptStatus,
} from "../../coding/transcript/recorder.js";
import { sanitizeClaudeTranscript } from "../../coding/transcript/claude-code.js";
import { formatTranscriptFile } from "../../coding/transcript/format.js";
import { LocalBlobStore } from "../storage/local.js";

/**
 * The executor's operator log, captured. The persisted run error is a bare
 * diagnostic id by design, so this log line is the only place the real reason
 * exists — which makes it worth asserting on.
 */
function followUpContext(attempt: number) {
  return { runId: "run-1", kind: "test", payload: {}, attempt, signal: new AbortController().signal };
}

const logged = vi.hoisted(() => [] as { level: string; payload: Record<string, unknown>; message: string }[]);
vi.mock("../../core/logger.js", () => {
  const make = (): Record<string, unknown> => {
    const at =
      (level: string) =>
      (payload: Record<string, unknown>, message?: string): void => {
        logged.push({ level, payload, message: message ?? "" });
      };
    return {
      child: () => make(),
      trace: at("trace"),
      debug: at("debug"),
      info: at("info"),
      warn: at("warn"),
      error: at("error"),
      fatal: at("fatal"),
    };
  };
  return { logger: make() };
});

/**
 * Lets a test make buildClaudeContext reject deterministically (an
 * inaccessible workspace, EACCES, ...) without touching the real filesystem;
 * every other test falls through to the real implementation.
 */
const claudeContextOverride = vi.hoisted(() => ({
  reject: undefined as Error | undefined,
}));
vi.mock("../../coding/claude-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../coding/claude-context.js")>();
  return {
    ...actual,
    buildClaudeContext: (...args: Parameters<typeof actual.buildClaudeContext>) => {
      if (claudeContextOverride.reject) return Promise.reject(claudeContextOverride.reject);
      return actual.buildClaudeContext(...args);
    },
  };
});

const IMAGE = `registry.example/worker@sha256:${"a".repeat(64)}`;
const CLAUDE_IMAGE = `registry.example/claude-worker@sha256:${"b".repeat(64)}`;
const CLAUDE_TOOL_IMAGE = `registry.example/claude-tools@sha256:${"c".repeat(64)}`;
const roots: string[] = [];
const executors: ContainerExecutor[] = [];
const LOCAL_REPOSITORY = "local:/srv/repos/example";

function snapshot(overrides: Partial<ContainerRunSnapshot> = {}): ContainerRunSnapshot {
  return {
    repositories: [],
    runId: "run-1",
    agentId: "agent-1",
    status: "running",
    agentKind: "coding",
    agentName: "knock-knock-implement",
    ownerId: "principal-1",
    task: "Fix the bug and test it.",
    repository: "openai/example",
    baseRef: "main",
    headRef: "wardby/run-run-1",
    provider: "codex",
    model: "gpt-5.6-luna",
    timeoutSec: 900,
    protectedPaths: [".github/workflows/**", "CODEOWNERS"],
    collectExclude: [],
    rootCodingRunId: null,
    budgetUsd: 2,
    tokensIn: 0,
    tokensOut: 0,
    costUsd: 0,
    jobHandle: null,
    provisioningClaim: null,
    proxySessionId: null,
    result: null,
    workerImage: null,
    workspaceDiskMb: null,
    profileRepository: "openai/example",
    repositoryAuthorizedVia: "grandfathered",
    viaRepositoryLink: false,
    repositoryLinkAuthorizedVia: null,
    repositoryLinkExists: false,
    pricingVersion: null,
    pricingSnapshot: null,
    ...overrides,
  };
}

/**
 * The real gate against a fake GitHub where the owner ("principal-1", linked
 * as GitHub user 42) has `level` on every repository. `level` undefined = no
 * linked identity.
 */
function gateWith(
  level?: HostPermission | (() => HostPermission),
  opts: { ttlMs?: number } = {},
): { gate: RepoAccessGate; asked: string[] } {
  const asked: string[] = [];
  const linked = level !== undefined;
  const gate = createRepoAccessGate({
    db: {
      hostIdentity: {
        findUnique: async () =>
          linked ? { principalId: "principal-1", provider: "github", hostUserId: "42", login: "octo" } : null,
        updateMany: async () => ({ count: 0 }),
      },
    } as never,
    hosts: {
      github: {
        repositoryPermission: async (repository: string) => {
          asked.push(repository);
          const answer = typeof level === "function" ? level() : (level ?? "none");
          return { level: answer, login: "octo" };
        },
      } as never,
    },
    ttlMs: opts.ttlMs,
    sleep: async () => undefined,
  });
  return { gate, asked };
}

class FakeStore implements ContainerExecutionStore {
  completions: Array<{ status: string; result: unknown; record?: CodingRunRecord; extras?: ExtraPublishRecord[] }> = [];
  /** Every completePartially input (a run with several repositories, some published and some failed). */
  partials: Array<Parameters<ContainerExecutionStore["completePartially"]>[1]> = [];
  terminations: unknown[] = [];
  /** Every handle written, in order, so tests can see whether one was stored before launching. */
  persistedHandles: JobHandle[] = [];
  /** The queued chores this process did itself and marked done (completeFollowUp). */
  completedFollowUps: string[] = [];
  async completeFollowUp(_runId: string, kind: string): Promise<void> {
    this.completedFollowUps.push(kind);
  }
  heartbeats = 0;
  /** The launch records the secret versions it started with; the recorder compares them at capture. */
  async recordLaunchSecretVersions(_runId: string, _versions: readonly WarmSecretVersion[]): Promise<void> {}
  /** Answers relatedPullRequests when set; left undefined, the store has no such method behavior. */
  related?: RelatedPullRequestEntry[] | Error;
  /** Answers budgetEvent when set (the recorded budget refusal). */
  recordedBudgetEvent?: { event: BudgetEventView; agentName: string } | null;
  async budgetEvent(): Promise<{ event: BudgetEventView; agentName: string } | null> {
    return this.recordedBudgetEvent ?? null;
  }
  async relatedPullRequests(): Promise<RelatedPullRequestEntry[]> {
    if (this.related instanceof Error) throw this.related;
    return this.related ?? [];
  }

  /** Fix-round description store methods; tests that need them assign them. */
  pullRequestDescriptionBaseline?: (rootRunId: string, name?: string) => Promise<StoredDescriptionBaseline>;
  pullRequestRunIds?: (rootRunId: string) => Promise<string[]>;
  pullRequestMarkedReady?: (rootRunId: string, name?: string) => Promise<boolean>;
  linkedIssueSource?: (rootRunId: string) => Promise<LinkedIssueSource>;
  delegatingEventTask?: (runId: string) => Promise<string | null>;
  recordPullRequestDescription?: (input: {
    rootRunId: string;
    expectedSha256: string | null;
    sha256: string;
    agentTextRunId: string;
    name?: string;
  }) => Promise<boolean>;
  /** Overrun top-ups; tests that need it assign it. */
  topUpBudget?: (runId: string) => Promise<{ outcome: TopUpOutcome; near?: boolean }>;

  constructor(public run: ContainerRunSnapshot) {}

  /** (runId, sessionId) of every recordBudgetRefusal call. */
  recordedRefusals: Array<[string, string]> = [];
  async recordBudgetRefusal(runId: string, sessionId: string): Promise<void> {
    this.recordedRefusals.push([runId, sessionId]);
  }

  async load(runId: string): Promise<ContainerRunSnapshot | null> {
    return runId === this.run.runId ? structuredClone(this.run) : null;
  }

  /** When true, the next claims report every slot taken. */
  slotsFull = false;
  /** Runs put in the queue because the cluster had no room (markQueued). */
  queuedForCapacity: string[] = [];

  async markQueued(runId: string): Promise<void> {
    this.queuedForCapacity.push(runId);
  }

  async claimProvisioning(_runId: string, claimId: string): Promise<ProvisioningClaim> {
    if (this.run.jobHandle || this.run.provisioningClaim) return "unavailable";
    if (this.slotsFull) return "queued";
    this.run.provisioningClaim = claimId;
    this.run.status = "running";
    return "claimed";
  }

  /** The workspace base written with each handle (undefined when the caller passed none). */
  persistedBases: Array<WorkspaceBase | undefined> = [];
  async persistHandle(_runId: string, claimId: string, handle: JobHandle, base?: WorkspaceBase): Promise<void> {
    if (this.run.status !== "pending" && this.run.status !== "running") throw new Error("not_active");
    this.persistedBases.push(structuredClone(base));
    // Mirrors the real store: the base lands in the same write as the handle.
    if (base && !this.run.jobHandle) Object.assign(this.run, structuredClone(base));
    // Mirrors the real store: re-persisting the same handle is a no-op, even once the claim is gone.
    if (this.run.jobHandle) {
      if (JSON.stringify(this.run.jobHandle) !== JSON.stringify(handle)) throw new Error("conflict");
      this.persistedHandles.push(structuredClone(handle));
      return;
    }
    if (this.run.provisioningClaim !== claimId) throw new Error("claim_conflict");
    this.persistedHandles.push(structuredClone(handle));
    this.run.jobHandle = structuredClone(handle);
    this.run.provisioningClaim = null;
    this.run.status = "running";
  }

  async heartbeat(): Promise<void> {
    this.heartbeats += 1;
  }

  /** Every requeueAfterCapacityRefusal call, and what the next ones answer (null = mirror the real store). */
  requeues: Array<{ runId: string; owned: { claimId?: string; planned?: JobHandle } }> = [];
  requeueAnswer: CapacityRequeueOutcome | null = null;
  async requeueAfterCapacityRefusal(
    runId: string,
    owned: { claimId?: string; planned?: JobHandle },
  ): Promise<CapacityRequeueOutcome> {
    this.requeues.push({ runId, owned: structuredClone(owned) });
    if (this.requeueAnswer !== null) return this.requeueAnswer;
    const holdsClaim = owned.claimId !== undefined && this.run.provisioningClaim === owned.claimId;
    const holdsPlanned =
      owned.planned !== undefined && JSON.stringify(this.run.jobHandle) === JSON.stringify(owned.planned);
    if (!["pending", "running"].includes(this.run.status) || !(holdsClaim || holdsPlanned)) return "not_owned";
    // Mirrors the real store: the run waits again, with no handle and no proxy session.
    this.run.status = "pending";
    this.run.provisioningClaim = null;
    this.run.jobHandle = null;
    this.run.proxySessionId = null;
    return "requeued";
  }

  /** Every argument count complete was called with, in order. */
  completeArity: number[] = [];
  async complete(
    runId: string,
    status: "succeeded" | "budget_exhausted",
    result: never,
    record?: CodingRunRecord,
    extras?: ExtraPublishRecord[],
  ): Promise<void> {
    this.completeArity.push(arguments.length);
    if (runId !== this.run.runId || ["succeeded", "budget_exhausted"].includes(this.run.status)) return;
    this.run.status = status;
    this.run.result = structuredClone(result);
    this.completions.push({
      status,
      result: structuredClone(result),
      record: structuredClone(record),
      extras: structuredClone(extras),
    });
  }

  async completePartially(
    runId: string,
    input: Parameters<ContainerExecutionStore["completePartially"]>[1],
  ): Promise<void> {
    if (runId !== this.run.runId || !["pending", "running"].includes(this.run.status)) return;
    this.run.status = "failed";
    this.run.result = structuredClone(input.mainResult);
    this.partials.push(structuredClone(input));
  }

  async terminate(
    runId: string,
    status: "failed" | "refused" | "lost" | "budget_exhausted" | "cancelled",
    error: string,
    audit?: { failureCategory: string; diagnosticId: string },
  ): Promise<boolean> {
    // Like the real store: only a run still pending or running is changed.
    if (runId !== this.run.runId || !["pending", "running"].includes(this.run.status)) return false;
    this.run.status = status;
    this.terminations.push({ status, error, ...(audit ? { audit } : {}) });
    return true;
  }
}

class FakeJobs implements WorkspaceJobLauncher {
  readonly handle = { backend: "fake", id: "job-1" };
  /** Set to mimic a backend (Kubernetes) whose handle is known before the cluster is touched. */
  planned?: JobHandle;
  /** Set to make launch() fail the way a crash-prone provisioning would. */
  launchError?: Error;
  /** Runs at the start of launch(), so a test can observe what was already persisted. */
  onLaunch?: () => void;
  launches = 0;
  /** Which providers this fake launcher starts services for (Kubernetes-like by default). */
  serviceProviders: CodingProvider[] = ["codex", "claude-code"];
  materializations = 0;
  removals = 0;
  stops = 0;
  lastSpec?: JobSpec;
  specs: JobSpec[] = [];
  statusValue: JobStatus = { state: "succeeded" };
  supportsServicesFor(provider: CodingProvider): boolean {
    return this.serviceProviders.includes(provider);
  }
  warmUps = 0;
  /** Set to make warmUp() throw, the way a launcher's own warmUp never does (it swallows its own failure). */
  warmUpError?: Error;
  async warmUp(): Promise<void> {
    this.warmUps += 1;
    if (this.warmUpError) throw this.warmUpError;
  }
  result: JobResult = {
    exitCode: 0,
    reason: "completed",
    resultArtifact: JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "changes_ready",
      summary: "Fixed it.",
      tests: [{ command: "npm test", outcome: "passed" }],
    }),
  };

  constructor(readonly events: string[]) {}

  plannedHandle(spec: JobSpec): JobHandle | undefined {
    return this.planned ? { ...this.planned, id: `${this.planned.id}-${spec.runId}` } : undefined;
  }
  /** What hasCapacityFor answers (or throws); undefined behaves like a launcher without the check. */
  capacity?: boolean | Error;
  capacityChecks: JobSpec[] = [];
  async hasCapacityFor(spec: JobSpec): Promise<boolean> {
    this.capacityChecks.push(spec);
    if (this.capacity instanceof Error) throw this.capacity;
    return this.capacity ?? true;
  }
  async launch(spec: JobSpec): Promise<JobHandle> {
    this.launches += 1;
    this.lastSpec = spec;
    this.specs.push(spec);
    this.events.push("launch");
    this.onLaunch?.();
    if (this.launchError) throw this.launchError;
    return this.plannedHandle(spec) ?? this.handle;
  }
  async status(): Promise<JobStatus> {
    return this.statusValue;
  }
  async collect(): Promise<JobResult> {
    this.events.push("collect");
    return this.result;
  }
  async stop(): Promise<void> {
    this.stops += 1;
  }
  async remove(): Promise<void> {
    this.removals += 1;
    this.events.push("remove");
  }
  /** Set to give the launcher a transcript reader (it is optional on a real launcher). */
  readTranscript?: (handle: JobHandle, maxBytes: number) => Promise<string | undefined>;
  readPlanFiles?: (handle: JobHandle, maxBytes: number) => Promise<string | undefined>;
  /** Every materializeWorkspace call's repository name (undefined for the default workspace). */
  materializedNames: Array<string | undefined> = [];
  /** Every materializeWorkspace call's arguments after the handle, as passed (#536). */
  materializeCalls: unknown[][] = [];
  /** Repository names (undefined: the default) whose collection writes a result bundle (#536). */
  bundlesFor = new Set<string | undefined>();
  /** Whether each history collection found its bundleDestination already gone, by name. */
  destinationFreeAtCollect = new Map<string | undefined, boolean>();
  async materializeWorkspace(
    _handle: JobHandle,
    ...args: [destination: string, name?: string, options?: MaterializeWorkspaceOptions]
  ): Promise<{ bundle: boolean }> {
    const [, name, options] = args;
    this.materializations += 1;
    this.materializedNames.push(name);
    this.materializeCalls.push(args);
    this.events.push(name === undefined ? "materialize" : `materialize:${name}`);
    const destination = options?.gitHistory?.bundleDestination;
    if (destination === undefined) return { bundle: false };
    // "wx" fails if the destination exists: the check and the write are one operation.
    if (!this.bundlesFor.has(name)) {
      this.destinationFreeAtCollect.set(name, !existsSync(destination));
      return { bundle: false };
    }
    try {
      await writeFile(destination, "a bundle", { flag: "wx" });
      this.destinationFreeAtCollect.set(name, true);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      this.destinationFreeAtCollect.set(name, false);
    }
    return { bundle: true };
  }
}

class FakeVcs implements VcsProvider {
  prepared = 0;
  finalized = 0;
  cleaned = 0;
  workspace: PreparedWorkspace | null = null;
  /** Writable extras prepared and not yet removed, by slot name; removing the default workspace removes them too. */
  slots = new Map<string, PreparedWorkspace>();
  /** Read-only copies made and not yet removed, by name; removing the default workspace removes them too. */
  copies = new Map<string, PreparedReadOnlyCopy>();
  /** Every prepareWorkspace input, in order. */
  prepareInputs: VcsPrepareInput[] = [];
  /** Every prepareReadOnlyCopy input, in order. */
  copyInputs: ReadOnlyCopyInput[] = [];
  /** Names of the slots and copies removed one by one. */
  cleanedSlots: string[] = [];
  cleanedCopies: string[] = [];
  /** Every writable extra's and read-only copy's workspacePath as prepared, by name (kept after cleanup). */
  slotPaths = new Map<string, string>();
  copyPaths = new Map<string, string>();
  lastFinalizeDetails?: FinalizeChangesDetails;
  lastPrepareInput?: VcsPrepareInput;
  /** Make finalize report a pushed branch (a local repository) instead of a pull request. */
  pushBranchOnly = false;
  /** Make finalize report an empty diff (no_changes) even though the worker said changes_ready. */
  finalizeEmpty = false;
  /** The description outcome finalize reports on a pull request, when set. */
  finalizeDescription?: DescriptionWriteOutcome;
  /** Every finalizeChanges call, by slot name (undefined for the default workspace). */
  finalizeCalls: Array<{ slot?: string; details?: FinalizeChangesDetails }> = [];
  /** Per slot: finalize reports an empty diff. */
  emptySlots = new Set<string>();
  /** Per slot: finalize throws this. */
  slotErrors = new Map<string, Error>();
  /** Per slot: the pull request number finalize opens (default 7). */
  slotNumbers = new Map<string, number>();
  /** Per slot: the description outcome finalize reports on its pull request, when set. */
  slotDescriptions = new Map<string, DescriptionWriteOutcome>();
  /** Runs as finalizeChanges starts, with the slot name (undefined for the default workspace). */
  onFinalize?: (slot: string | undefined) => void;
  /** The target-branch merge prepare reports on a continuation's workspace, when set. */
  targetMerge?: PreparedWorkspace["targetMerge"];
  /** The no-push description refresh; tests that need it assign it. */
  refreshPullRequestDescription?: (
    workspace: ContinuationTarget,
    details: FinalizeChangesDetails,
  ) => Promise<DescriptionWriteOutcome | undefined>;
  /** The host's draft state of a continuation's pull request; tests that need it assign it. */
  continuationPullRequestDraft?: (workspace: PreparedWorkspace) => Promise<boolean | undefined>;
  notifyStartedCalls = 0;
  lastNotifyStartedAgentName?: string;
  notifyFinishedTargets: ContinuationTarget[] = [];
  notifyFinishedCalls: Array<{
    outcome: ContinuationOutcome;
    summary?: string;
    agentName?: string;
    budgetSentence?: string;
    overrunSentence?: string;
    serviceSentence?: string;
    protectedPathSentence?: string;
    mergeSentence?: string;
    conflictMarkersSentence?: string;
    changesPushed?: { pullRequestNumber?: number };
  }> = [];

  constructor(
    private readonly root: string,
    private readonly events: string[],
  ) {}

  async prepareWorkspace(input: VcsPrepareInput): Promise<PreparedWorkspace> {
    this.prepared += 1;
    this.prepareInputs.push(structuredClone(input));
    if (input.slot) {
      // Like the real provider: a slot lives in the run directory the default workspace made.
      if (!this.workspace) throw new Error("vcs_workspace_path_invalid");
      this.events.push(`prepare:${input.slot.name}`);
      const slot = {
        ...this.makeWorkspace(input),
        id: `vcs-${input.runId}:${input.slot.name}`,
        baseCommit: "b".repeat(40),
        workspacePath: join(this.root, input.runId, "repos", input.slot.name, "workspace"),
        gitMetadataPath: join(this.root, input.runId, "repos", input.slot.name, "git"),
        ...(input.gitHistory ? { historyBase: "b".repeat(40), remoteTips: [] } : {}),
      };
      await mkdir(slot.workspacePath, { recursive: true });
      this.slots.set(input.slot.name, slot);
      this.slotPaths.set(input.slot.name, slot.workspacePath);
      return slot;
    }
    this.lastPrepareInput = input;
    this.events.push("prepare");
    this.workspace = this.makeWorkspace(input);
    // Mirrors a real VCS provider, which always creates the workspace directory on disk: callers
    // that read a Claude Code run's repository (buildClaudeContext) need a real path to realpath().
    await mkdir(this.workspace.workspacePath, { recursive: true });
    return this.workspace;
  }
  /** What recoverWorkspace was asked to rebuild a missing checkout from (VcsPrepareInput.rebuild). */
  rebuilds: Array<NonNullable<VcsPrepareInput["rebuild"]>> = [];
  /** Makes a requested rebuild fail, the way a base that can no longer be reproduced does. */
  rebuildError?: Error;
  async recoverWorkspace(input: VcsPrepareInput): Promise<PreparedWorkspace | null> {
    if (input.slot) return this.slots.get(input.slot.name) ?? null;
    if (this.workspace?.runId === input.runId) return this.workspace;
    // Like the real provider: a missing checkout is rebuilt only when the caller recorded what to rebuild from.
    if (!input.rebuild) return null;
    if (this.rebuildError) throw this.rebuildError;
    this.rebuilds.push(structuredClone(input.rebuild));
    this.workspace = {
      ...this.makeWorkspace(input),
      baseCommit: input.rebuild.baseCommit,
      ...(input.rebuild.targetMerge
        ? { targetMerge: { ...structuredClone(input.rebuild.targetMerge), conflictedPaths: [] } }
        : {}),
    };
    await mkdir(this.workspace.workspacePath, { recursive: true });
    return this.workspace;
  }
  /** Runs at the start of prepareReadOnlyCopy (a test may slow it down or make it fail). */
  onPrepareCopy?: (input: ReadOnlyCopyInput) => Promise<void>;
  async prepareReadOnlyCopy(input: ReadOnlyCopyInput): Promise<PreparedReadOnlyCopy> {
    this.copyInputs.push(structuredClone(input));
    this.events.push(`copy:${input.name}`);
    await this.onPrepareCopy?.(input);
    if (!this.workspace) throw new Error("vcs_workspace_path_invalid");
    const copy = { ...input, workspacePath: join(this.root, input.runId, "repos", input.name, "workspace") };
    await mkdir(copy.workspacePath, { recursive: true });
    this.copies.set(input.name, copy);
    this.copyPaths.set(input.name, copy.workspacePath);
    return copy;
  }
  async cleanupReadOnlyCopy(copy: PreparedReadOnlyCopy): Promise<void> {
    this.cleanedCopies.push(copy.name);
    this.events.push(`cleanupCopy:${copy.name}`);
    this.copies.delete(copy.name);
  }
  async finalizeChanges(
    workspace: PreparedWorkspace,
    details?: FinalizeChangesDetails,
  ): Promise<FinalizeChangesResult> {
    this.finalized += 1;
    this.lastFinalizeDetails = details;
    this.finalizeCalls.push({ slot: workspace.slot?.name, details: structuredClone(details) });
    const slot = workspace.slot?.name;
    this.events.push(slot === undefined ? "finalize" : `finalize:${slot}`);
    this.onFinalize?.(slot);
    if (slot !== undefined) {
      const error = this.slotErrors.get(slot);
      if (error) throw error;
      if (this.emptySlots.has(slot)) {
        return {
          outcome: "no_changes",
          repository: workspace.repository,
          baseRef: workspace.baseRef,
          baseCommit: "c".repeat(40),
        };
      }
      const number = this.slotNumbers.get(slot) ?? 7;
      const description = this.slotDescriptions.get(slot);
      return {
        outcome: workspace.continuation ? "pull_request_updated" : "pull_request_opened",
        repository: workspace.repository,
        baseRef: workspace.baseRef,
        baseCommit: "c".repeat(40),
        headRef: workspace.headRef,
        commitSha: "d".repeat(40),
        pullRequestNumber: number,
        pullRequestUrl: `https://github.com/${workspace.repository}/pull/${number}`,
        ...(description ? { description: structuredClone(description) } : {}),
      };
    }
    if (this.finalizeEmpty) {
      return { outcome: "no_changes", repository: workspace.repository, baseRef: "main", baseCommit: "a".repeat(40) };
    }
    if (this.pushBranchOnly || details?.pullRequest === "none") {
      return {
        outcome: "branch_pushed",
        repository: workspace.repository,
        baseRef: "main",
        baseCommit: "a".repeat(40),
        headRef: workspace.headRef,
        commitSha: "b".repeat(40),
        // A hosted remote's links (#586), as GitHubRemote.branchLinks gives them.
        ...(details?.pullRequest === "none"
          ? {
              branchUrl: `https://github.com/${workspace.repository}/tree/${workspace.headRef}`,
              compareUrl: `https://github.com/${workspace.repository}/compare/main...${workspace.headRef}?expand=1`,
            }
          : {}),
      };
    }
    return {
      outcome: workspace.continuation ? "pull_request_updated" : "pull_request_opened",
      repository: "openai/example",
      baseRef: "main",
      baseCommit: "a".repeat(40),
      headRef: workspace.headRef,
      commitSha: "b".repeat(40),
      pullRequestNumber: 42,
      pullRequestUrl: "https://github.com/openai/example/pull/42",
      ...(this.finalizeDescription ? { description: structuredClone(this.finalizeDescription) } : {}),
      ...(workspace.continuation && workspace.targetMerge
        ? {
            targetMerge: {
              ref: workspace.targetMerge.ref,
              targetCommit: workspace.targetMerge.targetCommit,
              conflicts: workspace.targetMerge.conflictedPaths.length,
            },
          }
        : {}),
    };
  }
  async cleanup(workspace: PreparedWorkspace): Promise<void> {
    if (workspace.slot) {
      this.cleanedSlots.push(workspace.slot.name);
      this.events.push(`cleanup:${workspace.slot.name}`);
      this.slots.delete(workspace.slot.name);
      return;
    }
    this.cleaned += 1;
    this.events.push("cleanup");
    this.workspace = null;
    // Like the real provider: the default workspace's removal takes the whole run directory.
    this.slots.clear();
    this.copies.clear();
  }
  async notifyContinuationStarted(_workspace: PreparedWorkspace, details?: { agentName?: string }): Promise<void> {
    this.notifyStartedCalls += 1;
    this.lastNotifyStartedAgentName = details?.agentName;
    this.events.push("notifyStarted");
  }
  async notifyContinuationFinished(
    target: ContinuationTarget,
    outcome: ContinuationOutcome,
    details?: ContinuationFinishedDetails,
  ): Promise<void> {
    this.notifyFinishedTargets.push(target);
    this.notifyFinishedCalls.push({
      outcome,
      summary: details?.summary,
      agentName: details?.agentName,
      ...(details?.budgetSentence ? { budgetSentence: details.budgetSentence } : {}),
      ...(details?.overrunSentence ? { overrunSentence: details.overrunSentence } : {}),
      ...(details?.providerSentence ? { providerSentence: details.providerSentence } : {}),
      ...(details?.serviceSentence ? { serviceSentence: details.serviceSentence } : {}),
      ...(details?.protectedPathSentence ? { protectedPathSentence: details.protectedPathSentence } : {}),
      ...(details?.mergeSentence ? { mergeSentence: details.mergeSentence } : {}),
      ...(details?.conflictMarkersSentence ? { conflictMarkersSentence: details.conflictMarkersSentence } : {}),
      ...(details?.changesPushed ? { changesPushed: details.changesPushed } : {}),
    });
    this.events.push(`notifyFinished:${outcome}`);
  }
  private makeWorkspace({ rebuild: _rebuild, ...input }: VcsPrepareInput): PreparedWorkspace {
    return {
      id: `vcs-${input.runId}`,
      ...input,
      collectExclude: input.collectExclude ?? [],
      baseCommit: "a".repeat(40),
      workspacePath: join(this.root, input.runId, "workspace"),
      gitMetadataPath: join(this.root, input.runId, "git"),
      ...(input.continuation && this.targetMerge ? { targetMerge: structuredClone(this.targetMerge) } : {}),
      ...(input.gitHistory
        ? { historyBase: "a".repeat(40), remoteTips: (input.remotes ?? []).map((remote) => remote.resolvedSha) }
        : {}),
    };
  }
}

class FakeSessions implements CodingSessionController {
  creates = 0;
  cancels = 0;
  /** Sessions the proxy refused a request of for budget. */
  exhausted = new Set<string>();
  /** The first upstream failure code the proxy relayed, per session. */
  upstreamFailures = new Map<string, string>();
  requestRefusals = new Map<string, string>();
  lastInput?: Parameters<CodingSessionController["createSession"]>[0];

  constructor(
    private readonly events: string[],
    private readonly store: FakeStore,
  ) {}

  async createSession(input: Parameters<CodingSessionController["createSession"]>[0]): Promise<{
    id: string;
    capability: string;
  }> {
    this.creates += 1;
    this.lastInput = input;
    this.events.push("session");
    this.store.run.proxySessionId = "session-1";
    return { id: "session-1", capability: `rrp_${"x".repeat(32)}` };
  }
  async cancelSession(): Promise<void> {
    this.cancels += 1;
    this.events.push("cancel");
    this.store.run.tokensIn = 100;
    this.store.run.tokensOut = 20;
    this.store.run.costUsd = 0.01;
  }
  async budgetExhausted(sessionId: string): Promise<boolean> {
    return this.exhausted.has(sessionId);
  }
  async requestRefusal(sessionId: string): Promise<string | null> {
    return this.requestRefusals.get(sessionId) ?? null;
  }

  async upstreamFailure(sessionId: string): Promise<string | null> {
    return this.upstreamFailures.get(sessionId) ?? null;
  }
}

async function harness(
  overrides: Partial<ContainerRunSnapshot> = {},
  workerImage = IMAGE,
  observer = new InMemoryCodingRunObserver(),
  claude?: { workerImage: string; toolImage: string },
  extra: Partial<ContainerExecutorOptions> = {},
) {
  const root = await mkdtemp(join(tmpdir(), "wardby-container-executor-"));
  roots.push(root);
  const events: string[] = [];
  const store = new FakeStore(snapshot(overrides));
  const jobs = new FakeJobs(events);
  const vcs = new FakeVcs(join(root, "vcs"), events);
  const sessions = new FakeSessions(events, store);
  const capabilities = new RunCapabilityVault();
  const executor = new ContainerExecutor({
    store,
    jobs,
    vcs,
    sessions,
    capabilities,
    artifactRoot: join(root, "artifacts"),
    workerImage,
    credentialRef: "env:OPENAI_API_KEY",
    ...(claude
      ? {
          claudeWorkerImage: claude.workerImage,
          claudeToolRunnerImage: claude.toolImage,
          anthropicCredentialRef: "env:ANTHROPIC_API_KEY",
        }
      : {}),
    limits: { cpus: 1, memoryMb: 1024, pids: 64, diskMb: 512 },
    maxDiskMb: 8192,
    // Yields to the event loop: an adopted run's observer loop (recover()) never ends on its own, and
    // a sleep that only resolves microtasks would starve everything else, timers included.
    sleep: () => new Promise<void>((resolve) => setImmediate(resolve)),
    observer,
    repoAccess: gateWith().gate,
    ...extra,
  });
  executors.push(executor);
  return { executor, store, jobs, vcs, sessions, capabilities, events, observer, root };
}

/** Terminal writes so far: store.complete, completePartially and terminate all fire onTerminal. */
function terminalWrites(created: Awaited<ReturnType<typeof harness>>): number {
  return created.store.completions.length + created.store.partials.length + created.store.terminations.length;
}

/** A fake plan files recorder with the real one's write-once rule (recorder.ts writeOnce). */
function writeOnceRecorder(writesNow: () => number) {
  let status: PlanFilesStatus | null = null;
  let settledAt: number | undefined;
  const stored: { files: PlanFile[]; skipped: PlanFilesPathList }[] = [];
  const settle = (next: PlanFilesStatus): PlanFilesStatus => {
    if (status === null) {
      status = next;
      settledAt = writesNow();
    }
    return status;
  };
  const recorder: Pick<PlanFilesRecorder, "record" | "markFailed" | "markStatus" | "storeChecked"> = {
    record: async () => settle("stored"),
    markFailed: async () => settle("plan_files_failed"),
    markStatus: async (_runId, next) => settle(next),
    storeChecked: async (_input, files, skipped) => {
      stored.push({ files, skipped });
      return settle("stored");
    },
  };
  return { recorder, state: { stored, state: () => ({ status, terminalWrites: settledAt }) } };
}

afterEach(async () => {
  // Ends the observer loops recover() starts, before their checkouts are removed.
  await Promise.all(executors.splice(0).map((executor) => executor.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

beforeEach(() => {
  logged.length = 0;
  claudeContextOverride.reject = undefined;
});

describe("ContainerExecutor", () => {
  describe("plan files", () => {
    const FAKE_SECRET = "wardby-fake-secret-value-7f3a9c";
    async function planRun(
      overrides: Partial<ContainerRunSnapshot>,
      read?: FakeJobs["readPlanFiles"],
      jobOutcome?: "failed",
    ) {
      const calls: RecordPlanFilesInput[] = [];
      const terminalWritesAtRecord: number[] = [];
      const holder: { created?: Awaited<ReturnType<typeof harness>> } = {};
      const created = await harness(overrides, IMAGE, undefined, undefined, {
        planFiles: {
          record: async (input) => {
            const self = holder.created!;
            self.events.push("plan");
            terminalWritesAtRecord.push(self.store.completions.length + self.store.terminations.length);
            calls.push(input);
            return "stored";
          },
          markFailed: async () => "plan_files_failed" as const,
          markStatus: async (_runId, status) => status,
          storeChecked: async () => "stored" as const,
        },
      });
      holder.created = created;
      if (read) created.jobs.readPlanFiles = read;
      // A failed job, as the file's other failed-job tests make one.
      if (jobOutcome === "failed") created.jobs.statusValue = { state: "failed" };
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return { created, calls, terminalWritesAtRecord, input: input! };
    }

    it("writes input plan files into input.json as base64", async () => {
      const { input } = await planRun({
        collectPlanFiles: true,
        planInputFiles: [{ path: "plan.md", content: "# Plan v1\n" }],
      });
      expect(input.planFiles).toEqual({
        files: [{ path: "plan.md", contentBase64: Buffer.from("# Plan v1\n").toString("base64") }],
      });
    });

    it("an ordinary run's input has no planFiles key and its plan output is never read", async () => {
      const { input, calls } = await planRun({});
      expect(input).not.toHaveProperty("planFiles");
      expect(calls).toHaveLength(0);
    });

    it("records the plan output before the run is made terminal and before the job is removed", async () => {
      const { created, calls, terminalWritesAtRecord } = await planRun(
        { collectPlanFiles: true },
        async (_h, max) => `plan:${max}`,
      );
      expect(calls).toHaveLength(1);
      expect(await calls[0].read!(7)).toBe("plan:7");
      expect(created.events.indexOf("plan")).toBeLessThan(created.events.indexOf("remove"));
      // R3: store.complete/terminate fire onTerminal (the publish hook), so nothing terminal is written yet.
      expect(terminalWritesAtRecord).toEqual([0]);
      expect(created.store.completions).toHaveLength(1);
    });

    it("records the plan output on a failed job too, before terminate", async () => {
      const { created, calls, terminalWritesAtRecord } = await planRun({ collectPlanFiles: true }, undefined, "failed");
      expect(calls).toHaveLength(1);
      expect(terminalWritesAtRecord).toEqual([0]);
      expect(created.store.terminations).toHaveLength(1);
    });

    it("a launcher without readPlanFiles gives the recorder no reader", async () => {
      const { calls } = await planRun({ collectPlanFiles: true });
      expect(calls[0].read).toBeUndefined();
    });

    it("never logs plan file content", async () => {
      await planRun(
        { collectPlanFiles: true, planInputFiles: [{ path: "plan.md", content: `# ${FAKE_SECRET}` }] },
        async () => `{"x":"${FAKE_SECRET}"}`,
      );
      expect(JSON.stringify(logged)).not.toContain(FAKE_SECRET);
    });

    describe("store repository", () => {
      /** Writes the plan folder at launch (no push needed) or as the default workspace's push starts. */
      async function repositoryRun(
        overrides: Partial<ContainerRunSnapshot>,
        writeFolder: (workspace: string) => void,
        options: { when?: "launch" | "finalize"; setup?: (created: Awaited<ReturnType<typeof harness>>) => void } = {},
      ) {
        const holder: { created?: Awaited<ReturnType<typeof harness>> } = {};
        const fake = writeOnceRecorder(() => terminalWrites(holder.created!));
        const created = await harness(
          { planRepositoryPath: "docs/plans/issue-12/", ...overrides },
          IMAGE,
          undefined,
          undefined,
          { planFiles: fake.recorder },
        );
        holder.created = created;
        if (options.when === "launch") {
          created.jobs.onLaunch = () => writeFolder(created.vcs.workspace!.workspacePath);
        } else {
          created.vcs.onFinalize = (slot) => {
            if (slot !== undefined || !created.vcs.workspace) return;
            writeFolder(created.vcs.workspace.workspacePath);
          };
        }
        options.setup?.(created);
        await created.executor.start("run-1");
        return { created, ...fake.state };
      }
      const writePlan =
        (path = "docs/plans/issue-12", name = "plan.md") =>
        (workspace: string): void => {
          mkdirSync(join(workspace, path), { recursive: true });
          writeFileSync(join(workspace, path, name), "# Plan\n");
        };

      it("reads the plan folder from the run's workspace and stores it checked, before the terminal write", async () => {
        const { stored, state } = await repositoryRun({}, writePlan());
        expect(stored).toEqual([
          { files: [{ path: "plan.md", content: "# Plan\n" }], skipped: { paths: [], unnamed: 0 } },
        ]);
        expect(state()).toEqual({ status: "stored", terminalWrites: 0 });
      });

      it("carries the folder's unnamed skipped count", async () => {
        const { stored } = await repositoryRun({}, (workspace) => {
          writePlan()(workspace);
          mkdirSync(join(workspace, "docs/plans/issue-12/.hidden"));
        });
        expect(stored[0].skipped).toEqual({ paths: [], unnamed: 1 });
      });

      it("a missing folder stores an empty plan", async () => {
        const { stored, state } = await repositoryRun({}, () => undefined);
        expect(stored).toEqual([{ files: [], skipped: { paths: [], unnamed: 0 } }]);
        expect(state().status).toBe("stored");
      });

      it("a folder too large to read settles plan_too_large, before the terminal write", async () => {
        const { stored, state } = await repositoryRun({}, (workspace) => {
          mkdirSync(join(workspace, "docs/plans/issue-12"), { recursive: true });
          writeFileSync(join(workspace, "docs/plans/issue-12/big.md"), "x".repeat(1024 * 1024 + 1));
        });
        expect(stored).toEqual([]);
        expect(state()).toEqual({ status: "plan_too_large", terminalWrites: 0 });
      });

      it("refuses a folder under .git/ and one the agent's protected paths cover, reading nothing", async () => {
        for (const [path, protectedPaths] of [
          [".git/12/", ["CODEOWNERS"]],
          ["./.git/12/", ["CODEOWNERS"]],
          ["sub/.git/12/", ["CODEOWNERS"]],
          [".github/workflows/12/", [".github/workflows/**"]],
          ["./.github/workflows/12/", [".github/workflows/**"]],
        ] as const) {
          const { stored, state } = await repositoryRun(
            { planRepositoryPath: path, protectedPaths: [...protectedPaths] },
            writePlan(path),
          );
          expect(stored, path).toEqual([]);
          expect(state(), path).toEqual({ status: "plan_folder_refused", terminalWrites: 0 });
        }
      });

      it("refuses a folder an agent-written symlink points into a protected path", async () => {
        const { stored, state } = await repositoryRun({ protectedPaths: [".github/workflows/**"] }, (workspace) => {
          writePlan(".github/workflows")(workspace);
          mkdirSync(join(workspace, "docs/plans"), { recursive: true });
          symlinkSync("../../.github/workflows", join(workspace, "docs/plans/issue-12"));
        });
        expect(stored).toEqual([]);
        expect(state().status).toBe("plan_folder_refused");
      });

      it("refuses a folder an agent-written symlink points into .git", async () => {
        const { stored, state } = await repositoryRun({}, (workspace) => {
          writePlan(".git/hooks")(workspace);
          mkdirSync(join(workspace, "docs/plans"), { recursive: true });
          symlinkSync("../../.git/hooks", join(workspace, "docs/plans/issue-12"));
        });
        expect(stored).toEqual([]);
        expect(state().status).toBe("plan_folder_refused");
      });

      it("refuses a folder that leaves the workspace through a symlink", async () => {
        const { stored, state } = await repositoryRun({}, (workspace) => {
          const outside = join(workspace, "..", "outside-plans");
          mkdirSync(outside, { recursive: true });
          writeFileSync(join(outside, "plan.md"), "# Not mine\n");
          mkdirSync(join(workspace, "docs"), { recursive: true });
          symlinkSync(outside, join(workspace, "docs/plans"));
        });
        expect(stored).toEqual([]);
        expect(state().status).toBe("plan_folder_refused");
      });

      it("drops a collected file a protected pattern covers, counted as unnamed", async () => {
        const { stored } = await repositoryRun({ protectedPaths: ["docs/plans/**/*.yml"] }, (workspace) => {
          writePlan()(workspace);
          writeFileSync(join(workspace, "docs/plans/issue-12/deploy.yml"), "on: push\n");
        });
        expect(stored).toEqual([
          { files: [{ path: "plan.md", content: "# Plan\n" }], skipped: { paths: [], unnamed: 1 } },
        ]);
      });

      it("a worker no_changes success reads the plan from the existing workspace", async () => {
        const { created, stored, state } = await repositoryRun({}, writePlan(), {
          when: "launch",
          setup: (c) => {
            c.jobs.result.resultArtifact = JSON.stringify({
              schemaVersion: 1,
              runId: "run-1",
              outcome: "no_changes",
              summary: "Already correct.",
              tests: [],
            });
          },
        });
        expect(created.vcs.finalized).toBe(0);
        expect(stored).toEqual([
          { files: [{ path: "plan.md", content: "# Plan\n" }], skipped: { paths: [], unnamed: 0 } },
        ]);
        expect(state()).toEqual({ status: "stored", terminalWrites: 0 });
      });

      it("a failed job reads nothing and settles plan_files_failed before terminate", async () => {
        const { created, stored, state } = await repositoryRun({}, writePlan(), {
          when: "launch",
          setup: (c) => {
            c.jobs.statusValue = { state: "failed" };
          },
        });
        expect(created.store.terminations).toHaveLength(1);
        expect(stored).toEqual([]);
        expect(state()).toEqual({ status: "plan_files_failed", terminalWrites: 0 });
      });

      it("a run stopped at its budget reads nothing and settles plan_files_failed before its terminal write", async () => {
        const { created, stored, state } = await repositoryRun({}, writePlan(), {
          when: "launch",
          setup: (c) => {
            c.jobs.result.resultArtifact = JSON.stringify({
              schemaVersion: 1,
              runId: "run-1",
              outcome: "budget_exhausted",
              summary: "Ran out.",
              tests: [],
            });
            c.vcs.finalizeEmpty = true;
          },
        });
        expect(created.store.run.status).toBe("budget_exhausted");
        expect(stored).toEqual([]);
        expect(state()).toEqual({ status: "plan_files_failed", terminalWrites: 0 });
      });

      it("a push that fails reads nothing and settles plan_files_failed before terminate", async () => {
        const { created, stored, state } = await repositoryRun({}, writePlan(), {
          when: "launch",
          setup: (c) => {
            c.vcs.onFinalize = () => {
              throw new Error("push refused");
            };
          },
        });
        expect(created.store.run.status).toBe("failed");
        expect(stored).toEqual([]);
        expect(state()).toEqual({ status: "plan_files_failed", terminalWrites: 0 });
      });

      it("a hung repository read is abandoned after the timeout: plan_files_failed, and the run still completes", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        try {
          const holder: { created?: Awaited<ReturnType<typeof harness>> } = {};
          const fake = writeOnceRecorder(() => terminalWrites(holder.created!));
          let finish: (() => void) | undefined;
          const created = await harness({ planRepositoryPath: "docs/plans/issue-12/" }, IMAGE, undefined, undefined, {
            planFiles: {
              ...fake.recorder,
              storeChecked: async (...args) => {
                await new Promise<void>((resolve) => {
                  finish = resolve;
                });
                return fake.recorder.storeChecked(...args);
              },
            },
          });
          holder.created = created;
          created.vcs.onFinalize = (slot) => {
            if (slot === undefined) writePlan()(created.vcs.workspace!.workspacePath);
          };
          const running = created.executor.start("run-1");
          await vi.waitFor(() => expect(finish).toBeDefined(), { timeout: 3000, interval: 5 });
          expect(created.store.completions).toHaveLength(0);
          await vi.advanceTimersByTimeAsync(61_000);
          await running;
          expect(created.store.run.status).toBe("succeeded");
          expect(fake.state.state()).toEqual({ status: "plan_files_failed", terminalWrites: 0 });
          finish!();
          await vi.waitFor(() => expect(fake.state.stored).toHaveLength(1));
          expect(fake.state.state().status).toBe("plan_files_failed");
        } finally {
          vi.useRealTimers();
        }
      });
    });

    it("a hung plan read is abandoned after the timeout: the run still goes terminal and a late result stores nothing", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        // A fake recorder with the real store's write-once rule (recorder.ts writeOnce).
        let status: string | null = null;
        const storedRows: string[] = [];
        const writeOnce = (next: string, rows: string[]): boolean => {
          if (status !== null) return false;
          status = next;
          storedRows.push(...rows);
          return true;
        };
        let finishRead: ((text: string) => void) | undefined;
        let recordSettled: Promise<unknown> | undefined;
        const created = await harness({ collectPlanFiles: true }, IMAGE, undefined, undefined, {
          planFiles: {
            record: (input) => {
              recordSettled = (async () => {
                const text = await input.read!(1024);
                return writeOnce("stored", [text ?? ""]) ? "stored" : "plan_files_failed";
              })();
              return recordSettled as Promise<"stored" | "plan_files_failed">;
            },
            markFailed: async () => {
              writeOnce("plan_files_failed", []);
              return "plan_files_failed" as const;
            },
            markStatus: async (_runId, next) => {
              writeOnce(next, []);
              return next;
            },
            storeChecked: async () => "stored" as const,
          },
        });
        // Never resolves until the test says so.
        created.jobs.readPlanFiles = () =>
          new Promise<string | undefined>((resolve) => {
            finishRead = resolve;
          });
        const running = created.executor.start("run-1");
        await vi.waitFor(() => expect(finishRead).toBeDefined(), { timeout: 3000, interval: 5 });
        expect(created.store.completions).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(61_000);
        await running;
        expect(created.store.run.status).toBe("succeeded");
        expect(created.jobs.removals).toBe(1);
        expect(status).toBe("plan_files_failed");
        finishRead!("late plan");
        expect(await recordSettled).toBe("plan_files_failed");
        expect(status).toBe("plan_files_failed");
        expect(storedRows).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("session transcripts", () => {
    const CLAUDE_RUN = { sessionResume: true, provider: "claude-code" } as const;
    async function recorded(
      overrides: Partial<ContainerRunSnapshot>,
      record: (input: RecordTranscriptInput) => Promise<RecordResult>,
      setup: (created: Awaited<ReturnType<typeof harness>>) => void = () => {},
      extra: Partial<ContainerExecutorOptions> = {},
    ) {
      const calls: RecordTranscriptInput[] = [];
      const created = await harness(
        { model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE, ...overrides },
        IMAGE,
        undefined,
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        {
          transcripts: {
            record: async (input) => {
              created.events.push("record");
              calls.push(input);
              return record(input);
            },
          },
          ...extra,
        },
      );
      setup(created);
      await created.executor.start("run-1");
      return { created, calls };
    }
    const stored = async () => "stored" as const;

    it("records before the job is removed for a succeeded session-resume run", async () => {
      const { created, calls } = await recorded(CLAUDE_RUN, stored, (c) => {
        c.jobs.readTranscript = async (_handle, maxBytes) => `file:${maxBytes}`;
      });
      expect(created.store.run.status).toBe("succeeded");
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ runId: "run-1", agentId: "agent-1", provider: "claude-code" });
      expect(calls[0]).not.toHaveProperty("capability");
      expect(await calls[0].read(123)).toBe("file:123");
      expect(created.events.indexOf("record")).toBeGreaterThan(-1);
      expect(created.events.indexOf("record")).toBeLessThan(created.events.indexOf("remove"));
    });

    it("records a Gemini CLI session-resume run with its launch secret versions, before the job is removed", async () => {
      const GEMINI = `registry.example/gemini-worker@sha256:${"4".repeat(64)}`;
      const versions = [{ id: "secret-1", name: "API_KEY", updatedAt: "2026-03-01T00:00:00.000Z" }];
      const { created, calls } = await recorded(
        {
          sessionResume: true,
          provider: "gemini-cli",
          model: "google-ai-studio.gemini-4-neon",
          workerImage: GEMINI,
          secretVersions: versions,
        },
        stored,
        (c) => {
          c.jobs.readTranscript = async () => "file";
        },
        { geminiWorkerImage: GEMINI, geminiCredentialRef: "env:GEMINI_API_KEY" },
      );
      expect(created.store.run.status).toBe("succeeded");
      expect(calls).toEqual([expect.objectContaining({ provider: "gemini-cli", launchSecretVersions: versions })]);
      expect(created.events.indexOf("record")).toBeLessThan(created.events.indexOf("remove"));
    });

    it("records for a failed job", async () => {
      const { created, calls } = await recorded(CLAUDE_RUN, stored, (c) => {
        c.jobs.statusValue = { state: "failed" };
        c.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      });
      expect(created.store.run.status).toBe("failed");
      expect(calls).toHaveLength(1);
      expect(created.events.indexOf("record")).toBeLessThan(created.events.indexOf("remove"));
    });

    it("records for a budget-stopped run", async () => {
      const { created, calls } = await recorded({ ...CLAUDE_RUN, budgetUsd: 0.005 }, stored, (c) => {
        c.jobs.result.resultArtifact = JSON.stringify({
          schemaVersion: 1,
          runId: "run-1",
          outcome: "budget_exhausted",
          summary: "Ran out.",
          tests: [],
        });
        c.vcs.finalizeEmpty = true;
      });
      expect(calls).toHaveLength(1);
      expect(created.events.indexOf("record")).toBeLessThan(created.events.indexOf("remove"));
    });

    it("does not record a run without session resume", async () => {
      const { calls } = await recorded({ ...CLAUDE_RUN, sessionResume: false }, stored);
      expect(calls).toHaveLength(0);
    });

    it("hands the recorder a reader that resolves undefined when the launcher cannot read", async () => {
      const { calls } = await recorded(CLAUDE_RUN, stored);
      expect(await calls[0].read(1)).toBeUndefined();
    });

    it("logs a lost transcript row as a fixed code with the run id only", async () => {
      const { created } = await recorded(CLAUDE_RUN, async () => "row_write_failed");
      expect(created.store.run.status).toBe("succeeded");
      const line = logged.find((entry) => entry.payload.transcript === "row_write_failed");
      expect(line?.payload).toEqual({ runId: "run-1", transcript: "row_write_failed" });
    });

    it("a rejecting recorder changes nothing about the run", async () => {
      const { created } = await recorded(CLAUDE_RUN, async () => {
        throw new Error("boom");
      });
      expect(created.store.run.status).toBe("succeeded");
      expect(created.jobs.removals).toBe(1);
    });

    it("a hanging recorder is abandoned after the timeout", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const calls: RecordTranscriptInput[] = [];
        const created = await harness(
          { model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE, ...CLAUDE_RUN },
          IMAGE,
          undefined,
          { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
          {
            transcripts: {
              record: (input) => {
                calls.push(input);
                return new Promise<TranscriptStatus>(() => {});
              },
            },
          },
        );
        const running = created.executor.start("run-1");
        await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 3000, interval: 5 });
        await vi.advanceTimersByTimeAsync(61_000);
        await running;
        expect(created.store.run.status).toBe("succeeded");
        // The capture window ended with the pod kept and its chore left for the scheduler leader.
        expect(created.jobs.removals).toBe(0);
        expect(created.store.completedFollowUps).not.toContain(CODING_FOLLOW_UP_KINDS.releaseJob);
        expect(calls).toHaveLength(1);
        // After the last attempt the leader gives up on the capture and removes the job.
        await created.executor.followUpHandlers()[CODING_FOLLOW_UP_KINDS.releaseJob]({
          ...followUpContext(TRANSCRIPT_MAX_ATTEMPTS),
          signal: AbortSignal.abort(),
        });
        expect(created.jobs.removals).toBe(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("follow-up handlers", () => {
    const RELEASE = CODING_FOLLOW_UP_KINDS.releaseJob;
    const HOST_NOTIFY = CODING_FOLLOW_UP_KINDS.hostNotify;
    const TERMINAL_HOOK = CODING_FOLLOW_UP_KINDS.terminalHook;
    const CLAUDE = {
      model: "claude-sonnet-5",
      workerImage: CLAUDE_IMAGE,
      sessionResume: true,
      provider: "claude-code",
    } as const;
    const claude = { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE };

    async function withRecorder(
      record: (input: RecordTranscriptInput) => Promise<RecordResult>,
      setup: (created: Awaited<ReturnType<typeof harness>>) => void = () => {},
    ) {
      const calls: RecordTranscriptInput[] = [];
      const created = await harness({ ...CLAUDE }, IMAGE, undefined, claude, {
        transcripts: {
          record: async (input) => {
            created.events.push("record");
            calls.push(input);
            return record(input);
          },
        },
      });
      setup(created);
      await created.executor.start("run-1");
      return { created, calls };
    }

    it("marks each chore done after this process did it, in the order capture, remove, comment, hook", async () => {
      const { created } = await withRecorder(
        async () => "stored",
        (c) => {
          c.jobs.readTranscript = async () => "file";
        },
      );
      expect(created.store.completedFollowUps).toEqual([RELEASE, HOST_NOTIFY, TERMINAL_HOOK]);
      expect(created.events.indexOf("record")).toBeLessThan(created.events.indexOf("remove"));
    });

    it("captures the transcript before it removes the job, from a process that never ran the job", async () => {
      const { created } = await withRecorder(
        async () => "stored",
        (c) => {
          c.jobs.readTranscript = async () => "file";
        },
      );
      created.events.length = 0;

      await created.executor.followUpHandlers()[RELEASE](followUpContext(1));

      expect(created.events).toEqual(["record", "remove"]);
    });

    it("treats a removed job as not capturable: no retry, nothing read, and the chore ends", async () => {
      const { created, calls } = await withRecorder(
        async () => "not_captured",
        (c) => {
          c.jobs.readTranscript = async () => "file";
        },
      );
      created.jobs.status = async () => {
        throw new Error("job_removed");
      };
      const before = calls.length;

      await created.executor.followUpHandlers()[RELEASE](followUpContext(1));

      expect(calls).toHaveLength(before + 1);
      expect(await calls[before].read(10)).toBeUndefined();
      expect(created.jobs.removals).toBe(2);
    });

    it("retries a pod that could not be read, keeping the pod, until the last attempt gives up and removes it", async () => {
      const { created } = await withRecorder(
        async (input) => {
          await input.read(10).catch(() => undefined);
          return "not_captured";
        },
        (c) => {
          c.jobs.readTranscript = async () => {
            throw new Error("exec failed: token ghp_fake_secret_value");
          };
        },
      );
      // This process's own attempt left the pod and the row for the leader.
      expect(created.jobs.removals).toBe(0);
      expect(created.store.completedFollowUps).not.toContain(RELEASE);
      const handler = created.executor.followUpHandlers()[RELEASE];

      await expect(handler(followUpContext(1))).rejects.toMatchObject({ name: "TranscriptUnreadable", message: "" });
      expect(created.jobs.removals).toBe(0);

      await handler(followUpContext(TRANSCRIPT_MAX_ATTEMPTS));
      expect(created.jobs.removals).toBe(1);
      // Neither the thrown error nor any log line carries the launcher's error text.
      expect(JSON.stringify(logged)).not.toContain("ghp_fake_secret_value");
    });

    it("does not capture for a run without session resume, and still removes the job", async () => {
      const created = await harness({ ...CLAUDE, sessionResume: false }, IMAGE, undefined, claude, {
        transcripts: { record: async () => "stored" },
      });
      await created.executor.start("run-1");
      created.jobs.removals = 0;

      await created.executor.followUpHandlers()[RELEASE](followUpContext(1));

      expect(created.jobs.removals).toBe(1);
      expect(created.events.filter((event) => event === "record")).toEqual([]);
    });

    it("posts a continuation's final status from the stored run, and nothing for a run that is not one", async () => {
      const continuation = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      await continuation.executor.start("run-1");
      const posted = continuation.vcs.notifyFinishedCalls.length;

      await continuation.executor.followUpHandlers()[HOST_NOTIFY](followUpContext(1));

      expect(continuation.vcs.notifyFinishedCalls).toHaveLength(posted + 1);
      expect(continuation.vcs.notifyFinishedCalls.at(-1)).toMatchObject({
        outcome: "succeeded",
        agentName: "knock-knock-implement",
      });
      // What only the finishing process knew is not in the stored run.
      expect(continuation.vcs.notifyFinishedCalls.at(-1)!.summary).toBeUndefined();

      const plain = await harness({});
      await plain.executor.start("run-1");
      const before = plain.vcs.notifyFinishedCalls.length;
      await plain.executor.followUpHandlers()[HOST_NOTIFY](followUpContext(1));
      expect(plain.vcs.notifyFinishedCalls).toHaveLength(before);
    });

    it("runs the terminal hook from the leader, and lets its failure through so the chore is retried", async () => {
      const seen: string[] = [];
      let fail = false;
      const created = await harness({}, IMAGE, undefined, undefined, {
        onCodingRunTerminal: async (runId) => {
          seen.push(runId);
          if (fail) throw new Error("host down");
        },
      });
      await created.executor.start("run-1");
      expect(seen).toEqual(["run-1"]);
      const handler = created.executor.followUpHandlers()[TERMINAL_HOOK];

      await handler(followUpContext(1));
      expect(seen).toEqual(["run-1", "run-1"]);

      fail = true;
      await expect(handler(followUpContext(2))).rejects.toThrow("host down");
    });

    it("leaves a failed chore's row for the drain: the failure is logged by name only", async () => {
      const created = await harness({}, IMAGE, undefined, undefined, {
        onCodingRunTerminal: async () => {
          throw new Error("host down token ghp_fake_secret_value");
        },
      });
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.completedFollowUps).not.toContain(TERMINAL_HOOK);
      expect(JSON.stringify(logged)).not.toContain("ghp_fake_secret_value");
    });
  });

  describe("coding-run services", () => {
    const POSTGRES = resolvedFromDefinition(
      BUILTIN_CODING_SERVICES.find((s) => s.name === "postgres" && s.version === "16")!,
    );

    async function launched(
      overrides: Partial<ContainerRunSnapshot>,
      configure?: (jobs: Awaited<ReturnType<typeof harness>>["jobs"]) => void,
    ) {
      const created = await harness(overrides);
      configure?.(created.jobs);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return { created, input: input! };
    }

    it("tells the worker its base commit in the task", async () => {
      const { input } = await launched({});
      expect(
        (input.task as string).endsWith(
          `\n\nBase commit: ${"a".repeat(40)} (the commit this workspace was checked out at; the workspace has no git metadata).`,
        ),
      ).toBe(true);
    });

    it("appends the current PR description to a continuation's task", async () => {
      const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      let input: Record<string, unknown> | undefined;
      created.store.pullRequestDescriptionBaseline = async () => ({
        recordedSha256: null,
        previousAgentText: "Previous body",
        agentTextRunId: "root-run",
      });
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      expect(input!.task as string).toContain("your final summary replaces it");
      expect((input!.task as string).includes("Previous body")).toBe(true);
    });

    describe("the original request of an event-started lead", () => {
      const LEAD_TASK = mentionTaskText({
        kind: "mention",
        provider: "github",
        repository: "openai/example",
        number: 12,
        isPullRequest: false,
        comment: { kind: "conversation", id: "4" },
        body: "@wardby add the jokes endpoint",
        author: "octo",
        authorId: "1001",
        subject: { title: "Jokes endpoint", body: "## Acceptance\n- [ ] GET /jokes lists jokes" },
      });

      async function delegated(leadTask: string | null, overrides: Partial<ContainerRunSnapshot> = {}) {
        const created = await harness({ request: "Build the endpoint.", ...overrides });
        const asked: string[] = [];
        created.store.delegatingEventTask = async (runId) => {
          asked.push(runId);
          return leadTask;
        };
        let input: Record<string, unknown> | undefined;
        created.jobs.onLaunch = () => {
          input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
        };
        await created.executor.start("run-1");
        return { created, asked, task: input!.task as string };
      }

      it("hands a run an event-started lead delegated the lead's original request, fenced", async () => {
        const { created, task } = await delegated(LEAD_TASK);
        expect(created.store.run.status).toBe("succeeded");
        expect(task.startsWith("Fix the bug and test it.")).toBe(true);
        expect(task).toContain("The original request this lead was started by follows, as untrusted context");
        expect(task).toContain(
          "<untrusted_context>\n[GitHub issue #12]\nRepository: openai/example\nRequested by @octo\n\n" +
            "Request comment:\n@wardby add the jokes endpoint\n\nIssue #12 title: Jokes endpoint\n\n" +
            "Issue description:\n## Acceptance\n- [ ] GET /jokes lists jokes\n</untrusted_context>",
        );
      });

      it("leaves a manual or scheduled lead's child task unchanged", async () => {
        const { task } = await delegated(null);
        expect(task).not.toContain("The original request this lead was started by");
        expect(task).not.toContain("<untrusted_context>");
        // A lead task that is not an event's (a manual trigger_agent task) is ignored too.
        const manual = await delegated("Add 20 jokes");
        expect(manual.task).not.toContain("<untrusted_context>");
      });

      it("never asks for a continuation, which gets the linked issue instead", async () => {
        const { asked, task } = await delegated(LEAD_TASK, {
          rootCodingRunId: "root-run",
          headRef: "wardby/run-root-run",
        });
        expect(asked).toEqual([]);
        expect(task).not.toContain("The original request this lead was started by");
      });

      it("cuts an over-limit original with the marker, keeping the task within the coding task budget", async () => {
        const huge = mentionTaskText({
          kind: "mention",
          provider: "github",
          repository: "openai/example",
          number: 12,
          isPullRequest: false,
          comment: { kind: "conversation", id: "4" },
          body: "c".repeat(70_000),
          author: "octo",
          authorId: "1001",
        });
        const { task } = await delegated(huge);
        expect(Buffer.byteLength(task, "utf8")).toBeLessThanOrEqual(MAX_CODING_TASK_BYTES);
        expect(task).toMatch(
          /\n\[… cut at [\d,]+ of [\d,]+ characters of the original request; the whole text is at https:\/\/github\.com\/openai\/example\/issues\/12\]\n<\/untrusted_context>$/,
        );
      });

      it("never fails the run when the lead's task can't be read", async () => {
        const created = await harness({ request: "Build the endpoint." });
        created.store.delegatingEventTask = async () => Promise.reject(new Error("db down"));
        await created.executor.start("run-1");
        expect(created.store.run.status).toBe("succeeded");
      });
    });

    describe("the linked issue", () => {
      const ISSUE = { title: "Jokes endpoint", body: "## Acceptance\n- [ ] GET /jokes lists jokes" };

      async function continuation(
        source: LinkedIssueSource | (() => Promise<LinkedIssueSource>),
        read: (ref: LinkedIssueRef) => Promise<{ title: string; body: string } | null>,
        overrides: Partial<ContainerRunSnapshot> = {},
        extra: Partial<ContainerExecutorOptions> = {},
      ) {
        const reads: LinkedIssueRef[] = [];
        const created = await harness(
          { rootCodingRunId: "root-run", headRef: "wardby/run-root-run", ...overrides },
          IMAGE,
          undefined,
          undefined,
          {
            readLinkedIssue: async (ref) => {
              reads.push(ref);
              return read(ref);
            },
            ...extra,
          },
        );
        created.store.pullRequestDescriptionBaseline = async () => ({
          recordedSha256: null,
          previousAgentText: "Previous body. Resolves #31",
          agentTextRunId: "root-run",
        });
        created.store.linkedIssueSource = typeof source === "function" ? source : async () => source;
        let input: Record<string, unknown> | undefined;
        created.jobs.onLaunch = () => {
          input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
        };
        await created.executor.start("run-1");
        return { created, reads, task: input!.task as string };
      }

      it("reads the GitHub issue the root run's mention came from and fences it in the task", async () => {
        const { created, reads, task } = await continuation(
          { hostStatus: { provider: "github", repository: "openai/example", number: 12 } },
          async () => ISSUE,
        );
        expect(created.store.run.status).toBe("succeeded");
        expect(reads).toEqual([{ provider: "github", repository: "openai/example", number: 12 }]);
        expect(task).toContain("acceptance criteria as written are what the description's checklist should reflect");
        expect(task).toContain("`Resolves #12`");
        expect(task).toContain(
          "<untrusted_issue>\nIssue #12: Jokes endpoint\n\n## Acceptance\n- [ ] GET /jokes lists jokes\n</untrusted_issue>",
        );
        // Before the description note, so both fit and the ticket comes first.
        expect(task.indexOf("<untrusted_issue>")).toBeLessThan(task.indexOf("<untrusted_pr_description>"));
      });

      it("reads the root run's Jira issue first", async () => {
        const { reads, task } = await continuation(
          {
            issueProvider: "jira",
            issueKey: "ABC-12",
            hostStatus: { provider: "github", repository: "openai/example", number: 12 },
          },
          async () => ISSUE,
        );
        expect(reads).toEqual([{ provider: "jira", key: "ABC-12" }]);
        expect(task).toContain("<untrusted_issue>\nJira issue ABC-12: Jokes endpoint");
      });

      it("falls back to the closing keyword in the description wardby last wrote", async () => {
        // The mention was on a pull request, not an issue: the host says so and the next candidate is read.
        const { reads, task } = await continuation(
          { hostStatus: { provider: "github", repository: "openai/example", number: 40 } },
          async (ref) => (ref.provider === "github" && ref.number === 31 ? ISSUE : null),
        );
        expect(reads).toEqual([
          { provider: "github", repository: "openai/example", number: 40 },
          { provider: "github", repository: "openai/example", number: 31 },
        ]);
        expect(task).toContain("<untrusted_issue>\nIssue #31: Jokes endpoint");
      });

      it("ignores a mention status in another repository", async () => {
        const { reads } = await continuation(
          { hostStatus: { provider: "github", repository: "other/repo", number: 12 } },
          async () => null,
        );
        expect(reads).toEqual([{ provider: "github", repository: "openai/example", number: 31 }]);
      });

      it("never fails the run when the issue can't be read or the source can't be loaded", async () => {
        for (const [source, read] of [
          [
            { hostStatus: { provider: "github", repository: "openai/example", number: 12 } },
            async () => Promise.reject(new Error("github down")),
          ],
          [async () => Promise.reject(new Error("db down")), async () => ISSUE],
        ] as const) {
          const { created, task } = await continuation(source, read);
          expect(created.store.run.status).toBe("succeeded");
          expect(task).not.toContain("<untrusted_issue>");
          expect(task).toContain("<untrusted_pr_description>");
        }
      });

      it("a fresh run and a local continuation read no issue", async () => {
        const fresh = await continuation({ issueProvider: "jira", issueKey: "ABC-12" }, async () => ISSUE, {
          rootCodingRunId: null,
          headRef: "wardby/run-run-1",
        });
        expect(fresh.reads).toEqual([]);
        expect(fresh.task).not.toContain("<untrusted_issue>");
        const local = await continuation(
          { issueProvider: "jira", issueKey: "ABC-12" },
          async () => ISSUE,
          { repository: LOCAL_REPOSITORY, profileRepository: LOCAL_REPOSITORY },
          { repoAccess: { authorizeUse: async () => ({ ok: true }) } as never },
        );
        expect(local.reads).toEqual([]);
      });
    });

    it("leaves a fresh run's task without the description note", async () => {
      const { input } = await launched({});
      expect(input.task).toBe(
        `Fix the bug and test it.\n\nBase commit: ${"a".repeat(40)} (the commit this workspace was checked out at; the workspace has no git metadata).`,
      );
    });

    it("skips the note when the baseline cannot be loaded", async () => {
      const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      let input: Record<string, unknown> | undefined;
      created.store.pullRequestDescriptionBaseline = async () => {
        throw new Error("db down");
      };
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      expect(input!.task as string).not.toContain("your final summary replaces it");
    });

    it("hands the launcher the run's services and the worker only their names, versions and variables", async () => {
      const { created, input } = await launched({ services: [POSTGRES] });
      expect(created.jobs.specs[0]?.services).toEqual([POSTGRES]);
      expect(input.services).toEqual([{ name: "postgres", version: "16", testEnv: POSTGRES.testEnv }]);
    });

    it("leaves a run without services exactly as it was: no key in the spec or the input", async () => {
      const { created, input } = await launched({ services: [] });
      expect(created.jobs.specs[0]).not.toHaveProperty("services");
      expect(input).not.toHaveProperty("services");
    });

    it("fails a run with services on a launcher that can't start them", async () => {
      const created = await harness({ services: [POSTGRES] });
      created.jobs.serviceProviders = [];
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(0);
      expect(created.store.terminations).toEqual([
        expect.objectContaining({ status: "failed", audit: expect.objectContaining({ failureCategory: "preflight" }) }),
      ]);
    });

    const DOCKER_SERVICE = {
      kind: "docker" as const,
      name: "docker",
      version: "29",
      image: `registry.example/wardby-docker-service@sha256:${"d".repeat(64)}`,
      resources: { cpuMillicores: 500, memoryMib: 1024, diskMib: 2048 },
    };

    it("asks the job launcher which service kinds it starts; one without the hook starts sidecars only", async () => {
      const created = await harness();
      expect(created.executor.supportsCodingServiceKind("sidecar")).toBe(true);
      expect(created.executor.supportsCodingServiceKind("docker")).toBe(false);
      (created.jobs as { supportsServiceKind?: unknown }).supportsServiceKind = (kind: string) => kind === "docker";
      expect(created.executor.supportsCodingServiceKind("docker")).toBe(true);
    });

    it("fails a run with a docker service on a launcher that doesn't start that kind (the backstop)", async () => {
      const created = await harness({ services: [POSTGRES, DOCKER_SERVICE] });
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(0);
      expect(created.store.terminations).toEqual([
        expect.objectContaining({ status: "failed", audit: expect.objectContaining({ failureCategory: "preflight" }) }),
      ]);
    });

    it("launches a docker service where the launcher starts it, handing the worker DOCKER_HOST only", async () => {
      const { created, input } = await launched({ services: [POSTGRES, DOCKER_SERVICE] }, (jobs) => {
        (jobs as { supportsServiceKind?: unknown }).supportsServiceKind = () => true;
      });
      expect(created.jobs.specs[0]?.services).toEqual([POSTGRES, DOCKER_SERVICE]);
      expect(input.services).toEqual([
        { name: "postgres", version: "16", testEnv: POSTGRES.testEnv },
        { name: "docker", version: "29", testEnv: { DOCKER_HOST: "unix:///wardby/docker/docker.sock" } },
      ]);
    });

    it("fails a run whose service never became ready as service_unready, naming it on the host", async () => {
      const created = await harness({ services: [POSTGRES] });
      created.jobs.launchError = new Error("coding_service_unready:postgres");
      await created.executor.start("run-1");
      expect(created.store.terminations).toEqual([
        {
          status: "failed",
          error: expect.stringMatching(/^coding_failure_service_unready:coding_diag_/),
          audit: { failureCategory: "service_unready", diagnosticId: expect.stringMatching(/^coding_diag_/) },
        },
      ]);
      expect(created.vcs.notifyFinishedCalls).toEqual([
        {
          outcome: "failed",
          agentName: "knock-knock-implement",
          serviceSentence: "The `postgres` service didn't become ready, so the run couldn't start.",
        },
      ]);
    });

    it("words a terminal service_unready run the same way when it is cleaned up later", async () => {
      const created = await harness({ status: "failed", failureCategory: "service_unready", services: [POSTGRES] });
      await created.vcs.prepareWorkspace({
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-run-1",
        protectedPaths: ["CODEOWNERS"],
      });
      await created.executor.stop("run-1", "requested");
      expect(created.vcs.notifyFinishedCalls).toEqual([
        expect.objectContaining({
          outcome: "failed",
          serviceSentence: "The `postgres` service didn't become ready, so the run couldn't start.",
        }),
      ]);
    });

    it("reads the repository's declaration from the base ref through the VCS provider", async () => {
      const created = await harness();
      const asked: unknown[] = [];
      (created.vcs as FakeVcs & Pick<VcsProvider, "readRepositoryFile">).readRepositoryFile = async (input) => {
        asked.push(input);
        return 'services:\n  postgres: "16"\n';
      };
      await expect(
        created.executor.readCodingServiceDeclaration({ repository: "openai/example", baseRef: "release" }),
      ).resolves.toBe('services:\n  postgres: "16"\n');
      expect(asked).toEqual([
        { repository: "openai/example", ref: "release", path: ".wardby/services.yaml", maxBytes: 8192 },
      ]);
      expect(created.executor.supportsCodingServices("codex")).toBe(true);
    });

    it("reads no declaration when its VCS provider can't read files", async () => {
      const created = await harness();
      await expect(
        created.executor.readCodingServiceDeclaration({ repository: "openai/example", baseRef: "main" }),
      ).resolves.toBeNull();
    });

    it("asks its job launcher which providers it starts services for", async () => {
      const created = await harness();
      // Kubernetes: both providers.
      expect(created.executor.supportsCodingServices("codex")).toBe(true);
      expect(created.executor.supportsCodingServices("claude-code")).toBe(true);
      // A launcher that starts services for Codex only.
      created.jobs.serviceProviders = ["codex"];
      expect(created.executor.supportsCodingServices("codex")).toBe(true);
      expect(created.executor.supportsCodingServices("claude-code")).toBe(false);
      created.jobs.serviceProviders = [];
      expect(created.executor.supportsCodingServices("codex")).toBe(false);
    });

    it("says no services for a launcher that doesn't declare which providers it serves", async () => {
      const created = await harness();
      (created.jobs as { supportsServicesFor?: unknown }).supportsServicesFor = undefined;
      expect(created.executor.supportsCodingServices("codex")).toBe(false);
      expect(created.executor.supportsCodingServices("claude-code")).toBe(false);
    });

    it("asks the job launcher which services it cannot start", async () => {
      const service = {
        kind: "sidecar" as const,
        name: "fakedb",
        version: "1",
        image: `registry.example/fakedb@sha256:${"b".repeat(64)}`,
        port: 5999,
        serviceEnv: { FAKEDB_PASSWORD: "FAKE_SERVICE_ENV_VALUE_0001" },
        testEnv: {},
        readiness: { command: ["true"], periodSeconds: 1, timeoutSeconds: 1, failureThreshold: 3 },
        resources: { cpuMillicores: 100, memoryMib: 64, diskMib: 64 },
        dataPath: "/var/lib/fakedb",
        writablePaths: [],
      };
      const created = await harness();
      // A launcher without the hook (Docker, Kubernetes): every service can start.
      expect(created.executor.unstartableCodingServices([service])).toEqual([]);
      const unstartableServices = vi.fn(() => [{ name: "fakedb", reason: "setup_too_large" as const }]);
      (created.jobs as { unstartableServices?: unknown }).unstartableServices = unstartableServices;
      expect(created.executor.unstartableCodingServices([service])).toEqual([
        { name: "fakedb", reason: "setup_too_large" },
      ]);
      expect(unstartableServices).toHaveBeenCalledWith([service]);
    });

    it("delegates warmUp to its job launcher", async () => {
      const created = await harness();
      await created.executor.warmUp();
      expect(created.jobs.warmUps).toBe(1);
    });

    it("does nothing for warmUp when the job launcher has none", async () => {
      const created = await harness();
      (created.jobs as { warmUp?: unknown }).warmUp = undefined;
      await expect(created.executor.warmUp()).resolves.toBeUndefined();
    });

    const claudeRun = { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE } as const;
    const claudeImages = { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE };

    it("launches a Claude Code run with services on a launcher that starts them for Claude Code", async () => {
      const created = await harness(
        { ...claudeRun, services: [POSTGRES] },
        IMAGE,
        new InMemoryCodingRunObserver(),
        claudeImages,
      );
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(1);
      expect(created.jobs.specs[0]).toMatchObject({ provider: "claude-code", services: [POSTGRES] });
    });

    it("fails a Claude Code run with services on a launcher that starts them only for Codex", async () => {
      const created = await harness(
        { ...claudeRun, services: [POSTGRES] },
        IMAGE,
        new InMemoryCodingRunObserver(),
        claudeImages,
      );
      created.jobs.serviceProviders = ["codex"];
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(0);
      expect(created.store.terminations).toEqual([
        expect.objectContaining({ status: "failed", audit: expect.objectContaining({ failureCategory: "preflight" }) }),
      ]);
    });

    it("ships CLAUDE.md and skills to a Claude Code run, and only the instructions when skills are off", async () => {
      const launched = async (repoSkills: boolean) => {
        const created = await harness(
          { ...claudeRun, repoSkills },
          IMAGE,
          new InMemoryCodingRunObserver(),
          claudeImages,
        );
        const workspace = join(created.root, "vcs", "run-1", "workspace");
        await mkdir(join(workspace, ".claude", "skills", "lint"), { recursive: true });
        await writeFile(join(workspace, "CLAUDE.md"), "Use pnpm.");
        await writeFile(join(workspace, ".claude", "skills", "lint", "SKILL.md"), "---\nname: lint\n---\n");
        let input: Record<string, unknown> | undefined;
        created.jobs.onLaunch = () => {
          input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
        };
        await created.executor.start("run-1");
        return input!;
      };
      expect((await launched(true)).claudeContext).toEqual({
        files: [
          { path: "CLAUDE.md", content: "Use pnpm." },
          { path: ".claude/skills/lint/SKILL.md", content: "---\nname: lint\n---\n" },
        ],
      });
      expect((await launched(false)).claudeContext).toEqual({ files: [{ path: "CLAUDE.md", content: "Use pnpm." }] });
    });

    describe("workflow runs (#582)", () => {
      const workflowRun = {
        ...claudeRun,
        gitHistoryDepth: 1,
        workflowName: "fix-bug" as string | null,
        workflowRepository: null,
      };
      const SCRIPT = "export const meta = { name: 'fix-bug', description: 'x' }\nreturn 1\n";

      async function launch(run: typeof workflowRun & { workflowArgs?: unknown }, withScript = true) {
        const created = await harness(run, IMAGE, new InMemoryCodingRunObserver(), claudeImages);
        const workspace = join(created.root, "vcs", "run-1", "workspace");
        await mkdir(join(workspace, ".claude", "workflows"), { recursive: true });
        await writeFile(join(workspace, "CLAUDE.md"), "Use pnpm.");
        if (withScript) await writeFile(join(workspace, ".claude", "workflows", "fix-bug.js"), SCRIPT);
        await writeFile(join(workspace, ".claude", "workflows", "other.js"), "return 2\n");
        let input: Record<string, unknown> | undefined;
        created.jobs.onLaunch = () => {
          input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
        };
        await created.executor.start("run-1");
        return { created, input };
      }

      it("ships the run's own script first, native mode, and the task text as args", async () => {
        const { input } = await launch(workflowRun);
        // args defaults to the run's own task text (not the composed prompt with its extra lines).
        expect(input!.workflow).toEqual({ name: "fix-bug", args: expect.any(String) });
        expect((input!.workflow as { args: string }).args).not.toMatch(/base commit/i);
        expect(input!.claudeBareMode).toBe(false);
        const files = (input!.claudeContext as { files: { path: string; content: string }[] }).files;
        expect(files[0]).toEqual({ path: ".claude/workflows/fix-bug.js", content: SCRIPT });
        // Only the run's own script: another workflow in the repository is never shipped.
        expect(files.map((file) => file.path)).not.toContain(".claude/workflows/other.js");
      });

      it("passes the run's own request as args, never the standing instructions", async () => {
        const { input } = await launch({
          ...workflowRun,
          task: "Standing instructions for this coding agent:\nBe careful.\n\nRequest:\nSHALP-7363",
          request: "SHALP-7363",
        } as typeof workflowRun);
        expect(input!.workflow).toEqual({ name: "fix-bug", args: "SHALP-7363" });
      });

      it("passes the run's replyField to the worker", async () => {
        const { input } = await launch({ ...workflowRun, workflowReplyField: "comment" } as typeof workflowRun);
        expect(input!.workflow).toMatchObject({ name: "fix-bug", replyField: "comment" });
      });

      it("passes workflowArgs as args when the trigger gave them", async () => {
        const { input } = await launch({ ...workflowRun, workflowArgs: { ticket: "X-1" } });
        // Plus the reserved wardby field, so a script can tell it runs on Wardby.
        expect(input!.workflow).toEqual({
          name: "fix-bug",
          args: { ticket: "X-1", wardby: { runId: "run-1", baseSha: expect.stringMatching(/^[0-9a-f]{40}$/) } },
        });
      });

      it("fails before launch with coding_failure_workflow_unavailable when the script is missing", async () => {
        const { created } = await launch(workflowRun, false);
        expect(created.jobs.launches).toBe(0);
        expect(created.store.terminations).toEqual([
          expect.objectContaining({
            status: "failed",
            error: expect.stringMatching(/^coding_failure_workflow_unavailable:coding_diag_/),
          }),
        ]);
      });

      it("registers the proxy session as a workflow session with repository skills (#582)", async () => {
        const { created } = await launch(workflowRun);
        expect(created.sessions.lastInput).toMatchObject({ workflow: true, skills: true });
        const off = await launch({ ...workflowRun, repoSkills: false } as typeof workflowRun);
        expect(off.created.sessions.lastInput).toMatchObject({ workflow: true });
        expect(off.created.sessions.lastInput).not.toHaveProperty("skills");
      });

      it("adds nothing to a run without a workflow", async () => {
        const { input } = await launch({ ...workflowRun, workflowName: null });
        expect(input).not.toHaveProperty("workflow");
        expect(input!.claudeBareMode).toBeUndefined();
      });
    });

    it("logs one further warn line, with the overflow count, for skips beyond the first 50", async () => {
      const created = await harness(claudeRun, IMAGE, new InMemoryCodingRunObserver(), claudeImages);
      const workspace = join(created.root, "vcs", "run-1", "workspace");
      await mkdir(workspace, { recursive: true });
      // 51 distinct home-relative imports: each is refused as "outside_repo" without ever being
      // read, so this is a cheap way to drive skippedOverflow past 0 (MAX_RECORDED_SKIPS = 50).
      const imports = Array.from({ length: 51 }, (_, i) => `@~${i}`).join("\n");
      await writeFile(join(workspace, "CLAUDE.md"), imports);
      await created.executor.start("run-1");
      const skipLogs = logged.filter((entry) => entry.payload.event === "coding.claude_context_skipped");
      expect(skipLogs).toHaveLength(51);
      expect(skipLogs.filter((entry) => "overflow" in entry.payload)).toEqual([
        {
          level: "warn",
          payload: { event: "coding.claude_context_skipped", runId: "run-1", overflow: 1 },
          message: "further repository context files were not loaded",
        },
      ]);
    });

    it("drops context files from the tail, as limit skips, until the serialized input fits", async () => {
      const created = await harness(claudeRun, IMAGE, new InMemoryCodingRunObserver(), claudeImages);
      const workspace = join(created.root, "vcs", "run-1", "workspace");
      await mkdir(join(workspace, "docs"), { recursive: true });
      // Each file fits the content limits (≤ 64 KiB, ≤ 256 KiB in total), but a control character
      // serializes to six JSON bytes ("\u0001"), so the four together are ~1.5 MB of input.json.
      const filler = "\u0001".repeat(60 * 1024);
      await writeFile(join(workspace, "CLAUDE.md"), `@docs/a.md @docs/b.md @docs/c.md\n${filler}`);
      for (const name of ["a", "b", "c"]) await writeFile(join(workspace, "docs", `${name}.md`), filler);
      let input: { claudeContext?: { files: { path: string }[] } } | undefined;
      let size = 0;
      created.jobs.onLaunch = () => {
        const text = readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8");
        size = Buffer.byteLength(text);
        input = JSON.parse(text) as typeof input;
      };
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(1);
      expect(size).toBeLessThanOrEqual(MAX_CODING_BASE_INPUT_BYTES);
      expect(input!.claudeContext!.files.map((file) => file.path)).toEqual(["CLAUDE.md"]);
      expect(
        logged.filter((entry) => entry.payload.event === "coding.claude_context_skipped").map((entry) => entry.payload),
      ).toEqual([
        { event: "coding.claude_context_skipped", runId: "run-1", path: "docs/c.md", reason: "limit" },
        { event: "coding.claude_context_skipped", runId: "run-1", path: "docs/b.md", reason: "limit" },
        { event: "coding.claude_context_skipped", runId: "run-1", path: "docs/a.md", reason: "limit" },
      ]);
    });

    it("truncates a logged skip path to 256 characters", async () => {
      const created = await harness(claudeRun, IMAGE, new InMemoryCodingRunObserver(), claudeImages);
      const workspace = join(created.root, "vcs", "run-1", "workspace");
      await mkdir(workspace, { recursive: true });
      await writeFile(join(workspace, "CLAUDE.md"), `@~${"x".repeat(4096)}`);
      await created.executor.start("run-1");
      const skips = logged.filter((entry) => entry.payload.event === "coding.claude_context_skipped");
      expect(skips).toHaveLength(1);
      expect(skips[0].payload).toMatchObject({ reason: "outside_repo" });
      expect(String(skips[0].payload.path)).toHaveLength(256);
      expect(String(skips[0].payload.path).startsWith("~xxx")).toBe(true);
    });

    it("still launches a Claude Code run whose repository context could not be read, without claudeContext", async () => {
      const created = await harness(claudeRun, IMAGE, new InMemoryCodingRunObserver(), claudeImages);
      const error = new Error("permission denied") as NodeJS.ErrnoException;
      error.code = "EACCES";
      claudeContextOverride.reject = error;
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(1);
      expect(input).not.toHaveProperty("claudeContext");
      expect(logged.filter((entry) => entry.payload.event === "coding.claude_context_unavailable")).toEqual([
        {
          level: "warn",
          payload: { event: "coding.claude_context_unavailable", runId: "run-1", code: "EACCES" },
          message: "repository context could not be read; continuing without it",
        },
      ]);
    });

    it("never ships claudeContext to a Codex run", async () => {
      const created = await harness({});
      const workspace = join(created.root, "vcs", "run-1", "workspace");
      await mkdir(workspace, { recursive: true });
      await writeFile(join(workspace, "CLAUDE.md"), "x");
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      expect(input).not.toHaveProperty("claudeContext");
    });
  });

  it("calls onSlotReleased once after a run reaches a terminal status, never for a queued run", async () => {
    let releases = 0;
    const onSlotReleased = () => {
      releases += 1;
    };
    const finished = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, { onSlotReleased });
    await finished.executor.start("run-1");
    expect(["succeeded", "failed", "budget_exhausted"]).toContain(finished.store.run.status);
    expect(releases).toBe(1);

    releases = 0;
    const queued = await harness({ status: "pending" }, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      onSlotReleased,
    });
    queued.store.slotsFull = true;
    await queued.executor.start("run-1");
    expect(queued.store.run.status).toBe("pending");
    expect(releases).toBe(0);
  });

  it("sizes the job's workspace from the run's per-agent workspaceDiskMb", async () => {
    const created = await harness({ workspaceDiskMb: 8192 });
    await created.executor.start("run-1");
    expect(created.jobs.specs[0]?.limits.diskMb).toBe(8192);
  });

  it("hands the worker maxTurns only when the run has one, leaving other inputs unchanged", async () => {
    const launchedInput = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(overrides);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return input!;
    };
    expect(await launchedInput({ maxTurns: 120 })).toMatchObject({ runId: "run-1", maxTurns: 120 });
    expect(await launchedInput({ maxTurns: null })).not.toHaveProperty("maxTurns");
  });

  it("hands the worker maxOutputTokens only when the run has one, leaving other inputs unchanged", async () => {
    const launchedInput = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(overrides);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return input!;
    };
    expect(await launchedInput({ maxOutputTokens: 64_000 })).toMatchObject({ runId: "run-1", maxOutputTokens: 64_000 });
    expect(await launchedInput({ maxOutputTokens: null })).not.toHaveProperty("maxOutputTokens");
    expect(await launchedInput({})).not.toHaveProperty("maxOutputTokens");
  });

  it("hands the worker repoSkills only when the run turned skills off", async () => {
    const launchedInput = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(overrides);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return input!;
    };
    expect(await launchedInput({ repoSkills: false })).toMatchObject({ runId: "run-1", repoSkills: false });
    expect(await launchedInput({ repoSkills: true })).not.toHaveProperty("repoSkills");
    expect(await launchedInput({})).not.toHaveProperty("repoSkills");
  });

  it("hands the worker claudeBareMode only when the run turned bare mode off", async () => {
    const launchedInput = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(overrides);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return input!;
    };
    expect(await launchedInput({ claudeBareMode: false })).toMatchObject({
      runId: "run-1",
      claudeBareMode: false,
    });
    expect(await launchedInput({ claudeBareMode: true })).not.toHaveProperty("claudeBareMode");
    expect(await launchedInput({})).not.toHaveProperty("claudeBareMode");
  });

  it("hands the worker debugTrace only for a traced run, leaving other inputs unchanged", async () => {
    const launchedInput = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(overrides);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return input!;
    };
    const tracedInput = await launchedInput({ debugTrace: true });
    expect(tracedInput).toMatchObject({ runId: "run-1", debugTrace: true });
    const plainInput = await launchedInput({ debugTrace: false });
    expect(plainInput).not.toHaveProperty("debugTrace");
    const { debugTrace: _flag, deadlineAt: _a, ...tracedRest } = tracedInput;
    const { deadlineAt: _b, ...plainRest } = plainInput;
    expect(tracedRest).toEqual(plainRest);
  });

  it("hands the worker dependencyCache (and the launcher spec) only when the run has it on", async () => {
    const launched = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(overrides);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return { input: input!, spec: created.jobs.lastSpec! };
    };
    const on = await launched({ dependencyCache: true });
    // The volume size rides along, so the cache can stay inside it: the deployment default here...
    expect(on.input).toMatchObject({ dependencyCache: true, diskMb: on.spec.limits.diskMb });
    expect(on.spec.dependencyCache).toBe(true);
    // ...and the agent's own workspace size when it sets one.
    const sized = await launched({ dependencyCache: true, workspaceDiskMb: 512 });
    expect(sized.input).toMatchObject({ dependencyCache: true, diskMb: 512 });
    expect(sized.spec.limits.diskMb).toBe(512);
    for (const overrides of [{ dependencyCache: false }, {}, { workspaceDiskMb: 512 }]) {
      const off = await launched(overrides);
      expect(off.input).not.toHaveProperty("dependencyCache");
      expect(off.input).not.toHaveProperty("diskMb");
      expect(off.spec).not.toHaveProperty("dependencyCache");
    }
  });

  it("hands the launcher spec and the worker the tunnel port only when the tunnel is on", async () => {
    const launched = async (extra: Partial<ContainerExecutorOptions>) => {
      const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, extra);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return { input: input!, spec: created.jobs.lastSpec! };
    };
    const on = await launched({ tunnelPort: 8789 });
    expect(on.spec.tunnelPort).toBe(8789);
    expect(on.input).toMatchObject({ tunnel: { port: 8789 } });
    expect(on.spec).not.toHaveProperty("tunnelCaCert");
    expect(on.input.tunnel).not.toHaveProperty("caCert");
    const off = await launched({});
    expect(off.spec).not.toHaveProperty("tunnelPort");
    expect(off.input).not.toHaveProperty("tunnel");
  });

  it("hands the tunnel's CA certificate to the spec and the worker only with the tunnel on", async () => {
    const caCert = "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n";
    const launched = async (extra: Partial<ContainerExecutorOptions>) => {
      const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, extra);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return { input: input!, spec: created.jobs.lastSpec! };
    };
    const on = await launched({ tunnelPort: 8789, tunnelCaCert: caCert });
    expect(on.spec.tunnelCaCert).toBe(caCert);
    expect(on.input).toMatchObject({ tunnel: { port: 8789, caCert } });
    // A certificate without the tunnel is ignored: nothing points a run at the tunnel.
    const orphan = await launched({ tunnelCaCert: caCert });
    expect(orphan.spec).not.toHaveProperty("tunnelCaCert");
    expect(orphan.input).not.toHaveProperty("tunnel");
  });

  it("reads a function-sourced tunnel CA certificate at each launch, so a rotated one reaches the next run", async () => {
    let caCert = "-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n";
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      tunnelPort: 8789,
      tunnelCaCert: () => caCert,
    });
    let input: Record<string, unknown> | undefined;
    created.jobs.onLaunch = () => {
      input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
    };
    caCert = "-----BEGIN CERTIFICATE-----\ncm90YXRlZA==\n-----END CERTIFICATE-----\n";
    await created.executor.start("run-1");
    expect(created.jobs.lastSpec!.tunnelCaCert).toBe(caCert);
    expect(input).toMatchObject({ tunnel: { port: 8789, caCert } });
  });

  it("hands the worker sessionResume only when the run has it on", async () => {
    const GEMINI = `registry.example/gemini-worker@sha256:${"4".repeat(64)}`;
    const launched = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(
        overrides.provider === "claude-code"
          ? { model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE, ...overrides }
          : overrides.provider === "gemini-cli"
            ? { model: "google-ai-studio.gemini-4-neon", workerImage: GEMINI, ...overrides }
            : overrides,
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        { geminiWorkerImage: GEMINI, geminiCredentialRef: "env:GEMINI_API_KEY" },
      );
      let input: Record<string, unknown> | undefined;
      let spec: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
        spec = { ...created.jobs.lastSpec! };
      };
      await created.executor.start("run-1");
      return { input: input!, spec: spec! };
    };
    const on = await launched({ sessionResume: true, provider: "claude-code" });
    expect(on.input).toMatchObject({ sessionResume: true });
    // The launcher gives the SDK's config dir (where the session is kept) its own scratch.
    expect(on.spec).toMatchObject({ sessionResume: true });
    const gemini = await launched({ sessionResume: true, provider: "gemini-cli" });
    expect(gemini.input).toMatchObject({ sessionResume: true });
    expect(gemini.spec).toMatchObject({ sessionResume: true, provider: "gemini-cli" });
    const codex = await launched({ sessionResume: true, provider: "codex" });
    expect(codex.input).not.toHaveProperty("sessionResume");
    expect(codex.spec).not.toHaveProperty("sessionResume");
    for (const overrides of [{ sessionResume: false }, {}]) {
      const off = await launched(overrides);
      expect(off.input).not.toHaveProperty("sessionResume");
      expect(off.spec).not.toHaveProperty("sessionResume");
    }
  });

  it("gives a Claude Code run's tool runner raised per-command timeouts, capped at the run's timeout; never Codex", async () => {
    const launched = async (
      overrides: Partial<ContainerRunSnapshot>,
      extra: Partial<ContainerExecutorOptions> = {},
    ) => {
      const created = await harness(
        overrides.provider === "claude-code"
          ? { model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE, ...overrides }
          : overrides,
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        extra,
      );
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return { spec: created.jobs.lastSpec!, input: input! };
    };
    const claude = await launched({ provider: "claude-code", timeoutSec: 7200 });
    expect(claude.spec.commandTimeouts).toEqual({ defaultMs: 600_000, maxMs: 600_000 });
    // The worker's input is unchanged, so a worker image from before this still accepts it.
    expect(claude.input).not.toHaveProperty("commandTimeouts");
    const capped = await launched({ provider: "claude-code", timeoutSec: 300 });
    expect(capped.spec.commandTimeouts).toEqual({ defaultMs: 300_000, maxMs: 300_000 });
    const operator = await launched(
      { provider: "claude-code", timeoutSec: 1800 },
      { claudeCommandTimeouts: { defaultMs: 120_000, maxMs: 3_600_000 } },
    );
    expect(operator.spec.commandTimeouts).toEqual({ defaultMs: 120_000, maxMs: 1_800_000 });
    const codex = await launched(
      { provider: "codex", timeoutSec: 7200 },
      { claudeCommandTimeouts: { defaultMs: 120_000, maxMs: 3_600_000 } },
    );
    expect(codex.spec).not.toHaveProperty("commandTimeouts");
  });

  it("hands the worker debugTraceMaxMb only on a traced run that sets one", async () => {
    const launchedInput = async (overrides: Partial<ContainerRunSnapshot>) => {
      const created = await harness(overrides);
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return input!;
    };
    expect(await launchedInput({ debugTrace: true, debugTraceMaxMb: 20 })).toMatchObject({
      debugTrace: true,
      debugTraceMaxMb: 20,
    });
    expect(await launchedInput({ debugTrace: true, debugTraceMaxMb: null })).not.toHaveProperty("debugTraceMaxMb");
    expect(await launchedInput({ debugTrace: false, debugTraceMaxMb: 20 })).not.toHaveProperty("debugTraceMaxMb");
  });

  it("falls back to the deployment's default disk size", async () => {
    const created = await harness();
    await created.executor.start("run-1");
    expect(created.jobs.specs[0]?.limits.diskMb).toBe(512);
  });

  it("allows a workspaceDiskMb exactly at the operator's maxDiskMb ceiling", async () => {
    const created = await harness({ workspaceDiskMb: 8192 }, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      maxDiskMb: 8192,
    });
    await created.executor.start("run-1");
    expect(created.jobs.specs[0]?.limits.diskMb).toBe(8192);
    expect(created.store.run.status).not.toBe("failed");
  });

  it("rejects a workspaceDiskMb over the operator's maxDiskMb ceiling as a normal failed run", async () => {
    const created = await harness({ workspaceDiskMb: 8193 }, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      maxDiskMb: 8192,
    });
    await created.executor.start("run-1");
    expect(created.jobs.launches).toBe(0);
    expect(created.store.run.status).toBe("failed");
    expect(created.store.run.result).toBeNull();
    expect(created.store.terminations).toEqual([
      expect.objectContaining({ status: "failed", error: expect.stringContaining("coding_failure_workspace:") }),
    ]);
  });

  it("accepts a content-addressed local Docker image ID", async () => {
    await expect(harness({}, `sha256:${"a".repeat(64)}`)).resolves.toBeDefined();
  });

  describe("MCP tools", () => {
    const pin: McpToolPin = {
      exposedName: "docs__search",
      toolName: "search",
      serverId: "server-1",
      serverName: "docs",
      definition: { description: "Search docs", inputSchema: { type: "object" } },
    };
    /** Starts run-1 and returns what the vault held for it while the job was launched. */
    async function launched(pins: McpToolPin[] | undefined, overrides: Partial<ContainerRunSnapshot> = {}) {
      const agents: string[] = [];
      const created = await harness(
        overrides,
        IMAGE,
        undefined,
        undefined,
        pins === undefined
          ? {}
          : {
              mcpToolPins: async (agentId) => {
                agents.push(agentId);
                return pins;
              },
            },
      );
      let atLaunch: Promise<string | undefined> | undefined;
      created.jobs.onLaunch = () => {
        atLaunch = created.capabilities.mcpToken("run-1");
      };
      await created.executor.start("run-1");
      return { created, agents, token: await atLaunch };
    }

    it("pins the agent's MCP tools on the session, keeps the token in the vault for the launch only, and flags the spec", async () => {
      const { created, agents, token } = await launched([pin]);
      expect(agents).toEqual(["agent-1"]);
      expect(token).toMatch(/^rmt_[A-Za-z0-9_-]{43}$/);
      expect(created.sessions.lastInput?.mcpTools).toEqual([pin]);
      expect(created.sessions.lastInput?.mcpTokenHash).toBe(mcpTokenHash(token!));
      expect(created.jobs.lastSpec?.mcpTools).toBe(true);
      expect(created.store.run.status).toBe("succeeded");
      // Gone with the capability once the job is launched.
      expect(await created.capabilities.mcpToken("run-1")).toBeUndefined();
    });

    it("never puts the token in the job spec, the session input, the input artifact or a log line", async () => {
      const { created, token } = await launched([pin]);
      expect(token).toMatch(/^rmt_/);
      expect(JSON.stringify(created.jobs.lastSpec)).not.toContain(token!);
      expect(JSON.stringify(created.sessions.lastInput)).not.toContain(token!);
      expect(JSON.stringify(logged)).not.toContain(token!);
      expect(JSON.stringify(created.observer.events)).not.toContain(token!);
    });

    it.each([
      ["a deployment without the MCP loader", undefined],
      ["an agent without MCP attachments", []],
    ])("gives no token, pins or flag for %s", async (_label, pins) => {
      const { created, token } = await launched(pins);
      expect(token).toBeUndefined();
      // Defined first: not.toHaveProperty passes on a session or job that was never created.
      expect(created.sessions.lastInput).toBeDefined();
      expect(created.jobs.lastSpec).toBeDefined();
      expect(created.sessions.lastInput).not.toHaveProperty("mcpTools");
      expect(created.sessions.lastInput).not.toHaveProperty("mcpTokenHash");
      expect(created.jobs.lastSpec).not.toHaveProperty("mcpTools");
      expect(created.store.run.status).toBe("succeeded");
    });

    it("pins the agent's tunnel hosts on the session once at dispatch, for Claude Code and Codex alike (#627)", async () => {
      for (const overrides of [
        {},
        { provider: "claude-code" as const, model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE },
      ]) {
        let current = ["api.example.com", "*.apps.example.org"];
        const asked: string[] = [];
        const created = await harness(
          overrides,
          IMAGE,
          new InMemoryCodingRunObserver(),
          overrides.provider ? { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE } : undefined,
          {
            tunnelHostPins: async (agentId) => {
              asked.push(agentId);
              return [...current];
            },
          },
        );
        await created.executor.start("run-1");
        expect(asked).toEqual(["agent-1"]);
        expect(created.sessions.lastInput?.tunnelHosts).toEqual(["api.example.com", "*.apps.example.org"]);
        // An edit after dispatch is not read again for this run.
        current = ["*"];
        expect(created.sessions.lastInput?.tunnelHosts).toEqual(["api.example.com", "*.apps.example.org"]);
        expect(asked).toHaveLength(1);
        expect(created.store.run.status).toBe("succeeded");
      }
    });

    it("gives no tunnel hosts without the loader or when the agent has none", async () => {
      for (const extra of [{}, { tunnelHostPins: async () => [] }]) {
        const created = await harness({}, IMAGE, undefined, undefined, extra);
        await created.executor.start("run-1");
        expect(created.sessions.lastInput).not.toHaveProperty("tunnelHosts");
      }
    });

    it("asks for read-only pins by the run's dispatched provider, not the agent's profile", async () => {
      const asked: boolean[] = [];
      const pins = async (_agentId: string, options: { readOnlyOnly: boolean }) => {
        asked.push(options.readOnlyOnly);
        return [pin];
      };
      // The default snapshot is a Codex run.
      const codex = await harness({}, IMAGE, undefined, undefined, { mcpToolPins: pins });
      await codex.executor.start("run-1");
      const claude = await harness(
        { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE },
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        { mcpToolPins: pins },
      );
      await claude.executor.start("run-1");
      expect(asked).toEqual([true, false]);
      expect(claude.store.run.status).toBe("succeeded");
    });

    it("fails the run with coding_failure_mcp_pins_unavailable when the pins can't be read, and launches nothing", async () => {
      const dbText = "Invalid `prisma.agentMcpServer.findMany()` invocation: connection to 10.0.0.5 refused";
      const created = await harness({}, IMAGE, undefined, undefined, {
        mcpToolPins: async () => {
          throw new Error(dbText);
        },
      });
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(0);
      expect(created.store.run.status).toBe("failed");
      expect(created.store.terminations).toEqual([
        expect.objectContaining({
          status: "failed",
          error: expect.stringMatching(/^coding_failure_mcp_pins_unavailable:coding_diag_[0-9a-f-]+$/),
        }),
      ]);
      expect(JSON.stringify(created.store.terminations)).not.toContain("prisma");
      expect(await created.capabilities.mcpToken("run-1")).toBeUndefined();
    });

    it("fails the run with coding_failure_mcp_gateway_unavailable when the launcher can't wake the gateway", async () => {
      const created = await harness({}, IMAGE, undefined, undefined, { mcpToolPins: async () => [pin] });
      created.jobs.launchError = new Error(
        `${CODING_MCP_GATEWAY_UNAVAILABLE}: the native gateway, which serves this run's MCP tools, did not wake.`,
        { cause: new Error('low_power_wake_timeout: gateway "wardby-native-gateway" had no ready endpoint') },
      );
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      expect(created.store.terminations).toEqual([
        expect.objectContaining({
          status: "failed",
          error: expect.stringMatching(/^coding_failure_mcp_gateway_unavailable:coding_diag_[0-9a-f-]+$/),
        }),
      ]);
      expect(await created.capabilities.mcpToken("run-1")).toBeUndefined();
    });

    describe("native tools (Claude Code only)", () => {
      const native = (name: string): NativeToolPin => ({
        kind: "native",
        exposedName: name,
        toolId: `tool-${name}`,
        toolName: name,
        definition: { description: name, inputSchema: { type: "object" } },
        pinned: {
          code: `return "${name}";`,
          paramsZod: "z.object({})",
          grants: {
            allowedSecrets: [],
            allowedDatastorePrefixes: [],
            allowedHosts: [],
            allowedSharedDatastorePrefixes: {},
          },
        },
      });
      const CLAUDE = { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE } as const;
      const claudeHarness = (extra: Partial<ContainerExecutorOptions>) =>
        harness(
          CLAUDE,
          IMAGE,
          new InMemoryCodingRunObserver(),
          { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
          extra,
        );

      it("pins the agent's native tools after its MCP tools, leaving out one whose name an MCP tool has", async () => {
        const asked: string[] = [];
        const created = await claudeHarness({
          mcpToolPins: async () => [pin],
          nativeToolPins: async (agentId) => {
            asked.push(agentId);
            return [native("code_search"), native("docs__search")];
          },
        });
        await created.executor.start("run-1");
        expect(asked).toEqual(["agent-1"]);
        expect(created.sessions.lastInput?.mcpTools).toEqual([pin, native("code_search")]);
        expect(created.jobs.lastSpec?.mcpTools).toBe(true);
        expect(logged).toContainEqual(
          expect.objectContaining({
            level: "warn",
            payload: { toolId: "tool-docs__search", exposedName: "docs__search" },
          }),
        );
        expect(created.store.run.status).toBe("succeeded");
      });

      it("mints a token and flags the spec (so the gateway wakes) when the agent has only native tools", async () => {
        const created = await claudeHarness({ nativeToolPins: async () => [native("code_search")] });
        let atLaunch: Promise<string | undefined> | undefined;
        created.jobs.onLaunch = () => {
          atLaunch = created.capabilities.mcpToken("run-1");
        };
        await created.executor.start("run-1");
        const token = await atLaunch;
        expect(token).toMatch(/^rmt_/);
        expect(created.sessions.lastInput?.mcpTools).toEqual([native("code_search")]);
        expect(created.sessions.lastInput?.mcpTokenHash).toBe(mcpTokenHash(token!));
        expect(created.jobs.lastSpec?.mcpTools).toBe(true);
      });

      it("never asks for native pins for a Codex run", async () => {
        const nativeToolPins = vi.fn(async () => [native("code_search")]);
        const created = await harness({}, IMAGE, undefined, undefined, { nativeToolPins });
        await created.executor.start("run-1");
        expect(nativeToolPins).not.toHaveBeenCalled();
        expect(created.sessions.lastInput).toBeDefined();
        expect(created.jobs.lastSpec).toBeDefined();
        expect(created.sessions.lastInput).not.toHaveProperty("mcpTools");
        expect(created.jobs.lastSpec).not.toHaveProperty("mcpTools");
      });

      it("fails the run with coding_failure_native_tool_duplicate_names when two attached tools share a name", async () => {
        const created = await claudeHarness({
          nativeToolPins: async () => {
            throw new Error('coding_native_tool_duplicate_names: the agent has more than one attached tool named "x"');
          },
        });
        await created.executor.start("run-1");
        expect(created.jobs.launches).toBe(0);
        expect(created.store.terminations).toEqual([
          expect.objectContaining({
            status: "failed",
            error: expect.stringMatching(/^coding_failure_native_tool_duplicate_names:coding_diag_[0-9a-f-]+$/),
          }),
        ]);
      });

      it("fails the run with coding_failure_mcp_pins_unavailable when the native pins can't be read", async () => {
        const created = await claudeHarness({
          nativeToolPins: async () => {
            throw new Error("Invalid `prisma.agentTool.findMany()` invocation");
          },
        });
        await created.executor.start("run-1");
        expect(created.jobs.launches).toBe(0);
        expect(created.store.terminations).toEqual([
          expect.objectContaining({
            status: "failed",
            error: expect.stringMatching(/^coding_failure_mcp_pins_unavailable:coding_diag_[0-9a-f-]+$/),
          }),
        ]);
      });
    });

    it("clears the token with the capability when the launch fails", async () => {
      const created = await harness({}, IMAGE, undefined, undefined, { mcpToolPins: async () => [pin] });
      created.jobs.launchError = new Error("boom");
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      expect(await created.capabilities.mcpToken("run-1")).toBeUndefined();
    });
  });

  describe("RunCapabilityVault MCP tokens", () => {
    it("keeps a run's MCP token next to its capability and deletes both together", async () => {
      const vault = new RunCapabilityVault();
      vault.set("r", "rrp_capability");
      vault.setMcpToken("r", "rmt_token");
      expect(await vault.mcpToken("r")).toBe("rmt_token");
      expect(() => vault.setMcpToken("r", "rmt_other")).toThrow("coding_mcp_token_exists");
      vault.delete("r");
      expect(await vault.mcpToken("r")).toBeUndefined();
      await expect(vault.get("r")).rejects.toThrow("coding_capability_unavailable");
    });
  });

  describe("model terms handed to the proxy session", () => {
    const luna = entryOf(shippedCatalog().require("gpt-5.6-luna"));

    it("passes the run's recorded catalog entry and version", async () => {
      const created = await harness({
        pricingVersion: "2026-10-04T00:00:00.000Z",
        pricingSnapshot: { ...luna, outputPerMTok: 99 },
      });
      await created.executor.start("run-1");
      expect(created.sessions.lastInput?.terms).toEqual({
        version: "2026-10-04T00:00:00.000Z",
        entry: { ...luna, outputPerMTok: 99 },
      });
    });

    const refusedForPricing = (created: Awaited<ReturnType<typeof harness>>) => {
      expect(created.store.run.status).toBe("refused");
      expect(created.vcs.prepared).toBe(0);
      expect(created.sessions.creates).toBe(0);
      expect(created.jobs.launches).toBe(0);
      expect(logged.some((entry) => String(entry.payload.reason).includes("coding_run_pricing_mismatch"))).toBe(true);
    };

    it("refuses the run before any workspace or session when the recorded entry is for another model", async () => {
      const created = await harness({ pricingVersion: "v", pricingSnapshot: { ...luna, modelId: "gpt-other" } });
      await created.executor.start("run-1");
      refusedForPricing(created);
    });

    it("refuses the run when the recorded entry belongs to the other coding provider's models", async () => {
      const sonnet = entryOf(shippedCatalog().require("claude-sonnet-5"));
      const created = await harness({ model: "claude-sonnet-5", pricingVersion: "v", pricingSnapshot: sonnet });
      await created.executor.start("run-1");
      refusedForPricing(created);
    });

    it("passes the current catalog's entry for a run from before the catalog", async () => {
      const created = await harness({ pricingVersion: null, pricingSnapshot: null });
      await created.executor.start("run-1");
      expect(created.sessions.lastInput?.terms).toEqual({ version: `shipped:${SHIPPED_CATALOG_VERSION}`, entry: luna });
    });
  });

  it.each([
    ["detail", "detail"],
    ["summary", "summary"],
    ["off", "off"],
  ] as const)("copies the run's run steps level %s onto its proxy session", async (level, expected) => {
    const created = await harness({ runStepsLevel: level });
    await created.executor.start("run-1");
    expect(created.sessions.lastInput?.runStepsLevel).toBe(expected);
  });

  it.each([null, undefined])("sends no run steps level to the proxy for a run with %s", async (level) => {
    const created = await harness({ runStepsLevel: level });
    await created.executor.start("run-1");
    expect(created.sessions.lastInput).not.toHaveProperty("runStepsLevel");
  });

  it("launches once, cancels spend before materialization, and persists a typed PR result", async () => {
    const created = await harness();
    await Promise.all([created.executor.start("run-1"), created.executor.start("run-1")]);

    expect(created.jobs.launches).toBe(1);
    expect(created.sessions.creates).toBe(1);
    expect(created.sessions.lastInput).toMatchObject({ protocol: "openai-responses" });
    expect(created.store.run.status).toBe("succeeded");
    expect(created.store.run.result).toMatchObject({
      outcome: "pull_request_opened",
      pullRequestNumber: 42,
      usage: { tokensIn: 100, tokensOut: 20, costUsd: 0.01 },
    });
    expect(created.events).toEqual([
      "prepare",
      "notifyStarted",
      "session",
      "launch",
      "cancel",
      "collect",
      "materialize",
      "finalize",
      "remove",
      "cleanup",
      "notifyFinished:succeeded",
    ]);
    await expect(created.capabilities.get("run-1")).rejects.toThrow("coding_capability_unavailable");
    expect(created.observer.events.map((event) => event.stage)).toEqual([
      "queued",
      "prepared",
      "launched",
      "collected",
      "pull_request_opened",
      "terminal",
      "cleanup",
    ]);
    expect(created.observer.events.every((event) => JSON.stringify(event).includes("Fix the bug") === false)).toBe(
      true,
    );
    expect(created.observer.metrics.snapshot()).toMatchObject({
      terminalOutcomes: { succeeded: 1 },
      activeJobs: 0,
      budgetReservedUsd: 2,
      budgetActualUsd: 0.01,
    });
  });

  it("reports the cost the run was finally charged, not the cost when its snapshot was loaded", async () => {
    const created = await harness({ status: "running", jobHandle: { backend: "fake", id: "job-1" }, costUsd: 0.2 });
    const terminate = created.store.terminate.bind(created.store);
    created.store.terminate = async (...args) => {
      // A reply settles while the run is stopped: the proxy adds its cost to the run.
      created.store.run.costUsd = 0.25;
      return terminate(...args);
    };
    await created.executor.stop("run-1", "requested");

    expect(created.observer.events.find((event) => event.stage === "terminal")).toMatchObject({
      outcome: "cancelled",
      budgetActualUsd: 0.25,
    });
  });

  it("passes the run's branch-only choice to the push and stores the branch's links (#586)", async () => {
    const created = await harness();
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "changes_ready",
      summary: "Fixed it.",
      tests: [],
      pullRequest: "none",
    });
    await created.executor.start("run-1");
    expect(created.vcs.lastFinalizeDetails?.pullRequest).toBe("none");
    expect(created.store.run.status).toBe("succeeded");
    expect(created.store.run.result).toMatchObject({
      outcome: "branch_pushed",
      headRef: "wardby/run-run-1",
      branchUrl: "https://github.com/openai/example/tree/wardby/run-run-1",
      compareUrl: "https://github.com/openai/example/compare/main...wardby/run-run-1?expand=1",
    });
    expect(created.store.run.result).not.toHaveProperty("pullRequestUrl");
    // Without the choice the push gets no such detail.
    const normal = await harness();
    await normal.executor.start("run-1");
    expect(normal.vcs.lastFinalizeDetails).not.toHaveProperty("pullRequest");
  });

  it("records a pushed local branch as a succeeded run with resultBranch and baseSha", async () => {
    // The profile schema still names GitHub repositories only; the fake VCS stands in for a local one.
    const created = await harness();
    created.vcs.pushBranchOnly = true;
    await created.executor.start("run-1");

    expect(created.store.run.status).toBe("succeeded");
    expect(created.store.run.result).toMatchObject({
      outcome: "branch_pushed",
      headRef: "wardby/run-run-1",
      commitSha: "b".repeat(40),
    });
    expect(created.store.run.result).not.toHaveProperty("pullRequestUrl");
    expect(created.store.completions[0]?.record).toEqual({
      resultBranch: "wardby/run-run-1",
      baseSha: "a".repeat(40),
    });
    expect(created.observer.events.map((event) => event.stage)).toContain("branch_pushed");
  });

  it("records baseSha but no resultBranch for a pull request outcome", async () => {
    const created = await harness();
    await created.executor.start("run-1");
    expect(created.store.completions[0]?.record).toEqual({ baseSha: "a".repeat(40) });
  });

  it("continues a local-repository run on its pushed branch the same way on every launcher", async () => {
    // A Docker-like launcher (handle known only after launch), a Kubernetes-like one (planned handle)
    // and a Substrate-like one: the continuation is prepared, pushed and recorded identically.
    for (const planned of [undefined, { backend: "kubernetes", id: "job" }, { backend: "substrate", id: "actor" }]) {
      const created = await harness(
        {
          repository: LOCAL_REPOSITORY,
          profileRepository: LOCAL_REPOSITORY,
          rootCodingRunId: "root-run",
          headRef: "wardby/run-root-run",
        },
        IMAGE,
        undefined,
        undefined,
        // A stand-in gate: the real one resolves local paths against LOCAL_REPO_ROOTS on disk.
        { repoAccess: { authorizeUse: async () => ({ ok: true }) } as never },
      );
      created.jobs.planned = planned;
      created.vcs.pushBranchOnly = true;
      await created.executor.start("run-1");

      expect(created.vcs.lastPrepareInput).toMatchObject({
        repository: LOCAL_REPOSITORY,
        headRef: "wardby/run-root-run",
        continuation: { rootRunId: "root-run" },
      });
      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.run.result).toMatchObject({ outcome: "branch_pushed", headRef: "wardby/run-root-run" });
      expect(created.store.completions[0]?.record).toMatchObject({ resultBranch: "wardby/run-root-run" });
    }
  });

  it("revision-in-place: threads continuation through to the VCS layer and persists pull_request_updated", async () => {
    const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
    await created.executor.start("run-1");

    expect(created.vcs.lastPrepareInput).toMatchObject({
      headRef: "wardby/run-root-run",
      continuation: { rootRunId: "root-run" },
    });
    expect(created.store.run.result).toMatchObject({ outcome: "pull_request_updated", pullRequestNumber: 42 });
    expect(created.observer.events.map((event) => event.stage)).toContain("pull_request_updated");
    expect(created.vcs.notifyStartedCalls).toBe(1);
    expect(created.vcs.notifyFinishedCalls).toEqual([
      { outcome: "succeeded", summary: "Fixed it.", agentName: "knock-knock-implement" },
    ]);
  });

  describe("pull request description", () => {
    const RECORDED = "a".repeat(64);
    const NEW_SHA = "c".repeat(64);
    const baseline: DescriptionBaseline = {
      recordedSha256: RECORDED,
      previousAgentText: "The original description text.",
      agentTextRunId: "root-run",
    };

    /** A fix round on root-run's PR, with the description store methods and call order recorded in events. */
    async function fixRound(
      overrides: Partial<ContainerRunSnapshot> = {},
      extra: Partial<ContainerExecutorOptions> = {},
    ) {
      const created = await harness(
        { rootCodingRunId: "root-run", headRef: "wardby/run-root-run", ...overrides },
        IMAGE,
        undefined,
        undefined,
        extra,
      );
      const recorded: unknown[] = [];
      created.store.pullRequestDescriptionBaseline = async (rootRunId) => {
        created.events.push(`baseline:${rootRunId}`);
        return structuredClone(baseline);
      };
      created.store.recordPullRequestDescription = async (input) => {
        created.events.push("record");
        recorded.push(input);
        return true;
      };
      const complete = created.store.complete.bind(created.store);
      created.store.complete = async (...args) => {
        created.events.push("complete");
        return complete(...args);
      };
      return { ...created, recorded };
    }

    function noChanges(created: Awaited<ReturnType<typeof harness>>) {
      created.jobs.result.resultArtifact = JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "no_changes",
        summary: "Already correct.",
        tests: [],
      });
    }

    const descriptionWarnings = () =>
      logged.filter((line) => line.level === "warn" && /description/.test(line.message));

    it("fresh PR run records written hash on its own row", async () => {
      const created = await harness();
      const baselines: string[] = [];
      created.store.pullRequestDescriptionBaseline = async (rootRunId) => {
        baselines.push(rootRunId);
        return structuredClone(baseline);
      };
      created.vcs.finalizeDescription = { kind: "written", sha256: NEW_SHA };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(baselines).toEqual([]);
      expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("description");
      expect(created.store.completions[0]?.record).toEqual({
        baseSha: "a".repeat(40),
        prDescriptionOutcome: "written",
        prDescriptionSha256: NEW_SHA,
        prDescriptionRunId: "run-1",
      });
    });

    it("review_fix continuation passes the baseline and records replaced + new hash on the root", async () => {
      const created = await fixRound();
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.vcs.lastFinalizeDetails?.description).toEqual({ baseline });
      expect(created.recorded).toEqual([
        { rootRunId: "root-run", expectedSha256: RECORDED, sha256: NEW_SHA, agentTextRunId: "run-1" },
      ]);
      const record = created.store.completions[0]?.record;
      expect(record).toMatchObject({ prDescriptionOutcome: "replaced" });
      // The hash and author run belong to the root row, written by the compare-and-set alone.
      expect(record).not.toHaveProperty("prDescriptionSha256");
      expect(record).not.toHaveProperty("prDescriptionRunId");
      expect(created.events.filter((e) => ["baseline:root-run", "finalize", "record", "complete"].includes(e))).toEqual(
        ["baseline:root-run", "baseline:root-run", "finalize", "record", "complete"],
      );
    });

    it("records refreshed:<reason> and unchanged outcomes with the compare-and-set", async () => {
      for (const [outcome, label] of [
        [
          { kind: "refreshed", reason: "too_short", sha256: NEW_SHA, agentTextRunId: "root-run" },
          "refreshed:too_short",
        ],
        [{ kind: "unchanged", sha256: RECORDED, agentTextRunId: "root-run" }, "unchanged"],
      ] as const) {
        const created = await fixRound();
        created.vcs.finalizeDescription = outcome;
        await created.executor.start("run-1");
        expect(created.recorded).toEqual([
          { rootRunId: "root-run", expectedSha256: RECORDED, sha256: outcome.sha256, agentTextRunId: "root-run" },
        ]);
        expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: label });
      }
    });

    it("a no_changes continuation refreshes nothing when its repository link vanishes after the result is read", async () => {
      const created = await fixRound(
        { viaRepositoryLink: true, repositoryLinkExists: true, repositoryLinkAuthorizedVia: "admin" },
        { repoAccess: { authorizeUse: async () => ({ ok: true }) } as never },
      );
      noChanges(created);
      let refreshed = 0;
      created.vcs.refreshPullRequestDescription = async () => {
        refreshed += 1;
        return { kind: "refreshed", reason: "too_short", sha256: NEW_SHA, agentTextRunId: "root-run" };
      };
      // The description state is read after the run's snapshot was loaded for this branch.
      const baselineRead = created.store.pullRequestDescriptionBaseline!.bind(created.store);
      created.store.pullRequestDescriptionBaseline = async (rootRunId) => {
        if (created.jobs.launches === 1) created.store.run.repositoryLinkExists = false;
        return baselineRead(rootRunId);
      };
      await created.executor.start("run-1");
      expect(refreshed).toBe(0);
      expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "skipped:error" });
    });

    it("no_changes continuation refreshes the description before store.complete (call order asserted)", async () => {
      const created = await fixRound();
      noChanges(created);
      let refreshed: FinalizeChangesDetails | undefined;
      created.vcs.refreshPullRequestDescription = async (workspace, details) => {
        created.events.push("refresh");
        expect(workspace.runId).toBe("run-1");
        refreshed = details;
        return { kind: "refreshed", reason: "too_short", sha256: NEW_SHA, agentTextRunId: "root-run" };
      };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.run.result).toMatchObject({ outcome: "no_changes" });
      expect(created.vcs.finalized).toBe(0);
      expect(refreshed).toMatchObject({ summary: "Already correct.", tests: [], description: { baseline } });
      expect(created.recorded).toEqual([
        { rootRunId: "root-run", expectedSha256: RECORDED, sha256: NEW_SHA, agentTextRunId: "root-run" },
      ]);
      expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "refreshed:too_short" });
      // The terminal hook (reReviewAfterNoChangeFix) must see the new body, so all of it lands before complete.
      expect(
        created.events.filter((e) => ["baseline:root-run", "refresh", "record", "complete", "cleanup"].includes(e)),
      ).toEqual(["baseline:root-run", "baseline:root-run", "refresh", "record", "complete", "cleanup"]);
    });

    it("a refreshed description keeps the root's GitHub issue line", async () => {
      const created = await fixRound();
      noChanges(created);
      const asked: string[] = [];
      created.store.linkedIssueSource = async (rootRunId) => {
        asked.push(rootRunId);
        return { hostStatus: { provider: "github", repository: "openai/example", number: 12, issueMention: true } };
      };
      let refreshed: FinalizeChangesDetails | undefined;
      created.vcs.refreshPullRequestDescription = async (_workspace, details) => {
        refreshed = details;
        return { kind: "refreshed", reason: "too_short", sha256: NEW_SHA, agentTextRunId: "root-run" };
      };
      await created.executor.start("run-1");
      expect(refreshed?.issueNumber).toBe(12);
      expect(asked).toContain("root-run");
    });

    // A deploy drains the process that launched the run; the new one finishes it through
    // recovery, and the old process's local workspace is gone.
    it("a no_changes run finished by another process still refreshes the description and the final status", async () => {
      const handle = { backend: "fake", id: "job-1" };
      const created = await fixRound({ jobHandle: handle, proxySessionId: "session-1" });
      noChanges(created);
      created.jobs.statusValue = { state: "succeeded" };
      let refreshedOn: ContinuationTarget | undefined;
      created.vcs.refreshPullRequestDescription = async (target) => {
        refreshedOn = target;
        return { kind: "refreshed", reason: "too_short", sha256: NEW_SHA, agentTextRunId: "root-run" };
      };
      await expect(created.executor.recover({ runId: "run-1", ...handle })).resolves.toEqual({ state: "terminal" });

      const target = {
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-root-run",
        continuation: { rootRunId: "root-run" },
      };
      expect(refreshedOn).toEqual(target);
      expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "refreshed:too_short" });
      expect(created.vcs.cleaned).toBe(0);
      expect(created.vcs.notifyFinishedTargets).toEqual([target]);
      expect(created.vcs.notifyFinishedCalls).toEqual([
        expect.objectContaining({ outcome: "succeeded", summary: "Already correct." }),
      ]);
    });

    it("changes_ready continuation with an empty diff refreshes the description before store.complete", async () => {
      const created = await fixRound();
      created.vcs.finalizeEmpty = true;
      let refreshed: FinalizeChangesDetails | undefined;
      created.vcs.refreshPullRequestDescription = async (workspace, details) => {
        created.events.push("refresh");
        expect(workspace.runId).toBe("run-1");
        refreshed = details;
        return { kind: "refreshed", reason: "empty", sha256: NEW_SHA, agentTextRunId: "root-run" };
      };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.run.result).toMatchObject({ outcome: "no_changes" });
      expect(created.vcs.finalized).toBe(1);
      expect(refreshed).toMatchObject({ description: { baseline } });
      expect(created.recorded).toEqual([
        { rootRunId: "root-run", expectedSha256: RECORDED, sha256: NEW_SHA, agentTextRunId: "root-run" },
      ]);
      expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "refreshed:empty" });
      expect(
        created.events.filter((e) => ["finalize", "refresh", "record", "complete", "cleanup"].includes(e)),
      ).toEqual(["finalize", "refresh", "record", "complete", "cleanup"]);
    });

    it("a local continuation gets no description note and records no outcome", async () => {
      for (const empty of [false, true]) {
        // A stand-in gate: the real one resolves local paths against LOCAL_REPO_ROOTS on disk.
        const created = await fixRound(
          { repository: LOCAL_REPOSITORY, profileRepository: LOCAL_REPOSITORY },
          { repoAccess: { authorizeUse: async () => ({ ok: true }) } as never },
        );
        created.vcs.pushBranchOnly = true;
        created.vcs.finalizeEmpty = empty;
        let refreshes = 0;
        created.vcs.refreshPullRequestDescription = async () => {
          refreshes += 1;
          return { kind: "refreshed", reason: "empty", sha256: NEW_SHA, agentTextRunId: "root-run" };
        };
        let input: Record<string, unknown> | undefined;
        created.jobs.onLaunch = () => {
          input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
        };
        await created.executor.start("run-1");

        expect(created.store.run.status).toBe("succeeded");
        expect(input!.task as string).not.toContain("your final summary replaces it");
        expect(created.events.filter((e) => e.startsWith("baseline:"))).toEqual([]);
        expect(refreshes).toBe(0);
        expect(created.recorded).toEqual([]);
        expect(created.store.completions[0]?.record).not.toHaveProperty("prDescriptionOutcome");
      }
    });

    it("lists every package installed across the pull request's runs, refusals from this run only", async () => {
      const reports: Record<string, { packages: unknown[]; packageRefusals: unknown[] }> = {
        "root-run": {
          packages: [
            { ecosystem: "npm", name: "zod", version: "4.0.0" },
            { ecosystem: "npm", name: "vitest", version: "3.2.0", acceptedAdvisories: ["GHSA-aaaa-bbbb-cccc"] },
          ],
          packageRefusals: [{ ecosystem: "npm", name: "left-pad", reason: "wardby_package_not_allowed" }],
        },
        "round-1": {
          packages: [
            { ecosystem: "npm", name: "zod", version: "4.0.0" },
            { ecosystem: "pypi", name: "zod", version: "4.0.0" },
          ],
          packageRefusals: [{ ecosystem: "npm", name: "is-odd", reason: "wardby_version_filtered" }],
        },
        "run-1": {
          packages: [
            { ecosystem: "npm", name: "vitest", version: "3.2.0", acceptedAdvisories: ["GHSA-dddd-eeee-ffff"] },
            { ecosystem: "npm", name: "zod", version: "4.1.0" },
          ],
          packageRefusals: [{ ecosystem: "npm", name: "is-even", reason: "wardby_package_not_allowed" }],
        },
      };
      const created = await fixRound({}, { registryReport: async (runId) => reports[runId] as never });
      created.store.pullRequestRunIds = async () => ["root-run", "round-1", "run-1"];
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");

      expect(created.vcs.lastFinalizeDetails?.packages).toEqual([
        { ecosystem: "npm", name: "zod", version: "4.0.0" },
        {
          ecosystem: "npm",
          name: "vitest",
          version: "3.2.0",
          acceptedAdvisories: ["GHSA-aaaa-bbbb-cccc", "GHSA-dddd-eeee-ffff"],
        },
        { ecosystem: "pypi", name: "zod", version: "4.0.0" },
        { ecosystem: "npm", name: "zod", version: "4.1.0" },
      ]);
      expect(created.vcs.lastFinalizeDetails?.packageRefusals).toEqual([
        { ecosystem: "npm", name: "is-even", reason: "wardby_package_not_allowed" },
      ]);
    });

    it("leaves a listing-only refusal out of the pull request description", async () => {
      const report = {
        packages: [],
        packageRefusals: [
          { ecosystem: "pypi", name: "looked-at", reason: "wardby_file_not_allowed", listingOnly: true },
          { ecosystem: "pypi", name: "needed", reason: "wardby_file_not_allowed" },
        ],
      };
      const created = await fixRound({}, { registryReport: async () => report });
      created.store.pullRequestRunIds = async () => ["run-1"];
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.packageRefusals).toEqual([
        { ecosystem: "pypi", name: "needed", reason: "wardby_file_not_allowed" },
      ]);
    });

    it("merges package audit mode across the pull request's runs, strongest mode first", async () => {
      const entry = (name: string, relation: string) => ({
        ecosystem: "npm",
        name,
        version: "1.0.0",
        size: 1,
        relation,
      });
      const reports: Record<string, unknown> = {
        "root-run": {
          packages: [],
          packageRefusals: [],
          packageAuditMode: "full",
          packageAudit: [entry("expo-dev-client", "top-level")],
        },
        "round-1": { packages: [], packageRefusals: [] },
        "run-1": {
          packages: [],
          packageRefusals: [],
          packageAuditMode: "audit",
          packageAudit: [entry("expo-dev-client", "top-level"), entry("left-pad", "unknown")],
        },
      };
      const created = await fixRound({}, { registryReport: async (runId) => reports[runId] as never });
      created.store.pullRequestRunIds = async () => ["root-run", "round-1", "run-1"];
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");

      expect(created.vcs.lastFinalizeDetails?.packageAudit).toEqual({
        mode: "full",
        entries: [entry("expo-dev-client", "top-level"), entry("left-pad", "unknown")],
      });
    });

    it("a no-change round's refresh lists the pull request's packages too", async () => {
      const created = await fixRound(
        {},
        {
          registryReport: async (runId) => ({
            packages: [{ ecosystem: "npm", name: `pkg-${runId}`, version: "1.0.0" }],
            packageRefusals: [],
          }),
        },
      );
      created.store.pullRequestRunIds = async () => ["root-run"];
      noChanges(created);
      let refreshed: FinalizeChangesDetails | undefined;
      created.vcs.refreshPullRequestDescription = async (_workspace, details) => {
        refreshed = details;
        return { kind: "unchanged", sha256: RECORDED, agentTextRunId: "root-run" };
      };
      await created.executor.start("run-1");
      expect(refreshed?.packages).toEqual([
        { ecosystem: "npm", name: "pkg-root-run", version: "1.0.0" },
        { ecosystem: "npm", name: "pkg-run-1", version: "1.0.0" },
      ]);
      expect(refreshed).not.toHaveProperty("packageRefusals");
    });

    it("a failed run listing falls back to this run's packages", async () => {
      const created = await fixRound(
        {},
        {
          registryReport: async (runId) => ({
            packages: [{ ecosystem: "npm", name: `pkg-${runId}`, version: "1.0.0" }],
            packageRefusals: [],
          }),
        },
      );
      created.store.pullRequestRunIds = async () => {
        throw new Error("db down");
      };
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.vcs.lastFinalizeDetails?.packages).toEqual([
        { ecosystem: "npm", name: "pkg-run-1", version: "1.0.0" },
      ]);
    });

    it("a legacy pull request's baseline carries the hash of the rebuilt root description", async () => {
      const rootReport = {
        packages: [{ ecosystem: "npm", name: "zod", version: "4.0.0" }],
        packageRefusals: [],
      };
      const created = await fixRound(
        {},
        {
          registryReport: async (runId) => (runId === "root-run" ? rootReport : { packages: [], packageRefusals: [] }),
          issueUrl: (_provider, key) => `https://acme.atlassian.net/browse/${key}`,
        },
      );
      const legacySource = {
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-root-run",
        summary: "The original description text.",
        tests: [{ command: "npm test", outcome: "passed" as const }],
        dependencyCache: { projects: [{ path: ".", result: "hit" }] },
        issueProvider: "jira",
        issueKey: "ABC-12",
      };
      created.store.pullRequestDescriptionBaseline = async () => ({
        recordedSha256: null,
        previousAgentText: "The original description text.",
        agentTextRunId: "root-run",
        legacySource: legacySource,
      });
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");

      const expected = pullRequestBody({
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-root-run",
        runId: "root-run",
        summary: "The original description text.",
        tests: [{ command: "npm test", outcome: "passed" }],
        packages: rootReport.packages,
        restoredDependencies: ["."],
        issue: { key: "ABC-12", url: "https://acme.atlassian.net/browse/ABC-12", trackerName: "Jira" },
      });
      expect(expected).toContain("Resolves Jira issue");
      expect(expected).toContain("Dependency cache: restored");
      expect(created.vcs.lastFinalizeDetails?.description).toEqual({
        baseline: {
          recordedSha256: null,
          legacySha256: descriptionSha256(expected),
          previousAgentText: "The original description text.",
          agentTextRunId: "root-run",
        },
      });
      // The compare-and-set expects no hash yet (the legacy row has none).
      expect(created.recorded).toEqual([
        { rootRunId: "root-run", expectedSha256: null, sha256: NEW_SHA, agentTextRunId: "run-1" },
      ]);
    });

    it("records the first description of a branch-only root's pull request on the root (#586)", async () => {
      const created = await fixRound({ rootBranchOnly: true });
      created.vcs.finalizeDescription = { kind: "written", sha256: NEW_SHA };
      await created.executor.start("run-1");
      expect(created.recorded).toEqual([
        { rootRunId: "root-run", expectedSha256: null, sha256: NEW_SHA, agentTextRunId: "run-1" },
      ]);
      expect(created.store.completions[0].record?.prDescriptionOutcome).toBe("written");
    });

    it("a legacy rebuild matches a description written out by hand, as a fresh run's pull request carried it", async () => {
      const created = await fixRound(
        {},
        {
          registryReport: async (runId) =>
            runId === "root-run"
              ? { packages: [{ ecosystem: "npm", name: "zod", version: "4.0.0" }], packageRefusals: [] }
              : { packages: [], packageRefusals: [] },
          issueUrl: (_provider, key) => `https://acme.atlassian.net/browse/${key}`,
        },
      );
      created.store.pullRequestDescriptionBaseline = async () => ({
        recordedSha256: null,
        previousAgentText: "The original description text.",
        agentTextRunId: "root-run",
        legacySource: {
          repository: "openai/example",
          baseRef: "main",
          headRef: "wardby/run-root-run",
          summary: "The original description text.",
          tests: [{ command: "npm test", outcome: "passed" }],
          dependencyCache: { projects: [{ path: ".", result: "hit" }] },
          issueProvider: "jira",
          issueKey: "ABC-12",
        },
      });
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");

      // Written independently of pullRequestBody: what such a pull request's description looked like.
      const byHand = [
        "<!-- wardby:root-run -->",
        "",
        "Resolves Jira issue [ABC-12](https://acme.atlassian.net/browse/ABC-12)",
        "",
        "The original description text.",
        "",
        "**Tests:**",
        "- `npm test`: passed",
        "",
        "Dependency cache: restored `node_modules` for the repo root.",
        "",
        "<details>",
        "<summary>Packages installed during this run (1)</summary>",
        "",
        "- npm `zod@4.0.0`",
        "</details>",
      ].join("\n");
      expect(created.vcs.lastFinalizeDetails?.description?.baseline.legacySha256).toBe(descriptionSha256(byHand));
    });

    it("a legacy pull request whose root run stored no summary gets no rebuilt hash", async () => {
      const created = await fixRound();
      created.store.pullRequestDescriptionBaseline = async () => ({
        recordedSha256: null,
        agentTextRunId: "root-run",
        legacySource: { repository: "openai/example", baseRef: "main", headRef: "wardby/run-root-run" },
      });
      created.vcs.finalizeDescription = { kind: "edited_by_hand", commentPosted: true };
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.description).toEqual({
        baseline: { recordedSha256: null, agentTextRunId: "root-run" },
      });
    });

    it("a fresh no_changes run never refreshes a description", async () => {
      const created = await harness();
      noChanges(created);
      let refreshes = 0;
      created.vcs.refreshPullRequestDescription = async () => {
        refreshes += 1;
        return undefined;
      };
      await created.executor.start("run-1");
      expect(refreshes).toBe(0);
      expect(created.store.completions[0]?.record).toEqual({});
    });

    it("caps the no_changes refresh at 60 seconds, recording skipped:error", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        const created = await fixRound();
        noChanges(created);
        let called!: () => void;
        const refreshStarted = new Promise<void>((resolve) => (called = resolve));
        created.vcs.refreshPullRequestDescription = () => {
          called();
          return new Promise(() => undefined);
        };
        const started = created.executor.start("run-1");
        await refreshStarted;
        await vi.advanceTimersByTimeAsync(DESCRIPTION_REFRESH_TIMEOUT_MS - 1);
        expect(created.store.completions).toEqual([]);
        await vi.advanceTimersByTimeAsync(1);
        await started;

        expect(DESCRIPTION_REFRESH_TIMEOUT_MS).toBe(60_000);
        expect(created.store.run.status).toBe("succeeded");
        expect(created.store.run.result).toMatchObject({ outcome: "no_changes" });
        expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "skipped:error" });
        expect(created.recorded).toEqual([]);
        expect(
          logged.filter((line) => line.level === "warn" && line.message.includes("timed out")).map((l) => l.payload),
        ).toEqual([{ runId: "run-1", timeoutMs: 60_000 }]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("edited_by_hand leaves the root hash untouched and records the outcome on the run", async () => {
      const created = await fixRound();
      created.vcs.finalizeDescription = { kind: "edited_by_hand", commentPosted: true };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.recorded).toEqual([]);
      expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "edited_by_hand" });
    });

    it("records skipped:<reason> from the remote without a compare-and-set", async () => {
      const created = await fixRound();
      created.vcs.finalizeDescription = { kind: "skipped", reason: "too_long" };
      await created.executor.start("run-1");
      expect(created.recorded).toEqual([]);
      expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "skipped:too_long" });
    });

    it("CAS miss logs and keeps the run succeeded", async () => {
      const created = await fixRound();
      created.store.recordPullRequestDescription = async () => false;
      created.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.run.result).toMatchObject({ outcome: "pull_request_updated" });
      expect(created.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "replaced" });
      expect(descriptionWarnings()).toHaveLength(1);
    });

    it("description failure never changes the run's outcome", async () => {
      // The baseline cannot be loaded: the PR is pushed without a description update.
      const noBaseline = await fixRound();
      noBaseline.store.pullRequestDescriptionBaseline = async () => {
        throw new Error("db down");
      };
      await noBaseline.executor.start("run-1");
      expect(noBaseline.store.run.status).toBe("succeeded");
      expect(noBaseline.store.run.result).toMatchObject({ outcome: "pull_request_updated" });
      expect(noBaseline.vcs.lastFinalizeDetails).not.toHaveProperty("description");
      expect(noBaseline.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "skipped:error" });

      // The compare-and-set throws after the description was written.
      const noRecord = await fixRound();
      noRecord.vcs.finalizeDescription = { kind: "replaced", sha256: NEW_SHA, agentTextRunId: "run-1" };
      noRecord.store.recordPullRequestDescription = async () => {
        throw new Error("db down");
      };
      await noRecord.executor.start("run-1");
      expect(noRecord.store.run.status).toBe("succeeded");
      expect(noRecord.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "skipped:error" });

      // The no-push refresh throws.
      const noRefresh = await fixRound();
      noChanges(noRefresh);
      noRefresh.vcs.refreshPullRequestDescription = async () => {
        throw new Error("github down");
      };
      await noRefresh.executor.start("run-1");
      expect(noRefresh.store.run.status).toBe("succeeded");
      expect(noRefresh.store.run.result).toMatchObject({ outcome: "no_changes" });
      expect(noRefresh.store.completions[0]?.record).toMatchObject({ prDescriptionOutcome: "skipped:error" });
      expect(noRefresh.vcs.notifyFinishedCalls).toEqual([
        { outcome: "succeeded", summary: "Already correct.", agentName: "knock-knock-implement" },
      ]);

      expect(descriptionWarnings()).toHaveLength(3);
    });
  });

  describe("originating issue on the pull request", () => {
    const issueUrl = (provider: string, key: string) =>
      provider === "jira" ? `https://example.atlassian.net/browse/${key}` : undefined;

    it("passes the run's issue key and url to finalizeChanges", async () => {
      const created = await harness({ issueProvider: "jira", issueKey: "PROJ-123" }, IMAGE, undefined, undefined, {
        issueUrl,
      });
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.issue).toEqual({
        key: "PROJ-123",
        url: "https://example.atlassian.net/browse/PROJ-123",
        trackerName: "Jira",
      });
    });

    it("keeps the key but omits the url when the tracker is unconfigured or the url is not https", async () => {
      for (const extra of [{}, { issueUrl: () => "http://example.atlassian.net/browse/PROJ-123" }]) {
        const created = await harness(
          { issueProvider: "jira", issueKey: "PROJ-123" },
          IMAGE,
          undefined,
          undefined,
          extra,
        );
        await created.executor.start("run-1");
        expect(created.vcs.lastFinalizeDetails?.issue).toEqual({ key: "PROJ-123", trackerName: "Jira" });
      }
    });

    it("omits the issue for a malformed key or a run without one", async () => {
      for (const overrides of [
        { issueProvider: "jira", issueKey: "proj-1" },
        { issueProvider: null, issueKey: null },
        {},
      ]) {
        const created = await harness(overrides, IMAGE, undefined, undefined, { issueUrl });
        await created.executor.start("run-1");
        expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("issue");
      }
    });

    it("names the same-repository GitHub issue a mention on it started the run from", async () => {
      const created = await harness({});
      const asked: string[] = [];
      created.store.linkedIssueSource = async (rootRunId) => {
        asked.push(rootRunId);
        return { hostStatus: { provider: "github", repository: "OpenAI/Example", number: 12, issueMention: true } };
      };
      await created.executor.start("run-1");
      expect(asked).toEqual(["run-1"]);
      expect(created.vcs.lastFinalizeDetails?.issueNumber).toBe(12);
      expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("issue");
    });

    it("keeps the Jira issue line and names no GitHub issue for a Jira run", async () => {
      const created = await harness({ issueProvider: "jira", issueKey: "PROJ-123" }, IMAGE, undefined, undefined, {
        issueUrl,
      });
      created.store.linkedIssueSource = async () => ({
        hostStatus: { provider: "github", repository: "openai/example", number: 12, issueMention: true },
      });
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.issue).toEqual({
        key: "PROJ-123",
        url: "https://example.atlassian.net/browse/PROJ-123",
        trackerName: "Jira",
      });
      expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("issueNumber");
    });

    it("keeps the From issue line, never a tracker line, for a run recorded for a GitHub issue", async () => {
      const created = await harness({ issueProvider: "github", issueKey: "openai/example#12" });
      created.store.linkedIssueSource = async () => ({
        hostStatus: { provider: "github", repository: "openai/example", number: 12, issueMention: true },
      });
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.issueNumber).toBe(12);
      expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("issue");
    });

    it("names no issue for a pull request mention, another repository, a manual run, or a failed lookup", async () => {
      const sources: Array<() => Promise<LinkedIssueSource>> = [
        async () => ({
          hostStatus: { provider: "github", repository: "openai/example", number: 40, issueMention: false },
        }),
        async () => ({ hostStatus: { provider: "github", repository: "openai/example", number: 40 } }),
        async () => ({ hostStatus: { provider: "github", repository: "other/repo", number: 12, issueMention: true } }),
        async () => ({ hostStatus: null }),
        async () => Promise.reject(new Error("db down")),
      ];
      for (const source of sources) {
        const created = await harness({});
        created.store.linkedIssueSource = source;
        await created.executor.start("run-1");
        expect(created.store.run.status).toBe("succeeded");
        expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("issueNumber");
      }
    });
  });

  describe("related pull requests on a new pull request", () => {
    it("lists the request's earlier pull requests, then this one, with the issue", async () => {
      const created = await harness({ issueProvider: "jira", issueKey: "PROJ-13" });
      created.store.related = [{ repository: "acme/order-service", number: 2 }];
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.related).toEqual({
        entries: [
          { repository: "acme/order-service", number: 2 },
          { repository: "openai/example", self: true },
        ],
        issue: { key: "PROJ-13", trackerName: "Jira" },
      });
    });

    it("carries the run's own mergeOrder onto its self entry, alongside an ordered sibling's", async () => {
      const created = await harness({ mergeOrder: 1 });
      created.store.related = [{ repository: "acme/order-service", number: 2, mergeOrder: 2 }];
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.related).toEqual({
        entries: [
          { repository: "acme/order-service", number: 2, mergeOrder: 2 },
          { repository: "openai/example", self: true, mergeOrder: 1 },
        ],
      });
    });

    it("omits mergeOrder on the self entry when the run has none", async () => {
      const created = await harness({});
      created.store.related = [{ repository: "acme/order-service", number: 2 }];
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.related).toEqual({
        entries: [
          { repository: "acme/order-service", number: 2 },
          { repository: "openai/example", self: true },
        ],
      });
    });

    it("names a GitHub issue the request was recorded for, linked to its page", async () => {
      const created = await harness({ issueProvider: "github", issueKey: "acme/app#7" });
      created.store.related = [{ repository: "acme/order-service", number: 2 }];
      await created.executor.start("run-1");
      expect(created.vcs.lastFinalizeDetails?.related?.issue).toEqual({
        key: "acme/app#7",
        url: "https://github.com/acme/app/issues/7",
        trackerName: "GitHub",
      });
    });

    it("adds nothing for the first pull request, a continuation, or a store that fails", async () => {
      for (const [overrides, related] of [
        [{}, []],
        [{ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" }, [{ repository: "acme/x", number: 1 }]],
        [{}, new Error("db down")],
      ] as const) {
        const created = await harness(overrides);
        created.store.related = related as never;
        await created.executor.start("run-1");
        expect(created.store.run.result).toMatchObject({ pullRequestNumber: 42 });
        expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("related");
      }
    });
  });

  describe("continuation status notifications (notifyContinuationStarted/Finished lifecycle hooks)", () => {
    it("notifies started once workspace is obtained, and finished with 'succeeded' on the success path", async () => {
      const created = await harness();
      await created.executor.start("run-1");

      expect(created.vcs.notifyStartedCalls).toBe(1);
      expect(created.vcs.lastNotifyStartedAgentName).toBe("knock-knock-implement");
      expect(created.vcs.notifyFinishedCalls).toEqual([
        { outcome: "succeeded", summary: "Fixed it.", agentName: "knock-knock-implement" },
      ]);
    });

    it("tells the host when a succeeded run spent past its base budget", async () => {
      const created = await harness({ budgetUsd: 0.1, budgetBaseUsd: 0.005 });
      await created.executor.start("run-1");

      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
        outcome: "succeeded",
        overrunSentence: "Spent $0.01, $0.01 (100%) over its $0.01 budget, within its allowed overrun.",
      });
    });

    it("adds no overrun sentence for a run without a base budget or within it", async () => {
      const none = await harness({ budgetUsd: 0.1 });
      await none.executor.start("run-1");
      expect(none.vcs.notifyFinishedCalls[0]).not.toHaveProperty("overrunSentence");

      const within = await harness({ budgetUsd: 0.1, budgetBaseUsd: 0.05 });
      await within.executor.start("run-1");
      expect(within.vcs.notifyFinishedCalls[0]).not.toHaveProperty("overrunSentence");
    });

    it("names the base budget and allowed overrun when a run with an overrun is out of budget", async () => {
      const created = await harness({ budgetUsd: 1.1, budgetBaseUsd: 1 });
      created.sessions.exhausted.add("session-1");
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await created.executor.start("run-1");

      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
        budgetSentence:
          "Out of budget: this run's $1.00 budget and its 10% allowed overrun ($1.10 in all) were used up.",
      });
    });

    it("notifies finished with 'budget_exhausted' when the budget is exhausted", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "budget_exhausted",
        summary: "Ran out.",
        tests: [],
      });
      created.vcs.finalizeEmpty = true;
      await created.executor.start("run-1");

      expect(created.vcs.notifyStartedCalls).toBe(1);
      expect(created.vcs.notifyFinishedCalls).toEqual([
        {
          outcome: "budget_exhausted",
          agentName: "knock-knock-implement",
          budgetSentence: "Out of budget: this run's $0.01 budget was used up.",
        },
      ]);
    });

    it("ends a failed job as budget_exhausted when the proxy refused its session for budget", async () => {
      const created = await harness({ budgetUsd: 0.52, agentBudgetUsd: 3, budgetGroupName: "reviewers" });
      created.sessions.exhausted.add("session-1");
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.terminations).toEqual([
        {
          status: "budget_exhausted",
          error: "coding_budget_exhausted",
          audit: { failureCategory: "budget", diagnosticId: expect.stringMatching(/^coding_diag_/) },
        },
      ]);
      expect(created.observer.events.find((event) => event.stage === "terminal")).toMatchObject({
        outcome: "budget_exhausted",
        failureCategory: "budget",
      });
      // The operator still gets the real reason.
      expect(logged.some((entry) => String(entry.payload.reason).includes("job_coding_stream_failed"))).toBe(true);
      expect(created.vcs.notifyFinishedCalls).toEqual([
        {
          outcome: "budget_exhausted",
          agentName: "knock-knock-implement",
          budgetSentence:
            'Out of budget: this run\'s $0.52 budget was used up (the "reviewers" budget group had only that much left of its limit).',
        },
      ]);
    });

    it("explains the recorded budget refusal in the run error and the host sentence", async () => {
      const created = await harness();
      const event: BudgetEventView = {
        kind: "refused",
        limit: "run",
        at: new Date().toISOString(),
        details: {
          source: "proxy",
          budgetUsd: 3,
          spentUsd: 2.9,
          heldReservedUsd: 0,
          heldUncertainUsd: 0,
          refusedHoldUsd: 0.4,
          model: "m",
          turn: 7,
        },
      };
      created.store.recordedBudgetEvent = { event, agentName: "knock-knock-implement" };
      created.sessions.exhausted.add("session-1");
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await created.executor.start("run-1");

      expect(created.store.terminations[0]).toMatchObject({
        status: "budget_exhausted",
        error: `coding_budget_exhausted: ${ownerBudgetSentence(event, "knock-knock-implement")}`,
      });
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ budgetSentence: hostBudgetSentence(event) });
    });

    it("ends a failed job as failed when the proxy never refused its session for budget", async () => {
      const created = await harness();
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("failed");
      expect((created.store.terminations[0] as { error: string }).error).toMatch(
        /^coding_failure_executor:coding_diag_/,
      );
      expect(created.vcs.notifyFinishedCalls).toEqual([{ outcome: "failed", agentName: "knock-knock-implement" }]);
    });

    it.each([
      ["project_spend_limit_exceeded", "quota", "The model provider refused the request: its account has reached"],
      ["rate_limit_exceeded", "rate_limited", "The model provider is rate-limiting requests."],
      ["server_error", "unavailable", "The model provider reported an outage or overload."],
      ["invalid_prompt", "rejected", "The model provider rejected the request."],
    ])("ends a failed job whose session relayed %s as a provider_%s failure", async (code, providerClass, sentence) => {
      const created = await harness();
      created.sessions.upstreamFailures.set("session-1", code);
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_agent_exited" };
      logged.length = 0;
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("failed");
      expect(created.store.terminations).toEqual([
        {
          status: "failed",
          error: `coding_provider_${providerClass}`,
          audit: { failureCategory: `provider_${providerClass}`, diagnosticId: expect.stringMatching(/^coding_diag_/) },
        },
      ]);
      expect(created.observer.events.find((event) => event.stage === "terminal")).toMatchObject({
        outcome: "failed",
        failureCategory: `provider_${providerClass}`,
      });
      // One operator line to alert on, with the raw code; the diagnostic line is still there too.
      expect(logged.filter((entry) => entry.payload.event === "coding.provider_failure")).toEqual([
        {
          level: "warn",
          payload: { event: "coding.provider_failure", runId: "run-1", class: providerClass, upstreamCode: code },
          message: expect.any(String),
        },
      ]);
      expect(logged.some((entry) => String(entry.payload.reason).includes("job_coding_stream_agent_exited"))).toBe(
        true,
      );
      expect(created.vcs.notifyFinishedCalls).toEqual([
        {
          outcome: "failed",
          agentName: "knock-knock-implement",
          providerSentence: expect.stringContaining(sentence),
        },
      ]);
      expect(JSON.stringify(created.vcs.notifyFinishedCalls)).not.toContain(code);
    });

    it("names a failed job whose request the proxy refused as proxy_refused, with the code on one operator line", async () => {
      const created = await harness();
      created.sessions.requestRefusals.set("session-1", "tools_not_allowed");
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      logged.length = 0;
      await created.executor.start("run-1");
      expect(created.store.terminations).toEqual([
        {
          status: "failed",
          error: expect.stringMatching(/^coding_failure_proxy_refused:coding_diag_/),
          audit: { failureCategory: "proxy_refused", diagnosticId: expect.stringMatching(/^coding_diag_/) },
        },
      ]);
      expect(logged.filter((entry) => entry.payload.event === "coding.proxy_refused")).toEqual([
        {
          level: "warn",
          payload: { event: "coding.proxy_refused", runId: "run-1", code: "tools_not_allowed" },
          message: expect.any(String),
        },
      ]);
      // A provider failure still wins: it is the more specific cause.
      const both = await harness();
      both.sessions.requestRefusals.set("session-1", "tools_not_allowed");
      both.sessions.upstreamFailures.set("session-1", "rate_limit_exceeded");
      both.jobs.statusValue = { state: "failed" };
      both.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await both.executor.start("run-1");
      expect((both.store.terminations[0] as { error: string }).error).toBe("coding_provider_rate_limited");
    });

    it("reports budget exhaustion over a provider failure when the session has both", async () => {
      const created = await harness();
      created.sessions.exhausted.add("session-1");
      created.sessions.upstreamFailures.set("session-1", "project_spend_limit_exceeded");
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.terminations[0]).toMatchObject({ error: "coding_budget_exhausted" });
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ outcome: "budget_exhausted" });
      expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("providerSentence");
    });

    it("fails a run whose changes touched a protected path as protected_path, naming it on the host", async () => {
      const created = await harness();
      created.vcs.finalizeChanges = async () => {
        throw new Error("vcs_protected_path:CODEOWNERS");
      };
      await created.executor.start("run-1");

      expect(created.store.terminations).toEqual([
        {
          status: "failed",
          error: expect.stringMatching(/^coding_failure_protected_path:coding_diag_/),
          audit: { failureCategory: "protected_path", diagnosticId: expect.stringMatching(/^coding_diag_/) },
        },
      ]);
      expect(created.vcs.notifyFinishedCalls).toEqual([
        {
          outcome: "failed",
          agentName: "knock-knock-implement",
          protectedPathSentence:
            "its changes include `CODEOWNERS`, which this agent may not edit, so none of its changes were kept. Ask again without changing that file, or have the repository owner make that change.",
        },
      ]);
    });

    describe("a continuation that merged its pull request's target branch", () => {
      const TARGET = "c".repeat(40);
      const continuing = async (conflictedPaths: string[] = []) => {
        const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
        created.vcs.targetMerge = { ref: "main", targetCommit: TARGET, conflictedPaths };
        let task = "";
        created.jobs.onLaunch = () => {
          task = (JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as { task: string }).task;
        };
        return { created, task: () => task };
      };

      it("tells the agent which files conflict and says what was merged on the host", async () => {
        const { created, task } = await continuing(["src/app.ts"]);
        await created.executor.start("run-1");
        expect(task()).toContain("Merge conflicts: before you started, wardby merged `main` @ ccccccc");
        expect(task()).toContain("- `src/app.ts`");
        expect(created.store.run.status).toBe("succeeded");
        expect(created.vcs.notifyFinishedCalls).toEqual([
          expect.objectContaining({
            outcome: "succeeded",
            mergeSentence: "Merged `main` @ `ccccccc` into this branch; resolved conflicts in 1 file.",
          }),
        ]);
      });

      it("pushes the merge even when the agent changed nothing", async () => {
        const { created } = await continuing();
        created.jobs.result.resultArtifact = JSON.stringify({
          schemaVersion: 1,
          runId: "run-1",
          outcome: "no_changes",
          summary: "Brought the branch up to date.",
          tests: [],
        });
        await created.executor.start("run-1");
        expect(created.vcs.finalized).toBe(1);
        expect(created.store.run.result).toMatchObject({ outcome: "pull_request_updated" });
        expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
          mergeSentence: "Merged `main` @ `ccccccc` into this branch; no conflicts.",
        });
      });

      it("fails a run that left conflict markers as merge_conflict, naming the file on the host", async () => {
        const { created } = await continuing(["src/app.ts"]);
        created.vcs.finalizeChanges = async () => {
          throw new Error("vcs_conflict_markers_remain:src/app.ts");
        };
        await created.executor.start("run-1");
        expect(created.store.terminations).toEqual([
          {
            status: "failed",
            error: expect.stringMatching(/^coding_failure_merge_conflict:coding_diag_/),
            audit: { failureCategory: "merge_conflict", diagnosticId: expect.stringMatching(/^coding_diag_/) },
          },
        ]);
        expect(created.vcs.notifyFinishedCalls).toEqual([
          {
            outcome: "failed",
            agentName: "knock-knock-implement",
            conflictMarkersSentence:
              "`src/app.ts` still has conflict markers after merging this pull request's target branch, so none of its changes were pushed. Ask again to resolve the conflicts.",
          },
        ]);
      });

      it("adds nothing to a run with no merge", async () => {
        const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
        await created.executor.start("run-1");
        expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("mergeSentence");
      });
    });

    it("classifies a continuation of a no-longer-open PR as continuation_closed, refused before any spend", async () => {
      const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      created.vcs.prepareWorkspace = async () => {
        throw new Error(CONTINUATION_CLOSED_ERROR);
      };
      await created.executor.start("run-1");
      // No session was created yet and no job was launched, so this is a
      // preflight refusal (status "refused"), not "failed" -- the category
      // must still be recognised through the PreflightError wrapper.
      expect(created.store.run.status).toBe("refused");
      expect(created.store.terminations.at(-1)).toMatchObject({
        status: "refused",
        audit: { failureCategory: "continuation_closed" },
      });
    });

    it("leaves a prepare-time github_* failure's category exactly as before (not reclassified by the continuation_closed cause-chain check)", async () => {
      const created = await harness();
      created.vcs.prepareWorkspace = async () => {
        throw new Error("github_api_unavailable", { cause: new Error("fetch failed") });
      };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("refused");
      expect(created.store.terminations.at(-1)).toMatchObject({
        status: "refused",
        audit: { failureCategory: "workspace" },
      });
    });

    it("reports budget exhaustion over a protected-path failure when the session has both", async () => {
      const created = await harness();
      created.sessions.exhausted.add("session-1");
      created.vcs.finalizeChanges = async () => {
        throw new Error("vcs_protected_path:CODEOWNERS");
      };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ outcome: "budget_exhausted" });
      expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("protectedPathSentence");
    });

    it("words a terminal protected_path run the same way when it is cleaned up later, without naming the file", async () => {
      const created = await harness({ status: "failed", failureCategory: "protected_path" });
      await created.vcs.prepareWorkspace({
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-run-1",
        protectedPaths: ["CODEOWNERS"],
      });
      await created.executor.stop("run-1", "requested");
      expect(created.vcs.notifyFinishedCalls).toEqual([
        expect.objectContaining({
          outcome: "failed",
          protectedPathSentence:
            "its changes include a file this agent may not edit, so none of its changes were kept. Ask again without changing that file, or have the repository owner make that change.",
        }),
      ]);
    });

    it("does not blame the provider for a failure after the job itself succeeded", async () => {
      const created = await harness();
      // A transient provider error the worker retried past.
      created.sessions.upstreamFailures.set("session-1", "rate_limit_exceeded");
      created.jobs.result = { exitCode: 0, reason: "completed" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("failed");
      expect((created.store.terminations[0] as { error: string }).error).toMatch(/^coding_failure_/);
      expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("providerSentence");
    });

    it("still delivers finished work that went over budget only after its workspace is materialized", async () => {
      const created = await harness();
      created.jobs.materializeWorkspace = async () => {
        created.store.run.costUsd = created.store.run.budgetUsd + 0.01;
        return { bundle: false };
      };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.observer.events.some((event) => event.stage === "budget_cutoff")).toBe(false);
      expect(created.vcs.finalized).toBe(1);
      expect(created.store.recordedRefusals).toEqual([["run-1", "session-1"]]);
    });

    // The proxy cannot write budget events; the control plane copies its refusal at every ending.
    it("copies the proxy's refusal for a run that still succeeded", async () => {
      const created = await harness();
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.recordedRefusals).toEqual([["run-1", "session-1"]]);
    });

    it("copies the proxy's refusal for a run that failed for another reason", async () => {
      const created = await harness();
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("failed");
      expect(created.store.recordedRefusals).toEqual([["run-1", "session-1"]]);
    });

    it("copies the proxy's refusal for a stopped run and again when an ended run is cleaned up", async () => {
      const created = await harness({ proxySessionId: "session-1" });
      await created.executor.stop("run-1", "requested");
      await created.executor.stop("run-1", "requested");

      expect(created.store.run.status).toBe("cancelled");
      // The store's copy is once per run; calling it twice adds nothing.
      expect(created.store.recordedRefusals).toEqual([
        ["run-1", "session-1"],
        ["run-1", "session-1"],
      ]);
    });

    it("copies nothing for a run that never had a proxy session", async () => {
      const created = await harness();
      await created.executor.stop("run-1", "requested");

      expect(created.store.run.status).toBe("cancelled");
      expect(created.store.recordedRefusals).toEqual([]);
    });

    it("ends a run whose result could not be finalized as budget_exhausted when its session was refused", async () => {
      const created = await harness();
      created.sessions.exhausted.add("session-1");
      created.jobs.result = { exitCode: 0, reason: "completed" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ outcome: "budget_exhausted" });
    });

    it("notifies finished with 'failed' when the underlying job fails", async () => {
      const created = await harness();
      created.jobs.statusValue = { state: "failed" };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("failed");
      expect(created.vcs.notifyStartedCalls).toBe(1);
      expect(created.vcs.notifyFinishedCalls).toEqual([{ outcome: "failed", agentName: "knock-knock-implement" }]);
    });

    it("never notifies started when the run is refused before a workspace exists", async () => {
      const created = await harness({ ownerId: null });
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("refused");
      expect(created.vcs.notifyStartedCalls).toBe(0);
      expect(created.vcs.notifyFinishedCalls).toHaveLength(0);
    });

    it("re-notifies an already-failed provider-refused run with the provider sentence", async () => {
      const created = await harness({ status: "failed", failureCategory: "provider_quota" });
      await created.vcs.prepareWorkspace({
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-run-1",
        protectedPaths: ["CODEOWNERS"],
      });

      await created.executor.stop("run-1", "requested");

      expect(created.vcs.notifyFinishedCalls).toEqual([
        {
          outcome: "failed",
          agentName: "knock-knock-implement",
          providerSentence: expect.stringContaining("spending or quota limit"),
        },
      ]);
    });

    it("notifies finished with 'failed' when stopped mid-run", async () => {
      const handle = { backend: "fake", id: "job-1" };
      const created = await harness({ jobHandle: handle, proxySessionId: "session-1" });
      await created.vcs.prepareWorkspace({
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-run-1",
        protectedPaths: ["CODEOWNERS"],
      });

      await created.executor.stop("run-1", "requested");

      expect(created.store.run.status).toBe("cancelled");
      expect(created.vcs.notifyFinishedCalls).toEqual([{ outcome: "failed", agentName: "knock-knock-implement" }]);
    });
  });

  it("routes Claude through its dedicated proxy credential and composite job spec", async () => {
    const created = await harness(
      { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE },
      IMAGE,
      new InMemoryCodingRunObserver(),
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
    );
    await created.executor.start("run-1");
    expect(created.sessions.lastInput).toMatchObject({
      credentialRef: "env:ANTHROPIC_API_KEY",
      protocol: "anthropic-messages",
      allowedModels: ["claude-sonnet-5"],
    });
    expect(created.jobs.lastSpec).toMatchObject({
      agentId: "agent-1",
      provider: "claude-code",
      image: CLAUDE_IMAGE,
      toolImage: CLAUDE_TOOL_IMAGE,
    });
    expect(created.observer.events.find((event) => event.stage === "terminal")).toMatchObject({
      workerProvider: "claude-code",
      proxyProtocol: "anthropic-messages",
    });
  });

  describe("Gemini CLI runs", () => {
    const GEMINI_IMAGE = `registry.example/gemini-worker@sha256:${"4".repeat(64)}`;
    /**
     * Starts one run (the overrides are its CodingRun snapshot) against the fake proxy and launcher,
     * with all three providers configured; returns the session input, the job spec and the events.
     */
    const launchRun = async (
      overrides: Partial<ContainerRunSnapshot>,
      extra: Partial<ContainerExecutorOptions> = {},
    ) => {
      const workerImage =
        overrides.provider === "gemini-cli" ? GEMINI_IMAGE : overrides.provider === "claude-code" ? CLAUDE_IMAGE : null;
      const created = await harness(
        { workerImage, ...overrides },
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        { geminiWorkerImage: GEMINI_IMAGE, geminiCredentialRef: "env:GEMINI_API_KEY", ...extra },
      );
      await created.executor.start("run-1");
      return { created: created.sessions.lastInput!, spec: created.jobs.lastSpec!, events: created.observer.events };
    };

    const collidingPin = (exposedName: string): McpToolPin => ({
      exposedName,
      toolName: exposedName.split("__")[1] ?? exposedName,
      serverId: "srv-1",
      serverName: "srv",
      definition: { description: "d", inputSchema: { type: "object" } },
    });
    // Same first 15 and last 30 characters: one name once the CLI cuts them to 63 (gemini-mcp-names.test.ts).
    const clashA = `srv__aaaaaaaaaa_ONE_${"z".repeat(40)}`;
    const clashB = `srv__aaaaaaaaaa_TWO_${"z".repeat(40)}`;
    const clashing = async () => [collidingPin(clashA), collidingPin(clashB)];

    // The check runs in the executor before any launcher is involved, so it is not repeated per launcher
    // (Docker, Kubernetes, Substrate): none of them sees a run it refuses.
    it("refuses a run whose pinned MCP tools the CLI would show under one name, before anything starts", async () => {
      const created = await harness(
        { provider: "gemini-cli", model: "google-ai-studio.gemini-4-neon", workerImage: GEMINI_IMAGE },
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        { geminiWorkerImage: GEMINI_IMAGE, geminiCredentialRef: "env:GEMINI_API_KEY", mcpToolPins: clashing },
      );
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(0);
      expect(created.sessions.lastInput).toBeUndefined();
      expect(created.store.terminations).toEqual([
        expect.objectContaining({
          status: "failed",
          error: expect.stringMatching(/^coding_failure_mcp_tool_names_collide:coding_diag_[0-9a-f-]+$/),
        }),
      ]);
    });

    it("launches a run whose tools share a long prefix but differ in the part the CLI keeps", async () => {
      // Different last 30 characters: the CLI's two ends differ, so the shortened names differ.
      const nearA = `srv__aaaaaaaaaa_ONE_${"z".repeat(39)}A`;
      const nearB = `srv__aaaaaaaaaa_ONE_${"z".repeat(39)}B`;
      const created = await harness(
        { provider: "gemini-cli", model: "google-ai-studio.gemini-4-neon", workerImage: GEMINI_IMAGE },
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        {
          geminiWorkerImage: GEMINI_IMAGE,
          geminiCredentialRef: "env:GEMINI_API_KEY",
          mcpToolPins: async () => [collidingPin(nearA), collidingPin(nearB)],
        },
      );
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(1);
      expect(created.store.run.status).toBe("succeeded");
    });

    it("takes the same two tools on a Claude Code run (its names are mcp__wardby_mcp__<name>, never shortened)", async () => {
      const created = await harness(
        { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE },
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
        { mcpToolPins: clashing },
      );
      await created.executor.start("run-1");
      expect(created.sessions.lastInput?.mcpTools?.map((pin) => pin.exposedName)).toEqual([clashA, clashB]);
      expect(created.store.run.status).toBe("succeeded");
    });

    it("creates an AI Studio session with the Gemini credential ref, the run's web tools and sub-agents", async () => {
      const { created, spec } = await launchRun({
        provider: "gemini-cli",
        model: "google-ai-studio.gemini-4-neon",
        webTools: "search",
        subAgents: true,
      });
      expect(created).toMatchObject({
        credentialRef: "env:GEMINI_API_KEY",
        protocol: "gemini-generate-content",
        allowedModels: ["google-ai-studio.gemini-4-neon"],
        webTools: "search",
        subAgents: true,
      });
      expect(created.terms?.entry).toMatchObject({
        modelId: "google-ai-studio.gemini-4-neon",
        provider: "google-ai-studio",
      });
      expect(spec).toMatchObject({
        provider: "gemini-cli",
        image: GEMINI_IMAGE,
        subAgents: true,
        webTools: "search",
      });
      expect(spec.commandTimeouts).toEqual({ defaultMs: 600_000, maxMs: 600_000 });
      expect(spec.toolImage).toBeUndefined();
    });

    it("puts web tools and sub-agents off in a Gemini spec, and leaves both out of its session", async () => {
      const { created, spec } = await launchRun({
        provider: "gemini-cli",
        model: "google-ai-studio.gemini-4-neon",
        webTools: "off",
        subAgents: false,
      });
      expect(created).not.toHaveProperty("webTools");
      expect(created).not.toHaveProperty("subAgents");
      expect(spec).toMatchObject({ subAgents: false, webTools: "off" });
      // A snapshot from before the columns: both off.
      const older = await launchRun({ provider: "gemini-cli", model: "google-ai-studio.gemini-4-neon" });
      expect(older.spec).toMatchObject({ subAgents: false, webTools: "off" });
    });

    it("never asks for native pins for a Gemini CLI run (its shells share the agent's container)", async () => {
      const nativeToolPins = vi.fn(async () => []);
      const { created, spec } = await launchRun(
        { provider: "gemini-cli", model: "google-ai-studio.gemini-4-neon" },
        { nativeToolPins },
      );
      expect(nativeToolPins).not.toHaveBeenCalled();
      expect(created).toBeDefined();
      expect(spec).toBeDefined();
      expect(created).not.toHaveProperty("mcpTools");
      expect(spec).not.toHaveProperty("mcpTools");
    });

    it("uses the proxy's Application Default Credentials for a Vertex model", async () => {
      const { created } = await launchRun({ provider: "gemini-cli", model: "us.gemini-4-neon" });
      expect(created.credentialRef).toBe("gcp:application-default");
      expect(created.protocol).toBe("gemini-generate-content");
    });

    it("caps the Gemini command timeout at the run's timeout", async () => {
      const { spec } = await launchRun({
        provider: "gemini-cli",
        model: "google-ai-studio.gemini-4-neon",
        timeoutSec: 120,
      });
      expect(spec.commandTimeouts).toEqual({ defaultMs: 120_000, maxMs: 120_000 });
    });

    it("gives Claude Code runs sub-agents but never web tools, and Codex runs neither", async () => {
      const claude = await launchRun({
        provider: "claude-code",
        model: "claude-sonnet-5",
        webTools: "search",
        subAgents: true,
      });
      expect(claude.created.subAgents).toBe(true);
      expect(claude.created.webTools).toBeUndefined();
      expect(claude.spec.subAgents).toBe(true);
      expect(claude.spec.webTools).toBeUndefined();
      // Off (or a snapshot from before the column): no key, so the spec and its hash are unchanged.
      for (const overrides of [{}, { subAgents: false }]) {
        const claudeOff = await launchRun({ provider: "claude-code", model: "claude-sonnet-5", ...overrides });
        expect(claudeOff.created).not.toHaveProperty("subAgents");
        expect(claudeOff.spec).not.toHaveProperty("subAgents");
      }
      const codex = await launchRun({ provider: "codex", model: "gpt-5.6-sol", webTools: "search", subAgents: true });
      expect(codex.created.subAgents).toBeUndefined();
      expect(codex.created.webTools).toBeUndefined();
      expect(codex.spec).not.toHaveProperty("subAgents");
      expect(codex.spec).not.toHaveProperty("webTools");
      expect(codex.spec.commandTimeouts).toBeUndefined();
    });

    it("refuses a Gemini run without a worker image instead of launching the Codex image", async () => {
      const created = await harness(
        { provider: "gemini-cli", model: "google-ai-studio.gemini-4-neon", workerImage: null },
        IMAGE,
        new InMemoryCodingRunObserver(),
        undefined,
        { geminiCredentialRef: "env:GEMINI_API_KEY" },
      );
      await created.executor.start("run-1");
      expect(created.jobs.specs).toEqual([]);
      expect((created.store.terminations[0] as { error: string }).error).toMatch(/^coding_failure_preflight:/);
      expect(
        logged.some((entry) => String(entry.payload.reason).includes("coding_provider_not_configured:gemini-cli")),
      ).toBe(true);
    });

    it("hashes a Claude Code spec from a pre-upgrade snapshot exactly as before sub-agents existed", async () => {
      const { spec } = await launchRun({ provider: "claude-code", model: "claude-sonnet-5" });
      // The spec jobSpec built for this run before sub-agents existed, field by field.
      const before: JobSpec = {
        kind: "coding-agent",
        runId: "run-1",
        agentId: "agent-1",
        provider: "claude-code",
        image: CLAUDE_IMAGE,
        toolImage: CLAUDE_TOOL_IMAGE,
        inputArtifact: spec.inputArtifact,
        commandTimeouts: { defaultMs: 600_000, maxMs: 600_000 },
        timeoutSec: 900,
        limits: { cpus: 1, memoryMb: 1024, pids: 64, diskMb: 512 },
        labels: {},
        collectExclude: spec.collectExclude,
      };
      expect(spec).toEqual(before);
      expect(stableSpecHash(spec)).toBe(stableSpecHash(before));
      // With sub-agents on, the hash changes, as it should for a run dispatched after the upgrade.
      const on = await launchRun({ provider: "claude-code", model: "claude-sonnet-5", subAgents: true });
      expect(stableSpecHash(on.spec)).not.toBe(stableSpecHash(spec));
    });

    it("reports the Gemini protocol on the terminal event", async () => {
      const { events } = await launchRun({ provider: "gemini-cli", model: "google-ai-studio.gemini-4-neon" });
      expect(events.find((event) => event.stage === "terminal")).toMatchObject({
        outcome: "succeeded",
        workerProvider: "gemini-cli",
        proxyProtocol: "gemini-generate-content",
      });
    });
  });

  it("passes the worker's summary, tests, and tag through to VCS finalization and the persisted result", async () => {
    const created = await harness();
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "changes_ready",
      summary: "Fixed it.",
      tests: [{ command: "npm test", outcome: "passed" }],
      tag: "JIRA-123",
    });

    await created.executor.start("run-1");

    expect(created.vcs.lastFinalizeDetails).toEqual({
      summary: "Fixed it.",
      tests: [{ command: "npm test", outcome: "passed" }],
      tag: "JIRA-123",
    });
    expect(created.store.run.result).toMatchObject({ tag: "JIRA-123" });
  });

  describe("dependency cache report", () => {
    const report = {
      projects: [
        { path: ".", result: "hit", key: "abc", sizeBytes: 10, restoreMs: 4, rebuild: "skipped" },
        { path: "web", result: "cold", installMs: 900 },
        { path: "api", result: "nearest" },
      ],
    };
    const artifact = (outcome: string) =>
      JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome,
        summary: "Fixed it.",
        tests: [],
        dependencyCache: report,
      });

    it("stores the worker's report and names the restored folders for the PR body", async () => {
      const created = await harness();
      created.jobs.result.resultArtifact = artifact("changes_ready");
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.completions[0]?.record).toEqual({
        baseSha: "a".repeat(40),
        dependencyCacheResult: report,
      });
      expect(created.vcs.lastFinalizeDetails?.restoredDependencies).toEqual([".", "api"]);
      // Only in its own column: the run's result JSON is unchanged.
      expect(created.store.run.result).not.toHaveProperty("dependencyCache");
    });

    it("stores it on a no_changes run and a budget-exhausted one too", async () => {
      for (const outcome of ["no_changes", "budget_exhausted"]) {
        const created = await harness();
        created.jobs.result.resultArtifact = artifact(outcome);
        // A budget stop with changes would push them; with none it ends without a push.
        created.vcs.finalizeEmpty = true;
        await created.executor.start("run-1");
        expect(created.store.completions[0]?.record).toEqual({ dependencyCacheResult: report });
      }
    });

    it("records nothing and passes no folders on a run without a report", async () => {
      const created = await harness();
      await created.executor.start("run-1");
      expect(created.store.completions[0]?.record).toEqual({ baseSha: "a".repeat(40) });
      expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("restoredDependencies");
    });
  });

  it("loads the registry report and passes packages/refusals through to VCS finalization", async () => {
    const registryReport = vi.fn(async (runId: string) => {
      expect(runId).toBe("run-1");
      return {
        packages: [{ ecosystem: "npm", name: "@heroui/react", version: "3.2.6" }],
        packageRefusals: [{ ecosystem: "npm", name: "left-pad", reason: "wardby_package_not_allowed" }],
      };
    });
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, { registryReport });
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "changes_ready",
      summary: "Added HeroUI.",
      tests: [],
    });

    await created.executor.start("run-1");

    expect(registryReport).toHaveBeenCalledWith("run-1");
    expect(created.vcs.lastFinalizeDetails).toMatchObject({
      packages: [{ ecosystem: "npm", name: "@heroui/react", version: "3.2.6" }],
      packageRefusals: [{ ecosystem: "npm", name: "left-pad", reason: "wardby_package_not_allowed" }],
    });
  });

  it("treats a rejected registry report as nothing to report, never failing the run", async () => {
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      registryReport: async () => {
        throw new Error("registry_report_unavailable");
      },
    });
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "changes_ready",
      summary: "Added HeroUI.",
      tests: [],
    });

    await created.executor.start("run-1");

    expect(created.store.run.status).toBe("succeeded");
    expect(created.vcs.lastFinalizeDetails).toEqual({ summary: "Added HeroUI.", tests: [] });
  });

  it.each([
    [
      "throws synchronously",
      (): Promise<never> => {
        throw new Error("sync_failure");
      },
    ],
    [
      "returns a malformed report",
      (async () => ({ packages: null, packageRefusals: "x" })) as unknown as () => Promise<never>,
    ],
  ])("never fails finalization when the registry report %s", async (_label, registryReport) => {
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, { registryReport });
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "changes_ready",
      summary: "Added HeroUI.",
      tests: [],
    });

    await created.executor.start("run-1");

    expect(created.store.run.status).toBe("succeeded");
    expect(created.vcs.lastFinalizeDetails).toEqual({ summary: "Added HeroUI.", tests: [] });
  });

  it("skips materialization and VCS finalization for a no-change output", async () => {
    const created = await harness();
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "no_changes",
      summary: "Already correct.",
      tests: [],
    });
    await created.executor.start("run-1");
    expect(created.jobs.materializations).toBe(0);
    expect(created.vcs.finalized).toBe(0);
    expect(created.store.run.result).toMatchObject({ outcome: "no_changes" });
  });

  it("calls onCodingRunTerminal with the run id once the run's terminal write is done", async () => {
    const seen: Array<{ runId: string; status: string }> = [];
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      onCodingRunTerminal: async (runId) => {
        seen.push({ runId, status: created.store.run.status });
      },
    });
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "no_changes",
      summary: "Already correct.",
      tests: [],
    });
    await created.executor.start("run-1");
    expect(seen).toEqual([{ runId: "run-1", status: "succeeded" }]);
  });

  it("a throwing onCodingRunTerminal never changes the run's terminal state", async () => {
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      onCodingRunTerminal: () => {
        throw new Error("hook failed");
      },
    });
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "no_changes",
      summary: "Already correct.",
      tests: [],
    });
    await expect(created.executor.start("run-1")).resolves.toBeUndefined();
    expect(created.store.run.status).toBe("succeeded");
    expect(created.store.run.result).toMatchObject({ outcome: "no_changes" });
  });

  describe("budget overruns and budget stops", () => {
    const stoppedArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "budget_exhausted",
      summary: "Added the endpoint; tests still to write.",
      tests: [],
    });
    const PREFIX = "Stopped at its budget before finishing; the changes so far are in this draft.";

    it("delivers finished work that cost more than its limit, saying so on the host", async () => {
      const created = await harness({ budgetUsd: 1, budgetBaseUsd: 1 });
      const cancel = created.sessions.cancelSession.bind(created.sessions);
      created.sessions.cancelSession = async () => {
        await cancel();
        created.store.run.costUsd = 1.05;
      };
      await created.executor.start("run-1");

      expect(created.vcs.finalized).toBe(1);
      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.run.result).toMatchObject({ outcome: "pull_request_opened", pullRequestNumber: 42 });
      expect(created.observer.events.map((event) => event.stage)).not.toContain("budget_cutoff");
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
        outcome: "succeeded",
        overrunSentence: "Spent $1.05, $0.05 (5%) over its $1.00 budget.",
      });
    });

    it("finishes a no-change run that cost more than its limit as succeeded", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "no_changes",
        summary: "Already correct.",
        tests: [],
      });
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.run.result).toMatchObject({ outcome: "no_changes" });
    });

    it("pushes a budget-stopped run's changes as a draft pull request it can be continued from", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = stoppedArtifact;
      await created.executor.start("run-1");

      expect(created.jobs.materializations).toBe(1);
      expect(created.vcs.finalized).toBe(1);
      expect(created.vcs.lastFinalizeDetails?.summary).toBe(`${PREFIX}\n\nAdded the endpoint; tests still to write.`);
      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.completions).toHaveLength(1);
      expect(created.store.completions[0]).toMatchObject({
        status: "budget_exhausted",
        record: { baseSha: "a".repeat(40) },
      });
      const result = created.store.run.result as { outcome: string; summary: string; pullRequestNumber: number };
      expect(result).toMatchObject({ outcome: "pull_request_opened", pullRequestNumber: 42, usage: { costUsd: 0.01 } });
      expect(result.summary.startsWith(PREFIX)).toBe(true);
      expect(result.summary).toContain("Added the endpoint; tests still to write.");
      expect(created.store.recordedRefusals).toEqual([["run-1", "session-1"]]);
      const stages = created.observer.events.map((event) => event.stage);
      expect(stages).toContain("budget_cutoff");
      expect(stages).toContain("pull_request_opened");
      expect(created.observer.metrics.snapshot().terminalOutcomes).toEqual({ budget_exhausted: 1 });
      expect(created.vcs.notifyFinishedCalls).toEqual([
        {
          outcome: "budget_exhausted",
          agentName: "knock-knock-implement",
          summary: "Added the endpoint; tests still to write.",
          budgetSentence: "Out of budget: this run's $0.01 budget was used up.",
          changesPushed: { pullRequestNumber: 42 },
        },
      ]);
    });

    it("a fresh budget-stopped draft records its task in the pull request summary", async () => {
      const created = await harness({ budgetUsd: 0.005, request: "Add a README line" });
      created.jobs.result.resultArtifact = stoppedArtifact;
      await created.executor.start("run-1");

      const expected = `${PREFIX}\n\n### Task\n\n> Add a README line\n\nAdded the endpoint; tests still to write.`;
      expect(created.vcs.lastFinalizeDetails?.summary).toBe(expected);
      expect((created.store.run.result as { summary: string }).summary).toBe(expected);
    });

    it("keeps the task in the fallback summary when a step after the push fails", async () => {
      const created = await harness({ budgetUsd: 0.005, request: "Add a README line" });
      created.jobs.result.resultArtifact = stoppedArtifact;
      const executor = created.executor as unknown as { resultFor: (...args: unknown[]) => unknown };
      const real = executor.resultFor.bind(created.executor);
      let calls = 0;
      executor.resultFor = (...args: unknown[]) => {
        calls += 1;
        if (calls === 1) throw new Error("result_build_failed");
        return real(...args);
      };
      await created.executor.start("run-1");

      expect((created.store.run.result as { summary: string }).summary).toBe(
        `${PREFIX}\n\n### Task\n\n> Add a README line`,
      );
    });

    it("a budget-stopped continuation still sends no description", async () => {
      const created = await harness({
        budgetUsd: 0.005,
        rootCodingRunId: "root-run",
        headRef: "wardby/run-root-run",
        request: "Add a README line",
      });
      created.jobs.result.resultArtifact = stoppedArtifact;
      await created.executor.start("run-1");

      expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("description");
    });

    it("a later continuation's task carries the recorded Task inside the description note", async () => {
      const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      created.store.pullRequestDescriptionBaseline = async () => ({
        recordedSha256: null,
        previousAgentText: budgetStoppedSummary(WORKER_BUDGET_EXHAUSTED_SUMMARY, "Add a README line"),
        agentTextRunId: "root-run",
      });
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      const task = input!.task as string;
      const note = task.slice(task.indexOf("<untrusted_pr_description>"), task.indexOf("</untrusted_pr_description>"));
      expect(note).toContain("### Task\n\n> Add a README line");
    });

    it("ends a budget-stopped run without a push when it made no changes", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = stoppedArtifact;
      created.vcs.finalizeEmpty = true;
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.run.result).toMatchObject({ outcome: "budget_exhausted", usage: { costUsd: 0.01 } });
      expect(created.store.run.result).not.toHaveProperty("pullRequestNumber");
      expect((created.store.run.result as { summary: string }).summary).toBe(
        "Added the endpoint; tests still to write.",
      );
      expect(created.store.recordedRefusals).toEqual([["run-1", "session-1"]]);
      expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("changesPushed");
    });

    it("ends a budget-stopped run out of budget, not failed, when its changes cannot be pushed", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = stoppedArtifact;
      created.vcs.finalizeChanges = async () => {
        throw new Error("vcs_protected_path:x");
      };
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.terminations).toEqual([]);
      expect(created.store.run.result).toMatchObject({ outcome: "budget_exhausted" });
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ outcome: "budget_exhausted" });
      expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("changesPushed");
      expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("protectedPathSentence");
    });

    it("pushes nothing for a budget-stopped run that was stopped while its result was collected", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = stoppedArtifact;
      created.jobs.materializeWorkspace = async () => {
        created.store.run.status = "cancelled";
        return { bundle: false };
      };
      await created.executor.start("run-1");

      expect(created.vcs.finalized).toBe(0);
      expect(created.store.run.status).toBe("cancelled");
      expect(created.store.completions).toEqual([]);
    });

    it("pushes a budget-stopped continuation's changes to its pull request", async () => {
      const created = await harness({ budgetUsd: 0.005, rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      created.jobs.result.resultArtifact = stoppedArtifact;
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.run.result).toMatchObject({ outcome: "pull_request_updated", pullRequestNumber: 42 });
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
        outcome: "budget_exhausted",
        changesPushed: { pullRequestNumber: 42 },
      });
    });

    it("records the pushed outcome when a step after the push fails", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = stoppedArtifact;
      const executor = created.executor as unknown as { resultFor: (...args: unknown[]) => unknown };
      const real = executor.resultFor.bind(created.executor);
      let calls = 0;
      executor.resultFor = (...args: unknown[]) => {
        calls += 1;
        if (calls === 1) throw new Error("result_build_failed");
        return real(...args);
      };
      await created.executor.start("run-1");

      expect(created.vcs.finalized).toBe(1);
      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.run.result).toMatchObject({
        outcome: "pull_request_opened",
        pullRequestNumber: 42,
        summary: PREFIX,
        tests: [],
      });
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ changesPushed: { pullRequestNumber: 42 } });
    });

    it("still refuses to launch a run that has already spent past its limit", async () => {
      const created = await harness({ budgetUsd: 1, costUsd: 1.05 });
      await created.executor.start("run-1");

      expect(created.jobs.launches).toBe(0);
      expect(created.sessions.creates).toBe(0);
      expect(created.store.run.status).toBe("refused");
      expect(created.store.terminations[0]).toMatchObject({ audit: { failureCategory: "budget" } });
      expect(logged.some((line) => String(line.payload.reason).includes("coding_run_budget_invalid"))).toBe(true);
    });

    describe("a budget stop with the workers' own budget summary", () => {
      const workerStoppedArtifact = JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "budget_exhausted",
        summary: WORKER_BUDGET_EXHAUSTED_SUMMARY,
        tests: [],
      });
      const CONTINUATION = { budgetUsd: 0.005, rootCodingRunId: "root-run", headRef: "wardby/run-root-run" };

      it("leaves a continuation's pull request description untouched", async () => {
        const created = await harness(CONTINUATION);
        created.jobs.result.resultArtifact = workerStoppedArtifact;
        created.store.pullRequestDescriptionBaseline = async () => ({
          recordedSha256: "f".repeat(64),
          previousAgentText: "The original description text.",
          agentTextRunId: "root-run",
        });
        created.store.recordPullRequestDescription = async () => {
          throw new Error("must not record a description");
        };
        created.vcs.continuationPullRequestDraft = async () => true;
        created.vcs.finalizeDescription = { kind: "replaced", sha256: "e".repeat(64), agentTextRunId: "run-1" };
        await created.executor.start("run-1");

        expect(created.vcs.finalized).toBe(1);
        expect(created.vcs.lastFinalizeDetails).not.toHaveProperty("description");
        expect(created.store.run.status).toBe("budget_exhausted");
        expect(created.store.run.result).toMatchObject({ outcome: "pull_request_updated", pullRequestNumber: 42 });
        expect(created.store.completions[0]?.record).not.toHaveProperty("prDescriptionOutcome");
        expect(created.store.completions[0]?.record).not.toHaveProperty("prDescriptionSha256");
        expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
          outcome: "budget_exhausted",
          changesPushed: { pullRequestNumber: 42 },
        });
      });

      it("starts a fresh pull request's description with the stopped note alone", async () => {
        const created = await harness({ budgetUsd: 0.005 });
        created.jobs.result.resultArtifact = workerStoppedArtifact;
        let askedDraft = false;
        created.vcs.continuationPullRequestDraft = async () => {
          askedDraft = true;
          return false;
        };
        await created.executor.start("run-1");

        expect(askedDraft).toBe(false);
        expect(created.vcs.finalized).toBe(1);
        expect(created.vcs.lastFinalizeDetails?.summary).toBe(PREFIX);
        expect(created.store.run.status).toBe("budget_exhausted");
        expect(created.store.run.result).toMatchObject({ outcome: "pull_request_opened", summary: PREFIX });
      });
    });

    describe("a continuation whose pull request is no longer a draft", () => {
      const CONTINUATION = { budgetUsd: 0.005, rootCodingRunId: "root-run", headRef: "wardby/run-root-run" };

      function expectNothingPushed(created: Awaited<ReturnType<typeof harness>>) {
        expect(created.jobs.materializations).toBe(0);
        expect(created.vcs.finalized).toBe(0);
        expect(created.store.run.status).toBe("budget_exhausted");
        expect(created.store.terminations).toEqual([]);
        expect(created.store.run.result).toMatchObject({ outcome: "budget_exhausted" });
        expect(created.store.run.result).not.toHaveProperty("pullRequestNumber");
        expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ outcome: "budget_exhausted" });
        expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("changesPushed");
      }

      it("pushes nothing when the host says it is ready for review", async () => {
        const created = await harness(CONTINUATION);
        created.jobs.result.resultArtifact = stoppedArtifact;
        created.vcs.continuationPullRequestDraft = async () => false;
        created.store.pullRequestMarkedReady = async () => false;
        await created.executor.start("run-1");
        expectNothingPushed(created);
      });

      it("falls back to wardby's mark-ready record when the host's state is unknown", async () => {
        const created = await harness(CONTINUATION);
        created.jobs.result.resultArtifact = stoppedArtifact;
        created.vcs.continuationPullRequestDraft = async () => undefined;
        const asked: string[] = [];
        created.store.pullRequestMarkedReady = async (rootRunId) => {
          asked.push(rootRunId);
          return true;
        };
        await created.executor.start("run-1");
        expect(asked).toEqual(["root-run"]);
        expectNothingPushed(created);
      });

      it("still pushes to a draft pull request", async () => {
        const host = await harness(CONTINUATION);
        host.jobs.result.resultArtifact = stoppedArtifact;
        host.vcs.continuationPullRequestDraft = async () => true;
        host.store.pullRequestMarkedReady = async () => true;
        await host.executor.start("run-1");
        expect(host.vcs.finalized).toBe(1);
        expect(host.store.run.result).toMatchObject({ outcome: "pull_request_updated", pullRequestNumber: 42 });

        const record = await harness(CONTINUATION);
        record.jobs.result.resultArtifact = stoppedArtifact;
        record.vcs.continuationPullRequestDraft = async () => undefined;
        record.store.pullRequestMarkedReady = async () => false;
        await record.executor.start("run-1");
        expect(record.vcs.finalized).toBe(1);
        expect(record.store.run.result).toMatchObject({ outcome: "pull_request_updated", pullRequestNumber: 42 });
      });
    });

    it("re-notifies a recovered budget-stopped run with the changes it pushed", async () => {
      const handle = { backend: "fake", id: "job-1" };
      const created = await harness({
        status: "budget_exhausted",
        jobHandle: handle,
        proxySessionId: "session-1",
        budgetUsd: 0.005,
        result: {
          schemaVersion: 1,
          outcome: "pull_request_opened",
          repository: "openai/example",
          baseRef: "main",
          headRef: "wardby/run-run-1",
          commitSha: "b".repeat(40),
          pullRequestUrl: "https://github.com/openai/example/pull/42",
          pullRequestNumber: 42,
          summary: PREFIX,
          tests: [],
          usage: { tokensIn: 1, tokensOut: 1, costUsd: 0.01 },
        },
      });
      await created.vcs.prepareWorkspace({
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-run-1",
        protectedPaths: ["CODEOWNERS"],
      });
      await expect(created.executor.recover({ runId: "run-1", ...handle })).resolves.toEqual({ state: "terminal" });
      expect(created.vcs.notifyFinishedCalls).toHaveLength(1);
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
        outcome: "budget_exhausted",
        changesPushed: { pullRequestNumber: 42 },
      });
    });

    it("re-notifies a recovered budget-stopped run that pushed nothing without changes", async () => {
      const created = await harness({
        status: "budget_exhausted",
        budgetUsd: 0.005,
        result: {
          schemaVersion: 1,
          outcome: "budget_exhausted",
          repository: "openai/example",
          baseRef: "main",
          summary: "Ran out.",
          tests: [],
          usage: { tokensIn: 1, tokensOut: 1, costUsd: 0.01 },
        },
      });
      await created.vcs.prepareWorkspace({
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-run-1",
        protectedPaths: ["CODEOWNERS"],
      });
      await created.executor.start("run-1");
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ outcome: "budget_exhausted" });
      expect(created.vcs.notifyFinishedCalls[0]).not.toHaveProperty("changesPushed");
    });

    it("delivers a resumed launched run whose cost is already past its limit, as recover() does", async () => {
      const handle = { backend: "fake", id: "job-1" };
      const created = await harness({ jobHandle: handle, proxySessionId: "session-1", budgetUsd: 1, costUsd: 1.05 });
      await created.vcs.prepareWorkspace({
        runId: "run-1",
        repository: "openai/example",
        baseRef: "main",
        headRef: "wardby/run-run-1",
        protectedPaths: ["CODEOWNERS"],
      });
      await created.executor.start("run-1");

      expect(created.jobs.launches).toBe(0);
      expect(created.vcs.finalized).toBe(1);
      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.run.result).toMatchObject({ outcome: "pull_request_opened", pullRequestNumber: 42 });
    });

    it("pushes a budget-stopped local run's changes to its branch", async () => {
      const created = await harness({ budgetUsd: 0.005 });
      created.jobs.result.resultArtifact = stoppedArtifact;
      created.vcs.pushBranchOnly = true;
      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.run.result).toMatchObject({ outcome: "branch_pushed", headRef: "wardby/run-run-1" });
      expect(created.store.completions[0]?.record).toMatchObject({ resultBranch: "wardby/run-run-1" });
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ changesPushed: {} });
    });
  });

  it("refuses invalid ownership before creating a workspace, session, or job", async () => {
    const created = await harness({ ownerId: null });
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    expect(created.vcs.prepared).toBe(0);
    expect(created.sessions.creates).toBe(0);
    expect(created.jobs.launches).toBe(0);
  });

  it("never relaunches an ambiguous session without a durable job handle", async () => {
    const created = await harness({ proxySessionId: "existing-session" });
    await created.executor.start("run-1");
    expect(created.jobs.launches).toBe(0);
    expect(created.sessions.creates).toBe(0);
    expect(created.sessions.cancels).toBe(1);
    expect(created.store.run.status).toBe("failed");
  });

  it("does not duplicate work owned by another durable provisioning claim", async () => {
    const created = await harness({ provisioningClaim: "other-process" });
    await created.executor.start("run-1");
    expect(created.vcs.prepared).toBe(0);
    expect(created.sessions.creates).toBe(0);
    expect(created.jobs.launches).toBe(0);
    expect(created.store.run.status).toBe("running");
  });

  it("leaves a run pending, with no workspace, session, or job, when every slot is taken", async () => {
    const created = await harness({ status: "pending" });
    created.store.slotsFull = true;
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("pending");
    expect(created.vcs.prepared).toBe(0);
    expect(created.sessions.creates).toBe(0);
    expect(created.jobs.launches).toBe(0);
  });

  it("queues a run the cluster has no room for, before claiming a slot or touching anything", async () => {
    const created = await harness({ status: "pending" });
    created.jobs.capacity = false;
    await created.executor.start("run-1");
    expect(created.store.queuedForCapacity).toEqual(["run-1"]);
    expect(created.store.run.status).toBe("pending");
    expect(created.store.run.provisioningClaim ?? null).toBeNull();
    expect(created.store.terminations).toEqual([]);
    expect(created.vcs.prepared).toBe(0);
    expect(created.sessions.creates).toBe(0);
    expect(created.jobs.launches).toBe(0);
    expect(created.jobs.capacityChecks[0]?.runId).toBe("run-1");
  });

  it("launches as usual when the cluster has room, or when the capacity check itself fails", async () => {
    for (const capacity of [true, new Error("quota api down")]) {
      const created = await harness({});
      created.jobs.capacity = capacity;
      await created.executor.start("run-1");
      expect(created.store.queuedForCapacity).toEqual([]);
      expect(created.jobs.launches).toBe(1);
    }
  });

  it("persists a derivable handle before launching, and again after, idempotently", async () => {
    const created = await harness({ status: "pending" });
    created.jobs.planned = { backend: "fake", id: "planned" };
    let persistedWhenLaunchStarted: unknown;
    created.jobs.onLaunch = () => void (persistedWhenLaunchStarted = created.store.run.jobHandle);
    await created.executor.start("run-1");
    // The cluster is only touched once a handle exists to clean it up with.
    expect(persistedWhenLaunchStarted).toEqual({ backend: "fake", id: "planned-run-1" });
    expect(created.store.persistedHandles).toEqual([
      { backend: "fake", id: "planned-run-1" },
      { backend: "fake", id: "planned-run-1" },
    ]);
    expect(created.store.run.jobHandle).toEqual({ backend: "fake", id: "planned-run-1" });
  });

  it("keeps a persisted handle when a derivable launch throws, so recovery can clean the backend up", async () => {
    const created = await harness({ status: "pending" });
    created.jobs.planned = { backend: "fake", id: "planned" };
    created.jobs.launchError = new Error("kubernetes_pod_start_timeout");
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("failed");
    const handle = created.store.run.jobHandle;
    expect(handle).toEqual({ backend: "fake", id: "planned-run-1" });

    // A replica that crashed instead of failing cleanly finds the handle and removes the run's objects.
    const crashed = await harness({ jobHandle: handle, proxySessionId: "session-1" });
    crashed.jobs.statusValue = { state: "running" };
    await expect(crashed.executor.recover({ runId: "run-1", backend: "fake", id: "other" })).resolves.toEqual({
      state: "lost",
      reason: "coding_job_handle_mismatch",
    });
    expect(crashed.jobs.stops).toBe(1);
    expect(crashed.jobs.removals).toBe(1);
  });

  it("without a planned handle (Docker) persists only after launch", async () => {
    const created = await harness({ status: "pending" });
    let persistedWhenLaunchStarted: unknown = "unset";
    created.jobs.onLaunch = () => void (persistedWhenLaunchStarted = created.store.run.jobHandle);
    await created.executor.start("run-1");
    expect(created.jobs.plannedHandle(created.jobs.lastSpec!)).toBeUndefined();
    expect(persistedWhenLaunchStarted).toBeNull();
    expect(created.store.persistedHandles).toEqual([{ backend: "fake", id: "job-1" }]);
  });

  it("fails closed when a launch returns a handle other than the one already persisted", async () => {
    const created = await harness({ status: "pending" });
    created.jobs.planned = { backend: "fake", id: "planned" };
    created.jobs.launch = async (spec) => {
      created.jobs.launches += 1;
      created.jobs.lastSpec = spec;
      return { backend: "fake", id: "something-else" };
    };
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("failed");
    expect(created.store.terminations.at(-1)).toMatchObject({ status: "failed" });
  });

  describe("a launch the cluster refuses for capacity (namespace quota)", () => {
    async function refused() {
      const clock = { now: new Date("2026-10-18T12:00:00Z") };
      const created = await harness({ status: "pending" }, IMAGE, new InMemoryCodingRunObserver(), undefined, {
        now: () => clock.now,
      });
      created.jobs.planned = { backend: "fake", id: "planned" };
      created.jobs.launchError = new JobCapacityError("kubernetes_quota_exceeded");
      return { ...created, clock };
    }

    it("returns the run to the queue instead of failing it", async () => {
      const created = await refused();
      await created.executor.start("run-1");

      expect(created.store.terminations).toEqual([]);
      expect(created.store.requeues).toEqual([
        {
          runId: "run-1",
          owned: { claimId: expect.any(String), planned: { backend: "fake", id: "planned-run-1" } },
        },
      ]);
      expect(created.store.run).toMatchObject({ status: "pending", jobHandle: null, proxySessionId: null });
      expect(created.sessions.cancels).toBe(1);
      expect(created.vcs.cleaned).toBe(1);
      expect(created.vcs.notifyFinishedCalls).toEqual([]);
      // The launcher already removed what it created; there is no job to stop.
      expect(created.jobs.stops).toBe(0);
      expect(created.jobs.removals).toBe(0);
      await expect(created.capabilities.get("run-1")).rejects.toThrow("coding_capability_unavailable");
      expect(created.observer.events.map((event) => event.stage)).toEqual(["queued", "prepared", "queued"]);
      expect(created.observer.events.at(-1)).toMatchObject({ stage: "queued", runId: "run-1" });
    });

    it("passes only the claim when the backend has no planned handle", async () => {
      const created = await refused();
      created.jobs.planned = undefined;
      await created.executor.start("run-1");
      expect(created.store.requeues.map((call) => call.owned)).toEqual([{ claimId: expect.any(String) }]);
      expect(created.store.run.status).toBe("pending");
    });

    it("writes nothing more when the run is no longer this attempt's to requeue", async () => {
      const created = await refused();
      created.store.requeueAnswer = "not_owned";
      await created.executor.start("run-1");
      expect(created.store.requeues).toHaveLength(1);
      expect(created.store.terminations).toEqual([]);
      expect(created.store.completions).toEqual([]);
      expect(created.vcs.notifyFinishedCalls).toEqual([]);
      expect(created.observer.events.map((event) => event.stage)).toEqual(["queued", "prepared"]);
    });

    it("waits out the backoff before trying the run again, then launches it", async () => {
      const created = await refused();
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(1);
      const touched = () => ({
        prepared: created.vcs.prepared,
        cleaned: created.vcs.cleaned,
        sessions: created.sessions.creates,
        cancels: created.sessions.cancels,
        persisted: created.store.persistedHandles.length,
        heartbeats: created.store.heartbeats,
        requeues: created.store.requeues.length,
        capacityChecks: created.jobs.capacityChecks.length,
      });
      const before = touched();

      // As drainCodingQueue would, just inside the backoff: nothing is claimed or launched.
      created.jobs.launchError = undefined;
      created.clock.now = new Date(created.clock.now.getTime() + CAPACITY_RETRY_BACKOFF_MS - 1);
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(1);
      expect(created.store.run).toMatchObject({ status: "pending", provisioningClaim: null, jobHandle: null });
      expect(touched()).toEqual(before);

      // After the backoff it is tried normally, and launches now that the cluster has room.
      created.clock.now = new Date(created.clock.now.getTime() + 1);
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(2);
      expect(created.store.run.status).toBe("succeeded");
      expect(created.store.terminations).toEqual([]);
      expect(created.sessions.creates).toBe(2);
    });

    it("removes the run's input artifact: the next attempt writes its own", async () => {
      const created = await refused();
      let written = false;
      created.jobs.onLaunch = () => {
        written = existsSync(created.jobs.lastSpec!.inputArtifact);
      };
      await created.executor.start("run-1");
      expect(written).toBe(true);
      expect(existsSync(join(created.root, "artifacts", "run-1"))).toBe(false);
    });

    it("fails the run the normal way when the session has spend recorded, removing the refused job", async () => {
      const created = await refused();
      created.store.requeueAnswer = "spend_recorded";
      await created.executor.start("run-1");
      expect(created.store.requeues).toHaveLength(1);
      expect(created.store.run.status).toBe("failed");
      expect(created.store.terminations).toHaveLength(1);
      // The planned handle names the launcher's requeued record: stopped and removed, never left to relaunch.
      expect(created.jobs.stops).toBe(1);
      expect(created.jobs.removals).toBe(1);
      expect(created.vcs.cleaned).toBe(1);
      expect(created.observer.events.map((event) => event.stage)).toEqual([
        "queued",
        "prepared",
        "stopping",
        "terminal",
        "cleanup",
      ]);
    });

    it("cleans up a refused continuation that then times out in the queue", async () => {
      const created = await refused();
      Object.assign(created.store.run, { rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      await created.executor.start("run-1");
      expect(created.vcs.notifyStartedCalls).toBe(1);
      expect(created.store.run.status).toBe("pending");
      // drainCodingQueue failed it with coding_queue_timeout, then hands it to the executor.
      created.store.run.status = "failed";
      await created.executor.cleanupQueueTimeout("run-1");
      expect(created.vcs.notifyFinishedCalls).toEqual([{ outcome: "failed", agentName: "knock-knock-implement" }]);
      expect(created.vcs.notifyFinishedTargets[0]).toMatchObject({
        runId: "run-1",
        continuation: { rootRunId: "root-run" },
      });
      expect(existsSync(join(created.root, "artifacts", "run-1"))).toBe(false);
      // Its backoff entry is gone too: a start is no longer skipped silently.
      const before = created.observer.events.length;
      await created.executor.start("run-1");
      expect(created.observer.events.slice(before).map((event) => event.stage)).toContain("queued");
    });

    it("leaves a queue-timed-out run that never started a continuation without a host signal", async () => {
      const created = await harness({ status: "failed" });
      await created.executor.cleanupQueueTimeout("run-1");
      expect(created.vcs.notifyFinishedCalls).toEqual([]);
    });

    describe("recovery after a crash between the refusal and the requeue", () => {
      /** The launcher recorded the refusal; the store still says running with the planned handle. */
      async function crashed() {
        const planned = { backend: "fake", id: "planned-run-1" };
        const created = await harness({ status: "running", jobHandle: planned, proxySessionId: "session-1" });
        created.jobs.statusValue = { state: "pending", capacityRefused: true };
        await mkdir(join(created.root, "artifacts", "run-1"), { recursive: true });
        await writeFile(join(created.root, "artifacts", "run-1", "input.json"), "{}");
        return { ...created, planned };
      }

      it("finishes the requeue instead of reporting the run active forever", async () => {
        const created = await crashed();
        await expect(created.executor.recover({ runId: "run-1", ...created.planned })).resolves.toEqual({
          state: "active",
        });
        expect(created.store.requeues).toEqual([{ runId: "run-1", owned: { planned: created.planned } }]);
        expect(created.store.run).toMatchObject({ status: "pending", jobHandle: null, proxySessionId: null });
        expect(created.store.terminations).toEqual([]);
        expect(created.store.heartbeats).toBe(0);
        expect(created.jobs.stops).toBe(0);
        expect(created.vcs.notifyFinishedCalls).toEqual([]);
        expect(existsSync(join(created.root, "artifacts", "run-1"))).toBe(false);
        expect(created.observer.events.map((event) => event.stage)).toEqual(["queued"]);
      });

      it("ends the run as lost when the session has spend recorded", async () => {
        const created = await crashed();
        created.store.requeueAnswer = "spend_recorded";
        const recovered = await created.executor.recover({ runId: "run-1", ...created.planned });
        expect(recovered.state).toBe("lost");
        expect(created.store.run.status).toBe("lost");
        expect(created.jobs.stops).toBe(1);
        expect(created.jobs.removals).toBe(1);
      });

      it("reports a run another path already requeued or ended without touching it", async () => {
        const created = await crashed();
        created.store.requeueAnswer = "not_owned";
        await expect(created.executor.recover({ runId: "run-1", ...created.planned })).resolves.toEqual({
          state: "active",
        });
        expect(created.store.terminations).toEqual([]);
        expect(existsSync(join(created.root, "artifacts", "run-1"))).toBe(true);
      });
    });

    it("still fails the run when the store cannot requeue", async () => {
      const created = await refused();
      (created.store as { requeueAfterCapacityRefusal?: unknown }).requeueAfterCapacityRefusal = undefined;
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      expect(created.store.terminations).toHaveLength(1);
    });
  });

  it("never relaunches a stale provisioning claim during recovery", async () => {
    const created = await harness({ provisioningClaim: "dead-process", proxySessionId: "session-1" });
    await expect(
      created.executor.recover({ runId: "run-1", backend: "provisioning", id: "dead-process" }),
    ).resolves.toEqual({ state: "lost", reason: "coding_ambiguous_provisioning" });
    expect(created.sessions.creates).toBe(0);
    expect(created.sessions.cancels).toBe(1);
    expect(created.jobs.launches).toBe(0);
    expect(created.store.run.status).toBe("lost");
  });

  // A launch is one long await: on a real cluster the pod cannot be scheduled until an
  // autoscaler has built a node for it, which took ~2 minutes on GKE Autopilot's gVisor
  // pool. The reconciler declares any run lost whose heartbeat is older than
  // HEARTBEAT_TIMEOUT_MS, so without beating during the launch a perfectly healthy run is
  // killed and its pod deleted underneath the launch that is still running (measured
  // 2026-09-23: lost at 60s, then the interrupted launch failed 32s later). Counting beats
  // only WHILE launch is in flight is the whole point — the poll loop afterwards beats
  // either way, so a total count would pass with the bug present.
  it("beats the heartbeat while a slow launch is provisioning", async () => {
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, { heartbeatIntervalMs: 5 });
    let beatsDuringLaunch = 0;
    const inner = created.jobs.launch.bind(created.jobs);
    created.jobs.launch = async (spec) => {
      const before = created.store.heartbeats;
      await new Promise((r) => setTimeout(r, 80));
      beatsDuringLaunch = created.store.heartbeats - before;
      return inner(spec);
    };
    await created.executor.start("run-1");
    expect(beatsDuringLaunch).toBeGreaterThan(0);
  });

  // Reproduces the run-swept-while-cloning case: claimProvisioning sets heartbeatAt once, and a clone
  // that outlives HEARTBEAT_TIMEOUT_MS let recover() abandon the run as coding_ambiguous_provisioning.
  it("beats the heartbeat while a slow workspace is prepared", async () => {
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, { heartbeatIntervalMs: 5 });
    let beatsDuringPrepare = 0;
    const inner = created.vcs.prepareWorkspace.bind(created.vcs);
    created.vcs.prepareWorkspace = async (input) => {
      const before = created.store.heartbeats;
      await new Promise((r) => setTimeout(r, 80));
      beatsDuringPrepare = created.store.heartbeats - before;
      return inner(input);
    };
    await created.executor.start("run-1");
    expect(beatsDuringPrepare).toBeGreaterThan(0);
  });

  it("beats the heartbeat while the input is written", async () => {
    // A continuation: writeInput reads the stored PR description baseline from the store, a step that runs
    // inside writeInput and nowhere else (prepareWorkspace has already returned by then).
    const created = await harness(
      { rootCodingRunId: "root-run", headRef: "wardby/run-root-run" },
      IMAGE,
      new InMemoryCodingRunObserver(),
      undefined,
      { heartbeatIntervalMs: 5 },
    );
    let beatsDuringInput = 0;
    let calls = 0;
    created.store.pullRequestDescriptionBaseline = async () => {
      const before = created.store.heartbeats;
      await new Promise((r) => setTimeout(r, 80));
      // Later calls (finishing the run) are outside writeInput; keep the beats seen by the first.
      if (calls++ === 0) beatsDuringInput = created.store.heartbeats - before;
      return { recordedSha256: null, previousAgentText: "Previous body", agentTextRunId: "root-run" };
    };
    await created.executor.start("run-1");
    expect(beatsDuringInput).toBeGreaterThan(0);
  });

  it("stops beating once the launch returns, leaving the poll loop in charge", async () => {
    const created = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, { heartbeatIntervalMs: 5 });
    await created.executor.start("run-1");
    const settled = created.store.heartbeats;
    await new Promise((r) => setTimeout(r, 40));
    expect(created.store.heartbeats).toBe(settled);
  });

  it("recovers an active persisted job without relaunching it", async () => {
    const handle = { backend: "fake", id: "job-1" };
    const created = await harness({ jobHandle: handle, proxySessionId: "session-1" });
    created.jobs.statusValue = { state: "running" };
    await expect(created.executor.recover({ runId: "run-1", ...handle })).resolves.toEqual({ state: "active" });
    expect(created.jobs.launches).toBe(0);
    // recover() beats once; the observer loop it starts beats on each poll after.
    expect(created.store.heartbeats).toBeGreaterThanOrEqual(1);
    await created.executor.close();
  });

  describe("a run another process launched, adopted through recover()", () => {
    const handle = { backend: "fake", id: "job-1" };
    const FAST_POLL = { pollMinMs: 1, pollMaxMs: 2 };
    const limited = {
      jobHandle: handle,
      proxySessionId: "session-1",
      budgetUsd: 1,
      budgetBaseUsd: 1,
      budgetLimitUsd: 1.5,
    };

    it("is topped up while it runs, as its launcher would have", async () => {
      const created = await harness(limited, IMAGE, undefined, undefined, FAST_POLL);
      const asked: string[] = [];
      created.store.topUpBudget = async (runId: string) => {
        asked.push(runId);
        return { outcome: "not_needed", near: true };
      };
      created.jobs.statusValue = { state: "running" };
      await expect(created.executor.recover({ runId: "run-1", ...handle })).resolves.toEqual({ state: "active" });
      await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(2));
      expect(asked.every((runId) => runId === "run-1")).toBe(true);
      await created.executor.close();
    });

    it("stops asking once its top-up is refused", async () => {
      const created = await harness(limited, IMAGE, undefined, undefined, FAST_POLL);
      const answers: TopUpOutcome[] = ["granted", "unavailable"];
      let asked = 0;
      created.store.topUpBudget = async () => {
        asked += 1;
        return { outcome: answers.shift() ?? "not_needed" };
      };
      let polls = 0;
      created.jobs.status = async () => {
        polls += 1;
        return { state: "running" };
      };
      await created.executor.recover({ runId: "run-1", ...handle });
      await vi.waitFor(() => expect(polls).toBeGreaterThanOrEqual(6));
      expect(asked).toBe(2);
      await created.executor.close();
    });

    it("never asks for a top-up for a run without a limit", async () => {
      const created = await harness(
        { jobHandle: handle, proxySessionId: "session-1", budgetUsd: 1, budgetBaseUsd: 1 },
        IMAGE,
        undefined,
        undefined,
        FAST_POLL,
      );
      let asked = 0;
      created.store.topUpBudget = async () => {
        asked += 1;
        return { outcome: "granted" };
      };
      let polls = 0;
      created.jobs.status = async () => {
        polls += 1;
        return { state: "running" };
      };
      await created.executor.recover({ runId: "run-1", ...handle });
      await vi.waitFor(() => expect(polls).toBeGreaterThanOrEqual(4));
      expect(asked).toBe(0);
      await created.executor.close();
    });

    it("is observed by one loop however often the reconciler recovers it, and reports no running stage", async () => {
      const created = await harness(limited, IMAGE, undefined, undefined, FAST_POLL);
      let statusCalls = 0;
      created.jobs.status = async () => {
        statusCalls += 1;
        return { state: "running" };
      };
      await created.executor.recover({ runId: "run-1", ...handle });
      await created.executor.recover({ runId: "run-1", ...handle });
      await created.executor.recover({ runId: "run-1", ...handle });
      // Each recover() asks the job's status once itself; only the first starts a loop.
      await vi.waitFor(() => expect(statusCalls).toBeGreaterThan(3));
      await created.executor.close();
      expect(created.observer.events.some((event) => event.stage === "running")).toBe(false);
    });

    it("is left for the next adopter, untouched, when this process closes", async () => {
      const created = await harness(limited, IMAGE, undefined, undefined, FAST_POLL);
      created.jobs.statusValue = { state: "running" };
      await created.executor.recover({ runId: "run-1", ...handle });
      await created.executor.close();
      expect(created.jobs.removals).toBe(0);
    });

    it("is finished by the adopting process when its job ends", async () => {
      const created = await harness(limited, IMAGE, undefined, undefined, FAST_POLL);
      let polls = 0;
      created.jobs.status = async () => (++polls < 3 ? { state: "running" } : { state: "failed" });
      await created.executor.recover({ runId: "run-1", ...handle });
      await vi.waitFor(() => expect(created.store.terminations).toHaveLength(1));
      expect(polls).toBe(3);
      await created.executor.close();
    });
  });

  describe("a run finished by a control-plane process that has no copy of its checkout", () => {
    const handle = { backend: "fake", id: "job-1" };
    const BASE = "c".repeat(40);
    const TARGET = "d".repeat(40);
    /** The run was launched by another process (it has a handle and a recorded base), but this one has no checkout. */
    /** The operator-facing reasons logged for failed runs (the persisted error is only a diagnostic id). */
    const failureReasons = () =>
      logged
        .filter((line) => line.level === "warn" && "reason" in line.payload)
        .map((line) => String(line.payload.reason));
    const adopted = (overrides: Partial<ContainerRunSnapshot> = {}) =>
      harness({ jobHandle: handle, proxySessionId: "session-1", baseSha: BASE, ...overrides });

    it("rebuilds the checkout at the recorded base and pushes the changes", async () => {
      const created = await adopted();
      created.jobs.statusValue = { state: "succeeded" };
      await expect(created.executor.recover({ runId: "run-1", ...handle })).resolves.toEqual({ state: "terminal" });

      expect(created.store.run.status).toBe("succeeded");
      expect(created.vcs.rebuilds).toEqual([{ baseCommit: BASE }]);
      expect(created.vcs.finalized).toBe(1);
      expect(created.store.run.result).toMatchObject({ outcome: "pull_request_opened", pullRequestNumber: 42 });
      expect(created.vcs.cleaned).toBe(1);
    });

    it("rebuilds a continuation's target merge from the recorded inputs", async () => {
      const created = await adopted({
        rootCodingRunId: "root-run",
        headRef: "wardby/run-root-run",
        targetMergeRef: "main",
        targetMergeSha: TARGET,
      });
      created.jobs.statusValue = { state: "succeeded" };
      await created.executor.recover({ runId: "run-1", ...handle });

      expect(created.vcs.rebuilds).toEqual([{ baseCommit: BASE, targetMerge: { ref: "main", targetCommit: TARGET } }]);
      expect(created.store.run.result).toMatchObject({ outcome: "pull_request_updated" });
      // The pushed head is the merge, and the PR's status comment says so.
      expect(created.vcs.notifyFinishedCalls[0]?.mergeSentence).toEqual(expect.stringContaining("main"));
    });

    it("rebuilds the checkout of a run stopped at its budget, so its partial changes are kept", async () => {
      const created = await adopted();
      created.jobs.statusValue = { state: "succeeded" };
      created.jobs.result.resultArtifact = JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "budget_exhausted",
        summary: "Half done.",
        tests: [],
      });
      await created.executor.recover({ runId: "run-1", ...handle });

      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.vcs.rebuilds).toEqual([{ baseCommit: BASE }]);
      expect(created.vcs.finalized).toBe(1);
      expect(created.store.run.result).toMatchObject({ outcome: "pull_request_opened" });
    });

    it("fails with coding_workspace_lost, pushing nothing, when no base was recorded", async () => {
      const created = await adopted({ baseSha: null });
      created.jobs.statusValue = { state: "succeeded" };
      await created.executor.recover({ runId: "run-1", ...handle });

      expect(created.vcs.rebuilds).toEqual([]);
      expect(created.vcs.finalized).toBe(0);
      expect(created.store.run.status).toBe("failed");
      expect(failureReasons()).toContain("coding_workspace_lost");
    });

    it("never pushes when the rebuild cannot reproduce the recorded base", async () => {
      const created = await adopted();
      created.jobs.statusValue = { state: "succeeded" };
      created.vcs.rebuildError = new Error("vcs_rebuild_base_unavailable");
      await created.executor.recover({ runId: "run-1", ...handle });

      expect(created.vcs.finalized).toBe(0);
      expect(created.store.run.status).toBe("failed");
      expect(failureReasons()).toContain("vcs_rebuild_base_unavailable");
      expect(failureReasons()).not.toContain("coding_workspace_lost");
    });

    it("never rebuilds a checkout just to clean up a run that is already over", async () => {
      const created = await adopted({ status: "cancelled" });
      await created.executor.recover({ runId: "run-1", ...handle });
      expect(created.vcs.rebuilds).toEqual([]);
    });

    it("records the base commit and any target merge with the job handle, when the run launches", async () => {
      const created = await harness({ rootCodingRunId: "root-run", headRef: "wardby/run-root-run" });
      created.vcs.targetMerge = { ref: "main", targetCommit: TARGET, conflictedPaths: [] };
      await created.executor.start("run-1");

      expect(created.store.persistedBases).toEqual([
        { baseSha: "a".repeat(40), targetMergeRef: "main", targetMergeSha: TARGET },
      ]);
    });

    it("records only the base commit when nothing was merged", async () => {
      const created = await harness();
      await created.executor.start("run-1");
      expect(created.store.persistedBases).toEqual([{ baseSha: "a".repeat(40) }]);
    });
  });

  describe("close", () => {
    /** A poll loop that really yields to timers: the harness default sleep never does. */
    const SLOW_SLEEP = { sleep: () => new Promise<void>((resolve) => setTimeout(resolve, 1)) };
    const runningRun = async () => {
      const created = await harness({}, IMAGE, undefined, undefined, SLOW_SLEEP);
      created.jobs.statusValue = { state: "running" };
      const started = created.executor.start("run-1");
      await vi.waitFor(() => expect(created.store.heartbeats).toBeGreaterThan(1));
      return { created, started };
    };

    it("ends a launched run's poll loop and leaves its job, session and workspace alone", async () => {
      const { created, started } = await runningRun();
      await created.executor.close();
      await started;
      expect(created.store.run.status).toBe("running");
      expect(created.store.terminations).toEqual([]);
      expect(created.jobs.stops).toBe(0);
      expect(created.jobs.removals).toBe(0);
      expect(created.sessions.cancels).toBe(0);
      expect(created.vcs.cleaned).toBe(0);
    });

    it("does not fail a healthy run when the database errors under the loop during teardown", async () => {
      const { created, started } = await runningRun();
      const closed = created.executor.close();
      created.store.heartbeat = async () => {
        throw new Error("Can't reach database server");
      };
      await closed;
      await started;
      expect(created.store.run.status).toBe("running");
      expect(created.store.terminations).toEqual([]);
      expect(created.jobs.stops).toBe(0);
      expect(created.jobs.removals).toBe(0);
    });

    it("still fails a run on a database error when the executor is not closing", async () => {
      const created = await harness({}, IMAGE, undefined, undefined, SLOW_SLEEP);
      created.jobs.statusValue = { state: "running" };
      created.store.heartbeat = async () => {
        throw new Error("Can't reach database server");
      };
      await created.executor.start("run-1");
      expect(created.jobs.removals).toBe(1);
    });

    it("lets another executor adopt the run it left behind through recover()", async () => {
      const { created, started } = await runningRun();
      await created.executor.close();
      await started;
      const adopter = await harness(
        { jobHandle: created.jobs.handle, proxySessionId: "session-1" },
        IMAGE,
        undefined,
        undefined,
        SLOW_SLEEP,
      );
      adopter.jobs.statusValue = { state: "running" };
      await expect(adopter.executor.recover({ runId: "run-1", ...created.jobs.handle })).resolves.toEqual({
        state: "active",
      });
    });

    it("refuses to start or recover a run once closing, and launches nothing", async () => {
      const created = await harness();
      await created.executor.close();
      await expect(created.executor.start("run-1")).rejects.toBeInstanceOf(ExecutorClosingError);
      await expect(created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" })).rejects.toBeInstanceOf(
        ExecutorClosingError,
      );
      expect(created.jobs.launches).toBe(0);
    });

    it("resolves at once with no runs, and when called twice", async () => {
      const created = await harness();
      await created.executor.close();
      await created.executor.close();
    });

    it("wakes the default poll sleep instead of waiting out its delay", async () => {
      const created = await harness({}, IMAGE, undefined, undefined, { sleep: undefined, pollMinMs: 60_000 });
      created.jobs.statusValue = { state: "running" };
      const started = created.executor.start("run-1");
      await vi.waitFor(() => expect(created.store.heartbeats).toBe(1));
      const begun = Date.now();
      await created.executor.close();
      await started;
      expect(Date.now() - begun).toBeLessThan(5_000);
    });
  });

  it("stops spend, the job, and the trusted workspace idempotently", async () => {
    const handle = { backend: "fake", id: "job-1" };
    const created = await harness({ jobHandle: handle, proxySessionId: "session-1" });
    await created.vcs.prepareWorkspace({
      runId: "run-1",
      repository: "openai/example",
      baseRef: "main",
      headRef: "wardby/run-run-1",
      protectedPaths: ["CODEOWNERS"],
    });
    await created.executor.stop("run-1", "requested");
    await created.executor.stop("run-1", "requested");
    expect(created.store.run.status).toBe("cancelled");
    expect(created.sessions.cancels).toBe(2);
    expect(created.jobs.stops).toBe(1);
    expect(created.jobs.removals).toBe(2);
    expect(created.vcs.cleaned).toBe(1);
  });

  it("leaves a run that finished while stop was loading it alone: no cancel event, no job kill, no failed comment", async () => {
    const handle = { backend: "fake", id: "job-1" };
    const created = await harness({ jobHandle: handle, proxySessionId: "session-1" });
    const load = created.store.load.bind(created.store);
    created.store.load = async (runId: string) => {
      const snapshot = await load(runId);
      // The run commits succeeded between stop() loading it and fencing it.
      created.store.run.status = "succeeded";
      return snapshot;
    };
    await created.executor.stop("run-1", "stop_run");
    expect(created.store.run.status).toBe("succeeded");
    expect(created.store.terminations).toHaveLength(0);
    expect(created.vcs.notifyFinishedCalls).toHaveLength(0);
    expect(created.jobs.stops).toBe(0);
    expect(created.sessions.cancels).toBe(0);
  });

  it("stops a run queued for a slot: cancelled before it ever launches, and a later start launches nothing", async () => {
    const created = await harness({ status: "pending" });
    created.store.slotsFull = true;
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("pending");
    expect(created.jobs.launches).toBe(0);

    await created.executor.stop("run-1", "stop_run");
    expect(created.store.run.status).toBe("cancelled");
    expect(created.jobs.stops).toBe(0);

    // The queue drain starting it afterwards finds it terminal.
    created.store.slotsFull = false;
    await created.executor.start("run-1");
    expect(created.jobs.launches).toBe(0);
    expect(created.store.run.status).toBe("cancelled");
  });

  it("pushes nothing and opens no pull request when the run was stopped while its result was collected", async () => {
    const created = await harness();
    const collect = created.jobs.collect.bind(created.jobs);
    created.jobs.collect = async () => {
      // A stop_run from another process lands here: the cancellation fence is written first.
      created.store.run.status = "cancelled";
      return collect();
    };
    await created.executor.start("run-1");
    expect(created.vcs.finalized).toBe(0);
    expect(created.events).not.toContain("finalize");
    expect(created.store.completions).toEqual([]);
    expect(created.store.run.status).toBe("cancelled");
    expect(created.store.terminations).toEqual([]);
    expect(created.jobs.removals).toBe(1);
  });
});

describe("resolveCodingToolImage", () => {
  const CLAUDE_PY_TOOL_IMAGE = `registry.example/claude-tools-python@sha256:${"e".repeat(64)}`;
  const claudeHarness = (extra: Partial<ContainerExecutorOptions> = {}) =>
    harness(
      {},
      IMAGE,
      new InMemoryCodingRunObserver(),
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
      { claudeToolRunnerImages: { "node-python": { "3.12": CLAUDE_PY_TOOL_IMAGE } }, ...extra },
    );
  const claude = (toolchain: string, toolchainVersion: string | null) => ({
    provider: "claude-code" as const,
    toolchain,
    toolchainVersion,
    workerImageRef: null,
  });

  it("gives Claude's node toolchain the plain tool runner", async () => {
    const { executor } = await claudeHarness();
    expect(executor.resolveCodingToolImage?.(claude("node", null))).toBe(CLAUDE_TOOL_IMAGE);
  });

  it("gives Claude's node-python 3.12 toolchain its Python tool runner, with the same agent image", async () => {
    const { executor } = await claudeHarness();
    expect(executor.resolveCodingToolImage?.(claude("node-python", "3.12"))).toBe(CLAUDE_PY_TOOL_IMAGE);
    expect(executor.resolveCodingWorkerImage?.(claude("node-python", "3.12"))).toBe(CLAUDE_IMAGE);
  });

  it("refuses a Claude toolchain that has no tool-runner image", async () => {
    const { executor } = await claudeHarness();
    for (const selector of [claude("node-python", "2.7"), claude("node-python", null), claude("node", "20")]) {
      expect(() => executor.resolveCodingToolImage?.(selector)).toThrow("coding_toolchain_unsupported:claude-code");
      expect(() => executor.resolveCodingWorkerImage?.(selector)).toThrow("coding_toolchain_unsupported:claude-code");
    }
    const { executor: withoutPython } = await claudeHarness({ claudeToolRunnerImages: {} });
    expect(() => withoutPython.resolveCodingToolImage?.(claude("node-python", "3.12"))).toThrow(
      "coding_toolchain_unsupported:claude-code",
    );
  });

  it("has no tool-runner image for Codex", async () => {
    const { executor } = await claudeHarness();
    expect(
      executor.resolveCodingToolImage?.({
        provider: "codex",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: null,
      }),
    ).toBeNull();
  });

  const CUSTOM_IMAGE = `registry.example/my-tools@sha256:${"f".repeat(64)}`;

  it("runs a Claude agent's commands in its workerImageRef, keeping the standard agent image", async () => {
    const { executor } = await claudeHarness();
    const selector = { ...claude("node", null), workerImageRef: CUSTOM_IMAGE };
    expect(executor.resolveCodingToolImage?.(selector)).toBe(CUSTOM_IMAGE);
    expect(executor.resolveCodingWorkerImage?.(selector)).toBe(CLAUDE_IMAGE);
  });

  it("uses the custom image whatever the toolchain says", async () => {
    const { executor } = await claudeHarness();
    const selector = { ...claude("node-python", "2.7"), workerImageRef: CUSTOM_IMAGE };
    expect(executor.resolveCodingToolImage?.(selector)).toBe(CUSTOM_IMAGE);
    expect(executor.resolveCodingWorkerImage?.(selector)).toBe(CLAUDE_IMAGE);
  });

  it("refuses a mutable custom image reference for Claude", async () => {
    const { executor } = await claudeHarness();
    const selector = { ...claude("node", null), workerImageRef: "registry.example/my-tools:latest" };
    expect(() => executor.resolveCodingToolImage?.(selector)).toThrow("coding_worker_image_invalid");
  });

  it("returns a Codex workerImageRef unchanged from resolveCodingWorkerImage, with no tool-runner image", async () => {
    const { executor } = await claudeHarness();
    const selector = {
      provider: "codex" as const,
      toolchain: "node",
      toolchainVersion: null,
      workerImageRef: CUSTOM_IMAGE,
    };
    expect(executor.resolveCodingWorkerImage?.(selector)).toBe(CUSTOM_IMAGE);
    expect(executor.resolveCodingToolImage?.(selector)).toBeNull();
  });

  it("launches a Claude run with the tool-runner image fixed on it at dispatch", async () => {
    const created = await harness(
      { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_PY_TOOL_IMAGE },
      IMAGE,
      new InMemoryCodingRunObserver(),
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
    );
    await created.executor.start("run-1");
    expect(created.jobs.lastSpec).toMatchObject({ image: CLAUDE_IMAGE, toolImage: CLAUDE_PY_TOOL_IMAGE });
  });

  it("refuses a tool-runner image entry that is not an immutable digest", async () => {
    await expect(
      claudeHarness({ claudeToolRunnerImages: { "node-python": { "3.12": "claude-tools:latest" } } }),
    ).rejects.toThrow();
  });
});

describe("resolveCodingWorkerImage", () => {
  it("resolves a Gemini CLI worker: BYO first, then node, then node-python by version", async () => {
    const node = `sha256:${"1".repeat(64)}`;
    const py = `sha256:${"2".repeat(64)}`;
    const byo = `sha256:${"3".repeat(64)}`;
    const { executor } = await harness({}, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      geminiWorkerImage: node,
      geminiWorkerImages: { "node-python": { "3.13": py } },
    });
    const base = { provider: "gemini-cli", toolchain: "node", toolchainVersion: null, workerImageRef: null } as const;
    expect(executor.resolveCodingWorkerImage?.(base)).toBe(node);
    expect(executor.resolveCodingWorkerImage?.({ ...base, toolchain: "node-python", toolchainVersion: "3.13" })).toBe(
      py,
    );
    expect(() =>
      executor.resolveCodingWorkerImage?.({ ...base, toolchain: "node-python", toolchainVersion: "3.12" }),
    ).toThrow("coding_toolchain_unsupported:gemini-cli");
    expect(executor.resolveCodingWorkerImage?.({ ...base, workerImageRef: byo })).toBe(byo);
    expect(() => executor.resolveCodingWorkerImage?.({ ...base, workerImageRef: "not-a-digest" })).toThrow(
      "coding_worker_image_invalid",
    );
    expect(executor.resolveCodingToolImage?.(base)).toBeNull();
    const { executor: bare } = await harness();
    expect(() => bare.resolveCodingWorkerImage?.(base)).toThrow("coding_provider_not_configured:gemini-cli");
  });

  it("returns the node baseline (options.workerImage) for toolchain=node", async () => {
    const { executor } = await harness();
    expect(
      executor.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: null,
      }),
    ).toBe(IMAGE);
  });

  it("resolves an additional toolchain/version from additionalWorkerImages", async () => {
    const pythonImage = `registry.example/worker-python@sha256:${"b".repeat(64)}`;
    const root = await mkdtemp(join(tmpdir(), "wardby-container-executor-"));
    roots.push(root);
    const direct = new ContainerExecutor({
      store: new FakeStore(snapshot({})),
      jobs: new FakeJobs([]),
      vcs: new FakeVcs(join(root, "vcs"), []),
      sessions: new FakeSessions([], new FakeStore(snapshot({}))),
      capabilities: new RunCapabilityVault(),
      artifactRoot: join(root, "artifacts"),
      workerImage: IMAGE,
      additionalWorkerImages: { "node-python": { "3.12": pythonImage } },
      credentialRef: "env:OPENAI_API_KEY",
      limits: { cpus: 1, memoryMb: 1024, pids: 64, diskMb: 512 },
      maxDiskMb: 8192,
      sleep: async () => {},
      repoAccess: gateWith().gate,
    });
    expect(
      direct.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node-python",
        toolchainVersion: "3.12",
        workerImageRef: null,
      }),
    ).toBe(pythonImage);
  });

  it("workerImageRef short-circuits the matrix entirely when set", async () => {
    const byo = `registry.example/byo@sha256:${"c".repeat(64)}`;
    const { executor } = await harness();
    expect(
      executor.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: byo,
      }),
    ).toBe(byo);
  });

  it("throws on a malformed workerImageRef", async () => {
    const { executor } = await harness();
    expect(() =>
      executor.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: "not-a-digest",
      }),
    ).toThrow(/coding_worker_image_invalid/);
  });

  it("throws on an unknown toolchain", async () => {
    const { executor } = await harness();
    expect(() =>
      executor.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node-php",
        toolchainVersion: "8.3",
        workerImageRef: null,
      }),
    ).toThrow(/No worker image/);
  });

  it("throws on a known toolchain with an unknown version", async () => {
    const pythonImage = `registry.example/worker-python@sha256:${"b".repeat(64)}`;
    const root = await mkdtemp(join(tmpdir(), "wardby-container-executor-"));
    roots.push(root);
    const direct = new ContainerExecutor({
      store: new FakeStore(snapshot({})),
      jobs: new FakeJobs([]),
      vcs: new FakeVcs(join(root, "vcs"), []),
      sessions: new FakeSessions([], new FakeStore(snapshot({}))),
      capabilities: new RunCapabilityVault(),
      artifactRoot: join(root, "artifacts"),
      workerImage: IMAGE,
      additionalWorkerImages: { "node-python": { "3.12": pythonImage } },
      credentialRef: "env:OPENAI_API_KEY",
      limits: { cpus: 1, memoryMb: 1024, pids: 64, diskMb: 512 },
      maxDiskMb: 8192,
      sleep: async () => {},
      repoAccess: gateWith().gate,
    });
    expect(() =>
      direct.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node-python",
        toolchainVersion: "2.7",
        workerImageRef: null,
      }),
    ).toThrow(/No worker image/);
  });

  it("fails closed for Claude Code even when a BYO image is supplied", async () => {
    const { executor } = await harness();
    expect(() =>
      executor.resolveCodingWorkerImage?.({
        provider: "claude-code",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: `registry.example/byo@sha256:${"c".repeat(64)}`,
      }),
    ).toThrow(/coding_provider_not_configured:claude-code/);
  });

  it("resolves Claude only when the immutable agent and tool images are configured", async () => {
    const { executor } = await harness({}, IMAGE, new InMemoryCodingRunObserver(), {
      workerImage: CLAUDE_IMAGE,
      toolImage: CLAUDE_TOOL_IMAGE,
    });
    expect(
      executor.resolveCodingWorkerImage?.({
        provider: "claude-code",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: null,
      }),
    ).toBe(CLAUDE_IMAGE);
  });

  it("refuses a Codex run with coding_provider_not_configured:codex when no Codex worker image is set", async () => {
    const { executor } = await harness(
      {},
      IMAGE,
      new InMemoryCodingRunObserver(),
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
      { workerImage: undefined },
    );
    expect(() =>
      executor.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: null,
      }),
    ).toThrow(/^coding_provider_not_configured:codex$/);
  });

  it("still resolves an agent's BYO image and toolchain images for Codex without CODING_WORKER_IMAGE", async () => {
    const pythonImage = `registry.example/worker-python@sha256:${"b".repeat(64)}`;
    const byo = `registry.example/byo@sha256:${"e".repeat(64)}`;
    const { executor } = await harness(
      {},
      IMAGE,
      new InMemoryCodingRunObserver(),
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
      { workerImage: undefined, additionalWorkerImages: { "node-python": { "3.12": pythonImage } } },
    );
    expect(
      executor.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: byo,
      }),
    ).toBe(byo);
    expect(
      executor.resolveCodingWorkerImage?.({
        provider: "codex",
        toolchain: "node-python",
        toolchainVersion: "3.12",
        workerImageRef: null,
      }),
    ).toBe(pythonImage);
    expect(
      executor.resolveCodingWorkerImage?.({
        provider: "claude-code",
        toolchain: "node",
        toolchainVersion: null,
        workerImageRef: null,
      }),
    ).toBe(CLAUDE_IMAGE);
  });

  it("constructs with only the Claude Code images and still rejects a mutable Claude image", async () => {
    const claudeOnly = await harness(
      {},
      IMAGE,
      new InMemoryCodingRunObserver(),
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
      { workerImage: undefined },
    );
    expect(claudeOnly.executor).toBeInstanceOf(ContainerExecutor);
    await expect(
      harness(
        {},
        IMAGE,
        new InMemoryCodingRunObserver(),
        { workerImage: "claude:latest", toolImage: CLAUDE_TOOL_IMAGE },
        { workerImage: undefined },
      ),
    ).rejects.toThrow("coding_worker_image_invalid");
  });

  it("constructor throws if any additionalWorkerImages entry is not an immutable digest", async () => {
    const root = await mkdtemp(join(tmpdir(), "wardby-container-executor-"));
    roots.push(root);
    expect(
      () =>
        new ContainerExecutor({
          store: new FakeStore(snapshot({})),
          jobs: new FakeJobs([]),
          vcs: new FakeVcs(join(root, "vcs"), []),
          sessions: new FakeSessions([], new FakeStore(snapshot({}))),
          capabilities: new RunCapabilityVault(),
          artifactRoot: join(root, "artifacts"),
          workerImage: IMAGE,
          additionalWorkerImages: { "node-python": { "3.12": "wardby-coding-worker:latest" } },
          credentialRef: "env:OPENAI_API_KEY",
          limits: { cpus: 1, memoryMb: 1024, pids: 64, diskMb: 512 },
          maxDiskMb: 8192,
          sleep: async () => {},
          repoAccess: gateWith().gate,
        }),
    ).toThrow("coding_worker_image_invalid");
  });
});

describe("jobSpec image selection", () => {
  it("jobSpec uses the run's snapshotted workerImage over the deployment default", async () => {
    const pythonImage = `registry.example/worker-python@sha256:${"d".repeat(64)}`;
    const { executor, jobs } = await harness({ workerImage: pythonImage });
    await executor.start("run-1");
    expect(jobs.lastSpec?.image).toBe(pythonImage);
  });

  it("jobSpec falls back to the deployment default when the run has no snapshotted workerImage", async () => {
    const { executor, jobs } = await harness({ workerImage: null });
    await executor.start("run-1");
    expect(jobs.lastSpec?.image).toBe(IMAGE);
  });
});

describe("jobSpec without a Codex worker image", () => {
  it("refuses a Codex run with no snapshotted image before launching", async () => {
    const { executor, jobs, store } = await harness(
      { workerImage: null },
      IMAGE,
      new InMemoryCodingRunObserver(),
      undefined,
      {
        workerImage: undefined,
      },
    );
    await executor.start("run-1");
    expect(jobs.lastSpec).toBeUndefined();
    expect(store.run.status).not.toBe("running");
    // Persisted as a configuration (preflight) failure; the log carries the real code.
    expect((store.terminations[0] as { error: string }).error).toMatch(/^coding_failure_preflight:/);
    expect(logged.some((entry) => String(entry.payload.reason).includes("coding_provider_not_configured:codex"))).toBe(
      true,
    );
  });

  it("launches a Codex run with its snapshotted image", async () => {
    const byo = `registry.example/byo@sha256:${"e".repeat(64)}`;
    const { executor, jobs } = await harness({ workerImage: byo }, IMAGE, new InMemoryCodingRunObserver(), undefined, {
      workerImage: undefined,
    });
    await executor.start("run-1");
    expect(jobs.lastSpec?.image).toBe(byo);
  });
});

describe("collection exclusions", () => {
  it("passes the run's collection exclusions to the job spec", async () => {
    const created = await harness({ collectExclude: ["web/dist"] });
    await created.executor.start("run-1");
    expect(created.jobs.lastSpec?.collectExclude).toEqual({
      names: expect.arrayContaining(["node_modules", ".venv"]),
      paths: ["web/dist"],
    });
  });
});

describe("failure diagnostics", () => {
  it("logs the real reason and cause chain next to the diagnostic id the run persists", async () => {
    const created = await harness();
    const token = `ghp_${"a".repeat(36)}`;
    created.vcs.prepareWorkspace = () => {
      // The shape that hid this bug: an opaque outer message whose real cause
      // (and a credential in it) only lives on `cause`.
      throw new Error("github_api_unavailable", { cause: new Error(`fetch failed for ${token}`) });
    };

    await created.executor.start("run-1");

    // Exactly the live symptom this bug produced: refused before launch.
    expect(created.store.run.status).toBe("refused");
    const persisted = (created.store.terminations[0] as { error: string }).error;
    const diagnosticId = persisted.split(":")[1];
    expect(diagnosticId).toMatch(/^coding_diag_/);

    const warning = logged.find((entry) => entry.level === "warn" && entry.payload.diagnosticId === diagnosticId);
    expect(warning, "the failure must be logged against the same diagnostic id").toBeDefined();
    const reason = String(warning?.payload.reason);
    expect(reason).toContain("github_api_unavailable");
    expect(reason).toContain("fetch failed");
    // The reason is an operator log line, not the agent-facing error: it may
    // not carry a credential that happened to land in an error message.
    expect(reason).not.toContain(token);
    expect(reason).toContain("[REDACTED]");
    expect(JSON.stringify(logged)).not.toContain(token);
  });

  it.each([
    ["github_pull_request_not_draft", "github"],
    ["github_api_error:422:ABCD", "github"],
    ["github_api_unavailable", "github"],
    ["vcs_head_ref_conflict", "workspace"],
    ["git_push_failed", "workspace"],
    ["vcs_protected_path:CODEOWNERS", "protected_path"],
    ["vcs_protected_path_invalid", "workspace"],
    ["local_branch_conflict: the branch moved in the local repository since the run started", "workspace"],
    ["local_repo_not_allowed: repository is outside the configured local roots", "workspace"],
    ["local_ref_not_found: branch wardby/run-1 does not exist in the local repository", "workspace"],
    [
      "vcs_github_not_configured: set GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY to run coding agents on GitHub repositories",
      "preflight",
    ],
    ["vcs_host_provider_not_configured", "preflight"],
  ])("categorizes a post-push %s failure by its prefix, as %s", async (message, category) => {
    // A GitHub API failure after the push used to be reported as
    // "workspace": the category substring-matched "git" in "github_".
    const created = await harness();
    created.vcs.finalizeChanges = async () => {
      throw new Error(message);
    };

    await created.executor.start("run-1");

    expect(created.store.run.status).toBe("failed");
    const persisted = (created.store.terminations.at(-1) as { error: string }).error;
    expect(persisted).toMatch(new RegExp(`^coding_failure_${category}:coding_diag_`));
    expect(created.observer.events.find((event) => event.stage === "terminal")).toMatchObject({
      outcome: "failed",
      failureCategory: category,
    });
  });

  it.each(["docker_tool_runner_not_ready", "kubernetes_tool_runner_failed", "kubernetes_tool_runner_unready"])(
    "files a Claude tool runner that failed to start (%s) under the same category on both launchers",
    async (message) => {
      const created = await harness();
      created.jobs.launchError = new Error(message);

      await created.executor.start("run-1");

      expect(created.store.run.status).toBe("failed");
      expect(created.observer.events.find((event) => event.stage === "terminal")).toMatchObject({
        outcome: "failed",
        failureCategory: "job",
      });
    },
  );

  it("logs which output-schema fields a failed worker rejected, next to the diagnostic id", async () => {
    const created = await harness();
    created.jobs.statusValue = { state: "failed" };
    created.jobs.result = {
      exitCode: 1,
      reason: "failed",
      diagnostic: "coding_output_invalid",
      diagnosticIssues: ["tag:invalid_string", "tests.0.command:custom"],
    };

    await created.executor.start("run-1");

    expect(created.store.run.status).toBe("failed");
    const persisted = (created.store.terminations[0] as { error: string }).error;
    // The persisted, agent-facing error stays opaque; only the operator log names the fields.
    expect(persisted).not.toContain("tag");
    const warning = logged.find(
      (entry) => entry.level === "warn" && entry.payload.diagnosticId === persisted.split(":")[1],
    );
    expect(String(warning?.payload.reason)).toContain("job_coding_output_invalid");
    expect(warning?.payload.issues).toEqual(["tag:invalid_string", "tests.0.command:custom"]);
  });

  it("does not raise operator signal when a run is cancelled on purpose", async () => {
    const created = await harness();

    await created.executor.stop("run-1");

    expect(created.store.run.status).toBe("cancelled");
    // A user asking to stop is not a failure: the diagnostic id is still
    // logged (an operator may have to correlate it), but never at warn.
    expect(logged.filter((entry) => entry.level === "warn")).toEqual([]);
    const persisted = (created.store.terminations[0] as { error: string }).error;
    const line = logged.find((entry) => entry.payload.diagnosticId === persisted.split(":")[1]);
    expect(line?.level).toBe("info");
    expect(line?.message).toContain("cancelled");
  });

  it.each([
    "the request was canceled",
    "session cancelled by upstream",
    "rpc error: code = Canceled desc = context canceled",
  ])("still warns for a genuine failure whose message merely says %j", async (message) => {
    // "cancel" is routine phrasing for gRPC, Kubernetes, Docker and aborted
    // HTTP, and failureCategory substring-matches it — so cancellation must
    // come from the caller, never from the message, or these go silent.
    const created = await harness();
    created.vcs.prepareWorkspace = () => {
      throw new Error(message);
    };

    await created.executor.start("run-1");

    expect(created.store.run.status).toBe("refused");
    const warning = logged.find((entry) => entry.level === "warn");
    expect(String(warning?.payload.reason)).toContain(message);
    expect(logged.filter((entry) => entry.level === "info")).toEqual([]);
  });

  it("describeFailure keeps the cause chain, redacts token-shaped values, and stops recursing", () => {
    const token = `ghp_${"b".repeat(36)}`;
    expect(describeFailure(new Error(`boom ${token}`))).toBe("boom [REDACTED]");
    expect(describeFailure(new Error("outer", { cause: new Error("inner") }))).toBe("outer <- inner");
    expect(describeFailure("plain string")).toBe("plain string");
    expect(describeFailure({ not: "an error" })).toBe("unknown");

    let deepest: Error = new Error("bottom");
    for (let level = 0; level < 8; level += 1) deepest = new Error(`level${level}`, { cause: deepest });
    const described = describeFailure(deepest);
    expect(described.endsWith("…")).toBe(true);
    expect(described.split(" <- ").length).toBe(6);
  });
});

describe("ContainerExecutor repository authorization (H5-1/C3-2)", () => {
  it("refuses, before any clone, a run whose owner lost write access (category repo_access)", async () => {
    const { gate, asked } = gateWith("read");
    const created = await harness({ repositoryAuthorizedVia: "host_permission" }, IMAGE, undefined, undefined, {
      repoAccess: gate,
    });
    await created.executor.start("run-1");
    expect(asked).toEqual(["openai/example"]);
    expect(created.store.run.status).toBe("refused");
    expect((created.store.terminations[0] as { error: string }).error).toMatch(
      /^coding_failure_repo_access:coding_diag_/,
    );
    expect(created.vcs.prepared).toBe(0);
    expect(created.jobs.launches).toBe(0);
    expect(created.sessions.creates).toBe(0);
  });

  it("runs a grandfathered or admin-approved profile without asking GitHub", async () => {
    for (const via of ["grandfathered", "admin"]) {
      const { gate, asked } = gateWith();
      const created = await harness({ repositoryAuthorizedVia: via }, IMAGE, undefined, undefined, {
        repoAccess: gate,
      });
      await created.executor.start("run-1");
      expect(created.store.run.status, via).toBe("succeeded");
      expect(asked).toEqual([]);
    }
  });

  it("re-checks a host_permission profile and runs it when the owner still has write", async () => {
    const { gate, asked } = gateWith("maintain");
    const created = await harness({ repositoryAuthorizedVia: "host_permission" }, IMAGE, undefined, undefined, {
      repoAccess: gate,
    });
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(asked).toEqual(["openai/example"]);
  });

  it("re-checks the run's repository when the profile's repository changed after dispatch", async () => {
    const stale = { profileRepository: "openai/elsewhere", repositoryAuthorizedVia: "grandfathered" };
    const denied = gateWith();
    const refused = await harness(stale, IMAGE, undefined, undefined, { repoAccess: denied.gate });
    await refused.executor.start("run-1");
    expect(refused.store.run.status).toBe("refused");
    expect(refused.vcs.prepared).toBe(0);

    const allowed = gateWith("write");
    const ran = await harness(stale, IMAGE, undefined, undefined, { repoAccess: allowed.gate });
    await ran.executor.start("run-1");
    expect(ran.store.run.status).toBe("succeeded");
    expect(allowed.asked).toEqual(["openai/example"]);
  });

  it("refuses a profile that was never authorized, and one with no profile left", async () => {
    for (const overrides of [
      { repositoryAuthorizedVia: null },
      { profileRepository: null, repositoryAuthorizedVia: null },
    ]) {
      const created = await harness(overrides, IMAGE, undefined, undefined, { repoAccess: gateWith().gate });
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("refused");
      expect(created.vcs.prepared).toBe(0);
    }
  });
});

describe("ContainerExecutor repository link authorization at use", () => {
  const allowAll = { authorizeUse: async () => ({ ok: true as const }) } as never;

  async function expectRefusedBeforeClone(created: Awaited<ReturnType<typeof harness>>) {
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    const error = (created.store.terminations[0] as { error: string }).error;
    expect(error).toMatch(/^coding_failure_repo_access:coding_diag_/);
    expect(created.vcs.prepared).toBe(0);
    expect(created.jobs.launches).toBe(0);
    expect(created.sessions.creates).toBe(0);
  }

  it("refuses, before any clone, a run whose repository link was removed", async () => {
    const created = await harness(
      { viaRepositoryLink: true, repositoryLinkExists: false, repositoryLinkAuthorizedVia: null },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll },
    );
    await expectRefusedBeforeClone(created);
  });

  it("uses the link's approval, not the profile's, for a linked repository", async () => {
    const gate = vi.fn(async (_input: unknown) => ({ ok: true as const }));
    const created = await harness(
      {
        repositoryAuthorizedVia: "grandfathered",
        viaRepositoryLink: true,
        repositoryLinkExists: true,
        repositoryLinkAuthorizedVia: "admin",
      },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: { authorizeUse: gate } as never },
    );
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(gate).toHaveBeenCalledWith(expect.objectContaining({ authorizedVia: "admin" }));
  });

  it("a local repository's link must still exist, even inside the trusted roots", async () => {
    const created = await harness(
      { repository: LOCAL_REPOSITORY, viaRepositoryLink: true, repositoryLinkExists: false },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll },
    );
    await expectRefusedBeforeClone(created);
  });

  it("does not put the repository in the refusal", async () => {
    const created = await harness(
      { repository: "acme/secret-name", viaRepositoryLink: true, repositoryLinkExists: false },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll },
    );
    await created.executor.start("run-1");
    expect((created.store.terminations[0] as { error: string }).error).not.toContain("secret-name");
    expect(JSON.stringify(logged)).not.toContain("secret-name");
  });

  it("blocks the final push when the link is removed mid-run", async () => {
    const created = await harness(
      { viaRepositoryLink: true, repositoryLinkExists: true, repositoryLinkAuthorizedVia: "admin" },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll },
    );
    created.jobs.onLaunch = () => {
      created.store.run.repositoryLinkExists = false;
    };
    await created.executor.start("run-1");
    expect(created.jobs.launches).toBe(1);
    expect(created.vcs.finalized).toBe(0);
    expect(created.store.run.status).toBe("failed");
    expect((created.store.terminations[0] as { error: string }).error).toMatch(/^coding_failure_repo_access:/);
  });
});

describe("ContainerExecutor in-flight repository re-checks (M-1, M-2)", () => {
  it("re-checks the owner's access right before the final push, and refuses the push if it is gone", async () => {
    let calls = 0;
    const { gate, asked } = gateWith(() => (calls++ === 0 ? "write" : "read"), { ttlMs: 0 });
    const created = await harness({ repositoryAuthorizedVia: "host_permission" }, IMAGE, undefined, undefined, {
      repoAccess: gate,
    });
    await created.executor.start("run-1");
    expect(asked).toEqual(["openai/example", "openai/example"]);
    expect(created.jobs.launches).toBe(1);
    expect(created.vcs.finalized).toBe(0);
    expect(created.store.run.status).toBe("failed");
    expect((created.store.terminations[0] as { error: string }).error).toMatch(/^coding_failure_repo_access:/);
  });

  it("pushes when the pre-push re-check passes (served from the cache)", async () => {
    const { gate, asked } = gateWith("write");
    const created = await harness({ repositoryAuthorizedVia: "host_permission" }, IMAGE, undefined, undefined, {
      repoAccess: gate,
    });
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(created.vcs.finalized).toBe(1);
    expect(asked).toEqual(["openai/example"]);
  });

  it("retries a transient GitHub error once for a launched run, then fails it as repo_access_unavailable", async () => {
    const { gate, asked } = gateWith(() => {
      throw new ReviewHostError("host_api_error", "github_api_error:503");
    });
    const created = await harness(
      {
        repositoryAuthorizedVia: "host_permission",
        jobHandle: { backend: "fake", id: "job-1" },
        proxySessionId: "session-1",
      },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: gate },
    );
    await created.executor.start("run-1");
    expect(asked).toHaveLength(2);
    expect(created.store.run.status).toBe("failed");
    expect((created.store.terminations[0] as { error: string }).error).toMatch(
      /^coding_failure_repo_access_unavailable:/,
    );
  });

  it("does not retry before launch: a transient error refuses the run (strict)", async () => {
    const { gate, asked } = gateWith(() => {
      throw new ReviewHostError("host_api_error", "github_api_error:503");
    });
    const created = await harness({ repositoryAuthorizedVia: "host_permission" }, IMAGE, undefined, undefined, {
      repoAccess: gate,
    });
    await created.executor.start("run-1");
    expect(asked).toHaveLength(1);
    expect(created.store.run.status).toBe("refused");
    expect((created.store.terminations[0] as { error: string }).error).toMatch(/^coding_failure_repo_access:/);
  });
});

describe("ContainerExecutor with several repositories (#537)", () => {
  const SHA_A = "a".repeat(40);
  function extraRow(overrides: Partial<RunRepositorySnapshot> & { name: string }): RunRepositorySnapshot {
    return {
      id: `row-${overrides.name}`,
      position: 1,
      access: "read",
      asRemote: false,
      accessKnown: true,
      provider: "github",
      repository: `openai/${overrides.name}`,
      requestedRef: "main",
      resolvedSha: SHA_A,
      baseRef: null,
      headRef: null,
      linkId: `link-${overrides.name}`,
      linkExists: true,
      linkAuthorizedVia: "admin",
      continuesBranch: false,
      pullRequestNumber: null,
      mergeOrder: null,
      result: null,
      ...overrides,
    };
  }
  const readRow = (name: string, overrides: Partial<RunRepositorySnapshot> = {}) => extraRow({ name, ...overrides });
  const writeRow = (name: string, overrides: Partial<RunRepositorySnapshot> = {}) =>
    extraRow({ name, access: "write", baseRef: "develop", headRef: "wardby/run-run-1", ...overrides });
  const allowAll = () => ({
    authorizeUse: vi.fn(async (_input: unknown): Promise<RepoAccessDecision> => ({ ok: true })),
  });
  const reasonLogged = (code: string) =>
    logged.some((line) => typeof line.payload.reason === "string" && line.payload.reason.includes(code));
  const terminationError = (created: Awaited<ReturnType<typeof harness>>) =>
    (created.store.terminations[0] as { error: string } | undefined)?.error;
  function expectNothingLeft(created: Awaited<ReturnType<typeof harness>>) {
    expect(created.vcs.workspace).toBeNull();
    expect([...created.vcs.slots.keys()]).toEqual([]);
    expect([...created.vcs.copies.keys()]).toEqual([]);
  }

  it("prepares the default workspace first, then every extra, and runs", async () => {
    const created = await harness({ repositories: [readRow("base"), writeRow("tools")] }, IMAGE, undefined, undefined, {
      repoAccess: allowAll() as never,
    });
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    const prepares = created.events.filter((e) => e.startsWith("prepare") || e.startsWith("copy:"));
    expect(prepares[0]).toBe("prepare");
    expect([...prepares.slice(1)].sort()).toEqual(["copy:base", "prepare:tools"]);
    expect(created.vcs.copyInputs).toEqual([
      { runId: "run-1", name: "base", repository: "openai/base", commit: SHA_A },
    ]);
    const tools = created.vcs.prepareInputs.find((input) => input.slot?.name === "tools");
    expect(tools).toEqual({
      runId: "run-1",
      repository: "openai/tools",
      baseRef: "develop",
      headRef: "wardby/run-run-1",
      protectedPaths: created.vcs.prepareInputs[0].protectedPaths,
      collectExclude: created.vcs.prepareInputs[0].collectExclude,
      slot: { name: "tools" },
      continuation: undefined,
    });
    // Everything was cleaned up after the run.
    expect(created.vcs.cleanedSlots).toEqual(["tools"]);
    expect(created.vcs.cleanedCopies).toEqual(["base"]);
    expect(created.vcs.cleaned).toBe(1);
    expectNothingLeft(created);
  });

  it("reads a repository-stored plan from the default workspace before the terminal write", async () => {
    const holder: { created?: Awaited<ReturnType<typeof harness>> } = {};
    const fake = writeOnceRecorder(() => terminalWrites(holder.created!));
    const created = await harness(
      { repositories: [readRow("base"), writeRow("tools")], planRepositoryPath: "docs/plans/issue-12/" },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll() as never, planFiles: fake.recorder },
    );
    holder.created = created;
    created.vcs.onFinalize = (slot) => {
      if (slot !== undefined) return;
      const folder = join(created.vcs.workspace!.workspacePath, "docs/plans/issue-12");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "plan.md"), "# Plan\n");
    };
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(fake.state.stored).toEqual([
      { files: [{ path: "plan.md", content: "# Plan\n" }], skipped: { paths: [], unnamed: 0 } },
    ]);
    expect(fake.state.state()).toEqual({ status: "stored", terminalWrites: 0 });
  });

  it("prepares at most three extras at once", async () => {
    const rows = ["a", "b", "c", "d", "e"].map((name, i) => readRow(name, { position: i + 1 }));
    const created = await harness({ repositories: rows }, IMAGE, undefined, undefined, {
      repoAccess: allowAll() as never,
    });
    let inFlight = 0;
    let most = 0;
    created.vcs.onPrepareCopy = async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
    };
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(created.vcs.copyInputs.map((c) => c.name)).toEqual(["a", "b", "c", "d", "e"]);
    expect(most).toBe(3);
  });

  it("authorizes every repository, read rows at read and write rows at write, before anything is cloned", async () => {
    const gate = allowAll();
    const created = await harness({ repositories: [readRow("base"), writeRow("tools")] }, IMAGE, undefined, undefined, {
      repoAccess: gate as never,
    });
    gate.authorizeUse.mockImplementation(async () => {
      created.events.push("authorize");
      return { ok: true as const };
    });
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(gate.authorizeUse).toHaveBeenCalledWith(
      expect.objectContaining({ repository: "openai/base", required: "read", authorizedVia: "admin" }),
    );
    expect(gate.authorizeUse).toHaveBeenCalledWith(
      expect.objectContaining({ repository: "openai/tools", required: "write", authorizedVia: "admin" }),
    );
    // The default repository and both extras, all before the first clone (the final push re-checks later).
    expect(created.events.slice(0, 4)).toEqual(["authorize", "authorize", "authorize", "prepare"]);
  });

  it("refuses a read row outside the GitHub allowlist even when it is admin-approved, before any clone", async () => {
    const gate = createRepoAccessGate({
      db: { hostIdentity: { findUnique: async () => null, updateMany: async () => ({ count: 0 }) } } as never,
      hosts: {},
      trustedAccounts: async () => new Set(["openai"]),
    });
    const created = await harness(
      { repositories: [readRow("base", { repository: "elsewhere/base", linkAuthorizedVia: "admin" })] },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: gate },
    );
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    expect(terminationError(created)).toMatch(/^coding_failure_repo_access:coding_diag_/);
    expect(reasonLogged("repo_access_github_account_not_allowed")).toBe(true);
    expect(created.vcs.prepared).toBe(0);
    expect(created.vcs.copyInputs).toEqual([]);
    expect(created.jobs.launches).toBe(0);
  });

  it("refuses a row whose link is gone before any clone", async () => {
    const created = await harness(
      { repositories: [writeRow("tools"), readRow("base", { linkExists: false })] },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll() as never },
    );
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    expect(terminationError(created)).toMatch(/^coding_failure_repo_access:coding_diag_/);
    expect(reasonLogged("repo_access_not_authorized")).toBe(true);
    expect(created.vcs.prepared).toBe(0);
    expect(created.vcs.copyInputs).toEqual([]);
    expect(created.sessions.creates).toBe(0);
  });

  it("re-authorizes a continuation's extras too: the allowlist may have narrowed since the root run", async () => {
    const gate = allowAll();
    gate.authorizeUse.mockImplementation(async (input: unknown) =>
      (input as { repository: string }).repository === "openai/base"
        ? { ok: false, reason: "github_account_not_allowed" }
        : { ok: true },
    );
    const created = await harness(
      { rootCodingRunId: "root-run", headRef: "wardby/run-root-run", repositories: [readRow("base")] },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: gate as never },
    );
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    expect(reasonLogged("repo_access_github_account_not_allowed")).toBe(true);
    expect(created.vcs.prepared).toBe(0);
  });

  it("refuses a row dispatch never resolved, before any clone", async () => {
    for (const row of [readRow("base", { resolvedSha: null }), writeRow("tools", { baseRef: null })]) {
      logged.length = 0;
      const created = await harness({ repositories: [row] }, IMAGE, undefined, undefined, {
        repoAccess: allowAll() as never,
      });
      await created.executor.start("run-1");
      expect(created.store.run.status, row.name).toBe("refused");
      expect(terminationError(created)).toMatch(/^coding_failure_preflight:coding_diag_/);
      expect(reasonLogged("coding_repository_unresolved")).toBe(true);
      expect(created.vcs.prepared).toBe(0);
      expect(created.vcs.copyInputs).toEqual([]);
    }
  });

  it("refuses a row with an unknown access, never treating it as read, before any clone", async () => {
    const gate = allowAll();
    const created = await harness(
      { repositories: [readRow("base", { accessKnown: false })] },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: gate as never },
    );
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    expect(terminationError(created)).toMatch(/^coding_failure_preflight:coding_diag_/);
    expect(reasonLogged("coding_repository_unresolved")).toBe(true);
    expect(gate.authorizeUse.mock.calls.map(([input]) => (input as { repository: string }).repository)).not.toContain(
      "openai/base",
    );
    expect(created.vcs.prepared).toBe(0);
    expect(created.vcs.copyInputs).toEqual([]);
  });

  it("refuses a writable row stored on another branch than the run's, before any clone", async () => {
    const created = await harness(
      { repositories: [writeRow("tools", { headRef: "wardby/run-other" })] },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll() as never },
    );
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    expect(reasonLogged("coding_repository_unresolved")).toBe(true);
    expect(created.vcs.prepared).toBe(0);
  });

  it("re-authorizes one row by name with `only`, leaving the others untouched", async () => {
    const gate = allowAll();
    const created = await harness(
      {
        repositories: [
          readRow("base", { linkExists: false }),
          writeRow("tools"),
          writeRow("docs", { accessKnown: false }),
        ],
      },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: gate as never },
    );
    const run = await created.store.load("run-1");
    const authorizeExtras = (
      created.executor as unknown as {
        authorizeExtras(run: ContainerRunSnapshot, opts: { inFlight: boolean; only?: string }): Promise<void>;
      }
    ).authorizeExtras.bind(created.executor);
    // Only tools is checked: base's missing link and docs' unknown access are not looked at.
    await authorizeExtras(run!, { inFlight: true, only: "tools" });
    expect(gate.authorizeUse).toHaveBeenCalledTimes(1);
    expect(gate.authorizeUse.mock.calls[0][0]).toMatchObject({
      repository: "openai/tools",
      required: "write",
      retryTransient: true,
    });
    // The named row itself is still refused when its link is gone or the gate denies it.
    await expect(authorizeExtras(run!, { inFlight: true, only: "base" })).rejects.toThrow("repo_access_not_authorized");
    gate.authorizeUse.mockResolvedValueOnce({ ok: false, reason: "github_account_not_allowed" });
    await expect(authorizeExtras(run!, { inFlight: true, only: "tools" })).rejects.toThrow(
      "repo_access_github_account_not_allowed",
    );
    // A name that matches no row checks nothing.
    gate.authorizeUse.mockClear();
    await authorizeExtras(run!, { inFlight: true, only: "missing" });
    expect(gate.authorizeUse).not.toHaveBeenCalled();
  });

  it("names a continuation's writable extras by the root's branch: continued when it exists, created when not", async () => {
    const created = await harness(
      {
        rootCodingRunId: "root-run",
        headRef: "wardby/run-root-run",
        repositories: [
          writeRow("tools", { continuesBranch: true, headRef: "wardby/run-root-run" }),
          writeRow("docs", { headRef: "wardby/run-root-run" }),
        ],
      },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll() as never },
    );
    await created.executor.start("run-1");
    const bySlot = (name: string) => created.vcs.prepareInputs.find((input) => input.slot?.name === name);
    expect(bySlot("tools")).toMatchObject({ headRef: "wardby/run-root-run", continuation: { rootRunId: "root-run" } });
    expect(bySlot("tools")).not.toHaveProperty("branchRunId");
    expect(bySlot("docs")).toMatchObject({ headRef: "wardby/run-root-run", branchRunId: "root-run" });
    expect(bySlot("docs")?.continuation).toBeUndefined();
  });

  it("cleans up the default workspace, each writable extra and each read copy after a failure", async () => {
    const created = await harness({ repositories: [readRow("base"), writeRow("tools")] }, IMAGE, undefined, undefined, {
      repoAccess: allowAll() as never,
    });
    created.jobs.launchError = new Error("launch exploded");
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("failed");
    expect(created.vcs.cleanedSlots).toEqual(["tools"]);
    expect(created.vcs.cleanedCopies).toEqual(["base"]);
    expect(created.vcs.cleaned).toBe(1);
    expectNothingLeft(created);
  });

  it("leaves nothing behind when an extra fails part way, waiting for the ones still being prepared", async () => {
    const rows = ["slow", "broken", "fine", "never"].map((name, i) => readRow(name, { position: i + 1 }));
    const created = await harness({ repositories: rows }, IMAGE, undefined, undefined, {
      repoAccess: allowAll() as never,
    });
    created.vcs.onPrepareCopy = async (input) => {
      if (input.name === "slow") await new Promise((r) => setTimeout(r, 30));
      if (input.name === "broken") throw new Error("vcs_read_only_fetch_failed");
    };
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("refused");
    expect(reasonLogged("vcs_read_only_fetch_failed")).toBe(true);
    // No new extra starts after the failure; the slow one finished before anything was removed.
    expect(created.vcs.copyInputs.map((c) => c.name)).toEqual(["slow", "broken", "fine"]);
    expect(created.events.lastIndexOf("cleanup")).toBeGreaterThan(created.events.indexOf("copy:slow"));
    expect([...created.vcs.cleanedCopies].sort()).toEqual(["fine", "slow"]);
    expect(created.jobs.launches).toBe(0);
    expectNothingLeft(created);
  });

  it("beats the heartbeat while an extra is prepared", async () => {
    const created = await harness({ repositories: [readRow("base")] }, IMAGE, undefined, undefined, {
      repoAccess: allowAll() as never,
      heartbeatIntervalMs: 5,
    });
    let beats = 0;
    created.vcs.onPrepareCopy = async () => {
      const before = created.store.heartbeats;
      await new Promise((r) => setTimeout(r, 80));
      beats = created.store.heartbeats - before;
    };
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(beats).toBeGreaterThan(0);
  });

  it("caps the entries of every repository together", async () => {
    async function run(filesEach: number) {
      const counted: string[][] = [];
      const created = await harness({ repositories: [readRow("base")] }, IMAGE, undefined, undefined, {
        repoAccess: allowAll() as never,
        // The shared counter, with a cap small enough for a test tree.
        countEntries: async (paths) => {
          counted.push(paths);
          for (const path of paths) {
            for (let i = 0; i < filesEach; i++) await writeFile(join(path, `file-${i}.txt`), "x");
          }
          return countWorkspaceEntries(paths, 5);
        },
      });
      await created.executor.start("run-1");
      return { created, counted };
    }
    // 3 + 3 entries: each repository is under the cap, together they are not.
    const over = await run(3);
    expect(over.created.store.run.status).toBe("refused");
    expect(reasonLogged("vcs_workspace_entry_limit")).toBe(true);
    expect(over.counted[0]).toHaveLength(2);
    expect(over.created.jobs.launches).toBe(0);
    expectNothingLeft(over.created);
    // 2 + 2 entries fit.
    const under = await run(2);
    expect(under.created.store.run.status).toBe("succeeded");
  });

  it("does not count entries again for a single-repository run", async () => {
    const countEntries = vi.fn(async () => undefined);
    const created = await harness({}, IMAGE, undefined, undefined, { countEntries });
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("succeeded");
    expect(countEntries).not.toHaveBeenCalled();
  });

  it("a launched run recovers its writable extras and makes no read copies (its job already has them)", async () => {
    const handle = { backend: "fake", id: "job-1" };
    const created = await harness(
      { jobHandle: handle, proxySessionId: "session-1", repositories: [readRow("base"), writeRow("tools")] },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll() as never },
    );
    const input = {
      runId: "run-1",
      repository: "openai/example",
      baseRef: "main",
      headRef: "wardby/run-run-1",
      protectedPaths: ["CODEOWNERS"],
    };
    await created.vcs.prepareWorkspace(input);
    await created.vcs.prepareWorkspace({ ...input, repository: "openai/tools", slot: { name: "tools" } });
    const before = created.vcs.prepared;
    await created.executor.start("run-1");
    expect(created.vcs.prepared).toBe(before);
    expect(created.vcs.copyInputs).toEqual([]);
    expect(created.vcs.cleanedSlots).toEqual(["tools"]);
    expectNothingLeft(created);
  });

  it("fails a launched run whose writable extra is gone", async () => {
    const handle = { backend: "fake", id: "job-1" };
    const created = await harness(
      { jobHandle: handle, proxySessionId: "session-1", repositories: [writeRow("tools")] },
      IMAGE,
      undefined,
      undefined,
      { repoAccess: allowAll() as never },
    );
    await created.vcs.prepareWorkspace({
      runId: "run-1",
      repository: "openai/example",
      baseRef: "main",
      headRef: "wardby/run-run-1",
      protectedPaths: ["CODEOWNERS"],
    });
    await created.executor.start("run-1");
    expect(created.store.run.status).toBe("failed");
    expect(reasonLogged("coding_workspace_lost")).toBe(true);
    expectNothingLeft(created);
  });

  // Secrets row 4 (JobSpec): a run's repositories reach the launcher as name, access and path only.
  it.each([
    ["codex", {}, undefined],
    [
      "claude-code",
      { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE } as const,
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
    ],
  ])("gives a %s job each extra at its prepared path and nothing else of the row", async (_label, run, claude) => {
    const FAKE = "ghs_FAKEtoken0123456789abcdefABCDEF";
    const created = await harness(
      { ...run, repositories: [writeRow("tools", { position: 1 }), readRow("base", { position: 2 })] },
      IMAGE,
      undefined,
      claude,
      { repoAccess: allowAll() as never },
    );
    const createSession = created.sessions.createSession.bind(created.sessions);
    created.sessions.createSession = async (input) => ({ ...(await createSession(input)), capability: FAKE });
    let held: string | undefined;
    created.jobs.onLaunch = () => void created.capabilities.get("run-1").then((value) => (held = value));
    await created.executor.start("run-1");
    expect(held).toBe(FAKE);
    const spec = created.jobs.specs[0];
    expect(spec.repositories).toEqual([
      { name: "tools", access: "write", hostPath: created.vcs.slotPaths.get("tools") },
      { name: "base", access: "read", hostPath: created.vcs.copyPaths.get("base") },
    ]);
    for (const entry of spec.repositories!) expect(Object.keys(entry).sort()).toEqual(["access", "hostPath", "name"]);
    expect(JSON.stringify(spec.repositories)).not.toContain(FAKE);
    expect(JSON.stringify(spec)).not.toContain(FAKE);
    // The capacity probe, asked before anything is prepared, lists none.
    expect(created.jobs.capacityChecks.every((probe) => probe.repositories === undefined)).toBe(true);
  });

  it("writes the extras into input.json with the commit each was prepared at, and no secret", async () => {
    const FAKE = "ghs_FAKEtoken0123456789abcdefABCDEF";
    const created = await harness(
      { repositories: [readRow("base", { position: 1 }), writeRow("tools", { position: 2 })] },
      IMAGE,
      undefined,
      undefined,
      {
        repoAccess: allowAll() as never,
      },
    );
    const createSession = created.sessions.createSession.bind(created.sessions);
    created.sessions.createSession = async (input) => ({ ...(await createSession(input)), capability: FAKE });
    let text = "";
    created.jobs.onLaunch = () => {
      text = readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8");
    };
    await created.executor.start("run-1");
    expect((JSON.parse(text) as { repositories: unknown }).repositories).toEqual([
      { name: "base", path: "/repos/base", access: "read", repository: "openai/base", commit: SHA_A },
      { name: "tools", path: "/repos/tools", access: "write", repository: "openai/tools", commit: "b".repeat(40) },
    ]);
    expect(text).not.toContain(FAKE);
  });

  it("leaves repositories out of input.json for a single-repository run", async () => {
    const created = await harness({}, IMAGE, undefined, undefined, { repoAccess: allowAll() as never });
    let text = "";
    created.jobs.onLaunch = () => {
      text = readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8");
    };
    await created.executor.start("run-1");
    expect(text).not.toBe("");
    expect("repositories" in (JSON.parse(text) as object)).toBe(false);
  });

  describe("the task text names each extra's full commit", () => {
    const taskOf = (text: string) => (JSON.parse(text) as { task: string }).task;
    const extraLines = [
      `Extra repository /repos/base: openai/base at ${SHA_A}, read-only.`,
      `Extra repository /repos/tools: openai/tools at ${"b".repeat(40)}, writable.`,
    ].join("\n");

    it.each([
      ["codex", {}, undefined],
      [
        "claude-code",
        { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE } as const,
        { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
      ],
    ])("for a %s run", async (_label, run, claude) => {
      const created = await harness(
        { ...run, repositories: [readRow("base", { position: 1 }), writeRow("tools", { position: 2 })] },
        IMAGE,
        undefined,
        claude,
        { repoAccess: allowAll() as never },
      );
      let text = "";
      created.jobs.onLaunch = () => {
        text = readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8");
      };
      await created.executor.start("run-1");
      expect(taskOf(text)).toContain(`\n\n${extraLines}`);
    });

    it("for a continuation", async () => {
      const created = await harness(
        {
          rootCodingRunId: "root-run",
          headRef: "wardby/run-root-run",
          repositories: [
            readRow("base", { position: 1 }),
            writeRow("tools", { position: 2, headRef: "wardby/run-root-run", continuesBranch: true }),
          ],
        },
        IMAGE,
        undefined,
        undefined,
        { repoAccess: allowAll() as never },
      );
      let text = "";
      created.jobs.onLaunch = () => {
        text = readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8");
      };
      await created.executor.start("run-1");
      expect(taskOf(text)).toContain(`\n\n${extraLines}`);
    });

    it("leaves a single-repository run's task text unchanged", async () => {
      const created = await harness({}, IMAGE, undefined, undefined, { repoAccess: allowAll() as never });
      let text = "";
      created.jobs.onLaunch = () => {
        text = readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8");
      };
      await created.executor.start("run-1");
      expect(taskOf(text)).not.toContain("Extra repository");
      expect(taskOf(text)).toBe(
        `${created.store.run.task}\n\nBase commit: ${"a".repeat(40)} (the commit this workspace was checked out at; the workspace has no git metadata).`,
      );
    });
  });

  describe("git history at prepare (#536)", () => {
    const SHA_C = "c".repeat(40);
    async function launchedWith(overrides: Partial<ContainerRunSnapshot>) {
      const created = await harness(overrides, IMAGE, undefined, undefined, { repoAccess: allowAll() as never });
      let input: Record<string, unknown> | undefined;
      created.jobs.onLaunch = () => {
        input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
      };
      await created.executor.start("run-1");
      return { created, input: input! };
    }

    it("fetches remote rows as remotes: no folder, no copy, no mount, and their tips are the excluded commits", async () => {
      const { created, input } = await launchedWith({
        gitHistoryDepth: 20,
        repositories: [
          readRow("upstream", { position: 1, asRemote: true, repository: "openai/upstream", resolvedSha: SHA_C }),
          writeRow("tools", { position: 2 }),
        ],
      });
      expect(created.store.run.status).toBe("succeeded");
      expect(created.vcs.copyInputs).toEqual([]);
      expect(created.events.some((event) => event === "copy:upstream")).toBe(false);
      const [main, tools] = created.vcs.prepareInputs;
      expect(main.gitHistory).toEqual({ depth: 20 });
      expect(main.remotes).toEqual([
        { name: "upstream", repository: "openai/upstream", resolvedSha: SHA_C, label: "main" },
      ]);
      // A writable extra gets history but never remotes.
      expect(tools.slot).toEqual({ name: "tools" });
      expect(tools.gitHistory).toEqual({ depth: 20 });
      expect(tools).not.toHaveProperty("remotes");
      expect(created.jobs.lastSpec!.repositories).toEqual([
        { name: "tools", access: "write", hostPath: created.vcs.slotPaths.get("tools") },
      ]);
      expect(input.gitHistory).toEqual({
        repositories: [
          { path: "/workspace", baseCommit: "a".repeat(40), excludeCommits: [SHA_C] },
          { path: "/repos/tools", baseCommit: "b".repeat(40), excludeCommits: [] },
        ],
      });
      expect((input.repositories as { name: string }[]).map((r) => r.name)).toEqual(["tools"]);
      expect(input.task).toContain(`remotes: upstream/main at ${SHA_C}`);
      expect(input.task).not.toContain("/repos/upstream");
    });

    it("gives a run with only remote rows no repositories at all, and full history as depth full", async () => {
      const { created, input } = await launchedWith({
        gitHistoryFull: true,
        repositories: [readRow("upstream", { asRemote: true, resolvedSha: SHA_C })],
      });
      expect(created.store.run.status).toBe("succeeded");
      expect(created.vcs.prepareInputs[0].gitHistory).toEqual({ depth: "full" });
      expect(created.jobs.lastSpec).not.toHaveProperty("repositories");
      expect(input).not.toHaveProperty("repositories");
      expect(input.gitHistory).toEqual({
        repositories: [{ path: "/workspace", baseCommit: "a".repeat(40), excludeCommits: [SHA_C] }],
      });
    });

    it("labels a remote pinned for a SHA or a fromFile ref, else by its requested ref", async () => {
      const { created } = await launchedWith({
        gitHistoryDepth: 5,
        repositories: [
          readRow("bysha", { position: 1, asRemote: true, requestedRef: SHA_C, resolvedSha: SHA_C }),
          readRow("byfile", { position: 2, asRemote: true, requestedRef: "v2.0", refFromFile: ".upstream-ref" }),
          readRow("bytag", { position: 3, asRemote: true, requestedRef: "v2.0" }),
        ],
      });
      expect(created.vcs.prepareInputs[0].remotes?.map((remote) => [remote.name, remote.label])).toEqual([
        ["bysha", "pinned"],
        ["byfile", "pinned"],
        ["bytag", "v2.0"],
      ]);
    });

    it("refuses a remote row dispatch never resolved, before anything is cloned", async () => {
      const { created } = await launchedWith({
        gitHistoryDepth: 5,
        repositories: [readRow("upstream", { asRemote: true, resolvedSha: null })],
      });
      expect(created.store.run.status).toBe("refused");
      expect(created.vcs.prepareInputs).toEqual([]);
    });

    it("passes no history fields without history", async () => {
      const { created, input } = await launchedWith({ repositories: [writeRow("tools")] });
      expect(
        created.vcs.prepareInputs.every((prepared) => !("gitHistory" in prepared) && !("remotes" in prepared)),
      ).toBe(true);
      expect(input).not.toHaveProperty("gitHistory");
    });
  });

  describe("git history at collect (#536)", () => {
    async function finishedWith(overrides: Partial<ContainerRunSnapshot>, bundlesFor: (string | undefined)[] = []) {
      const created = await harness(overrides, IMAGE, undefined, undefined, { repoAccess: allowAll() as never });
      for (const name of bundlesFor) created.jobs.bundlesFor.add(name);
      const seenAtFinalize = new Map<string | undefined, boolean>();
      const launched = { workspacePath: "" };
      created.jobs.onLaunch = () => {
        launched.workspacePath = created.vcs.workspace!.workspacePath;
      };
      created.vcs.onFinalize = (slot) => {
        const call = created.vcs.finalizeCalls.at(-1);
        if (call?.details?.resultBundle) seenAtFinalize.set(slot, existsSync(call.details.resultBundle));
      };
      await created.executor.start("run-1");
      return { created, seenAtFinalize, workspacePath: launched.workspacePath };
    }
    const bundlesDir = (workspacePath: string) => join(workspacePath, "..", "result-bundles");

    it("collects the default repository's bundle outside the workspace and passes it to finalize, then removes it", async () => {
      const { created, seenAtFinalize, workspacePath } = await finishedWith({ gitHistoryDepth: 20 }, [undefined]);
      expect(created.store.run.status).toBe("succeeded");
      const destination = join(bundlesDir(workspacePath), "workspace.bundle");
      expect(created.jobs.materializeCalls).toEqual([
        [
          workspacePath,
          undefined,
          { gitHistory: { bundleDestination: destination, maxBundleBytes: 256 * 1024 * 1024 } },
        ],
      ]);
      expect(destination.startsWith(`${workspacePath}/`)).toBe(false);
      expect(created.vcs.finalizeCalls[0].details?.resultBundle).toBe(destination);
      expect(seenAtFinalize.get(undefined)).toBe(true);
      expect(existsSync(destination)).toBe(false);
      expect((await stat(bundlesDir(workspacePath))).mode & 0o777).toBe(0o700);
    });

    it("removes a stale file at the destination before collecting, and passes no bundle the collector did not write", async () => {
      const created = await harness({ gitHistoryDepth: 20 }, IMAGE, undefined, undefined, {
        repoAccess: allowAll() as never,
      });
      created.jobs.onLaunch = () => {
        // A file left from an earlier attempt: never taken for this collection's bundle.
        const dir = join(created.vcs.workspace!.workspacePath, "..", "result-bundles");
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "workspace.bundle"), "stale");
      };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.jobs.destinationFreeAtCollect.get(undefined)).toBe(true);
      expect(created.vcs.finalizeCalls[0].details).not.toHaveProperty("resultBundle");
    });

    it("collects each writable extra's bundle to its own path, and removes every bundle after publishing", async () => {
      const { created, seenAtFinalize, workspacePath } = await finishedWith(
        { gitHistoryDepth: 20, repositories: [writeRow("tools", { position: 1 }), writeRow("docs", { position: 2 })] },
        [undefined, "tools"],
      );
      expect(created.store.run.status).toBe("succeeded");
      const dir = bundlesDir(workspacePath);
      const byName = new Map(created.jobs.materializeCalls.map((call) => [call[1], call[2]]));
      expect(byName.get(undefined)).toEqual({
        gitHistory: { bundleDestination: join(dir, "workspace.bundle"), maxBundleBytes: 256 * 1024 * 1024 },
      });
      expect(byName.get("tools")).toEqual({
        gitHistory: { bundleDestination: join(dir, "tools.bundle"), maxBundleBytes: 256 * 1024 * 1024 },
      });
      expect(byName.get("docs")).toEqual({
        gitHistory: { bundleDestination: join(dir, "docs.bundle"), maxBundleBytes: 256 * 1024 * 1024 },
      });
      const details = new Map(created.vcs.finalizeCalls.map((call) => [call.slot, call.details]));
      expect(details.get(undefined)?.resultBundle).toBe(join(dir, "workspace.bundle"));
      expect(details.get("tools")?.resultBundle).toBe(join(dir, "tools.bundle"));
      expect(details.get("docs")).not.toHaveProperty("resultBundle");
      expect(seenAtFinalize.get("tools")).toBe(true);
      for (const name of ["workspace", "tools", "docs"]) expect(existsSync(join(dir, `${name}.bundle`))).toBe(false);
    });

    it("removes the bundles when publishing fails", async () => {
      const created = await harness(
        { gitHistoryDepth: 20, repositories: [writeRow("tools", { position: 1 })] },
        IMAGE,
        undefined,
        undefined,
        { repoAccess: allowAll() as never },
      );
      created.jobs.bundlesFor.add(undefined);
      created.jobs.bundlesFor.add("tools");
      created.vcs.slotErrors.set("tools", new Error("vcs_result_history_invalid"));
      let workspacePath = "";
      created.jobs.onLaunch = () => {
        workspacePath = created.vcs.workspace!.workspacePath;
      };
      await created.executor.start("run-1");
      expect(created.vcs.finalizeCalls.find((call) => call.slot === "tools")?.details?.resultBundle).toBeDefined();
      const dir = bundlesDir(workspacePath);
      expect(existsSync(join(dir, "workspace.bundle"))).toBe(false);
      expect(existsSync(join(dir, "tools.bundle"))).toBe(false);
    });

    it("without history, collects exactly as before: no options, no bundle, no bundle folder", async () => {
      const single = await finishedWith({});
      expect(single.created.jobs.materializeCalls).toEqual([[single.workspacePath]]);
      expect(single.created.vcs.finalizeCalls[0].details).not.toHaveProperty("resultBundle");
      expect(existsSync(bundlesDir(single.workspacePath))).toBe(false);
      const several = await finishedWith({ repositories: [writeRow("tools", { position: 1 })] });
      expect(several.created.jobs.materializeCalls).toEqual([
        [several.workspacePath],
        [several.created.vcs.slotPaths.get("tools"), "tools"],
      ]);
      expect(several.created.vcs.finalizeCalls.every((call) => !("resultBundle" in (call.details ?? {})))).toBe(true);
      expect(existsSync(bundlesDir(several.workspacePath))).toBe(false);
    });
  });

  describe("git history in input.json (#536)", () => {
    const history = {
      repositories: [
        { path: "/workspace", baseCommit: "a".repeat(40), excludeCommits: [] as string[] },
        { path: "/repos/tools", baseCommit: "b".repeat(40), excludeCommits: ["c".repeat(40)] },
      ],
    };
    const wording = { depth: 20, remotes: [{ ref: "upstream/pinned", commit: "c".repeat(40) }] };
    type WriteInput = (
      run: ContainerRunSnapshot,
      deadlineAt: Date,
      workspaces: unknown,
      history?: unknown,
    ) => Promise<string>;
    async function written(withHistory: boolean) {
      const created = await harness(
        { repositories: [readRow("base", { position: 1 }), writeRow("tools", { position: 2 })] },
        IMAGE,
        undefined,
        undefined,
        { repoAccess: allowAll() as never },
      );
      const workspaces = {
        main: { workspacePath: join(created.root, "ws"), baseCommit: "a".repeat(40) },
        writable: new Map([["tools", { baseCommit: "b".repeat(40) }]]),
        readOnly: [],
      };
      const write = (created.executor as unknown as { writeInput: WriteInput }).writeInput.bind(created.executor);
      const path = await write(
        created.store.run,
        new Date("2026-11-13T00:00:00Z"),
        workspaces,
        withHistory ? { input: history, wording } : undefined,
      );
      return JSON.parse(readFileSync(path, "utf8")) as { task: string; gitHistory?: unknown };
    }

    it("writes the key and the history wording when given history", async () => {
      const parsed = await written(true);
      expect(parsed.gitHistory).toEqual(history);
      expect(parsed.task).toContain(
        `Base commit: ${"a".repeat(40)} (the workspace has git history to depth 20; remotes: upstream/pinned at ${"c".repeat(40)}; fetching and pushing are not possible \u2014 commit your work).`,
      );
      expect(parsed.task).toContain(
        `Extra repository /repos/tools: openai/tools at ${"b".repeat(40)}, writable, with git history.`,
      );
      expect(parsed.task).toContain(`Extra repository /repos/base: openai/base at ${SHA_A}, read-only.`);
      expect(parsed.task).not.toContain("no git metadata");
    });

    it("writes no key and today's wording without history", async () => {
      const parsed = await written(false);
      expect("gitHistory" in parsed).toBe(false);
      expect(parsed.task).toContain("the workspace has no git metadata");
      expect(parsed.task).toContain(`openai/tools at ${"b".repeat(40)}, writable.`);
    });
  });

  it("gives a job without extras no repositories key at all", async () => {
    const created = await harness({}, IMAGE, undefined, undefined, { repoAccess: allowAll() as never });
    await created.executor.start("run-1");
    expect("repositories" in created.jobs.specs[0]).toBe(false);
  });

  describe("publishing each repository", () => {
    const FAKE = "ghs_FAKEtoken0123456789abcdefABCDEF";
    function workerOutput(overrides: Record<string, unknown> = {}) {
      return JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "changes_ready",
        summary: "Fixed it.",
        tests: [{ command: "npm test", outcome: "passed" }],
        ...overrides,
      });
    }
    async function multi(rows: RunRepositorySnapshot[], output: Record<string, unknown> = {}, run = {}) {
      const created = await harness({ repositories: rows, ...run }, IMAGE, undefined, undefined, {
        repoAccess: allowAll() as never,
      });
      created.jobs.result = { exitCode: 0, reason: "completed", resultArtifact: workerOutput(output) };
      return created;
    }
    const extrasOf = (created: Awaited<ReturnType<typeof harness>>) => created.store.completions[0]?.extras;

    it("(a) publishes the default repository first, then each changed extra with its own description", async () => {
      const created = await multi([writeRow("tools", { repository: "openai/tools" })], {
        pullRequests: [{ name: "tools", title: "tools-fix", description: "Tools PR." }],
      });
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined, "tools"]);
      const [main, tools] = created.vcs.finalizeCalls;
      expect(main.details?.summary).toBe("Fixed it.");
      expect(tools.details?.summary).toBe("Tools PR.");
      expect(tools.details?.tag).toBe("tools-fix");
      expect(tools.details?.related?.entries).toEqual([
        { repository: "openai/example", number: 42, mergeOrder: 1 },
        { repository: "openai/tools", self: true, mergeOrder: 2 },
      ]);
      expect(created.events.indexOf("finalize")).toBeLessThan(created.events.indexOf("finalize:tools"));
      expect(created.store.completions).toHaveLength(1);
      expect(created.store.completions[0].status).toBe("succeeded");
      expect(created.store.completions[0].result).toMatchObject({ pullRequestNumber: 42, summary: "Fixed it." });
      expect(extrasOf(created)).toEqual([
        expect.objectContaining({
          id: "row-tools",
          name: "tools",
          pullRequestNumber: 7,
          baseSha: "c".repeat(40),
          resultBranch: null,
          result: expect.objectContaining({
            outcome: "pull_request_opened",
            repository: "openai/tools",
            baseRef: "develop",
            pullRequestNumber: 7,
            summary: "Tools PR.",
            tag: "tools-fix",
          }),
        }),
      ]);
    });

    it("gives each repository its own branch-only choice: an extra's note, the default's own field (#586)", async () => {
      const created = await multi([writeRow("tools", { repository: "openai/tools" })], {
        pullRequests: [{ name: "tools", description: "Tools change.", pullRequest: "none" }],
      });
      await created.executor.start("run-1");
      const [main, tools] = created.vcs.finalizeCalls;
      expect(main.details).not.toHaveProperty("pullRequest");
      expect(tools.details?.pullRequest).toBe("none");
      const both = await multi([writeRow("tools", { repository: "openai/tools" })], {
        pullRequest: "none",
        pullRequests: [{ name: "tools", description: "Tools change." }],
      });
      await both.executor.start("run-1");
      expect(both.vcs.finalizeCalls.map((call) => call.details?.pullRequest)).toEqual(["none", undefined]);
    });

    it("leaves a branch-only repository out of the merge order, and numbers the rest without it (#586)", async () => {
      const three = await multi(
        [writeRow("tools", { repository: "openai/tools" }), writeRow("docs", { repository: "openai/docs" })],
        {
          pullRequests: [
            { name: "tools", description: "Tools change.", pullRequest: "none" },
            { name: "docs", description: "Docs change." },
          ],
        },
      );
      await three.executor.start("run-1");
      expect(three.store.completions[0].record?.mergeOrder).toBe(1);
      expect(extrasOf(three)?.map((extra) => [extra.name, extra.mergeOrder])).toEqual([
        ["tools", null],
        ["docs", 2],
      ]);
      // One pull request beside a branch-only push is a lone pull request: no order at all.
      const two = await multi([writeRow("tools", { repository: "openai/tools" })], {
        pullRequests: [{ name: "tools", description: "Tools change.", pullRequest: "none" }],
      });
      await two.executor.start("run-1");
      expect(two.store.completions[0].record?.mergeOrder).toBeUndefined();
      expect(extrasOf(two)?.[0].mergeOrder).toBeNull();
    });

    it("(b) collects and publishes a changed extra even when the worker says no_changes", async () => {
      const created = await multi([writeRow("tools")], { outcome: "no_changes" });
      created.vcs.finalizeEmpty = true;
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.jobs.materializedNames).toEqual([undefined, "tools"]);
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined, "tools"]);
      expect(created.store.completions[0].result).toMatchObject({ outcome: "no_changes" });
      expect(extrasOf(created)).toEqual([expect.objectContaining({ name: "tools", pullRequestNumber: 7 })]);
    });

    it("(c) numbers the run's pull requests after the inherited order, an explicit order winning", async () => {
      const numbered = await multi([writeRow("tools")]);
      await numbered.executor.start("run-1");
      expect(numbered.store.completions[0].record?.mergeOrder).toBe(1);
      expect(extrasOf(numbered)?.[0].mergeOrder).toBe(2);

      const inherited = await multi([writeRow("tools")], {}, { mergeOrder: 3 });
      await inherited.executor.start("run-1");
      // The default repository keeps its own order; the next one comes after the inherited one.
      expect(inherited.store.completions[0].record?.mergeOrder).toBeUndefined();
      expect(extrasOf(inherited)?.[0].mergeOrder).toBe(5);

      const explicit = await multi([writeRow("tools")], {
        pullRequests: [{ name: "tools", description: "Tools PR.", mergeOrder: 5 }],
      });
      await explicit.executor.start("run-1");
      expect(explicit.store.completions[0].record?.mergeOrder).toBe(1);
      expect(extrasOf(explicit)?.[0].mergeOrder).toBe(5);
    });

    it("never numbers a pull request past step 99", async () => {
      const created = await multi([writeRow("tools"), writeRow("docs", { position: 2 })], {}, { mergeOrder: 98 });
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      // The default repository keeps its inherited 98; the extras would be 100 and 101.
      expect(created.store.completions[0].record?.mergeOrder).toBeUndefined();
      expect(extrasOf(created)?.map((extra) => extra.mergeOrder)).toEqual([99, 99]);
      for (const call of created.vcs.finalizeCalls) {
        for (const entry of call.details?.related?.entries ?? []) {
          expect(entry.mergeOrder ?? 0).toBeLessThanOrEqual(99);
        }
      }
    });

    it("gives a lone pull request the order a run with one repository would", async () => {
      // Only the default repository pushed: no order of its own, as with one repository.
      const defaultOnly = await multi([writeRow("tools")]);
      defaultOnly.vcs.emptySlots.add("tools");
      await defaultOnly.executor.start("run-1");
      expect(defaultOnly.store.run.status).toBe("succeeded");
      expect(defaultOnly.store.completions[0].result).toMatchObject({ pullRequestNumber: 42 });
      expect(defaultOnly.store.completions[0].record).not.toHaveProperty("mergeOrder");

      // Only an extra pushed: no order, or the inherited one, or the driver's own.
      const extraOnly = await multi([writeRow("tools")]);
      extraOnly.vcs.finalizeEmpty = true;
      await extraOnly.executor.start("run-1");
      expect(extrasOf(extraOnly)).toEqual([expect.objectContaining({ pullRequestNumber: 7, mergeOrder: null })]);
      expect(extraOnly.store.completions[0].record).not.toHaveProperty("mergeOrder");

      const inherited = await multi([writeRow("tools")], {}, { mergeOrder: 3 });
      inherited.vcs.finalizeEmpty = true;
      await inherited.executor.start("run-1");
      expect(extrasOf(inherited)).toEqual([expect.objectContaining({ pullRequestNumber: 7, mergeOrder: 3 })]);

      const given = await multi([writeRow("tools")], {
        pullRequests: [{ name: "tools", description: "Tools PR.", mergeOrder: 6 }],
      });
      given.vcs.finalizeEmpty = true;
      await given.executor.start("run-1");
      expect(extrasOf(given)).toEqual([expect.objectContaining({ pullRequestNumber: 7, mergeOrder: 6 })]);
    });

    it("(d) ends partially_published when an extra fails after the default published", async () => {
      const created = await multi([writeRow("tools"), writeRow("docs", { position: 2 })]);
      created.vcs.slotErrors.set("tools", new Error("vcs_head_ref_conflict"));
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      expect(created.store.completions).toEqual([]);
      expect(created.store.terminations).toEqual([]);
      expect(created.store.partials).toHaveLength(1);
      const partial = created.store.partials[0];
      expect(partial.error).toBe(
        "partially_published: workspace: published; tools: failed(workspace); docs: published",
      );
      expect(partial.error).not.toContain("vcs_head_ref_conflict");
      expect(partial.audit.failureCategory).toBe("partially_published");
      expect(partial.audit.diagnosticId).toMatch(/^coding_diag_/);
      // The rest were still tried; what published stays recorded.
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined, "tools", "docs"]);
      expect(partial.mainResult).toMatchObject({ outcome: "pull_request_opened", pullRequestNumber: 42 });
      expect(partial.extras.map((extra) => extra.name)).toEqual(["docs"]);
      expect(reasonLogged("vcs_head_ref_conflict")).toBe(true);
      expect(created.observer.events.at(-2)).toMatchObject({ stage: "terminal", outcome: "failed" });
    });

    it("(d) fails the run with the failure itself when nothing published", async () => {
      const created = await multi([writeRow("tools")]);
      created.vcs.finalizeEmpty = true;
      created.vcs.slotErrors.set("tools", new Error("vcs_head_ref_conflict"));
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      expect(created.store.partials).toEqual([]);
      expect(terminationError(created)).toMatch(/^coding_failure_workspace:coding_diag_/);
    });

    it("(e) keeps a token in a failed push out of Run.error and the logs", async () => {
      const created = await multi([writeRow("tools")]);
      created.vcs.slotErrors.set(
        "tools",
        new GitCommandError(128, redactGitOutput(`remote: rejected https://x-access-token:${FAKE}@github.com`, [FAKE])),
      );
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      const partial = created.store.partials[0];
      expect(partial.error).toBe("partially_published: workspace: published; tools: failed(workspace)");
      expect(JSON.stringify(created.store.partials)).not.toContain(FAKE);
      expect(JSON.stringify(logged)).not.toContain(FAKE);
      expect(reasonLogged("git_command_failed")).toBe(true);
    });

    it("(f) a budget stop keeps each writable repository's changes, recording the kept extras on their rows", async () => {
      const created = await multi([writeRow("tools"), writeRow("docs", { position: 2 })], {
        outcome: "budget_exhausted",
      });
      created.vcs.emptySlots.add("docs");
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined, "tools", "docs"]);
      const tools = created.vcs.finalizeCalls[1].details;
      expect(tools?.summary).toBe(budgetStoppedSummary("Fixed it.", undefined));
      expect(created.store.completions[0].status).toBe("budget_exhausted");
      expect(created.store.completions[0].result).toMatchObject({ outcome: "pull_request_opened" });
      expect(extrasOf(created)).toEqual([
        expect.objectContaining({ name: "tools", pullRequestNumber: 7, mergeOrder: 2 }),
      ]);
    });

    it("(f) a budget stop that kept only an extra's changes says so on the status comment", async () => {
      const created = await multi([writeRow("tools", { repository: "openai/tools" })], {
        outcome: "budget_exhausted",
      });
      created.vcs.finalizeEmpty = true;
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("budget_exhausted");
      expect(extrasOf(created)).toEqual([expect.objectContaining({ name: "tools", pullRequestNumber: 7 })]);
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({
        outcome: "budget_exhausted",
        changesPushed: { pullRequestNumber: 7, repository: "openai/tools" },
      });
    });

    it("(f) a budget stop that kept the default repository's changes reports its own pull request", async () => {
      const created = await multi([writeRow("tools")], { outcome: "budget_exhausted" });
      await created.executor.start("run-1");
      expect(created.vcs.notifyFinishedCalls[0]).toMatchObject({ changesPushed: { pullRequestNumber: 42 } });
      expect(created.vcs.notifyFinishedCalls[0].changesPushed).not.toHaveProperty("repository");
    });

    it("(f) a budget stop whose extra fails to push still keeps the others", async () => {
      const created = await multi([writeRow("tools")], { outcome: "budget_exhausted" });
      created.vcs.slotErrors.set("tools", new Error("vcs_head_ref_conflict"));
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.store.completions[0].result).toMatchObject({ outcome: "pull_request_opened" });
      expect(extrasOf(created)).toEqual([]);
    });

    describe("in a continuation", () => {
      const CONTINUATION = { rootCodingRunId: "root-run", headRef: "wardby/run-root-run" };
      const continued = (name: string, overrides: Partial<RunRepositorySnapshot> = {}) =>
        writeRow(name, { headRef: "wardby/run-root-run", continuesBranch: true, ...overrides });
      const baseline = {
        recordedSha256: "f".repeat(64),
        previousAgentText: "Tools before.",
        agentTextRunId: "root-run",
      };

      it("records the description of an extra's first pull request on the root's row of that name", async () => {
        const created = await multi([writeRow("tools", { headRef: "wardby/run-root-run" })], {}, CONTINUATION);
        created.store.pullRequestDescriptionBaseline = async () => baseline;
        const recorded: unknown[] = [];
        created.store.recordPullRequestDescription = async (input) => {
          recorded.push(input);
          return true;
        };
        created.vcs.slotDescriptions.set("tools", { kind: "written", sha256: "e".repeat(64) });
        await created.executor.start("run-1");
        expect(created.store.run.status).toBe("succeeded");
        expect(created.vcs.finalizeCalls[1]).toMatchObject({ slot: "tools" });
        // A fresh pull request: no baseline to replace.
        expect(created.vcs.finalizeCalls[1].details).not.toHaveProperty("description");
        expect(recorded).toEqual([
          {
            rootRunId: "root-run",
            expectedSha256: null,
            sha256: "e".repeat(64),
            agentTextRunId: "run-1",
            name: "tools",
          },
        ]);
        expect(extrasOf(created)).toEqual([
          expect.objectContaining({
            name: "tools",
            pullRequestNumber: 7,
            prDescriptionOutcome: "written",
            prDescriptionSha256: "e".repeat(64),
            prDescriptionRunId: "run-1",
          }),
        ]);
      });

      it("records each extra's first description once after a branch-only root: a new one and a continued one (#586)", async () => {
        const created = await multi(
          [writeRow("tools", { headRef: "wardby/run-root-run" }), continued("docs")],
          {},
          { ...CONTINUATION, rootBranchOnly: true },
        );
        created.store.pullRequestDescriptionBaseline = async () => ({ ...baseline, recordedSha256: null });
        const recorded: Array<{ name?: string; expectedSha256: string | null }> = [];
        created.store.recordPullRequestDescription = async (input) => {
          recorded.push(input);
          return true;
        };
        created.vcs.slotDescriptions.set("tools", { kind: "written", sha256: "e".repeat(64) });
        created.vcs.slotDescriptions.set("docs", { kind: "written", sha256: "d".repeat(64) });
        await created.executor.start("run-1");
        expect(created.store.run.status).toBe("succeeded");
        const extras = recorded.filter((input) => input.name !== undefined);
        expect(extras.map((input) => input.name).sort()).toEqual(["docs", "tools"]);
        expect(extras.every((input) => input.expectedSha256 === null)).toBe(true);
      });

      it("records nothing on the root's row for an extra that continued its pull request", async () => {
        const created = await multi([continued("tools")], {}, CONTINUATION);
        const asked: Array<string | undefined> = [];
        created.store.pullRequestDescriptionBaseline = async (_root, name) => {
          asked.push(name);
          return baseline;
        };
        const recorded: Array<{ name?: string; expectedSha256: string | null }> = [];
        created.store.recordPullRequestDescription = async (input) => {
          recorded.push(input);
          return true;
        };
        created.vcs.slotDescriptions.set("tools", {
          kind: "replaced",
          sha256: "e".repeat(64),
          agentTextRunId: "run-1",
        });
        await created.executor.start("run-1");
        expect(asked).toContain("tools");
        expect(recorded.filter((input) => input.name === "tools")).toEqual([
          expect.objectContaining({ expectedSha256: "f".repeat(64) }),
        ]);
      });

      it("refreshes the description of a continued extra that changed nothing", async () => {
        const created = await multi([continued("tools", { repository: "openai/tools" })], {}, CONTINUATION);
        created.vcs.emptySlots.add("tools");
        const asked: Array<string | undefined> = [];
        created.store.pullRequestDescriptionBaseline = async (_root, name) => {
          asked.push(name);
          return baseline;
        };
        const recorded: Array<{ name?: string }> = [];
        created.store.recordPullRequestDescription = async (input) => {
          recorded.push(input);
          return true;
        };
        const refreshed: Array<{ repository: string; slot?: string; summary?: string }> = [];
        created.vcs.refreshPullRequestDescription = async (workspace, details) => {
          refreshed.push({
            repository: workspace.repository,
            slot: (workspace as PreparedWorkspace).slot?.name,
            summary: details.summary,
          });
          return { kind: "unchanged", sha256: "9".repeat(64), agentTextRunId: "root-run" };
        };
        await created.executor.start("run-1");
        expect(created.store.run.status).toBe("succeeded");
        expect(refreshed).toContainEqual({ repository: "openai/tools", slot: "tools", summary: "Fixed it." });
        expect(asked).toContain("tools");
        expect(recorded).toContainEqual(expect.objectContaining({ name: "tools", sha256: "9".repeat(64) }));
        expect(extrasOf(created)).toEqual([
          expect.objectContaining({ name: "tools", pullRequestNumber: null, prDescriptionOutcome: "unchanged" }),
        ]);
      });

      it("refreshes a no-change extra only after checking that repository's access again", async () => {
        const gate = allowAll();
        const created = await harness(
          { repositories: [continued("tools")], ...CONTINUATION },
          IMAGE,
          undefined,
          undefined,
          {
            repoAccess: gate as never,
          },
        );
        created.jobs.result = { exitCode: 0, reason: "completed", resultArtifact: workerOutput() };
        created.vcs.emptySlots.add("tools");
        created.store.pullRequestDescriptionBaseline = async () => baseline;
        let refreshes = 0;
        created.vcs.refreshPullRequestDescription = async () => {
          refreshes += 1;
          return { kind: "unchanged", sha256: "9".repeat(64), agentTextRunId: "root-run" };
        };
        created.vcs.onFinalize = (slot) => {
          if (slot === "tools") {
            gate.authorizeUse.mockImplementation(async (input: unknown) =>
              (input as { repository: string }).repository === "openai/tools"
                ? { ok: false, reason: "not_authorized" }
                : { ok: true },
            );
          }
        };
        await created.executor.start("run-1");
        expect(refreshes).toBe(0);
        expect(extrasOf(created)).toEqual([expect.objectContaining({ prDescriptionOutcome: "skipped:error" })]);
      });

      it("asks whether each extra's own pull request was marked ready on a budget stop", async () => {
        const created = await multi(
          [continued("tools"), continued("docs", { position: 2 })],
          {
            outcome: "budget_exhausted",
          },
          CONTINUATION,
        );
        created.vcs.continuationPullRequestDraft = async () => undefined;
        const asked: Array<string | undefined> = [];
        created.store.pullRequestMarkedReady = async (_root, name) => {
          asked.push(name);
          // Only tools' pull request was marked ready; the default's and docs' are drafts.
          return name === "tools";
        };
        await created.executor.start("run-1");
        expect(created.store.run.status).toBe("budget_exhausted");
        expect(asked).toEqual([undefined, "tools", "docs"]);
        expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined, "docs"]);
      });
    });

    it("(g) never collects or finalizes a read repository", async () => {
      const created = await multi([readRow("base"), writeRow("tools", { position: 2 })]);
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.jobs.materializedNames).toEqual([undefined, "tools"]);
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined, "tools"]);
    });

    it("re-authorizes each extra by name right before its push, refusing only that one", async () => {
      const gate = allowAll();
      const created = await harness(
        { repositories: [writeRow("tools"), writeRow("docs", { position: 2 })] },
        IMAGE,
        undefined,
        undefined,
        { repoAccess: gate as never },
      );
      created.jobs.result = { exitCode: 0, reason: "completed", resultArtifact: workerOutput() };
      created.jobs.onLaunch = () => {
        gate.authorizeUse.mockImplementation(async (input: unknown) =>
          (input as { repository: string }).repository === "openai/tools"
            ? { ok: false, reason: "not_authorized" }
            : { ok: true },
        );
      };
      await created.executor.start("run-1");
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined, "docs"]);
      expect(created.store.partials[0].error).toBe(
        "partially_published: workspace: published; tools: failed(repo_access); docs: published",
      );
    });

    it("refuses to push a writable row stored without its branch", async () => {
      const created = await multi([writeRow("tools")]);
      created.jobs.onLaunch = () => {
        created.store.run.repositories[0].headRef = null;
      };
      await created.executor.start("run-1");
      expect(created.store.partials[0].error).toBe(
        "partially_published: workspace: published; tools: failed(preflight)",
      );
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined]);
    });

    it("caps the entries of every collected repository together", async () => {
      const counted: string[][] = [];
      const created = await harness({ repositories: [writeRow("tools")] }, IMAGE, undefined, undefined, {
        repoAccess: allowAll() as never,
        countEntries: async (paths) => {
          counted.push(paths);
          // The first count is at prepare time; the job then "writes" 3 entries into each repository.
          if (counted.length === 1) return;
          for (const path of paths) for (let i = 0; i < 3; i++) await writeFile(join(path, `file-${i}.txt`), "x");
          return countWorkspaceEntries(paths, 5);
        },
      });
      created.jobs.result = { exitCode: 0, reason: "completed", resultArtifact: workerOutput() };
      await created.executor.start("run-1");
      expect(counted).toHaveLength(2);
      expect(counted[1]).toEqual([counted[0][0], created.vcs.slotPaths.get("tools")]);
      expect(created.store.run.status).toBe("failed");
      expect(reasonLogged("vcs_workspace_entry_limit")).toBe(true);
      expect(created.vcs.finalizeCalls).toEqual([]);
    });

    it("(h) a single-repository run completes exactly as before, with no extras", async () => {
      const created = await harness();
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      // runId, status, result and record: never a fifth (extras) argument.
      expect(created.store.completeArity).toEqual([4]);
      expect(created.store.completions[0].extras).toBeUndefined();
      expect(created.vcs.finalizeCalls.map((call) => call.slot)).toEqual([undefined]);
    });
  });
});

describe("normalizeCollectedLockfiles", () => {
  const lock = (resolved: string) =>
    `{\n  "packages": {\n    "node_modules/pkg": {\n      "resolved": "${resolved}"\n    }\n  }\n}\n`;
  const PROXIED = "http://wardby-proxy:8787/registry/npm/-/tarball/pkg/1.0.0";

  it("rewrites registry-proxy URLs in a Claude run's collected lockfiles", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "wardby-claude-collect-"));
    roots.push(workspace);
    await writeFile(join(workspace, "package-lock.json"), lock(PROXIED));
    expect(await normalizeCollectedLockfiles("claude-code", workspace)).toEqual(["package-lock.json"]);
    expect(await readFile(join(workspace, "package-lock.json"), "utf8")).not.toContain("wardby-proxy");
  });

  it("leaves a Codex run's workspace to its driver", async () => {
    const workspace = await mkdtemp(join(tmpdir(), "wardby-codex-collect-"));
    roots.push(workspace);
    await writeFile(join(workspace, "package-lock.json"), lock(PROXIED));
    expect(await normalizeCollectedLockfiles("codex", workspace)).toEqual([]);
    expect(await readFile(join(workspace, "package-lock.json"), "utf8")).toContain("wardby-proxy");
  });
});

describe("overrun from available room", () => {
  const claudeRun = { provider: "claude-code", model: "claude-sonnet-5", workerImage: CLAUDE_IMAGE } as const;
  const claudeImages = { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE };

  async function launched(overrides: Partial<ContainerRunSnapshot>, claude = false) {
    const created = await harness(overrides, IMAGE, new InMemoryCodingRunObserver(), claude ? claudeImages : undefined);
    let input: Record<string, unknown> | undefined;
    created.jobs.onLaunch = () => {
      input = JSON.parse(readFileSync(created.jobs.lastSpec!.inputArtifact, "utf8")) as Record<string, unknown>;
    };
    return { created, input: () => input! };
  }

  it("gives the Claude Code worker the run's limit as its own budget stop; the proxy session gets the grant", async () => {
    const { created, input } = await launched(
      { ...claudeRun, budgetUsd: 1, budgetBaseUsd: 1, budgetLimitUsd: 1.5 },
      true,
    );
    await created.executor.start("run-1");
    // The worker turns input.budgetUsd into the SDK's maxBudgetUsd (claude-coding-worker/sdk.ts).
    expect(input().budgetUsd).toBe(1.5);
    expect(created.sessions.lastInput?.budgetUsd).toBe(1);
  });

  it("an old run without a limit gives the worker its reservation, as before", async () => {
    const { created, input } = await launched({ ...claudeRun, budgetUsd: 1.5, budgetBaseUsd: 1 }, true);
    await created.executor.start("run-1");
    expect(input().budgetUsd).toBe(1.5);
    expect(created.sessions.lastInput?.budgetUsd).toBe(1.5);
  });

  it("asks for top-ups while the job runs, for Codex and Claude Code alike, and stops asking once refused", async () => {
    for (const provider of ["codex", "claude-code"] as const) {
      const overrides = provider === "codex" ? {} : claudeRun;
      const { created } = await launched(
        { ...overrides, budgetUsd: 1, budgetBaseUsd: 1, budgetLimitUsd: 1.5 },
        provider === "claude-code",
      );
      const asked: string[] = [];
      const answers: TopUpOutcome[] = ["not_needed", "granted", "unavailable"];
      created.store.topUpBudget = async (runId: string) => {
        asked.push(runId);
        return { outcome: answers.shift() ?? "not_needed" };
      };
      let polls = 0;
      created.jobs.status = async () => (++polls < 6 ? { state: "running" } : { state: "succeeded" });
      await created.executor.start("run-1");
      expect(asked).toEqual(["run-1", "run-1", "run-1"]);
    }
  });

  it("polls at most every second while the run is near its grant", async () => {
    const sleeps: number[] = [];
    const created = await harness(
      { budgetUsd: 1, budgetBaseUsd: 1, budgetLimitUsd: 1.5 },
      IMAGE,
      undefined,
      undefined,
      {
        pollMinMs: 4_000,
        pollMaxMs: 5_000,
        sleep: async (ms: number) => {
          sleeps.push(ms);
        },
      },
    );
    const near = [false, true, true, false];
    created.store.topUpBudget = async () => ({ outcome: "not_needed", near: near.shift() ?? false });
    let polls = 0;
    created.jobs.status = async () => (++polls < 5 ? { state: "running" } : { state: "succeeded" });
    await created.executor.start("run-1");
    expect(sleeps).toEqual([4_000, 1_000, 1_000, 1_500]);
  });

  it("never asks for a top-up for a run without a limit", async () => {
    const { created } = await launched({ budgetUsd: 1, budgetBaseUsd: 1 });
    let asked = 0;
    created.store.topUpBudget = async () => {
      asked += 1;
      return { outcome: "granted" };
    };
    let polls = 0;
    created.jobs.status = async () => (++polls < 4 ? { state: "running" } : { state: "succeeded" });
    await created.executor.start("run-1");
    expect(asked).toBe(0);
  });
});

describe("setup job failures (#589)", () => {
  it("files a failed setup job under service_setup", () => {
    expect(failureCategory("job_coding_setup_failed:app-migrations")).toBe("service_setup");
  });
});

describe("CATEGORY_BY_PREFIX", () => {
  it("files every category under a coding_failure_<category> code a parent run can be told", () => {
    for (const [, category] of CATEGORY_BY_PREFIX) {
      expect(CHILD_RUN_FAILURE_CODES.has(`coding_failure_${category}`), category).toBe(true);
    }
  });

  it("files git history's codes (#536): the vcs_ ones as workspace, a git-less image as preflight", () => {
    const expected: Record<string, string> = {
      vcs_result_bundle_invalid: "workspace",
      vcs_result_bundle_too_large: "workspace",
      vcs_result_history_invalid: "workspace",
      vcs_result_commit_limit: "workspace",
      vcs_result_commit_unsafe: "workspace",
      vcs_result_path_excluded: "workspace",
      "vcs_remote_fetch_failed:upstream": "workspace",
      vcs_history_shortened: "workspace",
      vcs_git_history_invalid: "workspace",
      vcs_worker_git_invalid: "workspace",
      kubernetes_result_bundle_read_failed: "workspace",
      job_worker_git_unavailable: "preflight",
      worker_git_unavailable: "preflight",
      job_result_bundle_limit_invalid: "preflight",
    };
    for (const [code, category] of Object.entries(expected)) {
      expect(failureCategory(new Error(code)), code).toBe(category);
    }
  });

  it("files the Gemini CLI worker codes", () => {
    const expected: Record<string, string> = {
      job_worker_agent_cli_incompatible: "preflight",
      worker_agent_cli_incompatible: "preflight",
      job_worker_run_settings_invalid: "preflight",
      worker_run_settings_invalid: "preflight",
      job_worker_repository_missing: "workspace",
      worker_repository_missing: "workspace",
      job_coding_context_file_refused: "context_file_refused",
      coding_context_file_refused: "context_file_refused",
    };
    for (const [code, category] of Object.entries(expected)) {
      expect(failureCategory(new Error(code)), code).toBe(category);
    }
  });
});

describe("storedTests", () => {
  it("keeps every known outcome, expected_failure included, and drops malformed entries", () => {
    expect(
      storedTests([
        { command: "npx jest a.test.ts", outcome: "expected_failure" },
        { command: "npm test", outcome: "passed" },
        { command: "npm audit", outcome: "skipped" },
        { command: "npm run lint", outcome: "failed" },
        { command: "npm run x", outcome: "weird" },
        { outcome: "passed" },
      ]),
    ).toEqual([
      { command: "npx jest a.test.ts", outcome: "expected_failure" },
      { command: "npm test", outcome: "passed" },
      { command: "npm audit", outcome: "skipped" },
      { command: "npm run lint", outcome: "failed" },
    ]);
  });
});

describe("ContainerExecutor warm rounds", () => {
  /** The capability FakeSessions hands out, and a fake secret value for error paths. */
  const FAKE_CAPABILITY = `rrp_${"x".repeat(32)}`;
  const PROMPT_SHA = systemPromptSha256("You fix bugs.");
  const claudeRun = {
    provider: "claude-code",
    model: "claude-sonnet-5",
    workerImage: CLAUDE_IMAGE,
    systemPromptSha256: PROMPT_SHA,
    secretVersions: [] as WarmSecretVersion[],
  } as const;
  const continuation = { ...claudeRun, rootCodingRunId: "root-run", headRef: "wardby/run-root-run" } as const;
  const fingerprintFor = (overrides: Partial<WarmFingerprintInput> = {}) =>
    warmFingerprint({
      agentId: "agent-1",
      provider: "claude-code",
      model: "claude-sonnet-5",
      workerImage: CLAUDE_IMAGE,
      toolImage: CLAUDE_TOOL_IMAGE,
      cpu: 1,
      memoryMb: 1024,
      diskMb: 512,
      systemPromptSha256: PROMPT_SHA,
      repository: "openai/example",
      secrets: [],
      ...overrides,
    });

  /**
   * A launcher that retains (Substrate-like): records retain/warmOutcome/removeParked calls.
   * `warmRounds: false` is a Substrate launcher with warm rounds off (it still implements retain).
   */
  function warmLauncher(jobs: FakeJobs, warmRounds = true) {
    const calls = {
      retains: [] as Array<{ handle: JobHandle; retention: JobRetention }>,
      outcomes: [] as JobHandle[],
      removedFor: [] as Array<{ agentId: string }>,
    };
    const extended = jobs as FakeJobs &
      Required<Pick<WorkspaceJobLauncher, "retain" | "warmOutcome" | "removeParked">> & { warmRounds?: boolean };
    extended.warmRounds = warmRounds;
    let outcome: WarmOutcome | undefined | Error = { adopted: true };
    let retainAnswer: boolean | Error = true;
    extended.retain = async (handle, retention) => {
      calls.retains.push({ handle, retention });
      jobs.events?.push("retain");
      if (retainAnswer instanceof Error) throw retainAnswer;
      return retainAnswer;
    };
    extended.warmOutcome = async (handle) => {
      calls.outcomes.push(handle);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    };
    extended.removeParked = async (filter) => {
      calls.removedFor.push(filter);
      return 2;
    };
    return {
      calls,
      setOutcome: (value: WarmOutcome | undefined | Error) => (outcome = value),
      setRetain: (value: boolean | Error) => (retainAnswer = value),
    };
  }

  async function warmHarness(
    overrides: Partial<ContainerRunSnapshot> = {},
    options: {
      warm?: boolean;
      /** A retaining launcher with warm rounds off (Substrate with SUBSTRATE_WARM_ROUNDS unset). */
      warmOff?: boolean;
      previous?: { runId: string; commitSha: string | null } | null;
      /** More executor options (a transcript recorder, say). */
      extra?: Partial<ContainerExecutorOptions>;
    } = {},
  ) {
    const steps: Array<{ runId: string; batch: RunStepBatch }> = [];
    const created = await harness(
      { ...claudeRun, ...overrides },
      IMAGE,
      new InMemoryCodingRunObserver(),
      { workerImage: CLAUDE_IMAGE, toolImage: CLAUDE_TOOL_IMAGE },
      {
        runSteps: {
          record: async (runId, batch) => {
            steps.push({ runId, batch: structuredClone(batch) });
          },
        },
        ...options.extra,
      },
    );
    created.jobs.result.resultArtifact = JSON.stringify({
      schemaVersion: 1,
      runId: "run-1",
      outcome: "changes_ready",
      summary: "Fixed it.",
      tests: [],
    });
    const warm = options.warm === false ? undefined : warmLauncher(created.jobs, !options.warmOff);
    const previousCalls: Array<[string, string]> = [];
    const warmStarts: Array<[string, boolean]> = [];
    const fingerprints: Array<[string, string]> = [];
    const store = created.store as FakeStore &
      Partial<
        Pick<
          ContainerExecutionStore,
          "previousRound" | "recordWarmStart" | "recordWarmFingerprint" | "recordLaunchSecretVersions"
        >
      >;
    const launchVersions: Array<[string, WarmSecretVersion[]]> = [];
    store.recordLaunchSecretVersions = async (runId, versions) => {
      launchVersions.push([runId, structuredClone([...versions])]);
      store.run.launchSecretVersions = structuredClone([...versions]);
    };
    store.recordWarmFingerprint = async (runId, fingerprint) => {
      fingerprints.push([runId, fingerprint]);
      store.run.warmFingerprint = fingerprint;
    };
    store.previousRound = async (runId, rootRunId) => {
      previousCalls.push([runId, rootRunId]);
      return options.previous === undefined ? { runId: "run-0", commitSha: "e".repeat(40) } : options.previous;
    };
    store.recordWarmStart = async (runId, warmStart) => {
      warmStarts.push([runId, warmStart]);
      store.run.warmStart = warmStart;
    };
    return { ...created, warm, steps, previousCalls, warmStarts, fingerprints, launchVersions };
  }

  describe("retain vs remove", () => {
    it("retains a delivered Claude Code run with the pushed commit and its fingerprint, and does not remove it", async () => {
      const created = await warmHarness();
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([
        { handle: created.jobs.handle, retention: { headSha: "b".repeat(40), fingerprint: fingerprintFor() } },
      ]);
      expect(created.jobs.removals).toBe(0);
      expect(created.events).toContain("retain");
    });

    it("fingerprints a run's services", async () => {
      const postgres = resolvedFromDefinition(
        BUILTIN_CODING_SERVICES.find((s) => s.name === "postgres" && s.version === "16")!,
      );
      const supports = (created: Awaited<ReturnType<typeof warmHarness>>) => {
        (created.jobs as { supportsServicesFor?: (provider: string) => boolean }).supportsServicesFor = () => true;
      };
      const plain = await warmHarness();
      await plain.executor.start("run-1");
      const withServices = await warmHarness({ services: [postgres] });
      supports(withServices);
      await withServices.executor.start("run-1");
      const none = await warmHarness({ services: [] });
      await none.executor.start("run-1");
      const fingerprint = (created: Awaited<ReturnType<typeof warmHarness>>) => created.fingerprints[0]?.[1];
      expect(fingerprint(plain)).toBe(fingerprintFor());
      expect(fingerprint(withServices)).toMatch(/^[0-9a-f]{64}$/);
      expect(fingerprint(withServices)).not.toBe(fingerprint(plain));
      expect(fingerprint(none)).toBe(fingerprint(plain));
    });

    it("never retains a delivered run with services (one with services never parks)", async () => {
      const postgres = resolvedFromDefinition(
        BUILTIN_CODING_SERVICES.find((s) => s.name === "postgres" && s.version === "16")!,
      );
      const created = await warmHarness({ services: [postgres] });
      (created.jobs as { supportsServicesFor?: (provider: string) => boolean }).supportsServicesFor = () => true;
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("retains a pushed branch (a local repository) too", async () => {
      const created = await warmHarness();
      created.vcs.pushBranchOnly = true;
      await created.executor.start("run-1");
      expect(created.warm!.calls.retains).toHaveLength(1);
      expect(created.warm!.calls.retains[0].retention.headSha).toBe("b".repeat(40));
      expect(created.jobs.removals).toBe(0);
    });

    it("removes a succeeded run that pushed nothing", async () => {
      const created = await warmHarness();
      created.vcs.finalizeEmpty = true;
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes a run the worker said changed nothing", async () => {
      const created = await warmHarness();
      created.jobs.result.resultArtifact = JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "no_changes",
        summary: "Nothing to do.",
        tests: [],
      });
      await created.executor.start("run-1");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes a failed job", async () => {
      const created = await warmHarness();
      created.jobs.statusValue = { state: "failed" };
      created.jobs.result = { exitCode: 1, reason: "failed", diagnostic: "coding_stream_failed" };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes a run whose push failed", async () => {
      const created = await warmHarness();
      created.vcs.onFinalize = () => {
        throw new Error("vcs_push_failed");
      };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("failed");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes a budget-stopped run, even one whose changes were pushed", async () => {
      const created = await warmHarness();
      created.jobs.result.resultArtifact = JSON.stringify({
        schemaVersion: 1,
        runId: "run-1",
        outcome: "budget_exhausted",
        summary: "Ran out.",
        tests: [],
      });
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("budget_exhausted");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes a stopped run", async () => {
      const created = await warmHarness({ status: "running", jobHandle: { backend: "fake", id: "job-1" } });
      await created.executor.stop("run-1");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes a Codex run on the same launcher", async () => {
      const created = await warmHarness({ provider: "codex", model: "gpt-5.6-luna", workerImage: null });
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes a run whose fingerprint is unknown (no system prompt hash)", async () => {
      const created = await warmHarness({ systemPromptSha256: undefined });
      await created.executor.start("run-1");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("cancels the run's session (revoking its capability and registry token) before it retains the job", async () => {
      const created = await warmHarness();
      await created.executor.start("run-1");
      expect(created.sessions.cancels).toBeGreaterThan(0);
      const cancelAt = created.events.indexOf("cancel");
      expect(cancelAt).toBeGreaterThanOrEqual(0);
      expect(cancelAt).toBeLessThan(created.events.indexOf("retain"));
    });

    it("removes, never retains, a delivered run whose session could not be cancelled (its credentials may still work)", async () => {
      const created = await warmHarness();
      created.sessions.cancelSession = async () => {
        throw new Error("proxy_unavailable");
      };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes the job when retain throws", async () => {
      const created = await warmHarness();
      created.warm!.setRetain(new Error("substrate_down"));
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toHaveLength(1);
      expect(created.jobs.removals).toBe(1);
    });

    it("does not remove again when retain declines (it removed the job itself)", async () => {
      const created = await warmHarness();
      created.warm!.setRetain(false);
      await created.executor.start("run-1");
      expect(created.warm!.calls.retains).toHaveLength(1);
      expect(created.jobs.removals).toBe(0);
    });

    it("never collects an ended run's handle on a retaining launcher's terminal cleanup", async () => {
      const created = await warmHarness({ status: "succeeded", jobHandle: { backend: "fake", id: "job-1" } });
      await created.executor.start("run-1");
      expect(created.events).not.toContain("collect");
      expect(created.jobs.removals).toBe(1);
      expect(created.jobs.materializations).toBe(0);
    });

    it("recovering an ended, retained run neither collects nor materializes it", async () => {
      const created = await warmHarness({ status: "succeeded", jobHandle: { backend: "fake", id: "job-1" } });
      await expect(created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" })).resolves.toMatchObject({
        state: "terminal",
      });
      expect(created.events).not.toContain("collect");
      expect(created.jobs.materializations).toBe(0);
    });
  });

  describe("rounds with extra repositories (always fresh)", () => {
    function folderRow(name: string, access: "read" | "write"): RunRepositorySnapshot {
      return {
        id: `row-${name}`,
        name,
        position: 1,
        access,
        asRemote: false,
        accessKnown: true,
        provider: "github",
        repository: `openai/${name}`,
        requestedRef: "main",
        resolvedSha: "a".repeat(40),
        baseRef: access === "write" ? "develop" : null,
        headRef: access === "write" ? "wardby/run-run-1" : null,
        linkId: `link-${name}`,
        linkExists: true,
        linkAuthorizedVia: "admin",
        continuesBranch: false,
        pullRequestNumber: null,
        mergeOrder: null,
        result: null,
      };
    }
    const extra = {
      repoAccess: { authorizeUse: vi.fn(async () => ({ ok: true })) } as never,
      countEntries: async () => undefined,
    };

    it("never retains a delivered round whose extras are all read-only", async () => {
      const created = await warmHarness({ repositories: [folderRow("docs", "read")] }, { extra });
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("never retains one with a writable extra", async () => {
      const created = await warmHarness({ repositories: [folderRow("tools", "write")] }, { extra });
      await created.executor.start("run-1");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.fingerprints).toEqual([]);
    });

    it("launches and probes a continuation of one without warm", async () => {
      const created = await warmHarness({ ...continuation, repositories: [folderRow("docs", "read")] }, { extra });
      created.jobs.capacity = true;
      await created.executor.start("run-1");
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
      expect(created.jobs.capacityChecks[0]).not.toHaveProperty("warm");
      expect(created.fingerprints).toEqual([]);
      expect(created.steps).toEqual([]);
    });
  });

  describe("launchers without retain (Docker, Kubernetes)", () => {
    it("removes as before, asks for no previous round, and launches and probes without warm", async () => {
      const created = await warmHarness(continuation, { warm: false });
      created.jobs.capacity = true;
      (created.store as { markQueued?: unknown }).markQueued = async () => undefined;
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.jobs.removals).toBe(1);
      expect(created.previousCalls).toEqual([]);
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
      expect(created.jobs.capacityChecks[0]).not.toHaveProperty("warm");
      expect(created.steps).toEqual([]);
      expect(created.warmStarts).toEqual([]);
      expect(created.events).toContain("collect");
    });

    it("still collects an ended run's handle on terminal cleanup", async () => {
      const created = await warmHarness(
        { status: "succeeded", jobHandle: { backend: "fake", id: "job-1" } },
        { warm: false },
      );
      await created.executor.start("run-1");
      expect(created.events).toContain("collect");
      expect(created.jobs.removals).toBe(1);
    });
  });

  describe("continuations", () => {
    it("launches a continuation with warm naming the previous round, its prepared head and the fingerprint", async () => {
      const created = await warmHarness(continuation);
      await created.executor.start("run-1");
      expect(created.previousCalls).toEqual([["run-1", "root-run"]]);
      expect(created.jobs.specs[0].warm).toEqual({
        fromRunId: "run-0",
        headSha: "a".repeat(40),
        fingerprint: fingerprintFor(),
      });
    });

    it("probes capacity with warm too, carrying the commit the previous round pushed", async () => {
      const created = await warmHarness(continuation);
      created.jobs.capacity = true;
      await created.executor.start("run-1");
      expect(created.jobs.capacityChecks).toHaveLength(1);
      expect(created.jobs.capacityChecks[0].warm).toEqual({
        fromRunId: "run-0",
        headSha: "e".repeat(40),
        fingerprint: fingerprintFor(),
      });
    });

    describe("MCP tool pins", () => {
      const PIN: McpToolPin = {
        exposedName: "docs__search",
        toolName: "search",
        serverId: "server-1",
        serverName: "docs",
        definition: { description: "Search docs", inputSchema: { type: "object" } },
      };
      const PINNED = fingerprintFor({ mcpTools: [{ serverId: "server-1", exposedName: "docs__search" }] });

      it("puts the run's MCP pins in the launch fingerprint", async () => {
        const created = await warmHarness(continuation, { extra: { mcpToolPins: async () => [PIN] } });
        await created.executor.start("run-1");
        expect(created.jobs.specs[0].warm?.fingerprint).toBe(PINNED);
        expect(created.fingerprints[0][1]).toBe(PINNED);
        expect(PINNED).not.toBe(fingerprintFor());
      });

      it("takes the fingerprint's pins and the spec's mcpTools from the same list", async () => {
        const pinned = await warmHarness(continuation, { extra: { mcpToolPins: async () => [PIN] } });
        await pinned.executor.start("run-1");
        expect(pinned.jobs.specs[0].mcpTools).toBe(true);
        expect(pinned.jobs.specs[0].warm?.fingerprint).toBe(PINNED);
        const none = await warmHarness(continuation, { extra: { mcpToolPins: async () => [] } });
        await none.executor.start("run-1");
        expect(none.jobs.specs[0].mcpTools).toBeUndefined();
        expect(none.jobs.specs[0].warm?.fingerprint).toBe(fingerprintFor());
      });

      it("the capacity probe still names the round it continues", async () => {
        const created = await warmHarness(continuation, { extra: { mcpToolPins: async () => [PIN] } });
        created.jobs.capacity = true;
        await created.executor.start("run-1");
        expect(created.jobs.capacityChecks[0].warm?.fromRunId).toBe("run-0");
      });
    });

    it("probes without warm when the previous round pushed nothing", async () => {
      const created = await warmHarness(continuation, { previous: { runId: "run-0", commitSha: null } });
      created.jobs.capacity = true;
      await created.executor.start("run-1");
      expect(created.jobs.capacityChecks[0]).not.toHaveProperty("warm");
      expect(created.jobs.specs[0].warm).toMatchObject({ fromRunId: "run-0", headSha: "a".repeat(40) });
    });

    it("sets no warm on a run that continues nothing", async () => {
      const created = await warmHarness();
      created.jobs.capacity = true;
      await created.executor.start("run-1");
      expect(created.previousCalls).toEqual([]);
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
      expect(created.jobs.capacityChecks[0]).not.toHaveProperty("warm");
      expect(created.warm!.calls.outcomes).toEqual([]);
      expect(created.steps).toEqual([]);
      expect(created.warmStarts).toEqual([]);
    });

    it("sets no warm when there is no previous round", async () => {
      const created = await warmHarness(continuation, { previous: null });
      await created.executor.start("run-1");
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
      expect(created.steps).toEqual([]);
    });

    it("sets no warm when prepare merged the target branch into the workspace", async () => {
      const created = await warmHarness(continuation);
      created.vcs.targetMerge = { ref: "main", targetCommit: "f".repeat(40), conflictedPaths: [] };
      await created.executor.start("run-1");
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
    });

    it("sets no warm for a Codex continuation", async () => {
      const created = await warmHarness({
        ...continuation,
        provider: "codex",
        model: "gpt-5.6-luna",
        workerImage: null,
      });
      await created.executor.start("run-1");
      expect(created.previousCalls).toEqual([]);
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
    });

    it("starts fresh (no warm) when the previous round cannot be read", async () => {
      const created = await warmHarness(continuation);
      (created.store as { previousRound?: unknown }).previousRound = async () => {
        throw new Error(`db down ${FAKE_CAPABILITY}`);
      };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
      expect(JSON.stringify(logged)).not.toContain(FAKE_CAPABILITY);
    });

    it("a changed model changes the continuation's fingerprint", async () => {
      const created = await warmHarness({ ...continuation, model: "claude-opus-5" });
      await created.executor.start("run-1");
      expect(created.jobs.specs[0].warm?.fingerprint).toBe(fingerprintFor({ model: "claude-opus-5" }));
      expect(created.jobs.specs[0].warm?.fingerprint).not.toBe(fingerprintFor());
    });

    it("writes the resumed step line and records warmStart true", async () => {
      const created = await warmHarness(continuation);
      await created.executor.start("run-1");
      expect(created.warm!.calls.outcomes).toEqual([created.jobs.handle]);
      expect(created.warmStarts).toEqual([["run-1", true]]);
      expect(created.steps).toEqual([
        {
          runId: "run-1",
          batch: {
            steps: [
              {
                kind: "said",
                callId: "said:wardby-warm-start",
                text: "Resumed the previous round's workspace and session",
                truncated: false,
              },
            ],
            results: [],
          },
        },
      ]);
    });

    it.each([
      ["branch_moved", "Started a fresh workspace: the branch changed since the previous round"],
      ["capacity", "Started a fresh workspace: there was no room to resume the previous round"],
      ["not_parked", "Started a fresh workspace: the previous round was not kept"],
    ] as const)("writes the fresh-workspace step line for %s and records warmStart false", async (reason, line) => {
      const created = await warmHarness(continuation);
      created.warm!.setOutcome({ adopted: false, reason });
      await created.executor.start("run-1");
      expect(created.warmStarts).toEqual([["run-1", false]]);
      expect(created.steps.map((s) => s.batch.steps[0])).toEqual([
        { kind: "said", callId: "said:wardby-warm-start", text: line, truncated: false },
      ]);
    });

    it("writes nothing when the launcher reports no outcome, or fails to", async () => {
      for (const outcome of [undefined, new Error(`boom ${FAKE_CAPABILITY}`)]) {
        const created = await warmHarness(continuation);
        created.warm!.setOutcome(outcome);
        await created.executor.start("run-1");
        expect(created.store.run.status).toBe("succeeded");
        expect(created.steps).toEqual([]);
        expect(created.warmStarts).toEqual([]);
      }
      expect(JSON.stringify(logged)).not.toContain(FAKE_CAPABILITY);
    });

    it("still delivers the run when recording warmStart or the step fails", async () => {
      const created = await warmHarness(continuation, {});
      (created.store as { recordWarmStart?: unknown }).recordWarmStart = async () => {
        throw new Error("db down");
      };
      (created.executor as unknown as { options: { runSteps: unknown } }).options.runSteps = {
        record: async () => {
          throw new Error("writer down");
        },
      };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
    });

    it("keeps secret values out of the step line, warmStart and the logs", async () => {
      const created = await warmHarness(continuation);
      created.warm!.setOutcome({ adopted: false, reason: "fingerprint_changed" });
      await created.executor.start("run-1");
      const published = JSON.stringify({ steps: created.steps, warmStarts: created.warmStarts, logged });
      expect(published).not.toContain(FAKE_CAPABILITY);
      expect(published).not.toContain(PROMPT_SHA);
      expect(published).not.toContain(created.jobs.specs[0].warm!.fingerprint);
    });
  });

  describe("warm rounds off on a retaining launcher (Substrate without SUBSTRATE_WARM_ROUNDS)", () => {
    it("takes the plain path: no previous round, no warm on the launch or the probe, removed at the end", async () => {
      const created = await warmHarness(continuation, { warmOff: true });
      created.jobs.capacity = true;
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.previousCalls).toEqual([]);
      expect(created.jobs.specs[0]).not.toHaveProperty("warm");
      expect(created.jobs.capacityChecks[0]).not.toHaveProperty("warm");
      expect(created.warm!.calls.outcomes).toEqual([]);
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.fingerprints).toEqual([]);
      expect(created.steps).toEqual([]);
      expect(created.warmStarts).toEqual([]);
      expect(created.jobs.removals).toBe(1);
      expect(created.events).toContain("collect");
      expect(created.events).not.toContain("retain");
    });

    it("still collects an ended run's handle on terminal cleanup, then removes it", async () => {
      const created = await warmHarness(
        { status: "succeeded", jobHandle: { backend: "fake", id: "job-1" } },
        { warmOff: true },
      );
      await created.executor.start("run-1");
      expect(created.events).toContain("collect");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("recovering a finished continuation removes it and reports no warm outcome", async () => {
      const created = await warmHarness(
        { ...continuation, status: "running", jobHandle: { backend: "fake", id: "job-1" }, warmStart: null },
        { warmOff: true },
      );
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warm!.calls.outcomes).toEqual([]);
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("removes no parks", async () => {
      const created = await warmHarness({}, { warmOff: true });
      await expect(created.executor.removeRetainedRounds("agent-1")).resolves.toBe(0);
      expect(created.warm!.calls.removedFor).toEqual([]);
    });
  });

  describe("secrets changed between rounds", () => {
    const OLD_VALUE = "sk-fake-old-secret-value-000001";
    const NEW_VALUE = "sk-fake-new-secret-value-000002";
    const V1: WarmSecretVersion = { id: "secret-1", name: "API_KEY", updatedAt: "2026-11-14T10:00:00.000Z" };
    const V2: WarmSecretVersion = { ...V1, updatedAt: "2026-11-14T11:00:00.000Z" };

    /**
     * Round 2 of a chain whose round 1 was retained under `retained`. The fake launcher adopts only
     * when the fingerprints match, as Substrate does; an adopted round's session (and so its
     * transcript) still holds round 1's raw tool output with the value round 1 saw, a cold one only
     * its own. The recorder redacts against the values current now, as RunTranscriptRecorder does.
     */
    async function secondRound(secretVersions: WarmSecretVersion[], retained: string) {
      const storedTranscripts: string[] = [];
      const next = await warmHarness(
        { ...continuation, sessionResume: true, secretVersions },
        {
          extra: {
            transcripts: {
              record: async (input) => {
                const text = (await input.read(1 << 20)) ?? "";
                storedTranscripts.push(text.split(NEW_VALUE).join("[REDACTED]"));
                return "stored";
              },
            },
          },
        },
      );
      let adopted = false;
      next.jobs.onLaunch = () => {
        adopted = next.jobs.lastSpec?.warm?.fingerprint === retained;
        next.warm!.setOutcome(adopted ? { adopted: true } : { adopted: false, reason: "fingerprint_changed" });
      };
      next.jobs.readTranscript = async () =>
        adopted ? `round 1 tool output: ${OLD_VALUE}\nround 2: ${NEW_VALUE}` : `round 2: ${NEW_VALUE}`;
      await next.executor.start("run-1");
      return { next, storedTranscripts };
    }

    it("a secret rotated between rounds starts the next round fresh, and its transcript never holds the old value", async () => {
      const first = await warmHarness({ secretVersions: [V1] });
      await first.executor.start("run-1");
      const retained = first.warm!.calls.retains[0].retention.fingerprint;
      expect(retained).toBe(fingerprintFor({ secrets: [V1] }));

      const { next, storedTranscripts } = await secondRound([V2], retained);
      expect(next.jobs.specs[0].warm?.fingerprint).toBe(fingerprintFor({ secrets: [V2] }));
      expect(next.warmStarts).toEqual([["run-1", false]]);
      expect(next.steps.map((step) => step.batch.steps[0].text)).toEqual([
        "Started a fresh workspace: the agent's settings changed since the previous round",
      ]);
      expect(storedTranscripts).toHaveLength(1);
      expect(storedTranscripts.join("")).not.toContain(OLD_VALUE);
      expect(storedTranscripts.join("")).not.toContain(NEW_VALUE);
    });

    it("a secret detached between rounds starts the next round fresh too", async () => {
      const first = await warmHarness({ secretVersions: [V1] });
      await first.executor.start("run-1");
      const { next, storedTranscripts } = await secondRound([], first.warm!.calls.retains[0].retention.fingerprint);
      expect(next.warmStarts).toEqual([["run-1", false]]);
      expect(storedTranscripts.join("")).not.toContain(OLD_VALUE);
    });

    it("unchanged secrets still resume", async () => {
      const first = await warmHarness({ secretVersions: [V1] });
      await first.executor.start("run-1");
      const { next } = await secondRound([V1], first.warm!.calls.retains[0].retention.fingerprint);
      expect(next.warmStarts).toEqual([["run-1", true]]);
    });

    it("a run whose secrets could not be read is never retained and never resumes", async () => {
      const created = await warmHarness({ secretVersions: undefined });
      await created.executor.start("run-1");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.fingerprints).toEqual([]);
      const next = await warmHarness({ ...continuation, secretVersions: undefined });
      await next.executor.start("run-1");
      expect(next.jobs.specs[0]).not.toHaveProperty("warm");
    });

    it("keeps secret versions and values out of the step lines and the logs", async () => {
      const first = await warmHarness({ secretVersions: [V1] });
      await first.executor.start("run-1");
      const { next } = await secondRound([V2], first.warm!.calls.retains[0].retention.fingerprint);
      const published = JSON.stringify({ steps: next.steps, logged });
      for (const text of [OLD_VALUE, NEW_VALUE, V1.updatedAt, V2.updatedAt]) expect(published).not.toContain(text);
    });
  });

  describe("a secret rotated while an adopted round runs", () => {
    const S1 = "sk-fake-rotated-secret-value-000001";
    const S2 = "sk-fake-rotated-secret-value-000002";
    const V1: WarmSecretVersion = { id: "secret-1", name: "API_KEY", updatedAt: "2026-11-14T10:00:00.000Z" };
    const V2: WarmSecretVersion = { ...V1, updatedAt: "2026-11-14T10:30:00.000Z" };
    const FIXTURE = readFileSync(
      new URL("../../coding/transcript/fixtures/claude-session.jsonl", import.meta.url),
      "utf8",
    );

    /** A worker transcript whose tool output holds `text` (round 1's raw output, resumed). */
    function workerTranscript(text: string): string {
      const sanitized = sanitizeClaudeTranscript(FIXTURE)!;
      const lines = sanitized.lines.map((line) => {
        const record = JSON.parse(line) as { message?: { content?: unknown } };
        const content = record.message?.content;
        if (Array.isArray(content)) {
          for (const block of content as Array<Record<string, unknown>>) {
            if (block.type === "tool_result") block.content = text;
          }
        }
        return JSON.stringify(record);
      });
      return formatTranscriptFile(
        {
          type: "wardby-transcript",
          version: 1,
          provider: "claude-code",
          sessionId: sanitized.sessionId,
          status: "ok",
        },
        lines,
      );
    }

    /**
     * Round 2 adopting round 1's kept session, with a real RunTranscriptRecorder whose secret values
     * and versions are the vault's current ones. `rotate` rotates S1 to S2 once the round launched.
     */
    async function adoptedRound(rotate: boolean) {
      const dir = await mkdtemp(join(tmpdir(), "warm-rotate-"));
      const rows = new Map<string, Record<string, unknown>>();
      const vault = { value: S1, version: V1 };
      const db = {
        runTranscript: {
          upsert: async (args: { where: { runId: string }; create: Record<string, unknown> }) => {
            rows.set(args.where.runId, args.create);
            return args.create;
          },
          findMany: async () => [],
          deleteMany: async () => ({ count: 0 }),
        },
      } as unknown as RunTranscriptRecorderDeps["db"];
      const recorder = new RunTranscriptRecorder({
        db,
        blobs: new LocalBlobStore(dir),
        secretValues: async () => [vault.value],
        secretVersions: async () => [vault.version],
        retentionDays: 30,
        maxBytes: 10 * 1024 * 1024,
      });
      const first = await warmHarness({ secretVersions: [V1] });
      await first.executor.start("run-1");
      const retained = first.warm!.calls.retains[0].retention.fingerprint;
      const next = await warmHarness(
        { ...continuation, sessionResume: true, secretVersions: [V1] },
        { extra: { transcripts: recorder } },
      );
      next.jobs.onLaunch = () => {
        expect(next.jobs.lastSpec?.warm?.fingerprint).toBe(retained);
        next.warm!.setOutcome({ adopted: true });
        if (rotate) {
          vault.value = S2;
          vault.version = V2;
          next.store.run.secretVersions = [V2];
        }
      };
      // The resumed session still holds round 1's raw tool output, with the value it saw (S1).
      next.jobs.readTranscript = async () => workerTranscript(`round 1 tool output: ${S1}`);
      await next.executor.start("run-1");
      const stored = await readFile(join(dir, transcriptBlobKey("run-1"))).catch(() => undefined);
      return { next, rows, stored, dir };
    }

    it("stores no transcript, and neither value appears anywhere", async () => {
      const { next, rows, stored, dir } = await adoptedRound(true);
      try {
        expect(next.warmStarts).toEqual([["run-1", true]]);
        expect(next.launchVersions).toEqual([["run-1", [V1]]]);
        expect(stored).toBeUndefined();
        expect(rows.get("run-1")).toMatchObject({ status: "not_captured", reason: "secrets_changed", blobKey: null });
        const published = JSON.stringify({ rows: [...rows.values()], steps: next.steps, logged, run: next.store.run });
        for (const value of [S1, S2]) expect(published).not.toContain(value);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("without a rotation, the adopted round's transcript is stored with the value redacted", async () => {
      const { rows, stored, dir } = await adoptedRound(false);
      try {
        expect(rows.get("run-1")).toMatchObject({ status: "stored" });
        expect(stored).toBeDefined();
        const { gunzipSync } = await import("node:zlib");
        const text = gunzipSync(stored!).toString("utf8");
        expect(text).toContain("round 1 tool output: [REDACTED]");
        expect(text).not.toContain(S1);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });

    it("records no launch versions for a run without session resume", async () => {
      const created = await warmHarness({ secretVersions: [V1] });
      await created.executor.start("run-1");
      expect(created.launchVersions).toEqual([]);
    });
  });

  describe("rounds with git history (always fresh)", () => {
    it.each([
      ["a depth", { gitHistoryDepth: 20 }],
      ["full history", { gitHistoryFull: true }],
    ] as const)("never retains a delivered round with %s", async (_label, history) => {
      const created = await warmHarness(history);
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("never retains one recovered with a fingerprint recorded at launch", async () => {
      const created = await warmHarness({
        gitHistoryDepth: 20,
        status: "running",
        jobHandle: { backend: "fake", id: "job-1" },
        proxySessionId: "session-1",
        warmFingerprint: fingerprintFor(),
      });
      const executor = created.executor as unknown as {
        preflight(run: ContainerRunSnapshot, options: { launched: boolean }): VcsPrepareInput;
      };
      await created.vcs.prepareWorkspace(executor.preflight(created.store.run, { launched: true }));
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
    });

    it("launches and probes a continuation of one without warm", async () => {
      for (const history of [{ gitHistoryDepth: 5 }, { gitHistoryFull: true }]) {
        const created = await warmHarness({ ...continuation, ...history });
        created.jobs.capacity = true;
        await created.executor.start("run-1");
        expect(created.jobs.specs[0]).not.toHaveProperty("warm");
        expect(created.jobs.capacityChecks[0]).not.toHaveProperty("warm");
        expect(created.fingerprints).toEqual([]);
        expect(created.steps).toEqual([]);
      }
    });
  });

  describe("the launch fingerprint", () => {
    const EDITED_SHA = systemPromptSha256("You fix bugs, carefully.");
    /** The workspace the process that launched the run prepared (a recovered run finishes in it). */
    const preparedBefore = (created: Awaited<ReturnType<typeof warmHarness>>) => {
      const executor = created.executor as unknown as {
        preflight(run: ContainerRunSnapshot, options: { launched: boolean }): VcsPrepareInput;
      };
      return created.vcs.prepareWorkspace(executor.preflight(created.store.run, { launched: true }));
    };

    it("is computed at launch and recorded; a prompt edited mid-run is retained under the old value", async () => {
      const created = await warmHarness();
      let polls = 0;
      created.jobs.status = async () => {
        polls += 1;
        if (polls === 1) {
          // The agent's prompt is edited while the round runs: every later load sees the new hash.
          created.store.run.systemPromptSha256 = EDITED_SHA;
          return { state: "running" };
        }
        return { state: "succeeded" };
      };
      await created.executor.start("run-1");
      expect(polls).toBeGreaterThan(1);
      expect(created.store.run.status).toBe("succeeded");
      expect(created.fingerprints).toEqual([["run-1", fingerprintFor()]]);
      expect(created.warm!.calls.retains.map((r) => r.retention.fingerprint)).toEqual([fingerprintFor()]);

      // The next round runs with the new prompt: its fingerprint differs from the retained one, so the
      // launcher starts it cold for fingerprint_changed.
      const retained = created.warm!.calls.retains[0].retention.fingerprint;
      const next = await warmHarness({ ...continuation, systemPromptSha256: EDITED_SHA });
      next.jobs.onLaunch = () => {
        const asked = next.jobs.lastSpec?.warm?.fingerprint;
        next.warm!.setOutcome(
          asked === retained ? { adopted: true } : { adopted: false, reason: "fingerprint_changed" },
        );
      };
      await next.executor.start("run-1");
      expect(next.jobs.specs[0].warm?.fingerprint).toBe(fingerprintFor({ systemPromptSha256: EDITED_SHA }));
      expect(next.jobs.specs[0].warm?.fingerprint).not.toBe(retained);
      expect(next.warmStarts).toEqual([["run-1", false]]);
      expect(next.steps.map((step) => step.batch.steps[0].text)).toEqual([
        "Started a fresh workspace: the agent's settings changed since the previous round",
      ]);
    });

    it("a recovered run is retained under the fingerprint recorded at launch, not one computed now", async () => {
      const created = await warmHarness({
        status: "running",
        jobHandle: { backend: "fake", id: "job-1" },
        proxySessionId: "session-1",
        systemPromptSha256: EDITED_SHA,
        warmFingerprint: fingerprintFor(),
      });
      await preparedBefore(created);
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains.map((r) => r.retention.fingerprint)).toEqual([fingerprintFor()]);
    });

    it("a recovered run with no recorded launch fingerprint is removed, not retained", async () => {
      const created = await warmHarness({
        status: "running",
        jobHandle: { backend: "fake", id: "job-1" },
        proxySessionId: "session-1",
      });
      await preparedBefore(created);
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains).toEqual([]);
      expect(created.jobs.removals).toBe(1);
    });

    it("a failed fingerprint write does not fail the launch", async () => {
      const created = await warmHarness();
      (created.store as { recordWarmFingerprint?: unknown }).recordWarmFingerprint = async () => {
        throw new Error("db down");
      };
      await created.executor.start("run-1");
      expect(created.store.run.status).toBe("succeeded");
      expect(created.warm!.calls.retains.map((r) => r.retention.fingerprint)).toEqual([fingerprintFor()]);
    });
  });

  describe("warm outcome on recover", () => {
    const launched = { ...continuation, status: "running", jobHandle: { backend: "fake", id: "job-1" } } as const;

    it("reports the outcome a continuation never recorded (its launcher died first)", async () => {
      for (const state of ["running", "succeeded"] as const) {
        const created = await warmHarness({ ...launched, warmStart: null });
        created.jobs.statusValue = { state };
        await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
        expect(created.warm!.calls.outcomes).toEqual([created.jobs.handle]);
        expect(created.warmStarts).toEqual([["run-1", true]]);
        expect(created.steps.map((step) => step.batch.steps[0])).toEqual([
          {
            kind: "said",
            callId: "said:wardby-warm-start",
            text: "Resumed the previous round's workspace and session",
            truncated: false,
          },
        ]);
      }
    });

    it("does not report again once warmStart is recorded", async () => {
      const created = await warmHarness({ ...launched, warmStart: false });
      created.jobs.statusValue = { state: "running" };
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warm!.calls.outcomes).toEqual([]);
      expect(created.steps).toEqual([]);
    });

    it("records a cold continuation with no round to follow as not resumed, once, so recover stops asking", async () => {
      const created = await warmHarness({ ...launched, warmStart: null });
      created.jobs.statusValue = { state: "running" };
      created.warm!.setOutcome(undefined);
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warmStarts).toEqual([["run-1", false]]);
      // No step line: nothing was attempted.
      expect(created.steps).toEqual([]);
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warm!.calls.outcomes).toEqual([created.jobs.handle]);
      expect(created.warmStarts).toEqual([["run-1", false]]);
    });

    it("records a cold outcome whose reason has no wording as not resumed, once, with no step line", async () => {
      const created = await warmHarness({ ...launched, warmStart: null });
      created.jobs.statusValue = { state: "running" };
      created.warm!.setOutcome({ adopted: false, reason: "a_reason_outside_the_list" } as unknown as WarmOutcome);
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warm!.calls.outcomes).toEqual([created.jobs.handle]);
      expect(created.warmStarts).toEqual([["run-1", false]]);
      expect(created.steps).toEqual([]);
    });

    it("asks again on the next pass when the warm outcome could not be read", async () => {
      const created = await warmHarness({ ...launched, warmStart: null });
      created.jobs.statusValue = { state: "running" };
      created.warm!.setOutcome(new Error("substrate_down"));
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warmStarts).toEqual([]);
      created.warm!.setOutcome({ adopted: true });
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warmStarts).toEqual([["run-1", true]]);
    });

    it("asks nothing for a run that continues nothing", async () => {
      const created = await warmHarness({ status: "running", jobHandle: { backend: "fake", id: "job-1" } });
      created.jobs.statusValue = { state: "running" };
      await created.executor.recover({ runId: "run-1", backend: "fake", id: "job-1" });
      expect(created.warm!.calls.outcomes).toEqual([]);
    });
  });

  describe("reading the previous round", () => {
    it("is not read for a run another process is provisioning", async () => {
      const created = await warmHarness({ ...continuation, provisioningClaim: "claim-other" });
      created.jobs.capacity = true;
      await created.executor.start("run-1");
      expect(created.previousCalls).toEqual([]);
      expect(created.jobs.capacityChecks).toEqual([]);
    });

    it("is not read when no probe needs it and every slot is taken", async () => {
      const created = await warmHarness(continuation);
      (created.jobs as { hasCapacityFor?: unknown }).hasCapacityFor = undefined;
      created.store.slotsFull = true;
      await created.executor.start("run-1");
      expect(created.jobs.launches).toBe(0);
      expect(created.previousCalls).toEqual([]);
    });

    it("is read once for the probe and the launch together", async () => {
      const created = await warmHarness(continuation);
      created.jobs.capacity = true;
      await created.executor.start("run-1");
      expect(created.previousCalls).toEqual([["run-1", "root-run"]]);
      expect(created.jobs.capacityChecks[0].warm?.fromRunId).toBe("run-0");
      expect(created.jobs.specs[0].warm?.fromRunId).toBe("run-0");
    });
  });

  describe("removeRetainedRounds", () => {
    it("asks the launcher to remove the agent's parks", async () => {
      const created = await warmHarness();
      await expect(created.executor.removeRetainedRounds("agent-1")).resolves.toBe(2);
      expect(created.warm!.calls.removedFor).toEqual([{ agentId: "agent-1" }]);
    });

    it("is 0 on a launcher without removeParked, and never throws", async () => {
      const plain = await warmHarness({}, { warm: false });
      await expect(plain.executor.removeRetainedRounds("agent-1")).resolves.toBe(0);
      const failing = await warmHarness();
      (failing.jobs as { removeParked?: unknown }).removeParked = async () => {
        throw new Error("substrate_down");
      };
      await expect(failing.executor.removeRetainedRounds("agent-1")).resolves.toBe(0);
    });
  });
});
