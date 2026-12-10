/**
 * Provider selection from the environment.
 *
 * Which adapter backs each seam is pure configuration — swapping the default
 * (portable) deployment for a native cloud deployment is a config change, not a
 * code change. The `assembleProviders` factory (which constructs the concrete
 * adapters) is added once the adapters exist.
 */
import { isIP } from "node:net";
import { MAX_RUN_REPOSITORIES_IN_INPUT } from "../coding/protocol.js";
import {
  GVISOR_RUNTIME_CLASS,
  KUBERNETES_PLATFORMS,
  platformProfile,
  type KubernetesPlatform,
} from "../providers/jobs/kubernetes-platform.js";
import { NATIVE_GATEWAY_DENY_PORT } from "../native-worker/docker-isolation.js";
import { SUBSTRATE_NATIVE_GOLDEN_WAIT_MAX_SEC } from "../native-worker/substrate-canary-store.js";
import { CODING_PROXY_PORT } from "../providers/jobs/docker-isolation.js";
import type { BlobStoreConfig } from "../providers/storage/index.js";
import {
  DEFAULT_CLAUDE_COMMAND_TIMEOUT_MS,
  MAX_CLAUDE_COMMAND_TIMEOUT_MS,
  MIN_CLAUDE_COMMAND_TIMEOUT_MS,
  type ClaudeCommandTimeouts,
} from "../coding/command-timeouts.js";
import { loadMobileConfig, type MobileConfig } from "./mobile.js";
import { testSimulatorBase } from "./test-simulators.js";

export type JobLauncherKind = "local" | "docker" | "kubernetes" | "substrate";
export type EmailProviderKind = "smtp" | "ses";
export type SecretCipherKind = "app-key" | "kms";
export type AuthProviderKind = "delegating" | "self-hosted";
export type BlobStoreKind = "local" | "gcs" | "s3";
const BLOB_STORE_KINDS: readonly BlobStoreKind[] = ["local", "gcs", "s3"];
export type ExecutorKind = "in-process" | "dbos";
export type DatastoreKind = "postgres";
export type EngineKind = "native" | "langgraph";
export type VcsProviderKind = "github";

export interface ProviderConfig {
  jobs: JobLauncherKind;
  email: EmailProviderKind;
  secrets: SecretCipherKind;
  auth: AuthProviderKind;
  /** Unset BLOB_STORE means no blob store is configured. */
  storage: BlobStoreKind | undefined;
  executor: ExecutorKind;
  datastore: DatastoreKind;
  engine: EngineKind;
  vcs: VcsProviderKind;
}

function loadBlobStoreKind(env: NodeJS.ProcessEnv): BlobStoreKind | undefined {
  const value = env.BLOB_STORE?.trim();
  if (value === undefined || value === "") return undefined;
  if (!(BLOB_STORE_KINDS as readonly string[]).includes(value)) {
    throw new Error(`BLOB_STORE must be one of ${BLOB_STORE_KINDS.join(", ")} (got "${value}").`);
  }
  return value as BlobStoreKind;
}

/** Blob store settings from the environment; undefined when BLOB_STORE is unset (no blob store). */
export function loadBlobStoreConfig(env: NodeJS.ProcessEnv = process.env): BlobStoreConfig | undefined {
  const kind = loadBlobStoreKind(env);
  if (kind === undefined) return undefined;
  if (kind === "local") {
    const localDir = env.BLOB_STORE_LOCAL_DIR?.trim();
    if (!localDir) throw new Error("BLOB_STORE_LOCAL_DIR is required when BLOB_STORE=local.");
    return { kind, localDir };
  }
  if (kind === "gcs") {
    const bucket = env.BLOB_STORE_GCS_BUCKET?.trim();
    if (!bucket) throw new Error("BLOB_STORE_GCS_BUCKET is required when BLOB_STORE=gcs.");
    return { kind, bucket };
  }
  const bucket = env.BLOB_STORE_S3_BUCKET?.trim();
  if (!bucket) throw new Error("BLOB_STORE_S3_BUCKET is required when BLOB_STORE=s3.");
  const region = env.BLOB_STORE_S3_REGION?.trim();
  if (!region) throw new Error("BLOB_STORE_S3_REGION is required when BLOB_STORE=s3.");
  const endpoint = env.BLOB_STORE_S3_ENDPOINT?.trim();
  return { kind, bucket, region, ...(endpoint ? { endpoint } : {}) };
}

/** Read provider selection from environment variables, defaulting to portable. */
export function loadProviderConfig(env: NodeJS.ProcessEnv = process.env): ProviderConfig {
  return {
    jobs: (env.JOB_LAUNCHER as JobLauncherKind) ?? "local",
    email: (env.EMAIL_PROVIDER as EmailProviderKind) ?? "smtp",
    secrets: (env.SECRET_CIPHER as SecretCipherKind) ?? "app-key",
    auth: (env.AUTH_PROVIDER as AuthProviderKind) ?? "delegating",
    storage: loadBlobStoreKind(env),
    executor: (env.EXECUTOR as ExecutorKind) ?? "in-process",
    datastore: (env.DATASTORE as DatastoreKind) ?? "postgres",
    engine: (env.ENGINE as EngineKind) ?? "native",
    vcs: (env.VCS_PROVIDER as VcsProviderKind) ?? "github",
  };
}

export interface GitHubVcsConfig {
  appId?: string;
  privateKey?: string;
  workRoot?: string;
  apiVersion?: string;
  maxChangedFiles?: number;
  maxDiffBytes?: number;
}

function optionalPositiveInteger(value: string | undefined, name: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer.`);
  return parsed;
}

/** Trusted roots for `local:` repositories (LOCAL_REPO_ROOTS, path-delimiter separated); unset = local repositories disabled. */
export { loadLocalRepoRoots } from "../coding/local-repo.js";

export function loadGitHubVcsConfig(env: NodeJS.ProcessEnv = process.env): GitHubVcsConfig {
  return {
    appId: env.GITHUB_APP_ID,
    privateKey: env.GITHUB_APP_PRIVATE_KEY,
    workRoot: env.VCS_WORK_ROOT,
    apiVersion: env.GITHUB_API_VERSION,
    maxChangedFiles: optionalPositiveInteger(env.VCS_MAX_CHANGED_FILES, "VCS_MAX_CHANGED_FILES"),
    maxDiffBytes: optionalPositiveInteger(env.VCS_MAX_DIFF_BYTES, "VCS_MAX_DIFF_BYTES"),
  };
}

/**
 * GitHub App webhook settings for the code-review host ingress; unset = ingress disabled.
 * `mentionExplanations` (WARDBY_MENTION_EXPLANATIONS, default true): false = a mention that
 * starts nothing gets no reply saying why.
 */
export function loadGitHubEventConfig(env: NodeJS.ProcessEnv = process.env): {
  webhookSecret?: string;
  mentionExplanations: boolean;
} {
  const secret = env.GITHUB_APP_WEBHOOK_SECRET?.trim();
  if (secret !== undefined && secret !== "" && secret.length < 20) {
    throw new Error("GITHUB_APP_WEBHOOK_SECRET must be at least 20 characters.");
  }
  const explanations = env.WARDBY_MENTION_EXPLANATIONS?.trim() ?? "";
  if (explanations !== "" && explanations !== "true" && explanations !== "false") {
    throw new Error("WARDBY_MENTION_EXPLANATIONS must be true or false.");
  }
  return { webhookSecret: secret || undefined, mentionExplanations: explanations !== "false" };
}

/**
 * The GitHub App's OAuth client credentials, for linking a principal's GitHub
 * identity (link_host_account). Unset = linking is disabled; repository
 * authorization is still enforced (only admin approvals and existing
 * authorizations then work).
 */
export function loadGitHubUserAuthConfig(env: NodeJS.ProcessEnv = process.env): {
  clientId?: string;
  clientSecret?: string;
} {
  const clientId = env.GITHUB_APP_CLIENT_ID?.trim() || undefined;
  const clientSecret = env.GITHUB_APP_CLIENT_SECRET?.trim() || undefined;
  if (Boolean(clientId) !== Boolean(clientSecret)) {
    throw new Error("Set both GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET, or neither.");
  }
  if (clientId !== undefined && !/^[A-Za-z0-9.]{1,64}$/.test(clientId)) {
    throw new Error("GITHUB_APP_CLIENT_ID is not a valid GitHub App client ID.");
  }
  return { clientId, clientSecret };
}

export interface JiraConfig {
  /** The site people browse, e.g. https://your-site.atlassian.net — used for issue links. A bare https origin. */
  siteUrl: string;
  /** Where REST calls go: always https://api.atlassian.com/ex/jira/<cloudId>, the only base a service-account token works against. */
  apiBaseUrl: string;
  /** A service account's API token, sent as a Bearer token. Personal (Basic email:token) auth is not supported. */
  auth: { kind: "bearer"; token: string };
  webhookSecret: string;
  /** Optional, for expiry warnings; Atlassian API tokens last at most a year. */
  tokenExpiresAt?: Date;
  /** Company-managed sites still on the legacy Epic Link field: its id (customfield_N). Optional. */
  epicLinkField?: string;
}

const JIRA_GATEWAY = /^https:\/\/api\.atlassian\.com\/ex\/jira\/[0-9a-f-]{36}$/i;

function httpsOrigin(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a valid URL.`);
  }
  if (url.protocol !== "https:") throw new Error(`${name} must be an https URL.`);
  return value.replace(/\/+$/, "");
}

