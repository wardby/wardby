import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CLAUDE_CONFIG_DIR } from "../../claude-coding-worker/driver.js";
import {
  assertDockerHostSupportsIsolation,
  assertClaudeAgentContainerInspection,
  assertClaudeToolRunnerContainerInspection,
  assertIsolationNetworkInspection,
  assertNetworkKeeperContainerInspection,
  buildClaudeAgentCreateArgs,
  buildClaudeToolRunnerCreateArgs,
  CLAUDE_CONFIG_PATH,
  CLAUDE_CONFIG_SCRATCH_MIB,
  buildNetworkKeeperCreateArgs,
  assertWorkerContainerInspection,
  buildDockerIsolationPlan,
  dockerSupportsServicesFor,
  buildWorkerCreateArgs,
  claudeToolLimits,
  isImmutableDockerImage,
  isolationNames,
  isolationToken,
  NETWORK_KEEPER_SCRIPT,
  WORKER_PATHS,
  type DockerContainerInspection,
} from "./docker-isolation.js";
import type { JobSpec } from "./types.js";
import { BUILTIN_CODING_SERVICES } from "../../coding/services/builtins.js";
import {
  CodingServiceDefinitionSchema,
  resolvedFromDefinition,
  type ResolvedToolchainService,
} from "../../coding/services/catalog.js";
import { validateDockerServices } from "./docker-services.js";

const image = `registry.example/wardby-worker@sha256:${"a".repeat(64)}`;
const runHash = createHash("sha256").update("run-sensitive-name").digest("hex");
const spec: JobSpec = {
  kind: "coding-agent",
  runId: "run-sensitive-name",
  image,
  inputArtifact: "/host/secret/input.json",
  timeoutSec: 900,
  limits: { cpus: 1.5, memoryMb: 1024, pids: 64, diskMb: 512 },
  labels: { untrusted: "do-not-expand" },
};

function validWorkerInspection(): DockerContainerInspection {
  const names = isolationNames(spec.runId);
  return {
    Config: {
      User: "10001:10001",
      Image: image,
      Env: ["WARDBY_PROXY_URL=http://wardby-proxy:8787", "WARDBY_RUN_CAPABILITY=test-capability"],
      Labels: {
        "io.wardby.managed": "true",
        "io.wardby.component": "coding-worker",
        "io.wardby.run-sha256": runHash,
      },
    },
    HostConfig: {
      Binds: null,
      CapAdd: null,
      CapDrop: ["ALL"],
      CgroupnsMode: "private",
      CpuPeriod: 100_000,
      CpuQuota: 150_000,
      Devices: [],
      DeviceRequests: null,
      Dns: [],
      DnsOptions: [],
      DnsSearch: [],
      ExtraHosts: null,
      GroupAdd: null,
      Init: true,
      IpcMode: "none",
      LogConfig: { Type: "local", Config: { "max-size": "1m", "max-file": "2" } },
      Memory: 1024 * 1024 * 1024,
      MemorySwap: 1024 * 1024 * 1024,
      MemorySwappiness: 0,
      NetworkMode: names.network,
      NanoCpus: 1_500_000_000,
      PidsLimit: 64,
      PidMode: "",
      PortBindings: {},
      Privileged: false,
      PublishAllPorts: false,
      ReadonlyRootfs: true,
      RestartPolicy: { Name: "no" },
      SecurityOpt: ["no-new-privileges=true", "seccomp=builtin"],
      ShmSize: 16 * 1024 * 1024,
      Tmpfs: { "/tmp": "rw,noexec", "/home/wardby": "rw,noexec" },
      Mounts: [
        {
          Type: "volume",
          Source: names.storageVolume,
          Target: WORKER_PATHS.workspace,
          VolumeOptions: { NoCopy: true, Subpath: "workspace" },
        },
        {
          Type: "volume",
          Source: names.storageVolume,
          Target: WORKER_PATHS.input,
          ReadOnly: true,
          VolumeOptions: { NoCopy: true, Subpath: "input" },
        },
        {
          Type: "volume",
          Source: names.storageVolume,
          Target: WORKER_PATHS.output,
          VolumeOptions: { NoCopy: true, Subpath: "output" },
        },
      ],
    },
    Mounts: [
      { Type: "volume", Name: names.storageVolume, Destination: WORKER_PATHS.workspace, RW: true },
      { Type: "volume", Name: names.storageVolume, Destination: WORKER_PATHS.input, RW: false },
      { Type: "volume", Name: names.storageVolume, Destination: WORKER_PATHS.output, RW: true },
    ],
    NetworkSettings: { Networks: { [names.network]: {} }, Ports: {} },
  };
}

describe("Docker MCP token delivery", () => {
  const TOKEN = `rmt_${"m".repeat(43)}`;
  const claude = {
    ...spec,
    provider: "claude-code" as const,
    toolImage: `registry.example/wardby-tools@sha256:${"b".repeat(64)}`,
    limits: { ...spec.limits, pids: 128 },
  };
  const envNames = (args: string[]) => args.filter((_value, index) => args[index - 1] === "--env");
  const withEnv = (extra: string[]): DockerContainerInspection => {
    const inspection = validWorkerInspection();
    inspection.Config!.Env = [...inspection.Config!.Env!, ...extra];
    return inspection;
  };

  it("names WARDBY_MCP_TOKEN on the agent's command line, never its value, only for a run with MCP tools", () => {
    expect(envNames(buildWorkerCreateArgs({ ...spec, mcpTools: true }))).toEqual([
      "WARDBY_PROXY_URL=http://wardby-proxy:8787",
      "WARDBY_RUN_CAPABILITY",
      "WARDBY_MCP_TOKEN",
    ]);
    expect(envNames(buildClaudeAgentCreateArgs({ ...claude, mcpTools: true }))).toContain("WARDBY_MCP_TOKEN");
    expect(buildWorkerCreateArgs(spec)).not.toContain("WARDBY_MCP_TOKEN");
    expect(buildClaudeAgentCreateArgs(claude)).not.toContain("WARDBY_MCP_TOKEN");
    expect(JSON.stringify(buildDockerIsolationPlan({ ...spec, mcpTools: true }, "proxy"))).not.toContain("rmt_");
  });

  it("never gives Claude's tool runner the token", () => {
    expect(buildClaudeToolRunnerCreateArgs({ ...claude, mcpTools: true }).join(" ")).not.toContain("MCP");
  });

  it("attests the exact token on a run with MCP tools, and refuses one on a run without", () => {
    const mcp = { ...spec, mcpTools: true as const };
    expect(() =>
      assertWorkerContainerInspection(withEnv([`WARDBY_MCP_TOKEN=${TOKEN}`]), mcp, "test-capability", undefined, TOKEN),
    ).not.toThrow();
    // Missing, different, or not expected.
    expect(() =>
      assertWorkerContainerInspection(validWorkerInspection(), mcp, "test-capability", undefined, TOKEN),
    ).toThrow("docker_isolation_unsupported");
    expect(() =>
      assertWorkerContainerInspection(
        withEnv(["WARDBY_MCP_TOKEN=rmt_other"]),
        mcp,
        "test-capability",
        undefined,
        TOKEN,
      ),
    ).toThrow("docker_isolation_unsupported");
    expect(() =>
      assertWorkerContainerInspection(withEnv([`WARDBY_MCP_TOKEN=${TOKEN}`]), mcp, "test-capability"),
    ).toThrow("docker_isolation_unsupported");
    expect(() =>
      assertWorkerContainerInspection(withEnv([`WARDBY_MCP_TOKEN=${TOKEN}`]), spec, "test-capability"),
    ).toThrow("docker_isolation_unsupported");
  });

  it("refuses an mcpTools flag that is not true", () => {
    expect(() => buildWorkerCreateArgs({ ...spec, mcpTools: false as unknown as true })).toThrow(
      "docker_isolation_unsupported",
    );
  });
});

