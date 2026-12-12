import { createHash } from "node:crypto";
import { MCP_TOKEN_ENV } from "../../coding/mcp-token.js";
import type { CodingProvider } from "../../coding/provider.js";
import { jobRepositoriesValid, REPOSITORY_MOUNT_ROOT } from "./storage-init.js";
import type { ResolvedCodingService } from "../../coding/services/catalog.js";
import type { JobSpec } from "./types.js";

export const CODING_WORKER_UID = 10001;
export const CODING_WORKER_GID = 10001;
// The keeper needs headroom for runc's short-lived exec process plus Node's threads.
const KEEPER_PIDS_LIMIT = 32;
/**
 * The network keeper (a run with services only): owns the run's network namespace so each
 * service and the worker can share it with `--network container:`, as a pod's containers do.
 */
export const NETWORK_KEEPER_PIDS_LIMIT = 32;
export const NETWORK_KEEPER_MEMORY_MB = 64;
/** `--cpus 0.1`, as Docker reports it. */
const NETWORK_KEEPER_NANO_CPUS = 100_000_000;
/** Idles until stopped, on the worker image's own `node` (every worker image ships it for the storage keeper). */
export const NETWORK_KEEPER_SCRIPT =
  "process.once('SIGTERM', () => process.exit(0)); setInterval(() => {}, 2147483647);";
export const CODING_PROXY_ALIAS = "wardby-proxy";
export const CODING_PROXY_PORT = 8787;
/**
 * The one variable Claude's tool runner receives: its package-registry and service settings as JSON
 * (claude-tool-setup.ts). Never the run capability.
 */
export const CLAUDE_TOOL_SETUP_ENV = "WARDBY_TOOL_SETUP";
/**
 * The proxy's deny port. Nothing is served here (see coding-proxy/deny-port.ts);
 * it is the enforcement witness — the one destination a run's NetworkPolicy must
 * refuse while permitting CODING_PROXY_PORT on the same pod.
 */
export const CODING_PROXY_DENY_PORT = 8788;
export const DOCKER_ISOLATION_ERROR = "docker_isolation_unsupported";
export const WORKER_STOP_GRACE_SECONDS = 10;

/** The Claude worker's SDK config dir (claude-coding-worker/driver.ts CLAUDE_CONFIG_DIR). */
export const CLAUDE_CONFIG_PATH = "/tmp/claude-config";
/**
 * Its own memory-backed scratch on a session-resume run: room for a session file up to the largest the
 * control plane reads (coding/protocol.ts MAX_RAW_TRANSCRIPT_BYTES, 64 MiB) plus the SDK's small config
 * files. Past it the SDK's writes there fail with ENOSPC, as /tmp's would; /tmp itself keeps its room.
 */
export const CLAUDE_CONFIG_SCRATCH_MIB = 80;

export const WORKER_PATHS = {
  workspace: "/workspace",
  git: "/workspace/.git",
  input: "/run/wardby/input",
  output: "/run/wardby/output",
  tool: "/run/wardby/tool",
  storage: "/run/wardby/storage",
} as const;

/**
 * Where a toolchain container (#599, docs/coding-services.md) and the Claude tool runner see the
 * command agent and the run's token: the storage volume's `cmd` subpath, read-only.
 */
export const TOOLCHAIN_AGENT_PATH = "/opt/wardby-cmd";

/** The run's toolchain, read structurally (catalog.ts imports this file, so no runtime import back). */
export function specToolchain(
  spec: Pick<JobSpec, "services">,
): Extract<ResolvedCodingService, { kind: "toolchain" }> | undefined {
  return spec.services?.find(
    (service): service is Extract<ResolvedCodingService, { kind: "toolchain" }> => service.kind === "toolchain",
  );
}

/**
 * The toolchain's hostAliases as the run's hosts entries, all on 127.0.0.1 where every service
 * listens. They go on the network keeper: every other run container joins its network namespace,
 * shares its /etc/hosts, and cannot take --add-host itself.
 */
export function toolchainHostEntries(spec: Pick<JobSpec, "services">): string[] {
  return (specToolchain(spec)?.hostAliases ?? []).map((name) => `${name}:127.0.0.1`);
}

const LABEL_MANAGED = "io.wardby.managed=true";
const LABEL_COMPONENT = "io.wardby.component=coding-worker";
/**
 * A digest-pinned repository reference. Only the first path component (the
 * registry host) may carry a `:<port>`, and then a path must follow; tags
 * (`repo:tag@sha256:…`) and empty components are rejected.
 */
const REPOSITORY_DIGEST =
  /^[a-z0-9][a-z0-9._-]*(?::[0-9]{1,5}(?:\/[a-z0-9][a-z0-9._-]*)+|(?:\/[a-z0-9][a-z0-9._-]*)*)@sha256:[a-f0-9]{64}$/;
const LOCAL_IMAGE_ID = /^sha256:[a-f0-9]{64}$/;
const DOCKER_OBJECT = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

export interface DockerIsolationNames {
  network: string;
  storageVolume: string;
  keeperContainer: string;
  workerContainer: string;
  toolContainer: string;
  networkKeeperContainer: string;
}

export interface DockerIsolationPlan {
  names: DockerIsolationNames;
  deadlineMs: number;
  stopGraceSeconds: number;
  networkCreateArgs: string[];
  storageVolumeCreateArgs: string[];
  keeperCreateArgs: string[];
  workerCreateArgs: string[];
  toolCreateArgs?: string[];
  /** Present only for a run with services (docs/coding-services.md). */
  networkKeeperCreateArgs?: string[];
  proxyNetworkConnectArgs: string[];
}

export interface DockerHostInfo {
  OSType?: string;
  CgroupVersion?: string;
  MemoryLimit?: boolean;
  SwapLimit?: boolean;
  CpuCfsQuota?: boolean;
  PidsLimit?: boolean;
  SecurityOptions?: string[];
  Plugins?: {
    Volume?: string[];
    Network?: string[];
  };
}

export interface DockerNetworkInspection {
  Name?: string;
  Driver?: string;
  Internal?: boolean;
  EnableIPv6?: boolean;
  Attachable?: boolean;
  Ingress?: boolean;
  Labels?: Record<string, string>;
  Options?: Record<string, string>;
  Containers?: Record<string, { Name?: string }>;
}

export interface DockerVolumeInspection {
  Name?: string;
  Driver?: string;
  Labels?: Record<string, string>;
  Options?: Record<string, string>;
}