/**
 * Jira Cloud issue-tracker settings (docs/jira-agents.md). Unset = Jira is
 * disabled. wardby acts in Jira only as an Atlassian service account, so
 * everything an agent does is attributed to that account: the token is sent
 * as a Bearer token and REST calls go through the api.atlassian.com gateway
 * (WARDBY_JIRA_API_BASE_URL, required). Personal tokens (Basic email:token)
 * are rejected.
 */
export function loadJiraConfig(env: NodeJS.ProcessEnv = process.env): JiraConfig | null {
  const site = env.WARDBY_JIRA_SITE_URL?.trim();
  const token = env.WARDBY_JIRA_API_TOKEN?.trim();
  const secret = env.WARDBY_JIRA_WEBHOOK_SECRET?.trim();
  const base = env.WARDBY_JIRA_API_BASE_URL?.trim();
  const expires = env.WARDBY_JIRA_API_TOKEN_EXPIRES_AT?.trim() || undefined;
  if (env.WARDBY_JIRA_API_EMAIL?.trim()) {
    throw new Error(
      "WARDBY_JIRA_API_EMAIL is no longer supported: personal (Basic email:token) Jira tokens are not accepted. " +
        "Use an Atlassian service account's API token with WARDBY_JIRA_API_BASE_URL=https://api.atlassian.com/ex/jira/<cloudId>.",
    );
  }
  if (!site && !token && !secret && !base) return null;
  if (!site || !token || !secret || !base) {
    throw new Error(
      "Set WARDBY_JIRA_SITE_URL, WARDBY_JIRA_API_BASE_URL, WARDBY_JIRA_API_TOKEN and WARDBY_JIRA_WEBHOOK_SECRET together, or none of them.",
    );
  }
  if (secret.length < 20) throw new Error("WARDBY_JIRA_WEBHOOK_SECRET must be at least 20 characters.");
  const siteUrl = httpsOrigin(site, "WARDBY_JIRA_SITE_URL");
  const siteParsed = new URL(siteUrl);
  if (
    siteParsed.pathname !== "/" ||
    siteParsed.search ||
    siteParsed.hash ||
    siteParsed.username ||
    siteParsed.password
  ) {
    throw new Error("WARDBY_JIRA_SITE_URL must be a bare https origin such as https://your-site.atlassian.net.");
  }
  // WARDBY_TEST_SIMULATORS (test only): the simulator stands in for the gateway; it refuses
  // to start over plain http while Jira is configured, so Jira stays https-only.
  const simulatorJira = testSimulatorBase("jira", env);
  const apiBaseUrl = simulatorJira ?? httpsOrigin(base, "WARDBY_JIRA_API_BASE_URL");
  if (!simulatorJira && !JIRA_GATEWAY.test(apiBaseUrl)) {
    throw new Error(
      "WARDBY_JIRA_API_BASE_URL must be https://api.atlassian.com/ex/jira/<cloudId>, the only base a service " +
        "account's API token works against.",
    );
  }
  let tokenExpiresAt: Date | undefined;
  if (expires) {
    tokenExpiresAt = new Date(expires);
    if (Number.isNaN(tokenExpiresAt.getTime()))
      throw new Error("WARDBY_JIRA_API_TOKEN_EXPIRES_AT must be an ISO date.");
  }
  const epicLinkField = env.WARDBY_JIRA_EPIC_LINK_FIELD?.trim() || undefined;
  if (epicLinkField && !/^customfield_\d+$/.test(epicLinkField)) {
    throw new Error("WARDBY_JIRA_EPIC_LINK_FIELD must be a custom field id such as customfield_10014.");
  }
  return {
    siteUrl,
    apiBaseUrl,
    auth: { kind: "bearer", token },
    webhookSecret: secret,
    ...(tokenExpiresAt ? { tokenExpiresAt } : {}),
    ...(epicLinkField ? { epicLinkField } : {}),
  };
}

export interface SlackConfig {
  botToken: string;
  apiBaseUrl: string;
  customize: boolean;
}

/** Slack workflow notifications; null when WARDBY_SLACK_BOT_TOKEN is unset (and no other Slack variable is). */
export function loadSlackConfig(env: NodeJS.ProcessEnv = process.env): SlackConfig | null {
  const token = env.WARDBY_SLACK_BOT_TOKEN?.trim();
  const base = env.WARDBY_SLACK_API_BASE_URL?.trim();
  const customizeRaw = env.WARDBY_SLACK_CUSTOMIZE?.trim().toLowerCase();
  if (!token) {
    if (base || customizeRaw)
      throw new Error("WARDBY_SLACK_API_BASE_URL/WARDBY_SLACK_CUSTOMIZE need WARDBY_SLACK_BOT_TOKEN.");
    return null;
  }
  if (!token.startsWith("xoxb-")) throw new Error("WARDBY_SLACK_BOT_TOKEN must be a bot token (xoxb-…).");
  let apiBaseUrl = "https://slack.com/api";
  if (base) {
    const url = new URL(base);
    if (url.protocol !== "https:") throw new Error("WARDBY_SLACK_API_BASE_URL must be an https URL.");
    apiBaseUrl = base.replace(/\/+$/, "");
  }
  if (customizeRaw && customizeRaw !== "true" && customizeRaw !== "false") {
    throw new Error("WARDBY_SLACK_CUSTOMIZE must be true or false.");
  }
  // WARDBY_TEST_SIMULATORS (test only): the simulator's Slack Web API, whatever the override says.
  apiBaseUrl = testSimulatorBase("slack", env) ?? apiBaseUrl;
  return { botToken: token, apiBaseUrl, customize: customizeRaw === "true" };
}

export interface SlackSignInConfig {
  clientId: string;
  clientSecret: string;
}

/**
 * Sign in with Slack (OpenID Connect), which people use to connect their own Slack account for mention messages
 * (docs/slack-notifications.md). Null when neither variable is set. Both are needed, and only with
 * WARDBY_SLACK_BOT_TOKEN: the direct messages are sent by the bot.
 */