describe("Docker isolation policy", () => {
  it("builds opaque names and fixed arguments without expanding untrusted values", () => {
    const plan = buildDockerIsolationPlan(spec, "trusted-proxy");
    const args = JSON.stringify(plan);
    expect(plan.names).toEqual(isolationNames(spec.runId));
    expect(plan.deadlineMs).toBe(900_000);
    expect(args).not.toContain(spec.runId);
    expect(args).not.toContain(spec.inputArtifact);
    expect(args).not.toContain("do-not-expand");
    expect(plan.workerCreateArgs).toContain("WARDBY_RUN_CAPABILITY");
    expect(args).not.toContain("rrp_");
  });

  it("requires immutable images and bounded resources", () => {
    expect(() => buildWorkerCreateArgs({ ...spec, image: "wardby-worker:latest" })).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() => buildWorkerCreateArgs({ ...spec, limits: { ...spec.limits, pids: 0 } })).toThrow(
      "docker_isolation_unsupported",
    );
  });

  it("uses only the three fixed worker mounts and does not expose Git metadata", () => {
    const args = buildWorkerCreateArgs(spec);
    const mounts = args.filter((value) => value.startsWith("type=volume"));
    expect(mounts).toHaveLength(3);
    expect(mounts).toEqual([
      expect.stringContaining(`dst=${WORKER_PATHS.workspace},volume-subpath=workspace`),
      expect.stringContaining(`dst=${WORKER_PATHS.input},volume-subpath=input`),
      expect.stringContaining(`dst=${WORKER_PATHS.output},volume-subpath=output`),
    ]);
    expect(mounts[0]).not.toContain("readonly");
    expect(mounts[1]).toContain("readonly");
    expect(mounts[2]).not.toContain("readonly");
    expect(args.join(" ")).not.toContain(`dst=${WORKER_PATHS.git}`);
    expect(args).not.toContain("--volume");
  });

  it("gives Claude's agent only input, output, and a socket while the tool runner gets only workspace and socket", () => {
    const claude = {
      ...spec,
      provider: "claude-code" as const,
      toolImage: `registry.example/wardby-tools@sha256:${"b".repeat(64)}`,
      limits: { ...spec.limits, pids: 128 },
    };
    const agent = buildClaudeAgentCreateArgs(claude);
    const tools = buildClaudeToolRunnerCreateArgs(claude);
    const agentMounts = agent.filter((value) => value.startsWith("type=volume"));
    const toolMounts = tools.filter((value) => value.startsWith("type=volume"));
    expect(agentMounts).toEqual([
      expect.stringContaining(`dst=${WORKER_PATHS.input},volume-subpath=input`),
      expect.stringContaining(`dst=${WORKER_PATHS.output},volume-subpath=output`),
      expect.stringContaining(`dst=${WORKER_PATHS.tool},volume-subpath=tool`),
    ]);
    expect(toolMounts).toEqual([
      expect.stringContaining(`dst=${WORKER_PATHS.workspace},volume-subpath=workspace`),
      expect.stringContaining(`dst=${WORKER_PATHS.tool},volume-subpath=tool`),
    ]);
    expect(agentMounts.join(" ")).not.toContain(WORKER_PATHS.workspace);
    expect(toolMounts.join(" ")).not.toContain(WORKER_PATHS.input);
    expect(toolMounts.join(" ")).not.toContain(WORKER_PATHS.output);
    expect(agent).toContain("WARDBY_RUN_CAPABILITY");
    expect(tools.join(" ")).not.toContain("WARDBY_RUN_CAPABILITY");
    expect(tools[tools.indexOf("--network") + 1]).toBe(isolationNames(claude.runId).network);
    expect(tools.filter((_value, index) => tools[index - 1] === "--env")).toEqual(["WARDBY_TOOL_SETUP"]);
  });

  it("gives a session-resume run's Claude config dir its own tmpfs, off /tmp's budget", () => {
    const claude = {
      ...spec,
      provider: "claude-code" as const,
      toolImage: `registry.example/wardby-tools@sha256:${"b".repeat(64)}`,
      limits: { ...spec.limits, pids: 128 },
    };
    const tmpfs = (args: string[]) => args.filter((_value, index) => args[index - 1] === "--tmpfs");
    const resumed = tmpfs(buildClaudeAgentCreateArgs({ ...claude, sessionResume: true }));
    expect(resumed).toContain(
      `${CLAUDE_CONFIG_PATH}:rw,noexec,nosuid,nodev,size=${CLAUDE_CONFIG_SCRATCH_MIB}m,uid=10001,gid=10001,mode=0700`,
    );
    expect(tmpfs(buildClaudeAgentCreateArgs(claude)).join(" ")).not.toContain(CLAUDE_CONFIG_PATH);
    expect(tmpfs(buildClaudeToolRunnerCreateArgs({ ...claude, sessionResume: true })).join(" ")).not.toContain(
      CLAUDE_CONFIG_PATH,
    );
    expect(() => buildWorkerCreateArgs({ ...spec, sessionResume: true })).toThrow("docker_isolation_unsupported");
    expect(CLAUDE_CONFIG_PATH).toBe(CLAUDE_CONFIG_DIR);
  });

  it("gives Claude's tool runner 64 PIDs and refuses a run that would leave the agent fewer than 32", () => {
    const claude = {
      ...spec,
      provider: "claude-code" as const,
      toolImage: `registry.example/wardby-tools@sha256:${"b".repeat(64)}`,
      limits: { ...spec.limits, pids: 96 },
    };
    const tools = buildClaudeToolRunnerCreateArgs(claude);
    const agent = buildClaudeAgentCreateArgs(claude);
    expect(tools[tools.indexOf("--pids-limit") + 1]).toBe("64");
    expect(agent[agent.indexOf("--pids-limit") + 1]).toBe("32");
    const tooFew = { ...claude, limits: { ...claude.limits, pids: 95 } };
    expect(() => buildClaudeToolRunnerCreateArgs(tooFew)).toThrow("docker_isolation_unsupported");
    expect(() => buildClaudeAgentCreateArgs(tooFew)).toThrow("docker_isolation_unsupported");
  });

  it("fails closed when mandatory host features are absent", () => {
    const supported = {
      OSType: "linux",
      CgroupVersion: "2",
      MemoryLimit: true,
      SwapLimit: true,
      CpuCfsQuota: true,
      PidsLimit: true,
      SecurityOptions: ["name=seccomp,profile=builtin"],
      Plugins: { Volume: ["local"], Network: ["bridge"] },
    };
    expect(() => assertDockerHostSupportsIsolation(supported)).not.toThrow();
    for (const change of [
      { OSType: "windows" },
      { CgroupVersion: "1" },
      { PidsLimit: false },
      { SecurityOptions: [] },
    ]) {
      expect(() => assertDockerHostSupportsIsolation({ ...supported, ...change })).toThrow(
        "docker_isolation_unsupported",
      );
    }
  });

  it("attests isolated network settings", () => {
    const network = {
      Name: isolationNames(spec.runId).network,
      Driver: "bridge",
      Internal: true,
      EnableIPv6: false,
      Attachable: false,
      Ingress: false,
      Labels: {
        "io.wardby.managed": "true",
        "io.wardby.component": "coding-worker",
        "io.wardby.run-sha256": runHash,
      },
      Options: {
        "com.docker.network.bridge.gateway_mode_ipv4": "isolated",
        "com.docker.network.bridge.gateway_mode_ipv6": "isolated",
      },
    };
    expect(() => assertIsolationNetworkInspection(network, spec.runId)).not.toThrow();
    expect(() => assertIsolationNetworkInspection({ ...network, Internal: false }, spec.runId)).toThrow(
      "docker_isolation_unsupported",
    );
  });

  it("rejects inspection drift before a worker starts", () => {
    const container = validWorkerInspection();
    expect(() => assertWorkerContainerInspection(container, spec, "test-capability")).not.toThrow();
    expect(() =>
      assertWorkerContainerInspection(
        { ...container, HostConfig: { ...container.HostConfig, Privileged: true } },
        spec,
        "test-capability",
      ),
    ).toThrow("docker_isolation_unsupported");
  });

  it("accepts Docker's cgroup v2 null swappiness report while swap remains disabled", () => {
    const names = isolationNames(spec.runId);
    const claude: JobSpec = {
      ...spec,
      provider: "claude-code",
      toolImage: `registry.example/wardby-tools@sha256:${"b".repeat(64)}`,
      limits: { ...spec.limits, pids: 128 },
    };
    const SETUP = '{"schemaVersion":1,"env":{},"files":[]}';
    const container: DockerContainerInspection = {
      Config: {
        User: "10001:10001",
        Image: claude.toolImage,
        Env: [`WARDBY_TOOL_SETUP=${SETUP}`],
        Labels: {
          "io.wardby.managed": "true",
          "io.wardby.component": "coding-worker",
          "io.wardby.run-sha256": runHash,
        },
      },
      HostConfig: {
        Binds: null,
        CapAdd: null,
        CapDrop: ["ALL"],
        CgroupnsMode: "private",
        Devices: [],
        DeviceRequests: null,
        Dns: [],
        DnsOptions: [],
        DnsSearch: [],
        ExtraHosts: null,
        GroupAdd: null,
        Init: true,
        IpcMode: "none",
        LogConfig: { Type: "local", Config: { "max-size": "1m", "max-file": "2" } },
        Memory: Math.floor(claude.limits.memoryMb / 3) * 1024 * 1024,
        MemorySwap: Math.floor(claude.limits.memoryMb / 3) * 1024 * 1024,
        MemorySwappiness: null,
        NetworkMode: names.network,
        NanoCpus: 250_000_000,
        PidsLimit: 64,
        PidMode: "",
        PortBindings: {},
        Privileged: false,
        PublishAllPorts: false,
        ReadonlyRootfs: true,
        RestartPolicy: { Name: "no" },
        SecurityOpt: ["no-new-privileges=true", "seccomp=builtin"],
        ShmSize: 16 * 1024 * 1024,
        Tmpfs: { "/tmp": "rw,noexec", "/home/wardby": "rw,noexec" },
        Mounts: [
          {
            Type: "volume",
            Source: names.storageVolume,
            Target: WORKER_PATHS.workspace,
            VolumeOptions: { NoCopy: true, Subpath: "workspace" },
          },
          {
            Type: "volume",
            Source: names.storageVolume,
            Target: WORKER_PATHS.tool,
            VolumeOptions: { NoCopy: true, Subpath: "tool" },
          },
        ],
      },
      Mounts: [
        { Type: "volume", Name: names.storageVolume, Destination: WORKER_PATHS.workspace, RW: true },
        { Type: "volume", Name: names.storageVolume, Destination: WORKER_PATHS.tool, RW: true },
      ],
      NetworkSettings: { Networks: { [names.network]: {} }, Ports: {} },
    };
    expect(() => assertClaudeToolRunnerContainerInspection(container, claude, SETUP)).not.toThrow();
    for (const tampered of [
      { ...container, Config: { ...container.Config!, Env: [] } },
      {
        ...container,
        Config: { ...container.Config!, Env: [`WARDBY_TOOL_SETUP=${SETUP}`, "WARDBY_RUN_CAPABILITY=rrp_x"] },
      },
      { ...container, HostConfig: { ...container.HostConfig!, NetworkMode: "bridge" } },
      { ...container, NetworkSettings: { Networks: { [names.network]: {}, bridge: {} }, Ports: {} } },
    ]) {
      expect(() => assertClaudeToolRunnerContainerInspection(tampered, claude, SETUP)).toThrow();
    }
  });
});

