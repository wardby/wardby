import { describe, it, expect } from "vitest";
import {
  loadAuthConfig,
  loadContainerExecutorConfig,
  loadProviderConfig,
  loadBlobStoreConfig,
  loadMcpConfig,
  loadGitHubVcsConfig,
  loadGitHubEventConfig,
  loadGitHubUserAuthConfig,
  loadDbosConfig,
  loadCodingConcurrencyConfig,
  loadCodingResultBundleMaxBytes,
  loadCodingRunRepositoryLimit,
  loadShutdownDrainSeconds,
  loadKubernetesJobConfig,
  loadSubstrateConnectionConfig,
  loadSubstrateJobConfig,
  loadJiraConfig,
  loadSlackConfig,
  loadSlackSignInConfig,
} from "./providers.js";

describe("provider config", () => {
  it("defaults auth to delegating", () => {
    expect(loadProviderConfig({}).auth).toBe("delegating");
  });

  it("accepts self-hosted as an auth kind", () => {
    expect(loadProviderConfig({ AUTH_PROVIDER: "self-hosted" }).auth).toBe("self-hosted");
  });

  it("defaults VCS to GitHub", () => {
    expect(loadProviderConfig({}).vcs).toBe("github");
  });

  it("treats an unset BLOB_STORE as no blob store", () => {
    expect(loadProviderConfig({}).storage).toBeUndefined();
    expect(loadBlobStoreConfig({})).toBeUndefined();
  });

  it("accepts local, gcs and s3 and rejects anything else", () => {
    expect(loadProviderConfig({ BLOB_STORE: "gcs" }).storage).toBe("gcs");
    expect(loadProviderConfig({ BLOB_STORE: "s3" }).storage).toBe("s3");
    expect(() => loadProviderConfig({ BLOB_STORE: "azure" })).toThrow(/BLOB_STORE must be one of/);
  });

  it("requires BLOB_STORE_LOCAL_DIR for the local blob store", () => {
    expect(loadBlobStoreConfig({ BLOB_STORE: "local", BLOB_STORE_LOCAL_DIR: "/var/blobs" })).toEqual({
      kind: "local",
      localDir: "/var/blobs",
    });
    expect(() => loadBlobStoreConfig({ BLOB_STORE: "local" })).toThrow(/BLOB_STORE_LOCAL_DIR/);
  });

  it("requires a bucket for gcs and reads it", () => {
    expect(loadBlobStoreConfig({ BLOB_STORE: "gcs", BLOB_STORE_GCS_BUCKET: " snapshots " })).toEqual({
      kind: "gcs",
      bucket: "snapshots",
    });
    expect(() => loadBlobStoreConfig({ BLOB_STORE: "gcs" })).toThrow(/BLOB_STORE_GCS_BUCKET/);
  });

  it("requires a bucket and region for s3 and reads the optional endpoint", () => {
    const env = { BLOB_STORE: "s3", BLOB_STORE_S3_BUCKET: "snapshots", BLOB_STORE_S3_REGION: "eu-west-1" };
    expect(loadBlobStoreConfig(env)).toEqual({ kind: "s3", bucket: "snapshots", region: "eu-west-1" });
    expect(loadBlobStoreConfig({ ...env, BLOB_STORE_S3_ENDPOINT: "http://minio:9000" })).toEqual({
      kind: "s3",
      bucket: "snapshots",
      region: "eu-west-1",
      endpoint: "http://minio:9000",
    });
    expect(() => loadBlobStoreConfig({ ...env, BLOB_STORE_S3_BUCKET: "" })).toThrow(/BLOB_STORE_S3_BUCKET/);
    expect(() => loadBlobStoreConfig({ ...env, BLOB_STORE_S3_REGION: undefined })).toThrow(/BLOB_STORE_S3_REGION/);
  });
});

describe("loadGitHubVcsConfig", () => {
  it("loads credentials, workspace, API, and positive limits", () => {
    expect(
      loadGitHubVcsConfig({
        GITHUB_APP_ID: "123",
        GITHUB_APP_PRIVATE_KEY: "private-key",
        VCS_WORK_ROOT: "/var/lib/wardby-vcs",
        GITHUB_API_VERSION: "2026-03-10",
        VCS_MAX_CHANGED_FILES: "50",
        VCS_MAX_DIFF_BYTES: "4096",
      }),
    ).toEqual({
      appId: "123",
      privateKey: "private-key",
      workRoot: "/var/lib/wardby-vcs",
      apiVersion: "2026-03-10",
      maxChangedFiles: 50,
      maxDiffBytes: 4096,
    });
  });

  it.each(["0", "-1", "1.5", "nope"])("rejects invalid VCS limits (%s)", (value) => {
    expect(() => loadGitHubVcsConfig({ VCS_MAX_DIFF_BYTES: value })).toThrow(
      "VCS_MAX_DIFF_BYTES must be a positive integer",
    );
  });
});