export interface DockerContainerInspection {
  Id?: string;
  Config?: {
    Env?: string[];
    User?: string;
    Image?: string;
    Labels?: Record<string, string>;
    Entrypoint?: string[] | null;
    Cmd?: string[] | null;
  };
  HostConfig?: {
    AutoRemove?: boolean;
    Binds?: string[] | null;
    CapAdd?: string[] | null;
    CapDrop?: string[] | null;
    CgroupnsMode?: string;
    CpuQuota?: number;
    CpuPeriod?: number;
    Devices?: unknown[];
    DeviceRequests?: unknown[] | null;
    Dns?: string[] | null;
    DnsOptions?: string[] | null;
    DnsSearch?: string[] | null;
    ExtraHosts?: string[] | null;
    GroupAdd?: string[] | null;
    IpcMode?: string;
    Init?: boolean;
    LogConfig?: { Type?: string; Config?: Record<string, string> };
    Memory?: number;
    MemorySwap?: number;
    MemorySwappiness?: number | null;
    NetworkMode?: string;
    NanoCpus?: number;
    PidsLimit?: number | null;
    PortBindings?: Record<string, unknown>;
    PublishAllPorts?: boolean;
    PidMode?: string;
    Privileged?: boolean;
    ReadonlyRootfs?: boolean;
    RestartPolicy?: { Name?: string };
    SecurityOpt?: string[] | null;
    ShmSize?: number;
    Tmpfs?: Record<string, string>;
    Mounts?: Array<{
      Type?: string;
      Source?: string;
      Target?: string;
      ReadOnly?: boolean;
      VolumeOptions?: { NoCopy?: boolean; Subpath?: string };
    }>;
  };
  Mounts?: Array<{
    Type?: string;
    Name?: string;
    Destination?: string;
    RW?: boolean;
  }>;
  NetworkSettings?: {
    Networks?: Record<
      string,
      {
        Aliases?: string[] | null;
        DNSNames?: string[] | null;
        Gateway?: string;
      }
    >;
    Ports?: Record<string, unknown>;
  };
}

function isolationError(): Error {
  return new Error(DOCKER_ISOLATION_ERROR);
}

function runHash(runId: string): string {
  return createHash("sha256").update(runId).digest("hex");
}

function hasResourceLabels(labels: Record<string, string> | undefined, runId: string): boolean {
  return (
    labels?.["io.wardby.managed"] === "true" &&
    labels["io.wardby.component"] === "coding-worker" &&
    labels["io.wardby.run-sha256"] === runHash(runId)
  );
}

function assertFiniteRange(value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) throw isolationError();
}

function assertIntegerRange(value: number, min: number, max: number): void {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw isolationError();
}

/**
 * Which runs the Docker launcher starts services for: Codex and Claude Code. The container that runs
 * the run's commands (Codex's worker, Claude Code's tool runner) joins the network keeper's
 * namespace and reaches the services on 127.0.0.1; Claude Code's agent stays on the run network.
 */
export function dockerSupportsServicesFor(provider: CodingProvider): boolean {
  return provider === "codex" || provider === "claude-code";
}

function validateSpec(spec: JobSpec): void {
  if (spec.kind !== "coding-agent" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(spec.runId)) {
    throw isolationError();
  }
  if (!isImmutableDockerImage(spec.image)) throw isolationError();
  if (spec.provider !== undefined && spec.provider !== "codex" && spec.provider !== "claude-code")
    throw isolationError();
  if (spec.provider === "claude-code") {
    if (!spec.toolImage || !isImmutableDockerImage(spec.toolImage)) throw isolationError();
    if (spec.limits.cpus < 0.35 || spec.limits.memoryMb < 256 || spec.limits.pids < CLAUDE_MIN_PIDS)
      throw isolationError();
  } else if (spec.toolImage !== undefined) {
    throw isolationError();
  }
  if (spec.sessionResume !== undefined && (spec.sessionResume !== true || spec.provider !== "claude-code")) {
    throw isolationError();
  }
  if (spec.mcpTools !== undefined && spec.mcpTools !== true) throw isolationError();
  // registryTls only with the CA the run trusts it by.
  if (spec.registryTls !== undefined && (spec.registryTls !== true || spec.tunnelCaCert === undefined))
    throw isolationError();
  if (spec.services !== undefined) {
    // docker-services.ts re-validates every entry against the catalog schema. Both providers' shells
    // share the network keeper's namespace: Codex's worker, and Claude Code's tool runner.
    // A docker service (rootless dockerd) is Kubernetes-with-gVisor only: dispatch refuses it here.
    if (spec.services.length === 0 || spec.services.some((service) => service.kind === "docker")) {
      throw isolationError();
    }
    // A toolchain runs the commands only the Claude tool runner forwards today (#599); one per run,
    // and an alias may never take over the name the worker reaches the coding proxy by.
    const toolchains = spec.services.filter((service) => service.kind === "toolchain").length;
    if (toolchains > 1 || (toolchains === 1 && spec.provider !== "claude-code")) throw isolationError();
    if (specToolchain(spec)?.hostAliases?.includes(CODING_PROXY_ALIAS)) throw isolationError();
  }
  // Names, access and count only; the launcher checks each hostPath against its workspace root.
  if (!jobRepositoriesValid(spec)) throw isolationError();
  assertFiniteRange(spec.limits.cpus, 0.1, 32);
  assertIntegerRange(spec.limits.memoryMb, 128, 65_536);
  assertIntegerRange(spec.limits.pids, 16, 4_096);
  assertIntegerRange(spec.limits.diskMb, 64, 32_768);
  assertIntegerRange(spec.timeoutSec, 1, 86_400);
}

/** A registry digest reference (`[host[:port]/]path@sha256:<64 hex>`); no local image IDs, no tags. */
export function isRepositoryDigest(image: string): boolean {
  return REPOSITORY_DIGEST.test(image);
}

/** Accepts a registry digest or Docker's content-addressed local image ID. */
export function isImmutableDockerImage(image: string): boolean {
  return LOCAL_IMAGE_ID.test(image) || REPOSITORY_DIGEST.test(image);
}

function validateDockerObject(value: string): void {
  if (!DOCKER_OBJECT.test(value)) throw isolationError();
}

/** The opaque per-run token in every Docker object name; never the run ID itself. */
export function isolationToken(runId: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,199}$/.test(runId)) throw isolationError();
  return runHash(runId).slice(0, 20);
}

export function isolationNames(runId: string): DockerIsolationNames {
  const token = isolationToken(runId);
  return {
    network: `wardby-net-${token}`,
    storageVolume: `wardby-storage-${token}`,
    keeperContainer: `wardby-keeper-${token}`,
    workerContainer: `wardby-worker-${token}`,
    toolContainer: `wardby-tools-${token}`,
    networkKeeperContainer: `wardby-netns-${token}`,
  };
}