const POSTGRES = resolvedFromDefinition(
  BUILTIN_CODING_SERVICES.find((service) => service.name === "postgres" && service.version === "16")!,
);
const withServices: JobSpec = { ...spec, services: [POSTGRES] };
const KEEPER_ID = "f".repeat(64);
const isolationLabels = {
  "io.wardby.managed": "true",
  "io.wardby.component": "coding-worker",
  "io.wardby.run-sha256": runHash,
};

function flagValues(args: readonly string[], flag: string): string[] {
  return args.flatMap((value, index) => (value === flag ? [args[index + 1] ?? ""] : []));
}

function validNetworkKeeperInspection(): DockerContainerInspection {
  const names = isolationNames(spec.runId);
  return {
    Id: KEEPER_ID,
    Config: {
      User: "10001:10001",
      Image: image,
      Labels: isolationLabels,
      Entrypoint: ["node"],
      Cmd: ["-e", NETWORK_KEEPER_SCRIPT],
    },
    HostConfig: {
      NetworkMode: names.network,
      ReadonlyRootfs: true,
      Privileged: false,
      Binds: null,
      CapAdd: null,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges=true", "seccomp=builtin"],
      CgroupnsMode: "private",
      IpcMode: "none",
      PidMode: "",
      Init: true,
      PidsLimit: 32,
      Memory: 64 * 1024 * 1024,
      MemorySwap: 64 * 1024 * 1024,
      MemorySwappiness: 0,
      NanoCpus: 100_000_000,
      RestartPolicy: { Name: "no" },
      LogConfig: { Type: "local", Config: { "max-size": "1m", "max-file": "2" } },
      Devices: [],
      DeviceRequests: null,
      GroupAdd: null,
      Dns: [],
      DnsOptions: [],
      DnsSearch: [],
      ExtraHosts: null,
      PortBindings: {},
      PublishAllPorts: false,
    },
    Mounts: [],
    NetworkSettings: { Networks: { [names.network]: {} }, Ports: {} },
  };
}

