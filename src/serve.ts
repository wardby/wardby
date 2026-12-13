/**
 * `wardby serve`: the complete wardby process. Runs the MCP server, the
 * scheduler, and the reconciler together on ONE provider set and ONE
 * executor, which is what a single-container deployment (Cloud Run, a lone
 * VM) needs - `wardby mcp` alone never fires a schedule.
 *
 * Why one executor: DbosExecutor is a per-process singleton and refuses to
 * launch twice under different ids (providers/executor/dbos.ts), and its
 * recovery decisions key on that id. Building providers once and sharing
 * them is the whole trick; it also gives scheduled native runs the same
 * `providers.executor` wiring MCP-triggered runs get, so sub-agent dispatch
 * from a scheduled run works (it does not from `wardby scheduler`).
 *
 * Why the scheduler and reconciler can run in every replica: the scheduler
 * elects one ticker via a Postgres lease and enforces at-most-once with row
 * locks regardless (core/scheduler.ts); the reconciler is deliberately not
 * lease-gated and is safe under concurrency (core/reconciler.ts).
 */
import { probeMcpServers, startMcpHealthLoop } from "./core/mcp-server-health.js";
import { probeTools, startToolHealthLoop } from "./core/tool-health.js";
import type { Server } from "node:http";
import { loadCodingConcurrencyConfig, loadMcpConfig } from "./config/providers.js";
import { drainCodingQueue } from "./core/coding-queue.js";
import { prisma } from "./core/db.js";
import { logger } from "./core/logger.js";
import { DISABLED_POWER } from "./core/power.js";
import { runFollowUpHandlersFor } from "./core/run-follow-up-handlers.js";
import { drainRunFollowUps, type RunFollowUpObserver } from "./core/run-follow-ups.js";
import { drainQueuedRouting, replayHeldOnOpenProjects } from "./core/review-routing/hook.js";
import { finishIdleProjects } from "./core/projects/finish.js";
import { clearAppliedUpdates } from "./core/projects/updates.js";
import { drainNotifierBatches } from "./core/notifier/batches.js";
import { startNotifications } from "./core/notifications.js";
import { httpOrigin } from "./mcp/tools/document-context.js";
import { startRunHookDispatcher } from "./core/run-hooks/dispatcher.js";
import { startReconciler } from "./core/reconciler.js";
import { createRepoAccessGate } from "./core/repo-access.js";
import { markRunFailedFromExecutorError } from "./core/dispatch.js";
import { startScheduler } from "./core/scheduler.js";
import { drainDeferredRuns } from "./providers/executor/deferred.js";
import { resolveDeferredCodingRun } from "./core/deferred-coding.js";
import { RunStepSweeper } from "./core/run-steps/sweep.js";
import { drainIssueDocumentBlocks, startBlockDrainLoop } from "./core/work/block-writer.js";
import { parseRunStepsListen, startRunStepIngress } from "./core/run-steps/ingress.js";
import type { McpProviders } from "./mcp/context.js";
import { buildMcpProviders, startMcp } from "./mcp/index.js";
import { codingRunObserver } from "./coding/observability.js";
import { loadMetricsConfig } from "./observability/config.js";
import { WardbyMetrics } from "./observability/metrics.js";
import { startMetricsServer, type MetricsServerConfig } from "./observability/metrics-server.js";

const serveLog = logger.child({ module: "serve" });

/**
 * The coding executor runs in this process, so its run lifecycle (launches,
 * terminal outcomes, cleanup, budget, duration) is only visible here. Attach a
 * Prometheus registry to the lifecycle observer and serve it privately.
 */
async function startCodingMetrics(
  bind: MetricsServerConfig,
): Promise<{ close(): Promise<void>; followUps: RunFollowUpObserver }> {
  const metrics = new WardbyMetrics();
  const detach = codingRunObserver.addSink(metrics);
  try {
    const server = await startMetricsServer(metrics.registry, bind);
    serveLog.info({ event: "metrics.started", port: server.port }, "private metrics server started");
    return {
      followUps: metrics,
      close: async () => {
        detach();
        await server.close();
      },
    };
  } catch (error) {
    detach();
    throw error;
  }
}

export interface ServeOptions {
  /** Scheduler lease scope; defaults to "default" like `wardby scheduler --scope`. */
  scope?: string;
  /** Pre-built providers (tests); built once via buildMcpProviders() when omitted. */
  providers?: McpProviders;
}

