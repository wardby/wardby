import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, describe, expect, it } from "vitest";
import { DockerJobLauncher } from "./docker.js";
import { isolationNames } from "./docker-isolation.js";
import type { JobSpec } from "./types.js";

// Real Docker: a worker container's memory and CPU limits, and how a memory kill is named (#326).
// Run with `npm run test:docker-job`, which builds the fixture images.
const execute = promisify(execFile);
const enabled = process.env.WARDBY_DOCKER_JOB_TEST === "1";
const mainImage = process.env.WARDBY_DOCKER_JOB_OOM_IMAGE ?? "";
const childImage = process.env.WARDBY_DOCKER_JOB_CHILD_OOM_IMAGE ?? "";
const token = `${process.pid}-${Date.now()}`;
const proxy = `wardby-job-oom-proxy-${token}`;
const runIds = ["docker-oom-main", "docker-oom-child"];
let root: string | undefined;

async function docker(args: string[]): Promise<string> {
  const result = await execute("docker", args, { encoding: "utf8", maxBuffer: 1024 * 1024 });
  return result.stdout.trim();
}

async function cleanup(args: string[]): Promise<void> {
  try {
    await docker(args);
  } catch {
    // Cleanup is deliberately idempotent for an interrupted Docker test.
  }
}

async function launcherFor(image: string): Promise<DockerJobLauncher> {
  if (!root) {
    root = await mkdtemp(join(tmpdir(), "wardby-docker-oom-"));
    await docker([
      "container",
      "create",
      "--name",
      proxy,
      "--network",
      "bridge",
      "--entrypoint",
      "node",
      image,
      "-e",
      "require('node:http').createServer((_,r)=>r.end('ok')).listen(8787,'0.0.0.0')",
    ]);
    await docker(["container", "start", proxy]);
  }
  return new DockerJobLauncher({
    stateRoot: join(root, "state"),
    workspaceRoot: join(root, "workspaces"),
    proxyContainer: proxy,
    resolveCapability: async () => "rrp_0123456789abcdef",
    isRunActive: async () => false,
  });
}

async function specFor(runId: string, image: string): Promise<JobSpec> {
  const base = join(root!, "workspaces", runId);
  const input = join(root!, `${runId}.json`);
  await Promise.all([
    mkdir(join(base, "workspace"), { recursive: true }),
    mkdir(join(base, "git"), { recursive: true }),
  ]);
  await Promise.all([writeFile(join(base, "git", "HEAD"), "ref: refs/heads/main\n"), writeFile(input, "{}")]);
  return {
    kind: "coding-agent",
    runId,
    image,
    inputArtifact: input,
    timeoutSec: 60,
    limits: { cpus: 0.75, memoryMb: 192, pids: 32, diskMb: 64 },
    labels: {},
  };
}

async function settle(launcher: DockerJobLauncher, handle: Awaited<ReturnType<DockerJobLauncher["launch"]>>) {
  let status = await launcher.status(handle);
  for (let attempt = 0; attempt < 300 && (status.state === "pending" || status.state === "running"); attempt += 1) {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    status = await launcher.status(handle);
  }
  return status;
}

describe.skipIf(!enabled || !mainImage || !childImage)("Docker JobLauncher out of memory", () => {
  afterAll(async () => {
    const names = runIds.map((runId) => isolationNames(runId));
    for (const name of names) {
      await cleanup(["container", "rm", "--force", name.workerContainer]);
      await cleanup(["container", "rm", "--force", name.keeperContainer]);
    }
    // The proxy leaves the run networks before they go: a network with a container on it stays,
    // and the next run's launcher refuses a network it did not label.
    await cleanup(["container", "rm", "--force", proxy]);
    for (const name of names) {
      await cleanup(["network", "rm", name.network]);
      await cleanup(["volume", "rm", name.storageVolume]);
    }
    if (root) await rm(root, { recursive: true, force: true });
  }, 30_000);

  it("gives the worker its memory and CPUs, and names a worker killed for memory", async () => {
    const launcher = await launcherFor(mainImage);
    const spec = await specFor(runIds[0], mainImage);
    const handle = await launcher.launch(spec);
    expect(await settle(launcher, handle)).toMatchObject({ state: "failed" });
    const limits = JSON.parse(
      await docker([
        "container",
        "inspect",
        "--format",
        "{{json .HostConfig}}",
        isolationNames(spec.runId).workerContainer,
      ]),
    ) as { Memory: number; MemorySwap: number; NanoCpus: number };
    expect(limits).toMatchObject({ Memory: 192 * 1024 * 1024, MemorySwap: 192 * 1024 * 1024, NanoCpus: 750_000_000 });
    expect(await launcher.collect(handle)).toEqual({
      exitCode: 137,
      reason: "failed",
      diagnostic: "coding_out_of_memory_agent",
    });
    await launcher.remove(handle);
  }, 60_000);

  it("keeps the worker's own diagnostic when only a child process was killed for memory", async () => {
    const launcher = await launcherFor(childImage);
    const spec = await specFor(runIds[1], childImage);
    const handle = await launcher.launch(spec);
    expect(await settle(launcher, handle)).toMatchObject({ state: "failed" });
    const oomKilled = await docker([
      "container",
      "inspect",
      "--format",
      "{{.State.OOMKilled}}",
      isolationNames(spec.runId).workerContainer,
    ]);
    expect(await launcher.collect(handle)).toEqual({
      exitCode: 1,
      reason: "failed",
      diagnostic: "worker_execution_failed",
    });
    // Whatever this host's Docker reports for a child's kill, the worker's own code wins.
    expect(["true", "false"]).toContain(oomKilled);
    await launcher.remove(handle);
  }, 60_000);
});