const claudeWithServices: JobSpec = {
  ...withServices,
  provider: "claude-code",
  toolImage: `registry.example/wardby-tools@sha256:${"b".repeat(64)}`,
  // A Claude run needs at least 96 PIDs (its tool runner takes 64).
  limits: { ...spec.limits, pids: 128 },
};
const { services: _claudeServices, ...claudeWithoutServices } = claudeWithServices;
const TOOL_SETUP = '{"schemaVersion":1,"env":{},"files":[]}';

/** A Claude agent or tool runner as Docker reports it, with the given network mode and networks. */
function claudeInspection(role: "agent" | "tool", networkMode: string, networks: string[]): DockerContainerInspection {
  const names = isolationNames(spec.runId);
  const tool = claudeToolLimits(claudeWithServices);
  const limits =
    role === "tool"
      ? tool
      : {
          cpus: claudeWithServices.limits.cpus - tool.cpus,
          memoryMb: claudeWithServices.limits.memoryMb - tool.memoryMb,
          pids: claudeWithServices.limits.pids - tool.pids,
        };
  const mounts: Array<[string, boolean, string]> =
    role === "tool"
      ? [
          [WORKER_PATHS.workspace, true, "workspace"],
          [WORKER_PATHS.tool, true, "tool"],
        ]
      : [
          [WORKER_PATHS.input, false, "input"],
          [WORKER_PATHS.output, true, "output"],
          [WORKER_PATHS.tool, true, "tool"],
        ];
  return {
    Config: {
      User: "10001:10001",
      Image: role === "tool" ? claudeWithServices.toolImage : claudeWithServices.image,
      Env:
        role === "tool"
          ? [`WARDBY_TOOL_SETUP=${TOOL_SETUP}`]
          : ["WARDBY_PROXY_URL=http://wardby-proxy:8787", "WARDBY_RUN_CAPABILITY=test-capability"],
      Labels: isolationLabels,
    },
    HostConfig: {
      Binds: null,
      CapAdd: null,
      CapDrop: ["ALL"],
      CgroupnsMode: "private",
      Devices: [],
      DeviceRequests: null,
      Dns: [],
      DnsOptions: [],
      DnsSearch: [],
      ExtraHosts: null,
      GroupAdd: null,
      Init: true,
      IpcMode: "none",
      LogConfig: { Type: "local", Config: { "max-size": "1m", "max-file": "2" } },
      Memory: limits.memoryMb * 1024 * 1024,
      MemorySwap: limits.memoryMb * 1024 * 1024,
      MemorySwappiness: 0,
      NetworkMode: networkMode,
      NanoCpus: Math.round(limits.cpus * 1_000_000_000),
      PidsLimit: limits.pids,
      PidMode: "",
      PortBindings: {},
      Privileged: false,
      PublishAllPorts: false,
      ReadonlyRootfs: true,
      RestartPolicy: { Name: "no" },
      SecurityOpt: ["no-new-privileges=true", "seccomp=builtin"],
      ShmSize: 16 * 1024 * 1024,
      Tmpfs: { "/tmp": "rw,noexec", "/home/wardby": "rw,noexec" },
      Mounts: mounts.map(([Target, writable, Subpath]) => ({
        Type: "volume",
        Source: names.storageVolume,
        Target,
        ReadOnly: !writable,
        VolumeOptions: { NoCopy: true, Subpath },
      })),
    },
    Mounts: mounts.map(([Destination, RW]) => ({ Type: "volume", Name: names.storageVolume, Destination, RW })),
    NetworkSettings: { Networks: Object.fromEntries(networks.map((network) => [network, {}])), Ports: {} },
  };
}