describe("loadContainerExecutorConfig", () => {
  it("treats empty or blank image variables as unset and trims the rest", () => {
    const image = `worker@sha256:${"a".repeat(64)}`;
    const config = loadContainerExecutorConfig({
      CODING_WORKER_IMAGE: "",
      CODING_CLAUDE_WORKER_IMAGE: `  ${image}  `,
      CODING_CLAUDE_TOOL_RUNNER_IMAGE: " ",
      CODING_WORKER_IMAGE_NODE_PYTHON_3_12: "",
      CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12: "  ",
    });
    expect(config.workerImage).toBeUndefined();
    expect(config.claudeWorkerImage).toBe(image);
    expect(config.claudeToolRunnerImage).toBeUndefined();
    expect(config.additionalWorkerImages).toEqual({});
    expect(config.claudeToolRunnerImages).toEqual({});
  });

  it("loads immutable-worker and resource configuration with safe defaults", () => {
    expect(
      loadContainerExecutorConfig({
        CODING_WORKER_IMAGE: `worker@sha256:${"a".repeat(64)}`,
        CODING_PROXY_CONTAINER: "wardby-proxy",
        CODING_CPUS: "1.5",
      }),
    ).toMatchObject({
      proxyContainer: "wardby-proxy",
      cpus: 1.5,
      memoryMb: 2048,
      pids: 128,
      diskMb: 2048,
      credentialRef: "env:OPENAI_API_KEY",
      anthropicCredentialRef: "env:ANTHROPIC_API_KEY",
    });
  });

  it("loads the separate immutable Claude agent and tool-runner images", () => {
    const config = loadContainerExecutorConfig({
      CODING_CLAUDE_WORKER_IMAGE: `claude-worker@sha256:${"c".repeat(64)}`,
      CODING_CLAUDE_TOOL_RUNNER_IMAGE: `claude-tools@sha256:${"d".repeat(64)}`,
      CODING_ANTHROPIC_CREDENTIAL_REF: "env:ANTHROPIC_KEY",
    });
    expect(config).toMatchObject({
      claudeWorkerImage: `claude-worker@sha256:${"c".repeat(64)}`,
      claudeToolRunnerImage: `claude-tools@sha256:${"d".repeat(64)}`,
      anthropicCredentialRef: "env:ANTHROPIC_KEY",
    });
  });

  it("loads Claude's node-python 3.12 tool-runner image when it is configured", () => {
    const image = `claude-tools-python@sha256:${"e".repeat(64)}`;
    expect(loadContainerExecutorConfig({ CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_12: image })).toMatchObject({
      claudeToolRunnerImages: { "node-python": { "3.12": image } },
    });
    expect(loadContainerExecutorConfig({}).claudeToolRunnerImages).toEqual({});
  });

  it("maps each configured node-python version to its own image for Codex and Claude Code", () => {
    const worker312 = `worker-python@sha256:${"1".repeat(64)}`;
    const worker314 = `worker-python@sha256:${"2".repeat(64)}`;
    const tools313 = `claude-tools-python@sha256:${"3".repeat(64)}`;
    const tools314 = `claude-tools-python@sha256:${"4".repeat(64)}`;
    expect(
      loadContainerExecutorConfig({
        CODING_WORKER_IMAGE_NODE_PYTHON_3_12: worker312,
        CODING_WORKER_IMAGE_NODE_PYTHON_3_14: worker314,
        CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_13: tools313,
        CODING_CLAUDE_TOOL_RUNNER_IMAGE_NODE_PYTHON_3_14: ` ${tools314} `,
      }),
    ).toMatchObject({
      additionalWorkerImages: { "node-python": { "3.12": worker312, "3.14": worker314 } },
      claudeToolRunnerImages: { "node-python": { "3.13": tools313, "3.14": tools314 } },
    });
  });

  it.each(["0", "-1", "nope"])("rejects invalid container CPU limits (%s)", (value) => {
    expect(() => loadContainerExecutorConfig({ CODING_CPUS: value })).toThrow("CODING_CPUS must be a positive");
  });

  it("builds additionalWorkerImages from known CODING_WORKER_IMAGE_* env vars", () => {
    const config = loadContainerExecutorConfig({
      CODING_WORKER_IMAGE_NODE_PYTHON_3_12: `worker-python@sha256:${"b".repeat(64)}`,
    });
    expect(config.additionalWorkerImages).toEqual({
      "node-python": { "3.12": `worker-python@sha256:${"b".repeat(64)}` },
    });
  });

  it("additionalWorkerImages is empty when no toolchain env vars are set", () => {
    const config = loadContainerExecutorConfig({});
    expect(config.additionalWorkerImages).toEqual({});
  });

  it("defaults CODING_MAX_DISK_MB to the effective CODING_DISK_MB and accepts an explicit value in bounds", () => {
    expect(loadContainerExecutorConfig({}).maxDiskMb).toBe(loadContainerExecutorConfig({}).diskMb);
    expect(loadContainerExecutorConfig({ CODING_DISK_MB: "4096" }).maxDiskMb).toBe(4096);
    expect(loadContainerExecutorConfig({ CODING_MAX_DISK_MB: "16384" }).maxDiskMb).toBe(16384);
  });

  it.each(["63", "32769", "1.5", "nope"])("rejects CODING_MAX_DISK_MB out of the 64-32768 bounds (%s)", (value) => {
    expect(() => loadContainerExecutorConfig({ CODING_MAX_DISK_MB: value })).toThrow(
      "CODING_MAX_DISK_MB must be an integer between 64 and 32768",
    );
  });

  it("rejects a CODING_MAX_DISK_MB below the effective CODING_DISK_MB", () => {
    expect(() => loadContainerExecutorConfig({ CODING_DISK_MB: "4096", CODING_MAX_DISK_MB: "2048" })).toThrow(
      "CODING_MAX_DISK_MB (2048) must be at least the effective CODING_DISK_MB (4096)",
    );
  });

  it("accepts CODING_MAX_DISK_MB exactly equal to the effective CODING_DISK_MB", () => {
    expect(loadContainerExecutorConfig({ CODING_DISK_MB: "4096", CODING_MAX_DISK_MB: "4096" }).maxDiskMb).toBe(4096);
  });

  it("defaults CODING_MAX_MEMORY_MB and CODING_MAX_CPUS to the deployment's own pod size (#326)", () => {
    expect(loadContainerExecutorConfig({})).toMatchObject({ maxMemoryMb: 2048, maxCpus: 1 });
    expect(loadContainerExecutorConfig({ CODING_MEMORY_MB: "3072", CODING_CPUS: "1.5" })).toMatchObject({
      maxMemoryMb: 3072,
      maxCpus: 1.5,
    });
    expect(loadContainerExecutorConfig({ CODING_MAX_MEMORY_MB: "8192", CODING_MAX_CPUS: "4" })).toMatchObject({
      maxMemoryMb: 8192,
      maxCpus: 4,
    });
  });

  it.each(["127", "65537", "1.5", "nope"])("rejects CODING_MAX_MEMORY_MB out of the 128-65536 bounds (%s)", (value) => {
    expect(() => loadContainerExecutorConfig({ CODING_MAX_MEMORY_MB: value })).toThrow(
      "CODING_MAX_MEMORY_MB must be an integer between 128 and 65536",
    );
  });

  it.each(["0.05", "33", "", "nope"])("rejects CODING_MAX_CPUS out of the 0.1-32 bounds (%s)", (value) => {
    expect(() => loadContainerExecutorConfig({ CODING_MAX_CPUS: value })).toThrow(
      "CODING_MAX_CPUS must be a number between 0.1 and 32",
    );
  });

  it("rejects ceilings below the deployment's own pod size", () => {
    expect(() => loadContainerExecutorConfig({ CODING_MEMORY_MB: "4096", CODING_MAX_MEMORY_MB: "2048" })).toThrow(
      "CODING_MAX_MEMORY_MB (2048) must be at least the effective CODING_MEMORY_MB (4096)",
    );
    expect(() => loadContainerExecutorConfig({ CODING_CPUS: "2", CODING_MAX_CPUS: "1" })).toThrow(
      "CODING_MAX_CPUS (1) must be at least the effective CODING_CPUS (2)",
    );
  });

  describe("Claude Code per-command timeouts (CODING_BASH_*_TIMEOUT_MS)", () => {
    const timeouts = (env: NodeJS.ProcessEnv) => loadContainerExecutorConfig(env).claudeCommandTimeouts;

    it("defaults both to 600000 when neither is set", () => {
      expect(timeouts({})).toEqual({ defaultMs: 600_000, maxMs: 600_000 });
      expect(loadContainerExecutorConfig({}).claudeCommandMaxRaised).toBe(false);
    });

    it("passes the operator's values through", () => {
      expect(timeouts({ CODING_BASH_DEFAULT_TIMEOUT_MS: "300000", CODING_BASH_MAX_TIMEOUT_MS: "1800000" })).toEqual({
        defaultMs: 300_000,
        maxMs: 1_800_000,
      });
      expect(timeouts({ CODING_BASH_MAX_TIMEOUT_MS: "900000" })).toEqual({ defaultMs: 600_000, maxMs: 900_000 });
    });

    it("raises the max to a default set alone above it, and says so", () => {
      const config = loadContainerExecutorConfig({ CODING_BASH_DEFAULT_TIMEOUT_MS: "1200000" });
      expect(config.claudeCommandTimeouts).toEqual({ defaultMs: 1_200_000, maxMs: 1_200_000 });
      expect(config.claudeCommandMaxRaised).toBe(true);
      // A default below the max's own default leaves the max alone.
      expect(timeouts({ CODING_BASH_DEFAULT_TIMEOUT_MS: "60000" })).toEqual({ defaultMs: 60_000, maxMs: 600_000 });
    });

    it("refuses a max set below the default", () => {
      expect(() =>
        loadContainerExecutorConfig({ CODING_BASH_DEFAULT_TIMEOUT_MS: "300000", CODING_BASH_MAX_TIMEOUT_MS: "200000" }),
      ).toThrow(
        "CODING_BASH_MAX_TIMEOUT_MS (200000) must be at least the effective CODING_BASH_DEFAULT_TIMEOUT_MS (300000)",
      );
    });

    it.each(["999", "7200001", "1.5", "1e6", "-5000", "nope"])(
      "refuses a bad value (%s), naming the variable",
      (value) => {
        for (const name of ["CODING_BASH_DEFAULT_TIMEOUT_MS", "CODING_BASH_MAX_TIMEOUT_MS"]) {
          expect(() => loadContainerExecutorConfig({ [name]: value })).toThrow(
            `${name} must be a whole number of milliseconds from 1000 to 7200000`,
          );
        }
      },
    );

    it("never reads Claude Code's own unprefixed names", () => {
      expect(timeouts({ BASH_DEFAULT_TIMEOUT_MS: "1000", BASH_MAX_TIMEOUT_MS: "1000" })).toEqual({
        defaultMs: 600_000,
        maxMs: 600_000,
      });
    });
  });
});