export function loadSlackSignInConfig(env: NodeJS.ProcessEnv = process.env): SlackSignInConfig | null {
  const clientId = env.WARDBY_SLACK_CLIENT_ID?.trim();
  const clientSecret = env.WARDBY_SLACK_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return null;
  if (!clientId || !clientSecret) {
    throw new Error("WARDBY_SLACK_CLIENT_ID and WARDBY_SLACK_CLIENT_SECRET must be set together.");
  }
  if (!env.WARDBY_SLACK_BOT_TOKEN?.trim()) {
    throw new Error("WARDBY_SLACK_CLIENT_ID/WARDBY_SLACK_CLIENT_SECRET need WARDBY_SLACK_BOT_TOKEN.");
  }
  if (!/^[0-9]+\.[0-9]+$/.test(clientId))
    throw new Error("WARDBY_SLACK_CLIENT_ID must be a Slack app client ID (digits.digits).");
  return { clientId, clientSecret };
}

export interface ContainerExecutorConfig {
  workerImage?: string;
  claudeWorkerImage?: string;
  claudeToolRunnerImage?: string;
  /** Claude tool-runner images for toolchains beyond "node", keyed by toolchain, then version. */
  claudeToolRunnerImages: Record<string, Record<string, string>>;
  proxyContainer?: string;
  stateRoot?: string;
  artifactRoot?: string;
  credentialRef: string;
  anthropicCredentialRef: string;
  cpus: number;
  memoryMb: number;
  pids: number;
  diskMb: number;
  /**
   * Operator ceiling on the per-agent CodingProfile.workspaceDiskMb (Task 9):
   * without it, any agents:write caller could size the RAM-backed Docker
   * tmpfs (and keeper memory) up to 32 GiB per run, times CODING_MAX_CONCURRENT.
   */
  maxDiskMb: number;
  /**
   * Operator ceilings on the per-agent CodingProfile.memoryMb / cpus (#326). Each defaults to the
   * deployment's own CODING_MEMORY_MB / CODING_CPUS, so no agent can ask for a larger pod until an
   * operator raises them.
   */
  maxMemoryMb: number;
  maxCpus: number;
  additionalWorkerImages: Record<string, Record<string, string>>;
  /** Claude Code runs' per-command time limits (loadClaudeCommandTimeouts), before each run's cap. */
  claudeCommandTimeouts: ClaudeCommandTimeouts;
  /** True when only CODING_BASH_DEFAULT_TIMEOUT_MS was set and the max was raised to match it. */
  claudeCommandMaxRaised: boolean;
}

function optionalPositiveNumber(value: string | undefined, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be a positive number.`);
  return parsed;
}

function optionalBoundedNumber(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (value.trim() === "" || !Number.isFinite(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be a number between ${min} and ${max}.`);
  }
  return parsed;
}

function optionalBoundedInteger(value: string | undefined, name: string, min: number, max: number): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return parsed;
}

/**
 * An image variable's value, trimmed; empty or blank is unset. An env file that ships
 * `CODING_WORKER_IMAGE=` must read as "no Codex worker", not as an invalid image.
 */
export function imageVariable(value: string | undefined): string | undefined {
  return value?.trim() || undefined;
}

/** Python versions a node-python image can be selected for. Each one needs its own `<prefix>_<major>_<minor>` variable. */
export const NODE_PYTHON_VERSIONS = ["3.12", "3.13", "3.14"] as const;

/** The configured node-python images keyed by `toolchainVersion`, or undefined when none is set. */
function nodePythonImages(env: NodeJS.ProcessEnv, prefix: string): Record<string, string> | undefined {
  const images: Record<string, string> = {};
  for (const version of NODE_PYTHON_VERSIONS) {
    const image = imageVariable(env[`${prefix}_${version.replace(".", "_")}`]);
    if (image) images[version] = image;
  }
  return Object.keys(images).length > 0 ? images : undefined;
}

function commandTimeoutVariable(env: NodeJS.ProcessEnv, name: string): number | undefined {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return undefined;
  const parsed = Number(raw);
  if (
    !/^[0-9]+$/.test(raw) ||
    !Number.isSafeInteger(parsed) ||
    parsed < MIN_CLAUDE_COMMAND_TIMEOUT_MS ||
    parsed > MAX_CLAUDE_COMMAND_TIMEOUT_MS
  ) {
    throw new Error(
      `${name} must be a whole number of milliseconds from ${MIN_CLAUDE_COMMAND_TIMEOUT_MS} to ${MAX_CLAUDE_COMMAND_TIMEOUT_MS}.`,
    );
  }
  return parsed;
}

/**
 * CODING_BASH_DEFAULT_TIMEOUT_MS / CODING_BASH_MAX_TIMEOUT_MS: Claude Code coding runs' per-command
 * time limits (src/coding/command-timeouts.ts), 600000 each when unset. Only the default set: the
 * max rises to it if lower (maxRaised). Both set with the max below the default: refused.
 */
export function loadClaudeCommandTimeouts(env: NodeJS.ProcessEnv = process.env): {
  timeouts: ClaudeCommandTimeouts;
  maxRaised: boolean;
} {
  const defaultSet = commandTimeoutVariable(env, "CODING_BASH_DEFAULT_TIMEOUT_MS");
  const maxSet = commandTimeoutVariable(env, "CODING_BASH_MAX_TIMEOUT_MS");
  const defaultMs = defaultSet ?? DEFAULT_CLAUDE_COMMAND_TIMEOUT_MS;
  if (maxSet !== undefined && maxSet < defaultMs) {
    throw new Error(
      `CODING_BASH_MAX_TIMEOUT_MS (${maxSet}) must be at least the effective CODING_BASH_DEFAULT_TIMEOUT_MS (${defaultMs}).`,
    );
  }
  const maxMs = Math.max(maxSet ?? DEFAULT_CLAUDE_COMMAND_TIMEOUT_MS, defaultMs);
  return {
    timeouts: { defaultMs, maxMs },
    maxRaised: maxSet === undefined && defaultMs > DEFAULT_CLAUDE_COMMAND_TIMEOUT_MS,
  };
}