export interface ServeHandle {
  /** Stops accepting schedule claims, then reconciling, then closes HTTP and the executor. */
  close(): Promise<void>;
  /** Whether this process currently holds the scheduler lease. */
  isLeader(): boolean;
}

export async function startServe(options: ServeOptions = {}): Promise<ServeHandle> {
  const mcpConfig = loadMcpConfig();
  const transport = mcpConfig.transport;
  if (transport !== "http") {
    throw new Error(
      `wardby serve requires MCP_TRANSPORT=http (got "${transport}"): in stdio mode stdout is the JSON-RPC wire ` +
        `and a scheduler has no stdio client to serve. Use "wardby mcp" for stdio.`,
    );
  }

  // Parsed before anything starts, so a malformed CODING_MAX_CONCURRENT or
  // CODING_QUEUE_TIMEOUT_SEC fails fast instead of after HTTP is listening.
  const concurrency = loadCodingConcurrencyConfig();
  // Same fail-fast for a malformed METRICS_BIND.
  const metricsConfig = loadMetricsConfig();
  // Run steps from the coding proxy (POST /internal/run-steps); parsed early so a bad value stops start-up.
  const runStepsListen = parseRunStepsListen(process.env.WARDBY_RUN_STEPS_LISTEN);
  const providers = options.providers ?? buildMcpProviders().providers;
  const power = providers.power ?? DISABLED_POWER;
  if (power.enabled) {
    void power.checkAccess().then(
      (missing) => {
        if (missing.length) serveLog.warn(`low_power_scale_forbidden: missing ${missing.join(", ")}`);
      },
      (err) => serveLog.warn({ err }, "low_power_access_check_failed"),
    );
  }
  // Attached before MCP starts the executor, so runs it recovers at startup are counted.
  const codingMetrics = metricsConfig.bind ? await startCodingMetrics(metricsConfig.bind) : undefined;
  let mcp: Awaited<ReturnType<typeof startMcp>>;
  try {
    mcp = await startMcp({ providers, schedulerAttached: true });
  } catch (error) {
    await codingMetrics?.close();
    throw error;
  }
  // Its own port (not the MCP listener's): only the coding proxy reaches it.
  let runStepIngress: Server | undefined;
  if (runStepsListen && providers.runSteps) {
    try {
      runStepIngress = await startRunStepIngress(runStepsListen, { db: prisma, sink: providers.runSteps });
    } catch (err) {
      await mcp.close();
      await codingMetrics?.close();
      throw err;
    }
    serveLog.info({ host: runStepsListen.host, port: runStepsListen.port }, "run steps listener started");
  } else if (runStepsListen) {
    serveLog.warn("WARDBY_RUN_STEPS_LISTEN is set but this server has no run-steps writer; not listening");
  }
  const reviewHosts = providers.reviewHosts;
  const reconciler = startReconciler({
    executor: providers.executor,
    reviewHosts,
    issueTrackers: providers.issueTrackers,
    // Comment threads sent to runs that ended unanswered (lost, failed to start, missed hook).
    documentRuns: {
      db: prisma,
      cipher: providers.secrets,
      executor: providers.executor,
      // A reconcile run started from the sweep files its start failure as a send's is.
      selfDefects: { db: prisma, issueTrackers: providers.issueTrackers },
    },
    ...(reviewHosts
      ? {
          deferredReviews: {
            db: prisma,
            executor: providers.executor,
            hosts: reviewHosts,
            repoAccess: providers.repoAccess ?? createRepoAccessGate({ db: prisma, hosts: reviewHosts }),
            ...(providers.issueTrackers ? { issueTrackers: providers.issueTrackers } : {}),
            secretCipher: providers.secrets,
          },
        }
      : {}),
  });
  const notifications = await startNotifications({
    db: prisma,
    chat: providers.chat ?? {},
    ...(providers.personal ? { personal: providers.personal } : {}),
    origin: httpOrigin(process.env.MCP_CANONICAL_URI),
  });
  // Run hooks deliver with or without a chat provider (every replica; a lease elects one sender).
  const runHooks = startRunHookDispatcher({
    db: prisma,
    secrets: providers.secrets,
    datastore: providers.datastore,
    chat: providers.chat ?? {},
  });
  const selfDefects = { db: prisma, issueTrackers: providers.issueTrackers };
  // Expired run steps (RUN_STEP_RETENTION_DAYS), from the scheduler leader only.
  const runStepSweeper = new RunStepSweeper(prisma);
  const scheduler = startScheduler({
    executor: providers.executor,
    scope: options.scope,
    selfDefects,
    secretCipher: providers.secrets,
    onLeaderTick: async () => {
      await drainCodingQueue({ db: prisma, executor: providers.executor, ...concurrency, selfDefects });
      // Runs the native sandbox gateway dispatched (or asked to stop): it holds no executor of its own.
      await drainDeferredRuns({
        db: prisma,
        executor: providers.executor,
        beforeStart: (runId) => resolveDeferredCodingRun({ db: prisma, executor: providers.executor, runId }),
        onStartFailed: (runId, err) => markRunFailedFromExecutorError(prisma, runId, err, selfDefects),
      });
      // Chores a run's status write queued, so a crash between the two cannot lose them.
      await drainRunFollowUps({
        db: prisma,
        handlers: runFollowUpHandlersFor({
          db: prisma,
          executor: providers.executor,
          issueTrackers: providers.issueTrackers,
        }),
        observer: codingMetrics?.followUps,
      });
      // Review actions held on a project that is open again but were never replayed (a hold that raced an Unpark).
      await replayHeldOnOpenProjects(prisma);
      // Review actions that waited for their work's router run to end: one router run for each such piece of work.
      await drainQueuedRouting(prisma);
      // Projects whose last stage is approved and whose router started nothing more are done (projects/finish.ts).
      await finishIdleProjects(prisma);
      // Later stages whose update agent finished lose their Update marker (projects/updates.ts).
      await clearAppliedUpdates(prisma);
      // Notifier agents' due batches: one run per agent with waiting events (core/notifier/batches.ts).
      await drainNotifierBatches({ db: prisma, executor: providers.executor, selfDefects });
      // Scale idle coding-proxy/native-gateway Deployments to zero (no-op unless WARDBY_LOW_POWER=1).
      await power.sleepIfIdle().catch((err) => serveLog.warn({ err }, "power_sleep_failed"));
      await runStepSweeper.maybeSweep();
    },
  });

  // The issue documents block's outbox (work index spec §3): its own loop, from the scheduler leader only, so a
  // drain's 60 s budget never holds up the scheduler's tick. Never throws: failures are recorded per issue.
  const blockDrain = startBlockDrainLoop({
    isLeader: () => scheduler.isLeader(),
    drain: () =>
      drainIssueDocumentBlocks({
        db: prisma,
        trackers: providers.issueTrackers,
        host: providers.reviewHosts?.github,
        cipher: providers.secrets,
        canonicalUri: mcpConfig.canonicalUri ?? "",
      }),
  });

  // Remote MCP server health (docs/mcp-servers.md, "Health checks"): its own leader-only loop, like the block drain.
  const mcpHealth = startMcpHealthLoop({
    isLeader: () => scheduler.isLeader(),
    probe: () => probeMcpServers({ db: prisma, cipher: providers.secrets, fetchImpl: providers.sandboxFetch }),
  });
  // Custom tool health (docs/security-deployment.md, "Custom tool health"): a static check, leader only.
  const toolHealth = startToolHealthLoop({
    isLeader: () => scheduler.isLeader(),
    probe: () => probeTools({ db: prisma, cipher: providers.secrets, fetchImpl: providers.sandboxFetch }),
  });

  return {
    isLeader: () => scheduler.isLeader(),
    close: async () => {
      // Order matters under a SIGTERM grace period: stop creating new runs,
      // stop reaping, then let startMcp close HTTP and drain the executor.
      // Metrics close last so the drain's final cleanup events are still served.
      // All three stop taking new passes at once; then wait for a pass already in flight, so
      // nothing starts a run or writes to the database once the drain below has begun.
      await Promise.all([
        scheduler.stop(),
        reconciler.stop(),
        notifications.stop(),
        blockDrain.stop(),
        mcpHealth.stop(),
        toolHealth.stop(),
      ]);
      runHooks.stop();
      // Before mcp.close(), which flushes the run-steps writer: no batch arrives after the flush.
      const ingress = runStepIngress;
      if (ingress) await new Promise<void>((resolve) => ingress.close(() => resolve()));
      await mcp.close();
      await codingMetrics?.close();
    },
  };
}