describe("Docker isolation with services", () => {
  it("names the network keeper with the run's opaque token", () => {
    const token = isolationToken(spec.runId);
    expect(token).toMatch(/^[a-f0-9]{20}$/);
    expect(isolationNames(spec.runId).network).toBe(`wardby-net-${token}`);
    expect(isolationNames(spec.runId).networkKeeperContainer).toBe(`wardby-netns-${token}`);
  });

  it("adds a network keeper and moves the worker into its namespace only for a run with services", () => {
    const plain = buildDockerIsolationPlan(spec, "trusted-proxy");
    expect(plain).not.toHaveProperty("networkKeeperCreateArgs");
    expect(flagValues(plain.workerCreateArgs, "--network")).toEqual([plain.names.network]);

    const plan = buildDockerIsolationPlan(withServices, "trusted-proxy");
    expect(plan.networkKeeperCreateArgs).toEqual(buildNetworkKeeperCreateArgs(withServices));
    expect(flagValues(plan.workerCreateArgs, "--network")).toEqual([`container:${plan.names.networkKeeperContainer}`]);
  });

  it("builds a mount-free, bounded network keeper on the run's internal network", () => {
    const names = isolationNames(spec.runId);
    const args = buildNetworkKeeperCreateArgs(withServices);
    expect(args.slice(0, 4)).toEqual(["container", "create", "--name", names.networkKeeperContainer]);
    expect(flagValues(args, "--network")).toEqual([names.network]);
    expect(flagValues(args, "--user")).toEqual(["10001:10001"]);
    expect(flagValues(args, "--cap-drop")).toEqual(["ALL"]);
    expect(flagValues(args, "--security-opt")).toEqual(["no-new-privileges=true", "seccomp=builtin"]);
    expect(flagValues(args, "--memory")).toEqual(["64m"]);
    expect(flagValues(args, "--pids-limit")).toEqual(["32"]);
    expect(flagValues(args, "--pull")).toEqual(["never"]);
    expect(args).toContain("--read-only");
    for (const forbidden of ["--mount", "--tmpfs", "--env", "--publish", "--dns", "--add-host"]) {
      expect(args).not.toContain(forbidden);
    }
    expect(flagValues(args, "--entrypoint")).toEqual(["node"]);
    expect(args.slice(-3)).toEqual([image, "-e", NETWORK_KEEPER_SCRIPT]);
    expect(() => buildNetworkKeeperCreateArgs(spec)).toThrow("docker_isolation_unsupported");
  });

  it("refuses a docker service for either provider, alone or next to a sidecar", () => {
    const docker = {
      kind: "docker" as const,
      name: "docker",
      version: "29",
      image: `registry.example/wardby-docker-service@sha256:${"d".repeat(64)}`,
      resources: { cpuMillicores: 500, memoryMib: 1024, diskMib: 2048 },
    };
    for (const base of [spec, claudeWithServices]) {
      for (const services of [[docker], [POSTGRES, docker]]) {
        expect(() => buildDockerIsolationPlan({ ...base, services }, "trusted-proxy")).toThrow(
          "docker_isolation_unsupported",
        );
        expect(() => validateDockerServices({ ...base, services })).toThrow("docker_isolation_unsupported");
      }
    }
  });

  it("refuses an empty service list for either provider", () => {
    expect(() => buildDockerIsolationPlan({ ...spec, services: [] }, "trusted-proxy")).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() => buildDockerIsolationPlan({ ...claudeWithServices, services: [] }, "trusted-proxy")).toThrow(
      "docker_isolation_unsupported",
    );
  });

  it("moves only a Claude run's tool runner into the keeper's namespace; its agent stays on the run network", () => {
    const plan = buildDockerIsolationPlan(claudeWithServices, "trusted-proxy");
    const plain = buildDockerIsolationPlan(claudeWithoutServices, "trusted-proxy");
    expect(plan.networkKeeperCreateArgs).toEqual(buildNetworkKeeperCreateArgs(claudeWithServices));
    expect(flagValues(plan.toolCreateArgs!, "--network")).toEqual([`container:${plan.names.networkKeeperContainer}`]);
    expect(flagValues(plan.workerCreateArgs, "--network")).toEqual([plan.names.network]);
    // Nothing else about either container changes: the agent's arguments are identical, and the
    // tool runner's differ only in the --network value.
    expect(plan.workerCreateArgs).toEqual(plain.workerCreateArgs);
    const exceptNetwork = (args: readonly string[]) => args.filter((_value, index) => args[index - 1] !== "--network");
    expect(exceptNetwork(plan.toolCreateArgs!)).toEqual(exceptNetwork(plain.toolCreateArgs!));
    // Still no capability and exactly one variable, by name only.
    expect(plan.toolCreateArgs!.join(" ")).not.toContain("WARDBY_RUN_CAPABILITY");
    expect(flagValues(plan.toolCreateArgs!, "--env")).toEqual(["WARDBY_TOOL_SETUP"]);
  });

  it("attests a services tool runner in the keeper's namespace and nowhere else", () => {
    const names = isolationNames(spec.runId);
    const shared = claudeInspection("tool", `container:${KEEPER_ID}`, []);
    const byName = claudeInspection("tool", `container:${names.networkKeeperContainer}`, []);
    const onRunNetwork = claudeInspection("tool", names.network, [names.network]);
    // Docker reports container:<name> before start and container:<id> after.
    expect(() =>
      assertClaudeToolRunnerContainerInspection(shared, claudeWithServices, TOOL_SETUP, KEEPER_ID),
    ).not.toThrow();
    expect(() => assertClaudeToolRunnerContainerInspection(byName, claudeWithServices, TOOL_SETUP)).not.toThrow();
    // Without services the tool runner stays exactly where it was.
    expect(() =>
      assertClaudeToolRunnerContainerInspection(onRunNetwork, claudeWithoutServices, TOOL_SETUP),
    ).not.toThrow();
    for (const [label, drifted, job, keeperId] of [
      ["another keeper's ID", shared, claudeWithServices, "0".repeat(64)],
      ["the run network while the run has services", onRunNetwork, claudeWithServices, KEEPER_ID],
      [
        "a network of its own besides the keeper's namespace",
        claudeInspection("tool", `container:${KEEPER_ID}`, [names.network]),
        claudeWithServices,
        KEEPER_ID,
      ],
      ["the keeper's namespace in a run without services", shared, claudeWithoutServices, KEEPER_ID],
      ["the host network", claudeInspection("tool", "host", []), claudeWithServices, KEEPER_ID],
      [
        "another container's namespace",
        claudeInspection("tool", `container:${names.workerContainer}`, []),
        claudeWithServices,
        KEEPER_ID,
      ],
    ] as const) {
      expect(() => assertClaudeToolRunnerContainerInspection(drifted, job, TOOL_SETUP, keeperId), label).toThrow(
        "docker_isolation_unsupported",
      );
    }
  });

  it("never lets a Claude agent into the keeper's namespace", () => {
    const names = isolationNames(spec.runId);
    const onRunNetwork = claudeInspection("agent", names.network, [names.network]);
    expect(() =>
      assertClaudeAgentContainerInspection(onRunNetwork, claudeWithServices, "test-capability"),
    ).not.toThrow();
    expect(() =>
      assertClaudeAgentContainerInspection(onRunNetwork, claudeWithoutServices, "test-capability"),
    ).not.toThrow();
    for (const mode of [`container:${KEEPER_ID}`, `container:${names.networkKeeperContainer}`]) {
      expect(() =>
        assertClaudeAgentContainerInspection(
          claudeInspection("agent", mode, []),
          claudeWithServices,
          "test-capability",
        ),
      ).toThrow("docker_isolation_unsupported");
    }
  });

  it("attests the network keeper", () => {
    const keeper = validNetworkKeeperInspection();
    expect(() => assertNetworkKeeperContainerInspection(keeper, withServices)).not.toThrow();
    // cgroup v2 may report the accepted no-swappiness request as null.
    expect(() =>
      assertNetworkKeeperContainerInspection(
        { ...keeper, HostConfig: { ...keeper.HostConfig, MemorySwappiness: null } },
        withServices,
      ),
    ).not.toThrow();
    expect(() => assertNetworkKeeperContainerInspection(keeper, spec)).toThrow("docker_isolation_unsupported");
  });

  const keeper = validNetworkKeeperInspection();
  const keeperHost = (drift: NonNullable<DockerContainerInspection["HostConfig"]>): DockerContainerInspection => ({
    ...keeper,
    HostConfig: { ...keeper.HostConfig, ...drift },
  });
  const keeperConfig = (drift: NonNullable<DockerContainerInspection["Config"]>): DockerContainerInspection => ({
    ...keeper,
    Config: { ...keeper.Config, ...drift },
  });
  it.each<[string, DockerContainerInspection]>([
    ["a mount", { ...keeper, Mounts: [{ Type: "volume", Name: "x", Destination: "/data", RW: true }] }],
    ["another network mode", keeperHost({ NetworkMode: "none" })],
    ["privileged", keeperHost({ Privileged: true })],
    ["another network", { ...keeper, NetworkSettings: { Networks: { bridge: {} }, Ports: {} } }],
    ["another user", keeperConfig({ User: "0:0" })],
    ["another image", keeperConfig({ Image: `registry.example/other@sha256:${"f".repeat(64)}` })],
    ["missing labels", keeperConfig({ Labels: {} })],
    ["another PID limit", keeperHost({ PidsLimit: 64 })],
    ["more memory", keeperHost({ Memory: 128 * 1024 * 1024 })],
    ["capabilities kept", keeperHost({ CapDrop: [] })],
    ["DNS options", keeperHost({ DnsOptions: ["ndots:1"] })],
    ["a DNS search domain", keeperHost({ DnsSearch: ["example.com"] })],
    ["published ports", keeperHost({ PublishAllPorts: true })],
    ["publish-all unreported", keeperHost({ PublishAllPorts: undefined })],
    ["exposed ports", { ...keeper, NetworkSettings: { ...keeper.NetworkSettings, Ports: { "80/tcp": null } } }],
    ["a shared PID namespace", keeperHost({ PidMode: "host" })],
    ["a shareable IPC namespace", keeperHost({ IpcMode: "shareable" })],
    ["the host cgroup namespace", keeperHost({ CgroupnsMode: "host" })],
    ["swap", keeperHost({ MemorySwap: -1 })],
    ["swappiness", keeperHost({ MemorySwappiness: 60 })],
    ["more CPU", keeperHost({ NanoCpus: 1_000_000_000 })],
    ["no init", keeperHost({ Init: false })],
    ["unbounded logs", keeperHost({ LogConfig: { Type: "json-file", Config: {} } })],
    ["a device", keeperHost({ Devices: [{ PathOnHost: "/dev/fuse" }] })],
    ["the image's entrypoint", keeperConfig({ Entrypoint: null })],
    ["another entrypoint", keeperConfig({ Entrypoint: ["sh"] })],
    ["another command", keeperConfig({ Cmd: ["-e", "require('net')"] })],
  ])("refuses a network keeper with %s", (_label, drift) => {
    expect(() => assertNetworkKeeperContainerInspection(drift, withServices)).toThrow("docker_isolation_unsupported");
  });

  it("attests a services worker in the keeper's namespace and nowhere else", () => {
    const names = isolationNames(spec.runId);
    const base = validWorkerInspection();
    const shared: DockerContainerInspection = {
      ...base,
      HostConfig: { ...base.HostConfig, NetworkMode: `container:${KEEPER_ID}` },
      NetworkSettings: { Networks: {}, Ports: {} },
    };
    const byName: DockerContainerInspection = {
      ...shared,
      HostConfig: { ...shared.HostConfig, NetworkMode: `container:${names.networkKeeperContainer}` },
    };
    expect(() => assertWorkerContainerInspection(shared, withServices, "test-capability", KEEPER_ID)).not.toThrow();
    expect(() => assertWorkerContainerInspection(byName, withServices, "test-capability")).not.toThrow();
    expect(() => assertWorkerContainerInspection(shared, withServices, "test-capability", "0".repeat(64))).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() => assertWorkerContainerInspection(base, withServices, "test-capability", KEEPER_ID)).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() => assertWorkerContainerInspection(shared, spec, "test-capability", KEEPER_ID)).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() =>
      assertWorkerContainerInspection(
        { ...shared, NetworkSettings: { Networks: { [names.network]: {} }, Ports: {} } },
        withServices,
        "test-capability",
        KEEPER_ID,
      ),
    ).toThrow("docker_isolation_unsupported");
  });

  it("offers services to every coding provider's runs", () => {
    expect(dockerSupportsServicesFor("codex")).toBe(true);
    expect(dockerSupportsServicesFor("claude-code")).toBe(true);
    expect(dockerSupportsServicesFor("gemini-cli")).toBe(true);
  });
});