export function loadContainerExecutorConfig(env: NodeJS.ProcessEnv = process.env): ContainerExecutorConfig {
  const additionalWorkerImages: Record<string, Record<string, string>> = {};
  const nodePythonWorkers = nodePythonImages(env, "CODING_WORKER_IMAGE_NODE_PYTHON");
  if (nodePythonWorkers) additionalWorkerImages["node-python"] = nodePythonWorkers;
  const claudeToolRunnerImages: Record<string, Record<string, string>> = {};
  const nodePythonToolRunners = nodePythonImages(env, "CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON");
  if (nodePythonToolRunners) claudeToolRunnerImages["node-python"] = nodePythonToolRunners;
  const diskMb = optionalPositiveInteger(env.CODING_DISK_MB, "CODING_DISK_MB") ?? 2048;
  // Defaults to the effective diskMb: raising the ceiling an agents:write caller can request is an
  // explicit operator choice, so upgrading with an unchanged environment changes nothing.
  const maxDiskMb = optionalBoundedInteger(env.CODING_MAX_DISK_MB, "CODING_MAX_DISK_MB", 64, 32_768) ?? diskMb;
  if (maxDiskMb < diskMb) {
    throw new Error(`CODING_MAX_DISK_MB (${maxDiskMb}) must be at least the effective CODING_DISK_MB (${diskMb}).`);
  }
  const cpus = optionalPositiveNumber(env.CODING_CPUS, "CODING_CPUS", 1);
  const memoryMb = optionalPositiveInteger(env.CODING_MEMORY_MB, "CODING_MEMORY_MB") ?? 2048;
  // Like CODING_MAX_DISK_MB: default to the deployment's own size, so an unchanged environment
  // lets no agent ask for a larger pod.
  const maxMemoryMb = optionalBoundedInteger(env.CODING_MAX_MEMORY_MB, "CODING_MAX_MEMORY_MB", 128, 65_536) ?? memoryMb;
  if (maxMemoryMb < memoryMb) {
    throw new Error(
      `CODING_MAX_MEMORY_MB (${maxMemoryMb}) must be at least the effective CODING_MEMORY_MB (${memoryMb}).`,
    );
  }
  const maxCpus = optionalBoundedNumber(env.CODING_MAX_CPUS, "CODING_MAX_CPUS", 0.1, 32) ?? cpus;
  if (maxCpus < cpus) {
    throw new Error(`CODING_MAX_CPUS (${maxCpus}) must be at least the effective CODING_CPUS (${cpus}).`);
  }
  const commandTimeouts = loadClaudeCommandTimeouts(env);
  return {
    workerImage: imageVariable(env.CODING_WORKER_IMAGE),
    claudeWorkerImage: imageVariable(env.CODING_CLAUDE_WORKER_IMAGE),
    claudeToolRunnerImage: imageVariable(env.CODING_CLAUDE_TOOL_RUNNER_IMAGE),
    claudeToolRunnerImages,
    proxyContainer: env.CODING_PROXY_CONTAINER,
    stateRoot: env.CODING_JOB_STATE_ROOT,
    artifactRoot: env.CODING_ARTIFACT_ROOT,
    credentialRef: env.CODING_OPENAI_CREDENTIAL_REF ?? "env:OPENAI_API_KEY",
    anthropicCredentialRef: env.CODING_ANTHROPIC_CREDENTIAL_REF ?? "env:ANTHROPIC_API_KEY",
    cpus,
    memoryMb,
    pids: optionalPositiveInteger(env.CODING_PIDS, "CODING_PIDS") ?? 128,
    diskMb,
    maxDiskMb,
    maxMemoryMb,
    maxCpus,
    additionalWorkerImages,
    claudeCommandTimeouts: commandTimeouts.timeouts,
    claudeCommandMaxRaised: commandTimeouts.maxRaised,
  };
}

/**
 * Caps coding runs holding a concurrency slot across every control-plane
 * replica (enforced in Postgres, see PrismaContainerExecutionStore), and how
 * long a run may wait for one before failing with coding_queue_timeout.
 */
export interface CodingConcurrencyConfig {
  maxConcurrent: number;
  queueTimeoutSec: number;
}

/**
 * How long a shutting-down instance waits for its in-flight native runs
 * before closing the executor (SHUTDOWN_DRAIN_SECONDS, default 600; 0 = do
 * not wait). Keep the platform's termination grace period above this.
 */
/** The native sandbox (docs/native-sandbox.md): where sandbox-mode native runs execute. */
interface NativeSandboxCommonConfig {
  workerImage: string;
  /** What a worker dials; undefined = the launcher's default (Docker: the gateway alias; Kubernetes: the Service's ClusterIP). */
  gatewayUrl?: string;
  cpus: number;
  memoryMb: number;
  /** Docker only: Kubernetes has no per-pod process limit (it is a node-level kubelet setting). */
  pids: number;
  /** NATIVE_SANDBOX_MAX_CONCURRENT: at most this many sandbox runs at once (unset = no cap). */
  maxConcurrent?: number;
  /** NATIVE_SANDBOX_WARM_POOL_SIZE: idle, isolated workers kept ready for runs to claim (0 = no pool). */
  warmPoolSize: number;
  /** NATIVE_SANDBOX_WARM_MAX_AGE_MS: an idle worker older than this is replaced, never claimed. */
  warmMaxAgeMs: number;
}

export interface DockerNativeSandboxConfig extends NativeSandboxCommonConfig {
  launcher: "docker";
  /** The container running `wardby native-gateway`, joined to each run's network. */
  gatewayContainer: string;
}

export interface KubernetesNativeSandboxConfig extends NativeSandboxCommonConfig {
  launcher: "kubernetes";
  /** Where run pods (and the native gateway) live. */
  namespace: string;
  context?: string;
  /** The native gateway's Service in that namespace. */
  gatewayService: string;
  runtimeClassName?: string;
  /** KUBERNETES_PLATFORM: worker pods are conformed to its admission rules. */
  platform: KubernetesPlatform;
  /** NATIVE_SANDBOX_PRIORITY_CLASS, else KUBERNETES_RUN_PRIORITY_CLASS. */
  priorityClassName?: string;
  /** How long a worker pod may take to start running (NATIVE_SANDBOX_READY_TIMEOUT_MS). */
  readyTimeoutMs?: number;
  /** How long its isolation may take to prove from inside (NATIVE_SANDBOX_ENFORCEMENT_TIMEOUT_MS). */
  enforcementTimeoutMs?: number;
}

/** The native gateway Service (and Deployment) name when NATIVE_GATEWAY_SERVICE is unset. */
export const DEFAULT_NATIVE_GATEWAY_SERVICE = "wardby-native-gateway";

/**
 * NATIVE_SANDBOX_LAUNCHER=substrate: worker actors on a Substrate cluster, one golden snapshot per
 * image. A separate setting from JOB_LAUNCHER (any combination works). It reads the shared
 * SUBSTRATE_* connection variables; the warm pool is refused (golden snapshots replace it), and
 * NATIVE_SANDBOX_PIDS is read but has no effect.
 */
export interface SubstrateNativeSandboxConfig extends NativeSandboxCommonConfig {
  launcher: "substrate";
  /** NATIVE_GATEWAY_URL, required: an http:// URL whose host is a hostname (egress rules match hostnames). */
  gatewayUrl: string;
  /** The shared SUBSTRATE_* connection; workerSelector is NATIVE_SANDBOX_SUBSTRATE_WORKER_SELECTOR when set. */
  substrate: SubstrateConnectionConfig;
  /** SUBSTRATE_NATIVE_GOLDEN_WAIT_SEC (0..600, default 60). */
  goldenWaitSec: number;
  /**
   * NATIVE_GATEWAY_DENY_PORT (1..65535, default 8791): the gateway's deny port, read here too so the
   * startup canary probes the port the gateway really listens on. Set it to the gateway's value.
   */
  denyPort: number;
}

export type NativeSandboxConfig =
  DockerNativeSandboxConfig | KubernetesNativeSandboxConfig | SubstrateNativeSandboxConfig;