function labels(runId: string): string[] {
  return ["--label", LABEL_MANAGED, "--label", LABEL_COMPONENT, "--label", `io.wardby.run-sha256=${runHash(runId)}`];
}

/** Each extra repository at /repos/<name>, from its own storage subpath; a read link read-only. */
function repositoryMountArgs(spec: JobSpec, storageVolume: string): string[] {
  return (spec.repositories ?? []).flatMap((r) => [
    "--mount",
    `type=volume,src=${storageVolume},dst=${REPOSITORY_MOUNT_ROOT}/${r.name},volume-subpath=repos/${r.name},volume-nocopy${r.access === "read" ? ",readonly" : ""}`,
  ]);
}

/** The mounts repositoryMountArgs asks for, as an attestation expects them. */
function expectedRepositoryMounts(spec: JobSpec): Array<{ path: string; writable: boolean; subpath: string }> {
  return (spec.repositories ?? []).map((r) => ({
    path: `${REPOSITORY_MOUNT_ROOT}/${r.name}`,
    writable: r.access === "write",
    subpath: `repos/${r.name}`,
  }));
}

/** The fixed isolation labels every run object carries (docker-services.ts builds with them). */
export function isolationLabelArgs(runId: string): string[] {
  return labels(runId);
}

export function hasIsolationLabels(labels: Record<string, string> | undefined, runId: string): boolean {
  return hasResourceLabels(labels, runId);
}

function storageMountOptions(spec: JobSpec): string {
  const inodes = Math.max(4_096, Math.min(262_144, spec.limits.diskMb * 256));
  return `size=${spec.limits.diskMb}m,nr_inodes=${inodes},uid=${CODING_WORKER_UID},gid=${CODING_WORKER_GID},mode=0700,nosuid,nodev`;
}

export function buildIsolationNetworkCreateArgs(runId: string): string[] {
  const names = isolationNames(runId);
  return [
    "network",
    "create",
    "--driver",
    "bridge",
    "--internal",
    "--ipv6=false",
    "--opt",
    "com.docker.network.bridge.gateway_mode_ipv4=isolated",
    "--opt",
    "com.docker.network.bridge.gateway_mode_ipv6=isolated",
    ...labels(runId),
    names.network,
  ];
}

export function buildStorageVolumeCreateArgs(spec: JobSpec): string[] {
  validateSpec(spec);
  const names = isolationNames(spec.runId);
  return [
    "volume",
    "create",
    "--driver",
    "local",
    "--opt",
    "type=tmpfs",
    "--opt",
    "device=tmpfs",
    "--opt",
    `o=${storageMountOptions(spec)}`,
    ...labels(spec.runId),
    names.storageVolume,
  ];
}

export function buildKeeperCreateArgs(spec: JobSpec): string[] {
  validateSpec(spec);
  const names = isolationNames(spec.runId);
  const memoryMb = Math.min(65_536, spec.limits.diskMb + 128);
  return [
    "container",
    "create",
    "--name",
    names.keeperContainer,
    "--pull",
    "never",
    "--user",
    `${CODING_WORKER_UID}:${CODING_WORKER_GID}`,
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges=true",
    "--security-opt",
    "seccomp=builtin",
    "--cgroupns",
    "private",
    "--ipc",
    "none",
    "--cpus",
    "0.25",
    "--memory",
    `${memoryMb}m`,
    "--memory-swap",
    `${memoryMb}m`,
    "--memory-swappiness",
    "0",
    "--pids-limit",
    String(KEEPER_PIDS_LIMIT),
    "--restart",
    "no",
    "--log-driver",
    "local",
    "--log-opt",
    "max-size=1m",
    "--log-opt",
    "max-file=2",
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.storage},volume-nocopy`,
    ...labels(spec.runId),
    "--entrypoint",
    "node",
    spec.image,
    "/opt/wardby/coding-worker/keeper.js",
  ];
}

export function buildNetworkKeeperCreateArgs(spec: JobSpec): string[] {
  validateSpec(spec);
  if (spec.services === undefined) throw isolationError();
  const names = isolationNames(spec.runId);
  return [
    "container",
    "create",
    "--name",
    names.networkKeeperContainer,
    "--pull",
    "never",
    "--user",
    `${CODING_WORKER_UID}:${CODING_WORKER_GID}`,
    "--network",
    names.network,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges=true",
    "--security-opt",
    "seccomp=builtin",
    "--init",
    "--cgroupns",
    "private",
    "--ipc",
    "none",
    "--cpus",
    "0.1",
    "--memory",
    `${NETWORK_KEEPER_MEMORY_MB}m`,
    "--memory-swap",
    `${NETWORK_KEEPER_MEMORY_MB}m`,
    "--memory-swappiness",
    "0",
    "--pids-limit",
    String(NETWORK_KEEPER_PIDS_LIMIT),
    "--restart",
    "no",
    "--log-driver",
    "local",
    "--log-opt",
    "max-size=1m",
    "--log-opt",
    "max-file=2",
    ...toolchainHostEntries(spec).flatMap((entry) => ["--add-host", entry]),
    ...labels(spec.runId),
    "--entrypoint",
    "node",
    spec.image,
    "-e",
    NETWORK_KEEPER_SCRIPT,
  ];
}

/**
 * The network of the container that runs the run's commands (Codex's worker, Claude Code's tool
 * runner): the run network, or the network keeper's namespace for a run with services.
 */
function workerNetworkMode(spec: JobSpec): string {
  const names = isolationNames(spec.runId);
  return spec.services === undefined ? names.network : `container:${names.networkKeeperContainer}`;
}

/**
 * A run with MCP tools only: the agent's MCP token, by name. Like the capability, its value comes
 * from the docker process's own environment (DockerCommandOptions.env), never the command line.
 */
function mcpTokenEnvArgs(spec: JobSpec): string[] {
  return spec.mcpTools ? ["--env", MCP_TOKEN_ENV] : [];
}

/**
 * The Codex worker's registry base over TLS (registryTls): its npm clients use it, older drivers ignore
 * it. Claude Code's tool runner gets its registry settings in its setup instead (claude-tool-setup.ts).
 */
export const REGISTRY_URL_ENV = "WARDBY_REGISTRY_URL";
export function codexRegistryUrlEnv(spec: JobSpec): string[] {
  return spec.registryTls && spec.provider !== "claude-code"
    ? [`${REGISTRY_URL_ENV}=https://${CODING_PROXY_ALIAS}:${CODING_PROXY_PORT}`]
    : [];
}