describe("Docker isolation parity for runs without services", () => {
  const claude: JobSpec = {
    ...spec,
    provider: "claude-code",
    toolImage: `registry.example/wardby-tools@sha256:${"b".repeat(64)}`,
    // A Claude run needs at least 96 PIDs (its tool runner takes 64).
    limits: { ...spec.limits, pids: 128 },
  };

  // Recorded before services existed on Docker. Never update this snapshot:
  // a run without services must issue exactly these arguments.
  it.each([
    ["codex", spec],
    ["claude-code", claude],
  ])("keeps every %s argument list unchanged", (_label, job) => {
    const { names: _names, ...plan } = buildDockerIsolationPlan(job, "trusted-proxy");
    expect(plan).toMatchSnapshot();
  });
});

describe("isImmutableDockerImage", () => {
  const digest = `@sha256:${"c".repeat(64)}`;

  it.each([
    `sha256:${"c".repeat(64)}`,
    `wardby-worker${digest}`,
    `registry.example/wardby-worker${digest}`,
    `localhost:5001/wardby-coding-worker${digest}`,
    `registry.example.com:443/a/b${digest}`,
  ])("accepts digest-pinned reference %s", (reference) => {
    expect(isImmutableDockerImage(reference)).toBe(true);
  });

  it.each([
    ["a tag before the digest", `wardby-worker:dev${digest}`],
    ["a tag with a numeric value and no path", `wardby-worker:5001${digest}`],
    ["a tag after a registry port", `localhost:5001/wardby-coding-worker:dev${digest}`],
    ["a port on a later path component", `registry.example/team:5001/worker${digest}`],
    ["a port-only first component", `:5001/wardby-worker${digest}`],
    ["an empty port", `localhost:/wardby-worker${digest}`],
    ["a six-digit port", `localhost:500100/wardby-worker${digest}`],
    ["an empty path component", `localhost:5001//wardby-worker${digest}`],
    ["a trailing slash", `localhost:5001/wardby-worker/${digest}`],
    ["a tag without a digest", "localhost:5001/wardby-worker:latest"],
    ["a short digest", `localhost:5001/wardby-worker@sha256:${"c".repeat(63)}`],
  ])("rejects %s", (_label, reference) => {
    expect(isImmutableDockerImage(reference)).toBe(false);
  });
});