/** Undefined when NATIVE_SANDBOX_LAUNCHER is unset (sandbox-mode runs then fail closed). Throws on a bad configuration. */
export function loadNativeSandboxConfig(env: NodeJS.ProcessEnv = process.env): NativeSandboxConfig | undefined {
  const launcher = env.NATIVE_SANDBOX_LAUNCHER?.trim();
  if (!launcher) return undefined;
  if (launcher !== "docker" && launcher !== "kubernetes" && launcher !== "substrate") {
    throw new Error(`NATIVE_SANDBOX_LAUNCHER must be "docker", "kubernetes" or "substrate" (got "${launcher}").`);
  }
  const workerImage = imageVariable(env.NATIVE_SANDBOX_WORKER_IMAGE);
  if (!workerImage)
    throw new Error(`NATIVE_SANDBOX_WORKER_IMAGE is required when NATIVE_SANDBOX_LAUNCHER=${launcher}.`);
  const gatewayUrl = env.NATIVE_GATEWAY_URL?.trim();
  if (gatewayUrl && !/^https?:\/\/[^\s]+$/.test(gatewayUrl)) {
    throw new Error(`NATIVE_GATEWAY_URL must be an http(s) URL.`);
  }
  const common = {
    workerImage,
    ...(gatewayUrl ? { gatewayUrl } : {}),
    cpus: optionalPositiveNumber(env.NATIVE_SANDBOX_CPUS, "NATIVE_SANDBOX_CPUS", 1),
    memoryMb: optionalPositiveInteger(env.NATIVE_SANDBOX_MEMORY_MB, "NATIVE_SANDBOX_MEMORY_MB") ?? 512,
    pids: optionalPositiveInteger(env.NATIVE_SANDBOX_PIDS, "NATIVE_SANDBOX_PIDS") ?? 128,
    ...optionalField(
      "maxConcurrent",
      optionalPositiveInteger(env.NATIVE_SANDBOX_MAX_CONCURRENT, "NATIVE_SANDBOX_MAX_CONCURRENT"),
    ),
    warmPoolSize:
      optionalBoundedInteger(
        env.NATIVE_SANDBOX_WARM_POOL_SIZE?.trim() || undefined,
        "NATIVE_SANDBOX_WARM_POOL_SIZE",
        0,
        50,
      ) ?? 0,
    warmMaxAgeMs:
      optionalBoundedInteger(
        env.NATIVE_SANDBOX_WARM_MAX_AGE_MS?.trim() || undefined,
        "NATIVE_SANDBOX_WARM_MAX_AGE_MS",
        60_000,
        21_600_000,
      ) ?? 1_800_000,
  };
  if (launcher === "substrate") {
    if (!/@sha256:[0-9a-f]{64}$/.test(workerImage)) {
      throw new Error(
        "NATIVE_SANDBOX_WORKER_IMAGE must be a registry digest (repo@sha256:...) when NATIVE_SANDBOX_LAUNCHER=substrate.",
      );
    }
    if (!gatewayUrl) {
      throw new Error(
        "NATIVE_GATEWAY_URL is required when NATIVE_SANDBOX_LAUNCHER=substrate: the egress rule names the gateway by hostname.",
      );
    }
    let parsed: URL;
    try {
      parsed = new URL(gatewayUrl);
    } catch {
      throw new Error("NATIVE_GATEWAY_URL must be a valid http:// URL.");
    }
    if (parsed.protocol !== "http:") {
      throw new Error(
        "NATIVE_GATEWAY_URL must be an http:// URL when NATIVE_SANDBOX_LAUNCHER=substrate: the egress gateway injects the capability into plain HTTP.",
      );
    }
    if (isIP(parsed.hostname.replace(/^\[|\]$/g, "")) !== 0) {
      throw new Error(
        "NATIVE_GATEWAY_URL must name the gateway by hostname when NATIVE_SANDBOX_LAUNCHER=substrate: egress rules match hostnames, not addresses.",
      );
    }
    if (common.warmPoolSize > 0) {
      throw new Error(
        "NATIVE_SANDBOX_WARM_POOL_SIZE must be 0 when NATIVE_SANDBOX_LAUNCHER=substrate: golden snapshots replace the warm pool.",
      );
    }
    const connection = loadSubstrateConnectionConfig(env, "NATIVE_SANDBOX_LAUNCHER=substrate");
    const workerSelector =
      parseWorkerSelector(env.NATIVE_SANDBOX_SUBSTRATE_WORKER_SELECTOR, "NATIVE_SANDBOX_SUBSTRATE_WORKER_SELECTOR") ??
      connection.workerSelector;
    const substrate: SubstrateConnectionConfig = { ...connection };
    if (workerSelector) substrate.workerSelector = workerSelector;
    const goldenWaitSec =
      optionalBoundedInteger(
        env.SUBSTRATE_NATIVE_GOLDEN_WAIT_SEC?.trim() || undefined,
        "SUBSTRATE_NATIVE_GOLDEN_WAIT_SEC",
        0,
        SUBSTRATE_NATIVE_GOLDEN_WAIT_MAX_SEC,
      ) ?? 60;
    const denyPort =
      optionalBoundedInteger(
        env.NATIVE_GATEWAY_DENY_PORT?.trim() || undefined,
        "NATIVE_GATEWAY_DENY_PORT",
        1,
        65_535,
      ) ?? NATIVE_GATEWAY_DENY_PORT;
    return { launcher, ...common, gatewayUrl, substrate, goldenWaitSec, denyPort };
  }
  if (launcher === "kubernetes") {
    // A cluster pulls by registry digest; a local image id means nothing to it.
    if (!/@sha256:[0-9a-f]{64}$/.test(workerImage)) {
      throw new Error(
        "NATIVE_SANDBOX_WORKER_IMAGE must be a registry digest (repo@sha256:...) when NATIVE_SANDBOX_LAUNCHER=kubernetes.",
      );
    }
    const namespace = env.NATIVE_SANDBOX_NAMESPACE?.trim() || env.KUBERNETES_NAMESPACE?.trim() || "wardby-coding";
    const runtimeClassName =
      env.NATIVE_SANDBOX_RUNTIME_CLASS?.trim() || env.KUBERNETES_RUNTIME_CLASS?.trim() || undefined;
    const context = env.KUBERNETES_CONTEXT?.trim() || undefined;
    // The platform and run priority class are the coding launcher's settings, validated the same way.
    const cluster = loadKubernetesJobConfig({
      KUBERNETES_PLATFORM: env.KUBERNETES_PLATFORM,
      KUBERNETES_RUN_PRIORITY_CLASS: env.NATIVE_SANDBOX_PRIORITY_CLASS?.trim() || env.KUBERNETES_RUN_PRIORITY_CLASS,
    });
    if (platformProfile(cluster.platform).requiresGvisor && runtimeClassName !== GVISOR_RUNTIME_CLASS) {
      throw new Error(
        `KUBERNETES_PLATFORM=${cluster.platform} runs native workers only under gVisor: set NATIVE_SANDBOX_RUNTIME_CLASS (or KUBERNETES_RUNTIME_CLASS) to ${GVISOR_RUNTIME_CLASS} (found ${runtimeClassName ?? "unset"}).`,
      );
    }
    return {
      launcher,
      ...common,
      namespace,
      gatewayService: env.NATIVE_GATEWAY_SERVICE?.trim() || DEFAULT_NATIVE_GATEWAY_SERVICE,
      platform: cluster.platform,
      ...(context ? { context } : {}),
      ...(runtimeClassName ? { runtimeClassName } : {}),
      ...optionalField("priorityClassName", cluster.priorityClassName),
      ...optionalField(
        "readyTimeoutMs",
        optionalBoundedInteger(
          env.NATIVE_SANDBOX_READY_TIMEOUT_MS,
          "NATIVE_SANDBOX_READY_TIMEOUT_MS",
          1_000,
          1_800_000,
        ),
      ),
      ...optionalField(
        "enforcementTimeoutMs",
        optionalBoundedInteger(
          env.NATIVE_SANDBOX_ENFORCEMENT_TIMEOUT_MS,
          "NATIVE_SANDBOX_ENFORCEMENT_TIMEOUT_MS",
          1_000,
          600_000,
        ),
      ),
    };
  }
  const gatewayContainer = env.NATIVE_GATEWAY_CONTAINER?.trim();
  if (!gatewayContainer) throw new Error("NATIVE_GATEWAY_CONTAINER is required when NATIVE_SANDBOX_LAUNCHER=docker.");
  return { launcher, ...common, gatewayContainer };
}

export function loadShutdownDrainSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const value = env.SHUTDOWN_DRAIN_SECONDS?.trim();
  if (!value) return 600;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error("SHUTDOWN_DRAIN_SECONDS must be a non-negative integer.");
  }
  return parsed;
}

export function loadCodingConcurrencyConfig(env: NodeJS.ProcessEnv = process.env): CodingConcurrencyConfig {
  // Validated here so a bad CODING_MAX_RUN_REPOSITORIES stops start-up, not one link_repository call.
  loadCodingRunRepositoryLimit(env);
  // Likewise a bad CODING_MAX_RESULT_BUNDLE_MB stops start-up, not one history run's collection.
  loadCodingResultBundleMaxBytes(env);
  return {
    maxConcurrent: optionalPositiveInteger(env.CODING_MAX_CONCURRENT, "CODING_MAX_CONCURRENT") ?? 4,
    queueTimeoutSec: optionalPositiveInteger(env.CODING_QUEUE_TIMEOUT_SEC, "CODING_QUEUE_TIMEOUT_SEC") ?? 3600,
  };
}