/**
 * The agent container's exact WARDBY_ environment: the proxy URL, the capability, and for a run with
 * MCP tools its MCP token. Anything missing, changed or extra fails the attestation.
 */
function agentEnvironmentMatches(
  environment: readonly string[],
  spec: JobSpec,
  expectedCapability: string,
  expectedMcpToken: string | undefined,
): boolean {
  if (spec.mcpTools && expectedMcpToken === undefined) return false;
  const expected = [
    `WARDBY_PROXY_URL=http://${CODING_PROXY_ALIAS}:${CODING_PROXY_PORT}`,
    `WARDBY_RUN_CAPABILITY=${expectedCapability}`,
    ...(spec.mcpTools ? [`${MCP_TOKEN_ENV}=${expectedMcpToken}`] : []),
    ...codexRegistryUrlEnv(spec),
  ];
  return environment.length === expected.length && expected.every((value) => environment.includes(value));
}

export function buildWorkerCreateArgs(spec: JobSpec, proxyPort = CODING_PROXY_PORT): string[] {
  validateSpec(spec);
  assertIntegerRange(proxyPort, 1, 65_535);
  const names = isolationNames(spec.runId);
  const scratchMb = Math.max(16, Math.min(64, Math.floor(spec.limits.memoryMb / 8)));
  return [
    "container",
    "create",
    "--name",
    names.workerContainer,
    "--pull",
    "never",
    "--user",
    `${CODING_WORKER_UID}:${CODING_WORKER_GID}`,
    "--network",
    workerNetworkMode(spec),
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges=true",
    "--security-opt",
    "seccomp=builtin",
    "--init",
    "--cgroupns",
    "private",
    "--ipc",
    "none",
    "--cpus",
    String(spec.limits.cpus),
    "--memory",
    `${spec.limits.memoryMb}m`,
    "--memory-swap",
    `${spec.limits.memoryMb}m`,
    "--memory-swappiness",
    "0",
    "--pids-limit",
    String(spec.limits.pids),
    "--shm-size",
    "16m",
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,nodev,size=${scratchMb}m,mode=1777`,
    "--tmpfs",
    `/home/wardby:rw,noexec,nosuid,nodev,size=${scratchMb}m,uid=${CODING_WORKER_UID},gid=${CODING_WORKER_GID},mode=0700`,
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.workspace},volume-subpath=workspace,volume-nocopy`,
    ...repositoryMountArgs(spec, names.storageVolume),
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.input},volume-subpath=input,volume-nocopy,readonly`,
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.output},volume-subpath=output,volume-nocopy`,
    "--env",
    `WARDBY_PROXY_URL=http://${CODING_PROXY_ALIAS}:${proxyPort}`,
    "--env",
    "WARDBY_RUN_CAPABILITY",
    ...mcpTokenEnvArgs(spec),
    ...codexRegistryUrlEnv(spec).flatMap((value) => ["--env", value]),
    "--restart",
    "no",
    "--stop-signal",
    "SIGTERM",
    "--stop-timeout",
    String(WORKER_STOP_GRACE_SECONDS),
    "--log-driver",
    "local",
    "--log-opt",
    "max-size=1m",
    "--log-opt",
    "max-file=2",
    ...labels(spec.runId),
    spec.image,
  ];
}

/** The tool runner's shell + npm shim (two Node processes) + npm peak near 30 PIDs; 64 leaves headroom. */
const CLAUDE_TOOL_PIDS = 64;
/** A Claude run must leave its agent at least 32 PIDs after the tool runner's share. */
const CLAUDE_MIN_PIDS = CLAUDE_TOOL_PIDS + 32;

/** The most the Claude agent keeps: it only relays requests, so everything above this goes to the
 *  tool runner, where every command (installs, builds, tests) runs. */
const CLAUDE_AGENT_MAX = { cpus: 0.5, memoryMb: 1024, pids: 64 } as const;

/**
 * The tool runner's share of a Claude Code run's limits: everything the agent does not keep, and
 * never less than its small-run floor (0.25 CPU, a third of the memory between 128 and 512 MiB, 64
 * PIDs), so a small run splits as it always has and a large one gives its commands the room.
 */
export function claudeToolLimits(spec: Pick<JobSpec, "limits">): { cpus: number; memoryMb: number; pids: number } {
  const { cpus, memoryMb, pids } = spec.limits;
  const floor = {
    cpus: 0.25,
    memoryMb: Math.min(512, Math.max(128, Math.floor(memoryMb / 3))),
    pids: CLAUDE_TOOL_PIDS,
  };
  // Hundredths of a CPU, so the agent's share (the total minus this) stays exact.
  const cents = (value: number) => Math.round(value * 100) / 100;
  return {
    cpus: cents(Math.max(floor.cpus, cpus - CLAUDE_AGENT_MAX.cpus)),
    memoryMb: Math.max(floor.memoryMb, memoryMb - CLAUDE_AGENT_MAX.memoryMb),
    pids: Math.max(floor.pids, pids - CLAUDE_AGENT_MAX.pids),
  };
}

function claudeAgentLimits(spec: JobSpec): { cpus: number; memoryMb: number; pids: number } {
  const tools = claudeToolLimits(spec);
  return {
    cpus: Math.round((spec.limits.cpus - tools.cpus) * 100) / 100,
    memoryMb: spec.limits.memoryMb - tools.memoryMb,
    pids: spec.limits.pids - tools.pids,
  };
}