describe("loadMcpConfig", () => {
  it("defaults to stdio + delegating with loopback bind", () => {
    const c = loadMcpConfig({});
    expect(c.transport).toBe("stdio");
    expect(c.canonicalUri).toBeUndefined();
    expect(c.localPrincipal).toBe("local");
  });

  it("reads http + canonical uri + audience", () => {
    const c = loadMcpConfig({
      MCP_TRANSPORT: "http",
      MCP_HTTP_BIND: "127.0.0.1:8080",
      MCP_CANONICAL_URI: "https://host/mcp",
    });
    expect(c.transport).toBe("http");
    expect(c.httpBind).toEqual({ host: "127.0.0.1", port: 8080 });
    expect(c.canonicalUri).toBe("https://host/mcp");
  });

  it("defaults secretElicitationProtocol to off, and reads it on when explicitly set", () => {
    expect(loadMcpConfig({}).secretElicitationProtocol).toBe(false);
    expect(loadMcpConfig({ MCP_SECRET_ELICITATION_PROTOCOL: "true" }).secretElicitationProtocol).toBe(true);
  });
});

describe("loadDbosConfig", () => {
  it("generates a per-call UUID for the executor id when none is set, rather than leaving it undefined", () => {
    const config = loadDbosConfig({ DATABASE_URL: "postgresql://wardby:wardby@localhost:55432/wardby" });
    expect(config.systemDatabaseUrl).toBe("postgresql://wardby:wardby@localhost:55432/wardby");
    expect(config.schemaName).toBe("dbos");
    // v4 UUID shape: 8-4-4-4-12 hex, third group starts with "4".
    expect(config.executorId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("generates a different id on each call, so two processes never collide by default", () => {
    const a = loadDbosConfig({ DATABASE_URL: "postgresql://x" });
    const b = loadDbosConfig({ DATABASE_URL: "postgresql://x" });
    expect(a.executorId).not.toBe(b.executorId);
  });

  it("honours explicit overrides", () => {
    const config = loadDbosConfig({
      DATABASE_URL: "postgresql://a",
      DBOS_SYSTEM_DATABASE_URL: "postgresql://b",
      DBOS_SCHEMA: "durable",
      DBOS_EXECUTOR_ID: "scheduler-1",
    });
    expect(config).toEqual({ systemDatabaseUrl: "postgresql://b", schemaName: "durable", executorId: "scheduler-1" });
  });

  it("leaves systemDatabaseUrl undefined when neither variable is set", () => {
    expect(loadDbosConfig({}).systemDatabaseUrl).toBeUndefined();
  });
});

describe("loadShutdownDrainSeconds", () => {
  it("defaults to 600, accepts 0 and positive integers, and rejects anything else", () => {
    expect(loadShutdownDrainSeconds({})).toBe(600);
    expect(loadShutdownDrainSeconds({ SHUTDOWN_DRAIN_SECONDS: "" })).toBe(600);
    expect(loadShutdownDrainSeconds({ SHUTDOWN_DRAIN_SECONDS: "0" })).toBe(0);
    expect(loadShutdownDrainSeconds({ SHUTDOWN_DRAIN_SECONDS: "120" })).toBe(120);
    for (const bad of ["-1", "1.5", "ten"]) {
      expect(() => loadShutdownDrainSeconds({ SHUTDOWN_DRAIN_SECONDS: bad })).toThrow(/SHUTDOWN_DRAIN_SECONDS/);
    }
  });
});

describe("loadCodingConcurrencyConfig", () => {
  it("defaults to 4 concurrent coding runs and a one-hour queue timeout", () => {
    expect(loadCodingConcurrencyConfig({})).toEqual({ maxConcurrent: 4, queueTimeoutSec: 3600 });
  });

  it("reads both settings", () => {
    expect(loadCodingConcurrencyConfig({ CODING_MAX_CONCURRENT: "12", CODING_QUEUE_TIMEOUT_SEC: "600" })).toEqual({
      maxConcurrent: 12,
      queueTimeoutSec: 600,
    });
  });

  it.each(["0", "18", "many"])("rejects CODING_MAX_RUN_REPOSITORIES=%s at start-up", (value) => {
    expect(() => loadCodingConcurrencyConfig({ CODING_MAX_RUN_REPOSITORIES: value })).toThrow(
      /CODING_MAX_RUN_REPOSITORIES must be/,
    );
  });

  it.each(["0", "-1", "1.5", "many"])("rejects CODING_MAX_CONCURRENT=%s", (value) => {
    expect(() => loadCodingConcurrencyConfig({ CODING_MAX_CONCURRENT: value })).toThrow(
      "CODING_MAX_CONCURRENT must be a positive integer.",
    );
  });

  it("rejects a non-positive CODING_QUEUE_TIMEOUT_SEC", () => {
    expect(() => loadCodingConcurrencyConfig({ CODING_QUEUE_TIMEOUT_SEC: "0" })).toThrow(
      "CODING_QUEUE_TIMEOUT_SEC must be a positive integer.",
    );
  });
});

describe("loadKubernetesJobConfig", () => {
  it("defaults to the wardby-coding namespace and proxy Service, with no context or runtime class", () => {
    expect(loadKubernetesJobConfig({})).toEqual({
      namespace: "wardby-coding",
      proxyService: "wardby-coding-proxy",
      platform: "generic",
    });
  });

  it("reads every setting", () => {
    expect(
      loadKubernetesJobConfig({
        KUBERNETES_NAMESPACE: "coding-staging",
        KUBERNETES_CONTEXT: "kind-wardby",
        KUBERNETES_PROXY_SERVICE: "proxy",
        KUBERNETES_RUNTIME_CLASS: "gvisor",
      }),
    ).toEqual({
      namespace: "coding-staging",
      context: "kind-wardby",
      proxyService: "proxy",
      runtimeClassName: "gvisor",
      platform: "generic",
    });
  });

  it("reads KUBERNETES_RESOURCE_QUOTA as a DNS label, unset by default", () => {
    expect(loadKubernetesJobConfig({}).resourceQuota).toBeUndefined();
    expect(loadKubernetesJobConfig({ KUBERNETES_RESOURCE_QUOTA: "wardby-coding" }).resourceQuota).toBe("wardby-coding");
    expect(() => loadKubernetesJobConfig({ KUBERNETES_RESOURCE_QUOTA: "Not A Label" })).toThrow(
      /KUBERNETES_RESOURCE_QUOTA/,
    );
  });

  it.each(["", "Upper", "under_score", "-leading", "x".repeat(64)])("rejects KUBERNETES_NAMESPACE=%j", (value) => {
    expect(() => loadKubernetesJobConfig({ KUBERNETES_NAMESPACE: value })).toThrow(
      "KUBERNETES_NAMESPACE must be a DNS-1123 label.",
    );
  });

  it("rejects an invalid proxy Service name", () => {
    expect(() => loadKubernetesJobConfig({ KUBERNETES_PROXY_SERVICE: "Bad_Name" })).toThrow(
      "KUBERNETES_PROXY_SERVICE must be a DNS-1123 label.",
    );
  });

  it("defaults to the generic platform and leaves the timeouts unset", () => {
    const config = loadKubernetesJobConfig({});
    expect(config.platform).toBe("generic");
    expect(config.preflightTimeoutMs).toBeUndefined();
    expect(config.readyTimeoutMs).toBeUndefined();
  });

  it("accepts eks", () => {
    expect(loadKubernetesJobConfig({ KUBERNETES_PLATFORM: "eks" }).platform).toBe("eks");
  });

  it("accepts gke-autopilot", () => {
    expect(loadKubernetesJobConfig({ KUBERNETES_PLATFORM: "gke-autopilot" }).platform).toBe("gke-autopilot");
  });

  it("rejects an unknown platform", () => {
    expect(() => loadKubernetesJobConfig({ KUBERNETES_PLATFORM: "aks" })).toThrow(
      "KUBERNETES_PLATFORM must be one of: generic, gke-autopilot, eks.",
    );
  });

  it("leaves the run pods' priority class unset by default", () => {
    expect(loadKubernetesJobConfig({})).not.toHaveProperty("priorityClassName");
    expect(loadKubernetesJobConfig({ KUBERNETES_RUN_PRIORITY_CLASS: "" })).not.toHaveProperty("priorityClassName");
  });

  it.each(["wardby-coding-run", "coding.runs", "a"])("reads KUBERNETES_RUN_PRIORITY_CLASS=%j", (value) => {
    expect(loadKubernetesJobConfig({ KUBERNETES_RUN_PRIORITY_CLASS: value }).priorityClassName).toBe(value);
  });

  it.each(["Upper", "under_score", "-leading", "trailing-", "a..b", ".a", "x".repeat(254)])(
    "rejects KUBERNETES_RUN_PRIORITY_CLASS=%j",
    (value) => {
      expect(() => loadKubernetesJobConfig({ KUBERNETES_RUN_PRIORITY_CLASS: value })).toThrow(
        "KUBERNETES_RUN_PRIORITY_CLASS must be a DNS-1123 subdomain.",
      );
    },
  );

  it.each(["system-cluster-critical", "system-node-critical"])(
    "refuses to run untrusted coding pods at the reserved class %j",
    (value) => {
      expect(() => loadKubernetesJobConfig({ KUBERNETES_RUN_PRIORITY_CLASS: value })).toThrow(
        "KUBERNETES_RUN_PRIORITY_CLASS must not name a system- priority class.",
      );
    },
  );

  it("reads the two cluster timeouts as bounded integers", () => {
    const config = loadKubernetesJobConfig({
      KUBERNETES_PREFLIGHT_TIMEOUT_MS: "600000",
      KUBERNETES_READY_TIMEOUT_MS: "600000",
    });
    expect(config.preflightTimeoutMs).toBe(600_000);
    expect(config.readyTimeoutMs).toBe(600_000);
    expect(() => loadKubernetesJobConfig({ KUBERNETES_READY_TIMEOUT_MS: "10" })).toThrow(
      "KUBERNETES_READY_TIMEOUT_MS must be an integer between 1000 and 900000.",
    );
  });

  it("leaves the enforcement probe exec timeout unset by default", () => {
    expect(loadKubernetesJobConfig({}).enforcementExecTimeoutMs).toBeUndefined();
  });

  it("reads KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS as a bounded integer", () => {
    expect(loadKubernetesJobConfig({ KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS: "60000" }).enforcementExecTimeoutMs).toBe(
      60_000,
    );
  });

  it.each(["0", "500", "120001", "not-a-number"])(
    "rejects an out-of-range KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS=%j",
    (value) => {
      expect(() => loadKubernetesJobConfig({ KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS: value })).toThrow(
        "KUBERNETES_ENFORCEMENT_EXEC_TIMEOUT_MS must be an integer between 1000 and 120000.",
      );
    },
  );
});

describe("loadSubstrateJobConfig", () => {
  const base = {
    SUBSTRATE_API_URL: "https://api.ate.example:443",
    SUBSTRATE_TOKEN_FILE: "/var/run/token",
    SUBSTRATE_PROXY_HOST: "proxy.example",
    SUBSTRATE_ATESPACE: "wardby-runs",
  };

  it("applies defaults", () => {
    expect(loadSubstrateJobConfig(base)).toEqual({
      apiUrl: "https://api.ate.example:443",
      tokenFile: "/var/run/token",
      atespace: "wardby-runs",
      credentialsNamespace: "wardby-run-secrets",
      proxyHost: "proxy.example",
      proxyPort: 8787,
    });
  });

  it("reads every optional variable", () => {
    expect(
      loadSubstrateJobConfig({
        ...base,
        SUBSTRATE_CA_FILE: "/ca.pem",
        SUBSTRATE_SERVER_NAME: "api.ate",
        SUBSTRATE_ATESPACE: "runs",
        SUBSTRATE_CREDENTIALS_NAMESPACE: "secrets",
        SUBSTRATE_KUBE_CONTEXT: "kind-x",
        SUBSTRATE_PROXY_PORT: "9000",
        SUBSTRATE_WORKER_SELECTOR: "pool=a, zone=b",
        SUBSTRATE_COLLECT_GRACE_SEC: "60",
        SUBSTRATE_STARTUP_TIMEOUT_SEC: "600",
      }),
    ).toMatchObject({
      collectGraceSec: 60,
      startupTimeoutSec: 600,
      caFile: "/ca.pem",
      serverName: "api.ate",
      atespace: "runs",
      credentialsNamespace: "secrets",
      kubeContext: "kind-x",
      proxyPort: 9000,
      workerSelector: { pool: "a", zone: "b" },
    });
  });

  it.each(["SUBSTRATE_API_URL", "SUBSTRATE_TOKEN_FILE", "SUBSTRATE_PROXY_HOST", "SUBSTRATE_ATESPACE"])(
    "requires %s by name",
    (name) => {
      expect(() => loadSubstrateJobConfig({ ...base, [name]: "" })).toThrow(`${name} is required`);
    },
  );

  it("rejects bad values without echoing them", () => {
    expect(() => loadSubstrateJobConfig({ ...base, SUBSTRATE_PROXY_PORT: "secretish" })).toThrow(
      /SUBSTRATE_PROXY_PORT/,
    );
    expect(() => loadSubstrateJobConfig({ ...base, SUBSTRATE_PROXY_PORT: "secretish" })).not.toThrow(/secretish/);
    expect(() => loadSubstrateJobConfig({ ...base, SUBSTRATE_WORKER_SELECTOR: "novalue" })).toThrow(
      "SUBSTRATE_WORKER_SELECTOR",
    );
    expect(() => loadSubstrateJobConfig({ ...base, SUBSTRATE_API_URL: "not a url" })).toThrow("SUBSTRATE_API_URL");
    expect(() => loadSubstrateJobConfig({ ...base, SUBSTRATE_ATESPACE: "Bad_Name" })).toThrow("SUBSTRATE_ATESPACE");
    for (const [name, value] of [
      ["SUBSTRATE_COLLECT_GRACE_SEC", "5"],
      ["SUBSTRATE_COLLECT_GRACE_SEC", "soon"],
      ["SUBSTRATE_STARTUP_TIMEOUT_SEC", "10"],
      ["SUBSTRATE_STARTUP_TIMEOUT_SEC", "1.5"],
    ] as const) {
      expect(() => loadSubstrateJobConfig({ ...base, [name]: value })).toThrow(name);
    }
  });

  it("reads the template settings, and sets none without them", () => {
    const config = loadSubstrateJobConfig(base);
    for (const key of ["templateTtlSec", "templateReadySec", "templateRetrySec"]) {
      expect(config).not.toHaveProperty(key);
    }
    expect(
      loadSubstrateJobConfig({
        ...base,
        SUBSTRATE_TEMPLATE_TTL_SEC: "86400",
        SUBSTRATE_TEMPLATE_READY_SEC: "300",
        SUBSTRATE_TEMPLATE_RETRY_SEC: "120",
      }),
    ).toMatchObject({ templateTtlSec: 86_400, templateReadySec: 300, templateRetrySec: 120 });
    for (const [name, value, range] of [
      ["SUBSTRATE_TEMPLATE_TTL_SEC", "60", "3600 and 7776000"],
      ["SUBSTRATE_TEMPLATE_READY_SEC", "soon", "60 and 7200"],
      ["SUBSTRATE_TEMPLATE_RETRY_SEC", "0", "120 and 86400"],
      // At most the 60 s same-build interval: refused, so a window always outlasts it.
      ["SUBSTRATE_TEMPLATE_RETRY_SEC", "60", "120 and 86400"],
      ["SUBSTRATE_TEMPLATE_RETRY_SEC", "119", "120 and 86400"],
    ] as const) {
      expect(() => loadSubstrateJobConfig({ ...base, [name]: value })).toThrow(
        `${name} must be an integer between ${range}.`,
      );
    }
  });

  it("turns warm rounds on only with SUBSTRATE_WARM_ROUNDS=true, with its park TTL and park cap", () => {
    expect(loadSubstrateJobConfig({ ...base, SUBSTRATE_WARM_ROUNDS: "false" })).not.toHaveProperty("warmRounds");
    expect(loadSubstrateJobConfig({ ...base, SUBSTRATE_PARK_TTL_SEC: "120" })).not.toHaveProperty("warmRounds");
    expect(loadSubstrateJobConfig({ ...base, SUBSTRATE_WARM_ROUNDS: "true" }).warmRounds).toEqual({
      parkTtlSec: 3600,
      parkMax: 10,
    });
    expect(
      loadSubstrateJobConfig({
        ...base,
        SUBSTRATE_WARM_ROUNDS: "true",
        SUBSTRATE_PARK_TTL_SEC: "120",
        SUBSTRATE_PARK_MAX: "3",
      }).warmRounds,
    ).toEqual({ parkTtlSec: 120, parkMax: 3 });
    // 0 turns parking off (warm rounds stay on, so the bridges keep their templates); 1000 is the top.
    for (const parkMax of [0, 1000]) {
      expect(
        loadSubstrateJobConfig({ ...base, SUBSTRATE_WARM_ROUNDS: "true", SUBSTRATE_PARK_MAX: String(parkMax) })
          .warmRounds,
      ).toEqual({ parkTtlSec: 3600, parkMax });
    }
    // The spike's Secret mode is gone: the variable is ignored.
    expect(
      loadSubstrateJobConfig({ ...base, SUBSTRATE_WARM_ROUNDS: "true", SUBSTRATE_WARM_SECRET: "fresh" }).warmRounds,
    ).toEqual({ parkTtlSec: 3600, parkMax: 10 });
    for (const [name, value] of [
      ["SUBSTRATE_WARM_ROUNDS", "yes"],
      ["SUBSTRATE_PARK_TTL_SEC", "30"],
      ["SUBSTRATE_PARK_MAX", "-1"],
      ["SUBSTRATE_PARK_MAX", "1001"],
      ["SUBSTRATE_PARK_MAX", "2.5"],
      ["SUBSTRATE_PARK_MAX", "lots"],
    ] as const) {
      expect(() => loadSubstrateJobConfig({ ...base, SUBSTRATE_WARM_ROUNDS: "true", [name]: value })).toThrow(name);
      // The error names the variable, never the value.
      expect(() => loadSubstrateJobConfig({ ...base, SUBSTRATE_WARM_ROUNDS: "true", [name]: value })).not.toThrow(
        value,
      );
    }
  });
});

describe("loadGitHubEventConfig", () => {
  const VALID = "0123456789abcdef0123";

  it("is disabled when unset, empty, or whitespace", () => {
    expect(loadGitHubEventConfig({})).toEqual({ webhookSecret: undefined, mentionExplanations: true });
    expect(loadGitHubEventConfig({ GITHUB_APP_WEBHOOK_SECRET: "" })).toMatchObject({ webhookSecret: undefined });
    expect(loadGitHubEventConfig({ GITHUB_APP_WEBHOOK_SECRET: "   \n" })).toMatchObject({ webhookSecret: undefined });
  });

  it("trims and passes a valid secret through", () => {
    expect(loadGitHubEventConfig({ GITHUB_APP_WEBHOOK_SECRET: VALID })).toMatchObject({ webhookSecret: VALID });
    expect(loadGitHubEventConfig({ GITHUB_APP_WEBHOOK_SECRET: `  ${VALID}\n` })).toMatchObject({
      webhookSecret: VALID,
    });
  });

  it("throws on a secret shorter than 20 characters after trimming", () => {
    expect(() => loadGitHubEventConfig({ GITHUB_APP_WEBHOOK_SECRET: "short-secret" })).toThrow(
      "GITHUB_APP_WEBHOOK_SECRET must be at least 20 characters.",
    );
    expect(() => loadGitHubEventConfig({ GITHUB_APP_WEBHOOK_SECRET: ` ${VALID.slice(0, 19)} ` })).toThrow();
  });

  it("reads WARDBY_MENTION_EXPLANATIONS as true or false, empty = true", () => {
    expect(loadGitHubEventConfig({}).mentionExplanations).toBe(true);
    expect(loadGitHubEventConfig({ WARDBY_MENTION_EXPLANATIONS: "" }).mentionExplanations).toBe(true);
    expect(loadGitHubEventConfig({ WARDBY_MENTION_EXPLANATIONS: "true" }).mentionExplanations).toBe(true);
    expect(loadGitHubEventConfig({ WARDBY_MENTION_EXPLANATIONS: " false\n" }).mentionExplanations).toBe(false);
    for (const bad of ["no", "0", "FALSE"]) {
      expect(() => loadGitHubEventConfig({ WARDBY_MENTION_EXPLANATIONS: bad })).toThrow(
        "WARDBY_MENTION_EXPLANATIONS must be true or false.",
      );
    }
  });
});

describe("loadAuthConfig role mapping", () => {
  it("reads AUTH_ROLE_CLAIM / AUTH_ROLE_MAP, treating blanks as unset", () => {
    expect(
      loadAuthConfig({ AUTH_ROLE_CLAIM: "realm_access.roles", AUTH_ROLE_MAP: "wardby-admin=admin" }),
    ).toMatchObject({ roleClaim: "realm_access.roles", roleMap: "wardby-admin=admin" });
    expect(loadAuthConfig({ AUTH_ROLE_CLAIM: "  groups \n", AUTH_ROLE_MAP: " a=admin " })).toMatchObject({
      roleClaim: "groups",
      roleMap: "a=admin",
    });
    const blank = loadAuthConfig({ AUTH_ROLE_CLAIM: "  ", AUTH_ROLE_MAP: "" });
    expect(blank.roleClaim).toBeUndefined();
    expect(blank.roleMap).toBeUndefined();
  });
});

describe("loadGitHubUserAuthConfig", () => {
  const ID = "Iv23liAbCdEf01234567";
  const SECRET = "0123456789abcdef0123456789abcdef01234567";

  it("is disabled when neither is set", () => {
    expect(loadGitHubUserAuthConfig({})).toEqual({ clientId: undefined, clientSecret: undefined });
    expect(loadGitHubUserAuthConfig({ GITHUB_APP_CLIENT_ID: " ", GITHUB_APP_CLIENT_SECRET: "" })).toEqual({
      clientId: undefined,
      clientSecret: undefined,
    });
  });

  it("trims and passes both through", () => {
    expect(
      loadGitHubUserAuthConfig({ GITHUB_APP_CLIENT_ID: ` ${ID} `, GITHUB_APP_CLIENT_SECRET: `${SECRET}\n` }),
    ).toEqual({ clientId: ID, clientSecret: SECRET });
  });

  it("refuses one without the other, and a malformed client id", () => {
    expect(() => loadGitHubUserAuthConfig({ GITHUB_APP_CLIENT_ID: ID })).toThrow(
      "Set both GITHUB_APP_CLIENT_ID and GITHUB_APP_CLIENT_SECRET, or neither.",
    );
    expect(() => loadGitHubUserAuthConfig({ GITHUB_APP_CLIENT_SECRET: SECRET })).toThrow(/Set both/);
    expect(() =>
      loadGitHubUserAuthConfig({ GITHUB_APP_CLIENT_ID: "123456", GITHUB_APP_CLIENT_SECRET: SECRET }),
    ).not.toThrow();
    expect(() =>
      loadGitHubUserAuthConfig({ GITHUB_APP_CLIENT_ID: "bad id/../", GITHUB_APP_CLIENT_SECRET: SECRET }),
    ).toThrow("GITHUB_APP_CLIENT_ID is not a valid GitHub App client ID.");
  });
});

describe("loadJiraConfig", () => {
  const GATEWAY = "https://api.atlassian.com/ex/jira/11111111-2222-3333-4444-555555555555";
  const base = {
    WARDBY_JIRA_SITE_URL: "https://your-site.atlassian.net/",
    WARDBY_JIRA_API_TOKEN: "tok",
    WARDBY_JIRA_API_BASE_URL: GATEWAY,
    WARDBY_JIRA_WEBHOOK_SECRET: "x".repeat(24),
  };
  it("is null when nothing is set", () => {
    expect(loadJiraConfig({})).toBeNull();
  });
  it("uses Bearer auth against the API gateway", () => {
    expect(loadJiraConfig(base)).toEqual({
      siteUrl: "https://your-site.atlassian.net",
      apiBaseUrl: GATEWAY,
      auth: { kind: "bearer", token: "tok" },
      webhookSecret: "x".repeat(24),
    });
  });
  it("accepts an optional Epic Link custom field id", () => {
    expect(loadJiraConfig({ ...base, WARDBY_JIRA_EPIC_LINK_FIELD: "customfield_10014" })?.epicLinkField).toBe(
      "customfield_10014",
    );
    expect(loadJiraConfig(base)?.epicLinkField).toBeUndefined();
  });
  it("rejects an Epic Link field that is not a custom field id", () => {
    expect(() => loadJiraConfig({ ...base, WARDBY_JIRA_EPIC_LINK_FIELD: "parent" })).toThrow(
      /WARDBY_JIRA_EPIC_LINK_FIELD/,
    );
  });
  it("accepts an uppercase cloudId", () => {
    const upper = "https://api.atlassian.com/ex/jira/ABCDEF12-2222-3333-4444-555555555555";
    expect(loadJiraConfig({ ...base, WARDBY_JIRA_API_BASE_URL: upper })?.apiBaseUrl).toBe(upper);
  });
  it("refuses a personal/Basic setup: an email set", () => {
    expect(() => loadJiraConfig({ ...base, WARDBY_JIRA_API_EMAIL: "bot@example.com" })).toThrow(/service account/);
  });
  it("requires the gateway API base URL", () => {
    const { WARDBY_JIRA_API_BASE_URL: _omit, ...noBase } = base;
    expect(() => loadJiraConfig(noBase)).toThrow(/WARDBY_JIRA_API_BASE_URL/);
    expect(() => loadJiraConfig({ ...base, WARDBY_JIRA_API_BASE_URL: "https://your-site.atlassian.net" })).toThrow(
      "api.atlassian.com/ex/jira/<cloudId>",
    );
  });
  it("requires the site URL to be a bare https origin", () => {
    for (const bad of [
      "https://your-site.atlassian.net/wiki",
      "https://your-site.atlassian.net/?a=1",
      "https://your-site.atlassian.net/#x",
      "https://user:pw@your-site.atlassian.net",
    ]) {
      expect(() => loadJiraConfig({ ...base, WARDBY_JIRA_SITE_URL: bad })).toThrow(/WARDBY_JIRA_SITE_URL/);
    }
  });
  it("refuses a partial config, a non-https site, a short secret, and a bad expiry", () => {
    expect(() => loadJiraConfig({ WARDBY_JIRA_SITE_URL: base.WARDBY_JIRA_SITE_URL })).toThrow(/WARDBY_JIRA_API_TOKEN/);
    expect(() => loadJiraConfig({ ...base, WARDBY_JIRA_SITE_URL: "http://your-site.atlassian.net" })).toThrow(/https/);
    expect(() => loadJiraConfig({ ...base, WARDBY_JIRA_WEBHOOK_SECRET: "short" })).toThrow(/20 characters/);
    expect(() => loadJiraConfig({ ...base, WARDBY_JIRA_API_TOKEN_EXPIRES_AT: "soon" })).toThrow(/ISO date/);
  });
  it("parses the token expiry", () => {
    expect(loadJiraConfig({ ...base, WARDBY_JIRA_API_TOKEN_EXPIRES_AT: "2027-09-01" })?.tokenExpiresAt).toEqual(
      new Date("2027-09-01T00:00:00.000Z"),
    );
  });
});

describe("loadSlackSignInConfig", () => {
  const BOT = { WARDBY_SLACK_BOT_TOKEN: "xoxb-1-2-fake" };
  it("is null when neither variable is set", () => {
    expect(loadSlackSignInConfig(BOT)).toBeNull();
  });
  it("reads the client id and secret", () => {
    expect(
      loadSlackSignInConfig({ ...BOT, WARDBY_SLACK_CLIENT_ID: " 123.456 ", WARDBY_SLACK_CLIENT_SECRET: "fake-secret" }),
    ).toEqual({ clientId: "123.456", clientSecret: "fake-secret" });
  });
  it("needs both, the bot token, and a Slack-shaped client id", () => {
    expect(() => loadSlackSignInConfig({ ...BOT, WARDBY_SLACK_CLIENT_ID: "123.456" })).toThrow(/set together/);
    expect(() => loadSlackSignInConfig({ ...BOT, WARDBY_SLACK_CLIENT_SECRET: "x" })).toThrow(/set together/);
    expect(() => loadSlackSignInConfig({ WARDBY_SLACK_CLIENT_ID: "123.456", WARDBY_SLACK_CLIENT_SECRET: "x" })).toThrow(
      /need WARDBY_SLACK_BOT_TOKEN/,
    );
    expect(() =>
      loadSlackSignInConfig({ ...BOT, WARDBY_SLACK_CLIENT_ID: "abc", WARDBY_SLACK_CLIENT_SECRET: "x" }),
    ).toThrow(/client ID/);
  });
});

describe("loadSlackConfig", () => {
  it("is null when no Slack variable is set", () => {
    expect(loadSlackConfig({})).toBeNull();
  });
  it("parses a bot token with defaults", () => {
    expect(loadSlackConfig({ WARDBY_SLACK_BOT_TOKEN: "xoxb-1-2-abc" })).toEqual({
      botToken: "xoxb-1-2-abc",
      apiBaseUrl: "https://slack.com/api",
      customize: false,
    });
  });
  it("refuses a non-bot token", () => {
    expect(() => loadSlackConfig({ WARDBY_SLACK_BOT_TOKEN: "xoxp-user" })).toThrow(/xoxb-/);
  });
  it("refuses Slack options without a token", () => {
    expect(() => loadSlackConfig({ WARDBY_SLACK_CUSTOMIZE: "true" })).toThrow(/WARDBY_SLACK_BOT_TOKEN/);
  });
  it("accepts an https base override and customize=true", () => {
    expect(
      loadSlackConfig({
        WARDBY_SLACK_BOT_TOKEN: "xoxb-x",
        WARDBY_SLACK_API_BASE_URL: "https://slack.example.test/api/",
        WARDBY_SLACK_CUSTOMIZE: "true",
      }),
    ).toEqual({ botToken: "xoxb-x", apiBaseUrl: "https://slack.example.test/api", customize: true });
  });
  it("refuses a non-https base", () => {
    expect(() =>
      loadSlackConfig({ WARDBY_SLACK_BOT_TOKEN: "xoxb-x", WARDBY_SLACK_API_BASE_URL: "http://x/api" }),
    ).toThrow(/https/);
  });
});

describe("loadLocalRepoRoots (via providers config)", () => {
  it("is empty when LOCAL_REPO_ROOTS is unset", async () => {
    const { loadLocalRepoRoots } = await import("./providers.js");
    expect(loadLocalRepoRoots({})).toEqual({ roots: [], missing: [] });
  });
});

describe("loadCodingRunRepositoryLimit", () => {
  it("loads CODING_MAX_RUN_REPOSITORIES with default 5", () => {
    expect(loadCodingRunRepositoryLimit({})).toBe(5);
    expect(loadCodingRunRepositoryLimit({ CODING_MAX_RUN_REPOSITORIES: "8" })).toBe(8);
    expect(() => loadCodingRunRepositoryLimit({ CODING_MAX_RUN_REPOSITORIES: "0" })).toThrow(
      "CODING_MAX_RUN_REPOSITORIES must be a positive integer.",
    );
    // The launch caps allow 16 extras: 1 default + 16.
    expect(loadCodingRunRepositoryLimit({ CODING_MAX_RUN_REPOSITORIES: "17" })).toBe(17);
    expect(() => loadCodingRunRepositoryLimit({ CODING_MAX_RUN_REPOSITORIES: "18" })).toThrow(
      "CODING_MAX_RUN_REPOSITORIES must be at most 17 (the default repository plus 16 extras).",
    );
  });
});

describe("loadCodingResultBundleMaxBytes (#536)", () => {
  it("loads CODING_MAX_RESULT_BUNDLE_MB as bytes, default 256", () => {
    expect(loadCodingResultBundleMaxBytes({})).toBe(256 * 1024 * 1024);
    expect(loadCodingResultBundleMaxBytes({ CODING_MAX_RESULT_BUNDLE_MB: "64" })).toBe(64 * 1024 * 1024);
  });

  it.each(["0", "-1", "1.5", "many", ""])("rejects CODING_MAX_RESULT_BUNDLE_MB=%j", (value) => {
    expect(() => loadCodingResultBundleMaxBytes({ CODING_MAX_RESULT_BUNDLE_MB: value })).toThrow(
      "CODING_MAX_RESULT_BUNDLE_MB must be a positive integer.",
    );
  });

  it("rejects a value too large to count in bytes", () => {
    expect(() =>
      loadCodingResultBundleMaxBytes({ CODING_MAX_RESULT_BUNDLE_MB: String(Number.MAX_SAFE_INTEGER) }),
    ).toThrow(/CODING_MAX_RESULT_BUNDLE_MB must be at most/);
  });

  it("is checked at start-up with the other coding limits", () => {
    expect(() => loadCodingConcurrencyConfig({ CODING_MAX_RESULT_BUNDLE_MB: "0" })).toThrow(
      "CODING_MAX_RESULT_BUNDLE_MB must be a positive integer.",
    );
  });
});

describe("loadSubstrateConnectionConfig", () => {
  const base = {
    SUBSTRATE_API_URL: "https://api.ate.example:443",
    SUBSTRATE_TOKEN_FILE: "/var/run/token",
    SUBSTRATE_ATESPACE: "wardby-runs",
  };

  it("names the setting that requires it, and needs no proxy host", () => {
    expect(loadSubstrateConnectionConfig(base, "NATIVE_SANDBOX_LAUNCHER=substrate")).toEqual({
      apiUrl: "https://api.ate.example:443",
      tokenFile: "/var/run/token",
      atespace: "wardby-runs",
      credentialsNamespace: "wardby-run-secrets",
    });
    expect(() =>
      loadSubstrateConnectionConfig({ ...base, SUBSTRATE_API_URL: "" }, "NATIVE_SANDBOX_LAUNCHER=substrate"),
    ).toThrow("SUBSTRATE_API_URL is required when NATIVE_SANDBOX_LAUNCHER=substrate.");
  });
});