/** CODING_MAX_RUN_REPOSITORIES: the default repository plus the extras one coding run may have (#537), at most 17. */
export function loadCodingRunRepositoryLimit(env: NodeJS.ProcessEnv = process.env): number {
  const limit = optionalPositiveInteger(env.CODING_MAX_RUN_REPOSITORIES, "CODING_MAX_RUN_REPOSITORIES") ?? 5;
  if (limit > MAX_RUN_REPOSITORIES_IN_INPUT + 1) {
    throw new Error(
      `CODING_MAX_RUN_REPOSITORIES must be at most ${MAX_RUN_REPOSITORIES_IN_INPUT + 1} (the default repository plus ${MAX_RUN_REPOSITORIES_IN_INPUT} extras).`,
    );
  }
  return limit;
}

const MAX_RESULT_BUNDLE_MB = Math.floor(Number.MAX_SAFE_INTEGER / (1024 * 1024));

/**
 * CODING_MAX_RESULT_BUNDLE_MB (default 256), in bytes: the largest result bundle a history run's
 * collector takes (#536). The collectors cap it again at the run's own disk.
 */
export function loadCodingResultBundleMaxBytes(env: NodeJS.ProcessEnv = process.env): number {
  const megabytes = optionalPositiveInteger(env.CODING_MAX_RESULT_BUNDLE_MB, "CODING_MAX_RESULT_BUNDLE_MB") ?? 256;
  if (megabytes > MAX_RESULT_BUNDLE_MB) {
    throw new Error(`CODING_MAX_RESULT_BUNDLE_MB must be at most ${MAX_RESULT_BUNDLE_MB}.`);
  }
  return megabytes * 1024 * 1024;
}

const DNS_1123_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const DNS_1123_SUBDOMAIN = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

function dnsLabel(value: string | undefined, name: string, fallback: string): string {
  if (value === undefined) return fallback;
  if (!DNS_1123_LABEL.test(value)) throw new Error(`${name} must be a DNS-1123 label.`);
  return value;
}

/** JOB_LAUNCHER=kubernetes: where coding-run pods go, how they reach the in-cluster proxy, and which platform's admission rules apply. */
export interface KubernetesJobConfig {
  namespace: string;
  context?: string;
  proxyService: string;
  runtimeClassName?: string;
  /**
   * PriorityClass for coding-run pods (and the preflight canary). Unset = no class, the pod
   * spec exactly as before. The class must exist in the cluster, or every create is refused.
   */
  priorityClassName?: string;
  platform: KubernetesPlatform;
  /**
   * Bound for the whole cluster preflight (canary pod scheduling included) and for how long a
   * launch waits for the keeper. Both default to the launcher's own values (90 s / 120 s), which
   * a cold managed cluster scheduling a sandboxed pod and pulling an image routinely exceeds.
   */
  preflightTimeoutMs?: number;
  readyTimeoutMs?: number;
  /**
   * Time budget for a single NetworkPolicy-enforcement probe (the keeper running two sequential
   * connects); a streak's probes share one exec whose timeout the launcher derives from this.
   * Defaults to the launcher's own 10 s, which a resource-constrained keeper (e.g. a
   * laptop `kind` cluster's default 250m CPU / 128Mi limit) can exceed even though the probe
   * itself is healthy — observed live: raising this to 60_000 was enough on `kind`. GKE Autopilot
   * is unaffected by leaving this unset. The launcher derives its overall enforcement wall-clock
   * bound from whichever value is effective here (see KubernetesJobLauncher), so raising this
   * alone is sufficient — no separate overall-timeout knob needs to move in lockstep.
   */
  enforcementExecTimeoutMs?: number;
  /**
   * The namespace ResourceQuota coding-run pods count against (KUBERNETES_RESOURCE_QUOTA). When
   * set, a run whose pod would not fit the quota's free room waits in the coding queue instead of
   * failing when the API server refuses the pod. Unset = no check (the RBAC grant is by name).
   */
  resourceQuota?: string;
}

export function loadKubernetesJobConfig(env: NodeJS.ProcessEnv = process.env): KubernetesJobConfig {
  const platform = (env.KUBERNETES_PLATFORM ?? "generic") as KubernetesPlatform;
  if (!KUBERNETES_PLATFORMS.includes(platform)) {
    throw new Error(`KUBERNETES_PLATFORM must be one of: ${KUBERNETES_PLATFORMS.join(", ")}.`);
  }
  const config: KubernetesJobConfig = {
    namespace: dnsLabel(env.KUBERNETES_NAMESPACE, "KUBERNETES_NAMESPACE", "wardby-coding"),
    proxyService: dnsLabel(env.KUBERNETES_PROXY_SERVICE, "KUBERNETES_PROXY_SERVICE", "wardby-coding-proxy"),
    platform,
  };
  if (env.KUBERNETES_CONTEXT) config.context = env.KUBERNETES_CONTEXT;
  if (env.KUBERNETES_RESOURCE_QUOTA) {
    config.resourceQuota = dnsLabel(env.KUBERNETES_RESOURCE_QUOTA, "KUBERNETES_RESOURCE_QUOTA", "");
  }
  if (env.KUBERNETES_RUNTIME_CLASS) {
    config.runtimeClassName = dnsLabel(env.KUBERNETES_RUNTIME_CLASS, "KUBERNETES_RUNTIME_CLASS", "");
  }
  if (env.KUBERNETES_RUN_PRIORITY_CLASS) {
    const name = env.KUBERNETES_RUN_PRIORITY_CLASS;
    if (!DNS_1123_SUBDOMAIN.test(name)) {
      throw new Error("KUBERNETES_RUN_PRIORITY_CLASS must be a DNS-1123 subdomain.");
    }
    // The system- classes are the cluster's own critical tier: an untrusted coding pod there
    // would preempt the control plane and kube-system workloads instead of yielding to them.
    if (name.startsWith("system-")) {
      throw new Error("KUBERNETES_RUN_PRIORITY_CLASS must not name a system- priority class.");
    }
    config.priorityClassName = name;
  }
  const preflightTimeoutMs = optionalBoundedInteger(
    env.KUBERNETES_PREFLIGHT_TIMEOUT_MS,
    "KUBERNETES_PREFLIGHT_TIMEOUT_MS",
    1_000,
    900_000,
  );
  const readyTimeoutMs = optionalBoundedInteger(
    env.KUBERNETES_READY_TIMEOUT_MS,
    "KUBERNETES_READY_TIMEOUT_MS",
    1_000,
    900_000,
  );
  // Ceiling of 2 minutes: this bounds a single probe exec, not the overall gate (which the
  // launcher derives from it), so it never needs to be anywhere near the 15-minute cluster
  // timeouts above.
  const enforcementExecTimeoutMs = optionalBoundedInteger(
    env.KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS,
    "KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS",
    1_000,
    120_000,
  );
  if (preflightTimeoutMs !== undefined) config.preflightTimeoutMs = preflightTimeoutMs;
  if (readyTimeoutMs !== undefined) config.readyTimeoutMs = readyTimeoutMs;
  if (enforcementExecTimeoutMs !== undefined) config.enforcementExecTimeoutMs = enforcementExecTimeoutMs;
  return config;
}

/** The Substrate API and where run Secrets go: what every Substrate launcher needs. */
export interface SubstrateConnectionConfig {
  apiUrl: string;
  tokenFile: string;
  caFile?: string;
  serverName?: string;
  atespace: string;
  credentialsNamespace: string;
  kubeContext?: string;
  workerSelector?: Record<string, string>;
}