describe("Docker isolation with extra repositories (#537)", () => {
  const names = isolationNames(spec.runId);
  const repositories: JobSpec["repositories"] = [
    { name: "base", access: "read", hostPath: "/ws/run-sensitive-name/repos/base/workspace" },
    { name: "tools", access: "write", hostPath: "/ws/run-sensitive-name/repos/tools/workspace" },
  ];
  const codex: JobSpec = { ...spec, repositories };
  const claude: JobSpec = { ...claudeWithoutServices, repositories };
  const readMount = `type=volume,src=${names.storageVolume},dst=/repos/base,volume-subpath=repos/base,volume-nocopy,readonly`;
  const writeMount = `type=volume,src=${names.storageVolume},dst=/repos/tools,volume-subpath=repos/tools,volume-nocopy`;
  const mountsOf = (args: readonly string[]) => flagValues(args, "--mount");

  it("mounts each extra at /repos/<name> in the Codex worker, read links read-only", () => {
    const mounts = mountsOf(buildWorkerCreateArgs(codex));
    expect(mounts).toContain(readMount);
    expect(mounts).toContain(writeMount);
    expect(mounts.indexOf(readMount)).toBeGreaterThan(
      mounts.findIndex((value) => value.includes(`dst=${WORKER_PATHS.workspace},`)),
    );
  });

  it("mounts the same in Claude's tool runner and none in Claude's agent", () => {
    const tools = mountsOf(buildClaudeToolRunnerCreateArgs(claude));
    expect(tools).toContain(readMount);
    expect(tools).toContain(writeMount);
    expect(mountsOf(buildClaudeAgentCreateArgs(claude)).join(" ")).not.toContain("/repos");
  });

  function withRepositoryMounts(
    inspection: DockerContainerInspection,
    baseWritable = false,
  ): DockerContainerInspection {
    const extra: Array<[string, boolean, string]> = [
      ["/repos/base", baseWritable, "repos/base"],
      ["/repos/tools", true, "repos/tools"],
    ];
    return {
      ...inspection,
      HostConfig: {
        ...inspection.HostConfig!,
        Mounts: [
          ...(inspection.HostConfig!.Mounts ?? []),
          ...extra.map(([Target, writable, Subpath]) => ({
            Type: "volume",
            Source: names.storageVolume,
            Target,
            ReadOnly: !writable,
            VolumeOptions: { NoCopy: true, Subpath },
          })),
        ],
      },
      Mounts: [
        ...(inspection.Mounts ?? []),
        ...extra.map(([Destination, RW]) => ({ Type: "volume", Name: names.storageVolume, Destination, RW })),
      ],
    };
  }

  it("attests a Codex worker with exactly its repository mounts", () => {
    const capability = "test-capability";
    expect(() =>
      assertWorkerContainerInspection(withRepositoryMounts(validWorkerInspection()), codex, capability),
    ).not.toThrow();
    expect(() =>
      assertWorkerContainerInspection(withRepositoryMounts(validWorkerInspection(), true), codex, capability),
    ).toThrow("docker_isolation_unsupported");
    // Missing mounts, and mounts a spec without repositories never asked for, are both drift.
    expect(() => assertWorkerContainerInspection(validWorkerInspection(), codex, capability)).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() =>
      assertWorkerContainerInspection(withRepositoryMounts(validWorkerInspection()), spec, capability),
    ).toThrow("docker_isolation_unsupported");
  });

  it("attests Claude's tool runner with exactly its repository mounts", () => {
    const tool = claudeInspection("tool", names.network, [names.network]);
    expect(() =>
      assertClaudeToolRunnerContainerInspection(withRepositoryMounts(tool), claude, TOOL_SETUP),
    ).not.toThrow();
    expect(() =>
      assertClaudeToolRunnerContainerInspection(withRepositoryMounts(tool, true), claude, TOOL_SETUP),
    ).toThrow("docker_isolation_unsupported");
    expect(() => assertClaudeToolRunnerContainerInspection(tool, claude, TOOL_SETUP)).toThrow(
      "docker_isolation_unsupported",
    );
  });

  it("keeps a spec without repositories byte-for-byte unchanged", () => {
    const { names: _a, ...withNone } = buildDockerIsolationPlan(spec, "trusted-proxy");
    const { names: _b, ...withUndefined } = buildDockerIsolationPlan(
      { ...spec, repositories: undefined },
      "trusted-proxy",
    );
    expect(withUndefined).toEqual(withNone);
    // The recorded snapshots under "Docker isolation parity for runs without services" pin these arguments.
  });

  it.each([
    ["an invalid name", [{ name: "Bad/Name", access: "write", hostPath: "/x" }]],
    ["the reserved name", [{ name: "workspace", access: "write", hostPath: "/x" }]],
    ["an unknown access", [{ name: "base", access: "admin", hostPath: "/x" }]],
    ["an empty host path", [{ name: "base", access: "read", hostPath: "" }]],
    ["an extra key", [{ name: "base", access: "read", hostPath: "/x", token: "ghs_x" }]],
    [
      "a duplicate name",
      [
        { name: "base", access: "read", hostPath: "/x" },
        { name: "base", access: "write", hostPath: "/y" },
      ],
    ],
    ["an empty list", []],
    [
      "more than 16 entries",
      Array.from({ length: 17 }, (_value, index) => ({ name: `r${index}`, access: "read", hostPath: "/x" })),
    ],
  ])("refuses a spec with %s", (_label, entries) => {
    const bad = { ...spec, repositories: entries } as unknown as JobSpec;
    expect(() => buildWorkerCreateArgs(bad)).toThrow("docker_isolation_unsupported");
  });
});

describe("Docker isolation with a toolchain (#599)", () => {
  const TOOLCHAIN = resolvedFromDefinition(
    CodingServiceDefinitionSchema.parse({
      name: "python-dev",
      version: "3.13",
      kind: "toolchain",
      image: `registry.example/team-python@sha256:${"c".repeat(64)}`,
      resources: { cpuMillicores: 500, memoryMib: 512, diskMib: 256 },
      hostAliases: ["elastic", "mq.internal"],
    }),
  ) as ResolvedToolchainService;
  const withToolchain: JobSpec = { ...claudeWithServices, services: [POSTGRES, TOOLCHAIN] };
  const storage = isolationNames(withToolchain.runId).storageVolume;

  it("still refuses a docker service next to a toolchain (Kubernetes with gVisor only)", () => {
    const docker = {
      kind: "docker" as const,
      name: "docker",
      version: "29",
      image: `registry.example/wardby-docker-service@sha256:${"d".repeat(64)}`,
      resources: { cpuMillicores: 500, memoryMib: 1024, diskMib: 2048 },
    };
    const services = [TOOLCHAIN, docker];
    expect(() => buildDockerIsolationPlan({ ...withToolchain, services }, "trusted-proxy")).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() => validateDockerServices({ ...withToolchain, services })).toThrow("docker_isolation_unsupported");
  });

  it("puts the toolchain's host aliases on the network keeper, whose /etc/hosts every run container shares", () => {
    expect(flagValues(buildNetworkKeeperCreateArgs(withToolchain), "--add-host")).toEqual([
      "elastic:127.0.0.1",
      "mq.internal:127.0.0.1",
    ]);
    expect(flagValues(buildNetworkKeeperCreateArgs(claudeWithServices), "--add-host")).toEqual([]);
  });

  it("attests exactly those host entries on the network keeper, in either Docker spelling", () => {
    for (const extraHosts of [
      ["elastic:127.0.0.1", "mq.internal:127.0.0.1"],
      ["elastic=127.0.0.1", "mq.internal=127.0.0.1"],
    ]) {
      const inspection = validNetworkKeeperInspection();
      inspection.HostConfig = { ...inspection.HostConfig, ExtraHosts: extraHosts };
      expect(() => assertNetworkKeeperContainerInspection(inspection, withToolchain)).not.toThrow();
    }
    const missing = validNetworkKeeperInspection();
    expect(() => assertNetworkKeeperContainerInspection(missing, withToolchain)).toThrow(
      "docker_isolation_unsupported",
    );
    const extra = validNetworkKeeperInspection();
    extra.HostConfig = { ...extra.HostConfig, ExtraHosts: ["evil:10.0.0.1"] };
    expect(() => assertNetworkKeeperContainerInspection(extra, claudeWithServices)).toThrow(
      "docker_isolation_unsupported",
    );
  });

  it("mounts the agent directory read-only in the tool runner only on a toolchain run", () => {
    expect(flagValues(buildClaudeToolRunnerCreateArgs(withToolchain), "--mount")).toContain(
      `type=volume,src=${storage},dst=/opt/wardby-cmd,volume-subpath=cmd,volume-nocopy,readonly`,
    );
    expect(flagValues(buildClaudeToolRunnerCreateArgs(claudeWithServices), "--mount").join(" ")).not.toContain(
      "volume-subpath=cmd",
    );
  });

  it("refuses a toolchain for Codex, two toolchains, and an alias that takes the coding proxy's name", () => {
    const second = { ...TOOLCHAIN, name: "node-dev" };
    for (const bad of [
      { ...withServices, services: [TOOLCHAIN] },
      { ...withToolchain, services: [TOOLCHAIN, second] },
      { ...withToolchain, services: [{ ...TOOLCHAIN, hostAliases: ["wardby-proxy"] }] },
    ]) {
      expect(() => buildNetworkKeeperCreateArgs(bad)).toThrow("docker_isolation_unsupported");
    }
  });
});

