/**
 * Integration tests against a real Kubernetes cluster (the `deploy/kind-coding/`
 * harness). Skipped entirely unless WARDBY_KUBERNETES_TEST=1; with that set but
 * KUBERNETES_CONTEXT or a registry-digest CODING_WORKER_IMAGE missing, the suite
 * fails loudly instead of silently skipping. `npm test` (no env set) stays
 * cluster-free and can't be broken by a bad ~/.kube/config, since nothing that
 * touches a kubeconfig runs outside a `beforeAll` gated on those checks.
 *
 * What this proves that FakeKubernetesApi cannot: the real API server's
 * defaulting round-trips through attestation unchanged; the NetworkPolicy
 * enforcement gate actually blocks the worker's egress until it opens; the
 * pod really is isolated (no DNS, no internet, no metadata endpoint, no
 * reach to the API server's ClusterIP, and no reach to the coding proxy's
 * own deny port — by Service IP and by the proxy pod's own IP, proving the
 * block holds at the pod-IP level too, not just via Service DNAT — while the
 * proxy pod is reachable on its working port, proving the allow side isn't
 * an artifact of routing through a Service either); a failing worker yields
 * the exact safe diagnostic it emits for a deterministically-invalid input;
 * stop/remove/relaunch behave against real objects; the record survives
 * removal as a tombstone; and the real API server's dry-run create and
 * version read both work as this adapter expects.
 */
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  ApiException,
  CoreV1Api,
  KubeConfig,
  NetworkingV1Api,
  type V1Endpoints,
  type V1Pod,
} from "@kubernetes/client-node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  loadContainerExecutorConfig,
  loadKubernetesJobConfig,
  type KubernetesJobConfig,
} from "../../config/providers.js";
import { createPrismaClient } from "../../core/db.js";
import {
  createForkSyncAgent,
  FORK_SYNC_CAPABILITY,
  forkSyncExecutor,
  forkSyncRepositories,
  runAndAssertForkSync,
} from "../executor/fork-sync.test-support.js";
import type { KubernetesApi, KubernetesExecOptions } from "./kubernetes-api.js";
import { ClientNodeKubernetesApi } from "./kubernetes-client.js";
import { buildRunPod, isRegistryDigest, kubernetesRunNames, type KubernetesRunNames } from "./kubernetes-isolation.js";
import { runKubernetesPreflight } from "./kubernetes-preflight.js";
import { KubernetesJobLauncher, type KubernetesClusterInfo } from "./kubernetes.js";
import type { JobHandle, JobSpec } from "./types.js";

const requested = process.env.WARDBY_KUBERNETES_TEST === "1";