/** JOB_LAUNCHER=substrate (experimental): the connection, and how actors reach the coding proxy. */
export interface SubstrateJobConfig extends SubstrateConnectionConfig {
  proxyHost: string;
  proxyPort: number;
  /** SUBSTRATE_COLLECT_GRACE_SEC: after the worker exits, how long the workspace may take (launcher default 120 s). */
  collectGraceSec?: number;
  /** SUBSTRATE_STARTUP_TIMEOUT_SEC: how long the actors may take to reach the coding proxy (launcher default 300 s). */
  startupTimeoutSec?: number;
  /** SUBSTRATE_TEMPLATE_TTL_SEC (3600..7776000): how long a template no run used is kept (launcher default). */
  templateTtlSec?: number;
  /**
   * SUBSTRATE_TEMPLATE_READY_SEC (60..7200): how long a template that is not ready may build before a
   * run on it fails as substrate_image_unready (launcher default 900 s).
   */
  templateReadySec?: number;
  /**
   * SUBSTRATE_TEMPLATE_RETRY_SEC (120..86400): the window after a golden-snapshot failure within which
   * another one fails runs instead of rebuilding the template (launcher default 600 s).
   */
  templateRetrySec?: number;
  /**
   * SUBSTRATE_WARM_ROUNDS=true (experimental spike): park a succeeded run's actors for a follow-up
   * and let a continuation adopt them. SUBSTRATE_PARK_TTL_SEC (60..86400, default 3600) bounds the
   * park; SUBSTRATE_PARK_MAX (0..1000, default 10; 0 = never park) bounds how many runs are parked at once.
   */
  warmRounds?: { parkTtlSec: number; parkMax: number };
}

const DEFAULT_SUBSTRATE_CREDENTIALS_NAMESPACE = "wardby-run-secrets";