/** The Claude agent sees the task/result and socket, never the repository workspace. */
export function buildClaudeAgentCreateArgs(spec: JobSpec, proxyPort = CODING_PROXY_PORT): string[] {
  validateSpec(spec);
  if (spec.provider !== "claude-code") throw isolationError();
  assertIntegerRange(proxyPort, 1, 65_535);
  const names = isolationNames(spec.runId);
  const limits = claudeAgentLimits(spec);
  const scratchMb = Math.max(16, Math.min(64, Math.floor(limits.memoryMb / 8)));
  return [
    "container",
    "create",
    "--name",
    names.workerContainer,
    "--pull",
    "never",
    "--user",
    `${CODING_WORKER_UID}:${CODING_WORKER_GID}`,
    "--network",
    names.network,
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges=true",
    "--security-opt",
    "seccomp=builtin",
    "--init",
    "--cgroupns",
    "private",
    "--ipc",
    "none",
    "--cpus",
    String(limits.cpus),
    "--memory",
    `${limits.memoryMb}m`,
    "--memory-swap",
    `${limits.memoryMb}m`,
    "--memory-swappiness",
    "0",
    "--pids-limit",
    String(limits.pids),
    "--shm-size",
    "16m",
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,nodev,size=${scratchMb}m,mode=1777`,
    "--tmpfs",
    `/home/wardby:rw,noexec,nosuid,nodev,size=${scratchMb}m,uid=${CODING_WORKER_UID},gid=${CODING_WORKER_GID},mode=0700`,
    ...(spec.sessionResume
      ? [
          "--tmpfs",
          `${CLAUDE_CONFIG_PATH}:rw,noexec,nosuid,nodev,size=${CLAUDE_CONFIG_SCRATCH_MIB}m,uid=${CODING_WORKER_UID},gid=${CODING_WORKER_GID},mode=0700`,
        ]
      : []),
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.input},volume-subpath=input,volume-nocopy,readonly`,
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.output},volume-subpath=output,volume-nocopy`,
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.tool},volume-subpath=tool,volume-nocopy`,
    "--env",
    `WARDBY_PROXY_URL=http://${CODING_PROXY_ALIAS}:${proxyPort}`,
    "--env",
    "WARDBY_RUN_CAPABILITY",
    ...mcpTokenEnvArgs(spec),
    "--restart",
    "no",
    "--stop-signal",
    "SIGTERM",
    "--stop-timeout",
    String(WORKER_STOP_GRACE_SECONDS),
    "--log-driver",
    "local",
    "--log-opt",
    "max-size=1m",
    "--log-opt",
    "max-file=2",
    ...labels(spec.runId),
    spec.image,
  ];
}

/**
 * The tool runner receives only the checkout and its own storage subpath; it shares the run's
 * proxy network with the agent (one room) but holds no capability, so the proxy grants it only
 * registry access via its own WARDBY_TOOL_SETUP value. For a run with services it joins the network
 * keeper's namespace instead, which is on that same run network: it reaches the proxy by its alias
 * and the services on 127.0.0.1, and nothing else. It talks to the agent over the Unix socket in
 * their shared `tool` storage subpath, which does not depend on either container's network.
 */