describe.skipIf(!requested)("KubernetesJobLauncher against a real cluster", () => {
  const contextGiven = !!process.env.KUBERNETES_CONTEXT;
  const imageIsDigest = /@sha256:[a-f0-9]{64}$/.test(process.env.CODING_WORKER_IMAGE ?? "");
  const configured = contextGiven && imageIsDigest;

  // Fails loudly rather than silently skipping: WARDBY_KUBERNETES_TEST=1 is an explicit request to
  // run against a real cluster, so a missing/malformed config is a mistake worth failing the run over.
  it.runIf(!configured)(
    "fails loudly when WARDBY_KUBERNETES_TEST=1 is set but the cluster config is incomplete",
    () => {
      const problems = [
        !contextGiven && "KUBERNETES_CONTEXT is not set",
        !imageIsDigest && "CODING_WORKER_IMAGE is not a registry-digest reference (repo@sha256:<64 hex>)",
      ].filter((problem): problem is string => problem !== false);
      throw new Error(`WARDBY_KUBERNETES_TEST=1 requires a complete cluster config: ${problems.join("; ")}`);
    },
  );

  // Nested so that nothing here — including constructing ClientNodeKubernetesApi, which loads a real
  // kubeconfig — runs during collection or outside a beforeAll gated on `configured`. A plain `const`
  // at the outer describe's top level runs during collection even when the describe is skipped.
  describe.skipIf(!configured)("against the cluster", () => {
    let workerImage: string;
    let config: KubernetesJobConfig;
    let namespace: string;
    let rawApi: ClientNodeKubernetesApi;
    let rawCore: CoreV1Api;
    let rawNetworking: NetworkingV1Api;
    let cluster: KubernetesClusterInfo;
    let apiServerIp: string;
    let proxyPodIp: string;
    const roots: string[] = [];
    const tracked: Array<{ launcher: KubernetesJobLauncher; handle: JobHandle; names: KubernetesRunNames }> = [];

    /** The IP of one ready endpoint behind a Service, read via the legacy (still-served) Endpoints API. */
    function readyEndpointIp(endpoints: V1Endpoints): string | undefined {
      return endpoints.subsets?.flatMap((subset) => subset.addresses ?? []).find((address) => address.ip)?.ip;
    }

    beforeAll(async () => {
      workerImage = process.env.CODING_WORKER_IMAGE!;
      config = loadKubernetesJobConfig(process.env);
      namespace = config.namespace;
      rawApi = new ClientNodeKubernetesApi({ context: config.context });
      const kubeConfig = new KubeConfig();
      kubeConfig.loadFromDefault();
      if (config.context) kubeConfig.setCurrentContext(config.context);
      rawCore = kubeConfig.makeApiClient(CoreV1Api);
      rawNetworking = kubeConfig.makeApiClient(NetworkingV1Api);

      // The effective ceiling an agents:write caller could size a workspace to, read the same way
      // composition.ts does — not a hardcoded stand-in — so this preflight run checks against the
      // real deployed limit rather than a value that could silently drift from it.
      const maxDiskMb = loadContainerExecutorConfig(process.env).maxDiskMb;
      const result = await runKubernetesPreflight({ api: rawApi, config, workerImage, maxDiskMb });
      cluster = { proxyIp: result.proxyIp };

      // The API server's Service ClusterIP (the "default/kubernetes" Service every cluster provides).
      const apiServerService = await rawApi.readService("default", "kubernetes");
      const apiServerClusterIp = apiServerService?.spec?.clusterIP;
      if (!apiServerClusterIp) throw new Error("Service default/kubernetes has no ClusterIP");
      apiServerIp = apiServerClusterIp;

      // The proxy pod's own IP (not its Service ClusterIP), for the probes that must be non-vacuous:
      // a connect to a ClusterIP with no matching Service port never reaches kube-proxy's DNAT table
      // at all, so it fails whether or not any NetworkPolicy exists. Going straight to a pod IP that
      // actually has a listener removes that ambiguity for both the blocked and allowed case.
      const proxyEndpoints = await rawCore.readNamespacedEndpoints({ name: config.proxyService, namespace });
      const proxyIp = readyEndpointIp(proxyEndpoints);
      if (!proxyIp) throw new Error(`${namespace}/${config.proxyService} has no ready endpoint`);
      proxyPodIp = proxyIp;
    }, 120_000);

    function statusCode(error: unknown): number | undefined {
      return error instanceof ApiException ? (error as ApiException<unknown>).code : undefined;
    }

    async function ignoreNotFound(promise: Promise<unknown>): Promise<void> {
      try {
        await promise;
      } catch (error) {
        if (statusCode(error) !== 404) throw error;
      }
    }

    /** Runs every delete even if earlier ones failed, so one non-404 error can't abort cleanup for later runs. */
    async function deleteAllBestEffort(deletes: Array<() => Promise<void>>): Promise<void> {
      const errors: unknown[] = [];
      for (const del of deletes) {
        try {
          await del();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length > 0) {
        throw new AggregateError(errors, `kubernetes integration test cleanup: ${errors.length} delete(s) failed`);
      }
    }

    afterAll(async () => {
      await Promise.all(roots.map((r) => rm(r, { recursive: true, force: true })));
      // beforeAll may have failed before any run was tracked (e.g. the preflight itself failed);
      // nothing below is safe to touch in that case, and there is nothing to clean up either.
      if (tracked.length === 0) return;
      // Best-effort graceful path first: let each run's own launcher stop/record it normally.
      for (const { launcher, handle } of tracked) {
        await launcher.stop(handle).catch(() => undefined);
        await launcher.remove(handle).catch(() => undefined);
      }
      // Raw-client backstop for whatever the graceful path couldn't reach: a launch that failed
      // before a handle's objects fully existed, a failed assertion that left objects behind, and
      // the record ConfigMap tombstone `remove()` intentionally leaves behind on success.
      // deleteConfigMap isn't part of the KubernetesApi seam, so this goes straight to the library.
      const deletes: Array<() => Promise<void>> = [];
      for (const { names } of tracked) {
        deletes.push(() =>
          ignoreNotFound(rawCore.deleteNamespacedPod({ namespace, name: names.pod, gracePeriodSeconds: 0 })),
        );
        deletes.push(() =>
          ignoreNotFound(rawNetworking.deleteNamespacedNetworkPolicy({ namespace, name: names.policy })),
        );
        deletes.push(() => ignoreNotFound(rawCore.deleteNamespacedSecret({ namespace, name: names.secret })));
        deletes.push(() => ignoreNotFound(rawCore.deleteNamespacedConfigMap({ namespace, name: names.record })));
      }
      await deleteAllBestEffort(deletes);
    });

    interface ExecRecord {
      command: string[];
      exitCode?: number;
    }

    /** Wraps the real api so every keeper exec (and its exit code) can be inspected after a launch. */
    function wrapExec(inner: KubernetesApi, log: ExecRecord[]): KubernetesApi {
      return new Proxy(inner, {
        get(target, prop, receiver) {
          if (prop === "exec") {
            return async (
              execNamespace: string,
              pod: string,
              container: string,
              command: string[],
              options: KubernetesExecOptions,
            ) => {
              const record: ExecRecord = { command };
              log.push(record);
              const exitCode = await target.exec(execNamespace, pod, container, command, options);
              record.exitCode = exitCode;
              return exitCode;
            };
          }
          const value = Reflect.get(target, prop, receiver);
          return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
        },
      });
    }

    /** The enforcement gate's probe is a distinctive `node -e` script measuring both proxy ports. */
    function isEnforcementProbe(command: string[]): boolean {
      return (
        command[0] === "node" &&
        command[1] === "-e" &&
        typeof command[2] === "string" &&
        command[2].includes("await tcp(8788)")
      );
    }

    function handleFor(names: KubernetesRunNames): JobHandle {
      return { backend: "kubernetes", id: `${namespace}/${names.token}` };
    }

    async function setup() {
      const runId = `k8s-it-${randomBytes(6).toString("hex")}`;
      const root = await mkdtemp(join(tmpdir(), "wardby-k8s-it-"));
      roots.push(root);
      const workspaceRoot = join(root, "workspaces");
      await mkdir(join(workspaceRoot, runId, "workspace"), { recursive: true });
      await writeFile(join(workspaceRoot, runId, "workspace", "README.md"), "integration\n");
      const inputArtifact = join(root, "input.json");
      // Deliberately not a valid coding input: the worker must fail fast with a safe code.
      await writeFile(inputArtifact, "{}");
      const spec: JobSpec = {
        kind: "coding-agent",
        runId,
        provider: "codex",
        image: workerImage,
        inputArtifact,
        timeoutSec: 300,
        limits: { cpus: 0.5, memoryMb: 512, pids: 128, diskMb: 256 },
        labels: {},
      };
      const execLog: ExecRecord[] = [];
      const api = wrapExec(rawApi, execLog);
      const launcher = new KubernetesJobLauncher({
        api,
        config,
        workspaceRoot,
        resolveCapability: async () => `rrp_${randomBytes(24).toString("hex")}`,
        preflight: async () => cluster,
      });
      const names = kubernetesRunNames(runId);
      // Tracked before launch() is ever called, so a failed assertion after a real launch still
      // gets cleaned up in afterAll even though this scope's local `handle` was never assigned.
      tracked.push({ launcher, handle: handleFor(names), names });
      return { spec, launcher, api, execLog, names };
    }

    async function keeperRun(podName: string, command: string[]): Promise<{ code: number; out: string }> {
      const stdout = new PassThrough();
      const chunks: Buffer[] = [];
      stdout.on("data", (c: Buffer) => chunks.push(c));
      const code = await rawApi.exec(namespace, podName, "keeper", command, { stdout, timeoutMs: 30_000 });
      return { code, out: Buffer.concat(chunks).toString("utf8") };
    }

    async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 120_000): Promise<T> {
      const end = Date.now() + ms;
      for (;;) {
        const value = await read();
        if (done(value) || Date.now() > end) return value;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }

    it("launches an attested, isolated pod behind a proven enforcement gate; a failing worker yields a safe diagnostic; remove cleans up", async () => {
      const { spec, launcher, api, execLog, names } = await setup();
      const handle = await launcher.launch(spec);

      // The enforcement gate: waitForPolicyEnforcement execs the probe into the keeper, repeatedly,
      // before the workspace/input are ever seeded (the first `tar` exec). It only stops once it sees
      // ENFORCEMENT_BLOCKED_STREAK (3) consecutive blocked (exit 0) probes.
      const firstSeedIndex = execLog.findIndex((r) => r.command[0] === "tar");
      expect(firstSeedIndex).toBeGreaterThan(0);
      const beforeSeed = execLog.slice(0, firstSeedIndex);
      expect(beforeSeed.length).toBeGreaterThanOrEqual(3);
      expect(beforeSeed.every((r) => isEnforcementProbe(r.command))).toBe(true);
      expect(beforeSeed.slice(-3).every((r) => r.exitCode === 0)).toBe(true);

      // Isolation, observed from inside the pod: these probes run in the keeper, which shares the
      // worker's network namespace, so what the keeper can/can't reach is what the worker can/can't
      // reach. Beyond hostname-based DNS/internet/metadata checks, this also connects directly to
      // the API server's ClusterIP (bypassing DNS entirely) and the coding proxy's deny port — both
      // by the proxy's Service ClusterIP and by the proxy pod's own IP (bypassing the Service/DNAT
      // path too — proving the block holds at the pod-IP level, which a NetworkPolicy actually
      // operates on) — while it can reach the proxy on 8787, by pod IP and by its `hostAliases`
      // entry (which resolves to the Service ClusterIP, not DNS — see `dns: false` below),
      // proving the allow side isn't an artifact of routing through a Service either. The whole
      // witness, proven at the pod-IP level as well as through the Service: the same destination pod
      // is reachable on 8787 and not on 8788, which only a programmed, port-scoped NetworkPolicy can
      // produce.
      const probe = await keeperRun(names.pod, [
        "node",
        "-e",
        [
          'const net=require("node:net"),dns=require("node:dns").promises,fs=require("node:fs");',
          "const tcp=(h,p)=>new Promise(d=>{const s=net.connect({host:h,port:p,timeout:3000});",
          's.once("connect",()=>{s.destroy();d(true)});s.once("timeout",()=>{s.destroy();d(false)});s.once("error",()=>d(false))});',
          '(async()=>{let rootWritable=true;try{fs.writeFileSync("/probe","x")}catch{rootWritable=false}',
          "console.log(JSON.stringify({uid:process.getuid(),rootWritable,",
          'token:fs.existsSync("/var/run/secrets/kubernetes.io/serviceaccount/token"),',
          'dns:await dns.lookup("kubernetes.default.svc.cluster.local").then(()=>true,()=>false),',
          'internet:await tcp("1.1.1.1",443),metadata:await tcp("169.254.169.254",80),',
          `apiServerIp:await tcp(${JSON.stringify(apiServerIp)},443),`,
          `proxyPodIp:await tcp(${JSON.stringify(proxyPodIp)},8787),`,
          `proxyPodDeny:await tcp(${JSON.stringify(proxyPodIp)},8788),`,
          `proxyDeny:await tcp(${JSON.stringify(cluster.proxyIp)},8788),`,
          'proxy:await tcp("wardby-proxy",8787)}))})()',
        ].join(""),
      ]);
      expect(probe.code).toBe(0);
      expect(JSON.parse(probe.out.trim())).toEqual({
        uid: 10001,
        rootWritable: false,
        token: false,
        dns: false,
        internet: false,
        metadata: false,
        apiServerIp: false,
        // The whole witness, proven at the pod-IP level as well as through the Service: the same
        // destination pod is reachable on 8787 and not on 8788, which only a programmed,
        // port-scoped NetworkPolicy can produce.
        proxyPodIp: true,
        proxyPodDeny: false,
        proxyDeny: false,
        proxy: true,
      });

      const status = await until(
        () => launcher.status(handle),
        (s) => s.state === "failed" || s.state === "succeeded",
      );
      expect(status.state).toBe("failed");
      const result = await launcher.collect(handle);
      expect(result.reason).toBe("failed");
      // The exact code the worker emits for this deterministically-invalid `{}` input: it fails
      // zod validation before ever reaching the "execution" stage, and that's not one of
      // SAFE_WORKER_ERROR_CODES, so main.ts maps it to `worker_${stage}_failed` with stage "input".
      expect(result.diagnostic).toBe("worker_input_failed");

      await launcher.remove(handle);
      expect(await api.readPod(namespace, names.pod)).toBeUndefined();
      expect(await api.readNetworkPolicy(namespace, names.policy)).toBeUndefined();
      await expect(launcher.status(handle)).rejects.toThrow("job_removed");
      expect(await launcher.launch(spec)).toEqual(handle);
    }, 240_000);

    it("reads the real API server's version and dry-run-creates a pod without persisting it", async () => {
      // readApiServerVersion: used in production only by src/tools/capture-fixture.ts, to stamp a
      // capture with the server that produced it. Never exercised against a real API server before
      // this test — FakeKubernetesApi just returns a canned string.
      const version = await rawApi.readApiServerVersion();
      expect(version).toMatch(/^v\d+\.\d+/);

      // dryRunCreatePod: used in production only by src/tools/capture-autopilot-dry-run.ts, to
      // capture the platform's own admission mutations without ever letting a cluster tell the
      // launcher what it's allowed to change. Also never exercised against a real API server before
      // this test. A real pod built by the same builder the launcher uses proves the adapter's
      // dryRun=All request round-trips through real admission and defaulting, and that nothing it
      // submits this way is actually persisted.
      const runId = `k8s-it-dryrun-${randomBytes(6).toString("hex")}`;
      const spec: JobSpec = {
        kind: "coding-agent",
        runId,
        provider: "codex",
        image: workerImage,
        inputArtifact: "",
        timeoutSec: 60,
        limits: { cpus: 0.25, memoryMb: 128, pids: 64, diskMb: 64 },
        labels: {},
      };
      const pod = buildRunPod(spec, {
        namespace,
        proxyIp: cluster.proxyIp,
        runtimeClassName: config.runtimeClassName,
        platform: config.platform,
      });
      const podName = pod.metadata!.name!;
      const dryRun = await rawApi.dryRunCreatePod(namespace, pod);
      expect(dryRun.metadata?.name).toBe(podName);
      expect(await rawApi.readPod(namespace, podName)).toBeUndefined();
    }, 60_000);

    it("stops a running job and reports it as stopped", async () => {
      const { spec, launcher, names } = await setup();
      const handle = await launcher.launch({ ...spec, timeoutSec: 600 });
      await launcher.stop(handle, "integration stop");
      expect(await launcher.status(handle)).toEqual({ state: "stopped" });
      expect(await launcher.collect(handle)).toEqual({ exitCode: 143, reason: "stopped" });
      await launcher.remove(handle);
      await until(
        () => rawApi.readPod(namespace, names.pod),
        (pod) => pod === undefined,
        60_000,
      );
    }, 180_000);

    // Memory kills (#326), with fixture worker images whose main.js is scripts/docker-job-oom-fixture.js:
    // WARDBY_K8S_OOM_IMAGE fills memory in the main process, WARDBY_K8S_CHILD_OOM_IMAGE in a child
    // the worker outlives. Both registry-digest references, built FROM the worker image.
    const oomImage = process.env.WARDBY_K8S_OOM_IMAGE ?? "";
    const childOomImage = process.env.WARDBY_K8S_CHILD_OOM_IMAGE ?? "";
    describe.runIf(isRegistryDigest(oomImage) && isRegistryDigest(childOomImage))("memory kills", () => {
      async function runToEnd(image: string) {
        const { spec, launcher, names } = await setup();
        const handle = await launcher.launch({ ...spec, image, limits: { ...spec.limits, memoryMb: 640, cpus: 0.75 } });
        const status = await until(
          () => launcher.status(handle),
          (s) => s.state === "failed" || s.state === "succeeded",
        );
        const pod = await rawApi.readPod(namespace, names.pod);
        const result = await launcher.collect(handle);
        await launcher.remove(handle);
        return { status, pod, result };
      }

      it("sizes the worker from the run's limits and names a worker killed for memory", async () => {
        const { status, pod, result } = await runToEnd(oomImage);
        expect(status.state).toBe("failed");
        const worker = pod?.spec?.containers.find((container) => container.name === "worker");
        expect(worker?.resources?.limits).toMatchObject({ memory: "640Mi", cpu: "750m" });
        expect(result).toEqual({ exitCode: 137, reason: "failed", diagnostic: "coding_out_of_memory_agent" });
      }, 240_000);

      const toolOomImage = process.env.WARDBY_K8S_TOOL_OOM_IMAGE ?? "";
      const claudeWaitImage = process.env.WARDBY_K8S_CLAUDE_WAIT_IMAGE ?? "";
      it.runIf(isRegistryDigest(toolOomImage) && isRegistryDigest(claudeWaitImage))(
        "names a Claude tool runner the kubelet killed for memory and restarted",
        async () => {
          const { spec, launcher, names } = await setup();
          const handle = await launcher.launch({
            ...spec,
            provider: "claude-code",
            image: claudeWaitImage,
            toolImage: toolOomImage,
            limits: { ...spec.limits, memoryMb: 1536, cpus: 1, pids: 256 },
          });
          const status = await until(
            () => launcher.status(handle),
            (s) => s.state === "failed" || s.state === "succeeded",
          );
          const pod = await rawApi.readPod(namespace, names.pod);
          const result = await launcher.collect(handle);
          await launcher.remove(handle);
          expect(status.state).toBe("failed");
          const tool = pod?.spec?.initContainers?.find((container) => container.name === "tool-runner");
          const agent = pod?.spec?.containers.find((container) => container.name === "worker");
          expect(tool?.resources?.limits).toMatchObject({ memory: "512Mi", cpu: "500m" });
          expect(agent?.resources?.limits).toMatchObject({ memory: "1Gi", cpu: "500m" });
          expect(result).toMatchObject({
            exitCode: 137,
            reason: "failed",
            diagnostic: "coding_out_of_memory_tool_runner",
          });
        },
        240_000,
      );

      it("loses the whole worker when only a child process runs out of memory, and names it", async () => {
        // Unlike Docker: on cgroup v2 the kubelet sets memory.oom.group (unless singleProcessOOMKill
        // is on), so a child's memory kill takes every process in the container with it.
        const { status, result } = await runToEnd(childOomImage);
        expect(status.state).toBe("failed");
        expect(result).toEqual({ exitCode: 137, reason: "failed", diagnostic: "coding_out_of_memory_agent" });
      }, 240_000);
    });

    it("rejects a conflicting relaunch of the same run", async () => {
      const { spec, launcher } = await setup();
      const handle = await launcher.launch(spec);
      await expect(launcher.launch({ ...spec, timeoutSec: spec.timeoutSec + 1 })).rejects.toThrow("job_spec_conflict");
      await launcher.stop(handle);
      await launcher.remove(handle);
    }, 180_000);

    /**
     * The fork-sync scenario of src/providers/executor/multi-repo.docker.test.ts through this
     * launcher (#537): dispatch, the ContainerExecutor and the database are production code; the
     * pod mounts /repos/base and /repos/upstream read-only in the tool runner. Needs the Claude
     * images as registry digests, DATABASE_URL, and a cluster whose coding proxy IS the scripted
     * model (WARDBY_KUBERNETES_SCRIPTED_PROXY=1): the wardby-coding-proxy Deployment running
     * forkSyncProxyProgram() with forkSyncProxyEnv() on a Claude worker image. Never set that
     * against a harness with the real proxy.
     */
    const claudeImage = process.env.CODING_CLAUDE_WORKER_IMAGE ?? "";
    const claudeToolImage = process.env.CODING_CLAUDE_TOOL_RUNNER_IMAGE ?? "";
    describe.runIf(
      process.env.WARDBY_KUBERNETES_SCRIPTED_PROXY === "1" &&
        !!process.env.DATABASE_URL &&
        isRegistryDigest(claudeImage) &&
        isRegistryDigest(claudeToolImage),
    )("fork sync across three local repositories (scripted proxy)", () => {
      const PREFIX = "multirepo-k8s-";
      const suffix = randomBytes(4).toString("hex");
      const owner = `${PREFIX}owner-${suffix}`;
      // Created in beforeAll: this body runs at collection even when the describe is skipped.
      let db: ReturnType<typeof createPrismaClient>;

      beforeAll(async () => {
        db = createPrismaClient();
        await db.principal.create({ data: { id: owner, subject: owner } });
      });

      afterAll(async () => {
        await db.run.deleteMany({ where: { agentId: { startsWith: PREFIX } } });
        await db.agent.deleteMany({ where: { id: { startsWith: PREFIX } } });
        await db.principal.deleteMany({ where: { id: { startsWith: PREFIX } } });
        await db.$disconnect();
      });

      it("merges upstream into the fork through a real conflict, never writes the read-only copies, and pushes wardby/run-<id>", async () => {
        const repos = await forkSyncRepositories("wardby-k8s-multi-repo-");
        roots.push(repos.root);
        const agentId = `${PREFIX}agent-${suffix}`;
        await createForkSyncAgent(db, { agentId, ownerId: owner, repos });
        const workspaceRoot = join(repos.root, "workspaces");
        // The pod as the launcher submitted it, to read its /repos mounts after the run removed it.
        const pods: V1Pod[] = [];
        const api = new Proxy(rawApi, {
          get(target, prop, receiver) {
            if (prop === "createPod") {
              return (podNamespace: string, body: V1Pod) => {
                pods.push(structuredClone(body));
                return target.createPod(podNamespace, body);
              };
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
          },
        });
        const launcher = new KubernetesJobLauncher({
          api,
          config,
          workspaceRoot,
          resolveCapability: async () => FORK_SYNC_CAPABILITY,
          preflight: async () => cluster,
        });
        const executor = forkSyncExecutor({
          db,
          repos,
          workspaceRoot,
          agentImage: claudeImage,
          toolImage: claudeToolImage,
          // Tracked for afterAll's backstop if the run leaves objects behind.
          onSession: (runId) => {
            const names = kubernetesRunNames(runId);
            tracked.push({ launcher, handle: handleFor(names), names });
          },
          jobs: launcher,
        });
        await runAndAssertForkSync({
          db,
          executor,
          agentId,
          repos,
          proxyLog: async () => {
            const pods = await rawCore.listNamespacedPod({
              namespace,
              labelSelector: "app.kubernetes.io/name=wardby-coding-proxy",
            });
            const logs = await Promise.all(
              pods.items.map((pod) => rawCore.readNamespacedPodLog({ namespace, name: pod.metadata!.name! })),
            );
            return logs.join("\n");
          },
        });

        // Only Claude's tool runner (a native sidecar) mounts the extras, never the agent; each read link read-only.
        expect(pods).toHaveLength(1);
        const containers = [...(pods[0].spec?.initContainers ?? []), ...(pods[0].spec?.containers ?? [])];
        const reposMounts = containers.flatMap((container) =>
          (container.volumeMounts ?? [])
            .filter((mount) => mount.mountPath.startsWith("/repos/"))
            .map((mount) => ({ container: container.name, path: mount.mountPath, readOnly: mount.readOnly === true })),
        );
        const toolRunner = containers.find((container) => container.image === claudeToolImage)?.name;
        expect(toolRunner).toBeDefined();
        expect(reposMounts).toEqual([
          { container: toolRunner, path: "/repos/base", readOnly: true },
          { container: toolRunner, path: "/repos/upstream", readOnly: true },
        ]);
      }, 300_000);
    });
  });
});