function requiredEnv(env: NodeJS.ProcessEnv, name: string, use = "JOB_LAUNCHER=substrate"): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is required when ${use}.`);
  return value;
}

/** `k=v,k=v` into a map; errors name the variable, never the value. */
function parseWorkerSelector(
  raw: string | undefined,
  name = "SUBSTRATE_WORKER_SELECTOR",
): Record<string, string> | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  const selector: Record<string, string> = {};
  for (const pair of text.split(",")) {
    const index = pair.indexOf("=");
    const key = index > 0 ? pair.slice(0, index).trim() : "";
    const value = index > 0 ? pair.slice(index + 1).trim() : "";
    if (!key || !value) throw new Error(`${name} must be comma-separated key=value pairs.`);
    selector[key] = value;
  }
  return selector;
}

/**
 * SUBSTRATE_PROXY_PORT: the port actors use to reach the coding proxy at SUBSTRATE_PROXY_HOST
 * (default the proxy's own, 8787). The one parser, shared by the control plane (actor URLs and
 * egress) and the coding proxy (its Host guard), so the two can never disagree.
 */
export function substrateProxyPort(env: NodeJS.ProcessEnv = process.env): number {
  const portText = env.SUBSTRATE_PROXY_PORT?.trim();
  const proxyPort = portText ? Number(portText) : CODING_PROXY_PORT;
  if ((portText && !/^\d+$/.test(portText)) || !Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65_535) {
    throw new Error("SUBSTRATE_PROXY_PORT must be an integer from 1 to 65535.");
  }
  return proxyPort;
}

/** The longest SUBSTRATE_PARK_TTL_SEC accepts; the template sweep floor is based on it. */
export const MAX_PARK_TTL_SEC = 86_400;

/** `use` names the setting that requires it in every error ("JOB_LAUNCHER=substrate"). */
export function loadSubstrateConnectionConfig(env: NodeJS.ProcessEnv, use: string): SubstrateConnectionConfig {
  const apiUrl = requiredEnv(env, "SUBSTRATE_API_URL", use);
  try {
    new URL(apiUrl);
  } catch {
    throw new Error("SUBSTRATE_API_URL must be a valid URL.");
  }
  const tokenFile = requiredEnv(env, "SUBSTRATE_TOKEN_FILE", use);
  // Required, no default: the coding proxy uses the same variable as its on/off switch.
  const atespace = dnsLabel(requiredEnv(env, "SUBSTRATE_ATESPACE", use), "SUBSTRATE_ATESPACE", "");
  const credentialsNamespace = dnsLabel(
    env.SUBSTRATE_CREDENTIALS_NAMESPACE?.trim() || undefined,
    "SUBSTRATE_CREDENTIALS_NAMESPACE",
    DEFAULT_SUBSTRATE_CREDENTIALS_NAMESPACE,
  );
  const config: SubstrateConnectionConfig = { apiUrl, tokenFile, atespace, credentialsNamespace };
  const caFile = env.SUBSTRATE_CA_FILE?.trim();
  if (caFile) config.caFile = caFile;
  const serverName = env.SUBSTRATE_SERVER_NAME?.trim();
  if (serverName) config.serverName = serverName;
  const kubeContext = env.SUBSTRATE_KUBE_CONTEXT?.trim();
  if (kubeContext) config.kubeContext = kubeContext;
  const workerSelector = parseWorkerSelector(env.SUBSTRATE_WORKER_SELECTOR);
  if (workerSelector) config.workerSelector = workerSelector;
  return config;
}

export function loadSubstrateJobConfig(env: NodeJS.ProcessEnv = process.env): SubstrateJobConfig {
  const connection = loadSubstrateConnectionConfig(env, "JOB_LAUNCHER=substrate");
  const proxyHost = requiredEnv(env, "SUBSTRATE_PROXY_HOST");
  const proxyPort = substrateProxyPort(env);
  const config: SubstrateJobConfig = { ...connection, proxyHost, proxyPort };
  const collectGraceSec = optionalBoundedInteger(
    env.SUBSTRATE_COLLECT_GRACE_SEC?.trim() || undefined,
    "SUBSTRATE_COLLECT_GRACE_SEC",
    10,
    3_600,
  );
  if (collectGraceSec !== undefined) config.collectGraceSec = collectGraceSec;
  const startupTimeoutSec = optionalBoundedInteger(
    env.SUBSTRATE_STARTUP_TIMEOUT_SEC?.trim() || undefined,
    "SUBSTRATE_STARTUP_TIMEOUT_SEC",
    30,
    7_200,
  );
  if (startupTimeoutSec !== undefined) config.startupTimeoutSec = startupTimeoutSec;
  const templateTtlSec = optionalBoundedInteger(
    env.SUBSTRATE_TEMPLATE_TTL_SEC?.trim() || undefined,
    "SUBSTRATE_TEMPLATE_TTL_SEC",
    3_600,
    7_776_000,
  );
  if (templateTtlSec !== undefined) config.templateTtlSec = templateTtlSec;
  const templateReadySec = optionalBoundedInteger(
    env.SUBSTRATE_TEMPLATE_READY_SEC?.trim() || undefined,
    "SUBSTRATE_TEMPLATE_READY_SEC",
    60,
    7_200,
  );
  if (templateReadySec !== undefined) config.templateReadySec = templateReadySec;
  const templateRetrySec = optionalBoundedInteger(
    env.SUBSTRATE_TEMPLATE_RETRY_SEC?.trim() || undefined,
    "SUBSTRATE_TEMPLATE_RETRY_SEC",
    // Above the launcher's 60 s same-build interval (TEMPLATE_SAME_BUILD_MS), so a window always
    // outlasts it and a rebuilt template's next failure can be counted.
    120,
    86_400,
  );
  if (templateRetrySec !== undefined) config.templateRetrySec = templateRetrySec;
  const warm = env.SUBSTRATE_WARM_ROUNDS?.trim().toLowerCase();
  if (warm !== undefined && warm !== "" && warm !== "true" && warm !== "false") {
    throw new Error("SUBSTRATE_WARM_ROUNDS must be true or false.");
  }
  if (warm === "true") {
    const parkTtlSec =
      optionalBoundedInteger(
        env.SUBSTRATE_PARK_TTL_SEC?.trim() || undefined,
        "SUBSTRATE_PARK_TTL_SEC",
        60,
        MAX_PARK_TTL_SEC,
      ) ?? 3_600;
    const parkMax =
      optionalBoundedInteger(env.SUBSTRATE_PARK_MAX?.trim() || undefined, "SUBSTRATE_PARK_MAX", 0, 1_000) ?? 10;
    config.warmRounds = { parkTtlSec, parkMax };
  }
  return config;
}

export interface McpConfig {
  allowedOrigins?: string[];
  transport: "http" | "stdio";
  httpBind?: { host: string; port: number };
  canonicalUri?: string;
  localPrincipal: string;
  /**
   * Use the MCP spec's own multi-round-trip URL-mode elicitation
   * (`InputRequiredResult`) for interactive secret entry, instead of the
   * plain-text "here's a link, call me again" fallback. Off by default:
   * as of Claude Code 2.1.263, this stdio client doesn't declare the
   * elicitation capability for local project servers, so the protocol
   * path fails outright ("did not declare the required capability").
   * Flip this on once that's fixed client-side — no server code changes
   * needed, both paths share the same signed-token/browser-form core.
   */
  secretElicitationProtocol: boolean;
}

/** Read MCP server transport/binding config from the environment. */
export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const transport = (env.MCP_TRANSPORT as "http" | "stdio") ?? "stdio";
  const bind = env.MCP_HTTP_BIND?.split(":");
  return {
    transport,
    httpBind: bind ? { host: bind[0], port: Number(bind[1]) } : undefined,
    canonicalUri: env.MCP_CANONICAL_URI,
    allowedOrigins: env.MCP_ALLOWED_ORIGINS ? env.MCP_ALLOWED_ORIGINS.split(",").map((s) => s.trim()) : undefined,
    localPrincipal: env.LOCAL_PRINCIPAL ?? "local",
    secretElicitationProtocol: env.MCP_SECRET_ELICITATION_PROTOCOL === "true",
  };
}

export interface AuthConfig {
  /** Delegating mode: the external IdP's issuer URL. */
  issuer?: string;
  /** Delegating mode: JWKS endpoint for signature verification. */
  jwksUri?: string;
  /** Delegating mode: access-token claim carrying the IdP's roles/groups (AUTH_ROLE_CLAIM). */
  roleClaim?: string;
  /** Delegating mode: `idpValue=wardbyRole,...` (AUTH_ROLE_MAP). */
  roleMap?: string;
  /** Both modes: the audience a token must carry to be accepted (wardby's canonical URI). */
  audience?: string;
  /** Self-hosted mode: independent 32-byte hex keys. */
  signingKey?: string;
  credentialHashKey?: string;
  maxClients?: number;
  /** Self-hosted mode: mobile sign-in (WARDBY_MOBILE_ENABLED, WARDBY_MOBILE_REDIRECT_URI). */
  mobile: MobileConfig;
}

/** Read auth-adapter config (issuer/JWKS/audience/signing key) from the environment. */
export function loadAuthConfig(env: NodeJS.ProcessEnv = process.env): AuthConfig {
  return {
    issuer: env.AUTH_ISSUER,
    jwksUri: env.AUTH_JWKS_URI,
    roleClaim: env.AUTH_ROLE_CLAIM?.trim() || undefined,
    roleMap: env.AUTH_ROLE_MAP?.trim() || undefined,
    audience: env.AUTH_AUDIENCE,
    signingKey: env.AUTH_SIGNING_KEY,
    credentialHashKey: env.AUTH_CREDENTIAL_HASH_KEY,
    maxClients: env.AUTH_MAX_CLIENTS ? Number(env.AUTH_MAX_CLIENTS) : undefined,
    mobile: loadMobileConfig(env),
  };
}

export interface WebOidcConfig {
  /** WEB_OIDC_CLIENT_ID: the IdP client the document pages sign in with (delegating mode). Unset: browser sign-in is off. */
  clientId?: string;
  /** WEB_OIDC_CLIENT_SECRET: only for a confidential client; a public client uses PKCE alone. */
  clientSecret?: string;
  /** WEB_OIDC_SCOPES: space-separated; `openid` is always requested. */
  scopes: string;
  /**
   * WEB_OIDC_SUBJECT_CLAIM: the ID token claim a browser sign-in's principal subject is read from
   * (default `sub`). For providers whose ID token `sub` differs from the access token's.
   */
  subjectClaim: string;
}

export const DEFAULT_WEB_OIDC_SCOPES = "openid profile email";
export const DEFAULT_WEB_OIDC_SUBJECT_CLAIM = "sub";

const CLAIM_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,127}$/;

/** Browser sign-in (OIDC authorization code + PKCE) against the delegating-mode issuer, AUTH_ISSUER. */
export function loadWebOidcConfig(env: NodeJS.ProcessEnv = process.env): WebOidcConfig {
  const claim = env.WEB_OIDC_SUBJECT_CLAIM?.trim() || undefined;
  if (claim !== undefined && !CLAIM_NAME.test(claim)) {
    throw new Error(`WEB_OIDC_SUBJECT_CLAIM must be a claim name (got "${claim}").`);
  }
  return {
    clientId: env.WEB_OIDC_CLIENT_ID?.trim() || undefined,
    clientSecret: env.WEB_OIDC_CLIENT_SECRET || undefined,
    scopes: env.WEB_OIDC_SCOPES?.trim() || DEFAULT_WEB_OIDC_SCOPES,
    subjectClaim: claim ?? DEFAULT_WEB_OIDC_SUBJECT_CLAIM,
  };
}

export interface SecretConfig {
  /** app-key mode: 32-byte hex-encoded AES-256-GCM master key. */
  appKey?: string;
}

/** Read secret-cipher config (the app-key master key) from the environment. */
export function loadSecretConfig(env: NodeJS.ProcessEnv = process.env): SecretConfig {
  return {
    appKey: env.SECRET_APP_KEY,
  };
}

export interface DbosConfig {
  /**
   * Where DBOS keeps its workflow/step tables. Defaults to DATABASE_URL —
   * the tables live in their own schema (`schemaName`), so Prisma's `public`
   * schema and the migration drift check are untouched.
   */
  systemDatabaseUrl: string | undefined;
  schemaName: string;
  /**
   * Stable per-*process* executor identity. At launch DBOS re-drives every
   * PENDING workflow that this id owned, so a restarted process picks up its
   * own interrupted runs — which also means two processes sharing an id each
   * re-drive the other's live workflows. There is deliberately no default:
   * `DbosExecutor` refuses to construct without one (a default would silently
   * give the scheduler and the MCP server the same identity).
   *
   * Defaults to a freshly generated UUID per call (per process) when unset
   * — not left undefined — so two replicas of a horizontally-scaled
   * deployment (e.g. a Cloud Run service with min_instance_count > 1) never
   * silently share an identity just because no one set one explicitly. An
   * explicit DBOS_EXECUTOR_ID still always wins, for local dev or a small
   * deployment wanting a stable, human-readable id across restarts.
   */
  executorId: string | undefined;
}

/** Read DBOS executor config from the environment (only used when EXECUTOR=dbos). */
export function loadDbosConfig(env: NodeJS.ProcessEnv = process.env): DbosConfig {
  return {
    systemDatabaseUrl: env.DBOS_SYSTEM_DATABASE_URL ?? env.DATABASE_URL,
    schemaName: env.DBOS_SCHEMA ?? "dbos",
    executorId: env.DBOS_EXECUTOR_ID ?? crypto.randomUUID(),
  };
}

/** `{ [key]: value }` when value is set, else nothing: for spreading optional fields under exactOptionalPropertyTypes. */
function optionalField<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}