describe("Gemini CLI worker", () => {
  const gemini: JobSpec = {
    ...spec,
    provider: "gemini-cli",
    subAgents: false,
    webTools: "search-and-fetch",
    commandTimeouts: { defaultMs: 120_000, maxMs: 120_000 },
  };
  const envs = (args: string[]) => args.flatMap((arg, i) => (args[i - 1] === "--env" ? [arg] : []));
  const geminiEnv = [
    "WARDBY_PROXY_URL=http://wardby-proxy:8787",
    "WARDBY_RUN_CAPABILITY=test-capability",
    "WARDBY_SUB_AGENTS=false",
    "WARDBY_WEB_TOOLS=search-and-fetch",
    "WARDBY_COMMAND_TIMEOUT_MS=120000",
  ];
  const workerWithEnv = (env: string[]): DockerContainerInspection => {
    const inspection = validWorkerInspection();
    inspection.Config!.Env = [...env, "PATH=/usr/local/bin:/usr/bin"];
    return inspection;
  };

  it("runs as one container, like Codex, with its run settings as literal --env values", () => {
    const args = buildWorkerCreateArgs(gemini);
    expect(envs(args)).toEqual([
      "WARDBY_PROXY_URL=http://wardby-proxy:8787",
      "WARDBY_RUN_CAPABILITY",
      "WARDBY_SUB_AGENTS=false",
      "WARDBY_WEB_TOOLS=search-and-fetch",
      "WARDBY_COMMAND_TIMEOUT_MS=120000",
    ]);
    // The same hardening as Codex's worker: only the run-settings --env pairs differ.
    const codex = buildWorkerCreateArgs(spec);
    const withoutSettings = args.filter(
      (arg, i) =>
        !/^WARDBY_(SUB_AGENTS|WEB_TOOLS|COMMAND_TIMEOUT_MS)=/.test(arg) &&
        !/^WARDBY_(SUB_AGENTS|WEB_TOOLS|COMMAND_TIMEOUT_MS)=/.test(args[i + 1] ?? ""),
    );
    expect(withoutSettings).toEqual(codex);
    expect(args).toContain("--read-only");
    expect(args).toContain("--init");
    const plan = buildDockerIsolationPlan(gemini, "wardby-coding-proxy");
    expect(plan.workerCreateArgs).toEqual(args);
    expect(plan.toolCreateArgs).toBeUndefined();
  });

  it("gives Claude Code's agent its sub-agents setting only when on, and Codex nothing new", () => {
    expect(envs(buildClaudeAgentCreateArgs({ ...claudeWithoutServices, subAgents: true }))).toContain(
      "WARDBY_SUB_AGENTS=true",
    );
    // Off: the agent's arguments are exactly what they were before run settings existed.
    expect(envs(buildClaudeAgentCreateArgs(claudeWithoutServices))).toEqual([
      "WARDBY_PROXY_URL=http://wardby-proxy:8787",
      "WARDBY_RUN_CAPABILITY",
    ]);
    expect(buildWorkerCreateArgs(spec).some((arg) => arg.startsWith("WARDBY_SUB_AGENTS"))).toBe(false);
    expect(envs(buildWorkerCreateArgs(spec))).toEqual([
      "WARDBY_PROXY_URL=http://wardby-proxy:8787",
      "WARDBY_RUN_CAPABILITY",
    ]);
  });

  it("attests exactly those variables: a missing, changed or extra one fails", () => {
    expect(() => assertWorkerContainerInspection(workerWithEnv(geminiEnv), gemini, "test-capability")).not.toThrow();
    expect(() =>
      assertWorkerContainerInspection(workerWithEnv(geminiEnv.slice(0, 4)), gemini, "test-capability"),
    ).toThrow("docker_isolation_unsupported");
    expect(() =>
      assertWorkerContainerInspection(
        workerWithEnv([...geminiEnv.slice(0, 4), "WARDBY_COMMAND_TIMEOUT_MS=1"]),
        gemini,
        "test-capability",
      ),
    ).toThrow("docker_isolation_unsupported");
    expect(() =>
      assertWorkerContainerInspection(workerWithEnv([...geminiEnv, "WARDBY_EXTRA=1"]), gemini, "test-capability"),
    ).toThrow("docker_isolation_unsupported");
    // A Codex worker's attestation is unchanged: no run setting expected, an extra one fails.
    expect(() =>
      assertWorkerContainerInspection(workerWithEnv(geminiEnv.slice(0, 2)), spec, "test-capability"),
    ).not.toThrow();
    expect(() =>
      assertWorkerContainerInspection(workerWithEnv(geminiEnv.slice(0, 3)), spec, "test-capability"),
    ).toThrow("docker_isolation_unsupported");
  });

  it("attests Claude Code's agent with its sub-agents setting, and a pre-upgrade agent without one", () => {
    const agent = (extra: string[]) => {
      const inspection = claudeInspection("agent", isolationNames(spec.runId).network, [
        isolationNames(spec.runId).network,
      ]);
      inspection.Config!.Env = [...inspection.Config!.Env!, ...extra];
      return inspection;
    };
    const on = { ...claudeWithoutServices, subAgents: true as const };
    expect(() =>
      assertClaudeAgentContainerInspection(agent(["WARDBY_SUB_AGENTS=true"]), on, "test-capability"),
    ).not.toThrow();
    expect(() => assertClaudeAgentContainerInspection(agent([]), on, "test-capability")).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() =>
      assertClaudeAgentContainerInspection(agent([]), claudeWithoutServices, "test-capability"),
    ).not.toThrow();
    expect(() =>
      assertClaudeAgentContainerInspection(agent(["WARDBY_SUB_AGENTS=true"]), claudeWithoutServices, "test-capability"),
    ).toThrow("docker_isolation_unsupported");
  });

  it("refuses a Gemini spec with a tool image, a toolchain, or settings that don't fit", () => {
    expect(() =>
      buildWorkerCreateArgs({ ...gemini, toolImage: `registry.example/t@sha256:${"b".repeat(64)}` }),
    ).toThrow("docker_isolation_unsupported");
    // Session resume takes nothing extra on Gemini CLI: its session lives in the HOME tmpfs.
    expect(buildWorkerCreateArgs({ ...gemini, sessionResume: true })).toEqual(buildWorkerCreateArgs(gemini));
    expect(() => buildWorkerCreateArgs({ ...gemini, webTools: undefined })).toThrow("docker_isolation_unsupported");
    expect(() => buildWorkerCreateArgs({ ...gemini, commandTimeouts: undefined })).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() => buildWorkerCreateArgs({ ...spec, provider: "codex", subAgents: true })).toThrow(
      "docker_isolation_unsupported",
    );
    expect(() => buildWorkerCreateArgs({ ...spec, provider: "other" as never })).toThrow(
      "docker_isolation_unsupported",
    );
  });
});