export function buildClaudeToolRunnerCreateArgs(spec: JobSpec): string[] {
  validateSpec(spec);
  if (spec.provider !== "claude-code" || !spec.toolImage) throw isolationError();
  const names = isolationNames(spec.runId);
  const limits = claudeToolLimits(spec);
  const scratchMb = Math.max(16, Math.min(64, Math.floor(limits.memoryMb / 8)));
  return [
    "container",
    "create",
    "--name",
    names.toolContainer,
    "--pull",
    "never",
    "--user",
    `${CODING_WORKER_UID}:${CODING_WORKER_GID}`,
    // One room (docs/coding-worker-isolation.md): the run's proxy network, like the agent, so npm and
    // pip reach the registry. It holds no capability, so the proxy refuses it anything else. With
    // services: the network keeper's namespace on that network, so the services answer on 127.0.0.1.
    "--network",
    workerNetworkMode(spec),
    "--read-only",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges=true",
    "--security-opt",
    "seccomp=builtin",
    "--init",
    "--cgroupns",
    "private",
    "--ipc",
    "none",
    "--cpus",
    String(limits.cpus),
    "--memory",
    `${limits.memoryMb}m`,
    "--memory-swap",
    `${limits.memoryMb}m`,
    "--memory-swappiness",
    "0",
    "--pids-limit",
    String(limits.pids),
    "--shm-size",
    "16m",
    "--tmpfs",
    `/tmp:rw,noexec,nosuid,nodev,size=${scratchMb}m,mode=1777`,
    "--tmpfs",
    `/home/wardby:rw,noexec,nosuid,nodev,size=${scratchMb}m,uid=${CODING_WORKER_UID},gid=${CODING_WORKER_GID},mode=0700`,
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.workspace},volume-subpath=workspace,volume-nocopy`,
    ...repositoryMountArgs(spec, names.storageVolume),
    "--mount",
    `type=volume,src=${names.storageVolume},dst=${WORKER_PATHS.tool},volume-subpath=tool,volume-nocopy`,
    // The command agent's client runs here and reads the run's token (#599).
    ...(specToolchain(spec)
      ? [
          "--mount",
          `type=volume,src=${names.storageVolume},dst=${TOOLCHAIN_AGENT_PATH},volume-subpath=cmd,volume-nocopy,readonly`,
        ]
      : []),
    // By name only: the value (claude-tool-setup.ts) is in the docker CLI's environment, never argv.
    "--env",
    CLAUDE_TOOL_SETUP_ENV,
    "--restart",
    "no",
    "--stop-signal",
    "SIGTERM",
    "--stop-timeout",
    String(WORKER_STOP_GRACE_SECONDS),
    "--log-driver",
    "local",
    "--log-opt",
    "max-size=1m",
    "--log-opt",
    "max-file=2",
    ...labels(spec.runId),
    spec.toolImage,
  ];
}

export function buildProxyNetworkConnectArgs(runId: string, proxyContainer: string): string[] {
  validateDockerObject(proxyContainer);
  return ["network", "connect", "--alias", CODING_PROXY_ALIAS, isolationNames(runId).network, proxyContainer];
}

export function buildDockerIsolationPlan(spec: JobSpec, proxyContainer: string): DockerIsolationPlan {
  validateSpec(spec);
  const names = isolationNames(spec.runId);
  return {
    names,
    deadlineMs: spec.timeoutSec * 1_000,
    stopGraceSeconds: WORKER_STOP_GRACE_SECONDS,
    networkCreateArgs: buildIsolationNetworkCreateArgs(spec.runId),
    storageVolumeCreateArgs: buildStorageVolumeCreateArgs(spec),
    keeperCreateArgs: buildKeeperCreateArgs(spec),
    workerCreateArgs: spec.provider === "claude-code" ? buildClaudeAgentCreateArgs(spec) : buildWorkerCreateArgs(spec),
    ...(spec.provider === "claude-code" ? { toolCreateArgs: buildClaudeToolRunnerCreateArgs(spec) } : {}),
    ...(spec.services !== undefined ? { networkKeeperCreateArgs: buildNetworkKeeperCreateArgs(spec) } : {}),
    proxyNetworkConnectArgs: buildProxyNetworkConnectArgs(spec.runId, proxyContainer),
  };
}

export function assertDockerHostSupportsIsolation(info: DockerHostInfo): void {
  const securityOptions = info.SecurityOptions ?? [];
  if (
    info.OSType !== "linux" ||
    info.CgroupVersion !== "2" ||
    info.MemoryLimit !== true ||
    info.SwapLimit !== true ||
    info.CpuCfsQuota !== true ||
    info.PidsLimit !== true ||
    !securityOptions.some((option) => option.includes("seccomp")) ||
    !(info.Plugins?.Volume ?? []).includes("local") ||
    !(info.Plugins?.Network ?? []).includes("bridge")
  ) {
    throw isolationError();
  }
}

export function assertIsolationNetworkInspection(network: DockerNetworkInspection, runId: string): void {
  const names = isolationNames(runId);
  if (
    network.Name !== names.network ||
    network.Driver !== "bridge" ||
    network.Internal !== true ||
    network.EnableIPv6 !== false ||
    network.Attachable !== false ||
    network.Ingress !== false ||
    !hasResourceLabels(network.Labels, runId) ||
    network.Options?.["com.docker.network.bridge.gateway_mode_ipv4"] !== "isolated" ||
    network.Options?.["com.docker.network.bridge.gateway_mode_ipv6"] !== "isolated"
  ) {
    throw isolationError();
  }
}

export function assertIsolationNetworkParticipants(
  network: DockerNetworkInspection,
  expectedContainerNames: string[],
): void {
  const actual = Object.values(network.Containers ?? {})
    .map((container) => container.Name)
    .filter((name): name is string => Boolean(name))
    .sort();
  const expected = [...expectedContainerNames].sort();
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw isolationError();
}

export function assertStorageVolumeInspection(volume: DockerVolumeInspection, spec: JobSpec): void {
  validateSpec(spec);
  const names = isolationNames(spec.runId);
  if (
    volume.Name !== names.storageVolume ||
    volume.Driver !== "local" ||
    volume.Options?.type !== "tmpfs" ||
    volume.Options?.device !== "tmpfs" ||
    volume.Options?.o !== storageMountOptions(spec) ||
    !hasResourceLabels(volume.Labels, spec.runId)
  ) {
    throw isolationError();
  }
}

export function assertKeeperContainerInspection(container: DockerContainerInspection, spec: JobSpec): void {
  validateSpec(spec);
  const names = isolationNames(spec.runId);
  const host = container.HostConfig;
  const security = host?.SecurityOpt ?? [];
  const mount = container.Mounts?.[0];
  const requestedMount = host?.Mounts?.[0];
  if (
    container.Config?.User !== `${CODING_WORKER_UID}:${CODING_WORKER_GID}` ||
    container.Config?.Image !== spec.image ||
    !hasResourceLabels(container.Config.Labels, spec.runId) ||
    host?.NetworkMode !== "none" ||
    host.ReadonlyRootfs !== true ||
    host.Privileged !== false ||
    (host.Binds?.length ?? 0) !== 0 ||
    (host.CapAdd?.length ?? 0) !== 0 ||
    !host.CapDrop?.includes("ALL") ||
    !security.includes("no-new-privileges=true") ||
    !security.includes("seccomp=builtin") ||
    host.PidsLimit !== KEEPER_PIDS_LIMIT ||
    host.RestartPolicy?.Name !== "no" ||
    (container.Mounts?.length ?? 0) !== 1 ||
    mount?.Type !== "volume" ||
    mount.Name !== names.storageVolume ||
    mount.Destination !== WORKER_PATHS.storage ||
    mount.RW !== true ||
    (host.Mounts?.length ?? 0) !== 1 ||
    requestedMount?.Type !== "volume" ||
    requestedMount.Source !== names.storageVolume ||
    requestedMount.Target !== WORKER_PATHS.storage ||
    requestedMount.VolumeOptions?.NoCopy !== true ||
    Object.keys(container.NetworkSettings?.Networks ?? {}).join(",") !== "none"
  ) {
    throw isolationError();
  }
}

export function assertNetworkKeeperContainerInspection(container: DockerContainerInspection, spec: JobSpec): void {
  validateSpec(spec);
  if (spec.services === undefined) throw isolationError();
  const names = isolationNames(spec.runId);
  const host = container.HostConfig;
  const security = host?.SecurityOpt ?? [];
  if (
    container.Config?.User !== `${CODING_WORKER_UID}:${CODING_WORKER_GID}` ||
    container.Config?.Image !== spec.image ||
    !hasResourceLabels(container.Config.Labels, spec.runId) ||
    host?.NetworkMode !== names.network ||
    host.ReadonlyRootfs !== true ||
    host.Privileged !== false ||
    (host.Binds?.length ?? 0) !== 0 ||
    (host.CapAdd?.length ?? 0) !== 0 ||
    !host.CapDrop?.includes("ALL") ||
    !security.includes("no-new-privileges=true") ||
    !security.includes("seccomp=builtin") ||
    host.PidsLimit !== NETWORK_KEEPER_PIDS_LIMIT ||
    host.Memory !== NETWORK_KEEPER_MEMORY_MB * 1024 * 1024 ||
    host.MemorySwap !== host.Memory ||
    // cgroup v2 hosts may report this as null after accepting the explicit
    // no-swappiness request; MemorySwap still attests that swap is disabled.
    (host.MemorySwappiness !== 0 && host.MemorySwappiness !== null) ||
    host.NanoCpus !== NETWORK_KEEPER_NANO_CPUS ||
    host.CgroupnsMode !== "private" ||
    host.IpcMode !== "none" ||
    host.PidMode !== "" ||
    host.Init !== true ||
    host.RestartPolicy?.Name !== "no" ||
    host.LogConfig?.Type !== "local" ||
    host.LogConfig.Config?.["max-size"] !== "1m" ||
    host.LogConfig.Config?.["max-file"] !== "2" ||
    (host.Devices?.length ?? 0) !== 0 ||
    (host.DeviceRequests?.length ?? 0) !== 0 ||
    (host.GroupAdd?.length ?? 0) !== 0 ||
    // The worker and services take their DNS and port view from this container.
    (host.Dns?.length ?? 0) !== 0 ||
    (host.DnsOptions?.length ?? 0) !== 0 ||
    (host.DnsSearch?.length ?? 0) !== 0 ||
    !sameHostEntries(host.ExtraHosts, toolchainHostEntries(spec)) ||
    Object.keys(host.PortBindings ?? {}).length !== 0 ||
    host.PublishAllPorts !== false ||
    Object.keys(container.NetworkSettings?.Ports ?? {}).length !== 0 ||
    (host.Mounts?.length ?? 0) !== 0 ||
    (container.Mounts?.length ?? 0) !== 0 ||
    Object.keys(container.NetworkSettings?.Networks ?? {}).join(",") !== names.network ||
    // Exactly the idle script buildNetworkKeeperCreateArgs runs, never the image's own entrypoint.
    JSON.stringify(container.Config.Entrypoint ?? null) !== JSON.stringify(["node"]) ||
    JSON.stringify(container.Config.Cmd ?? null) !== JSON.stringify(["-e", NETWORK_KEEPER_SCRIPT])
  ) {
    throw isolationError();
  }
}

/**
 * The worker (Codex) or tool runner (Claude Code) of a run without services is on the run network
 * only. With services it is in the network keeper's namespace: Docker reports `container:<name>`
 * before start and `container:<id>` after, and lists no networks of its own.
 */
function workerNetworkAttested(
  container: DockerContainerInspection,
  spec: JobSpec,
  networkKeeperId: string | undefined,
): boolean {
  const names = isolationNames(spec.runId);
  const mode = container.HostConfig?.NetworkMode;
  const networks = Object.keys(container.NetworkSettings?.Networks ?? {});
  if (spec.services === undefined) {
    return mode === names.network && networks.length === 1 && networks[0] === names.network;
  }
  const shared = [
    `container:${names.networkKeeperContainer}`,
    ...(networkKeeperId ? [`container:${networkKeeperId}`] : []),
  ];
  return mode !== undefined && shared.includes(mode) && networks.length === 0;
}

export function assertProxyContainerInspection(container: DockerContainerInspection, runId: string): void {
  const internalNetwork = isolationNames(runId).network;
  const networks = container.NetworkSettings?.Networks ?? {};
  const internal = networks[internalNetwork];
  const internalNames = [...(internal?.Aliases ?? []), ...(internal?.DNSNames ?? [])];
  const external = Object.entries(networks).filter(([name]) => name !== internalNetwork);
  if (
    !internal ||
    !internalNames.includes(CODING_PROXY_ALIAS) ||
    internal.Gateway !== "" ||
    external.length < 1 ||
    !external.some(([, network]) => Boolean(network.Gateway))
  ) {
    throw isolationError();
  }
}

function assertExactWorkerMounts(
  container: DockerContainerInspection,
  names: DockerIsolationNames,
  spec: JobSpec,
): void {
  const repositories = expectedRepositoryMounts(spec);
  const expected = new Map<string, boolean>([
    [WORKER_PATHS.workspace, true],
    [WORKER_PATHS.input, false],
    [WORKER_PATHS.output, true],
    ...repositories.map((mount): [string, boolean] => [mount.path, mount.writable]),
  ]);
  const mounts = container.Mounts ?? [];
  if (mounts.length !== expected.size) throw isolationError();
  for (const mount of mounts) {
    if (
      mount.Type !== "volume" ||
      mount.Name !== names.storageVolume ||
      !mount.Destination ||
      expected.get(mount.Destination) !== mount.RW
    ) {
      throw isolationError();
    }
  }
  const requested = container.HostConfig?.Mounts ?? [];
  const expectedRequested = new Map<string, { readOnly: boolean; subpath: string }>([
    [WORKER_PATHS.workspace, { readOnly: false, subpath: "workspace" }],
    [WORKER_PATHS.input, { readOnly: true, subpath: "input" }],
    [WORKER_PATHS.output, { readOnly: false, subpath: "output" }],
    ...repositories.map((mount): [string, { readOnly: boolean; subpath: string }] => [
      mount.path,
      { readOnly: !mount.writable, subpath: mount.subpath },
    ]),
  ]);
  if (requested.length !== expectedRequested.size) throw isolationError();
  for (const mount of requested) {
    const expectedMount = mount.Target ? expectedRequested.get(mount.Target) : undefined;
    if (
      mount.Type !== "volume" ||
      mount.Source !== names.storageVolume ||
      !expectedMount ||
      Boolean(mount.ReadOnly) !== expectedMount.readOnly ||
      mount.VolumeOptions?.NoCopy !== true ||
      mount.VolumeOptions.Subpath !== expectedMount.subpath
    ) {
      throw isolationError();
    }
  }
}

export function assertWorkerContainerInspection(
  container: DockerContainerInspection,
  spec: JobSpec,
  expectedCapability: string,
  networkKeeperId?: string,
  expectedMcpToken?: string,
): void {
  validateSpec(spec);
  const names = isolationNames(spec.runId);
  const host = container.HostConfig;
  const security = host?.SecurityOpt ?? [];
  const wardbyEnvironment = (container.Config?.Env ?? []).filter((value) => value.startsWith("WARDBY_"));
  if (
    container.Config?.User !== `${CODING_WORKER_UID}:${CODING_WORKER_GID}` ||
    container.Config?.Image !== spec.image ||
    !hasResourceLabels(container.Config.Labels, spec.runId) ||
    host?.ReadonlyRootfs !== true ||
    host.Privileged !== false ||
    (host.Binds?.length ?? 0) !== 0 ||
    (host.CapAdd?.length ?? 0) !== 0 ||
    !host.CapDrop?.includes("ALL") ||
    host.CgroupnsMode !== "private" ||
    host.IpcMode !== "none" ||
    host.Init !== true ||
    host.Memory !== spec.limits.memoryMb * 1024 * 1024 ||
    host.MemorySwap !== host.Memory ||
    host.PidsLimit !== spec.limits.pids ||
    host.NanoCpus !== Math.round(spec.limits.cpus * 1_000_000_000) ||
    host.ShmSize !== 16 * 1024 * 1024 ||
    !workerNetworkAttested(container, spec, networkKeeperId) ||
    host.PidMode !== "" ||
    host.RestartPolicy?.Name !== "no" ||
    host.LogConfig?.Type !== "local" ||
    host.LogConfig.Config?.["max-size"] !== "1m" ||
    host.LogConfig.Config?.["max-file"] !== "2" ||
    !security.includes("no-new-privileges=true") ||
    !security.includes("seccomp=builtin") ||
    (host.Devices?.length ?? 0) !== 0 ||
    (host.DeviceRequests?.length ?? 0) !== 0 ||
    (host.Dns?.length ?? 0) !== 0 ||
    (host.DnsOptions?.length ?? 0) !== 0 ||
    (host.DnsSearch?.length ?? 0) !== 0 ||
    (host.ExtraHosts?.length ?? 0) !== 0 ||
    (host.GroupAdd?.length ?? 0) !== 0 ||
    Object.keys(host.PortBindings ?? {}).length !== 0 ||
    host.PublishAllPorts !== false ||
    Object.keys(container.NetworkSettings?.Ports ?? {}).length !== 0
  ) {
    throw isolationError();
  }
  if (!agentEnvironmentMatches(wardbyEnvironment, spec, expectedCapability, expectedMcpToken)) {
    throw isolationError();
  }
  const tmpfs = host.Tmpfs ?? {};
  if (!tmpfs["/tmp"]?.includes("noexec") || !tmpfs["/home/wardby"]?.includes("noexec")) throw isolationError();
  assertExactWorkerMounts(container, names, spec);
}

/** Docker reports an --add-host entry as `name:ip` (older) or `name=ip` (newer); same set, same order. */
function sameHostEntries(actual: readonly string[] | null | undefined, expected: readonly string[]): boolean {
  const reported = (actual ?? []).map((entry) => entry.replace("=", ":"));
  return reported.length === expected.length && reported.every((entry, index) => entry === expected[index]);
}

export function assertExactMountSet(
  container: DockerContainerInspection,
  names: DockerIsolationNames,
  expected: ReadonlyArray<{ path: string; writable: boolean; subpath: string }>,
): void {
  const mounts = container.Mounts ?? [];
  const requested = container.HostConfig?.Mounts ?? [];
  if (mounts.length !== expected.length || requested.length !== expected.length) throw isolationError();
  for (const item of expected) {
    const mount = mounts.find((value) => value.Destination === item.path);
    const request = requested.find((value) => value.Target === item.path);
    if (
      mount?.Type !== "volume" ||
      mount.Name !== names.storageVolume ||
      mount.RW !== item.writable ||
      request?.Type !== "volume" ||
      request.Source !== names.storageVolume ||
      Boolean(request.ReadOnly) === item.writable ||
      request.VolumeOptions?.NoCopy !== true ||
      request.VolumeOptions.Subpath !== item.subpath
    )
      throw isolationError();
  }
}

function assertClaudeContainerBaseline(
  container: DockerContainerInspection,
  image: string,
  spec: JobSpec,
  limits: { cpus: number; memoryMb: number; pids: number },
): void {
  const host = container.HostConfig;
  const security = host?.SecurityOpt ?? [];
  if (
    container.Config?.User !== `${CODING_WORKER_UID}:${CODING_WORKER_GID}` ||
    container.Config.Image !== image ||
    !hasResourceLabels(container.Config.Labels, spec.runId) ||
    host?.ReadonlyRootfs !== true ||
    host.Privileged !== false ||
    (host.Binds?.length ?? 0) !== 0 ||
    (host.CapAdd?.length ?? 0) !== 0 ||
    !host.CapDrop?.includes("ALL") ||
    host.CgroupnsMode !== "private" ||
    host.IpcMode !== "none" ||
    host.Init !== true ||
    host.Memory !== limits.memoryMb * 1024 * 1024 ||
    host.MemorySwap !== host.Memory ||
    // cgroup v2 hosts may report this as null after accepting the explicit
    // no-swappiness request; MemorySwap still attests that swap is disabled.
    (host.MemorySwappiness !== 0 && host.MemorySwappiness !== null) ||
    host.PidsLimit !== limits.pids ||
    host.NanoCpus !== Math.round(limits.cpus * 1_000_000_000) ||
    host.ShmSize !== 16 * 1024 * 1024 ||
    host.PidMode !== "" ||
    host.RestartPolicy?.Name !== "no" ||
    host.LogConfig?.Type !== "local" ||
    host.LogConfig.Config?.["max-size"] !== "1m" ||
    host.LogConfig.Config?.["max-file"] !== "2" ||
    !security.includes("no-new-privileges=true") ||
    !security.includes("seccomp=builtin") ||
    (host.Devices?.length ?? 0) !== 0 ||
    (host.DeviceRequests?.length ?? 0) !== 0 ||
    (host.Dns?.length ?? 0) !== 0 ||
    (host.DnsOptions?.length ?? 0) !== 0 ||
    (host.DnsSearch?.length ?? 0) !== 0 ||
    (host.ExtraHosts?.length ?? 0) !== 0 ||
    (host.GroupAdd?.length ?? 0) !== 0 ||
    Object.keys(host.PortBindings ?? {}).length !== 0 ||
    host.PublishAllPorts !== false ||
    !host.Tmpfs?.["/tmp"]?.includes("noexec") ||
    !host.Tmpfs?.["/home/wardby"]?.includes("noexec")
  )
    throw isolationError();
}

export function assertClaudeAgentContainerInspection(
  container: DockerContainerInspection,
  spec: JobSpec,
  expectedCapability: string,
  expectedMcpToken?: string,
): void {
  validateSpec(spec);
  if (spec.provider !== "claude-code") throw isolationError();
  const names = isolationNames(spec.runId);
  assertClaudeContainerBaseline(container, spec.image, spec, claudeAgentLimits(spec));
  const environment = (container.Config?.Env ?? []).filter((value) => value.startsWith("WARDBY_"));
  if (!agentEnvironmentMatches(environment, spec, expectedCapability, expectedMcpToken)) throw isolationError();
  assertExactMountSet(container, names, [
    { path: WORKER_PATHS.input, writable: false, subpath: "input" },
    { path: WORKER_PATHS.output, writable: true, subpath: "output" },
    { path: WORKER_PATHS.tool, writable: true, subpath: "tool" },
  ]);
  // The agent holds the capability: always on the run network only, never in the keeper's namespace.
  if (
    container.HostConfig?.NetworkMode !== names.network ||
    Object.keys(container.NetworkSettings?.Networks ?? {}).join(",") !== names.network
  )
    throw isolationError();
}

export function assertClaudeToolRunnerContainerInspection(
  container: DockerContainerInspection,
  spec: JobSpec,
  expectedSetup: string,
  networkKeeperId?: string,
): void {
  validateSpec(spec);
  if (spec.provider !== "claude-code" || !spec.toolImage) throw isolationError();
  const names = isolationNames(spec.runId);
  assertClaudeContainerBaseline(container, spec.toolImage, spec, claudeToolLimits(spec));
  const environment = (container.Config?.Env ?? []).filter((value) => value.startsWith("WARDBY_"));
  if (environment.length !== 1 || environment[0] !== `${CLAUDE_TOOL_SETUP_ENV}=${expectedSetup}`)
    throw isolationError();
  if (!workerNetworkAttested(container, spec, networkKeeperId)) throw isolationError();
  assertExactMountSet(container, names, [
    { path: WORKER_PATHS.workspace, writable: true, subpath: "workspace" },
    ...expectedRepositoryMounts(spec),
    { path: WORKER_PATHS.tool, writable: true, subpath: "tool" },
    ...(specToolchain(spec) ? [{ path: TOOLCHAIN_AGENT_PATH, writable: false, subpath: "cmd" }] : []),
  ]);
}
